// Who may call the link (rootfs/opt/cain/link/auth.ts): each caller opens only its own routes;
// the specialist and the link sign both ways; a request id runs once.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { linkRoutes, rootFetch } from "../rootfs/opt/cain/link/http";
import { rig } from "./link-rig";
import { fakeClock } from "./fake-clock";
import { CAIN_ROUTES, checkRequest, KEEP_MS, RequestLog, requestId, ROOT_ROUTES, routeAllowed, signRequest, signResponse, SPECIALIST_ROUTES } from "../rootfs/opt/cain/link/auth";

const KEY = "a".repeat(64);
const NOW = 1_794_686_000_000;

describe("signed requests", () => {
  test("a good signature gives the request's id", () => {
    const h = signRequest(KEY, "POST", "/card", '{"text":"x"}', NOW);
    expect(checkRequest(h, KEY, "POST", "/card", '{"text":"x"}', NOW + 5)).toBe(requestId("POST", "/card", '{"text":"x"}'));
  });

  test("the same operation retried keeps its id; another operation has another", () => {
    expect(requestId("POST", "/card", "{}")).toBe(requestId("post", "/card", "{}"));
    expect(requestId("POST", "/card", "{}")).not.toBe(requestId("POST", "/relay", "{}"));
  });

  test("it covers the method, the path with its query, and the body", () => {
    const h = signRequest(KEY, "GET", "/card-of?m=1", "", NOW);
    expect(checkRequest(h, KEY, "GET", "/card-of?m=2", "", NOW)).toBeNull();
    expect(checkRequest(h, KEY, "POST", "/card-of?m=1", "", NOW)).toBeNull();
    const b = signRequest(KEY, "POST", "/relay", '{"text":"a"}', NOW);
    expect(checkRequest(b, KEY, "POST", "/relay", '{"text":"b"}', NOW)).toBeNull();
  });

  test("a minute old, or a minute ahead, it's refused", () => {
    expect(checkRequest(signRequest(KEY, "POST", "/card", "", NOW - 60_001), KEY, "POST", "/card", "", NOW)).toBeNull();
    expect(checkRequest(signRequest(KEY, "POST", "/card", "", NOW + 60_001), KEY, "POST", "/card", "", NOW)).toBeNull();
  });

  test("another key, a bare key, or nothing: refused", () => {
    expect(checkRequest(signRequest("b".repeat(64), "POST", "/card", "", NOW), KEY, "POST", "/card", "", NOW)).toBeNull();
    expect(checkRequest(KEY, KEY, "POST", "/card", "", NOW)).toBeNull();
    expect(checkRequest(null, KEY, "POST", "/card", "", NOW)).toBeNull();
    expect(checkRequest(signRequest(KEY, "POST", "/card", "", NOW), "", "POST", "/card", "", NOW)).toBeNull();
  });

  test("a response's signature covers the request id, the status and the body", () => {
    const s = signResponse(KEY, "f".repeat(32), 200, '{"id":4}');
    expect(s).toBe(signResponse(KEY, "f".repeat(32), 200, '{"id":4}'));
    expect(s).not.toBe(signResponse(KEY, "e".repeat(32), 200, '{"id":4}'));
    expect(s).not.toBe(signResponse(KEY, "f".repeat(32), 500, '{"id":4}'));
    expect(s).not.toBe(signResponse(KEY, "f".repeat(32), 200, '{"id":5}'));
  });
});

describe("the request log: each id runs once, across restarts", () => {
  test("received, then done with its answer, kept on disk and found again after a restart", () => {
    const path = join(mkdtempSync(join(tmpdir(), "reqlog-")), "requests.json");
    const a = new RequestLog(path);
    a.put("f".repeat(32), { at: NOW, state: "received" });
    expect(new RequestLog(path).get("f".repeat(32))?.state).toBe("received");
    a.put("f".repeat(32), { at: NOW + 5, state: "done", status: 200, body: '{"id":4}' });
    expect(new RequestLog(path).get("f".repeat(32))).toMatchObject({ at: NOW + 5, state: "done", status: 200, body: '{"id":4}' });
  });

  test("kept 8 days, longer than the specialist retries an operation (7 days), then gone", () => {
    const c = fakeClock();
    const log = new RequestLog(null, NOW, undefined, c);
    log.put("f".repeat(32), { at: NOW, state: "done", status: 200, body: "{}" });
    expect(KEEP_MS).toBe(8 * 24 * 3_600_000);
    c.pass(KEEP_MS - 1);
    expect(log.get("f".repeat(32))).not.toBeNull();
    c.pass(2);
    expect(log.get("f".repeat(32))).toBeNull();
  });
});

describe("each caller opens only its own routes", () => {
  test("Cain's key opens none of the specialist's routes, and not /sent", () => {
    for (const r of SPECIALIST_ROUTES) expect(routeAllowed("cain", r)).toBe(false);
    expect(routeAllowed("cain", "/sent")).toBe(false);
    for (const r of CAIN_ROUTES) expect(routeAllowed("cain", r)).toBe(true);
  });

  test("the specialist opens none of Cain's routes", () => {
    for (const r of CAIN_ROUTES) expect(routeAllowed("specialist", r)).toBe(false);
    for (const r of SPECIALIST_ROUTES) expect(routeAllowed("specialist", r)).toBe(true);
  });

  test("root's socket opens only what the broker needs", () => {
    expect([...ROOT_ROUTES].sort()).toEqual(["/cards", "/check", "/decision", "/feed-dry", "/guard-hold", "/pc-notice", "/relay", "/reuse", "/sent"]);   // (0.35.7) the site feed's line for Cain; the PC job keeper's two, the review runner's decision card and the guard's hold (0.16.0), root's
    expect(routeAllowed("root", "/card")).toBe(false);
    expect(routeAllowed("root", "/ship")).toBe(false);
  });

  // 0.35.8 review round 1, point 6: /relay is handled in http.ts (linkRoutes), and root's own socket (rootFetch) may
  // POST it: the site feed's line for Cain. Cain himself may not: a line he queued would reach him as the App's own.
  test("root's socket can POST /relay, and the line is queued; Cain's key can't", async () => {
    const r = rig();
    const root = rootFetch({ link: r.link, toHarness: async () => true });
    const res = await root(new Request("http://link/relay", { method: "POST", body: JSON.stringify({ text: "His site has not updated" }) }));
    expect([res.status, await res.json(), r.relayed]).toEqual([200, { status: "ok" }, ["His site has not updated"]]);
    expect([routeAllowed("root", "/relay"), routeAllowed("cain", "/relay"), CAIN_ROUTES.has("/relay")]).toEqual([true, false, false]);
    const raw = JSON.stringify({ text: "from Cain" });
    const cain = await linkRoutes({ link: r.link, toHarness: async () => true })(new Request("http://link/relay", { method: "POST", body: raw }), new URL("http://link/relay"), "cain", raw);
    expect([cain.status, r.relayed]).toEqual([403, ["His site has not updated"]]);
  });

  // 0.35.8 review round 2, point 6: the same through a real unix socket served as main.ts serves root's (rootFetch), and
  // posted as root's feed posts it: status ok, and the line queued. Cain can't open that socket (root's alone); his key
  // reaches only his own routes, and /relay isn't one, so a line he queued can't pass as the App's own.
  test("a POST to /relay through root's own unix socket answers ok and queues the line", async () => {
    const r = rig();
    const sock = join(mkdtempSync(join(tmpdir(), "relay-")), "link.sock");
    const srv = Bun.serve({ unix: sock, fetch: rootFetch({ link: r.link, toHarness: async () => true }) });
    try {
      const res = await fetch("http://link/relay", { unix: sock, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "His site is updating again" }) } as RequestInit);
      expect([res.status, await res.json(), r.relayed]).toEqual([200, { status: "ok" }, ["His site is updating again"]]);
    } finally { srv.stop(true); }
  });

  test("an unknown caller opens nothing", () => {
    for (const r of [...SPECIALIST_ROUTES, ...CAIN_ROUTES, ...ROOT_ROUTES]) expect(routeAllowed("none", r)).toBe(false);
  });
});

// The same vector tests/test_addon.py checks in the Harness App's Python (SIG_VECTOR): the two
// sides of the link's signatures must agree byte for byte.
describe("the vector both Apps share", () => {
  test("request id, request signature and response signature", () => {
    const key = "a".repeat(64), body = '{"text": "x"}', id = "ac5e14e39c2294e982a8a34f4e5beaf9";
    expect(requestId("POST", "/card", body)).toBe(id);
    expect(signRequest(key, "POST", "/card", body, 1794686000000))
      .toBe("id=ac5e14e39c2294e982a8a34f4e5beaf9,t=1794686000000,s=aa669cbb6222600a41f35eef346f0aa6b625ee988ad85d2baf455e48ce078b3d");
    expect(signResponse(key, id, 200, '{"id": 4}')).toBe("s=cb4516fb923369d50bc4b6ba1331f56ed258c0f9e398ffec6071b4f78b302da2");
  });
});

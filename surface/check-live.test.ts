// The after-deploy check's decisions (surface/check-live.ts), against a made-up Cloudflare in memory.
import { describe, expect, test } from "bun:test";
import { checkLive, coverageProblem, digestProblem, hostSettingsProblems, INERT_BODY, INGEST_LOGIN, pagesProblem, PREVIEW_PROBE, ownerPolicyProblem, refusalProblem, report, ROLLBACK, servicePolicyProblem, settingsFromEnv, type App, type Fetch, type Settings } from "./check-live";

// Made-up values only.
const TEAM = "https://example-team.cloudflareaccess.com";
const OWNER = "owner@example.com";
const TOKEN_ID = "service-token-id-example";
const S: Settings = {
  appHost: "surface.example.com",
  ingestHost: "ingest.example.com",
  buildId: "0123abcd",
  ownerAccessToken: "owner-access-token-example",
  owner: OWNER,
  team: TEAM,
  appAccessId: "app-access-example",
  ingestAccessId: "ingest-access-example",
  exporterTokenId: TOKEN_ID,
  workersSubdomain: "example",
  pagesProject: "surface",
  apiToken: "read-token-example",
  account: "account-example",
};
const ownerPolicy = { decision: "allow", include: [{ email: { email: OWNER } }], exclude: [], require: [] };
const servicePolicy = { decision: "non_identity", include: [{ service_token: { token_id: TOKEN_ID } }], exclude: [], require: [] };
const APPS: App[] = [
  { id: S.appAccessId, aud: "aud-app-example", domain: "surface.example.com", policies: [ownerPolicy] },
  { id: S.ingestAccessId, aud: "aud-ingest-example", domain: "ingest.example.com", policies: [servicePolicy] },
  { id: "elsewhere", domain: "other.example.net", policies: [] },
];
const API = `https://api.cloudflare.com/client/v4/accounts/${S.account}`;
// Access's redirect to the team's sign-in: the hostname asked for after login/, the application's tag as kid.
const loginTo = (rest: string, more: Record<string, string> = {}) => new Response(null, { status: 302, headers: { location: `${TEAM}/cdn-cgi/access/login/${rest}`, ...more } });
const challenge = (host = "surface.example.com", aud = "aud-app-example") =>
  loginTo(`${host}?kid=${aud}&redirect_url=%2F`, { "cache-control": "private, max-age=0, no-store, no-cache, must-revalidate" });
// The Worker's answer to the owner's digest, and its two hostname settings as the API gives them.
const workerDigest = () =>
  Response.json({ digest: "a".repeat(64), seq: 3, commit: "c".repeat(40), key_id: "k" }, { headers: { "cache-control": "private, no-store" } });
const OUTAGES = "https://surface.example.com/outages";
const outages = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "private, no-store" } });
const ALERTS = "https://surface.example.com/alerts";
const COUNTS = "https://surface.example.com/counts";
const BINDINGS = [
  { type: "plain_text", name: "STORE_NAME", text: "latest" },
  { type: "plain_text", name: "APP_ORIGIN", text: "https://surface.example.com" },
  { type: "plain_text", name: "INGEST_HOSTNAME", text: "ingest.example.com" },
  { type: "secret_text", name: "PUBLISHER_TOKEN" },
];
// Access's own 403: it names the hostname asked for and the tag of the application that refused.
const refusalOf = (host = "ingest.example.com", aud: string | null = "aud-ingest-example", more: Record<string, string> = { "cache-control": "no-store" }) =>
  new Response("Forbidden", { status: 403, headers: { "cf-access-domain": host, ...(aud === null ? {} : { "cf-access-aud": aud }), ...more } });
const serviceRefusal = () => refusalOf();

// A Cloudflare that passes every check; `over` replaces one answer by URL. Every request is recorded.
function cloudflare(over: Record<string, () => Response> = {}, apps: App[] = APPS) {
  const seen: { url: string; method: string; headers: Record<string, string>; body?: unknown }[] = [];
  const f: Fetch = async (url, init) => {
    seen.push({ url, method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), body: init?.body });
    // A POST is overridden by "POST <url>", never by its GET's override.
    if (init?.method === "POST") {
      if (over[`POST ${url}`]) return over[`POST ${url}`]();
      if (url.startsWith("https://surface.example.com/")) return challenge();
      if (url.startsWith("https://ingest.example.com/")) return serviceRefusal();
      return new Response("unexpected", { status: 599 });
    }
    // The owner's digest (the owner's Access token) is overridden by "owner <url>", apart from the anonymous asks.
    if (url === "https://surface.example.com/snapshot/digest" && new Headers(init?.headers).get("cf-access-token") === S.ownerAccessToken)
      return over[`owner ${url}`] ? over[`owner ${url}`]() : workerDigest();
    if (url === OUTAGES && new Headers(init?.headers).get("cf-access-token") === S.ownerAccessToken)
      return over[`owner ${url}`] ? over[`owner ${url}`]() : outages({ v: 1, state: "off" });
    if (url === ALERTS && new Headers(init?.headers).get("cf-access-token") === S.ownerAccessToken)
      return over[`owner ${url}`] ? over[`owner ${url}`]() : Response.json({ v: 1, key: null, on: false, last: [], devices: 0 });
    if (url === COUNTS && new Headers(init?.headers).get("cf-access-token") === S.ownerAccessToken)
      return over[`owner ${url}`] ? over[`owner ${url}`]() : Response.json({ v: 1, days: 7, total: 12, screens: { home: 12 }, devices: { iPhone: 12 } });
    if (over[url]) return over[url]();
    if (url.startsWith(`${API}/access/apps?`)) return Response.json({ success: true, result: apps, result_info: { total_pages: 1 } });
    if (url.startsWith(`${API}/access/apps/`)) {
      const app = apps.find((a) => url.endsWith(`/${a.id}`));
      return app ? Response.json({ success: true, result: app }) : Response.json({ success: false }, { status: 404 });
    }
    if (url === `${API}/workers/scripts/surface-snapshot/settings`) return Response.json({ success: true, result: { bindings: BINDINGS } });
    if (url === "https://surface.example.com/build-id.txt")
      return new Headers(init?.headers).get("cf-access-token") === S.ownerAccessToken ? new Response(`${S.buildId}\n`) : challenge();
    if (url.startsWith("https://surface.example.com/")) return challenge();
    if (url.startsWith("https://ingest.example.com/")) return serviceRefusal();
    if (url.endsWith(".workers.dev/snapshot")) return new Response("error code: 1042", { status: 404 });
    // The pages.dev hostnames, behind Access (the project's own application, previews included).
    if (/^https:\/\/([a-z0-9-]+\.)?surface\.pages\.dev\//.test(url)) return challenge(new URL(url).host, "aud-pages-example");
    return new Response("unexpected", { status: 599 });
  };
  return { f, seen };
}
const noWait = async () => {};
const failures = async (over: Record<string, () => Response> = {}, apps: App[] = APPS) =>
  (await checkLive(S, cloudflare(over, apps).f, noWait)).filter((l) => !l.ok).map((l) => l.text);

describe("the after-deploy check", () => {
  test("everything as it should be passes, one line per check", async () => {
    const lines = await checkLive(S, cloudflare().f, noWait);
    expect(lines.every((l) => l.ok)).toBe(true);
    expect(lines).toHaveLength(30);
    const r = report(lines);
    expect(r.code).toBe(0);
    expect(r.text).toHaveLength(31);
  });

  test("it never writes: every request is a GET but the five anonymous inert POSTs; the API token goes only to the API, the owner's Access token only to the build id, the digest, the outage count, alerts and the use count", async () => {
    const { f, seen } = cloudflare();
    await checkLive(S, f, noWait);
    const posts = seen.filter((r) => r.method !== "GET");
    expect(posts.map((r) => [r.method, r.url])).toEqual([["POST", "https://surface.example.com/answers"], ["POST", "https://surface.example.com/devices"], ["POST", "https://surface.example.com/alerts"], ["POST", "https://surface.example.com/counts"], ["POST", "https://ingest.example.com/answers/ack"]]);
    for (const r of posts) {
      expect(r.body).toBe(INERT_BODY);
      expect(Object.keys(r.headers).sort()).toEqual(["content-type", "user-agent"]);
    }
    for (const r of seen) {
      expect([r.url, "authorization" in r.headers]).toEqual([r.url, r.url.startsWith("https://api.cloudflare.com/")]);
      if ("cf-access-token" in r.headers) expect(["https://surface.example.com/build-id.txt", "https://surface.example.com/snapshot/digest", OUTAGES, ALERTS, COUNTS]).toContain(r.url);
      // Nothing of the exporter's credentials is ever sent.
      for (const h of ["cf-access-client-id", "cf-access-client-secret", "x-surface-publisher"]) expect(h in r.headers).toBe(false);
    }
    // Exactly five asks carry the owner's token: the build id, the owner's digest, the outage count, alerts and the use count.
    expect(seen.filter((r) => "cf-access-token" in r.headers).map((r) => r.url)).toEqual(["https://surface.example.com/build-id.txt", "https://surface.example.com/snapshot/digest", OUTAGES, ALERTS, COUNTS]);
    const src = await Bun.file(new URL("./check-live.ts", import.meta.url)).text();
    for (const name of ["SURFACE_ACCESS_CLIENT_ID", "SURFACE_ACCESS_CLIENT_SECRET", "SURFACE_PUBLISHER_TOKEN", "CLOUDFLARE_API_TOKEN"]) expect(src).not.toContain(name);
    expect(src).not.toMatch(/method:\s*"(PUT|DELETE|PATCH)"/);
    expect(src.match(/method:\s*"POST"/g)).toHaveLength(1);            // poke's, and nothing else
  });

  test("any failure exits non-zero and names the dashboard rollback", async () => {
    const r = report(await checkLive(S, cloudflare({ "https://surface.example.com/build-id.txt": () => new Response("older") }).f, noWait));
    expect(r.code).toBe(1);
    expect(r.text.at(-1)).toContain(ROLLBACK);
    expect(ROLLBACK).toMatch(/dashboard rollback .* restores the last good deployment/);
  });

  test("the app hostname must serve the expected build id", async () => {
    expect(await failures({ "https://surface.example.com/build-id.txt": () => new Response("older") })).toEqual([
      'https://surface.example.com/build-id.txt does not serve the expected build id (it serves "older")',
    ]);
    expect((await failures({ "https://surface.example.com/build-id.txt": () => challenge() }))[0]).toMatch(/not read: 302/);
  });

  test("each data route, anonymous, must be Access's refusal with no-store", async () => {
    for (const url of ["https://surface.example.com/snapshot", "https://surface.example.com/snapshot?x", "https://surface.example.com/snapshot/digest", "https://surface.example.com/answers", "https://surface.example.com/devices", OUTAGES, "https://ingest.example.com/snapshot", "https://ingest.example.com/snapshot/digest", "https://ingest.example.com/answers?after=0"]) {
      expect(await failures({ [url]: () => Response.json({ error: "x" }, { status: 403 }) })).toEqual([`GET ${url} without credentials was not refused by Access: 403, but not from Access`]);
      expect((await failures({ [url]: () => Response.json({}) }))[0]).toMatch(/served without Access/);
    }
    for (const url of ["https://surface.example.com/snapshot", "https://surface.example.com/snapshot?x", "https://surface.example.com/snapshot/digest"])
      expect(await failures({ [url]: () => loginTo(`${new URL(url).host}?kid=aud-app-example`) })).toEqual([`GET ${url} has no Cache-Control no-store`]);
  });

  test("a refusal counts only from the hostname's own application: another one's, or one with no tag, fails the route", async () => {
    const url = "https://ingest.example.com/snapshot";
    for (const aud of ["aud-app-example", null])
      expect(await failures({ [url]: () => refusalOf("ingest.example.com", aud) })).toEqual([`GET ${url} without credentials was not refused by Access: 403 from Access, but not from this hostname's application`]);
    expect(await failures({ [url]: () => refusalOf("surface.example.com", "aud-ingest-example") })).toEqual([`GET ${url} without credentials was not refused by Access: 403 from Access, but for another hostname`]);
    // The app hostname answers by redirect: one naming another hostname or another application fails the route too.
    const page = "https://surface.example.com/snapshot";
    expect(await failures({ [page]: () => challenge("other.example.net", "aud-app-example") })).toEqual([`GET ${page} without credentials was not refused by Access: 302 to this team's sign-in, but for another hostname`]);
    expect(await failures({ [page]: () => challenge("surface.example.com", "aud-ingest-example") })).toEqual([`GET ${page} without credentials was not refused by Access: 302 to this team's sign-in, but not for this hostname's application`]);
    // The application read with no tag in its answer: every refusal on its hostname is unproven, and says so.
    const bare = APPS.map((a) => (a.id === S.ingestAccessId ? { ...a, aud: undefined } : a));
    const f = await failures({}, bare);
    expect([f.length > 0, f.every((l) => l.includes("ingest.example.com") && /could not be read to compare/.test(l))]).toEqual([true, true]);
  });
  test("Cain 0.28.0 review round 4: each answer route, POSTed anonymously with the inert body, must be Access's refusal with no-store", async () => {
    for (const url of ["https://surface.example.com/answers", "https://surface.example.com/devices", "https://ingest.example.com/answers/ack"]) {
      expect(await failures({ [`POST ${url}`]: () => Response.json({ error: "x" }, { status: 403 }) })).toEqual([`POST ${url} without credentials was not refused by Access: 403, but not from Access`]);
      expect((await failures({ [`POST ${url}`]: () => Response.json({ ok: true }) }))[0]).toMatch(/^POST .* served without Access/);
      expect((await failures({ [`POST ${url}`]: () => refusalOf(new URL(url).host, url.includes("ingest.") ? "aud-ingest-example" : "aud-app-example", {}) })))
        .toEqual([`POST ${url} has no Cache-Control no-store`]);
    }
    // On the ingest hostname a sign-in redirect is wrong for a POST too.
    expect((await failures({ "POST https://ingest.example.com/answers/ack": () => challenge() }))[0]).toContain(INGEST_LOGIN);
  });

  test("round 1 of pull request 109, item 3: on the ingest hostname a 302 to a login page is wrong (the policy must be Service Auth, not Allow)", async () => {
    for (const url of ["https://ingest.example.com/snapshot", "https://ingest.example.com/snapshot/digest"])
      for (const status of [302, 303, 307]) {
        const login = () => new Response(null, { status, headers: { location: `${TEAM}/cdn-cgi/access/login/ingest.example.com?kid=x`, "cache-control": "no-store" } });
        expect(await failures({ [url]: login })).toEqual([`GET ${url} without credentials was not refused by Access: ${status}: ${INGEST_LOGIN}`]);
      }
    expect(INGEST_LOGIN).toMatch(/Service Auth, not Allow/);
    // The same redirect on the app hostname is the right refusal there.
    expect(refusalProblem(challenge(), TEAM, true, S.appHost, "aud-app-example")).toBeNull();
    expect(refusalProblem(challenge(), TEAM, false, S.ingestHost, "aud-ingest-example")).toBe(`302: ${INGEST_LOGIN}`);
    expect(refusalProblem(serviceRefusal(), TEAM, false, S.ingestHost, "aud-ingest-example")).toBeNull();
  });

  test("round 2 of pull request 109, item 1: the production pages.dev host and every alias must answer with Access, never the app", async () => {
    const prod = "https://surface.pages.dev/build-id.txt";
    const main = "https://main.surface.pages.dev/build-id.txt";
    const preview = `https://${PREVIEW_PROBE}.surface.pages.dev/build-id.txt`;
    const lines = await checkLive(S, cloudflare().f, noWait);
    for (const u of [prod, main, preview]) expect(lines.find((l) => l.text.startsWith(u))?.text).toMatch(/pages\.dev is closed: .* refused by Access/);
    // The app served without Access: open, on each hostname.
    for (const u of [prod, main, preview]) {
      const f = await failures({ [u]: () => new Response("0123abcd\n") });
      expect([u, f.length, f[0]]).toEqual([u, 1, expect.stringMatching(/^pages\.dev is open: .* answered 200 without Access \(the app itself\); put the owner-only Access application on <project>\.pages\.dev and \*\.<project>\.pages\.dev/)]);
    }
    // A 404 is not Access's answer either: an alias with no deployment and no Access fails too (previews
    // off is no longer enough), and so does the production host.
    for (const u of [prod, main, preview]) {
      const f = await failures({ [u]: () => new Response("not found", { status: 404 }) });
      expect([u, f.length, f[0]]).toEqual([u, 1, expect.stringMatching(/^pages\.dev is not behind Access: .* answered 404 without Access/)]);
    }
    // A redirect elsewhere is not Access's.
    expect((await failures({ [preview]: () => new Response(null, { status: 302, headers: { location: "https://surface.example.com/" } }) }))[0]).toMatch(/not behind Access/);
    expect(pagesProblem(null, TEAM, "preview", "x.surface.pages.dev").problem).toMatch(/unknown/);
    expect(pagesProblem(new Response(null, { status: 404 }), TEAM, "preview", "x.surface.pages.dev").problem).not.toBeNull();
    // Access's own 403 there counts for the hostname asked for, and for no other.
    expect(pagesProblem(refusalOf("x.surface.pages.dev", "aud-of-its-own"), TEAM, "preview", "x.surface.pages.dev").problem).toBeNull();
    expect(pagesProblem(refusalOf("surface.example.com", "aud-app-example"), TEAM, "preview", "x.surface.pages.dev").problem).not.toBeNull();
  });

  test("the outage count: the Worker's own answer, whichever of the three; Pages' page or another shape fails", async () => {
    for (const [state, more] of [["off", {}], ["unknown", {}], ["counted", { days: 30, count: 3, open: false }]] as const) {
      const lines = await checkLive(S, cloudflare({ [`owner ${OUTAGES}`]: () => outages({ v: 1, state, ...more }) }).f, noWait);
      expect(lines.find((l) => l.text.startsWith(`GET ${OUTAGES} as the owner`))).toEqual({ ok: true, text: `GET ${OUTAGES} as the owner: ${state}` });
    }
    for (const make of [() => new Response("<html>"), () => outages({ v: 1, state: "fine" }), () => outages({ v: 1, state: "counted", days: 30, count: "3", open: false }), () => outages({ v: 1, state: "off", note: "x" }), () => outages({ error: "x" }, 503), () => Response.json({ v: 1, state: "off" })])
      expect((await failures({ [`owner ${OUTAGES}`]: make }))[0]).toMatch(/not one of the Worker's three answers/);
    // A page without end is not read to its end.
    let sent = 0;
    const endless = () => new Response(new ReadableStream({ pull: (c) => (++sent > 50 ? c.close() : c.enqueue(new Uint8Array(1024).fill(32))) }), { headers: { "cache-control": "private, no-store" } });
    expect((await failures({ [`owner ${OUTAGES}`]: endless }))[0]).toMatch(/not one of the Worker's three answers/);
    expect(sent).toBeLessThan(10);
  });

  // The alerts line, the last line and the exit code, for what GET /alerts answers.
  const alertsRun = async (more: object, s = S) => {
    const lines = await checkLive(s, cloudflare({ [`owner ${ALERTS}`]: () => Response.json({ v: 1, key: "BPub", on: false, last: [], devices: 2, had: 0, failed: null, stopped: {}, ...more }) }).f, noWait);
    const r = report(lines);
    return [lines.find((l) => l.text.startsWith(`GET ${ALERTS} as the owner`))!.text.split("owner: ")[1], r.text.at(-1), r.code];
  };
  const PASSED = "ok   every check passed";
  test("alerts: not set up, or that nobody turned them on yet, is said plainly and is no fault", async () => {
    for (const [more, state] of [
      [{ key: null, devices: 0 }, "not set up"],
      [{ devices: 0 }, "set up, no device on: nobody has turned them on, which is no fault"],
      [{ devices: 1 }, "set up, 1 device on"],
      [{ devices: 3 }, "set up, 3 devices on"],
    ] as const)
      expect(await alertsRun(more)).toEqual([state, PASSED, 0]);
  });

  test("alerts that are broken exit 1 and are what the last line names, with no rollback", async () => {
    const at = "2026-12-22T20:00:00.000Z";
    for (const [more, state, named] of [
      [{ failed: { status: 403, at } }, `set up, 2 devices on, but alerts aren't getting through: the push service answered 403 at ${at}`, "the push service answered 403"],
      [{ failed: { status: 0, at } }, `set up, 2 devices on, but alerts aren't getting through: no answer from the push service at ${at}`, "no answer from the push service"],
      [{ devices: 0, had: 3 }, "set up, no device on, though 3 devices had them on before the sending key was lost or changed", "the site has to be opened on each"],
      [{ devices: 0, stopped: { "Safari on iPhone": at } }, `set up, no device on; stopped on Safari on iPhone at ${at}`, "no device has them on any more"],
      [{ key: null, devices: 0, had: 1 }, "not set up, though 1 device had them on before the sending key was lost or changed", "only if it was deleted on purpose"],
    ] as const) {
      const [line, last, code] = await alertsRun(more);
      expect([line, code]).toEqual([state, 1]);
      expect(last).toStartWith("FAIL the site itself is as it should be. Alerts are broken: ");
      expect(last).toContain(named);
      expect(last).not.toContain(ROLLBACK);
    }
    // With the site at fault too, both are named.
    const both = report([{ ok: false, text: "a" }, { ok: false, text: "b", alerts: "no device has them on" }]);
    expect(both.text.at(-1)).toContain(`${ROLLBACK} Alerts are broken: no device has them on.`);
  });

  test("alerts stopped on purpose (SURFACE_ALERTS_STOPPED=1): the key gone where devices were on passes, and says so; a key there after all fails, and so does anything else", async () => {
    const stopped = { ...S, alertsStopped: true };
    const gone = "not set up, though 2 devices had them on before the sending key was lost or changed";
    expect(await alertsRun({ key: null, devices: 0, had: 2 }, stopped)).toEqual([gone, `${PASSED}, but alerts are stopped on purpose, as SURFACE_ALERTS_STOPPED says`, 0]);
    expect(await alertsRun({ key: null, devices: 0 }, stopped)).toEqual(["not set up", PASSED, 0]);
    for (const more of [{}, { devices: 0 }, { devices: 0, had: 2 }]) {
      const [, last, code] = await alertsRun(more, stopped);
      expect([code, last]).toEqual([1, expect.stringContaining("Alerts are broken: the sending key is there after all")]);
    }
    const old = await checkLive(stopped, cloudflare({ [`owner ${ALERTS}`]: () => new Response("<html>") }).f, noWait);
    expect(report(old).code).toBe(1);
  });

  test("alerts that stopped on some devices only are named in the last line of a check that passes; fixed words alone are printed", async () => {
    const at = "2026-12-22T20:00:00.000Z";
    expect(await alertsRun({ stopped: { "Safari on iPhone": at, "private words": at, "Chrome on Mac": "private" } })).toEqual([
      `set up, 2 devices on; stopped on Safari on iPhone at ${at}`, `${PASSED}, but alerts stopped on Safari on iPhone; opening the site there turns them on again`, 0,
    ]);
  });

  test("alerts: Pages' page, or a count that is none, fails", async () => {
    const said = (more: object) => () => Response.json({ v: 1, key: "BPub", on: false, last: [], devices: 2, ...more });
    for (const body of [() => new Response("<html>"), said({ devices: "3 private words" }), said({ devices: -3 }), said({ had: -1 }), said({ devices: 1.5 })])
      expect((await failures({ [`owner ${ALERTS}`]: body }))[0]).toMatch(/not the Worker's answer/);
  });

  test("use counts: the last 7 days' total; Pages' page fails", async () => {
    const lines = await checkLive(S, cloudflare().f, noWait);
    expect(lines.find((l) => l.text.startsWith(`GET ${COUNTS} as the owner`))).toEqual({ ok: true, text: `GET ${COUNTS} as the owner: 12 screens opened in the last 7 days` });
    const some = () => Response.json({ v: 1, days: 7, total: 12, noSignal: { iPhone: 2, Windows: 1, "private words": 4, iPad: "private" } });
    const said = (await checkLive(S, cloudflare({ [`owner ${COUNTS}`]: some }).f, noWait)).find((l) => l.text.startsWith(`GET ${COUNTS} as the owner`));
    expect(said).toEqual({ ok: true, text: `GET ${COUNTS} as the owner: 12 screens opened in the last 7 days; opened with no signal: 2 on iPhone, 1 on Windows` });
    for (const body of [() => new Response("<html>"), () => Response.json({ v: 1, days: 7, total: -1 })]) expect((await failures({ [`owner ${COUNTS}`]: body }))[0]).toMatch(/not the Worker's answer/);
  });

  test("workers.dev must answer, and never as the Worker", async () => {
    const dev = "https://surface-snapshot.example.workers.dev/snapshot";
    expect((await failures({ [dev]: () => Response.json({ error: "x" }, { status: 404, headers: { "cache-control": "private, no-store" } }) }))[0]).toMatch(/answered as the Worker/);
    expect((await failures({ [dev]: () => new Response("ok") }))[0]).toMatch(/answered as the Worker \(200\)/);
  });

  test("the Access applications must be one per hostname, each with its one policy", async () => {
    const extra = [...APPS, { id: "path-app", domain: "surface.example.com/snapshot", policies: [ownerPolicy] }];
    expect(await failures({}, extra)).toEqual(["2 Access applications cover the app hostname, not exactly one"]);
    const wild = [...APPS, { id: "wild", domain: "*.example.com", policies: [ownerPolicy] }];
    expect(await failures({}, wild)).toEqual(["2 Access applications cover the app hostname, not exactly one", "2 Access applications cover the ingest hostname, not exactly one"]);
    const twoPolicies = [{ ...APPS[0], policies: [ownerPolicy, servicePolicy] }, APPS[1]];
    expect(await failures({}, twoPolicies)).toEqual(["the app Access application has 2 policies, not exactly one"]);
    expect(await failures({ [`${API}/access/apps?per_page=100&page=1`]: () => Response.json({ success: false }, { status: 403 }) })).toEqual(["the account's Access applications could not be listed (HTTP 403)"]);
  });
});

describe("one Access application per hostname, on the whole hostname", () => {
  test("none, two, the wrong one, or one on a path are named", () => {
    expect(coverageProblem(APPS, "surface.example.com", S.appAccessId, "app")).toBeNull();
    expect(coverageProblem([], "surface.example.com", S.appAccessId, "app")).toMatch(/0 Access applications/);
    expect(coverageProblem([{ id: "other", domain: "surface.example.com" }], "surface.example.com", S.appAccessId, "app")).toMatch(/not the one named/);
    expect(coverageProblem([{ id: S.appAccessId, domain: "surface.example.com/snapshot" }], "surface.example.com", S.appAccessId, "app")).toMatch(/on a path/);
    expect(coverageProblem([{ id: S.appAccessId, domain: "surface.example.com", self_hosted_domains: ["surface.example.com/x"] }], "surface.example.com", S.appAccessId, "app")).toMatch(/on a path/);
    expect(coverageProblem([{ id: S.appAccessId, destinations: [{ type: "public", uri: "Surface.Example.com/" }] }], "surface.example.com", S.appAccessId, "app")).toBeNull();
    // A sibling hostname that only shares a suffix is not covered.
    expect(coverageProblem([...APPS, { id: "x", domain: "notsurface.example.com" }], "surface.example.com", S.appAccessId, "app")).toBeNull();
  });
});

describe("the two policies, read", () => {
  const owner = (over: Record<string, unknown>) => ({ policies: [{ ...ownerPolicy, ...over }] });
  const service = (over: Record<string, unknown>) => ({ policies: [{ ...servicePolicy, ...over }] });
  test("the app hostname: allow, the owner's email alone", () => {
    expect(ownerPolicyProblem(owner({}), OWNER)).toBeNull();
    expect(ownerPolicyProblem(owner({ include: [{ email: { email: "Owner@Example.com" } }] }), OWNER)).toBeNull();
    expect(ownerPolicyProblem({}, OWNER)).toMatch(/could not be read/);
    expect(ownerPolicyProblem(owner({ decision: "bypass" }), OWNER)).toMatch(/not allow/);
    expect(ownerPolicyProblem(owner({ include: [{ everyone: {} }] }), OWNER)).toMatch(/not one email address/);
    expect(ownerPolicyProblem(owner({ include: [{ email: { email: OWNER } }, { service_token: { token_id: TOKEN_ID } }] }), OWNER)).toMatch(/not exactly one rule/);
    expect(ownerPolicyProblem(owner({ include: [{ email: { email: "other@example.com" } }] }), OWNER)).toMatch(/other than the owner's/);
    expect(ownerPolicyProblem(owner({ exclude: [{ email: { email: "x@example.com" } }] }), OWNER)).toMatch(/exclude/);
    expect(ownerPolicyProblem(owner({ require: [{ country: { country_code: "GB" } }] }), OWNER)).toMatch(/require/);
  });
  test("the ingest hostname: Service Auth, the exporter's service token alone", () => {
    expect(servicePolicyProblem(service({}), TOKEN_ID)).toBeNull();
    expect(servicePolicyProblem(service({ decision: "allow" }), TOKEN_ID)).toMatch(/not non_identity/);
    expect(servicePolicyProblem(service({ include: [{ any_valid_service_token: {} }] }), TOKEN_ID)).toMatch(/not one service token/);
    expect(servicePolicyProblem(service({ include: [{ service_token: { token_id: "another" } }] }), TOKEN_ID)).toMatch(/other than the exporter's/);
    expect(servicePolicyProblem(service({ include: [{ email: { email: OWNER } }] }), TOKEN_ID)).toMatch(/not one service token/);
    expect(servicePolicyProblem({ policies: [servicePolicy, ownerPolicy] }, TOKEN_ID)).toMatch(/2 policies/);
  });
});

describe("Access's refusal, told from anything else", () => {
  test("a redirect to this team's sign-in, or Access's own 401 or 403", () => {
    const app = [TEAM, true, S.appHost, "aud-app-example"] as const, ingest = [TEAM, false, S.ingestHost, "aud-ingest-example"] as const;
    expect(refusalProblem(challenge(), ...app)).toBeNull();
    expect(refusalProblem(serviceRefusal(), ...ingest)).toBeNull();
    expect(refusalProblem(null, ...app)).toBe("no answer");
    expect(refusalProblem(new Response(null, { status: 302, headers: { location: `${TEAM}/elsewhere` } }), ...app)).toMatch(/not to its sign-in/);
    expect(refusalProblem(new Response(null, { status: 302, headers: { location: `https://evil.example.net/cdn-cgi/access/login/${S.appHost}?kid=aud-app-example` } }), ...app)).toBe("302, but not to this team's Access");
    expect(refusalProblem(new Response(null, { status: 404 }), ...app)).toBe("404");
    // Its redirect: exactly the hostname asked for after login/, and exactly one kid, that hostname's own application's.
    expect(refusalProblem(challenge(S.appHost, "aud-app-example"), ...app)).toBeNull();
    for (const [rest, why] of [
      ["other.example.net?kid=aud-app-example", /for another hostname/],
      [`${S.appHost}?kid=aud-ingest-example`, /not for this hostname's application/],
      [`${S.appHost}?redirect_url=%2F`, /no application tag \(kid\)/],
      [`${S.appHost}?kid=`, /no application tag \(kid\)/],
      [`${S.appHost}?kid=aud-app-example&kid=aud-ingest-example`, /more than one application tag/],
      [`${S.appHost}?kid=aud-app-example&kid=aud-app-example`, /more than one application tag/],
      [`${S.appHost}/more?kid=aud-app-example`, /not with one hostname after login\//],
      [`${S.appHost}/?kid=aud-app-example`, /not with one hostname after login\//],
      ["?kid=aud-app-example", /not with one hostname after login\//],
      ["x", /for another hostname/],
    ] as const) {
      const said = refusalProblem(loginTo(rest), ...app);
      expect([rest, said]).toEqual([rest, expect.stringMatching(why)]);
      expect(said).not.toMatch(/other\.example\.net|aud-|surface\.example|https?:/); // no location, hostname or tag in the words
    }
    expect(refusalProblem(challenge(), TEAM, true, S.appHost, null)).toMatch(/could not be read to compare/);
    // With no application read by id (pages.dev), the hostname and that a tag is there still count.
    expect([refusalProblem(challenge("x.surface.pages.dev", "any"), TEAM, true, "x.surface.pages.dev"), refusalProblem(challenge(S.appHost, "any"), TEAM, true, "x.surface.pages.dev")]).toEqual([null, expect.stringMatching(/another hostname/)]);
    // Access's own 403: the hostname asked for and that hostname's own application, or it is not the refusal meant.
    expect(refusalProblem(refusalOf(S.appHost, "aud-app-example"), ...app)).toBeNull();
    expect(refusalProblem(refusalOf(S.ingestHost, "aud-app-example"), ...ingest)).toBe("403 from Access, but not from this hostname's application");
    expect(refusalProblem(refusalOf(S.ingestHost, null), ...ingest)).toBe("403 from Access, but not from this hostname's application");
    expect(refusalProblem(refusalOf(S.appHost, "aud-ingest-example"), ...ingest)).toBe("403 from Access, but for another hostname");
    expect(refusalProblem(new Response("Forbidden", { status: 403, headers: { "cf-access-aud": "aud-ingest-example" } }), ...ingest)).toBe("403, but not from Access");
    // The team's name there is not the hostname: the old comparison, which no real refusal passed.
    expect(refusalProblem(refusalOf("example-team.cloudflareaccess.com"), ...ingest)).toBe("403 from Access, but for another hostname");
    // An application whose tag could not be read proves nothing, and no header's value is ever in the words.
    expect(refusalProblem(serviceRefusal(), TEAM, false, S.ingestHost, null)).toMatch(/could not be read/);
    expect(refusalProblem(refusalOf(S.ingestHost, "a-private-tag"), ...ingest)).not.toContain("a-private-tag");
  });
});

describe("the settings", () => {
  const env = {
    SURFACE_APP_HOST: "Surface.Example.com",
    SURFACE_INGEST_HOST: "ingest.example.com",
    SURFACE_BUILD_ID: "b",
    SURFACE_OWNER_ACCESS_TOKEN: "o",
    SURFACE_OWNER_EMAIL: OWNER,
    SURFACE_ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com/",
    SURFACE_APP_ACCESS_APP_ID: "a",
    SURFACE_INGEST_ACCESS_APP_ID: "i",
    SURFACE_EXPORTER_SERVICE_TOKEN_ID: "t",
    SURFACE_WORKERS_SUBDOMAIN: "w",
    SURFACE_PAGES_PROJECT: "surface",
    SURFACE_CHECK_API_TOKEN: "r",
    CLOUDFLARE_ACCOUNT_ID: "c",
  };
  test("each one is needed, by name only; the hostnames are plain and different; the team domain takes one form", () => {
    const s = settingsFromEnv(env);
    if (Array.isArray(s)) throw new Error("settings refused");
    expect([s.team, s.appHost]).toEqual([TEAM, "surface.example.com"]);
    expect(settingsFromEnv({ ...env, SURFACE_OWNER_EMAIL: " " })).toEqual(["SURFACE_OWNER_EMAIL"]);
    expect(settingsFromEnv({ ...env, SURFACE_INGEST_HOST: "surface.example.com" })).toEqual(["SURFACE_INGEST_HOST (the same as SURFACE_APP_HOST)"]);
    expect(settingsFromEnv({ ...env, SURFACE_APP_HOST: "https://surface.example.com/" })).toEqual(["SURFACE_APP_HOST (not a plain hostname)"]);
    expect(settingsFromEnv({ ...env, SURFACE_PAGES_PROJECT: "" })).toEqual(["SURFACE_PAGES_PROJECT"]);
    expect(settingsFromEnv({ ...env, SURFACE_PAGES_PROJECT: "surface.pages.dev" })).toEqual(["SURFACE_PAGES_PROJECT (not a Pages project name)"]);
    // Alerts stopped on purpose: said with 1 alone, and never needed.
    expect([s.alertsStopped, settingsFromEnv({ ...env, SURFACE_ALERTS_STOPPED: "1" })]).toEqual([false, { ...s, alertsStopped: true }]);
    expect(settingsFromEnv({ ...env, SURFACE_ALERTS_STOPPED: "0" })).toEqual(["SURFACE_ALERTS_STOPPED (1, or left out)"]);
  });
});

describe("round 2 of pull request 109, item 3: each Access policy exactly as narrow as it should be", () => {
  const owner = (over: Record<string, unknown>) => ({ policies: [{ ...ownerPolicy, ...over }] });
  const service = (over: Record<string, unknown>) => ({ policies: [{ ...servicePolicy, ...over }] });
  test("an absent or null exclude and require are none; the API's empty connection rules are none", () => {
    expect(ownerPolicyProblem({ policies: [{ decision: "allow", include: [{ email: { email: OWNER } }] }] }, OWNER)).toBeNull();
    expect(ownerPolicyProblem(owner({ exclude: null, require: null, connection_rules: {} }), OWNER)).toBeNull();
    expect(servicePolicyProblem(service({ exclude: null, require: undefined, connection_rules: null }), TOKEN_ID)).toBeNull();
  });
  test("anything broader fails: a second policy, a second include, any exclude or require, extra rules, a wider include", () => {
    const broader: [string, string | null][] = [
      ["two policies", ownerPolicyProblem({ policies: [ownerPolicy, ownerPolicy] }, OWNER)],
      ["no policy", ownerPolicyProblem({ policies: [] }, OWNER)],
      ["two includes", ownerPolicyProblem(owner({ include: [{ email: { email: OWNER } }, { email: { email: OWNER } }] }), OWNER)],
      ["no include", ownerPolicyProblem(owner({ include: [] }), OWNER)],
      ["an include with two kinds", ownerPolicyProblem(owner({ include: [{ email: { email: OWNER }, everyone: {} }] }), OWNER)],
      ["an email rule with another field", ownerPolicyProblem(owner({ include: [{ email: { email: OWNER, domain: "example.com" } }] }), OWNER)],
      ["an email domain", ownerPolicyProblem(owner({ include: [{ email_domain: { domain: "example.com" } }] }), OWNER)],
      ["an email list", ownerPolicyProblem(owner({ include: [{ email_list: { id: "x" } }] }), OWNER)],
      ["everyone", ownerPolicyProblem(owner({ include: [{ everyone: {} }] }), OWNER)],
      ["an exclude", ownerPolicyProblem(owner({ exclude: [{ ip: { ip: "192.0.2.0/24" } }] }), OWNER)],
      ["an exclude that is not a list", ownerPolicyProblem(owner({ exclude: { ip: "x" } }), OWNER)],
      ["a require", ownerPolicyProblem(owner({ require: [{ email: { email: OWNER } }] }), OWNER)],
      ["extra connection rules", ownerPolicyProblem(owner({ connection_rules: { ssh: { usernames: ["x"] } } }), OWNER)],
      ["the app policy as Service Auth", ownerPolicyProblem(owner({ decision: "non_identity" }), OWNER)],
      ["the ingest policy as Allow", servicePolicyProblem(service({ decision: "allow" }), TOKEN_ID)],
      ["the ingest policy as Bypass", servicePolicyProblem(service({ decision: "bypass" }), TOKEN_ID)],
      ["any valid service token", servicePolicyProblem(service({ include: [{ any_valid_service_token: {} }] }), TOKEN_ID)],
      ["a service token rule with another field", servicePolicyProblem(service({ include: [{ service_token: { token_id: TOKEN_ID, other: "x" } }] }), TOKEN_ID)],
      ["the exporter's token and another", servicePolicyProblem(service({ include: [{ service_token: { token_id: TOKEN_ID } }, { service_token: { token_id: "another" } }] }), TOKEN_ID)],
      ["an ingest exclude", servicePolicyProblem(service({ exclude: [{ service_token: { token_id: "another" } }] }), TOKEN_ID)],
      ["an ingest require", servicePolicyProblem(service({ require: [{ any_valid_service_token: {} }] }), TOKEN_ID)],
      ["a second ingest policy", servicePolicyProblem({ policies: [servicePolicy, { ...servicePolicy, include: [{ everyone: {} }] }] }, TOKEN_ID)],
    ];
    for (const [what, problem] of broader) expect([what, typeof problem]).toEqual([what, "string"]);
  });
  test("the live check fails on a broader policy read through the API", async () => {
    const wide = [{ ...APPS[0], policies: [{ ...ownerPolicy, include: [{ email_domain: { domain: "example.com" } }] }] }, APPS[1], APPS[2]];
    expect(await failures({}, wide)).toEqual(["the app Access policy's include is not one email address"]);
    const extra = [APPS[0], { ...APPS[1], policies: [{ ...servicePolicy, require: [{ any_valid_service_token: {} }] }] }, APPS[2]];
    expect(await failures({}, extra)).toEqual(["the ingest Access policy has require rules"]);
  });
});

describe("round 2 of pull request 109, item 4: a blank or mismatched hostname setting fails the live check", () => {
  const SETTINGS = `${API}/workers/scripts/surface-snapshot/settings`;
  const withBindings = (b: unknown) => ({ [SETTINGS]: () => Response.json({ success: true, result: { bindings: b } }) });
  const without = (name: string) => BINDINGS.filter((b) => b.name !== name);
  const swap = (name: string, text: string) => BINDINGS.map((b) => (b.name === name ? { ...b, text } : b));

  test("both set and naming the two hostnames passes (a trailing slash or case aside)", () => {
    expect(hostSettingsProblems(BINDINGS, S.appHost, S.ingestHost)).toEqual([]);
    expect(hostSettingsProblems(swap("APP_ORIGIN", "https://Surface.Example.com/"), S.appHost, S.ingestHost)).toEqual([]);
  });

  test("blank, missing, mismatched, a secret or unreadable: each fails by name", async () => {
    for (const [b, want] of [
      [without("INGEST_HOSTNAME"), /^the Worker's INGEST_HOSTNAME is not set \(blank\): .* uploads stop$/],
      [swap("INGEST_HOSTNAME", ""), /^the Worker's INGEST_HOSTNAME is blank: .* uploads stop$/],
      [swap("INGEST_HOSTNAME", "ingest.example.org"), /^the Worker's INGEST_HOSTNAME is "ingest\.example\.org", not "ingest\.example\.com"/],
      [swap("APP_ORIGIN", " "), /^the Worker's APP_ORIGIN is blank/],
      [swap("APP_ORIGIN", "https://other.example.com"), /^the Worker's APP_ORIGIN is "https:\/\/other\.example\.com", not "https:\/\/surface\.example\.com"/],
      [[...without("APP_ORIGIN"), { type: "secret_text", name: "APP_ORIGIN" }], /^the Worker's APP_ORIGIN is not the one plain-text setting/],
    ] as const) {
      const f = await failures(withBindings(b));
      expect([f.length, f[0]]).toEqual([1, expect.stringMatching(want)]);
    }
    expect(await failures(withBindings(without("APP_ORIGIN").filter((x) => x.name !== "INGEST_HOSTNAME")))).toHaveLength(2);
    expect(await failures(withBindings(null))).toEqual(["the Worker's settings could not be read"]);
    expect(await failures({ [SETTINGS]: () => Response.json({ success: false }, { status: 403 }) })).toEqual([
      "the Worker's settings could not be read (HTTP 403), so whether its hostname settings are blank is unknown",
    ]);
  });

  test("the owner's digest must be the Worker's answer: Pages' page, the Worker's plain 404 or a refusal fail", async () => {
    const D = "https://surface.example.com/snapshot/digest";
    const ws = { "cache-control": "private, no-store" };
    expect(await digestProblem(workerDigest())).toBeNull();
    expect(await digestProblem(Response.json({ error: "no snapshot yet" }, { status: 404, headers: ws }))).toBeNull();
    for (const [res, want] of [
      [() => new Response("<!doctype html><title>Surface</title>", { headers: { "content-type": "text/html" } }), /Pages served it, so the Worker's route does not take \/snapshot\/digest/],
      [() => new Response("not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", ...ws } }), /the Worker does not serve this hostname \(its APP_ORIGIN names another, or is blank\)/],
      [() => Response.json({ error: "an Access assertion for another application" }, { status: 403, headers: ws }), /the Worker answered 403 \(an Access assertion for another application\)/],
      [() => Response.json({ error: "the Worker's Access settings are not configured: INGEST_HOSTNAME is blank" }, { status: 503, headers: ws }), /answered 503/],
      [() => Response.json({ digest: "x" }), /not the Worker's answer/],
    ] as const) {
      const f = await failures({ [`owner ${D}`]: res });
      expect([f.length, f[0]]).toEqual([1, expect.stringMatching(want)]);
      expect(f[0]).toStartWith(`GET ${D} as the owner: `);
    }
    expect(await digestProblem(null)).toBe("no answer");
  });
});

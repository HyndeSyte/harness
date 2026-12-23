// Cain 0.35.7: the card that turns a site dry run on. Root's feed asks for it on root's socket; only the owner's own tap
// on the card for the dry run the feed is waiting on writes the feed's enabled file. Invented values only.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAIN_ROUTES, ROOT_ROUTES, routeAllowed, SPECIALIST_ROUTES } from "../rootfs/opt/cain/link/auth";
import { FEED_BACK, FEED_LABEL, FEED_REPLACED, FEED_STALE, FEED_STALE_TAP } from "../rootfs/opt/cain/link/core";
import { feedEnable } from "../rootfs/opt/cain/link/feedtap";
import { linkRoutes, ROOT_SOCK_MODE, rootFetch, serveRoot } from "../rootfs/opt/cain/link/http";
import { ROOT_SOCK, rootSock } from "../rootfs/opt/cain/link/sock";
import { rig, BOT, DM, OWNER } from "./link-rig";

const A = "a1b2c3d4e5f60718", B = "0f1e2d3c4b5a6978", N = [212, 9, 5, 198, 3, 2];
const ME = { uid: process.getuid!(), gid: process.getgid!() };
// A rig whose link keeps taps in a feed folder of its own, as main.ts wires it.
function feedRig() {
  const dir = mkdtempSync(join(tmpdir(), "feed-card-"));
  const r = rig({ extra: { enableFeed: (id: string) => feedEnable(dir, id, ME) } });
  // Round 3, point 1: the feed's pending file names the run's token (the card's) and its dry run id.
  const pending = (id: string, dry = id) => writeFileSync(join(dir, "pending"), `${id} ${dry}\n`);
  const enabled = () => (existsSync(join(dir, "enabled")) ? readFileSync(join(dir, "enabled"), "utf8") : null);
  return { r, dir, pending, enabled };
}

describe("the site feed's dry run card", () => {
  test("one card in the link's own words from six whole numbers, one button; not twice; none while stopped; nothing else taken", async () => {
    const { r } = feedRig();
    const out = await r.link.feedCard(A, N);
    expect(out.status).toBe("posted");
    expect(r.msg(out.message!).content).toBe("**Your site is paused: turn the new filter run on?**\nOf 212 rows, 198 would go up and 14 stay home (9 for a private term, 5 for an unknown or name-like word)."
      + " Of those going up, 3 pass only through the large word list and 2 only through your allow list. Your site stays as it is until you tap.");
    expect(r.buttons(out.message!)).toEqual([FEED_LABEL]);
    expect(r.ids(out.message!)).toEqual([`k:feed-on:${A}`]);
    expect(await r.link.feedCard(A, N)).toEqual({ status: "open", message: out.message! });
    expect(r.posts()).toBe(1);
    for (const [id, n] of [["../../etc", N], [A.toUpperCase(), N], [A, [1, 2, 3]], [A, [1, 2, 3, 4, 5, "6; rm"]], [A, [1, 2, 3, 4, 5, -1]], [A, "many"], [7, N]] as [unknown, unknown][])
      await expect(r.link.feedCard(id, n)).rejects.toThrow(/dry run/);
    const s = feedRig(); s.r.stop.stopped = true;
    expect((await s.r.link.feedCard(A, N)).status).toBe("stopped");
    expect(s.r.posts()).toBe(0);
  });
  test("0.35.8 round 1, point 5: the card's total is every row left out, other included; counts that don't add up are refused", async () => {
    const { r } = feedRig();
    const out = await r.link.feedCard(A, [212, 9, 5, 180, 0, 0]);
    expect(r.msg(out.message!).content).toContain("Of 212 rows, 180 would go up and 32 stay home (9 for a private term, 5 for an unknown or name-like word, 18 for another reason, such as a row skipped or with no line yet).");
    for (const n of [[212, 9, 5, 199, 0, 0], [10, 11, 0, 0, 0, 0], [10, 0, 0, 5, 6, 0], [10, 0, 0, 5, 0, 6]])
      await expect(r.link.feedCard(B, n)).rejects.toThrow(/don't add up/);
    expect(r.posts()).toBe(1);
  });
  test("0.35.8 round 2, point 4: a dry run from before 0.35.8 names words and other reasons together, never 0 for words", async () => {
    const { r } = feedRig();
    // Its notice's numbers: the third count is word and other together, put in as other.
    const root = rootFetch({ link: r.link, toHarness: async () => true });
    const res = await root(new Request("http://link/feed-dry", { method: "POST", body: JSON.stringify({ id: A, n: [212, 9, 0, 180, 0, 0], mixed: true }) }));
    const out = await res.json() as { status: string; message: string };
    expect(out.status).toBe("posted");
    expect(r.msg(out.message).content).toContain("Of 212 rows, 180 would go up and 32 stay home (9 for a private term, 23 for an unknown word or another reason).");
    expect(r.msg(out.message).content).not.toContain("0 for an unknown");
  });
  test("0.35.8 round 1, point 5: two overlapping calls never leave two live cards", async () => {
    const { r } = feedRig();
    const [a, b] = await Promise.all([r.link.feedCard(A, N), r.link.feedCard(B, N)]);
    expect([a.status, b.status]).toEqual(["posted", "posted"]);
    const live = Object.values(r.state().messages).filter((m) => m.feedDry && !m.outcome);
    expect(live.map((m) => m.feedDry!.id)).toEqual([B]);
    expect(r.buttons(a.message!)).toEqual([]);
    const [c, d] = await Promise.all([r.link.feedCard(A, N), r.link.feedCard(undefined, undefined, "replaced")]);
    expect([c.status, d.status]).toEqual(["posted", "retired"]);
    expect(Object.values(r.state().messages).filter((m) => m.feedDry && !m.outcome)).toEqual([]);
  });
  test("his tap writes exactly that id, once: the card says so and loses its button, and a second tap is dead", async () => {
    const { r, pending, enabled } = feedRig();
    const out = await r.link.feedCard(A, N);
    pending(A);
    expect(await r.tap(r.msg(out.message!), `k:feed-on:${A}`)).toBe("feed on");
    expect(enabled()).toBe(`${A} ${A}\n`);
    expect(r.msg(out.message!).content).toContain("Turned on. Your site updates within a few minutes.");
    expect(r.buttons(out.message!)).toEqual([]);
    expect(r.state().messages[out.message!].outcome).toBe("answered");
    pending(B);
    expect(await r.tap(r.msg(out.message!), `k:feed-on:${A}`)).toMatch(/^dead/);
    expect(enabled()).toBe(`${A} ${A}\n`);
  });
  test("a stale card turns nothing on: the feed waits on another dry run, on none, or its pending file is a link", async () => {
    for (const how of ["another", "none", "link"]) {
      if (how === "link" && process.platform === "win32") continue;   // no O_NOFOLLOW there; the App runs on Linux
      const { r, dir, pending, enabled } = feedRig();
      const out = await r.link.feedCard(A, N);
      if (how === "another") pending(B);
      if (how === "link") { writeFileSync(join(dir, "elsewhere"), `${A} ${A}\n`); try { symlinkSync(join(dir, "elsewhere"), join(dir, "pending")); } catch { continue; } }
      expect(await r.tap(r.msg(out.message!), `k:feed-on:${A}`)).toBe(`dead: ${FEED_STALE}`);
      expect(enabled()).toBeNull();
      expect(r.buttons(out.message!)).toEqual([]);
      expect(r.state().messages[out.message!].outcome).toBe("replaced");
    }
    const d = mkdtempSync(join(tmpdir(), "feed-card-"));
    writeFileSync(join(d, "pending"), "not-an-id\n");
    expect(feedEnable(d, "not-an-id", ME)).toEqual({ ok: false, why: FEED_STALE });
    expect(existsSync(join(d, "enabled"))).toBe(false);
  });
  test("a newer dry run replaces the card, and the site updating again retires it: the old button is off and dead", async () => {
    const { r, pending, enabled } = feedRig();
    const a = await r.link.feedCard(A, N);
    const b = await r.link.feedCard(B, N);
    pending(B);
    expect(r.buttons(a.message!)).toEqual([]);
    expect(r.state().messages[a.message!].outcome).toBe("replaced");
    expect(await r.tap(r.msg(a.message!), `k:feed-on:${A}`)).toMatch(/^dead/);
    // The old card's button id pressed on the new card is not the new card's button.
    expect(await r.tap(r.msg(b.message!), `k:feed-on:${A}`)).not.toBe("feed on");
    expect(enabled()).toBeNull();
    expect((await r.link.feedCard()).status).toBe("retired");
    expect(r.buttons(b.message!)).toEqual([]);
    expect(await r.tap(r.msg(b.message!), `k:feed-on:${B}`)).toMatch(/^dead/);
    expect(enabled()).toBeNull();
  });
  test("only his own tap counts: not another user's, not one outside his DM, not on an edited card, not while stopped", async () => {
    const { r, pending, enabled } = feedRig();
    const out = await r.link.feedCard(A, N);
    pending(A);
    const msg = r.msg(out.message!);
    expect(await r.tap(msg, `k:feed-on:${A}`, { user: { id: "7777" } })).toMatch(/^refused/);
    expect(await r.tap(msg, `k:feed-on:${A}`, { channel_id: "6262" })).toMatch(/^refused/);
    expect(await r.tap({ ...msg, content: `${msg.content} Of 1 rows` }, `k:feed-on:${A}`)).toBe("refused: card was changed after it was posted");
    const it = (user: string) => ({ type: 3, id: "11", token: "t", application_id: BOT, channel_id: DM, user: { id: user }, data: { custom_id: `k:feed-on:${A}` }, message: msg });
    expect(await (r.link as any).feedTap(it("7777"), out.message!)).toBe("refused: not the owner");
    r.stop.stopped = true;
    expect(await r.tap(msg, `k:feed-on:${A}`)).toBe("refused: stopped");
    expect(enabled()).toBeNull();
    expect(r.buttons(out.message!)).toEqual([FEED_LABEL]);
    r.stop.stopped = false;
    expect(await r.tap(msg, `k:feed-on:${A}`)).toBe("feed on");
    expect(enabled()).toBe(`${A} ${A}\n`);
  });
  test("the assistant can neither ask for the card nor retire it: the route is root's alone, and no link without the feed folder turns anything on", async () => {
    expect(ROOT_ROUTES.has("/feed-dry")).toBe(true);
    expect([CAIN_ROUTES.has("/feed-dry"), SPECIALIST_ROUTES.has("/feed-dry")]).toEqual([false, false]);
    for (const who of ["cain", "specialist", "none"] as const) expect(routeAllowed(who, "/feed-dry")).toBe(false);
    const { r, enabled } = feedRig();
    const routes = linkRoutes({ link: r.link, toHarness: async () => true });
    const post = (caller: "cain" | "specialist" | "root", body: object) => {
      const raw = JSON.stringify(body);
      return routes(new Request("http://link/feed-dry", { method: "POST", body: raw }), new URL("http://link/feed-dry"), caller, raw);
    };
    expect((await post("cain", { id: A, n: N })).status).toBe(403);
    expect((await post("specialist", {})).status).toBe(403);
    expect(r.posts()).toBe(0);
    expect(await (await post("root", { id: A, n: N })).json()).toMatchObject({ status: "posted" });
    expect((await post("root", { id: "x", n: N })).status).toBe(400);
    expect(enabled()).toBeNull();
    const bare = rig();
    const out = await bare.link.feedCard(A, N);
    expect(await bare.tap(bare.msg(out.message!), `k:feed-on:${A}`)).toBe("refused");
    expect(bare.buttons(out.message!)).toEqual([FEED_LABEL]);
  });
  // Review round 1, point 4.
  test("a card the feed retires as replaced says so; one retired as the site updates says that; a tap on either writes nothing and says why", async () => {
    for (const [why, words] of [["replaced", FEED_REPLACED], [undefined, FEED_BACK]] as const) {
      const { r, pending, enabled } = feedRig();
      const out = await r.link.feedCard(A, N);
      pending(A);
      expect((await r.link.feedCard(undefined, undefined, why)).status).toBe("retired");
      expect(r.buttons(out.message!)).toEqual([]);
      expect(r.msg(out.message!).content).toContain(words);
      expect(await r.tap(r.msg(out.message!), `k:feed-on:${A}`)).toMatch(/^dead/);
      expect(enabled()).toBeNull();
      expect(JSON.stringify(r.ephemerals().at(-1))).toContain(why ? FEED_STALE_TAP : "");
    }
    // Replaced by a newer card, the old one's words say so too.
    const { r } = feedRig();
    const a = await r.link.feedCard(A, N);
    await r.link.feedCard(B, N);
    expect(r.msg(a.message!).content).toContain(FEED_REPLACED);
  });
  test("a tap on a card whose run is no longer the one waiting is told so, in words, and nothing is written", async () => {
    const { r, pending, enabled } = feedRig();
    const out = await r.link.feedCard(A, N);
    pending(B);
    expect(await r.tap(r.msg(out.message!), `k:feed-on:${A}`)).toBe(`dead: ${FEED_STALE}`);
    expect(JSON.stringify(r.ephemerals().at(-1))).toContain(FEED_STALE_TAP);
    expect(r.msg(out.message!).content ?? "").not.toContain("Turned on");
    expect(enabled()).toBeNull();
  });
  // Review round 1, point 5.
  test("root's feed queues its line for Cain through the link's relay: taken, it says ok; a failed append says so", async () => {
    expect(ROOT_ROUTES.has("/relay")).toBe(true);
    expect(CAIN_ROUTES.has("/relay")).toBe(false);
    const { r } = feedRig();
    const routes = linkRoutes({ link: r.link, toHarness: async () => true });
    const post = async (caller: "cain" | "root", text: string) => {
      const raw = JSON.stringify({ text });
      return routes(new Request("http://link/relay", { method: "POST", body: raw }), new URL("http://link/relay"), caller, raw);
    };
    expect((await post("cain", "a line")).status).toBe(403);
    expect(await (await post("root", "His site has not updated")).json()).toEqual({ status: "ok" });
    expect(r.relayed).toEqual(["His site has not updated"]);
    r.relayFail.n = 1;
    expect(await (await post("root", "again")).json()).toMatchObject({ status: "error" });
    expect(r.relayed).toEqual(["His site has not updated"]);
  });
  // Review round 2, point 6: the feed's own call (curl on root's socket) through the link's real route.
  test("the feed's linkRelay through the real /relay route on a socket: true when the link took the line, false when it didn't", async () => {
    if (process.platform === "win32") return;
    const { r, dir } = feedRig();
    const sock = join(dir, "link.sock");
    const srv = Bun.serve({ unix: sock, fetch: rootFetch({ link: r.link, toHarness: async () => true }) });
    const relay = async () => {
      const p = Bun.spawn(["bun", "-e", `import { linkRelay } from ${JSON.stringify(join(import.meta.dir, "..", "rootfs", "opt", "cain", "feed", "main.ts"))}; console.log(linkRelay("His site has not updated"))`],
        { env: { ...process.env, CAIN_LINK_SOCK: sock }, stdout: "pipe" });
      await p.exited;
      return (await new Response(p.stdout).text()).trim();
    };
    try {
      expect(await relay()).toBe("true");
      expect(r.relayed).toEqual(["His site has not updated"]);
      r.relayFail.n = 1;
      expect(await relay()).toBe("false");
    } finally { srv.stop(true); }
  });
  // Cain 0.35.10, point 5: main.ts serves root's socket through serveRoot, at the path the feed's linkRelay and linkCard post
  // to (both from sock.ts rootSock), closed to all but root; a line the feed relays through that very wiring is queued.
  test("main.ts binds rootFetch to root's real socket, at the path and mode the feed's linkRelay calls", async () => {
    const OPT = join(import.meta.dir, "..", "rootfs", "opt", "cain");
    const main = readFileSync(join(OPT, "link", "main.ts"), "utf8"), feed = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    expect([ROOT_SOCK, rootSock({}), rootSock({ CAIN_LINK_SOCK: "/x/y.sock" }), ROOT_SOCK_MODE]).toEqual(["/run/cain/link.sock", "/run/cain/link.sock", "/x/y.sock", 0o600]);
    expect(main).toContain("const LINK_SOCK = rootSock();");
    expect(main).toContain("serveRoot(routeDeps, MAX_BODY, LINK_SOCK);");
    expect(main).not.toContain("unix: LINK_SOCK");
    expect(feed).toContain("export function linkPost(path: string, body: object, sock = rootSock()): string | null {");
    if (process.platform === "win32") return;
    const { r, dir } = feedRig();
    const sock = join(dir, "run", "link.sock");
    mkdirSync(join(dir, "run"));
    writeFileSync(sock, "left from an earlier start");
    const srv = serveRoot({ link: r.link, toHarness: async () => true }, 16_384, rootSock({ CAIN_LINK_SOCK: sock }));
    try {
      const f = statSync(sock);
      expect([f.isSocket(), f.mode & 0o777]).toEqual([true, 0o600]);
      const p = Bun.spawn(["bun", "-e", `import { linkRelay } from ${JSON.stringify(join(OPT, "feed", "main.ts"))}; console.log(linkRelay("His site has not updated"))`],
        { env: { ...process.env, CAIN_LINK_SOCK: sock }, stdout: "pipe" });
      await p.exited;
      expect([(await new Response(p.stdout).text()).trim(), r.relayed]).toEqual(["true", ["His site has not updated"]]);
    } finally { srv.stop(true); }
  });
  test("point 7: a link not running as root keeps his tap: the enabled file is its own user's, 0644", () => {
    const dir = mkdtempSync(join(tmpdir(), "feed-card-"));
    writeFileSync(join(dir, "pending"), `${A} ${A}\n`);
    expect(feedEnable(dir, A)).toEqual({ ok: true, why: "" });
    const f = statSync(join(dir, "enabled"));
    expect([f.uid, f.mode & 0o7777]).toEqual([process.getuid!(), 0o644]);
  });
});

// Cain 0.35.7 (link/installs.ts) with the real Keeper, from an empty one.
import { expect, test } from "bun:test";
import { sign as edSign } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Keeper, keyFp, POLL_MS } from "../../keeper/rootfs/opt/keeper/core.ts";
import { InstallWatch, WATCH_MS } from "../../keeper/rootfs/opt/keeper/install.ts";
import { holdMark } from "../../keeper/rootfs/opt/keeper/main.ts";
import { REPORT_APPS } from "../../keeper/rootfs/opt/keeper/report.ts";
import { handle } from "../../keeper/rootfs/opt/keeper/server.ts";
import { CALL_MS, CHANGED, HEAD_LOST, HOLD_APPS, NOT_OWN } from "../rootfs/opt/cain/link/installs";
import { RESUME, STOP } from "../rootfs/opt/cain/link/core";
import { MIN, PR, rig, SHA1, SHA2, SHIP_KEYS, SHIP_PUB } from "./link-rig";

const H = "0fcc2575_harness", CAIN = "0fcc2575_cain", TOK = "cain-test-token-01", CID = `k:hold:${H}`;
const opts = { watch: [CAIN], report: [`${H}:8098`], tokens: [`${CAIN}=${TOK}`], ship_public_key: SHIP_PUB };
const rep = (version: string) => ({ format: 1, app: "harness", version, build: "ab".repeat(8), status: "ok", invariants: {} });

async function both(o: { own?: boolean; old?: boolean } = {}) {
  const f = { own: o.own ?? true, down: false, fail: 0, lost: 0, stops: false, signed: [] as any[], before: null as null | (() => unknown), version: "0.29.0", answer: rep("0.29.0") as unknown };
  const logs: string[] = [], call = async (path: string, body: any) => {
    const word = body?.do === "word";
    if (word && f.before) { const go = f.before; f.before = null; await go(); }
    if (f.down) return null;
    if (f.fail) return { status: f.fail, body: {} };
    if (f.stops) r.stop.stopped = true;
    if (o.old) return { status: 404, body: {} };
    const a = await handle(k, new Request(`http://keeper${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${TOK}` }, body: body && JSON.stringify(body) }), "172.30.33.5", () => {});
    return word && f.lost-- > 0 ? null : { status: a.status, body: await a.json() };
  };
  const sign = (d: Buffer) => { f.signed.push(JSON.parse(Buffer.from(`${d}`.split(".")[1], "base64url").toString())); return edSign(null, d, SHIP_KEYS.privateKey); };
  const r = rig({ facts: true, extra: { installs: { call, sign, own: () => f.own } } }), now = () => r.t.now;
  const k: Keeper = new Keeper({ now, version: "0.4.0", self: "k", log: (l: string) => logs.push(l), options: () => opts, save: () => true } as any, null);
  k.useOptions(opts); k.hold.file = holdMark(mkdtempSync(`${tmpdir()}/pause-link-`)); k.start(); k.hold.mono = now;
  k.keyCode(); k.keyConfirm(keyFp(SHIP_PUB), /key-confirm: ([0-9a-f]+) /.exec(logs.findLast((l) => l.startsWith("one-time code for key-confirm"))!)![1]);
  const w = new InstallWatch({ now, mono: now, alert: () => ({ url: "https://hc.example/x", why: "" }), info: async () => ({ version: f.version, state: "started" }), read: async () => f.answer, ping: async () => true,
    hold: k.hold, recs: () => (k.st.installs ??= {}), save: () => { k.save(); }, log: () => {}, name: () => "Harness" });
  const poll = async (n = 1) => { while (n--) { r.t.now += POLL_MS; k.heartbeat(); await w.poll({ [H]: 8098 }); } };
  await poll();
  return { r, f, k, view: () => k.hold.view(H, "", "").body as any, look: () => r.link.holdsLook(), said: () => r.ephemerals().at(-1)?.content,
    breaks: async (version: string) => { f.version = version; f.answer = null; await poll(WATCH_MS / POLL_MS + 2); },
    cards: () => Object.entries(r.state().messages).filter(([, m]) => m.hold && !m.outcome).map(([id]) => id),
    ship: async (head = SHA1) => {
      r.github.facts = { head, commits: 1, files: 1, areas: [], bumps: [{ app: "Harness", version: "0.29.9" }] };
      return r.msg((await r.link.ship({ text: "Harness 0.1.1 is a small fix.", item: "none", pr: PR, head }) as any).message);
    },
    press: (id: string, cid = CID, over = {}) => r.tap(r.msg(id), cid, over),
    on: () => { (k.st.hold!.taps ??= {}).alone = 1; },
    yes: async (c: any, i = 0) => { await r.tap(c, c.components[0].components[i].custom_id); await r.link.headTold; } };
}
async function bad(o = {}) { const b = await both(o); b.on(); await b.breaks("0.29.1"); await b.look(); return b; }

test("from empty: nothing shown or signed; only a Ship tap names its head", async () => {
  const b = await both(); await b.look(); const c = await b.ship(); await b.yes(await b.ship(), 1);
  expect([b.cards(), b.f.signed]).toEqual([[], []]); expect(c.content).not.toContain("without your tap");
  await b.yes(await b.ship()); expect(b.f.signed.length).toBe(1); expect(b.k.st.hold!.named).toEqual([{ app: H, version: "0.29.9", head: SHA1 }]);
  expect(b.view()).toMatchObject({ auto: false, alone: false }); expect(Object.keys(HOLD_APPS)).toEqual([...REPORT_APPS.keys()]);
});
test("Keeper down, or failing, at a Ship tap: the same word goes again, for 2 hours, then one line", async () => {
  for (const back of [true, false]) for (const fail of [0, 503]) {
    const b = await both(); await b.look(); b.f.down = !fail; b.f.fail = fail; await b.yes(await b.ship()); await b.look(); b.r.restart(); const n = b.r.posts();
    if (back) { b.f.down = false; b.f.fail = 0; } else b.r.later(121 * MIN); await b.look(); await b.look(); expect(b.f.signed.length).toBe(1);
    expect([b.k.st.hold!.named.length, b.r.posts() - n]).toEqual(back ? [1, 0] : [0, 1]);
  }
});
test("one head is kept per version: the newest tap's; a Stop drops it; a refusal is one line", async () => {
  const b = await both(), heads = () => b.k.st.hold!.named.map((n) => n.head); await b.look(); b.f.down = true; await b.yes(await b.ship()); await b.yes(await b.ship());
  let n = b.r.posts(); b.r.later(121 * MIN); await b.look(); expect(b.r.posts() - n).toBe(1);
  await b.yes(await b.ship()); b.f.down = false; await b.yes(await b.ship(SHA2)); await b.look(); expect(heads()).toEqual([SHA2]);
  b.f.down = true; const c = await b.ship(); await b.yes(c); b.r.later(MIN); await b.r.tap(c, STOP); b.f.down = false; n = b.r.posts(); await b.look(); expect(heads()).toEqual([SHA2]); expect(b.r.posts()).toBe(n);
  const e = await both(); await e.look(); (e.r.link as any).holds.enroll = "0".repeat(16); const s = await e.ship(); n = e.r.posts(); await e.yes(s); expect(e.r.last().content).toBe(HEAD_LOST); expect(e.r.posts() - n).toBe(1);
});
test("a pause while no-tap installs are off: a line, no card; on, a card", async () => {
  const b = await both(); await b.breaks("0.29.1"); await b.look(); expect([b.cards(), b.r.posts()]).toEqual([[], 0]);
  expect((await b.ship()).content).toContain("Such installs are off anyway, so there is nothing to do.");
  b.on(); await b.look(); expect(b.cards().length).toBe(1); b.k.hold.tell({ do: "ask" }); await b.look(); expect(b.cards()).toEqual([]);
});
test("a bad install: one card, a line on the Ship card, and his tap ends it once", async () => {
  const b = await bad(), [id] = b.cards(); b.r.restart(); b.r.later(6 * MIN); await b.look(); expect(b.cards()).toEqual([id]);
  expect(b.r.msg(id).content).toMatch(/^Installs of Harness without your tap are paused \(first seen Nov 11, 8:\d\d AM\): 0\.29\.1 didn't work after its install: it doesn't answer\. Your tap below ends that\./);
  expect((await b.ship()).content).toContain("it doesn't answer. Your Ship tap installs as always and doesn't end this;");
  expect(await b.press(id)).toBe("keeper told"); expect(b.view()).toMatchObject({ paused: false, auto: false });
  expect(b.r.msg(id).content).toEndWith("Done: Keeper has it."); expect(b.r.buttons(id)).toEqual([]);
  expect(await b.press(id)).toStartWith("dead"); await b.look(); expect([b.cards(), b.f.signed.length]).toEqual([[], 1]);
});
test("nothing but his own Discord tap on the link's own card signs", async () => {
  const b = await bad(), [id] = b.cards(), msg = b.r.msg(id);
  for (const over of [{ user: { id: "7777" } }, { channel_id: "1" }, { message: { ...msg, content: "Lunch?" } }, { message: { ...msg, id: b.r.snowflake() } }]) await b.press(id, CID, over);
  await b.press(id, "k:hold:alone"); await (b.r.link as any).holdTap({ site: {}, message: msg }, id, { slot: H, shown: "" });
  await b.r.link.notice(CID); b.r.link.relayLine(CID); await b.look(); expect(b.f.signed).toEqual([]); expect(b.view().paused).toBe(true);
  const src = (p: string) => readFileSync(`${import.meta.dir}/../rootfs/opt/cain/link/${p}`, "utf8");
  expect(src("http.ts")).not.toMatch(/hold(Tap|sLook)|keeperToggle|installs/); expect(src("main.ts")).toContain('own: () => process.env.LINK_MODE === "own" && runMode() === "own"');
});
test("not his own user: never signed, and he sees why; his Stop still counts", async () => {
  const b = await bad(), [id] = b.cards(); b.f.own = false; await b.press(id); expect(b.said()).toContain(NOT_OWN);
  const c = await b.ship(); expect(c.content).toContain(`Your tap can't end this now: ${NOT_OWN}.`); await b.yes(c);
  await b.press(id, STOP); expect(b.view().stop).toBe("stopped"); expect(b.f.signed).toEqual([]);
  const e = await both({ own: false }); await e.look(); expect((await e.ship()).content).toContain(`stay off: ${NOT_OWN}.`);
});
test("a state that changed, even under his tap, isn't loosened", async () => {
  const b = await bad(), [id] = b.cards(); await b.breaks("0.29.2"); await b.press(id); expect(b.said()).toBe(CHANGED); expect(b.f.signed).toEqual([]);
  await b.look(); const [next] = b.cards(); expect(b.r.msg(next).content).toContain("0.29.2 didn't work");
  b.f.before = () => b.breaks("0.29.3"); expect(await b.press(next)).toBe("refused"); expect(b.view().paused).toBe(true);
  await b.look(); const n = b.f.signed.length; b.f.stops = true; await b.press(b.cards()[0]); expect(b.f.signed.length).toBe(n);
});
test("Stop and Turn back on reach Keeper; one it missed is told, or asked for, later", async () => {
  const b = await both(); b.on(); const c = await b.ship(), stop = () => b.view().stop, on = () => b.r.tap(b.r.last(), RESUME); await b.look(); b.r.harnessDown.down = true;
  await b.r.tap(c, STOP); expect(b.f.signed.at(-1).say).toBe("stop"); expect(stop()).toBe("stopped"); await on(); expect(stop()).toBe("running");
  b.f.down = true; await b.r.tap(c, STOP); const n = b.f.signed.length; b.f.down = false; await b.look(); expect(stop()).toBe("stopped"); expect(b.f.signed.length).toBe(n);
  b.f.down = true; await on(); expect(b.said()).toContain("Keeper still keeps your Stop"); b.f.down = false; await b.look();
  expect(await b.press(b.cards()[0], "k:hold:running")).toBe("keeper told"); expect(stop()).toBe("running");
  b.f.before = on; await b.r.tap(c, STOP); expect([b.r.stop.stopped, stop()]).toEqual([false, "running"]);
});
test("Keeper down, slow, older or not confirmed: one line in time, and a retry is safe", async () => {
  const b = await bad(), [id] = b.cards(); expect(2 * 4 * CALL_MS).toBeLessThan(MIN);
  b.f.down = true; await b.press(id); expect(b.said()).toBe("Not done: Keeper didn't answer. The card is still up, so you can tap it again.");
  b.f.down = false; b.f.lost = 1; expect(await b.press(id)).toBe("keeper told"); expect(b.view().paused).toBe(false);
  const m = await bad(), [on] = m.cards(); await (m.r.link as any).loosen(H, m.r.state().messages[on].hold!.shown); m.r.restart(); await m.look(); expect(m.r.msg(on).content).toEndWith("so its button no longer does anything.");
  const u = await bad(); u.k.st.pinnedKey = null as any; await u.press(u.cards()[0]); expect(u.said()).toContain("no enrolled Ship key");
  const o = await both({ old: true }); await o.look(); expect((await o.ship()).content).not.toContain("without your tap");
});

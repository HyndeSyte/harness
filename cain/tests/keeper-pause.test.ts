// Cain 0.35.7 with Keeper 0.4.0: the link's side of the pause (link/installs.ts), against Keeper's own service, state, install
// watch and key confirmation, from an empty Keeper. Only the clock, the App's answers and the network between are made up.
import { expect, test } from "bun:test";
import { sign as edSign } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { Keeper, keyFp, POLL_MS } from "../../keeper/rootfs/opt/keeper/core.ts";
import { InstallWatch, WATCH_MS } from "../../keeper/rootfs/opt/keeper/install.ts";
import { holdMark } from "../../keeper/rootfs/opt/keeper/main.ts";
import { REPORT_APPS } from "../../keeper/rootfs/opt/keeper/report.ts";
import { handle } from "../../keeper/rootfs/opt/keeper/server.ts";
import { CALL_MS, HOLD_APPS, HOLD_CHANGED, OLD_WAY } from "../rootfs/opt/cain/link/installs";
import { RESUME, STOP } from "../rootfs/opt/cain/link/core";
import { DM, MIN, PR, rig, SHA1, SHIP_KEYS, SHIP_PUB } from "./link-rig";

const H = "0fcc2575_harness", CAIN = "0fcc2575_cain", TOK = "cain-test-token-01", CID = `k:hold:${H}`;
const opts = { watch: [CAIN], report: [`${H}:8098`], tokens: [`${CAIN}=${TOK}`], ship_public_key: SHIP_PUB };
const rep = (version: string) => ({ format: 1, app: "harness", version, build: "ab".repeat(8), status: "ok", invariants: {} });

async function both(o: { own?: boolean; key?: boolean; old?: boolean; noKey?: boolean } = {}) {
  const f = { own: o.own ?? true, down: false, lost: 0, signed: [] as any[], sent: [] as any[], before: null as null | ((b: any) => unknown), info: { version: "0.29.0", state: "started" }, answer: rep("0.29.0") as unknown };
  const sign = (d: Buffer) => { f.signed.push(JSON.parse(Buffer.from(d.toString().split(".")[1], "base64url").toString())); return edSign(null, d, SHIP_KEYS.privateKey); };
  let k: Keeper;
  const call = async (path: string, body: unknown) => {
    if (body) { f.sent.push(body); await f.before?.(body); }
    if (f.down) return null;
    if (o.old) return { status: 404, body: { status: "no such route" } };
    const r = await handle(k, new Request(`http://keeper${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${TOK}` }, body: body ? JSON.stringify(body) : undefined }), "172.30.33.5", () => {});
    if ((body as any)?.do === "word" && f.lost > 0) { f.lost--; return null; }
    return { status: r.status, body: await r.json() };
  };
  const r = rig({ facts: true, extra: { installs: { call, own: () => f.own, ...(o.noKey ? {} : { sign }) } } });
  const logs: string[] = [], dir = mkdtempSync(`${tmpdir()}/pause-link-`), now = () => r.t.now;
  k = new Keeper({ now, version: "0.4.0", self: "k", log: (l: string) => logs.push(l), options: () => opts, save: () => true } as any, null);
  k.useOptions(opts); k.hold.file = holdMark(dir); k.start(); k.hold.mono = now;
  if (o.key !== false) { k.keyCode(); expect(k.keyConfirm(keyFp(SHIP_PUB), [...logs].reverse().map((l) => /^one-time code for key-confirm: ([0-9a-f]+) /.exec(l)?.[1]).find(Boolean)!).ok).toBe(true); }
  const w = new InstallWatch({ now, mono: now, alert: () => ({ url: "https://hc.example/x", why: "" }), info: async () => f.info, read: async () => f.answer, ping: async () => true,
    hold: k.hold, recs: () => (k.st.installs ??= {}), save: () => { k.save(); }, log: () => {}, name: () => "Harness" });
  const poll = async (n = 1) => { for (let i = 0; i < n; i++) { r.t.now += POLL_MS; k.heartbeat(); await w.poll({ [H]: 8098 }); } };
  const install = async (version: string, answer: unknown = rep(version)) => { f.info = { version, state: "started" }; f.answer = answer; await poll(WATCH_MS / POLL_MS + 2); };
  await poll();
  const view = () => k.hold.view(H, "0.29.9", "9".repeat(40)).body as any;
  const cards = () => Object.entries(r.state().messages).filter(([, m]) => m.hold && !m.outcome).map(([id]) => id);
  const ship = async (version = "0.29.9") => {
    r.github.facts = { head: SHA1, commits: 1, files: 1, areas: [], bumps: [{ app: "Harness", version }] } as any;
    return r.msg((await r.link.ship({ text: "A small fix.", item: "none", pr: PR, head: SHA1 }) as any).message);
  };
  const press = (id: string, cid = CID, over = {}) => r.tap(r.msg(id), cid, over);
  const said = () => r.ephemerals().at(-1)?.content as string | undefined;
  return { r, f, k, install, view, cards, ship, press, said, look: () => r.link.holdsLook() };
}
async function bad(o = {}) { const b = await both(o); await b.install("0.29.1", null); await b.look(); return b; }

test("from empty: nothing said, nothing signed; a Ship tap names its head once, and nothing goes in alone", async () => {
  const b = await both(); await b.look();
  expect([b.cards(), b.r.posts(), b.f.signed]).toEqual([[], 0, []]);
  const c = await b.ship(); expect(c.content).not.toContain("without your tap"); expect(b.f.signed).toEqual([]);
  await b.r.tap(c, c.components[0].components[0].custom_id); await b.r.link.naming;
  expect(b.f.signed).toMatchObject([{ v: 1, kind: "installs", say: "head", app: H, version: "0.29.9", head: SHA1 }]);
  expect(b.k.st.hold!.named).toEqual([{ app: H, version: "0.29.9", head: SHA1 }]);
  expect(b.view()).toMatchObject({ auto: false, alone: false }); expect(Object.keys(HOLD_APPS)).toEqual([...REPORT_APPS.keys()]);
  const n = await b.ship(); await b.r.tap(n, n.components[0].components[1].custom_id); await b.r.link.naming; expect(b.f.signed.length).toBe(1);   // Not now
});
test("a bad install: one card in plain words, the Ship card's line, and his tap ends it", async () => {
  const b = await bad(), [id] = b.cards(), text = b.r.msg(id).content;
  expect(text).toMatch(/^Installs of Harness without your tap are paused \(first seen Nov 11, 8:\d\d AM\): 0\.29\.1 didn't work after its install: it doesn't answer\. Your tap below ends that pause\. It installs nothing/);
  expect(b.r.buttons(id)).toEqual(["End the pause"]);
  await b.look(); expect(b.cards()).toEqual([id]);
  expect((await b.ship()).content).toContain("it doesn't answer. Your Ship tap installs as always and doesn't end this; the button on its own card does.");
  expect(await b.press(id)).toBe("keeper told");
  expect(b.view()).toMatchObject({ paused: false, auto: false, alone: false }); expect(b.r.msg(id).content).toContain("Done: Keeper ended the pause."); expect(b.r.buttons(id)).toEqual([]);
  expect((await b.ship()).content).not.toContain("paused"); const n = b.f.signed.length;
  expect(await b.press(id)).toStartWith("dead"); await b.look(); expect([b.cards(), b.f.signed.length]).toEqual([[], n]);
});
test("only his own Discord tap on the link's own card signs", async () => {
  const b = await bad(), [id] = b.cards(), msg = b.r.msg(id);
  await b.press(id, CID, { user: { id: "7777" } }); await b.press(id, CID, { channel_id: "1" }); await b.press(id, "k:hold:running"); await b.press(id, "k:hold:alone");
  await b.r.tap({ ...msg, content: "Tap for lunch" }, CID);              // its words changed
  await b.r.tap({ ...msg, id: b.r.snowflake() }, CID);                   // a message the link didn't post
  expect(await (b.r.link as any).holdTap({ site: { said: [] }, message: msg }, id)).toBe("refused: not in Discord");
  await b.r.link.notice(`Tap ${CID}`); b.r.link.relayLine(CID); await b.look();
  expect(b.f.signed).toEqual([]); expect(b.view().paused).toBe(true); expect(b.cards()).toEqual([id]);
  const src = (p: string) => readFileSync(`${import.meta.dir}/../rootfs/opt/cain/link/${p}`, "utf8");
  expect(src("http.ts")).not.toMatch(/hold(Tap|sLook)|keeperO|nameHead|installs/); expect(src("core.ts").match(/(loosen|nameHead|tellStop)\(d, /g)!.length).toBe(5);
  expect(src("main.ts")).toContain('own: () => process.env.LINK_MODE === "own" && runMode() === "own"');
});
test("the old way: never signed, and he is told why; his Stop still counts", async () => {
  const b = await bad(), [id] = b.cards(); b.f.own = false;
  await b.press(id); expect(b.said()).toBe(`Not done: ${OLD_WAY}. The card is still up, so you can tap it again.`);
  const c = await b.ship(); expect(c.content).toContain(`Your tap can't end this now: ${OLD_WAY}.`);
  await b.r.tap(c, c.components[0].components[0].custom_id); await b.r.link.naming;
  await b.press(id, STOP); expect(b.view().stop).toBe("stopped"); expect(b.f.signed).toEqual([]);
  const e = await both({ own: false }); await e.look(); expect((await e.ship()).content).toContain(`Installs without your tap stay off: ${OLD_WAY}.`);
  const n = await bad({ own: false }); expect(n.cards()).toEqual([]);
});
test("a tap on a state that changed does nothing, even when it changes under the tap", async () => {
  const b = await bad(), [id] = b.cards(); await b.install("0.29.2", null);
  expect(await b.press(id)).toBe("refused: changed"); expect(b.said()).toBe(HOLD_CHANGED); expect(b.f.signed).toEqual([]);
  await b.look(); const [next] = b.cards(); expect(b.r.msg(next).content).toContain("0.29.2 didn't work");
  b.f.before = async (x) => { if (x.do === "word") { b.f.before = null; await b.install("0.29.3", null); } };
  expect(await b.press(next)).toBe("refused"); expect(b.view()).toMatchObject({ paused: true, state: "bad" });
});
test("Stop and Turn back on reach Keeper signed; a Stop it missed is told until it has it", async () => {
  const b = await both(), c = await b.ship(); await b.look();
  await b.r.tap(c, STOP); expect(b.f.signed.at(-1).say).toBe("stop"); expect(b.view().stop).toBe("stopped");
  const on = () => Object.entries(b.r.state().messages).find(([, m]) => m.toggle === RESUME && !m.outcome)?.[0]!;
  b.r.harnessDown.down = true; await b.r.tap(c, STOP); await b.r.tap(b.r.msg(on()), RESUME); expect(b.view().stop).toBe("running");
  b.f.down = true; await b.r.tap(c, STOP); expect(b.view().stop).toBe("running"); const n = b.f.signed.length;
  b.f.down = false; await b.look(); expect(b.view().stop).toBe("stopped"); expect(b.f.signed.length).toBe(n);   // told, not signed
  b.f.down = true; await b.r.tap(b.r.msg(on()), RESUME); expect(b.said()).toContain("Keeper still keeps your Stop for installs without your tap: Keeper didn't answer.");
  b.f.down = false; await b.look(); const [id] = b.cards(); expect(b.r.buttons(id)).toEqual(["Tell Keeper to go on"]);
  expect(await b.press(id, "k:hold:running")).toBe("keeper told"); expect(b.view().stop).toBe("running");
});
test("Keeper down, slow to answer or not confirmed: one line, and tapping again is safe", async () => {
  const b = await bad(), [id] = b.cards(); b.f.down = true; expect(2 * 4 * CALL_MS).toBeLessThan(MIN);
  expect(await b.press(id)).toBe("refused"); expect(b.said()).toBe("Not done: Keeper didn't answer. The card is still up, so you can tap it again."); expect(b.f.signed).toEqual([]);
  b.f.down = false; b.f.lost = 1; expect(await b.press(id)).toBe("keeper told"); expect(b.view().paused).toBe(false);   // taken, its answer lost
  const c = await b.ship(); b.f.lost = 1; await b.r.tap(c, c.components[0].components[0].custom_id); await b.r.link.naming; expect(new Set(b.k.st.hold!.named.map((n) => n.head))).toEqual(new Set([SHA1]));
  const u = await bad({ key: false }); await u.press(u.cards()[0]); expect(u.said()).toContain("no enrolled Ship key"); expect(u.view().paused).toBe(true);
  const o = await both({ old: true }); await o.look(); expect((await o.ship()).content).not.toContain("without your tap"); expect(o.r.posts()).toBe(1);
});
test("quiet hours and a Stop hold the card back; a restart keeps it at one", async () => {
  const b = await both(); b.r.t.now += 15 * 60 * MIN; await b.install("0.29.1", null); await b.look(); expect(b.cards()).toEqual([]);
  b.r.t.now += 9 * 60 * MIN; b.r.stop.stopped = true; await b.look(); expect(b.cards()).toEqual([]);
  b.r.stop.stopped = false; await b.look(); b.r.restart(); await b.look(); expect(b.cards().length).toBe(1); expect(DM).toBeTruthy();
});

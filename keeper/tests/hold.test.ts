// Keeper 0.4.0: what is held against installs with no tap (hold.ts), through Keeper's service, its state and the install watch.
import { expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keeper, keyFp, POLL_MS, REWIND_MS } from "../rootfs/opt/keeper/core.ts";
import { CHALLENGE_MS, DRILL_WHY, parseHold } from "../rootfs/opt/keeper/hold.ts";
import { FRESH_MS, InstallWatch, WATCH_MS } from "../rootfs/opt/keeper/install.ts";
import { handle } from "../rootfs/opt/keeper/server.ts";

const H = "0fcc2575_harness", CAIN = "0fcc2575_cain", T0 = Date.parse("2026-12-23T15:00:00Z"), END = WATCH_MS / POLL_MS;
const LINK = generateKeyPairSync("ed25519"), OTHER = generateKeyPairSync("ed25519").privateKey, ENROLL = "ab".repeat(8);
const PUB = LINK.publicKey.export({ type: "spki", format: "der" }).toString("base64"), TOK = "cain-test-token-0001", TOK_H = "harness-test-token-01";
const opts = { watch: [CAIN], report: [`${H}:8098`], tokens: [`${CAIN}=${TOK}`, `${H}=${TOK_H}`], ship_public_key: PUB };
const head = (n: number) => `${n}`.padStart(40, "0"), rep = (version: string) => ({ format: 1, app: "harness", version, build: "0123456789abcdef", status: "ok", invariants: {} });

// One Keeper with its watch, on one disk; boot() is a restart, which only the disk outlives.
function rig() {
  const f = { now: T0, mono: 1000, saves: true, writes: 0, info: { version: "0.29.0", state: "started" } as any, answer: rep("0.29.0") as unknown, url: "https://hc.example/ping/x", pages: 0,
    disk: JSON.stringify({ format: 1, createdAt: 1, heartbeat: T0, pinnedKey: { key: PUB, fp: keyFp(PUB), at: 1, confirmed: 1, enrollId: ENROLL } }) };
  let k: Keeper, w: InstallWatch;
  const no = async () => null as any;
  const boot = () => {
    let saved: any = null; try { saved = JSON.parse(f.disk); } catch { /* as main.ts readJson */ }
    k = new Keeper({ now: () => f.now, version: "0.4.0", self: "0fcc2575_keeper", log: () => {}, options: () => opts, appInfo: no, save: (s: any) => { if (f.saves) { f.writes++; f.disk = JSON.stringify(s); } return f.saves; } } as any, saved);
    k.useOptions(opts); k.start();
    w = new InstallWatch({ now: () => f.now, mono: () => f.mono, alert: () => ({ url: f.url, why: "" }), info: async () => f.info, read: async () => f.answer, ping: async (u) => { if (u.endsWith("/fail")) f.pages++; return true; },
      hold: k.hold, recs: () => (k.st.installs ??= {}), save: () => { k.save(); }, log: () => {}, name: () => "Harness" });
    k.hold.fresh = (s) => w.fresh(s);
  };
  boot();
  const poll = async (n = 1) => { for (let i = 0; i < n; i++) { f.now += POLL_MS; f.mono += POLL_MS; k.heartbeat(); await w.poll({ [H]: 8098 }); } };
  const call = async (q: string, b?: unknown, token = TOK) => {
    const r = await handle(k, new Request(`http://keeper/installs${q}`, { method: b ? "POST" : "GET", headers: { authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined }), "172.30.33.5", () => {});
    return { ...(await r.json()) as any, http: r.status };
  };
  const view = (version = "0.29.9", h = head(9)) => call(`?app=${H}&version=${version}&head=${h}`);
  const tell = async (what: string, o: any = {}) => (await call("", { do: what, ...o })).http;
  // his tap, as the link signs it for a fresh challenge; over, key, prefix: what someone else might send
  const make = async (say: string, over: any = {}, key = LINK.privateKey, prefix = "own1") => {
    const c = await call("", { do: "challenge" }), p = `${prefix}.${Buffer.from(JSON.stringify({ v: 1, kind: "installs", say, app: say === "clear" ? H : "", enroll: c.enroll_id, challenge: c.challenge, ...over })).toString("base64url")}`;
    return `${p}.${sign(null, Buffer.from(p), key).toString("base64url")}`;
  };
  const send = (word: unknown) => tell("word", { word });
  const tap = async (say: string) => expect(await send(await make(say))).toBe(200);
  const install = async (version: string, answer: unknown = rep(version), polls = END + 2) => { f.info = { version, state: "started" }; f.answer = answer; await poll(polls); };
  return { f, boot, poll, call, view, tell, make, send, tap, install, get k() { return k; } };
}
// everything right: a good watched install and his three taps
async function fine() { const r = rig(); await r.poll(); await r.install("0.29.1"); for (const say of ["running", "alone", "clear"]) await r.tap(say); return r; }
const HELD = { auto: false, stop: "not known", alone: false, paused: true };

test("from empty all is held; with all of it right only the missing drill record is left, so it never says yes; asking saves nothing", async () => {
  expect(await rig().view()).toMatchObject({ ...HELD, http: 200, state: "not known", version: null, offered: "not failed", enroll_id: ENROLL });
  const r = await fine(), n = r.f.writes;
  expect(await r.view()).toMatchObject({ auto: false, why: [DRILL_WHY], stop: "running", alone: true, paused: false, state: "well", version: "0.29.1" });
  expect((await r.view("0.29.9", "x")).offered).toBe("not known"); expect(r.f.writes).toBe(n);
  expect((await r.call(`?app=${CAIN}`)).http).toBe(400); expect((await r.call(`?app=${H}`, undefined, TOK_H)).http).toBe(404); expect((await r.call("", { do: "stop" }, TOK_H)).http).toBe(404);
  for (const what of ["running", "clear", "alone", ""]) expect(await r.tell(what, { app: H })).toBe(400);
  expect((await r.view()).stop).toBe("running");
});
test("what is installed isn't known while the watch is off, the Supervisor is silent, or the last read is old", async () => {
  const r = await fine(), state = async () => (await r.view()).state;
  for (const [off, on] of [[() => { r.f.mono += FRESH_MS + 1; }, () => {}], [() => { r.f.info = null; return r.poll(); }, () => { r.f.info = { version: "0.29.1", state: "started" }; }], [() => { r.f.url = ""; return r.poll(); }, () => { r.f.url = "https://hc.example/ping/x"; }], [r.boot, () => {}]]) {
    await off(); expect(await state()).toBe("not known"); on(); await r.poll(); expect(await state()).toBe("well");
  }
});
test("Stop, then Cain restored from an older backup: still stopped, whatever that Cain sends", async () => {
  const r = rig(), old = await r.make("running"); expect(await r.send(old)).toBe(200);
  const unsent = await r.make("running");                          // signed before the Stop, sent after it
  expect(await r.tell("stop")).toBe(200); expect(await r.tell("ask")).toBe(200);
  for (const word of [old, unsent, "", null, { say: "running" }]) expect(await r.send(word)).toBe(409);
  await r.tell("pause", { app: H }); await r.tell("challenge"); r.boot();
  expect(await r.view()).toMatchObject({ stop: "stopped", alone: false, paused: true });
  await r.tap("running"); expect((await r.view()).stop).toBe("running");
});
test("a word that isn't from his tap, now, is refused; one not saved isn't taken, and a Stop not saved holds", async () => {
  const r = rig(); await r.tell("stop");
  for (const [say, over, key, prefix] of [["running", {}, OTHER], ["running", {}, LINK.privateKey, "rot1"], ["running", { enroll: "0" }], ["running", { challenge: "0" }], ["running", { kind: "hc-key-rotated" }], ["running", { v: 2 }], ["running", { app: H }], ["clear", { app: CAIN }], ["all"]] as any[])
    expect(await r.send(await r.make(say, over, key, prefix))).toBe(409);
  const late = await r.make("running"); r.f.now += CHALLENGE_MS + 1; expect(await r.send(late)).toBe(409);
  const word = await r.make("running"); r.f.saves = false; expect(await r.send(word)).toBe(503); expect((await r.view()).stop).toBe("stopped");
  r.f.saves = true; await r.tap("running"); r.f.saves = false; expect(await r.tell("stop")).toBe(503); expect((await r.view()).stop).toBe("stopped");
  delete r.k.st.pinnedKey!.confirmed; r.f.saves = true; expect(await r.tell("challenge")).toBe(409);
});
test("a bad install pauses until his tap, through restarts and a good version; the head that failed is refused when offered again", async () => {
  const r = await fine(), name = (n: number) => r.tell("head", { app: H, version: "0.29.2", head: head(n) });
  expect(await name(1)).toBe(200); expect(await name(2)).toBe(200);
  const early = await r.make("clear");                             // signed before the bad install
  await r.install("0.29.2", null); expect(r.f.pages).toBe(1); expect(await r.send(early)).toBe(409); expect(await name(3)).toBe(409);
  expect(await r.view()).toMatchObject({ paused: true, paused_why: "0.29.2 didn't work after its install: it doesn't answer", state: "bad", stop: "running" });
  r.boot(); await r.install("0.29.3"); expect(await r.view()).toMatchObject({ paused: true, state: "well" });
  await r.tap("clear"); r.boot(); expect((await r.view()).paused).toBe(false);
  for (const [v, h, offered] of [["0.29.2", 2, "failed"], ["0.29.4", 2, "failed"], ["0.29.2", 4, "failed"], ["0.29.4", 1, "not failed"]] as const) expect((await r.view(v, head(h))).offered).toBe(offered);
});
test("Keeper restarted mid-watch still finds it; a second bad version adds no page but is held; his tap isn't undone by the one he cleared", async () => {
  const r = await fine(); await r.install("0.29.2", null, 20); r.boot(); await r.poll();
  expect(await r.view()).toMatchObject({ state: "watching", version: "0.29.2" });
  await r.poll(12); expect(await r.view()).toMatchObject({ paused: true, state: "bad" });
  await r.tap("clear"); await r.poll(5); expect((await r.view()).paused).toBe(false);
  await r.install("0.29.3", null); expect(r.f.pages).toBe(1); r.boot(); await r.poll();
  expect(await r.view("0.29.3")).toMatchObject({ paused: true, offered: "failed", state: "bad" });
});
test("a state that is broken, half written, an older Keeper's or an older backup's is held", async () => {
  const r = await fine(), whole = r.f.disk, old = JSON.parse(whole); delete old.hold;           // as 0.3.0 wrote it
  for (const disk of ["", whole.slice(0, whole.length / 2), "null", JSON.stringify(old)]) { r.f.disk = disk; r.boot(); expect(await r.view()).toMatchObject(HELD); }
  await r.poll(); expect(await r.view()).toMatchObject({ ...HELD, state: "not known", version: "0.29.1" });
  const s = await fine(); await s.install("0.29.2", null); await s.tap("clear"); s.f.now += REWIND_MS + 1; s.boot();
  expect(await s.view("0.29.2")).toMatchObject({ ...HELD, offered: "failed" });
});
test("any part of the record that isn't whole takes every looser fact with it and keeps what was held", () => {
  const h = { clear: 1, well: { version: "0.29.1", since: 1 } }, failed = [{ app: H, version: "0.29.0", head: "" }], good = { running: 1, alone: 1, apps: { [H]: h }, failed, named: [] }, held = { apps: { [H]: {} }, failed, named: [] };
  expect(parseHold(good)).toEqual(good as any);
  for (const bad of [{ running: "1" }, { alone: true }, { named: undefined }, { failed: [...failed, null] }, { failed: [...failed, { app: H, version: "x", head: "" }] }, { apps: { [H]: { ...h, clear: -1 } } }, { apps: { [H]: h, x: {} } }]) expect(parseHold({ ...good, ...bad })).toEqual(held as any);
  const pause = { at: 2, why: "x" };
  expect(parseHold({ ...good, stopped: 2, apps: { [H]: { ...h, pause } } })).toEqual({ ...held, stopped: 2, apps: { [H]: { pause } } } as any);
});
test("it is handed nothing that installs, restarts, backs up, restores or fetches", () => {
  const src = (p: string) => readFileSync(join(import.meta.dir, "../rootfs/opt/keeper", p), "utf8"), hold = src("hold.ts");
  expect([...hold.matchAll(/^import .* from "(.*)";/gm)].map((m) => m[1])).toEqual(["node:crypto", "node:util", "./install.ts", "./report.ts"]); expect(hold).not.toMatch(/fetch\(/);
  expect(/new InstallHold\(\{[\s\S]*?\}\);/.exec(src("core.ts"))![0]).not.toMatch(/this\.d\.(?!log)/);
});

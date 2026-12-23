// Keeper 0.4.0: hold.ts, through its service, state and install watch.
import { expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { excludedName, Keeper, keyFp, POLL_MS, REWIND_MS } from "../rootfs/opt/keeper/core.ts";
import { CHALLENGE_MS, DRILL_WHY, FRESH_MS, parseHold } from "../rootfs/opt/keeper/hold.ts";
import { InstallWatch, WATCH_MS } from "../rootfs/opt/keeper/install.ts";
import { holdMark } from "../rootfs/opt/keeper/main.ts";
import { handle } from "../rootfs/opt/keeper/server.ts";

const H = "0fcc2575_harness", CAIN = "0fcc2575_cain", T0 = Date.parse("2026-12-23T15:00:00Z"), END = WATCH_MS / POLL_MS;
const LINK = generateKeyPairSync("ed25519"), OTHER = generateKeyPairSync("ed25519").privateKey, ENROLL = "ab".repeat(8);
const PUB = LINK.publicKey.export({ type: "spki", format: "der" }).toString("base64"), TOK = "cain-test-token-0001", TOK_H = "other-test-token-001";
const opts = { watch: [CAIN], report: [`${H}:8098`], tokens: [`${CAIN}=${TOK}`, `${H}=${TOK_H}`], ship_public_key: PUB };
const head = (n: number) => `${n}`.padStart(40, "0"), rep = (version: string) => ({ format: 1, app: "harness", version, build: ENROLL, status: "ok", invariants: {} });

// One Keeper with its watch, on one disk; boot() is a restart.
function rig() {
  const dir = mkdtempSync(`${tmpdir()}/keeper-hold-`), mark = holdMark(dir);
  const f = { now: T0, saves: true, writes: 0, info: { version: "0.29.0", state: "started" } as any, answer: rep("0.29.0") as unknown, url: "https://hc.example/ping/x", pages: 0,
    disk: JSON.stringify({ format: 1, createdAt: 1, heartbeat: T0, pinnedKey: { key: PUB, fp: keyFp(PUB), at: 1, confirmed: 1, enrollId: ENROLL } }) };
  let k: Keeper, w: InstallWatch;
  const boot = () => {
    let saved: any = null; try { saved = JSON.parse(f.disk); } catch { /* as main.ts readJson */ }
    k = new Keeper({ now: () => f.now, version: "0.4.0", self: "0fcc2575_keeper", log: () => {}, options: () => opts, holdMark: mark, save: (s: any) => { if (f.saves) { f.writes++; f.disk = JSON.stringify(s); } return f.saves; } } as any, saved);
    k.useOptions(opts); k.start();
    w = new InstallWatch({ now: () => f.now, mono: () => f.now, alert: () => ({ url: f.url, why: "" }), info: async () => f.info, read: async () => f.answer, ping: async (u) => { if (u.endsWith("/fail")) f.pages++; return true; },
      hold: k.hold, recs: () => (k.st.installs ??= {}), save: () => { k.save(); }, log: () => {}, name: () => "Harness" });
    k.hold.mono = () => f.now;
  };
  boot();
  const poll = async (n = 1) => { for (let i = 0; i < n; i++) { f.now += POLL_MS; k.heartbeat(); await w.poll({ [H]: 8098 }); } };
  const call = async (q: string, b?: unknown, token = TOK) => {
    const r = await handle(k, new Request(`http://keeper/installs${q}`, { method: b ? "POST" : "GET", headers: { authorization: `Bearer ${token}` }, body: b ? JSON.stringify(b) : undefined }), "172.30.33.5", () => {});
    return { ...(await r.json()) as any, http: r.status };
  };
  const view = (version = "0.29.9", h = head(9)) => call(`?app=${H}&version=${version}&head=${h}`);
  const tell = async (what: string, o: any = {}) => (await call("", { do: what, ...o })).http;
  // his tap, as the link signs it, or what someone else might send
  const make = async (say: string, over: any = {}, key = LINK.privateKey, prefix = "own1") => {
    const app = say === "clear" || say === "head" ? H : "", c = await call("", { do: "challenge", say, app });
    const p = `${prefix}.${Buffer.from(JSON.stringify({ v: 1, kind: "installs", say, app, enroll: ENROLL, challenge: c.challenge, ...over })).toString("base64url")}`;
    return `${p}.${sign(null, Buffer.from(p), key).toString("base64url")}`;
  };
  const send = (word: unknown) => tell("word", { word });
  const tap = async (say: string) => expect(await send(await make(say))).toBe(200);
  const install = async (version: string, answer: unknown = rep(version), polls = END + 2) => { f.info = { version, state: "started" }; f.answer = answer; await poll(polls); };
  return { f, dir, boot, poll, call, view, tell, make, send, tap, install, get k() { return k; } };
}
async function fine() { const r = rig(); await r.poll(); await r.install("0.29.1"); for (const say of ["running", "alone", "clear"]) await r.tap(say); return r; }
const HELD = { auto: false, stop: "not known", alone: false, paused: true };

test("from empty all is held; with all of it right it still never says yes; asking saves nothing", async () => {
  expect(await rig().view()).toMatchObject({ ...HELD, http: 200, state: "not known", version: null, offered: "not failed", enroll_id: ENROLL });
  const r = await fine(), n = r.f.writes;
  expect(await r.view()).toMatchObject({ auto: false, why: [DRILL_WHY], stop: "running", alone: true, paused: false, state: "well", version: "0.29.1" });
  expect((await r.view("0.29.9", "x")).offered).toBe("not known"); expect(r.f.writes).toBe(n);
  expect((await r.call(`?app=${CAIN}`)).http).toBe(400); expect((await r.call(`?app=${H}`, undefined, TOK_H)).http).toBe(404);
  for (const what of ["running", "clear", "alone", ""]) expect(await r.tell(what, { app: H })).toBe(400);
  expect(await r.tell("pause", { app: H })).toBe(200); expect((await r.view()).paused).toBe(true);
});
test("what is installed is known only while the watch reads it", async () => {
  const r = await fine(), state = async () => (await r.view()).state, { info, url } = r.f, n = FRESH_MS / POLL_MS + 1;
  for (const off of [() => { r.f.now += FRESH_MS + 1; }, () => { r.f.info = null; return r.poll(n); }, () => { r.f.url = ""; return r.poll(n); }, r.boot]) {
    await off(); expect(await state()).toBe("not known"); Object.assign(r.f, { info, url }); await r.poll(); expect(await state()).toBe("well");
  }
});
test("Stop, then Cain restored from an older backup: still stopped, whatever that Cain sends", async () => {
  const r = rig(), old = await r.make("running"); expect(await r.send(old)).toBe(200);
  const unsent = await r.make("running");   // signed before the Stop, sent after it
  await r.tell("ask"); expect(await r.tell("stop")).toBe(200);
  for (const word of [old, unsent, "", null, { say: "running" }]) expect(await r.send(word)).toBe(409);
  r.boot(); expect(await r.view()).toMatchObject({ stop: "stopped", alone: false, paused: true });
  const before = await r.make("running"); await r.tap("stop"); expect(await r.send(before)).toBe(409);   // his second Stop
  await r.tap("running"); expect((await r.view()).stop).toBe("running");
});
test("Cain's token can't void his open tap, or name a head", async () => {
  const r = await fine(); for (const what of ["stop", "ask"]) await r.tell(what); await r.tell("pause", { app: H });
  for (const say of ["running", "alone", "clear"]) {
    const word = await r.make(say); for (const what of ["stop", "ask", "pause"]) await r.tell(what, { app: H }); await r.tell("challenge", { say, app: H });
    expect(await r.send(word)).toBe(200);
  }
  expect(await r.tell("head", { app: H, version: "0.29.2", head: head(7) })).toBe(400);
});
test("only a word from his tap, now, is taken; one not saved isn't, and a Stop not saved holds", async () => {
  const r = rig(); await r.tell("stop");
  for (const [say, over, key, prefix] of [["running", {}, OTHER], ["running", {}, LINK.privateKey, "rot1"], ["running", { enroll: "0" }], ["running", { challenge: "0" }], ["running", { kind: "ship" }], ["all"], ["head", { version: "0.29.2", head: "" }]] as any[])
    expect(await r.send(await r.make(say, over, key, prefix))).toBe(409);
  const word = await r.make("running"); for (const w of [`${word}=`, `${word}AAAA`, word.replace("own1.", "own1. ")]) expect(await r.send(w)).toBe(409);
  r.f.now += CHALLENGE_MS + 1; expect(await r.send(word)).toBe(409);
  const next = await r.make("running"); r.f.saves = false; expect(await r.send(next)).toBe(503); expect((await r.view()).stop).toBe("stopped");
  r.f.saves = true; await r.tap("running"); r.f.saves = false; expect(await r.tell("stop")).toBe(503); expect((await r.view()).stop).toBe("stopped");
});
test("a bad install pauses until his tap, through restarts and a good version; what failed stays known", async () => {
  const r = await fine(), name = async (n: number) => r.send(await r.make("head", { version: "0.29.2", head: head(n) }));
  expect(await name(1)).toBe(200); expect(await name(2)).toBe(200);
  await r.install("0.29.2", null, END); const early = await r.make("clear"); await r.poll();   // signed just before it was found bad
  expect(r.f.pages).toBe(1); expect(await r.send(early)).toBe(409); expect(await name(3)).toBe(409);
  expect(await r.view()).toMatchObject({ paused: true, paused_why: "0.29.2 didn't work after its install: it doesn't answer", state: "bad", stop: "running" });
  r.boot(); await r.install("0.29.3"); expect(await r.view()).toMatchObject({ paused: true, state: "well" });
  await r.tap("clear"); r.boot(); expect((await r.view()).paused).toBe(false);
  for (const [v, h, no] of [["0.29.2", 4, "failed"], ["0.29.4", 2, "failed"], ["0.29.4", 1, "not failed"]] as const) expect((await r.view(v, head(h))).offered).toBe(no);
});
test("Keeper restarted mid-watch still finds it; a second bad version is held too; no write but the watch's own while it stays bad", async () => {
  const r = await fine(); await r.install("0.29.2", null, 20); r.boot(); await r.poll();
  expect(await r.view()).toMatchObject({ state: "watching", version: "0.29.2" });
  await r.poll(12); expect(await r.view()).toMatchObject({ paused: true, state: "bad" });
  const n = r.f.writes; await r.tap("clear"); await r.poll(5); expect((await r.view()).paused).toBe(false); expect(r.f.writes - n).toBe(2 + 5 * 2);   // the heartbeat's and the checkpoint
  await r.install("0.29.3", null, END + 1); expect(r.f.pages).toBe(1); r.boot(); await r.poll();
  expect(await r.view("0.29.3")).toMatchObject({ paused: true, offered: "failed", state: "bad" });
});
test("a power cut of any length costs no tap, and his next tap still counts", async () => {
  const r = await fine(), all = { why: [DRILL_WHY], state: "well" };
  for (let i = 0; i < 2; i++) { r.f.now += 100 * REWIND_MS; r.boot(); await r.poll(); expect(await r.view()).toMatchObject(all); }
  expect(r.k.st.pinnedKey!.confirmed).toBeUndefined();   // the older rule for Ship tokens, as it was
  await r.tap("stop"); await r.tap("running"); expect(await r.view()).toMatchObject(all);
});
test("a restored Keeper, however fresh its backup: held, whether the mark was removed or left; his taps bring it back", async () => {
  for (const gone of [true, false]) {
    const r = await fine(), backup = r.f.disk; for (const s of ["stop", "running", "stop"]) await r.tap(s);
    if (gone) rmSync(`${r.dir}/hold-mark`); r.f.disk = backup; r.boot(); await r.poll();
    expect(await r.view()).toMatchObject({ ...HELD, state: "well" });
    for (const say of ["running", "alone", "clear"]) await r.tap(say); r.boot(); await r.poll(); expect((await r.view()).why).toEqual([DRILL_WHY]);
  }
});
test("a crash between the mark and the state: the Stop holds, and nothing else is lost", async () => {
  const r = await fine(); r.f.saves = false; await r.tell("stop"); r.f.saves = true; r.boot();
  expect(await r.view()).toMatchObject({ stop: "stopped", alone: true, paused: false }); await r.tap("running"); r.boot(); expect((await r.view()).stop).toBe("running");
});
test("a state broken, half written or an older Keeper's is held", async () => {
  const r = await fine(), whole = r.f.disk, old = JSON.parse(whole); delete old.hold;   // as 0.3.0 wrote it
  for (const disk of ["", whole.slice(0, whole.length / 2), "null", JSON.stringify(old)]) { r.f.disk = disk; r.boot(); expect(await r.view()).toMatchObject(HELD); }
});
test("a part that isn't whole takes every tap's word with it", () => {
  const well = { version: "0.29.1", since: 1 }, failed = [{ app: H, version: "0.29.0", head: "" }], good = { running: 1, alone: 1, enroll: ENROLL, mark: "a", apps: { [H]: { clear: 1, well } }, failed, named: [] }, held = { mark: "a", apps: { [H]: { well } }, failed, named: [] };
  expect(parseHold(good)).toEqual(good as any);
  for (const bad of [{ running: "1" }, { alone: true }, { named: undefined }, { failed: [...failed, null] }, { apps: { [H]: { clear: -1, well } } }, { apps: { ...good.apps, x: {} } }]) expect(parseHold({ ...good, ...bad })).toEqual(held as any);
  expect(parseHold({ ...good, stopped: 2 })).toEqual({ ...held, stopped: 2 } as any);
});
test("it is handed nothing that acts, and its mark is left out of Keeper's backups", () => {
  const src = (p: string) => readFileSync(`${import.meta.dir}/../rootfs/opt/keeper/${p}`, "utf8");
  expect(src("hold.ts")).not.toMatch(/fetch\(|node:(?!crypto|util)/); expect(/new InstallHold\(\{[\s\S]*?\}\);/.exec(src("core.ts"))![0]).not.toMatch(/this\.d\.(?!log|holdMark)/);
  for (const n of ["hold-mark", "hold-mark.tmp"]) expect(excludedName(`drill-spent/${n}`)).toBe(true); expect(src("main.ts")).toContain("holdMark: holdMark(),");
});

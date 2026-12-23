// Keeper 0.4.0: hold.ts, with its service, state and watch.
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
const PUB = LINK.publicKey.export({ type: "spki", format: "der" }).toString("base64"), TOK = "cain-test-token-01", TOK_H = "other-test-token-001";
const opts = { watch: [CAIN], report: [`${H}:8098`], tokens: [`${CAIN}=${TOK}`, `${H}=${TOK_H}`], ship_public_key: PUB };
const head = (n: number) => `${n}`.padStart(40, "0"), rep = (version: string) => ({ format: 1, app: "harness", version, build: ENROLL, status: "ok", invariants: {} });

// One Keeper and its watch on one disk; boot() restarts it.
function rig() {
  const dir = mkdtempSync(`${tmpdir()}/keeper-hold-`);
  const f = { now: T0, saves: true, writes: 0, info: { version: "0.29.0", state: "started" } as any, answer: rep("0.29.0") as unknown, pages: 0,
    disk: JSON.stringify({ format: 1, createdAt: 1, heartbeat: T0, pinnedKey: { key: PUB, fp: keyFp(PUB), at: 1, confirmed: 1, enrollId: ENROLL } }) };
  let k: Keeper, w: InstallWatch;
  const boot = () => {
    let saved: any = null; try { saved = JSON.parse(f.disk); } catch { /* as readJson */ }
    k = new Keeper({ now: () => f.now, version: "0.4.0", self: "0fcc2575_keeper", log: () => {}, options: () => opts, save: (s: any) => { if (f.saves) { f.writes++; f.disk = JSON.stringify(s); } return f.saves; } } as any, saved);
    k.useOptions(opts); k.hold.file = holdMark(dir); k.start();
    w = new InstallWatch({ now: () => f.now, mono: () => f.now, alert: () => ({ url: "https://hc.example/x", why: "" }), info: async () => f.info, read: async () => f.answer, ping: async (u) => { if (u.endsWith("/fail")) f.pages++; return true; },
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
  const tell = async (what: string, o = {}) => (await call("", { do: what, ...o })).http;
  const make = async (say: string, over: any = {}, key = LINK.privateKey) => {
    const c = await call("", { do: "challenge", say: say === "stop" ? "running" : say });
    const p = `own1.${Buffer.from(JSON.stringify({ v: 1, kind: "installs", say, enroll: ENROLL, challenge: c.challenge, ...over })).toString("base64url")}`;
    return `${p}.${sign(null, Buffer.from(p), key).toString("base64url")}`;
  };
  const send = (word: unknown) => tell("word", { word });
  const tap = async (say: string) => expect(await send(await make(say))).toBe(200);
  const install = async (version: string, answer: unknown = rep(version), polls = END + 2) => { f.info = { version, state: "started" }; f.answer = answer; await poll(polls); };
  return { f, dir, boot, poll, call, view, tell, make, send, tap, install, get k() { return k; } };
}
async function fine() { const r = rig(); await r.poll(); await r.install("0.29.1"); for (const say of ["running", "alone", H]) await r.tap(say); return r; }
const HELD = { auto: false, stop: "not known", alone: false, paused: true };

test("from empty all is held; with all of it right it still never says yes; asking saves nothing", async () => {
  expect(await rig().view()).toMatchObject({ ...HELD, http: 200, state: "not known", version: null, offered: "not failed", enroll_id: ENROLL });
  const r = await fine(), n = r.f.writes;
  expect(await r.view()).toMatchObject({ auto: false, why: [DRILL_WHY], stop: "running", alone: true, paused: false, state: "well", version: "0.29.1" });
  expect((await r.view("0.29.9", "x")).offered).toBe("not known"); expect(r.f.writes).toBe(n);
  expect((await r.call(`?app=${CAIN}`)).http).toBe(400); expect((await r.call(`?app=${H}`, undefined, TOK_H)).http).toBe(404);
  for (const what of ["running", H, "alone", "head", ""]) expect(await r.tell(what, { app: H, version: "0.29.2", head: head(7) })).toBe(400);
  r.f.info = null; await r.poll(FRESH_MS / POLL_MS + 1); expect((await r.view()).state).toBe("not known");   // the watch reads nothing
});
test("Stop, then Cain restored from an older backup: still stopped", async () => {
  const r = rig(), old = await r.make("running"); expect(await r.send(old)).toBe(200);
  const unsent = await r.make("running");   // signed before the Stop, sent after it
  await r.tell("ask"); expect(await r.tell("stop")).toBe(200);
  for (const word of [old, unsent, null]) expect(await r.send(word)).toBe(409);
  r.boot(); expect(await r.view()).toMatchObject({ stop: "stopped", alone: false });
  const before = await r.make("running"), again = await r.make("stop"); expect(await r.send(again)).toBe(200); expect(await r.send(before)).toBe(409);   // his second Stop
  const next = await r.make("running"); expect(await r.send(again)).toBe(409); expect(await r.send(next)).toBe(200);
});
test("Cain's token can't void his open tap", async () => {
  const r = await fine(), hold = async () => { for (const what of ["stop", "ask", "pause"]) expect(await r.tell(what, { app: H })).toBe(200); };
  await hold(); expect((await r.view()).why.length).toBe(4);
  for (const say of ["running", "alone", H]) { const word = await r.make(say); await hold(); await r.tell("challenge", { say }); expect(await r.send(word)).toBe(200); }
});
test("only his tap's own word is taken, in time and saved; a Stop not saved holds", async () => {
  const r = rig(), stop = async () => (await r.view()).stop; await r.tell("stop");
  for (const [over, key] of [[{}, OTHER], [{ enroll: "0" }], [{ challenge: "0" }], [{ kind: "ship" }], [{ say: "all" }]] as any[]) expect(await r.send(await r.make("running", over, key))).toBe(409);
  const word = await r.make("running"); for (const w of [`${word}=`, `${word}AAAA`, word.replace("own1", "rot1")]) expect(await r.send(w)).toBe(409);
  r.f.now += CHALLENGE_MS + 1; expect(await r.send(word)).toBe(409);
  const next = await r.make("running"); r.f.saves = false; expect(await r.send(next)).toBe(503); expect(await stop()).toBe("stopped");
  r.f.saves = true; await r.tap("running"); r.f.saves = false; expect(await r.tell("stop")).toBe(503); expect(await stop()).toBe("stopped");
});
test("a bad install pauses until his tap, whatever goes in next; what failed stays known", async () => {
  const r = await fine(), name = async (n: number) => r.send(await r.make("head", { app: H, version: "0.29.2", head: head(n) }));
  for (const n of [1, 2]) expect(await name(n)).toBe(200);
  await r.install("0.29.2", null, 20); r.boot(); await r.poll(END - 20);
  const early = await r.make(H); await r.poll(2); expect(r.f.pages).toBe(1); expect(await r.send(early)).toBe(409); expect(await name(3)).toBe(409);   // signed just before
  expect(await r.view()).toMatchObject({ paused: true, paused_why: "0.29.2 didn't work after its install: it doesn't answer", state: "bad", stop: "running" });
  r.boot(); await r.install("0.29.3"); expect(await r.view()).toMatchObject({ paused: true, state: "well" });
  await r.tap(H); r.boot(); expect((await r.view()).paused).toBe(false);
  for (const [v, h] of [["0.29.2", 4], ["0.29.4", 2]] as const) expect((await r.view(v, head(h))).offered).toBe("failed");
});
test("a second bad version is held too; while one stays bad nothing more is written", async () => {
  const r = await fine(); await r.install("0.29.2", null); await r.tap(H);
  const n = r.f.writes; await r.poll(5); expect(r.f.writes - n).toBe(5 * 2);   // the heartbeat, the checkpoint
  expect((await r.view()).paused).toBe(false); await r.install("0.29.3", null, END + 1); r.boot(); await r.poll();
  expect(await r.view("0.29.3")).toMatchObject({ paused: true, offered: "failed", state: "bad" });
});
test("a power cut of any length costs no tap, and his next one counts", async () => {
  const r = await fine(), all = { why: [DRILL_WHY], state: "well" };
  for (let i = 0; i < 2; i++) { r.f.now += 100 * REWIND_MS; r.boot(); await r.poll(); expect(await r.view()).toMatchObject(all); }
  expect(r.k.st.pinnedKey!.confirmed).toBeUndefined();   // the older rule for Ship tokens, as it was
  await r.tap("stop"); await r.tap("running"); expect(await r.view()).toMatchObject(all);
});
test("a restored Keeper is held, its mark removed or left, until his taps", async () => {
  for (const gone of [true, false]) {
    const r = await fine(), backup = r.f.disk; for (const s of ["stop", "running", "stop"]) await r.tap(s);
    if (gone) rmSync(`${r.dir}/hold-mark`); r.f.disk = backup; r.boot(); await r.poll(); expect(await r.view()).toMatchObject({ ...HELD, state: "well" });
    for (const say of ["running", "alone", H]) await r.tap(say); r.boot(); await r.poll(); expect((await r.view()).why).toEqual([DRILL_WHY]);
  }
});
test("a crash between the mark and the state: the Stop holds, and nothing else is lost", async () => {
  const r = await fine(); r.f.saves = false; await r.tell("stop"); r.f.saves = true; r.boot();
  expect(await r.view()).toMatchObject({ stop: "stopped", alone: true, paused: false });
});
test("a state half written, an older Keeper's, or with a part that isn't whole is held", async () => {
  const r = await fine(), whole = r.f.disk, old = JSON.parse(whole), good = old.hold, failed = [{ app: H, version: "0.29.0", head: "" }]; delete old.hold;   // as 0.3.0 wrote it
  for (const disk of [whole.slice(0, 99), JSON.stringify(old)]) { r.f.disk = disk; r.boot(); expect(await r.view()).toMatchObject(HELD); }
  expect(parseHold(good)).toBe(good);
  for (const bad of [{ taps: { alone: true } }, { taps: { x: 1 } }, { named: undefined }, { failed: [...failed, null] }, { apps: { x: {} } }]) expect(parseHold({ ...good, failed, ...bad })).toEqual({ apps: {}, failed, named: [] });
});
test("it is handed nothing that acts, and its mark is left out of Keeper's backups", () => {
  const src = (p: string) => readFileSync(`${import.meta.dir}/../rootfs/opt/keeper/${p}`, "utf8");
  expect(src("hold.ts")).not.toMatch(/fetch\(|node:(?!crypto)/); expect(/new InstallHold\(\{[\s\S]*?\}\);/.exec(src("core.ts"))![0]).not.toMatch(/this\.d\.(?!log)/);
  for (const n of ["", ".tmp"]) expect(excludedName(`drill-spent/hold-mark${n}`)).toBe(true); expect(src("main.ts")).toContain("k.hold.file = holdMark();\n  k.start();");
});

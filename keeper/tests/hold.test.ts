// Keeper 0.4.0: hold.ts, with its service, state and watch.
import { expect, test } from "bun:test";
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { excludedName, Keeper, keyFp, POLL_MS, REWIND_MS } from "../rootfs/opt/keeper/core.ts";
import { CHALLENGE_MS, DRILL_WHY, FRESH_MS, NAMED_MAX, NAMED_MS, parseHold } from "../rootfs/opt/keeper/hold.ts";
import { InstallWatch, WATCH_MS } from "../rootfs/opt/keeper/install.ts";
import { holdMark } from "../rootfs/opt/keeper/main.ts";
import { handle } from "../rootfs/opt/keeper/server.ts";

const H = "0fcc2575_harness", CAIN = "0fcc2575_cain", T0 = Date.parse("2026-12-23T15:00:00Z"), END = WATCH_MS / POLL_MS;
const LINK = generateKeyPairSync("ed25519"), OTHER = generateKeyPairSync("ed25519").privateKey, ENROLL = "ab".repeat(8);
const PUB = LINK.publicKey.export({ type: "spki", format: "der" }).toString("base64"), TOK = "cain-test-token-01", TOK_H = "other-test-token-001";
const NEW = generateKeyPairSync("ed25519"), NEW_PUB = NEW.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const opts = { watch: [CAIN], report: [`${H}:8098`], tokens: [`${CAIN}=${TOK}`, `${H}=${TOK_H}`], ship_public_key: PUB };
const head = (n: number) => `${n}`.padStart(40, "0"), rep = (version: string) => ({ format: 1, app: "harness", version, build: ENROLL, status: "ok", invariants: {} });

// One disk; boot() restarts Keeper.
function rig() {
  const dir = mkdtempSync(`${tmpdir()}/keeper-hold-`);
  const f = { now: T0, saves: true, writes: 0, info: { version: "0.29.0", state: "started" } as any, answer: rep("0.29.0") as unknown, pages: 0,
    disk: JSON.stringify({ format: 1, createdAt: 1, heartbeat: T0, pinnedKey: { key: PUB, fp: keyFp(PUB), at: 1, confirmed: 1, enrollId: ENROLL } }) };
  let k: Keeper, w: InstallWatch;
  const logs: string[] = [], o = { ...opts };   // o: the options, which a restore of Keeper puts back too
  const boot = () => {
    let saved: any = null; try { saved = JSON.parse(f.disk); } catch { /* as readJson */ }
    k = new Keeper({ now: () => f.now, version: "0.4.0", self: "k", log: (l: string) => logs.push(l), options: () => o, save: (s: any) => { if (f.saves) { f.writes++; f.disk = JSON.stringify(s); } return f.saves; } } as any, saved);
    k.useOptions(o); k.hold.file = holdMark(dir); k.start();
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
  const make = async (say: string, over: any = {}, key: KeyObject = o.ship_public_key === PUB ? LINK.privateKey : NEW.privateKey) => {
    const c = say === "head" ? {} as any : await call("", { do: "challenge", say: say === "stop" ? "running" : say });
    const p = `own1.${Buffer.from(JSON.stringify({ v: 1, kind: "installs", say, enroll: k.st.pinnedKey?.enrollId ?? ENROLL, challenge: c.challenge, ...over })).toString("base64url")}`;
    return `${p}.${sign(null, Buffer.from(p), key).toString("base64url")}`;
  };
  const send = (word: unknown) => tell("word", { word });
  const tap = async (say: string) => expect(await send(await make(say))).toBe(200);
  const install = async (version: string, answer: unknown = rep(version), polls = END + 2) => { f.info = { version, state: "started" }; f.answer = answer; await poll(polls); };
  // the owner's key-confirm at the device, for the options' key
  const confirm = () => { k.keyCode(); const code = /^one-time code for key-confirm: ([0-9a-f]+) /.exec(logs.findLast((l) => l.startsWith("one-time code for key-confirm")) ?? "")![1]; expect(k.keyConfirm(keyFp(o.ship_public_key), code).ok).toBe(true); };
  confirm();   // 0.4.0's first start trusts no key: no mark file yet (round 2)
  return { f, o, dir, logs, boot, poll, call, view, tell, make, send, tap, install, confirm, get k() { return k; } };
}
const TAPS = ["running", "alone", H];
async function fine() { const r = rig(); await r.poll(); await r.install("0.29.1"); for (const say of TAPS) await r.tap(say); return r; }
const NONE = ["that head: not named (none is named for 0.29.9)", DRILL_WHY];
const HELD = { auto: false, stop: "not known", alone: false, paused: true };

test("from empty all is held; all right, it never says yes; asking saves nothing", async () => {
  expect(await rig().view()).toMatchObject({ ...HELD, http: 200, state: "not known", version: null, offered: "not named", mark_ok: true, mark_error: null, journal_ok: true, journal_error: null, heads_ok: true, heads_error: null });
  const r = await fine(), n = r.f.writes;
  expect(await r.view()).toMatchObject({ auto: false, why: NONE, stop: "running", alone: true, paused: false, state: "well", version: "0.29.1" });
  expect((await r.view("0.29.9", "x")).offered).toBe("not known"); expect(r.f.writes).toBe(n);
  expect((await r.call(`?app=${CAIN}`)).http).toBe(400); expect((await r.call(`?app=${H}`, undefined, TOK_H)).http).toBe(404);
  for (const what of [...TAPS, "head"]) expect(await r.tell(what, { app: H, version: "0.29.2", head: head(7) })).toBe(400);
  r.f.info = null; await r.poll(FRESH_MS / POLL_MS + 1); expect((await r.view()).state).toBe("not known");
});
test("Stop, then an older Cain: still stopped", async () => {
  const r = rig(), old = await r.make("running"); expect(await r.send(old)).toBe(200); expect(await r.send(old)).toBe(409);
  const unsent = await r.make("running"); expect(await r.tell("stop")).toBe(200);
  for (const word of [unsent, null]) expect(await r.send(word)).toBe(409);
  r.boot(); expect((await r.view()).stop).toBe("stopped");
  const before = await r.make("running"), again = await r.make("stop"); expect(await r.send(again)).toBe(200); expect(await r.send(before)).toBe(409);
  const next = await r.make("running"); expect(await r.send(again)).toBe(409); expect(await r.send(next)).toBe(200);
});
test("every tightening voids its slot's open challenge: a word asked for before it is refused, tapped or held already", async () => {
  const r = await fine(), HOLDS = [["running", "stop"], ["alone", "ask"], [H, "pause"]] as const;
  for (const held of [false, true]) for (const [say, what] of HOLDS) {
    if (held) expect(await r.tell(what, { app: H })).toBe(200);
    const word = await r.make(say); r.f.now += 60_000;
    expect(await r.tell(what, { app: H })).toBe(200); r.f.now += 60_000;
    expect(await r.send(word)).toBe(409);
    await r.tap(say);   // a challenge asked for after it counts
  }
  const stop = await r.make("stop"), word = await r.make("running"); expect(await r.send(stop)).toBe(200); expect(await r.send(word)).toBe(409);   // his signed Stop too
});
test("only his tap's own word is taken, in time and saved; a Stop not saved holds", async () => {
  const r = rig(), stop = async () => (await r.view()).stop; await r.tell("stop");
  for (const [over, key] of [[{}, OTHER], [{ enroll: "0" }], [{ challenge: "0" }], [{ kind: "ship" }], [{ say: "all" }]] as any[]) expect(await r.send(await r.make("running", over, key))).toBe(409);
  const word = await r.make("running"); for (const w of [`${word}=`, `${word}AAAA`, word.replace("own1", "rot1")]) expect(await r.send(w)).toBe(409);
  r.f.now += CHALLENGE_MS + 1; expect(await r.send(word)).toBe(409);
  const next = await r.make("running"); r.f.saves = false; expect(await r.send(next)).toBe(503); expect(await stop()).toBe("stopped");
  r.f.saves = true; await r.tap("running"); r.f.saves = false; expect(await r.tell("stop")).toBe(503); expect(await stop()).toBe("stopped");
});
test("a bad install pauses until his tap; what failed stays known", async () => {
  const r = await fine(), name = async (n: number) => r.send(await r.make("head", { app: H, version: "0.29.2", head: head(n) }));
  for (const [n, http] of [[1, 200], [1, 200], [2, 409]]) expect(await name(n)).toBe(http);
  await r.install("0.29.2", null, 20); r.boot(); await r.poll(END - 20);
  const early = await r.make(H); await r.poll(2); expect(r.f.pages).toBe(1); expect(await r.send(early)).toBe(409); expect(await name(3)).toBe(409);
  expect(await r.view()).toMatchObject({ paused: true, paused_why: "0.29.2 didn't work after its install: it doesn't answer", state: "failed", stop: "running" });
  r.boot(); await r.install("0.29.3"); expect(await r.view()).toMatchObject({ paused: true, state: "well" });
  await r.tap(H); r.boot(); expect((await r.view()).paused).toBe(false);
  for (const [v, h] of [["0.29.2", 4], ["0.29.4", 1]] as const) expect((await r.view(v, head(h))).offered).toBe("failed");
  await r.install("0.29.4", null); await r.tap(H); const n = r.f.writes; await r.poll(5); expect(r.f.writes - n).toBe(10);   // the heartbeat, the checkpoint
  expect((await r.view()).paused).toBe(false); await r.install("0.29.5", null, END + 1); r.boot(); await r.poll();
  expect(await r.view("0.29.5")).toMatchObject({ paused: true, offered: "failed", state: "failed" });
});
test("a power cut costs no tap, but after one of over 10 minutes his next counts only once the key is confirmed again; a crash between the writes keeps the Stop", async () => {
  const r = await fine(), all = { why: NONE, state: "well" };
  for (let i = 0; i < 2; i++) { r.f.now += 100 * REWIND_MS; r.boot(); await r.poll(); expect(await r.view()).toMatchObject(all); }
  expect(r.k.st.pinnedKey!.confirmed).toBeUndefined();   // as before
  // round 2, 3: the rewind cleared the confirmation, so the mark's key signs nothing looser until it is confirmed again
  expect(await r.call("", { do: "challenge", say: "running" })).toMatchObject({ http: 409, why: "the Ship key isn't confirmed: confirm it again at the device" });
  expect(await r.send(await r.make("alone"))).toBe(409);
  r.confirm(); await r.tap("stop"); await r.tap("running"); expect(await r.view()).toMatchObject(all);
  r.f.saves = false; await r.tell("stop"); r.f.saves = true; r.boot(); expect(await r.view()).toMatchObject({ stop: "stopped", alone: true, paused: false });
});
test("a restored Keeper is held until his taps, its mark removed or left", async () => {
  for (const gone of [true, false]) {
    const r = await fine(), backup = r.f.disk; for (const s of ["stop", "running", "stop"]) await r.tap(s);
    if (gone) rmSync(`${r.dir}/hold-mark`); r.f.disk = backup; r.boot(); await r.poll(); expect(await r.view()).toMatchObject({ ...HELD, state: "well" });
    if (gone) { expect(await r.tell("challenge", { say: "running" })).toBe(409); r.confirm(); }   // the key only as the mark names it
    for (const say of TAPS) await r.tap(say); r.boot(); await r.poll(); expect((await r.view()).why).toEqual(NONE);
  }
});
test("a state half written, not whole or an older Keeper's is held", async () => {
  const r = await fine(), whole = r.f.disk, old = JSON.parse(whole), good = old.hold, failed = [{ app: H, version: "0.29.0", head: "" }]; delete old.hold;   // as 0.3.0 wrote it
  for (const disk of [whole.slice(0, 99), JSON.stringify(old)]) { r.f.disk = disk; r.boot(); expect(await r.view()).toMatchObject(HELD); }
  expect(parseHold(good)).toBe(good);
  for (const bad of [{ taps: { alone: true } }, { named: undefined }, { failed: [...failed, null] }, { apps: { x: {} } }]) expect(parseHold({ ...good, failed, ...bad })).toEqual({ apps: {}, failed, named: [] });
});
test("handed nothing that acts; its mark is left out of backups", () => {
  const src = (p: string) => readFileSync(`${import.meta.dir}/../rootfs/opt/keeper/${p}`, "utf8");
  expect(src("hold.ts")).not.toMatch(/fetch\(|node:(?!crypto)/); expect(/new InstallHold\(\{[\s\S]*?\}\);/.exec(src("core.ts"))![0]).not.toMatch(/this\.d\.(?!log)/);
  for (const n of ["", ".tmp"]) expect(excludedName(`drill-spent/hold-mark${n}`)).toBe(true); expect(src("main.ts")).toContain("k.hold.file = holdMark();\n  k.start();");
});

// Round 1 of its review: a brake fails held.
test("a restore can't bring back what a later mark ended, the mark file kept: one operation at a time", async () => {
  const restore = async (r: Awaited<ReturnType<typeof fine>>, backup: string) => { r.f.disk = backup; r.boot(); await r.poll(); };
  // a spent challenge
  let r = await fine(); await r.tell("stop"); let word = await r.make("running"), backup = r.f.disk;
  expect(await r.send(word)).toBe(200); await restore(r, backup); expect(await r.send(word)).toBe(409); expect((await r.view()).stop).toBe("stopped");
  // a tightening of a slot held already, its challenge open
  r = await fine(); await r.tell("stop"); word = await r.make("running"); backup = r.f.disk;
  expect(await r.tell("stop")).toBe(200); await restore(r, backup); expect(await r.send(word)).toBe(409);
  // a new enrollment of the same key: the restored key and a word asked for before it are refused
  r = await fine(); word = await r.make("running"); backup = r.f.disk; r.confirm(); await restore(r, backup);
  expect(await r.send(word)).toBe(409); expect(await r.tell("challenge", { say: "running" })).toBe(409);
  // a rotation attested
  r = await fine(); word = await r.make("running"); backup = r.f.disk; r.k.st.oldKey = { id: "0123456789abcdef", seenAt: T0 };
  const v: any = r.k.rotationView(CAIN).body, pl = Buffer.from(JSON.stringify({ v: 2, kind: "hc-key-rotated", id: v.old_key_id, enroll: v.enroll_id, challenge: v.challenge, exp: Math.floor(r.f.now / 1000) + 600 })).toString("base64url");
  expect((await r.k.attestRotation(CAIN, { attestation: `rot1.${pl}.${sign(null, Buffer.from(`rot1.${pl}`), LINK.privateKey).toString("base64url")}` })).status).toBe(200);
  await restore(r, backup); expect(await r.send(word)).toBe(409);
  // the counter alone: a state behind the file's is restored, its marks the same
  r = await fine(); r.k.st.hold!.gen = 0; r.k.save(); r.boot(); expect(await r.view()).toMatchObject(HELD);
});
test("after a rotation, a restore of the old key and its options can't loosen", async () => {
  const r = await fine(), backup = r.f.disk, old = await r.make("running"), enroll = r.k.st.pinnedKey!.enrollId;
  r.o.ship_public_key = NEW_PUB; r.k.useOptions(r.o); r.confirm(); await r.tap("running");
  r.o.ship_public_key = PUB; r.f.disk = backup; r.boot();
  expect(r.k.st.pinnedKey).toMatchObject({ key: PUB, enrollId: enroll }); expect(r.k.st.pinnedKey!.confirmed! > 0).toBe(true);
  expect(await r.send(old)).toBe(409); expect(await r.tell("challenge", { say: "running" })).toBe(409);
  expect(await r.send(await r.make("running", { challenge: "00" }))).toBe(409); expect((await r.view()).stop).toBe("not known");
});
test("a failed version never counts as well: reinstalled, 15 minutes good and the pause ended, it stays held", async () => {
  const r = await fine(); await r.install("0.29.2", null); expect((await r.view()).state).toBe("failed");
  await r.install("0.29.2"); expect(r.k.st.hold!.apps[H].well?.version).toBe("0.29.2");   // the watch's own record says well
  await r.tap(H); const v = await r.view();
  expect(v).toMatchObject({ paused: false, state: "failed", auto: false }); expect(v.why).toContain("the installed version: failed (0.29.2 didn't work after an install, so it never counts as well)");
});
test("head words: an older one replayed, twenty replays, and the failed head under another version", async () => {
  const r = await fine(), name = async (version: string, n: number) => r.make("head", { app: H, version, head: head(n) });
  const w1 = await name("0.29.2", 1), w3 = await name("0.29.3", 3);
  for (const w of [w1, w3]) expect(await r.send(w)).toBe(200);
  expect(await r.send(await name("0.29.2", 2))).toBe(409);
  const named = structuredClone(r.k.st.hold!.named); for (let i = 0; i < 20; i++) expect(await r.send(w1)).toBe(200); expect(r.k.st.hold!.named).toEqual(named);
  await r.install("0.29.2", null); expect(r.k.st.hold!.failed).toContainEqual({ app: H, version: "0.29.2", head: head(1) });
  expect(await r.send(await name("0.29.6", 1))).toBe(409); expect((await r.view("0.29.6", head(1))).offered).toBe("failed");
  // a name is made room for only once its version is judged
  const r2 = await fine(); for (let i = 0; i < NAMED_MAX; i++) expect(await r2.send(await r2.make("head", { app: H, version: `0.30.${i}`, head: head(100 + i) }))).toBe(200);
  expect(await r2.send(await r2.make("head", { app: H, version: "0.31.0", head: head(99) }))).toBe(409);
  await r2.install("0.30.0"); expect(await r2.send(await r2.make("head", { app: H, version: "0.31.0", head: head(99) }))).toBe(200);
  expect(r2.k.st.hold!.named.map((n) => n.version)).not.toContain("0.30.0");
});
test("a version that failed after the backup stays failed: from the mark, or from the list beside it", async () => {
  for (const how of ["mark", "bad", "list", "downgrade"]) {
    const r = await fine(), backup = JSON.parse(r.f.disk); await r.install("0.29.2", null); await r.install("0.29.3", null);
    rmSync(`${r.dir}/${how === "mark" || how === "bad" ? "hold-failed" : "hold-mark"}`); if (how === "downgrade") delete backup.hold;
    if (how === "bad") { const m = r.k.hold.file!.read(); m.next.failed = []; r.k.hold.file!.write(m); }   // its pause's record alone
    r.f.disk = JSON.stringify(backup); r.boot(); await r.poll();
    expect((await r.view("0.29.3")).offered).toBe("failed"); expect((await r.view()).state).toBe("failed");
    if (how !== "bad") expect((await r.view("0.29.2")).offered).toBe("failed");   // the second one's record replaced the first's
  }
});
test("the first failed or unreadable Supervisor read makes the installed version not known", async () => {
  for (const info of [null, { version: "x", state: "started" }]) {
    const r = await fine(); expect((await r.view()).state).toBe("well");
    r.f.info = info; await r.poll(1); expect(await r.view()).toMatchObject({ state: "not known", version: null });
  }
});
test("a mark not written is told once, and the file catches up after a tap", async () => {
  const r = await fine(), file = r.k.hold.file!, write = file.write, pages = () => r.k.st.queue.filter((q) => q.kind === "hold mark").length;
  file.write = () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); };
  for (let i = 0; i < 2; i++) expect(await r.tell("stop")).toBe(200);
  expect(await r.view()).toMatchObject({ mark_ok: false, mark_error: "ENOSPC" }); expect(pages()).toBe(1);
  file.write = write; await r.tap("running"); expect(await r.view()).toMatchObject({ mark_ok: true, mark_error: null }); expect(pages()).toBe(1);
  expect(file.read().next.taps.running).toBe(r.f.now);
});
test("the enrollment is nested: it can't override the answer", async () => {
  const r = await fine();
  for (const a of [await r.view(), await r.call("", { do: "challenge", say: "running" }), await r.call("", { do: "nothing" })]) {
    expect(Object.keys(a)).not.toEqual(expect.arrayContaining(["key_fp"])); for (const k of Object.keys(r.k.enrollment())) expect(a).not.toHaveProperty(k);
    expect(Object.keys(a.enrollment).sort()).toEqual(Object.keys(r.k.enrollment()).sort());
  }
  const v = await r.view(); expect(v.status).toBeUndefined(); expect(v).toMatchObject({ auto: false, why: NONE });
  expect((await r.call("", { do: "nothing" })).status).toBe("refused");
});
test("a second bad version while the trouble is open is saved at once", async () => {
  const r = await fine(); await r.install("0.29.2", null);
  r.f.info = { version: "0.29.3", state: "started" }; r.f.answer = null;
  for (let i = 0; i < 3 * END && !r.k.st.hold!.failed.some((f) => f.version === "0.29.3"); i++) await r.poll(1);
  expect(JSON.parse(r.f.disk).hold.failed).toContainEqual({ app: H, version: "0.29.3", head: "" });
});

// Round 2 of its review: no trust is bootstrapped from a state that could be a restore.
test("a pre-0.4.0 backup with a confirmed, since-replaced key, restored with the mark gone, can't sign a loosening word", async () => {
  const r = rig(), backup = JSON.parse(r.f.disk); delete backup.hold;   // as 0.3.0 wrote it, its key confirmed
  expect(readFileSync(`${r.dir}/hold-init`, "utf8")).not.toBe("");   // the marker of this disk's first start
  r.o.ship_public_key = NEW_PUB; r.k.useOptions(r.o); r.confirm(); await r.tap("running");
  backup.heartbeat = r.f.now; r.o.ship_public_key = PUB; r.f.disk = JSON.stringify(backup); rmSync(`${r.dir}/hold-mark`); r.boot();
  expect(r.k.st.pinnedKey!.confirmed! > 0).toBe(true); expect(r.logs).toContain("installs: this disk was set up and its mark is gone: a restore");
  expect(await r.tell("challenge", { say: "running" })).toBe(409);
  for (const say of TAPS) expect(await r.send(await r.make(say, {}, LINK.privateKey))).toBe(409);
  expect(await r.view()).toMatchObject(HELD);
  r.confirm(); await r.tap("running"); expect((await r.view()).stop).toBe("running");   // his confirm at the device is the way back
});
test("head bindings are kept for good beside the mark; the list of names is work only", async () => {
  const H_ = (version: string, n: number, r: Awaited<ReturnType<typeof fine>>) => r.make("head", { app: H, version, head: head(n) });
  // twenty names for versions never installed expire after 14 days, and a replayed word doesn't bring one back
  let r = await fine(); const first = await H_("0.30.0", 100, r);
  expect(await r.send(first)).toBe(200); for (let i = 1; i < NAMED_MAX; i++) expect(await r.send(await H_(`0.30.${i}`, 100 + i, r))).toBe(200);
  expect(await r.send(await H_("0.31.0", 99, r))).toBe(409);
  r.f.now += NAMED_MS + 1; expect(await r.send(await H_("0.31.0", 99, r))).toBe(200); expect(r.k.st.hold!.named.map((n) => n.version)).toEqual(["0.31.0"]);
  expect(await r.send(first)).toBe(200); expect(r.k.st.hold!.named).toHaveLength(1);
  expect(await r.send(await H_("0.30.0", 98, r))).toBe(409);   // its binding outlives its name
  // a well version's name made room for, then a failure of that version: its real head
  r = await fine(); expect(await r.send(await H_("0.30.0", 100, r))).toBe(200); await r.install("0.30.0");
  for (let i = 1; i < NAMED_MAX; i++) expect(await r.send(await H_(`0.31.${i}`, 100 + i, r))).toBe(200);
  expect(await r.send(await H_("0.31.0", 99, r))).toBe(200); expect(r.k.st.hold!.named.map((n) => n.version)).not.toContain("0.30.0");
  await r.install("0.29.9"); await r.install("0.30.0", null); expect(r.k.st.hold!.failed).toContainEqual({ app: H, version: "0.30.0", head: head(100) });
  // a failed head named under another version: that version, installed and working, counts as failed
  r = await fine(); for (const v of ["0.29.6", "0.29.2"]) expect(await r.send(await H_(v, 1, r))).toBe(200);
  await r.install("0.29.6"); for (let i = 0; i < NAMED_MAX - 1; i++) expect(await r.send(await H_(`0.31.${i}`, 100 + i, r))).toBe(200);
  expect(r.k.st.hold!.named.map((n) => n.version)).not.toContain("0.29.6");
  await r.install("0.29.2", null); await r.install("0.29.6"); expect((await r.view("0.29.6", head(1))).state).toBe("failed");
});
test("Cain's token cancelling his open tap three times in a day is told once", async () => {
  const r = await fine(), pages = () => r.k.st.queue.filter((q) => q.kind === "hold taps cancelled").length;
  for (let i = 0; i < 3; i++) expect(await r.tell("stop")).toBe(200);   // no tap on its way: nothing cancelled
  for (let i = 0; i < 4; i++) { await r.make("running"); expect(pages()).toBe(i < 3 ? 0 : 1); expect(await r.tell("stop")).toBe(200); r.f.now += 60_000; }
  expect(pages()).toBe(1);
  const stop = await r.make("stop"); expect(await r.send(stop)).toBe(200); expect(pages()).toBe(1);   // his own signed Stop isn't counted
});
test("the failed list's health is its own: a line not whole or a failed append is paged once; every failed one is read back", async () => {
  let r = await fine(); const pages = (k = r.k) => k.st.queue.filter((q) => q.kind === "hold journal").length;
  for (let i = 0; i < 60; i++) for (let j = 0; j < 2; j++) r.k.hold.file!.fail!({ app: H, version: `0.40.${i}`, head: "" });
  r.boot(); expect(r.k.st.hold!.failed.filter((f) => f.version.startsWith("0.40.")).length).toBe(60);   // the oldest too, once each
  expect(await r.view()).toMatchObject({ journal_ok: true, mark_ok: true }); expect(pages()).toBe(0);
  // round 3: a line never read whole is paged once, and the file is written again whole from every failed one
  appendFileSync(`${r.dir}/hold-failed`, "{not whole\n"); r.boot(); expect(r.logs).toContain("installs: journalErr: 1 line(s) not whole"); r.boot();
  expect(await r.view()).toMatchObject({ journal_ok: true, mark_ok: true }); expect(pages()).toBe(1);
  expect(r.k.hold.file!.failed!()).toEqual(r.k.st.hold!.failed);
  const full = () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); };
  r = await fine(); r.k.hold.file!.fail = full;
  await r.install("0.29.2", null); expect(await r.view()).toMatchObject({ journal_ok: false, journal_error: `${H} 0.29.2 not appended: ENOSPC` }); expect(pages()).toBe(1);
  // round 3: through a restart, the state's failed one goes back into the file; until it does, it isn't ok
  const file = r.k.hold.file!; file.put = full; r.k.hold.start(); expect(await r.view()).toMatchObject({ journal_ok: false, journal_error: "not written again: ENOSPC" });
  r.boot(); expect(await r.view()).toMatchObject({ journal_ok: true, journal_error: null }); expect(pages()).toBe(1);
  expect(r.k.hold.file!.failed!()).toContainEqual({ app: H, version: "0.29.2", head: "" });
});

// Round 3 of its review: the bindings are verified, or nothing is taken from them.
test("bindings missing, not whole or not read: paged once and shown, no name taken, no head not failed; an evicted version's head comes back", async () => {
  for (const how of ["missing", "not whole", "not read"]) {
    const r = await fine(), name = async (v: string, n: number) => r.send(await r.make("head", { app: H, version: v, head: head(n) })), file = `${r.dir}/hold-heads`;
    const pages = () => r.k.st.queue.filter((q) => q.kind === "hold heads").length, failed = () => r.k.st.hold!.failed.filter((f) => f.version === "0.30.0");
    expect(await name("0.30.0", 100)).toBe(200); await r.install("0.30.0");
    for (let i = 0; i < NAMED_MAX; i++) expect(await name(`0.31.${i}`, 100 + i + 1)).toBe(200);
    expect(r.k.st.hold!.named.map((n) => n.version)).not.toContain("0.30.0");   // evicted
    const whole = readFileSync(file, "utf8"); rmSync(file);
    if (how === "not whole") writeFileSync(file, `${whole}{"app":\n`); if (how === "not read") mkdirSync(file);
    r.boot(); expect(await r.view("0.32.0", head(97))).toMatchObject({ heads_ok: false, offered: "not known", auto: false }); expect(pages()).toBe(1);
    for (const [v, n] of [["0.30.0", 98], ["0.32.0", 97]] as const) expect(await name(v, n)).toBe(503);
    await r.install("0.29.9"); await r.install("0.30.0", null); expect((await r.view()).state).toBe("failed");
    expect(failed().map((f) => f.head)).toEqual(how === "not whole" ? [head(100)] : [""]);   // only the heads it knows
    rmSync(file, { recursive: true, force: true }); writeFileSync(file, whole); r.boot();
    expect(await r.view("0.33.0", head(100))).toMatchObject({ heads_ok: true, heads_error: null, offered: "failed" }); expect(pages()).toBe(1);
    expect(failed().map((f) => f.head)).toContain(head(100));
  }
});
test("a line torn by a crash doesn't swallow the next one, in either list", () => {
  const dir = mkdtempSync(`${tmpdir()}/keeper-hold-`), m = holdMark(dir), f = { app: H, version: "0.29.2", head: head(1) };
  m.init(); writeFileSync(`${dir}/hold-failed`, '{"app":'); writeFileSync(`${dir}/hold-heads`, '{"app":');
  m.fail(f); m.bind(f); expect(m.failed()).toEqual([null, f]); expect(m.heads()).toBe(`{"app":\n${JSON.stringify(f)}\n`);
});

// Round 4 of its review.
type R = Awaited<ReturnType<typeof fine>>;
const nameIt = async (r: R, v: string, n: number) => r.send(await r.make("head", { app: H, version: v, head: head(n) }));
const paged = (r: R, kind: string) => r.k.st.queue.filter((q) => q.kind === kind).length;
const ENOSPC = () => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); };
test("1: the bindings are read again when their file changes; after setup a missing file is never made again", async () => {
  for (const how of ["missing", "emptied"]) {
    const r = await fine(), file = `${r.dir}/hold-heads`; expect(await nameIt(r, "0.30.0", 100)).toBe(200);
    if (how === "missing") rmSync(file); else writeFileSync(file, "");
    expect(await nameIt(r, "0.30.1", 101)).toBe(503); expect(existsSync(file)).toBe(how === "emptied");
    expect(await r.view()).toMatchObject({ heads_ok: false }); expect(paged(r, "hold heads")).toBe(1);
  }  const dir = mkdtempSync(`${tmpdir()}/keeper-hold-`), m = holdMark(dir); m.init(); rmSync(`${dir}/hold-heads`);
  expect(() => m.bind({ app: H, version: "0.29.2", head: head(1) })).toThrow(); expect(existsSync(`${dir}/hold-heads`)).toBe(false);
});
test("2: every byte is written, however short each write; a failed append refuses names until a start", async () => {
  const dir = mkdtempSync(`${tmpdir()}/keeper-hold-`), f = { app: H, version: "0.29.2", head: head(1) }; let calls = 0;
  const m = holdMark(dir, (fd, b, o) => { calls++; return writeSync(fd, b, o, Math.min(3, b.length - o)); });
  m.init(); m.bind(f); m.fail(f); expect(m.heads()).toBe(`${JSON.stringify(f)}\n`); expect(m.failed()).toEqual([f]); expect(calls).toBeGreaterThan(20);
  expect(() => holdMark(dir, () => 0).bind(f)).toThrow("nothing written");
  for (const list of ["bind", "fail"] as const) {
    const r = await fine(), file = r.k.hold.file!, was = file[list]!; file[list] = ENOSPC;
    if (list === "bind") expect(await nameIt(r, "0.30.0", 100)).toBe(503); else await r.install("0.29.2", null);
    file[list] = was; expect(await nameIt(r, "0.30.1", 101)).toBe(503); expect(paged(r, `hold ${list === "bind" ? "heads" : "journal"}`)).toBe(1);
    r.boot(); expect(await nameIt(r, "0.30.1", 101)).toBe(200);
  }
});
test("3: a rotation attested keeps the hold's enrollment: one not trusted at the start stays so until his key-confirm", async () => {
  const r = await fine(); rmSync(`${r.dir}/hold-mark`); r.boot(); r.k.st.oldKey = { id: "0123456789abcdef", seenAt: T0 };
  const v: any = r.k.rotationView(CAIN).body, pl = Buffer.from(JSON.stringify({ v: 2, kind: "hc-key-rotated", id: v.old_key_id, enroll: v.enroll_id, challenge: v.challenge, exp: Math.floor(r.f.now / 1000) + 600 })).toString("base64url");
  expect((await r.k.attestRotation(CAIN, { attestation: `rot1.${pl}.${sign(null, Buffer.from(`rot1.${pl}`), LINK.privateKey).toString("base64url")}` })).status).toBe(200);
  expect(await r.tell("challenge", { say: "running" })).toBe(409); r.confirm(); expect(await r.tell("challenge", { say: "running" })).toBe(200);
});
test("4: a bindings fault holds until a start has read them whole and added their failed heads", async () => {
  const r = await fine(), file = `${r.dir}/hold-heads`; expect(await nameIt(r, "0.30.0", 100)).toBe(200);
  const whole = readFileSync(file, "utf8"); writeFileSync(file, `{"app":\n${whole}`); r.boot(); expect((await r.view()).heads_ok).toBe(false);
  writeFileSync(file, whole); expect((await r.view()).heads_ok).toBe(false); expect(await nameIt(r, "0.30.1", 101)).toBe(503);
  r.boot(); expect((await r.view()).heads_ok).toBe(true); expect(await nameIt(r, "0.30.1", 101)).toBe(200);
});
test("5: Cain's cancellations and the day's notice outlast a restart", async () => {
  const r = await fine(), pages = () => paged(r, "hold taps cancelled"), cancel = async (n: number) => { for (let i = 0; i < n; i++) { await r.make("running"); await r.tell("stop"); r.f.now += 60_000; } };
  await cancel(2); r.boot(); await cancel(1); expect(pages()).toBe(1); r.boot(); await cancel(3); expect(pages()).toBe(1);
  r.f.now += 86_400_000; r.boot(); r.confirm(); expect(r.k.st.hold!.voids).toEqual({}); await cancel(3); expect(pages()).toBe(2);
  expect(parseHold({ ...r.k.st.hold, voids: { running: [1, 2, 3, 4] } }).voids).toBeUndefined();
});
test("6: a hold with its first-start marker gone is a fault, never a first start; a first start not recorded pages", async () => {
  for (const gone of [["hold-init"], ["hold-init", "hold-heads"]]) {
    const r = await fine(); for (const g of gone) rmSync(`${r.dir}/${g}`); r.boot();
    expect(await r.view()).toMatchObject({ heads_ok: false, heads_error: "hold-init is missing" }); expect(existsSync(`${r.dir}/hold-init`)).toBe(false);
    expect(await nameIt(r, "0.30.0", 100)).toBe(503); r.boot(); expect(paged(r, "hold heads")).toBe(1);
  }
  const r = rig(), disk = JSON.parse(r.f.disk); delete disk.hold; r.f.disk = JSON.stringify(disk);
  for (const g of ["hold-init", "hold-heads", "hold-mark"]) rmSync(`${r.dir}/${g}`); symlinkSync(`${r.dir}/nowhere/x`, `${r.dir}/hold-init`); r.boot();
  expect((await r.view()).heads_ok).toBe(false); expect(paged(r as any, "hold heads")).toBe(1);
  expect(r.k.st.queue.find((q) => q.kind === "hold heads")!.body).toContain("its first start isn't recorded");
});
test("7: an App's record that isn't an object is held, and the watch and a pause still work", async () => {
  for (const bad of [5, "x", []]) {
    const r = await fine(), disk = JSON.parse(r.f.disk); expect(parseHold({ ...disk.hold, apps: { [H]: bad } })).toEqual({ apps: {}, failed: disk.hold.failed, named: [] });
    disk.hold.apps[H] = bad; r.f.disk = JSON.stringify(disk); r.boot(); await r.install("0.29.2", null);
    expect(await r.view()).toMatchObject({ paused: true, state: "failed" }); expect(await r.tell("pause", { app: H })).toBe(200);
  }
});
test("8: one torn last line of the bindings is cut at the start; a torn line before others stays a fault", async () => {
  for (const mid of [false, true]) {
    const r = await fine(), file = `${r.dir}/hold-heads`; expect(await nameIt(r, "0.30.0", 100)).toBe(200); const whole = readFileSync(file, "utf8");
    writeFileSync(file, mid ? `{"app":\n${whole}` : `${whole}{"app":"0fc`); r.boot();
    expect((await r.view()).heads_ok).toBe(!mid); if (!mid) { expect(readFileSync(file, "utf8")).toBe(whole); expect(await nameIt(r, "0.30.1", 101)).toBe(200); }
  }
});
test("9: a head is not named unless it is the one bound to that version", async () => {
  const r = await fine(); expect(await nameIt(r, "0.30.0", 100)).toBe(200);
  const v = await r.view("0.30.0", head(101)); expect(v.offered).toBe("not named"); expect(v.why).toContain("that head: not named (another head is named for 0.30.0)");
  expect((await r.view("0.30.0", head(100))).offered).toBe("not failed");
});
test("10: a fault's page is saved at once: a restart neither loses nor repeats it", async () => {
  let r = await fine(); const file = r.k.hold.file!, bind = file.bind!; file.bind = ENOSPC;
  expect(await nameIt(r, "0.30.0", 100)).toBe(503); file.bind = bind; r.boot(); r.boot(); expect(paged(r, "hold heads")).toBe(1);
  r = await fine(); r.k.hold.file!.write = ENOSPC; r.k.hold.keyed(); r.boot(); r.boot(); expect(paged(r, "hold mark")).toBe(1);
});

// Review round 5: the bindings acknowledged are checkpointed, and nothing short of them is taken.
const two = async () => { const r = await fine(); for (const n of [0, 1]) expect(await nameIt(r, `0.30.${n}`, 100 + n)).toBe(200); return r; };
test("checkpoint: a truncation at a line boundary, while Keeper is down or running, is a fault no start clears", async () => {
  for (const down of [true, false]) {
    const r = await two(), file = `${r.dir}/hold-heads`, first = readFileSync(file, "utf8").split("\n")[0] + "\n";
    if (down) { writeFileSync(file, first); r.boot(); } else { writeFileSync(file, first); expect((await r.view()).heads_ok).toBe(false); }
    for (let i = 0; i < 2; i++) { r.boot(); expect(await r.view()).toMatchObject({ heads_ok: false, heads_error: "not the 2 line(s) acknowledged" }); }
    expect(await nameIt(r, "0.30.2", 102)).toBe(503); expect(paged(r, "hold heads")).toBe(1);
    expect(r.k.hold.file!.read().next.cp).toEqual(r.k.st.hold!.cp); expect(r.k.st.hold!.cp!.n).toBe(2);   // in the mark and the state
  }
});
test("checkpoint: hold-init deleted while Keeper runs is a fault at once; hold-heads is never made by an append", async () => {
  const r = await fine(); rmSync(`${r.dir}/hold-init`);
  expect(await r.view()).toMatchObject({ heads_ok: false, heads_error: "hold-init is missing" }); expect(paged(r, "hold heads")).toBe(1);
  rmSync(`${r.dir}/hold-heads`); expect(await nameIt(r, "0.30.0", 100)).toBe(503); expect(existsSync(`${r.dir}/hold-heads`)).toBe(false);
  expect(r.k.st.queue.find((q) => q.kind === "hold heads")!.body).toContain("confirm the Ship key again at the device");
});
test("checkpoint: a damaged last line that was acknowledged is kept and refused, never cut", async () => {
  const r = await two(), file = `${r.dir}/hold-heads`, torn = readFileSync(file, "utf8").slice(0, -5); writeFileSync(file, torn); r.boot();
  expect(readFileSync(file, "utf8")).toBe(torn); expect((await r.view()).heads_ok).toBe(false); expect(await nameIt(r, "0.30.2", 102)).toBe(503);
  rmSync(`${r.dir}/hold-mark`); writeFileSync(file, `${torn}5"}\n{"app":`); r.boot(); expect(readFileSync(file, "utf8")).toEndWith('{"app":');   // no mark: the boundary isn't known
});
test("checkpoint: his key-confirm is the way back when hold-init is missing; every failed version stays held", async () => {
  for (const empty of [true, false]) {
    const r = await two(); await r.install("0.29.2", null);
    for (const f of empty ? ["hold-init", "hold-heads", "hold-mark", "hold-failed"] : ["hold-init"]) rmSync(`${r.dir}/${f}`);
    r.boot(); expect(await r.view()).toMatchObject({ heads_ok: false, heads_error: "hold-init is missing" }); expect(await nameIt(r, "0.30.5", 105)).not.toBe(200);
    r.confirm(); expect(existsSync(`${r.dir}/hold-init`)).toBe(true); expect((await r.view()).heads_ok).toBe(true);
    expect(r.k.st.hold!.cp!.n).toBe(empty ? 0 : 2); expect(await nameIt(r, "0.30.5", 105)).toBe(200); r.boot();
    expect((await r.view("0.29.2", head(7))).offered).toBe("failed"); expect((await r.view()).heads_ok).toBe(true);
    expect(await nameIt(r, "0.30.1", 109)).toBe(409);   // still in the list of names
  }
});
test("checkpoint: a crash between the writes keeps a latched fault, not paged again", async () => {
  const r = await fine(), file = `${r.dir}/hold-heads`; expect(await nameIt(r, "0.30.0", 100)).toBe(200);
  writeFileSync(file, `{"app":\n${readFileSync(file, "utf8")}`); expect((await r.view()).heads_ok).toBe(false);
  const s = r.k.st.hold!, next = { ...structuredClone(s), mark: "f".repeat(16) }; delete next.headsErr; r.k.hold.file!.write({ was: s.mark, next });
  r.boot(); expect(r.k.st.hold!.mark).toBe("f".repeat(16)); expect((await r.view()).heads_ok).toBe(false); expect(paged(r, "hold heads")).toBe(1);
});
test("checkpoint: inside a tap or a start a fault or mark is saved by the outer save only", async () => {
  const r = await fine(), file = r.k.hold.file!, write = file.write; file.write = ENOSPC; await r.tell("stop"); file.write = write;
  const save = r.k.save.bind(r.k); let n = 0; r.k.save = () => ++n === 1 && save();
  expect(await r.tell("pause", { app: H })).toBe(200); expect(n).toBe(1); r.k.save = save;   // the mark's error cleared, in one write
  n = r.f.writes; r.boot(); const one = r.f.writes - n; n = r.f.writes; rmSync(`${r.dir}/hold-init`); r.boot(); expect(r.f.writes - n).toBe(one); expect(paged(r, "hold heads")).toBe(1);
  r.k.save = () => false; expect(await nameIt(r, "0.30.0", 100)).toBe(503); expect(n = r.f.writes).toBe(r.f.writes);
});

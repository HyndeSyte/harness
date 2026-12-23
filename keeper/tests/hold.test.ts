// Keeper 0.4.0: what is held against installs with no tap (hold.ts), through Keeper's own service, its state and the install watch.
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keeper, keyFp, loadState, POLL_MS, REWIND_MS } from "../rootfs/opt/keeper/core.ts";
import { CHALLENGE_MS, DRILL_WHY, parseHold } from "../rootfs/opt/keeper/hold.ts";
import { FRESH_MS, InstallWatch, WATCH_MS } from "../rootfs/opt/keeper/install.ts";
import { handle } from "../rootfs/opt/keeper/server.ts";

const H = "0fcc2575_harness", CAIN = "0fcc2575_cain", T0 = Date.parse("2026-12-23T15:00:00Z"), END = WATCH_MS / POLL_MS;
const LINK = generateKeyPairSync("ed25519"), OTHER = generateKeyPairSync("ed25519").privateKey, ENROLL = "ab".repeat(8);
const PUB = LINK.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const TOK = "cain-test-token-0001", TOK_H = "harness-test-token-01";
const opts = { watch: [CAIN], report: [`${H}:8098`], tokens: [`${CAIN}=${TOK}`, `${H}=${TOK_H}`], ship_public_key: PUB };
const head = (n: number) => n.toString(16).padStart(40, "0");
const rep = (version: string, status = "ok") => ({ format: 1, app: "harness", version, build: "0123456789abcdef", status, invariants: {} });
const first = () => ({ format: 1, createdAt: T0 - 1000, heartbeat: T0, pinnedKey: { key: PUB, fp: keyFp(PUB), at: 1, confirmed: 1, enrollId: ENROLL } }) as any;

// One Keeper with its watch, on one disk. boot() is a restart: only the disk stays.
function rig(disk: any = first()) {
  const f = { now: T0, mono: 1000, disk: JSON.stringify(disk), saves: true, writes: 0, info: { version: "0.29.0", state: "started" } as any, answer: rep("0.29.0") as unknown, url: "https://hc.example/ping/x", pages: [] as string[] };
  let k: Keeper, w: InstallWatch;
  const no = async () => null as any;
  const boot = () => {
    let saved: any = null; try { saved = JSON.parse(f.disk); } catch { /* as main.ts readJson */ }
    k = new Keeper({ now: () => f.now, version: "0.4.0", self: "0fcc2575_keeper", log: () => {}, options: () => opts, appInfo: no, backupInfo: no, makeBackup: no, restore: no, job: no, live: no, ready: no, ping: no,
      save: (s: any) => { if (!f.saves) return false; f.writes++; f.disk = JSON.stringify(s); return true; } } as any, saved);
    k.useOptions(opts); k.start();
    w = new InstallWatch({ now: () => f.now, mono: () => f.mono, alert: () => ({ url: f.url, why: "" }), info: async () => f.info, read: async () => f.answer, ping: async (u, b) => { if (u.endsWith("/fail")) f.pages.push(b); return true; },
      hold: k.hold, recs: () => (k.st.installs ??= {}), save: () => { k.save(); }, log: () => {}, name: () => "Harness" });
    k.hold.fresh = (s) => w.fresh(s);
  };
  boot();
  const poll = async (n = 1) => { for (let i = 0; i < n; i++) { f.now += POLL_MS; f.mono += POLL_MS; await w.poll({ [H]: 8098 }); } };
  const call = async (method: string, path: string, body?: unknown, token = TOK) => {
    const r = await handle(k, new Request(`http://keeper${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), "172.30.33.5", () => {});
    return { status: r.status, ...(await r.json()) as any };
  };
  const view = (version = "0.29.9", h = head(9)) => call("GET", `/installs?app=${H}&version=${version}&head=${h}`);
  const hold = (what: string, app = "") => call("POST", "/installs/hold", { what, app });
  // his tap: a fresh challenge, signed by the link. over: what someone else might send
  const make = async (say: string, over: any = {}, key: KeyObject = LINK.privateKey, prefix = "own1") => {
    const c = await call("POST", "/installs/challenge", {});
    const p = Buffer.from(JSON.stringify({ v: 1, kind: "installs", say, app: say === "clear" ? H : "", enroll: c.enroll_id, challenge: c.challenge, ...over })).toString("base64url");
    return `${prefix}.${p}.${sign(null, Buffer.from(`${prefix}.${p}`), key).toString("base64url")}`;
  };
  const send = (word: unknown) => call("POST", "/installs/word", { word });
  const tap = async (say: string) => { const r = await send(await make(say)); expect(r.status).toBe(200); };
  const install = async (version: string, answer: unknown) => { f.info = { version, state: "started" }; f.answer = answer; await poll(END + 2); };
  // everything fine: a good watched install and his three taps
  const fine = async () => { await poll(); await install("0.29.1", rep("0.29.1")); for (const say of ["running", "alone", "clear"]) await tap(say); return r; };
  const r = { f, boot, poll, call, view, hold, make, send, tap, install, fine, get k() { return k; } };
  return r;
}

describe("0.4.0: the answer", () => {
  test("from empty nothing is fine; with all of it right only the missing drill record is left, so it never says yes", async () => {
    const r = rig(), e = await r.view();
    expect(e).toMatchObject({ status: 200, auto: false, stop: "not known", alone: false, paused: true, install: { state: "not known", version: null }, offered: "not failed", enroll_id: ENROLL });
    await r.fine();
    expect(await r.view()).toMatchObject({ auto: false, why: [DRILL_WHY], stop: "running", alone: true, paused: false, paused_why: "", install: { state: "well", version: "0.29.1" } });
  });
  test("asking saves nothing; only Cain's App may ask or tell, and only for Harness", async () => {
    const r = await rig().fine(), n = r.f.writes, disk = r.f.disk;
    await r.view(); expect(r.f.writes).toBe(n); expect(r.f.disk).toBe(disk);
    for (const [m, p] of [["GET", `/installs?app=${H}`], ["POST", "/installs/hold"], ["POST", "/installs/word"]]) expect((await r.call(m, p, m === "POST" ? { what: "stop" } : undefined, TOK_H)).status).toBe(403);
    expect((await r.call("GET", `/installs?app=${CAIN}`)).status).toBe(400); expect((await r.hold("pause", CAIN)).status).toBe(400); expect((await r.hold("running")).status).toBe(400);
    expect((await r.view("0.29.9", "x")).offered).toBe("not known"); expect((await r.call("POST", "/installs/clear", {})).status).toBe(404);
  });
  test("what is installed isn't known while the watch is off, the Supervisor is silent, or the last read is old", async () => {
    const state = async (r: any) => (await r.view()).install.state;
    const a = await rig().fine(); a.f.mono += FRESH_MS + 1; expect(await state(a)).toBe("not known"); await a.poll(); expect(await state(a)).toBe("well");
    a.f.info = null; await a.poll(); expect(await state(a)).toBe("not known");
    const b = await rig().fine(); b.f.url = ""; await b.poll(); expect(await state(b)).toBe("not known");
    const c = await rig().fine(); c.boot(); expect(await state(c)).toBe("not known"); await c.poll(); expect(await state(c)).toBe("well");
  });
});

describe("0.4.0: Stop and the switch outlive Cain", () => {
  test("Stop, then Cain restored from an older backup: still stopped, whatever that Cain sends", async () => {
    const r = rig(); const old = await r.make("running"); expect((await r.send(old)).status).toBe(200);
    const unsent = await r.make("running");                       // signed before the Stop, sent after it
    expect((await r.hold("stop")).status).toBe(200); expect((await r.hold("ask")).status).toBe(200);
    // the restored Cain has the same token and key and thinks nothing is stopped; it has no new tap
    for (const word of [old, unsent, "", null, { say: "running" }]) expect((await r.send(word)).status).toBe(409);
    await r.hold("pause", H); await r.call("POST", "/installs/challenge", {});
    r.boot(); expect(await r.view()).toMatchObject({ stop: "stopped", alone: false, paused: true });
    await r.tap("running"); expect((await r.view()).stop).toBe("running");
  });
  test("a word that isn't his tap's is refused", async () => {
    const r = rig(); await r.hold("stop");
    for (const w of [await r.make("running", {}, OTHER), await r.make("running", {}, LINK.privateKey, "rot1"), await r.make("running", { enroll: "0".repeat(16) }), await r.make("running", { challenge: "0".repeat(24) }), await r.make("running", { kind: "hc-key-rotated" }),
      await r.make("running", { v: 2 }), await r.make("running", { app: H }), await r.make("clear", { app: CAIN }), await r.make("everything")]) expect((await r.send(w)).status).toBe(409);
    const late = await r.make("running"); r.f.now += CHALLENGE_MS + 1; expect((await r.send(late)).status).toBe(409);
    const tampered = (await r.make("alone")).split("."); tampered[1] = Buffer.from(Buffer.from(tampered[1], "base64url").toString().replace("alone", "running")).toString("base64url");
    expect((await r.send(tampered.join("."))).status).toBe(409); expect((await r.view()).stop).toBe("stopped");
    delete r.k.st.pinnedKey!.confirmed; expect((await r.call("POST", "/installs/challenge", {})).status).toBe(409);
  });
  test("a word that couldn't be saved isn't taken; a Stop that couldn't be saved holds", async () => {
    const r = rig(); await r.hold("stop"); const w = await r.make("running");
    r.f.saves = false; expect((await r.send(w)).status).toBe(503); expect((await r.view()).stop).toBe("stopped");
    r.f.saves = true; await r.tap("running"); r.f.saves = false; expect((await r.hold("stop")).status).toBe(503); expect((await r.view()).stop).toBe("stopped");
  });
});

describe("0.4.0: the pause and what failed", () => {
  test("a bad install pauses in the write that pages; the pause outlives restarts and a good version; only his tap ends it", async () => {
    const r = await rig().fine(); await r.call("POST", "/installs/head", { app: H, version: "0.29.2", head: head(2) });
    const early = await r.make("clear");                         // signed before the bad install
    await r.install("0.29.2", null); expect(r.f.pages.length).toBe(1);
    expect((await r.send(early)).status).toBe(409);
    expect(await r.view()).toMatchObject({ paused: true, paused_why: "0.29.2 didn't work after its install: it doesn't answer", install: { state: "bad" }, stop: "running" });
    r.boot(); await r.install("0.29.3", rep("0.29.3")); expect(await r.view()).toMatchObject({ paused: true, install: { state: "well" } });
    // the failed head offered again, by either name, also after his tap
    await r.tap("clear"); expect((await r.view()).paused).toBe(false);
    for (const [v, h] of [["0.29.2", head(2)], ["0.29.4", head(2)], ["0.29.2", head(4)]] as const) { const a = await r.view(v, h); expect(a.offered).toBe("failed"); expect(a.why).toContain("that version or head failed before"); }
    expect((await r.view("0.29.4", head(4))).offered).toBe("not failed");
  });
  test("Keeper restarted mid-watch: watching, never well early, and the same bad install found and held", async () => {
    const r = await rig().fine(); r.f.info = { version: "0.29.2", state: "started" }; r.f.answer = null; await r.poll(20);
    r.boot(); await r.poll(); expect((await r.view()).install).toMatchObject({ state: "watching", version: "0.29.2" });
    await r.poll(12); expect(await r.view()).toMatchObject({ paused: true, install: { state: "bad" } }); expect(r.f.pages.length).toBe(1);
  });
  test("a second bad version adds no page and is held too; his tap isn't undone by the install he cleared", async () => {
    const r = await rig().fine(); await r.install("0.29.2", null); await r.tap("clear"); await r.poll(5); expect((await r.view()).paused).toBe(false);
    await r.install("0.29.3", null); expect(r.f.pages.length).toBe(1);
    r.boot(); await r.poll(); expect(await r.view("0.29.3")).toMatchObject({ paused: true, offered: "failed", install: { state: "bad" } });
    expect((await r.view("0.29.2")).offered).toBe("failed");
  });
  test("a head is named before its install, not changed after", async () => {
    const r = await rig().fine(), name = (version: string, h: string) => r.call("POST", "/installs/head", { app: H, version, head: h });
    expect((await name("0.29.2", head(1))).status).toBe(200); expect((await name("0.29.2", head(2))).status).toBe(200);
    await r.install("0.29.2", null); expect((await name("0.29.2", head(3))).status).toBe(409); expect((await name("0.29.2", "x")).status).toBe(400);
    expect((await r.view("0.29.9", head(2))).offered).toBe("failed"); expect((await r.view("0.29.9", head(3))).offered).toBe("not failed");
  });
});

describe("0.4.0: the state file", () => {
  const held = { stop: "not known", alone: false, paused: true };
  test("broken, half written, or an older Keeper's: held", async () => {
    const r = await rig().fine(), whole = r.f.disk;
    for (const disk of ["", whole.slice(0, whole.length / 2), "null", "[]"]) { r.f.disk = disk; r.boot(); expect(await r.view()).toMatchObject(held); }
    const old = JSON.parse(whole); delete old.hold; old.installs[H] = { version: "0.29.1", since: T0, watched: 60_000, watching: true };       // as 0.3.0 wrote it
    r.f.disk = JSON.stringify(old); r.boot(); await r.poll(); expect(await r.view()).toMatchObject({ ...held, install: { state: "watching" } });
    expect(r.k.st.pinnedKey?.confirmed).toBe(1); expect("hold" in loadState({ format: 1 })).toBe(false);
  });
  test("any part of the record that isn't whole takes every looser fact with it and keeps what was held", async () => {
    const good = { running: 1, alone: 1, apps: { [H]: { clear: 1, well: { version: "0.29.1", since: 1 } } }, failed: [{ app: H, version: "0.29.0", head: "" }], named: [] };
    expect(parseHold(good)).toEqual(good as any);
    const h = good.apps[H], strictOf = { apps: { [H]: {} }, failed: good.failed, named: [] };
    for (const bad of [{ ...good, running: "1" }, { ...good, alone: true }, { ...good, named: undefined }, { ...good, failed: [...good.failed, null] }, { ...good, failed: [...good.failed, { app: H, version: "x", head: "" }] }, { ...good, apps: { [H]: { ...h, clear: -1 } } }, { ...good, apps: { [H]: h, x: {} } }])
      expect(parseHold(bad)).toEqual(strictOf as any);
    expect(parseHold({ ...good, stopped: 2 })).toEqual({ ...strictOf, stopped: 2 } as any);
    expect(parseHold({ ...good, apps: { [H]: { ...h, pause: { at: 2, why: "x" } } } })).toEqual({ ...strictOf, apps: { [H]: { pause: { at: 2, why: "x" } } } } as any);
  });
  test("Keeper's own state from an older backup: stopped, asked first and paused, the failed ones kept", async () => {
    const r = await rig().fine(); await r.install("0.29.2", null); await r.tap("clear"); r.f.now += REWIND_MS + 1;
    r.boot(); expect(await r.view("0.29.2")).toMatchObject({ ...held, offered: "failed" });
  });
});

test("0.4.0: it is handed nothing that installs, restarts, backs up, restores or fetches", () => {
  const src = (p: string) => readFileSync(join(import.meta.dir, "../rootfs/opt/keeper", p), "utf8").replace(/\r/g, "");
  expect([...src("hold.ts").matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1])).toEqual(["node:crypto", "./report.ts", "./install.ts"]); expect(src("hold.ts")).not.toMatch(/fetch\(/);
  const made = /new InstallHold\(\{[\s\S]*?\}\);\n/.exec(src("core.ts"))![0]; expect(made).not.toMatch(/this\.d\.(?!log)/);
});

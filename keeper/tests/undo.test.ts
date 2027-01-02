// Keeper 0.4.0, the undo (undo.ts): the real install watch and undo over a fake of the Supervisor's API. Nothing here is live.
import { expect, test } from "bun:test";
import { loadState, POLL_MS } from "../rootfs/opt/keeper/core.ts";
import { InstallWatch, parseInstalls, WATCH_MS } from "../rootfs/opt/keeper/install.ts";
import { handle } from "../rootfs/opt/keeper/server.ts";
import { Keeper } from "../rootfs/opt/keeper/core.ts";
import { ASK_AGAIN_MS, GIVE_UP, parseUndo, Undo } from "../rootfs/opt/keeper/undo.ts";
import { NOT_200 } from "../rootfs/opt/keeper/report.ts";

const H = "0fcc2575_harness", CAIN = "0fcc2575_cain", END = WATCH_MS / POLL_MS, MIN = 60_000;
const Z = { outbox_queued: 0, handover_queue: 0, outward_unsettled: 0, outbox_dead: 2, record_errors: 0 };
const rep = (version: string, build = "a".repeat(16), status = "ok", inv: Record<string, number | null> = Z) => ({ format: 1, app: "harness", version, build, status, invariants: inv });
const tick = () => new Promise((r) => setTimeout(r, 0)), settle = (ms = 70) => new Promise((r) => setTimeout(r, ms));
type B = { slug: string; name: string; version: string; protected: boolean; size: number };

// from: the rig a restarted Keeper takes over (the device as it is, and Keeper's state as last saved, or as given).
function rig(from?: any, disk = from?.disk) {
  const f = { mono: 1_000, info: { version: "1.0.0", state: "started" }, answer: rep("1.0.0") as unknown, jobs: [] as string[] | null, free: 5e9, saves: true, made: true as true | string | { why: string }, late: null as unknown, atCall: null as any, atBusy: null as any, hook: null as null | (() => void), disk,
    onSave: null as null | (() => void), hcDown: false, calls: [] as string[], gate: null as null | Promise<unknown>,
    keys: {} as Record<string, string>, backups: [] as B[], restores: [] as string[], result: { kind: "started", job: "j1" } as any, deleted: [] as string[], pings: [] as string[], ...(from ?? {}),
    st: { installs: parseInstalls(disk?.installs), undo: parseUndo(disk?.undo) } };
  const save = () => { f.onSave?.(); if (f.saves) f.disk = JSON.parse(JSON.stringify(f.st)); return f.saves; };
  const call = <T>(name: string, v: () => T) => async () => { f.calls.push(name); return v(); };
  const sup = {
    makeBackup: async (_a: string, name: string, password?: string) => { if (f.made !== true) return f.made === "hang" ? new Promise<never>(() => {}) : typeof f.made === "object" ? f.made : { why: f.made, ...(/^4/.test(f.made) ? { none: true } : {}) }; f.backups.push({ slug: `s${f.backups.length + f.deleted.length}`, name, version: f.info.version, protected: !!password, size: 60 }); return { slug: f.backups.at(-1)!.slug }; },
    backupInfo: async (slug: string) => { f.calls.push("backupInfo"); const b = f.backups.find((x) => x.slug === slug); return b ? { homeassistant: null, addons: [{ slug: H, version: b.version }], folders: [], protected: b.protected, size: b.size } : null; },
    backups: async () => { await f.gate; return f.backups.map(({ slug, name }) => ({ slug, name })); },
    deleteBackup: async (slug: string) => { f.deleted.push(slug); f.backups = f.backups.filter((b) => b.slug !== slug); return true; },
    restore: async (slug: string, app: string, key?: string) => { f.calls.push("restore"); f.atCall = f.disk; f.restores.push(`${slug} ${app} ${key === f.keys[f.backups.find((b) => b.slug === slug)!.name]}`); return f.result; },
    diskFree: call("diskFree", () => f.free), busy: call("busy", () => { f.atBusy ??= [...f.pings]; return f.jobs; }), appInfo: call("appInfo", () => f.info) };
  const undo = new Undo({ mono: () => f.mono, installs: () => f.st.installs, recs: () => f.st.undo, save, log: () => {}, name: () => "Harness", read: async () => { f.hook?.(); return f.late ?? f.answer; }, ports: () => ({ [H]: 8098 }), ms: 50, end: 400,
    keys: { store: (n, k) => f.saves && !!(f.keys[n] = k), load: (n) => f.keys[n] ?? null, drop: (n) => delete f.keys[n] }, sup });
  const w = new InstallWatch({ now: () => 1, mono: () => f.mono, alert: () => ({ url: "https://hc.example/ping/u", why: "" }), info: async () => f.info, read: async () => f.answer, recs: () => f.st.installs, save, log: () => {}, name: () => "Harness",
    ping: async (u, body) => { if (f.hcDown) return false; if (!u.endsWith("/log")) f.pings.push(`${u.endsWith("/fail") ? "fail" : "ok"}: ${body}`); return true; } });
  w.undo = undo;
  const poll = async (n = 1) => { for (let i = 0; i < n; i++) { await w.poll({ [H]: 8098 }); f.mono += POLL_MS; } };
  const ask = async (run = "r1") => { undo.ask(CAIN, H, run); await tick(); return undo.ask(CAIN, H, run); };
  const install = (version: string, answer: unknown = null) => { f.info = { version, state: answer ? "started" : "error" }; f.answer = answer; };
  return { f, poll, ask, install, undo };
}
// 1.0.0 is working and backed up; 1.0.1 is installed over it, in error, and never answers. before: what happens first.
// The undo runs apart from the polls: it is given time, then two polls send what it said.
async function bad(before: (r: ReturnType<typeof rig>) => unknown = () => {}, asked = true, from?: any) {
  const r = rig(from); await r.poll();
  if (asked) expect(await r.ask()).toEqual({ status: "ok" });
  r.install("1.0.1"); await r.poll();
  await before(r); await r.poll(END + 9); await settle(); await r.poll(2);
  return r;
}
const PAGE = /^fail: Harness 1\.0\.\d isn't working after 15 minutes .* Keeper adds a line on whether it put the version before back\. It will say once/;

test("a version that never ran is put back once, with the data loss said, and 'working again' names what was done", async () => {
  const r = await bad(), { f } = r;
  expect(f.restores).toEqual(["s0 0fcc2575_harness true"]);
  expect(f.pings).toEqual([expect.stringMatching(PAGE), expect.stringMatching(/^fail: Harness 1\.0\.1 gave Keeper no answer at any read and Home Assistant never showed it started, so Keeper is asking Home Assistant to put 1\.0\.0 back from the backup Keeper made 1[56] minutes ago: what Harness wrote since that backup is lost, .* may be made again\.$/)]);
  r.install("1.0.0", rep("1.0.0")); await r.poll(END + 2);
  expect(f.pings[2]).toBe("ok: Harness 1.0.0 is working again: it has answered and said it is well for 15 minutes. Keeper asked Home Assistant to put it back from its backup after 1.0.1 gave Keeper no answer.");
  // the same bad version again, with a new backup: told, never put back twice
  await r.poll(ASK_AGAIN_MS / POLL_MS + 1); expect(await r.ask()).toEqual({ status: "ok" });
  r.install("1.0.1"); await r.poll(END + 2); await settle(); await r.poll();
  expect(f.pings[4]).toBe("fail: Keeper did not put the version before it back: it already tried once for this version. It changed nothing.");
  expect(f.restores.length).toBe(1); expect(f.pings.length).toBe(5);
});

test("anything in doubt means one plain line after the page and no restore, never with words it doesn't have", async () => {
  const cases: [string, (r: ReturnType<typeof rig>) => unknown, boolean?][] = [
    ["it has no backup made for this install (none was asked for", () => {}, false],
    ["Harness 1.0.1 build aaaaaaaaaaaaaaaa answered (ok)", async (r) => { r.f.answer = rep("1.0.1"); await r.poll(); r.f.answer = null; }],
    ["another version was installed after 1.0.1", async (r) => { r.install("1.0.2", rep("1.0.2")); await r.poll(); r.install("1.0.3"); }],
    // a long start-up is never cut, and an answer counts also while the Supervisor gives none
    ["Harness 1.0.1 build aaaaaaaaaaaaaaaa answered (starting)", (r) => { r.f.answer = rep("1.0.1", undefined, "starting"); }],
    ["Harness 1.0.1 build aaaaaaaaaaaaaaaa answered (ok)", async (r) => { const info = r.f.info; r.f.info = null as any; r.f.answer = rep("1.0.1"); await r.poll(); r.f.info = info; r.f.answer = null; }],
    ["Keeper or Home Assistant was away for a while since the backup", (r) => { r.f.mono += 6 * MIN; }],
    ["Harness 1.0.0 build aaaaaaaaaaaaaaaa answered (ok)", (r) => { r.f.answer = rep("1.0.0"); }],
    ["Harness 1.0.0 build aaaaaaaaaaaaaaaa answered (degraded)", async (r) => { await r.poll(END - 5); r.f.answer = rep("1.0.0", undefined, "degraded"); }],
    // a new version that answers in a way this Keeper can't read: a new field, a new status word, not JSON, not a 200
    ["Harness answered in a way Keeper can't read", async (r) => { r.f.answer = { ...rep("1.0.1"), plan: 2 }; await r.poll(); r.f.answer = null; }],
    ["Harness answered in a way Keeper can't read", (r) => { r.f.answer = rep("1.0.1", undefined, "migrating"); }],
    ["Harness answered in a way Keeper can't read", async (r) => { const info = r.f.info; r.f.info = null as any; r.f.answer = "unreadable"; await r.poll(); r.f.info = info; r.f.answer = null; }],
    ["Harness answered with an HTTP error", async (r) => { r.f.answer = NOT_200; await r.poll(); r.f.answer = null; }],
    ["Harness answered with an HTTP error", (r) => { r.f.answer = NOT_200; }],
    // the narrowing: Home Assistant showed it started once, even with no answer, or it is stopped
    ["Home Assistant showed Harness 1.0.1 started, so it may have run", async (r) => { r.f.info.state = "started"; await r.poll(); r.f.info.state = "error"; }],
    ["Home Assistant shows Harness stopped, not in error or starting", (r) => { r.f.info.state = "stopped"; }],
    ["Harness answered at the last moment", (r) => { r.f.late = rep("1.0.1"); }],
    ["its backup of 1.0.0 is gone or isn't whole", (r) => { r.f.backups = []; }],
    ["its backup of 1.0.0 is gone or isn't whole", (r) => { r.f.backups[0].version = "0.9.9"; }],
    ["its backup of 1.0.0 is gone or isn't whole", (r) => { r.f.backups[0].size = 0; }],
    ["its backup of 1.0.0 is gone or isn't whole", (r) => { r.f.backups[0].protected = false; }],
    ["its backup, or the backup's key, is missing", (r) => { r.f.keys = {}; }],
    ["Home Assistant is busy with something else (addon_update)", (r) => { r.f.jobs = ["addon_update"]; }],
    ["Home Assistant's job list can't be read", (r) => { r.f.jobs = null; }],
    ["under 1 GB is free on the device, or that can't be read", (r) => { r.f.free = 1e8; }],
    ["it couldn't write its own record first (a full disk?)", async (r) => { await r.poll(END - 1); r.f.saves = false; }],
  ];
  for (const [why, before, asked] of cases) {
    const { f } = await bad(before, asked);
    expect(f.restores).toEqual([]); expect(f.pings).toEqual([expect.stringMatching(PAGE), `fail: Keeper did not put the version before it back: ${why}${why.endsWith("(none was asked for") ? ", or Keeper was restarted since)" : ""}. It changed nothing.`]);
    expect(f.pings.join()).not.toMatch(/undefined|null|NaN/);
  }
  // a backup over 5 minutes old when the install is seen, and Keeper restarted between the backup and the verdict
  const old = rig(); await old.poll(); await old.ask(); await old.poll(11); old.install("1.0.1"); await old.poll(END + 9); await settle(5); await old.poll();
  expect(old.f.pings[1]).toContain("it was made over 5 minutes before the install");
  const a = rig(); await a.poll(); await a.ask(); a.install("1.0.1"); await a.poll(3);
  const b = rig(a.f); await b.poll(END + 9); await settle(5); await b.poll();
  expect(b.f.pings[1]).toContain("or Keeper was restarted since"); expect(old.f.restores.concat(b.f.restores)).toEqual([]);
});

test("a backup from before a version was judged working is never put back, nor one over an hour old", async () => {
  const a = await bad((r) => r.undo.well(H, "1.0.0"));
  expect(a.f.pings[1]).toBe("fail: Keeper did not put the version before it back: a version was judged working since the backup. It changed nothing."); expect(a.f.restores).toEqual([]);
  // the Supervisor answers every other poll for an hour, so no verdict comes until the backup is over an hour old
  const b = rig(); await b.poll(); await b.ask(); b.install("1.0.1");
  for (let i = 0; i < 60; i++) { const info = b.f.info; b.f.info = null as any; await b.poll(); b.f.info = info; await b.poll(); }
  await b.poll(11); await settle(5); await b.poll(); expect(b.f.pings[1]).toContain("back: its backup is over an hour old. It changed nothing."); expect(b.f.restores).toEqual([]);
});

test("a backup is bound to the first install after it: any later version change disarms it", async () => {
  for (const v of ["1.0.2", "1.0.0"]) {
    const { f } = await bad(async (r) => { await r.poll(); r.install(v); });
    expect(f.restores).toEqual([]); expect(f.pings[1]).toContain("back: another version was installed after 1.0.1. It changed nothing.");
  }
  // and the verdict must be on the version it is bound to
  const r = rig(), said: string[] = []; await r.poll(); await r.ask(); r.undo.seen(H, "1.0.1", true, "error");
  r.undo.start(H, "1.0.2", null, "error", (x) => said.push(x)); await settle(5);
  expect(said).toEqual(["Keeper did not put the version before it back: its backup was made for the install of 1.0.1. It changed nothing."]); expect(r.f.restores).toEqual([]);
});

test("Keeper restarted during or after the one call never calls again, and an undo that didn't work is said once", async () => {
  const a = await bad();
  for (const disk of [a.f.atCall, a.f.disk]) {       // killed inside the call, and restarted after it
    const b = rig({ ...a.f, pings: [] }, disk); await b.poll(GIVE_UP + 9);
    expect(b.f.restores.length).toBe(1); expect(b.f.pings.filter((p) => p.includes("is asking Home Assistant to put 1.0.0 back")).length).toBe(disk === a.f.atCall ? 1 : 0);
    expect(b.f.pings.at(-1)).toBe("fail: The undo didn't work: Harness 1.0.1 is still the one installed 15 minutes after Keeper asked Home Assistant to put 1.0.0 back. Keeper does nothing more about it.");
    await b.poll(GIVE_UP); expect(b.f.pings.filter((p) => p.includes("undo didn't work")).length).toBe(1);
  }
  // the version put back doesn't work, or isn't the build that was backed up: the undo didn't work
  for (const answer of [null, rep("1.0.0", "b".repeat(16))]) {
    const r = await bad(); r.install("1.0.0", answer); r.f.info.state = "started"; await r.poll(END + 2);
    expect(r.f.pings.slice(2)).toEqual([`fail: The undo didn't work: Harness 1.0.0 is installed again, but ${answer ? "it isn't the build Keeper backed up" : "it isn't working either"}. Keeper does nothing more about it.`]);
    expect(r.f.disk.undo[H].tried.state).toBe("failed");
    // round 2: once that is told, a rebuild under the same version is judged on its own; the bad version stays remembered
    await r.poll(2 * END);
    expect(r.f.pings.slice(3)).toEqual(answer ? ["ok: Harness 1.0.0 is working again: it has answered and said it is well for 15 minutes."] : []);
    expect(r.f.disk.undo[H].tried.state).toBe(answer ? "over" : "failed"); expect(r.f.disk.undo[H].bad).toEqual(["1.0.1"]);
    if (answer) continue;
    // the build backed up, answering late, is "working again" with no claim it was put back
    r.install("1.0.0", rep("1.0.0")); await r.poll(END + 2);
    expect(r.f.pings.slice(3)).toEqual(["ok: Harness 1.0.0 is working again: it has answered and said it is well for 15 minutes."]); expect(r.f.disk.undo[H].tried.state).toBe("over");
  }
  // another install after the ask: said, not left silent
  const late = await bad(); late.install("1.0.2"); await late.poll(2);
  expect(late.f.pings.slice(2)).toEqual(["fail: Harness 1.0.2 was installed after Keeper asked Home Assistant to put 1.0.0 back, so that is no longer followed. Keeper does nothing more about it."]);
  const no = await bad((r) => { r.f.result = { kind: "refused", status: 400, retry: true, why: "400 x" }; });
  expect(no.f.pings.at(-1)).toBe("fail: Home Assistant refused Keeper's ask to put 1.0.0 back (HTTP 400). Keeper will not ask again.");
  const lost = await bad((r) => { r.f.result = { kind: "unknown", why: "TimeoutError" }; });
  await lost.poll(GIVE_UP);                        // no clear answer: never asked again, and the watch says how it ended
  expect(lost.f.pings.slice(1)).toEqual([expect.stringContaining("is asking Home Assistant to put 1.0.0 back"), "fail: Home Assistant gave no clear answer to Keeper's ask to put 1.0.0 back (TimeoutError), so it may or may not be done. Keeper will not ask again.", expect.stringContaining("The undo didn't work: Harness 1.0.1 is still the one installed")]);
  expect(no.f.restores.length + lost.f.restores.length).toBe(2);
});

test("a backup is made only of a version seen working with nothing waiting, nothing else running, and a repeated ask makes one", async () => {
  const W = (inv: object) => rep("1.0.0", undefined, "ok", { ...Z, ...inv });
  const stops: [string, (r: ReturnType<typeof rig>) => unknown][] = [["hasn't seen the installed Harness work", async (r) => { r.install("1.0.1", rep("1.0.1")); await r.poll(); }],
    ["doesn't say it is well right now", (r) => { r.f.answer = null; }], ["busy with something else (backup_manager_partial_backup)", (r) => { r.f.jobs = ["backup_manager_partial_backup"]; }],
    ["under 1 GB is free", (r) => { r.f.free = 0; }], ["the install watch isn't running", (r) => { r.f.mono += 6 * MIN; }], ["a full disk?", (r) => { r.f.saves = false; }], ["didn't make the backup (500)", (r) => { r.f.made = "500"; }],
    ["Harness has messages or changes waiting, or Keeper can't read that", (r) => { r.f.answer = W({ outbox_queued: 1 }); }],
    ["Harness has messages or changes waiting, or Keeper can't read that", (r) => { r.f.answer = W({ outward_unsettled: null }); }],
    ["Harness's outward work moved while the backup was made", (r) => { let n = 0; r.f.hook = () => { if (++n === 2) r.f.answer = W({ outbox_dead: 3 }); }; }]];
  for (const [why, before] of stops) {
    const r = rig(); await r.poll(); await before(r);
    const got = await r.ask(); expect(got.status).toBe("refused"); expect(got.why).toContain(why);
    r.install("1.0.2"); await r.poll(END + 9); await settle(5); expect(r.f.restores).toEqual([]);
  }
  const r = rig(), { f } = r; await r.poll();
  f.backups.push({ slug: "theirs", name: "Harness 1.0.0", version: "1.0.0", protected: true, size: 60 });
  expect(r.undo.ask(CAIN, H, "r1")).toEqual({ status: "pending" }); expect(r.undo.ask(CAIN, H, "r1")).toEqual({ status: "pending" }); await tick();
  expect(await r.ask()).toEqual({ status: "ok" }); expect(f.backups.length).toBe(2);
  expect(f.backups[1].name).toMatch(/^keeper-undo-1\.0\.0-[0-9a-f]{8}$/); expect(f.keys[f.backups[1].name]).toMatch(/^[0-9a-f]{64}$/);
  // older ones of its own are deleted with their keys, the newest two kept; a backup it didn't make is never touched
  for (let i = 0; i < 3; i++) { await r.poll(ASK_AGAIN_MS / POLL_MS + 1); expect(await r.ask(`r${i + 2}`)).toEqual({ status: "ok" }); }
  expect(f.deleted).toEqual(["s1", "s2"]); expect(f.backups.map((b) => b.slug)).toEqual(["theirs", "s3", "s4"]); expect(Object.keys(f.keys).length).toBe(2);
  for (const [who, app, run] of [[CAIN, CAIN, "r"], [H, H, "r"], [null, H, "r"], [CAIN, H, ""], [CAIN, H, "a b"]]) expect(r.undo.ask(who, app!, run!)).toEqual({ status: "refused", why: "only Cain's link asks, only for Harness, naming its run" });
  expect(f.backups.length).toBe(3);
});

test("only Cain's link may ask, and the state is read whole or not at all", async () => {
  const k = { appOfToken: (t: string | null) => ({ c: CAIN, h: H })[t ?? ""] ?? null, snapshot: (who: string, app: string, run: string) => rig().undo.ask(who, app, run) } as any;
  const post = (token: string, ip = "172.30.33.2", run = "&run=r1") => handle(k, new Request(`http://keeper/snapshot?app=${H}${run}`, { method: "POST", headers: { authorization: `Bearer ${token}` } }), ip, () => {});
  expect([(await post("c")).status, (await post("h")).status, (await post("x")).status, (await post("c", "10.0.0.9")).status, (await post("c", undefined, "")).status]).toEqual([202, 409, 401, 403, 409]);
  const snap = { name: "keeper-undo-1.0.0-0a1b2c3d", slug: "s1", version: "1.0.0", build: "a".repeat(16) }, tried = { bad: "1.0.1", to: "1.0.0", build: snap.build, n: 2, state: "sent" };
  expect(parseUndo(loadState({ format: 1, undo: { [H]: { snaps: [snap, { ...snap, name: 5 }, 7], tried, bad: ["1.0.1", 5] }, other: { snaps: [snap] } } }).undo)).toEqual({ [H]: { snaps: [snap], tried, bad: ["1.0.1"] } } as any);
  // the start-up sweep of key files leaves the key of any undo backup not complete yet: the undo lets it go (below)
  const dropped: string[] = [], kk = new Keeper({ now: () => 9e12, version: "0.4.0", self: "0fcc2575_keeper", log: () => {}, save: () => true, backups: async () => [], backupKeys: { list: () => ["keeper-undo-1", "keeper-undo-2", "keeper-undo-3", "gone"], drop: (n: string) => dropped.push(n) } } as any,
    { format: 1, undo: { [H]: { snaps: [{ ...snap, name: "keeper-undo-1", slug: undefined, at: 1 }, { ...snap, name: "keeper-undo-2", slug: undefined }, { ...snap, name: "keeper-undo-3" }] } } });
  await kk.sweepBackupKeys({ live: () => true } as any); expect(dropped).toEqual(["keeper-undo-3", "gone"]);
  expect(parseUndo({ [H]: { snaps: [], tried: { ...tried, to: 1 } } })).toEqual({ [H]: { snaps: [], bad: [] } }); expect(parseUndo(undefined)).toEqual({});
  expect(parseUndo({ [H]: { snaps: [], tried: { ...tried, state: "done" } } })).toEqual({ [H]: { snaps: [], bad: [] } });   // an unknown state is dropped
});

test("the last moment, the owner's stop, an HTTP error and outward work are all told, never put back", async () => {
  const cases: [string, (r: ReturnType<typeof rig>) => unknown][] = [
    ["what Home Assistant has installed changed at the last moment", (r) => { r.f.hook = () => { r.f.info = { version: "1.0.2", state: "started" }; }; }],
    ["what Home Assistant has installed changed at the last moment", (r) => { r.f.hook = () => { r.f.info = { ...r.f.info, state: "stopped" }; }; }],
    ["busy with something else (addon_update)", (r) => { let n = 0; r.f.hook = () => { if (n++ === 0) r.f.jobs = ["addon_update"]; }; }],
    ["Home Assistant's job list can't be read", (r) => { r.f.jobs = new Promise<never>(() => {}) as any; }],
  ];
  for (const [why, before] of cases) { const { f } = await bad(before); expect(f.restores).toEqual([]); expect(f.pings[1]).toContain(why); }
  // a count that moves, or can't be read, in a report of the backed up version after the backup disarms it for good
  for (const after of [{ outbox_dead: 3 }, { record_errors: null }]) {
    const r = await bad(async (r) => { r.f.answer = rep("1.0.0", undefined, "ok", { ...Z, ...after }); await r.poll(); r.f.answer = null; });
    expect(r.f.restores).toEqual([]); expect(r.f.pings[1]).toContain("back: Harness's counts of outward work moved after the backup, or Keeper couldn't read them.");
  }
  // the old version answering on another build after the backup disarms it; so does one seen right after the backup
  const b = rig(); await b.poll(); await b.ask(); b.f.answer = rep("1.0.0", "b".repeat(16)); await b.poll(); b.install("1.0.1"); await b.poll(END + 9); await settle(5); await b.poll();
  expect(b.f.pings[1]).toContain(`back: Harness 1.0.0 build ${"b".repeat(16)} answered (ok)`);
  const c = rig(); await c.poll(); let n = 0; c.f.hook = () => { if (++n === 2) c.f.answer = rep("1.0.0", "b".repeat(16)); };
  expect((await c.ask()).why).toBe(`the backup made isn't a whole one of Harness 1.0.0 ${"a".repeat(16)}`);
  // a restore with no answer in time: the attempt is kept, the line says so, and the watch goes on
  const q = await bad((r) => { r.f.result = new Promise<never>(() => {}); }); await q.poll(GIVE_UP);
  expect(q.f.pings[2]).toBe("fail: Home Assistant gave no clear answer to Keeper's ask to put 1.0.0 back (no answer in time), so it may or may not be done. Keeper will not ask again.");
  expect(q.f.pings[3]).toContain("The undo didn't work"); expect(q.f.disk.undo[H].tried.state).toBe("failed");
});

test("a new ask disarms the backup before, each Ship run gets its own, and failed backups are cleared", async () => {
  const a = await bad(async (r) => { r.f.made = "500"; expect((await r.ask("r2")).status).toBe("refused"); });
  expect(a.f.restores).toEqual([]); expect(a.f.pings[1]).toContain("back: a new backup was asked for since.");
  const r = rig(), { f } = r; await r.poll(); await r.ask(); expect(await r.ask("r2")).toEqual({ status: "ok" }); expect(f.backups.length).toBe(2);
  // refused by Home Assistant (it made nothing): record and key go at once; a refusal not marked so is kept for tidy
  f.made = "400 bad"; expect((await r.ask("r5")).why).toContain("(400 bad)"); expect(f.disk.undo[H].snaps.length).toBe(2); expect(Object.keys(f.keys).length).toBe(2);
  f.made = { why: "400 odd" }; expect((await r.ask("r6")).why).toContain("(400 odd)"); expect(f.disk.undo[H].snaps.length).toBe(3);
  f.st.undo[H].snaps.pop(); f.made = "hang"; r.undo.ask(CAIN, H, "r7"); await settle(80);
  expect(r.undo.ask(CAIN, H, "r7")).toEqual({ status: "refused", why: "Home Assistant didn't make the backup (no answer in time)" });
  const left = f.st.undo[H].snaps.at(-1)!; expect(left.slug).toBeUndefined();
  await r.undo.tidy(); expect(f.st.undo[H].snaps).toContain(left);       // not listed, young: kept
  f.backups.push({ slug: "late", name: left.name, version: "1.0.0", protected: true, size: 60 }); await r.undo.tidy();
  expect(f.deleted).toContain("late"); expect(f.st.undo[H].snaps).not.toContain(left); expect(f.keys[left.name]).toBeUndefined();
  // round 2: one not listed is let go an hour after this run of Keeper first knew it, on the steady clock only
  const gone = { ...left, name: "keeper-undo-1.0.0-00000000", at: 0 }; f.st.undo[H].snaps.push(gone); f.keys[gone.name] = "k"; f.backups.pop();
  await r.undo.tidy(); f.mono += 59 * MIN; await r.undo.tidy(); expect(f.keys[gone.name]).toBe("k");
  f.mono += 2 * MIN; await r.undo.tidy(); expect(f.st.undo[H].snaps.length).toBe(2); expect(f.keys[gone.name]).toBeUndefined();
});

test("versions tried for are never forgotten, the build check is per App, and a failed undo ends at any install", async () => {
  const ten = Array.from({ length: 10 }, (_, i) => `0.0.${i}`);
  const a = await bad(undefined, true, { disk: { undo: { [H]: { snaps: [], bad: ten } } } });
  expect(a.f.restores.length).toBe(1); expect(a.f.disk.undo[H].bad).toEqual([...ten, "1.0.1"]);
  const r = rig({ disk: { undo: { [H]: { snaps: [], bad: [], tried: { bad: "1.0.1", to: "1.0.0", build: "a".repeat(16), n: 0, state: "sent" } } } } });
  r.undo.read(H, "1.0.0", rep("1.0.0", "b".repeat(16))); r.undo.read("other", "", null); r.undo.read(H, "", null);
  expect(r.undo.over(H, "1.0.0", true)).toContain("it isn't the build Keeper backed up");
  expect(r.undo.read(H, "1.0.0", rep("1.0.0", "b".repeat(16)))).toBe("");         // told: the veto is over
  r.undo.seen(H, "1.0.2", true, "started"); expect(r.f.st.undo[H].tried!.state).toBe("over");
});

// Round 2 review fixes (0.4.0), each failing without its fix.
test("overlapping runs: another run's ask voids the backup being made or cleaned up; the same run asking again keeps it", async () => {
  // during the make: neither is armed, and the first can't arm when it finishes
  const m = rig(); await m.poll();
  expect(m.undo.ask(CAIN, H, "r1")).toEqual({ status: "pending" });
  expect(m.undo.ask(CAIN, H, "r2")).toEqual({ status: "refused", why: "a backup for another Ship run was being made: neither is used" });
  await tick(); expect(m.undo.ask(CAIN, H, "r1")).toEqual({ status: "refused", why: "another Ship run asked for a backup while this one was made" });
  m.install("1.0.1"); await m.poll(END + 9); await settle(5); await m.poll();
  expect(m.f.restores).toEqual([]); expect(m.f.pings[1]).toContain("back: another Ship run asked for a backup while this one was made.");
  // during the clean-up after arming: the armed backup is voided
  const c = rig(); await c.poll(); let open = () => {}; c.f.gate = new Promise((ok) => { open = () => ok(0); });
  expect(c.undo.ask(CAIN, H, "r1")).toEqual({ status: "pending" }); await tick();
  expect(c.undo.ask(CAIN, H, "r2").status).toBe("refused"); open(); await tick(); c.f.gate = null;
  c.install("1.0.1"); await c.poll(END + 9); await settle(5); await c.poll();
  expect(c.f.restores).toEqual([]); expect(c.f.pings[1]).toContain("back: a new backup was asked for since.");
  // the same run asking again after the install was seen, even after ASK_AGAIN_MS: ok, and still armed
  const s = await bad(async (r) => { await r.poll(ASK_AGAIN_MS / POLL_MS + 1); expect(r.undo.ask(CAIN, H, "r1")).toEqual({ status: "ok" }); });
  expect(s.f.restores.length).toBe(1);
});

test("the last window: the disk first, then the record saved, then the job list and the install read again right before the ask", async () => {
  const r = await bad((r) => { r.f.calls = []; });
  expect(r.f.calls).toEqual(["diskFree", "backupInfo", "busy", "appInfo", "busy", "appInfo", "restore"]);
  // a change seen only by the read after the record is saved: refused, and the record is taken back
  const states: string[] = [];
  const x = await bad((r) => { r.f.onSave = () => { if (r.f.st.undo[H]?.tried?.state === "sent" && !states.length) { states.push("saved"); r.f.info = { ...r.f.info, state: "startup" }; } }; });
  expect(states).toEqual(["saved"]); expect(x.f.restores).toEqual([]);
  expect(x.f.pings[1]).toBe("fail: Keeper did not put the version before it back: what Home Assistant has installed or is running changed at the last moment. It changed nothing.");
  expect(x.f.disk.undo[H].tried).toBeUndefined(); expect(x.f.disk.undo[H].bad).toEqual([]);
  // low disk: nothing else is asked
  const d = await bad((r) => { r.f.calls = []; r.f.free = 0; }); expect(d.f.calls).toEqual(["diskFree"]);
});

test("the undo runs apart from the poll, after the page went out, with one deadline", async () => {
  // a Supervisor that never answers the disk read: the page has gone out first, polls go on, and the deadline ends it
  const r = rig(), u = r.undo as any; await r.poll(); await r.ask(); r.install("1.0.1"); await r.poll();
  let atDisk: string[] | null = null, polls = 0; u.d.end = 20; u.d.ms = 1000;
  u.d.sup.diskFree = () => { atDisk = [...r.f.pings]; return new Promise(() => {}); };
  const t0 = performance.now();
  for (let i = 0; i < END + 9; i++, polls++) await r.poll();
  expect(atDisk).toEqual([expect.stringMatching(PAGE)]); expect(polls).toBe(END + 9); expect(performance.now() - t0).toBeLessThan(800);
  await settle(40); await r.poll(2);
  expect(r.f.pings.slice(1)).toEqual(["fail: Keeper did not put the version before it back: its checks took over 5 minutes. It changed nothing."]); expect(r.f.restores).toEqual([]);
  // Healthchecks doesn't take the page: the undo waits until it has
  const h = await bad((r) => { r.f.hcDown = true; r.f.calls = []; });
  expect(h.f.calls).toEqual([]); expect(h.f.pings).toEqual([]);
  h.f.hcDown = false; await h.poll(); await settle(); await h.poll();
  expect(h.f.pings).toEqual([expect.stringMatching(PAGE), expect.stringContaining("so Keeper is asking Home Assistant to put 1.0.0 back")]); expect(h.f.restores.length).toBe(1);
});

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
const tick = () => new Promise((r) => setTimeout(r, 0));
type B = { slug: string; name: string; version: string; protected: boolean; size: number };

// from: the rig a restarted Keeper takes over (the device as it is, and Keeper's state as last saved, or as given).
function rig(from?: any, disk = from?.disk) {
  const f = { mono: 1_000, info: { version: "1.0.0", state: "started" }, answer: rep("1.0.0") as unknown, jobs: [] as string[] | null, free: 5e9, saves: true, made: true as true | string, late: null as unknown, atCall: null as any, atBusy: null as any, hook: null as null | (() => void), disk,
    keys: {} as Record<string, string>, backups: [] as B[], restores: [] as string[], result: { kind: "started", job: "j1" } as any, deleted: [] as string[], pings: [] as string[], ...(from ?? {}),
    st: { installs: parseInstalls(disk?.installs), undo: parseUndo(disk?.undo) } };
  const save = () => { if (f.saves) f.disk = JSON.parse(JSON.stringify(f.st)); return f.saves; };
  const sup = {
    makeBackup: async (_a: string, name: string, password?: string) => { if (f.made !== true) return f.made === "hang" ? new Promise<never>(() => {}) : { why: f.made }; f.backups.push({ slug: `s${f.backups.length + f.deleted.length}`, name, version: f.info.version, protected: !!password, size: 60 }); return { slug: f.backups.at(-1)!.slug }; },
    backupInfo: async (slug: string) => { const b = f.backups.find((x) => x.slug === slug); return b ? { homeassistant: null, addons: [{ slug: H, version: b.version }], folders: [], protected: b.protected, size: b.size } : null; },
    backups: async () => f.backups.map(({ slug, name }) => ({ slug, name })),
    deleteBackup: async (slug: string) => { f.deleted.push(slug); f.backups = f.backups.filter((b) => b.slug !== slug); return true; },
    restore: async (slug: string, app: string, key?: string) => { f.atCall = f.disk; f.restores.push(`${slug} ${app} ${key === f.keys[f.backups.find((b) => b.slug === slug)!.name]}`); return f.result; },
    diskFree: async () => f.free, busy: async () => { f.atBusy ??= f.disk; return f.jobs; }, appInfo: async () => f.info };
  const undo = new Undo({ mono: () => f.mono, installs: () => f.st.installs, recs: () => f.st.undo, save, log: () => {}, name: () => "Harness", read: async () => { f.hook?.(); return f.late ?? f.answer; }, ports: () => ({ [H]: 8098 }), ms: 50,
    keys: { store: (n, k) => f.saves && !!(f.keys[n] = k), load: (n) => f.keys[n] ?? null, drop: (n) => delete f.keys[n] }, sup });
  const w = new InstallWatch({ now: () => 1, mono: () => f.mono, alert: () => ({ url: "https://hc.example/ping/u", why: "" }), info: async () => f.info, read: async () => f.answer, recs: () => f.st.installs, save, log: () => {}, name: () => "Harness",
    ping: async (u, body) => { if (!u.endsWith("/log")) f.pings.push(`${u.endsWith("/fail") ? "fail" : "ok"}: ${body}`); return true; } });
  w.undo = undo;
  const poll = async (n = 1) => { for (let i = 0; i < n; i++) { await w.poll({ [H]: 8098 }); f.mono += POLL_MS; } };
  const ask = async (run = "r1") => { undo.ask(CAIN, H, run); await tick(); return undo.ask(CAIN, H, run); };
  const install = (version: string, answer: unknown = null) => { f.info = { version, state: answer ? "started" : "error" }; f.answer = answer; };
  return { f, poll, ask, install, undo };
}
// 1.0.0 is working and backed up; 1.0.1 is installed over it and never answers. before: what happens first.
async function bad(before: (r: ReturnType<typeof rig>) => unknown = () => {}, asked = true, from?: any) {
  const r = rig(from); await r.poll();
  if (asked) expect(await r.ask()).toEqual({ status: "ok" });
  r.install("1.0.1"); await r.poll();
  await before(r); await r.poll(END + 9);
  return r;
}

test("a version that never answered is put back once, with the data loss said, and 'working again' names what was done", async () => {
  const r = await bad(), { f } = r;
  expect(f.restores).toEqual(["s0 0fcc2575_harness true"]);
  expect(f.pings).toEqual([expect.stringMatching(/^fail: Harness 1\.0\.1 isn't working after 15 minutes .* Keeper got no answer from it at any read, so it is asking Home Assistant to put 1\.0\.0 back from the backup Keeper made 15 minutes ago: what Harness wrote since that backup is lost, .* may be made again\. It will say once/)]);
  r.install("1.0.0", rep("1.0.0")); await r.poll(END + 2);
  expect(f.pings[1]).toBe("ok: Harness 1.0.0 is working again: it has answered and said it is well for 15 minutes. Keeper asked Home Assistant to put it back from its backup after 1.0.1 gave Keeper no answer.");
  // the same bad version again, with a new backup: told, never put back twice
  await r.poll(ASK_AGAIN_MS / POLL_MS + 1); expect(await r.ask()).toEqual({ status: "ok" });
  r.install("1.0.1"); await r.poll(END + 2);
  expect(f.pings[2]).toContain("Keeper did not put the version before it back: it already tried once for this version. It changed nothing.");
  expect(f.restores.length).toBe(1); expect(f.pings.length).toBe(3);
});

const CANT = "Harness answered at an earlier read, but Keeper couldn't read its answer, so it may have been working";
test("anything in doubt means one plain page and no restore", async () => {
  const cases: [string, (r: ReturnType<typeof rig>) => unknown, boolean?][] = [
    ["it has no backup made for this install (none was asked for", () => {}, false],
    ["version 1.0.1 build aaaaaaaaaaaaaaaa did answer (ok)", async (r) => { r.f.answer = rep("1.0.1"); await r.poll(); r.f.answer = null; }],
    ["another version was installed after 1.0.1", async (r) => { r.install("1.0.2", rep("1.0.2")); await r.poll(); r.install("1.0.3"); }],
    // a long start-up is never cut, and an answer counts also while the Supervisor gives none
    ["version 1.0.1 build aaaaaaaaaaaaaaaa did answer (starting)", (r) => { r.f.answer = rep("1.0.1", undefined, "starting"); r.f.info.state = "started"; }],
    ["version 1.0.1 build aaaaaaaaaaaaaaaa did answer (ok)", async (r) => { const info = r.f.info; r.f.info = null as any; r.f.answer = rep("1.0.1"); await r.poll(); r.f.info = info; r.f.answer = null; }],
    ["Keeper or Home Assistant was away for a while since the backup", (r) => { r.f.mono += 6 * MIN; }],
    ["version 1.0.0 is still the one answering (ok)", (r) => { r.f.answer = rep("1.0.0"); }],
    ["version 1.0.0 is still the one answering (degraded)", async (r) => { await r.poll(END - 5); r.f.answer = rep("1.0.0", undefined, "degraded"); }],
    // a new version that works but reports in a way this Keeper can't read: a new field, a new status word, not JSON, not a 200
    [CANT, async (r) => { r.f.answer = { ...rep("1.0.1"), plan: 2 }; await r.poll(); r.f.answer = null; }],
    [CANT, (r) => { r.f.answer = rep("1.0.1", undefined, "migrating"); r.f.info.state = "started"; }],
    [CANT, async (r) => { const info = r.f.info; r.f.info = null as any; r.f.answer = "unreadable"; await r.poll(); r.f.info = info; r.f.answer = null; }],
    ["Harness answered at the last moment", (r) => { r.f.late = rep("1.0.1"); }],
    ["its backup of 1.0.0 is gone or isn't whole", (r) => { r.f.backups = []; }],
    ["its backup of 1.0.0 is gone or isn't whole", (r) => { r.f.backups[0].version = "0.9.9"; }],
    ["its backup of 1.0.0 is gone or isn't whole", (r) => { r.f.backups[0].size = 0; }],
    ["its backup of 1.0.0 is gone or isn't whole", (r) => { r.f.backups[0].protected = false; }],
    ["its backup, or the backup's key, is missing", (r) => { r.f.keys = {}; }],
    ["Home Assistant is busy with something else (addon_update)", (r) => { r.f.jobs = ["addon_update"]; }],
    ["Home Assistant's job list can't be read", (r) => { r.f.jobs = null; }],
    ["under 1 GB is free on the device", (r) => { r.f.free = 1e8; }],
    ["it couldn't write its own record first", async (r) => { await r.poll(END - 1); r.f.saves = false; }],
  ];
  for (const [why, before, asked] of cases) {
    const { f } = await bad(before, asked);
    expect(f.restores).toEqual([]); expect(f.pings.length).toBe(1); expect(f.pings[0]).toContain(`Keeper did not put the version before it back: ${why}`);
  }
  // a backup over 5 minutes old when the install is seen, and Keeper restarted between the backup and the verdict
  const old = rig(); await old.poll(); await old.ask(); await old.poll(11); old.install("1.0.1"); await old.poll(END + 9);
  expect(old.f.pings).toEqual([expect.stringContaining("it was made over 5 minutes before the install")]);
  const a = rig(); await a.poll(); await a.ask(); a.install("1.0.1"); await a.poll(3);
  const b = rig(a.f); await b.poll(END + 9);
  expect(b.f.pings).toEqual([expect.stringContaining("or Keeper was restarted since")]); expect(old.f.restores.concat(b.f.restores)).toEqual([]);
});

test("a backup from before a version was judged working is never put back, nor one over an hour old", async () => {
  // a "works" verdict (any later install is caught before it, as another version)
  const a = await bad((r) => r.undo.well(H, "1.0.0"));
  expect(a.f.pings).toEqual([expect.stringContaining("Harness 1.0.1 isn't working")]); expect(a.f.pings[0]).toContain("back: a version was judged working since the backup. It changed nothing."); expect(a.f.restores).toEqual([]);
  // the Supervisor answers every other poll for an hour, so no verdict comes until the backup is over an hour old
  const b = rig(); await b.poll(); await b.ask(); b.install("1.0.1");
  for (let i = 0; i < 60; i++) { const info = b.f.info; b.f.info = null as any; await b.poll(); b.f.info = info; await b.poll(); }
  await b.poll(11); expect(b.f.pings).toEqual([expect.stringContaining("back: its backup is over an hour old. It changed nothing.")]); expect(b.f.restores).toEqual([]);
});

test("a backup is bound to the first install after it: any later version change disarms it", async () => {
  for (const v of ["1.0.2", "1.0.0"]) {
    const { f } = await bad(async (r) => { await r.poll(); r.install(v); });
    expect(f.restores).toEqual([]); expect(f.pings[0]).toContain("back: another version was installed after 1.0.1. It changed nothing.");
  }
  // and the verdict must be on the version it is bound to
  const r = rig(), said: string[] = []; await r.poll(); await r.ask(); r.undo.seen(H, "1.0.1", true);
  await r.undo.bad(H, "1.0.2", null, "error", (x) => said.push(x));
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
    expect(r.f.pings.slice(1)).toEqual([`fail: The undo didn't work: Harness 1.0.0 is installed again, but ${answer ? "it isn't the build Keeper backed up" : "it isn't working either"}. Keeper does nothing more about it.`]);
    // said once; another build is held against it until a "works" verdict, so no "working again" contradicts that line
    await r.poll(2 * END); expect(r.f.pings.length).toBe(2); expect(r.f.disk.undo[H].tried.state).toBe("failed");
    // the build backed up, answering late, is "working again" with no claim it was put back; so is a later version
    r.install(answer ? "1.0.2" : "1.0.0", rep(answer ? "1.0.2" : "1.0.0")); await r.poll(END + 2);
    expect(r.f.pings.slice(2)).toEqual([`ok: Harness 1.0.${answer ? 2 : 0} is working again: it has answered and said it is well for 15 minutes.`]); expect(r.f.disk.undo[H].tried.state).toBe("over");
  }
  // another install after the ask: said, not left silent
  const late = await bad(); late.install("1.0.2"); await late.poll(2);
  expect(late.f.pings.slice(1)).toEqual(["fail: Harness 1.0.2 was installed after Keeper asked Home Assistant to put 1.0.0 back, so that is no longer followed. Keeper does nothing more about it."]);
  const no = await bad((r) => { r.f.result = { kind: "refused", status: 400, retry: true, why: "400 x" }; });
  expect(no.f.pings).toEqual([expect.stringContaining("was refused (HTTP 400). It will not ask again.")]);
  const lost = await bad((r) => { r.f.result = { kind: "unknown", why: "TimeoutError" }; });
  await lost.poll(GIVE_UP);                        // no clear answer: never asked again, and the watch says how it ended
  expect(lost.f.pings).toEqual([expect.stringContaining("is asking Home Assistant to put 1.0.0 back"), expect.stringContaining("The undo didn't work: Harness 1.0.1 is still the one installed")]); expect(no.f.restores.length + lost.f.restores.length).toBe(2);
});

test("a backup is made only of a version seen working, with nothing else running, and a repeated ask makes one", async () => {
  const stops: [string, (r: ReturnType<typeof rig>) => unknown][] = [["hasn't seen the installed Harness work", async (r) => { r.install("1.0.1", rep("1.0.1")); await r.poll(); }],
    ["doesn't say it is well right now", (r) => { r.f.answer = null; }], ["busy with something else (backup_manager_partial_backup)", (r) => { r.f.jobs = ["backup_manager_partial_backup"]; }],
    ["under 1 GB is free", (r) => { r.f.free = 0; }], ["the install watch isn't running", (r) => { r.f.mono += 6 * MIN; }], ["a full disk?", (r) => { r.f.saves = false; }], ["didn't make the backup (500)", (r) => { r.f.made = "500"; }]];
  for (const [why, before] of stops) {
    const r = rig(); await r.poll(); await before(r);
    const got = await r.ask(); expect(got.status).toBe("refused"); expect(got.why).toContain(why);
    r.install("1.0.2"); await r.poll(END + 9); expect(r.f.restores).toEqual([]);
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
  const snap = { name: "keeper-undo-1.0.0-0a1b2c3d", slug: "s1", version: "1.0.0", build: "a".repeat(16), at: 5 }, tried = { bad: "1.0.1", to: "1.0.0", build: snap.build, n: 2, state: "sent" };
  expect(parseUndo(loadState({ format: 1, undo: { [H]: { snaps: [snap, { ...snap, name: 5 }, 7], tried, bad: ["1.0.1", 5] }, other: { snaps: [snap] } } }).undo)).toEqual({ [H]: { snaps: [snap], tried, bad: ["1.0.1"] } } as any);
  // the start-up sweep of key files leaves the key of a backup still being made, asked for within the hour, and no older one
  const dropped: string[] = [], HOUR = 60 * MIN, kk = new Keeper({ now: () => 2 * HOUR, version: "0.4.0", self: "0fcc2575_keeper", log: () => {}, save: () => true, backups: async () => [], backupKeys: { list: () => ["keeper-undo-1", "keeper-undo-2", "gone"], drop: (n: string) => dropped.push(n) } } as any,
    { format: 1, undo: { [H]: { snaps: [{ ...snap, name: "keeper-undo-1", slug: undefined, at: HOUR + 1 }, { ...snap, name: "keeper-undo-2", slug: undefined, at: HOUR - 1 }] } } });
  await kk.sweepBackupKeys({ live: () => true } as any); expect(dropped).toEqual(["keeper-undo-2", "gone"]);
  expect(parseUndo({ [H]: { snaps: [], tried: { ...tried, to: 1 } } })).toEqual({ [H]: { snaps: [], bad: [] } }); expect(parseUndo(undefined)).toEqual({});
  expect(parseUndo({ [H]: { snaps: [], tried: { ...tried, state: "done" } } })).toEqual({ [H]: { snaps: [], bad: [] } });   // an unknown state is dropped
});

// Round 1 review fixes (0.4.0): each errs toward telling, not restoring.
test("the last moment, the owner's stop, outward work and an HTTP error are all told, never put back", async () => {
  const W = (inv: object) => rep("1.0.0", undefined, "ok", { ...Z, ...inv }), hang = new Promise<never>(() => {});
  const cases: [string, (r: ReturnType<typeof rig>) => unknown][] = [
    ["what Home Assistant has installed changed at the last moment", (r) => { r.f.hook = () => { r.f.info = { version: "1.0.2", state: "started" }; }; }],
    ["what Home Assistant has installed changed at the last moment", (r) => { r.f.hook = () => { r.f.info = { ...r.f.info, state: "stopped" }; }; }],
    ["busy with something else (addon_update)", (r) => { let n = 0; r.f.hook = () => { if (n++ === 0) r.f.jobs = ["addon_update"]; }; }],
    ["Home Assistant shows Harness stopped, not started or in error", (r) => { r.f.info.state = "stopped"; }],
    ["Home Assistant's job list can't be read", (r) => { r.f.jobs = hang as any; }],
    ["Home Assistant shows it isn't running. Keeper did not put the version before it back: Harness answered at an earlier read", (r) => { r.f.answer = NOT_200; }],
  ];
  for (const [why, before] of cases) { const { f } = await bad(before); expect(f.restores).toEqual([]); expect(f.pings).toEqual([expect.stringContaining(why)]); }
  // work waiting at the backup, a count that moves after it, a count not read: told
  for (const [at, after] of [[{ outbox_queued: 1 }, {}], [{}, { outbox_dead: 3 }], [{ outward_unsettled: null }, {}]]) {
    const r = rig(), { f } = r; f.answer = W(at); await r.poll(); expect(await r.ask()).toEqual({ status: "ok" });
    f.answer = W({ ...at, ...after }); await r.poll(); r.install("1.0.1"); await r.poll(END + 9);
    expect(f.restores).toEqual([]); expect(f.pings[0]).toContain("back: Harness had messages or changes waiting or made around the backup, or Keeper couldn't read that");
  }
  // the old version answering on another build after the backup disarms it; so does one seen right after the backup
  const b = rig(); await b.poll(); await b.ask(); b.f.answer = rep("1.0.0", "b".repeat(16)); await b.poll(); b.install("1.0.1"); await b.poll(END + 9);
  expect(b.f.pings[0]).toContain(`back: version 1.0.0 build ${"b".repeat(16)} did answer (ok)`);
  const c = rig(); await c.poll(); let n = 0; c.f.hook = () => { if (++n === 2) c.f.answer = rep("1.0.0", "b".repeat(16)); };
  expect((await c.ask()).why).toBe(`the backup made isn't a whole one of Harness 1.0.0 ${"a".repeat(16)}`);
  // the queued page is on disk before the undo asks anything
  const p = await bad((r) => { r.f.atBusy = null; });
  expect(p.f.atBusy.installs[H].out.at(-1).line).toContain("isn't working after 15 minutes");
  // a restore with no answer in time: the attempt is kept, the page says so, and the watch goes on
  const q = await bad((r) => { r.f.result = hang; }); await q.poll(GIVE_UP);
  expect(q.f.pings[0]).toContain("may be made again. Home Assistant gave no clear answer (no answer in time), so it may or may not be done. Keeper will not ask again.");
  expect(q.f.pings[1]).toContain("The undo didn't work"); expect(q.f.disk.undo[H].tried.state).toBe("failed");
});

test("a new ask disarms the backup before, each Ship run gets its own, and failed backups are cleared", async () => {
  const a = await bad(async (r) => { r.f.made = "500"; expect((await r.ask("r2")).status).toBe("refused"); });
  expect(a.f.restores).toEqual([]); expect(a.f.pings[0]).toContain("back: a new backup was asked for since.");
  const r = rig(), { f } = r; await r.poll(); await r.ask(); expect(await r.ask("r2")).toEqual({ status: "ok" }); expect(f.backups.length).toBe(2);
  expect(r.undo.ask(CAIN, H, "r3")).toEqual({ status: "pending" }); expect(r.undo.ask(CAIN, H, "r4")).toEqual({ status: "refused", why: "a backup for another Ship run is being made" }); await tick();
  // refused by Home Assistant: record and key go at once; no answer in time: kept until tidy finds it, then deleted
  f.made = "400 bad"; expect((await r.ask("r5")).why).toContain("(400 bad)"); expect(f.disk.undo[H].snaps.length).toBe(2); expect(Object.keys(f.keys).length).toBe(2);
  f.made = "hang"; r.undo.ask(CAIN, H, "r6"); await new Promise((ok) => setTimeout(ok, 80));
  expect(r.undo.ask(CAIN, H, "r6")).toEqual({ status: "refused", why: "Home Assistant didn't make the backup (no answer in time)" });
  const left = f.st.undo[H].snaps.at(-1)!; expect(left.slug).toBeUndefined();
  await r.undo.tidy(); expect(f.st.undo[H].snaps).toContain(left);       // not listed, young: kept
  f.backups.push({ slug: "late", name: left.name, version: "1.0.0", protected: true, size: 60 }); await r.undo.tidy();
  expect(f.deleted).toContain("late"); expect(f.st.undo[H].snaps).not.toContain(left); expect(f.keys[left.name]).toBeUndefined();
  f.st.undo[H].snaps.push({ ...left, at: 0 }); f.keys[left.name] = "k"; f.backups.pop(); await r.undo.tidy();
  expect(f.st.undo[H].snaps.length).toBe(2); expect(f.keys[left.name]).toBeUndefined();
});

test("versions tried for are never forgotten, the build check is per App, and a failed undo ends at any install", async () => {
  const ten = Array.from({ length: 10 }, (_, i) => `0.0.${i}`);
  const a = await bad(undefined, true, { disk: { undo: { [H]: { snaps: [], bad: ten } } } });
  expect(a.f.restores.length).toBe(1); expect(a.f.disk.undo[H].bad).toEqual([...ten, "1.0.1"]);
  const r = rig({ disk: { undo: { [H]: { snaps: [], bad: [], tried: { bad: "1.0.1", to: "1.0.0", build: "a".repeat(16), n: 0, state: "sent" } } } } });
  r.undo.read(H, "1.0.0", rep("1.0.0", "b".repeat(16))); r.undo.read("other", "", null); r.undo.read(H, "", null);
  expect(r.undo.over(H, "1.0.0", true)).toContain("it isn't the build Keeper backed up");
  r.f.st.undo[H].tried!.state = "failed"; r.undo.seen(H, "1.0.2", true); expect(r.f.st.undo[H].tried!.state).toBe("over");
});

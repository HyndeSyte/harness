// Keeper 0.4.0, the undo (undo.ts): the real install watch and undo over a fake of the Supervisor's API. Nothing here is live.
import { expect, test } from "bun:test";
import { loadState, POLL_MS } from "../rootfs/opt/keeper/core.ts";
import { InstallWatch, parseInstalls, WATCH_MS } from "../rootfs/opt/keeper/install.ts";
import { handle } from "../rootfs/opt/keeper/server.ts";
import { Keeper } from "../rootfs/opt/keeper/core.ts";
import { ASK_AGAIN_MS, GIVE_UP, parseUndo, Undo } from "../rootfs/opt/keeper/undo.ts";

const H = "0fcc2575_harness", CAIN = "0fcc2575_cain", END = WATCH_MS / POLL_MS, MIN = 60_000;
const rep = (version: string, build = "a".repeat(16), status = "ok") => ({ format: 1, app: "harness", version, build, status, invariants: {} });
const tick = () => new Promise((r) => setTimeout(r, 0));
type B = { slug: string; name: string; version: string; protected: boolean; size: number };

// from: the rig a restarted Keeper takes over (the device as it is, and Keeper's state as last saved, or as given).
function rig(from?: any, disk = from?.disk) {
  const f = { mono: 1_000, info: { version: "1.0.0", state: "started" }, answer: rep("1.0.0") as unknown, jobs: [] as string[] | null, free: 5e9, saves: true, made: true, late: null as unknown, atCall: null as any, disk,
    keys: {} as Record<string, string>, backups: [] as B[], restores: [] as string[], result: { kind: "started", job: "j1" } as any, deleted: [] as string[], pings: [] as string[], ...(from ?? {}),
    st: { installs: parseInstalls(disk?.installs), undo: parseUndo(disk?.undo) } };
  const save = () => { if (f.saves) f.disk = JSON.parse(JSON.stringify(f.st)); return f.saves; };
  const sup = {
    makeBackup: async (_a: string, name: string, password?: string) => { if (!f.made) return { why: "500" }; f.backups.push({ slug: `s${f.backups.length + f.deleted.length}`, name, version: f.info.version, protected: !!password, size: 60 }); return { slug: f.backups.at(-1)!.slug }; },
    backupInfo: async (slug: string) => { const b = f.backups.find((x) => x.slug === slug); return b ? { homeassistant: null, addons: [{ slug: H, version: b.version }], folders: [], protected: b.protected, size: b.size } : null; },
    backups: async () => f.backups.map(({ slug, name }) => ({ slug, name })),
    deleteBackup: async (slug: string) => { f.deleted.push(slug); f.backups = f.backups.filter((b) => b.slug !== slug); return true; },
    restore: async (slug: string, app: string, key?: string) => { f.atCall = f.disk; f.restores.push(`${slug} ${app} ${key === f.keys[f.backups.find((b) => b.slug === slug)!.name]}`); return f.result; },
    diskFree: async () => f.free, busy: async () => f.jobs, appInfo: async () => f.info };
  const undo = new Undo({ mono: () => f.mono, installs: () => f.st.installs, recs: () => f.st.undo, save, log: () => {}, name: () => "Harness", read: async () => f.late ?? f.answer, ports: () => ({ [H]: 8098 }),
    keys: { store: (n, k) => f.saves && !!(f.keys[n] = k), load: (n) => f.keys[n] ?? null, drop: (n) => delete f.keys[n] }, sup });
  const w = new InstallWatch({ now: () => 1, mono: () => f.mono, alert: () => ({ url: "https://hc.example/ping/u", why: "" }), info: async () => f.info, read: async () => f.answer, recs: () => f.st.installs, save, log: () => {}, name: () => "Harness",
    ping: async (u, body) => { if (!u.endsWith("/log")) f.pings.push(`${u.endsWith("/fail") ? "fail" : "ok"}: ${body}`); return true; } });
  w.undo = undo;
  const poll = async (n = 1) => { for (let i = 0; i < n; i++) { await w.poll({ [H]: 8098 }); f.mono += POLL_MS; } };
  const ask = async () => { undo.ask(CAIN, H); await tick(); return undo.ask(CAIN, H); };
  const install = (version: string, answer: unknown = null) => { f.info = { version, state: answer ? "started" : "error" }; f.answer = answer; };
  return { f, poll, ask, install, undo };
}
// 1.0.0 is working and backed up; 1.0.1 is installed over it and never answers. before: what happens first.
async function bad(before: (r: ReturnType<typeof rig>) => unknown = () => {}, asked = true) {
  const r = rig(); await r.poll();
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
    ["version 1.0.1 did answer (ok)", async (r) => { r.f.answer = rep("1.0.1"); await r.poll(); r.f.answer = null; }],
    ["version 1.0.2 did answer (ok)", async (r) => { r.install("1.0.2", rep("1.0.2")); await r.poll(); r.install("1.0.3"); }],
    // a long start-up is never cut, and an answer counts also while the Supervisor gives none
    ["version 1.0.1 did answer (starting)", (r) => { r.f.answer = rep("1.0.1", undefined, "starting"); r.f.info.state = "started"; }],
    ["version 1.0.1 did answer (ok)", async (r) => { const info = r.f.info; r.f.info = null as any; r.f.answer = rep("1.0.1"); await r.poll(); r.f.info = info; r.f.answer = null; }],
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
  // a backup over 30 minutes old when the install is seen, and Keeper restarted between the backup and the verdict
  const old = rig(); await old.poll(); await old.ask(); await old.poll(62); old.install("1.0.1"); await old.poll(END + 9);
  expect(old.f.pings).toEqual([expect.stringContaining("it was made over 30 minutes before the install")]);
  const a = rig(); await a.poll(); await a.ask(); a.install("1.0.1"); await a.poll(3);
  const b = rig(a.f); await b.poll(END + 9);
  expect(b.f.pings).toEqual([expect.stringContaining("or Keeper was restarted since")]); expect(old.f.restores.concat(b.f.restores)).toEqual([]);
});

test("a backup from before a version was judged working is never put back, nor one over an hour old", async () => {
  // 1.0.1 never answers; 1.0.0 is put back by hand and judged working; later 1.0.2 comes with no new backup
  const a = await bad(async (r) => { await r.poll(3); r.install("1.0.0", rep("1.0.0")); await r.poll(END + 2); r.install("1.0.2"); });
  expect(a.f.pings).toEqual([expect.stringContaining("Harness 1.0.2 isn't working")]); expect(a.f.pings[0]).toContain("back: a version was judged working since the backup. It changed nothing."); expect(a.f.restores).toEqual([]);
  // installs stacked until the backup, made 29 minutes before the first, is 74 minutes old at the verdict
  const b = rig(); await b.poll(); await b.ask(); await b.poll(57);
  for (const v of ["1.0.1", "1.0.2", "1.0.3"]) { b.install(v); await b.poll(END); }
  await b.poll(9); expect(b.f.pings).toEqual([expect.stringContaining("back: its backup is over an hour old. It changed nothing.")]); expect(b.f.restores).toEqual([]);
});

test("two installs stacked go back to the last one seen working", async () => {
  const { f } = await bad((r) => r.install("1.0.2"));
  expect(f.restores.length).toBe(1); expect(f.pings[0]).toContain("Harness 1.0.2 isn't working"); expect(f.pings[0]).toContain("to put 1.0.0 back from the backup");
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
    ["under 1 GB is free", (r) => { r.f.free = 0; }], ["the install watch isn't running", (r) => { r.f.mono += 6 * MIN; }], ["a full disk?", (r) => { r.f.saves = false; }], ["didn't make the backup (500)", (r) => { r.f.made = false; }]];
  for (const [why, before] of stops) {
    const r = rig(); await r.poll(); await before(r);
    const got = await r.ask(); expect(got.status).toBe("refused"); expect(got.why).toContain(why);
    r.install("1.0.2"); await r.poll(END + 9); expect(r.f.restores).toEqual([]);
  }
  const r = rig(), { f } = r; await r.poll();
  f.backups.push({ slug: "theirs", name: "Harness 1.0.0", version: "1.0.0", protected: true, size: 60 });
  expect(r.undo.ask(CAIN, H)).toEqual({ status: "pending" }); expect(r.undo.ask(CAIN, H)).toEqual({ status: "pending" }); await tick();
  expect(await r.ask()).toEqual({ status: "ok" }); expect(f.backups.length).toBe(2);
  expect(f.backups[1].name).toMatch(/^keeper-undo-1\.0\.0-[0-9a-f]{8}$/); expect(f.keys[f.backups[1].name]).toMatch(/^[0-9a-f]{64}$/);
  // older ones of its own are deleted with their keys, the newest two kept; a backup it didn't make is never touched
  for (let i = 0; i < 3; i++) { await r.poll(ASK_AGAIN_MS / POLL_MS + 1); expect(await r.ask()).toEqual({ status: "ok" }); }
  expect(f.deleted).toEqual(["s1", "s2"]); expect(f.backups.map((b) => b.slug)).toEqual(["theirs", "s3", "s4"]); expect(Object.keys(f.keys).length).toBe(2);
  for (const [who, app] of [[CAIN, CAIN], [H, H], [null, H]]) expect(r.undo.ask(who, app as string)).toEqual({ status: "refused", why: "only Cain's link asks, and only for Harness" });
  expect(f.backups.length).toBe(3);
});

test("only Cain's link may ask, and the state is read whole or not at all", async () => {
  const k = { appOfToken: (t: string | null) => ({ c: CAIN, h: H })[t ?? ""] ?? null, snapshot: (who: string, app: string) => rig().undo.ask(who, app) } as any;
  const post = (token: string, ip = "172.30.33.2") => handle(k, new Request(`http://keeper/snapshot?app=${H}`, { method: "POST", headers: { authorization: `Bearer ${token}` } }), ip, () => {});
  expect([(await post("c")).status, (await post("h")).status, (await post("x")).status, (await post("c", "10.0.0.9")).status]).toEqual([202, 409, 401, 403]);
  const snap = { name: "keeper-undo-1.0.0-0a1b2c3d", slug: "s1", version: "1.0.0", build: "a".repeat(16) }, tried = { bad: "1.0.1", to: "1.0.0", build: snap.build, n: 2, state: "sent" };
  expect(parseUndo(loadState({ format: 1, undo: { [H]: { snaps: [snap, { ...snap, name: 5 }, 7], tried, bad: ["1.0.1", 5] }, other: { snaps: [snap] } } }).undo)).toEqual({ [H]: { snaps: [snap], tried, bad: ["1.0.1"] } } as any);
  // the start-up sweep of key files leaves the key of a backup still being made
  const dropped: string[] = [], kk = new Keeper({ now: () => 1, version: "0.4.0", self: "0fcc2575_keeper", log: () => {}, save: () => true, backups: async () => [], backupKeys: { list: () => ["keeper-undo-1.0.0-00000001", "gone"], drop: (n: string) => dropped.push(n) } } as any, { format: 1, undo: { [H]: { snaps: [{ ...snap, name: "keeper-undo-1.0.0-00000001", slug: undefined }] } } });
  await kk.sweepBackupKeys({ live: () => true } as any); expect(dropped).toEqual(["gone"]);
  expect(parseUndo({ [H]: { snaps: [], tried: { ...tried, to: 1 } } })).toEqual({ [H]: { snaps: [], bad: [] } }); expect(parseUndo(undefined)).toEqual({});
});

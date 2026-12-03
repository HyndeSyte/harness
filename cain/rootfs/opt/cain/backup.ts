// Hot backups (Cain 0.25.1): config.yaml's backup_pre and backup_post. Until 0.24.3 the App's backup was
// cold: every Home Assistant backup of it (the nightly one, and the one taken before each update) stopped
// the App and started it again, and each of those stops reached the probe as an asked restart, so a day of
// a few installs passed the asked and every-start day windows with no loop at all. A hot backup leaves the
// App running; these two commands keep its /data still while the Supervisor writes the archive.
//
// What they do. backup_pre pauses (SIGSTOP) every process of the App that can write /data: the run script
// and everything it started (his session and its Discord plugin, the broker, the link, the record keeper,
// the review runner, the probe, the check-ins, the site feed, the PC job keeper, the security watch), so the
// archive is one moment of /data, whole: nothing in it changes, appears or vanishes while the Supervisor
// reads it (a file that vanished or shrank between the Supervisor's listing and its read would fail the
// whole backup, and the App's own atomic writes make and remove temp files all the time). backup_post
// resumes (SIGCONT) exactly those processes (and, should its list be lost, every such process left stopped:
// nothing else in the App stops one). Paused is not stopped: no process ends, the run script never
// sees his session go, no stop mark is written and no start is recorded, so the probe counts nothing (its
// starts and boots files are written only by the run script's own start and session-start calls). Left
// running: s6 (PID 1 and its supervisors), nginx (the Supervisor's watchdog reads /health from it; it writes
// only /run) and ttyd (the panel; it writes nothing in /data), each only while it runs as root or nginx's
// worker user, never as Cain's own user, who could take those names. Also left running: this command, its
// own watcher, and the processes it runs inside.
//
// What the archive holds. The moment it holds is the same as a power cut at that instant (crash-consistent),
// which every part of the App already survives (the record keeper and the PC job keeper clear a git lock a
// restart left; a clone re-syncs from GitHub). Two kinds of moment are avoided, since a pause would let them
// misfire on resume: a git command in flight (it would leave its lock in the archive) and a `timeout` of 5
// minutes or less in flight (its timer runs on while it is paused, so on resume it would kill its command,
// and the run script reads a killed `tmux has-session` as his session gone). When one is caught, everything
// is resumed, and paused again a second later, for up to 30 seconds; then the pause is taken as it is, and
// the App's log says so.
//
// Always resumed. The Supervisor runs backup_post in a finally, whether the archive was written or not. It
// never runs backup_post when backup_pre fails, so backup_pre resumes everything itself before it exits on an
// error or past its own 60 seconds (and config.yaml's timeout wrapper kills it at 90: the watcher below then
// resumes at once). A watcher started before anything is paused, outside this command's stdio (so the
// Supervisor's wait on backup_pre ends with it), resumes by itself when backup_pre stopped part way, or when no
// backup_post came within 10 minutes of the pause (the Supervisor restarted, say); a cold backup of this App
// took 2 minutes 17 seconds on Dec 3, image included. Each pause and resume is one line in the App's log.
//
//   bun backup.ts pre      pause, for the archive (config.yaml backup_pre)
//   bun backup.ts post     resume what pre paused (config.yaml backup_post)
//   bun backup.ts watch <token>   the watcher (pre starts it)
//   bun backup.ts state    what is paused now, if anything
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { checkFolder } from "./probe/folder";

export const PRE_BUDGET_S = 60;            // backup_pre resumes everything and fails past this
export const BUSY_WAIT_S = 30;             // a git command or a short timeout in flight: tried again this long
export const BUSY_TIMEOUT_S = 300;         // a `timeout` of this or less, paused in flight, would fire on resume
export const RESUME_AFTER_S = 600;         // the watcher resumes by itself this long after the pause
export const WATCH_EVERY_S = 5;
export const SETTLE_MS = 5000;             // how long backup_pre waits for every paused process to show stopped
export const PASSES = 5;                   // scans for processes started while the others were being paused
export const CAIN_UID = Number(process.env.CAIN_UID ?? 1000);
const KEEP_NAMES = new Set(["nginx", "ttyd"]);
const KEEP_UIDS = new Set([0, 65534]);     // root, and nobody (nginx's workers)

export interface Proc { pid: number; ppid: number; comm: string; state: string; start: string; uid: number | null }
export interface Paused { pid: number; start: string; comm: string }
export interface State { token: string; at: number; phase: "pausing" | "paused"; pre: Paused; watcher: Paused | null; pids: Paused[] }
export interface Deps {
  procs: () => Proc[];
  cmdline: (pid: number) => string[] | null;
  signal: (pid: number, sig: "SIGSTOP" | "SIGCONT" | "SIGTERM") => boolean;
  self: number;
  only: number | null;                     // tests: only this process and its descendants may be paused
  now: () => number;                       // ms
  sleep: (ms: number) => Promise<void>;
  load: () => State | null;
  save: (s: State) => void;
  drop: () => void;
  watch: (token: string) => number | null; // the watcher's pid
  log: (line: string) => void;
}

// /proc/<pid>/stat: "pid (comm) state ppid ... starttime" (field 22). comm may hold spaces and brackets,
// so it runs to the last ")".
export function parseStat(text: string): Omit<Proc, "uid"> | null {
  const open = text.indexOf("("), close = text.lastIndexOf(")");
  if (open < 0 || close < open) return null;
  const pid = Number(text.slice(0, open).trim());
  const f = text.slice(close + 2).trim().split(/\s+/);
  const ppid = Number(f[1]);
  if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(ppid) || !f[0] || !f[19]) return null;
  return { pid, ppid, comm: text.slice(open + 1, close), state: f[0], start: f[19] };
}
export function parseUid(status: string): number | null {
  const m = /^Uid:\s+(\d+)/m.exec(status);
  return m ? Number(m[1]) : null;
}
export function readProcs(root = "/proc"): Proc[] {
  const out: Proc[] = [];
  let names: string[] = [];
  try { names = readdirSync(root); } catch { return out; }
  for (const n of names) {
    if (!/^\d+$/.test(n)) continue;
    try {
      const st = parseStat(readFileSync(join(root, n, "stat"), "utf8"));
      if (!st) continue;
      let uid: number | null = null;
      try { uid = parseUid(readFileSync(join(root, n, "status"), "utf8")); } catch { /* gone */ }
      out.push({ ...st, uid });
    } catch { /* gone meanwhile */ }
  }
  return out;
}

// The seconds a `timeout` command line waits, or null when it can't be read (counted busy).
export function timeoutSeconds(argv: string[]): number | null {
  if (!argv.length || !/(^|\/)timeout$/.test(argv[0])) return null;
  let i = 1;
  while (i < argv.length) {
    const a = argv[i];
    if (a === "-k" || a === "-s" || a === "--kill-after" || a === "--signal") { i += 2; continue; }
    if (a.startsWith("-") && a !== "-" && !/^-?\d/.test(a)) { i += 1; continue; }
    break;
  }
  const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(argv[i] ?? "");
  if (!m) return null;
  return Number(m[1]) * ({ "": 1, s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2]];
}

// What a pause must leave running: s6, nginx and ttyd as root or nobody, and this command's own line (its
// ancestors, itself, its descendants: the watcher).
export function keep(p: Proc, self: number, all: Proc[]): boolean {
  if (p.pid === 1 || p.pid === self) return true;
  if (p.state === "Z" || p.state === "X") return true;
  if ((p.comm.startsWith("s6-") || KEEP_NAMES.has(p.comm)) && p.uid !== null && KEEP_UIDS.has(p.uid)) return true;
  const by = new Map(all.map((q) => [q.pid, q]));
  for (let q = by.get(self), n = 0; q && n < 64; q = by.get(q.ppid), n++) if (q.pid === p.pid) return true;   // an ancestor
  return descends(p, self, by);
}
function descends(p: Proc, root: number, by: Map<number, Proc>): boolean {
  for (let q: Proc | undefined = p, n = 0; q && n < 64; q = by.get(q.ppid), n++) if (q.ppid === root || q.pid === root) return true;
  return false;
}
export function candidates(all: Proc[], self: number, only: number | null): Proc[] {
  const by = new Map(all.map((q) => [q.pid, q]));
  return all.filter((p) => !keep(p, self, all) && (only === null || p.pid === only || descends(p, only, by)));
}
// Why this moment isn't a good one to keep (a git command or a short timeout in flight), or null.
export function busy(paused: Proc[], cmdline: (pid: number) => string[] | null): string | null {
  for (const p of paused) {
    if (p.comm === "git" || p.comm.startsWith("git-")) return `a git command (${p.comm}) was running`;
    if (p.comm === "timeout") {
      const s = timeoutSeconds(cmdline(p.pid) ?? []);
      if (s === null || s <= BUSY_TIMEOUT_S) return `a command with a ${s === null ? "short" : `${s} second`} time limit was running`;
    }
  }
  return null;
}

const mine = (d: Deps): Paused | null => {
  const p = d.procs().find((q) => q.pid === d.self);
  return p ? { pid: p.pid, start: p.start, comm: p.comm } : null;
};
// Resume what a state paused: each process still the same one (its pid and start time), then the state goes,
// and its watcher is told to stop (unless that is this process). Never anything else.
export function resume(d: Deps, st: State, why: string): number {
  const now = new Map(d.procs().map((p) => [p.pid, p]));
  let n = 0, gone = 0, failed = 0;
  for (const p of st.pids) {
    const q = now.get(p.pid);
    if (!q || q.start !== p.start) { gone++; continue; }
    if (d.signal(p.pid, "SIGCONT")) n++; else failed++;
  }
  d.drop();
  const w = st.watcher;
  if (w && w.pid !== d.self) { const q = now.get(w.pid); if (q && q.start === w.start) d.signal(w.pid, "SIGTERM"); }
  d.log(`backup: resumed ${n} processes (${why})${gone ? `; ${gone} had ended meanwhile` : ""}${failed ? `; ${failed} couldn't be signalled` : ""}`);
  return failed;
}

// One pause: the processes that may write /data, in passes until a scan finds none left running.
function pauseAll(d: Deps, st: State): Proc[] {
  const done = new Set<number>();
  const paused: Proc[] = [];
  for (let pass = 0; pass < PASSES; pass++) {
    const left = candidates(d.procs(), d.self, d.only).filter((p) => !done.has(p.pid));
    if (!left.length) break;
    for (const p of left) {
      done.add(p.pid);
      st.pids.push({ pid: p.pid, start: p.start, comm: p.comm });
      d.save(st);                                   // kept before the signal: a crash after it still resumes it
      if (d.signal(p.pid, "SIGSTOP")) paused.push(p);
    }
  }
  return paused;
}
function thaw(d: Deps, st: State): void {
  for (const p of st.pids) d.signal(p.pid, "SIGCONT");
  st.pids = [];
  d.save(st);
}

export async function pre(d: Deps): Promise<number> {
  const t0 = d.now();
  const old = d.load();
  if (old) resume(d, old, "an earlier pause was still in place");
  else if (strays(d)) d.log("backup: stopped processes with no pause list were resumed first");
  const me = mine(d) ?? { pid: d.self, start: "", comm: "bun" };
  const st: State = { token: randomBytes(8).toString("hex"), at: Math.floor(t0 / 1000), phase: "pausing", pre: me, watcher: null, pids: [] };
  try { d.save(st); }
  catch { d.log("backup: couldn't keep its pause list, so nothing was paused and this backup of the App fails"); return 1; }
  try {
    const wpid = d.watch(st.token);
    const w = wpid === null ? undefined : d.procs().find((p) => p.pid === wpid);
    st.watcher = w ? { pid: w.pid, start: w.start, comm: w.comm } : null;
    d.save(st);
    if (!st.watcher) d.log("backup: its watcher didn't start; backup_post alone resumes this pause");
    let why: string | null = null;
    for (;;) {
      if (d.now() - t0 > PRE_BUDGET_S * 1000) throw new Error(`it ran past its ${PRE_BUDGET_S} seconds`);
      const paused = pauseAll(d, st);
      why = busy(paused, d.cmdline);
      if (!why || d.now() - t0 >= BUSY_WAIT_S * 1000) break;
      thaw(d, st);
      await d.sleep(1000);
    }
    // Each paused process shows stopped (T) within moments; one in an uninterruptible wait stops when it ends.
    const ids = new Set(st.pids.map((p) => p.pid));
    let running: Proc[] = [];
    for (const until = d.now() + SETTLE_MS; ;) {
      running = d.procs().filter((p) => ids.has(p.pid) && p.state !== "T" && p.state !== "t" && p.state !== "Z" && p.state !== "X");
      if (!running.length || d.now() >= until) break;
      await d.sleep(100);
    }
    st.phase = "paused";
    st.at = Math.floor(d.now() / 1000);
    d.save(st);
    d.log(`backup: paused ${st.pids.length} processes so /data stays still while the Supervisor writes the archive`
      + `${why ? `; ${why} after ${BUSY_WAIT_S} seconds of waiting, so it was paused as it was` : ""}`
      + `${running.length ? `; not stopped yet: ${running.map((p) => p.comm).slice(0, 5).join(", ")}` : ""}`);
    return 0;
  } catch (e) {
    resume(d, st, `the pause didn't finish: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
    return 1;
  }
}

// With no pause list to read (it was lost or damaged), every process a pause would take that shows stopped
// is resumed: nothing else in this App stops a process, so a stopped one can only be a pause's.
export function strays(d: Deps): number {
  let n = 0;
  for (const p of candidates(d.procs(), d.self, d.only)) if ((p.state === "T" || p.state === "t") && d.signal(p.pid, "SIGCONT")) n++;
  return n;
}
export function post(d: Deps): number {
  const st = d.load();
  if (!st) {
    const n = strays(d);
    d.log(n ? `backup: no pause list could be read, so the ${n} stopped processes were resumed` : "backup: nothing was paused");
    return 0;
  }
  resume(d, st, "the backup is written");
  return 0;
}

// The watcher: resumes by itself when backup_pre stopped part way, or when no backup_post came in time.
export async function watch(d: Deps, token: string): Promise<number> {
  for (;;) {
    await d.sleep(WATCH_EVERY_S * 1000);
    const st = d.load();
    if (!st || st.token !== token) return 0;              // resumed already, or another pause's own
    const pre = d.procs().find((p) => p.pid === st.pre.pid);
    if (st.phase === "pausing" && (!pre || pre.start !== st.pre.start)) { resume(d, st, "backup_pre stopped part way"); return 0; }
    if (d.now() / 1000 - st.at >= RESUME_AFTER_S) { resume(d, st, `no backup_post came within ${RESUME_AFTER_S / 60} minutes`); return 0; }
  }
}

// -- on the Pi ---------------------------------------------------------------------------------------
const DIR = process.env.BACKUP_DIR ?? "/run/cain/backup";
const STATE = join(DIR, "paused.json");
function writeState(s: State): void {
  checkFolder(DIR);
  const tmp = `${STATE}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try { writeSync(fd, JSON.stringify(s)); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, STATE);
}
function readState(): State | null {
  try {
    checkFolder(DIR);
    const s = JSON.parse(readFileSync(STATE, "utf8"));
    return s && typeof s.token === "string" && Array.isArray(s.pids) ? s as State : null;
  } catch { return null; }
}
// The App's log is PID 1's output; this command runs beside it (docker exec), so it writes there.
function toLog(line: string): void {
  const l = `[cain] ${line}\n`;
  try { appendFileSync(process.env.BACKUP_LOG ?? "/proc/1/fd/1", l); } catch { process.stdout.write(l); }
}
export function liveDeps(): Deps {
  const root = process.env.BACKUP_PROC ?? "/proc";
  const only = Number(process.env.BACKUP_ONLY ?? "");
  return {
    procs: () => readProcs(root),
    cmdline: (pid) => { try { return readFileSync(join(root, String(pid), "cmdline"), "utf8").split("\0").filter(Boolean); } catch { return null; } },
    signal: (pid, sig) => { try { process.kill(pid, sig); return true; } catch { return false; } },
    self: process.pid,
    only: Number.isSafeInteger(only) && only > 0 ? only : null,
    now: () => Date.now(),
    sleep: (ms) => Bun.sleep(ms),
    load: readState,
    save: writeState,
    drop: () => { rmSync(STATE, { force: true }); },
    watch: (token) => {
      // Detached and with no stdio of this command's, so the Supervisor's wait on backup_pre ends when it does.
      const { SUPERVISOR_TOKEN: _s, HASSIO_TOKEN: _h, ...env } = process.env;
      try { const c = spawn(process.execPath, [import.meta.path, "watch", token], { detached: true, stdio: "ignore", env }); c.unref(); return c.pid ?? null; }
      catch { return null; }
    },
    log: toLog,
  };
}

if (import.meta.main) {
  const [cmd, arg] = process.argv.slice(2);
  const d = liveDeps();
  if (cmd === "pre") process.exit(await pre(d));
  else if (cmd === "post") process.exit(post(d));
  else if (cmd === "watch" && /^[0-9a-f]{16}$/.test(arg ?? "")) process.exit(await watch(d, arg));
  else if (cmd === "state") { const s = d.load(); console.log(s ? `${s.phase} since ${new Date(s.at * 1000).toISOString()}: ${s.pids.length} processes` : "nothing paused"); }
  else { console.error("usage: backup.ts pre | post | watch <token> | state"); process.exit(2); }
}

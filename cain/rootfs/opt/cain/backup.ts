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
// resumes (SIGCONT) exactly those processes: his session, its Discord plugin and the broker first, then the
// rest (the run script, the probe, the check-ins). Should its list be lost, it resumes every such process
// left stopped that started before the last pause, except one under the panel's terminal (ttyd), which may
// be a job the owner stopped there himself. Paused is not stopped: no process ends, the run script never
// sees his session go, no stop mark is written and no start is recorded, so the probe counts nothing (its
// starts and boots files are written only by the run script's own start and session-start calls). Left
// running: s6 (PID 1 and its supervisors), nginx (the Supervisor's watchdog reads /health from it; it writes
// only /run) and ttyd (the panel; it writes nothing in /data), each only while it runs as root or nginx's
// worker user, never as Cain's own user, who could take those names. The panel's shell, under ttyd, pauses
// with the App. Also left running: this command, its own watcher, and the processes it runs inside.
//
// What the archive holds. The moment it holds is the same as a power cut at that instant (crash-consistent),
// which every part of the App already survives (the record keeper and the PC job keeper clear a git lock a
// restart left; a clone re-syncs from GitHub). A busy moment is never paused (round 1): a git command in
// flight (it would leave its lock in the archive), or a `timeout` with less of its time left than the
// watcher's resume deadline and a margin (its timer runs on while it is paused, so on resume it would kill
// its command, and the run script reads a killed `tmux has-session` as his session gone). When one is
// caught, everything is resumed, and paused again a second later, for up to 30 seconds; still busy then,
// nothing stays paused, backup_pre fails, and this backup of the App isn't taken.
//
// Always resumed. The Supervisor runs backup_post in a finally, whether the archive was written or not. It
// never runs backup_post when backup_pre fails, so backup_pre resumes everything itself before it exits on an
// error or past its own 60 seconds (and config.yaml's timeout wrapper kills it at 90: the watcher below then
// resumes at once). Nothing is paused until a watcher is seen running (round 1): started before anything is
// paused, outside this command's stdio (so the Supervisor's wait on backup_pre ends with it), it resumes by
// itself when backup_pre stopped part way, or when no backup_post came within 30 minutes of the pause (the
// Supervisor restarted, say); a cold backup of this App took 2 minutes 17 seconds on Dec 3, image included. It
// leaves only once the pause list is truly gone or another pause's; a list it can't read keeps it watching,
// and past its deadline it resumes every stopped process a pause would take. Each pause and resume is one
// line in the App's log; when the watcher had to resume, or backup_pre failed, the owner hears it once a day
// at most, in plain words (notice.sh backup).
//
// The pause's own marks (round 1), root's, in this command's folder under /run/cain: "paused" (since when)
// while a pause stands and "resumed" (since when, and when it ended) after it. The probe, the run script's
// channel watchdog and the screen watches read them (probe/core.ts backupQuiet, paused.sh): while paused and
// for QUIET_S after, nothing a pause makes stale (an unanswered liveness check, an old heartbeat, a channel
// that dropped) raises an alarm or asks for a restart, and a stretch that began before the resume counts from
// the resume.
//
//   bun backup.ts pre      pause, for the archive (config.yaml backup_pre)
//   bun backup.ts post     resume what pre paused (config.yaml backup_post)
//   bun backup.ts watch <token>   the watcher (pre starts it)
//   bun backup.ts state    what is paused now, if anything
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { checkFolder } from "./probe/folder";

export const PRE_BUDGET_S = 60;            // backup_pre resumes everything and fails past this
export const BUSY_WAIT_S = 30;             // a busy moment: tried again this long
export const RESUME_AFTER_S = 1800;        // the watcher resumes by itself this long after the pause
export const BUSY_MARGIN_S = 300;          // a `timeout` with less than RESUME_AFTER_S and this left is busy
export const QUIET_S = 600;                // after a resume, the App's staleness checks hold this long
export const WATCH_EVERY_S = 5;
export const WATCHER_SEEN_MS = 3000;       // how long backup_pre waits to see its watcher running
export const SETTLE_MS = 5000;             // how long backup_pre waits for every paused process to show stopped
export const PASSES = 5;                   // scans for processes started while the others were being paused
export const HZ = Number(process.env.BACKUP_HZ ?? 100);   // /proc's clock ticks a second (start times)
export const CAIN_UID = Number(process.env.CAIN_UID ?? 1000);
const KEEP_NAMES = new Set(["nginx", "ttyd"]);
const KEEP_UIDS = new Set([0, 65534]);     // root, and nobody (nginx's workers)

export interface Proc { pid: number; ppid: number; comm: string; state: string; start: string; uid: number | null }
export interface Paused { pid: number; start: string; comm: string; first?: boolean }
export interface State {
  token: string; at: number; since?: number; phase: "pausing" | "paused" | "resuming";
  pre: Paused; watcher: Paused | null; pids: Paused[];
}
export interface Marks { paused: number | null; resumed: { since: number; at: number } | null }
export interface Deps {
  procs: () => Proc[];
  cmdline: (pid: number) => string[] | null;
  signal: (pid: number, sig: "SIGSTOP" | "SIGCONT" | "SIGTERM") => boolean;
  self: number;
  only: number | null;                     // tests: only this process and its descendants may be paused
  now: () => number;                       // ms
  uptime: () => number;                    // seconds since the system started (/proc/uptime)
  sleep: (ms: number) => Promise<void>;
  load: () => State | null;                // null: no list (it is truly absent); throws when it can't be read
  save: (s: State) => void;
  drop: () => void;
  watch: (token: string) => number | null; // the watcher's pid
  marks: () => Marks;
  mark: (m: { paused: number } | { resumed: { since: number; at: number } }) => void;
  tell: (what: "incomplete" | "failed") => void;   // the owner's notice (notice.sh backup), at most once a day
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
const stoppedState = (s: string) => s === "T" || s === "t";
// When a process started, in epoch seconds: its start in clock ticks after the system started.
const startedAt = (p: Proc, nowS: number, uptime: number) => nowS - uptime + Number(p.start) / HZ;

// Why this moment isn't a good one to keep, or null (round 1): a git command in flight, or a `timeout` whose
// time left (its limit less the time since it started, from its start against the system's uptime) is under
// the watcher's resume deadline and a margin, so it could fire while paused. A time limit that can't be read
// counts as busy; `timeout 0` has none.
export function busy(paused: Proc[], cmdline: (pid: number) => string[] | null, uptime: number): string | null {
  for (const p of paused) {
    if (p.comm === "git" || p.comm.startsWith("git-")) return `a git command (${p.comm}) was running`;
    if (p.comm === "timeout") {
      const s = timeoutSeconds(cmdline(p.pid) ?? []);
      if (s === 0) continue;
      if (s === null) return "a command with a time limit that couldn't be read was running";
      const left = s - (uptime - Number(p.start) / HZ);
      if (left < RESUME_AFTER_S + BUSY_MARGIN_S) return `a command with ${Math.max(0, Math.round(left))} seconds left of its time limit was running`;
    }
  }
  return null;
}

// His session, its Discord plugin and the broker: resumed first, so he answers again before the run script,
// the probe and the check-ins look at him.
function sessionPart(p: Proc, by: Map<number, Proc>, cmdline: (pid: number) => string[] | null): boolean {
  for (let q: Proc | undefined = p, n = 0; q && n < 64; q = by.get(q.ppid), n++) if (q.comm.startsWith("tmux") || q.comm === "claude") return true;
  const argv = (cmdline(p.pid) ?? []).join(" ");
  return /broker|\/discord\/|server\.ts/.test(argv);
}
// The watcher of this pause, as its command line shows it: bun backup.ts watch <token>.
export function isWatcher(argv: string[] | null, token: string): boolean {
  if (!argv || argv.length < 3) return false;
  return argv[argv.length - 1] === token && argv[argv.length - 2] === "watch" && argv.some((a) => /(^|\/)backup\.ts$/.test(a));
}

const mine = (d: Deps): Paused | null => {
  const p = d.procs().find((q) => q.pid === d.self);
  return p ? { pid: p.pid, start: p.start, comm: p.comm } : null;
};
// Resume what a state paused, his session's part first: each process still the same one (its pid and start
// time), never PID 1 or this command. One whose SIGCONT failed while it still runs as the same process is
// kept on the list (round 1), which then stays, so the watcher and the next post try it again; only an
// empty list goes, and its watcher is told to stop, once its command line shows it is this pause's own
// watcher and nothing a pause spares. The number left on the list comes back.
export function resume(d: Deps, st: State, why: string): number {
  const all = d.procs();
  const now = new Map(all.map((p) => [p.pid, p]));
  const order = [...st.pids].sort((a, b) => Number(!a.first) - Number(!b.first));
  const left: Paused[] = [];
  let n = 0, gone = 0;
  for (const p of order) {
    const q = now.get(p.pid);
    if (!q || q.start !== p.start || p.pid <= 1 || p.pid === d.self) { gone++; continue; }
    if (d.signal(p.pid, "SIGCONT")) { n++; continue; }
    const again = d.procs().find((x) => x.pid === p.pid);
    if (again && again.start === p.start) left.push(p); else gone++;
  }
  const nowS = Math.floor(d.now() / 1000);
  // A pause that may have begun (its watcher was running, so its "paused" mark may stand) ends with "resumed".
  if (st.pids.length || st.watcher) { try { d.mark({ resumed: { since: st.since ?? st.at, at: nowS } }); } catch { /* the checks then wait out the pause mark's own bound */ } }
  if (left.length) {
    st.pids = left; st.phase = "resuming";
    try { d.save(st); } catch { /* kept as it was: it still names them */ }
  } else {
    d.drop();
    const w = st.watcher;
    const q = w ? now.get(w.pid) : undefined;
    if (w && q && w.pid > 1 && w.pid !== d.self && q.start === w.start && isWatcher(d.cmdline(w.pid), st.token) && !keep(q, d.self, all)) d.signal(w.pid, "SIGTERM");
  }
  d.log(`backup: resumed ${n} processes (${why})${gone ? `; ${gone} had ended meanwhile` : ""}`
    + `${left.length ? `; ${left.length} couldn't be resumed yet (${left.map((p) => p.comm).slice(0, 5).join(", ")}), tried again` : ""}`);
  return left.length;
}

// One pause: the processes that may write /data, in passes until a scan finds none left running.
function pauseAll(d: Deps, st: State): Proc[] {
  const done = new Set<number>();
  const paused: Proc[] = [];
  for (let pass = 0; pass < PASSES; pass++) {
    const all = d.procs();
    const by = new Map(all.map((q) => [q.pid, q]));
    const left = candidates(all, d.self, d.only).filter((p) => !done.has(p.pid));
    if (!left.length) break;
    for (const p of left) {
      done.add(p.pid);
      st.pids.push({ pid: p.pid, start: p.start, comm: p.comm, first: sessionPart(p, by, d.cmdline) });
      d.save(st);                                   // kept before the signal: a crash after it still resumes it
      if (d.signal(p.pid, "SIGSTOP")) paused.push(p);
    }
  }
  return paused;
}
function thaw(d: Deps, st: State): void {
  for (const p of [...st.pids].sort((a, b) => Number(!a.first) - Number(!b.first))) d.signal(p.pid, "SIGCONT");
  st.pids = [];
  d.save(st);
}
// Its watcher, seen running this pause's own command line, within WATCHER_SEEN_MS.
async function watcherSeen(d: Deps, pid: number | null, token: string): Promise<Paused | null> {
  if (pid === null || pid <= 1) return null;
  for (const until = d.now() + WATCHER_SEEN_MS; ;) {
    const w = d.procs().find((p) => p.pid === pid && p.state !== "Z" && p.state !== "X");
    if (!w) return null;
    if (isWatcher(d.cmdline(pid), token)) return { pid: w.pid, start: w.start, comm: w.comm };
    if (d.now() >= until) return null;
    await d.sleep(100);
  }
}
const FAILS = "so nothing stays paused and this backup of the App isn't taken";

export async function pre(d: Deps): Promise<number> {
  const t0 = d.now();
  let old: State | null = null;
  try { old = d.load(); }
  catch { const n = strays(d); d.log(`backup: an earlier pause list couldn't be read${n ? `, so its ${n} stopped processes were resumed first` : ""}`); }
  if (old && resume(d, old, "an earlier pause was still in place")) {
    d.log(`backup: processes of an earlier pause couldn't be resumed, ${FAILS}`); d.tell("failed"); return 1;
  }
  if (!old) { const n = strays(d); if (n) d.log("backup: stopped processes with no pause list were resumed first"); }
  const me = mine(d) ?? { pid: d.self, start: "", comm: "bun" };
  const st: State = { token: randomBytes(8).toString("hex"), at: Math.floor(t0 / 1000), since: Math.floor(t0 / 1000), phase: "pausing", pre: me, watcher: null, pids: [] };
  try { d.save(st); }
  catch { d.log(`backup: couldn't keep its pause list, ${FAILS}`); d.tell("failed"); return 1; }
  // No pause without a live watcher (round 1): it is what resumes when nothing else does.
  let w: Paused | null = null;
  try { w = await watcherSeen(d, d.watch(st.token), st.token); } catch { w = null; }
  if (!w) {
    try { d.drop(); } catch { /* the watcher-less list names nothing paused */ }
    d.log(`backup: its watcher wasn't seen running, ${FAILS}`); d.tell("failed"); return 1;
  }
  try {
    st.watcher = w;
    d.save(st);
    d.mark({ paused: st.since! });
    for (;;) {
      if (d.now() - t0 > PRE_BUDGET_S * 1000) throw new Error(`it ran past its ${PRE_BUDGET_S} seconds`);
      const paused = pauseAll(d, st);
      const why = busy(paused, d.cmdline, d.uptime());
      if (!why) break;
      if (d.now() - t0 >= BUSY_WAIT_S * 1000) throw new Error(`${why} after ${BUSY_WAIT_S} seconds of waiting`);
      thaw(d, st);
      await d.sleep(1000);
    }
    // Each paused process shows stopped (T) within moments; one in an uninterruptible wait stops when it ends.
    const ids = new Set(st.pids.map((p) => p.pid));
    let running: Proc[] = [];
    for (const until = d.now() + SETTLE_MS; ;) {
      running = d.procs().filter((p) => ids.has(p.pid) && !stoppedState(p.state) && p.state !== "Z" && p.state !== "X");
      if (!running.length || d.now() >= until) break;
      await d.sleep(100);
    }
    // Whole or not at all (round 1): every process on the list shows stopped, and a last scan finds no
    // process a pause would take still running.
    const loose = candidates(d.procs(), d.self, d.only).filter((p) => !stoppedState(p.state));
    if (running.length || loose.length) {
      const names = [...new Map([...running, ...loose].map((p) => [p.pid, p.comm])).values()];
      throw new Error(`not every process stopped (${names.slice(0, 5).join(", ")})`);
    }
    st.phase = "paused";
    st.at = Math.floor(d.now() / 1000);
    d.save(st);
    d.log(`backup: paused ${st.pids.length} processes so /data stays still while the Supervisor writes the archive`);
    return 0;
  } catch (e) {
    resume(d, st, `the pause didn't finish: ${String((e as Error)?.message ?? e).slice(0, 160)}`);
    d.log(`backup: the pause didn't finish, ${FAILS}`);
    d.tell("failed");
    return 1;
  }
}

// With no pause list to read (it was lost or damaged), every process a pause would take that shows stopped,
// started before the last pause (round 1), and not under the panel's terminal (a job the owner stopped there
// himself is his) is resumed: nothing else in this App stops a process. With no pause known, none is.
export function strays(d: Deps): number {
  let m: Marks;
  try { m = d.marks(); } catch { return 0; }
  const last = m.paused ?? m.resumed?.since ?? null;
  if (last === null) return 0;
  const all = d.procs();
  const by = new Map(all.map((q) => [q.pid, q]));
  const panels = all.filter((p) => p.comm === "ttyd").map((p) => p.pid);
  const nowS = d.now() / 1000, up = d.uptime();
  let n = 0;
  for (const p of candidates(all, d.self, d.only)) {
    if (!stoppedState(p.state) || p.pid <= 1) continue;
    if (startedAt(p, nowS, up) >= last) continue;
    if (panels.some((t) => descends(p, t, by))) continue;
    if (d.signal(p.pid, "SIGCONT")) n++;
  }
  return n;
}
// 0 once nothing of the pause is left stopped; 1 while some process on its list couldn't be resumed (round 1).
export function post(d: Deps): number {
  let st: State | null;
  try { st = d.load(); }
  catch {
    const n = strays(d);
    d.log(`backup: the pause list couldn't be read, so the ${n} stopped processes it would hold were resumed`);
    return 0;
  }
  if (!st) {
    const n = strays(d);
    d.log(n ? `backup: no pause list could be read, so the ${n} stopped processes were resumed` : "backup: nothing was paused");
    return 0;
  }
  return resume(d, st, "the backup is written") ? 1 : 0;
}

// The watcher: resumes by itself when backup_pre stopped part way, or when no backup_post came in time. It
// leaves only when the list is truly gone (resumed already) or is another pause's; one it can't read keeps it
// watching, and past its deadline it resumes every stopped process a pause would take.
export async function watch(d: Deps, token: string): Promise<number> {
  const began = d.now();
  for (;;) {
    await d.sleep(WATCH_EVERY_S * 1000);
    let st: State | null;
    try { st = d.load(); }
    catch {
      if (d.now() - began < RESUME_AFTER_S * 1000) continue;
      const n = strays(d);
      d.log(`backup: the pause list couldn't be read for ${RESUME_AFTER_S / 60} minutes, so the ${n} stopped processes it would hold were resumed; this backup of the App may not be whole`);
      d.tell("incomplete");
      return 0;
    }
    if (!st || st.token !== token) return 0;              // resumed already, or another pause's own
    if (st.phase === "resuming") { if (!resume(d, st, "trying again")) return 0; continue; }
    const pre = d.procs().find((p) => p.pid === st!.pre.pid);
    if (st.phase === "pausing" && (!pre || pre.start !== st.pre.start)) {
      const left = resume(d, st, "backup_pre stopped part way");
      d.log("backup: backup_pre stopped part way, so this backup of the App wasn't taken"); d.tell("failed");
      if (!left) return 0;
      continue;
    }
    if (d.now() / 1000 - st.at >= RESUME_AFTER_S) {
      const left = resume(d, st, `no backup_post came within ${RESUME_AFTER_S / 60} minutes`);
      d.log("backup: the App resumed by itself, so this backup of the App may not be whole"); d.tell("incomplete");
      if (!left) return 0;
    }
  }
}

// -- on the Pi ---------------------------------------------------------------------------------------
const DIR = process.env.BACKUP_DIR ?? "/run/cain/backup";
const STATE = join(DIR, "paused.json");
function writeIn(path: string, body: string): void {
  checkFolder(DIR);
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try { writeSync(fd, body); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
}
function readState(): State | null {
  checkFolder(DIR);
  let raw: string;
  try { raw = readFileSync(STATE, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null; throw e; }
  const s = JSON.parse(raw);
  if (!s || typeof s.token !== "string" || !Array.isArray(s.pids)) throw new Error("not a pause list");
  return s as State;
}
const markNum = (name: string): number[] | null => {
  try { const t = readFileSync(join(DIR, name), "utf8").trim().split(/\s+/).map(Number); return t.every(Number.isFinite) && t.length ? t : null; }
  catch { return null; }
};
// The App's log is PID 1's output; this command runs beside it (docker exec), so it writes there.
function toLog(line: string): void {
  const l = `[cain] ${line}\n`;
  try { appendFileSync(process.env.BACKUP_LOG ?? "/proc/1/fd/1", l); } catch { process.stdout.write(l); }
}
export function liveDeps(): Deps {
  const root = process.env.BACKUP_PROC ?? "/proc";
  const only = Number(process.env.BACKUP_ONLY ?? "");
  const { SUPERVISOR_TOKEN: _s, HASSIO_TOKEN: _h, ...env } = process.env;
  return {
    procs: () => readProcs(root),
    cmdline: (pid) => { try { return readFileSync(join(root, String(pid), "cmdline"), "utf8").split("\0").filter(Boolean); } catch { return null; } },
    signal: (pid, sig) => { if (pid <= 1) return false; try { process.kill(pid, sig); return true; } catch { return false; } },
    self: process.pid,
    only: Number.isSafeInteger(only) && only > 0 ? only : null,
    now: () => Date.now(),
    uptime: () => Number(readFileSync(join(root, "uptime"), "utf8").split(/\s+/)[0]),
    sleep: (ms) => Bun.sleep(ms),
    load: readState,
    save: (s) => writeIn(STATE, JSON.stringify(s)),
    drop: () => { rmSync(STATE, { force: true }); },
    watch: (token) => {
      // Detached and with no stdio of this command's, so the Supervisor's wait on backup_pre ends when it does.
      try { const c = spawn(process.execPath, [import.meta.path, "watch", token], { detached: true, stdio: "ignore", env }); c.unref(); return c.pid ?? null; }
      catch { return null; }
    },
    marks: () => {
      checkFolder(DIR);
      const p = markNum("paused"), r = markNum("resumed");
      return { paused: p ? p[0] : null, resumed: r && r.length >= 2 ? { since: r[0], at: r[1] } : null };
    },
    mark: (m) => {
      if ("paused" in m) writeIn(join(DIR, "paused"), `${m.paused}\n`);
      else { writeIn(join(DIR, "resumed"), `${m.resumed.since} ${m.resumed.at}\n`); rmSync(join(DIR, "paused"), { force: true }); }
    },
    tell: (what) => {
      const r = spawnSync("timeout", ["-k", "2", "15", process.env.BACKUP_NOTICE ?? "/opt/cain/notice.sh", "backup", what], { env, encoding: "utf8" });
      for (const l of `${r.stdout ?? ""}${r.stderr ?? ""}`.split("\n").filter(Boolean)) toLog(l.replace(/^\[cain\] /, ""));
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
  else if (cmd === "state") {
    let s: State | null = null;
    try { s = d.load(); } catch { console.log("the pause list can't be read"); process.exit(1); }
    console.log(s ? `${s.phase} since ${new Date(s.at * 1000).toISOString()}: ${s.pids.length} processes` : "nothing paused");
  }
  else { console.error("usage: backup.ts pre | post | watch <token> | state"); process.exit(2); }
}

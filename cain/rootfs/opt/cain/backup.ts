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
// rest (the run script, the probe, the check-ins). Should its list be lost, it resumes exactly what the
// pause's own record ("taken", round 2) says it stopped, and nothing else; a process already stopped (a job the
// owner stopped in the panel) is never taken, so never resumed. Paused is not stopped: no process ends, the run script never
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
// itself when backup_pre stopped part way, or when no backup_post came in time (the Supervisor restarted, say):
// while the Supervisor's own state reads "freeze" (its backup runs) up to 3 hours, at once once it has left
// "freeze", and 30 minutes when /info can't be read (round 2); a cold backup of this App took 2 minutes 17
// seconds on Dec 3, image included. Meanwhile it pauses any writer started during the archive (round 2). It
// leaves only once the pause list is truly gone or another pause's; a list it can't read keeps it watching,
// and past its deadline it resumes what the pause's record holds. Should the watcher die, the guard (an s6
// service of root's, never paused) runs backup_post once the pause is past its deadline. Each pause and resume is one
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
//   bun backup.ts guard    the guard (rootfs/etc/services.d/backup-guard)
//   bun backup.ts state    what is paused now, if anything
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { checkFolder } from "./probe/folder";

export const PRE_BUDGET_S = 60;            // backup_pre resumes everything and fails past this
export const BUSY_WAIT_S = 30;             // a busy moment: tried again this long
export const RESUME_AFTER_S = 1800;        // the watcher resumes by itself this long after the pause
export const FREEZE_CAP_S = 3 * 3600;      // while the Supervisor's backup runs ("freeze"), at the latest this long (round 2)
export const BUSY_MARGIN_S = 300;          // a `timeout` with less than RESUME_AFTER_S and this left is busy
export const QUIET_S = 600;                // after a resume, the App's staleness checks hold this long
export const WATCH_EVERY_S = 5;
export const GUARD_EVERY_S = 30;           // the guard's look (round 2)
export const GUARD_RETRY_S = 600;          // the guard runs post again at most this often for one pause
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
  drop: () => void;                        // the list and the pause's record both go
  note: (taken: Paused[]) => void;         // the pause's own record of what it stopped (round 2): a file of its own
  noted: () => Paused[] | null;            // null: none; throws when it can't be read
  freeze: () => Promise<boolean | null>;   // the Supervisor's state reads "freeze"; null when /info can't be read
  watch: (token: string) => number | null; // the watcher's pid
  marks: () => Marks;
  mark: (m: { paused: number } | { resumed: { since: number; at: number } }) => void;
  tell: (what: "incomplete" | "failed", command?: string) => void;   // the owner's notice (notice.sh backup), at most once a day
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

// Where a `timeout` command line's limit sits, past timeout's own options.
function limitAt(argv: string[]): number {
  let i = 1;
  while (i < argv.length) {
    const a = argv[i];
    if (a === "-k" || a === "-s" || a === "--kill-after" || a === "--signal") { i += 2; continue; }
    if (a.startsWith("-") && a !== "-" && !/^-?\d/.test(a)) { i += 1; continue; }
    break;
  }
  return i;
}
// The seconds a `timeout` command line waits, or null when it can't be read (counted busy).
export function timeoutSeconds(argv: string[]): number | null {
  if (!argv.length || !/(^|\/)timeout$/.test(argv[0])) return null;
  const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(argv[limitAt(argv)] ?? "");
  if (!m) return null;
  return Number(m[1]) * ({ "": 1, s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2]];
}

// root's own backup.ts commands (round 2): pre, post, the watcher and the guard, never paused by a pause or by
// another's scan.
export function isBackupCmd(argv: string[] | null): boolean {
  const i = (argv ?? []).findIndex((a) => /(^|\/)backup\.ts$/.test(a));
  return i >= 0 && /^(pre|post|watch|guard|state)$/.test(argv![i + 1] ?? "");
}
// What a pause must leave running: s6, nginx and ttyd as root or nobody; this command's own line (its
// ancestors, itself, its descendants: the watcher), and the same for every other backup.ts command of root's
// (round 2: the Supervisor's post and its time limit, the guard, the watcher, whatever runs the line to the
// owner), so the watcher's own scans never take one.
export function spared(all: Proc[], self: number, cmdline: (pid: number) => string[] | null = () => null): Set<number> {
  const by = new Map(all.map((q) => [q.pid, q]));
  const roots = new Set([self, ...all.filter((q) => q.uid === 0 && q.pid > 1 && isBackupCmd(cmdline(q.pid))).map((q) => q.pid)]);
  const out = new Set<number>([1]);
  for (const p of all) {
    if (roots.has(p.pid) || ((p.comm.startsWith("s6-") || KEEP_NAMES.has(p.comm)) && p.uid !== null && KEEP_UIDS.has(p.uid))) out.add(p.pid);
    else for (const r of roots) if (descends(p, r, by)) { out.add(p.pid); break; }
  }
  for (const r of roots) for (let q = by.get(r), n = 0; q && n < 64; q = by.get(q.ppid), n++) out.add(q.pid);   // ancestors
  return out;
}
function descends(p: Proc, root: number, by: Map<number, Proc>): boolean {
  for (let q: Proc | undefined = p, n = 0; q && n < 64; q = by.get(q.ppid), n++) if (q.ppid === root || q.pid === root) return true;
  return false;
}
const stoppedState = (s: string) => s === "T" || s === "t";
const goneState = (s: string) => s === "Z" || s === "X";
// What a pause takes now: a process of the App that runs (round 2: never a zombie or a dead one, and never one
// already stopped, which this pause didn't stop and so never resumes), and nothing spared.
export function candidates(all: Proc[], self: number, only: number | null, cmdline?: (pid: number) => string[] | null): Proc[] {
  const by = new Map(all.map((q) => [q.pid, q]));
  const keep = spared(all, self, cmdline);
  return all.filter((p) => !keep.has(p.pid) && !stoppedState(p.state) && !goneState(p.state)
    && (only === null || p.pid === only || descends(p, only, by)));
}

// Why this moment isn't a good one to keep, or null (round 1): a git command in flight, or a `timeout` whose
// time left (its limit less the time since it started, from its start against the system's uptime) is under
// the watcher's resume deadline and a margin, so it could fire while paused. A time limit that can't be read
// counts as busy; `timeout 0` has none. Round 2: the command is named (what the owner's line says).
export function busy(paused: Proc[], cmdline: (pid: number) => string[] | null, uptime: number): { why: string; command: string } | null {
  for (const p of paused) {
    if (p.comm === "git" || p.comm.startsWith("git-")) return { why: `a git command (${p.comm}) was running`, command: p.comm };
    if (p.comm === "timeout") {
      const argv = cmdline(p.pid) ?? [];
      const s = timeoutSeconds(argv);
      if (s === 0) continue;
      const command = (argv[limitAt(argv) + 1] ?? "timeout").split("/").pop() || "timeout";
      if (s === null) return { why: `a command (${command}) with a time limit that couldn't be read was running`, command };
      const left = s - (uptime - Number(p.start) / HZ);
      if (left < RESUME_AFTER_S + BUSY_MARGIN_S) return { why: `a command (${command}) with ${Math.max(0, Math.round(left))} seconds left of its time limit was running`, command };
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
// The list and the pause's own record (round 2): the record first, so it never names less than the list.
function store(d: Deps, st: State): void { d.note(st.pids); d.save(st); }

// The one way anything is resumed (round 2): busy retries, a pause that didn't finish, post, the watcher, the
// guard and a lost list all come here. Each entry is resumed only while it is still the same process (its pid
// and its start time, in clock ticks), never PID 1 or this command, his session's part first; one whose SIGCONT
// failed while it still runs as the same process is kept.
export function cont(d: Deps, list: Paused[]): { n: number; gone: number; left: Paused[] } {
  const now = new Map(d.procs().map((p) => [p.pid, p]));
  const left: Paused[] = [];
  let n = 0, gone = 0;
  for (const p of [...list].sort((a, b) => Number(!a.first) - Number(!b.first))) {
    const q = now.get(p.pid);
    if (!q || q.start !== p.start || p.pid <= 1 || p.pid === d.self) { gone++; continue; }
    if (d.signal(p.pid, "SIGCONT")) { n++; continue; }
    const again = d.procs().find((x) => x.pid === p.pid);
    if (again && again.start === p.start) left.push(p); else gone++;
  }
  return { n, gone, left };
}
// Resume what a state paused (cont). One kept keeps the list, which then stays, so the watcher, the guard and
// the next post try it again; only an empty list goes, and its watcher is told to stop, once its command line
// shows it is this pause's own watcher. The number left on the list comes back.
export function resume(d: Deps, st: State, why: string): number {
  const { n, gone, left } = cont(d, st.pids);
  const nowS = Math.floor(d.now() / 1000);
  // A pause that may have begun (its watcher was running, so its "paused" mark may stand) ends with "resumed".
  if (st.pids.length || st.watcher) { try { d.mark({ resumed: { since: st.since ?? st.at, at: nowS } }); } catch { /* the checks then wait out the pause mark's own bound */ } }
  if (left.length) {
    st.pids = left; st.phase = "resuming";
    try { store(d, st); } catch { /* kept as it was: it still names them */ }
  } else {
    d.drop();
    const w = st.watcher;
    const q = w ? d.procs().find((p) => p.pid === w.pid) : undefined;
    if (w && q && w.pid > 1 && w.pid !== d.self && q.start === w.start && isWatcher(d.cmdline(w.pid), st.token)) d.signal(w.pid, "SIGTERM");
  }
  d.log(`backup: resumed ${n} processes (${why})${gone ? `; ${gone} had ended meanwhile` : ""}`
    + `${left.length ? `; ${left.length} couldn't be resumed yet (${left.map((p) => p.comm).slice(0, 5).join(", ")}), tried again` : ""}`);
  return left.length;
}
// With the list lost or unreadable (round 2): exactly what the pause's own record says it stopped, panel
// shells included, through cont, and nothing else. -1 when the record can't be read either: then nothing is
// resumed, since nothing else is known to be the pause's.
export function recover(d: Deps): { n: number; left: number } {
  let list: Paused[] | null;
  try { list = d.noted(); } catch { return { n: 0, left: -1 }; }
  if (!list) return { n: 0, left: 0 };
  const { n, left } = cont(d, list);
  if (list.length) { try { const m = d.marks(); const s = Math.floor(d.now() / 1000); d.mark({ resumed: { since: m.paused ?? s, at: s } }); } catch { /* its bound */ } }
  if (left.length) { try { d.note(left); } catch { /* kept as it was */ } } else d.drop();
  return { n, left: left.length };
}
const recoverWords = (r: { n: number; left: number }) => r.left < 0
  ? "its record of what it stopped couldn't be read either, so nothing was resumed"
  : `the ${r.n} processes its record says it stopped were resumed${r.left ? `; ${r.left} couldn't be resumed yet, tried again` : ""}`;

// One process taken: on the list before its signal (a crash after it still resumes it), off it again when the
// signal failed (it wasn't this pause's to stop).
function take(d: Deps, st: State, p: Proc, by: Map<number, Proc>): boolean {
  const e: Paused = { pid: p.pid, start: p.start, comm: p.comm, first: sessionPart(p, by, d.cmdline) };
  st.pids.push(e);
  store(d, st);
  if (d.signal(p.pid, "SIGSTOP")) return true;
  st.pids.splice(st.pids.indexOf(e), 1);
  store(d, st);
  return false;
}
// One pause: the processes that may write /data, in passes until a scan finds none left running.
function pauseAll(d: Deps, st: State): Proc[] {
  const done = new Set<number>();
  const paused: Proc[] = [];
  for (let pass = 0; pass < PASSES; pass++) {
    const all = d.procs();
    const by = new Map(all.map((q) => [q.pid, q]));
    const left = candidates(all, d.self, d.only, d.cmdline).filter((p) => !done.has(p.pid));
    if (!left.length) break;
    for (const p of left) { done.add(p.pid); if (take(d, st, p, by)) paused.push(p); }
  }
  return paused;
}
// Writers started during the archive (round 2): while the pause stands, each new candidate (a panel shell, a
// service s6 started again) is taken too, so post resumes it.
export function catchUp(d: Deps, st: State): number {
  const all = d.procs();
  const by = new Map(all.map((q) => [q.pid, q]));
  const have = new Set(st.pids.map((p) => `${p.pid}:${p.start}`));
  let n = 0;
  for (const p of candidates(all, d.self, d.only, d.cmdline)) if (!have.has(`${p.pid}:${p.start}`) && take(d, st, p, by)) n++;
  if (n) d.log(`backup: paused ${n} more processes started while the archive was written`);
  return n;
}
// Its watcher, seen running this pause's own command line, within WATCHER_SEEN_MS (round 2: looked for through
// the whole window, not given up at the first miss).
async function watcherSeen(d: Deps, pid: number | null, token: string): Promise<Paused | null> {
  if (pid === null || pid <= 1) return null;
  for (const until = d.now() + WATCHER_SEEN_MS; ;) {
    const w = d.procs().find((p) => p.pid === pid && !goneState(p.state));
    if (w && isWatcher(d.cmdline(pid), token)) return { pid: w.pid, start: w.start, comm: w.comm };
    if (d.now() >= until) return null;
    await d.sleep(100);
  }
}
const FAILS = "so nothing stays paused and this backup of the App isn't taken";

export async function pre(d: Deps): Promise<number> {
  const t0 = d.now();
  let old: State | null = null;
  try { old = d.load(); }
  catch { const r = recover(d); d.log(`backup: an earlier pause list couldn't be read, so ${recoverWords(r)}`); if (r.left > 0) { d.tell("failed"); return 1; } }
  if (old && resume(d, old, "an earlier pause was still in place")) {
    d.log(`backup: processes of an earlier pause couldn't be resumed, ${FAILS}`); d.tell("failed"); return 1;
  }
  if (!old) {
    const r = recover(d);
    if (r.n || r.left) d.log(`backup: with no pause list, ${recoverWords(r)}`);
    if (r.left > 0) { d.tell("failed"); return 1; }
  }
  const me = mine(d) ?? { pid: d.self, start: "", comm: "bun" };
  const st: State = { token: randomBytes(8).toString("hex"), at: Math.floor(t0 / 1000), since: Math.floor(t0 / 1000), phase: "pausing", pre: me, watcher: null, pids: [] };
  try { store(d, st); }
  catch { d.log(`backup: couldn't keep its pause list, ${FAILS}`); d.tell("failed"); return 1; }
  // No pause without a live watcher (round 1): it is what resumes when nothing else does.
  let w: Paused | null = null;
  try { w = await watcherSeen(d, d.watch(st.token), st.token); } catch { w = null; }
  if (!w) {
    try { d.drop(); } catch { /* the watcher-less list names nothing paused */ }
    d.log(`backup: its watcher wasn't seen running, ${FAILS}`); d.tell("failed"); return 1;
  }
  let held: string | undefined;
  try {
    st.watcher = w;
    store(d, st);
    d.mark({ paused: st.since! });
    for (;;) {
      if (d.now() - t0 > PRE_BUDGET_S * 1000) throw new Error(`it ran past its ${PRE_BUDGET_S} seconds`);
      const paused = pauseAll(d, st);
      const b = busy(paused, d.cmdline, d.uptime());
      if (!b) break;
      if (d.now() - t0 >= BUSY_WAIT_S * 1000) { held = b.command; throw new Error(`${b.why} after ${BUSY_WAIT_S} seconds of waiting`); }
      st.pids = cont(d, st.pids).left;                       // thawed through the one resume path (round 2)
      store(d, st);
      await d.sleep(1000);
    }
    // Each paused process shows stopped (T) within moments; one in an uninterruptible wait stops when it ends.
    const ids = new Set(st.pids.map((p) => p.pid));
    let running: Proc[] = [];
    for (const until = d.now() + SETTLE_MS; ;) {
      running = d.procs().filter((p) => ids.has(p.pid) && !stoppedState(p.state) && !goneState(p.state));
      if (!running.length || d.now() >= until) break;
      await d.sleep(100);
    }
    // Whole or not at all (round 1): every process on the list shows stopped, and a last scan finds no
    // process a pause would take still running (zombies and dead ones aren't running: candidates skips them).
    const loose = candidates(d.procs(), d.self, d.only, d.cmdline);
    if (running.length || loose.length) {
      const names = [...new Map([...running, ...loose].map((p) => [p.pid, p.comm])).values()];
      throw new Error(`not every process stopped (${names.slice(0, 5).join(", ")})`);
    }
    st.phase = "paused";
    st.at = Math.floor(d.now() / 1000);
    store(d, st);
    d.log(`backup: paused ${st.pids.length} processes so /data stays still while the Supervisor writes the archive`);
    return 0;
  } catch (e) {
    resume(d, st, `the pause didn't finish: ${String((e as Error)?.message ?? e).slice(0, 160)}`);
    d.log(`backup: the pause didn't finish, ${FAILS}`);
    d.tell("failed", held);
    return 1;
  }
}

// 0 once nothing of the pause is left stopped; 1 while some process on its list couldn't be resumed (round 1).
export function post(d: Deps): number {
  let st: State | null;
  try { st = d.load(); }
  catch { const r = recover(d); d.log(`backup: the pause list couldn't be read, so ${recoverWords(r)}`); return r.left > 0 ? 1 : 0; }
  if (!st) {
    const r = recover(d);
    d.log(r.n || r.left ? `backup: with no pause list, ${recoverWords(r)}` : "backup: nothing was paused");
    return r.left > 0 ? 1 : 0;
  }
  return resume(d, st, "the backup is written") ? 1 : 0;
}

// Whether a pause is past its deadline (round 2), and why: while the Supervisor's state reads "freeze" (its
// backup runs), only past FREEZE_CAP_S; once it has left "freeze" (seen in it before) with no post, now; when
// /info can't be read, or never read "freeze", RESUME_AFTER_S as before.
export function overdue(at: number, nowS: number, freeze: boolean | null, wasFrozen: boolean): string | null {
  if (freeze === true) return nowS - at >= FREEZE_CAP_S ? `the Supervisor's backup ran past ${FREEZE_CAP_S / 3600} hours` : null;
  if (freeze === false && wasFrozen) return "the Supervisor's backup ended and no backup_post came";
  return nowS - at >= RESUME_AFTER_S ? `no backup_post came within ${RESUME_AFTER_S / 60} minutes` : null;
}

// The watcher: resumes by itself when backup_pre stopped part way, or when the pause is past its deadline
// (overdue), and takes writers started meanwhile (catchUp). It leaves only when the list is truly gone
// (resumed already) or is another pause's; one it can't read keeps it watching, and past its deadline the
// pause's own record is resumed.
export async function watch(d: Deps, token: string): Promise<number> {
  const began = d.now();
  let frozen = false;
  const due = async (at: number) => { const f = await d.freeze(); if (f) frozen = true; return overdue(at, d.now() / 1000, f, frozen); };
  for (;;) {
    await d.sleep(WATCH_EVERY_S * 1000);
    let st: State | null;
    try { st = d.load(); }
    catch {
      const why = await due(began / 1000);
      if (!why) continue;
      const r = recover(d);
      d.log(`backup: the pause list couldn't be read (${why}), so ${recoverWords(r)}; this backup of the App may not be whole`);
      d.tell("incomplete");
      if (r.left > 0) continue;
      return 0;
    }
    if (!st || st.token !== token) return 0;              // resumed already, or another pause's own
    if (st.phase === "resuming") { if (!resume(d, st, "trying again")) return 0; continue; }
    const pre = d.procs().find((p) => p.pid === st!.pre.pid);
    if (st.phase === "pausing") {
      if (pre && pre.start === st.pre.start) continue;
      const left = resume(d, st, "backup_pre stopped part way");
      d.log("backup: backup_pre stopped part way, so this backup of the App wasn't taken"); d.tell("failed");
      if (!left) return 0;
      continue;
    }
    const why = await due(st.at);
    if (why) {
      const left = resume(d, st, why);
      d.log("backup: the App resumed by itself, so this backup of the App may not be whole"); d.tell("incomplete");
      if (!left) return 0;
      continue;
    }
    try { catchUp(d, st); } catch { /* the next look tries again */ }
  }
}

// The guard (round 2): a root loop of its own (an s6 service, rootfs/etc/services.d/backup-guard), spared by
// every pause, the backstop when a watcher died. When a pause list (or, with the list lost, the pause's own
// record) stands past its deadline (overdue, the watcher's own rule) and its watcher is gone, it runs post.
// A live watcher, or a pre still at work, is left to it.
export interface GuardMem { key: string | null; frozen: boolean; seen: number; tried: number }
export const guardMem = (): GuardMem => ({ key: null, frozen: false, seen: 0, tried: -Infinity });
export async function guardOnce(d: Deps, m: GuardMem): Promise<boolean> {
  const nowS = d.now() / 1000;
  let st: State | null = null, lost = false;
  try { st = d.load(); } catch { lost = true; }
  if (!st && !lost) { try { lost = (d.noted()?.length ?? 0) > 0; } catch { lost = true; } }
  if (!st && !lost) { m.key = null; return false; }
  const key = st ? st.token : "lost";
  if (m.key !== key) { m.key = key; m.frozen = false; m.seen = nowS; m.tried = -Infinity; }
  const alive = (p: Paused | null, check: (argv: string[] | null) => boolean) => {
    const q = p ? d.procs().find((x) => x.pid === p.pid) : undefined;
    return !!q && !goneState(q.state) && q.start === p!.start && check(d.cmdline(q.pid));
  };
  if (st && alive(st.watcher, (a) => isWatcher(a, st!.token))) return false;
  if (st && st.phase === "pausing" && alive(st.pre, () => true)) return false;
  const f = await d.freeze();
  if (f) m.frozen = true;
  let at = m.seen;
  if (st) at = st.at; else { try { at = d.marks().paused ?? at; } catch { /* from when it was first seen */ } }
  const why = st && st.phase !== "paused" ? `a pause left ${st.phase}` : overdue(at, nowS, f, m.frozen);
  if (!why || nowS - m.tried < GUARD_RETRY_S) return false;
  m.tried = nowS;
  d.log(`backup: the guard found the pause's watcher gone (${why}), so it runs backup_post`);
  post(d);
  d.tell("incomplete");
  return true;
}
export async function guard(d: Deps): Promise<never> {
  const m = guardMem();
  for (;;) {
    try { await guardOnce(d, m); } catch (e) { d.log(`backup: the guard's look failed (${String((e as Error)?.message ?? e).slice(0, 120)}); it looks again`); }
    await d.sleep(GUARD_EVERY_S * 1000);
  }
}

// -- on the Pi ---------------------------------------------------------------------------------------
const DIR = process.env.BACKUP_DIR ?? "/run/cain/backup";
const STATE = join(DIR, "paused.json");
const TAKEN = join(DIR, "taken");          // the pause's own record (round 2): "pid start" a line
// The Supervisor's token, as root reads it from s6's copy of the container's environment (root 0400): never
// in this command's environment, its children's or its log.
const tokenFile = () => process.env.BACKUP_TOKEN_FILE ?? "/run/s6/container_environment/SUPERVISOR_TOKEN";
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
    drop: () => { rmSync(STATE, { force: true }); rmSync(TAKEN, { force: true }); },
    note: (taken) => writeIn(TAKEN, taken.map((p) => `${p.pid} ${p.start}${p.first ? " first" : ""}\n`).join("")),
    noted: () => {
      checkFolder(DIR);
      let raw: string;
      try { raw = readFileSync(TAKEN, "utf8"); }
      catch (e) { if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null; throw e; }
      return raw.split("\n").filter(Boolean).map((l) => {
        const m = /^(\d+) (\d+)( first)?$/.exec(l);
        if (!m) throw new Error("not a pause record");
        return { pid: Number(m[1]), start: m[2], comm: "a paused process", first: !!m[3] };
      });
    },
    // The Supervisor's own state, from its /info, with a short time limit (as c1/check.ts reads it).
    freeze: async () => {
      try {
        const token = readFileSync(tokenFile(), "utf8").trim();
        if (!token) return null;
        const r = await fetch(`${process.env.BACKUP_SUPERVISOR ?? "http://supervisor"}/info`, { headers: { authorization: `Bearer ${token}` }, redirect: "manual", signal: AbortSignal.timeout(3000) });
        if (!r.ok) return null;
        const s = (await r.json() as { data?: { state?: unknown } })?.data?.state;
        return typeof s === "string" ? s === "freeze" : null;
      } catch { return null; }
    },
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
    tell: (what, command) => {
      const r = spawnSync("timeout", ["-k", "2", "15", process.env.BACKUP_NOTICE ?? "/opt/cain/notice.sh", "backup", what, ...(command ? [command] : [])], { env, encoding: "utf8" });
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
  else if (cmd === "guard") await guard(d);
  else if (cmd === "state") {
    let s: State | null = null;
    try { s = d.load(); } catch { console.log("the pause list can't be read"); process.exit(1); }
    console.log(s ? `${s.phase} since ${new Date(s.at * 1000).toISOString()}: ${s.pids.length} processes` : "nothing paused");
  }
  else { console.error("usage: backup.ts pre | post | watch <token> | guard | state"); process.exit(2); }
}

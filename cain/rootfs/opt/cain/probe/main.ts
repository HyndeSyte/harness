// The probe (Cain 0.14.0), root's, outside his session, like watch.sh (probe/core.ts has the rule).
// What it measures is liveness: it can say alive while messages are lost. This release only alarms.
//   bun main.ts loop                 a pass every 5 minutes, for good (the run script starts it)
//   bun main.ts pass                 one pass, now
//   bun main.ts install <version>    the version this start runs: an install when it changed (run
//                                    before boot, so a start the update itself caused isn't counted)
//   bun main.ts boot <start id>      the run script started (its own id for this start): the first in a
//                                    container is kept in /data (boot, asked or update) and the
//                                    container-start alarm raised or down; every start clears any stop
//                                    mark and keeps its id as the last start record
//   bun main.ts stop-finish <code> <signal> [<t0>]
//                                    s6's finish script: the TERM trap's pending stop mark promoted to
//                                    asked only for a real stop (256 with signal 15) whose nonce is the
//                                    last start record's id; any other end (SIGKILL, SIGSEGV, SIGABRT, an
//                                    exit of its own, exit 15 included) clears both
//   bun main.ts session-asked <id>   the run script is about to stop his session: a root-owned mark
//                                    naming that very run (the id the run script holds), so its end is
//                                    "asked"
//   bun main.ts stop-asked <id> <start id> [<t0>]
//                                    the Supervisor is stopping the App (the run script's TERM trap): the
//                                    run marked asked as above, the trap's nonce left in /run, and a
//                                    pending mark in /data naming this start (seventh round: only the
//                                    finish script promotes it, so a stop that never finished counts)
//   bun main.ts self-restart <kind> <on|off|unknown> <start id> <cause>
//                                    (Cain 0.15.0) his channel is down past its bound: whether the App
//                                    restarts itself (restart, wait, off or unknown), its marks kept
//   bun main.ts self-report          the morning check-in's line on the App's own restarts (24 hours)
//   bun main.ts folders              each folder from the probe's two up to /, with its owner, mode and
//                                    verdict (the first Pi drill; reads only)
// t0: the shell's $EPOCHREALTIME when the trap or the finish script began, so the time each took is
// kept in /data/probe/stop-times for the stop drills to print.
//   bun main.ts session-gone <id>    the run script saw his session gone: when, for how long it ran
//   bun main.ts fresh-take <id> <mode>
//                                    (Cain 0.25.2) right before the run script ends his run for the fresh
//                                    mark: "end <pass>" only for a usable mark, his screen read again
//                                    and the taken marker written (freshTake); any other is removed and
//                                    the reason printed
//   bun main.ts lock-selftest <folder>
//                                    (Cain 0.25.3, round 3) the image build's check that the fresh lock can be
//                                    taken, is seen held by a second try, and is let go, in a folder of its own
//   bun main.ts fresh-done <id> <pass>
//                                    the run script ended that run for the mark (only that: the
//                                    replacement run's own start record confirms the fresh start)
//   bun main.ts session-start <code> <id>
//                                    his session starts: the run before it (id: the one the run script
//                                    holds in memory, empty after s6 restarted it) classed from root's
//                                    own marks and the exit code session.sh kept, kept in /data, and the
//                                    alarms raised or down. Prints "run <new id> <kind>".
// The probe's own heartbeat URL (probe_heartbeat_url) comes in PROBE_PING_URL, is read once
// and taken out of the environment, and is never logged, written anywhere or put on a command
// line (fetch sends it; no child process gets it). It is pinged only after a pass that passed:
// the outside service alarms Dane when the pings stop. The owner's Stop doesn't stop it (his session
// keeps running through a Stop); the App's own stopped mode (the mode file says none) does.
// Before every read or write under /data/probe or /run/cain/probe the folder is looked at
// (probe/folder.ts): root's, 0700, not a symlink, or the probe refuses and alarms once.
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, renameSync, rmSync, writeSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dlopen, FFIType } from "bun:ffi";
import { basename, dirname, join } from "node:path";
import { heartbeatUrl } from "../security/core";
import { chainVerdicts, checkFolder, FolderTampered, folderWhy } from "./folder";
import {
  afterStart, alarmFor, askDue, bootKind, clockDue, endKind, END_KINDS, exitCause, failedWords, type Facts, hourlyState, type Hourly, type Install,
  inWindow, lastCode, lastSlot, logLine, longTurn, parseBoots, pass, type Pass, PASS_EVERY_S, PROBE_LINE, pruneStarts, parseSelf, parseStarts,
  parseAsked, parseUnseen, type Screen, askStale, limitHint, limitInTranscript, limitOnScreen, stopExcused, stopJudge, FRESH_WAIT_S, toolLive, type Stuck, stopTold, healsLine, healsWhen, SAY_TRIES, type Said, sayId, tooManyAsked, askedCount, allStarts, allCount, tooManyAll, screenOf, shouldPing, SELF_WINDOW_S, START_ID, startsIn, STOP_MARK_S, tooManyBoots, tooManySelf, tooManyStarts, tooManyUnseen,
  unseenCount, updateCause, parseSelfRows, selfDecide, selfReport, selfWords, type SelfState, type Switch, SELF_KINDS, SELF_MARK_S,
} from "./core";
import { signedOut, SIGNIN_GAP_S, transcriptSays } from "./core";
import { countFrom, countedSince, installsCount, keptThroughInstall, parseInstalls, tooManyInstalls } from "./core";
import type { SigninState } from "../c1/signin-facts";
import { HEAL_PASS_S, STOP_BOUND_S } from "./core";
import { readWeekUsed, type WeekUsed } from "../plan-usage.ts";
import { signinAhead, type SigninKept, usageAhead, type UsageKept } from "./ahead";
import { relay } from "../data-upkeep";
import { lateJobs } from "./late";

const env = process.env;
// The probe's two folders, looked at before every read or write under them (guard).
const GUARDED = new Set<string>();
export const paths = (e: Record<string, string | undefined> = env) => {
  const D = e.PROBE_DIR ?? "/data/probe";
  const R = e.PROBE_RUN ?? "/run/cain/probe";
  GUARDED.add(D); GUARDED.add(R);
  return {
    dir: D, run: R,
    starts: join(D, "starts"), install: join(D, "install.json"), passes: join(D, "passes.jsonl"), hourly: join(D, "hourly.json"),
    alive: join(D, "alive"), alarmed: join(D, "alarmed"), boots: join(D, "boots"),
    // The session stop signal (Cain 0.21.0, core stopJudge): raised or not, and when, root's own.
    stuck: join(D, "stuck.json"),
    // His session's own project folder of transcripts (session.sh runs him in /data/work): the newest
    // one is the active session's, read for the usage limit and its progress (transcriptTail).
    transcripts: e.CAIN_TRANSCRIPTS ?? "/data/cain/.claude/projects/-data-work",
    // The session id session.sh gave his session (the new way), whose transcript alone tells of his sign-in
    // (watchedTail), and the mark that the owner was told it is refused or gone (its own, apart from alarmed).
    sid: e.CAIN_SID ?? "/run/cain/tmux/claude.sid", signinTold: join(D, "signin-told"),
    // The Supervisor asked the App to stop (stop-asked): the next container start isn't counted, when the
    // mark names the last start of the run script (start.json, its id and time).
    stopAsked: join(D, "stop-asked"), start: join(D, "start.json"),
    // How long each stop's TERM trap and finish script took (seventh round), for the stop drills.
    stopTimes: join(D, "stop-times"),
    // The App's own restarts (Cain 0.15.0): each with its cause and time (self-restarts, JSON lines), the
    // refusal count and whether the switch-off alarm went (self.json), and the mark the next container
    // start reads (self-asked, naming the last start record's id).
    selfRows: join(D, "self-restarts"), self: join(D, "self.json"), selfAsked: join(D, "self-asked"),
    // The hourly check's ask and answer, and when a message of the owner's last came in for his session
    // (the broker's note, a time only).
    ask: join(R, "ask"), answered: join(R, "answered"), heard: join(R, "heard"),
    // This container's marks (tmpfs: a new container starts with none): his session's run as root
    // started it, the run script's own stop request for that run, and that this container booted.
    session: join(R, "session.json"), asked: join(R, "asked"), booted: join(R, "booted"),
    // The run script's TERM trap ran for this start (its start id): only then is a stop "real".
    term: join(R, "term"),
    // The quiet heal of a frozen session (Cain 0.25.2, core stopJudge): the fresh mark (the run to start
    // fresh, the pass that asked, its time and the transcript's signature then), taken by the run script's
    // loop (freshTake, which writes the taken marker before it answers end), and fresh-done once it ended
    // that run for the mark (freshDone: only that the old run ended; the replacement run's own record
    // confirms the fresh start). stuckTold: the stop's state when stuck.json can't be written, so a told
    // stop isn't told again every pass (round 2, 8). freshLock (0.25.3, follow-up 1): held by a pass's quiet
    // clear and by fresh-take's last checks and publish of the taken marker, so the two never cross: a kernel
    // lock on this file (flock), let go when its holder ends, and the file itself never removed (round 2, D).
    fresh: join(R, "fresh"), freshTaken: join(R, "fresh-taken"), freshDone: join(R, "fresh-done"), stuckTold: join(R, "stuck-told"),
    freshLock: join(R, "fresh.lock"),
    delivered: e.CHECKIN_DELIVERED ?? "/data/checkin.delivered",
    gateway: e.PROBE_GATEWAY ?? "/run/cain/link-gateway.state",
    mode: e.PROBE_MODE_FILE ?? "/run/cain/mode",
    // (0.35.8) The check of his own user's marks (c1/check.sh): held (check-held) or stopped on a breach (check-failed),
    // in /data/c1 or, when that couldn't be written, in /run/cain. While the mode file says own, either means the App
    // has stopped his session itself (the run script's hold and breach_stop end it without rewriting the mode file).
    c1Marks: [e.PROBE_C1 ?? "/data/c1", e.PROBE_C1_RUN ?? "/run/cain"],
    // Late cloud jobs (late.ts): Cain's file of each run, who was told of it, and the lines typed to him.
    jobs: e.JOBS_DIR ?? "/data/jobs", late: join(D, "late.json"), relay: e.RELAY_QUEUE ?? "/data/relay.queue",
    // His session's log (session.sh's stderr): its last line goes into an exit alarm, plain and short.
    sessionLog: e.PROBE_SESSION_LOG ?? "/data/session.log",
    proc: e.PROBE_PROC ?? "/proc",
    notice: e.PROBE_NOTICE ?? "/opt/cain/notice.sh",
    promptState: e.PROMPT_STATE ?? "/opt/cain/prompt-state.sh",
  };
};
type Paths = ReturnType<typeof paths>;

// A path under one of the probe's folders: the folder looked at first (FolderTampered otherwise).
function guard(p: string): void { const d = dirname(p); if (GUARDED.has(d)) checkFolder(d); }
// A file under the probe's folders is opened without following a link (O_NOFOLLOW; Bun has no openat,
// so it is the path under the folder just looked at) and read only when it is a plain file.
const text = (p: string) => {
  const d = dirname(p);
  if (!GUARDED.has(d)) { try { return readFileSync(p, "utf8"); } catch { return null; } }
  checkFolder(d);
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { return null; }
  try { return fstatSync(fd).isFile() ? readFileSync(fd, "utf8") : null; } catch { return null; } finally { closeSync(fd); }
};
const json = <T>(p: string): T | null => { const t = text(p); try { return t === null ? null : JSON.parse(t) as T; } catch { return null; } };
const exists = (p: string) => { guard(p); try { lstatSync(p); return true; } catch { return false; } };
// Tests only: a removal or a write made to fail on purpose (follow-ups 3 and 4). Never kept in module state
// (round 2, H; round 3, 4): a pass or a take builds its own file operations from its dependencies
// (PassDeps.faults, TakeIO.faults) with ioOf, and hands them down to every write and removal it makes, so two
// passes running at once never see each other's hook. Nothing on the Pi passes one.
export interface Faults { rm?: (p: string) => void; write?: (p: string) => void }
// The file operations of one call: removal and whole write, with that call's faults (if any) applied first.
export interface Io { rm: (p: string) => void; write: (p: string, body: string, mode?: number) => void }
export function ioOf(f?: Faults): Io {
  return {
    rm: (p) => { guard(p); f?.rm?.(p); rm(p); },
    write: (p, body, mode) => { guard(p); f?.write?.(p); writeWhole(p, body, mode); },
  };
}
const rm = (p: string) => { guard(p); rmSync(p, { force: true }); };
const num = (p: string) => { const n = Number((text(p) ?? "").trim().split(/\s+/)[0]); return Number.isFinite(n) && n > 0 ? n : null; };
// Whole or not at all, root's alone: written under a fresh temp name created exclusively (never
// following a link or reusing a file), synced, then renamed over the mark. Every mark and record the
// probe keeps goes through here, in folders root alone may write (/run/cain/probe, /data/probe).
export function writeWhole(p: string, body: string, mode = 0o600): void {
  guard(p);
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  guard(p);
  const tmp = `${p}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx", mode);
  try { writeSync(fd, body); fsyncSync(fd); } catch (e) { closeSync(fd); rmSync(tmp, { force: true }); throw e; }
  closeSync(fd);
  try { renameSync(tmp, p); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}
const log = (m: string) => console.log(`[cain] probe: ${m}`);

// A folder found wrong: refused, and alarmed, again each day while it lasts (sixth round: a tamper
// mustn't silence liveness for good; notice.sh sends the same alarm to his bot again once a day has
// passed). Meanwhile no pass passes, so the probe's outside heartbeat isn't pinged and its service
// alarms too. true when e was that.
export const TAMPER_REPEAT_S = 86400;
let toldTamper: number | null = null;
export function onTamper(e: unknown, notice: PassDeps["notice"], now = Math.floor(Date.now() / 1000)): boolean {
  if (!(e instanceof FolderTampered)) return false;
  log(`refused: the probe's folder ${e.dir}: ${e.why}`);
  if ((toldTamper === null || now - toldTamper >= TAMPER_REPEAT_S) && notice("tell", "tampered", e.why) <= 1) toldTamper = now;
  return true;
}
// Both folders right again after an alarm: it comes down.
export function tamperCleared(p: Paths, notice: PassDeps["notice"], force = false): void {
  if ((toldTamper !== null || force) && folderWhy(p.dir) === null && folderWhy(p.run) === null && notice("clear", "tampered") <= 1) toldTamper = null;
}

// The last line of his session's log, as it may go into an alarm (core logLine). He writes that log,
// so it is opened without following a link, and only a plain file with one name, root's or his, is
// read, its last 4 KB: never something it points at. The descriptor is checked after the open and
// before any read (a plain file, one link, root's or Cain's).
export function sessionLogLine(p: Paths): string | null {
  let fd: number;
  try { fd = openSync(p.sessionLog, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { return null; }
  try {
    const st = fstatSync(fd);
    const cain = Number(env.CAIN_UID ?? 1000), me = typeof process.getuid === "function" ? process.getuid() : 0;
    // me: the probe's own user, root on the Pi (a test's own user here).
    if (!st.isFile() || st.nlink !== 1 || ![0, cain, me].includes(st.uid)) return null;
    const n = Math.min(st.size, 4096);
    const buf = Buffer.alloc(n);
    readSync(fd, buf, 0, n, st.size - n);
    return logLine(buf.toString("utf8"));
  } catch { return null; } finally { closeSync(fd); }
}

// -- the facts ----------------------------------------------------------------------------------------
// A process of the Discord plugin's server: its command runs server.ts from the plugin's folder
// (as discord the new way, under Claude Code the old way). Root reads every process's command and
// folder in /proc.
export function pluginUp(proc: string): boolean {
  let pids: string[] = [];
  try { pids = readdirSync(proc).filter((p) => /^\d+$/.test(p)); } catch { return false; }
  for (const p of pids) {
    const cmd = (text(join(proc, p, "cmdline")) ?? "").split("\0").filter(Boolean);
    if (!cmd.some((a) => a.endsWith("server.ts"))) continue;
    let cwd = "";
    try { cwd = readlinkSync(join(proc, p, "cwd")); } catch { /* gone, or a test's plain folder */ }
    if (cmd.some((a) => a.includes("/discord/") && a.endsWith("server.ts")) || cwd.includes("/discord")) return true;
  }
  return false;
}
// Children get none of the probe's own environment beyond what they need: never the ping URL.
function sh(cmd: string, input?: string, ms = 15_000): { code: number; out: string } {
  const { PROBE_PING_URL: _drop, ...rest } = env;
  const p = Bun.spawnSync(["bash", "-c", cmd], { stdin: input === undefined ? "ignore" : new TextEncoder().encode(input), timeout: ms, env: rest });
  return { code: p.exitCode ?? 1, out: p.stdout.toString() };
}
function tmuxUp(): boolean { return sh(`timeout -k 2 10 ${env.TMUX_CMD ?? "tmux"} -u has-session -t cain 2>/dev/null`).code === 0; }
// His screen, from one capture of his pane: what prompt-state.sh reads there, and the capture itself
// (the stop signal reads the limit's words and the progress of a turn from it).
function viewNow(p: Paths): { capture: string; prompt: string } | null {
  const s = sh(`timeout -k 2 10 ${env.TMUX_CMD ?? "tmux"} -u capture-pane -p -J -t cain -S -60 2>/dev/null`);
  if (s.code !== 0) return null;
  return { capture: s.out, prompt: sh(`"${p.promptState}" 2>/dev/null`, s.out).out };
}
// His sign-in file (c1/signin-facts.ts signinState), looked at as his user in his session's config folder: one word comes
// back, nothing of the file. A look that failed is "unread", which says nothing.
export function signinLook(word: string): SigninState { return word === "ok" || word === "out" ? word : "unread"; }
function signinNow(): SigninState { return signinLook(sh("timeout -k 2 20 /opt/cain/as-cain bun /opt/cain/c1/signin-facts.ts state /data/cain/.claude 2>/dev/null", undefined, 25_000).out.trim()); }
// When it ends (signinEnd); 0 if not known.
function signinEnds(): number { return Number(/^\d{1,12}$/.exec(sh("timeout -k 2 20 /opt/cain/as-cain bun /opt/cain/c1/signin-facts.ts end /data/cain/.claude 2>/dev/null", undefined, 25_000).out.trim())?.[0] ?? 0); }
// ready, at work, a sign-in, an API error, or other.
function screenFrom(v: { capture: string; prompt: string } | null): Screen { return v ? screenOf(v.capture, v.prompt) : "other"; }
// The active session's transcript (Cain 0.21.0): the newest .jsonl directly in his project folder, its
// size and time as a signature (a change is progress) and its last TAIL_BYTES. His user writes those
// files, so the walk is bounded (TX_ENTRIES names, TX_MS) and follows no link, and only a plain file with
// one name, root's or his, is read, opened without following a link and checked after the open.
// Where those hold neither a reply of the model nor a sign-in refused (one large tool result can fill them), up to
// TAIL_MAX are read, so the last one is seen.
export const TAIL_BYTES = 64 * 1024;
export const TAIL_MAX = 64 * TAIL_BYTES;
export const TX_ENTRIES = 2000;
export const TX_MS = 1000;
// only: that file's name, in place of the newest.
export function transcriptTail(dir: string, only?: string): { sig: string; tail: string } | null {
  const cain = Number(env.CAIN_UID ?? 1000), me = typeof process.getuid === "function" ? process.getuid() : 0;
  const until = Date.now() + TX_MS;
  let best: { name: string; mtime: number } | null = only === undefined ? null : { name: only, mtime: 0 };
  let es: import("node:fs").Dirent[];
  try { es = readdirSync(dir, { withFileTypes: true }); } catch { return null; }
  for (const e of es.slice(0, only === undefined ? TX_ENTRIES : 0)) {
    if (Date.now() > until) break;
    if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
    try { const st = lstatSync(join(dir, e.name)); if (st.isFile() && (!best || st.mtimeMs > best.mtime)) best = { name: e.name, mtime: st.mtimeMs }; } catch { /* gone */ }
  }
  if (!best) return null;
  const name = (best as { name: string }).name;
  let fd: number;
  try { fd = openSync(join(dir, name), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch { return null; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || ![0, cain, me].includes(st.uid)) return null;
    for (let max = TAIL_BYTES; ; max *= 4) {
      const n = Math.min(st.size, max);
      const buf = Buffer.alloc(n);
      readSync(fd, buf, 0, n, st.size - n);
      const t = buf.toString("utf8"), tail = n < st.size ? t.slice(t.indexOf("\n") + 1) : t;   // a cut first line left out
      const says = transcriptSays(tail, Infinity);
      if (says.refused || says.worked || n === st.size || max >= TAIL_MAX) return { sig: `${name} ${st.size} ${st.mtimeMs}`, tail };
    }
  } catch { return null; } finally { closeSync(fd); }
}
// His watched session's transcript (core signedOut): the file named by the id session.sh gave it, never the newest
// (another session's, a check's or a helper's, says nothing of his). No id, or none readable: nothing.
export function watchedTail(dir: string, sidFile: string): { id: string; tail: string } | null {
  const id = (transcriptTail(dirname(sidFile), basename(sidFile))?.tail ?? "").trim();
  const t = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? transcriptTail(dir, `${id}.jsonl`) : null;
  return t ? { id, tail: t.tail } : null;
}
export function gatewayState(p: Paths): Facts["gateway"] {
  const t = (text(p.gateway) ?? "").trim().split(/\s+/);
  return t.length === 2 ? { state: t[0], ack: Number(t[1]) || 0 } : null;
}

export interface PassDeps {
  p: Paths; now: number; tz: string; mode: string;
  plugin: () => boolean; tmux: () => boolean; screen: () => Screen;
  view?: () => { capture: string; prompt: string } | null;   // the capture the screen was read from (stop signal)
  transcript?: () => { sig: string; tail: string } | null;   // the active session's transcript (stop signal)
  session?: () => { id: string; tail: string } | null;       // his watched session's transcript (watchedTail)
  signin?: () => SigninState;                        // his sign-in file (signinNow)
  signinEnds?: () => number;                         // signinEnd
  usage?: () => WeekUsed | null;                     // readWeekUsed
  quick?: boolean;                                   // a look between passes (restOf)
  ping: () => Promise<boolean>;                      // false: not sent (unset, or it failed)
  notice: (...args: string[]) => number;             // notice.sh's exit code
  between?: () => void;                              // tests: a step that lands between the stop's two reads
  faults?: Faults;                                   // tests: a removal or a write made to fail (round 2, H)
}

// One pass: the facts, the hourly liveness check and its answer, the pass kept, the ping only when it
// passed, and the alarm raised once a stretch and taken down when a pass goes through. The owner's
// Stop changes none of it: his session runs and answers through a Stop. Only the App's own stopped
// mode (mode none: the App stopped his session on purpose and has told him) silences the alarm and
// the ping.
export async function runPass(d: PassDeps): Promise<Pass> { return passOnce(d, ioOf(d.faults)); }
async function passOnce(d: PassDeps, io: Io): Promise<Pass> {
  const { p, now } = d;
  // Both folders looked at first: a refused folder ends the pass here, so nothing is pinged.
  checkFolder(p.dir); checkFolder(p.run);
  // The fresh lock's flock, loadable (round 3, 3): told once when it isn't.
  flockCheck(d.notice);
  const h: Hourly = json<Hourly>(p.hourly) ?? {};
  const ans = num(p.answered);
  if (ans && h.asked && ans >= h.asked && !(h.answered && h.answered >= h.asked)) h.answered = ans;
  const own = d.mode === "own";
  const facts: Facts = {
    now, plugin: d.plugin(), tmux: d.tmux(), gateway: gatewayState(p),
    delivered: num(p.delivered), slot: lastSlot(now, d.tz),
  };
  const screen = d.screen();
  const appStopped = d.mode === "none";
  // The hourly check goes through the broker (the new way only): the old way has no broker, so it
  // isn't asked there, and an ask from before doesn't count.
  if (own && askStale(h, readRun(p)?.at ?? null)) { log("the liveness check was open from before his session's current run: asked again"); delete h.asked; delete h.answered; delete h.timedOut; }
  const hh: Hourly = own ? h : {};
  const tx = d.transcript?.() ?? null;
  const run = readRun(p);
  // (0.35.8) Stopped while the mode file still says own: held or stopped on a breach after the start. Only both count: a
  // mark of the check of his own user (c1Marks) and his session down (no run on file, or the run on file ended, or the
  // App asked that very run to end). A mark left behind once his session runs again silences nothing. Only his
  // sign-in reads it: nothing can show it works meanwhile.
  const c1Mark = own ? p.c1Marks.flatMap((dir) => ["check-held", "check-failed"].map((f) => join(dir, f))).find((f) => exists(f)) : undefined;
  const down = !run || run.ended !== undefined || (text(p.asked) ?? "").trim() === run.id;
  const ownStopped = c1Mark !== undefined && down;
  // (Round 2, 6) Said once when the hold starts and once when it ends (heldAt, in the hourly state), not every pass.
  if (ownStopped && h.heldAt === undefined) { h.heldAt = now; log(`his session is stopped by the App (${c1Mark}): his sign-in isn't judged, told or cleared while it is`); }
  else if (!ownStopped && h.heldAt !== undefined) { delete h.heldAt; log("his session is no longer stopped by the App: his sign-in is judged again, its waits started anew"); }
  let had = (text(p.alarmed) ?? "").trim().split(/\s+/)[1] ?? (exists(p.alarmed) ? "probe" : "");
  // (Round 2, 2) A sign-in alarm told by 0.35.3 stands in alarmed and notice.sh's probe group, where the next probe or
  // API alarm would replace it. Before any can, notice.sh moves its state whole to the login group (one rename), then its
  // told mark is written, then alarmed goes: a step cut short is done again at the next pass, and until it is done no
  // probe alarm is told or cleared.
  if (had === "needs-signin") {
    if (d.notice("login-move") === 0) { io.write(p.signinTold, `${now}\n`, 0o600); io.rm(p.alarmed); had = ""; }
    else log("the sign-in alarm of an earlier version couldn't be moved to its own group yet: tried again at the next pass");
  }
  // His sign-in (core signedOut), the new way only: the old way has another one and no ask, and while the App itself
  // stopped him nothing could show it works, nor while the App was stopped altogether (no pass for SIGNIN_GAP_S): after
  // either the waits start anew and nothing is told or cleared meanwhile; a told mark stays. (0.35.8) The same while
  // the App has his session stopped in the new way (ownStopped): his sign-in isn't judged, nor told or cleared, and
  // the waits start anew each pass, so none runs out across the stop. Only his watched session's
  // transcript counts, and in a session first seen only what came after its start.
  const lastPass = num(p.alive);
  const signinOn = own && !appStopped && !ownStopped;
  if (!signinOn || (lastPass !== null && now - lastPass > SIGNIN_GAP_S)) { delete h.out; delete h.first; delete h.gone; }
  const told = exists(p.signinTold) || had === "needs-signin";   // the second: told by 0.35.3, not moved yet
  const ses = signinOn ? d.session?.() ?? null : null;
  // (Round 2, 1) A session id newly seen: its baseline is its run's start when that is known and not ahead of the clock,
  // else now, kept with the id, so a refusal written before the first pass that saw it still counts.
  if (ses && ses.id !== h.sid) { h.base = run && Number.isSafeInteger(run.at) && run.at > 0 && run.at <= now ? run.at : now; h.sid = ses.id; }
  const says = ses ? transcriptSays(ses.tail, now, h.base ?? now) : { refused: 0, worked: 0 };
  const out = signinOn ? signedOut(h, now, says, d.signin?.() ?? "unread", told, run?.at ?? null) : undefined;
  const result = pass(facts, hh, { screen, appStopped, out });
  // The session stop signal (core stopJudge), judged before this pass's ask, so an ask past its deadline
  // is judged before a new one replaces it: a limit raises at once, whatever the mode; frozen only where
  // asks run and can be answered. Not during a planned restart of his session (the run script's stop
  // request, or his run ended), a failed layer or a missing capture (the probe group tells those), a
  // sign-in or API screen or signed out (the same), or the App's own stop: then the judgement starts afresh (since), and
  // an ask made before it no longer counts. Kept only once notice.sh took it (exit 0, its "done"), so one
  // it didn't is tried again next pass.
  const v = d.view?.() ?? null;
  if (tx && h.tx !== undefined && tx.sig !== h.tx) h.grew = now;
  if (tx) h.tx = tx.sig;
  const restarting = exists(p.asked) || run?.ended !== undefined;
  const hold = !own || appStopped || restarting || v === null || screen === "signin" || screen === "api" || out !== undefined
    || result.failed.some((l) => l === "plugin" || l === "tmux" || l === "gateway");
  if (hold || h.since === undefined) h.since = now;
  const judged = h.judged;
  if (!hold) h.judged = now;
  const excused = stopExcused(screen, v?.prompt ?? "", tx !== null && (h.grew === now || toolLive(tx.tail, now)));
  const st: Stuck = readStuck(p);
  const limit = (v ? limitOnScreen(v.capture) : null) ?? limitInTranscript(tx?.tail ?? "");
  // His transcript's own time (its sig's end), not the pass that saw it change.
  const wrote = Number(tx?.sig.split(" ")[2]) / 1000 || (h.grew ?? 0);
  const alive = Math.max(h.answered ?? 0, Math.min(Math.ceil(wrote), now), h.since, run?.at ?? 0);
  // The probe alarm tells of this very outage while a part, or the model's API, still fails at this pass and it was
  // raised no earlier than the bound before the freeze. Its time in alarmed is its raise's: standing, it is never
  // written again (another kind is a raise of its own). Any other one standing holds the freeze only for the hour: one for
  // nothing typed going in too (input), for it says nothing of a freeze.
  const heard = had !== "" && (result.status === "api" || result.failed.some((l) => l !== "answer" && l !== "input"))
    && +(text(p.alarmed) ?? "").split(" ")[0] >= st.at! - STOP_BOUND_S;
  const passId = randomBytes(8).toString("hex");
  const judge = () => stopJudge(st, { now, h, limit, hint: limitHint(v?.capture ?? "", tx?.tail), excused, judge: !hold, alive, since: h.since,
    elsewhere: told || appStopped || heard ? 2 : +(out !== undefined || had !== ""), prev: judged,
    run: run && run.ended === undefined ? run.id : undefined, pass: passId, ...freshSeen(p, st, readRun(p)) });
  type Judged = ReturnType<typeof stopJudge>;
  let j: Judged = judge();
  // Before telling that he couldn't be started fresh, fresh-done and the run record are read again
  // (round 2, 5): a step that landed meanwhile is counted. So is his answer (round 3, 2): one to an ask made
  // after an abandoned take clears quietly instead of the tell.
  if (j.tell?.kind === "frozen-nostart" && st.fresh !== undefined) {
    d.between?.();
    const ans2 = num(p.answered);
    if (ans2 && h.asked && ans2 >= h.asked && !(h.answered && h.answered >= h.asked)) h.answered = ans2;
    j = judge();
  }
  const tellStop = (kind: string, cause: string, keep: Stuck): boolean => {
    if (d.notice("tell", kind, cause) !== 0) return false;
    drop(p.fresh, io); drop(p.freshTaken, io);
    keepStuck(p, keep, io); log(`the session stop signal: ${kind}, ${cause}`);
    return true;
  };
  const act = (j: Judged): void => {
    if (j.tell) tellStop(j.tell.kind, j.tell.cause, j.st);
    else if (j.fresh) {
      // Healed first, nobody told. The state is kept before the mark: with no state kept, no mark, and the
      // owner is told as before 0.25.2. A mark that can't be written is told at once.
      const told: Stuck = { ...j.st, told: true };
      delete told.fresh; delete told.freshRun; delete told.freshPass;
      let saved = false;
      try { writeStuck(p, j.st, io); drop(p.stuckTold, io); saved = true; }
      catch (e) { if (e instanceof FolderTampered) throw e; log(`couldn't keep the stop's state, so no fresh start: ${String(e).slice(0, 80)}`); }
      if (!saved) tellStop("frozen", j.fresh.cause, told);
      else {
        let marked = false;
        try { drop(p.freshDone, io); drop(p.freshTaken, io); io.write(p.fresh, `${j.fresh.run} ${j.fresh.pass} ${now} ${txSig(tx)}\n`); marked = true; }
        catch (e) { if (e instanceof FolderTampered) throw e; log(`couldn't ask for a fresh start: ${String(e).slice(0, 80)}`); }
        if (marked) log("his session didn't answer and nothing moved: asked the run script to start it fresh, nobody told");
        else tellStop("frozen-nostart", `${j.fresh.cause}, and the App couldn't ask for a fresh start`, told);
      }
    } else if (j.clear && j.told) {
      if (d.notice("clear", "stuck") === 0) { drop(p.fresh, io); drop(p.freshTaken, io); drop(p.freshDone, io); keepStuck(p, j.st, io); log("the session stop signal cleared: he answered a liveness check asked after it"); }
    } else if (j.clear) {
      // A quiet clear (0.25.3, follow-up 1): under the fresh lock, so fresh-take can't publish its taken
      // marker meanwhile, the fresh start's steps are read again (as the no-start tell does): a take that
      // landed since the first read keeps the stop pending, and its marker stands.
      const again = withFreshLock(p, (): Judged | null => {
        let k = j;
        if (st.fresh !== undefined) { d.between?.(); k = judge(); }
        if (!k.clear || k.told) return k;
        drop(p.fresh, io); drop(p.freshTaken, io); drop(p.freshDone, io);
        keepStuck(p, k.st, io);
        log("his session answered again after a stop nobody was told of: nothing to take down");
        return null;
      });
      if (again === undefined) log("the fresh lock couldn't be taken, so the quiet clear waits for the next pass");
      else if (again) {
        if (again.clear) log("a quiet clear found the stop told meanwhile: left for the next pass");
        else { log("a fresh start was taken just as he answered: the stop stays pending, so the restart is tracked"); act(again); }
      }
    } else if (JSON.stringify(j.st) !== JSON.stringify(st)) keepStuck(p, j.st, io);
  };
  act(j);
  // The day's quiet heals (0.25.3, follow-up 3): the oldest line owed, taken off the queue before it is
  // said, so a state write that fails after delivery can't say it twice.
  sayHeals(d, io);
  if (own) {
    // Held back while he is excused or within 5 minutes of a message of the owner's, both inside the
    // bound; while a stop is raised, asked every 15 minutes whatever holds, so the clear tracks recovery. Signed
    // out the same, and until it is told anew at once when his last ask was answered before that, or was refused itself
    // or made before his file was newly seen gone (round 2, 6).
    const raised = readStuck(p).raised !== undefined || out !== undefined;
    const lost = Math.max(h.refused ?? 0, (h.gone ?? 0) * 1000);
    const again = out === "open" && (hourlyState(h, now) === "answered" || lost > (h.asked ?? 0) * 1000);
    if (again || askDue(h, now, raised || !excused, raised ? null : num(p.heard))) {
      try {
        io.write(p.ask, `${now} ${PROBE_LINE.length}\n`);
        io.rm(p.answered);
        if (h.deferred !== undefined) log(`the liveness check went in after waiting ${Math.floor((now - h.deferred) / 60)} minutes`);
        h.asked = now; delete h.answered; delete h.deferred;
      } catch (e) { if (e instanceof FolderTampered) throw e; log(`couldn't ask the liveness check: ${String(e).slice(0, 80)}`); }
    } else if (clockDue(h, now) && h.deferred === undefined) h.deferred = now;
    if (hourlyState(h, now, screen === "working") === "timeout" && h.timedOut !== h.asked) { h.timedOut = h.asked; log("he didn't answer the liveness check of his session"); }
    // A turn at work without a break for 2 hours: alarmed once a stretch, down when it ends.
    if (screen === "working") {
      h.busy ??= now;
      const mins = longTurn(h, now);
      if (mins !== null && !appStopped && d.notice("tell", "turn-long", String(mins)) <= 1) h.turnTold = h.busy;
    } else {
      if (h.turnTold !== undefined && d.notice("clear", "turn") <= 1) delete h.turnTold;
      if (h.turnTold === undefined) delete h.busy;
    }
  }
  io.write(p.hourly, JSON.stringify(h));
  if (d.quick) return result;
  const old = (text(p.passes) ?? "").split("\n").filter(Boolean).slice(-299);
  io.write(p.passes, [...old, JSON.stringify(result)].join("\n") + "\n");
  io.write(p.alive, `${now}\n`);
  const pings = shouldPing(result);
  if (pings && !(await d.ping())) log("the probe passed, but its outside heartbeat wasn't pinged (unset, or no answer)");
  if (!pings || out) log(`${result.status === "stopped" ? "the App stopped his session itself, no alarm" : out ? "his Claude sign-in is refused or gone" : result.status === "api" ? "his screen shows the model's API not answering" : "failed"}${result.failed.length ? `: ${failedWords(result)}` : ""}`);
  // The alarm, once a stretch per kind, and its clearing.
  const recent: Pass[] = [...old.slice(-5).map((l) => { try { return JSON.parse(l) as Pass; } catch { return null; } }).filter((x): x is Pass => !!x), result];
  const kind = alarmFor(recent);
  // Stopped on purpose (the mode file says none), his stop's own alarm already tells Dane why. An earlier version's
  // sign-in alarm not moved yet (above) holds this back.
  const moving = had === "needs-signin";
  if (kind && kind !== had && !appStopped && !moving) {
    const cause = kind === "api-down" ? "" : failedWords(result);
    if (d.notice("tell", kind, cause) <= 1) io.write(p.alarmed, `${now} ${kind}\n`, 0o600);
  } else if (result.status === "ok" && had && !moving) {
    // (0.35.8, round 2, 5) Only 0 or 1 is done: 5 (a 0.35.3 sign-in alarm's end his bot hasn't taken) keeps the mark,
    // as 6 and 7 would.
    if (d.notice("clear", "probe") <= 1) io.rm(p.alarmed);
  }
  // His sign-in, its own incident (notice.sh group login), told and cleared apart from the alarms above, so neither
  // overwrites the other. Told only on exit 0: ended before the mark is written, it is told again with the same words,
  // and notice.sh sends nothing twice. Over only in the new way, once it works again, and the mark goes only once
  // notice.sh kept it over (round 2, 4): exit 6, its state couldn't be saved, keeps the mark, so it is cleared again.
  // (0.35.8, round 1, 7) So do exit 5 and 7, its end owed to his bot (7: with Home Assistant's notification up).
  if (out === "proven" && !told) { if (d.notice("tell", "needs-signin", "") === 0) io.write(p.signinTold, `${now}\n`, 0o600); }
  else if (signinOn && out === undefined && exists(p.signinTold)) {
    const rc = d.notice("clear", "login");
    if (rc <= 1) io.rm(p.signinTold);
    else log(`his sign-in works again, but its alarm isn't kept over yet (${rc === 6 ? "its state couldn't be saved" : rc === 5 || rc === 7 ? "his bot hasn't taken its end yet" : `notice.sh exit ${rc}`}): cleared again at the next pass`);
  }
  // Told ahead (ahead.ts), kept when changed; of his sign-in nothing while the App itself holds his session (signinOn).
  const keep = <T>(name: string, judge: (k: T | null) => T | null) => {
    const f = join(p.dir, name), k = json<T>(f), next = judge(k);
    if (JSON.stringify(next) !== JSON.stringify(k)) io.write(f, JSON.stringify(next));
  };
  if (signinOn && d.signinEnds) keep<SigninKept>("signin.json", (k) => signinAhead(k ?? {}, d.signinEnds!(), told || out === "proven" || (out === "open" ? false : undefined), now, d.tz, d.notice));
  if (d.usage && !appStopped && readStuck(p).raised !== "usage-limit") keep<UsageKept>("usage.json", (k) => usageAhead(k, d.usage!(), now, d.tz, d.notice));
  return result;
}

// Between passes: a quick look every HEAL_PASS_S while a quiet fresh start is under way and no other alarm owns the outage.
export async function restOf(p: Paths, quick: () => Promise<unknown>, sleep: (ms: number) => Promise<unknown> = Bun.sleep): Promise<void> {
  for (let left = PASS_EVERY_S; left > 0;) {
    let heal = false;
    try { const st = readStuck(p); heal = st.raised === "frozen" && !stopTold(st) && !exists(p.alarmed) && !exists(p.signinTold) && (text(p.mode) ?? "").trim() === "own"; }
    catch { /* an unreadable folder: the next pass tells it */ }
    const step = heal ? HEAL_PASS_S : left;
    await sleep(step * 1000);
    if ((left -= step) > 0) await quick();
  }
}

// -- the quiet heal's fresh mark (Cain 0.25.2) -------------------------------------------------------
// A mark the probe couldn't take away is left alone: the run script's take sets aside any it can't use.
function drop(f: string, io: Io): void { try { io.rm(f); } catch (e) { if (e instanceof FolderTampered) throw e; } }
// The active transcript's signature, short: the fresh mark carries it, so the run script sees any change.
export function txSig(tx: { sig: string } | null): string { return tx ? createHash("sha256").update(tx.sig).digest("hex").slice(0, 16) : "none"; }
// The stop's state, from stuck.json or the fallback under /run/cain/probe (written when stuck.json couldn't
// be), whichever was kept last (0.25.3, follow-up 4): each write carries a sequence one above both files',
// so a fallback whose removal failed never hides a later stuck.json. Equal (or neither numbered, from
// before 0.25.3), the fallback, as before. 0.25.2's single owed line (sayOwed) is read as a count made
// when it came due (healsTold), or now when that is missing (round 2, G); one whose count can't be read is
// dropped, and the log says so.
type KeptStuck = Stuck & { kept?: number };
const keptOf = (k: KeptStuck | null) => (k && Number.isSafeInteger(k.kept) && k.kept! > 0 ? k.kept! : 0);
export function readStuck(p: Paths, now = Math.floor(Date.now() / 1000)): Stuck {
  const a = json<KeptStuck>(p.stuck), b = json<KeptStuck>(p.stuckTold);
  const pick: KeptStuck = { ...((b && keptOf(b) >= keptOf(a)) ? b : a ?? b ?? {}) };
  delete pick.kept;
  if (pick.sayOwed !== undefined) {
    const n = Number(/restarted (\d+) times/.exec(String(pick.sayOwed))?.[1]);
    const at = Number.isSafeInteger(pick.healsTold) ? pick.healsTold! : now;
    if (Number.isSafeInteger(n) && n > 0) pick.says = [...(pick.says ?? []), { n, at }];
    else log("a line of the day's quiet heals kept by an earlier version couldn't be read: dropped");
    delete pick.sayOwed;
  }
  return pick;
}
// Written whole to stuck.json, numbered above both files (readStuck); throws when it can't be.
function writeStuck(p: Paths, st: Stuck, io: Io): void {
  const kept = Math.max(keptOf(json<KeptStuck>(p.stuck)), keptOf(json<KeptStuck>(p.stuckTold))) + 1;
  io.write(p.stuck, JSON.stringify({ ...st, kept }));
}
// Kept in stuck.json; when that can't be written, in the fallback (round 2, 8), so a told stop stays told.
// A fallback left behind by a removal that failed is outnumbered by this write, so it hides nothing.
// false when neither could be written.
function keepStuck(p: Paths, st: Stuck, io: Io): boolean {
  try { writeStuck(p, st, io); drop(p.stuckTold, io); return true; }
  catch (e) { if (e instanceof FolderTampered) throw e; log(`couldn't keep the stop's state in stuck.json: ${String(e).slice(0, 80)}`); }
  try {
    const kept = Math.max(keptOf(json<KeptStuck>(p.stuck)), keptOf(json<KeptStuck>(p.stuckTold))) + 1;
    io.write(p.stuckTold, JSON.stringify({ ...st, kept }));
    return true;
  } catch (e) { if (e instanceof FolderTampered) throw e; log(`couldn't keep the stop's state at all: ${String(e).slice(0, 80)}`); }
  return false;
}
// The fresh lock (0.25.3, follow-up 1): one holder at a time of the step between reading the fresh
// start's steps and acting on them, a pass's quiet clear or fresh-take's last checks and publish. A kernel
// lock (round 2, D): flock(2) on the lock file, through bun:ffi, on a descriptor this process opened, let go
// when it closes it or ends however it ends, so a holder that dies holds nothing and no stale lock is ever
// taken over. The file is never removed, so no holder can delete another's lock. undefined when it couldn't
// be had within FRESH_LOCK_WAIT_MS, or flock isn't there: the caller does nothing now.
// Round 3, 3: flock is found first in the C library this very process has loaded (read from its own memory
// map, /proc/self/maps, so whatever libc Bun was linked with on the image), then in a list of the usual names.
// Any non-zero answer counts as held and is tried again until the deadline (errno isn't read at all). When it
// can't be loaded at all, the pass logs it and raises one alarm (fresh-lock), once a process; and the image
// build runs lock-selftest, so an image where it can't take and let go of the lock isn't built.
export const FRESH_LOCK_WAIT_MS = 3000;
const LIBCS = ["libc.so.6", "libc.musl-aarch64.so.1", "libc.musl-x86_64.so.1", "ld-musl-aarch64.so.1", "ld-musl-x86_64.so.1", "libc.so"];
const LOCK_EX = 2, LOCK_NB = 4;
// The C libraries mapped into this process, by path: what its own symbols resolve against.
export function ownLibcs(maps = "/proc/self/maps"): string[] {
  let t = "";
  try { t = readFileSync(maps, "utf8"); } catch { return []; }
  const out: string[] = [];
  for (const l of t.split("\n")) {
    const path = l.slice(l.indexOf("/"));
    if (l.includes("/") && /\/(libc[.-][^/]*\.so[^/]*|libc\.so[^/]*|ld-musl-[^/]*\.so[^/]*)$/.test(path) && !out.includes(path)) out.push(path);
  }
  return out;
}
let flockLib: ((fd: number, op: number) => number) | null = null;
// flock, loaded once a process: from the process's own libc first, then the names; null when none has it.
export function flockLoad(names: string[] = [...ownLibcs(), ...LIBCS]): ((fd: number, op: number) => number) | null {
  if (flockLib) return flockLib;
  for (const n of names)
    try {
      flockLib = dlopen(n, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols.flock as never;
      return flockLib;
    } catch { /* the next */ }
  return null;
}
// The lock taken now, without waiting: its descriptor, or null while it can't be had now (any non-zero
// answer; throws when flock can't be loaded at all). Exported for tests, which hold it as another process would.
export function freshLockTry(p: Paths): number | null {
  const lock = flockLoad();
  if (!lock) throw new Error("no flock in this image's C library");
  guard(p.freshLock);
  const fd = openSync(p.freshLock, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
  try { if (!fstatSync(fd).isFile()) throw new Error("the fresh lock isn't a plain file"); }
  catch (e) { closeSync(fd); throw e; }
  if (lock(fd, LOCK_EX | LOCK_NB) === 0) return fd;
  closeSync(fd);
  return null;
}
// flock that can't be loaded: logged, and the alarm raised once a process (notice.sh keeps it raised).
let flockTold = false;
export function flockCheck(notice: PassDeps["notice"], load: () => unknown = () => flockLoad()): boolean {
  if (load()) return true;
  log("flock can't be loaded from this image's C library: the fresh lock can't be taken, so no quiet fresh start or quiet clear");
  if (!flockTold && notice("tell", "fresh-lock", "flock couldn't be loaded from the image's C library") <= 1) flockTold = true;
  return false;
}
// The image build's check (round 3, 3): the lock taken, seen held by a second try, let go, and taken again.
export function lockSelftest(p: Paths): string | null {
  const a = freshLockTry(p);
  if (a === null) return "the fresh lock couldn't be taken";
  const b = freshLockTry(p);
  if (b !== null) { closeSync(b); closeSync(a); return "a second holder took the fresh lock while it was held"; }
  closeSync(a);
  const c = freshLockTry(p);
  if (c === null) return "the fresh lock wasn't let go";
  closeSync(c);
  return null;
}
export function withFreshLock<T>(p: Paths, fn: () => T): T | undefined {
  const until = Date.now() + FRESH_LOCK_WAIT_MS;
  guard(p.freshLock);
  mkdirSync(dirname(p.freshLock), { recursive: true, mode: 0o700 });
  let fd: number | null;
  for (;;) {
    try { fd = freshLockTry(p); }
    catch (e) { if (e instanceof FolderTampered) throw e; log(`the fresh lock couldn't be taken: ${String(e).slice(0, 80)}`); return undefined; }
    if (fd !== null) break;
    if (Date.now() > until) return undefined;
    Bun.sleepSync(25);
  }
  try { return fn(); } finally { closeSync(fd); }
}
// The day's quiet heals, owed to him (0.25.3, follow-up 3; core healsLine): a line whose day has passed is
// dropped. Never taken out of the state before it is sent (round 2, B): each line carries a stable delivery
// id, and is kept marked in flight (with the time) before its send, and taken out only once notice.sh reports
// it delivered (exit 0, and nothing else). A line found still in flight on a later pass (a send whose outcome
// was never kept) goes out once through the grouped alarm, with any line past SAY_TRIES failed sends: a
// repeat is possible, a loss is not. Otherwise the oldest is said; a send that fails puts it back, its failed
// send counted, and a write that fails then leaves it in flight for the alarm. The grouped alarm (notice.sh
// heals-unsaid, his bot and his phone) is a batch (round 3, 1): a fresh ref of its own, kept on each of its
// lines with them before its first send, so a new raise is always delivered, never taken as the one before.
// It is told again with that very ref and its lines on every pass until notice.sh answers 0 (at least one of
// his bot and Home Assistant took it, now or on an earlier try: an already-delivered ref answers 0 and sends
// nothing); any other answer (5: kept, not yet through) keeps every line in flight. Lines owed meanwhile wait
// behind the batch.
function sayHeals(d: PassDeps, io: Io): void {
  const { p, now, tz } = d;
  const owed: Said[] = readStuck(p, now).says ?? [];
  if (!owed.length) return;
  const withId = owed.map((e) => (e.id ? e : { ...e, id: sayId(e) }));
  // The queue written back: each line in `q`, the rest of the state read again; false when nothing could.
  const save = (q: Said[]): boolean => { const n: Stuck = { ...readStuck(p, now) }; if (q.length) n.says = q; else delete n.says; return keepStuck(p, n, io); };
  const live = withId.filter((e) => healsLine(e, now, tz) !== null);
  if (live.length < owed.length) log(`${owed.length - live.length} count of the day's quiet heals wasn't said before its day passed: dropped`);
  // A line is replaced by its update (matched by id) in the queue as it is now, others left as they are.
  const merge = (q: Said[], put: Said[], gone: Set<string> = new Set()): Said[] =>
    q.filter((e) => !gone.has(e.id ?? sayId(e))).map((e) => put.find((x) => x.id === (e.id ?? sayId(e))) ?? e);
  const queue = () => (readStuck(p, now).says ?? []).map((e) => (e.id ? e : { ...e, id: sayId(e) })).filter((e) => healsLine(e, now, tz) !== null);
  if (!live.length) { save([]); return; }
  // The batch told: its lines leave the queue only on notice.sh's 0.
  const tellBatch = (ref: string, lines: Said[]): void => {
    const cause = lines.map((e) => `${e.n} times in the 24 hours up to ${healsWhen(e.at, now, tz)}`).join("; ");
    const code = d.notice("tell", "heals-unsaid", cause, ref);
    if (code !== 0) { log(`the alarm for the day's quiet heals isn't through yet (notice.sh ${code}): kept, and told again with the same ref at the next pass`); return; }
    if (save(merge(queue(), [], new Set(lines.map((e) => e.id!))))) log(`the day's quiet heals didn't reach his bot after ${SAY_TRIES} tries, or a send's outcome was lost: told once as an alarm`);
    else log("the alarm for the day's quiet heals was delivered, but couldn't be marked so: its ref is told again, and notice.sh sends nothing more");
  };
  // A batch owed from an earlier pass: the very same ref and lines again.
  const owedRef = live.find((e) => e.batch !== undefined)?.batch;
  if (owedRef !== undefined) { tellBatch(owedRef, live.filter((e) => e.batch === owedRef)); return; }
  // Any line in flight or past its tries: every line still owed goes in one new batch, kept before its send.
  if (live.some((e) => e.flight !== undefined || (e.tries ?? 0) >= SAY_TRIES)) {
    const ref = randomBytes(8).toString("hex");
    const batch = live.map((e) => ({ ...e, flight: now, batch: ref }));
    if (!save(merge(live, batch))) { log("the day's quiet heals couldn't be kept as a batch, so no alarm this pass"); return; }
    tellBatch(ref, batch);
    return;
  }
  const first: Said = { ...live[0], flight: now };
  if (!save(merge(live, [first]))) { log("the day's quiet heals couldn't be marked in flight before saying it: tried again at the next pass"); return; }
  if (d.notice("say", healsLine(first, now, tz)!, "quiet") === 0) {   // (0.27.2) a self-healing count: quiet
    if (save(merge(queue(), [], new Set([first.id!])))) log("the day's quiet heals were said to him");
    else log("the day's quiet heals were said to him, but couldn't be marked delivered: the alarm may say them once more");
    return;
  }
  const back: Said = { ...first, tries: (first.tries ?? 0) + 1 };
  delete back.flight;
  if (save(merge(queue(), [back]))) log("the day's quiet heals weren't delivered to his bot: tried again at the next pass");
  else log("the day's quiet heals weren't delivered to his bot, and couldn't be put back: kept in flight, for the alarm at the next pass");
}
// The steps of the fresh start the stop asked for, as root saw them (round 2): taken (the run script's
// taken marker), ended (fresh-done: the run the mark named was ended), and started (a replacement run, any
// run but the one the mark named, recorded as started since the ask; a container start included). Each
// names this stop's run and pass, at or after the ask.
export function freshSeen(p: Paths, st: Stuck, run: Run | null): { taken?: number; ended?: number; started?: number } {
  if (st.fresh === undefined || !st.freshRun || !st.freshPass) return {};
  const step = (f: string) => {
    const [r, pass, at] = (text(f) ?? "").trim().split(/\s+/);
    const t = Number(at);
    return r === st.freshRun && pass === st.freshPass && Number.isFinite(t) && t >= st.fresh! ? t : undefined;
  };
  return { taken: step(p.freshTaken), ended: step(p.freshDone), started: run && run.id !== st.freshRun && run.at >= st.fresh ? run.at : undefined };
}
// The run script's loop, right before it would end his run for a fresh mark: "end <pass>" only for a
// mark that names the run it holds (mem) and the run on file, still running, the App's own way (mode
// own), at most FRESH_WAIT_S old, still asked for by the stop's quiet state, with no answer to the
// liveness check and no change in his transcript since the mark, and (round 2, 1) his screen read again
// now and showing nothing that excuses him (stopExcused: an unsent draft, a dialog, a turn at work). The
// taken marker is written before it answers end (round 2, 6). Any other mark is removed, and the reason
// comes back (nothing ended).
// between: tests only, a step that lands after the screen is read and before the lock. faults: tests only
// (round 2, H).
export interface TakeIO { view: () => { capture: string; prompt: string } | null; transcript: () => { sig: string; tail: string } | null; between?: () => void; faults?: Faults }
export function freshTake(p: Paths, now: number, mem: string, mode: string,
  io: TakeIO = { view: () => viewNow(p), transcript: () => transcriptTail(p.transcripts) }): string {
  return takeOnce(p, now, mem, mode, io, ioOf(io.faults));
}
function takeOnce(p: Paths, now: number, mem: string, mode: string, io: TakeIO, fs: Io): string {
  const began = Date.now();
  // The time now, as the caller gave it plus what has passed since (the lock may be waited for).
  const clock = () => now + Math.floor((Date.now() - began) / 1000);
  const raw = text(p.fresh);
  if (raw === null) return exists(p.fresh) ? (drop(p.fresh, fs), "set aside: not a plain file") : "none";
  const [run, pass, at, sig] = raw.trim().split(/\s+/);
  const t = Number(at);
  const aside = (why: string) => { drop(p.fresh, fs); return `set aside: ${why}`; };
  if (mode !== "own") return aside("not the App's own way");
  if (!RUN_ID.test(run ?? "") || !RUN_ID.test(pass ?? "") || !Number.isFinite(t) || !sig) return aside("unreadable");
  const r = readRun(p);
  if (mem === "" || run !== mem || !r || r.id !== mem || r.ended !== undefined || exists(p.asked)) return aside("another run");
  const stale = (n: number) => n - t > FRESH_WAIT_S || t - n > 60;
  if (stale(now)) return aside("stale");
  const st = readStuck(p);
  if (st.raised !== "frozen" || st.told !== false || st.freshRun !== run || st.freshPass !== pass) return aside("no quiet stop asks for it");
  const h = json<Hourly>(p.hourly) ?? {};
  if (Math.max(num(p.answered) ?? 0, h.answered ?? 0) >= t) return aside("he answered since");
  // His transcript and his screen, live: anything moving or waiting on him declines the take.
  const live = (n: number): string | null => {
    const tx = io.transcript();
    if (txSig(tx) !== sig) return "his transcript moved since";
    const v = io.view();
    if (v === null) return "his screen couldn't be read";
    const ps = v.prompt.trim().split("\n")[0];
    if (ps === "draft") return "an unsent draft on his screen";
    if (ps === "dialog") return "a dialog on his screen";
    if (stopExcused(screenOf(v.capture, v.prompt), v.prompt, tx !== null && toolLive(tx.tail, n))) return "a turn at work on his screen";
    return null;
  };
  const why = live(now);
  if (why) return aside(why);
  io.between?.();
  // Published under the fresh lock (0.25.3, follow-up 1), everything read again first (round 2, A): the
  // request, its age (the lock may have been waited for), his answer, the growth the pass saw, and his live
  // screen and transcript, so a draft or a turn that started meanwhile, or a pass's quiet clear, declines it.
  const out = withFreshLock(p, (): string => {
    if (text(p.fresh) !== raw) return "declined: the mark changed meanwhile";
    const n = clock();
    if (stale(n)) return aside("stale by the time the lock was had");
    const now2 = readStuck(p);
    if (now2.raised !== "frozen" || now2.told !== false || now2.freshRun !== run || now2.freshPass !== pass || now2.fresh !== t) return aside("no quiet stop asks for it now");
    const h2 = json<Hourly>(p.hourly) ?? {};
    if (Math.max(num(p.answered) ?? 0, h2.answered ?? 0) >= t) return aside("he answered since");
    if ((h2.grew ?? 0) > t) return aside("his transcript moved since");
    const why2 = live(n);
    if (why2) return aside(why2);
    try { fs.write(p.freshTaken, `${run} ${pass} ${n}\n`); }
    catch (e) { if (e instanceof FolderTampered) throw e; return aside("the taken marker couldn't be written"); }
    drop(p.fresh, fs);
    return `end ${pass}`;
  });
  return out ?? "wait: the fresh lock is held";
}
// The run script ended his run for the mark: that the old run ended, naming it and the pass that asked.
// The fresh start is confirmed only by the replacement run's own record (freshSeen).
export function freshDone(p: Paths, now: number, mem: string, pass: string): boolean {
  if (!RUN_ID.test(mem) || !RUN_ID.test(pass)) return false;
  writeWhole(p.freshDone, `${mem} ${pass} ${now}\n`);
  return true;
}

// -- his session's runs, as root saw them ----------------------------------------------------------
interface Run { id: string; at: number; ended?: number }
const RUN_ID = /^[0-9a-f]{16}$/;
const readRun = (p: Paths): Run | null => {
  const r = json<Run>(p.session);
  return r && typeof r.id === "string" && RUN_ID.test(r.id) && Number.isFinite(r.at) ? r : null;
};
// The run script is about to stop his session: the mark names that very run, the one the run script
// holds in memory (mem), which must also be the run on file. Root's alone; his own user can't write
// it, so no exit of his can pass for one the App asked for.
export function markAsked(p: Paths, mem: string): boolean {
  const r = readRun(p);
  if (!r || r.ended || r.id !== mem) return false;
  writeWhole(p.asked, `${r.id}\n`);
  return true;
}
// The Supervisor is stopping the App (SIGTERM to s6, reaching the run script's TERM trap): the run
// marked asked before his session ends, when the run script still holds its id; the trap's nonce left
// in /run (its start id); and a pending mark in /data naming the run script's start, with the time.
// Seventh round, two phases: the trap writes only that pending mark. The finish script promotes it to
// asked, and only on 256 with signal 15 and a nonce equal to the last start record's id. The next
// container start counts only a promoted mark: a pending one means the stop never finished (the
// container killed, the power lost, the finish script never ran), so that start counts as a plain
// boot and the mark is cleared.
interface StopMark { at: number; id: string; state: "pending" | "asked" }
// Milliseconds since t0 (the shell's $EPOCHREALTIME, "<seconds>.<micro>"), or null when unreadable.
export function since(t0: string | undefined, nowMs = Date.now()): number | null {
  if (!/^\d{9,11}([.,]\d{1,9})?$/.test(t0 ?? "")) return null;
  const ms = Math.round(nowMs - Number(t0!.replace(",", ".")) * 1000);
  return ms >= 0 && ms < 600_000 ? ms : null;
}
function stopTime(p: Paths, now: number, what: string, ms: number | null): void {
  try { addLine(p.stopTimes, `${now} ${what} ${ms === null ? "unmeasured" : `${ms}ms`}`, now); }
  catch (e) { if (e instanceof FolderTampered) throw e; }
}
export function stopAsked(p: Paths, now: number, mem: string, start: string, t0?: string): boolean {
  if (START_ID.test(start)) {
    writeWhole(p.term, `${start}\n`);
    writeWhole(p.stopAsked, `${JSON.stringify({ at: now, id: start, state: "pending" } satisfies StopMark)}\n`);
  } else log("a stop with no start id: not kept as asked");
  const marked = mem !== "" && markAsked(p, mem);
  stopTime(p, now, "trap", since(t0));
  return marked;
}
// s6's finish script, with the exit code and signal s6 passes. Only 256 with signal 15 is a real stop
// (seventh round: a plain exit 15 no longer counts). Only then, with the trap's nonce the last start
// record's id and the trap's pending mark naming it, is the mark promoted to asked. Any other end (a
// SIGKILL from the OOM killer, a SIGSEGV, a SIGABRT, an exit of its own) is never asked: the mark and
// the nonce are cleared.
export function stopFinish(p: Paths, now: number, code: number, sig: number, t0?: string): boolean {
  const real = code === 256 && sig === 15;
  const nonce = (text(p.term) ?? "").trim();
  const last = json<{ id?: unknown }>(p.start);
  const mark = json<{ id?: unknown; state?: unknown }>(p.stopAsked);
  let kept = false;
  if (real && START_ID.test(nonce) && last && last.id === nonce && mark && mark.id === nonce && mark.state === "pending") {
    writeWhole(p.stopAsked, `${JSON.stringify({ at: now, id: nonce, state: "asked" } satisfies StopMark)}\n`);
    kept = true;
  } else {
    if (!real) log(`the run script ended by ${code === 256 ? `signal ${sig}` : `exit ${code}`}: not a stop that was asked`);
    else log("a stop with no pending mark and nonce from this start's TERM trap: not kept as asked");
    rm(p.stopAsked); rm(p.term);
  }
  stopTime(p, now, kept ? "finish promoted" : "finish not-asked", since(t0));
  return kept;
}
// The stop mark, taken: whether it counts for a container start now, after the start whose record is
// last (its id). Only a promoted mark counts: a pending one (the stop never finished), a mark from
// another start, an old-format, stale or garbled one never does.
export function takeStopMark(p: Paths, now: number, last: string | null): boolean {
  const m = json<{ at?: unknown; id?: unknown; state?: unknown }>(p.stopAsked);
  rm(p.stopAsked);
  if (!m || typeof m.at !== "number" || !Number.isFinite(m.at) || typeof m.id !== "string" || !START_ID.test(m.id)) return false;
  if (m.state === "pending") { log("a pending stop mark: the stop never finished (a kill or a power cut), so this start counts"); return false; }
  if (m.state !== "asked") return false;
  if (last === null || m.id !== last) { log("a stop mark from another start of the run script: not counted as asked"); return false; }
  const age = now - m.at;
  if (age < -60 || age > STOP_MARK_S) { log("a stop mark older than 5 minutes: not counted as asked"); return false; }
  return true;
}
// The run script saw his session gone: the first time it saw so is when the run ended. A run script
// that holds an id marks only that run.
export function markGone(p: Paths, now: number, mem = ""): void {
  const r = readRun(p);
  if (r && !r.ended && (mem === "" || mem === r.id)) writeWhole(p.session, JSON.stringify({ ...r, ended: now }));
}
// How the run before this start ended, from root's own marks: no run in this container (boot); the
// run script's stop request for that run (asked: the mark, the run on file and the id the run script
// holds in memory all the same run); how long it ran to when root saw it end; or, when root never saw
// it end (s6 restarted the run script meanwhile), the gap from its start to this one. The exit code is
// session.sh's, his to write, so it alone never makes a start "asked" and never counts a late end as
// an early exit.
export function classify(p: Paths, now: number, code: number | null, mem: string): string {
  const r = readRun(p);
  if (!r) return "boot";
  const asked = mem !== "" && mem === r.id && (text(p.asked) ?? "").trim() === r.id;
  const seen = r.ended !== undefined;
  const ran = (r.ended ?? now) - r.at;
  return endKind({ first: false, asked, code, ran: ran >= 0 ? ran : null, seen });
}
// One start of his session: the run before it classed and kept, this run's mark written, and the
// alarms raised or taken down. Alarm only.
export function sessionStart(p: Paths, now: number, code: number | null, notice: PassDeps["notice"], mem = ""): { kind: string; id: string } {
  const kind = classify(p, now, code, mem);
  recordStart(p, now, kind, notice);
  const id = randomBytes(8).toString("hex");
  writeWhole(p.session, JSON.stringify({ id, at: now }));
  rm(p.asked);
  return { kind, id };
}
// A line added to a file of root's, the whole file rewritten (never appended in place).
function addLine(path: string, line: string, now: number): string {
  const body = pruneStarts(`${text(path) ?? ""}${line}\n`, now);
  writeWhole(path, body);
  return body;
}
export function recordStart(p: Paths, now: number, end: string, notice: PassDeps["notice"]): number {
  const kind = END_KINDS.test(end) ? end : "unknown";
  addLine(p.starts, `${now} ${kind}`, now);
  return checkStarts(p, now, notice);
}
const flagOf = (p: Paths, k: string) => `${p.alarmed}-${k}`;
// When a standing alarm was told, as its flag keeps it.
const raisedAt = (flag: string) => Number((text(flag) ?? "").trim()) || 0;

// -- one message per moment (Cain 0.27.2) -----------------------------------------------------------------
// The restart alarms one probe call raises (one container start, one start of his session, or one pass's
// start count) go to notice.sh together ("tells"), so his bot sends them as one message, each alarm's own
// text in it, plainly joined, instead of one message each (one install's start once sent four messages at once).
// Nothing else changes: the same counts, windows and limits decide which alarm is raised, each keeps its own
// group, cause and Home Assistant push, and each flag is written only for an alarm notice.sh says it took
// (its "took <alarm>" line), as with one tell each. A raise held in a moment counts as raised for the
// rest of that moment (so a second look in the same pass doesn't raise it twice, the update line goes in once,
// and it isn't taken down under it), and its flag is written at the moment's flush. Without a moment (the
// tests' plain notice), each alarm is told alone, as before.
type Notice = PassDeps["notice"];
// notice.sh tells, and the alarms it says it took ("took <alarm>" lines).
export type Tells = (pairs: string[]) => { rc: number; took: string[] };
interface Held { kind: string; cause: string; flag: string; at: number }
const HELD = new WeakMap<Notice, Held[]>();
export type Moment = Notice & { flush: () => number };
// Without a tells of its own (the tests' plain notice), every alarm counts as taken when the exit says so.
export function moment(notice: Notice, tells?: Tells): Moment {
  const held: Held[] = [];
  const fn = ((...a: string[]) => notice(...a)) as Moment;
  HELD.set(fn, held);
  const send: Tells = tells ?? ((pairs) => {
    const rc = notice("tells", ...pairs);
    return { rc, took: rc <= 1 ? pairs.filter((_, i) => i % 2 === 0) : [] };
  });
  fn.flush = () => {
    if (!held.length) return 0;
    const r = send(held.flatMap((h) => [h.kind, h.cause]));
    // Each flag only for an alarm notice.sh took: one it didn't is raised again next pass.
    for (const h of held) if (r.took.includes(h.kind)) writeWhole(h.flag, `${h.at}\n`);
    held.length = 0;
    return r.rc;
  };
  return fn;
}
// A flag that stands, or one held in this moment.
const flagged = (notice: Notice, flag: string) => exists(flag) || (HELD.get(notice)?.some((h) => h.flag === flag) ?? false);
// Raise one alarm and keep its flag: told now (alone), or held for its moment's one message. One already held
// in this moment under the same flag isn't held again (one update line in a message).
function raise(notice: Notice, kind: string, cause: string, flag: string, now: number): boolean {
  const held = HELD.get(notice);
  if (held) { if (!held.some((h) => h.flag === flag)) held.push({ kind, cause, flag, at: now }); return true; }
  if (notice("tell", kind, cause) <= 1) { writeWhole(flag, `${now}\n`); return true; }
  return false;
}

// The line that names the update: within a day of a version change, once for each new loop (it comes
// down once neither loop stands, so the next loop says it again).
function sayUpdate(p: Paths, now: number, kind: "update-exits" | "update-unseen" | "update-boots" | "update-asked" | "update-starts", notice: PassDeps["notice"]): void {
  const i = json<Install>(p.install);
  if (!inWindow(i, now)) return;
  raise(notice, kind, updateCause(i!, now), flagOf(p, "update"), now);
}
function updateDown(p: Paths, notice: PassDeps["notice"]): void {
  const f = (k: string) => flagged(notice, flagOf(p, k));
  if (!exists(flagOf(p, "update")) || f("starts") || f("boots") || f("unseen") || f("asked") || f("all")) return;
  if (notice("clear", "update") <= 1) rm(flagOf(p, "update"));
}
// Repeated early exits (more than 3 in 30 minutes): "Cain's session keeps exiting early", and within
// a day of an install the line that names it; down once the count is back under. Repeated late error
// exits (more than 4 in 60 minutes): "Cain's session keeps ending on its own", down once back under.
// Restarts whose end root never saw (more than 3 in 30 minutes, 6 in 60, or 8 in 24 hours): "Cain's session
// keeps restarting", a cadence, not a confirmed exit, kept apart from both; within a day of an install
// it names the update too (an early crash before exit handlers run looks unseen).
// Each carries the count and window, the last exit code root kept and the last line of his session's
// log. None of this reads the owner's Stop: his session runs through it.
export function checkStarts(p: Paths, now: number, notice: PassDeps["notice"]): number {
  const all = text(p.starts) ?? "";
  const starts = parseStarts(all);
  const n = startsIn(starts, now);
  const code = lastCode(all);
  let line: string | null | undefined;
  const logged = () => (line === undefined ? (line = sessionLogLine(p)) : line);
  const flag = flagOf(p, "starts");
  if (tooManyStarts(starts, now)) {
    if (!flagged(notice, flag) && raise(notice, "restarts", exitCause(`${n} in 30 minutes`, code, logged()), flag, now)) {
      sayUpdate(p, now, "update-exits", notice);
    }
  } else if (exists(flag)) {
    if (notice("clear", "restarts") <= 1) rm(flag);
  }
  const self = parseSelf(all);
  const sflag = flagOf(p, "self");
  if (tooManySelf(self, now)) {
    if (!flagged(notice, sflag)) raise(notice, "self-loop", exitCause(`${startsIn(self, now, 0, SELF_WINDOW_S)} in 60 minutes`, code, logged()), sflag, now);
  } else if (exists(sflag)) {
    if (notice("clear", "self") <= 1) rm(sflag);
  }
  const unseen = parseUnseen(all);
  const uflag = flagOf(p, "unseen");
  if (tooManyUnseen(unseen, now)) {
    if (!flagged(notice, uflag) && raise(notice, "unseen-loop", exitCause(unseenCount(unseen, now), null, logged()), uflag, now)) {
      sayUpdate(p, now, "update-unseen", notice);
    }
  } else if (exists(uflag)) {
    if (notice("clear", "unseen") <= 1) rm(uflag);
  }
  checkAll(p, now, notice);
  updateDown(p, notice);
  return n;
}
// Every start together, whatever its kind (eighth round): container starts (boot, asked, update) and his
// session's restarts after an early exit, an unseen end or a late error exit, in one window. More than 8
// in 60 minutes, or more than 12 in 24 hours: "Cain's App keeps starting", with the counts by kind, and
// within a day of an install the update line; down once both are back under. An install's own start isn't
// counted, and the hour's count starts afresh there (core.ts countFrom); an alarm standing then stays up until
// an hour has passed since the last counted start.
export function checkAll(p: Paths, now: number, notice: PassDeps["notice"]): void {
  const i = json<Install>(p.install);
  const boots = text(p.boots) ?? "", starts = text(p.starts) ?? "";
  const from = countFrom(boots, i, now);
  const since = (at: number) => allStarts(countedSince(boots, at), countedSince(starts, at));
  const all = since(from.day), hour = since(from.hour);
  const flag = flagOf(p, "all");
  if (tooManyAll(all, now, hour)) {
    if (!flagged(notice, flag) && raise(notice, "start-loop", allCount(all, now, hour), flag, now)) {
      sayUpdate(p, now, "update-starts", notice);
    }
  } else if (exists(flag) && !keptThroughInstall(raisedAt(flag), i, all.map((s) => s.at), now)) {
    if (notice("clear", "all") <= 1) rm(flag);
  }
}
// The run script started (start: its own id for this start). The first start in a container (a mark in
// /run, which a new container starts without) is kept as "boot", "asked" (the Supervisor asked the App
// to stop before it: the mark in /data, naming the last start record's id, taken here) or "update" (one
// of the first two within 10 minutes of a version change). More than 3 counted starts in 30 minutes:
// "Cain's App container keeps starting", and within a day of an install the line that names it.
// Every start, an s6-only restart of the run script included, then clears any stop mark and the trap's
// nonce, and keeps its id as the last start record, so a stale mark can never absorb a later crash.
export function recordBoot(p: Paths, now: number, notice: PassDeps["notice"], start = ""): string | null {
  const prev = json<{ id?: unknown }>(p.start);
  const last = prev && typeof prev.id === "string" && START_ID.test(prev.id) ? prev.id : null;
  let kind: string | null = null;
  if (!exists(p.booted)) {
    writeWhole(p.booted, `${now}\n`);
    const self = takeSelfMark(p, now, last);
    const install = json<Install>(p.install);
    kind = self ? "asked" : bootKind({ now, stopAsked: takeStopMark(p, now, last), install, bootsText: text(p.boots) ?? "" });
    // The start an install made, known by its id: marked, so the counts leave it out.
    const made = install?.previous && START_ID.test(start) && install.start === start ? " install" : "";
    if (self) rm(p.stopAsked);
    // A restart the App asked for itself counts as an asked one, its requester and cause named.
    addLine(p.boots, (self ? `${now} asked self:${self}` : `${now} ${kind}`) + made, now);
    checkBoots(p, now, notice);
  } else if (exists(p.stopAsked)) log("a stop mark left by a restart of the run script alone: cleared");
  rm(p.stopAsked); rm(p.term);
  if (START_ID.test(start)) writeWhole(p.start, JSON.stringify({ id: start, at: now }));
  else rm(p.start);
  return kind;
}
export function checkBoots(p: Paths, now: number, notice: PassDeps["notice"]): number {
  const boots = parseBoots(text(p.boots) ?? "");
  const n = startsIn(boots, now);
  const flag = flagOf(p, "boots");
  if (tooManyBoots(boots, now)) {
    if (!flagged(notice, flag) && raise(notice, "boots", exitCause(`${n} in 30 minutes`, lastCode(text(p.starts) ?? ""), sessionLogLine(p)), flag, now)) {
      sayUpdate(p, now, "update-boots", notice);
    }
  } else if (exists(flag)) {
    if (notice("clear", "boots") <= 1) rm(flag);
  }
  // Asked starts in their own windows (seventh round; the day window eighth): more than 6 in 60 minutes or
  // more than 12 in 24 hours is "Cain's App keeps being restarted", each stop requested; within a day of an
  // install the update line too. An install is a requested stop too: left out, as in checkAll.
  const all = text(p.boots) ?? "", i = json<Install>(p.install), from = countFrom(all, i, now);
  const counted = countedSince(all, from.day);
  const asked = parseAsked(counted), askedHour = parseAsked(countedSince(all, from.hour));
  const aflag = flagOf(p, "asked");
  if (tooManyAsked(asked, now, askedHour)) {
    // The App's own restarts among them are named with their cause (Cain 0.15.0).
    const own = counted.split("\n").map((l) => l.trim().split(/\s+/))
      .filter((f) => f[1] === "asked" && (f[2] ?? "").startsWith("self:") && now - Number(f[0]) < 24 * 3600).map((f) => f[2].slice(5));
    const ownWords = own.length ? `, ${own.length} of them the App's own restarts (for ${[...new Set(own)].map((k) => selfWords(k)).join(", ")})` : "";
    if (!flagged(notice, aflag) && raise(notice, "asked-loop", `${askedCount(asked, now, askedHour)}${ownWords}`, aflag, now)) {
      sayUpdate(p, now, "update-asked", notice);
    }
  } else if (exists(aflag) && !keptThroughInstall(raisedAt(aflag), i, asked, now)) {
    if (notice("clear", "asked") <= 1) rm(aflag);
  }
  // The installs themselves: more than 8 in 60 minutes or more than 16 in 24 hours is "Cain's App keeps being reinstalled".
  const installs = parseInstalls(all);
  const iflag = flagOf(p, "installs");
  if (tooManyInstalls(installs, now)) {
    if (!flagged(notice, iflag)) raise(notice, "install-loop", installsCount(installs, now), iflag, now);
  } else if (exists(iflag)) {
    if (notice("clear", "installs") <= 1) rm(iflag);
  }
  checkAll(p, now, notice);
  updateDown(p, notice);
  return n;
}

// The mark of a restart the App asked for itself (selfRestart below): taken once, at the next container
// start, and counted only when it names the last start record and is under 15 minutes old. Its kind, or null.
export function takeSelfMark(p: Paths, now: number, last: string | null): string | null {
  if (!exists(p.selfAsked)) return null;
  const m = json<{ at?: unknown; id?: unknown; kind?: unknown }>(p.selfAsked);
  rm(p.selfAsked);
  if (!m || typeof m.at !== "number" || typeof m.kind !== "string" || !SELF_KINDS.test(m.kind) || typeof m.id !== "string") return null;
  if (last === null || m.id !== last) { log("a self-restart mark from another start of the run script: not counted as asked"); return null; }
  if (now - m.at < -60 || now - m.at > SELF_MARK_S) { log("a self-restart mark older than 15 minutes: not counted as asked"); return null; }
  return m.kind;
}
// The run script found his channel down past its bound: whether the App restarts itself now (it prints
// the decision on its last line: restart, wait, off or unknown). On restart the row and the mark are kept
// before the run script exits; every alarm due goes out first, through notice.sh.
export function selfRestart(p: Paths, now: number, kind: string, sw: Switch, start: string, cause: string, notice: PassDeps["notice"]): string {
  if (!SELF_KINDS.test(kind)) return "unknown";
  const st = json<SelfState>(p.self);
  const state: SelfState = { refusals: Number.isSafeInteger(st?.refusals) ? st!.refusals : 0, offTold: st?.offTold === true };
  const rows = parseSelfRows(text(p.selfRows) ?? "");
  const words = cause.replace(/[\r\n]+/g, " ").slice(0, 200);
  const d = selfDecide(rows, state, sw, kind, words, now);
  for (const a of d.alarms) {
    if ("clear" in a) notice("clear", a.clear);
    else notice("tell", a.kind, a.cause);
  }
  if (d.decision !== "wait") writeWhole(p.self, JSON.stringify(d.state));
  if (d.row) {
    const keep = [...rows.filter((r) => now - r.at < 7 * 86400), d.row].slice(-200);
    writeWhole(p.selfRows, keep.map((r) => JSON.stringify(r)).join("\n") + "\n");
    if (START_ID.test(start)) writeWhole(p.selfAsked, JSON.stringify({ id: start, at: now, kind }));
    notice("tell", "self-restart", words);
    log(`the App restarts itself: ${words}`);
  }
  return d.decision;
}
// The record moves only on a real change of version. start: the id of the start that made it, for recordBoot. since:
// an older record has none, and installs weren't marked then, so the day's count begins at that record's install; 0,
// every start counts, with no version known before.
export function recordInstall(p: Paths, version: string, now: number, start = ""): Install | null {
  const prev = json<Install>(p.install);
  const { install: next, fresh } = afterStart(prev, version, now);
  const install = fresh && next ? { ...next, start, since: prev ? prev.since ?? prev.at : 0 } : next;
  if (install && install !== prev) writeWhole(p.install, JSON.stringify(install));
  if (fresh && install) log(`installed: Cain ${install.version} (${install.previous ? `was ${install.previous}` : "no install on record before"}); the next 24 hours are watched`);
  return install;
}

// notice.sh tells, its output passed on to the probe's log but for the "took" lines it reads.
function tellsCall(p: Paths): Tells {
  return (pairs) => {
    const { PROBE_PING_URL: _drop, ...rest } = env;
    const s = Math.min(300, 60 * Math.max(1, Math.floor(pairs.length / 2)));
    const r = Bun.spawnSync(["timeout", "-k", "2", String(s), p.notice, "tells", ...pairs], { stdout: "pipe", stderr: "inherit", env: { ...rest, NOTICE_LOCK_S: "20" } });
    const took: string[] = [];
    for (const l of r.stdout.toString().split("\n")) {
      const m = /^took ([a-z-]+)$/.exec(l);
      if (m) took.push(m[1]); else if (l) console.log(l);
    }
    return { rc: r.exitCode ?? 1, took };
  };
}
// A moment's flush that failed is logged, never thrown past the command's own answer.
function flushed(m: Moment): void {
  try { m.flush(); } catch (e) { log(`this moment's alarms couldn't be sent: ${(e as Error).name}`); }
}
function noticeCall(p: Paths) {
  return (...args: string[]) => {
    const { PROBE_PING_URL: _drop, ...rest } = env;
    // A moment's alarms together ("tells", in pairs) get a minute each, as each would alone, up to five.
    const s = args[0] === "tells" ? Math.min(300, 60 * Math.max(1, Math.floor((args.length - 1) / 2))) : 60;
    const r = Bun.spawnSync(["timeout", "-k", "2", String(s), p.notice, ...args], { stdout: "inherit", stderr: "inherit", env: { ...rest, NOTICE_LOCK_S: "20" } });
    return r.exitCode ?? 1;
  };
}

async function pingOnce(raw: string | undefined): Promise<boolean> {
  const b = heartbeatUrl(raw);
  if (b.kind !== "ok") return false;
  try {
    const r = await fetch(b.url.href, { method: "POST", body: "probe passed", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "content-type": "text/plain" } });
    return r.status >= 200 && r.status < 300;
  } catch { return false; }
}

const LATE_MENDED: { at?: number } = {};
// stopped: as the pass just before found it (heldAt), or the App's own stopped mode.
export function checkLate(p: Paths, now: number, tz: string, mode: string, notice: PassDeps["notice"]): void {
  checkFolder(p.dir);
  lateJobs({ now, tz, dir: p.jobs, stopped: mode === "none" || json<Hourly>(p.hourly)?.heldAt !== undefined,
    file: p.late, write: writeWhole, mended: LATE_MENDED,
    relay: (text) => relay(p.relay, text), say: (line) => notice("say", line), log });
}
// The checks after a pass, each on its own: one that throws is logged, once until it changes or ends, and the next still runs.
const faults = new Map<string, string>();
export function eachCheck(notice: PassDeps["notice"], checks: [string, () => void][], say = log): void {
  for (const [name, run] of checks) {
    try { run(); if (faults.delete(name)) say(`${name} works again`); }
    catch (e) { const why = String(e).slice(0, 120); if (!onTamper(e, notice) && faults.get(name) !== why) { faults.set(name, why); say(`${name} failed: ${why}`); } }
  }
}

if (import.meta.main) {
  const p = paths();
  const url = env.PROBE_PING_URL;
  delete env.PROBE_PING_URL;
  const tz = env.CHECKIN_TZ ?? "America/New_York";
  const now = () => Math.floor(Date.now() / 1000);
  const mode = () => (text(p.mode) ?? "").trim();
  // One capture a pass: the screen and the stop signal read the same one.
  let lastView: { capture: string; prompt: string } | null = null;
  const deps = (): PassDeps => { lastView = viewNow(p); return { p, now: now(), tz, mode: mode(), plugin: () => pluginUp(p.proc), tmux: tmuxUp, screen: () => screenFrom(lastView), view: () => lastView,
    signin: signinNow, signinEnds, usage: () => readWeekUsed(), session: () => watchedTail(p.transcripts, p.sid),
    transcript: () => transcriptTail(p.transcripts), ping: () => pingOnce(url), notice: noticeCall(p) }; };
  const [cmd, arg] = process.argv.slice(2);
  const idArg = (a: string | undefined) => /^[0-9a-f]{16}$/.test(a ?? "") ? a! : "";
  try {
    if (cmd === "loop") {
      const b = heartbeatUrl(url);
      log(`liveness every 5 minutes; its outside heartbeat ${b.kind === "ok" ? "on" : b.kind === "invalid" ? "set but not usable" : "off (probe_heartbeat_url is empty)"}`);
      await Bun.sleep(Number(env.PROBE_FIRST_S ?? 120) * 1000);
      let first = true;
      const look = async (quick: boolean) => { try { await runPass({ ...deps(), quick }); } catch (e) { if (!onTamper(e, noticeCall(p))) log(`a pass failed: ${(e as Error).name}`); } };
      for (;;) {
        try { tamperCleared(p, noticeCall(p), first); } catch { /* told at the next pass */ }
        first = false;
        await look(false);
        eachCheck(noticeCall(p), [
          ["the start count", () => { const m = moment(noticeCall(p), tellsCall(p)); try { checkStarts(p, now(), m); checkBoots(p, now(), m); } finally { m.flush(); } }],
          ["the late jobs check", () => checkLate(p, Date.now(), tz, mode(), noticeCall(p))],
        ]);
        await restOf(p, () => look(true));
      }
    } else if (cmd === "pass") {
      const r = await runPass(deps());
      console.log(r.ok ? "passed" : `${r.status}: ${failedWords(r)}`);
    } else if (cmd === "boot") {
      const m = moment(noticeCall(p), tellsCall(p));
      let k: string | null;
      try { k = recordBoot(p, now(), m, idArg(arg)); } finally { flushed(m); }
      console.log(k ? `this container's start kept as ${k}` : "this container's start was kept already");
    } else if (cmd === "session-asked") {
      console.log(markAsked(p, idArg(arg)) ? "marked: this run's end was asked for" : "no run of his to mark");
    } else if (cmd === "stop-asked") {
      console.log(stopAsked(p, now(), idArg(arg), idArg(process.argv[4]), process.argv[5]) ? "the stop was asked for: pending, and his run marked" : "the stop was asked for: pending");
    } else if (cmd === "stop-finish") {
      const n = (a: string | undefined) => { const v = (a ?? "").replace(/[^0-9]/g, "").slice(0, 4); return v === "" ? -1 : Number(v); };
      console.log(stopFinish(p, now(), n(arg), n(process.argv[4]), process.argv[5]) ? "a real stop: its mark promoted to asked" : "not a stop that was asked: no mark");
    } else if (cmd === "folders") {
      for (const d of [p.run, p.dir]) { console.log(`${d}:`); for (const l of chainVerdicts(d)) console.log(`  ${l}`); }
    } else if (cmd === "fresh-take") {
      console.log(freshTake(p, now(), idArg(arg), (process.argv[4] ?? "").replace(/[^a-z]/g, "")));
    } else if (cmd === "lock-selftest") {
      // The image build's check (round 3, 3): in a folder of its own, root's and 0700.
      const why = lockSelftest(paths({ PROBE_DIR: arg, PROBE_RUN: arg }));
      console.log(why ?? "the fresh lock is taken, held and let go");
      process.exit(why ? 1 : 0);
    } else if (cmd === "fresh-done") {
      console.log(freshDone(p, now(), idArg(arg), idArg(process.argv[4])) ? "the fresh start confirmed" : "no run to confirm");
    } else if (cmd === "session-gone") {
      markGone(p, now(), idArg(arg));
    } else if (cmd === "session-start") {
      const raw = (arg ?? "").replace(/[^0-9]/g, "").slice(0, 8);
      const m = moment(noticeCall(p), tellsCall(p));
      let r: { kind: string; id: string };
      try { r = sessionStart(p, now(), raw === "" ? null : Number(raw), m, idArg(process.argv[4])); } finally { flushed(m); }
      console.log(`run ${r.id} ${r.kind}`);
    } else if (cmd === "self-restart") {
      const sw = (process.argv[4] === "on" || process.argv[4] === "off" ? process.argv[4] : "unknown") as Switch;
      console.log(selfRestart(p, now(), arg ?? "", sw, idArg(process.argv[5]), process.argv[6] ?? "", noticeCall(p)));
    } else if (cmd === "self-report") {
      console.log(selfReport(parseSelfRows(text(p.selfRows) ?? ""), now(), tz));
    } else if (cmd === "install") {
      const i = recordInstall(p, arg ?? "", now(), idArg(process.argv[4]));
      console.log(i ? `${i.version} since ${i.at || "before the probe"}` : "no version");
    } else {
      console.error("usage: main.ts loop | pass | install <version> | boot <start id> | session-asked <id> | stop-asked <id> <start id> [t0] | stop-finish <code> <signal> [t0] | fresh-take <id> <mode> | lock-selftest <folder> | fresh-done <id> <pass> | session-gone <id> | session-start <code> <id> | self-restart <kind> <on|off|unknown> <start id> <cause> | self-report | folders");
      process.exit(2);
    }
  } catch (e) {
    if (!onTamper(e, noticeCall(p))) throw e;
    process.exit(3);
  }
}

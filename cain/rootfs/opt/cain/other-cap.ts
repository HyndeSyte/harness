// Root's start counts (Cain 0.20.0; Cain 0.20.3: a count, no longer a cap). The link (a Build it lets
// through) and the review runner (a review it queues) record each start here: "other" starts and core,
// commitment and necessary-fix starts, counted apart over the last 24 hours, so review.sh guard's line
// shows both and relabelling ordinary work as urgent shows. Nothing here refuses work: since 0.20.3 there
// is no daily count that holds ordinary runs. What holds them is the usage guard's reserve floor
// (guard.ts) and the review seats' monthly caps. A start that can't be recorded never holds its work.
//
// Where it lives: /data/link/other-starts.json (capfiles.ts FILES.otherStarts), in the link's own state
// folder, root:root 0700, which Cain's user can't list, read or write (c1/check.ts proves the folder).
// Written whole, then renamed, under the kernel's lock (flock on <file>.lock, through bun:ffi), held for
// the whole read, prune, append, write and rename, so the link and the runner, two root processes, never
// lose each other's records. A file that can't be read or doesn't parse shows as unknown in the count
// and keeps nothing new; removing it on the Pi starts the count afresh.
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dlopen, FFIType } from "bun:ffi";

export const WINDOW_MS = 24 * 3_600_000;
export const CAP_FORMAT = 1;
export const KEPT = 500;                   // the starts of each kind kept in the window (this bounds the file; 500 ordinary in a day reads as 500)
const LOCK_TRIES = 50;
const LOCK_EX = 2, LOCK_NB = 4, LOCK_UN = 8;

export type Start = { at: string; by: "build" | "review"; what: string };
export type UrgentLabel = "core" | "commitment" | "necessary-fix";
export type Urgent = Start & { label: UrgentLabel };
type Kept = { starts: Start[]; urgent: Urgent[] };

let flockFn: ((fd: number, op: number) => number) | null | undefined;
function flock(): ((fd: number, op: number) => number) | null {
  if (flockFn === undefined) {
    try {
      const lib = dlopen(process.platform === "darwin" ? "libc.dylib" : "libc.so.6",
        { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
      flockFn = lib.symbols.flock as unknown as (fd: number, op: number) => number;
    } catch { flockFn = null; }
  }
  return flockFn;
}

const URGENT = new Set(["core", "commitment", "necessary-fix"]);
function readKept(file: string): Kept | string {
  let text: string;
  try { text = readFileSync(file, "utf8"); }
  catch (e: any) { return e?.code === "ENOENT" ? { starts: [], urgent: [] } : `the start counts' file (${file}) can't be read`; }
  try {
    const j = JSON.parse(text);
    if (j?.format !== CAP_FORMAT || !Array.isArray(j.starts) || (j.urgent !== undefined && !Array.isArray(j.urgent))) throw new Error("shape");
    return { starts: j.starts.filter((s: any) => s && typeof s.at === "string"),
      urgent: (j.urgent ?? []).filter((s: any) => s && typeof s.at === "string" && URGENT.has(s.label)) };
  } catch { return `the start counts' file (${file}) doesn't parse; remove it on the Pi to start the count afresh`; }
}

export function startsIn<T extends { at: string }>(starts: T[], now: number): T[] {
  return starts.filter((s) => { const t = Date.parse(s.at); return Number.isFinite(t) && t > now - WINDOW_MS && t <= now + 60_000; });
}

// f runs only while this process holds the kernel's lock on <file>.lock; null: the lock couldn't be taken.
function withLock<T>(file: string, f: () => T): T | null {
  const fl = flock();
  if (!fl) return null;
  let fd: number;
  try { fd = openSync(`${file}.lock`, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NOCTTY, 0o600); }
  catch { return null; }
  try {
    if (!fstatSync(fd).isFile()) return null;
    for (let i = 0; i < LOCK_TRIES; i++) {
      if (fl(fd, LOCK_EX | LOCK_NB) === 0) {
        try { return f(); } finally { fl(fd, LOCK_UN); }
      }
      Bun.sleepSync(20);
    }
    return null;
  } finally { try { closeSync(fd); } catch { /* closed; the kernel lets the lock go with it */ } }
}

function writeKept(file: string, k: Kept): string | null {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify({ format: CAP_FORMAT, starts: k.starts, urgent: k.urgent }) + "\n", { mode: 0o600 });
    renameSync(tmp, file);
    return null;
  } catch (e) { return String(e).slice(0, 60); }
}

const clean = (what: string) => String(what).replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 160);

// Both counts in the last 24 hours, read only: ordinary and urgent.
export function countStarts(file: string, now = Date.now()): { other: number; urgent: number; urgentFull: boolean } | string {
  const s = readKept(file);
  if (typeof s === "string") return s;
  const u = startsIn(s.urgent, now).length;
  return { other: startsIn(s.starts, now).length, urgent: u, urgentFull: u >= KEPT };
}

// Tests only: `inside` runs while the lock is held, after the file is read (a stalled or killed holder).
type Opts = { now?: () => number; inside?: () => void };
export type Recorded = { ok: true; other: number; urgent: number } | { ok: false; why: string };

// One start recorded: "other" or an urgent label. The answer only says whether the record was kept: the
// work runs either way.
export function recordStart(file: string, by: Start["by"], label: string, what: string, o: Opts = {}): Recorded {
  if (label !== "other" && !URGENT.has(label)) return { ok: false, why: `${String(label).slice(0, 20)} isn't a label` };
  const now = o.now ?? Date.now;
  const r = withLock(file, (): Recorded => {
    const all = readKept(file);
    if (typeof all === "string") return { ok: false, why: all };
    o.inside?.();
    const t = now();
    const at = new Date(t).toISOString();
    const starts = startsIn(all.starts, t), urgent = startsIn(all.urgent, t);
    if (label === "other") starts.push({ at, by, what: clean(what) });
    else urgent.push({ at, by, label: label as UrgentLabel, what: clean(what) });
    const kept = { starts: starts.slice(-KEPT), urgent: urgent.slice(-KEPT) };
    const bad = writeKept(file, kept);
    return bad ? { ok: false, why: `the start counts' file couldn't be written (${bad})` }
      : { ok: true, other: kept.starts.length, urgent: kept.urgent.length };
  });
  return r ?? { ok: false, why: "the start counts' lock couldn't be taken" };
}

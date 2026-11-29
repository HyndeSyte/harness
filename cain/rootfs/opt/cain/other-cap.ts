// The ordinary-work cap (Cain 0.20.0, round 1 of its review): the protection the usage guard rests on.
// The plan figure (plan-usage.ts) comes from a file in Cain's own home, written by his status line as
// his user, so he could write any figure there. It is advisory: it can hold "other" work, never release
// more than this cap. The cap is root's: the link (an "other" Build it lets through) and the review
// runner (an "other" review it queues) each take one start from it, and once OTHER_PER_DAY starts are
// counted in the last 24 hours, "other" work is refused whatever the plan figure says.
//
// Round 2: core, commitment and necessary-fix starts are recorded in the same file too (recordUrgent),
// counted apart and never capped, so relabelling ordinary work as urgent shows in review.sh guard's line.
// A record that can't be kept never holds that work.
//
// Where it lives: /data/link/other-starts.json (capfiles.ts FILES.otherStarts), in the link's own state
// folder, root:root 0700, which Cain's user can't list, read or write (c1/check.ts proves the folder).
// Written whole, then renamed, under a lock, so the link and the runner, two root processes, can't both
// take the last start. Round 2: the lock is the kernel's (flock on <file>.lock, through bun:ffi), held for
// the whole read, prune, compare, append, write and rename. Only one holder at a time, however long it
// takes: nothing judges a lock by its age, so a stalled holder is never taken over. The kernel lets it go
// when its holder's process ends, so a dead holder never blocks the next. A lock that can't be taken in
// about a second, or a system where flock can't be called, refuses "other" starts (fails closed).
// A file that can't be read or doesn't parse refuses every "other" start (it fails closed) and names
// itself; removing it on the Pi starts the count afresh.
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dlopen, FFIType } from "bun:ffi";

export const OTHER_PER_DAY = 4;
export const WINDOW_MS = 24 * 3_600_000;
export const CAP_FORMAT = 1;
export const URGENT_KEPT = 500;            // the urgent starts kept in the window (the route is bounded; this bounds the file)
const LOCK_TRIES = 50;
const LOCK_EX = 2, LOCK_NB = 4, LOCK_UN = 8;

export type Start = { at: string; by: "build" | "review"; what: string };
export type UrgentLabel = "core" | "commitment" | "necessary-fix";
export type Urgent = Start & { label: UrgentLabel };
export type CapAnswer = { ok: true; used: number } | { ok: false; why: string };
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
  catch (e: any) { return e?.code === "ENOENT" ? { starts: [], urgent: [] } : `the ordinary-work cap's file (${file}) can't be read`; }
  try {
    const j = JSON.parse(text);
    if (j?.format !== CAP_FORMAT || !Array.isArray(j.starts) || (j.urgent !== undefined && !Array.isArray(j.urgent))) throw new Error("shape");
    return { starts: j.starts.filter((s: any) => s && typeof s.at === "string"),
      urgent: (j.urgent ?? []).filter((s: any) => s && typeof s.at === "string" && URGENT.has(s.label)) };
  } catch { return `the ordinary-work cap's file (${file}) doesn't parse; remove it on the Pi to start the count afresh`; }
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

// How many starts the cap holds now, read only.
export function capUsed(file: string, now = Date.now()): number | string {
  const s = readKept(file);
  return typeof s === "string" ? s : startsIn(s.starts, now).length;
}
// Both counts in the last 24 hours, read only: ordinary (capped) and urgent (recorded, never capped).
export function capCounts(file: string, now = Date.now()): { other: number; urgent: number; urgentFull: boolean } | string {
  const s = readKept(file);
  if (typeof s === "string") return s;
  const u = startsIn(s.urgent, now).length;
  return { other: startsIn(s.starts, now).length, urgent: u, urgentFull: u >= URGENT_KEPT };
}

// Tests only: `inside` runs while the lock is held, after the file is read (a stalled or killed holder).
type Opts = { now?: () => number; max?: number; inside?: () => void };

// One "other" start taken from the cap, or why not. The start is kept before the work starts, so a
// stop between the two counts a start that never ran (fails safe), never runs one that wasn't counted.
export function takeStart(file: string, by: Start["by"], what: string, o: Opts = {}): CapAnswer {
  const now = o.now ?? Date.now;
  const max = o.max ?? OTHER_PER_DAY;
  const r = withLock(file, (): CapAnswer => {
    const all = readKept(file);
    if (typeof all === "string") return { ok: false, why: `${all}, which holds ordinary work` };
    o.inside?.();
    const t = now();
    const live = startsIn(all.starts, t);
    if (live.length >= max)
      return { ok: false, why: `${live.length} ordinary runs already started in the last 24 hours, the most the cap allows (${max}), whatever the plan's reading says` };
    live.push({ at: new Date(t).toISOString(), by, what: clean(what) });
    const bad = writeKept(file, { starts: live, urgent: startsIn(all.urgent, t) });
    if (bad) return { ok: false, why: `the ordinary-work cap's file couldn't be written (${bad}), which holds ordinary work` };
    return { ok: true, used: live.length };
  });
  return r ?? { ok: false, why: "the ordinary-work cap's lock couldn't be taken, which holds ordinary work; try again in a minute" };
}

// Round 2: one core, commitment or necessary-fix start recorded beside the cap, never refused by it. The
// answer only says whether the record was kept: the work runs either way.
export function recordUrgent(file: string, by: Start["by"], label: string, what: string, o: Opts = {}): { ok: true; urgent: number } | { ok: false; why: string } {
  if (!URGENT.has(label)) return { ok: false, why: `${String(label).slice(0, 20)} isn't an urgent label` };
  const now = o.now ?? Date.now;
  const r = withLock(file, () => {
    const all = readKept(file);
    if (typeof all === "string") return { ok: false as const, why: all };
    o.inside?.();
    const t = now();
    const urgent = startsIn(all.urgent, t);
    urgent.push({ at: new Date(t).toISOString(), by, label: label as UrgentLabel, what: clean(what) });
    const bad = writeKept(file, { starts: startsIn(all.starts, t), urgent: urgent.slice(-URGENT_KEPT) });
    return bad ? { ok: false as const, why: `the cap's file couldn't be written (${bad})` } : { ok: true as const, urgent: Math.min(urgent.length, URGENT_KEPT) };
  });
  return r ?? { ok: false, why: "the cap's lock couldn't be taken" };
}

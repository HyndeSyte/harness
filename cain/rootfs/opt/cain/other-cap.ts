// The ordinary-work cap (Cain 0.20.0, round 1 of its review): the protection the usage guard rests on.
// The plan figure (plan-usage.ts) comes from a file in Cain's own home, written by his status line as
// his user, so he could write any figure there. It is advisory: it can hold "other" work, never release
// more than this cap. The cap is root's: the link (an "other" Build it lets through) and the review
// runner (an "other" review it queues) each take one start from it, and once OTHER_PER_DAY starts are
// counted in the last 24 hours, "other" work is refused whatever the plan figure says. core, commitment
// and necessary-fix work never touch it.
//
// Where it lives: /data/link/other-starts.json (capfiles.ts FILES.otherStarts), in the link's own state
// folder, root:root 0700, which Cain's user can't list, read or write (c1/check.ts proves the folder).
// Written whole, then renamed, under a lock (a folder made beside it: mkdir is atomic), so the link and
// the runner, two root processes, can't both take the last start. A lock older than LOCK_STALE_MS is
// taken over. A file that can't be read or doesn't parse refuses every "other" start (it fails closed)
// and names itself; removing it on the Pi starts the count afresh.
import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";

export const OTHER_PER_DAY = 4;
export const WINDOW_MS = 24 * 3_600_000;
export const CAP_FORMAT = 1;
const LOCK_STALE_MS = 30_000;
const LOCK_TRIES = 50;

export type Start = { at: string; by: "build" | "review"; what: string };
export type CapAnswer = { ok: true; used: number } | { ok: false; why: string };

function readStarts(file: string): Start[] | string {
  let text: string;
  try { text = readFileSync(file, "utf8"); }
  catch (e: any) { return e?.code === "ENOENT" ? [] : `the ordinary-work cap's file (${file}) can't be read`; }
  try {
    const j = JSON.parse(text);
    if (j?.format !== CAP_FORMAT || !Array.isArray(j.starts)) throw new Error("shape");
    return j.starts.filter((s: any) => s && typeof s.at === "string");
  } catch { return `the ordinary-work cap's file (${file}) doesn't parse; remove it on the Pi to start the count afresh`; }
}

export function startsIn(starts: Start[], now: number): Start[] {
  return starts.filter((s) => { const t = Date.parse(s.at); return Number.isFinite(t) && t > now - WINDOW_MS && t <= now + 60_000; });
}

function withLock<T>(file: string, f: () => T, now: () => number): T | null {
  const lock = `${file}.lock`;
  for (let i = 0; i < LOCK_TRIES; i++) {
    try { mkdirSync(lock, { mode: 0o700 }); }
    catch (e: any) {
      if (e?.code !== "EEXIST") return null;
      try { if (now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmdirSync(lock); } catch { /* gone meanwhile */ }
      Bun.sleepSync(20);
      continue;
    }
    try { return f(); } finally { try { rmdirSync(lock); } catch { /* the next taker clears it as stale */ } }
  }
  return null;
}

// How many starts the cap holds now, read only (review.sh guard's line, through the link or runner).
export function capUsed(file: string, now = Date.now()): number | string {
  const s = readStarts(file);
  return typeof s === "string" ? s : startsIn(s, now).length;
}

// One "other" start taken from the cap, or why not. The start is kept before the work starts, so a
// stop between the two counts a start that never ran (fails safe), never runs one that wasn't counted.
export function takeStart(file: string, by: Start["by"], what: string, o: { now?: () => number; max?: number } = {}): CapAnswer {
  const now = o.now ?? Date.now;
  const max = o.max ?? OTHER_PER_DAY;
  const r = withLock(file, (): CapAnswer => {
    const all = readStarts(file);
    if (typeof all === "string") return { ok: false, why: `${all}, which holds ordinary work` };
    const t = now();
    const live = startsIn(all, t);
    if (live.length >= max)
      return { ok: false, why: `${live.length} ordinary runs already started in the last 24 hours, the most the cap allows (${max}), whatever the plan's reading says` };
    live.push({ at: new Date(t).toISOString(), by, what: String(what).replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 160) });
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ format: CAP_FORMAT, starts: live }) + "\n", { mode: 0o600 });
      renameSync(tmp, file);
    } catch (e) { return { ok: false, why: `the ordinary-work cap's file couldn't be written (${String(e).slice(0, 60)}), which holds ordinary work` }; }
    return { ok: true, used: live.length };
  }, now);
  return r ?? { ok: false, why: "the ordinary-work cap's lock couldn't be taken, which holds ordinary work; try again in a minute" };
}

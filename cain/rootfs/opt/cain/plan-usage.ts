// The plan-usage reader (Cain 0.16.0; 0.20.0 reads the real figure): how much of the Claude Code
// subscription's weekly allowance is used, for the usage guard (guard.ts). What it reads on the Pi:
//   - the week's usage Claude Code itself reports. Claude Code hands its status line command a
//     `rate_limits.seven_day` object (used_percentage, 0 to 100, and resets_at, epoch seconds) for a
//     Pro or Max plan; Cain's status line (statusline.ts, set in the managed settings) writes it to
//     planFile() on every refresh of his session. That is the fraction.
//   - Cain's Claude Code session transcripts, /data/cain/.claude/projects/**/*.jsonl (every turn's
//     `usage` record), the files changed in the last 7 days, bounded (at most MAX_FILES files and
//     MAX_BYTES bytes read): the week's token count, for information only.
// The figure is advisory (round 1 of 0.20.0's review). The file is in Cain's home and his status line
// writes it as his user, so his own session could write any figure there: Claude Code's permission
// rules are not the boundary. So the figure may only hold "other" work. Since Cain 0.20.3 no daily count
// backs it (the owner's choice): the review seats' monthly caps, which root keeps, bound review spend.
// This one reader, used by the guard, the link and the review runner alike, fails closed: the reading
// is "unknown" (held) when the file is missing, not a regular file owned by Cain's user, over MAX_PLAN_BYTES,
// out of range, past its reset (until a fresh record arrives), older than PLAN_STALE_MS (judged from
// the file's modification time and its own `at`, the older of the two), or (round 2) when either of those
// is more than 5 minutes in the future.
import { closeSync, constants, fstatSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { CAIN_UID, capPaths, testMode } from "./capfiles.ts";

export type PlanReading = {
  fraction: number | null;           // of the week's allowance used, 0..1; null: unknown
  at: string;                        // when it was read (ISO)
  reason: string;                    // why it's unknown, or where the figure came from
  tokens_week: number | null;        // tokens Claude Code recorded in the last 7 days (information only)
  files: number;                     // transcript files read
};

export const MAX_FILES = 400;
export const MAX_BYTES = 64 * 1024 * 1024;
const WEEK_MS = 7 * 86_400_000;

// Round 2: a constant (capfiles.ts), overridden only in test mode.
export function transcriptsDir(home = capPaths().home): string { return join(home, ".claude", "projects"); }
// Cain 0.20.0: where his status line keeps the week's usage, in his own home.
export function planFile(home = capPaths().home): string { return join(home, "plan-usage.json"); }
export type PlanRecord = { used_percentage: number; resets_at: number; at: string };
const FUTURE_SLACK_MS = 5 * 60_000;
export const PLAN_STALE_MS = 2 * 3_600_000;
export const MAX_RESET_AHEAD_MS = 7 * 86_400_000 + 3_600_000;
export const MAX_PLAN_BYTES = 4096;

// The record as it would be kept at `at`, from Claude Code's rate_limits.seven_day; null when the week's
// window isn't there or isn't in range: used_percentage 0 to 100, resets_at after `at` and at most
// 7 days and 1 hour after it (an API key session, or before the session's first answer, has none).
export function planRecord(input: any, now: Date, at: Date = now): PlanRecord | null {
  const w = input?.rate_limits?.seven_day;
  if (!w || typeof w !== "object") return null;
  if (typeof w.used_percentage !== "number" || typeof w.resets_at !== "number") return null;
  const used = w.used_percentage, resets = w.resets_at;
  if (!Number.isFinite(used) || used < 0 || used > 100) return null;
  if (!Number.isFinite(resets) || resets <= 0) return null;
  const r = resets * 1000, a = at.getTime();
  if (!(r > a) || r - a > MAX_RESET_AHEAD_MS) return null;
  return { used_percentage: used, resets_at: resets, at: at.toISOString() };
}

// The kept record as a fraction, or why it can't be one. mtimeMs: the file's modification time as the
// reader saw it; the reading's age is from the older of that and the record's own `at`.
export function planFraction(text: string | null, now: Date, mtimeMs?: number): { fraction: number; at: string; reason: string } | { fraction: null; reason: string } {
  if (text === null) return { fraction: null, reason: "Cain's status line hasn't written the week's usage yet" };
  let r: any;
  try { r = JSON.parse(text); } catch { return { fraction: null, reason: "the week's usage file doesn't parse" }; }
  const at = Date.parse(String(r?.at ?? ""));
  if (!Number.isFinite(at)) return { fraction: null, reason: "the week's usage file holds no time it was read" };
  if (at > now.getTime() + FUTURE_SLACK_MS) return { fraction: null, reason: "the week's usage file is dated in the future" };
  // Round 2: a modification time more than 5 minutes ahead is unknown too (a file touched forward can't look fresh).
  if (Number.isFinite(mtimeMs) && mtimeMs! > now.getTime() + FUTURE_SLACK_MS) return { fraction: null, reason: "the week's usage file was modified in the future" };
  const rec = planRecord({ rate_limits: { seven_day: r } }, now, new Date(at));
  if (!rec) return { fraction: null, reason: "the week's usage file holds no reading in range (its reset must be after it was read and within a week and an hour)" };
  // A window past its reset is unknown until a fresh record arrives: nothing says how much of the new week is used.
  if (rec.resets_at * 1000 <= now.getTime())
    return { fraction: null, reason: `Claude Code's weekly window reset at ${new Date(rec.resets_at * 1000).toISOString()}, after the last reading, and no reading of the new week has arrived` };
  const oldest = Math.min(at, Number.isFinite(mtimeMs) ? mtimeMs! : at);
  if (now.getTime() - oldest > PLAN_STALE_MS) return { fraction: null, reason: "the week's usage reading is more than 2 hours old" };
  return { fraction: rec.used_percentage / 100, at: new Date(oldest).toISOString(), reason: "Claude Code's own weekly figure, from Cain's status line (advisory: root's cap limits ordinary work)" };
}

// The plan file, read defensively (the link and the runner read it as root): opened without following a
// symlink and without blocking (a FIFO or a device can't hang the reader), and kept only when it is a
// regular file owned by Cain's user (uid) and at most MAX_PLAN_BYTES. null: missing. A string: why not.
// The regular-file, owner and size checks are on the opened descriptor (fstat), never the path, so a swap
// after the open can't change what is judged; the read itself is bounded to MAX_PLAN_BYTES + 1 bytes, so a
// file that grows after the fstat is still refused, never read whole.
export function readPlanFile(path: string, uid: number): { text: string; mtimeMs: number } | null | string {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY); }
  catch (e: any) {
    if (e?.code === "ENOENT") return null;
    return e?.code === "ELOOP" ? "the week's usage file is a symlink" : `the week's usage file can't be opened (${String(e?.code ?? e).slice(0, 30)})`;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return "the week's usage file isn't a regular file";
    if (st.uid !== uid) return `the week's usage file isn't owned by Cain's user (owner ${st.uid})`;
    if (st.size > MAX_PLAN_BYTES) return "the week's usage file is larger than a reading can be";
    const buf = Buffer.alloc(MAX_PLAN_BYTES + 1);
    let n = 0;
    while (n < buf.length) { const k = readSync(fd, buf, n, buf.length - n, n); if (k <= 0) break; n += k; }
    if (n > MAX_PLAN_BYTES) return "the week's usage file is larger than a reading can be";
    return { text: buf.subarray(0, n).toString("utf8"), mtimeMs: st.mtimeMs };
  } catch (e: any) { return `the week's usage file can't be read (${String(e?.code ?? e).slice(0, 30)})`; }
  finally { try { closeSync(fd); } catch { /* closed */ } }
}

// Whose the plan file must be: Cain's user; in the tests' own mode only, CAIN_PLAN_UID.
export function planUid(env: Record<string, string | undefined> = process.env): number {
  const v = Number(env.CAIN_PLAN_UID);
  return testMode(env) && env.CAIN_PLAN_UID && Number.isInteger(v) ? v : CAIN_UID;
}

function walk(dir: string, out: { path: string; mtime: number; size: number }[], depth = 0): void {
  if (depth > 3) return;
  let names: string[];
  try { names = readdirSync(dir); } catch { return; }
  for (const n of names) {
    const p = join(dir, n);
    let s;
    try { s = statSync(p); } catch { continue; }
    if (s.isDirectory()) walk(p, out, depth + 1);
    else if (s.isFile() && n.endsWith(".jsonl")) out.push({ path: p, mtime: s.mtimeMs, size: s.size });
  }
}

// The tokens one transcript line's usage record counts, or 0.
export function lineTokens(line: string, since: number): number {
  if (!line.includes("\"usage\"")) return 0;
  let j: any;
  try { j = JSON.parse(line); } catch { return 0; }
  const t = Date.parse(String(j?.timestamp ?? ""));
  if (Number.isFinite(t) && t < since) return 0;
  const u = j?.message?.usage ?? j?.usage;
  if (!u || typeof u !== "object") return 0;
  let n = 0;
  for (const k of ["input_tokens", "output_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"]) {
    const v = Number(u[k]);
    if (Number.isFinite(v) && v > 0) n += v;
  }
  return n;
}

// The week's figure for probe/ahead.ts (percent, reset, read at; seconds). null: unknown or not all finite.
export type WeekUsed = { used: number; resets: number; at: number };
export function readWeekUsed(o: { file?: string; uid?: number; now?: Date } = {}): WeekUsed | null {
  const f = readPlanFile(o.file ?? planFile(), o.uid ?? planUid());
  if (!f || typeof f === "string") return null;
  const p = planFraction(f.text, o.now ?? new Date(), f.mtimeMs), r = p.fraction === null ? null : JSON.parse(f.text);
  return r && weekUsed(r, Math.floor(Date.parse((p as { at: string }).at) / 1000));
}
export const weekUsed = (r: any, at: number): WeekUsed | null =>
  [r?.used_percentage, r?.resets_at, at].every(Number.isFinite) ? { used: r.used_percentage, resets: r.resets_at, at } : null;

export function readPlanUsage(o: { dir?: string; file?: string; uid?: number; now?: Date } = {}): PlanReading {
  const now = o.now ?? new Date();
  const dir = o.dir ?? transcriptsDir();
  const since = now.getTime() - WEEK_MS;
  const found: { path: string; mtime: number; size: number }[] = [];
  walk(dir, found);
  const recent = found.filter((f) => f.mtime >= since).sort((a, b) => b.mtime - a.mtime).slice(0, MAX_FILES);
  let tokens = 0, bytes = 0, files = 0;
  for (const f of recent) {
    if (bytes + f.size > MAX_BYTES) break;
    let text: string;
    try { text = readFileSync(f.path, "utf8"); } catch { continue; }
    bytes += f.size; files++;
    for (const line of text.split("\n")) tokens += lineTokens(line, since);
  }
  const f = readPlanFile(o.file ?? planFile(), o.uid ?? planUid());
  const p = typeof f === "string" ? { fraction: null, reason: f } as const : planFraction(f?.text ?? null, now, f?.mtimeMs);
  const tokens_week = found.length ? tokens : null;
  if (p.fraction === null) return { fraction: null, at: now.toISOString(), tokens_week, files, reason: p.reason };
  return { fraction: p.fraction, at: p.at, tokens_week, files, reason: p.reason };
}

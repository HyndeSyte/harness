// The plan-usage reader (Cain 0.16.0; 0.20.0 reads the real figure): how much of the Claude Code
// subscription's weekly allowance is used, for the usage guard (guard.ts). What it reads on the Pi:
//   - the week's usage Claude Code itself reports. Claude Code hands its status line command a
//     `rate_limits.seven_day` object (used_percentage, 0 to 100, and resets_at, epoch seconds) for a
//     Pro or Max plan; Cain's status line (statusline.ts, set in the managed settings) writes it to
//     planFile() on every refresh of his session. That is the fraction. Missing, unreadable or out of
//     range, the reading is "unknown", and the guard fails closed on it for "other" work.
//   - Cain's Claude Code session transcripts, /data/cain/.claude/projects/**/*.jsonl (every turn's
//     `usage` record), the files changed in the last 7 days, bounded (at most MAX_FILES files and
//     MAX_BYTES bytes read): the week's token count, for information only.
// The file is Cain's (his status line runs as him). His managed settings deny his tools any edit of it,
// and his Bash runs only the allowed scripts, so only Claude Code's own figure reaches it. The guard also
// treats a reading over a day old as below the floor (guard.ts STALE_MS); his session refreshes it at
// least hourly (the App's liveness probe is a turn).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { capPaths } from "./capfiles.ts";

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

// The record the status line writes, from the JSON Claude Code hands it; null when the week's window
// isn't there or isn't a number in range (an API key session, or before the session's first answer).
export function planRecord(input: any, now: Date): PlanRecord | null {
  const w = input?.rate_limits?.seven_day;
  if (!w || typeof w !== "object") return null;
  if (typeof w.used_percentage !== "number" || typeof w.resets_at !== "number") return null;
  const used = w.used_percentage, resets = w.resets_at;
  if (!Number.isFinite(used) || used < 0 || used > 100) return null;
  if (!Number.isFinite(resets) || resets <= 0) return null;
  return { used_percentage: used, resets_at: resets, at: now.toISOString() };
}

// The kept record as a fraction, or why it can't be one.
export function planFraction(text: string | null, now: Date): { fraction: number; at: string; reason: string } | { fraction: null; reason: string } {
  if (text === null) return { fraction: null, reason: "Cain's status line hasn't written the week's usage yet" };
  let r: any;
  try { r = JSON.parse(text); } catch { return { fraction: null, reason: "the week's usage file doesn't parse" }; }
  const rec = planRecord({ rate_limits: { seven_day: r } }, now);
  const at = Date.parse(String(r?.at ?? ""));
  if (!rec || !Number.isFinite(at)) return { fraction: null, reason: "the week's usage file holds no reading in range" };
  if (at > now.getTime() + FUTURE_SLACK_MS) return { fraction: null, reason: "the week's usage file is dated in the future" };
  const iso = new Date(at).toISOString();
  // The week's window reset after the reading: nothing of the new week is known used yet. Claude Code
  // drops a window once it resets, and the next turn writes the new week's figure.
  if (rec.resets_at * 1000 <= now.getTime())
    return { fraction: 0, at: iso, reason: `Claude Code's weekly window reset at ${new Date(rec.resets_at * 1000).toISOString()}, after the last reading` };
  return { fraction: rec.used_percentage / 100, at: iso, reason: "Claude Code's own weekly figure, from Cain's status line" };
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

export function readPlanUsage(o: { dir?: string; file?: string; now?: Date } = {}): PlanReading {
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
  let kept: string | null;
  try { kept = readFileSync(o.file ?? planFile(), "utf8"); } catch (e: any) { kept = e?.code === "ENOENT" ? null : ""; }
  const p = planFraction(kept, now);
  const tokens_week = found.length ? tokens : null;
  if (p.fraction === null) return { fraction: null, at: now.toISOString(), tokens_week, files, reason: p.reason };
  return { fraction: p.fraction, at: p.at, tokens_week, files, reason: p.reason };
}

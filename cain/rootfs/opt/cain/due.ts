// The marks of the App's own repeating jobs (Cain 0.35.13). The run script's job() starts each one and writes
// /run/cain/due/<job>: how long it may go without finishing well, when it is first late, its loop's pid and the run
// script's, and what stops for Dane without it. Each time it finishes well /data/due/<job>.ran gets a new time. The
// probe reads both (probe/due.ts). A mark that can't be written never stops the job.
import { closeSync, openSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";

export const MARKS = process.env.DUE_DIR ?? "/run/cain/due", KEPT = process.env.DUE_KEPT ?? "/data/due";
export interface Mark { allow: number; ran: number; due: number; pid: number; parent: number; words: string }   // milliseconds

const at: Record<string, number> = {};
// This job finished well, or the one named, which runs inside it. Written once a minute at most.
export function ran(name = process.env.CAIN_JOB, now = Date.now()): void {
  if (!name || Math.abs(now - (at[name] ?? 0)) < 60_000) return;
  const f = `${KEPT}/${name}.ran`;
  try { closeSync(openSync(f, "a", 0o600)); utimesSync(f, now / 1000, now / 1000); at[name] = now; } catch { /* late, if it lasts */ }
}
// Switched off on purpose (a key it needs isn't set): no mark, so never late. The next start marks it again.
export function off(...inside: string[]): void {
  for (const n of [process.env.CAIN_JOB, ...inside]) if (n) try { rmSync(`${MARKS}/${n}`, { force: true }); } catch { /* as above */ }
}

export function markOf(name: string, now: number, marks = MARKS, kept = KEPT): Mark | null {
  let m: RegExpExecArray | null;
  try { m = /^(\d+) (\d+) (\d+) (\d+) ?(.*)\n$/.exec(readFileSync(`${marks}/${name}`, "utf8")); } catch { return null; }
  if (!m) return null;
  let ran = 0;
  try { ran = statSync(`${kept}/${name}.ran`).mtimeMs; } catch { /* never yet */ }
  const [allow, first] = [Number(m[1]) * 1000, Number(m[2]) * 1000];
  // A time ahead of the clock counts as now: a clock set back makes nothing late.
  return { allow, ran, due: Math.max(Math.min(first, now + allow), ran && Math.min(ran, now) + allow), pid: Number(m[3]), parent: Number(m[4]), words: m[5] };
}

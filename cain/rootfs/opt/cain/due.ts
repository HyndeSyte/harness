// The marks of the App's own repeating jobs (Cain 0.35.13). The run script's job() starts each one and writes
// /run/cain/due/<job>: how long it may go without finishing well, when it is first late, its loop's pid and the run
// script's, and what stops for Dane without it. Each time it finishes well /data/due/<job>.ran gets a new time. The
// probe reads both (probe/due.ts). A mark that can't be written never stops the job.
import { closeSync, openSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { relay } from "./data-upkeep";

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

// This job finished well within `ms`. The outside heartbeat goes only while the probe does (security/main.ts).
export function fresh(name: string, ms: number, now = Date.now()): boolean {
  try { return now - statSync(`${KEPT}/${name}.ran`).mtimeMs < ms; } catch { return false; }
}

// A round of a job that keeps running, and why it failed (null: it worked; undefined: it failed and another alarm tells
// it). A failing round is no late job: GitHub out of reach or an ended key isn't mended by a new start. After FAILS
// minutes with a failed round, none good between, Cain hears, again each day while it lasts (he may have missed it), by
// day only, and once when it works again. Kept from the first failed round of any kind to the next good one: the count,
// and when he was last told. While that file is there, the probe tells Dane of no end (probe/due.ts).
export const FAILS = 120;
let fails = -1, said = 0, counted = -Infinity, kept = false;
export function round(why?: string | null, up = performance.now(), now = Date.now()): void {
  ran();
  const job = process.env.CAIN_JOB, f = `${KEPT}/${job}.failing`;
  const say = (t: string) => { try { relay(process.env.RELAY_QUEUE ?? "/data/relay.queue", `The job ${job} in your App ${t} Not a message from Dane.`); } catch { /* the queue is full or gone */ } };
  const keep = () => { try { writeFileSync(f, `${fails} ${said}`, { mode: 0o600 }); kept = true; } catch { /* counted here */ } };
  if (!job) return;
  if (fails < 0) try { fails = 0; const [n, at] = readFileSync(f, "utf8").split(" ").map(Number); kept = true; fails = n || 0; said = at || 0; } catch { /* none */ }
  if (why === undefined) { if (!kept) keep(); return; }
  if (why === null ? !fails && !kept : up - counted < 55_000) return;
  const was = fails, told = said, hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: process.env.CHECKIN_TZ ?? "America/New_York", hour: "2-digit", hourCycle: "h23" }).format(now));
  counted = up;
  fails = why === null ? 0 : Math.min(fails + 1, FAILS);
  const due = fails === FAILS && hour >= 7 && hour < 22 && Math.abs(now - said) >= 24 * 3_600_000;
  if (due || !fails) said = due ? now : 0;
  if (fails) { if (due || fails !== was) keep(); }
  else try { rmSync(f, { force: true }); kept = false; } catch { /* at the next good round */ }
  if (!fails && told) say("works again, and what waited went in. Nothing to tell Dane, unless you told him.");
  if (due) say(`runs, but has failed for over 2 hours: ${kindOf(why!)}. It keeps trying by itself and what waits isn't lost; a restart won't help. If a key of Dane's ended, tell him in one line which to renew, once. Else nothing to tell him: log it as a Build item if it is still so tomorrow.`);
}
// The kind of an error only: its own words may hold an address or a name.
export const kindOf = (why: string) => /authentication|username|access denied|write access|repository not found|error: 40[13]/i.test(why) ? "GitHub refuses its key"
  : /resolve|unable to access|connect|timed? ?out|hung up|early EOF|RPC|error: 5\d\d/i.test(why) ? "GitHub doesn't answer"
  : /ENOSPC|no space/i.test(why) ? "the disk is full" : "an error only the App's log names";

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

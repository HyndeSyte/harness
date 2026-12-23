// The week's plan usage (plan-usage.ts readWeekUsed): told once at 80 percent of the week's allowance and once when all of
// it is used, in each window, and only in his waking hours (signin-ends.ts awake). A stage reached at night is kept (due)
// and told in the morning, the highest alone: once all is used no newer reading may come. A reset in between drops it. An
// unknown reading (none, too old, past its reset) changes nothing. A window that is over is taken down first, and the next
// one's stage told at a later pass. Apart from the stop signal (core stopJudge), which speaks at any hour: his session may
// stop on another allowance (the 5-hour one), so neither stands in for the other.
// Kept: the window (its reset), the highest stage told in it, the highest reading (top), and that it is over. A window is
// over at its reset, and early at a free reset. The usage of a window only grows, so a free reset shows as a reading
// USAGE_FALL or more under its top, or with a reset over a day off, at whatever height the first one after it comes. One
// such reading may be an old session's: it counts at another taken USAGE_STOOD_S or more later, none of the window between.
import type { WeekUsed } from "../plan-usage.ts";
import { awake } from "./signin-ends";

export interface UsageKept { resets: number; stage: number; top: number; due?: number; low?: number; over?: true }   // low: when the first such reading was taken
export const USAGE_STAGES = [100, 80], USAGE_FALL = 3, USAGE_STOOD_S = 30 * 60;
// held: what to keep in place of k when the tell wasn't taken.
export function usageJudge(k: UsageKept | null, r: WeekUsed | null, now: number, tz: string): { k: UsageKept | null; tell?: [string, string]; held?: UsageKept; clear?: true } {
  const moved = k !== null && r !== null && Math.abs(r.resets - k.resets) > 86400;
  if (k && !k.over) {
    const { low, ...rest } = k, clear = k.stage ? { clear: true as const } : {};
    if (now >= (r && !moved ? r.resets : k.resets)) return { k: { resets: k.resets, stage: k.stage, top: k.top, over: true }, ...clear };
    if (r && (moved || r.used <= k.top - USAGE_FALL)) {
      const since = Math.min(low ?? r.at, r.at);
      if (r.at - since < USAGE_STOOD_S) return { k: { ...k, low: since } };
      return { k: { resets: r.resets, stage: 0, top: r.used }, ...clear };
    }
    if (r) k = { ...rest, resets: r.resets, top: Math.max(k.top, r.used) };
  }
  const w = r && (!k || (k.over && moved)) ? { resets: r.resets, stage: 0, top: r.used } : k;
  if (!w) return { k };
  const due = Math.max(w.due ?? 0, (r && USAGE_STAGES.find((s) => r.used >= s)) || 0);
  if (due <= w.stage || w.low !== undefined) return { k: w };
  const resets = r ? r.resets : w.resets, held = { resets, stage: w.stage, top: w.top, due };
  if (!awake(now, tz)) return { k: held };
  return { k: { resets, stage: due, top: w.top }, held, tell: [due === 100 ? "usage-all" : "usage-most", resetsAt(resets, tz)] };
}
function resetsAt(at: number, tz: string): string {
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(new Date(at * 1000));
  return `on ${part({ weekday: "long", month: "long", day: "numeric" })} at ${part({ hour: "numeric", minute: "2-digit" })}`;
}
// What to keep; null when nothing changed. One notice.sh didn't take is tried at the next pass.
export function usageWarn(k: UsageKept | null, r: WeekUsed | null, now: number, tz: string, notice: (...a: string[]) => number): UsageKept | null {
  const j = usageJudge(k, r, now, tz);
  if (j.clear && notice("clear", "usage") > 1) return null;
  const next = j.tell && notice("tell", ...j.tell) > 1 ? j.held! : j.k;
  return JSON.stringify(next) === JSON.stringify(k) ? null : next;
}

// The week's plan usage (plan-usage.ts readWeekUsed): told once at 80 percent of the week's allowance and once when all of
// it is used, in each window. Kept: the window (its reset) and the highest stage told in it, and that it is over. An unknown
// reading (none, too old, past its reset) changes nothing. A window that is over is taken down first, and the next one's
// stage told at the pass after. Apart from the stop signal (core stopJudge): his session may stop on another allowance (the
// 5-hour one), so neither stands in for the other.
// A window is over at its reset, and early when a free reset brings the usage down (by USAGE_DROP or more under the stage
// told) or begins another window (its reset over a day off). An early one counts only once the readings have stood so for
// USAGE_LOW_S: a single one from an old session would otherwise have a line told twice.
import { SLACK_S } from "./core";
import type { WeekUsed } from "../plan-usage.ts";

export interface UsageKept { resets: number; stage: number; low?: number; over?: true }   // low: since when they stand so
export const USAGE_STAGES = [100, 80], USAGE_DROP = 5, USAGE_LOW_S = 30 * 60;
export function usageJudge(k: UsageKept | null, r: WeekUsed | null, now: number, tz: string): { k: UsageKept | null; tell?: [string, string]; clear?: true } {
  const same = k !== null && r !== null && Math.abs(r.resets - k.resets) <= 86400;
  if (k && !k.over) {
    const { low: since, ...rest } = k;
    if (now >= (same ? r!.resets : k.resets)) return { k: { ...rest, over: true }, clear: true };
    if (r && (!same || r.used <= k.stage - USAGE_DROP)) {
      const low = Math.min(since ?? now, now);
      if (now - low < USAGE_LOW_S - SLACK_S) return { k: low === since ? k : { ...k, low } };
      // The same window goes on from the start; of another one, the old one's readings stay told.
      return { k: same ? { resets: r.resets, stage: 0, over: true } : { ...rest, over: true }, clear: true };
    }
    if (r && since !== undefined) k = rest;
  }
  const stage = r ? USAGE_STAGES.find((s) => r.used >= s) : undefined;
  if (r && stage !== undefined && (!same || stage > k!.stage))
    return { k: { resets: r.resets, stage }, tell: [stage === 100 ? "usage-all" : "usage-most", resetsAt(r.resets, tz)] };
  return { k };
}
function resetsAt(at: number, tz: string): string {
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(new Date(at * 1000));
  return `on ${part({ weekday: "long", month: "long", day: "numeric" })} at ${part({ hour: "numeric", minute: "2-digit" })}`;
}
// What to keep; null when nothing changed, or notice.sh didn't take it: told at the next pass.
export function usageWarn(k: UsageKept | null, r: WeekUsed | null, now: number, tz: string, notice: (...a: string[]) => number): UsageKept | null {
  const j = usageJudge(k, r, now, tz);
  if (j.k === k || (j.tell && notice("tell", ...j.tell) > 1) || (j.clear && notice("clear", "usage") > 1)) return null;
  return j.k;
}

// Told ahead, once each: most of the week's allowance used, his sign-in ending soon. One not taken (exit 4) is tried next pass.
import type { WeekUsed } from "../plan-usage.ts";

type Notice = (...a: string[]) => number;
const DAY = 86400;
const day = (at: number, tz: string, o: Intl.DateTimeFormatOptions = {}) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", ...o }).format(at * 1000);

// One week's count. USAGE_FALL under the top, or a reset moved over a day, is an early reset once a reading USAGE_STOOD_S
// later agrees (low: the first's time). All of it used is stopJudge's usage limit.
export interface UsageKept { resets: number; top: number; told?: true; low?: number }
export const USAGE_TELL = 80, USAGE_FALL = 3, USAGE_STOOD_S = 30 * 60;
export function usageAhead(k: UsageKept | null, r: WeekUsed | null, now: number, tz: string, notice: Notice): UsageKept | null {
  const moved = !!k && !!r && Math.abs(r.resets - k.resets) > DAY;
  let over = !!k && now >= (r && !moved ? r.resets : k.resets);
  if (k && r && !over && (moved || r.used <= k.top - USAGE_FALL)) {
    const low = Math.min(k.low ?? r.at, r.at);
    if (r.at - low < USAGE_STOOD_S) return { ...k, low };
    over = true;
  }
  if (over && k!.told && notice("clear", "usage") > 1) return k;
  if (over) k = null;
  if (!r) return k && { ...k, low: undefined };   // unread: drop the low
  const told = k?.told || (r.used >= USAGE_TELL && r.used < 100 && notice("tell", "usage-most", `${day(r.resets, tz)} at ${new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(r.resets * 1000)}`) <= 1);
  return { resets: r.resets, top: Math.max(k?.top ?? 0, r.used), ...(told ? { told: true } : {}) };
}

// told: the end told of. lost: signed out or unsettled; true once told takes this one's place. A new sign-in ends a day later.
export interface SigninKept { told?: number }
export const SIGNIN_AHEAD_S = 7 * DAY;
export function signinAhead(k: SigninKept, end: number, lost: boolean | undefined, now: number, tz: string, notice: Notice): SigninKept {
  const soon = end - now <= SIGNIN_AHEAD_S;
  if (k.told !== undefined) return (lost || (end > k.told + DAY && !soon)) && notice("clear", "signinend") <= 1 ? {} : k;
  return lost === undefined && soon && end > now && notice("tell", "signin-ends", day(end, tz)) <= 1 ? { told: end } : k;
}

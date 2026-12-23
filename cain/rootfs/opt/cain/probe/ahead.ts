// Two things he is told ahead of time, once each: that most of the week's Claude allowance is used, and that his sign-in
// ends soon. notice.sh sends neither at night (exit 4), so a line it didn't take is tried again at the next pass. What was
// told is kept in the probe's folder, so a restart repeats nothing.
import type { WeekUsed } from "../plan-usage.ts";

type Notice = (...a: string[]) => number;
const DAY = 86400;
const day = (at: number, tz: string, o: Intl.DateTimeFormatOptions = {}) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", ...o }).format(at * 1000);

// The count of one week's usage: when it resets, the most seen in it, and whether he was told. Within a count the usage only
// grows, so USAGE_FALL points under its top, or a reset over a day off, is an early reset (he presses one at times, and the
// week's end may stay as it was). One such reading may be an old session's: it counts once another, taken USAGE_STOOD_S or
// more later, agrees (low: when the first was taken). All of it used has no line here: his session then stops on the limit
// and the stop signal says so (core stopJudge); while that stands this isn't asked.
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
  if (!r) return k && { ...k, low: undefined };   // unread: a low one before it no longer counts
  const told = k?.told || (r.used >= USAGE_TELL && notice("tell", "usage-most", `${day(r.resets, tz)} at ${new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(r.resets * 1000)}`) <= 1);
  return { resets: r.resets, top: Math.max(k?.top ?? 0, r.used), ...(told ? { told: true } : {}) };
}

// told: the end he was told of. end: the file's, epoch seconds, 0 when it gives none. lost: signed out, or that isn't
// settled; true once he is told of it. That alarm takes this one's place (notice.sh then takes it down without a word). A
// new sign-in ends over a day later and outside the warning's days, so an end that creeps on is told once.
export interface SigninKept { told?: number }
export const SIGNIN_AHEAD_S = 7 * DAY;
export function signinAhead(k: SigninKept, end: number, lost: boolean | undefined, now: number, tz: string, notice: Notice): SigninKept {
  const soon = end - now <= SIGNIN_AHEAD_S;
  if (k.told !== undefined) return (lost || (end > k.told + DAY && !soon)) && notice("clear", "signinend") <= 1 ? {} : k;
  return lost === undefined && soon && end > now && notice("tell", "signin-ends", day(end, tz)) <= 1 ? { told: end } : k;
}

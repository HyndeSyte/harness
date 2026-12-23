// When his sign-in ends (c1/signin-facts.ts signinState), told ahead: once at each of SIGNIN_STAGES days or fewer, and once
// when SIGNIN_MISSES looks in a row gave no date. Looked at daily from SIGNIN_HOUR his time, and at once when the end has
// passed or moved on by over a day. A renewal is an end over a day later than the one last told (at), or over the whole last
// stage once that was told. A sign-in lasts about 30 days, so a new one takes the first stage as told. Once the end is past,
// or the file says signed out, the warning is dropped: the needs-signin alarm speaks.
import type { SigninState } from "../c1/signin-facts";
import { localTime } from "./core";

export interface SigninKept { day?: string; end?: number; told?: number; at?: number; misses?: number; unread?: true }
const SIGNIN_STAGES = [7, 30], SIGNIN_HOUR = 9, SIGNIN_MISSES = 3, DAY = 86400;
const dayIn = (s: number, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(s * 1000);
export function signinDue(k: SigninKept, now: number, tz: string): boolean {
  const day = dayIn(now, tz), [y, m, d] = day.split("-").map(Number);
  return k.day !== day && now >= localTime(y, m, d, SIGNIN_HOUR, 0, tz);
}
export function signinJudge(k: SigninKept, f: SigninState, now: number, tz: string): { k: SigninKept; tell?: [string, string]; clear?: true } {
  const day = dayIn(now, tz), [last, first] = SIGNIN_STAGES, end = f.end;
  if (f.state === "out" || (end ?? k.end ?? Infinity) <= now) {
    const blind = k.unread && f.state !== "out" && end === null;   // still can't be read: that stands
    return { k: { day, told: first, ...(blind ? { unread: true } : {}) }, ...(!blind && (k.end !== undefined || k.unread) ? { clear: true } : {}) };
  }
  if (end === null) {
    const misses = (k.misses ?? 0) + 1;
    if (misses < SIGNIN_MISSES) return { k: { ...k, misses } };
    return { k: { ...k, day, misses, unread: true }, ...(k.unread ? {} : { tell: ["signin-unread", "no date could be read from the sign-in file"] }) };
  }
  const stage = SIGNIN_STAGES.find((d) => end - now <= d * DAY), at = k.at ?? end;
  // Inside the last stage, a later end is new only once the day last told has passed.
  const renewed = end > at + (stage !== last && k.told === last ? last : 1) * DAY && (stage !== last || (k.told === last && at <= now));
  const told = !renewed ? k.told : stage === last ? undefined : stage;
  // The date itself: it may be delivered late. The last has its own words, or notice.sh wouldn't send it.
  if (stage !== undefined && (told === undefined || stage < told))
    return { k: { day, end, told: stage, at: end }, tell: ["signin-ends", "on or about " + new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric" }).format(end * 1000)
      + (stage === last ? ", and this is the last reminder before then" : "")] };
  return { k: { day, end, ...(told !== undefined ? { told, at: renewed ? end : at } : {}) }, ...(k.unread || renewed ? { clear: true } : {}) };
}
// What to keep; null when nothing was due, or notice.sh didn't take it: told at the next pass.
export function signinWarn(k: SigninKept, f: SigninState, now: number, tz: string, notice: (...a: string[]) => number): SigninKept | null {
  const end = k.end ?? Infinity;
  if (!signinDue(k, now, tz) && end > now && (f.end ?? 0) <= end + DAY) return null;
  const j = signinJudge(k, f, now, tz);
  if (j.tell && notice("tell", ...j.tell) > 1) return null;
  return j.clear && notice("clear", "signinend") > 1 ? null : j.k;
}

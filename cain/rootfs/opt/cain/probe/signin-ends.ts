// When his sign-in ends (c1/signin-facts.ts signinState), told ahead: once at each of SIGNIN_STAGES days or fewer, and once
// when SIGNIN_MISSES looks in a row gave no date. Told only at the day's look, from SIGNIN_HOUR to SIGNIN_LATE his time;
// taken down at any pass: signed in anew, the end past, or the file out (the needs-signin alarm speaks from there).
// A stage told for an end (at) is never told for it again, whatever a pass read meanwhile. Another sign-in is an end over a
// week later; over a day later once the day told has passed; or over a day later with its whole term ahead (SIGNIN_FULL). A
// sign-in lasts about 30 days, so a new one takes the first stage as told.
import type { SigninState } from "../c1/signin-facts";
import { localTime } from "./core";

export interface SigninKept { day?: string; end?: number; told?: number; at?: number; misses?: number; unread?: true; over?: true }
const DAY = 86400, SIGNIN_STAGES = [7, 30], SIGNIN_HOUR = 9, SIGNIN_LATE = 21, SIGNIN_MISSES = 3, SIGNIN_FULL = 29 * DAY;
const dayIn = (s: number, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(s * 1000);
// His waking hours: what may push him ahead of time does so only then (this, and probe/week-used.ts; notice.sh waking).
export function awake(now: number, tz: string): boolean {
  const [y, m, d] = dayIn(now, tz).split("-").map(Number), at = (h: number) => localTime(y, m, d, h, 0, tz);
  return now >= at(SIGNIN_HOUR) && now < at(SIGNIN_LATE);
}
export function signinDue(k: SigninKept, now: number, tz: string): boolean { return k.day !== dayIn(now, tz) && awake(now, tz); }
export function signinJudge(k: SigninKept, f: SigninState, now: number, tz: string): { k: SigninKept; tell?: [string, string]; clear?: true } {
  const day = dayIn(now, tz), [last, first] = SIGNIN_STAGES, end = f.end, was = k.at ?? k.end;
  if (f.state === "out" || (end ?? k.end ?? Infinity) <= now) {
    const blind = k.unread && f.state !== "out" && end === null;   // still can't be read: that stands
    return { k: { day, over: true, ...(was !== undefined ? { at: was } : {}), ...(k.told !== undefined ? { told: k.told } : {}), ...(blind ? { unread: true } : {}) },
      ...(!blind && (k.end !== undefined || k.unread) ? { clear: true } : {}) };
  }
  if (end === null) {
    const misses = (k.misses ?? 0) + 1;
    if (misses < SIGNIN_MISSES) return { k: { ...k, misses } };
    return { k: { ...k, day, misses, unread: true }, ...(k.unread ? {} : { tell: ["signin-unread", "no date could be read from the sign-in file"] }) };
  }
  const stage = SIGNIN_STAGES.find((d) => end - now <= d * DAY);
  const renewed = was === undefined ? k.over === true : end > was + last * DAY || (end > was + DAY && (was <= now || end - now > SIGNIN_FULL));
  const told = !renewed ? k.told : stage === last ? undefined : first;
  // The date itself: it may be delivered late. The last has its own words, or notice.sh wouldn't send it.
  if (stage !== undefined && (told === undefined || stage < told))
    return { k: { day, end, told: stage, at: end }, tell: ["signin-ends", "on or about " + new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric" }).format(end * 1000)
      + (stage === last ? ", and this is the last reminder before then" : "")] };
  return { k: { day, end, ...(told !== undefined ? { told, at: renewed ? end : was } : {}) }, ...(k.unread || (renewed && !k.over) ? { clear: true } : {}) };
}
// What to keep; null when there was nothing to do, or notice.sh didn't take it: tried at the next pass. Outside the day's
// look only a clear counts, and the look itself is still to come.
export function signinWarn(k: SigninKept, f: SigninState, now: number, tz: string, notice: (...a: string[]) => number): SigninKept | null {
  const due = signinDue(k, now, tz), j = signinJudge(k, f, now, tz);
  if (!due && (j.tell || !j.clear)) return null;
  if (j.tell && notice("tell", ...j.tell) > 1) return null;
  if (j.clear && notice("clear", "signinend") > 1) return null;
  return due ? j.k : { ...j.k, day: k.day };
}

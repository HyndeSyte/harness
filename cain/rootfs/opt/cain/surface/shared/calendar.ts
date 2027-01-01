// His calendar on the site: the days ahead as the calendar specialist hands them to Cain's link, and the sealed
// parcel the link makes of them for his added devices. Shared by the link (Bun), the Worker and the app.
//
// It is not part of the signed snapshot: one parcel, replaced whole, at an address of its own (/calendar), so a
// paused feed never ages his calendar and a new field here is no new snapshot version.
// Sealed as his talk is (talk.ts): one new content key a parcel, wrapped for each added device by ECDH between
// the Pi's inbox key and that device's box key, so opening it also proves the Pi made it. Its own HKDF info and
// associated data, so no talk entry opens as a calendar or the other way round. What the Worker sees
// is listed in surface/README.md (His calendar): never a title, a place or a time of his.
import { isPlainObject } from "./canonical";
// By name: the app's test runner can't load a whole-module import from this folder.
import { dayAt, dayNumber, isDay, isMoment, open, padded as pad, parcelProblem as problem, seal, uploadBytes, type Road, type Sealed, type SignedParcel as Signed } from "./sealed";

export { DEVICE_HEADER, isDay, isMoment, NOT_A_DEVICE, PARCEL_FIELDS, replaces } from "./sealed";
export const CALENDAR_V = 1;
export const PURPOSE_CALENDAR = "heycain-calendar";

// Where an event comes from: his own calendar, Family, or a block the specialist keeps (a drive, a school run).
export const CALENDARS = ["me", "family", "drive", "school"] as const;
export type CalendarName = (typeof CALENDARS)[number];
export const DAYS_MAX = 62; // the most a parcel may span; the specialist sends 42, today and the 41 days after it
export const EVENTS_MAX = 800;
export const WORK_MAX = 800;
export const EVENT_KEY_MAX = 64;
export const EVENT_TITLE_MAX = 200;
export const PLACE_MAX = 300;
export const PAD_STEP = 8 * 1024;
export const DAYS_BYTES_MAX = 64 * 1024; // the canonical body, in UTF-8; past it the sender drops the farthest days
export const PARCEL_BYTES_MAX = 96 * 1024; // the whole parcel, as JSON

// Every moment is one form, UTC to the second ("2027-01-05T19:30:00Z"), so two compare as text. Every day is
// "2027-01-05", at home (`tz`).
export interface DayEvent {
  k: string; // names this event in this parcel and the next ones: letters, digits, - and _; made up by the sender, never a
  // calendar's own id (which can hold an address)
  t: string; // its title, one line
  s: string; // a moment; or, all day, its first day
  e: string; // a moment, never before s; or, all day, the day AFTER its last day
  c: CalendarName;
  p?: string; // its place, one line, when it has one
  r?: true; // one of a series
  g?: true; // it has other people on it
  h?: true; // on Family, and his to be at
  f?: true; // marked free: listed, but nothing he has to be at
  o?: string; // a drive's or a school run's: the k of the event it is for, when that is in the parcel
  // How many minutes before it his own calendar alerts him: the pop-up nearest its start, or his calendar's usual one.
  // null: he chose none. Left out: not known, as when read.alerts is: onlyKnown drops it then.
  a?: number | null;
}
export interface DaysAhead {
  v: typeof CALENDAR_V;
  made: string; // when the specialist put it together: a moment
  tz: string; // home's time zone, "America/New_York"
  from: string; // the first day in it
  to: string; // the last day in it (included), so the page never calls a day it doesn't hold free
  // When each was last read whole: a moment. null: not read (yet), so the page says that part is missing.
  // alerts: when his reminder settings were (every `a`). null or left out: they aren't there, and the page says so.
  read: { me: string | null; family: string | null; work: string | null; alerts?: string | null };
  events: DayEvent[]; // by s, then k
  work: [string, string][]; // when work is busy, moments only, oldest first; empty while read.work is null
  remind?: true; // the site may send reminders: only then does a device show one. The link's own word (moments.ts, remindOf)
}
const DAYS_FIELDS = ["v", "made", "tz", "from", "to", "read", "events", "work", "remind"] as const;
const READ_FIELDS = ["me", "family", "work"] as const;
const ALERT_MAX_MIN = 28 * 24 * 60; // Google's most
export const isMinutes = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= ALERT_MAX_MIN;
const EVENT_FIELDS = ["k", "t", "s", "e", "c", "p", "r", "g", "h", "f", "o", "a"] as const;

export const momentOf = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
// ASCII, so every language sorts it alike.
const isKey = (v: unknown): v is string => typeof v === "string" && v.length <= EVENT_KEY_MAX && /^[A-Za-z0-9_-]+$/.test(v);
const isLine = (v: unknown, max: number): v is string => typeof v === "string" && !!v.trim() && Array.from(v).length <= max && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v);
function eventProblem(e: unknown): string | null {
  if (!isPlainObject(e)) return "not an event";
  if (!isKey(e.k)) return "k: not a short key";
  if (!isLine(e.t, EVENT_TITLE_MAX)) return `t: not one line of at most ${EVENT_TITLE_MAX} characters`;
  if (!(CALENDARS as readonly unknown[]).includes(e.c)) return "c: not a calendar the page knows";
  if (isDay(e.s) ? !isDay(e.e) || e.e <= e.s : !isMoment(e.s) || !isMoment(e.e) || e.e < e.s) return "s, e: not two moments or two days in order";
  if (e.p !== undefined && !isLine(e.p, PLACE_MAX)) return `p: not one line of at most ${PLACE_MAX} characters`;
  for (const k of ["r", "g", "h", "f"] as const) if (e[k] !== undefined && e[k] !== true) return `${k}: not true or left out`;
  if (e.o !== undefined && !isKey(e.o)) return "o: not a short key";
  if (e.a !== undefined && e.a !== null && !isMinutes(e.a)) return "a: not whole minutes up to four weeks, or null";
  return null;
}

// What is wrong with a body, or null. It names the field and the place in the list, never a title or a place, so it
// can be logged. A field it doesn't know is no fault: a device with an older page still shows a newer body.
export function daysProblem(d: unknown): string | null {
  if (!isPlainObject(d)) return "not days ahead";
  if (d.v !== CALENDAR_V) return "v: not version 1";
  if (!isMoment(d.made)) return "made: not a moment";
  const day = dayAt(d.tz);
  if (!day) return "tz: not a time zone";
  if (!isDay(d.from) || !isDay(d.to) || d.to < d.from || dayNumber(d.to) - dayNumber(d.from) >= DAYS_MAX) return `from, to: not at most ${DAYS_MAX} days in order`;
  if (Math.abs(dayNumber(d.from) - dayNumber(day(d.made))) > 1) return "from: not the day it was made";
  // Days the page must not show as covered: outside from..to, at home.
  const { from, to } = d;
  const outside = (s: string, e: string) => (isDay(s) ? s > to || e <= from : day(s) > to || day(e) < from);
  const read = d.read;
  if (!isPlainObject(read) || READ_FIELDS.some((k) => read[k] !== null && !isMoment(read[k])) || !(read.alerts == null || isMoment(read.alerts))) return "read: not a moment or null for each calendar";
  if (!Array.isArray(d.events) || d.events.length > EVENTS_MAX) return `events: not at most ${EVENTS_MAX}`;
  const keys = new Set<string>();
  let last = "";
  for (const [i, e] of d.events.entries()) {
    const p = eventProblem(e);
    if (p) return `events[${i}]: ${p}`;
    const x = e as DayEvent;
    if (outside(x.s, x.e)) return `events[${i}]: outside from..to`;
    if (keys.has(x.k)) return `events[${i}]: a key twice`;
    const place = `${x.s}\n${x.k}`;
    if (place < last) return `events[${i}]: not by s, then k`;
    keys.add(x.k);
    last = place;
  }
  if (d.remind !== undefined && d.remind !== true) return "remind: not true or left out";
  if (!Array.isArray(d.work) || d.work.length > WORK_MAX) return `work: not at most ${WORK_MAX}`;
  if (d.work.length && read.work === null) return "work: busy times that nothing read";
  for (const [i, w] of d.work.entries()) {
    if (!Array.isArray(w) || w.length !== 2 || !isMoment(w[0]) || !isMoment(w[1]) || w[1] <= w[0]) return `work[${i}]: not two moments in order`;
    if (outside(w[0], w[1])) return `work[${i}]: outside from..to`;
    if (i && w[0] < (d.work[i - 1] as string[])[0]) return `work[${i}]: not oldest first`;
  }
  return null;
}

// Only the fields named above, at every level: what the link seals, so a field nobody decided on never leaves the
// house. Call it on a body daysProblem passed.
export function onlyKnown(d: DaysAhead): DaysAhead {
  const pick = <T extends object>(o: T, fields: readonly (keyof T)[]): T => Object.fromEntries(fields.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]])) as T;
  return { ...pick(d, DAYS_FIELDS), read: pick(d.read, [...READ_FIELDS, "alerts"]), events: d.events.map((e) => pick(e, d.read.alerts == null ? EVENT_FIELDS.filter((f) => f !== "a") : EVENT_FIELDS)) };
}

// --- the parcel (sealed.ts) ----------------------------------------------------------------------------

export const CALENDAR: Road<DaysAhead, typeof PURPOSE_CALENDAR> = {
  purpose: PURPOSE_CALENDAR,
  info: "heycain-calendar v1",
  signedAs: "heycain-calendar-upload v1\n",
  path: "/calendar",
  name: "calendar",
  over: "the days ahead are over",
  bodyMax: DAYS_BYTES_MAX,
  padStep: PAD_STEP,
  parcelMax: PARCEL_BYTES_MAX,
  problem: daysProblem,
  known: onlyKnown,
  made: (d) => d.made,
};
export type Parcel = Sealed<typeof PURPOSE_CALENDAR>;
export type SignedParcel = Signed<typeof PURPOSE_CALENDAR>;
export const parcelBytes = (parcel: Parcel, key_id: string) => uploadBytes(CALENDAR, parcel, key_id);
export const parcelProblem = (p: unknown) => problem(CALENDAR, p);
export const padded = (d: DaysAhead) => pad(CALENDAR, d);
export const sealCalendar = (inboxPriv: CryptoKey, days: DaysAhead, boxes: Record<string, string>, n = Date.now()) => seal(CALENDAR, inboxPriv, days, boxes, n);
export const openCalendar = (boxPriv: CryptoKey, inbox: string, device: string, p: Parcel) => open(CALENDAR, boxPriv, inbox, device, p);

// His calendar on the site: the days ahead as the calendar specialist hands them to Cain's link, and the sealed
// parcel the link makes of them for his added devices. Shared by the link (Bun), the Worker and the app.
//
// It is not part of the signed snapshot: one parcel, replaced whole, at an address of its own (/calendar), so a
// paused feed never ages his calendar and a new field here is no new snapshot version.
// Sealed as his talk is (talk.ts): one new content key a parcel, wrapped for each added device by ECDH between
// the Pi's inbox key and that device's box key, so opening it also proves the Pi made it. Its own HKDF info and
// associated data, so no talk entry opens as a calendar or the other way round. What the Worker sees
// is listed in surface/README.md (His calendar): never a title, a place or a time of his.
import { canonical, isPlainObject } from "./canonical";
import { instant } from "./instant";
import { agreed, b64Bytes, enc, exactly, isB64, isIv, jsonOf, KEYS_MAX, openWith, own, randomBytes, sealWith, WRAP_FIELDS } from "./talk";
import { isDeviceId, isNonce } from "./v6";

export const CALENDAR_V = 1;
export const PURPOSE_CALENDAR = "heycain-calendar";
const INFO_CALENDAR = "heycain-calendar v1";
// First in the bytes an upload's signature covers. The same key signs the snapshot, whose bytes start with "{".
const SIGNED_AS = "heycain-calendar-upload v1\n";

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
  o?: string; // a drive's or a school run's: the k of the event it is for, when that is in the parcel
  // How many minutes before it his own calendar alerts him: of several pop-ups the nearest its start, and his calendar's
  // usual one where the event has none of its own. null: he chose none. Left out: not known. Never without read.alerts.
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
  remind?: true; // reminders are really on at home: only then does a device show one. Never the sender's word: the link's, once the site has said so
}
const DAYS_FIELDS = ["v", "made", "tz", "from", "to", "read", "events", "work", "remind"] as const;
const READ_FIELDS = ["me", "family", "work"] as const;
const ALERT_MAX_MIN = 28 * 24 * 60; // Google's most
const EVENT_FIELDS = ["k", "t", "s", "e", "c", "p", "r", "g", "o", "a"] as const;

const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const isMoment = (v: unknown): v is string => typeof v === "string" && MOMENT.test(v) && !Number.isNaN(instant(v));
export const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(instant(`${v}T00:00:00Z`));
export const momentOf = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
// ASCII, so every language sorts it alike.
const isKey = (v: unknown): v is string => typeof v === "string" && v.length <= EVENT_KEY_MAX && /^[A-Za-z0-9_-]+$/.test(v);
const isLine = (v: unknown, max: number): v is string => typeof v === "string" && !!v.trim() && Array.from(v).length <= max && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(v);
const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
// The day a moment falls on at home, or null when no engine here knows the zone.
function dayAt(tz: unknown): ((moment: string) => string) | null {
  if (typeof tz !== "string" || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(tz)) return null;
  try {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    return (moment) => {
      const p = Object.fromEntries(f.formatToParts(instant(moment)).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day}`;
    };
  } catch {
    return null;
  }
}

function eventProblem(e: unknown): string | null {
  if (!isPlainObject(e)) return "not an event";
  if (!isKey(e.k)) return "k: not a short key";
  if (!isLine(e.t, EVENT_TITLE_MAX)) return `t: not one line of at most ${EVENT_TITLE_MAX} characters`;
  if (!(CALENDARS as readonly unknown[]).includes(e.c)) return "c: not a calendar the page knows";
  if (isDay(e.s) ? !isDay(e.e) || e.e <= e.s : !isMoment(e.s) || !isMoment(e.e) || e.e < e.s) return "s, e: not two moments or two days in order";
  if (e.p !== undefined && !isLine(e.p, PLACE_MAX)) return `p: not one line of at most ${PLACE_MAX} characters`;
  for (const k of ["r", "g"] as const) if (e[k] !== undefined && e[k] !== true) return `${k}: not true or left out`;
  if (e.o !== undefined && !isKey(e.o)) return "o: not a short key";
  if (e.a !== undefined && e.a !== null && !(Number.isInteger(e.a) && (e.a as number) >= 0 && (e.a as number) <= ALERT_MAX_MIN)) return "a: not whole minutes up to four weeks, or null";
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
    if (x.a !== undefined && read.alerts == null) return `events[${i}]: a: his reminder settings weren't read`;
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
  return { ...pick(d, DAYS_FIELDS), read: pick(d.read, [...READ_FIELDS, "alerts"]), events: d.events.map((e) => pick(e, EVENT_FIELDS)) };
}

// --- the parcel ---------------------------------------------------------------------------------------

export interface Parcel {
  v: typeof CALENDAR_V;
  purpose: typeof PURPOSE_CALENDAR;
  at: string; // the body's own `made`, said in the open: an older one never replaces a newer. Sealed with the body too, so
  // a page left with an old parcel can always show its true age
  n: number; // when it was sealed, in milliseconds, never before `at` and always past the one before: none goes up twice
  id: string; // 16 random bytes, hex: new each parcel
  iv: string;
  ct: string; // AES-GCM of the padded body under the content key; associated data {v, purpose, at, n, id}
  keys: Record<string, { iv: string; wrapped: string }>; // device id -> the content key sealed for that device
}
export const PARCEL_FIELDS = ["v", "purpose", "at", "n", "id", "iv", "ct", "keys"] as const;

// What the link uploads: the parcel, signed with the key that signs the snapshot. The Worker takes no other, so the
// push token alone can't put an old or a made-up parcel in its place and freeze his calendar.
export interface SignedParcel {
  parcel: Parcel;
  key_id: string;
  sig: string; // Ed25519 over parcelBytes, base64
}
export const parcelBytes = (parcel: Parcel, key_id: string): Uint8Array => enc.encode(SIGNED_AS + canonical({ key_id, parcel }));
// GET /calendar names the device that asks. One that isn't among the parcel's devices is told so (410, this error): it
// was removed, or hasn't sent its box key yet, and the page wipes the copy it keeps.
export const DEVICE_HEADER = "x-surface-device";
export const NOT_A_DEVICE = "not a device";

const CT_MAX = Math.ceil((DAYS_BYTES_MAX + 16) / 3) * 4;
export function parcelProblem(p: unknown): string | null {
  if (!isPlainObject(p) || !exactly(p, PARCEL_FIELDS)) return "not exactly a calendar parcel's fields";
  if (p.v !== CALENDAR_V || p.purpose !== PURPOSE_CALENDAR) return "not a version 1 calendar parcel";
  if (!isMoment(p.at)) return "at: not a moment";
  if (!Number.isSafeInteger(p.n) || (p.n as number) < 1) return "n: not a whole number from 1";
  if (!isNonce(p.id)) return "id: not 32 hex digits";
  if (!isIv(p.iv)) return "iv: not 12 bytes";
  if (!isB64(p.ct, CT_MAX)) return "ct: not sealed text of a calendar's size";
  const k = p.keys;
  if (!isPlainObject(k) || Object.keys(k).length > KEYS_MAX) return `keys: not at most ${KEYS_MAX} devices`;
  for (const [dev, w] of Object.entries(k)) {
    if (!isDeviceId(dev)) return "keys: not keyed by device id";
    if (!isPlainObject(w) || !exactly(w, WRAP_FIELDS) || !isIv(w.iv) || !b64Bytes(w.wrapped, 48)) return "keys: not a sealed content key";
  }
  return null;
}

type Head = Pick<Parcel, "at" | "n" | "id">;
const head = (p: Head) => ({ v: CALENDAR_V, purpose: PURPOSE_CALENDAR, at: p.at, n: p.n, id: p.id });
const bodyAad = (p: Head) => enc.encode(canonical(head(p)));
const keyAad = (p: Head, device: string) => enc.encode(canonical({ ...head(p), device }));

// The body's bytes with spaces after them up to the next whole step, which JSON reads past.
export function padded(d: DaysAhead): Uint8Array {
  const plain = enc.encode(canonical(d));
  if (plain.length > DAYS_BYTES_MAX) throw new Error(`the days ahead are over ${DAYS_BYTES_MAX} bytes`);
  const out = new Uint8Array(Math.ceil(plain.length / PAD_STEP) * PAD_STEP).fill(0x20);
  out.set(plain);
  return out;
}

// Seals the days for exactly the devices in `boxes` (id -> raw box public key). A device not in it can't open this parcel
// or any later one. `n`: past every one sealed before. Throws, naming no title, on days no device would take, days made
// after `n`, or more devices than a parcel may hold: a device is never left out quietly.
export async function sealCalendar(inboxPriv: CryptoKey, days: DaysAhead, boxes: Record<string, string>, n = Date.now()): Promise<Parcel> {
  const wrong = daysProblem(days) ?? (Date.parse(days.made) > n ? "made: after it is sealed" : null);
  if (wrong) throw new Error(wrong);
  const devices = Object.keys(boxes).sort();
  if (devices.length > KEYS_MAX) throw new Error(`more than ${KEYS_MAX} devices`);
  const h = { at: days.made, n, id: Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, "0")).join("") };
  const raw = randomBytes(32);
  const ck = await crypto.subtle.importKey("raw", own(raw), "AES-GCM", false, ["encrypt"]);
  const { iv, ct } = await sealWith(ck, padded(onlyKnown(days)), bodyAad(h));
  const keys: Parcel["keys"] = {};
  for (const device of devices) {
    const wk = await agreed(inboxPriv, boxes[device], enc.encode(h.id), INFO_CALENDAR);
    const w = await sealWith(wk, raw, keyAad(h, device));
    keys[device] = { iv: w.iv, wrapped: w.ct };
  }
  return { ...head(h), iv, ct, keys } as Parcel;
}

// Opens a parcel on a device. `inbox` is the Pi's key from the signed snapshot (talk.inbox), never from the parcel.
// "not-for-this-device": this device isn't among its keys (not added yet, or removed). "unreadable": it is, but it
// doesn't open or isn't days ahead.
export async function openCalendar(boxPriv: CryptoKey, inbox: string, device: string, p: Parcel): Promise<DaysAhead | "not-for-this-device" | "unreadable"> {
  try {
    if (parcelProblem(p)) return "unreadable";
    if (!Object.hasOwn(p.keys, device)) return "not-for-this-device";
    const w = p.keys[device];
    const wk = await agreed(boxPriv, inbox, enc.encode(p.id), INFO_CALENDAR);
    const raw = await openWith(wk, w.iv, w.wrapped, keyAad(p, device));
    if (!raw || raw.length !== 32) return "unreadable";
    const ck = await crypto.subtle.importKey("raw", own(raw), "AES-GCM", false, ["decrypt"]);
    const body = jsonOf(await openWith(ck, p.iv, p.ct, bodyAad(p)));
    if (daysProblem(body) || (body as DaysAhead).made !== p.at) return "unreadable";
    return body as DaysAhead;
  } catch {
    return "unreadable";
  }
}

// Whether `next` may take the place of `held`; the Worker and the device both ask it. Its number must be higher, so one
// sent again never does, and its days no older. The same days may be sealed again (`at` equal), on purpose: that is how
// a device he removed drops out, once the site has taken it.
export const replaces = (next: Pick<Parcel, "at" | "n">, held: Pick<Parcel, "at" | "n"> | null | undefined): boolean =>
  !held || (next.n > held.n && next.at >= held.at);

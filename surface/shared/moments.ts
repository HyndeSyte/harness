// Reminders on his phone, the part the house and the site agree on: the list of minutes at which a reminder is due,
// as Cain's link hands it to the Worker beside each calendar parcel, and the word a device sends back once it has
// shown one. Shared by the link (Bun), the Worker and the app.
//
// The list is all the Worker is ever given of a reminder: whole minutes since 1970, in pairs, when to alert and when
// the event it is for starts. No key, title, place, calendar or kind, and no time zone. The start is there for one
// reason: a reminder is of no use once its event has begun, so the Worker stops trying and a push service stops
// holding it then. It is not part of the signed snapshot or of the sealed parcel: one list, replaced whole.
import { isMoment } from "./calendar";
import { canonical, isPlainObject } from "./canonical";
import { isDeviceId } from "./v6";

export const MOMENTS_V = 1;
export const MOMENTS_MAX = 400;
export const MOMENTS_BYTES_MAX = 16 * 1024; // the whole signed upload, as JSON
// The list reaches this far ahead of when it was made, and a list older than this fires nothing: with home silent
// for a week, nothing it once said is trusted.
export const MOMENTS_AHEAD_MIN = 7 * 24 * 60;
// An alert is never further before its event than this (a reminder four weeks ahead is the calendar's own most).
export const LEAD_MAX_MIN = 28 * 24 * 60;
export const MOMENTS_PATH = "/calendar/moments";
export const SHOWN_PATH = "/alerts/shown";
// First in the bytes an upload's signature covers. The same key signs the snapshot (bytes that start with "{") and
// the calendar's parcel (its own prefix), so none of the three passes for another.
const SIGNED_AS = "heycain-moments-upload v1\n";

// off: reminders are not switched on; the list is empty and nothing is counted. dry: the Worker counts what it
// would have sent and sends nothing. on: it sends, each pair when its minute comes. Those three are the standing
// list, which a Worker that holds one (HELD in the PUT's answer) keeps in place of the last. now: not a list to
// keep but an order, "these are due, alert the devices at once", which the link sends at a reminder's minute to a
// Worker that holds no list; nothing of it is kept.
export const STATES = ["off", "dry", "on", "now"] as const;
export type Moment = [at: number, start: number]; // minutes since 1970: the alert, and its event's start
export interface Moments {
  v: typeof MOMENTS_V;
  made: string; // when the link put the list together: a moment, UTC to the second
  state: (typeof STATES)[number];
  moments: Moment[]; // by `at`, rising, no minute twice: two events due in one minute are one pair, the later start
}
export interface SignedMoments {
  list: Moments;
  key_id: string;
  sig: string; // Ed25519 over momentsBytes, base64
}
export const momentsBytes = (list: Moments, key_id: string): Uint8Array => new TextEncoder().encode(SIGNED_AS + canonical({ key_id, list }));
export const minuteOf = (ms: number) => Math.floor(ms / 60_000);

const isMinute = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
// What is wrong with a list, or null. Exactly these fields: a field nobody decided on is refused, not kept.
export function momentsProblem(d: unknown): string | null {
  if (!isPlainObject(d) || Object.keys(d).sort().join() !== "made,moments,state,v") return "not exactly a moments list's fields";
  if (d.v !== MOMENTS_V) return "v: not version 1";
  if (!isMoment(d.made)) return "made: not a moment";
  if (!STATES.some((s) => s === d.state)) return "state: not off, dry, on or now";
  if (!Array.isArray(d.moments) || d.moments.length > MOMENTS_MAX) return `moments: not at most ${MOMENTS_MAX}`;
  if (d.state === "off" && d.moments.length) return "moments: not empty while off";
  const made = minuteOf(Date.parse(d.made));
  if (d.state === "now" && !d.moments.length) return "moments: none to alert about now";
  let last = 0;
  for (const [i, p] of d.moments.entries()) {
    if (!Array.isArray(p) || p.length !== 2 || !isMinute(p[0]) || !isMinute(p[1])) return `moments[${i}]: not a pair of minutes`;
    if (p[0] <= last) return `moments[${i}]: not after the one before`;
    if (p[1] < p[0] || p[1] - p[0] > LEAD_MAX_MIN) return `moments[${i}]: not an alert up to four weeks before its start`;
    if (p[0] > made + MOMENTS_AHEAD_MIN) return `moments[${i}]: more than 7 days ahead`;
    if (d.state === "now" && p[0] > made) return `moments[${i}]: not due yet, in an order to alert now`;
    last = p[0];
  }
  return null;
}
// A list made over 7 days ago, or more than 5 minutes ahead of this clock, fires nothing.
export const stale = (list: Pick<Moments, "made">, nowMs: number) => nowMs - Date.parse(list.made) > MOMENTS_AHEAD_MIN * 60_000 || Date.parse(list.made) - nowMs > 5 * 60_000;

// A device's word that it showed a reminder: POST SHOWN_PATH. `m` is the alert's minute, as the list had it. `late`:
// it was shown after its event had started. The link reads them back (GET SHOWN_PATH?since=<milliseconds>) as
// ShownRow, with no device: all the house needs is that some device showed it.
export interface Shown {
  device: string; // this device's id, as on every sealed read (x-surface-device)
  m: number;
  late: boolean;
}
export interface ShownRow {
  m: number;
  late: boolean;
  at: number; // when the Worker took it, in milliseconds
}
export const SHOWN_MAX = 200;
// The PUT's answer, 200: whether the Worker holds a standing list (false: it took nothing, and the link sends an
// order at each reminder's minute), and for an order how many devices alerts are on for and how many of their push
// services took it. With taken below devices the link may send the order again, at 1 and at 5 minutes and not once
// the event has started: a phone shows one reminder once however many pushes bring it.
export interface MomentsAnswer {
  held: boolean;
  devices?: number;
  taken?: number;
}
export function shownProblem(d: unknown): string | null {
  if (!isPlainObject(d) || Object.keys(d).sort().join() !== "device,late,m") return "not exactly a shown word's fields";
  if (!isDeviceId(d.device)) return "device: not a device's id";
  if (!isMinute(d.m)) return "m: not a minute";
  return typeof d.late === "boolean" ? null : "late: not true or false";
}

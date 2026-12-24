// Reminders on his phone, the part the house and the site agree on: the list of minutes at which a reminder is due,
// as Cain's link hands it to the Worker beside each calendar parcel, and the word a device sends back once it has
// shown one. Shared by the link (Bun), the Worker and the app.
//
// The list is all the Worker is ever given of a reminder: whole minutes since 1970, in pairs, when to alert and when
// the event it is for starts. No key, title, place, calendar or kind, and no time zone. The start is there for one
// reason: a reminder is of no use once its event has begun, so the Worker stops trying and a push service stops
// holding it then. It is not part of the signed snapshot or of the sealed parcel: one list, replaced whole.
//
// One question, asked the same way by both halves: `acceptable(list, now, held)`. The link asks it of a list before
// it goes, the Worker of one that came; whatever it doesn't allow is refused, never mended. A minute is what a
// reminder is known by: one that has fired (Held.fired) doesn't fire again, whatever list or order brings it.
import { isMoment } from "./calendar";
import { canonical, isPlainObject } from "./canonical";

export const MOMENTS_V = 1;
export const MOMENTS_MAX = 400;
export const MOMENTS_BYTES_MAX = 16 * 1024; // the whole signed upload, as JSON
// Nothing in a list, an alert or a start, is further ahead of when it was made than this (a later start is given as
// this far ahead), and a list older than this fires nothing: with home silent for a week, it isn't trusted.
export const MOMENTS_AHEAD_MIN = 7 * 24 * 60;
// An alert is never further before its event than this (a reminder four weeks ahead is the calendar's own most).
export const LEAD_MAX_MIN = 28 * 24 * 60;
// A reminder still goes this long after its minute while its event hasn't begun: an event moved close, a site that was
// away. Then it is given up. A list or an order comes within NEAR_MIN of the clock it is read by.
export const LATE_MIN = 20;
export const NEAR_MIN = 5;
export const MOMENTS_PATH = "/calendar/moments";
export const SHOWN_PATH = "/alerts/shown";
// First in the bytes an upload's signature covers. The same key signs the snapshot (bytes that start with "{") and
// the calendar's parcel (its own prefix), so none of the three passes for another.
const SIGNED_AS = "heycain-moments-upload v1\n";

// off: reminders are not switched on; the list is empty and nothing is counted. dry: the Worker counts what it
// would have sent and sends nothing. on: it sends, each pair when its minute comes. Those three are the standing
// list, which a Worker that holds one (`held` in the PUT's answer) keeps in place of the last, from the minute it was
// made in: a list never brings back a minute already past. now: not a list to keep but an order, "these are due,
// alert the devices at once", for a Worker that holds no list and for a minute past when the list was made. An order
// is taken only while the last standing list said on, so nothing goes in a dry run.
export const STATES = ["off", "dry", "on", "now"] as const;
export type Moment = [at: number, start: number]; // minutes since 1970: the alert, and its event's start
export interface Moments {
  v: typeof MOMENTS_V;
  made: string; // when the link put the list together: a moment, UTC to the second
  state: (typeof STATES)[number];
  moments: Moment[]; // by `at`, rising, no minute twice: two events due in one minute are one pair, the earlier start
}
export interface SignedMoments {
  list: Moments;
  key_id: string;
  sig: string; // Ed25519 over momentsBytes, base64
}
export const momentsBytes = (list: Moments, key_id: string): Uint8Array => new TextEncoder().encode(SIGNED_AS + canonical({ key_id, list }));
export const minuteOf = (ms: number) => Math.floor(ms / 60_000);

const isMinute = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
// Whether a pair's event has begun by minute `m`. An alert set for the start itself may still go in that minute.
export const begun = ([at, start]: Moment, m: number) => start < m || (start === m && at < m);
// What is wrong with a list by itself, or null. Exactly these fields: a field nobody decided on is refused, not kept.
export function momentsProblem(d: unknown): string | null {
  if (!isPlainObject(d) || Object.keys(d).sort().join() !== "made,moments,state,v") return "not exactly a moments list's fields";
  if (d.v !== MOMENTS_V) return "v: not version 1";
  if (!isMoment(d.made)) return "made: not a moment";
  if (!STATES.some((s) => s === d.state)) return "state: not off, dry, on or now";
  if (!Array.isArray(d.moments) || d.moments.length > MOMENTS_MAX) return `moments: not at most ${MOMENTS_MAX}`;
  if (d.state === "off" && d.moments.length) return "moments: not empty while off";
  if (d.state === "now" && !d.moments.length) return "moments: none to alert about now";
  const made = minuteOf(Date.parse(d.made)), now = d.state === "now";
  let last = 0;
  for (const [i, p] of d.moments.entries()) {
    if (!Array.isArray(p) || p.length !== 2 || !isMinute(p[0]) || !isMinute(p[1])) return `moments[${i}]: not a pair of minutes`;
    const [at, start] = p;
    if (at <= last) return `moments[${i}]: not after the one before`;
    if (start < at) return `moments[${i}]: not an alert before its start`;
    if (begun([at, start], made)) return `moments[${i}]: its event had begun`;
    if (start > made + MOMENTS_AHEAD_MIN) return `moments[${i}]: more than 7 days ahead`;
    if (now ? at > made : at < made) return `moments[${i}]: ${now ? "not due yet, in an order to alert now" : "past when the list was made"}`;
    if (at < made - LATE_MIN) return `moments[${i}]: over ${LATE_MIN} minutes late`;
    last = at;
  }
  return null;
}

// What the receiver keeps, whether or not it holds a list, and also after off: the newest `made` it took, a list's or
// an order's; what the last standing list said; and the pairs that fired, each until half an hour after its start
// (by then nothing that could bring it is taken). The link keeps the same of what it sent.
export interface Held {
  made: string;
  state: "off" | "dry" | "on";
  fired: Moment[];
}
export const FIRED_MIN = 30;
export interface Refusal {
  status: 400 | 409; // 409: right by itself, and not to be taken after what is held
  error: string;
}
// Whether a list or an order may be taken, by the clock and by what is held (null: nothing yet): null, or why not.
// Lists and orders are one line in time, so one sent again, held back or replayed is refused, whatever it says.
export function acceptable(list: unknown, now: number, held: Held | null): Refusal | null {
  const error = momentsProblem(list);
  if (error) return { status: 400, error };
  const { made, state } = list as Moments;
  if (Math.abs(Date.parse(made) - now) > NEAR_MIN * 60_000) return { status: 400, error: `made: not within ${NEAR_MIN} minutes of the clock` };
  if (held && Date.parse(made) <= Date.parse(held.made)) return { status: 409, error: "made: not later than the last one taken" };
  return state === "now" && held?.state !== "on" ? { status: 409, error: "state: an order, and reminders were not last said to be on" } : null;
}
// Of a list or an order that was taken, the pairs to fire at this moment: come, not over LATE_MIN ago, the event not
// begun, and their minute not fired before.
export const dueNow = (moments: readonly Moment[], now: number, fired: readonly Moment[]): Moment[] => {
  const m = minuteOf(now);
  return moments.filter((p) => p[0] <= m && p[0] >= m - LATE_MIN && !begun(p, m) && !fired.some((f) => f[0] === p[0]));
};
// A list made over 7 days ago, or more than 5 minutes ahead of this clock, fires nothing.
export const stale = (list: Pick<Moments, "made">, nowMs: number) => nowMs - Date.parse(list.made) > MOMENTS_AHEAD_MIN * 60_000 || Date.parse(list.made) - nowMs > 5 * 60_000;

// A device's word that it showed a reminder: POST SHOWN_PATH. `m` is the alert's minute, as the list had it, and is
// taken only for a minute that fired. `late`: it was shown after its event had started. It names no device: the house
// needs only that one showed it, and a name in the body would be no proof of which. The link reads them back (GET
// SHOWN_PATH?since=<milliseconds>) as ShownRow.
export interface Shown {
  m: number;
  late: boolean;
}
export interface ShownRow extends Shown {
  at: number; // when the Worker took it, in minutes since 1970
}
export const SHOWN_MAX = 200;
// The PUT's answer, 200: whether the Worker holds a standing list. False: it kept only what Held has, and the link
// sends an order at each reminder's minute. A push that a push service didn't take is the Worker's to send again.
export interface MomentsAnswer {
  held: boolean;
}
export function shownProblem(d: unknown, fired: readonly Moment[]): string | null {
  if (!isPlainObject(d) || Object.keys(d).sort().join() !== "late,m") return "not exactly a shown word's fields";
  if (!isMinute(d.m)) return "m: not a minute";
  if (typeof d.late !== "boolean") return "late: not true or false";
  return fired.some((f) => f[0] === d.m) ? null : "m: no reminder went at that minute";
}

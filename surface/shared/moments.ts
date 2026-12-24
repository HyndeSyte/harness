// Reminders on his phone, the part the house and the site agree on: the list of minutes at which a reminder is due,
// as Cain's link hands it to the Worker beside each calendar parcel, and the word a device sends back once it has
// shown one. Shared by the link (Bun), the Worker and the app.
//
// The list is all the Worker is ever given of a reminder: whole minutes since 1970, in pairs, when to alert and when
// the event it is for starts. No key, title, place, calendar or kind, and no time zone. The start is there for one
// reason: a reminder is of no use once its event has begun, so the Worker stops trying and a push service stops
// holding it then. It is not part of the signed snapshot or of the sealed parcel: one list, replaced whole.
//
// Two rules carry the rest. Which list is newer is said by its number `n` alone, which only goes up and is signed; no
// clock is ever held against another one to decide it. And a clock is read for one thing, whether a reminder is due:
// by the Worker's own, when it fires. So a list is refused for what it is, never for when it came, and a pair in it
// that is too late or whose event has begun is no fault: it never fires (dueNow).
import { canonical, isPlainObject } from "./canonical";

export const MOMENTS_V = 1;
export const MOMENTS_MAX = 400;
export const MOMENTS_BYTES_MAX = 16 * 1024; // the whole signed upload, as JSON
// The link puts in the alerts of the next 7 days. The Worker takes a day more, for clocks that differ; an alert further
// off than that comes from a clock gone wrong, and the list is refused so the one it would replace stays.
export const MOMENTS_AHEAD_MIN = 7 * 24 * 60;
// A start is said as at most a day after its alert: no push is held longer, and it is all the Worker needs. Counted
// from the alert, not from when the list was made, so a pair is the same pair in every list.
export const START_MAX_MIN = 24 * 60;
// A reminder still goes this long after its minute while its event hasn't begun: an event moved close, a site that was
// away, a list replaced in the very minute. Then it is given up.
export const LATE_MIN = 20;
export const MOMENTS_PATH = "/calendar/moments";
export const SHOWN_PATH = "/alerts/shown";
// First in the bytes an upload's signature covers. The same key signs the snapshot (bytes that start with "{") and
// the calendar's parcel (its own prefix), so none of the three passes for another.
const SIGNED_AS = "heycain-moments-upload v1\n";

// off: reminders are not switched on; the list is empty and nothing is counted. dry: the Worker counts what it
// would have sent and sends nothing (one that holds no list sees no minutes in a dry run: the link alone counts then).
// on: it sends, each pair when its minute comes by the Worker's clock.
// There is one kind of list and no order apart from it: every list is whole and replaces the last, so what it leaves
// out is cancelled, and it carries the late window too (momentsOf), so replacing one never loses a reminder that has
// just come due. To a Worker that holds no list (`held` in the PUT's answer) the link sends it again in each
// reminder's minute, with only what is due then; from it the Worker keeps what comes within LATE_MIN (toKeep).
export const STATES = ["off", "dry", "on"] as const;
export type Moment = [at: number, start: number]; // minutes since 1970: the alert, and its event's start
export interface Moments {
  v: typeof MOMENTS_V;
  // The list's number, from 1. Each try to send one takes the next, whether or not the last was answered. The link
  // writes it down (the number and nothing else) before it sends, so none is used twice, over a restart either: a list
  // that never arrived may still come later, and must be older than the off that followed it.
  n: number;
  state: (typeof STATES)[number];
  moments: Moment[]; // by `at`, then `start`, rising, no pair twice
}
export interface SignedMoments {
  list: Moments;
  key_id: string;
  sig: string; // Ed25519 over momentsBytes, base64
}
export const momentsBytes = (list: Moments, key_id: string): Uint8Array => new TextEncoder().encode(SIGNED_AS + canonical({ key_id, list }));
export const minuteOf = (ms: number) => Math.floor(ms / 60_000);

// A whole number from 1: a minute, or a list's number.
const isMinute = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
// Whether a pair's event has begun by minute `m`. An alert set for the start itself may still go in that minute.
export const begun = ([at, start]: Moment, m: number) => start < m || (start === m && at < m);
// What is wrong with a list by itself, or null. Exactly these fields: a field nobody decided on is refused, not kept.
export function momentsProblem(d: unknown): string | null {
  if (!isPlainObject(d) || Object.keys(d).sort().join() !== "moments,n,state,v") return "not exactly a moments list's fields";
  if (d.v !== MOMENTS_V) return "v: not version 1";
  if (!isMinute(d.n)) return "n: not a whole number from 1";
  if (!STATES.some((s) => s === d.state)) return "state: not off, dry or on";
  if (!Array.isArray(d.moments) || d.moments.length > MOMENTS_MAX) return `moments: not at most ${MOMENTS_MAX}`;
  if (d.state === "off" && d.moments.length) return "moments: not empty while off";
  let last: Moment = [0, 0];
  for (const [i, p] of d.moments.entries()) {
    if (!Array.isArray(p) || p.length !== 2 || !isMinute(p[0]) || !isMinute(p[1])) return `moments[${i}]: not a pair of minutes`;
    if (order(p as Moment, last) <= 0) return `moments[${i}]: not after the one before`;
    if (p[1] < p[0] || p[1] > p[0] + START_MAX_MIN) return `moments[${i}]: its start is before the alert, or over a day after it`;
    last = p as Moment;
  }
  return null;
}
const order = (a: Moment, b: Moment) => a[0] - b[0] || a[1] - b[1];
const has = (l: readonly Moment[], p: Moment) => l.some((x) => order(x, p) === 0);
// The pairs of a list as the link makes it: due up to 7 days ahead, the nearest first when there are too many, and twice
// LATE_MIN back, begun or not. What is too late or has begun is not the link's clock to say but the Worker's (dueNow).
// The link leaves out what came due while reminders were not on.
export function momentsOf(due: readonly { at: number; start: number }[], now: number): Moment[] {
  const m = minuteOf(now), out: Moment[] = [];
  const pairs = due.filter((d) => d.at >= m - 2 * LATE_MIN && d.at <= m + MOMENTS_AHEAD_MIN).map((d): Moment => [d.at, Math.min(d.start, d.at + START_MAX_MIN)]);
  for (const p of pairs.sort(order)) if (!has(out.slice(-1), p)) out.push(p);
  return out.slice(0, MOMENTS_MAX);
}

// What the Worker keeps whether or not it holds the list, and also after off: the number and the state of the last list
// it took, and the pairs that fired, each for two days after its minute, which is a day past any start it can have.
// Asking `acceptable` and keeping what `taken` gives is one step under the store's lock, and so are dueNow and adding
// its pairs to `fired`, which comes before the push goes: else two at once could both pass.
export interface Held {
  n: number;
  state: Moments["state"];
  fired: Moment[];
}
export const FIRED_MIN = 2 * 24 * 60;
export interface Refusal {
  status: 400 | 409; // 409: right by itself, and not newer than what is held
  error: string;
  // With 409, the number held. The link sends its list again at once with the next one, never drops it, off least of
  // all. That is also how a link that lost its number, and counts from 1, finds its place.
  n?: number;
}
// The one question asked of every list (held is null: nothing yet). Off wins a tie, since a lost off is the worse fault.
export function acceptable(list: unknown, now: number, held: Held | null): Refusal | null {
  const error = momentsProblem(list);
  if (error) return { status: 400, error };
  const { n, state, moments } = list as Moments;
  if (moments.length && moments[moments.length - 1][0] > minuteOf(now) + MOMENTS_AHEAD_MIN + 24 * 60) return { status: 400, error: "moments: more than 8 days ahead" };
  return held && (n < held.n || (n === held.n && state !== "off")) ? { status: 409, error: "n: not after the last one taken", n: held.n } : null;
}
export const taken = ({ n, state }: Moments, now: number, held: Held | null): Held => ({ n, state, fired: (held?.fired ?? []).filter((p) => p[0] >= minuteOf(now) - FIRED_MIN) });
// The pairs of a list the Worker keeps: all when it holds lists, else only what comes due within LATE_MIN, which is
// what a link whose clock is ahead has sent early.
export const toKeep = (moments: readonly Moment[], now: number, hold: boolean): Moment[] => moments.filter((p) => hold || p[0] <= minuteOf(now) + LATE_MIN);
// The pairs to fire at this moment: come, not over LATE_MIN ago, the event not begun, and not fired before. The pair is
// what a reminder is known by, so a second event in a minute that has fired still goes. Dry, they are only counted.
export const dueNow = (moments: readonly Moment[], now: number, fired: readonly Moment[]): Moment[] => {
  const m = minuteOf(now);
  return moments.filter((p) => p[0] <= m && p[0] >= m - LATE_MIN && !begun(p, m) && !has(fired, p));
};

// A device's word that it showed a reminder: POST SHOWN_PATH. `m` is the alert's minute, as the list had it, and is
// taken only for a minute that fired. `late`: it was shown after its event had started. It names no device: the house
// needs only that one showed it, and a name in the body would be no proof of which. The Worker keeps the first word for
// a minute, and the link reads them back (GET SHOWN_PATH?since=<minute>) as ShownRow. All in minutes since 1970.
export interface Shown {
  m: number;
  late: boolean;
}
export interface ShownRow extends Shown {
  at: number; // when the Worker took it
}
export const SHOWN_MAX = 200;
// The PUT's answer, 200: whether the Worker holds the list. False: the link sends it again in each reminder's minute. A
// push that a push service didn't take is the Worker's to send again. A refusal answers Refusal's `error` and `n`.
export interface MomentsAnswer {
  held: boolean;
}
export function shownProblem(d: unknown, fired: readonly Moment[]): string | null {
  if (!isPlainObject(d) || Object.keys(d).sort().join() !== "late,m") return "not exactly a shown word's fields";
  if (!isMinute(d.m)) return "m: not a minute";
  if (typeof d.late !== "boolean") return "late: not true or false";
  return fired.some((f) => f[0] === d.m) ? null : "m: no reminder went at that minute";
}

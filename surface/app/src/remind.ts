// What a push shows, worked out on the phone itself: a push carries nothing, so the service worker (public/sw.js, with
// this file built into it by scripts/make-sw.mjs) looks at what the phone holds. A reminder is worded from this device's
// own sealed copy of his calendar, fetched as the push comes, by the one rule that says when each is due (shared/due.ts),
// which the house counts by too. Nothing leaves here but the two minutes of each reminder that was shown, to the site.
import { DEVICE_HEADER, openCalendar, replaces, type DayEvent, type DaysAhead, type Parcel } from "../../shared/calendar";
import { dueOf, type Due } from "../../shared/due";
import { closed, closes, dueNow, minuteOf, type Moment, momentsOf, SHOWN_PAIRS_MAX, SHOWN_PATH, type Shown } from "../../shared/moments";
import { type KeptCalendar, spent } from "./sealed-keep";

export interface Note {
  title: string;
  body?: string;
  tag: string; // one shown again under its tag takes the first one's place
  url: string; // what a tap opens
  quiet?: true; // no sound: it was shown here before
  marks?: [tag: string, p: Moment][]; // the reminders it shows, by name: its own, and others of its event due by now
}
export const QUESTION: Note = { title: "Cain has a question for you", tag: "question", url: "/question" };
// True whatever a push was for. Its tap looks for a question, and goes Home when there is none.
export const EITHER: Note = { title: "Cain has something for you. Open to see.", tag: "either", url: "/question" };
export const VAGUE: Note = { title: "Something on your calendar is coming up. Open to see.", tag: "reminder", url: "/days" };

// What this worker remembers, beside the device's keys and for that device alone: no word of his calendar, only which
// reminders it showed, by the event's own id and minutes, each until it is of no more use.
interface Memory {
  device: string | null;
  shown: [tag: string, until: number][];
  owed: [at: number, start: number, tries: number][]; // shown, and the site hasn't said it heard
  asked?: number; // how many alerts for questions the site had sent, when it was last asked
  on?: boolean; // whether his days said reminders are on, when they were last opened here
}
export interface Deps {
  now: () => number;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  address: () => Promise<string | null>; // this device's own push address
  // The keys' own store (IndexedDB "cain-answers", src/device.ts): "this", "calendar", and this file's "reminded". `change`
  // reads and writes in one step: undefined leaves what is there, null deletes it.
  get: (key: string) => Promise<unknown>;
  change: (key: string, next: (cur: unknown) => unknown) => Promise<void>;
}
const MEMORY = "reminded";
const MIN = 60_000;
const FRESH_MS = 20 * MIN; // a kept copy made this lately may name an event; in an older one it may have moved since
const FETCH_MS = 2000;
const STORE_MS = 1000;
const WORD_MS = 10_000;
const SHOWN_MAX = 100;
const TRIES_MAX = 5;
const STAY_MIN = 8; // the site may count a reminder this long after its event began

// Null when it failed or took too long.
const within = <T>(ms: number, work: Promise<T>): Promise<T | null> => Promise.race([work.catch(() => null), new Promise<null>((done) => setTimeout(() => done(null), ms))]);
// Undefined: nothing is there. Null: it couldn't be read.
const read = (d: Deps, key: string) => within(STORE_MS, d.get(key));
const change = <T>(d: Deps, key: string, next: (cur: T) => unknown) => within(STORE_MS, d.change(key, (v) => next(v as T)));
const ASK: RequestInit = { cache: "no-store", credentials: "same-origin", redirect: "error" };
const memoryOf = (v: unknown, device: string | null): Memory => {
  const m = v as Memory | null | undefined;
  return m && m.device === device ? m : { device, shown: [], owed: [] };
};
interface Device { id?: unknown; box?: { privateKey?: CryptoKey } }
const idOf = (dev: unknown) => (typeof (dev as Device | null)?.id === "string" ? ((dev as Device).id as string) : null);

const clock = (tz: string, minute: number) => new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(minute * MIN);
const tagOf = (x: Due) => `r:${x.key}:${x.at}:${x.end}`; // moved, by either minute, it is another
// The words for one due reminder, by the clock: before he must leave, once he must, and once it has started.
export function wordsOf(e: DayEvent, x: Due, tz: string, now: number): Note {
  const late = now >= x.start * MIN;
  const leave = x.leave === null ? "" : now >= x.leave * MIN ? "Leave now." : `Leave at ${clock(tz, x.leave)}.`;
  return { title: late ? `${e.t} started at ${clock(tz, x.start)}.` : `${e.t}, ${clock(tz, x.start)}`, body: leave ? `${leave}${e.p ? ` ${e.p}.` : ""}` : e.p, tag: tagOf(x), url: `/days#event=${x.key}` };
}

// His days as this device can open them now. came: fetched this moment. Else they are the kept ones. fresh: new enough to
// name an event by. A fetched parcel takes the place of the older one it was fetched beside, never of nothing: a copy
// wiped meanwhile stays wiped. It is wiped here too when the site says this isn't one of the devices, and emptied past its
// time (src/sealed-keep.ts), as the page does.
async function daysNow(d: Deps, id: string, box: CryptoKey): Promise<{ days: DaysAhead; came: boolean; fresh: boolean } | null> {
  const kept = (await read(d, "calendar")) as KeptCalendar | null | undefined;
  if (!kept || kept.device !== id) return null;
  const { inbox, parcel: held } = kept;
  const mine = (next: (cur: KeptCalendar) => KeptCalendar | null | undefined) => change<KeptCalendar | undefined>(d, "calendar", (cur) => (cur?.device === id && cur.inbox === inbox ? next(cur) : undefined));
  const opened = (p: Parcel) => openCalendar(box, inbox, id, p); // checks the parcel whole, and never throws
  const got: unknown = await within(FETCH_MS, d.fetch("/calendar", { ...ASK, headers: { [DEVICE_HEADER]: id } }).then((r) => (r.ok ? r.json() : r.status)));
  if (got === 410) return await mine(() => null), null;
  if (got && typeof got === "object") {
    const next = got as Parcel;
    const days = !spent(next.at) && (replaces(next, held) || next.n === held?.n) ? await opened(next) : null;
    if (days === "not-for-this-device") return await mine(() => null), null;
    if (days && typeof days === "object") {
      await mine((cur) => (replaces(next, cur.parcel) ? { ...cur, parcel: next } : undefined));
      return { days, came: true, fresh: true };
    }
  }
  if (!held) return null;
  if (spent(held.at)) return await mine((cur) => (cur.parcel && spent(cur.parcel.at) ? { ...cur, parcel: null } : undefined)), null;
  const days = await opened(held);
  return typeof days === "object" ? { days, came: false, fresh: d.now() - Date.parse(days.made) < FRESH_MS } : null;
}
// How many alerts for questions the site has sent (GET /alerts), or null: what tells a push for one from a reminder's.
const askedNow = async (d: Deps): Promise<number | null> => {
  const a = (await within(FETCH_MS, d.fetch("/alerts", ASK).then((r) => r.json()))) as { asked?: unknown } | null;
  return typeof a?.asked === "number" ? a.asked : null;
};

// What to show for the push that just came: never nothing, since a browser ends the alerts of a site that shows nothing.
// - Each reminder that is due and not yet shown here, named from days fetched now or made lately. One whose event moved
//   isn't in those days at this minute, so it is never named.
// - The question's words, only when the site has sent another question's alert since the last push; beside a reminder's if
//   one is due as well.
// - A reminder's push again, all of them shown here already: the last one in its place, in the words of now, with no sound.
// - The vague words for a reminder that can't be named, and when nothing tells which it is while reminders are on: to miss
//   an appointment is worse than to look once for nothing. These mark no reminder as shown: which one it was isn't known.
// - Else words that are true of either: reminders aren't on as far as is known here, or none is due in days fetched now. A
//   push known to be a reminder's opens his calendar all the same.
export async function decide(d: Deps): Promise<Note[]> {
  const now = d.now(), [dev, was] = await Promise.all([read(d, "this"), read(d, MEMORY)]);
  const id = idOf(dev), box = (dev as Device | null)?.box?.privateKey, mem = memoryOf(was, id);
  const [got, asked] = await Promise.all([id && box ? daysNow(d, id, box) : null, askedNow(d)]);
  const kind = asked === null || mem.asked === undefined || asked < mem.asked ? null : asked > mem.asked ? "question" : "reminder";
  const on = got ? got.days.remind === true : dev === null || was === null || mem.on === true;
  // With the device not read, nothing is written: what is remembered for it would be lost.
  if (dev !== null) await change(d, MEMORY, (v) => ({ ...memoryOf(v, id), ...(asked === null ? null : { asked }), ...(got ? { on } : null) }));

  // Due by now and still of use, by the same question the site asks (shared/moments.ts).
  const pairOf = (x: Due) => dueNow(momentsOf([x], now), now, []);
  const open = got && on ? dueOf(got.days.events).filter((x) => pairOf(x).length > 0) : [];
  const seenAt = (x: Due) => mem.shown.findIndex(([tag]) => tag === tagOf(x)), due = open.filter((x) => seenAt(x) < 0);
  const word = (x: Due, all: Due[]): Note[] =>
    got?.fresh ? got.days.events.filter((e) => e.k === x.key).map((e) => ({ ...wordsOf(e, x, got.days.tz, now), marks: all.flatMap((y) => pairOf(y).map((p): [string, Moment] => [tagOf(y), p])) })) : [];
  // One an event: the usual one when it is among them (it ends with its event's start), else the latest.
  const named = [...new Set(due.map((x) => x.key))].map((k) => due.filter((x) => x.key === k)).flatMap((all) => word(all.find((x) => x.end === x.start) ?? all[all.length - 1], all));
  if (named.length) return kind === "question" ? [...named, QUESTION] : named;
  if (kind === "question") return due.length ? [VAGUE, QUESTION] : [QUESTION];
  if (kind === "reminder" && (on || !got?.came)) {
    const last = open.sort((x, y) => seenAt(y) - seenAt(x)).slice(0, 1).flatMap((x) => word(x, [x]));
    return last.length ? last.map((n) => ({ ...n, quiet: true })) : [VAGUE];
  }
  return [kind === "reminder" ? { ...EITHER, url: VAGUE.url } : on && !got?.came ? VAGUE : EITHER];
}

// Once they are on the screen: each by its name is remembered, so it sounds once, and is owed to the site.
export async function noted(d: Deps, notes: readonly Note[]): Promise<void> {
  const marks = notes.flatMap((n) => n.marks ?? []);
  const dev = await read(d, "this"), id = idOf(dev), m = minuteOf(d.now());
  if (dev === null) return;
  await change(d, MEMORY, (v) => {
    const mem = memoryOf(v, id);
    const owes = new Map([...mem.owed, ...marks.map(([, [at, start]]): Memory["owed"][number] => [at, start, 0])].map((o) => [`${o[0]} ${o[1]}`, o]));
    return { ...mem, shown: [...mem.shown.filter(([tag, until]) => until > m && !marks.some(([t]) => t === tag)), ...marks.map(([tag, p]): [string, number] => [tag, closes(p)])].slice(-SHOWN_MAX), owed: [...owes.values()].slice(-SHOWN_PAIRS_MAX) };
  });
}

// What is owed, said to the site (POST /alerts/shown), at each push and each visit. Heard, or refused as wrong (400): said
// no more. Too early for it (409): again, a few times. No answer, or his sign-in ran out: kept, until the site counts it no
// longer.
export async function say(d: Deps): Promise<void> {
  const id = idOf(await read(d, "this")), m = minuteOf(d.now());
  const pairs = memoryOf(await read(d, MEMORY), id).owed.map(([at, start]): Moment => [at, start]);
  if (!pairs.length) return;
  const of = (p: readonly number[]) => pairs.some((q) => q[0] === p[0] && q[1] === p[1]);
  const live = pairs.filter((p) => !closed(p, m - STAY_MIN)), url = live.length ? await within(STORE_MS, d.address()) : null;
  const res = url ? await within(WORD_MS, d.fetch(SHOWN_PATH, { ...ASK, method: "POST", headers: { "content-type": "application/json", "x-surface-reset": "alerts/shown" }, body: JSON.stringify({ url, pairs: live } satisfies Shown) })) : null;
  const done = !!res && (res.ok || res.status === 400), early = res?.status === 409 ? 1 : 0;
  await change(d, MEMORY, (v) => {
    const mem = memoryOf(v, id);
    return { ...mem, owed: mem.owed.map(([at, start, n]): Memory["owed"][number] => [at, start, of([at, start]) ? n + early : n]).filter((o) => !closed([o[0], o[1]], m - STAY_MIN) && !(of(o) && (done || o[2] > TRIES_MAX))) };
  });
}

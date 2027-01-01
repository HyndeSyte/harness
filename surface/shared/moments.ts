// Reminders on his phone: what the house and the site agree on. The house (Cain's link) sends a signed list of the
// minutes at which a reminder is due; the site (the Worker and its store) sends a push when a minute comes. Shared by
// the link (Bun), the Worker and the app.
//
// The list is all the site is ever given of a reminder: whole minutes since 1970, in pairs, when to alert and when the
// event starts. No title, place, calendar, kind or time zone. The start is there so that nobody goes on trying to
// deliver a reminder whose event has begun. (One for a drive that is over well before its event has that drive's start.)
//
// Three rules carry it:
// 1. A list names the store it is for and has a number. The store's id is random and made with it, so a list signed for
//    a store that was emptied since is for nobody. Within a store the higher number is the newer list. No clock and no
//    key has a say in which list counts: any key the site knows signs, and a leaked one is retired in public-keys.txt.
// 2. The site's clock is the only one. Every answer says it, and the link reckons by it (siteNow). A house clock that
//    is wrong loses nothing; past SKEW_MIN it is a health item at home.
// 3. A pair fires once: it is written down as fired before its push goes.
//
// Known, and left so. Two events with the same alert minute and the same start are one pair, so one push. A site that
// dies between writing a pair down and pushing it loses that one, since once is the promise. A push already handed to a
// push service can still show after he turns reminders off. A site that holds the list goes on by it while the house
// can't be reached, off included: so home never calls it off before the site has said so (switchSays). A store put back
// from an older copy has its old id and state, and goes by them until the link's next list: whoever does that empties it.
// A house put back from a backup has its old word of the switch (below), and goes by it until the site answers.
// Turned on, or with a store that was emptied, the site gives at once each reminder whose minute is past and whose event
// hasn't begun: for a day after its minute (START_MAX_MIN), and in one push.
// While a store's number is ahead of the site's clock, for whatever reason, an off of an earlier run can still undo a newer
// on (numberFor), until the link's next list.
//
// The site's Worker ships before the home link: an answer without the site's own state, as from an older site, is no
// answer, and home then says that what he set hasn't reached it.
import { canonical, isPlainObject } from "./canonical";

export const MOMENTS_V = 1;
export const MOMENTS_PATH = "/calendar/moments"; // PUT: a SignedMoments, answered with an Answer
export const MOMENTS_MAX = 400;
export const MOMENTS_BYTES_MAX = 16 * 1024; // the whole signed upload, as JSON
export const MOMENTS_AHEAD_MIN = 7 * 24 * 60; // how far ahead the link lists alerts
// A start is said as at most a day after its alert, which is all the site needs of it.
export const START_MAX_MIN = 24 * 60;
// A reminder whose minute is past goes at once, however long past, until its start: an event moved close, a site that was
// away. One set for the start itself has no time before that, so it goes until this long after, which leaves room for
// the site's second new try, 6 minutes on.
export const START_LATE_MIN = 7;
// The link says what is true this often, with nothing changed: a store that was emptied, or put back from an older copy,
// is told no other way while no reminder is due.
export const AGAIN_MIN = 60;
export const SKEW_MIN = 2;
export const UNHEARD_MIN = 2;
// After this many lists with no answer, or this long, an on or a dry isn't sent: the link only asks (numberFor).
export const TRIES_MAX = 999;
export const UNANSWERED_MIN = 90;
const FIRED_MIN = 2 * 24 * 60; // how long a pair that fired is remembered: a device may say so a day after its start
const TOP = Number.MAX_SAFE_INTEGER;

// off: nothing goes. dry: the site counts what it would have sent. on: it sends.
export const STATES = ["off", "dry", "on"] as const;
export type State = (typeof STATES)[number];
export type Moment = [at: number, start: number];
export interface Moments {
  v: typeof MOMENTS_V;
  store: string; // the id of the store it is for; "" while the link hasn't heard one
  n: number;
  state: State;
  moments: Moment[]; // by `at`, then `start`, rising, no pair twice. Whole: it replaces the last, so what it lacks is off
}
export interface SignedMoments {
  list: Moments;
  key_id: string;
  sig: string; // Ed25519 over momentsBytes, base64
}
// The first words keep this signature apart from the same key's others: the snapshot's and the calendar parcel's.
export const momentsBytes = (list: Moments, key_id: string): Uint8Array => new TextEncoder().encode(`heycain-moments-upload v1\n${canonical({ key_id, list })}`);
export const minuteOf = (ms: number) => Math.floor(ms / 60_000);

const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const order = (a: Moment, b: Moment) => a[0] - b[0] || a[1] - b[1];
const has = (l: readonly Moment[], p: Moment) => l.some((x) => order(x, p) === 0);
// Whether it is too late for a pair at minute `m`.
export const closed = (p: Moment, m: number) => m >= closes(p);
// The first minute that is too late for its event: a push service holds the push until then, and no longer.
export const closes = ([at, start]: Moment) => (at === start ? start + START_LATE_MIN + 1 : start);
// The pairs to go at `now`: their minute has come, it is not too late, and they are not among those `done`.
export const dueNow = (moments: readonly Moment[], now: number, done: readonly Moment[]): Moment[] =>
  moments.filter((p) => p[0] <= minuteOf(now) && !closed(p, minuteOf(now)) && !has(done, p));

// What is wrong with a list by itself, or null. Exactly these fields: one nobody decided on is refused, not kept.
export function momentsProblem(d: unknown): string | null {
  if (!isPlainObject(d) || Object.keys(d).sort().join() !== "moments,n,state,store,v") return "not exactly a moments list's fields";
  if (d.v !== MOMENTS_V) return "v: not version 1";
  if (typeof d.store !== "string" || d.store.length > 64) return "store: not a store's id";
  if (!isCount(d.n)) return "n: not a whole number from 1";
  if (!STATES.some((s) => s === d.state)) return "state: not off, dry or on";
  if (!Array.isArray(d.moments) || d.moments.length > MOMENTS_MAX) return `moments: not at most ${MOMENTS_MAX}`;
  if (d.state === "off" && d.moments.length) return "moments: not empty while off";
  let last: Moment = [0, 0];
  for (const [i, p] of d.moments.entries()) {
    if (!Array.isArray(p) || p.length !== 2 || !isCount(p[0]) || !isCount(p[1])) return `moments[${i}]: not a pair of minutes`;
    if (order([p[0], p[1]], last) <= 0) return `moments[${i}]: not after the one before`;
    if (p[1] < p[0] || p[1] > p[0] + START_MAX_MIN) return `moments[${i}]: its start is before the alert, or over a day after it`;
    last = [p[0], p[1]];
  }
  return null;
}

// --- the site ---------------------------------------------------------------------------------------------------
// What the store keeps, off included. `take` and `fire`, each with the write of what it gives, are one step under the
// store's lock: else two at once could both pass.
export interface Held {
  store: string;
  n: number;
  state: State;
  fired: Moment[]; // pushed
  counted: Moment[]; // counted in a dry run, and apart from `fired`: turned on inside a pair's window, it still goes
}
export function newStore(id: string): Held {
  if (!id) throw new Error("a store has an id");                             // "" is what a list that only asks names
  return { store: id, n: 0, state: "off", fired: [], counted: [] };
}
// Asked right before every try of a push, the first and each later one, with the store as it is then: a push that was
// refused and waits for its next try doesn't go once he has turned reminders off.
export const mayPush = ({ state }: Held, p: Moment, m: number) => state === "on" && !closed(p, m);
// The site's answer to every list, taken (200) or not. 409: right by itself, but not for this store or not newer than
// what it holds; the answer has what the next one needs. 400: wrong by itself, so sending another changes nothing.
export interface Answer {
  store: string;
  n: number;
  state: State; // the site's own, whatever the list said
  now: number; // the store's clock, in milliseconds
  holds: boolean; // whether it keeps lists. If not, it keeps nothing of one but what is due
  fired: Moment[]; // those not yet closed
  error?: string;
}
// Anything else (a gate in front of the site, an older site) is no answer.
export const isAnswer = (d: unknown): d is Answer => isPlainObject(d) && typeof d.store === "string" && d.store !== "" && STATES.some((s) => s === d.state) && isCount(d.now) && (d.n === 0 || isCount(d.n)) && typeof d.holds === "boolean" && Array.isArray(d.fired);
export interface Taken {
  status: 200 | 400 | 409;
  answer: Answer;
  held: Held;
  keep: Moment[] | null; // the pairs to keep in place of those before; null: refused, so nothing changes
  due: Moment[]; // to go now, or to count in a dry run
}
// One question for every list whose signature is good. Off wins a tie, since a lost off is the worse fault; it is also
// how off gets through at the highest number there is, where nothing else can.
export function take(list: unknown, now: number, holds: boolean, held: Held): Taken {
  const answer = (h: Held): Answer => ({ store: h.store, n: h.n, state: h.state, now, holds, fired: h.fired.filter((p) => !closed(p, minuteOf(now))) });
  const no = (status: 400 | 409, error: string): Taken => ({ status, answer: { ...answer(held), error }, held, keep: null, due: [] });
  const wrong = momentsProblem(list);
  if (wrong) return no(400, wrong);
  const { store, n, state, moments } = list as Moments;
  if (!store || store !== held.store) return no(409, "store: not this one");
  if (n < held.n || (n === held.n && state !== "off")) return no(409, "n: not after the last one taken");
  const recent = (l: Moment[]) => l.filter((p) => p[0] >= minuteOf(now) - FIRED_MIN);
  const { due, held: after } = fire(moments, now, { ...held, n, state, fired: recent(held.fired), counted: recent(held.counted) });
  return { status: 200, answer: answer(after), held: after, keep: holds ? moments : [], due };
}
// What goes at `now` of the pairs kept, and the store with them written down. For the alarm, and part of `take`.
export function fire(moments: readonly Moment[], now: number, held: Held): { due: Moment[]; held: Held } {
  const { state, fired, counted } = held;
  if (state === "off") return { due: [], held };
  const due = dueNow(moments, now, state === "on" ? fired : [...fired, ...counted]);
  return { due, held: state === "on" ? { ...held, fired: [...fired, ...due] } : { ...held, counted: [...counted, ...due] } };
}

// --- the link ---------------------------------------------------------------------------------------------------
// What the link last heard, from any answer. `read`: its steady clock (one nothing sets, performance.now) at that time.
export interface Heard extends Answer {
  read: number;
}
export const siteNow = (h: Heard, steady: number) => Math.floor(h.now + steady - h.read);
// The one way the link makes a list, for every try. The switch, the reminders and the number are read in one step, and
// one list is on its way at a time, so a newer number never says something older; and `n` goes into `heard` at once, so
// between two answers no number is used twice. Before the site has answered in this run of the link, and once it hasn't for
// too long, the list only asks: it names no store, has no minute in it, and is always refused.
// A list that was refused or not answered is never sent again: another is made, of what is true by then. After a 409,
// at once; but if the store's number is the highest there is, only off gets through, and it is a health item until the
// site's store is emptied. After a 400, with the hourly one, and it is a health item too. With no answer, at once, then
// within seconds to minutes until there is one, off above all; until then the link takes it that the site holds nothing.
// While a pair is due and not among those the site says fired, one goes each minute (waiting). A dry run at a site that
// holds nothing is counted at home.
export function makeList(state: State, due: readonly { at: number; end: number }[], heard: Heard | null, steady: number, last: Moments | null, tries: number): Moments {
  const n = heard && numberFor(state, heard, steady, last, tries);
  if (!heard || n === null) return { v: MOMENTS_V, store: "", n: 1, state, moments: [] };
  const now = siteNow(heard, steady);
  heard.n = n;
  return { v: MOMENTS_V, store: heard.store, n, state, moments: state === "off" ? [] : momentsOf(due, now) };
}
// The number of the next list; `last` is the one before it in this run. The first that names this store goes well past what
// was heard, since lists of the run before may still be on their way with the numbers that follow it: the further, the
// less it lets go. So an off outnumbers an on that lands after it, whatever the store's number is. The other way round an
// old off can still undo a newer on while the store's number is ahead of its clock, and that is the choice made: it costs
// no reminder, since the link asks half a minute after each is due (waiting), where a push after "Off" is the worse fault.
// An off beats every on and dry of earlier runs only while those stay under its jump and the site's clock. So past either
// of two limits they have no number (null), until the site answers: TRIES_MAX tries, the room between the jumps; and
// UNANSWERED_MIN, in which a steady clock 0.05% fast gains under the 3 seconds a restart takes. An off has none.
export function numberFor(state: State, heard: Heard, steady: number, last: Moments | null, tries: number): number | null {
  if (state !== "off" && (tries >= TRIES_MAX || steady - heard.read >= UNANSWERED_MIN * 60_000)) return null;
  const past = last?.store === heard.store ? 1 : { off: 3000, dry: 2000, on: 1000 }[state];
  return Math.min(Math.max(heard.n + past, siteNow(heard, steady)), TOP);
}
// All that is due up to 7 days ahead and what is not yet too late, the nearest when there are too many.
export function momentsOf(due: readonly { at: number; end: number }[], now: number): Moment[] {
  const m = minuteOf(now), out: Moment[] = [];
  for (const p of due.map((d): Moment => [d.at, Math.min(d.end, d.at + START_MAX_MIN)]).sort(order)) if (!closed(p, m) && p[0] <= m + MOMENTS_AHEAD_MIN && !has(out.slice(-1), p)) out.push(p);
  return out.slice(0, MOMENTS_MAX);
}
// Whether a pair waits to be said fired. A site that holds the list has half a minute first, for its own alarm: no more,
// since one set a minute before its event is of no use after that minute.
export const waiting = (due: readonly { at: number; end: number }[], heard: Heard, holds: boolean, now: number) => dueNow(momentsOf(due, now), now - (holds ? 30_000 : 0), heard.fired).length > 0;

// The switch. The site goes on by what it has, so home says of it only what the site has said. The link keeps one word of
// that on disk, `word`, because a change of the switch starts it anew: a State the site's store is in, whatever list of
// this house's lands yet; or not known: "?" when it may be on (the site said so, or an on was sent), "-" when nothing says it
// ever was. The order is part of the contract:
// - Before each list: onSend. Its word is written (toWrite) and synced to disk before the request leaves. If that fails,
//   the list isn't sent; an off is all the same, since the word then on disk isn't "off", and a lost off is the worse
//   fault.
// - At each answer: onAnswer, and its word is written. An answer to a list that another has followed is dropped whole
//   (isLast): it settles no word, and nothing in it is heard.
// - At each start: onStart, of what the disk has. Nothing else of an earlier run counts. A disk that can't be read may say
//   on: until a read succeeds the word is "?", nothing is written over what is there, and no list goes but an off. Each
//   step reads again, and what was sent and heard meanwhile then counts as if it had been read at the start.
// LinkStep below is that order, and the link sends in no other way.
export type Told = State | "?" | "-";
export interface Known {
  word: Told;
  sure: boolean; // an answer in this run said it. Not kept
}
const mayBeOn = (word: Told) => word === "on" || word === "?";
const unknown = (on: boolean): Known => ({ word: on ? "?" : "-", sure: false });
// `word`: null if there is none, which is no word for off: a house may be new, or put back, over a site that is on. One that
// was read and is damaged says no more than none does: no record that reminders were on, so Cain hears of it, and he doesn't.
export const onStart = (word: string | null): Known => ({ word: ([...STATES, "?"] as const).find((s) => s === word) ?? "-", sure: false });
// A list of another state may be taken and its answer lost. One that only asks never is.
export const onSend = (known: Known, list: Moments): Known => (list.store && list.state !== known.word ? unknown(list.state === "on" || mayBeOn(known.word)) : known);
// Only a list that was taken settles the word: its number is over all that this house sent before, in this run or an
// earlier one. After any other answer, a slow list of before the restart may still land.
export const onAnswer = (known: Known, list: Moments, a: Answer): Known => (!a.error && a.state === list.state ? { word: a.state, sure: true } : a.state === known.word ? known : unknown(a.state === "on" || mayBeOn(known.word)));
// The word to write, or null for none. By what is on disk, not by what the link remembers: a write may have failed.
// None on disk says what "-" does.
export const toWrite = ({ word }: Known, disk: string | null): Told | null => (word === (disk ?? "-") ? null : word);
// What the days ahead say (DaysAhead.remind): whether the site may send one. Not only once it has said on: it can send the
// first before its answer is here, and go on by its list after a restart at home. Any doubt says so too.
export const remindOf = ({ word }: Known) => mayBeOn(word);
// One run of the link: the order above, in one place. A try is next(), the request, then answered(); one at a time.
export interface WordDisk {
  read(): string | null; // null: none was ever written. Throws when it can't be read, which says nothing of what is there
  write(word: Told): void; // throws unless it is synced
}
export class LinkStep {
  private no = 0; // rises, and is never sent: two questions are alike
  private made = new WeakMap<Moments, number>();
  known: Known;
  heard: Heard | null = null; // what the site last said, in this run
  last: Moments | null = null; // the list made last
  tries = 0; // lists that went since the site last answered
  kept = false; // the disk has the word that is known. False: it can't be read or written, a health item
  state: State;
  since: number; // when the switch was changed, or this run began
  private word: string | null | undefined; // what the disk has; undefined: to be read, at the start and after a write that failed (it may have landed)
  private loose = false; // that write may be there and still be lost with the power: only one that goes well settles it
  private starts: Map<Told, Known> | null; // until the first read: what is known by now, for each word it may find
  private disk: WordDisk;
  constructor(disk: WordDisk, state: State, steady: number) {
    this.disk = disk;
    this.known = unknown(true);
    this.starts = new Map(([...STATES, "-", "?"] as const).map((w) => [w, onStart(w)]));
    this.state = state;
    this.since = steady;
    this.look();
  }
  private look(): void {
    if (this.word !== undefined) return;
    try {
      this.word = this.disk.read();
    } catch {
      return;
    }
    if (this.starts) this.known = this.starts.get(onStart(this.word).word)!;
    this.starts = null;
    this.save(this.known);
  }
  // The same step for every word the disk may turn out to have.
  private learn(f: (known: Known) => Known): void {
    this.known = f(this.known);
    this.starts?.forEach((k, w, all) => all.set(w, f(k)));
  }
  // The switch as it is now, every tick: a file that can be read again is then read and written with no list. True: it was changed.
  turn(state: State, steady: number): boolean {
    this.look();
    if (state === this.state) return false;
    this.state = state;
    this.since = steady;
    return true;
  }
  // The next list, to be sent as it is. Null: its word can't be kept, so nothing may go.
  next(due: readonly { at: number; end: number }[], steady: number): Moments | null {
    this.look();
    const heard = this.heard && { ...this.heard }; // makeList moves its number: only a list that goes counts
    const list = makeList(this.state, due, heard, steady, this.last, this.tries);
    if (!this.save(onSend(this.known, list)) && list.state !== "off") return null;
    this.tries++;
    this.learn((k) => onSend(k, list));
    Object.assign(this, { heard, last: list });
    this.made.set(list, ++this.no);
    return list;
  }
  // False: another list has gone since, and nothing of this answer counts.
  answered(list: Moments, a: Answer, steady: number): boolean {
    if (this.made.get(list) !== this.no) return false;
    this.look();
    this.learn((k) => onAnswer(k, list, a));
    this.save(this.known);
    this.heard = { ...a, read: steady };
    this.tries = 0;
    return true;
  }
  unheard = (steady: number) => unheard(this.state, this.known, this.since, steady);
  says = () => switchSays(this.state, this.known);
  private save(known: Known): boolean {
    if (this.word === undefined) return (this.kept = false);
    const word = this.loose ? known.word : toWrite(known, this.word);
    try {
      if (word !== null) this.disk.write(word);
      this.word = word ?? this.word;
      this.loose = false;
    } catch {
      this.word = undefined;
      this.loose = true;
    }
    return (this.kept = this.word !== undefined);
  }
}
// The site hasn't said the switch's state in UNHEARD_MIN since it was changed (or since the link started). Who hears of
// it, until an answer settles it: Cain; for off he himself too, if it may be on there; Cain alone, if nothing here says
// it ever was: a new Pi, or one that lost its word, which can't be told apart.
export const hears = (state: State, { word }: Known): "him" | "cain" => (state === "off" && mayBeOn(word) ? "him" : "cain");
export const unheard = (state: State, known: Known, since: number, steady: number) => state !== known.word && steady - since >= UNHEARD_MIN * 60_000;
// What is said of the switch wherever he sees it. Off, by itself, only once a list of this run was answered with it.
export const switchSays = (state: State, { word, sure }: Known): string =>
  state === "off" && word === "-" ? "Your site hasn't said off yet" : state !== word ? `Not ${state === "off" ? "off" : "changed"} yet on your phone` : `${{ off: "Off", dry: "Dry run", on: "On" }[state]}${sure ? "" : " as far as home knows"}`;
export const stuck = (heard: Answer) => heard.n >= TOP;
export const skewed = (heard: Answer, house: number) => Math.abs(house - heard.now) > SKEW_MIN * 60_000;

// --- shown ------------------------------------------------------------------------------------------------------
// A device's word that it showed these pairs, as its own copy of his calendar has them: POST SHOWN_PATH, exactly these
// fields. `url` is its push address, by which the site knows a phone; no other's word counts. 409: one of them hasn't
// gone yet, so it is said again, a bounded number of times. 400: wrong by itself, so never again.
export const SHOWN_PATH = "/alerts/shown";
export const SHOWN_PAIRS_MAX = 40;
export interface Shown {
  url: string;
  pairs: Moment[]; // 1 to SHOWN_PAIRS_MAX
}
// What no device has confirmed, for the link: GET SHOWN_PATH. `end`: closes. `from`: when its push went, or `at` while the
// alarm is late. A newer list that lacks a pair closes it. `ended`: how many ended so; lower than before only at a store
// begun again.
export interface Unconfirmed {
  v: typeof MOMENTS_V;
  now: number; // the site's clock, in milliseconds
  open: { at: number; end: number; from: number }[]; // minutes
  ended: number;
}
export const isUnconfirmed = (d: unknown): d is Unconfirmed => isPlainObject(d) && d.v === MOMENTS_V && isCount(d.now) && (d.ended === 0 || isCount(d.ended)) && Array.isArray(d.open)
  && d.open.every((r) => isPlainObject(r) && isCount(r.at) && isCount(r.end) && isCount(r.from) && r.at <= r.from && r.at < r.end);

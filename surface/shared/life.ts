// The open things of his life, on the site: every thing he or Cain carries, whoever has it, as one record that every
// screen draws from. The third sealed page (sealed.ts), at /life on the Worker, made at home for his added devices.
//
// What always holds:
// - The site's host sees no word of it and no number: every list, full or empty, is one size (LIFE_BYTES_MAX).
// - Only the fields named here leave the house, at every level. The record's own `id` and `proof` never do.
// - One bad thing never costs him the list: it is left out and counted in `more`.
// - A problem names a field and its place, never a word of his, so it can be logged.
// - No link and no email address in any line. Money and days are fine.
// - `shows` is the writer's word that no amount of money is in what it lets be seen while his page is locked. No code makes
//   or judges a mark; with none, no word is seen. One that can't be true (over a cost or a currency sign) is dropped and
//   named, never the thing. That catches slips only: "forty a week" passes, and shows.
//
// A thing says only what the record says. A day is given only when the record has it: `by` is a real last day unless
// `guess` says it is not. A field with nothing behind it is left out, and the page says so in words, never a stand-in.
import { isPlainObject } from "./canonical";
import { isText, read, tidy } from "./plain";
import { bodyBytes, dayAt, isDay, isMoment, open, seal, type Road, type Sealed } from "./sealed";

export const LIFE_V = 1;
export const PURPOSE_LIFE = "heycain-life";
export const THINGS_MAX = 400; // past it, or past the size, the least pressing stay home, counted in `more`
export const DUTIES_MAX = 40;
export const LIFE_MORE_MAX = 9999;
// The record takes a file of at most 200,000 bytes, its ids and proofs included, so what one holds fits here.
export const LIFE_BYTES_MAX = 192 * 1024;
export const LIFE_PARCEL_MAX = 288 * 1024;

export const AREAS = ["family", "work", "farm", "money", "home", "health", "self", "cain"] as const; // cars and gear are home's
export const WHO = ["me", "cain", "wait"] as const; // whose move it is: his, Cain's, or someone else's
export const WHEN = ["now", "week", "month", "later", "none", "parked"] as const; // none: open, with no day yet. parked: put away
export const ENDS = ["done", "gone"] as const; // finished, or let go; kept a while so it can come back
// all: no amount anywhere in it. name: none in `t`, the only words seen then. NO_WORDS always show. A mark over other words
// than it was set over never leaves the house (record/marks.ts).
export const SHOWS = ["all", "name"] as const;

export interface Option {
  t: string; // its name, at most 40
  cost?: string; // money, in words: "about $1,900". Left out when nobody has looked
  time?: string; // his own hours or days, in words
  crowds?: string; // what it pushes out or leans on: a week, another thing, a sum
  good?: string; // the one best reason for it
  bad?: string; // the one best reason against it
}
export interface Choice {
  q: string; // the question, as one sentence, at most 120
  opts: Option[]; // two to four
  pick?: number; // Cain's pick, by its place in `opts`; left out when he has none
  why?: string; // why that one, in a line
  safe?: string; // the last day it can be decided with every option still open
  none?: string; // what happens if he never answers
  lacks?: string[]; // what nobody knows yet and would change the answer, at most 3
}
export interface Thing {
  k: string; // 22 characters, minted at home and kept for its life
  t: string; // its short name, at most 28
  a: (typeof AREAS)[number];
  who: (typeof WHO)[number];
  whom?: string; // with who "wait": who it waits on, by name or office
  when: (typeof WHEN)[number];
  by?: string; // its last day
  guess?: true; // `by` is an estimate
  back?: string; // the day it returns, when it was put off or waits for a season
  about?: string; // what it is, for someone who forgot, at most 160
  next?: string; // the next step, at most 90
  mine?: string; // his part in it, at most 90; left out when he has none
  can?: string; // what Cain would do if he took it, and where he stops; left out when he can do no part
  cost?: string;
  time?: string;
  ends?: string; // what finished looks like
  choice?: Choice;
  moved?: string; // the day it last moved
  from?: string; // where this is known from: "your message", "an email from the county"
  on?: string; // the day of that source
  end?: (typeof ENDS)[number];
  ended?: string; // the day it ended; with end, and only then
  shows?: (typeof SHOWS)[number]; // the writer's mark
}
export interface Duty {
  a: (typeof AREAS)[number];
  t: string; // "Morning and evening chores"
  how: string; // "twice a day", "school days"
  sure?: true; // he confirmed it
  shows?: "all"; // as a thing's
}
export interface Life {
  v: typeof LIFE_V;
  made: string; // a moment
  tz: string;
  things: Thing[]; // in no order the page may lean on
  duties: Duty[];
  more: number; // things that didn't fit and stayed home
  moves?: Moves; // left out while home has no training log to read
}
// The sessions his training log at home holds, finished or not, so far: which, on what day, how long. Which one is a choice from a
// list, never words, so nothing else the log says can travel in it. "other" is any kind not on this list. It is what both
// sides make of a kind they don't know, so none is dropped without a word, and the word for it never leaves home.
export const MOVES = ["A", "B", "C", "MVS", "aerobic", "old", "other"] as const; // the three he goes round, the short one, an aerobic one, any from before those, any other
export const ROUND = ["A", "B", "C"] as const;
export const DID_MAX = 200;
export interface Did {
  d: string; // the day, at home
  n: (typeof MOVES)[number];
  m?: number; // minutes
  part?: true; // its main part wasn't finished: kept in the history, never said to be a workout done
}
export interface Moves {
  whole: string; // the day the log was copied. Not its hour, so what he did later that same day may not be here
  next?: (typeof ROUND)[number]; // what follows in the round, by that log. Left out when it can't tell. Said as the log's word: he may have picked another in the app
  did: Did[]; // the newest first
}

type Rule = readonly [ok: (v: unknown) => boolean, not: string];
type Rules = Readonly<Record<string, Rule>>;
const line = (max: number): Rule => [(v) => isText(v, max) && !/[^\s@]@[^\s@]/.test(read(v)), `not one plain line of at most ${max} characters with no link or address`];
const among = (list: readonly string[]): Rule => [(v) => typeof v === "string" && list.includes(v), "not one it knows"];
const DAY: Rule = [isDay, "not a day"];
const TRUE: Rule = [(v) => v === true, "not true or left out"];
const SUMS: Rule = line(120); // a sum or a while, with what it hangs on
const OPTION = { t: line(40), cost: SUMS, time: SUMS, crowds: line(120), good: line(120), bad: line(120) } satisfies Record<keyof Option, Rule>;
const CHOICE = {
  q: line(120),
  opts: [(v) => Array.isArray(v) && v.length >= 2 && v.length <= 4, "not two to four"],
  pick: [(v) => Number.isSafeInteger(v), "not a place in opts"],
  why: line(160),
  safe: DAY,
  none: line(160),
  lacks: [(v) => Array.isArray(v) && v.length <= 3 && v.every(line(120)[0]), "not at most 3 plain lines"],
} satisfies Record<keyof Choice, Rule>;
const THING = {
  k: [(v) => typeof v === "string" && /^[A-Za-z0-9_-]{22}$/.test(v), "not a key minted at home"],
  t: line(28), a: among(AREAS), who: among(WHO), whom: line(60), when: among(WHEN),
  by: DAY, guess: TRUE, back: DAY,
  about: line(160), next: line(90), mine: line(90), can: line(160), cost: SUMS, time: SUMS, ends: line(120),
  choice: [isPlainObject, "not a choice"],
  moved: DAY, from: line(90), on: DAY, end: among(ENDS), ended: DAY,
  shows: among(SHOWS),
} satisfies Record<keyof Thing, Rule>;
export const THING_FIELDS: readonly string[] = Object.keys(THING);
export const CHOICE_FIELDS: readonly string[] = Object.keys(CHOICE);
export const OPTION_FIELDS: readonly string[] = Object.keys(OPTION);
// Of those, the ones that hold no words. Any other is words, a new one too until it is named here.
export const NO_WORDS: readonly string[] = ["k", "a", "who", "when", "by", "guess", "back", "moved", "on", "end", "ended", "shows"] satisfies (keyof Thing)[];
const DUTY = { a: among(AREAS), t: line(120), how: line(120), sure: TRUE, shows: among(["all"]) } satisfies Record<keyof Duty, Rule>;
export const DUTY_FIELDS: readonly string[] = Object.keys(DUTY);
const LIFE_FIELDS = ["v", "made", "tz", "things", "duties", "more"] as const;
const NAME: Rule = [(v) => typeof v === "string", "not a name"]; // one it doesn't know is no fault: see knownMoves
const DID = { d: DAY, n: NAME, m: [(v) => typeof v === "number", "not a number"], part: TRUE } satisfies Record<keyof Did, Rule>;
const MOVE = { whole: DAY, next: NAME, did: [(v) => Array.isArray(v) && v.length <= DID_MAX, `not at most ${DID_MAX}`] } satisfies Record<keyof Moves, Rule>;

function fieldsProblem(o: unknown, rules: Rules, needs: readonly string[]): string | null {
  if (!isPlainObject(o)) return "not what belongs there";
  for (const [f, [ok, not]] of Object.entries(rules)) {
    const v = Object.hasOwn(o, f) ? o[f] : undefined;
    if (v === undefined ? needs.includes(f) : !ok(v)) return `${f}: ${v === undefined ? "missing" : not}`;
  }
  return null;
}
function choiceProblem(c: Record<string, unknown>): string | null {
  const p = fieldsProblem(c, CHOICE, ["q", "opts"]);
  if (p) return p;
  const opts = c.opts as unknown[];
  for (const [i, o] of opts.entries()) {
    const wrong = fieldsProblem(o, OPTION, ["t"]);
    if (wrong) return `opts[${i}]: ${wrong}`;
  }
  return c.pick !== undefined && !((c.pick as number) >= 0 && (c.pick as number) < opts.length) ? "pick: not a place in opts" : null;
}
// Why a mark can't be true, or null. `whole`: what is sealed of its thing or duty.
function markProblem(whole: unknown, rule: Rule): string | null {
  if (!isPlainObject(whole) || whole.shows === undefined) return null;
  if (!rule[0](whole.shows)) return `shows: ${rule[1]}`;
  const c = whole.choice, all = whole.shows === "all";
  if (all && [whole, ...(has(c, "opts") && Array.isArray(c.opts) ? c.opts : [])].some((o) => isPlainObject(o) && o.cost !== undefined)) return "shows: all, on one with a cost";
  return /\p{Sc}/u.test(JSON.stringify(all ? whole : whole.t)) ? "shows: over a currency sign" : null;
}
function thingProblem(t: unknown, last: string): string | null {
  const p = fieldsProblem(t, THING, ["k", "t", "a", "who", "when"]);
  if (p || !isPlainObject(t)) return p;
  if (t.whom !== undefined && t.who !== "wait") return "whom: on a thing that waits on nobody";
  if (t.guess && t.by === undefined) return "guess: with no day";
  if ((t.end === undefined) !== (t.ended === undefined)) return "end, ended: not both or neither";
  for (const f of ["moved", "on", "ended"] as const) if (t[f] !== undefined && (t[f] as string) > last) return `${f}: after the day it was made`;
  const c = t.choice === undefined ? null : choiceProblem(t.choice as Record<string, unknown>);
  return c ? `choice.${c}` : markProblem(knownThing(t), THING.shows);
}
const knownDuty = (d: unknown) => pick(d, Object.keys(DUTY));
const dutyProblem = (d: unknown) => fieldsProblem(d, DUTY, ["a", "t", "how"]) ?? markProblem(knownDuty(d), DUTY.shows);

export function movesProblem(m: unknown): string | null {
  const p = fieldsProblem(m, MOVE, ["whole", "did"]);
  if (p) return p;
  for (const [i, x] of (m as Moves).did.entries()) {
    const wrong = fieldsProblem(x, DID, ["d", "n"]);
    if (wrong) return `did[${i}]: ${wrong}`;
  }
  return null;
}

// What is wrong with a list, or null: a field and its place, never a word of his. A field it doesn't know is no fault.
export function lifeProblem(d: unknown): string | null {
  if (!isPlainObject(d)) return "not a list of his things";
  if (d.v !== LIFE_V) return "v: not version 1";
  if (!isMoment(d.made)) return "made: not a moment";
  const day = dayAt(d.tz);
  if (!day) return "tz: not a time zone";
  if (!Array.isArray(d.things) || d.things.length > THINGS_MAX) return `things: not at most ${THINGS_MAX}`;
  if (!Array.isArray(d.duties) || d.duties.length > DUTIES_MAX) return `duties: not at most ${DUTIES_MAX}`;
  if (!Number.isSafeInteger(d.more) || (d.more as number) < 0 || (d.more as number) > LIFE_MORE_MAX) return "more: not a count";
  const last = day(d.made);
  const keys = new Set<unknown>();
  for (const [i, t] of d.things.entries()) {
    const p = thingProblem(t, last) ?? (keys.has(t.k) ? "k: a key twice" : null);
    if (p) return `things[${i}]: ${p}`;
    keys.add(t.k);
  }
  for (const [i, t] of d.duties.entries()) {
    const p = dutyProblem(t);
    if (p) return `duties[${i}]: ${p}`;
  }
  return bodyBytes(known(d)).length > LIFE_BYTES_MAX ? `things: over ${LIFE_BYTES_MAX} bytes as sealed` : null;
}

const pick = (o: unknown, fields: readonly string[]): unknown => (isPlainObject(o) ? Object.fromEntries(fields.filter((f) => Object.hasOwn(o, f)).map((f) => [f, o[f]])) : o);
const each = (v: unknown, f: (x: unknown) => unknown): unknown => (Array.isArray(v) ? v.map(f) : v);
const has = (o: unknown, f: string): o is Record<string, unknown> => isPlainObject(o) && Object.hasOwn(o, f);
function knownThing(v: unknown): unknown {
  const t = pick(v, Object.keys(THING));
  if (!has(t, "choice")) return t;
  const c = pick(t.choice, Object.keys(CHOICE));
  return { ...t, choice: has(c, "opts") ? { ...c, opts: each(c.opts, (o) => pick(o, Object.keys(OPTION))) } : c };
}
// A kind this side doesn't know is "other", minutes that can't be true are left out, and a next one it doesn't know isn't said. All when it is sealed and when it is opened.
function knownMoves(v: Moves): Moves {
  const { next, ...m } = pick(v, Object.keys(MOVE)) as Moves;
  const did = m.did.map((x) => {
    const { m: min, ...y } = pick(x, Object.keys(DID)) as Did;
    return { ...y, n: MOVES.includes(x.n) ? x.n : ("other" as const), ...(Number.isSafeInteger(min) && min! > 0 && min! <= 300 && { m: min }) };
  });
  return { ...m, ...(next && ROUND.includes(next) && { next }), did };
}
const known = (d: object) => {
  const o = pick(d, LIFE_FIELDS) as Record<string, unknown>;
  // Workouts this side can't take are left out, on either side: they never cost him his list.
  const m = has(d, "moves") && !movesProblem(d.moves) ? knownMoves(d.moves as Moves) : null;
  return { ...o, things: each(o.things, knownThing), duties: each(o.duties, knownDuty), ...(m && { moves: m }) };
};
// Only the fields named above, at every level: what is sealed. Call it on a list lifeProblem passed.
export const onlyKnownLife = (d: Life): Life => known(d) as Life;

// A line's breaks and hidden characters go; a field with nothing in it (null or an empty line) is one left out.
function neat(v: unknown): unknown {
  if (typeof v === "string") return tidy(v);
  if (Array.isArray(v)) return v.map(neat);
  if (!isPlainObject(v)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, neat(x)]).filter(([, x]) => x !== "" && x !== null));
}
// How every sender keeps one bad thing from costing the list: what no device would take is left out, and a thing left out
// is counted in `more`. `left` says which and why, by place and field, for the sender's log. Nothing is ever cut short: half
// a sum or half a sentence would say something the record doesn't.
export function cleanLife(d: Life): { list: Life; left: string[] } {
  const left: string[] = [];
  const day = isPlainObject(d) && isMoment(d.made) ? dayAt(d.tz) : null;
  if (!day || !Array.isArray(d.things) || !Array.isArray(d.duties)) return { list: d, left };
  const last = day(d.made);
  const unmark = <T extends Thing | Duty>(t: T, rule: Rule): [T, string | null] => {
    const why = markProblem(t, rule);
    if (!why) return [t, null];
    const { shows: _, ...rest } = t;
    return [rest as T, why];
  };
  const keys = new Set<string>();
  const things: Thing[] = [];
  for (const [i, raw] of d.things.entries()) {
    const [t, mark] = unmark(neat(knownThing(raw)) as Thing, THING.shows);
    const p = thingProblem(t, last) ?? (keys.has(t.k) ? "k: a key twice" : null);
    if (p) { left.push(`things[${i}]: ${p}`); continue; }
    if (mark) left.push(`things[${i}]: ${mark}`);
    keys.add(t.k);
    things.push(t);
  }
  const duties: Duty[] = [];
  for (const [i, raw] of d.duties.entries()) {
    const [t, mark] = unmark(neat(knownDuty(raw)) as Duty, DUTY.shows);
    const p = dutyProblem(t) ?? (duties.length >= DUTIES_MAX ? "more than fit" : null);
    if (p ?? mark) left.push(`duties[${i}]: ${p ?? mark}`);
    if (!p) duties.push(t);
  }
  const wrong = d.moves === undefined ? null : movesProblem(d.moves);
  if (wrong) left.push(`moves: ${wrong}`);
  return { list: { ...d, things, duties, more: addMore(d.more, d.things.length - things.length) }, left };
}
const addMore = (more: number, n: number) => (Number.isSafeInteger(more) && more >= 0 ? Math.min(LIFE_MORE_MAX, more + n) : more);

// What stays home first when the list is too long: his workouts, the oldest first, then what has ended, the oldest first, then by when it is for, the farthest
// first, and at one `when` those with no last day before those with one.
const LEAST = ["parked", "none", "later", "month", "week", "now"];
const press = (t: Thing) => (t.ended ? `0 ${t.ended}` : `1 ${LEAST.indexOf(t.when)} ${t.by ? 99_999_999 - Number(t.by.replaceAll("-", "")) : "0"}`);
export function fitLife(d: Life): Life {
  const byLeast = d.things.map((t, i) => ({ i, p: press(t), n: bodyBytes(knownThing(t)).length + 1 })).sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : b.i - a.i));
  let size = bodyBytes(known({ ...d, more: LIFE_MORE_MAX })).length;
  const out = new Set<number>();
  const { moves, ...rest } = d;
  const did = moves && !movesProblem(moves) ? [...knownMoves(moves).did] : [], had = did.length;
  for (const { i, n } of byLeast) {
    if (d.things.length - out.size <= THINGS_MAX) {
      while (did.length && size > LIFE_BYTES_MAX) size -= bodyBytes(did.pop()!).length + 1;
      if (size <= LIFE_BYTES_MAX) break;
    }
    out.add(i);
    size -= n;
  }
  // With none left there is no history here, which isn't an empty one.
  const fit: Life = did.length === had ? d : did.length ? { ...d, moves: { ...moves!, did } } : rest;
  return out.size ? { ...fit, things: d.things.filter((_, i) => !out.has(i)), more: addMore(d.more, out.size) } : fit;
}

export const LIFE: Road<Life, typeof PURPOSE_LIFE> = {
  purpose: PURPOSE_LIFE,
  info: "heycain-life v1",
  signedAs: "heycain-life-upload v1\n",
  path: "/life",
  name: "list of his things",
  over: "the list of his things is over",
  bodyMax: LIFE_BYTES_MAX,
  padStep: LIFE_BYTES_MAX,
  parcelMax: LIFE_PARCEL_MAX,
  problem: lifeProblem,
  known: onlyKnownLife,
  made: (d) => d.made,
};
export type LifeParcel = Sealed<typeof PURPOSE_LIFE>;
// Cleaned and fitted here, so a sender can't forget to; `said` is told what was left out, even when the rest is then refused.
export const sealLife = async (inboxPriv: CryptoKey, list: Life, boxes: Record<string, string>, n = Date.now(), said?: (left: string[]) => void) => {
  const c = cleanLife(list);
  said?.(c.left);
  return seal(LIFE, inboxPriv, fitLife(c.list), boxes, n);
};
export const openLife = (boxPriv: CryptoKey, inbox: string, device: string, p: LifeParcel) => open(LIFE, boxPriv, inbox, device, p);

// The open things of his life, on the site: every thing he or Cain carries, whoever has it, as one record that every
// screen draws from. The third sealed page (sealed.ts), at /life on the Worker, made at home for his added devices.
//
// What always holds:
// - The site's host sees no word of it and no number: every list, full or empty, is one size (LIFE_BYTES_MAX).
// - Only the fields named here leave the house, at every level. The record's own `id` and `proof` never do.
// - One bad thing never costs him the list: it is left out and counted in `more`.
// - A problem names a field and its place, never a word of his, so it can be logged.
// - No link, no email address and no hidden character in any line: one hidden in a sum could hide what it says, so its
//   thing is left out, never mended. Money and days are fine.
// - A list from a newer home, with an area or a word this page doesn't know yet, still opens: only those things are left
//   out, and counted.
// - What may be seen while his page is locked is what the writer marked, in `shows`: whoever wrote the thing read the
//   whole of it and says there is no amount of money in what the mark lets out. No code reads words to decide that, and
//   none makes a mark. With no mark no word of it is seen while locked.
// - A mark that plainly can't be true (over a cost, or a currency sign) is dropped and named, never the thing. That only
//   catches slips: "forty a week" passes it, so a wrong mark still shows an amount.
//
// A thing says only what the record says. A day is given only when the record has it: `by` is a real last day unless
// `guess` says it is not. A field with nothing behind it is left out, and the page says so in words, never a stand-in.
import { isPlainObject } from "./canonical";
import { isText, read, spaced } from "./plain";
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
// What may be seen while locked. all: no amount of money anywhere in it. name: none in `t`, and of its words only `t` is
// seen. A thing's area, days, whose move it is and whether it ended always show (NO_WORDS). The record keeps beside a mark
// which words it was set over (`shows_of`, record/marks.ts), and a mark over other words never leaves the house.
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
  shows?: (typeof SHOWS)[number]; // the writer's mark; left out: no word of it is seen while locked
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
  more: number; // things left out: too many to fit, or not fit to show
  acts?: true; // home takes his taps on these things (act.ts). Left out by one that does not, so the page shows no button
}

type Rule = readonly [ok: (v: unknown) => boolean, not: string, words?: true];
type Rules = Readonly<Record<string, Rule>>;
const line = (max: number): Rule => [(v) => isText(v, max) && !/[^\s@]@[^\s@]/.test(read(v)), `not one plain line of at most ${max} characters with no link or address`, true];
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
const LIFE_FIELDS = ["v", "made", "tz", "things", "duties", "more", "acts"] as const;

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
// Why a mark can't be true, or null. `rule` says which marks there are; `whole` is what is sealed of the thing or duty.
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
  if (d.acts !== undefined && d.acts !== true) return "acts: not true or left out";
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
const known = (d: object) => {
  const o = pick(d, LIFE_FIELDS) as Record<string, unknown>;
  return { ...o, things: each(o.things, knownThing), duties: each(o.duties, knownDuty) };
};
// Only the fields named above, at every level: what is sealed. Call it on a list lifeProblem passed.
export const onlyKnownLife = (d: Life): Life => known(d) as Life;

// The fields the rules name, each line's breaks made spaces. One with nothing in it (null, an empty line, a "true or left
// out" that is false) is left out. It looks no deeper than the rules do, so nothing nested can stop it.
function neat(o: unknown, rules: Rules): unknown {
  if (!isPlainObject(o)) return o;
  const out: Record<string, unknown> = {};
  for (const [f, rule] of Object.entries(rules)) {
    const was = Object.hasOwn(o, f) ? o[f] : undefined, v = rule[2] && typeof was === "string" ? spaced(was) : was;
    if (v !== undefined && v !== null && v !== "" && !(rule === TRUE && v === false)) out[f] = v;
  }
  return out;
}
function neatThing(v: unknown): unknown {
  const t = neat(v, THING);
  if (!isPlainObject(t) || !isPlainObject(t.choice)) return t;
  const c = neat(t.choice, CHOICE) as Record<string, unknown>;
  if (Array.isArray(c.opts)) c.opts = c.opts.map((o) => neat(o, OPTION));
  if (Array.isArray(c.lacks)) c.lacks = c.lacks.map((l) => (typeof l === "string" ? spaced(l) : l)).filter((l) => l !== "" && l !== null);
  return { ...t, choice: c };
}
// How every sender keeps one bad thing from costing the list: what no device would take is left out, and a thing left out
// is counted in `more`. `left` says which and why, by place and field, for the sender's log. Nothing is ever cut short: half
// a sum or half a sentence would say something the record doesn't. A mark that can't be true goes alone, and is named too.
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
    const [t, mark] = unmark(neatThing(knownThing(raw)) as Thing, THING.shows);
    const p = thingProblem(t, last) ?? (keys.has(t.k) ? "k: a key twice" : null);
    if (p) { left.push(`things[${i}]: ${p}`); continue; }
    if (mark) left.push(`things[${i}]: ${mark}`);
    keys.add(t.k);
    things.push(t);
  }
  const duties: Duty[] = [];
  for (const [i, raw] of d.duties.entries()) {
    const [t, mark] = unmark(neat(knownDuty(raw), DUTY) as Duty, DUTY.shows);
    const p = dutyProblem(t) ?? (duties.length >= DUTIES_MAX ? "more than fit" : null);
    if (p ?? mark) left.push(`duties[${i}]: ${p ?? mark}`);
    if (!p) duties.push(t);
  }
  return { list: { ...d, things, duties, more: addMore(d.more, d.things.length - things.length) }, left };
}
const addMore = (more: number, n: number) => (Number.isSafeInteger(more) && more >= 0 ? Math.min(LIFE_MORE_MAX, more + n) : more);

// What stays home first when the list is too long: what has ended, the oldest first, then by when it is for, the farthest
// first, and at one `when` those with no last day before those with one.
const LEAST = ["parked", "none", "later", "month", "week", "now"];
const press = (t: Thing) => (t.ended ? `0 ${t.ended}` : `1 ${LEAST.indexOf(t.when)} ${t.by ? 99_999_999 - Number(t.by.replaceAll("-", "")) : "0"}`);
export function fitLife(d: Life): Life {
  const byLeast = d.things.map((t, i) => ({ i, p: press(t), n: bodyBytes(knownThing(t)).length + 1 })).sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : b.i - a.i));
  let size = bodyBytes(known(d)).length;
  const out = new Set<number>(), longer = () => String(addMore(d.more, out.size)).length - String(d.more).length; // the count itself grows
  for (const { i, n } of byLeast) {
    if (d.things.length - out.size <= THINGS_MAX && size + longer() <= LIFE_BYTES_MAX) break;
    out.add(i);
    size -= n;
  }
  return out.size ? { ...d, things: d.things.filter((_, i) => !out.has(i)), more: addMore(d.more, out.size) } : d;
}

// The words that may grow. One this page doesn't know yet, in the shape of a word, is a newer home's and no fault.
const GROW: [string, readonly string[]][] = [["a", AREAS], ["who", WHO], ["when", WHEN], ["end", ENDS]];
const newer = (o: unknown) => isPlainObject(o) && GROW.some(([f, list]) => typeof o[f] === "string" && /^[a-z]{1,16}$/.test(o[f]) && !list.includes(o[f]));
function readable(d: unknown): unknown {
  if (!isPlainObject(d) || !Array.isArray(d.things) || !Array.isArray(d.duties)) return d;
  const things = d.things.filter((t) => !newer(t));
  return { ...d, things, duties: d.duties.filter((t) => !newer(t)), more: addMore(d.more as number, d.things.length - things.length) };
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
  problem: (d) => lifeProblem(readable(d)),
  known: (d) => onlyKnownLife(readable(d) as Life),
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

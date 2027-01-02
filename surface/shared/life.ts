// The open things of his life, on the site: every thing he or Cain carries, whoever has it, as one record that every
// screen draws from. The third sealed page (sealed.ts), at /life on the Worker, made at home for his added devices.
//
// What always holds:
// - The site's host sees no word of it and no number: every list, full or empty, is one size (LIFE_BYTES_MAX).
// - Only the fields named here leave the house, at every level. The record's own `id` and `proof` never do.
// - One bad thing never costs him the list: it is left out and counted in `more`.
// - A problem names a field and its place, never a word of his, so it can be logged.
// - No link, no email address and no hidden character in any line: one in a sum could hide what it says, so its
//   thing is left out, never mended. Money and days are fine.
// - A list from a newer home, with an area or a word this page doesn't know yet, still opens: only those things are left
//   out, and counted.
// - A track (`steps`) that isn't sound, or has a word this page doesn't know yet, goes alone: its thing stays, without it.
// - `shows` is the writer's word that no amount of money is in what it lets be seen while his page is locked. No code makes
//   or judges a mark; with none, no word is seen. One that can't be true (over a cost or a currency sign) is dropped and
//   named, never the thing. That catches slips only: "forty a week" passes, and shows.
//
// A thing says only what the record says. A day is given only when the record has it: `by` is a real last day unless
// `guess` says it is not. A field with nothing behind it is left out, and the page says so in words, never a stand-in.
import { isPlainObject } from "./canonical";
import { knownMoney, type Money, moneyProblem, unplaced } from "./money";
import { isText, read, spaced } from "./plain";
import { bodyBytes, dayAt, isDay, isMoment, open, seal, type Road, type Sealed } from "./sealed";

export const LIFE_V = 1;
export const PURPOSE_LIFE = "heycain-life";
export const THINGS_MAX = 400; // past it, or past the size, the least pressing stay home, counted in `more`
export const DUTIES_MAX = 40;
export const LIFE_MORE_MAX = 9999;
export const NEXT_MAX = 90; // the words of a next step, which a tap writes too (act.ts)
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
  day?: true; // it is done on a day he names as he picks it: his pick carries that day, and it is the thing's last day then
  who?: "me"; // picked, it is his own to do; left out, Cain's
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
export const STEP_STATES = ["done", "now", "later"] as const;
export interface Step {
  t: string; // what is done in it, at most 40
  s: (typeof STEP_STATES)[number];
  who?: (typeof WHO)[number]; // whose step it is
  on?: string; // the day it was done, or is meant for
  note?: string; // at most 60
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
  where?: string[]; // where he finds what his step needs, one to three: an https address, or plain words ("in your Gmail drafts")
  cost?: string;
  time?: string;
  ends?: string; // what finished looks like
  choice?: Choice;
  steps?: Step[]; // a big thing's track, three to seven in order: those done, the one now, those later. All done has no now
  slim?: true; // it has a track that isn't here: the list was too long for it (fitLife), or it can't be read (cleanLife, readable). Never written in the record
  moved?: string; // the day it last moved
  from?: string; // where this is known from: "your message", "an email from the county"
  on?: string; // the day of that source
  end?: (typeof ENDS)[number];
  ended?: string; // the day it ended; with end, and only then
  row?: string; // the row of Cain's own board that is this same thing, by its id there, so no page shows the two as two
  danger?: true; // someone could be hurt while it is open. A yes and no more, so it is said with the lock shut too
  shows?: (typeof SHOWS)[number]; // the writer's mark
}
// When a regular job is done, by the clock at home. on: the days of the week, 0 for Sunday: "135". Left out, it is every day.
export interface Hours {
  on?: string;
  from: string; // "06:30"
  to: string; // later that same day
}
export interface Duty {
  a: (typeof AREAS)[number];
  t: string; // "Morning and evening chores"
  how: string; // "twice a day", "school days"
  sure?: true; // he confirmed it
  hours?: Hours[]; // left out while nobody has said them
  day?: string; // once a year, by this day: "11-15"
  shows?: "all"; // as a thing's
}
export interface Life {
  v: typeof LIFE_V;
  made: string; // a moment
  tz: string;
  things: Thing[]; // in no order the page may lean on
  duties: Duty[];
  more: number; // things and regular jobs left out: too many to fit, or not fit to show
  acts?: true; // home takes his taps on these things (act.ts); left out by one that doesn't
  moves?: Moves; // left out while home has no training log to read
  money?: Money; // what his papers tell of his money (money.ts); left out while home has none
  moneyOff?: true; // it has, and that can't be used or has no room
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

type Rule = readonly [ok: (v: unknown) => boolean, not: string, words?: true];
type Rules = Readonly<Record<string, Rule>>;
const line = (max: number): Rule => [(v) => isText(v, max) && !/[^\s@]@[^\s@]/.test(read(v)), `not one plain line of at most ${max} characters with no link or address`, true];
const among = (list: readonly string[]): Rule => [(v) => typeof v === "string" && list.includes(v), "not one it knows"];
const DAY: Rule = [isDay, "not a day"];
const TRUE: Rule = [(v) => v === true, "not true or left out"];
const SUMS: Rule = line(120); // a sum or a while, with what it hangs on
const OPTION = { t: line(40), cost: SUMS, time: SUMS, crowds: line(120), good: line(120), bad: line(120), day: TRUE, who: among(["me"]) } satisfies Record<keyof Option, Rule>;
const CHOICE = {
  q: line(120),
  opts: [(v) => Array.isArray(v) && v.length >= 2 && v.length <= 4, "not two to four"],
  pick: [(v) => Number.isSafeInteger(v), "not a place in opts"],
  why: line(160),
  safe: DAY,
  none: line(160),
  lacks: [(v) => Array.isArray(v) && v.length <= 3 && v.every(line(120)[0]), "not at most 3 plain lines"],
} satisfies Record<keyof Choice, Rule>;
const STEP = { t: line(40), s: among(STEP_STATES), who: among(WHO), on: DAY, note: line(60) } satisfies Record<keyof Step, Rule>;
// Short links, by host: each of these and all under it. The list Cain's gate holds his own links to (SHORTENERS in gate/cain.ts),
// copied, as the gate reads no file of another folder; cain/tests/short-links.test.ts keeps the two equal.
export const SHORTENERS: readonly string[] = [
  "bit.ly", "bitly.com", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "v.gd", "buff.ly", "rebrand.ly", "cutt.ly",
  "shorturl.at", "tiny.cc", "rb.gy", "lnkd.in", "s.id", "t.ly", "bl.ink", "short.io", "shorturl.com", "trib.al",
  "dlvr.it", "soo.gd", "clck.ru", "qr.ae", "tr.im", "x.co", "lc.chat", "tiny.one", "surl.li", "shorte.st", "adf.ly",
  "bc.vc", "ouo.io", "cli.re", "chilp.it", "u.to", "y2u.be", "aka.ms",
];
// An address his step opens: https and a plain host, with no name or port in it, nor one spelled to look like another (xn--).
// Kept out on purpose too, as what he reads on it is its host, and read with what is encoded in it undone:
// - one with a mail address in it: that is a name, and the other side would read it;
// - one that carries another address, or is a short link: it opens somewhere else than it says;
// - a host of a network at home: it opens nowhere else, and names what stands there.
const LINK = /^https:\/\/([^/?#]+)((?:[/?#][\w./?#!&()*+,;=:%~@$'|[\]-]*)?)$/i;
const HOST = /^(?=.{1,253}$)(?:(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const NO_HOST = new RegExp(`(?:^|\\.)(?:${SHORTENERS.join("|").replaceAll(".", "\\.")})$|\\.(?:local|localhost|internal|intranet|lan|home|arpa)$`, "i");
// A path is judged as a browser settles it, and as the other side may read it: all that is encoded undone, however often, and
// what a browser takes for a letter, a dot or a slash made one. One that goes up or stays in its folder (/../), or holds a line
// break or the like, is refused. So two slashes carry an address where one is handed on, at the start of the path or after one
// of ? # & =, and anywhere with a scheme before them. Taken: two slashes further on in a path, and a bare name after =.
const CHARS = /%[0-7][\da-f]|%(?:[cd][\da-f]|(?:e[\da-f]|f[0-7]%[89ab][\da-f])%[89ab][\da-f])%[89ab][\da-f]/gi;
const said = (c: string): string => { try { return decodeURIComponent(c); } catch { return c; } };
const settled = (s: string): string => { const t = s.replace(CHARS, said).normalize("NFKC").replace(/\p{DI}/gu, "").replace(/\\/g, "/").replace(/\u3002/g, "."); return t === s ? s : settled(t); };
const UNSETTLED = /[\p{Cc}\u2028\u2029]/u, UP = /(?:^|\/)\.\.?(?:[/?#]|$)/;
const CARRIES = /[^\s/?#&=:@]@(?:[\p{L}\p{M}\p{N}_-]+\.)+\p{L}[\p{L}\p{M}]|https?:|\b(?:ftp|wss?):|:\/\/|(?:^[/ ]*|[?#&=].*)\/\/(?:[^\s/?#]*@)?(?:\[|localhost\b|0x[\da-f]|0(?:[:/?#&]|$)|\d{8}|\d+\.\d|[^\s/?#&=,+]*\.(?!html?\b)\p{L}[\p{L}\p{M}])|=www\./iu;
export const isLink = (s: unknown): s is string => {
  const [, host, path] = (typeof s === "string" && s.length <= 300 && LINK.exec(s)) || [];
  if (host === undefined || !HOST.test(host) || NO_HOST.test(host)) return false;
  const all = settled(path!), at = path!.split(/[?#]/)[0]!;
  return new URL(s as string).pathname === (at || "/") && !UP.test(settled(at)) && !UNSETTLED.test(all) && !CARRIES.test(all);
};
// Plain words are never the start of an address: one that isn't taken would stand there as words he can't open.
const isPlace = (x: unknown) => isLink(x) || (line(60)[0](x) && !/^https?:/i.test(read(x as string)));
const WHERE: Rule = [(v) => Array.isArray(v) && v.length >= 1 && v.length <= 3 && v.every(isPlace), "not one to three https addresses or plain lines"];
const THING = {
  k: [(v) => typeof v === "string" && /^[A-Za-z0-9_-]{22}$/.test(v), "not a key minted at home"],
  t: line(28), a: among(AREAS), who: among(WHO), whom: line(60), when: among(WHEN),
  by: DAY, guess: TRUE, back: DAY,
  about: line(160), next: line(NEXT_MAX), mine: line(90), can: line(160), where: WHERE, cost: SUMS, time: SUMS, ends: line(120),
  choice: [isPlainObject, "not a choice"],
  steps: [(v) => Array.isArray(v) && v.length >= 3 && v.length <= 7, "not three to seven"],
  slim: TRUE,
  moved: DAY, from: line(90), on: DAY, end: among(ENDS), ended: DAY,
  row: [(v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v), "not a row's id"],
  danger: TRUE,
  shows: among(SHOWS),
} satisfies Record<keyof Thing, Rule>;
export const THING_FIELDS: readonly string[] = Object.keys(THING);
export const CHOICE_FIELDS: readonly string[] = Object.keys(CHOICE);
export const OPTION_FIELDS: readonly string[] = Object.keys(OPTION);
export const STEP_FIELDS: readonly string[] = Object.keys(STEP);
// Of those, the ones that hold no words. Any other is words, a new one too until it is named here.
export const NO_WORDS: readonly string[] = ["k", "a", "who", "when", "by", "guess", "back", "moved", "on", "end", "ended", "row", "danger", "shows"] satisfies (keyof Thing)[];
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const isHours = (h: unknown) =>
  isPlainObject(h) && Object.keys(h).every((k) => ["on", "from", "to"].includes(k)) && [h.from, h.to].every((v) => typeof v === "string" && CLOCK.test(v)) && (h.from as string) < (h.to as string) &&
  (h.on === undefined || (typeof h.on === "string" && /^(?=.)0?1?2?3?4?5?6?$/.test(h.on)));
const HOURS: Rule = [(v) => Array.isArray(v) && v.length > 0 && v.length <= 7 && v.every(isHours), "not one to seven times of a day"];
const YEARLY: Rule = [(v) => typeof v === "string" && isDay(`2028-${v}`), "not a day of the year"]; // a leap year, so every day there is
const DUTY = { a: among(AREAS), t: line(120), how: line(120), sure: TRUE, hours: HOURS, day: YEARLY, shows: among(["all"]) } satisfies Record<keyof Duty, Rule>;
export const DUTY_FIELDS: readonly string[] = Object.keys(DUTY);
const LIFE_FIELDS = ["v", "made", "tz", "things", "duties", "more", "acts"] as const;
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
// What is wrong with a thing's track, or null. last: the day the list was made, which no done step is after.
function stepsProblem(steps: unknown, last: string): string | null {
  if (steps === undefined) return null;
  if (!THING.steps[0](steps)) return `steps: ${THING.steps[1]}`;
  let row = "";
  for (const [i, x] of (steps as unknown[]).entries()) {
    const wrong = fieldsProblem(x, STEP, ["t", "s"]);
    if (wrong) return `steps[${i}]: ${wrong}`;
    const { s, on } = x as Step;
    if (s === "done" && on !== undefined && on > last) return `steps[${i}]: on: after the day it was made`;
    row += s[0];
  }
  return /^d*(nl*)?$/.test(row) ? null : "steps: not those done, then one now, then those later";
}
// Why a mark can't be true, or null. `whole`: what is sealed of its thing or duty.
function markProblem(whole: unknown, rule: Rule): string | null {
  if (!isPlainObject(whole) || whole.shows === undefined) return null;
  if (!rule[0](whole.shows)) return `shows: ${rule[1]}`;
  const c = whole.choice, all = whole.shows === "all";
  if (all && [whole, ...(has(c, "opts") && Array.isArray(c.opts) ? c.opts : [])].some((o) => isPlainObject(o) && o.cost !== undefined)) return "shows: all, on one with a cost";
  return /\p{Sc}/u.test(JSON.stringify(all ? whole : whole.t)) ? "shows: over a currency sign" : null;
}
/** Whether a thing has a mark, and one that can be true of it. Over which words it was set, only home knows (record/marks.ts). */
export const markFits = (t: Thing): boolean => t.shows !== undefined && !markProblem(knownThing(t), THING.shows);
function thingProblem(t: unknown, last: string): string | null {
  const p = fieldsProblem(t, THING, ["k", "t", "a", "who", "when"]);
  if (p || !isPlainObject(t)) return p;
  if (t.whom !== undefined && t.who !== "wait") return "whom: on a thing that waits on nobody";
  if (t.guess && t.by === undefined) return "guess: with no day";
  if ((t.end === undefined) !== (t.ended === undefined)) return "end, ended: not both or neither";
  for (const f of ["moved", "on", "ended"] as const) if (t[f] !== undefined && (t[f] as string) > last) return `${f}: after the day it was made`;
  const c = t.choice === undefined ? null : choiceProblem(t.choice as Record<string, unknown>);
  return c ? `choice.${c}` : stepsProblem(t.steps, last) ?? markProblem(knownThing(t), THING.shows);
}
// Signs that belong to a number stay: one between two figures (1.5, 4,000, 10:30), a percent, a minus, and the point a number begins with (.5).
const bare = (s = "") => s.normalize("NFKC").toLowerCase().replace(/\p{P}/gu, (c, at: number, all: string) => {
  const before = all[at - 1] ?? " ", ofNumber = /^\.?\d/.test(all.slice(at + 1)) && (/\d/.test(before) || (c === "-" && !before.trim()) || (c === "." && !/[\p{L}.]/u.test(before)));
  return ofNumber || /[%\u2030]/.test(c) ? c : /['\u2018\u2019]/.test(c) ? "" : " ";
}).replace(/\s+/g, " ").trim();
/** Whether two lines say the same, word for word: only case, and punctuation that is no part of a number, may differ. Two with no word don't. */
export const saysSame = (a: string | undefined, b: string | undefined): boolean => bare(a) !== "" && bare(a) === bare(b);
const stepOn = (t: Pick<Thing, "steps" | "end">) => (t.end == null && Array.isArray(t.steps) ? t.steps.find((s) => s?.s === "now") : undefined);
// A next step that is one of those already done, and none still to do, is an old one, and says nothing of whose move it is.
function oldNext(t: Pick<Thing, "next" | "steps" | "end">): boolean {
  const same = t.end == null && Array.isArray(t.steps) ? t.steps.filter((s) => saysSame(t.next ?? undefined, s?.t)) : [];
  return same.length > 0 && same.every((s) => s.s === "done");
}
/** Whose move a thing is: the first of these that answers. A field left out and one that is null are the same. */
export function whoOf(t: Pick<Thing, "who" | "next" | "steps" | "end"> & { mine?: string }): Thing["who"] {
  const on = stepOn(t), next = on && oldNext(t) ? undefined : t.next, move = next ?? on?.t, { mine } = t; // with no step on, an old one is all there is
  if (t.end != null) return t.who; // it has ended: whose it was
  if (on?.who && (next == null || saysSame(next, on.t))) return on.who; // the step on names him, and no other is next
  if (t.who !== "cain") return t.who; // said to be his, or to wait on somebody
  if (move != null && !saysSame(move, mine ?? undefined)) return "cain"; // a move is written, and it isn't his part
  return mine != null ? "me" : "cain"; // his part is the only move written
}
const without = (t: unknown, gone: keyof Thing): unknown => pick(t, THING_FIELDS.filter((f) => f !== gone));
const trackless = (t: unknown) => ({ ...(without(t, "steps") as object), slim: true }); // his page has to say that there is one
/** A thing with less of its track, as a page may have it: without the notes, without the track but told so (both fitLife), and without it, as an older page knows none. */
export const lighter = ({ steps, ...rest }: Thing): Thing[] => (steps ? [{ ...rest, steps: steps.map(({ note: _, ...s }) => s) }, { ...rest, slim: true }, rest] : []);
// A thing with only the places that are sound, and which weren't. Of more than three none is better than another, so all go.
function plainWhere(t: unknown): [unknown, string | null] {
  if (!has(t, "where") || t.where === undefined || WHERE[0](t.where)) return [t, null];
  const all = Array.isArray(t.where) ? t.where : [], where = all.filter(isPlace);
  return WHERE[0](where) ? [{ ...t, where }, all.flatMap((x, i) => (isPlace(x) ? [] : [`where[${i}]: no https address it takes, nor a plain line`])).join("; ")] : [without(t, "where"), `where: ${WHERE[1]}`];
}
/** The earliest day that binds a thing: its last day when the record is sure of it, or the last safe day of a choice still open
 *  in it, whichever is first. A guess never binds. What may be put off, to which day, and what every page sorts and says by
 *  ask here, so a day he is told is one that holds. `safe`: a page that holds the choice back has its day alone. */
export const bindsOn = (t: Pick<Thing, "by" | "guess" | "choice">, safe: unknown = t.choice?.safe): string | null => [t.guess ? null : t.by, safe].filter(isDay).sort()[0] ?? null;
/** Put away, or put off to a day still to come. On that day it is back by itself, and so it is on the day that binds it,
 *  whichever is first: nothing is out of sight while its last day passes. */
export const asideOn = (t: Pick<Thing, "by" | "guess" | "choice" | "back" | "when">, today: string, bind = bindsOn(t)): boolean => (t.back ? t.back > today : t.when === "parked") && (!bind || bind > today);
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
  const o = pick(v, Object.keys(THING)), t = has(o, "steps") ? { ...o, steps: each(o.steps, (s) => pick(s, STEP_FIELDS)) } : o;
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
  const { money: was = null, moneyOff } = d as Partial<Life>, money = was && !moneyProblem(was) ? knownMoney(was) : null;
  const off = !money && (moneyOff === true || was !== null);
  return { ...o, things: each(o.things, knownThing), duties: each(o.duties, knownDuty), ...(m && { moves: m }), ...(money && { money }), ...(off && { moneyOff: true }) };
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
// An option's `day` or `who` this side can't take goes alone: it never costs him the thing. [the thing, what went]
function plainOpts(t: unknown): [unknown, string | null] {
  if (!has(t, "choice") || !has(t.choice, "opts") || !Array.isArray(t.choice.opts)) return [t, null];
  const gone: string[] = [];
  const opts = t.choice.opts.map((o, i) => ["day", "who"].reduce((x, f) => (has(x, f) && x[f] !== undefined && !OPTION[f as "day" | "who"][0](x[f]) ? (gone.push(`choice.opts[${i}]: ${f}: ${OPTION[f as "day" | "who"][1]}`), pick(x, OPTION_FIELDS.filter((g) => g !== f))) : x), o as unknown));
  return gone.length ? [{ ...t, choice: { ...t.choice, opts } }, gone.join("; ")] : [t, null];
}
function neatThing(v: unknown): unknown {
  const t = neat(v, THING);
  if (has(t, "steps")) t.steps = each(t.steps, (s) => neat(s, STEP));
  if (has(t, "where") && Array.isArray(t.where)) {
    t.where = t.where.map((x) => (typeof x === "string" ? spaced(x) : x)).filter((x) => x !== "" && x !== null);
    if (!(t.where as unknown[]).length) delete t.where;
  }
  if (!isPlainObject(t) || !isPlainObject(t.choice)) return t;
  const c = neat(t.choice, CHOICE) as Record<string, unknown>;
  if (Array.isArray(c.opts)) c.opts = c.opts.map((o) => neat(o, OPTION));
  if (Array.isArray(c.lacks)) c.lacks = c.lacks.map((l) => (typeof l === "string" ? spaced(l) : l)).filter((l) => l !== "" && l !== null);
  return { ...t, choice: c };
}
// How every sender keeps one bad thing from costing the list: what no device would take is left out, and a thing left out
// is counted in `more`. `left` says which and why, by place and field, for the sender's log. Nothing is ever cut short: half
// a sum or half a sentence would say something the record doesn't.
// A thing whose step says another has the move than it does goes with the step's word (whoOf), so no screen has two of them,
// and `odd` names it for whoever writes the list. That is no fault: nothing is left out for it. Of things
// that claim one row of the board the first one open has it, the others go without, and `odd` names those too.
// A next step that only repeats one that is done (`odd` names it) gives way to the step that is on, whoever has the move. So does
// none at all where the move is his: without one he could only end the whole. Every other stays as it is written.
export function cleanLife(d: Life): { list: Life; left: string[]; odd: string[] } {
  const left: string[] = [], odd: string[] = [];
  const day = isPlainObject(d) && isMoment(d.made) ? dayAt(d.tz) : null;
  if (!day || !Array.isArray(d.things) || !Array.isArray(d.duties)) return { list: d, left, odd };
  const last = day(d.made);
  const unmark = <T extends Thing | Duty>(t: T, rule: Rule): [T, string | null] => {
    const why = markProblem(t, rule);
    if (!why) return [t, null];
    const { shows: _, ...rest } = t;
    return [rest as T, why];
  };
  const keys = new Set<string>();
  const things: Thing[] = [], at: number[] = [];
  for (const [i, raw] of d.things.entries()) {
    const [neatly, opts] = plainOpts(neatThing(raw)), [whole, lost] = plainWhere(neatly), track = isPlainObject(whole) ? stepsProblem(whole.steps, last) : null;
    const [t, mark] = unmark((track ? trackless(whole) : whole) as Thing, THING.shows);
    const p = thingProblem(t, last) ?? (keys.has(t.k) ? "k: a key twice" : null);
    if (p) { left.push(`things[${i}]: ${p}`); continue; }
    for (const why of [opts, lost, track, mark]) if (why) left.push(`things[${i}]: ${why}`);
    keys.add(t.k);
    const who = whoOf(t), old = oldNext(t), next = (old || (who === "me" && t.next == null) ? stepOn(t)?.t : undefined) ?? t.next;
    const says = [who !== t.who && `who: ${t.who}, and its next step says ${who}`, old && "next: a step already done"].filter(Boolean);
    if (says.length) odd.push(`things[${i}]: ${says.join(", ")}`);
    const { whom, next: _, ...rest } = t;
    things.push(who === t.who && next === t.next ? t : { ...rest, who, ...(next !== undefined && { next }), ...(who === t.who && whom !== undefined && { whom }) });
    at.push(i);
  }
  const same = (t: Thing) => things.filter((o) => o === t || (t.row !== undefined && o.row === t.row));
  const firsts = things.map((t) => things.indexOf(same(t).find((o) => !o.end) ?? same(t)[0]!));
  for (const [n, first] of firsts.entries()) {
    if (first === n) continue;
    odd.push(`things[${at[n]}]: row: the one things[${at[first]}] has`);
    things[n] = without(things[n]!, "row") as Thing;
  }
  const duties: Duty[] = [];
  for (const [i, raw] of d.duties.entries()) {
    const [t, mark] = unmark(neat(raw, DUTY) as Duty, DUTY.shows);
    const p = dutyProblem(t) ?? (duties.length >= DUTIES_MAX ? "more than fit" : null);
    if (p ?? mark) left.push(`duties[${i}]: ${p ?? mark}`);
    if (!p) duties.push(t);
  }
  const wrong = d.moves === undefined ? null : movesProblem(d.moves);
  if (wrong) left.push(`moves: ${wrong}`);
  const { money, ...bare } = d, list: Life = { ...bare, things, duties, more: addMore(d.more, d.things.length - things.length + d.duties.length - duties.length) };
  if ((money ?? null) === null) return { list, left, odd };
  // His money takes only the room that all else leaves, and goes whole or not at all: half of it would be a wrong sum.
  // A coming charge alone is in no sum: one that can't be placed is told here, and knownMoney leaves it out and counts it.
  const off = moneyProblem(money) ?? (bodyBytes(known({ ...fitLife(list), money })).length > LIFE_BYTES_MAX ? "no room for it beside his things" : null);
  left.push(...(off ? [off] : unplaced(money!)).map((w) => `money: ${w}`));
  return { list: { ...list, ...(off ? { moneyOff: true } : { money }) }, left, odd };
}
const addMore = (more: number, n: number) => (Number.isSafeInteger(more) && more >= 0 ? Math.min(LIFE_MORE_MAX, more + n) : more);

// What stays home first when the list is too long: his workouts, the oldest first, then the tracks' notes, then the things that have ended, then whole tracks, then
// first, and at one `when` those with no last day before those with one.
const LEAST = ["parked", "none", "later", "month", "week", "now"];
const press = (t: Thing) => (t.ended ? `0 ${t.ended}` : `1 ${LEAST.indexOf(t.when)} ${t.by ? 99_999_999 - Number(t.by.replaceAll("-", "")) : "0"}`);
export function fitLife(d: Life): Life {
  const byLeast = d.things.map((t, i) => ({ i, p: press(t) })).sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : b.i - a.i)).map((x) => x.i);
  const things: (Thing | undefined)[] = [...d.things], bytes = (t?: Thing) => (t ? bodyBytes(knownThing(t)).length + 1 : 0);
  let size = bodyBytes(known(d)).length, gone = 0;
  const fits = () => size + String(addMore(d.more, gone)).length - String(d.more).length <= LIFE_BYTES_MAX; // the count itself grows
  const put = (i: number, t?: Thing) => { size += bytes(t) - bytes(things[i]); things[i] = t; if (!t) gone++; };
  for (const i of byLeast.slice(0, Math.max(0, things.length - THINGS_MAX))) put(i);
  // His workouts go before anything of his things. With none left there is no history here, which isn't an empty one.
  const { moves, ...rest } = d;
  const did = moves && !movesProblem(moves) ? [...knownMoves(moves).did] : [], had = did.length;
  while (did.length && !fits()) size -= bodyBytes(did.pop()!).length + 1;
  const fit: Life = did.length === had ? d : did.length ? { ...d, moves: { ...moves!, did } } : rest;
  const less = (n: number) => (i: number) => { const t = lighter(d.things[i]!)[n]; if (t) put(i, t); };
  for (const drop of [less(0), (i: number) => { if (d.things[i]!.end) put(i); }, less(1), (i: number) => put(i)]) for (const i of byLeast) {
    if (fits()) break;
    if (things[i]) drop(i);
  }
  return things.some((t, i) => t !== d.things[i]) ? { ...fit, things: things.filter((t) => t !== undefined), more: addMore(d.more, gone) } : fit;
}

// The words that may grow. One this page doesn't know yet, in the shape of a word, is a newer home's, no fault.
const GROW: [string, readonly string[]][] = [["a", AREAS], ["who", WHO], ["when", WHEN], ["end", ENDS]];
const newer = (o: unknown) => isPlainObject(o) && GROW.some(([f, list]) => typeof o[f] === "string" && /^[a-z]{1,16}$/.test(o[f]) && !list.includes(o[f]));
// A track, a place (`where`) or an option's `day` or `who` this page finds unsound, for a newer home's too, goes alone; a track leaves its mark (`slim`).
function readable(d: unknown): unknown {
  if (!isPlainObject(d) || !Array.isArray(d.things) || !Array.isArray(d.duties)) return d;
  const day = isMoment(d.made) ? dayAt(d.tz) : null, last = day?.(d.made as string);
  const things = d.things.filter((t) => !newer(t)).map((t) => (last && has(t, "steps") && stepsProblem(t.steps, last) ? trackless(t) : t)).map((t) => plainOpts(plainWhere(t)[0])[0]), duties = d.duties.filter((t) => !newer(t));
  return { ...d, things, duties, more: addMore(d.more as number, d.things.length - things.length + d.duties.length - duties.length) };
}
// Each opened thing, as home sent it: beside the list and never in it, so nothing here is shown or sealed.
const came = new WeakMap<object, Thing>();
/** A thing as home sent it, with whatever this page left out of it. A tap signs this, since home compares the whole. */
export const asItCame = (t: Thing): Thing => came.get(t) ?? t;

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
  known: (d) => {
    const list = onlyKnownLife(readable(d) as Life), sent = d.things.filter((t) => !newer(t));
    for (const [i, t] of list.things.entries()) came.set(t, sent[i]!);
    return list;
  },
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

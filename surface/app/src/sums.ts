// Amounts of money. Anything a screen says of his list has its amounts taken out first, and only a page that asks for them
// (useThings(true) in src/life-now.ts) gets them, and only while the lock is open. Today, Load, Plan and the house page
// never ask, so none is there or read aloud whether the lock is open or not.
//
// What always holds while it is shut:
// 1. What speaks of money is one whole: a thing with its choice and options, a job, a question with its answers, an event.
//    `ofMoney` is the only place that decides, and everything below is told what it said.
// 2. In such a whole no digit and no number in words is left in anything he or Cain wrote, whatever it counts,
//    but in a plain date ("Jan 12"; what is one, and the one amount that can pass for it, is in src/amounts.ts).
// 3. In any other, nothing is changed at all.
// 4. A day, a clock or a key from its own field isn't words, and stays.
// 5. A title or a button's name never has a bracket in it.
// 6. Two options that could read the same can't be tapped (isBlind; useActs in src/acts.ts holds to it).
import type { DayEvent } from "../../shared/calendar";
import type { Duty } from "../../shared/life";
import type { MailOwed } from "../../shared/mail";
import { speaksOfMoney, without } from "./amounts";
import { isStreet } from "./calendar";
import { isAside, isOpen, type One } from "./life";

export const HIDDEN = "[amount]";
export const LOCKED_SUM = "Locked";

// Not words: what these hold is a key, one of a few set names, or a day. Any other field, a new one too, is words.
const PLAIN = new Set(["k", "id", "a", "area", "who", "when", "end", "by", "back", "moved", "on", "ended", "safe", "said"]);
// Whether a whole speaks of money: it is money's own, it has a cost, or any words in it do. Give it all there is of it.
export function ofMoney(...of: readonly unknown[]): boolean {
  return of.some((v) => {
    if (typeof v === "string") return speaksOfMoney(v);
    if (Array.isArray(v)) return ofMoney(...v);
    if (!v || typeof v !== "object") return false;
    return Object.entries(v).some(([key, x]) => (key === "a" || key === "area" ? x === "money" : key === "cost" || key === "cut" ? !!x : !PLAIN.has(key) && ofMoney(x)));
  });
}
export const hide = (text: string, money: boolean): string => (money ? without(text, HIDDEN) : text);

// A title without its numbers, and without the words that only led to one: "Sample plan: $7 or $9" is "Sample plan". Null
// when no word is left to call it by.
const M = "\u0001";
const TO = "\\b(?:for|at|of|to|about|around|under|over|up|down|with|from|than|or|and|near|by|between|on|in|only|just|roughly|is|was|the|an?|few|couple)\\b";
const LED = `(?:${TO}|[-:–—,;+=&/@#])\\s*`;
const TITLE = {
  each: new RegExp(`${M}(?:\\s*/\\s?[a-z]+\\b|\\s+(?:an?|per|every)\\s+(?:day|week|month|year|hour|night|visit|person|head)\\b|\\s+per\\s+\\p{L}+|\\s+(?:each|apiece|monthly|yearly|in total|or (?:so|more|less))\\b)`, "giu"),
  // "for $400" goes whole only when nothing it could belong to follows: "Pay for $400 tires" keeps its "for".
  led: new RegExp(`(?:${LED})+${M}(?=\\s*(?:$|[.,;:!?)${M}]|(?:by|on|for|in|from|to|at|before|after|with|or|and)\\b))`, "giu"),
  // Brackets with nothing left in them but such words, and one that never closes.
  empty: new RegExp(`\\((?:${TO}|\\W)*\\)|\\((?:${TO}|\\W)*$`, "giu"),
  lead: /^(?:[^\p{L}\p{N}("“]|\b(?:for|of|to|or|and|each)\b)+/iu,
};
export function bare(text: string, money: boolean): string | null {
  const marked = money ? without(text, M) : text;
  if (marked === text) return text;
  let t = marked.replace(TITLE.each, M).replace(TITLE.led, M);
  t = t.replace(new RegExp(`\\ban?(?=\\s+${M}\\s+(\\p{L}))`, "giu"), (a, next: string) => (/[aeiou]/i.test(next) ? "an" : "a").replace(/^a/, a[0]));
  const front = t.trimStart().startsWith(M);
  t = t.replaceAll(M, " ").replace(TITLE.empty, " ").replace(/\s+/g, " ").replace(/\s+([.,;:!?)])/g, "$1").replace(/\(\s+/g, "(").trim();
  if (front) t = t.replace(TITLE.lead, "");
  t = t.replace(/[\s,;:/+&=–—-]+(?=[?!.]?$)/u, "");
  return /\p{L}{2}/u.test(t) ? t.replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : null;
}
export const NO_TITLE = "A money choice";
// What to call it while the amounts are shut: its own words, else its next step, else only what kind of thing it is.
export const titled = (text: string, money: boolean, next?: string): string => bare(text, money) ?? (next ? bare(next, money) : null) ?? NO_TITLE;

// A cost is only ever money, however it is put: the whole of it goes. What is read as a title or a row's line loses its
// numbers as a title does; the rest of its words show where one was.
function hideAll<T extends object>(of: T): T {
  const one = (key: string, v: unknown): unknown =>
    PLAIN.has(key) ? v : typeof v === "string" ? (key === "cost" ? LOCKED_SUM : hide(v, true)) : Array.isArray(v) ? v.map((x) => one("", x)) : v && typeof v === "object" ? hideAll(v) : v;
  return Object.fromEntries(Object.entries(of).map(([key, v]) => [key, one(key, v)])) as T;
}
export function hidden(t: One): One {
  if (!ofMoney(t)) return t;
  const all = hideAll(t);
  const out: One = { ...all, t: titled(t.t, true, t.next) };
  for (const line of ["next", "mine"] as const) if (t[line]) out[line] = bare(t[line], true) ?? "Its amount is locked";
  if (t.choice && all.choice) out.choice = { ...all.choice, q: titled(t.choice.q, true), opts: all.choice.opts.map((o, i) => ({ ...o, t: bare(t.choice!.opts[i].t, true) ?? `Choice ${i + 1}` })) };
  return JSON.stringify(out) === JSON.stringify(t) ? t : { ...out, cut: true };
}
export function hiddenDuty(d: Duty): Duty & { cut?: true } {
  const money = ofMoney(d);
  const out = { ...d, t: titled(d.t, money), how: hide(d.how, money) };
  return out.t === d.t && out.how === d.how ? d : { ...out, cut: true };
}
// His calendar on Today: an event is one with its place and, for a drive or a school run, with the event that is for. Its
// times are fields of their own. A place he can drive to is an address, not an amount, unless it speaks of money itself.
export const NO_NAME = "Something with an amount";
export function hiddenEvents(events: readonly DayEvent[]): DayEvent[] {
  const by = new Map(events.map((e) => [e.k, e]));
  return events.map((e) => {
    const of = by.get(e.o ?? "");
    if (!ofMoney(e.t, e.p, of?.t, of?.p)) return e;
    return { ...e, t: bare(e.t, true) ?? NO_NAME, ...(e.p && !(isStreet(e.p) && !ofMoney(e.p)) ? { p: hide(e.p, true) } : {}) };
  });
}
// His mail on Today: a matter is its line, its sender and its subject. One that costs him to leave speaks of money.
export const hiddenMail = (mail: MailOwed): MailOwed => ({
  ...mail,
  items: mail.items.map((m) => (m.n === "costs" || ofMoney(m.what, m.who, m.subj) ? { ...m, what: bare(m.what, true) ?? NO_NAME, who: bare(m.who, true) ?? "" } : m)),
});
// Whether something of it is behind the lock right now.
export const isHidden = (t: One | Duty): boolean => "cut" in t && !!t.cut;
// A choice with amounts behind the lock isn't one he can make yet: two options can read the same without them. So nothing
// on it can be tapped until the lock opens.
export const isBlind = (t: One): boolean => isHidden(t) && !!t.choice && !t.end;

// --- what the list holds on money -----------------------------------------------------------------------------

export interface Money {
  choose: One[]; // a choice of money's that is still open
  dated: One[]; // a bill or anything else of money's with a day, whoever has it, the soonest first
  costs: One[]; // what else is open and has a cost noted, in any part but Health
}
const byDay = (a: One, b: One) => (a.by ?? "9").localeCompare(b.by ?? "9") || a.t.localeCompare(b.t);
export function moneyOf(things: readonly One[], today: string): Money {
  const open = things.filter((t) => isOpen(t) && !isAside(t, today));
  const mine = open.filter((t) => t.a === "money");
  const choose = mine.filter((t) => t.choice && t.said?.act !== "pick").sort(byDay);
  return {
    choose,
    dated: mine.filter((t) => t.by && !choose.includes(t)).sort(byDay),
    costs: open.filter((t) => t.a !== "health" && t.a !== "money" && costLine(t)).sort(byDay),
  };
}
// What a thing costs as its row says it. With a choice each option has its own, so the row says it hangs on that.
export const costLine = (t: One): string | null => (t.cost ? `Cost: ${t.cost}` : t.choice?.opts.some((o) => o.cost) ? "The cost depends on what you choose" : null);

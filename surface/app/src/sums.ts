// Amounts of money. Anything a screen says of his list has its amounts taken out first, and only a page that asks for them
// (useThings(true) in src/life-now.ts) gets them, and only while the lock is open. Today, Load, Plan and the house page
// never ask, so none is there or read aloud whether the lock is open or not.
import type { Duty } from "../../shared/life";
import { isAside, isOpen, type One } from "./life";

export const HIDDEN = "[amount]";
export const LOCKED_SUM = "Locked";
const NUMBER = String.raw`\d+(?:,\d{3})*(?:\.\d+)?(?:\s?(?:k|m|bn|hundred|thousand|million)\b)?`;
const SIGN = String.raw`(?:\b(?:US|CA|AU|NZ))?[$€£¥]\s?`;
const TO = String.raw`(?:\s?(?:to|-|–|—)\s?`;
const WORD = String.raw`\s?(?:dollars?|bucks|cents|euros?|USD|EUR|GBP)\b`;
// "$400", "$1,500 to $2,100", "$20-35", "300 dollars", "USD 40".
const SUM = new RegExp(`${SIGN}${NUMBER}${TO}(?:${SIGN})?${NUMBER})?(?:${WORD})?|\\b(?:USD|EUR|GBP)\\s?${NUMBER}|\\b${NUMBER}${TO}${NUMBER})?${WORD}`, "gi");
export const hide = (text: string): string => text.replace(SUM, HIDDEN);

// A title without its amounts, and without the words that only led to one or joined two: "Sample plan: $7 or $9" is
// "Sample plan". Body text keeps its bracket, a title never has one. Null when no word is left to call it by.
const M = "\u0001";
const JOIN = String.raw`(?:\s*(?:[,/+&–—-]|\b(?:or|and|to|vs\.?|versus)\b))+\s*`;
const LED = String.raw`(?:\b(?:for|at|of|to|about|around|under|over|up|with|from|than|or|and|near|by|between|only|just|roughly)\b|[-:–—,+=&])\s*`;
const EACH = String.raw`(?:\s*/\s?[a-z]+\b|\s+(?:an?|per|every)\s+(?:day|week|month|year|hour|night|visit|person|head)\b|\s+per\s+\p{L}+|\s+(?:each|apiece|monthly|yearly|in total|or (?:so|more|less))\b)`;
const TITLE = {
  joined: new RegExp(`${M}(?:${JOIN}${M})+`, "giu"),
  each: new RegExp(`${M}${EACH}`, "giu"),
  // "for $400" goes whole only when nothing it could belong to follows: "Pay for $400 tires" keeps its "for".
  led: new RegExp(`(?:${LED})+${M}(?=\\s*(?:$|[.,;:!?)]|(?:by|on|for|in|from|to|at|before|after|with|or|and)\\b))`, "giu"),
  lead: /^(?:[\s,.;:/+&=–—-]|\b(?:for|of|to|or|and|each)\b)+/iu,
};
export function bare(text: string): string | null {
  const marked = text.replace(SUM, M);
  if (marked === text) return text;
  let t = marked.replace(TITLE.joined, M).replace(TITLE.each, M).replace(TITLE.led, M);
  t = t.replace(new RegExp(`\\ban?(?=\\s+${M}\\s+(\\p{L}))`, "giu"), (a, next: string) => (/[aeiou]/i.test(next) ? "an" : "a").replace(/^a/, a[0]));
  const front = t.trimStart().startsWith(M);
  t = t.replaceAll(M, " ").replace(/\(\s*\)/g, " ").replace(/\s+/g, " ").replace(/\s+([.,;:!?)])/g, "$1").replace(/\(\s+/g, "(").trim();
  if (front) t = t.replace(TITLE.lead, "");
  t = t.replace(/[\s,;:/+&=–—-]+(?=[?!.]?$)/u, "");
  return /\p{L}{2}/u.test(t) ? t.replace(/^\p{Ll}/u, (c) => c.toUpperCase()) : null;
}
export const hasSum = (text: string): boolean => hide(text) !== text;
export const NO_TITLE = "A money choice";
// What to call it while the amounts are shut: its own words, else its next step, else only what kind of thing it is.
export const titled = (text: string, next?: string): string => bare(text) ?? (next ? bare(next) : null) ?? NO_TITLE;

// A cost is only ever money, however it is put: the whole of it goes. What is read as a title or a row's line loses its
// amounts as a title does; the rest of its words show where one was.
function hideAll<T extends object>(of: T): T {
  const one = (key: string, v: unknown): unknown =>
    typeof v === "string" ? (key === "cost" ? LOCKED_SUM : key === "k" ? v : hide(v)) : Array.isArray(v) ? v.map((x) => one("", x)) : v && typeof v === "object" ? hideAll(v) : v;
  return Object.fromEntries(Object.entries(of).map(([key, v]) => [key, one(key, v)])) as T;
}
export function hidden(t: One): One {
  const all = hideAll(t);
  const out: One = { ...all, t: titled(t.t, t.next) };
  for (const line of ["next", "mine"] as const) if (t[line]) out[line] = bare(t[line]) ?? "Its amount is locked";
  if (t.choice && all.choice) out.choice = { ...all.choice, q: titled(t.choice.q), opts: all.choice.opts.map((o, i) => ({ ...o, t: bare(t.choice!.opts[i].t) ?? `Choice ${i + 1}` })) };
  return JSON.stringify(out) === JSON.stringify(t) ? t : { ...out, cut: true };
}
export const hiddenDuty = (d: Duty): Duty => ({ ...d, t: titled(d.t), how: hide(d.how) });
// Whether something of it is behind the lock right now.
export const isHidden = (t: One): boolean => !!t.cut;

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

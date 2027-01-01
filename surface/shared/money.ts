// His money as his own papers tell it (the optional part `money` of his open things, life.ts): what leaves each month,
// what he owes, what is coming, his pay, and what nobody could find. It is read and shown, and never acted on.
// The whole part is right or it is left out whole, since a sum with a line missing is a wrong sum. What is wrong is named by
// field and place alone, never by a word or an amount.
import { isPlainObject } from "./canonical";
import { isText, read } from "./plain";
import { isDay } from "./sealed";

export const PER = { month: 1, quarter: 3, half: 6, year: 12 } as const; // how many months one payment covers
export type Per = keyof typeof PER;
export const KINDS = ["home", "debt", "cars", "utilities", "phones", "insurance", "kids", "subscriptions", "other"] as const;
export type Kind = (typeof KINDS)[number];
// Read off a paper; worked out from several; or nobody has seen it.
export const SURE = ["seen", "worked", "guess"] as const;
export type Sure = (typeof SURE)[number];

export interface Pay { t: string; amount: number; per: Per; seen: string; note?: string }
// `day` of the month; `next` a day it is due, rolled on by `per`. `holds`: a card that other bills here are paid on, so its
// payment is in no sum.
export interface Bill extends Pay { kind: Kind; sure: Sure; day?: number; next?: string; farm?: true; holds?: true }
export interface Point { on: string; balance: number }
export interface Debt extends Point {
  t: string;
  sure: Sure;
  rate?: number;      // percent a year
  pays?: number;      // a month
  more?: true;        // what he pays holds more than the loan (taxes, insurance), so no end follows from it
  ends?: string;      // 2031-04, when a paper says so
  history?: Point[];  // oldest first, the balance itself last
  note?: string;
}
// One known charge on one day. `of` is the bill it is, so the two are one; `holds` as on a bill: a card that is a bill is
// named, so no card's payment is there twice.
export interface Coming { t: string; amount: number; on: string; of?: string; holds?: true }
export interface Money { at: string; in: Pay[]; bills: Bill[]; owed: Debt[]; coming: Coming[]; missing: string[] }

const MAX = { in: 6, bills: 120, owed: 30, coming: 60, missing: 40, history: 60 };
const NAME = 70, NOTE = 240, MOST = 10_000_000;
type Obj = Record<string, unknown>;
const has = (o: Obj, k: string) => o[k] !== undefined && o[k] !== null;
const line = (max: number) => (v: unknown) => isText(v, max) && !/[^\s@]@[^\s@]/.test(read(v));
const cents = (least: number) => (v: unknown) => typeof v === "number" && v >= least && v <= MOST && Math.abs(v * 100 - Math.round(v * 100)) < 1e-4;
const among = (list: readonly string[]) => (v: unknown) => typeof v === "string" && list.includes(v);
const yes = (v: unknown) => v === true;
type Rule = (v: unknown) => boolean;
// Each field's rule; one with a question mark may be left out.
const PAY: Record<string, Rule> = { t: line(NAME), amount: cents(0.01), per: among(Object.keys(PER)), seen: isDay, "note?": line(NOTE) };
const BILL: Record<string, Rule> = { ...PAY, kind: (v) => typeof v === "string" && /^[a-z]{1,20}$/.test(v), sure: among(SURE), "day?": (v) => Number.isSafeInteger(v) && Number(v) >= 1 && Number(v) <= 31, "next?": isDay, "farm?": yes, "holds?": yes };
const POINT: Record<string, Rule> = { on: isDay, balance: cents(0) };
const DEBT: Record<string, Rule> = { t: line(NAME), ...POINT, sure: among(SURE), "rate?": (v) => typeof v === "number" && v >= 0 && v <= 100, "pays?": cents(0.01), "more?": yes, "ends?": (v) => typeof v === "string" && isDay(`${v}-01`), "history?": Array.isArray, "note?": line(NOTE) };
const COMING: Record<string, Rule> = { t: line(NAME), amount: cents(0.01), on: isDay, "of?": line(NAME), "holds?": yes };

function rows(v: unknown, where: string, most: number, rules: Record<string, Rule>, more: (o: Obj, i: number) => string | null = () => null): string | null {
  if (!Array.isArray(v) || v.length > most) return `${where}: not a list of at most ${most}`;
  for (const [i, o] of v.entries()) {
    if (!isPlainObject(o)) return `${where}[${i}]: not one`;
    for (const [f, ok] of Object.entries(rules)) {
      const k = f.replace("?", "");
      if (k === f || has(o, k) ? !ok(o[k]) : false) return `${where}[${i}]: ${k}: not right`;
    }
    const why = more(o, i);
    if (why) return `${where}[${i}]: ${why}`;
  }
  return null;
}
const twice = (list: unknown) => { const t = (list as unknown[]).map((o) => (isPlainObject(o) ? o.t : null)); return (o: Obj, i: number) => (t.indexOf(o.t) < i ? "t: twice" : null); };

// Never throws: whatever stands here, it costs only itself.
export function moneyProblem(m: unknown): string | null {
  try { return problem(m); } catch { return "can't be read"; }
}
function problem(m: unknown): string | null {
  if (!isPlainObject(m)) return "not what his papers tell";
  const at = m.at as string;
  if (!isDay(at)) return "at: not a day";
  const late = (o: Obj) => (String(o.seen ?? o.on) > at ? `${o.seen ? "seen" : "on"}: later than at` : null);
  const bills = (Array.isArray(m.bills) ? m.bills : []) as Bill[], charges = (Array.isArray(m.coming) ? m.coming : []) as Coming[];
  const link = (o: Obj) => {
    const b = bills.find((x) => x.t === o.of);
    if (has(o, "of")) return !b ? "of: no such bill" : !b.holds !== !o.holds ? "holds: not as its bill says" : null;
    return bills.some((x) => x.t === o.t || (o.holds && x.holds && !charges.some((c) => c?.of === x.t))) ? "of: left out, and it may be one of the bills" : null;
  };
  return rows(m.in, "in", MAX.in, PAY, late)
    ?? rows(m.bills, "bills", MAX.bills, BILL, (o, i) => late(o) ?? twice(m.bills)(o, i))
    ?? rows(m.owed, "owed", MAX.owed, DEBT, (o, i) => {
      const past = (o.history ?? []) as Obj[];
      const end = past.at(-1);
      return late(o) ?? twice(m.owed)(o, i) ?? rows(past, "history", MAX.history, POINT, (p, n) => (n && String(past[n - 1]!.on) >= String(p.on) ? "on: not after the one before" : null))
        ?? (end && (end.on !== o.on || end.balance !== o.balance) ? "history: doesn't end on the balance" : null);
    })
    ?? rows(m.coming, "coming", MAX.coming, COMING, link)
    ?? (!Array.isArray(m.missing) || m.missing.length > MAX.missing ? `missing: not a list of at most ${MAX.missing}` : null)
    ?? ((i) => (i < 0 ? null : `missing[${i}]: not one plain line`))((m.missing as unknown[]).findIndex((s) => !line(NOTE)(s)));
}

const pick = <T,>(rules: Record<string, Rule>) => (o: T): T => {
  const from = o as Obj;
  return Object.fromEntries(Object.keys(rules).map((f) => f.replace("?", "")).filter((k) => has(from, k)).map((k) => [k, from[k]])) as T;
};
// Only what is named here travels, so where a number was read stays home. A kind this side doesn't know yet is "other", so its
// bill is still in the sum. Of a part moneyProblem takes.
export const knownMoney = (m: Money): Money => ({
  at: m.at, in: m.in.map(pick(PAY)),
  bills: m.bills.map((b) => ({ ...pick<Bill>(BILL)(b), kind: KINDS.includes(b.kind) ? b.kind : "other" })),
  owed: m.owed.map((d) => ({ ...pick<Debt>(DEBT)(d), ...(d.history && { history: d.history.map(pick(POINT)) }) })),
  coming: m.coming.map(pick(COMING)), missing: [...m.missing],
});

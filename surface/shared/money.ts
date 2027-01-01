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
// One known charge on one day, and it always says whose: `of` the bill it is, so the two are one, or `own` when it is none of
// them. `holds` as on a bill.
export interface Coming { t: string; amount: number; on: string; of?: string; own?: true; holds?: true }
export interface Money { at: string; in: Pay[]; bills: Bill[]; owed: Debt[]; coming: Coming[]; missing: string[] }

export const daysTo = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
// A bill's due days, by plain counting both ways from the one its paper names, or from a monthly one's `day`. from: a turn
// shortly before `near`, however old the paper; off: how far the named day stands from its `day`. null: no paper tells one.
function turns(b: Bill, near: string): { on: (k: number) => string; from: number; off: number } | null {
  if (!b.next && !(b.day && b.per === "month")) return null;
  const first = b.next ?? near, [y, mo, d] = first.split("-").map(Number), day = b.day ?? d!;
  const inMonth = (k: number) => {
    const at = new Date(Date.UTC(y!, mo! - 1 + k, 1));
    const last = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate();
    return `${at.toISOString().slice(0, 8)}${String(Math.min(day, last)).padStart(2, "0")}`;
  };
  const off = (k: number) => Math.abs(daysTo(first, inMonth(k)));
  // March 1 for a bill of the 31st is February's, so the one after it is March 31.
  const base = b.next ? [0, -1, 1].sort((x, z) => off(x) - off(z))[0]! : 0;
  const months = (Number(near.slice(0, 4)) - y!) * 12 + Number(near.slice(5, 7)) - mo!;
  return { on: (k) => (k || !b.next ? inMonth(base + k * PER[b.per]) : b.next), from: Math.floor(months / PER[b.per]) - 2, off: b.next ? off(base) : 0 };
}
// The next day it is due, today or later and never before the one its paper names; n: that many turns after it.
export function nextDue(b: Bill, today: string, n = 0): string | null {
  const t = turns(b, today);
  if (!t) return null;
  let k = Math.max(0, t.from);
  for (const end = k + 6; t.on(k) < today && k < end; ) k++;
  return t.on(k + n);
}
// The one rule for which turn of its bill a charge stands for, as the day that turn is due: the one within a week of it, before
// or after, since a payment is sent or taken a few days off and not more. No two turns are that near. null: none is.
const WEEK = 7;
export function turnOf(b: Bill, on: string): string | null {
  const t = turns(b, on);
  return (t && [0, 1, 2, 3, 4, 5].map((k) => t.on(t.from + k)).find((day) => Math.abs(daysTo(on, day)) <= WEEK)) ?? null;
}
// The one rule for two bills of one amount: whether another bill is likelier than the one a charge names, or than none for one
// said to be its own. Another is when it is of the charge's amount, that turn of it has no charge of its own among `coming`,
// and it is nearer than the named bill's, or is that very day when the named bill is of another amount. With its bill's own name,
// a charge is that bill's.
export function likelier(c: Coming, bills: readonly Bill[], coming: readonly Coming[]): boolean {
  const mine = bills.find((x) => x.t === c.of), same = (x: Bill) => whole(x.amount) === whole(c.amount);
  if (mine?.t === c.t) return false;
  const far = (turn: string | null) => (turn ? Math.abs(daysTo(c.on, turn)) : Infinity), most = mine ? far(turnOf(mine, c.on)) : Infinity;
  return bills.some((x) => {
    const turn = x !== mine && same(x) ? turnOf(x, c.on) : null;
    return !!turn && (far(turn) < most || (!far(turn) && !same(mine!))) && !coming.some((o) => o.of === x.t && turnOf(x, o.on) === turn);
  });
}

const MAX = { in: 6, bills: 120, owed: 30, coming: 60, missing: 40, history: 60 };
const NAME = 70, NOTE = 240, MOST = 10_000_000;
const SHIFT = 5; // days `next` may stand from `day`: a long weekend. Further, one of them is wrong, and counting on would skip a month
type Obj = Record<string, unknown>;
const has = (o: Obj, k: string) => o[k] !== undefined && o[k] !== null;
const line = (max: number) => (v: unknown) => isText(v, max) && !/[^\s@]@[^\s@]/.test(read(v));
const whole = (v: number) => Math.round(v * 100); // two amounts are one when their cents are
const cents = (least: number) => (v: unknown) => typeof v === "number" && v >= least && v <= MOST && Math.abs(v * 100 - whole(v)) < 1e-6; // no more off than adding cents leaves it
const among = (list: readonly string[]) => (v: unknown) => typeof v === "string" && list.includes(v);
const yes = (v: unknown) => v === true;
type Rule = (v: unknown) => boolean;
// Each field's rule; one with a question mark may be left out.
const PAY: Record<string, Rule> = { t: line(NAME), amount: cents(0.01), per: among(Object.keys(PER)), seen: isDay, "note?": line(NOTE) };
const BILL: Record<string, Rule> = { ...PAY, kind: (v) => typeof v === "string" && /^[a-z]{1,20}$/.test(v), sure: among(SURE), "day?": (v) => Number.isSafeInteger(v) && Number(v) >= 1 && Number(v) <= 31, "next?": isDay, "farm?": yes, "holds?": yes };
const POINT: Record<string, Rule> = { on: isDay, balance: cents(0) };
const DEBT: Record<string, Rule> = { t: line(NAME), ...POINT, sure: among(SURE), "rate?": (v) => typeof v === "number" && v >= 0 && v <= 100, "pays?": cents(0.01), "more?": yes, "ends?": (v) => typeof v === "string" && isDay(`${v}-01`), "history?": Array.isArray, "note?": line(NOTE) };
const COMING: Record<string, Rule> = { t: line(NAME), amount: cents(0.01), on: isDay, "of?": line(NAME), "own?": yes, "holds?": yes };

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
  const late = (k: "seen" | "on") => (o: Obj) => (String(o[k]) > at ? `${k}: later than at` : null);
  const bills = (Array.isArray(m.bills) ? m.bills : []) as Bill[];
  // Whose a coming charge is, held against every bill: a wrong word here would hide one bill or show another twice.
  const had = new Set<string>();
  const dated = (Array.isArray(m.coming) ? m.coming : []).filter((c) => isPlainObject(c) && isDay(c.on)) as Coming[]; // a later row may be none
  const whose = (_: Obj, i: number) => {
    const c = pick<Coming>(COMING)((m.coming as Coming[])[i]!);
    if (!c.of === !c.own) return "of: this or own, one of the two";
    const b = bills.find((x) => x.t === c.of), turn = b ? turnOf(b, c.on) : null, key = JSON.stringify([c.of ?? null, turn ?? c.on, ...(c.own ? [c.t, whole(c.amount)] : [])]);
    const why = c.own ? (bills.some((x) => x.t === c.t || (c.holds && x.holds)) || likelier(c, bills, dated) ? "own: it may be one of the bills" : null)
      : !b ? "of: no such bill"
      : !c.holds !== !b.holds ? "holds: not as its bill says"
      : bills.some((x) => x !== b && x.t === c.t) || likelier(c, bills, dated) ? "of: it may be another bill"
      : !turn && nextDue(b, c.on) ? "on: more than a week from any day its bill is due"
      : null;
    if (!why && had.has(key)) return "on: there already, or its bill has a charge for that turn";
    had.add(key);
    return why;
  };
  return rows(m.in, "in", MAX.in, PAY, late("seen"))
    ?? rows(m.bills, "bills", MAX.bills, BILL, (o, i) => late("seen")(o) ?? twice(m.bills)(o, i) ?? (o.day && (turns(bills[i]!, at)?.off ?? 0) > SHIFT ? "next: not near its day" : null))
    ?? rows(m.owed, "owed", MAX.owed, DEBT, (o) => {
      const past = (o.history ?? []) as Obj[];
      const end = past.at(-1);
      return late("on")(o) ?? rows(past, "history", MAX.history, POINT, (p, n) => (n && String(past[n - 1]!.on) >= String(p.on) ? "on: not after the one before" : null))
        ?? (end && (end.on !== o.on || whole(end.balance as number) !== whole(o.balance as number)) ? "history: doesn't end on the balance" : null);
    })
    ?? rows(m.coming, "coming", MAX.coming, COMING, whose)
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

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
// One known charge on one day, and it always says whose. `of`: the bill it pays, and then `turn`: which time of that bill, as the
// day that one was due, or its month for a bill with no known day. `own`: it is no bill's. `part`: one of several that together pay
// that turn. `holds` as on a bill.
export interface Coming { t: string; amount: number; on: string; of?: string; turn?: string; part?: true; own?: true; holds?: true }
// `unplaced`: how many charges were left out: what they say of their bill can't be so.
export interface Money { at: string; in: Pay[]; bills: Bill[]; owed: Debt[]; coming: Coming[]; missing: string[]; unplaced?: number }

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
// The due day a turn stands for: that very one, or the one up to SHIFT days off, since a paper may move it off a weekend. Two are never so near.
export const turnOf = (b: Bill, turn?: string) => {
  const t = isDay(turn) && turns(b, turn);
  return t ? [0, 1, 2, 3, 4, 5].map((k) => t.on(t.from + k)).find((d) => Math.abs(daysTo(d, turn!)) <= SHIFT) : turn;
};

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
const isMonth = (v: unknown) => typeof v === "string" && isDay(`${v}-01`);
type Rule = (v: unknown) => boolean;
// Each field's rule; one with a question mark may be left out.
const PAY: Record<string, Rule> = { t: line(NAME), amount: cents(0.01), per: among(Object.keys(PER)), seen: isDay, "note?": line(NOTE) };
const BILL: Record<string, Rule> = { ...PAY, kind: (v) => typeof v === "string" && /^[a-z]{1,20}$/.test(v), sure: among(SURE), "day?": (v) => Number.isSafeInteger(v) && Number(v) >= 1 && Number(v) <= 31, "next?": isDay, "farm?": yes, "holds?": yes };
const POINT: Record<string, Rule> = { on: isDay, balance: cents(0) };
const DEBT: Record<string, Rule> = { t: line(NAME), ...POINT, sure: among(SURE), "rate?": (v) => typeof v === "number" && v >= 0 && v <= 100, "pays?": cents(0.01), "more?": yes, "ends?": (v) => typeof v === "string" && isDay(`${v}-01`), "history?": Array.isArray, "note?": line(NOTE) };
const COMING: Record<string, Rule> = { t: line(NAME), amount: cents(0.01), on: isDay, "of?": line(NAME), "turn?": (v) => isDay(v) || isMonth(v), "part?": yes, "own?": yes, "holds?": yes };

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

const SPAN = 14; // days a charge may stand from the turn it pays: two weeks, so never past halfway to the next
const monthNo = (v: string) => Number(v.slice(0, 4)) * 12 + Number(v.slice(5, 7));
function wrongOf(c: Coming, { bills }: Money): string | null {
  const b = bills.find((x) => x.t === c.of), { turn } = c;
  if (!c.of === !c.own) return "of: write this, the exact name of the bill it pays, or own when it pays none, and not both";
  if (!b) {
    return c.of ? "of: no bill has that name: write its exact name, or own when it pays none"
      : turn || c.part ? `${turn ? "turn" : "part"}: only for a charge with of`
      : bills.some((x) => x.t === c.t) ? "own: a bill has this charge's name: write of and turn if it pays that bill, or call the charge something else" : null;
  }
  if (!c.holds !== !b.holds) return "holds: on its bill and not here, or here and not on its bill: write it on both or on neither";
  if (bills.some((x) => x !== b && x.t === c.t)) return "t: that is another bill's name: write that one as of if it pays it, or call the charge something else";
  const days = nextDue(b, c.on) !== null;
  if (!turn || isMonth(turn) === days) return days ? "turn: write the day the bill it pays was due, like 2027-01-14" : "turn: no day of its bill is known: write the month it pays, like 2027-01";
  if (!turnOf(b, turn)) return "turn: its bill isn't due that day: write the day its next and day count to";
  const near = (n: number) => new Date(Date.parse(c.on) + n * 86_400_000).toISOString().slice(0, turn.length);
  return near(SPAN) < turn || near(-SPAN) > turn ? "on: more than two weeks from the turn it pays: write the turn it does pay" : null;
}
// The charges that can be placed, and why each other can't. Every step sees all well-formed rows as the file gives them, never what
// another step left: what fell makes no room for what is wrong. One turn's charges stand or fall together, and a bill's with no known day.
function sorted(m: Money): { coming: Coming[]; left: string[] } {
  const all = m.coming as Coming[], shape = all.map((o) => rows([o], "", 1, COMING)?.slice(5)), file = all.filter((_, i) => !shape[i]);
  const billOf = (c: Coming) => m.bills.find((x) => x.t === c.of), same = (b: Bill, c: Coming) => (o: Coming) => o.of === c.of && o.turn && turnOf(b, o.turn) === turnOf(b, c.turn);
  // One name on one day is one charge written twice, unless each names its own bill or turn. One that is no bill's may be any of them.
  const alone = (c: Coming, b = billOf(c)) => wrongOf(c, m) ?? (file.filter((o) => o.t === c.t && o.on === c.on && (!b || same(b, c)(o))).length > 1 ? "t: another charge has this name and day: keep the right one, or call them two things" : null);
  const wrong = (c: Coming) => {
    const own = alone(c), b = billOf(c);
    if (own || !b) return own;
    const turn = file.filter(same(b, c)), months = isMonth(c.turn) ? file.filter((o) => o.of === c.of && isMonth(o.turn)) : [];
    if (turn.length > 1 && !turn.every((o) => o.part)) return "turn: another charge pays it too: keep one, or write part on each when they paid it together";
    if (c.part && (turn.length < 2 || turn.reduce((s, o) => s + whole(o.amount), 0) !== whole(b.amount))) return "part: its parts here aren't two or more that come to the bill: write what is missing, take out the rest, or put the bill's amount right if that changed";
    // No known day: whole periods apart, and one day of the month near every charge.
    const near = (day: number) => months.every((o) => Math.abs(daysTo(turns({ ...b, per: "month", day }, `${o.turn}-01`)!.on(0), o.on)) <= SPAN);
    if (months.some((o) => (monthNo(o.turn!) - monthNo(c.turn!)) % PER[b.per]) || !(b.day ? near(b.day) : Array(31).fill(0).some((_, d) => near(d + 1)))) return "turn: out of step with its bill's day or its other charges: write the turn each pays";
    return turn.some((o) => alone(o)) ? "turn: another charge of it can't be placed: put that right" : null;
  };
  const why = all.map((c, i) => shape[i] ?? wrong(c));
  // What fell and is over isn't told: it is in nothing shown.
  const over = (c: Coming, i: number) => !shape[i] && c.on < m.at && [c.turn, billOf(c) && turnOf(billOf(c)!, c.turn) || c.turn].every((d) => d && d < m.at.slice(0, d.length));
  return { coming: all.filter((_, i) => !why[i]).map(pick<Coming>(COMING)), left: all.flatMap((c, i) => (why[i] && !over(c, i) ? [`coming[${i}]: ${why[i]}`] : [])) };
}
const placed = (m: Money) => {
  const { coming, left } = sorted(m), n = Math.min(MAX.coming, (m.unplaced ?? 0) + left.length);
  return { coming, ...(n && { unplaced: n }) };
};
// Why each charge left out is left out, and what to write. Of a part moneyProblem takes.
export const unplaced = (m: Money): string[] => sorted(m).left;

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
  return rows(m.in, "in", MAX.in, PAY, late("seen"))
    ?? rows(m.bills, "bills", MAX.bills, BILL, (o, i) => late("seen")(o) ?? twice(m.bills)(o, i) ?? (o.day && (turns(bills[i]!, at)?.off ?? 0) > SHIFT ? "next: not near its day" : null))
    ?? rows(m.owed, "owed", MAX.owed, DEBT, (o) => {
      const past = (o.history ?? []) as Obj[];
      const end = past.at(-1);
      return late("on")(o) ?? rows(past, "history", MAX.history, POINT, (p, n) => (n && String(past[n - 1]!.on) >= String(p.on) ? "on: not after the one before" : null))
        ?? (end && (end.on !== o.on || whole(end.balance as number) !== whole(o.balance as number)) ? "history: doesn't end on the balance" : null);
    })
    ?? (!Array.isArray(m.coming) || m.coming.length > MAX.coming ? `coming: not a list of at most ${MAX.coming}` : null)
    ?? (has(m, "unplaced") && !(Number.isSafeInteger(m.unplaced) && Number(m.unplaced) >= 1 && Number(m.unplaced) <= MAX.coming) ? "unplaced: not a count" : null)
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
  ...placed(m), missing: [...m.missing],
});

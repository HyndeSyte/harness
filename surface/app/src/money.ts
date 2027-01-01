// His money page in plain values: what leaves each month, what is coming, what he owes, out of what his papers tell
// (shared/money.ts). Every number here is one of theirs or a sum of them. What nobody has seen says "about".
import { type Bill, type Coming, type Debt, type Kind, type Money, PER, type Pay } from "../../shared/money";
import { daySpan, longDay, monthShort, plusDays } from "./calendar";

export const AHEAD = 45; // days of Coming
const SMALL = 20;        // a month: subscriptions under this fold together
const OLD = 45;          // days after which a balance has surely moved
const KIND: Record<Kind, string> = { home: "House", debt: "Loans and cards", cars: "Cars", utilities: "Power, water and heat", phones: "Phones and internet", insurance: "Insurance", kids: "Kids", subscriptions: "Subscriptions", other: "Everything else" };
const EVERY = { month: "a month", quarter: "every three months", half: "every six months", year: "a year" } as const;

export const perMonth = (p: Pick<Pay, "amount" | "per">) => p.amount / PER[p.per]; // what it is a month
const sum = (list: readonly number[]) => Math.round(list.reduce((s, v) => s + v, 0) * 100) / 100;
// Whole dollars for a sum; to the cent for what a paper says.
export const round = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`;
export const exact = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
const about = (sure: Bill["sure"], words: string) => (sure === "guess" ? `about ${words}` : words);
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
// "Jan 9", with the year when it isn't this one.
export const short = (day: string, today: string) => `${monthShort(day)} ${Number(day.slice(8))}${day.slice(0, 4) === today.slice(0, 4) ? "" : `, ${day.slice(0, 4)}`}`;
const monthYear = (month: string) => `${new Date(`${month}-01T12:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" })} ${month.slice(0, 4)}`;
const ago = (n: number) => (n < 60 ? `${n} days ago` : n < 365 ? `about ${Math.round(n / 30.4)} months ago` : "over a year ago");

export interface Top {
  pay: number | null;      // a month; null: no paper shows it
  known: number;
  parts: { id: "bills" | "guess" | "farm" | "rest"; name: string; v: number; share: number }[];
  said: string;
  old: string | null;      // how old the oldest big number is, once that matters
  notes: string[];         // what the file says of his pay
}
export function topOf(m: Money, today: string): Top {
  const of = (f: (b: Bill) => boolean) => sum(m.bills.filter(f).map(perMonth));
  const pay = m.in.length ? sum(m.in.map(perMonth)) : null;
  const known = of(() => true), rest = pay === null ? 0 : Math.max(0, pay - known), all = Math.max(pay ?? 0, known) || 1;
  const parts = ([["bills", "Bills", of((b) => !b.farm && b.sure !== "guess")], ["guess", "Bills nobody has seen, about", of((b) => !b.farm && b.sure === "guess")], ["farm", "The farm", of((b) => !!b.farm)], ["rest", "Not seen here", rest]] as const)
    .filter(([, , v]) => v > 0).map(([id, name, v]) => ({ id, name, v, share: v / all }));
  // Big: a tenth of the whole. Old: past its own turn by more than a month.
  const [oldest] = [...m.in, ...m.bills].filter((p) => perMonth(p) >= all / 10 && days(p.seen, today) > PER[p.per] * 31 + 31).sort((x, y) => x.seen.localeCompare(y.seen));
  return {
    pay, known, parts, notes: m.in.flatMap((p) => p.note ?? []),
    said: pay === null ? `About ${round(known)} leaves in an ordinary month, as far as is known. No paper here shows your pay.`
      : known > pay ? `About ${round(known)} leaves in an ordinary month, which is more than the ${round(pay)} you take home.`
      : `About ${round(known)} of the ${round(pay)} you take home leaves in bills that are known.`,
    old: oldest ? `The oldest big number in this is ${oldest.t}, from ${short(oldest.seen, today)}.` : null,
  };
}

// The next day a bill is due, today or later, by plain counting on from the one its paper names. null: no paper names one.
export function nextDue(b: Bill, today: string, n = 0): string | null {
  if (!b.next) return null;
  const [y, mo, d] = b.next.split("-").map(Number), day = b.day ?? d!;
  const on = (k: number) => {
    const at = new Date(Date.UTC(y!, mo! - 1 + k * PER[b.per], 1));
    const last = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate();
    return `${at.toISOString().slice(0, 8)}${String(Math.min(k ? day : d!, last)).padStart(2, "0")}`;
  };
  let k = 0;
  while (on(k) < today) k++;
  return on(k + n);
}
export interface Row { b: Bill; name: string; line: string; facts: string[] }
export interface Group { id: string; name: string; v: number; share: number; guess: number; rows: Row[]; small: { name: string; line: string; rows: Row[] } | null }
function rowOf(b: Bill, today: string): Row {
  const next = nextDue(b, today), v = about(b.sure, `${exact(b.amount)} ${EVERY[b.per]}`);
  return {
    b, name: b.t, line: v,
    facts: [
      b.per !== "month" ? `That is about ${round(perMonth(b))} a month.` : null,
      next ? `Next on ${longDay(next)}${next.slice(0, 4) === today.slice(0, 4) ? "" : `, ${next.slice(0, 4)}`}.` : b.day ? `Leaves around day ${b.day} of the month.` : "No paper here says which day.",
      b.sure === "guess" ? `Nobody has seen this on a paper. It is a guess from ${short(b.seen, today)}.` : b.sure === "worked" ? `Worked out from your papers, last on ${short(b.seen, today)}.` : `Last seen ${short(b.seen, today)}.`,
      b.note ?? null,
    ].filter((s): s is string => !!s),
  };
}
const most = (x: Row, y: Row) => perMonth(y.b) - perMonth(x.b);
export function groupsOf(m: Money, today: string): Group[] {
  const make = (id: string, name: string, bills: Bill[]): Group => {
    const rows = bills.map((b) => rowOf(b, today)).sort(most), tiny = id === "subscriptions" ? rows.filter((r) => perMonth(r.b) < SMALL) : [];
    const fold = tiny.length > 2;
    return {
      id, name, v: sum(bills.map(perMonth)), share: 0, guess: sum(bills.filter((b) => b.sure === "guess").map(perMonth)), rows: fold ? rows.filter((r) => !tiny.includes(r)) : rows,
      small: fold ? { name: `${tiny.length} small ones`, line: `${about(tiny.some((r) => r.b.sure === "guess") ? "guess" : "seen", round(sum(tiny.map((r) => perMonth(r.b)))))} a month`, rows: tiny } : null,
    };
  };
  const kinds = (Object.keys(KIND) as Kind[]).map((k) => make(k, KIND[k], m.bills.filter((b) => !b.farm && b.kind === k))).sort((x, y) => y.v - x.v);
  const all = [...kinds, make("farm", "The farm", m.bills.filter((b) => b.farm))].filter((g) => g.v > 0), top = Math.max(...all.map((g) => g.v), 1);
  return all.map((g) => ({ ...g, share: g.v / top }));
}

export interface Charge { day: string; name: string; v: number; line: string; under: string | null; as: "seen" | "guess" | "holds" }
// What is coming, by day: each bill on its days, and what the file names by itself in its bill's place, so nothing is there twice.
export function comingOf(m: Money, today: string): Charge[] {
  const last = plusDays(today, AHEAD - 1);
  const due = m.bills.flatMap((b) => {
    const out: { b: Bill; day: string }[] = [];
    for (let n = 0, day = nextDue(b, today); day && day <= last; day = nextDue(b, today, ++n)) out.push({ b, day });
    return out;
  });
  const same = (c: Coming, x: { b: Bill; day: string }) => (c.of ? c.of === x.b.t && (c.on >= today || x.b.per !== "month") && Math.abs(days(c.on, x.day)) <= PER[x.b.per] * 15 : c.on === x.day && c.amount === x.b.amount);
  // One named for a day now gone counts too, but for a monthly bill: a yearly one paid early isn't due again weeks later.
  for (const c of m.coming) {
    const near = due.filter((x) => same(c, x)).sort((x, y) => Math.abs(days(c.on, x.day)) - Math.abs(days(c.on, y.day)))[0];
    if (near) due.splice(due.indexOf(near), 1);
  }
  return [
    ...due.map(({ b, day }) => ({ day, name: b.t, v: b.amount, line: about(b.sure, exact(b.amount)), under: b.per === "month" ? null : { quarter: "Every three months", half: "Every six months", year: "Once a year" }[b.per], as: b.sure === "guess" ? "guess" as const : "seen" as const })),
    ...m.coming.filter((c) => c.on >= today && c.on <= last).map((c) => ({ day: c.on, name: c.t, v: c.amount, line: exact(c.amount), under: c.holds ? "Some of the bills here are paid on it" : null, as: c.holds ? "holds" as const : "seen" as const })),
  ].sort((x, y) => x.day.localeCompare(y.day) || y.v - x.v);
}
export interface Week { id: string; name: string; rows: Charge[] }
export const weeksOf = (list: readonly Charge[], today: string): Week[] =>
  Array.from({ length: Math.ceil(AHEAD / 7) }, (_, i) => {
    const from = plusDays(today, i * 7), to = plusDays(today, Math.min(i * 7 + 6, AHEAD - 1));
    return { id: String(i), name: i ? daySpan(from, to) : "The next seven days", rows: list.filter((c) => c.day >= from && c.day <= to) };
  }).filter((w) => w.rows.length);

// When a debt is paid off: as a paper says, or by plain arithmetic once its balance, rate and payment are all known,
// the payment is for the loan alone and the balance is no guess.
export function endOf(d: Debt, today: string): string | null {
  if (d.ends) return d.ends < today.slice(0, 7) ? `It was to be paid off in ${monthYear(d.ends)}.` : `Paid off in ${monthYear(d.ends)}.`;
  if (d.rate === undefined || !d.pays || !d.balance || d.more || d.sure === "guess") return null;
  const r = d.rate / 1200, n = r ? -Math.log(1 - (r * d.balance) / d.pays) / Math.log(1 + r) : d.balance / d.pays;
  if (!Number.isFinite(n) || n > 600) return null; // the payment doesn't bring it down, or not within a lifetime of counting
  const at = new Date(Date.UTC(Number(d.on.slice(0, 4)), Number(d.on.slice(5, 7)) - 1 + Math.ceil(n - 1e-9), 1)).toISOString().slice(0, 7);
  return at < today.slice(0, 7) ? null : `At this rate it is paid off about ${monthYear(at)}.`;
}
export interface Owe { d: Debt; line: string; when: string; facts: string[]; trend: string | null }
export function oweOf(m: Money, today: string): Owe[] {
  return [...m.owed].sort((x, y) => y.balance - x.balance).map((d) => {
    const old = days(d.on, today), first = d.history && d.history.length > 1 ? d.history[0]! : null, by = first ? Math.round((first.balance - d.balance) * 100) / 100 : 0;
    return {
      d, line: d.sure === "seen" ? exact(d.balance) : `about ${round(d.balance)}`,
      when: [d.sure === "guess" ? "A guess from" : d.sure === "worked" ? "Worked out for" : "On", `${short(d.on, today)}${old > OLD ? `, ${ago(old)}, so it has likely changed` : ""}`].join(" "),
      trend: first ? (by ? `${by > 0 ? "Down" : "Up"} ${round(Math.abs(by))} since ${short(first.on, today)}.` : `The same as on ${short(first.on, today)}.`) : null,
      facts: [d.pays ? `You pay ${exact(d.pays)} a month${d.more ? ", and some of it isn't for the loan" : ""}.` : null, d.rate !== undefined ? `The rate is ${d.rate}% a year.` : null, endOf(d, today)].filter((s): s is string => !!s),
    };
  });
}
// His debts together, and that they are from different days when they are.
export function owedLine(m: Money, today: string): string {
  const on = m.owed.map((d) => d.on).sort(), v = round(sum(m.owed.map((d) => d.balance)));
  return `${v} in all${m.owed.some((d) => d.sure !== "seen") ? ", with a guess in it" : ""}. ${on[0] === on.at(-1) ? `All from ${short(on[0]!, today)}.` : `The oldest balance is from ${short(on[0]!, today)}.`}`;
}

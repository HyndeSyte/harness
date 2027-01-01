// His money page in plain values: what leaves each month, what is coming, what he owes, out of what his papers tell
// (shared/money.ts). Every number here is one of theirs or a sum of them. What nobody has seen says "about".
import { type Bill, type Coming, type Debt, type Kind, daysTo as days, type Money, nextDue, PER, type Pay, turnOf } from "../../shared/money";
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
// "Jan 9", with the year when it isn't this one.
export const short = (day: string, today: string) => `${monthShort(day)} ${Number(day.slice(8))}${day.slice(0, 4) === today.slice(0, 4) ? "" : `, ${day.slice(0, 4)}`}`;
const monthYear = (month: string) => `${new Date(`${month}-01T12:00:00Z`).toLocaleDateString("en-US", { month: "long", timeZone: "UTC" })} ${month.slice(0, 4)}`;
const ago = (n: number) => (n < 60 ? `${n} days ago` : n < 365 ? `about ${Math.round(n / 30.4)} months ago` : "over a year ago");

const guess = (b: Bill) => b.sure === "guess";
const counted = (b: Bill) => !b.holds; // a card's payment is the bills paid on it, which are here themselves

export interface Top {
  pay: number | null;      // a month; null: no paper shows it
  known: number;
  parts: { id: "bills" | "guess" | "farm" | "farm-guess" | "rest"; name: string; v: number; share: number; line: string }[];
  title: string;
  said: string;
  old: string | null;      // how old the oldest big number is, once that matters
  notes: string[];         // what the file says of his pay
}
export function topOf(m: Money, today: string): Top {
  const bills = m.bills.filter(counted), of = (f: (b: Bill) => boolean) => sum(bills.filter(f).map(perMonth));
  const pay = m.in.length ? sum(m.in.map(perMonth)) : null;
  const known = of(() => true), guessed = of(guess), rest = pay === null || !known ? 0 : Math.max(0, pay - known), all = Math.max(pay ?? 0, known) || 1;
  const parts = ([["bills", "Bills", of((b) => !b.farm && !guess(b))], ["guess", "Guessed bills", of((b) => !b.farm && guess(b))], ["farm", "The farm", of((b) => !!b.farm && !guess(b))], ["farm-guess", "The farm, guessed", of((b) => !!b.farm && guess(b))], ["rest", "The rest", rest]] as const)
    .filter(([, , v]) => v > 0).map(([id, name, v]) => ({ id, name, v, share: v / all, line: about(id.endsWith("guess") || (id === "rest" && guessed) ? "guess" : "seen", round(v)) }));
  // Big: a tenth of the whole. Old: past its own turn by more than a month.
  const [oldest] = [...m.in, ...bills].filter((p) => perMonth(p) >= all / 10 && days(p.seen, today) > PER[p.per] * 31 + 31).sort((x, y) => x.seen.localeCompare(y.seen));
  const over = pay !== null && known > pay, to = `goes to bills${guessed ? `, ${round(guessed)} of it guessed` : ""}.`;
  return {
    pay, known, parts, notes: m.in.flatMap((p) => p.note ?? []),
    title: !known ? "What your papers say about your money" : pay === null ? "Your bills, month by month" : over ? `${known - guessed > pay ? "Bills" : "With the guesses, bills"} come to more than your pay` : `Bills take about ${Math.max(1, Math.round((known / pay) * 100))}% of your pay`,
    said: !known ? m.bills.length ? `The only ${m.bills.length > 1 ? "bills here are cards" : "bill here is a card"} that other bills are paid with, so there is no month to add up yet.` : "No paper here shows a bill yet." : pay === null ? `About ${round(known)} ${to} No paper here shows your pay.` : over ? `About ${round(known)} ${to} That is more than the ${round(pay)} you take home.` : `About ${round(known)} of the ${round(pay)} you take home ${to}`,
    old: oldest ? `${oldest.t} is a big part of this, and ${"sure" in oldest && oldest.sure === "guess" ? "is a guess from" : "was last seen"} ${short(oldest.seen, today)}.` : null,
  };
}

// When a bill leaves from today to `last`: a turn a charge stands for (shared/money.ts) is that charge, on its own day, and
// every other is the bill itself. So each turn is there once, whether its charge came early, late or not at all.
function leaves(m: Money, b: Bill, today: string, last: string): { day: string; c?: Coming }[] {
  const named = m.coming.filter((c) => c.of === b.t), paid = named.map((c) => turnOf(b, c.turn));
  const out: { day: string; c?: Coming }[] = named.map((c) => ({ day: c.on, c })).filter((x) => x.day >= today && x.day <= last);
  for (let n = 0, day = nextDue(b, today); day && day <= last; day = nextDue(b, today, ++n)) if (!paid.includes(day)) out.push({ day });
  return out.sort((x, y) => x.day.localeCompare(y.day));
}
// The next of them, however far: of one turn more than it has charges, one is its own.
const nextOf = (m: Money, b: Bill, today: string) => leaves(m, b, today, nextDue(b, today, m.coming.filter((c) => c.of === b.t).length) ?? "9999")[0]?.day ?? null;

export interface Row { b: Bill; name: string; line: string; facts: string[] }
export interface Group { id: string; name: string; v: number; share: number; guess: number; rows: Row[]; small: { name: string; line: string; rows: Row[] } | null }
function rowOf(m: Money, b: Bill, today: string): Row {
  const next = nextOf(m, b, today), v = about(b.sure, `${exact(b.amount)} ${EVERY[b.per]}`);
  return {
    b, name: b.t, line: v,
    facts: [
      b.per !== "month" ? `That is about ${round(perMonth(b))} a month.` : null,
      next ? `Next on ${longDay(next)}${next.slice(0, 4) === today.slice(0, 4) ? "" : `, ${next.slice(0, 4)}`}.` : b.day ? `Leaves around day ${b.day}, but no paper here says which month.` : "No paper here says which day.",
      b.sure === "guess" ? `Nobody has seen this on a paper. It is a guess from ${short(b.seen, today)}.` : b.sure === "worked" ? `Worked out from your papers, last on ${short(b.seen, today)}.` : `Last seen ${short(b.seen, today)}.`,
      b.holds ? "Other bills here are paid with this card, so it isn't counted in the month." : null,
      b.note ?? null,
    ].filter((s): s is string => !!s),
  };
}
const most = (x: Row, y: Row) => perMonth(y.b) - perMonth(x.b);
export function groupsOf(m: Money, today: string): Group[] {
  const make = (id: string, name: string, bills: Bill[]): Group => {
    const rows = bills.map((b) => rowOf(m, b, today)).sort(most), tiny = id === "subscriptions" ? rows.filter((r) => counted(r.b) && perMonth(r.b) < SMALL) : [];
    const fold = tiny.length > 2;
    return {
      id, name, v: sum(bills.filter(counted).map(perMonth)), share: 0, guess: sum(bills.filter((b) => counted(b) && guess(b)).map(perMonth)), rows: fold ? rows.filter((r) => !tiny.includes(r)) : rows,
      small: fold ? { name: `${tiny.length} small ones`, line: `${about(tiny.some((r) => r.b.sure === "guess") ? "guess" : "seen", round(sum(tiny.map((r) => perMonth(r.b)))))} a month`, rows: tiny } : null,
    };
  };
  const kinds = (Object.keys(KIND) as Kind[]).map((k) => make(k, KIND[k], m.bills.filter((b) => !b.farm && b.kind === k))).sort((x, y) => y.v - x.v);
  const all = [...kinds, make("farm", "The farm", m.bills.filter((b) => b.farm))].filter((g) => g.rows.length || g.small), top = Math.max(...all.map((g) => g.v), 1);
  return all.map((g) => ({ ...g, share: g.v / top }));
}

const CARD = "Other bills here are paid with this card";
export interface Charge { day: string; name: string; v: number; line: string; under: string | null; as: "seen" | "guess" | "holds" }
// What is coming, by day: each bill on its turns, and what is no bill of his.
export function comingOf(m: Money, today: string): Charge[] {
  const last = plusDays(today, AHEAD - 1);
  const named = (c: Coming): Charge => ({ day: c.on, name: c.t, v: c.amount, line: exact(c.amount), under: c.holds ? CARD : null, as: c.holds ? "holds" : "seen" });
  return [
    ...m.bills.flatMap((b) => leaves(m, b, today, last).map(({ day, c }): Charge => (c ? named(c) : { day, name: b.t, v: b.amount, line: about(b.sure, exact(b.amount)), under: b.holds ? CARD : b.per === "month" ? null : { quarter: "Every three months", half: "Every six months", year: "Once a year" }[b.per], as: b.holds ? "holds" : guess(b) ? "guess" : "seen" }))),
    ...m.coming.filter((c) => c.own && c.on >= today && c.on <= last).map(named),
  ].sort((x, y) => x.day.localeCompare(y.day) || y.v - x.v);
}
// How many bills can't be in Coming, since no paper tells when they are next due.
export const dayless = (m: Money, today: string) => m.bills.filter((b) => !nextOf(m, b, today)).length;
export interface Week { id: string; name: string; rows: Charge[] }
export const weeksOf = (list: readonly Charge[], today: string): Week[] =>
  Array.from({ length: Math.ceil(AHEAD / 7) }, (_, i) => {
    const from = plusDays(today, i * 7), to = plusDays(today, Math.min(i * 7 + 6, AHEAD - 1));
    return { id: String(i), name: i ? daySpan(from, to) : "The next seven days", rows: list.filter((c) => c.day >= from && c.day <= to) };
  }).filter((w) => w.rows.length);

// When a debt is paid off: as a paper says, or by plain arithmetic once its balance, rate and payment are all known,
// the payment is for the loan alone and the balance is no guess.
export function endOf(d: Debt, today: string): string | null {
  if (d.ends) return d.ends < today.slice(0, 7) ? `It was to be paid off in ${monthYear(d.ends)}.` : `It will be paid off in ${monthYear(d.ends)}.`;
  if (d.rate === undefined || !d.pays || !d.balance || d.more || d.sure === "guess") return null;
  const r = d.rate / 1200, n = r ? -Math.log(1 - (r * d.balance) / d.pays) / Math.log(1 + r) : d.balance / d.pays;
  if (!Number.isFinite(n) || n > 600) return null; // the payment doesn't bring it down, or not within a lifetime of counting
  const at = new Date(Date.UTC(Number(d.on.slice(0, 4)), Number(d.on.slice(5, 7)) - 1 + Math.ceil(n - 1e-9), 1)).toISOString().slice(0, 7);
  return at < today.slice(0, 7) ? null : `At this rate it is paid off about ${monthYear(at)}.`;
}
export interface Owe { d: Debt; name: string; line: string; when: string; facts: string[]; trend: string | null }
// Which way it goes, from the balance before this one, which is said where its line has more days. Of a guess nobody knows.
function trendOf(d: Debt, today: string): string | null {
  const past = d.sure === "guess" ? [] : (d.history ?? []).filter((p) => p.on < d.on).sort((x, y) => y.on.localeCompare(x.on)), [before] = past;
  if (!before) return null;
  const by = sum([before.balance, -d.balance]), since = `${short(before.on, today)}${past.length > 1 ? ", the balance before this one" : ""}`;
  if (Math.abs(by) < 1) return `${by || d.sure !== "seen" ? "About the same" : "The same"} as on ${since}.`;
  return `${by > 0 ? "Down" : "Up"} ${about(d.sure === "seen" ? "seen" : "guess", round(Math.abs(by)))} since ${since}.`;
}
export function oweOf(m: Money, today: string): Owe[] {
  // Numbered by their place in the file, so the number stays the debt's when the balances change places.
  const list = m.owed.map((d, i) => ({ d, nth: m.owed.slice(0, i + 1).filter((x) => x.t === d.t).length })).sort((x, y) => y.d.balance - x.d.balance);
  return list.map(({ d, nth }) => {
    const old = days(d.on, today), like = m.owed.filter((x) => x.t === d.t).length, paid = !d.balance;
    return {
      d, name: like > 1 ? `${d.t}, ${nth} of ${like}` : d.t,
      line: paid ? (d.sure === "seen" ? "Paid off" : "Likely paid off") : d.sure === "seen" ? exact(d.balance) : `about ${(d.balance < 1 ? exact : round)(d.balance)}`,
      when: [d.sure === "guess" ? "A guess from" : d.sure === "worked" ? "Worked out for" : "On", `${short(d.on, today)}${old > OLD ? `, ${ago(old)}, so ${paid ? "check it is still $0" : "it has likely changed"}` : ""}`].join(" "),
      trend: trendOf(d, today),
      facts: [like > 1 ? `${like} debts here share this name.` : null, ...(paid ? [] : [d.pays ? `You pay ${exact(d.pays)} a month${d.more ? ", and some of it isn't for the loan" : ""}.` : null, d.rate !== undefined ? `The rate is ${d.rate}% a year.` : null, endOf(d, today)])].filter((s): s is string => !!s),
    };
  });
}
// His debts together, what of that nobody has seen, and that they are from different days when they are. Its shares are of the
// whole as it is read: they never come to more, none is $0, and "all" is said only of all.
export function owedLine(m: Money, today: string): string {
  const on = m.owed.map((d) => d.on).sort(), of = (sure?: Debt["sure"]) => sum(m.owed.filter((d) => !sure || d.sure === sure).map((d) => d.balance)), has = (sure: Debt["sure"]) => m.owed.some((d) => d.sure === sure);
  const all = Math.round(of()), guessed = Math.round(of("guess")), left = all - guessed, worked = of("seen") ? Math.min(Math.round(of("worked")), left) : left;
  const share = (sure: Debt["sure"], v: number, words: string, none: string) => (!has(sure) ? null : !v ? `with ${none} in it` : `${v < all ? round(v) : of(sure) === of() ? "all" : "nearly all"} of it ${words}`);
  const parts = [share("guess", guessed, "a guess", "a guess"), share("worked", worked, "worked out", "a worked number")].filter(Boolean);
  return `${[`${parts.length ? "About " : ""}${round(of())} in all`, ...parts].join(", ")}. ${on[0] === on.at(-1) ? `All from ${short(on[0]!, today)}.` : `The oldest balance is from ${short(on[0]!, today)}.`}`;
}

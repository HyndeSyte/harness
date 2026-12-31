// One store of things: his open things (surface/shared/life.ts), what waits on his tap, and the mail he owes, as the
// sentences and lists every screen draws from, so no two screens can disagree. Plain functions. What he answered on this
// device is laid over the record first (`laid`), and the screens only ever see the result.
//
// It says what the record says. A thing with no day says so; a guessed day says it is a guess; a day gone by is said
// calmly and never moved. A thing that came here short (src/sums.ts) says that, and is never guessed about. On Today money
// is only "needs a look" and health isn't named at all; neither is ever read aloud. On Load health is counted, and none of
// it is named.
import { AREAS, type Duty, type Life, type Thing } from "../../shared/life";
import type { MailOwed, Matter } from "../../shared/mail";
import { plusDays } from "./calendar";
import type { AreaId } from "./look";
import { byLine, dayWord, sorted } from "./owed";
import { word, words } from "./time";

export const AREA_NAMES: Record<AreaId, string> = { family: "Family", work: "Work", farm: "Farm", money: "Money", home: "Home", health: "Health and fitness", self: "Yourself", cain: "Cain" };
export const isPrivate = (a: AreaId) => a === "money" || a === "health";

// --- his answers, laid over ---------------------------------------------------------------------------------

// What he did to a thing on this device. Whoever keeps these drops one once home has settled it, so here the newest wins.
// off: put off to `day`. back: brought back, from ended or from put away. pick: option `opt` of its choice, or none (-1).
export interface Said {
  k: string;
  act: "done" | "gone" | "take" | "off" | "back" | "pick";
  day?: string;
  opt?: number;
  at: string; // a moment
}
export interface One extends Thing {
  said?: Said;
  cut?: Cut; // most of it was left out before a screen got it (src/sums.ts)
  decideBy?: string; // with cut only: the last day its choice is safe, a day and never words
}
// Said on every short row, so it never passes for the whole. open: the lock is, but this page never shows the rest.
export type Cut = "shut" | "open";
export const restLine = (t: { cut?: Cut }): string | null => (t.cut === "open" ? "Open it for the rest" : null);

export function laid(life: Pick<Life, "things">, said: readonly Said[], today: string): One[] {
  const last = new Map<string, Said>();
  for (const s of said) if (!last.has(s.k) || s.at >= last.get(s.k)!.at) last.set(s.k, s);
  return life.things.map((t) => {
    const s = last.get(t.k);
    if (!s) return t;
    if (s.act === "done" || s.act === "gone") return { ...t, end: s.act, ended: today, said: s };
    // A day put off moves only when it comes back. Its last day stays where it is.
    if (s.act === "off") return s.day ? { ...t, back: s.day, said: s } : t;
    if (s.act === "back") {
      const { end: _e, ended: _d, back: _b, ...rest } = t;
      return { ...rest, when: t.when === "parked" ? "none" : t.when, said: s };
    }
    // Asked for, not started: it stays his until home says Cain has it.
    return { ...t, said: s };
  });
}
export function saidLine(t: One, today: string): string | null {
  const s = t.said;
  if (!s) return null;
  switch (s.act) {
    case "done":
      return "You marked it done.";
    case "gone":
      return "You let it go.";
    case "take":
      return t.who === "cain" ? null : "You asked Cain to take it. He hasn't started yet.";
    case "off":
      return isAside(t, today) ? `You put it off. It comes back ${onDay(t.back!, today)}.` : t.back! > today ? "You put it off, but its last day has come." : `You put it off. It came back ${onDay(t.back!, today)}.`;
    case "back":
      return "You brought it back.";
    case "pick":
      return s.opt === undefined || s.opt < 0 ? "You said none of these." : `You picked: ${t.choice?.opts[s.opt]?.t ?? "one of them"}.`;
  }
}

const LAST = "9999-12-31";

// --- one thing ----------------------------------------------------------------------------------------------

// A day from today: "today", "Friday" inside a week, else "January 31", with the year once it is nearly a year away.
export const onDay = (day: string, today: string) =>
  `${dayWord(day, today)}${Math.abs(Date.parse(day) - Date.parse(today)) > 300 * 86_400_000 ? `, ${day.slice(0, 4)}` : ""}`;
export const isOpen = (t: Thing) => !t.end;
// The earliest day that binds it: its last day when the record is sure of it, or the last safe day of a choice still open in
// it, whichever is first. A guess never binds. Every page, order and line asks here, so no two of them name another day.
const safeDay = (t: One) => (t.end || t.said?.act === "pick" ? null : (t.choice?.safe ?? t.decideBy ?? null));
export function bindDay(t: One): string | null {
  const [by, safe] = [t.guess ? null : (t.by ?? null), safeDay(t)];
  return safe && (!by || safe <= by) ? safe : by;
}
// The next day it has: the soonest still ahead of that safe day and its own last day, so one gone by never hides the other.
// With none ahead, the latest gone one.
export function nextDay(t: One, today: string): string | null {
  const days = [safeDay(t), t.guess ? null : (t.by ?? null)].filter((d): d is string => !!d).sort();
  return days.find((d) => d >= today) ?? days[days.length - 1] ?? null;
}
// The soonest first, by the day that binds, else by a guessed one.
export const byDay = (a: One, b: One) => (bindDay(a) ?? a.by ?? LAST).localeCompare(bindDay(b) ?? b.by ?? LAST);
// Put away, or put off to a day still to come. On that day it is back by itself, and so it is on its real last day, whichever
// is first: nothing is out of sight while its last day passes. Every page and line asks here.
export const isAside = (t: One, today: string) => (t.back ? t.back > today : t.when === "parked") && (bindDay(t) ?? LAST) > today;
export const isHis = (t: One, today: string) => isOpen(t) && t.who === "me" && !isAside(t, today);

export function dueLine(t: Thing, today: string): string | null {
  if (!t.by) return null;
  const day = onDay(t.by, today);
  if (t.by < today) return `${t.guess ? "Was guessed for" : "Was due"} ${day}. Still open.`;
  return t.guess ? `Around ${day}, a guess` : `Due ${day}`;
}
const safeLine = (safe: string, today: string) => `${safe < today ? "The last safe day was" : "Decide by"} ${onDay(safe, today)}`;
// The same day where what it asks is locked: the day alone.
const bareLine = (day: string, today: string) => (day < today ? `Was ${onDay(day, today)}` : Cap(onDay(day, today)));
// The day that binds, in words, then its own last day when that is another. A choice's day says what to do by it, and is named
// too where it is the next one with its own last day gone by.
export function dayLines(t: One, today: string): string[] {
  const safe = safeDay(t);
  const first = safe && (bindDay(t) === safe || nextDay(t, today) === safe) ? safeLine(safe, today) : null;
  return [first, t.by === safe ? null : dueLine(t, today)].filter((l): l is string => !!l);
}
// In a row, where there is room for one. One gone by leaves room for the next, which is still to come.
export const bindLine = (t: One, today: string): string | null => dayLines(t, today).slice(0, (bindDay(t) ?? today) < today ? 2 : 1).join(". ") || null;
// Only for a thing that is aside. Any other has no such line.
export const backLine = (t: One, today: string) => (!isAside(t, today) ? null : t.back ? `Back ${onDay(t.back, today)}` : "No date yet");
// Whose move it is, with what the move is when the record has it.
export function moveLine(t: One, today: string): string {
  if (t.end) return `${t.end === "done" ? "Done" : "Let go"}${t.ended ? ` ${onDay(t.ended, today)}` : ""}`;
  const back = backLine(t, today);
  if (back) return back;
  if (t.who === "wait") return `Waiting on ${t.whom ?? "someone else"}`;
  return t.who === "cain" ? "Cain is on it" : (t.mine ?? t.next ?? "Yours");
}

export const TIMES = [
  { id: "now", name: "Now" },
  { id: "week", name: "This week" },
  { id: "month", name: "This month" },
  { id: "later", name: "Later" },
  { id: "none", name: "No day yet" },
] as const;
export type TimeId = (typeof TIMES)[number]["id"];
// When it is for. A real last day that has come near says it better than the word written beside it days ago; a guess doesn't.
export function timeOf(t: One, today: string): TimeId {
  if (t.back && t.back <= today) return "now";
  const by = bindDay(t);
  if (by && by <= today) return "now";
  const soon = !!by && by <= plusDays(today, 7);
  if (t.when === "now" || (soon && t.when === "week")) return t.when;
  return soon ? "week" : t.when === "parked" ? "none" : t.when;
}
const at = (t: One, today: string) => TIMES.findIndex((x) => x.id === timeOf(t, today));
const byPress = (today: string) => (a: One, b: One) =>
  at(a, today) - at(b, today) || byDay(a, b) || a.t.localeCompare(b.t) || a.k.localeCompare(b.k);
export const byTime = (things: readonly One[], today: string) =>
  TIMES.map((x) => ({ ...x, things: things.filter((t) => timeOf(t, today) === x.id).sort(byPress(today)) })).filter((g) => g.things.length);

// --- Load: a row for each part of his life ------------------------------------------------------------------

export const CROWDED = 4; // this many of his in one part is a crowd. Only his count
export interface Lane {
  a: AreaId;
  name: string;
  his: One[];
  waits: One[];
  cain: One[];
  aside: One[];
  ended: One[];
  duties: Duty[];
  near: One | null; // the one of his whose next day is the nearest. Never a guess, never Cain's
  crowded: boolean;
}
export function lanes(things: readonly One[], duties: readonly Duty[], today: string): Lane[] {
  return AREAS.map((a) => {
    const all = things.filter((t) => t.a === a).sort(byPress(today));
    const live = all.filter((t) => isOpen(t) && !isAside(t, today));
    const [his, waits, cain] = (["me", "wait", "cain"] as const).map((w) => live.filter((t) => t.who === w));
    const mine = duties.filter((d) => d.a === a);
    const next = (t: One) => nextDay(t, today)!;
    const dated = his.filter(bindDay).sort((x, y) => next(x).localeCompare(next(y)));
    return {
      a,
      name: AREA_NAMES[a],
      his,
      waits,
      cain,
      aside: all.filter((t) => isOpen(t) && isAside(t, today)).sort((x, y) => (x.back ?? LAST).localeCompare(y.back ?? LAST)),
      ended: all.filter((t) => t.end).sort((x, y) => (y.ended ?? "").localeCompare(x.ended ?? "")),
      duties: mine,
      // One still ahead comes before one gone by, which stays in the row's own list.
      near: dated.find((t) => next(t) >= today) ?? dated[dated.length - 1] ?? null,
      crowded: his.length >= CROWDED,
    };
  });
}
const Cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const thingsAre = (n: number, said = word(n)) => `${Cap(said)} ${n === 1 ? "thing is" : "things are"}`;
// Health is never in it, locked or open, so what it says is of the parts it counted ("here"), true whatever health holds.
export function loadHead(all: readonly Lane[], more = 0): { finding: string; sub: string } {
  const rows = all.filter((l) => l.a !== "health");
  const his = rows.reduce((n, l) => n + l.his.length, 0);
  const cain = rows.reduce((n, l) => n + l.cain.length, 0);
  const full = rows.filter((l) => l.crowded).sort((a, b) => b.his.length - a.his.length);
  const names = full.map((l) => l.name);
  const [nHis, nCain, nMore] = words(full.length ? full[0].his.length : his, cain, more);
  // With some of the list still at home, nothing here is proof that there is none.
  const moving = cain ? `Cain is moving ${nCain}.` : more ? "" : "Cain has nothing under way here.";
  const kept = more ? ` ${Cap(nMore)} more stayed home.` : "";
  if (full.length)
    return {
      finding: full.length === 1 ? `${names[0]} is the crowded one` : full.length === 2 ? `${names[0]} and ${names[1]} are crowded` : `${Cap(word(full.length))} parts are crowded`,
      sub: `${thingsAre(full[0].his.length, nHis)} yours ${full.length === 1 ? "there" : `in ${names[0]}`}. ${moving}${kept}`,
    };
  return { finding: his ? `${thingsAre(his, nHis)} yours` : more ? "The list here isn't whole" : "Nothing counted here is yours", sub: `${moving}${kept}`.trim() };
}
// Of that one it names the day it was picked by, and no other.
export function nearLine({ near }: Lane, today: string): string | null {
  const day = near && nextDay(near, today);
  return !day ? null : day === safeDay(near) ? (near.cut === "shut" ? bareLine : safeLine)(day, today) : dueLine(near, today)!.replace(". Still open.", "");
}
// A row as a screen reader says it, in one go. Of money it says how many, never which or when.
export function laneSpoken(l: Lane, today: string): string {
  const near = isPrivate(l.a) ? null : nearLine(l, today);
  const parts = [
    l.his.length ? `${word(l.his.length)} yours` : null,
    l.waits.length ? `${word(l.waits.length)} waiting on someone` : null,
    l.cain.length ? `Cain is moving ${word(l.cain.length)}` : null,
    l.aside.length ? `${word(l.aside.length)} set aside` : null,
  ].filter(Boolean);
  return [l.name, parts.length ? Cap(parts.join(", ")) : "Nothing open", near && `${l.near!.t}, ${near[0].toLowerCase()}${near.slice(1)}`, l.a === "work" && "Busy hours only", dutiesLine(l)]
    .filter(Boolean)
    .join(". ");
}

// A thing in its row: the move, when it says more than whose it is, then its last day.
export const thingLine = (t: One, today: string, moveSaid = false): string | null => {
  const move = moveSaid ? null : t.end || isAside(t, today) || t.who === "wait" ? moveLine(t, today) : (t.mine ?? t.next ?? (t.choice ? "Yours to choose" : null));
  return [move, t.end ? null : t.cut === "shut" && bindDay(t) && bindDay(t) === safeDay(t) ? bareLine(nextDay(t, today)!, today) : bindLine(t, today), restLine(t)].filter(Boolean).map((l) => l!.replace(/\.$/, "")).join(". ") || null;
};
// Set aside, with a day to come back first and the ones without under one heading that says so.
export const hasBack = (t: One, today: string) => !!t.back && isAside(t, today);
// How many jobs stand every week, however many there are. Their names, and which aren't confirmed, are in the opened row.
export function dutiesLine(l: Lane): string | null {
  const n = l.duties.length;
  return n ? `${Cap(words(n)[0])} regular ${n === 1 ? "job" : "jobs"}` : null;
}
export function dutiesHead(duties: readonly Duty[]): string {
  const name = duties.length === 1 ? "Regular job" : "Regular jobs";
  return duties.some((d) => d.sure) ? name : `${name}, ${duties.length === 1 ? "not" : "none"} confirmed yet`;
}
export const laneFolds = (l: Lane): { id: string; name: string; things: One[] }[] =>
  [
    { id: "cain", name: `Cain is moving ${l.cain.length}`, things: l.cain },
    { id: "aside", name: `Set aside: ${l.aside.length}`, things: l.aside },
    { id: "ended", name: `Done or let go: ${l.ended.length}`, things: l.ended },
  ].filter((f) => f.things.length);

// --- a thing's own sheet ------------------------------------------------------------------------------------

// What is known about it, each under its own name. What the sheet already says as the move isn't said twice.
export function facts(t: One, today: string): [string, string][] {
  const said = moveLine(t, today);
  const all: [string, string | null | undefined][] = [
    ["Your part", t.mine],
    ["Next step", t.next],
    ["If Cain took it", t.can],
    ["Cost", t.cost],
    ["Time", t.time],
    ["Finished when", t.ends],
    ["Last moved", t.moved && Cap(onDay(t.moved, today))],
    ["Known from", t.from && `${Cap(t.from)}${t.on ? `, ${onDay(t.on, today)}` : ""}`],
  ];
  return all.filter((f): f is [string, string] => !!f[1] && f[1] !== said);
}

// What he would act on stays in sight; the background is one tap down.
const UP = new Set(["Your part", "Next step", "Cost", "Time"]);
export const isUp = (label: string) => UP.has(label);

// --- Today: what needs him ----------------------------------------------------------------------------------

export const FIRST = 3;
// What waits on his tap, as the board hands it over: a question of Cain's, or a thing on the older list.
export interface Waiting {
  id: string;
  title: string;
  line?: string | null; // where they are, when that isn't here
  bare?: true; // it says only that there are some, so all of it can be read aloud
  many?: number; // how many it stands for, when that is more than itself
}
export interface Need {
  id: string; // unique across what it can come from
  from: "ask" | "thing" | "mail" | "private";
  ref: string; // the ask's id, the thing's or the matter's k, or the area
  title: string;
  line: string | null;
  due: string | null; // its next day (nextDay)
  late?: true; // it, or something in a private one, has a last day or a last safe day today or behind it
  aloud: string; // what "read out" may say of it
  many?: number; // how many it counts for, so the count is the same with the lock shut and open
}
type Ranked = Need & { rank: number; gone?: string | null }; // gone: the day it is ordered by among what is just past
export interface NeedsOf {
  things: readonly One[];
  asks?: readonly Waiting[];
  mail?: MailOwed | null;
  today: string;
}
// By what is lost and by when: a last day inside a week, the nearest first; then what is just past, the newest first; then
// Cain's questions, since his work stops on them; then mail that costs or lapses; then the rest.
export function needs({ things, asks = [], mail = null, today }: NeedsOf): Need[] {
  const week = plusDays(today, 7);
  const rank = (due: string | null, other: number) => (due && due >= today && due <= week ? 0 : due && due < today ? 1 : other);
  const out: Ranked[] = asks.map((a) => ({ id: `ask-${a.id}`, from: "ask", ref: a.id, title: a.title, line: a.line ?? null, due: null, aloud: a.bare ? a.title : "A question from Cain", rank: 2, ...(a.many ? { many: a.many } : null) }));
  const shut = new Map<AreaId, Ranked>();
  for (const t of things) {
    // Answered here already, or not his move, or nothing about it is near.
    if (!isHis(t, today) || (t.said && t.said.act !== "back")) continue;
    const [bind, due] = [bindDay(t), nextDay(t, today)];
    const time = timeOf(t, today);
    if (time !== "now" && time !== "week" && !(due && due <= week)) continue;
    const gone = bind && bind < today && due! >= today ? bind : null; // with both its days past, the latest is the one it goes by
    // A next day inside the week says more than one just past; one further off says less.
    const r = rank(gone && due! > week ? gone : due, time === "now" ? 4 : 6);
    const past = bind && bind <= today ? { late: true as const } : null;
    if (isPrivate(t.a)) {
      const had = shut.get(t.a);
      const first = !had || r < had.rank || (r === had.rank && (due ?? LAST) < (had.due ?? LAST));
      const late = had?.late || !!past;
      if (had && late) had.late = true;
      if (first) shut.set(t.a, { ...(late ? { late: true } : null), id: `private-${t.a}`, from: "private", ref: t.a, title: t.a === "health" ? "Something private needs a look" : `${AREA_NAMES[t.a]} needs a look`, line: null, due, aloud: "", rank: r, gone });
      continue;
    }
    const day = bindLine(t, today);
    const line = [day, t.choice ? null : t.mine, restLine(t)].filter(Boolean).join(". ").replace(/\.\. /g, ". ");
    out.push({ id: `thing-${t.k}`, from: "thing", ref: t.k, title: t.choice?.q ?? t.t, line: line || null, due, aloud: t.choice?.q ?? [t.t, day].filter(Boolean).join(", "), rank: r, gone, ...past });
  }
  out.push(...shut.values());
  if (mail) {
    const { first, wait } = sorted(mail);
    for (const m of [...first, ...wait]) {
      const due = m.by ?? null;
      const other = m.f ? 7 : m.n === "costs" || m.n === "lapses" ? 3 : 5;
      // Who it is from and what kind it is. Its own words can hold an amount, and are on the mail page.
      out.push({ id: `mail-${m.k}`, from: "mail", ref: m.k, title: `An email from ${m.who}`, line: [WAITS[m.w], byLine(m, today)].filter(Boolean).join(". "), due, aloud: "An email that is waiting on you", rank: m.f ? 7 : rank(due, other) });
    }
  }
  const order = out.map((n, i) => ({ n, i }));
  // Inside one rank the order given stands, but by the day where there is one.
  order.sort((x, y) => x.n.rank - y.n.rank || (x.n.rank === 0 ? x.n.due!.localeCompare(y.n.due!) : x.n.rank === 1 ? (y.n.gone ?? y.n.due!).localeCompare(x.n.gone ?? x.n.due!) : 0) || x.i - y.i);
  return order.map(({ n: { rank: _r, gone: _g, ...need } }) => need);
}
const WAITS: Record<Matter["w"], string> = { person: "Someone is waiting", office: "An office is waiting", account: "It is about one of your accounts" };
export const counted = (list: readonly Need[]) => list.reduce((n, x) => n + (x.many ?? 1), 0);
export const needTitle = (n: number) => (n === 0 ? "Nothing needs you" : n === 1 ? "One thing needs you" : `${Cap(word(n))} things need you`);
// What is under the first three, never a bare count when one of them has a day. Money and health keep theirs.
export function moreLine(rest: readonly Need[], today: string): string | null {
  if (!rest.length) return null;
  const due = rest.flatMap((n) => (n.due && n.due >= today && n.from !== "private" ? [n.due] : [])).sort()[0];
  return `${Cap(words(counted(rest))[0])} more${due ? `, earliest by ${onDay(due, today)}` : ""}`;
}

// For a day with nothing on it: up to three of his that could be done, none of them already asking for him. A guess at
// what fits is never made: only what is his, is here whole, has no question open, and isn't money or health.
export function goodFor(things: readonly One[], asked: readonly Need[], today: string): One[] {
  const taken = new Set(asked.filter((n) => n.from === "thing").map((n) => n.ref));
  return things.filter((t) => isHis(t, today) && !t.said && !t.cut && !t.choice && !isPrivate(t.a) && !taken.has(t.k)).sort(byPress(today)).slice(0, FIRST);
}
// Said only when it is so: nothing of his has its last day today or behind it.
export const restful = (asked: readonly Need[], today: string) => !asked.some((n) => n.late || (n.due && n.due <= today));

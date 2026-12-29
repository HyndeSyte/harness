// One store of things: his open things (surface/shared/life.ts), what waits on his tap, and the mail he owes, as the
// sentences and lists every screen draws from, so no two screens can disagree. Plain functions. What he answered on this
// device is laid over the record first (`laid`), and the screens only ever see the result.
//
// It says what the record says. A thing with no day says so; a guessed day says it is a guess; a day gone by is said
// calmly and never moved. On Today money is only "needs a look" and health isn't
// named at all; neither is ever read aloud. On Load health is counted, and none of it is named.
import { AREAS, type Duty, type Life, type Thing } from "../../shared/life";
import { plusDays } from "./calendar";
import type { AreaId } from "./look";
import { dayWord } from "./owed";
import { word, words } from "./time";

export const AREA_NAMES: Record<AreaId, string> = { family: "Family", work: "Work", farm: "Farm", money: "Money", home: "Home", health: "Health", self: "Yourself", cain: "Cain" };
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
}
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
// Its last day, when the record is sure of it. A guess never acts as one.
export const lastDay = (t: Thing): string | null => (t.by && !t.guess ? t.by : null);
// Put away, or put off to a day still to come. On that day it is back by itself, and so it is on its real last day, whichever
// is first: nothing is out of sight while its last day passes. Every page and line asks here.
export const isAside = (t: Thing, today: string) => (t.back ? t.back > today : t.when === "parked") && (lastDay(t) ?? LAST) > today;
export const isHis = (t: Thing, today: string) => isOpen(t) && t.who === "me" && !isAside(t, today);

export function dueLine(t: Thing, today: string): string | null {
  if (!t.by) return null;
  const day = onDay(t.by, today);
  if (t.by < today) return `${t.guess ? "Was guessed for" : "Was due"} ${day}. Still open.`;
  return t.guess ? `Around ${day}, a guess` : `Due ${day}`;
}
// Only for a thing that is aside. Any other has no such line.
export const backLine = (t: Thing, today: string) => (!isAside(t, today) ? null : t.back ? `Back ${onDay(t.back, today)}` : "No day to come back");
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
export function timeOf(t: Thing, today: string): TimeId {
  if (t.back && t.back <= today) return "now";
  const by = lastDay(t);
  if (by && by <= today) return "now";
  const soon = !!by && by <= plusDays(today, 7);
  if (t.when === "now" || (soon && t.when === "week")) return t.when;
  return soon ? "week" : t.when === "parked" ? "none" : t.when;
}
const at = (t: Thing, today: string) => TIMES.findIndex((x) => x.id === timeOf(t, today));
const byPress = (today: string) => (a: Thing, b: Thing) =>
  at(a, today) - at(b, today) || (a.by ?? LAST).localeCompare(b.by ?? LAST) || a.t.localeCompare(b.t) || a.k.localeCompare(b.k);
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
  near: One | null; // the nearest real last day among his. Never a guess, never Cain's
  crowded: boolean;
}
export function lanes(things: readonly One[], duties: readonly Duty[], today: string): Lane[] {
  return AREAS.map((a) => {
    const all = things.filter((t) => t.a === a).sort(byPress(today));
    const live = all.filter((t) => isOpen(t) && !isAside(t, today));
    const [his, waits, cain] = (["me", "wait", "cain"] as const).map((w) => live.filter((t) => t.who === w));
    const mine = duties.filter((d) => d.a === a);
    const dated = his.filter(lastDay).sort((x, y) => x.by!.localeCompare(y.by!));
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
      near: dated.find((t) => t.by! >= today) ?? dated[dated.length - 1] ?? null,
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
  return { finding: his ? `${thingsAre(his, nHis)} yours` : more ? "The list here isn't whole" : "Nothing counted here is yours", sub: `${moving}${his && !more ? " No part counted here is piling up." : ""}${kept}`.trim() };
}
export const nearLine = (l: Lane, today: string) => (l.near ? `${l.near.by! < today ? "Was due" : "Due"} ${onDay(l.near.by!, today)}` : null);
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
  return [move, t.end ? null : dueLine(t, today)].filter(Boolean).map((l) => l!.replace(/\.$/, "")).join(". ") || null;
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

// One store of things: his open things (surface/shared/life.ts), what waits on his tap, and the mail he owes, as the
// sentences and lists every screen draws from, so no two screens can disagree. Plain functions. What he did here
// that home has taken is laid over the record first (src/life-now.ts), and the screens only ever see the result.
//
// It says what the record says. A thing with no day says so; a guessed day says it is a guess; a day gone by is said
// calmly and never moved. A thing that came here short (src/sums.ts) says that, and is never guessed about. On Today money
// is only "needs a look" and health isn't named at all; neither is ever read aloud. On Load health is counted, and none of
// it is named.
import { AREAS, asideOn, bindsOn, saysSame, whoOf, type Duty, type Life, type Step, type Thing } from "../../shared/life";
import { unwritten } from "../../shared/act";
import type { MailOwed, Matter } from "../../shared/mail";
import { plusDays } from "./calendar";
import type { AreaId } from "./shapes";
import { byLine, dayWord, sorted } from "./owed";
import { word, words } from "./time";

export const AREA_NAMES: Record<AreaId, string> = { family: "Family", work: "Work", farm: "Farm", money: "Money", home: "Home", health: "Health and fitness", self: "Yourself", cain: "Cain" };
export const isPrivate = (a: AreaId) => a === "money" || a === "health";

export interface One extends Thing {
  told?: true; // he said none of its choices would do, and nothing has changed since: it is Cain's move (src/life-now.ts). Set only from what home said it did
  cut?: Cut; // most of it was left out before a screen got it (src/sums.ts)
  blank?: true; // its next step isn't written yet, where the words that say so were left out: with the lock open only (src/sums.ts), and on Today (src/lock.ts)
  settled?: { who: Thing["who"]; same: boolean }; // whose it is, and whether its next step is the one that is on, from before words were left out of both (sumless, src/lock.ts)
  bare?: true; // with cut "open" only: nothing more is held of it than is shown
  placed?: true; // it has places (where) that the lock holds back
  decideBy?: string; // with cut only: the last day its choice is safe, a day and never words
}
// Said on every short row, so it never passes for the whole. open: the lock is, but this page never shows the rest.
export type Cut = "shut" | "open";

const LAST = "9999-12-31";

// --- one thing ----------------------------------------------------------------------------------------------

// A day from today: "today", "Friday" inside a week, else "January 31", with the year once it is nearly a year away.
export const onDay = (day: string, today: string) =>
  `${dayWord(day, today)}${Math.abs(Date.parse(day) - Date.parse(today)) > 300 * 86_400_000 ? `, ${day.slice(0, 4)}` : ""}`;
export const isOpen = (t: Thing) => !t.end;
// The earliest day that binds it (shared/life.ts), but for a choice he has answered or that is over. Every page, order and line
// asks here, so no two of them name another day.
const safeDay = (t: One) => (t.end || t.told ? null : (t.choice?.safe ?? t.decideBy ?? null));
export const bindDay = (t: One): string | null => bindsOn(t, safeDay(t));
// The next day it has: the soonest still ahead of that safe day and its own last day, so one gone by never hides the other.
// With none ahead, the latest gone one. A locked thing has one day only, and it is this one (src/sums.ts, hidden).
export function nextDay(t: One, today: string): string | null {
  const days = [safeDay(t), t.guess ? null : (t.by ?? null)].filter((d): d is string => !!d).sort();
  return days.find((d) => d >= today) ?? days[days.length - 1] ?? null;
}
// The soonest first, by the day that binds, else by a guessed one.
export const byDay = (a: One, b: One) => (bindDay(a) ?? a.by ?? LAST).localeCompare(bindDay(b) ?? b.by ?? LAST);
// Put away, or put off and not back yet. Every page and line asks here.
export const isAside = (t: One, today: string) => asideOn(t, today, bindDay(t));
// Whose move it is. Every page, row and count asks here, and nothing asks the thing's own word for it: what its next step says
// is newer, and what he has just answered is Cain's.
export const holder = (t: One): Thing["who"] => (t.told ? "cain" : (t.settled?.who ?? whoOf(t)));
export const isHis = (t: One, today: string) => isOpen(t) && holder(t) === "me" && !isAside(t, today);

const STILL = ". Still open.";
export function dueLine(t: One, today: string): string | null {
  if (!t.by) return null;
  const day = onDay(t.by, today);
  // Locked: the same few words for every thing, so they don't tell which of them is a choice.
  if (t.cut === "shut") return `${t.guess ? (t.by < today ? "Was guessed for" : "Around") : t.by < today ? "Was due" : "By"} ${day}`;
  if (t.by < today) return `${t.guess ? "Was guessed for" : "Was due"} ${day}${STILL}`;
  return t.guess ? `Around ${day}, a guess` : `Due ${day}`;
}
// A choice's safe day, by whose move it is, before and after: his to answer by, Cain's to ask him by, or one that waits on
// someone else's answer, which he is never blamed for.
export function safeLine(t: One, safe: string, today: string): string {
  const day = onDay(safe, today);
  if (safe >= today) return `${holder(t) === "cain" ? "Cain is to ask you by" : "Decide by"} ${day}`;
  return `${{ me: "Your answer was due", cain: "Cain was to ask you by", wait: `${t.whom ? `An answer from ${t.whom}` : "Someone else's answer"} was due` }[holder(t)]} ${day}`;
}
// The day that binds, in words, then its own last day when that is another. A choice's day says what to do by it, and is named
// too where it is the next one with its own last day gone by.
export function dayLines(t: One, today: string): string[] {
  const safe = safeDay(t);
  const first = safe && (bindDay(t) === safe || nextDay(t, today) === safe) ? safeLine(t, safe, today) : null;
  return [first, t.by === safe ? null : dueLine(t, today)].filter((l): l is string => !!l);
}
// In a row, where there is room for one. One gone by leaves room for the next, which is still to come.
export const bindLine = (t: One, today: string): string | null => dayLines(t, today).slice(0, (bindDay(t) ?? today) < today ? 2 : 1).join(". ") || null;
// Said first, in the same few words shut and open: they name nothing of it.
export const DANGER = "Someone could get hurt";
export const dangerLine = (t: One): string | null => (t.danger && !t.end ? DANGER : null);
// Only for a thing that is aside. Any other has no such line.
export const backLine = (t: One, today: string) => (!isAside(t, today) ? null : t.back ? `Back ${onDay(t.back, today)}` : "No date yet");
// Right after his tap: he did his part, and Cain hasn't read it yet.
export const ON_CAIN = "Waiting on Cain";
export const CAIN_HAS = "Cain has it";
export const isBlank = (t: One): boolean => !!t.blank || unwritten(t.next);
/** What is said of a thing that is Cain's: that it waits on him, while he has still to write what comes next, or that he has it. */
export const cainLine = (t: One) => (t.told || isBlank(t) ? ON_CAIN : CAIN_HAS);
// Whose move it is, with what the move is when the record has it.
export function moveLine(t: One, today: string): string {
  if (t.end) return `${t.end === "done" ? "Done" : "Let go"}${t.ended ? ` ${onDay(t.ended, today)}` : ""}`;
  const back = backLine(t, today);
  if (back) return back;
  const who = holder(t);
  if (who === "wait") return `Waiting on ${t.whom ?? "someone else"}`;
  if (t.told) return "You said none of these. Cain has been told.";
  return who === "cain" ? cainLine(t) : (t.mine ?? t.next ?? "Yours");
}

// --- A thing with steps ---------------------------------------------------------------------------------------
// Only a thing that is whole here has them (src/sums.ts takes them off with the rest).
/** It has steps, here or only at home (`slim`). */
export const hasTrack = (t: One) => !!(t.steps || t.slim);
export const nowStep = (t: One) => (t.cut ? undefined : t.steps?.find((s) => s.s === "now"));
/** Its next step is the one that is on. */
export const sameStep = (t: One): boolean => t.settled?.same ?? saysSame(t.next, nowStep(t)?.t);
// "still" is no one's: the thing is over, or put off.
export type Turn = "his" | "cain" | "waits" | "still";
export const turnOf = (t: One, today: string): Turn => (t.end || isAside(t, today) ? "still" : ({ wait: "waits", cain: "cain", me: "his" } as const)[holder(t)]);
export const turnLine = (t: One, today: string, turn = turnOf(t, today)) => ({ his: "Your move", cain: cainLine(t), waits: `Waiting on ${t.whom ?? "someone else"}`, still: moveLine(t, today) })[turn];
// Whose the step is that is on. The thing's, but where his move is another than that step and someone else has the step.
export function stepTurn(t: One, today: string): Turn {
  const turn = turnOf(t, today), on = nowStep(t);
  return turn !== "his" || !on?.who || on.who === "me" || sameStep(t) ? turn : on.who === "wait" ? "waits" : "cain";
}
export const movedLine = (t: One, today: string) => (t.moved ? `Last moved ${onDay(t.moved, today)}` : null);
// How a step stands, its day and its note. Of the one that is on, its label says how (Turn in components/Track.tsx). A day
// of a step that isn't done and has passed is said as passed, never as one to come.
export const stepNote = (s: Step, over: boolean, today: string) => {
  const day = s.on && onDay(s.on, today);
  return [s.s === "done" ? ["Done", day].filter(Boolean).join(" ") : over ? "Not done" : s.s === "later" ? "Later" : null, s.s !== "done" && day && (s.on! < today ? `Was due ${day}` : Cap(day)), s.note].filter(Boolean).join(". ") || null;
};
// Where it stands in its steps, in words: seen beside the bar, and heard.
export const placeSay = (t: One, i = (t.steps ?? []).findIndex((s) => s.s === "now")) => (!t.steps ? "Its steps can't be shown here" : i < 0 ? "Every step is done" : `Step ${i + 1} of ${t.steps.length}`);
/** What comes next is his own next step, another than the one that is on. */
export const nextOwn = (t: One, today: string): boolean => turnOf(t, today) === "his" && !!t.next && !sameStep(t);
// What comes next. When it is his, that is what his next step says; the step's own words may be about the whole of it.
export function nextSay(t: One, today: string): string | null {
  const next = nextOwn(t, today) ? t.next : nowStep(t)?.t;
  return next === SHORT ? next : next ? `Next: ${next}` : null;
}
const low = (s: string) => s.startsWith("Cain") ? s : s[0].toLowerCase() + s.slice(1);
// What a screen reader hears for the mark: where it is and whose move, which the eye has from the colour.
export function stepSay(t: One, today: string, i = (t.steps ?? []).findIndex((s) => s.s === "now")): string {
  const turn = i < 0 ? turnOf(t, today) : stepTurn(t, today);
  const how = turn === "his" ? "needs you" : turn === "still" ? (!t.end ? "set aside" : i < 0 ? low(moveLine(t, today)) : "not done") : low(turnLine(t, today, turn));
  if (i < 0) return t.end && !hasTrack(t) ? moveLine(t, today) : `${placeSay(t)}, ${how}`;
  const s = t.steps![i].s;
  return `${placeSay(t, i)}, ${s === "now" || (s === "later" && t.end) ? how : s}`;
}
const TURNS: readonly Turn[] = ["his", "cain", "waits", "still"];
// The big ones, those that need him first. Never health, whose name isn't said on this page.
const isBig = (t: One, today: string) => !t.cut && hasTrack(t) && t.a !== "health" && isOpen(t) && !isAside(t, today);
export const bigOnes = (things: readonly One[], today: string) =>
  things
    .filter((t) => isBig(t, today))
    .sort((a, b) => TURNS.indexOf(turnOf(a, today)) - TURNS.indexOf(turnOf(b, today)) || byPress(today)(a, b));

const AHEAD = 14; // days
// Today's: his move, or a day close by.
export const nearOnes = (things: readonly One[], today: string) =>
  bigOnes(things, today).filter((t) => turnOf(t, today) === "his" || [nextDay(t, today), ...t.steps!.map((s) => (s.s === "done" ? null : s.on))].some((d) => !!d && d >= today && d <= plusDays(today, AHEAD)));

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
    const [his, waits, cain] = (["me", "wait", "cain"] as const).map((w) => live.filter((t) => holder(t) === w));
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
// The number over Load is the one every page gives (needs), so what is under it is only the rest: how much of his can wait,
// where the crowd is, and what Cain has. Health's own count is never in it, locked or open, and it says so.
// joined: the things a question of Cain's stands for (Need.with). Those are in that number already, so they are not in the rest.
export const canWait = (rows: readonly Lane[], today: string, joined: readonly string[] = []): string | null => {
  const n = rows.filter((l) => l.a !== "health").reduce((m, l) => m + l.his.filter((t) => !pressing(t, today) && !joined.includes(t.k)).length, 0);
  return n ? `${Cap(word(n))} more can wait, not counting health` : null;
};
export function loadSub(all: readonly Lane[], today: string, more = 0, joined: readonly string[] = []): string {
  const rows = all.filter((l) => l.a !== "health");
  const cain = rows.reduce((n, l) => n + l.cain.length, 0);
  const full = rows.filter((l) => l.crowded).sort((a, b) => b.his.length - a.his.length).map((l) => l.name);
  const wait = canWait(all, today, joined);
  return [
    wait && `${wait}.`,
    full.length === 1 ? `${full[0]} is the crowded one.` : full.length === 2 ? `${full[0]} and ${full[1]} are crowded.` : full.length ? `${Cap(word(full.length))} parts are crowded.` : null,
    // With some of the list still at home, nothing here is proof that there is none.
    cain ? `Cain is moving ${word(cain)} of your things.` : more ? null : "Cain has nothing under way here.",
    more ? `${Cap(word(more))} more stayed home.` : null,
  ].filter(Boolean).join(" ");
}
// Of that one it names the day it was picked by, and no other.
export function nearLine({ near }: Lane, today: string): string | null {
  const day = near && nextDay(near, today);
  return !day ? null : day === safeDay(near) ? safeLine(near, day, today) : dueLine(near, today)!.replace(STILL, "");
}
// The same after a name and a comma. A weekday or a month keeps its capital.
export const inLine = (s: string) => s.replace(/^(Due|By|Decide|Was|Your|An|Someone|Around|Today|Tomorrow|Yesterday)\b/, (w) => w.toLowerCase());
// A row as a screen reader says it, in one go. Of money it says how many, never which or when.
export function laneSpoken(l: Lane, today: string): string {
  const near = isPrivate(l.a) ? null : nearLine(l, today);
  const parts = [
    l.his.length ? `${word(l.his.length)} yours` : null,
    l.waits.length ? `${word(l.waits.length)} waiting on someone` : null,
    l.cain.length ? `Cain is moving ${word(l.cain.length)}` : null,
    l.aside.length ? `${word(l.aside.length)} set aside` : null,
  ].filter(Boolean);
  return [l.name, parts.length ? Cap(parts.join(", ")) : "Nothing open", near && `${l.near!.t}, ${inLine(near)}`, l.a === "work" && "Busy hours only", dutiesLine(l)]
    .filter(Boolean)
    .join(". ");
}

// A thing in its row: the move, when it says more than whose it is, then its last day.
export const thingLine = (t: One, today: string, moveSaid = false): string | null => {
  const who = holder(t);
  // What Cain has says his step, never the part in it that is for later.
  const step = who === "cain" ? (isBlank(t) ? ON_CAIN : t.next) : (t.mine ?? t.next ?? (t.choice ? "Yours to choose" : null));
  const move = moveSaid ? null : t.end || isAside(t, today) || who === "wait" ? moveLine(t, today) : t.told ? "You said none of these" : step;
  return [dangerLine(t), move, t.end ? null : bindLine(t, today)].filter(Boolean).map((l) => l!.replace(/\.$/, "")).join(". ") || null;
};
// Where it is set aside: what it is, then its day and who has it. Out of sight for weeks, its name alone says too little.
export const asideLine = (t: One, today: string, moveSaid = false): string | null => [t.about?.replace(/\.$/, ""), thingLine(t, today, moveSaid)].filter(Boolean).join(". ") || null;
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
// What is folded away never hides that someone could get hurt: the row to it says so.
export const hurtsIn = (things: readonly One[]): string | null => things.map(dangerLine).find(Boolean) ?? null;
export const laneFolds = (l: Lane): { id: string; name: string; things: One[] }[] =>
  [
    { id: "cain", name: `Cain is moving ${l.cain.length}`, things: l.cain },
    { id: "aside", name: `Set aside: ${l.aside.length}`, things: l.aside },
    { id: "ended", name: `Done or let go: ${l.ended.length}`, things: l.ended },
  ].filter((f) => f.things.length);

// --- a thing's own sheet ------------------------------------------------------------------------------------

// What is known about it, each under its own name. What the sheet already says as the move isn't said twice.
export function facts(t: One, today: string, said = moveLine(t, today)): [string, string][] {
  const his = holder(t) !== "cain"; // what Cain has names his step as his, and no part of it as the move now
  const all: [string, string | null | undefined][] = [
    [his ? "Your part" : "Yours, later", t.mine],
    [his || unwritten(t.next) ? "Next step" : "Cain's next step", t.next],
    ["If Cain took it", his ? t.can : null],
    ["Cost", t.cost],
    ["Time", t.time],
    ["Finished when", t.ends],
    ["Last moved", t.moved && Cap(onDay(t.moved, today))],
    ["Known from", t.from && `${Cap(t.from)}${t.on ? `, ${onDay(t.on, today)}` : ""}`],
  ];
  return all.filter((f): f is [string, string] => !!f[1] && f[1] !== said);
}

// What he would act on stays in sight; the background is one tap down.
const UP = new Set(["Your part", "Yours, later", "Next step", "Cain's next step", "Cost", "Time"]);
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
  rows?: readonly string[]; // the rows of Cain's board it is about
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
  hurts?: string[]; // the things (k) it says someone could get hurt by: one that only shares its part isn't said by it
  many?: number; // how many it counts for, so the count is the same with the lock shut and open
  elsewhere?: boolean; // a question's: it holds an amount, so Today names it and it is answered on Needs you
  with?: string[]; // a question's: the things (k) it is about, each one entry with it and counted there
}
interface Place {
  rank: number;
  at: string | null; // the day it is ordered by inside its rank
}
type Ranked = Need & Place;
// Inside one rank the order given stands, but by the day where there is one.
const inRank = (x: Place, y: Place): number => x.rank - y.rank || (x.rank === 0 ? x.at!.localeCompare(y.at!) : x.rank === 1 ? y.at!.localeCompare(x.at!) : 0);
export interface NeedsOf {
  things: readonly One[];
  asks?: readonly Waiting[];
  mail?: MailOwed | null;
  today: string;
}
// By what is lost and by when: a last day inside a week, the nearest first; then what is just past, the newest first; then
// Cain's questions, since his work stops on them; then mail that costs or lapses; then the rest.
export const HELD = "Details locked";
export const SHORT = "Tap for the details";
const heldLine = (cut: One["cut"]) => (cut === "shut" ? HELD : cut ? SHORT : null);
// What is under its name there. `step`: its next step in place of his part, for the row whose button says he did that.
export function needLine(t: One, today: string, step = false): string {
  const day = bindLine(t, today), words = t.choice ? null : step ? t.next : (t.mine ?? t.next);
  return [dangerLine(t), day, words ?? (day ? null : ((t.bare ? null : heldLine(t.cut)) ?? "No day yet"))].filter(Boolean).join(". ").replace(/\.\. /g, ". ");
}
// His move, and someone could be hurt or something about it is near. Any other of his can wait.
export function pressing(t: One, today: string): boolean {
  const due = nextDay(t, today);
  return isHis(t, today) && (!!t.danger || ["now", "week"].includes(timeOf(t, today)) || (!!due && due <= plusDays(today, 7)));
}
// The things each question is about: the one open thing on a row, where it is his and one question is asked there. With more than
// one of either nobody can say which goes with which, so each is an entry of its own.
function about(things: readonly One[], asks: readonly Waiting[]): One[][] {
  const all = asks.flatMap((a) => a.rows ?? []);
  return asks.map((a) =>
    (a.rows ?? []).flatMap((row) => {
      const on = things.filter((t) => t.row === row && isOpen(t));
      return on.length === 1 && holder(on[0]) === "me" && all.filter((r) => r === row).length === 1 ? on : [];
    }),
  );
}
const rank = (due: string | null, today: string, other: number) => (due && due >= today && due <= plusDays(today, 7) ? 0 : due && due < today ? 1 : other);
function placeOf(t: One, today: string): Place {
  const [bind, due] = [bindDay(t), nextDay(t, today)];
  const gone = bind && bind < today && due! >= today ? bind : null; // with both its days past, the latest is the one it goes by
  // A next day inside the week says more than one just past; one further off says less.
  const r = t.danger ? -1 : rank(gone && due! > plusDays(today, 7) ? gone : due, today, timeOf(t, today) === "now" ? 4 : 6);
  return { rank: r, at: r === 1 ? (gone ?? due) : due };
}
const isLate = (t: One, today: string) => (bindDay(t) ?? LAST) <= today;
// A question with the things it is about: its own words, and under them that someone could get hurt, and the nearest day of those, as that thing's row says it.
// Of money and health no day is said, as in their one row. Its place is the sooner of its own and theirs.
function asked(of: readonly One[], today: string, many = 1) {
  const his = of.filter((t) => isHis(t, today)).map((t) => ({ t, place: placeOf(t, today) })).sort((x, y) => inRank(x.place, y.place) || (x.place.at ?? LAST).localeCompare(y.place.at ?? LAST));
  // The soonest day that binds, gone by or not; a guessed one only where none does, and for several never.
  const open = his.map(({ t }) => t).filter((t) => !isPrivate(t.a) && (many > 1 ? bindDay(t) : bindLine(t, today))).sort((x, y) => (bindDay(x) ?? LAST).localeCompare(bindDay(y) ?? LAST))[0];
  const day = open && bindDay(open);
  const near = open && many > 1 ? day && `One ${day < today ? "was due" : "is due by"} ${onDay(day, today)}` : open && bindLine(open, today);
  const hurts = his.flatMap(({ t }) => (dangerLine(t) ? [t.k] : []));
  return { his, open, hurts, line: [hurts.length ? DANGER : null, near].filter(Boolean).join(". ") || null };
}
/** What the questions on these rows carry of the things joined to them, as their card says it. */
export const askLine = (things: readonly One[], joined: readonly string[], rows: readonly (string | null | undefined)[], today: string, many?: number) =>
  asked(things.filter((t) => t.row && rows.includes(t.row) && joined.includes(t.k)), today, many).line;
function askNeed(a: Waiting, of: readonly One[], today: string): Ranked {
  const { his, open, hurts, line } = asked(of, today, a.many);
  const place = his[0]?.place.rank < 2 ? his[0].place : { rank: 2, at: null };
  return {
    ...place,
    id: `ask-${a.id}`,
    from: "ask",
    ref: a.id,
    title: a.title,
    line: a.line && line ? `${a.line.replace(/\.$/, "")}. ${line}` : line || a.line || null,
    due: (open && nextDay(open, today)) || null,
    aloud: [a.bare ? a.title : "A question from Cain", line].filter(Boolean).join(a.bare ? ". " : ", "),
    ...(his.some(({ t }) => isLate(t, today)) ? { late: true } : null),
    ...(a.many ? { many: a.many } : null),
    ...(hurts.length ? { hurts } : null),
    ...(his.length ? { with: his.map(({ t }) => t.k) } : null),
  };
}
export function needs({ things, asks = [], mail = null, today }: NeedsOf): Need[] {
  const of = about(things, asks);
  const out: Ranked[] = asks.map((a, i) => askNeed(a, of[i], today));
  const shut = new Map<AreaId, Ranked>();
  const joined = new Set(of.flat());
  for (const t of things) {
    if (joined.has(t) || !pressing(t, today)) continue;
    const due = nextDay(t, today);
    const place = placeOf(t, today);
    const past = isLate(t, today) ? { late: true as const } : null;
    if (isPrivate(t.a)) {
      const had = shut.get(t.a);
      const sooner = had && inRank(place, had);
      const first = !had || sooner! < 0 || (sooner === 0 && (due ?? LAST) < (had.due ?? LAST));
      const late = had?.late || !!past;
      const line = had?.line ?? dangerLine(t);
      const hurts = [...(had?.hurts ?? []), ...(t.danger ? [t.k] : [])];
      if (had) Object.assign(had, { line, hurts }, late && { late });
      if (first) shut.set(t.a, { ...(late ? { late: true } : null), id: `private-${t.a}`, from: "private", ref: t.a, title: t.a === "health" ? "Something private needs a look" : `${AREA_NAMES[t.a]} needs a look`, line, hurts, due, aloud: "", ...place });
      continue;
    }
    const day = t.choice ? null : bindLine(t, today);
    out.push({ id: `thing-${t.k}`, from: "thing", ref: t.k, title: t.choice?.q ?? t.t, line: needLine(t, today), due, aloud: [t.choice?.q ?? t.t, dangerLine(t), day].filter(Boolean).join(", "), ...place, ...past, ...(t.danger ? { hurts: [t.k] } : null) });
  }
  // Health has one row at most, so a danger of its that someone else has is said on it, and so nothing of how many there are.
  const health = shut.get("health");
  const others = health ? things.filter((t) => t.a === "health" && dangerLine(t) && ![...out, health].some((n) => n.hurts?.includes(t.k))) : [];
  if (health && others.length) Object.assign(health, { line: DANGER, hurts: [...health.hurts!, ...others.map((t) => t.k)], rank: -1 });
  // A danger is heard as well as seen, in the words its locked row has. Of one without it nothing is read out.
  for (const n of shut.values()) if (n.hurts?.length) n.aloud = `${n.title}, ${DANGER}`;
  out.push(...shut.values());
  if (mail) {
    const { first, wait } = sorted(mail);
    for (const m of [...first, ...wait]) {
      const due = m.by ?? null;
      const other = m.f ? 7 : m.n === "costs" || m.n === "lapses" ? 3 : 5;
      // Who it is from and what kind it is. Its own words can hold an amount, and are on the mail page.
      out.push({ id: `mail-${m.k}`, from: "mail", ref: m.k, title: `An email from ${m.who}`, line: [WAITS[m.w], byLine(m, today)].filter(Boolean).join(". "), due, aloud: "An email that is waiting on you", rank: m.f ? 7 : rank(due, today, other), at: due });
    }
  }
  const order = out.map((n, i) => ({ n, i }));
  order.sort((x, y) => inRank(x.n, y.n) || x.i - y.i);
  return order.map(({ n: { rank: _r, at: _a, ...need } }) => need);
}
const WAITS: Record<Matter["w"], string> = { person: "Someone is waiting", office: "An office is waiting", account: "It is about one of your accounts" };
export const counted = (list: readonly Need[]) => list.reduce((n, x) => n + (x.many ?? 1), 0);
export const needTitle = (n: number) => (n === 0 ? "Nothing needs you" : n === 1 ? "One thing needs you" : `${Cap(word(n))} things need you`);
// The first few of a list, and after them each that says someone could get hurt: that is never behind a count.
export const firstFew = <T>(list: readonly T[], n: number, hurts: (x: T) => unknown): T[] => list.filter((x, i) => i < n || hurts(x));
export const firstNeeds = (list: readonly Need[]) => firstFew(list, FIRST, (n) => n.hurts?.length);
// What is under the first three, never a bare count when one of them has a day. Money and health keep theirs.
export function moreLine(rest: readonly Need[], today: string): string | null {
  if (!rest.length) return null;
  const due = rest.flatMap((n) => (n.due && n.due >= today && n.from !== "private" ? [n.due] : [])).sort()[0];
  return `${Cap(words(counted(rest))[0])} more${due ? `, earliest by ${onDay(due, today)}` : ""}`;
}

// For a day with nothing on it: up to three of his that could be done, none of them already asking for him. A guess at
// what fits is never made: only what is his, is here whole, has no question open, and isn't money or health.
export function goodFor(things: readonly One[], asked: readonly Need[], today: string): One[] {
  const taken = new Set(asked.flatMap((n) => (n.from === "thing" ? [n.ref] : (n.with ?? []))));
  return things.filter((t) => isHis(t, today) && !t.cut && !t.choice && !isPrivate(t.a) && !taken.has(t.k)).sort(byPress(today)).slice(0, FIRST);
}
// Said only when it is so: nothing of his has its last day today or behind it.
export const restful = (asked: readonly Need[], today: string) => !asked.some((n) => n.late || (n.due && n.due <= today));

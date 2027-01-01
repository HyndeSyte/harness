// One part of his life as its own page says it, and what is set aside. Plain functions over the same rows Load draws from.
import { plusDays } from "./calendar";
import { bindDay, byDay, hasBack, isAside, isOpen, onDay, timeOf, TIMES, type Lane, type One, type TimeId } from "./life";
import type { AreaId } from "./look";
import { word, words } from "./time";

const Cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const isPart = (id: string | undefined, rows: readonly Lane[]) => rows.find((l) => l.a === id) ?? null;

export function partHead(l: Lane): { finding: string; sub: string } {
  const n = l.his.length;
  const [waits, cain, aside] = words(l.waits.length, l.cain.length, l.aside.length);
  const parts = [
    l.waits.length ? `${Cap(waits)} ${l.waits.length === 1 ? "waits" : "wait"} on someone.` : null,
    l.cain.length ? `Cain is moving ${cain}.` : null,
    l.aside.length ? `${Cap(aside)} set aside.` : null,
  ].filter(Boolean);
  return { finding: `${l.name}: ${n ? `${word(n)} ${n === 1 ? "thing is" : "things are"} yours` : "nothing open is yours"}`, sub: parts.join(" ") || (n ? "Nothing else is open here." : "Nothing is open here.") };
}
// What this page can't show yet, in one line, only where he would look for it.
export const PART_NOTE: Partial<Record<AreaId, string>> = {
  money: "Bills, days and choices here come from your list. Balances, paid bills and spending aren't here, and won't be until a bank link is chosen.",
  home: "Its rooms and readings are in Money and home.",
  work: "From work, only your busy hours come here.",
};

export type Mark = "his" | "cain" | "waits";
export interface Column {
  id: TimeId;
  name: string;
  under: string;
  marks: Mark[];
}
// Short enough for one line under a narrow column.
const UNDER: Record<TimeId, string> = { now: "Now", week: "Week", month: "Month", later: "Later", none: "No day" };
// The page's picture: a block for each open thing, standing under when it is for.
export function columns(l: Lane, today: string): Column[] {
  const all: [Mark, One[]][] = [
    ["his", l.his],
    ["cain", l.cain],
    ["waits", l.waits],
  ];
  return TIMES.map(({ id, name }) => ({ id, name, under: UNDER[id], marks: all.flatMap(([mark, things]) => things.filter((t) => timeOf(t, today) === id).map(() => mark)) }));
}
const SAID: Record<Mark, string> = { his: "yours", cain: "Cain's", waits: "waiting" };
export function columnsSpoken(cols: readonly Column[]): string {
  const count = (c: Column, m: Mark) => c.marks.filter((x) => x === m).length;
  const said = cols.flatMap((c) => (c.marks.length ? [`${c.name}: ${(["his", "cain", "waits"] as const).filter((m) => count(c, m)).map((m) => `${word(count(c, m))} ${SAID[m]}`).join(", ")}`] : []));
  return said.length ? `${said.join(". ")}.` : "Nothing open.";
}

// --- set aside ----------------------------------------------------------------------------------------------

export interface Aside {
  finding: string;
  sub: string;
  look: string | null; // when the first of those early ones needs a look
  early: One[]; // its day comes before it does, or is within two weeks, or it has no day to come back
  back: One[]; // with a day to come back, the soonest first
  still: One[];
}
const SOON = 14; // days
// One part's, or every part's together. Health's is only ever shown on its own page, so it isn't in the rest.
export function asideOf(rows: readonly Lane[], a: AreaId | null, today: string): Aside {
  const all = rows.filter((l) => (a ? l.a === a : l.a !== "health")).flatMap((l) => l.aside.filter((t) => isOpen(t) && isAside(t, today)));
  const soon = plusDays(today, SOON);
  // A guessed day counts only when it is near: it may be right.
  const due = (t: One) => bindDay(t) ?? (t.by && t.by >= today && t.by <= soon ? t.by : null);
  const early = all.filter((t) => due(t) && (due(t)! <= soon || !(hasBack(t, today) && t.back! <= due(t)!))).sort(byDay);
  const back = all.filter((t) => hasBack(t, today) && !early.includes(t)).sort((x, y) => x.back!.localeCompare(y.back!));
  // One whose last day has come is no longer aside, so every one here is still ahead.
  const look = early.length ? `${Cap(word(early.length))} ${early.length === 1 ? "needs a look" : "need a look, the first"} ${bindDay(early[0]) ? "by" : "around"} ${onDay(due(early[0])!, today)}.` : null;
  const name = a ? `${rows.find((l) => l.a === a)!.name}: ` : "";
  const said = all.length ? `${word(all.length)} set aside` : "nothing set aside";
  return {
    // "Here": what is set aside for his health is on its own page only, and is never hinted at from this one.
    finding: name ? name + said : `${Cap(said)} here`,
    look,
    sub: [
      look,
      all.length && !early.length ? "They ask for nothing." : null,
      back.length ? `${Cap(word(back.length))} ${back.length === 1 ? "comes" : "come"} back on a day, starting ${onDay(back[0].back!, today)}.` : null,
    ]
      .filter(Boolean)
      .join(" "),
    early,
    back,
    still: all.filter((t) => !hasBack(t, today) && !early.includes(t)),
  };
}

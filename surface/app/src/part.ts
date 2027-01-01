// One part of his life as its own page says it, and what is set aside. Plain functions over the same rows Load draws from.
import { CLOCK_WRONG, TOO_OLD, aged, cap, dayHere, daySpan, late, over, plusDays, readOf, stamp, weekday, type Entry } from "./calendar";
import type { Calendar } from "./calendar-live";
import { bindDay, byDay, hasBack, isAside, isOpen, nextDay, onDay, timeOf, TIMES, type Lane, type One, type TimeId } from "./life";
import type { AreaId } from "./look";
import { NO_NAME, type Job } from "./sums";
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

// --- coming up ----------------------------------------------------------------------------------------------------------

export interface Ahead {
  k: string;
  day: string;
  name: string;
  under: string;
  at?: number; // when it starts, if it has a time
  t?: One; // a thing on his list
  e?: string; // an event, by its key
}
const inDays = (a: Ahead, b: Ahead) => a.day.localeCompare(b.day) || (a.at ?? 0) - (b.at ?? 0) || a.name.localeCompare(b.name);
// The jobs that carry a day of the year, each at its next one. A 29th of February is the 28th in a year without one.
export function yearly(duties: readonly Job[], today: string): Ahead[] {
  const on = (year: number, day: string) => (day === "02-29" && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1 ? `${year}-02-28` : `${year}-${day}`);
  return duties
    .flatMap((d, i) => {
      if (!d.day) return [];
      const year = Number(today.slice(0, 4));
      const day = on(year, d.day) >= today ? on(year, d.day) : on(year + 1, d.day);
      return [{ k: `year-${i}`, day, name: d.t, under: `By ${onDay(day, today)}` }];
    })
    .sort(inDays);
}
// What is ahead in one part, in date order: its real days and the days things come back, its yearly jobs, and the events the
// calendar itself puts there. Only the Family calendar says which part it is. told: what already stands above on the page.
// named: each event's title as Plan shows it, by its key; its own title only tells one from another.
export function comingUp({ lane, all, named, told, today, now }: { lane: Lane; all: readonly Entry[]; named: ReadonlyMap<string, string>; told: ReadonlySet<One>; today: string; now: Date }): Ahead[] {
  const listed = [...lane.his, ...lane.waits, ...lane.cain, ...lane.aside].map((t) => ({ t, first: nextDay(t, today), back: hasBack(t, today) ? t.back! : null }));
  const things = listed.flatMap(({ t, first, back }): Ahead[] => {
    const day = [first, back].filter((d): d is string => !!d && d >= today).sort()[0];
    if (!day || told.has(t) || t.cut === "shut") return [];
    const verb = day !== first ? "Back" : !t.guess && t.by === day ? "By" : "Decide by";
    return [{ k: t.k, day, name: t.t, under: `${verb} ${onDay(day, today)}`, t }];
  });
  // Two events are one only by title, day and start, or as a series at one time on one weekday, said at its next time. What
  // has a row of the list's on that day is the list's.
  const rows = new Map(things.map((a) => [a.t, [a.day]] as const));
  const has = listed.flatMap(({ t, first }) => (t.cut === "shut" ? [] : (rows.get(t) ?? (told.has(t) ? [first, t.by] : [])).flatMap((d) => (d ? [{ name: t.t.toLowerCase(), day: d }] : []))));
  const said = new Set<string>();
  const events = (lane.a === "family" ? all : []).flatMap((e): Ahead[] => {
    if (!e.family || e.trip || over(e, now)) return [];
    const name = e.title.toLowerCase();
    const [a, z] = e.allDay ?? [dayHere(e.from), dayHere(e.from)];
    const day = a < today ? today : a;
    const at = e.allDay ? "" : stamp(e.from, { day: a });
    const keys = [`${day} ${at} ${name}`, ...(e.series ? [`${weekday(a)} ${at} each ${name}`] : [])];
    if (keys.some((k) => said.has(k)) || has.some((h) => h.name === name && h.day >= day && h.day <= (z < day ? day : z))) return [];
    keys.forEach((k) => said.add(k));
    const on = !e.allDay && e.from <= now.getTime();
    const under = e.allDay ? (a < z ? daySpan(a, z) : onDay(day, today)) : on ? `On now, until ${stamp(e.to, { day: dayHere(now.getTime()) })}` : `${onDay(day, today)}, ${at}`;
    return [{ k: e.k, day, name: named.get(e.k) ?? NO_NAME.family, under: cap(under), at: e.allDay ? 0 : e.from, e: e.k }];
  });
  return [...things, ...events, ...yearly((lane.duties as readonly Job[]).filter((d) => d.cut !== "shut"), today)].sort(inDays);
}
// What the Family page can't say of its calendar: it isn't here, is old, or Family itself wasn't read lately.
export function comingNote({ state, days }: Pick<Calendar, "state" | "days">, now: Date): string | null {
  if (!days) return state === "opening" ? null : state === "old" ? `${TOO_OLD}.` : state === "clock" ? `${CLOCK_WRONG}, so your calendar doesn't show.` : "Your calendar isn't here, so nothing from it is.";
  if (late(days, now)) return `Your calendar here is ${aged(days, now).replace(/^A/, "a")}`;
  return readOf(days, now).family ? null : "Some of Family may be missing.";
}

// The Plan page's words and numbers: where a stretch of hours could go this week, how full each week ahead is, and the days
// that matter. Plain functions over his calendar (calendar.ts) and his open things (life.ts); nothing is worked out twice.
//
// It counts only what those two say. An hour nobody gave is named as not known and never guessed. A place is sure only when
// everything that has hours was read and stays clear of it; any other is drawn hatched, says why, and is never counted.
import type { DaysAhead } from "../../shared/calendar";
import type { Duty, Life } from "../../shared/life";
import { UNSHOWN, boundsOf, clockAt, daySpan, dayOf, isSkipped, late, plusDays, todayAt, weekday, whole, type Day, type Entry } from "./calendar";
import { bindDay, bindLine, holder, isAside, isOpen, nextDay, onDay, type One } from "./life";
import type { Job } from "./sums";
import { clock, word } from "./time";

const HOUR = 3_600_000;
export const LENGTHS = [1, 3, 5] as const;
export const [DAWN, OPEN, DUSK, CLOSE] = [6, 8, 18, 22]; // the picture's first hour, where a place may start, where evening does, where the picture ends

// --- what is taken ------------------------------------------------------------------------------------------

export interface Busy {
  from: number;
  to: number;
  work: boolean;
  e: Entry | null; // null: a drive with no line of its own, or a regular job
  job?: string; // a regular job of his, by its name
}
// Everything with hours that he has to be at, drives both ways included. What is marked free, or is Family's without him, takes none of his.
export function busyOf(days: DaysAhead, all: readonly Entry[]): Busy[] {
  const own = all.filter((e) => e.his && !e.allDay).flatMap((e) => (e.work ? hoursOf(days, e) : [[e.leave ?? e.from, e.to]]).map(([from, to]) => ({ from, to, work: e.work, e })));
  const drives = days.events.filter((e) => e.c === "drive" && e.s.length > 10).map((e) => ({ from: Date.parse(e.s), to: Date.parse(e.e), work: false, e: null }));
  return [...own, ...drives].filter((b) => b.to > b.from).sort((a, b) => a.from - b.from || a.to - b.to);
}
// Work comes as times alone, so an entry on all day there comes as midnight to midnight. That is no hours of work, and may
// be a day off: such a day is left out, whatever it is joined to, and said in words (dayWhy).
function hoursOf(days: DaysAhead, e: Entry): [number, number][] {
  const { from, to } = e;
  const out: [number, number][] = [];
  let [at, day] = [from, todayAt(days, new Date(from))];
  for (; at < to; day = plusDays(day, 1)) {
    const d = boundsOf(day, days.tz);
    const last = out[out.length - 1];
    if (!whole(e, d)) last?.[1] === at ? (last[1] = Math.min(to, d.to)) : out.push([at, Math.min(to, d.to)]);
    at = d.to;
  }
  return out;
}
// The regular jobs his list gives hours to, on that day, by the clock of tz, the list's own. One with a day of the year is on
// that day alone. Only the week's places ask: the weeks ahead are what the calendar holds.
export function jobsOn(jobs: readonly Duty[], day: string, tz: string): Busy[] {
  const hour = (c: string) => Number(c.slice(0, 2)) + Number(c.slice(3)) / 60;
  const at = (c: string) => clockAt(day, hour(c), tz);
  // One that starts at a time the clocks skip keeps its length. An end they skip is when they pass it.
  const end = (from: string, to: string) => {
    if (isSkipped(day, hour(from), tz)) return at(from) + (hour(to) - hour(from)) * HOUR;
    let h = hour(to);
    while (isSkipped(day, h, tz)) h += 1 / 60;
    return clockAt(day, h, tz);
  };
  const n = String(new Date(`${day}T00:00:00Z`).getUTCDay());
  return jobs.flatMap((j) => (j.hours ?? []).filter((h) => (j.day ? falls(j.day, day) : (h.on?.includes(n) ?? true))).map((h) => ({ from: at(h.from), to: end(h.from, h.to), work: false, e: null, job: j.t })));
}
// A day of the year: a 29th of February is the 28th in a year without one.
const falls = (yearly: string, day: string) => day.slice(5) === yearly || (yearly === "02-29" && day.slice(5) === "02-28" && plusDays(day, 1).slice(5) !== "02-29");
// The jobs with no hours given. One with a day may be in the way on that day alone, any other on every day of the week. Work's
// are on its own calendar.
const isLoose = (j: Duty) => !j.hours && j.a !== "work";
export const looseJobs = (jobs: readonly Duty[]) => jobs.filter((j) => isLoose(j) && !j.day).length;
// Those and the locked ones with none, so the number is one and the same shut and open. Health's are in neither.
const looseIn = (jobs: readonly Job[], locked: Locked | null) => looseJobs(jobs.filter((d) => d.cut !== "shut" && d.a !== "health")) + (locked?.loose ?? 0);
// How much of from..to is taken, an hour under two things counted once.
export function taken(busy: readonly Busy[], from: number, to: number): number {
  let [sum, at] = [0, from];
  for (const b of busy) {
    const [a, z] = [Math.max(b.from, at), Math.min(b.to, to)];
    if (z > a) [sum, at] = [sum + z - a, z];
  }
  return sum / HOUR;
}

// --- where could three hours go -----------------------------------------------------------------------------

export interface Slot {
  from: number;
  to: number;
  why: string | null; // null: sure
}
export interface PlanDay {
  day: Day;
  busy: Busy[];
  slots: Slot[];
  view: [number, number]; // the picture, from and to
  known: boolean; // all of it was read, and the copy isn't old
}
const isWeekday = (day: string) => ![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
// What keeps a whole day from being sure. The first that holds is the one said.
function dayWhy({ read, list, blocked }: Day, old: boolean): string | null {
  if (old) return "This copy of your calendar is old.";
  if (!read.me) return "Your own calendar wasn't fully read lately.";
  if (!read.family) return "Family wasn't fully read lately.";
  if (!read.work) return "Work times weren't read lately.";
  if (list.some((e) => e.title === UNSHOWN)) return "Something that day couldn't be shown.";
  const held = list.find((e) => e.his && e.allDay);
  if (held) return `“${held.title}” is on all day.`;
  if (blocked) return "Something is on your work calendar all day.";
  // Family's all day without him: it may still be the whole family's day, and it has no hours to stay clear of.
  const theirs = list.find((e) => e.family && e.allDay);
  return theirs ? `“${theirs.title}” is on Family all day, and isn't marked yours.` : null;
}
export function placesOn(d: Day, busy: readonly Busy[], need: number, old: boolean, now: number, drove: ReadonlySet<string>, tz: string, due: string | null = null): Slot[] {
  const hourOf = (h: number) => clockAt(d.day, h, tz);
  const all = dayWhy(d, old) ?? due;
  const start = Math.max(hourOf(OPEN), Math.ceil(now / (HOUR / 2)) * (HOUR / 2));
  const [dusk, close] = [hourOf(DUSK), hourOf(CLOSE)];
  const gaps: [number, number][] = [];
  let at = start;
  for (const b of busy) {
    if (b.to <= at) continue;
    if (b.from >= close) break;
    if (b.from > at) gaps.push([at, b.from]);
    at = b.to;
  }
  if (at < close) gaps.push([at, close]);
  const long = ([a, z]: readonly [number, number, ...unknown[]]) => z - a >= need * HOUR;
  return gaps.flatMap(([a, z]) => {
    const edges = busy.flatMap((b) => (b.e && (b.to === a || (b.from === z && z < close)) ? [b.e] : [])); // all it touches; what starts at the picture's end is past it
    // A place somewhere to be, and no drive to it on the calendar: how much of this is the road isn't known.
    const road = edges.find((e) => e.place && !e.trip && !drove.has(e.k));
    const drive = road ? `There is no drive time for “${road.title}”.` : null;
    const evening = "Nothing is on your calendar then, but it is the evening.";
    const light = isWeekday(d.day) ? "Nothing is booked then, but it is a workday." : drive;
    const parts: [number, number, string | null][] = [
      [a, Math.min(z, dusk), light],
      [Math.max(a, dusk), z, evening],
    ];
    const fit = parts.filter(long);
    return (fit.length ? fit : long([a, z]) ? [[a, z, evening] as const] : []).flatMap(([from, to, why]) => {
      if (all) return [{ from, to, why: all }];
      // Family's without him takes none of his hours, but a place over it isn't sure: only what is clear of it is.
      const theirs = d.list.filter((e) => e.family && !e.his && !e.allDay && e.from < to && e.to > from);
      if (!theirs.length) return [{ from, to, why }];
      const clear: [number, number][] = [];
      let free = from;
      for (const e of [...theirs].sort((x, y) => x.from - y.from)) {
        clear.push([free, e.from]);
        free = Math.max(free, e.to);
      }
      const left = why ? [] : [...clear, [free, to] as const].filter(long);
      return left.length ? left.map(([f, t]) => ({ from: f, to: t, why })) : [{ from, to, why: `“${theirs[0].title}” is on Family then, and isn't marked yours.` }];
    });
  });
}
// What Plan may ask of the jobs it doesn't show, the locked ones and Health's, locked or open: never what or when one is, nor
// whose. Of Health's only touches answers, so nothing tells that there is one with no hours.
export interface Locked {
  touches: (day: string, from: number, to: number) => boolean; // whether one falls in from..to of that day
  loose: number; // how many locked ones have no hours and no day
}
export function lockedOf(duties: readonly Duty[], tz: string, open: boolean): Locked {
  const its = duties.filter((d) => d.a === "health" || (!open && d.shows !== "all"));
  // With a day and no hours it is all of that day.
  const held = its.map((j) => (isLoose(j) && j.day ? { ...j, hours: [{ from: "00:00", to: "24:00" }] } : j));
  return { touches: (day, from, to) => near(held, day, tz).some((b) => b.from < to && b.to > from), loose: looseJobs(its.filter((d) => d.a !== "health")) };
}
// On another clock, one of the day before or after may reach into this one.
const near = (jobs: readonly Duty[], day: string, tz: string) => [-1, 0, 1].flatMap((m) => jobsOn(jobs, plusDays(day, m), tz));
const IN_THE_WAY = "Something may be in the way."; // true locked and open
// The seven days from today with their places. tz: the jobs' clock. locked: asked only of the places that are drawn. live: null when the copy is too old to speak for now.
export function weekPlaces(days: DaysAhead, all: Entry[], busy: readonly Busy[], need: number, live: Date | null, now: Date, jobs: readonly Job[] = [], tz = days.tz, locked: Locked | null = null): PlanDay[] {
  const today = todayAt(days, now);
  // One with no hours may be on any of the days, so none of them has a place that is free for sure.
  const loose = looseIn(jobs, locked);
  const unset = loose ? `Nothing is on the calendar then, but ${noHoursYet(loose)} here.` : null;
  const drove = new Set(days.events.flatMap((e) => (e.c === "drive" && e.o ? [e.o] : [])));
  return [0, 1, 2, 3, 4, 5, 6].flatMap((n) => {
    const day = dayOf(days, all, plusDays(today, n), live);
    if (!day) return [];
    const on = [...busy, ...near(jobs, day.day, tz)].filter((b) => b.to > day.from && b.from < day.to).sort((a, b) => a.from - b.from || a.to - b.to);
    const due = jobs.find((j) => isLoose(j) && j.day && falls(j.day, day.day));
    const places = placesOn(day, on, need, !live, now.getTime(), drove, days.tz, due && `“${due.t}” is due by that day, and has no hours yet.`);
    return [{ day, busy: on, slots: places.map((s) => ({ ...s, why: s.why ?? (locked?.touches(day.day, s.from, s.to) ? IN_THE_WAY : unset) })), view: [clockAt(day.day, DAWN, days.tz), clockAt(day.day, CLOSE, days.tz)], known: !!live && isRead(day) }];
  });
}
// Whether a day may be spoken for whole: all three calendars were read lately and every event could be shown.
const isRead = ({ read, list }: Day) => read.me && read.family && read.work && !list.some((e) => e.title === UNSHOWN);
const Cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const count = (n: number, one: string, many = `${one}s`) => `${word(n)} ${n === 1 ? one : many}`;
const noHoursYet = (n: number) => `${count(n, "regular job")} ${n === 1 ? "has" : "have"} no hours`;
// What the places may be missing. A place is good or sure only with none of it; else it looks free, and the headline says why.
export interface Doubt {
  loose: number | null; // how many regular jobs have no hours; null: his list isn't here
  old: boolean; // the list is an old copy
  more: number; // how much of the list was left out
  shut: boolean; // what is under Health is locked
  late: boolean; // the calendars are one
  zone: boolean; // the list and the calendars are on two clocks
}
export const doubtOf = (list: (Pick<Life, "made" | "more" | "tz"> & { duties: readonly Job[] }) | null, days: Pick<DaysAhead, "made" | "tz">, shut: boolean, now: Date, locked: Locked | null = null): Doubt => {
  return { loose: list && looseIn(list.duties, locked), old: !!list && late(list, now), more: list?.more ?? 0, shut, late: late(days, now), zone: !!list && list.tz !== days.tz };
};
export const isFirm = (d: Doubt) => d.loose === 0 && !d.old && !d.more && !d.shut && !d.late && !d.zone;
const unknown = ({ loose, old, more, shut, late: stale, zone }: Doubt) =>
  loose === null ? "your regular jobs aren't known yet" : old ? "your list here is an old copy" : zone ? "your list and your calendar are in two time zones" : loose ? `${noHoursYet(loose)} yet` : more ? "part of your list isn't here" : stale ? "this copy of your calendar is old" : shut ? "Health is locked" : "";
export function placesHead(week: readonly PlanDay[], need: number, doubt: Doubt): { finding: string; sub: string } {
  const slots = week.flatMap((d) => d.slots);
  const sure = slots.filter((s) => !s.why).length;
  const may = slots.length - sure;
  const span = count(need, "hour");
  const not = unknown(doubt);
  return {
    finding: !sure
      ? `No sure place for ${span} this week`
      : isFirm(doubt)
        ? `${Cap(count(sure, "good place"))} for ${span} this week`
        : `${Cap(count(sure, "place"))} ${sure === 1 ? "looks" : "look"} free for ${span}${not ? `, but ${not}` : " this week"}`,
    sub: [not && !sure && `${Cap(not)}.`, may
      ? `${Cap(word(may))} ${sure ? "more might" : "might"} work.`
      : sure
        ? ""
        : week.length === 7 && week.every((d) => d.known)
          ? "Every day is taken."
          : "No stretch that long is left on what was read, and some may be missing."].filter(Boolean).join(" "),
  };
}
const short = (ms: number) => clock(new Date(ms).toISOString()).replace(":00", "");
export const span = (s: Pick<Slot, "from" | "to">) => `${short(s.from)} to ${short(s.to)}`;
// The places as lines: each sure one, then the others, the nearest first, days with the same hours and reason together.
export interface May {
  on: string[]; // its days
  hours: string;
  why: string;
}
export const mayLine = (m: May) => `${m.on.join(", ")}: ${m.hours}`;
export function placeLines(week: readonly PlanDay[]): { sure: string[]; may: May[] } {
  const sure: string[] = [];
  const may: May[] = [];
  for (const { day, slots } of week)
    for (const s of slots) {
      if (!s.why) {
        sure.push(`${weekday(day.day)}, ${span(s)}`);
        continue;
      }
      const same = may.find((m) => m.why === s.why && m.hours === span(s));
      if (same) same.on.push(weekday(day.day));
      else may.push({ on: [weekday(day.day)], hours: span(s), why: s.why });
    }
  return { sure, may };
}

// --- the weeks ahead ----------------------------------------------------------------------------------------

const hours = (h: number) => {
  const half = Math.round(h * 2) / 2;
  return h > 0 && half === 0 ? "under half an hour" : half === 0.5 ? "half an hour" : `${half} ${half === 1 ? "hour" : "hours"}`;
};
export interface WeekAhead {
  from: string;
  to: string;
  name: string;
  own: number; // hours he has to be at something, work's left out
  work: number; // hours work alone takes
  blocked: number; // days that are all day on the work calendar: a day off or a long shift, so they are in no sum
  each: { day: string; own: number; work: number; last: boolean; back: boolean }[]; // its seven days
  why: string[];
  read: boolean; // false: a calendar wasn't read lately, so there may be more than this
}
// Seven days at a time from today, only those the calendar holds whole.
export function weeksAhead(days: DaysAhead, all: Entry[], busy: readonly Busy[], things: readonly One[], now: Date): WeekAhead[] {
  const today = todayAt(days, now);
  const live = late(days, now) ? null : now;
  const own = busy.filter((b) => !b.work);
  const fixed = firmDays(things, today);
  const backs = new Set(comesBack(things, today).map((t) => t.back));
  const out: WeekAhead[] = [];
  for (let from = today; plusDays(from, 6) <= days.to; from = plusDays(from, 7)) {
    const to = plusDays(from, 6);
    const each = [0, 1, 2, 3, 4, 5, 6].flatMap((n) => dayOf(days, all, plusDays(from, n), live) ?? []);
    if (each.length < 7) break;
    const by = each.map((d) => ({ d, h: taken(own, d.from, d.to), all: taken(busy, d.from, d.to) }));
    const sum = by.reduce((n, x) => n + x.h, 0);
    const most = [...by].sort((x, y) => y.h - x.h)[0];
    const long = own.filter((b) => b.e && b.from < most.d.to && b.to > most.d.from).sort((x, y) => y.to - y.from - (x.to - x.from))[0]?.e;
    const loose = [...new Set(each.flatMap((d) => d.list.filter((e) => e.his && e.allDay && e.title !== UNSHOWN)))];
    const lasts = fixed.filter((l) => !l.choose && l.day >= from && l.day <= to).map((l) => l.t);
    const ends = each.filter((d) => fixed.some((l) => l.day === d.day)).map((d) => weekday(d.day));
    const blank = lasts.filter(noHours).length;
    out.push({
      from, to, own: sum,
      name: daySpan(from, to),
      read: !!live && each.every(isRead),
      work: by.reduce((n, x) => n + x.all - x.h, 0),
      blocked: each.filter((d) => d.blocked).length,
      each: by.map(({ d, h, all }) => ({ day: d.day, own: h, work: all - h, last: fixed.some((l) => l.day === d.day), back: backs.has(d.day) })),
      why: [
        most.h ? `${weekday(most.d.day)} is the fullest, ${hours(most.h)}${long ? `: ${long.title}` : ""}.` : null,
        loose.length ? `All day, hours not known: ${loose.map((e) => e.title).join(", ")}.` : null,
        ends.length ? `${ends.length === 1 ? "A last day" : "Last days"} on ${few(ends, ", ")}.` : null,
        blank ? `${Cap(count(blank, "thing"))} of yours due, with no hours given.` : null,
      ].filter((l): l is string => !!l),
    });
  }
  return out;
}
// What the work calendar is taken for. It is not how long his week at work is, so it is never called that.
const ON_WORK = "busy on your work calendar";
// The days no sum holds, beside the hours of work, which would otherwise pass for all there is.
const blockedLine = (n: number, work: boolean) => (n ? `${work ? "plus " : ""}${count(n, "day")} blocked all day` : null);
const hoursLine = (w: WeekAhead) =>
  [w.own || w.work ? `${w.own ? `${Cap(hours(w.own))} yours` : "No hours of yours"}${w.work ? `, ${hours(w.work)} ${ON_WORK}` : ""}` : "Nothing with a time on your calendar", blockedLine(w.blocked, !!w.work)].filter(Boolean).join(", ");
// What the picture can't show and its words, one tap away, would say: a day in no sum looks like a free one.
export function weeksHold(weeks: readonly WeekAhead[]): string | null {
  const off = blockedLine(weeks.reduce((n, w) => n + w.blocked, 0), false);
  return [off && Cap(`${off}, left out of the hours`), weeks.every((w) => w.read) ? null : "Some may be missing"].filter(Boolean).join(". ") || null;
}
export const weekLine = (w: WeekAhead) => `${hoursLine(w)}${w.read ? "" : ", but some may be missing"}`;

// The weeks in words: one that stands out has its own, and those next to each other with nothing in them share a line.
export interface WeekSaid {
  name: string;
  line: string;
  why: string[];
}
export function weeksSaid(weeks: readonly WeekAhead[]): WeekSaid[] {
  const out: WeekSaid[] = [];
  for (let i = 0; i < weeks.length; ) {
    const w = weeks[i];
    if (w.why.length) {
      out.push({ name: w.name, line: weekLine(w), why: w.why });
      i++;
      continue;
    }
    const same: WeekAhead[] = [];
    while (i < weeks.length && !weeks[i].why.length && weeks[i].read === w.read) same.push(weeks[i++]);
    const [low, high] = [Math.min(...same.map((x) => x.work)), Math.max(...same.map((x) => x.work))].map((h) => Math.round(h * 2) / 2);
    const each = same.length > 1 ? " a week" : "";
    const work = !high ? null : `${low === high ? "About" : low ? `About ${low} to` : "Up to"} ${hours(high)}${each} ${ON_WORK}`;
    const blocked = blockedLine(same.reduce((n, x) => n + x.blocked, 0), !!work);
    const none = `nothing of yours ${w.read ? "yet" : "seen, but some may be missing"}`;
    out.push({ name: daySpan(w.from, same[same.length - 1].to), line: Cap([work, blocked, none].filter(Boolean).join(", ")), why: [] });
  }
  return out;
}

// A long list in one sentence: three at most by name.
export const few = (list: readonly string[], sep: string) => (list.length < 5 ? list.join(sep) : `${list.slice(0, 3).join(sep)}${sep}and ${list.length - 3} more`);

// --- the days that matter -----------------------------------------------------------------------------------

export interface LastDay {
  t: One;
  day: string;
  choose: boolean; // the last day to decide it, not to have it done
  end: string | null; // its own last day, when that one comes after
}
// What this page may speak of. Health is never in it, locked or open: how much there is of it, and when, is on its own page only.
export const planned = (things: readonly One[]) => things.filter((t) => t.a !== "health");
// Real last days still to come, whoever has the thing, the soonest first: one row each, by its nearest. A guess never stands
// among them, and a choice due the day the thing is due is that day. A locked one has one day, and nothing says what it is for.
export function lastDays(things: readonly One[], today: string): LastDay[] {
  return things
    .filter(isOpen)
    .flatMap((t) => {
      const [by, day] = [(!t.guess && t.by) || null, nextDay(t, today)];
      return day && day >= today ? [{ t, day, choose: day !== by, end: by && by > day ? by : null }] : [];
    })
    .sort((a, b) => a.day.localeCompare(b.day) || a.t.t.localeCompare(b.t.t));
}
// Every firm day there is, a thing with two of them twice: for the weeks, where each day counts.
const firmDays = (things: readonly One[], today: string): LastDay[] => lastDays(things, today).flatMap((l) => (l.end ? [l, { ...l, day: l.end, choose: false }] : [l]));
// His, with no hours given. Of a locked one that isn't known here.
const noHours = (t: One) => holder(t) === "me" && !t.time && t.cut !== "shut";
// Guessed days still to come, apart from those. One with a firm day to choose by is among the firm ones, and only there.
export const guesses = (things: readonly One[], today: string) => things.filter((t) => isOpen(t) && t.by && t.guess && t.by >= today && !((nextDay(t, today) ?? "") >= today)).sort((a, b) => a.by!.localeCompare(b.by!));
export const comesBack = (things: readonly One[], today: string) => things.filter((t) => isOpen(t) && t.back && isAside(t, today)).sort((a, b) => a.back!.localeCompare(b.back!));
export const noDayBack = (things: readonly One[], today: string) => things.filter((t) => isOpen(t) && isAside(t, today) && !t.back).length;

// What doesn't fit, only where the two sources prove it: a day already gone by, a last day that falls before the thing comes
// back, and two things at one time (told apart by their own `titles`, since two can be shown under one neutral name). Work is left out of that last one: a personal thing is often held on the work calendar too. For what is due with no hours, that it can't be told.
export interface Misfit {
  name: string;
  line: string;
  t: One | null;
  e: Entry | null;
}
export function misfits(things: readonly One[], busy: readonly Busy[], today: string, now: Date, dayOfTime: (ms: number) => string, titles: ReadonlyMap<string, string> = new Map()): { list: Misfit[]; unknown: number } {
  const open = things.filter(isOpen);
  const late = open.filter((t) => holder(t) === "me" && (bindDay(t) ?? today) < today).map((t) => ({ name: t.t, line: `${bindLine(t, today)!.replace(/\.$/, "")}.`, t, e: null }));
  const after = open.filter((t) => t.back && t.back > today && (bindDay(t) ?? "") >= today && t.back > bindDay(t)!).map((t) => ({ name: t.t, line: `${bindLine(t, today)}, but it only comes back ${onDay(t.back!, today)}.`, t, e: null }));
  const own = busy.filter((b): b is Busy & { e: Entry } => !!b.e && !b.work && b.to > now.getTime());
  const twice: Misfit[] = [];
  const called = ({ e }: { e: Entry }) => titles.get(e.k) ?? e.title;
  own.forEach((b, i) => {
    const x = own.slice(0, i).find((o) => o.to > b.from && called(o) !== called(b));
    const name = x && (x.e.title === b.e.title ? "Two things on your calendar" : `${b.e.title} and ${x.e.title.replace(/^Something (?=of|on|private|with)/, "something ")}`);
    // One thing held on both his calendars is one.
    if (x && name && !own.slice(0, i).some((o) => o.from === b.from && called(o) === called(b))) twice.push({ name, line: `At the same time ${onDay(dayOfTime(b.from), today)}, ${short(b.from)}.`, t: null, e: b.e });
  });
  return { list: [...late, ...after, ...twice], unknown: firmDays(things, today).filter((l) => !l.choose && noHours(l.t) && l.day <= plusDays(today, 6)).length };
}

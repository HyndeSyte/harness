// His calendar on the site, the parts that are plain functions: the days ahead (surface/shared/calendar.ts) as the
// lines the page draws, what its titles and Home's row say, and the calm line when something is missing. The keys,
// the fetch and the sealed copy live in src/calendar-live.ts. A day is a day at home (the parcel's tz), wherever this
// device is; a time shows on this device's clock, as every time on the site does, and the page says so when the two
// differ. Nothing here ever says he is free: work times may not be in it.
import type { DayEvent, DaysAhead } from "../../shared/calendar";
import type { NoticeAction } from "./model";
import type { Reason } from "./snapshot";
import { asOf, clock, madeWhen, word } from "./time";

const HOUR = 3_600_000;

// One line of a day: an event with the drive to it folded in.
export interface Entry {
  k: string;
  title: string;
  from: number;
  to: number;
  allDay: [string, string] | null; // the first day and the last
  family: boolean; // on the Family calendar, not his own
  leave: number | null;
  back: number | null; // when the drive home ends
  place: string | null;
  series: boolean;
  guests: boolean;
}

// What a clock on the wall at home shows then, as if it were UTC. A zone this browser doesn't know: its own clock.
const clocks = new Map<string, Intl.DateTimeFormat | null>();
function wall(ms: number, tz: string): number {
  if (!clocks.has(tz)) {
    const two = "2-digit" as const;
    let f: Intl.DateTimeFormat | null = null;
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: two, day: two, hour: two, minute: two, second: two });
    } catch {}
    clocks.set(tz, f);
  }
  const f = clocks.get(tz);
  if (!f) return ms - new Date(ms).getTimezoneOffset() * 60_000;
  const [mo, d, y, h, mi, s] = f.format(ms).match(/\d+/g)!.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s);
}
const nameOf = (utc: number) => new Date(utc).toISOString().slice(0, 10);
const utcOf = (day: string) => Date.parse(`${day}T00:00:00Z`);
function midnight(day: string, tz: string): number {
  const t = utcOf(day);
  const near = 2 * t - wall(t, tz);
  return t - (wall(near, tz) - near);
}
export const plusDays = (day: string, n: number) => nameOf(utcOf(day) + n * 24 * HOUR);
export const todayAt = (days: DaysAhead, now: Date) => nameOf(wall(now.getTime(), days.tz));
// Whether this device's clock shows another time than home's.
export const away = (days: DaysAhead, now: Date) => Math.abs(wall(now.getTime(), days.tz) - (now.getTime() - now.getTimezoneOffset() * 60_000)) > 60_000;

// A drive or a school run names the event it is for (o): one before it says when to leave, one after it when he is
// back. One whose event isn't here keeps a line of its own.
export function entries(days: DaysAhead): Entry[] {
  const out = new Map<string, Entry>();
  const allDay = (e: DayEvent) => e.s.length === 10;
  const at = (e: DayEvent, v: string) => (allDay(e) ? midnight(v, days.tz) : Date.parse(v));
  const trips = new Set(days.events.filter((e) => e.o && (e.c === "drive" || e.c === "school") && !allDay(e)));
  const line = (e: DayEvent) =>
    out.set(e.k, {
      k: e.k, title: e.t, from: at(e, e.s), to: at(e, e.e), allDay: allDay(e) ? [e.s, plusDays(e.e, -1)] : null, family: e.c === "family",
      leave: null, back: null, place: e.p ?? null, series: !!e.r, guests: !!e.g,
    });
  for (const e of days.events) if (!trips.has(e)) line(e);
  for (const t of trips) {
    const e = out.get(t.o!);
    const [s, end] = [Date.parse(t.s), Date.parse(t.e)];
    if (!e || e.allDay) line(t);
    else if (s < e.from) e.leave = Math.min(e.leave ?? s, s);
    else e.back = Math.max(e.back ?? end, end);
  }
  return [...out.values()].sort((a, b) => a.from - b.from || a.to - b.to);
}

export interface Day {
  day: string; // "2027-01-05", at home
  from: number; // its midnight, and the next
  to: number;
  list: Entry[];
  work: string | null;
  // Something on it couldn't be shown (the sender's word for that is still to be settled): it then never reads as empty.
  partial?: boolean;
}
// Null for a day the parcel doesn't hold: such a day is never drawn, so it never looks empty.
export function dayOf(days: DaysAhead, all: Entry[], day: string): Day | null {
  if (day < days.from || day > days.to) return null;
  const d: Day = { day, from: midnight(day, days.tz), to: midnight(plusDays(day, 1), days.tz), list: [], work: null };
  // All day first, then by time. One that began on an earlier day still counts, one that ends at midnight doesn't.
  d.list = all.filter((e) => e.from < d.to && (e.to > d.from || e.from >= d.from)).sort((x, y) => Number(whole(y, d)) - Number(whole(x, d)));
  d.work = workLine(days, d.from, d.to);
  return d;
}
// Today and the six days after it, those the parcel holds.
export const weekOf = (days: DaysAhead, all: Entry[], now: Date) => [0, 1, 2, 3, 4, 5, 6].map((n) => dayOf(days, all, plusDays(todayAt(days, now), n))).filter((d): d is Day => !!d);
export const whole = (e: Entry, d: Day) => !!e.allDay || (e.from <= d.from && e.to >= d.to);
export const over = (e: Entry, now: Date) => e.to <= now.getTime();

export const full = (ms: number) => clock(new Date(ms).toISOString());
// "10:30": a day's list is in order, so the half of the day goes without saying; its label and its sheet say it.
export const short = (ms: number) => full(ms).replace(/\s[AP]M$/, "");
export const timeLabel = (e: Entry, d: Day) => (whole(e, d) ? "All day" : e.from < d.from ? `To ${short(e.to)}` : short(e.from));
export const span = (from: number, to: number) => {
  const [a, b] = [full(from), full(to)];
  return from === to ? a : a.slice(-2) === b.slice(-2) && to - from < 12 * HOUR ? `${a.slice(0, -3)} to ${b}` : `${a} to ${b}`;
};

// Work is only when it is busy: one quiet line a day, stretches that touch joined.
function workLine(days: DaysAhead, a: number, z: number): string | null {
  const runs: [number, number][] = [];
  for (const [s, e] of days.work) {
    const [from, to] = [Math.max(Date.parse(s), a), Math.min(Date.parse(e), z)];
    if (from >= to) continue;
    const last = runs[runs.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else runs.push([from, to]);
  }
  if (!runs.length) return null;
  const shown = runs.length > 3 ? `${span(runs[0][0], runs[runs.length - 1][1])}, on and off` : runs.map((r) => span(...r)).join(", ");
  return `Work, busy ${shown}`;
}

// What comes next today: the first thing still to start, else the one going on now.
export function nextOf(day: Day, now: Date): Entry | null {
  const left = day.list.filter((e) => !whole(e, day) && !over(e, now));
  return left.find((e) => e.from > now.getTime()) ?? left[0] ?? null;
}

const cut = (s: string, max = 44) => (Array.from(s).length > max ? `${Array.from(s).slice(0, max - 1).join("").trimEnd()}…` : s);
export const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const things = (n: number) => (n === 1 ? "one thing" : `${word(n)} things`);

// An empty day says so only of the calendars that were read: with one of them missing it claims less.
const nothing = (days: DaysAhead, when: string, more = false) => `Nothing${more ? " else" : ""} ${missing(days, false).length ? "here for" : "on your calendar"} ${when}`;
export const nothingOn = (days: DaysAhead) => (missing(days, false).length ? "Nothing here for it" : "Nothing on it");
export const PARTIAL = "Something on this day couldn't be shown.";

export function dayHeading(days: DaysAhead, day: Day, now: Date): string {
  const next = nextOf(day, now);
  if (next) return next.from > now.getTime() ? `${cut(next.title)} at ${full(next.from)}` : `${cut(next.title)} until ${full(next.to)}`;
  const on = day.list.filter((e) => whole(e, day));
  if (on.length) return on.length === 1 ? cut(on[0].title) : `${cap(things(on.length))} all day`;
  return day.partial ? "Not all of today is here" : nothing(days, "today", day.list.length > 0);
}

const says = (day: string, how: Intl.DateTimeFormatOptions) => new Date(utcOf(day)).toLocaleDateString("en-US", { ...how, timeZone: "UTC" });
export const weekday = (day: string, how: "long" | "short" = "long") => says(day, { weekday: how });
const monthDay = (day: string) => says(day, { month: "long", day: "numeric" });
export const longDay = (day: string) => `${weekday(day)}, ${monthDay(day)}`;

// The week in one line, by count alone: the one day that stands out (five things or more, and more than any other).
export function weekHeading(days: DaysAhead, week: Day[]): string {
  const [first, second] = [...week].sort((a, b) => b.list.length - a.list.length);
  if (!first?.list.length) return nothing(days, "this week");
  if (first.list.length >= 5 && first.list.length > (second?.list.length ?? 0)) return `Busy ${first === week[0] ? "today" : weekday(first.day)}`;
  return `${cap(things(new Set(week.flatMap((d) => d.list.map((e) => e.k))).size))} this week`;
}
export function weekSpan(week: Day[]): string {
  const [a, z] = [week[0].day, week[week.length - 1].day];
  return a === z ? monthDay(a) : `${monthDay(a)} to ${a.slice(0, 7) === z.slice(0, 7) ? Number(z.slice(8)) : monthDay(z)}`;
}

// A line as a screen reader says it, with the half of the day and whose it is.
export function spoken(e: Entry, d: Day): string {
  const when = whole(e, d) ? "All day" : e.from < d.from ? `Until ${full(e.to)}` : full(e.from);
  return [`${when}, ${e.title}`, e.family && "Family", e.leave !== null && `Leave ${full(e.leave)}`, e.place].filter(Boolean).join(". ");
}

// On a device he hasn't added the row is the way to add it: the page has the set-up.
export const ADD_ROW = { title: "Your calendar", line: "Add this device to see it here." };
// Home's one row: the next thing, when to leave, what follows it, and how old that is. Past an hour old it names
// nothing: only the way to the last copy is left.
export function homeLine(days: DaysAhead, now: Date): { title: string; line: string } | null {
  const all = entries(days);
  const today = dayOf(days, all, todayAt(days, now));
  if (!today) return null;
  const age = `${cap(asOf(days.made, now))}.`;
  if (late(days, now)) return { title: "Your calendar", line: stale(days, now) ? `An old copy, ${asOf(days.made, now)}.` : `${age} Changes may be missing.` };
  const said = (title: string, ...line: (string | false | null | undefined)[]) => ({ title, line: [...line, ...missing(days, false), age].filter(Boolean).join(" ") });
  const next = nextOf(today, now);
  if (next) {
    const then = today.list.find((e) => e !== next && !whole(e, today) && e.from >= next.from && e.from > now.getTime());
    return said(
      next.from > now.getTime() ? `Next: ${cut(next.title)}, ${full(next.from)}` : `Now: ${cut(next.title)}, until ${full(next.to)}`,
      next.family && "On the Family calendar.",
      next.leave !== null && next.leave > now.getTime() && `Leave by ${short(next.leave)}.`,
      then && `Then ${cut(then.title)} at ${full(then.from)}.`,
    );
  }
  const tomorrow = dayOf(days, all, plusDays(todayAt(days, now), 1));
  const first = tomorrow?.list.find((e) => !whole(e, tomorrow) && e.from >= tomorrow.from);
  return said(today.partial ? "Not all of today is here" : nothing(days, "today", today.list.length > 0), first && `Tomorrow: ${cut(first.title)} at ${full(first.from)}.`);
}

// --- what is missing --------------------------------------------------------------------------------------

// A new parcel comes at least every 15 minutes; an hour without one means changes may be missing.
export const late = (days: DaysAhead, now: Date) => now.getTime() - Date.parse(days.made) > HOUR;
// Past a day old it is an old copy, never the plan.
export const stale = (days: DaysAhead, now: Date) => now.getTime() - Date.parse(days.made) > 24 * HOUR;

export function calendarNotice(days: DaysAhead, reason: Reason | null, offline: boolean, now: Date): { text: string; action: NoticeAction } | null {
  const when = madeWhen(days.made, now).replace(/^(at|on) /, "");
  const of = stale(days, now) ? `This is an old copy of your calendar, from ${when}. Don't plan by it.` : `Your calendar ${asOf(days.made, now)}.`;
  if (reason === "signin") return { text: `Your sign-in ran out. ${of}`, action: "signin" };
  if (offline || reason === "offline") return { text: `No signal. ${of}`, action: "retry" };
  if (stale(days, now)) return { text: of, action: "retry" };
  if (late(days, now)) return { text: `Your calendar hasn't updated since ${when}. Changes may be missing.`, action: "retry" };
  return null;
}

// The parts that weren't read: never, or not for long before the parcel was made. Work is read less often.
export function missing(days: DaysAhead, work = true): string[] {
  const old = (at: string | null, hours: number) => !at || Date.parse(days.made) - Date.parse(at) > hours * HOUR;
  return [
    old(days.read.me, 1) && "Your own calendar isn't up to date.",
    old(days.read.family, 1) && "Family isn't up to date.",
    work && old(days.read.work, 3) && (days.read.work ? "Work times aren't up to date." : "Work times aren't here yet."),
  ].filter((l): l is string => !!l);
}

// A place a map can find: a house number and a street. A room, a link or a town alone gets no button.
export const isStreet = (p: string | null): p is string => !!p && !p.includes("://") && /(^|,\s*|\s-\s)\d+[A-Za-z]?\s+[A-Za-z0-9.' ]*[A-Za-z]{2}/.test(p);
export const directions = (place: string) => `https://maps.apple.com/?daddr=${encodeURIComponent(place)}`;

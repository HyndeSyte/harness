// His calendar on the site, the parts that are plain functions: the days ahead (surface/shared/calendar.ts) as the
// lines the page draws, and what its titles and Home's row say. The keys, the fetch and the sealed copy live in src/calendar-live.ts. A day is a day at home (the parcel's tz), wherever this
// device is; a time shows on this device's clock, as every time on the site does, and the page says so when the two
// differ. A line that says nothing, only or next speaks just for the calendars read whole and lately (Read), and nothing
// here ever says he is free.
import type { DayEvent, DaysAhead } from "../../shared/calendar";
import type { Calendar, NoticeAction, Phase, Trouble } from "./shapes";
import { asOf, clock, madeWhen, word } from "./time";

const HOUR = 3_600_000;
// The sender's title for an event it couldn't show, sent as all day: its time isn't known.
export const UNSHOWN = "Something here couldn't be shown";

// One line of a day: an event with the drive to it folded in, or a stretch when work is busy.
export interface Entry {
  k: string;
  title: string;
  from: number;
  to: number;
  allDay: [string, string] | null; // the first day and the last
  family: boolean; // on the Family calendar, not his own
  work: boolean;
  his: boolean; // his to be at: his own unless it is marked free, a school run, work, or a Family event he goes to; a drive to it decides
  leave: number | null;
  place: string | null;
  trip: boolean; // a drive or a school run with a line of its own
  series?: true; // one of a series, as its calendar says
}

// What a clock on the wall at home shows then, as if it were UTC. A parcel in a zone this browser doesn't know never opens.
const clocks = new Map<string, Intl.DateTimeFormat>();
function wall(ms: number, tz: string): number {
  let f = clocks.get(tz);
  if (!f) {
    const two = "2-digit" as const;
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: two, day: two, hour: two, minute: two, second: two });
    clocks.set(tz, f);
  }
  const [mo, d, y, h, mi, s] = f.format(ms).match(/\d+/g)!.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s);
}
const nameOf = (utc: number) => new Date(utc).toISOString().slice(0, 10);
const utcOf = (day: string) => Date.parse(`${day}T00:00:00Z`);
export const midnight = (day: string, tz: string) => clockAt(day, 0, tz);
// When a clock at home says so many hours on that day, before the clocks change as after it: the first time it does. An hour the
// clocks skip is counted by the clock from before, so 2:15 is then 3:15.
export function clockAt(day: string, h: number, tz: string): number {
  const t = utcOf(day) + Math.round(h * 3600) * 1000; // whole seconds, as the clock is read back
  const [before, after] = [-24, 24].map((n) => t + (t + n * HOUR - wall(t + n * HOUR, tz)));
  return wall(before, tz) !== t && wall(after, tz) === t ? after : before;
}
// Whether the clocks skip that time on that day.
export const isSkipped = (day: string, h: number, tz: string) => wall(clockAt(day, h, tz), tz) !== utcOf(day) + Math.round(h * 3600) * 1000;
export const plusDays = (day: string, n: number) => nameOf(utcOf(day) + n * 24 * HOUR);
export const todayAt = (days: Pick<DaysAhead, "tz">, now: Date) => nameOf(wall(now.getTime(), days.tz));
// Whose clock the times are on, said when this device's isn't home's.
export function awayLine(days: DaysAhead, now: Date): string | null {
  const h = Math.round((wall(now.getTime(), days.tz) - now.getTime()) / 60_000 + now.getTimezoneOffset()) / 60;
  return h ? `Days are home's, times this device's. Home is ${Math.abs(h) === 1 ? "an hour" : `${Math.abs(h)} hours`} ${h > 0 ? "ahead" : "behind"}.` : null;
}

// A drive names the event it is for (o): one before it says when to leave, one after it adds nothing. One whose event
// isn't here keeps a line of its own, and so does each school run: he is at the run, not at school. Work comes only as busy times: a line for each
// stretch, those that touch joined.
export function entries(days: DaysAhead): Entry[] {
  const out = new Map<string, Entry>();
  const allDay = (e: DayEvent) => e.s.length === 10;
  const at = (e: DayEvent, v: string) => (allDay(e) ? midnight(v, days.tz) : Date.parse(v));
  const trips = new Set(days.events.filter((e) => e.o && e.c === "drive" && !allDay(e)));
  const line = (e: DayEvent) =>
    out.set(e.k, {
      k: e.k, title: e.t, from: at(e, e.s), to: at(e, e.e), allDay: allDay(e) ? [e.s, e.e > e.s ? plusDays(e.e, -1) : e.s] : null, family: e.c === "family", work: false, his: e.c === "family" ? e.h === true : e.c !== "me" || e.f !== true,
      leave: null, place: e.p ?? null, trip: e.c === "drive" || e.c === "school", ...(e.r && { series: true }),
    });
  for (const e of days.events) if (!trips.has(e)) line(e);
  for (const t of trips) {
    const e = out.get(t.o!);
    const s = Date.parse(t.s);
    if (!e || e.allDay) line(t);
    else {
      e.his = true;
      if (s < e.from) e.leave = Math.min(e.leave ?? s, s);
    }
  }
  // A school run holds the drive there, the bell and the drive home. The bell is the start or the end of the school day it
  // is for, whichever falls in it: that is its time, and its start is when to leave, or a drive to it that starts earlier.
  for (const r of days.events) {
    const [run, school] = [out.get(r.k), out.get(r.o ?? "")];
    if (r.c !== "school" || !run || !school || school.allDay || run.allDay) continue;
    const bells = [school.from, school.to].filter((t) => t >= run.from && t <= run.to);
    if (bells.length === 1 && bells[0] > run.from) [run.leave, run.from] = [Math.min(run.leave ?? run.from, run.from), bells[0]];
  }
  let last: Entry | null = null;
  for (const [s, e] of days.work) {
    const [from, to] = [Date.parse(s), Date.parse(e)];
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else out.set(`work:${s}`, (last = { k: `work:${s}`, title: "Work", from, to, allDay: null, family: false, work: true, his: true, leave: null, place: null, trip: false }));
  }
  return [...out.values()].sort((a, b) => a.from - b.from || a.to - b.to);
}

// Which calendars were read whole and lately: as of now, or in an old copy (no `now`) as of when it was made.
export type Read = Record<"me" | "family" | "work", boolean>; // his reminder settings (read.alerts) are no calendar
export function readOf(days: DaysAhead, now: Date | null): Read {
  const ok = (at: string | null, hours: number) => !!at && (now?.getTime() ?? Date.parse(days.made)) - Date.parse(at) <= hours * HOUR;
  return { me: ok(days.read.me, 0.75), family: ok(days.read.family, 0.75), work: ok(days.read.work, 3) };
}

export interface Day {
  day: string; // "2027-01-05", at home
  from: number; // its midnight, and the next
  to: number;
  list: Entry[];
  read: Read;
  blocked?: string; // day off?
}
// Where a day begins and ends at home.
export const boundsOf = (day: string, tz: string): Pick<Day, "from" | "to"> => ({ from: midnight(day, tz), to: midnight(plusDays(day, 1), tz) });
// Null for a day the parcel doesn't hold: such a day is never drawn, so it never looks empty.
export function dayOf(days: DaysAhead, all: Entry[], day: string, now: Date | null = null): Day | null {
  if (day < days.from || day > days.to) return null;
  const d: Day = { day, ...boundsOf(day, days.tz), list: [], read: readOf(days, now) };
  // All day first, then by time. One that began on an earlier day still counts, and one he leaves for on this day; one that
  // ends at midnight doesn't.
  const [a, z] = [-1, 2].map((n) => midnight(plusDays(day, n), days.tz));
  d.list = all.filter((e) => (e.leave ?? e.from) < d.to && (e.to > d.from || e.from >= d.from)).sort((x, y) => Number(whole(y, d)) - Number(whole(x, d)));
  d.list = d.list.map((e) => (e.work && (e.from <= a || e.to >= z) ? { ...e, from: Math.max(e.from, d.from), to: Math.min(e.to, d.to) } : e));
  if (d.list.some((e) => e.work && whole(e, d))) [d.blocked, d.list] = ["Work calendar blocked", eventsOf(d)];
  return d;
}
// Today and the six days after it, those the copy holds.
export const weekOf = (days: DaysAhead, all: Entry[], day: string, now: Date | null) => [0, 1, 2, 3, 4, 5, 6].map((n) => dayOf(days, all, plusDays(day, n), now)).filter((d): d is Day => !!d);
// The one rule for what fills a day. Plan leaves the same days out of the hours of work (hoursOf).
export const whole = (e: Pick<Entry, "from" | "to" | "allDay">, d: Pick<Day, "from" | "to">) => !!e.allDay || (e.from <= d.from && e.to >= d.to);
export const over = (e: Entry, now: Date) => e.to <= now.getTime();

const full = (ms: number) => clock(new Date(ms).toISOString());
const dated = (ms: number) => `${full(ms)}, ${new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
// The date it is then on this device.
export function dayHere(ms: number): string {
  const t = new Date(ms);
  return new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate())).toISOString().slice(0, 10);
}
// A time under a day's name, with its own date when that is another one on this device's clock.
export const stamp = (ms: number, d: Pick<Day, "day">) => (dayHere(ms) === d.day ? full(ms) : dated(ms));
const from = (e: Entry, d: Day) => (e.title === UNSHOWN ? "Time not known" : whole(e, d) ? "All day" : e.from < d.from ? `Until ${stamp(e.to, d)}` : stamp(e.from, d));
// A time and an end, "10:30 AM" and "to 11:15": the half of the day is said again only when it changes.
export function times(e: Entry, d: Day): [string, string | null] {
  // The end has its date when that isn't its start's.
  const [a, b] = [full(e.from), stamp(e.to, { day: dayHere(e.from) })];
  if (whole(e, d) || e.from < d.from || e.from === e.to) return [from(e, d), null];
  return [from(e, d), `to ${a.slice(-2) === b.slice(-2) ? b.slice(0, -3) : b}`];
}
// When to leave, still true once it has passed, gone once the event has begun. An old copy (no `now`) says what was planned.
export function leaveLine(e: Entry, now: Date | null, d?: Pick<Day, "day">): string | null {
  if (e.leave === null || (now && e.from <= now.getTime())) return null;
  return `${!now ? "Planned to leave by" : e.leave <= now.getTime() ? "Time to leave was" : "Leave by"} ${d ? stamp(e.leave, d) : full(e.leave)}`;
}
// Two things he can't both be at, said on the later one. Only among what is his to be at: the family's own often overlap.
export function clash(e: Entry, d: Day): string | null {
  if (!e.his || whole(e, d)) return null;
  const go = e.leave ?? e.from;
  const hit = d.list.slice(0, d.list.indexOf(e)).filter((x) => x.his && !whole(x, d) && x.to > go);
  const o = hit.find((x) => x.to > e.from) ?? hit.pop();
  return o ? `${o.to > e.from ? "Starts" : "Time to leave is"} before ${cut(o.title)} ends` : null;
}
// Whether "next" may be said plainly: every calendar was read and every event could be shown.
const sure = (d: Day) => d.read.me && d.read.family && d.read.work && !d.list.some((x) => x.title === UNSHOWN);
// The word a line carries: on now, on the day it is now; or next, only among what is here when something may be missing.
export const mark = (e: Entry, d: Day, next: Entry | null, now: Date | null) =>
  now && !whole(e, d) && e.from <= now.getTime() && !over(e, now) && now.getTime() >= d.from ? "Now" : e !== next ? null : sure(d) ? "Next" : "Next here";
// A line as a screen reader says it, in one go.
// --- five weeks ------------------------------------------------------------------------------------------

// Five rows of seven, from the Sunday on or before today. A day gone by, or one the copy doesn't hold, is only its date.
export interface Cell {
  date: string;
  day: Day | null;
}
export function fiveWeeks(days: DaysAhead, all: Entry[], today: string, now: Date | null): Cell[][] {
  const first = plusDays(today, -new Date(utcOf(today)).getUTCDay());
  const cell = (n: number): Cell => ({ date: plusDays(first, n), day: plusDays(first, n) < today ? null : dayOf(days, all, plusDays(first, n), now) });
  return [0, 1, 2, 3, 4].map((w) => [0, 1, 2, 3, 4, 5, 6].map((d) => cell(w * 7 + d)));
}
// What lasts several days is a band across a row of days, at most two deep; one that finds no room is counted with the rest.
export interface Band {
  e: Entry;
  from: number; // its first and last place in the row
  to: number;
  lane: number;
}
export function bandsOf(row: Cell[]): Band[] {
  const out: Band[] = [];
  const has = (c: Cell, e: Entry) => !!c.day?.list.includes(e);
  for (const e of new Set(row.flatMap((c) => c.day?.list ?? []))) {
    if (!e.allDay || e.allDay[0] === e.allDay[1]) continue;
    const from = row.findIndex((c) => has(c, e));
    const to = row.reduce((n, c, i) => (has(c, e) ? i : n), from);
    const lane = [0, 1].find((l) => !out.some((b) => b.lane === l && b.from <= to && b.to >= from));
    if (lane !== undefined) out.push({ e, from, to, lane });
  }
  return out;
}
// Which piece of a trip's band says its name: the first with room for all of it, else the widest, with the name on a line
// of its own under it. The width isn't known until the name has been drawn once.
export function nameAt(rooms: number[], width: number | undefined): { at: number; under: boolean } {
  const fits = width === undefined ? -1 : rooms.findIndex((r) => r >= width);
  return fits >= 0 ? { at: fits, under: false } : { at: rooms.indexOf(Math.max(...rooms)), under: width !== undefined };
}
// Up to its last day when the copy ends before the grid.
export const fiveHeading = (days: Day[]) =>
  countHeading(days, days.length + new Date(utcOf(days[0].day)).getUTCDay() < 35 ? `through ${monthDay(days[days.length - 1].day)}` : "in five weeks", "the five weeks");

// Where a day stands in something that lasts several: "Day 2 of 4".
export const dayCount = (e: Entry, d: Day) =>
  e.allDay && e.allDay[0] !== e.allDay[1] ? `Day ${(utcOf(d.day) - utcOf(e.allDay[0])) / 86_400_000 + 1} of ${(utcOf(e.allDay[1]) - utcOf(e.allDay[0])) / 86_400_000 + 1}` : null;
export function spoken(e: Entry, d: Day, next: Entry | null, now: Date | null): string {
  const lines = [`${times(e, d).filter(Boolean).join(" ")}, ${e.title}`, e.family && "Family", dayCount(e, d), leaveLine(e, now, d), clash(e, d), e.place];
  return [mark(e, d, next, now), ...lines].filter(Boolean).join(". ");
}

// What he is due at: what he should have left for by now, else what is on now, else the first still to start. Work under
// way doesn't hide what comes after it; the list says Now on it. A Family event with no drive of his is never it.
export function nextOf(day: Day, now: Date): Entry | null {
  const t = now.getTime();
  const left = day.list.filter((e) => e.his && !whole(e, day) && !over(e, now));
  return left.find((e) => e.from > t && e.leave !== null && e.leave <= t) ?? left.find((e) => e.from <= t && !e.work) ?? left.find((e) => e.from > t) ?? left[0] ?? null;
}

export const cut = (s: string) => (Array.from(s).length > 44 ? `${Array.from(s).slice(0, 43).join("").trimEnd()}…` : s);
export const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const things = (n: number) => (n === 1 ? "one thing" : `${word(n)} things`);

// That a day has nothing (else), said only of the calendars that were read. Work alone says little of his day, so then it is
// the other two that are named.
// `at`: something marked free is listed, so it says only that he has to be at nothing.
export function nothing({ read, blocked }: Day, when: string, more = false, at = false): string {
  const on = [read.me && "your own calendar", read.family && "Family", read.work && !blocked && "your work calendar"].filter(Boolean);
  if (on[0] === "your work calendar") return "Your own calendar and Family weren't fully read lately";
  return on.length ? `Nothing${more ? " else" : ""}${at ? " to be at" : ""} on ${on.length > 2 ? "your calendar" : on.join(" or ")} ${when}` : `Some of ${when.replace(/^on /, "")} may be missing`;
}

// An all-day entry leads a day only when its shape says something he can use: it is somewhere, or it is Family's and marked
// his. Any other says no hour, no place and nothing to do, and stays in the day's list.
const tells = (e: Entry) => !!e.place || (e.family && e.his);
/** Whether all that is left of a day is entries like that, so what comes after it may lead. */
export const onlyNotes = (day: Day, now: Date) => day.list.some((e) => whole(e, day)) && day.list.every((e) => (whole(e, day) ? !tells(e) && e.title !== UNSHOWN : over(e, now)));
// `when`: "today", or its date where this device's today may be another day.
export function dayHeading(day: Day, when: string, now: Date): string {
  const next = nextOf(day, now);
  if (next) return next.from > now.getTime() ? `${sure(day) ? "" : "Next here: "}${cut(next.title)} at ${stamp(next.from, day)}` : `${cut(next.title)} until ${stamp(next.to, day)}`;
  // What is left and neither his nor Family's is marked free: it is never the title, and Family's aren't the only ones then.
  const [free, on] = [day.list.filter((e) => !e.his && !e.family), day.list.filter((e) => whole(e, day) && (e.his || e.family))];
  const timed = day.list.filter((e) => !whole(e, day));
  const left = timed.filter((e) => !over(e, now));
  if (left.some((e) => e.family)) return `${day.read.me && day.read.work && !on.some((e) => e.his) && left.every((e) => e.family) ? "Only " : ""}Family events left ${when}`;
  if (on.some((e) => e.title === UNSHOWN)) return UNSHOWN;
  const led = on.filter(tells);
  if (led.length) return led.length === 1 ? `All day: ${cut(led[0].title)}` : `${cap(things(led.length))} all day`;
  if (on.length) return `Nothing ${timed.length > left.length ? "else " : ""}${left.length ? "to be at" : "with a time"} ${when}${sure(day) ? "" : ", but some may be missing"}`;
  return nothing(day, when, timed.length > left.length, free.some((e) => !over(e, now)));
}

const says = (day: string, how: Intl.DateTimeFormatOptions) => new Date(utcOf(day)).toLocaleDateString("en-US", { ...how, timeZone: "UTC" });
export const weekday = (day: string, how: "long" | "short" = "long") => says(day, { weekday: how });
export const monthShort = (day: string) => says(day, { month: "short" });
const monthDay = (day: string) => says(day, { month: "long", day: "numeric" });
export const longDay = (day: string) => says(day, { weekday: "long", month: "long", day: "numeric" });
export const daySpan = (a: string, z: string) => (a === z ? monthDay(a) : `${monthDay(a)} to ${a.slice(0, 7) === z.slice(0, 7) ? Number(z.slice(8)) : monthDay(z)}`);

// --- the week ---------------------------------------------------------------------------------------------

// A day among others: its events, and work as one quiet line, however many busy times it has.
export const eventsOf = (d: Day) => d.list.filter((e) => !e.work);
export function workLine(d: Day): string | null {
  const w = d.list.filter((e) => e.work);
  if (!w.length) return null;
  const [a, z] = [Math.max(w[0].from, d.from), Math.min(Math.max(...w.map((e) => e.to)), d.to)];
  return `Work${w.length > 1 ? `, ${word(w.length)} times` : ""} from ${stamp(a, d)} to ${stamp(z, d)}`;
}
// An empty day in the week, short: "nothing" alone only when every calendar was read whole and lately. The page says above
// the days which one wasn't. An old copy speaks only for itself. With work on it, only what may be missing.
export const emptyDay = (d: Day, now: Date | null) => (workLine(d) ? (!d.read.me || !d.read.family ? "Events may be missing" : d.read.work ? null : "Work times may be missing") : !now ? "Nothing in this copy" : sure(d) ? "Nothing" : d.read.me || d.read.family ? "Nothing here" : "Events may be missing");
// The week in one line, by count alone: the one day that stands out (five things or more that are his to be at, and more
// than any other), or how many things are here, Family's own included.
export function weekHeading(week: Day[], away: boolean): string {
  const count = (d?: Day) => (d ? eventsOf(d).filter((e) => e.his).length : 0);
  const [first, second] = [...week].sort((a, b) => count(b) - count(a));
  if (count(first) >= 5 && count(first) > count(second)) return `Busy ${first === week[0] && !away ? "today" : weekday(first.day)}`;
  return countHeading(week, week.length < 7 ? `through ${weekday(week[week.length - 1].day)}` : "this week", "this week");
}
function countHeading(days: Day[], when: string, span: string): string {
  const n = new Set(days.flatMap((d) => eventsOf(d).map((e) => e.k))).size;
  if (n) return `${cap(things(n))}${days.every(sure) ? "" : " here"} ${when}`;
  const on = (k: keyof Read) => days.every((d) => d.read[k]);
  const read = { me: on("me"), family: on("family"), work: on("work") };
  return days.some(workLine) ? (read.me && read.family ? `Only work ${when}` : `Some of ${span} may be missing`) : read.me || read.family || read.work ? nothing({ ...days[0], read }, when) : `Some of ${span} may be missing`;
}
// Away from home a date is home's, and says so.
export const dayName = (day: string, away: boolean) => `${longDay(day)}${away ? ", home time" : ""}`;

// An event's own day and time in full, on this device's clock, for its sheet.
export function eventWhen(e: Entry): string {
  if (e.title === UNSHOWN && e.allDay) return `${longDay(e.allDay[0])}, time not known`;
  if (e.allDay) return e.allDay[0] === e.allDay[1] ? `${longDay(e.allDay[0])}, all day` : e.allDay.map(longDay).join(" to ");
  const [a, z] = [e.from, e.to].map((ms) => new Date(ms).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }));
  return a !== z ? `${a}, ${full(e.from)} to ${z}, ${full(e.to)}` : `${a}, ${full(e.from)}${e.from === e.to ? "" : ` to ${full(e.to)}`}`;
}

// Away from home the page lists an event under home's day, and its sheet gives this device's date: said, with home's day
// when that is another one.
export function eventAway(e: Entry, days: DaysAhead, now: Date): string | null {
  if (e.allDay) return null;
  const home = nameOf(wall(e.from, days.tz));
  if (home !== dayHere(e.from)) return `This is this device's time. At home it starts on ${longDay(home)}.`;
  return awayLine(days, now) && "This is this device's time.";
}

// The event an address names: /days#event=<its k>. What follows the # never leaves the device.
export const eventAt = (hash: unknown) => (typeof hash === "string" && /^#?event=([\w-]{1,64})$/.exec(hash)?.[1]) || null;
// Work is only a time, and what couldn't be shown is only that: neither opens.
export const opens = (e: Entry) => !e.work && e.title !== UNSHOWN;
// When to leave for it, on its own sheet: dated when that isn't the day it starts.
export const eventDrive = (e: Entry, now: Date | null) => leaveLine(e, now, { day: dayHere(e.from) });
// A place a map can find: a house number, then a name that ends as a street's does (with its side or unit), or a state and
// ZIP after it. A room, "2 PM pickup", a link or a town alone gets no button.
const NUMBER = String.raw`(?:^|,\s*|\s-\s)\d+[A-Za-z]?\s+(?![ap]\.?m\b)`;
const STREETS = "street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|way|court|ct|place|pl|terrace|ter|circle|cir|parkway|pkwy|trail|trl|square|sq|pike|loop|crescent|close|broadway";
const STREET = new RegExp(String.raw`${NUMBER}(?:(?:[\w.'-]+\s+)+(?:${STREETS})|broadway|(?:[\w.]+\s+)*(?:route|rte|highway|hwy)\s+\d+)\.?(?:\s+(?:[NSEW]{1,2}|north|south|east|west))?(?:\s+(?:#|apt|suite|ste|unit)\.?\s*\S+)?\s*(?:,|$)`, "i");
const ZIPPED = new RegExp(String.raw`${NUMBER}[^,]+,.*\b[A-Z]{2}\s+\d{5}\b`);
export const isStreet = (p: string | null): p is string => !!p && !p.includes("://") && (STREET.test(p) || ZIPPED.test(p));
export const directions = (place: string) => `https://maps.apple.com/?daddr=${encodeURIComponent(place)}`;

// --- Home's row -------------------------------------------------------------------------------------------

// Why there is no calendar on this device, in one line each.
export const WHY: Record<Calendar["state"], string | null> = {
  off: "This browser can't open it. It shows on devices you've added.",
  open: null,
  add: null,
  removed: "This device was removed, so your calendar isn't kept on it.",
  nokey: "This device couldn't make the key that opens your calendar. It tries again each time the site opens.",
  nohome: "Home hasn't sent what this device needs to open your calendar. It's checked again by itself.",
  opening: "Opening your calendar…",
  noboard: "It shows here once the site has loaded.",
  none: "It shows here as soon as it comes.",
  waiting: "This device is added. Your calendar shows here by itself once home sends it, usually within 15 minutes.",
  clock: "This device's date or time is wrong, so your calendar can't show here. Set both to automatic in its settings (on an iPhone: General, Date & Time, Set Automatically), and it shows here by itself.",
  old: "The copy on this device was over 3 days old, so it was removed. Your calendar comes back with the next update.",
  joining: "This device was just added. Your calendar comes in a minute or two.",
  stopped: "The site isn't giving this device your calendar right now. If you just added it, that's usual for a few minutes. It's checked again by itself.",
};
export const TOO_OLD = "Your calendar here is too old to show";
export const CLOCK_WRONG = "This device's clock is wrong";
export const ADDED = "This device is added.";
// While the calendar's own state says add and there is no card to add it with: only what is known, and nothing that would
// stay for good. Added only by home's signed list.
export const noCard = (phase: Phase) => (phase === "ready" ? ADDED : phase === "off" ? WHY.off! : "Your calendar shows on devices you've added.");
// Home says there is something to do only when the page has the card to do it with.
const addLine = (state: "add" | "removed", phase: Phase, card: boolean) =>
  state === "removed" ? `${WHY.removed}${card ? " Add it again to see it here." : ""}`
  : !card ? noCard(phase)
  : `${phase === "waiting" ? "Finish adding" : "Add"} this device to see it here.`;
export const failed = ({ reason, offline }: Pick<Calendar, "reason" | "offline">) =>
  `${offline ? FAILED.offline : reason && reason !== "signin" ? FAILED[reason] : "Your calendar hasn't come yet."} ${AGAIN}`;

// The page's own title, when to leave (strong), what else is there and how old that is. Past an hour old it names nothing.
// With no calendar here it says why; only where this browser can't have one is there no row.
export function homeRow(c: Pick<Calendar, "state" | "days" | "reason" | "offline">, now: Date, phase: Phase = "none", card = true): { title: string; strong: string | null; line: string } | null {
  const row = (title: string, strong: string | null, ...line: (string | false | null | undefined)[]) => ({ title, strong, line: line.filter(Boolean).join(" ") });
  const { state, days } = c;
  if (state === "off" || state === "opening") return null;
  if (!days) {
    if (state === "clock") return row(CLOCK_WRONG, null, "Set its date and time to automatic in its settings, and your calendar shows here.");
    if (state === "add" || state === "removed") return row("Your calendar", null, addLine(state, phase, card));
    const old = state === "old";
    return row(old ? TOO_OLD : "Your calendar", null, old && "It comes back with the next update.", c.reason === "signin" ? "Your sign-in ran out." : state === "none" ? failed(c) : !old && WHY[state]);
  }
  let age = `${cap(asOf(days.made, now))}.`;
  const [all, day, away] = [entries(days), todayAt(days, now), awayLine(days, now)];
  const [today, tomorrow] = [dayOf(days, all, day, now), dayOf(days, all, plusDays(day, 1), now)];
  if (!today || late(days, now)) return row("Your calendar", null, aged(days, now));
  if (today.blocked) age = `${today.blocked}${away ? "" : " today"}. ${age}`;
  // Home shows this device's date, not home's, so every time is told against that one: a time on another date carries
  // its own. At home "Tomorrow" names the date after it.
  const here: Day = { ...today, day: dayHere(now.getTime()) };
  const say = (e: Entry, d: Day) => `${cut(e.title)} at ${stamp(e.from, d)}.${leaveLine(e, now) ? ` ${leaveLine(e, now, d)}.` : ""}`;
  const title = dayHeading(here, away ? `on ${dayName(day, true)}` : "today", now);
  const next = nextOf(today, now);
  if (!next) {
    const first = tomorrow?.list.find((e) => e.his && !whole(e, tomorrow) && e.from >= tomorrow.from);
    const name = first && `${away ? dayName(tomorrow!.day, true) : "Tomorrow"}${sure(tomorrow!) ? "" : ", next here"}`;
    return row(title, null, first && `${name}: ${say(first, away ? here : tomorrow!)}`, ...missing(days, now), age);
  }
  const left = today.list.filter((e) => e !== next && !whole(e, today) && !over(e, now));
  const also = left.find((e) => e.his && e.from > now.getTime() && e.from >= next.from);
  const more = left.length - (also ? 1 : 0);
  const both = also && clash(also, today);
  return row(title, leaveLine(next, now, here), also && `Also ${say(also, here)}`, both && `${both}.`, more > 0 && `${more} more listed.`, ...missing(days, now), age);
}

// --- what is missing --------------------------------------------------------------------------------------

// Any sealed page's body: the mail he owes uses these three as his calendar does.
type Made = Pick<DaysAhead, "made">;
// A new parcel comes at least every 15 minutes; an hour without one means changes may be missing.
export const late = (days: Made, now: Date) => now.getTime() - Date.parse(days.made) > HOUR;
// Past a day old it is an old copy, never the plan.
export const stale = (days: Made, now: Date) => now.getTime() - Date.parse(days.made) > 24 * HOUR;
export const aged = (days: Made, now: Date) => `${cap(asOf(days.made, now))}. ${stale(days, now) ? "It may be wrong about today." : "Changes since may be missing."}`;

// Why the newest isn't shown, and that it is tried again: never something for him to do.
export const FAILED: Record<Exclude<Trouble, "signin">, string> = {
  fault: "Something went wrong getting your calendar.",
  offline: "No signal.",
  slow: "The site is taking too long to answer.",
  notallowed: "The site didn't let this device's request through.",
  unverified: "A new update came but couldn't be opened.",
  unreadable: "A new update came but couldn't be read.",
  unsupported: "A new update came in a form this page doesn't know.",
};
export const AGAIN = "It's tried again every few minutes.";

export function calendarNotice(days: Made, reason: Trouble | null, offline: boolean, now: Date, why = FAILED): { text: string; action: NoticeAction } | null {
  if (!reason && !offline && !late(days, now)) return null;
  const when = madeWhen(days.made, now).replace(/^(at|on) /, "");
  const of = `This is from ${when}${stale(days, now) ? ", so it may be wrong about today" : late(days, now) ? ", and changes since may be missing" : ""}.`;
  if (reason === "signin") return { text: `Your sign-in ran out. ${of}`, action: "signin" };
  return { text: `${offline ? FAILED.offline : reason ? why[reason] : "No update has come for a while."} ${of} ${AGAIN}`, action: "retry" };
}

// The calendars that weren't, by the same rule.
export function missing(days: DaysAhead, now: Date | null): string[] {
  const read = readOf(days, now);
  return [
    !read.me && "Some of your own calendar may be missing.",
    !read.family && "Some of Family may be missing.",
    !read.work && (days.read.work ? "Some work times may be missing." : "Work times aren't here yet."),
  ].filter((l): l is string => !!l);
}

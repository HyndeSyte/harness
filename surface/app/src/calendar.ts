// His calendar on the site, the parts that are plain functions: the days ahead (surface/shared/calendar.ts) as the
// lines the page draws, what its titles and Home's row say, and the calm line when something is missing. The keys,
// the fetch and the sealed copy live in src/calendar-live.ts. A day is a day at home (the parcel's tz), wherever this
// device is; a time shows on this device's clock, as every time on the site does, and the page says so when the two
// differ. Nothing here ever says he is free: work times may not be in it.
import type { DayEvent, DaysAhead } from "../../shared/calendar";
import type { Calendar } from "./calendar-live";
import type { NoticeAction } from "./model";
import type { Reason } from "./snapshot";
import { asOf, clock, madeWhen, word } from "./time";

const HOUR = 3_600_000;

// One line of a day: an event with the drive to it folded in, or a stretch when work is busy.
export interface Entry {
  k: string;
  title: string;
  from: number;
  to: number;
  allDay: [string, string] | null; // the first day and the last
  family: boolean; // on the Family calendar, not his own
  work: boolean;
  his: boolean; // his to be at: his own, work, or a Family event with a drive of his
  leave: number | null;
  back: number | null; // when the drive home ends
  place: string | null;
  series: boolean;
  guests: boolean;
}

// What a clock on the wall at home shows then, as if it were UTC. A parcel in a zone this browser doesn't know never
// opens (daysProblem), so there is always a clock.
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
function midnight(day: string, tz: string): number {
  const t = utcOf(day);
  const near = 2 * t - wall(t, tz);
  return t - (wall(near, tz) - near);
}
export const plusDays = (day: string, n: number) => nameOf(utcOf(day) + n * 24 * HOUR);
export const todayAt = (days: DaysAhead, now: Date) => nameOf(wall(now.getTime(), days.tz));
// Whose clock the times are on, said when this device's isn't home's.
export function awayLine(days: DaysAhead, now: Date): string | null {
  const h = Math.round((wall(now.getTime(), days.tz) - now.getTime()) / 60_000 + now.getTimezoneOffset()) / 60;
  return h ? `Times are on this device's clock. Home is ${Math.abs(h) === 1 ? "an hour" : `${Math.abs(h)} hours`} ${h > 0 ? "ahead" : "behind"}.` : null;
}

// A drive or a school run names the event it is for (o): one before it says when to leave, one after it
// when he is back. One whose event isn't here keeps a line of its own. Work comes only as busy times: a line for each
// stretch, those that touch joined.
export function entries(days: DaysAhead): Entry[] {
  const out = new Map<string, Entry>();
  const allDay = (e: DayEvent) => e.s.length === 10;
  const at = (e: DayEvent, v: string) => (allDay(e) ? midnight(v, days.tz) : Date.parse(v));
  const trips = new Set(days.events.filter((e) => e.o && (e.c === "drive" || e.c === "school") && !allDay(e)));
  const line = (e: DayEvent) =>
    out.set(e.k, {
      k: e.k, title: e.t, from: at(e, e.s), to: at(e, e.e), allDay: allDay(e) ? [e.s, plusDays(e.e, -1)] : null, family: e.c === "family", work: false, his: e.c !== "family",
      leave: null, back: null, place: e.p ?? null, series: !!e.r, guests: !!e.g,
    });
  for (const e of days.events) if (!trips.has(e)) line(e);
  for (const t of trips) {
    const e = out.get(t.o!);
    const s = Date.parse(t.s);
    if (!e || e.allDay) line(t);
    else {
      e.his = true;
      const end = Date.parse(t.e);
      if (s < e.from) e.leave = Math.min(e.leave ?? s, s);
      else e.back = Math.max(e.back ?? end, end);
    }
  }
  let last: Entry | null = null;
  for (const [s, e] of days.work) {
    const [from, to] = [Date.parse(s), Date.parse(e)];
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else out.set(`work:${s}`, (last = { k: `work:${s}`, title: "Work", from, to, allDay: null, family: false, work: true, his: true, leave: null, back: null, place: null, series: false, guests: false }));
  }
  return [...out.values()].sort((a, b) => a.from - b.from || a.to - b.to);
}

export interface Day {
  day: string; // "2027-01-05", at home
  from: number; // its midnight, and the next
  to: number;
  list: Entry[];
}
// Null for a day the parcel doesn't hold: such a day is never drawn, so it never looks empty.
export function dayOf(days: DaysAhead, all: Entry[], day: string): Day | null {
  if (day < days.from || day > days.to) return null;
  const d: Day = { day, from: midnight(day, days.tz), to: midnight(plusDays(day, 1), days.tz), list: [] };
  // All day first, then by time. One that began on an earlier day still counts, one that ends at midnight doesn't.
  d.list = all.filter((e) => e.from < d.to && (e.to > d.from || e.from >= d.from)).sort((x, y) => Number(whole(y, d)) - Number(whole(x, d)));
  return d;
}
// Today and the six days after it, those the parcel holds.
export const weekOf = (days: DaysAhead, all: Entry[], now: Date) => [0, 1, 2, 3, 4, 5, 6].map((n) => dayOf(days, all, plusDays(todayAt(days, now), n))).filter((d): d is Day => !!d);
export const whole = (e: Entry, d: Day) => !!e.allDay || (e.from <= d.from && e.to >= d.to);
export const over = (e: Entry, now: Date) => e.to <= now.getTime();

export const full = (ms: number) => clock(new Date(ms).toISOString());
const from = (e: Entry, d: Day) => (whole(e, d) ? "All day" : e.from < d.from ? `Until ${full(e.to)}` : full(e.from));
// A time and an end, "10:30 AM" and "to 11:15": the half of the day is said again only when it changes.
export function times(e: Entry, d: Day): [string, string | null] {
  const [a, b] = [full(e.from), full(e.to)];
  if (whole(e, d) || e.from < d.from || e.from === e.to) return [from(e, d), null];
  return [a, `to ${a.slice(-2) === b.slice(-2) && e.to - e.from < 12 * HOUR ? b.slice(0, -3) : b}`];
}
// When to leave, still true once it has passed, and gone once the event has begun. An old copy has no `now`.
export const leaveLine = (e: Entry, now: Date | null): string | null =>
  e.leave === null || (now && e.from <= now.getTime()) ? null : now && e.leave <= now.getTime() ? `Time to leave was ${full(e.leave)}` : `Leave by ${full(e.leave)}`;
// Two things he can't both be at, said on the later one. Only among what is his to be at: the family's own often overlap.
export function clash(e: Entry, d: Day): string | null {
  if (!e.his || whole(e, d)) return null;
  const go = e.leave ?? e.from;
  const o = d.list.slice(0, d.list.indexOf(e)).filter((x) => x.his && !whole(x, d) && x.to > go).pop();
  return o ? `${o.to > e.from ? "Starts" : "Time to leave is"} before ${cut(o.title)} ends` : null;
}
// Where a day stands in something that lasts several: "Day 2 of 4".
export function dayCount(e: Entry, d: Day): string | null {
  if (!e.allDay || e.allDay[0] === e.allDay[1]) return null;
  const n = (a: string, z: string) => Math.round((utcOf(z) - utcOf(a)) / (24 * HOUR)) + 1;
  return `Day ${n(e.allDay[0], d.day)} of ${n(...e.allDay)}`;
}
// The word a line carries: on now, or the one that is next.
export const mark = (e: Entry, d: Day, next: Entry | null, now: Date | null) => (now && !whole(e, d) && e.from <= now.getTime() && !over(e, now) ? "Now" : e === next ? "Next" : null);
// A line as a screen reader says it, in one go.
export function spoken(e: Entry, d: Day, next: Entry | null, now: Date | null): string {
  const lines = [`${times(e, d).filter(Boolean).join(" ")}, ${e.title}`, e.family && "Family", dayCount(e, d), leaveLine(e, now), clash(e, d), e.place];
  return [mark(e, d, next, now), ...lines].filter(Boolean).join(". ");
}

// What he is due at: what he should have left for by now, else what is on now, else the first still to start. Work under
// way doesn't hide what comes after it; the list says Now on it. A Family event with no drive of his is never it.
export function nextOf(day: Day, now: Date): Entry | null {
  const t = now.getTime();
  const left = day.list.filter((e) => e.his && !whole(e, day) && !over(e, now));
  return left.find((e) => e.from > t && e.leave !== null && e.leave <= t) ?? left.find((e) => e.from <= t && !e.work) ?? left.find((e) => e.from > t) ?? left[0] ?? null;
}
export const firstOf = (day: Day | null) => day?.list.find((e) => e.his && !whole(e, day) && e.from >= day.from) ?? null;

const cut = (s: string) => (Array.from(s).length > 44 ? `${Array.from(s).slice(0, 43).join("").trimEnd()}…` : s);
export const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const things = (n: number) => (n === 1 ? "one thing" : `${word(n)} things`);

// Only what is known: nothing at a set time, never that he has nothing on. `missing` says which calendars weren't read.
export const nothing = (days: DaysAhead, when: string, more = false) => `Nothing${more ? " else" : ""} ${missing(days, false).length ? "here " : ""}at a set time ${when}`;

export function dayHeading(days: DaysAhead, day: Day, tomorrow: Day | null, now: Date): string {
  const next = nextOf(day, now);
  if (next) return next.from > now.getTime() ? `${cut(next.title)} at ${full(next.from)}` : `${cut(next.title)} until ${full(next.to)}`;
  const timed = day.list.filter((e) => !whole(e, day));
  if (timed.some((e) => !over(e, now))) return "Only Family events left today";
  const first = firstOf(tomorrow);
  if (timed.length && first) return `Tomorrow: ${cut(first.title)} at ${full(first.from)}`;
  const on = day.list.filter((e) => whole(e, day));
  if (on.length) return on.length === 1 ? `All day: ${cut(on[0].title)}` : `${cap(things(on.length))} all day`;
  return nothing(days, "today", timed.length > 0);
}

const says = (day: string, how: Intl.DateTimeFormatOptions) => new Date(utcOf(day)).toLocaleDateString("en-US", { ...how, timeZone: "UTC" });
export const weekday = (day: string, how: "long" | "short" = "long") => says(day, { weekday: how });
const monthDay = (day: string) => says(day, { month: "long", day: "numeric" });
export const longDay = (day: string) => `${weekday(day)}, ${monthDay(day)}`;

// A day among others: its events, and work as one quiet line, however many busy times it has.
export const eventsOf = (d: Day) => d.list.filter((e) => !e.work);
export function workLine(d: Day): string | null {
  const w = d.list.filter((e) => e.work);
  if (!w.length) return null;
  const [a, z] = [Math.max(w[0].from, d.from), Math.min(Math.max(...w.map((e) => e.to)), d.to)];
  return `Work${w.length > 1 ? `, ${word(w.length)} times` : ""} from ${full(a)} to ${full(z)}`;
}
// The week in one line, by count alone: the one day that stands out (five things or more, and more than any other).
export function weekHeading(days: DaysAhead, week: Day[]): string {
  const count = (d?: Day) => (d ? eventsOf(d).length : 0);
  const [first, second] = [...week].sort((a, b) => count(b) - count(a));
  if (!count(first)) return week.some(workLine) ? "Only work this week" : nothing(days, "this week");
  if (count(first) >= 5 && count(first) > count(second)) return `Busy ${first === week[0] ? "today" : weekday(first.day)}`;
  return `${cap(things(new Set(week.flatMap((d) => eventsOf(d).map((e) => e.k))).size))} this week`;
}
export function daySpan(a: string, z: string): string {
  return a === z ? monthDay(a) : `${monthDay(a)} to ${a.slice(0, 7) === z.slice(0, 7) ? Number(z.slice(8)) : monthDay(z)}`;
}

// An event's own day and time in full, on this device's clock, for its sheet.
export function eventWhen(e: Entry): string {
  if (e.allDay) return e.allDay[0] === e.allDay[1] ? `${longDay(e.allDay[0])}, all day` : e.allDay.map(longDay).join(" to ");
  const [a, z] = [e.from, e.to].map((ms) => new Date(ms).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }));
  return a !== z ? `${a}, ${full(e.from)} to ${z}, ${full(e.to)}` : `${a}, ${full(e.from)}${e.from === e.to ? "" : ` to ${full(e.to)}`}`;
}

// A place a map can find: a house number and a street. A room, a link or a town alone gets no button.
export const isStreet = (p: string | null): p is string => !!p && !p.includes("://") && /(^|,\s*|\s-\s)\d+[A-Za-z]?\s+[A-Za-z0-9.' ]*[A-Za-z]{2}/.test(p);
export const directions = (place: string) => `https://maps.apple.com/?daddr=${encodeURIComponent(place)}`;

// --- Home's row -------------------------------------------------------------------------------------------

// Why there is no calendar on this device, in one line each.
export const WHY: Record<Calendar["state"], string | null> = {
  off: "This browser can't open it. It shows on devices you've added.",
  open: null,
  add: null,
  removed: "This device was removed, so your calendar was cleared from it.",
  nokey: "This device couldn't finish setting up for your calendar. It tries again each time the site opens.",
  opening: "Opening your calendar…",
  none: "It shows here as soon as it comes.",
  waiting: "This device is added. Your calendar shows here by itself, usually within 15 minutes.",
  stopped: "This device can't get your calendar right now. Checking whether it's still one of your devices.",
};
export const failed = ({ reason, offline }: Pick<Calendar, "reason" | "offline">) => `${offline ? FAILED.offline : (reason && FAILED[reason]) || "Your calendar hasn't come yet."} ${AGAIN}`;

// The next thing, when to leave (strong), what follows it and how old that is, by the page's own rules. Past an hour old
// it names nothing. With no calendar here it says why; only where this browser can't have one is there no row.
export function homeRow(c: Pick<Calendar, "state" | "days" | "reason" | "offline">, now: Date): { title: string; strong: string | null; line: string } | null {
  const row = (title: string, strong: string | null, ...line: (string | false | null | undefined)[]) => ({ title, strong, line: line.filter(Boolean).join(" ") });
  const { state, days } = c;
  if (state === "off" || state === "opening") return null;
  if (!days) return row("Your calendar", null, state === "add" || state === "removed" ? "Add this device to see it here." : state === "none" ? failed(c) : WHY[state]);
  const age = `${cap(asOf(days.made, now))}.`;
  const all = entries(days);
  const day = todayAt(days, now);
  const [today, tomorrow] = [dayOf(days, all, day), dayOf(days, all, plusDays(day, 1))];
  if (!today || late(days, now)) return row("Your calendar", null, age, stale(days, now) ? "It may be wrong about today." : "Changes since may be missing.");
  const say = (e: Entry) => `${cut(e.title)} at ${full(e.from)}.`;
  const next = nextOf(today, now);
  if (!next) {
    const [title, first] = [dayHeading(days, today, tomorrow, now), firstOf(tomorrow)];
    const said = title.startsWith("Tomorrow");
    return row(title, said && first ? leaveLine(first, null) : null, !said && first && `Tomorrow: ${say(first)}`, ...missing(days), age);
  }
  const t = now.getTime();
  const left = today.list.filter((e) => e !== next && !whole(e, today) && !over(e, now));
  const then = left.find((e) => e.his && e.from > t && e.from >= next.from);
  const more = left.length - (then ? 1 : 0);
  const stop = (l: string | null) => l && `${l}.`;
  return row(
    next.from > t ? `Next: ${cut(next.title)}, ${full(next.from)}` : `Now: ${cut(next.title)}, until ${full(next.to)}`,
    leaveLine(next, now),
    then && `${then.from === next.from ? "Also" : "Then"} ${say(then)}`,
    then && stop(leaveLine(then, now)),
    then && stop(clash(then, today)),
    more > 0 && `${more} more today.`,
    ...missing(days, false),
    age,
  );
}

// --- what is missing --------------------------------------------------------------------------------------

// A new parcel comes at least every 15 minutes; an hour without one means changes may be missing.
export const late = (days: DaysAhead, now: Date) => now.getTime() - Date.parse(days.made) > HOUR;
// Past a day old it is an old copy, never the plan.
export const stale = (days: DaysAhead, now: Date) => now.getTime() - Date.parse(days.made) > 24 * HOUR;

// Why the newest isn't shown, and that it is tried again: never something for him to do.
export const FAILED: Partial<Record<Reason, string>> = {
  offline: "No signal.",
  slow: "The site is taking too long to answer.",
  notallowed: "The site didn't let this device's request through.",
  unverified: "A new update came but couldn't be opened.",
  unreadable: "A new update came but couldn't be read.",
};
export const AGAIN = "It's tried again every few minutes.";

export function calendarNotice(days: DaysAhead, reason: Reason | null, offline: boolean, now: Date): { text: string; action: NoticeAction } | null {
  if (!reason && !offline && !late(days, now)) return null;
  const when = madeWhen(days.made, now).replace(/^(at|on) /, "");
  const of = `This is from ${when}${stale(days, now) ? ", so it may be wrong about today" : late(days, now) ? ", and changes since may be missing" : ""}.`;
  if (reason === "signin") return { text: `Your sign-in ran out. ${of}`, action: "signin" };
  return { text: `${offline ? FAILED.offline : reason ? FAILED[reason] : "No update has come for a while."} ${of} ${AGAIN}`, action: "retry" };
}

// The parts that weren't read: never, or not for long before the parcel was made. Work is read less often.
export function missing(days: DaysAhead, work = true): string[] {
  const old = (at: string | null, hours: number) => !at || Date.parse(days.made) - Date.parse(at) > hours * HOUR;
  return [
    old(days.read.me, 1) && "Your own calendar isn't up to date. It's read again every 15 minutes.",
    old(days.read.family, 1) && "Family isn't up to date. It's read again every 15 minutes.",
    work && old(days.read.work, 3) && (days.read.work ? "Work times aren't up to date." : "Work times aren't here yet."),
  ].filter((l): l is string => !!l);
}

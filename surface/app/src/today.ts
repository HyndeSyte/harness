// What Today says, worked out from his calendar and what needs him. Pure: the page only draws it. A thing the calendar
// doesn't hold (a drive, a place, a read of work) is said to be missing or left out, never guessed.
import type { DaysAhead } from "../../shared/calendar";
import { AGAIN, awayLine, calendarNotice, cap, clash, cut, dayHeading, dayHere, dayName, dayOf, entries, eventsOf, isStreet, missing, nextOf, onlyNotes, opens, over, plusDays, stale, stamp, things, times, todayAt, whole, type Day, type Entry } from "./calendar";
import { counted, needTitle, onDay, type Need } from "./life";
import { notice, shareLine, type NoticeAction } from "./model";
import { clock, longDate, madeWhen } from "./time";

export interface Sky {
  finding: string;
  asks: boolean; // the finding is already how many things need him
  sub: string;
  aloud: string | null; // the finding for the ear. An event's name is left out: it may be a doctor's
  place: string | null; // where Directions goes
  next: Entry | null;
  day: Day | null; // today, when this copy can be trusted about it
  empty: boolean; // all three calendars were read, and none has anything of his today, work included
  gaps: string[]; // what may be missing
  named: string[]; // the events the title names whole
}

const line = (...s: (string | false | null | undefined)[]) => s.filter(Boolean).join(" ");

// How many things need him. That nothing does is said only when everything that could hold one was checked.
export const needsHead = (count: number, known: boolean, checked: boolean) => (!known ? "What needs you isn't here yet" : count || checked ? needTitle(count) : "What needs you couldn't all be checked");
// What couldn't be, by name. `null`: all of it was.
export const uncheckedLine = (names: readonly string[]): string | null => (names.length ? `Couldn't be checked just now: ${[names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ")}.` : null);

type Notice = { text: string; action: NoticeAction };
// The one line of trouble, from both of what the page stands on: a failure of either is never hidden by the other, and
// when both have one the age is the older copy's. A sign-in is first, since only he can do it.
export function troubleOf(board: { condition: Parameters<typeof notice>[0]; reason: Parameters<typeof notice>[1]; made: string | null }, cal: { days: DaysAhead; reason: Parameters<typeof calendarNotice>[1]; offline: boolean } | null, now: Date): Notice | null {
  const ofBoard = notice(board.condition, board.reason, board.made, now);
  const ofDays = cal && calendarNotice(cal.days, cal.reason, cal.offline, now);
  if (!ofBoard || !ofDays || !cal) return ofBoard ?? ofDays;
  const made = [board.made, cal.days.made].filter((m): m is string => !!m).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const of = `The oldest of what is here is from ${madeWhen(made, now).replace(/^(at|on) /, "")}.`;
  if (ofBoard.action === "signin" || ofDays.action === "signin") return { text: `Your sign-in ran out. ${of}`, action: "signin" };
  if (board.condition === "offline" || board.reason === "offline") return { text: `No signal. ${of} ${AGAIN}`, action: "retry" };
  return { text: `${notice(board.condition, board.reason, null, now)!.text} Your calendar has no update either. ${of}`, action: "retry" };
}

// `known`: whether what needs him is here at all. `why`: why there is no calendar, in one line. `checked`: whether
// everything that could need him was looked at. `count`: how many things do, with those that have no row here.
export function skyOf(days: DaysAhead | null, needs: readonly Need[], known: boolean, now: Date, why: string | null = null, checked = true, count = counted(needs)): Sky {
  const date = `${longDate(now)}.`;
  const bare: Sky = { finding: known ? needsHead(count, known, checked) : "Nothing to show yet", asks: known, sub: line(date, why), aloud: why, place: null, next: null, day: null, empty: false, gaps: [], named: [] };
  if (!days) return bare;
  // More than a day old it may be wrong about today, so it says nothing about today, and that it doesn't is said here, so
  // no page can leave it out.
  const old = `Your calendar here is from ${madeWhen(days.made, now).replace(/^(at|on) /, "")}, too old to go by for today.`;
  if (stale(days, now)) return { ...bare, sub: line(date, old), aloud: old };
  const [all, name] = [entries(days), todayAt(days, now)];
  const day = dayOf(days, all, name, now);
  if (!day) return { ...bare, sub: line(date, old), aloud: old };
  const away = awayLine(days, now);
  // Times are told against this device's date, as on the calendar page: one on another date carries its own.
  const here: Day = { ...day, day: dayHere(now.getTime()) };
  const next = nextOf(day, now);
  const t = now.getTime();
  const gaps = missing(days, now);
  const named = (...of: (Entry | undefined)[]) => of.flatMap((e) => (e && opens(e) && cut(e.title) === e.title ? [e.k] : []));
  const held = { asks: false, named: named(next ?? undefined), day, next, gaps, empty: !next && !gaps.length && !day.blocked && !day.list.some((e) => e.his) };
  const lead = line(date, away && `${away}.`);
  if (!next) {
    const tomorrow = dayOf(days, all, plusDays(name, 1), now);
    const first = tomorrow?.list.find((e) => e.his && !whole(e, tomorrow) && e.from >= tomorrow.from);
    const said = dayHeading(here, away ? "today at home" : "today", now);
    const then = first && `Tomorrow: ${cut(first.title)} at ${stamp(first.from, away ? here : tomorrow!)}`;
    // With only all-day notes on today, the next real thing leads.
    const ahead = then && onlyNotes(day, now) ? then : null;
    const finding = ahead ?? said;
    return { ...bare, ...held, named: named(first, day.list.find((e) => said === `All day: ${e.title}`)), finding, sub: line(lead, ahead ? `${said}.` : then && `${then}.`), aloud: gaps.length ? "Nothing more to be at today on the calendars that were read." : day.list.length ? "Nothing more to be at today." : `${finding}.` };
  }
  // The next drive after this one, when there is one.
  const then = day.list.find((e) => e !== next && e.his && e.leave !== null && e.leave > t && e.from >= next.from);
  const both = then && clash(then, day);
  const after = then && line(`Then leave by ${stamp(then.leave!, here)}${opens(then) ? ` for ${cut(then.title)}` : ""}.`, both && `${both}.`);
  const place = isStreet(next.place) ? next.place : null;
  const starts = stamp(next.from, here);
  if (next.leave !== null && next.from > t) {
    const go = next.leave <= t;
    const by = go ? "Leave now" : `Leave by ${stamp(next.leave, here)}`;
    const begins = `It starts at ${starts}.`;
    return { ...bare, ...held, place, finding: opens(next) ? `${by} for ${cut(next.title)}` : by, sub: line(lead, go && `The time to leave was ${stamp(next.leave, here)}.`, begins, after), aloud: `${by}. ${begins}` };
  }
  const ahead = next.from > t;
  const none = ahead && opens(next) && (next.place ? "No drive on your calendar for it." : "It has no place, so there's no leave time.");
  return { ...bare, ...held, place: ahead ? place : null, finding: dayHeading(here, "today", now), sub: line(lead, none, after), aloud: ahead ? `Your next thing is at ${starts}.` : `You have something on until ${stamp(next.to, here)}.` };
}

// The screen's words for the ear. What may be missing comes before what was found. Money and health are never in it, and what is left out is said to be on the screen.
// more: how many of the count are only in Discord.
export function spoken(sky: Sky, needs: readonly Need[], shown: number, known: boolean, note: string | null, unchecked: string | null = null, count = counted(needs), more = 0): string {
  const said = needs.slice(0, shown).flatMap((n) => (n.aloud ? [/[.?!]$/.test(n.aloud) ? n.aloud : `${n.aloud}.`] : []));
  const same = said.filter((s, i) => said.indexOf(s) === i);
  return line(note, ...sky.gaps, sky.aloud, unchecked, (!unchecked || !!count) && `${needsHead(count, known, !unchecked)}.`, !!more && shareLine(more, count), ...same, same.length < needs.length && "The rest is on the screen.");
}

// What comes after today, by the calendar page's own rules: his and the family's, never work, each once.
export interface Ahead {
  day: string;
  name: string; // the day, in words
  rows: { e: Entry; when: string }[];
}
const SOON = 5;
// Each stands on the day it begins, so a trip he is on is none of them, and one just after midnight is tomorrow's.
const begins = (d: Day) => eventsOf(d).filter((e) => e.from >= d.from && e.from < d.to);
// `on`: those already on the page.
export function aheadOf(days: DaysAhead, now: Date, on: ReadonlySet<string> = new Set()): Ahead[] {
  if (stale(days, now)) return [];
  const [all, today, away] = [entries(days), todayAt(days, now), !!awayLine(days, now)];
  const out: Ahead[] = [];
  for (let n = 1, left = SOON; left > 0; n++) {
    const d = dayOf(days, all, plusDays(today, n), now);
    if (!d) break;
    const rows = begins(d).filter((e) => !on.has(e.k)).slice(0, left).map((e) => ({ e, when: times(e, d).filter(Boolean).join(" ") }));
    if (rows.length) out.push({ day: d.day, name: away ? dayName(d.day, true) : cap(onDay(d.day, today)), rows });
    left -= rows.length;
  }
  return out;
}
// Read out, without a name: it may be a doctor's.
export function tomorrowSay(days: DaysAhead, now: Date): string | null {
  const d = stale(days, now) || awayLine(days, now) ? null : dayOf(days, entries(days), plusDays(todayAt(days, now), 1), now);
  const n = d ? begins(d).length : 0;
  return n ? `Tomorrow you have ${things(n)} on your calendar.` : null;
}

// --- the day strip -----------------------------------------------------------------------------------------------

export const STRIP = 50;
export const PILL = 26;
const HOURS = 3_600_000;
export interface Mark {
  k: string;
  x: number;
  w: number;
  label: string | null; // "Next 10:00" on the first still to start, and a small dot for each other: a bare time says nothing
  past: boolean;
}
export interface Strip {
  works: { x: number; w: number }[];
  marks: Mark[];
  now: number | null;
  spoken: string;
}
// Six to ten, or longer when something is earlier or later. Null for a day with no times on it: an empty band says nothing.
export function stripOf(day: Day, now: Date, width: number, scale = 1): Strip | null {
  const t = now.getTime();
  const timed = day.list.filter((e) => !whole(e, day) && (e.work || opens(e)) && e.to > day.from && e.from < day.to);
  if (!timed.length || width <= 0) return null;
  const a = Math.max(day.from, Math.min(day.from + 6 * HOURS, ...timed.map((e) => e.from - HOURS / 2)));
  const z = Math.min(day.to, Math.max(day.from + 22 * HOURS, ...timed.map((e) => e.to)));
  const x = (ms: number) => (Math.min(Math.max(ms, a), z) - a) / (z - a) * width;
  const works = timed.filter((e) => e.work).map((e) => ({ x: x(e.from), w: Math.max(6, x(e.to) - x(e.from)) }));
  const pill = Math.min(Math.round(86 * scale), width - 8);
  // The time is said of one: the first still to start, work too, and his own where both start at once. The heading may name another.
  const next = timed.filter((e) => e.from > t).sort((p, q) => p.from - q.from || Number(p.work) - Number(q.work))[0];
  const put = timed
    .filter((e) => !e.work || e === next)
    .map((e): Mark => {
      const mark = { k: e.k, past: over(e, now) };
      if (e !== next) return { ...mark, x: Math.max(4, Math.min(width - 10, x(e.from))), w: 6, label: null };
      return { ...mark, x: Math.max(4, Math.min(width - pill - 4, x(e.from) - 4)), w: pill, label: `Next ${clock(new Date(e.from).toISOString()).replace(/\s?[AP]M$/, "")}` };
    });
  // How his day is laid out, not what is on it: an event's name may be a doctor's, and is one tap away.
  const say = (e: Entry) => `${e.work ? "work" : "something"} ${e.from < day.from ? "until" : "at"} ${clock(new Date(e.from < day.from ? e.to : e.from).toISOString())}`;
  return { works, marks: put.sort((p, q) => p.x - q.x), now: t >= a && t <= z ? x(t) : null, spoken: `Your day. ${timed.map(say).join(", ")}` };
}

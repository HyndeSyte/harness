// What Today says, worked out from his calendar and what needs him. Pure: the page only draws it. A thing the calendar
// doesn't hold (a drive, a place, a read of work) is said to be missing or left out, never guessed.
import type { DaysAhead } from "../../shared/calendar";
import { awayLine, clash, cut, dayHeading, dayHere, dayOf, entries, isStreet, missing, nextOf, opens, over, plusDays, stale, stamp, todayAt, whole, type Day, type Entry } from "./calendar";
import { needTitle, type Need } from "./life";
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
}

const line = (...s: (string | false | null | undefined)[]) => s.filter(Boolean).join(" ");

// `known`: whether what needs him is here at all. `why`: why there is no calendar, in one line.
export function skyOf(days: DaysAhead | null, needs: readonly Need[], known: boolean, now: Date, why: string | null = null): Sky {
  const date = `${longDate(now)}.`;
  const bare: Sky = { finding: known ? needTitle(needs.length) : "Nothing to show yet", asks: known, sub: line(date, why), aloud: why, place: null, next: null, day: null, empty: false, gaps: [] };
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
  const held = { asks: false, day, next, gaps, empty: !next && !gaps.length && !day.blocked && !day.list.some((e) => e.his) };
  const lead = line(date, away && `${away}.`);
  if (!next) {
    const tomorrow = dayOf(days, all, plusDays(name, 1), now);
    const first = tomorrow?.list.find((e) => e.his && !whole(e, tomorrow) && e.from >= tomorrow.from);
    const finding = dayHeading(here, away ? "today at home" : "today", now);
    return { ...bare, ...held, finding, sub: line(lead, first && `Tomorrow: ${cut(first.title)} at ${stamp(first.from, away ? here : tomorrow!)}.`), aloud: gaps.length ? "Nothing more to be at today on the calendars that were read." : day.list.length ? "Nothing more to be at today." : `${finding}.` };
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
export function spoken(sky: Sky, needs: readonly Need[], shown: number, known: boolean, note: string | null): string {
  const said = needs.slice(0, shown).flatMap((n) => (n.aloud ? [/[.?!]$/.test(n.aloud) ? n.aloud : `${n.aloud}.`] : []));
  const same = said.filter((s, i) => said.indexOf(s) === i);
  return line(note, ...sky.gaps, sky.aloud, known ? `${needTitle(needs.length)}.` : "What needs you isn't here yet.", ...same, same.length < needs.length && "The rest is on the screen.");
}

// --- the day strip -----------------------------------------------------------------------------------------------

export const STRIP = 50;
export const PILL = 26;
const HOURS = 3_600_000;
export interface Mark {
  k: string;
  x: number;
  w: number;
  label: string | null; // no room for its time: a small dot. Its time is in what is spoken, and one tap away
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
  const pill = Math.round(50 * scale);
  const events = timed.filter((e) => !e.work);
  // What is still to come gets its time first, his before the family's, then what is over.
  const order = [...events].sort((p, q) => Number(over(p, now)) - Number(over(q, now)) || Number(q.his) - Number(p.his) || p.from - q.from);
  const put: Mark[] = [];
  for (const e of order) {
    const at = Math.max(4, Math.min(width - pill - 4, x(e.from) - 4));
    const fits = !put.some((m) => m.label && at < m.x + m.w + 3 && at + pill + 3 > m.x);
    put.push({ k: e.k, past: over(e, now), ...(fits ? { x: at, w: pill, label: clock(new Date(Math.max(e.from, a)).toISOString()).replace(/\s?[AP]M$/, "") } : { x: Math.max(4, Math.min(width - 10, x(e.from))), w: 6, label: null }) });
  }
  // How his day is laid out, not what is on it: an event's name may be a doctor's, and is one tap away.
  const say = (e: Entry) => `${e.work ? "work" : "something"} ${e.from < day.from ? "until" : "at"} ${clock(new Date(e.from < day.from ? e.to : e.from).toISOString())}`;
  return { works, marks: put.sort((p, q) => p.x - q.x), now: t >= a && t <= z ? x(t) : null, spoken: `Your day. ${timed.map(say).join(", ")}` };
}

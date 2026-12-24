// When a reminder is due for each of the days ahead: the one rule, so what the link hands the Worker and what the
// phone words at the push never disagree. Counted from his own calendar's minutes (DayEvent.a), one an event, and
// back from when he leaves when a drive comes before it. Whole minutes since 1970, as moments.ts has them.
import type { DayEvent } from "./calendar";
import { minuteOf } from "./moments";

export interface Due {
  key: string; // the event's k
  at: number; // when to alert
  start: number; // when the event starts
  leave: number | null; // when the drive to it starts, when there is one
}
const minute = (s: string) => minuteOf(Date.parse(s));
// A drive gets him there when it ends up to an hour before the start, or its own length if longer: time to park. Further
// off, the event moved and left it behind: the reminder would come hours early. Not past an event between; nearest wins.
const EARLY_MIN = 60, AFTER_MIN = 10;
// By `at`, then start, then key. A drive has none of its own; all day, none chosen (null) or not known (left out): none.
export function dueOf(events: readonly DayEvent[]): Due[] {
  const drives = new Map<string, string>(); // event -> the start of the drive there: it starts before the event does
  const starts = new Map(events.map((e) => [e.k, e.s])), near = new Map<string, number>();
  for (const d of events) {
    const start = d.c === "drive" && d.o ? starts.get(d.o) : undefined;
    if (!d.o || !start || d.s >= start) continue;
    const gap = minute(start) - minute(d.e), off = Math.abs(gap), was = near.get(d.o) ?? Infinity;
    if (gap < -AFTER_MIN || gap > Math.max(EARLY_MIN, minute(d.e) - minute(d.s)) || events.some((x) => x.c !== "drive" && x.k !== d.o && x.s >= d.e && x.e <= start)) continue;
    if (off <= was) near.set(d.o, off), drives.set(d.o, d.s); // by start, so of two alike the later
  }
  const out: Due[] = [];
  for (const e of events) {
    if (typeof e.a !== "number" || e.c === "drive" || e.s.length <= 10) continue;
    const start = minute(e.s), there = drives.get(e.k), leave = there === undefined ? null : minute(there);
    out.push({ key: e.k, at: (leave ?? start) - e.a, start, leave });
  }
  return out.sort((x, y) => x.at - y.at || x.start - y.start || (x.key < y.key ? -1 : 1));
}

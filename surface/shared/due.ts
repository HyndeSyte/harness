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
// The names Harness gives its drives (site_days.py). One with another name is a drive there if it starts before the event.
export const DRIVE_THERE = "Drive there", DRIVE_BACK = "Drive back";
// By `at`, then start, then key. A drive has none of its own; all day, none chosen (null) or not known (left out): none.
export function dueOf(events: readonly DayEvent[]): Due[] {
  // Event -> when he must leave. Early, never late: each drive there counts, however long before the event it ends and
  // whatever is in between, and the earliest wins. One that ends after the start, as when the event moved earlier and its
  // old drive stayed, says only how long the way is. One left behind by a later event reminds early, beside the drive
  // that is still on his calendar.
  const leaves = new Map<string, number>(), starts = new Map(events.map((e) => [e.k, minute(e.s)]));
  for (const d of events) {
    const start = d.c === "drive" && d.o && d.t !== DRIVE_BACK ? starts.get(d.o) : undefined, from = minute(d.s);
    if (!d.o || start === undefined || (from >= start && d.t !== DRIVE_THERE)) continue;
    leaves.set(d.o, Math.min(leaves.get(d.o) ?? start, from, start - (minute(d.e) - from)));
  }
  const out: Due[] = [];
  for (const e of events) {
    if (typeof e.a !== "number" || e.c === "drive" || e.s.length <= 10) continue;
    const start = minute(e.s), leave = leaves.get(e.k) ?? null;
    out.push({ key: e.k, at: (leave ?? start) - e.a, start, leave });
  }
  return out.sort((x, y) => x.at - y.at || x.start - y.start || (x.key < y.key ? -1 : 1));
}

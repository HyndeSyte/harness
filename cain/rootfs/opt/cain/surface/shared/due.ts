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
// By `at`, then start, then key. A drive has none of its own; all day, none chosen (null) or not known (left out): none.
export function dueOf(events: readonly DayEvent[]): Due[] {
  const drives = new Map<string, string>(); // event -> the start of the drive there: it starts before the event does
  const starts = new Map(events.map((e) => [e.k, e.s]));
  for (const d of events) if (d.c === "drive" && d.o && d.s < (starts.get(d.o) ?? "") && d.s > (drives.get(d.o) ?? "")) drives.set(d.o, d.s);
  const out: Due[] = [];
  for (const e of events) {
    if (typeof e.a !== "number" || e.c === "drive" || e.s.length <= 10) continue;
    const start = minute(e.s), there = drives.get(e.k), leave = there === undefined ? null : minute(there);
    out.push({ key: e.k, at: (leave ?? start) - e.a, start, leave });
  }
  return out.sort((x, y) => x.at - y.at || x.start - y.start || (x.key < y.key ? -1 : 1));
}

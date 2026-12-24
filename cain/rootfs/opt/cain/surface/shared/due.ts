// When a reminder is due for each of the days ahead: the one rule, so what the link hands the Worker and what the
// phone words at the push never disagree. Counted from his own calendar's minutes (DayEvent.a), one an event.
// It ignores the drive to an event: every reminder counts from the event's start, so with a drive it comes after he should
// have been told to leave. The next change counts from the drive, and nothing sends a reminder before that change is in.
// Whole minutes since 1970, as moments.ts has them.
import type { DayEvent } from "./calendar";
import { minuteOf } from "./moments";

export interface Due {
  key: string; // the event's k
  at: number; // when to alert
  start: number; // when the event starts
  leave: null; // when he must leave: not known until the next change
}
const minute = (s: string) => minuteOf(Date.parse(s));
// By `at`, then start, then key. A drive has none of its own; all day, none chosen (null) or not known (left out): none.
export function dueOf(events: readonly DayEvent[]): Due[] {
  const out: Due[] = [];
  for (const e of events) {
    if (typeof e.a !== "number" || e.c === "drive" || e.s.length <= 10) continue;
    const start = minute(e.s);
    out.push({ key: e.k, at: start - e.a, start, leave: null });
  }
  return out.sort((x, y) => x.at - y.at || x.start - y.start || (x.key < y.key ? -1 : 1));
}

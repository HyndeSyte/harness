// When a reminder is due for each of the days ahead: the one rule, so what the link hands the Worker and what the
// phone words at the push never disagree. Counted from his own calendar's minutes (DayEvent.a), and back from when he
// leaves when a drive comes before it. Whole minutes since 1970, as moments.ts has them.
//
// The drive on his calendar may be left behind: the event moved, and its old drive is still there. So the usual reminder
// asks a drive only how long the way is, and is right wherever the event goes. A drive that begins at another minute may be
// for a flight he is early for, or one left behind, and nothing tells which: he gets one more for each, however far ahead,
// since late is the worse fault. One that begins at the start or after it, as when the event moved earlier, gives none of
// its own, and still says how long the way is. An event or a drive that moves gives another minute, and a minute is what
// tells two of an event apart, on the phone and at the site. So each goes once, and none is lost.
import type { DayEvent } from "./calendar";
import { minuteOf } from "./moments";

export interface Due {
  key: string; // the event's k
  at: number; // when to alert
  start: number; // when the event starts
  leave: number | null; // when he must leave, when there is a drive
  end: number; // from here it is of no more use: the event's start, or the drive's for one more
}
// The names Harness gives its drives (site_days.py). One with another name counts as a drive there.
export const DRIVE_THERE = "Drive there", DRIVE_BACK = "Drive back";
export const WAY_MAX_MIN = 6 * 60; // the longest way the usual one counts: a block that runs all day isn't a drive

// Its first and last minute, or null: all day, or not two times in order.
function times({ s, e }: DayEvent): [from: number, to: number] | null {
  const from = minuteOf(Date.parse(s)), to = minuteOf(Date.parse(e));
  return s.length > 10 && e.length > 10 && from <= to ? [from, to] : null;
}
// By `at`, then start, then key. A drive has none of its own; all day, none chosen (null) or not known (left out): none.
export function dueOf(events: readonly DayEvent[]): Due[] {
  const ways = new Map<string, [from: number, to: number][]>();
  for (const d of events) {
    const t = d.c === "drive" && d.o && d.t !== DRIVE_BACK && times(d);
    if (d.o && t) ways.set(d.o, [...(ways.get(d.o) ?? []), t]);
  }
  const out: Due[] = [];
  for (const e of events) {
    const t = typeof e.a === "number" && e.c !== "drive" && times(e);
    if (typeof e.a !== "number" || !t) continue;
    const [start] = t, there = ways.get(e.k) ?? [];
    const leave = start - Math.min(WAY_MAX_MIN, Math.max(0, ...there.map(([from, to]) => to - from)));
    out.push({ key: e.k, at: leave - e.a, start, leave: there.length ? leave : null, end: start });
    for (const from of new Set(there.map(([from]) => from))) if (from < start && from !== leave) out.push({ key: e.k, at: from - e.a, start, leave: from, end: from });
  }
  return out.sort((x, y) => x.at - y.at || x.start - y.start || (x.key < y.key ? -1 : 1));
}

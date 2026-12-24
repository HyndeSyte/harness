// When a reminder is due for each of the days ahead: the one rule, so what the link hands the Worker and what the
// phone words at the push never disagree. Counted from his own calendar's minutes (DayEvent.a), and back from when he
// leaves when a drive comes before it. Whole minutes since 1970, as moments.ts has them.
//
// The drive on his calendar may be left behind: the event moved, and its old drive is still there. So the usual reminder
// asks a drive only how long the way is, and is right wherever the event goes. A drive that is over before its event may
// be a flight he is early for, or one left behind, and nothing tells which: he gets one more for it, since late is the
// worse fault, but not for one over EARLY_MAX_MIN ahead. An event or a drive that moves gives another minute, and a
// minute is what tells two of an event apart, on the phone and at the site. So each goes once, and none is lost.
import type { DayEvent } from "./calendar";
import { minuteOf } from "./moments";

export interface Due {
  key: string; // the event's k
  at: number; // when to alert
  start: number; // when the event starts
  leave: number | null; // when he must leave, when there is a drive
  end: number; // from here it is of no more use: the event's start, or its drive's for the one more
}
// The names Harness gives its drives (site_days.py). One with another name counts as a drive there.
export const DRIVE_THERE = "Drive there", DRIVE_BACK = "Drive back";
export const EARLY_MAX_MIN = 180; // how long before its event a drive may end and still be believed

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
    const [start] = t, there = ways.get(e.k) ?? [], leave = start - Math.max(0, ...there.map(([from, to]) => to - from));
    out.push({ key: e.k, at: leave - e.a, start, leave: there.length ? leave : null, end: start });
    const early = Math.min(...there.filter(([, to]) => to >= start - EARLY_MAX_MIN).map(([from]) => from));
    if (early < leave) out.push({ key: e.k, at: early - e.a, start, leave: early, end: early });
  }
  return out.sort((x, y) => x.at - y.at || x.start - y.start || (x.key < y.key ? -1 : 1));
}

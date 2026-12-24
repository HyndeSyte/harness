// Which moments the days ahead make due (due.ts): the one rule the link and the phone share. Made-up days.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DayEvent } from "./calendar";
import { DRIVE_BACK, DRIVE_THERE, dueOf } from "./due";
import { fire, type Held, minuteOf, type Moment, momentsOf, newStore } from "./moments";

const m = (t: string) => minuteOf(Date.parse(`2027-01-05T${t}:00Z`));
const e = (k: string, s: string, end: string, more: Partial<DayEvent> = {}): DayEvent => ({ k, t: "Zebra", s: `2027-01-05T${s}:00Z`, e: `2027-01-05T${end}:00Z`, c: "me", ...more });

test("one an event: his minutes before it, at its start, or none", () => {
  expect(dueOf([e("a", "19:30", "20:00", { a: 30 }), e("b", "20:00", "20:30", { a: 0 }), e("c", "21:00", "22:00", { a: null }), e("d", "22:00", "23:00")])).toEqual([
    { key: "a", at: m("19:00"), start: m("19:30"), leave: null, end: m("19:30") }, { key: "b", at: m("20:00"), start: m("20:00"), leave: null, end: m("20:00") }]);
});
// A drive to event "a" and one back, as Harness names them. `of`: when he is alerted, when he is to leave, and until when it
// is of use, for event "a" at `s`.
const drive = (s: string, end: string, more: Partial<DayEvent> = {}) => e(`d${s}`.replace(":", ""), s, end, { c: "drive", o: "a", t: DRIVE_THERE, ...more });
const back = (s: string, end: string) => drive(s, end, { t: DRIVE_BACK });
const hm = (x: number | null) => (x === null ? "" : new Date(x * 60_000).toISOString().slice(11, 16));
const of = (list: DayEvent[], s: string, a = 30) => dueOf([...list, e("a", s, "23:00", { a })]).map((d) => [hm(d.at), hm(d.leave), hm(d.end)].join(" "));
test("a drive before it: counted back from when he leaves; the drives themselves none, even with minutes on them", () => {
  expect(of([drive("19:05", "19:30", { a: 30 }), back("20:00", "20:25")], "19:30", 10)).toEqual(["18:55 19:05 19:30"]);
  expect(dueOf([drive("19:05", "19:30"), e("a", "19:30", "20:00", { a: null })])).toEqual([]);
  expect(of([back("19:30", "20:00")], "19:30", 10)).toEqual(["19:20  19:30"]);
  for (const list of [[], [drive("18:35", "19:00", { o: "z" })], [back("16:00", "16:25")]]) expect(of(list, "19:00")).toEqual(["18:30  19:00"]);
});
test("a drive that is over before the event: one more, for that drive, of use until it begins; over three hours ahead, it was left behind", () => {
  expect(of([drive("08:00", "09:00")], "12:00")).toEqual(["07:30 08:00 08:00", "10:30 11:00 12:00"]);                         // a flight
  expect(of([drive("08:00", "09:00")], "12:01")).toEqual(["10:31 11:01 12:01"]);
  expect(of([drive("17:00", "17:30"), e("coffee", "17:45", "18:30")], "19:00")).toEqual(["16:30 17:00 17:00", "18:00 18:30 19:00"]);
  expect(of([drive("08:00", "09:00")], "12:00", 0)[0]).toBe("08:00 08:00 08:00");
});
test("a drive that ends after the start says how long the way is, whatever its name but the way back's", () => {
  for (const t of [DRIVE_THERE, "Zebra"]) for (const [s, leave] of [["15:30", "15:05"], ["15:29", "15:04"], ["15:05", "14:40"], ["15:00", "14:35"], ["09:00", "08:35"]])
    expect([t, s, of([drive("15:05", "15:30", { t }), back("16:00", "16:25")], s, 0)]).toEqual([t, s, [`${leave} ${leave} ${s}`]]);
});
test("several drives: the longest for the usual one, the first of those that count for the early one, in any order", () => {
  const pieces = [drive("17:00", "17:20"), drive("17:40", "18:00")];                                                       // around something at home
  for (const list of [pieces, [...pieces].reverse()]) expect(of(list, "18:00")).toEqual(["16:30 17:00 17:00", "17:10 17:40 18:00"]);
  expect(of([drive("09:00", "09:45"), drive("17:35", "18:00")], "18:00")).toEqual(["16:45 17:15 18:00"]);
  expect(of([{ ...drive("18:35", "19:00"), s: "2027-01-05T13:35:00-05:00", e: "2027-01-05T14:00:00-05:00" }], "19:00")).toEqual(["18:05 18:35 19:00"]);
});
test("a drive or an event with times that can't be read, that end before they begin or take whole days is passed over, and spoils none beside it", () => {
  const good = drive("18:35", "19:00"), bad = [{ s: "soon" }, { e: "" }, { s: "2027-01-05T19:00:00Z", e: "2027-01-05T18:00:00Z" }, { s: "2027-01-05", e: "2027-01-06" }].map((x, i) => ({ ...good, k: `bad${i}`, ...x }));
  for (const b of bad) { expect(of([b], "19:00")).toEqual(["18:30  19:00"]); expect(of([b, good], "19:00")).toEqual(["18:05 18:35 19:00"]); }
  expect(dueOf([{ ...e("a", "19:00", "20:00", { a: 5 }), s: "a very long word" }, e("b", "19:00", "20:00", { a: 5 })]).map((d) => d.key)).toEqual(["b"]);
});

// --- what must hold, apart from the rule ------------------------------------------------------------------------------
// A day as it goes: the event, his drive, what his calendar has of each at every minute, and the site that is handed what
// dueOf says of it. The tests know only the day itself: when he must really leave.
const T = m("10:00"), iso = (x: number) => new Date(x * 60_000).toISOString().replace(".000", "");
interface Day { start: number; way: number; ends?: number; a: number; moved?: { at: number; to: number }; catches?: number; t?: string; more?: DayEvent[] }
// `ends`: when the drive ends, if not at the start. `catches`: minutes from the move until the drive has moved too; left out: never.
function lived({ start, way, ends = start, a, moved, catches = Infinity, t = DRIVE_THERE, more = [] }: Day): number[] {
  let held: Held = { ...newStore("s"), state: "on" };
  const went: number[] = [];
  let list: Moment[] = [], was = "";
  for (let x = T - 720; x < T + 720; x++) {
    const now = moved && x >= moved.at ? moved.to : start, end = moved && x >= moved.at + catches ? moved.to : ends;
    if (was !== (was = `${now} ${end}`)) list = momentsOf(dueOf([{ k: "d", t, s: iso(end - way), e: iso(end), c: "drive", o: "a" }, ...more, { k: "a", t: "Zebra", s: iso(now), e: iso(now + 30), c: "me", a }]), x * 60_000);
    const f = fire(list, x * 60_000, held);
    held = f.held;
    if (f.due.length) went.push(x);                                                                                         // one push, however many are due
  }
  return went;
}
const says = (d: Day) => lived(d).map(hm);
const usual: Day = { start: T, way: 30, a: 30 };
const move = (at: string, to: string, catches?: number): Day => ({ ...usual, moved: { at: m(at), to: m(to) }, catches });
test("the cases: usual, a flight, moved later before and after it went, moved earlier, a drive that catches up or never does", () => {
  for (const [name, day, went] of [
    ["usual", usual, ["09:00"]],
    ["a flight", { start: m("12:00"), way: 60, ends: m("09:00"), a: 30 }, ["07:30", "10:30"]],
    ["moved far, before it went", move("08:30", "15:00", 5), ["14:00"]],
    ["moved far, after it went", move("09:40", "15:00", 5), ["09:00", "14:00"]],
    ["moved once it had begun", move("11:00", "15:00"), ["09:00", "14:00"]],
    ["moved two hours, the drive five minutes later", move("08:30", "12:00", 5), ["11:00"]],
    ["moved two hours, after he had to leave", move("09:40", "12:00", 5), ["09:00", "11:00"]],
    ["moved earlier", move("08:40", "09:50", 5), ["08:50"]],
    ["moved earlier, its minute past", move("08:40", "09:20", 5), ["08:40"]],
    ["moved earlier, long after its minute", { ...move("08:40", "09:05"), a: 120 }, ["07:30", "08:40"]],
    ["the calendar can't be written, moved far", move("08:30", "15:00"), ["14:00"]],
    ["the calendar can't be written, moved two hours", move("08:30", "12:00"), ["09:00", "11:00"]],
    ["the calendar can't be written, moved earlier", move("08:30", "09:50"), ["08:50"]],
  ] as [string, Day, string[]][]) expect([name, says(day)]).toEqual([name, went]);
});
test("any day: never after he had to leave, one at the right minute wherever the event goes, and none hours early for a drive left behind", () => {
  let n = 0;
  for (const way of [1, 25, 60, 150]) for (const a of [0, 10, 45, 180]) for (const t of [DRIVE_THERE, "Zebra"]) for (const more of [[], [back("10:30", "11:00")]]) {
    // A real drive, up to three hours ahead of its event.
    for (const ahead of [0, 1, 20, 61, 180]) {
      const went = lived({ start: T, way, ends: T - ahead, a, t, more }), leaves = T - ahead - way;
      n++; if (went[0] !== leaves - a || went.length > 2) throw new Error(`real: ${[way, a, t, ahead, went.map(hm)]}`);
    }
    for (const at of [T - 300, T - 90, T - 5, T + 40]) for (const by of [-120, -20, 15, 90, 181, 420]) for (const catches of [0, 5, undefined]) {
      const to = T + by, went = lived({ start: T, way, a, t, more, moved: { at, to }, catches }), what = `${[way, a, t, at - T, by, catches, went.map(hm)]}`;
      if (at >= to) continue;                                                                                               // it has begun already
      n++;
      const right = Math.max(at, to - way - a), after = went.filter((x) => x >= at);
      if (!after.includes(right)) throw new Error(`lost: ${what}`);
      if (after.some((x) => x < to - way - a - 180) || (by > 180 && after.length > 1)) throw new Error(`hours early: ${what}`);
      if (after.length > 2) throw new Error(`again: ${what}`);
    }
  }
  expect(n).toBeGreaterThan(3000);
});
test("the drives' names are the ones Harness gives them", () => {
  const py = readFileSync(join(import.meta.dir, "../../harness/app/harness/site_days.py"), "utf8");
  for (const x of [DRIVE_THERE, DRIVE_BACK]) expect([x, py.includes(`("drive", "${x}")`)]).toEqual([x, true]);
});
test("an event all day long has none, a school run its own, and they come in order", () => {
  expect(dueOf([{ k: "t", t: "Trip", s: "2027-01-05", e: "2027-01-06", c: "family", a: 30 }, e("late", "20:00", "21:00", { a: 5 }), e("run", "20:30", "21:00", { c: "school", o: "late", a: 45 })]).map((d) => d.key))
    .toEqual(["run", "late"]);
});
test("four weeks before, with a drive: counted from when he leaves all the same", () => {
  const [d] = dueOf([drive("19:05", "19:30"), e("a", "19:30", "20:00", { a: 40320 })]);
  expect([d.start - d.leave!, d.leave! - d.at]).toEqual([25, 40320]);
});

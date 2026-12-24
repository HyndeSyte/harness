// Which moments the days ahead make due (due.ts): the one rule the link and the phone share. Made-up days.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DayEvent } from "./calendar";
import { DRIVE_BACK, DRIVE_THERE, dueOf } from "./due";
import { minuteOf } from "./moments";

const m = (t: string) => minuteOf(Date.parse(`2027-01-05T${t}:00Z`));
const m0 = (s: string) => minuteOf(Date.parse(s));
const e = (k: string, s: string, end: string, more: Partial<DayEvent> = {}): DayEvent => ({ k, t: "Zebra", s: `2027-01-05T${s}:00Z`, e: `2027-01-05T${end}:00Z`, c: "me", ...more });

test("one moment an event: his minutes before it, at its start, or none", () => {
  expect(dueOf([e("a", "19:30", "20:00", { a: 30 }), e("b", "20:00", "20:30", { a: 0 }), e("c", "21:00", "22:00", { a: null }), e("d", "22:00", "23:00")])).toEqual([
    { key: "a", at: m("19:00"), start: m("19:30"), leave: null }, { key: "b", at: m("20:00"), start: m("20:00"), leave: null }]);
});
test("a drive before it: counted back from when he leaves; the drives themselves none, even with minutes on them", () => {
  const drives = [e("there", "19:05", "19:30", { c: "drive", o: "a", a: 30 }), e("home", "20:00", "20:25", { c: "drive", o: "a", a: 30 }), e("else", "18:00", "19:00", { c: "drive", o: "zz" })];
  expect(dueOf([...drives, e("a", "19:30", "20:00", { a: 10 })])).toEqual([{ key: "a", at: m("18:55"), start: m("19:30"), leave: m("19:05") }]);
  expect(dueOf([...drives, e("a", "19:30", "20:00", { a: null })])).toEqual([]);
  // An event of no length: the drive home starts with it, and isn't the drive there.
  expect(dueOf([e("home", "19:30", "20:00", { c: "drive", o: "a" }), e("a", "19:30", "19:30", { a: 10 })])[0].leave).toBeNull();
  // A drive in two pieces, around something at home: he should have left by the first.
  expect(dueOf([e("x", "18:00", "18:30", { c: "drive", o: "a" }), ...drives, e("a", "19:30", "20:00", { a: 10 })])[0].leave).toBe(m("18:00"));
});
// A drive to event "a", as Harness names it. An event that moved can keep its old one for a while: the block's hours are
// the ones on his calendar.
const there = (s: string, end: string, k = "there") => e(k, s, end, { c: "drive", o: "a", t: "Drive there" });
const back = (s: string, end: string) => e("back", s, end, { c: "drive", o: "a", t: "Drive back" });
const of = (list: DayEvent[], s: string, a = 30) => dueOf([...list, e("a", s, "23:00", { a })])[0];
test("something else between the drive and the event, or him there hours early: the drive counts all the same", () => {
  expect(of([there("17:00", "17:30"), e("coffee", "17:45", "18:30")], "19:00")).toEqual({ key: "a", at: m("16:30"), start: m("19:00"), leave: m("17:00") });   // a concert
  expect(of([there("08:00", "09:00")], "12:00").at).toBe(m("07:30"));                                                                                          // a flight
  for (const s of ["09:00", "09:30", "10:30", "11:00", "14:00", "22:00"]) expect([s, of([there("08:00", "09:00")], s).at]).toEqual([s, m("07:30")]);
  expect(of([{ ...e("trip", "00:00", "00:00"), s: "2027-01-05", e: "2027-01-06" }, there("08:00", "09:00")], "12:00").at).toBe(m("07:30"));                      // an all-day event
});
test("the event moved and its old drive stayed: later, he is told early; earlier, by how long the drive is", () => {
  const old = [there("15:05", "15:30"), back("16:00", "16:25")];                                                         // it was 15:30 to 16:00
  for (const [s, leave] of [["19:30", "15:05"], ["15:31", "15:05"], ["15:30", "15:05"], ["15:29", "15:04"], ["15:20", "14:55"], ["15:05", "14:40"], ["14:00", "13:35"], ["09:00", "08:35"]])
    expect([s, of(old, s, 0)]).toEqual([s, { key: "a", at: m(leave), start: m(s), leave: m(leave) }]);
  expect(of([back("16:00", "16:25")], "19:30").leave).toBeNull();                                                        // only the way back: none there
});
test("several drives to one event: the earliest leaving time, in whatever order and however the times are written", () => {
  const two = [there("17:00", "17:30", "one"), there("18:35", "19:00", "two")], late = there("18:50", "19:15", "three");
  for (const list of [two, [...two].reverse()]) expect(of(list, "19:00").leave).toBe(m("17:00"));
  expect(of([two[1], late], "19:00").leave).toBe(m("18:35"));
  expect(of([{ ...there("18:35", "19:00"), s: "2027-01-05T13:35:00-05:00", e: "2027-01-05T14:00:00-05:00" }], "19:00").leave).toBe(m("18:35"));
});
test("no drive: his minutes before the start; and a drive for another event, or with no name of its own after the start, is none of its", () => {
  for (const list of [[], [{ ...there("18:35", "19:00"), o: "z" }], [{ ...there("20:00", "20:25"), t: "Zebra" }]]) expect(of(list, "19:00")).toEqual({ key: "a", at: m("18:30"), start: m("19:00"), leave: null });
});
test("every kind of drive, with the event as it was, earlier or later: never after he had to leave, at any number of minutes", () => {
  const T = m("12:00"), iso = (x: number) => new Date(x * 60_000).toISOString().replace(".000", ""), at = (k: string, from: number, len: number): DayEvent => ({ k, t: "Drive there", s: iso(from), e: iso(from + len), c: "drive", o: "a" });
  let n = 0;
  for (const len of [0, 1, 25, 60, 180]) for (const ends of [-240, -61, -30, 0, 5, 10, 30, 240]) for (const more of [[], [-300], [0], [-45, 20]]) for (const moved of [-600, -120, -10, 0, 10, 120, 600]) for (const a of [0, 1, 30, 1440]) {
    const start = T + moved, drives = [ends, ...more].map((x, i) => at(`d${i}`, T + x - len, len)), [d] = dueOf([...drives, { k: "a", t: "Zebra", s: iso(start), e: iso(start + 30), c: "me", a }]);
    // He had to leave when a drive begins, and never later than its length before the event.
    for (const x of drives) if (d.at + a > Math.min(m0(x.s), start - len)) throw new Error(`late: ${[len, ends, more, moved, a]}`);
    n++; expect(d.at <= start - a).toBe(true);
  }
  expect(n).toBe(5 * 8 * 4 * 7 * 4);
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
  const [d] = dueOf([e("there", "19:05", "19:30", { c: "drive", o: "a" }), e("a", "19:30", "20:00", { a: 40320 })]);
  expect([d.start - d.leave!, d.leave! - d.at]).toEqual([25, 40320]);
});

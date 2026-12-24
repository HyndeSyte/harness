// Which moments the days ahead make due (due.ts): the one rule the link and the phone share. Made-up days.
import { expect, test } from "bun:test";
import type { DayEvent } from "./calendar";
import { dueOf } from "./due";
import { minuteOf } from "./moments";

const m = (t: string) => minuteOf(Date.parse(`2027-01-05T${t}:00Z`));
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
  // A drive in two pieces, around something at home: the one that gets him there is the one he must leave for.
  expect(dueOf([e("x", "18:00", "18:30", { c: "drive", o: "a" }), ...drives, e("a", "19:30", "20:00", { a: 10 })])[0].leave).toBe(m("19:05"));
});
test("a drive gets him there when it ends up to an hour before the event, or its own length if that is longer, and at most 10 minutes after its start", () => {
  const there = e("there", "15:05", "15:30", { c: "drive", o: "a" }), at = (s: string, end: string) => dueOf([there, e("a", s, end, { a: 30 })])[0];
  for (const s of ["15:20", "15:30", "15:45", "16:00", "16:15", "16:30"]) expect([s, at(s, "17:00").leave, at(s, "17:00").at]).toEqual([s, m("15:05"), m("14:35")]);   // early by 0, 15, 30, 45, 60
  // Else the event moved and left it behind: later, or earlier.
  for (const [s, end] of [["16:31", "17:00"], ["19:30", "20:00"], ["15:19", "16:00"], ["15:10", "16:00"], ["14:00", "14:30"]]) expect([s, at(s, end).leave, at(s, end).at]).toEqual([s, null, m(s) - 30]);
  const long = e("long", "12:00", "14:00", { c: "drive", o: "a" });
  for (const [s, leave] of [["16:00", m("12:00")], ["16:01", null]] as const) expect([s, dueOf([long, e("a", s, "17:00", { a: 30 })])[0].leave]).toEqual([s, leave]);
});
test("something else between the drive's end and the event: that is where it went. One that only overlaps, and another drive, are not between", () => {
  const there = e("there", "15:05", "15:30", { c: "drive", o: "a" }), a = e("a", "16:00", "17:00", { a: 30 }), leave = (...more: DayEvent[]) => dueOf([there, ...more, a])[0].leave;
  expect(leave(e("b", "15:30", "16:00"))).toBeNull(); expect(leave(e("b", "15:40", "15:50"))).toBeNull();
  expect(leave(e("b", "09:00", "17:30"))).toBe(m("15:05")); expect(leave(e("b", "15:40", "16:30"))).toBe(m("15:05")); expect(leave(e("b", "15:35", "15:45", { c: "drive", o: "z" }))).toBe(m("15:05"));
});
test("of two drives the one that ends nearest the start is meant, then the later", () => {
  const d = (k: string, s: string, end: string) => e(k, s, end, { c: "drive", o: "a" }), a = e("a", "15:35", "16:00", { a: 30 });
  expect(dueOf([d("old", "15:20", "15:25"), d("new", "15:10", "15:35"), a])[0].leave).toBe(m("15:10"));
  expect(dueOf([d("new", "15:10", "15:35"), d("old", "15:20", "15:25"), a])[0].leave).toBe(m("15:10"));
  expect(dueOf([d("x", "15:00", "15:35"), d("y", "15:10", "15:35"), a])[0].leave).toBe(m("15:10"));
});
test("an event all day long has none, a school run its own, and they come in order", () => {
  expect(dueOf([{ k: "t", t: "Trip", s: "2027-01-05", e: "2027-01-06", c: "family", a: 30 }, e("late", "20:00", "21:00", { a: 5 }), e("run", "20:30", "21:00", { c: "school", o: "late", a: 45 })]).map((d) => d.key))
    .toEqual(["run", "late"]);
});
test("four weeks before, with a drive: counted from when he leaves all the same", () => {
  const [d] = dueOf([e("there", "19:05", "19:30", { c: "drive", o: "a" }), e("a", "19:30", "20:00", { a: 40320 })]);
  expect([d.start - d.leave!, d.leave! - d.at]).toEqual([25, 40320]);
});

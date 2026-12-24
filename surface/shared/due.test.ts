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
test("a drive left where the event was says nothing of when he leaves: the event moved later, earlier, or the drive's end is only near", () => {
  const there = e("there", "15:05", "15:30", { c: "drive", o: "a" }), at = (s: string, end: string) => dueOf([there, e("a", s, end, { a: 30 })])[0];
  for (const [s, end] of [["19:30", "20:00"], ["15:41", "16:00"], ["15:19", "16:00"], ["15:10", "16:00"], ["14:00", "14:30"]]) expect([s, at(s, end).leave, at(s, end).at]).toEqual([s, null, m(s) - 30]);
  for (const s of ["15:20", "15:25", "15:30", "15:35", "15:40"]) expect([s, at(s, "16:00").leave, at(s, "16:00").at]).toEqual([s, m("15:05"), m("14:35")]);
  // Moved by five minutes, the old drive still there: both end near it, and the one that starts last is meant.
  expect(dueOf([e("old", "15:05", "15:30", { c: "drive", o: "a" }), e("new", "15:10", "15:35", { c: "drive", o: "a" }), e("a", "15:35", "16:00", { a: 30 })])[0].leave).toBe(m("15:10"));
  // Moved, and its new drive there already: the old one starts later than the new and is still passed over.
  expect(dueOf([e("new", "13:30", "14:30", { c: "drive", o: "a" }), e("old", "14:00", "14:15", { c: "drive", o: "a" }), e("a", "14:30", "15:00", { a: 30 })])[0].leave).toBe(m("13:30"));
});
test("an event all day long has none, a school run its own, and they come in order", () => {
  expect(dueOf([{ k: "t", t: "Trip", s: "2027-01-05", e: "2027-01-06", c: "family", a: 30 }, e("late", "20:00", "21:00", { a: 5 }), e("run", "20:30", "21:00", { c: "school", o: "late", a: 45 })]).map((d) => d.key))
    .toEqual(["run", "late"]);
});
test("four weeks before, with a drive: counted from when he leaves all the same", () => {
  const [d] = dueOf([e("there", "19:05", "19:30", { c: "drive", o: "a" }), e("a", "19:30", "20:00", { a: 40320 })]);
  expect([d.start - d.leave!, d.leave! - d.at]).toEqual([25, 40320]);
});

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
  // Two drives before one event: the later one is the one he must leave for it.
  expect(dueOf([e("x", "18:00", "18:30", { c: "drive", o: "a" }), ...drives, e("a", "19:30", "20:00", { a: 10 })])[0].leave).toBe(m("19:05"));
});
test("an event all day long has none, a school run its own, and they come in order", () => {
  expect(dueOf([{ k: "t", t: "Trip", s: "2027-01-05", e: "2027-01-06", c: "family", a: 30 }, e("late", "20:00", "21:00", { a: 5 }), e("run", "20:30", "21:00", { c: "school", o: "late", a: 45 })]).map((d) => d.key))
    .toEqual(["run", "late"]);
});
test("four weeks before, with a drive: counted from when he leaves all the same", () => {
  const [d] = dueOf([e("there", "19:05", "19:30", { c: "drive", o: "a" }), e("a", "19:30", "20:00", { a: 40320 })]);
  expect([d.start - d.leave!, d.leave! - d.at]).toEqual([25, 40320]);
});

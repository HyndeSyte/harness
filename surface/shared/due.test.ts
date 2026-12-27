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
test("a drive that is over before the event, however long before: one more, for that drive, of use until it begins", () => {
  expect(of([drive("08:00", "09:00")], "12:00")).toEqual(["07:30 08:00 08:00", "10:30 11:00 12:00"]);                         // a flight
  expect(of([drive("08:00", "09:00")], "12:01")).toEqual(["07:30 08:00 08:00", "10:31 11:01 12:01"]);
  expect(of([drive("08:00", "09:00")], "22:00")).toEqual(["07:30 08:00 08:00", "20:30 21:00 22:00"]);
  expect(of([drive("17:00", "17:30"), e("coffee", "17:45", "18:30")], "19:00")).toEqual(["16:30 17:00 17:00", "18:00 18:30 19:00"]);
  expect(of([drive("08:00", "09:00")], "12:00", 0)[0]).toBe("08:00 08:00 08:00");
});
test("the event moved earlier: its old drive still says how long the way is, and reminds from its own start only while that is before the event", () => {
  for (const t of [DRIVE_THERE, "Zebra"]) for (const [s, went] of [["15:30", ["15:05 15:05 15:30"]], ["15:29", ["15:04 15:04 15:29", "15:05 15:05 15:05"]], ["15:06", ["14:41 14:41 15:06", "15:05 15:05 15:05"]], ["15:05", ["14:40 14:40 15:05"]], ["09:00", ["08:35 08:35 09:00"]]] as const)
    expect([t, s, of([drive("15:05", "15:30", { t }), back("16:00", "16:25")], s, 0)]).toEqual([t, s, [...went]]);
  expect(of([drive("09:30", "12:00")], "09:00")).toEqual(["06:00 06:30 09:00"]);                                             // from 12:00 to 9:00
  expect(of([drive("12:00", "19:00")], "09:00")).toEqual(["02:30 03:00 09:00"]);                                             // six hours at most
});
test("only its own drives lend their length: not another event's, not one for none, not the way back, however long; one by any other name does", () => {
  for (const more of [{ o: "z" }, { o: undefined }, { t: DRIVE_BACK }]) for (const [s, end] of [["19:00", "22:00"], ["20:00", "23:00"], ["12:00", "15:00"]])
    expect(of([drive(s, end, more), drive("18:35", "19:00")], "19:00")).toEqual(["18:05 18:35 19:00"]);
  expect(of([drive("20:00", "23:00", { t: "Zebra" }), drive("18:35", "19:00")], "19:00")).toEqual(["15:30 16:00 19:00", "18:05 18:35 18:35"]);
});
test("a drive of more than six hours counts six for the usual one, and its own start all the same", () => {
  expect(of([drive("06:00", "12:00")], "12:00")).toEqual(["05:30 06:00 12:00"]);
  expect(of([drive("05:59", "12:00")], "12:00")).toEqual(["05:29 05:59 05:59", "05:30 06:00 12:00"]);
  expect(of([drive("00:30", "20:00"), drive("19:35", "20:00")], "20:00")).toEqual(["00:00 00:30 00:30", "13:30 14:00 20:00", "19:05 19:35 19:35"]);
});
test("several drives: the longest for the usual one, and one more for each that begins at another minute, in any order", () => {
  const pieces = [drive("17:00", "17:20"), drive("17:40", "18:00")];                                                       // around something at home
  for (const list of [pieces, [...pieces].reverse()]) expect(of(list, "18:00")).toEqual(["16:30 17:00 17:00", "17:10 17:40 18:00"]);
  expect(of([drive("09:00", "09:45"), drive("17:35", "18:00")], "18:00")).toEqual(["08:30 09:00 09:00", "16:45 17:15 18:00", "17:05 17:35 17:35"]);
  expect(of([drive("09:00", "09:30"), drive("09:00", "09:30", { k: "again" })], "18:00")).toEqual(["08:30 09:00 09:00", "17:00 17:30 18:00"]);
  expect(of([{ ...drive("18:35", "19:00"), s: "2027-01-05T13:35:00-05:00", e: "2027-01-05T14:00:00-05:00" }], "19:00")).toEqual(["18:05 18:35 19:00"]);
});
test("a drive or an event with times that can't be read, that end before they begin or take whole days is passed over, and spoils none beside it", () => {
  const good = drive("18:35", "19:00"), bad = [{ s: "soon" }, { e: "" }, { s: "2027-01-05T18:20:00Z", e: "2027-01-05T18:00:00Z" }, { s: "2027-01-05", e: "2027-01-06" }].map((x, i) => ({ ...good, k: `bad${i}`, ...x }));
  for (const b of bad) { expect(of([b], "19:00")).toEqual(["18:30  19:00"]); expect(of([b, good], "19:00")).toEqual(["18:05 18:35 19:00"]); }
  expect(dueOf([{ ...e("a", "19:00", "20:00", { a: 5 }), s: "a very long word" }, e("b", "19:00", "20:00", { a: 5 })]).map((d) => d.key)).toEqual(["b"]);
});

// --- what must hold, apart from the rule ------------------------------------------------------------------------------
// A day as it goes: what his calendar has of the event and its drives from each minute on, and the site that is handed what
// dueOf says of it. A test knows only the day itself, and says for itself when he must leave.
const T = m("22:00"), iso = (x: number) => new Date(x * 60_000).toISOString().replace(".000", "");
interface Way { from: number; to: number; t?: string }
interface Has { at: number; start: number; ways: Way[] }                                                                    // from minute `at` on
function lived(day: Has[], a: number): number[] {
  let held: Held = { ...newStore("s"), state: "on" }, list: Moment[] = [];
  const went: number[] = [];
  for (let x = T - 1320; x < T + 480; x++) {
    const has = day.find((d) => d.at === x);
    if (has) list = momentsOf(dueOf([...has.ways.map(({ from, to, t = DRIVE_THERE }, i): DayEvent => ({ k: `d${i}`, t, s: iso(from), e: iso(to), c: "drive", o: "a" })), { k: "a", t: "Zebra", s: iso(has.start), e: iso(has.start + 30), c: "me", a }]), x * 60_000);
    const f = fire(list, x * 60_000, held);
    held = f.held;
    if (f.due.length) went.push(x);                                                                                         // one push, however many are due
  }
  return went;
}
const FIRST = T - 1320;
// The event at 10:00 with its drive 9:30 to 10:00, moved at `at` to `to`; its drive follows `catches` minutes later, or never.
const ten: Has = { at: FIRST, start: m("10:00"), ways: [{ from: m("09:30"), to: m("10:00") }] };
const noon: Has = { at: FIRST, start: m("12:00"), ways: [{ from: m("09:30"), to: m("12:00") }] };
const move = (at: string, to: string, catches?: number): Has[] => [ten, { ...ten, at: m(at), start: m(to) },
  ...(catches === undefined ? [] : [{ at: m(at) + catches, start: m(to), ways: [{ from: m(to) - 30, to: m(to) }] }])];
test("the cases: usual, a flight, moved later before and after it went, moved earlier, a drive that catches up or never does", () => {
  for (const [name, day, went] of [
    ["usual", [ten], ["09:00"]],
    ["a flight", [{ at: FIRST, start: m("12:00"), ways: [{ from: m("08:00"), to: m("09:00") }] }], ["07:30", "10:30"]],
    ["a drive long before", [{ at: FIRST, start: m("18:00"), ways: [{ from: m("08:00"), to: m("09:00") }] }], ["07:30", "16:30"]],
    ["moved far, before it went", move("08:30", "15:00", 5), ["14:00"]],
    ["moved far, after it went", move("09:40", "15:00", 5), ["09:00", "14:00"]],
    ["moved once it had begun", move("11:00", "15:00"), ["09:00", "14:00"]],
    ["moved two hours, the drive five minutes later", move("08:30", "12:00", 5), ["11:00"]],
    ["moved two hours, after he had to leave", move("09:40", "12:00", 5), ["09:00", "11:00"]],
    ["moved earlier", move("08:40", "09:50", 5), ["08:50"]],
    ["moved earlier than its drive", move("08:00", "09:20", 5), ["08:20"]],
    ["moved earlier than its drive, the right minute past", move("08:40", "09:20", 5), ["08:40"]],
    ["the calendar can't be written, moved far", move("08:30", "15:00"), ["09:00", "14:00"]],
    ["the calendar can't be written, moved two hours", move("08:30", "12:00"), ["09:00", "11:00"]],
    ["the calendar can't be written, moved earlier", move("08:30", "09:50"), ["08:50", "09:00"]],
    ["the calendar can't be written, moved earlier than its drive", move("08:00", "09:20"), ["08:20"]],
    ["the same, its minute past", move("08:30", "09:20"), ["08:30"]],
    ["the calendar can't be written, a long drive, from 12:00 to 9:00", [{ ...noon, at: FIRST }, { ...noon, at: m("05:00"), start: m("09:00") }], ["06:00"]],
    ["the same, once he should have left", [{ ...noon, at: FIRST }, { ...noon, at: m("07:00"), start: m("09:00") }], ["07:00"]],
  ] as [string, Has[], string[]][]) expect([name, lived(day, 30).map(hm)]).toEqual([name, went]);
});
test("any real drive, from the start to twelve hours ahead, beside one left behind of another length: his minutes before he must leave, and at most one more for each drive", () => {
  let n = 0;
  // When he must leave is chosen first; how long he drives, and how early he is, follow from it.
  for (let before = 1; before <= 900; before += 29) for (const way of [1, 25, 60, 150, 400]) for (const a of [0, 45, 180]) for (const old of [null, [30, 10], [700, 200], [200, 45], [-40, 60], [90, 480]] as const) for (const t of [DRIVE_THERE, "Zebra"]) {
    const leaves = T - before;
    if (way > before || before - way > 720) continue;
    const ways: Way[] = [{ from: leaves, to: leaves + way, t }, ...(old ? [{ from: T - old[0], to: T - old[0] + old[1] }] : []), { from: T + 60, to: T + 85, t: DRIVE_BACK }];
    const went = lived([{ at: FIRST, start: T, ways }], a);
    n++;
    if (!went.includes(leaves - a)) throw new Error(`late: ${[before, way, a, old, t, went.map(hm)]}`);
    if (went.length > 1 + (old ? 2 : 1)) throw new Error(`too many: ${[before, way, a, old, t, went.map(hm)]}`);
  }
  expect(n).toBe(4176);
});
test("any move: one at the right minute wherever the event goes, and what an old drive adds is one, before that drive", () => {
  let n = 0;
  const S = m("12:00");
  for (const way of [1, 25, 60, 150]) for (const a of [0, 10, 45, 180]) for (const at of [S - 300, S - 90, S - 5, S + 40]) for (const by of [-120, -20, 15, 90, 181, 420]) for (const catches of [0, 5, undefined]) {
    const to = S + by, old = [{ from: S - way, to: S }, { from: S + 30, to: S + 30 + way, t: DRIVE_BACK }], what = `${[way, a, at - S, by, catches]}`;
    if (at >= to) continue;                                                                                                 // it has begun already
    n++;
    const went = lived([{ at: FIRST, start: S, ways: old }, { at, start: to, ways: catches === 0 ? [{ from: to - way, to }] : old }, ...(catches ? [{ at: at + catches, start: to, ways: [{ from: to - way, to }] }] : [])], a).filter((x) => x >= at);
    const right = Math.max(at, to - way - a);
    if (!went.includes(right)) throw new Error(`lost: ${what}: ${went.map(hm)}`);
    const early = went.filter((x) => x < right);
    if (early.length > 1 || early.some((x) => x > S - way) || (catches === 0 && early.length)) throw new Error(`hours early: ${what}: ${went.map(hm)}`);
    if (went.length > 2) throw new Error(`again: ${what}: ${went.map(hm)}`);
  }
  expect(n).toBe(864);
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

import type { One } from "../src/life";
import { rowsLeft } from "../src/needs-live";
import { toBoard } from "../src/snapshot";
import { makeFixture } from "../src/dev/fixture";

const TODAY = "2027-03-10", MADE = "2027-03-10T12:00:00Z";
const made = makeFixture(new Date(MADE));
const board = toBoard({ ...made, made_at: MADE, items: [{ ...made.items[0], id: "P7", move: "you" }], waiting: [] });
const t: One = { k: "a", t: "Fix the gate", a: "home", who: "me", when: "month", row: "P7" };
const left = (things: One[] | null, taps: { k: string; at: number }[] = []) => rowsLeft(board, things, TODAY, taps).map((i) => i.id);

test("a row of his is left out only while its thing says it is his: in the count, in what can wait, or put off", () => {
  for (const more of [{}, { when: "now" }, { when: "later", back: "2027-03-15" }] as Partial<One>[]) expect([more, left([{ ...t, ...more }])]).toEqual([more, []]);
  for (const more of [{ end: "done" }, { end: "gone", back: "2027-03-15" }, { who: "cain" }, { who: "cain", when: "parked" }, { who: "wait", whom: "the city", when: "later", back: "2027-03-15" }, { who: "wait", whom: "the city" }, { told: true }, { row: "P8" }] as Partial<One>[]) expect([more, left([{ ...t, ...more }])]).toEqual([more, ["P7"]]);
  expect(left(null)).toEqual(["P7"]);
});
test("what he has just tapped is newer than a board made before it, and a board made since has the last word", () => {
  const done: One = { ...t, end: "done" }, at = Date.parse(MADE);
  expect([left([done], [{ k: "a", at: at + 1 }]), left([done], [{ k: "a", at: at - 1 }]), left([done], [{ k: "b", at: at + 1 }])]).toEqual([[], ["P7"], ["P7"]]);
});

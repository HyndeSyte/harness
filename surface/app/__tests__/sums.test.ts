import { CHOICE_FIELDS, DUTY_FIELDS, OPTION_FIELDS, THING_FIELDS, type Duty, type Thing } from "../../shared/life";
import { hidden, hiddenDuty, isBlind, moneyOf, NO_NAME } from "../src/sums";

// The marks alone, with no page: what passes of a thing, field by field. The secrets are a made-up word and a made-up number,
// so nothing here can lean on how an amount is written.
const WORD = "zebrawood";
const NUM = "73915";
const both = `${WORD} ${NUM}`;
// Made of fields read from the list, so read here as the type the code takes.
const like = <T,>(v: unknown): T => v as T;
const option = (n: number) => Object.fromEntries(OPTION_FIELDS.map((f) => [f, `${both} ${f} ${n}`]));
const CHOICE = { ...Object.fromEntries(CHOICE_FIELDS.map((f) => [f, `${both} ${f}`])), opts: [option(0), option(1)], pick: 0, safe: "2027-02-03", lacks: [both] };
const PLAIN = { k: "k", a: "farm", who: "me", when: "week", by: "2027-01-09", guess: true, back: "2027-01-08", moved: "2027-01-02", on: "2027-01-01", end: "done", ended: "2027-01-04" };
const WORDS = { t: `Name ${both}`, whom: both, about: both, next: both, mine: both, can: both, cost: NUM, time: both, ends: both, from: both, choice: CHOICE };
const thing = (over: object = {}) => like<Thing>({ ...PLAIN, ...WORDS, ...over });
const kept = (o: object) => Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [k])).sort();

test("every field there is stands in one of the two lists, so a new one has to be put in one", () => {
  expect([...Object.keys(PLAIN), ...Object.keys(WORDS), "shows"].sort()).toEqual([...THING_FIELDS].sort());
  expect(Object.keys(CHOICE).sort()).toEqual([...CHOICE_FIELDS].sort());
  expect(DUTY_FIELDS.length).toBe(5);
});
test("a thing with no mark is its part of life, its days and who has it; one marked name adds its name; one marked all is whole", () => {
  const none = hidden(thing());
  expect(none).toEqual({ ...PLAIN, t: NO_NAME.farm, cut: "shut" });
  expect(hidden(thing({ shows: "name" }), "open")).toEqual({ ...PLAIN, t: `Name ${both}`, cut: "open" });
  // Every field, a new one too, is out unless it is in the list written here.
  const made = Object.fromEntries([...THING_FIELDS, "later"].map((f) => [f, f === "a" ? "home" : both]));
  expect(kept(hidden(like<Thing>({ ...made, shows: undefined })))).toEqual([...Object.keys(PLAIN), "t", "cut"].sort());
  const whole = thing({ shows: "all" });
  expect(hidden(whole)).toBe(whole);
  expect([none, hidden(thing({ shows: "name" })), whole].map(isBlind)).toEqual([true, true, false]);
  // A mark it doesn't know is none.
  expect(hidden(thing({ shows: "most" })).t).toBe(NO_NAME.farm);
});
test("a duty with no mark is its part of life", () => {
  const d = like<Duty>(Object.fromEntries([...DUTY_FIELDS, "later"].map((f) => [f, both])));
  expect(hiddenDuty({ ...d, a: "farm", sure: true, shows: undefined })).toEqual({ a: "farm", t: NO_NAME.farm, how: "The rest is locked", sure: true, cut: "shut" });
  expect(isBlind(hiddenDuty({ ...d, a: "farm", shows: undefined }))).toBe(true);
  expect(hiddenDuty({ ...d, shows: "all" })).toEqual({ ...d, shows: "all" });
});
test("while it is shut no thing counts as one with a cost, and nothing says there is one", () => {
  const open = { end: undefined, ended: undefined, back: undefined };
  expect(moneyOf([thing(open)], "2027-01-05").costs).toHaveLength(1);
  expect(moneyOf([hidden(thing(open))], "2027-01-05")).toEqual({ choose: [], dated: [], costs: [] });
});

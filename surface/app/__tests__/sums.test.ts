import { CHOICE_FIELDS, DUTY_FIELDS, OPTION_FIELDS, THING_FIELDS, lifeProblem, type Duty, type Thing } from "../../shared/life";
import { needs, type One } from "../src/life";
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
const WORDS = { t: `Name ${both}`, whom: both, about: both, next: both, mine: both, can: both, cost: NUM, time: both, ends: both, from: both, steps: [{ t: both, s: "now", note: both }], choice: CHOICE };
const thing = (over: object = {}) => like<Thing>({ ...PLAIN, ...WORDS, ...over });
const kept = (o: object) => Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [k])).sort();

test("every field there is stands in one of the two lists, so a new one has to be put in one", () => {
  expect([...Object.keys(PLAIN), ...Object.keys(WORDS), "shows"].sort()).toEqual([...THING_FIELDS].sort());
  expect(Object.keys(CHOICE).sort()).toEqual([...CHOICE_FIELDS].sort());
  expect(DUTY_FIELDS.length).toBe(7);
});
test("a thing with no mark is its part of life, its days and who has it; one marked name adds its name; one marked all is whole", () => {
  const none = hidden(thing());
  expect(none).toEqual({ ...PLAIN, t: NO_NAME.farm, decideBy: "2027-02-03", big: true, cut: "shut" });
  expect([hidden(thing({ a: "health" })).big, hidden(thing({ steps: undefined })).big]).toEqual([undefined, undefined]); // no word of Health's, not even this
  expect(hidden(thing({ shows: "name" }), "open")).toEqual({ ...PLAIN, t: `Name ${both}`, decideBy: "2027-02-03", big: true, cut: "open" });
  // Every field, a new one too, is out unless it is in the list written here.
  const made = Object.fromEntries([...THING_FIELDS, "later"].map((f) => [f, f === "a" ? "home" : both]));
  expect(kept(hidden(like<Thing>({ ...made, shows: undefined })))).toEqual([...Object.keys(PLAIN), "t", "big", "cut"].sort());
  const whole = thing({ shows: "all" });
  expect(hidden(whole)).toBe(whole);
  expect([none, hidden(thing({ shows: "name" })), whole].map(isBlind)).toEqual([true, true, false]);
  // A mark it doesn't know is none.
  expect(hidden(thing({ shows: "most" })).t).toBe(NO_NAME.farm);
});
test("of its choice only the last safe day passes, and only when it is a day", () => {
  for (const safe of [both, NUM, `2027-02-03 ${NUM}`, "2027-13-99", "", undefined, 73915, ["2027-02-03"]]) expect(hidden(thing({ choice: { ...CHOICE, safe } })).decideBy).toBeUndefined();
  expect(hidden(thing({ choice: undefined })).decideBy).toBeUndefined();
});
test("once he said none of them fits, a short one asks nothing more of him, near as its day is", () => {
  const near = { who: "me", when: "now", by: "2027-01-05", guess: undefined, back: undefined, end: undefined, choice: { ...CHOICE, safe: "2027-01-05" } };
  const asked = (over: object) => needs({ things: [hidden(like<One>({ ...thing(near), ...over }))], today: "2027-01-05" }).length;
  expect([asked({}), asked({ told: true })]).toEqual([1, 0]);
  expect(hidden(like<One>({ ...thing(near), told: both })).told).toBeUndefined(); // never words
});
test("a job's hours and its day of the year are read only when they are ones", () => {
  const life = (over: object) => lifeProblem({ v: 1, made: "2027-01-05T12:00:00Z", tz: "UTC", things: [], more: 0, duties: [{ a: "farm", t: "Chores", how: "daily", ...over }] });
  const good = [{ hours: [{ from: "06:30", to: "08:00" }] }, { hours: [{ on: "135", from: "06:30", to: "08:00" }] }, { day: "02-29" }, { day: "11-15" }];
  expect(good.map(life)).toEqual(good.map(() => null));
  const bad = [{ hours: [] }, { hours: [{ from: "08:00", to: "06:30" }] }, { hours: [{ on: "", from: "06:30", to: "08:00" }] }, { hours: [{ on: "31", from: "06:30", to: "08:00" }] }, { hours: [{ from: "6:30", to: "08:00" }] }, { hours: [{ from: "06:30", to: "08:00", t: "x" }] }, { day: "02-30" }, { day: "2027-11-15" }];
  expect(bad.map(life)).toEqual(bad.map(() => expect.any(String)));
});
test("a duty with no mark is its part of life", () => {
  const d = like<Duty>(Object.fromEntries([...DUTY_FIELDS, "later"].map((f) => [f, both])));
  expect(hiddenDuty({ ...d, a: "farm", sure: true, shows: undefined })).toEqual({ a: "farm", t: NO_NAME.farm, how: "", sure: true, cut: "shut" });
  // Nor does it say when it is done, until the lock is open.
  for (const a of ["farm", "work", "health"] as const) expect([hiddenDuty({ ...d, a, shows: undefined }), hiddenDuty({ ...d, a, shows: undefined }, "open")].map((j) => ["hours" in j, "day" in j])).toEqual([[false, false], [true, true]]);
  expect(isBlind(hiddenDuty({ ...d, a: "farm", shows: undefined }))).toBe(true);
  expect(hiddenDuty({ ...d, shows: "all" })).toEqual({ ...d, shows: "all" });
});
test("everything of money's with a cost is on its page once, under one name", () => {
  const it = (k: string, over: object) => thing({ k, a: "money", end: undefined, ended: undefined, back: undefined, by: undefined, choice: undefined, ...over });
  const got = moneyOf([it("bare", {}), it("due", { by: "2027-01-09" }), it("pick", { choice: CHOICE }), it("both", { choice: CHOICE, by: "2027-01-09" }), it("free", { cost: undefined }), it("home", { a: "home" }), it("health", { a: "health" }), it("cain", { who: "cain" })], "2027-01-05");
  const ks = (l: { k: string }[]) => l.map((t) => t.k).sort();
  expect([ks(got.choose), ks(got.dated), ks(got.costs)]).toEqual([["both", "pick"], ["due"], ["bare", "cain", "home"]]);
});
test("while it is shut no thing counts as one with a cost, and nothing says there is one", () => {
  const open = { end: undefined, ended: undefined, back: undefined };
  expect(moneyOf([thing(open)], "2027-01-05").costs).toHaveLength(1);
  expect(moneyOf([hidden(thing(open))], "2027-01-05")).toEqual({ choose: [], dated: [], costs: [] });
});

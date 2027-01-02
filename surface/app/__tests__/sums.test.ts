import { STEP_NEXT } from "../../shared/act";
import { CHOICE_FIELDS, DUTY_FIELDS, OPTION_FIELDS, THING_FIELDS, lifeProblem, type Duty, type Thing } from "../../shared/life";
import { bindLine, dayLines, moveLine, needs, thingLine, turnLine, type One } from "../src/life";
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
const PLAIN = { k: "k", a: "farm", who: "me", when: "week", by: "2027-01-09", guess: true, back: "2027-01-08", moved: "2027-01-02", on: "2027-01-01", end: "done", ended: "2027-01-04", row: "R7", danger: true };
const WORDS = { t: `Name ${both}`, whom: both, about: both, next: both, mine: both, can: both, where: [both], cost: NUM, time: both, ends: both, from: both, steps: [{ t: both, s: "now", note: both }], choice: CHOICE };
const thing = (over: object = {}) => like<Thing>({ ...PLAIN, ...WORDS, ...over });
const kept = (o: object) => Object.entries(o).flatMap(([k, v]) => (v === undefined ? [] : [k])).sort();

test("every field there is stands in one of the two lists, so a new one has to be put in one", () => {
  expect([...Object.keys(PLAIN), ...Object.keys(WORDS), "shows", "slim"].sort()).toEqual([...THING_FIELDS].sort());
  expect(Object.keys(CHOICE).sort()).toEqual([...CHOICE_FIELDS].sort());
  expect(DUTY_FIELDS.length).toBe(7);
});
test("a thing with no mark is its part of life, its days and who has it; one marked name adds its name; one marked all is whole", () => {
  const none = hidden(thing());
  expect(none).toEqual({ ...PLAIN, t: NO_NAME.farm, cut: "shut" });
  expect(hidden(thing({ shows: "name" }), "open")).toEqual({ ...PLAIN, t: `Name ${both}`, decideBy: "2027-02-03", cut: "open" });
  // Every field, a new one too, is out unless it is in the list written here.
  const made = Object.fromEntries([...THING_FIELDS, "later"].map((f) => [f, f === "a" ? "home" : both]));
  expect(kept(hidden(like<Thing>({ ...made, shows: undefined })))).toEqual([...Object.keys(PLAIN), "t", "cut"].sort());
  const whole = thing({ shows: "all" });
  expect(hidden(whole, "open")).toBe(whole);
  // While it is shut no page is handed where he finds it, only that it has a place.
  const { where: _, ...rest } = whole;
  expect(hidden(whole)).toEqual({ ...rest, placed: true });
  expect(hidden(like<Thing>(rest))).toEqual(rest);
  expect([none, hidden(thing({ shows: "name" })), whole].map(isBlind)).toEqual([true, true, false]);
  // Money's while it is shut, and Health's wherever it is short, are theirs whatever the mark: no name, and no other word.
  for (const shows of ["name", "all"] as const) {
    for (const [a, cut] of [["money", "shut"], ["health", "shut"], ["health", "open"]] as const) expect(JSON.stringify(hidden(thing({ a, shows }), cut))).toBe(JSON.stringify(hidden(thing({ a }), cut)));
    expect([hidden(thing({ a: "money", shows }), "open").t, hidden(thing({ a: "money", shows })).t]).toEqual([`Name ${both}`, NO_NAME.money]);
  }
  // A mark it doesn't know is none.
  expect(hidden(thing({ shows: "most" })).t).toBe(NO_NAME.farm);
});
test("of its choice only the last safe day passes, and only when it is a day", () => {
  for (const safe of [both, NUM, `2027-02-03 ${NUM}`, "2027-13-99", "", undefined, 73915, ["2027-02-03"]]) for (const cut of ["shut", "open"] as const) expect(hidden(thing({ choice: { ...CHOICE, safe } }), cut)).toMatchObject({ by: PLAIN.by, guess: true });
  expect(hidden(thing({ choice: undefined }), "open").decideBy).toBeUndefined();
});
test("locked, its one day is the one that binds, and nothing tells a choice, its steps or a told one from any other", () => {
  const today = "2027-01-05";
  const plain = { back: undefined, end: undefined, ended: undefined, danger: undefined, guess: undefined, choice: undefined, steps: undefined, when: "month" };
  const page = (over: object) => {
    const t = hidden(like<One>({ ...thing(plain), ...over }));
    return [t, dayLines(t, today), bindLine(t, today), thingLine(t, today), moveLine(t, today), turnLine(t, today)];
  };
  const safe = (day: string) => ({ choice: { ...CHOICE, safe: day } });
  for (const [day, words] of [["2027-01-08", "By Friday"], [today, "By today"], ["2027-01-01", "Was due Friday"]]) {
    expect(page({ by: day })[1]).toEqual([words]);
    for (const over of [{ by: undefined, ...safe(day) }, { by: "2027-02-20", ...safe(day) }, { by: "2027-01-20", guess: true, ...safe(day) }, { by: day, ...safe("2027-02-20") }, { by: day, steps: WORDS.steps }]) expect(page(over)).toEqual(page({ by: day }));
  }
  expect([page({ by: "2027-01-08", guess: true })[2], page({ by: "2027-01-01", guess: true })[2]]).toEqual(["Around Friday", "Was guessed for Friday"]);
  const cains = page({ who: "cain", mine: undefined, by: "2027-01-08" });
  expect(cains.slice(2)).toEqual(["By Friday", "By Friday", "Cain has it", "Cain has it"]);
  for (const over of [{ who: "me", told: true, ...safe("2027-01-06") }, { who: "cain", mine: undefined, next: STEP_NEXT }]) expect(page({ by: "2027-01-08", ...over })).toEqual(cains);
});
test("that a next step isn't written yet is said where the lock is open alone, and shut nothing tells it: not of the home, money or Health", () => {
  const made = { who: "cain", mine: undefined, choice: undefined, told: undefined, steps: undefined, end: undefined, back: undefined, when: "week" };
  for (const a of ["home", "money", "health"] as const) for (const next of [STEP_NEXT, `Cain works out what comes after: ${both}`]) {
    const t = (over: object) => hidden(like<One>({ ...thing(made), a, ...over }), "shut", "2027-01-05");
    expect(JSON.stringify(t({ next }))).toBe(JSON.stringify(t({ next: both })));
    const open = hidden(like<One>({ ...thing(made), a, next }), "open", "2027-01-05");
    expect([moveLine(open, "2027-01-05"), turnLine(open, "2027-01-05"), "next" in open]).toEqual(["Waiting on Cain", "Waiting on Cain", false]);
  }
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
  expect(isBlind(hiddenDuty({ ...d, a: "farm", shows: undefined }))).toBe(true);
  expect(hiddenDuty({ ...d, a: "farm", shows: "all" })).toEqual({ ...d, a: "farm", shows: "all" });
  for (const a of ["money", "health"] as const) expect(hiddenDuty({ ...d, a, shows: "all" })).toMatchObject({ t: NO_NAME[a], how: "" });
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

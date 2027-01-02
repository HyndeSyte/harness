// What a list says of days gone by, of a danger, and of what Cain may take. Made-up things only.
import { offered } from "../src/act-say";
import { safeLine, whoseLine } from "../src/decide";
import { bindLine, firstFew, firstNeeds, needs, type One, stepNote, thingLine } from "../src/life";
import { hidden, isShut, risks } from "../src/sums";

const today = "2027-01-06"; // a Wednesday
const of = (o: Partial<One>): One => ({ k: "a", t: "Fix the gate", a: "home", who: "me", when: "week", ...o });
const choice = { q: "Which gate?", opts: [{ t: "Wood" }, { t: "Steel" }], safe: "2027-01-04" };

test("Take it, Cain is offered only where Cain can do the whole of it", () => {
  const takes = (o: Partial<One>) => offered(of(o), today).first.includes("take");
  expect([takes({ can: "Ring two makers" }), takes({ can: "Ring them", who: "wait", whom: "The maker" })]).toEqual([true, true]);
  for (const no of [{}, { can: "Ring", mine: "Sign it" }, { can: "Ring", choice }, { can: "Ring", choice, who: "wait", whom: "The maker" }, { who: "wait", whom: "The maker" }, { can: "Ring", who: "cain" }] as Partial<One>[]) expect([no, takes(no)]).toEqual([no, false]);
});

test("a day that has passed says so: his step, his answer, and what Cain was to ask", () => {
  expect(stepNote({ t: "Measure", s: "now", on: "2027-01-04" }, false, today)).toBe("Was due Monday");
  expect(stepNote({ t: "Measure", s: "later", on: "2027-01-04", note: "Two are near" }, false, today)).toBe("Later. Was due Monday. Two are near");
  expect(stepNote({ t: "Measure", s: "done", on: "2027-01-04" }, false, today)).toBe("Done Monday");
  expect(stepNote({ t: "Measure", s: "now", on: today }, false, today)).toBe("Today");
  expect(bindLine(of({ choice }), today)).toBe("Your answer was due Monday");
  expect(bindLine(of({ who: "cain", choice }), today)).toBe("Cain was to ask you by Monday");
  for (const who of ["me", "cain"] as const) expect(bindLine(hidden(of({ who, choice })), today)).toBe("Was due Monday");
});

test("a danger is said first, shut and open, and its words name nothing", () => {
  const gate = of({ when: "later", danger: true, next: "Hang the SECRET" });
  const soon = of({ k: "b", t: "Pay the vet", by: today });
  for (const t of [gate, hidden(gate)]) {
    const [first] = needs({ things: [soon, t], today });
    expect([first.ref, first.line?.startsWith("Someone could get hurt"), JSON.stringify(first).includes("SECRET") && !!t.cut]).toEqual(["a", true, false]);
    expect(thingLine(t, today)).toMatch(/^Someone could get hurt/);
  }
  // Beside another of the same private part, whichever comes first.
  const [x, y] = [of({ k: "x", a: "health", by: today }), of({ k: "y", a: "health", danger: true })];
  for (const things of [[x, y], [y, x]]) expect(needs({ things, today })).toMatchObject([{ title: "Something private needs a look", line: "Someone could get hurt" }]);
});

test("one whose row is a question of Cain's says the danger there, and not again with the rest of its part", () => {
  const [a, b] = [of({ k: "x", t: "Call them", a: "money", row: "P7", by: today, danger: true }), of({ k: "y", t: "Pay it", a: "money", by: today })];
  for (const things of [[a, b], [hidden(a), hidden(b)]]) {
    const asked = needs({ things, asks: [{ id: "1", title: "Which one?", rows: ["P7"] }], today });
    expect(asked).toMatchObject([{ id: "ask-1", line: "Someone could get hurt", late: true }, { title: "Money needs a look", line: null }]);
    expect(risks(things, asked, today)).toEqual([]);
    const both = needs({ things, today });
    expect([both[0].line, risks(things, both, today)]).toEqual(["Someone could get hurt", []]);
  }
});

test("one that isn't his move is said under it with who has it, and never twice or counted", () => {
  const his = of({ danger: true }), cains = of({ k: "c", who: "cain", danger: true }), pill = of({ k: "h", t: "SECRET", a: "health", who: "wait", whom: "The doctor", danger: true });
  const things = [his, cains, pill, of({ k: "d", danger: true, end: "done", ended: today })];
  const asked = needs({ things, today });
  expect(asked.map((n) => n.ref)).toEqual(["a"]);
  expect(risks(things, asked, today)).toEqual([{ t: cains, title: "Fix the gate", line: "Cain has it", shut: false }, { title: "Something private", line: null, shut: false }]);
});

test("health's dangers are one row, or the row of his that is there: never who has one, when it is back, or how many", () => {
  const pill = of({ k: "h", t: "SECRET", a: "health", who: "wait", whom: "The doctor", danger: true }), other = of({ k: "i", a: "health", who: "cain", danger: true, back: "2027-03-01" });
  const one = [{ title: "Something private", line: null, shut: true }];
  for (const things of [[pill], [other], [pill, other], [other, pill]]) expect(risks(things.map((t) => hidden(t)), [], today)).toEqual(one);
  // Beside one of his that is near, that row says it, and comes first.
  const near = of({ k: "n", a: "health", by: today });
  for (const list of [[near, pill, other], [pill, near], [other, near]]) {
    const things = [of({ k: "z", by: today }), ...list].map((t) => hidden(t));
    const asked = needs({ things, today });
    expect(asked).toMatchObject([{ id: "private-health", line: "Someone could get hurt" }, { ref: "z" }]);
    expect(risks(things, asked, today)).toEqual([]);
  }
});

test("a danger is never behind a count: every one of his is among the first few", () => {
  const his = ["p", "q", "r", "s", "t"].map((k) => of({ k, danger: true })), list = needs({ things: [of({ k: "z", by: today }), ...his], today });
  expect(firstNeeds(list).map((n) => n.ref)).toEqual(["p", "q", "r", "s", "t"]);
  expect(firstNeeds(list.slice(4)).length).toBe(2);
  expect(firstFew([1, 2, 3, 4, 5], 2, (n) => n === 4)).toEqual([1, 2, 4]);
});

test("a last day to answer that has gone is said as his only where the move is his", () => {
  const choice = { q: "Which?", opts: [{ t: "One" }, { t: "Two" }], safe: "2027-01-01" };
  const said = (over: Partial<One>) => bindLine(of({ choice, ...over }), "2027-01-05");
  expect([said({}), said({ who: "cain" }), said({ who: "wait", whom: "the shop" }), said({ who: "wait" })]).toEqual(["Your answer was due Friday", "Cain was to ask you by Friday", "An answer from the shop was due Friday", "Someone else's answer was due Friday"]);
});
test("a choice's page says whose the day to choose by is, before it and after, and nothing of it once he answered", () => {
  const said = (day: string, over: Partial<One>) => { const t = of({ choice: { ...choice, safe: day }, ...over }); return [whoseLine(t), safeLine(t, today), bindLine(t, today)]; };
  const sam = { who: "wait", whom: "Sam" } as const, cains = "The choice is yours. Cain is getting it ready.", sams = "The choice is yours. It waits on Sam first.";
  const [to, was] = ["2027-01-08", "2027-01-04"];
  expect([said(to, {}), said(was, {})]).toEqual([[null, "Decide by Friday", "Decide by Friday"], [null, "Your answer was due Monday", "Your answer was due Monday"]]);
  expect([said(to, { who: "cain" }), said(was, { who: "cain" })]).toEqual([[cains, "Cain is to ask you by Friday", "Cain is to ask you by Friday"], [cains, "Cain was to ask you by Monday", "Cain was to ask you by Monday"]]);
  expect([said(to, sam), said(was, sam)]).toEqual([[sams, "Decide by Friday", "Decide by Friday"], [sams, "An answer from Sam was due Monday", "An answer from Sam was due Monday"]]);
  for (const day of [to, was]) for (const who of [{}, { who: "cain" } as const, sam]) expect(said(day, { ...who, told: true })).toEqual([null, null, null]);
});
test("a danger is read out beside the question of a choice too", () => {
  expect(needs({ things: [of({ choice, danger: true })], today })[0].aloud).toBe("Which gate?, Someone could get hurt");
});

test("a row the lock cuts is locked, and whether more is held of it than its name is not told", () => {
  const [bare, more] = [{}, { about: "More" }].map((o) => hidden(of({ shows: "name", ...o })));
  expect([isShut(bare), bare]).toEqual([true, more]);
  expect(isShut(hidden(of({})))).toBe(true);
  expect(isShut(hidden(of({}), "open"))).toBe(false);
});

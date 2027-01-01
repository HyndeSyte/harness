// What a list says of days gone by, of a danger, and of what Cain may take. Made-up things only.
import { offered } from "../src/act-say";
import { bindLine, needs, type One, stepNote, thingLine } from "../src/life";
import { hidden, isShut, risks } from "../src/sums";

const today = "2027-01-06"; // a Wednesday
const of = (o: Partial<One>): One => ({ k: "a", t: "Fix the gate", a: "home", who: "me", when: "week", ...o });
const choice = { q: "Which gate?", opts: [{ t: "Wood" }, { t: "Steel" }], safe: "2027-01-04" };

test("Take it, Cain is offered only where Cain can do the whole of it", () => {
  const takes = (o: Partial<One>) => offered(of(o), today).first.includes("take");
  expect([takes({ can: "Ring two makers" }), takes({ can: "Ring them", who: "wait", whom: "The maker" })]).toEqual([true, true]);
  for (const no of [{}, { can: "Ring", mine: "Sign it" }, { who: "wait", whom: "The maker" }, { can: "Ring", who: "cain" }] as Partial<One>[]) expect([no, takes(no)]).toEqual([no, false]);
});

test("a day that has passed says so: his step, his answer, and what Cain was to ask", () => {
  expect(stepNote({ t: "Measure", s: "now", on: "2027-01-04" }, today)).toBe("Was due Monday");
  expect(stepNote({ t: "Measure", s: "later", on: "2027-01-04", note: "Two are near" }, today)).toBe("Was due Monday. Two are near");
  expect(stepNote({ t: "Measure", s: "done", on: "2027-01-04" }, today)).toBe("Monday");
  expect(stepNote({ t: "Measure", s: "now", on: today }, today)).toBe("Today");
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
  expect(risks(things, asked, today)).toEqual([{ k: "c", title: "Fix the gate", line: "Cain has it" }, { k: "h", title: "Something private", line: "Waiting on someone else" }]);
  expect(risks([hidden(pill)], [], today)).toEqual([{ k: "h", title: "Something private", line: "Waiting on someone else" }]);
});

test("only what has something behind it counts as locked", () => {
  expect(isShut(hidden(of({ shows: "name" })))).toBe(false);
  expect(isShut(hidden(of({ shows: "name", about: "More" })))).toBe(true);
  expect(isShut(hidden(of({})))).toBe(true);
  expect(isShut(hidden(of({}), "open"))).toBe(false);
});

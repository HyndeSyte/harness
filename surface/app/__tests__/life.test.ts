import { afterStep, STEP_NEXT } from "../../shared/act";
import type { Life, Thing } from "../../shared/life";
import type { MailOwed, Matter } from "../../shared/mail";
import { makeLife } from "../src/dev/fixture";
import { backLine, bindDay, bindLine, byTime, dayLines, dueLine, goodFor, isAside, lanes, laneSpoken, loadSub, moreLine, moveLine, nearLine, needLine, needs, needTitle, onDay, restful, holder, pressing, thingLine, timeOf, type One, type Waiting } from "../src/life";
import { asideOf } from "../src/part";
import { moneyOf } from "../src/sums";

const TODAY = "2027-03-10"; // a Wednesday
const thing = (k: string, over: Partial<Thing> = {}): Thing => ({ k, t: `Thing ${k}`, a: "farm", who: "me", when: "none", ...over });
const names = (l: { k: string }[]) => l.map((t) => t.k);

test("nothing stays set aside past its real last day, and every line says the same", () => {
  const see = (o: Partial<Thing>, day = TODAY) => {
    const t = thing("a", o);
    const lane = lanes([t], [], day).find((l) => l.a === "farm")!;
    return [isAside(t, day), lane.his.length, lane.aside.length, backLine(t, day), moveLine(t, day), timeOf(t, day)];
  };
  const here = [false, 1, 0, null, "Yours", "now"];
  expect(see({ when: "parked", by: TODAY })).toEqual(here);
  expect(see({ when: "parked", by: "2027-03-01" })).toEqual(here);
  expect(see({ back: "2027-04-01", by: TODAY })).toEqual(here);
  // A guess brings nothing back, nor does a last day still to come.
  expect(see({ when: "parked", by: TODAY, guess: true })).toEqual([true, 0, 1, "No date yet", "No date yet", "none"]);
  expect(see({ back: "2027-04-01", by: "2027-03-11" }).slice(0, 5)).toEqual([true, 0, 1, "Back April 1", "Back April 1"]);
  // The day before it comes back, on it and after, it is in one place.
  for (const [day, his] of [["2027-03-14", 0], ["2027-03-15", 1], ["2027-03-16", 1]] as const) expect(see({ back: "2027-03-15" }, day).slice(1, 3)).toEqual([his, 1 - his]);
});

test("none of these is Cain's move now, and says so in the row and on its page", () => {
  const t: One = { ...thing("a", { when: "now", mine: "Pick one" }), told: true };
  expect([moveLine(t, TODAY), thingLine(t, TODAY)]).toEqual(["You said none of these. Cain has been told.", "You said none of these"]);
  expect(needs({ things: [t], today: TODAY })).toEqual([]);
});

test("a day is said as what it is: due, gone by, a guess, or none", () => {
  const due = (o: Partial<Thing>) => dueLine(thing("a", o), TODAY);
  expect([due({}), due({ by: TODAY }), due({ by: "2027-03-12" }), due({ by: "2027-04-30" }), due({ by: "2027-02-12" })]).toEqual([null, "Due today", "Due Friday", "Due April 30", "Was due February 12. Still open."]);
  expect([due({ by: "2027-04-30", guess: true }), due({ by: "2027-02-12", guess: true })]).toEqual(["Around April 30, a guess", "Was guessed for February 12. Still open."]);
  expect(onDay("2028-03-01", TODAY)).toBe("March 1, 2028");
  expect([backLine(thing("a", { when: "parked" }), TODAY), backLine(thing("a", { back: "2027-04-01" }), TODAY)]).toEqual(["No date yet", "Back April 1"]);
});

test("whose move it is, never a made-up one", () => {
  const move = (o: Partial<Thing>) => moveLine(thing("a", o), TODAY);
  // Right after his tap Cain hasn't read it, so nothing says that he is at it.
  expect([STEP_NEXT, afterStep("Ring them"), "Ring them back"].map((next) => move({ who: "cain", next }))).toEqual(["Waiting on Cain", "Waiting on Cain", "Cain has it"]);
  expect([move({}), move({ next: "Ring them" }), move({ mine: "Pick a day", next: "Ring them" }), move({ who: "cain" }), move({ who: "wait" }), move({ who: "wait", whom: "the shop" }), move({ end: "done", ended: "2027-03-09" })]).toEqual(["Yours", "Ring them", "Pick a day", "Cain has it", "Waiting on someone else", "Waiting on the shop", "Done yesterday"]);
});

test("a last day come near wins over the word written beside it", () => {
  expect([timeOf(thing("a", { when: "later", by: "2027-03-14" }), TODAY), timeOf(thing("a", { when: "month", by: "2027-03-01" }), TODAY), timeOf(thing("a", { when: "now", by: "2027-05-01" }), TODAY)]).toEqual(["week", "now", "now"]);
  const g = byTime([thing("z", { when: "week" }), thing("y", { when: "week", by: "2027-03-12" }), thing("x"), thing("w", { when: "now" })], TODAY);
  expect(g.map((x) => [x.name, names(x.things)])).toEqual([["Now", ["w"]], ["This week", ["y", "z"]], ["No day yet", ["x"]]]);
});

describe("Load", () => {
  const four = ["a", "b", "c", "d"].map((k) => thing(k));
  test("a part is crowded by four of his, never by Cain's, by what waits, or by what is put away or ended", () => {
    const farm = (t: Thing[]) => lanes(t, [], TODAY).find((l) => l.a === "farm")!;
    expect(farm(four).crowded).toBe(true);
    for (const o of [{ who: "cain" }, { who: "wait" }, { when: "parked" }, { back: "2027-04-01" }, { end: "done", ended: TODAY }] as Partial<Thing>[]) expect(farm([...four.slice(1), thing("a", o)]).crowded).toBe(false);
  });
  test("every thing is in one place of one row, and every part of his life has its row", () => {
    const life = makeLife(new Date("2027-03-10T15:00:00Z"));
    const rows = lanes(life.things, life.duties, TODAY);
    expect(rows.length).toBe(8);
    expect(rows.flatMap((l) => [...l.his, ...l.waits, ...l.cain, ...l.aside, ...l.ended]).map((t) => t.k).sort()).toEqual(life.things.map((t) => t.k).sort());
  });
  test("under the number: how much of his can wait, the crowd, what Cain has and what stayed home, and no score", () => {
    const sub = (t: Thing[], more = 0) => loadSub(lanes(t, [], TODAY), TODAY, more);
    expect(sub([...four, thing("e", { who: "cain" })])).toBe("Four more can wait, not counting health. Farm is the crowded one. Cain is moving one of your things.");
    expect(sub([...four, ...["f", "g", "h", "i", "j"].map((k) => thing(k, { a: "home" }))])).toContain("Home and Farm are crowded.");
    expect(sub([thing("a", { when: "now" }), thing("e", { who: "cain" })])).toBe("Cain is moving one of your things.");
    expect(sub([], 3)).toBe("Three more stayed home.");
    // One that a question of Cain's stands for is in the number by that question, so it isn't counted here as well.
    expect([[], ["a"], ["c"]].map((joined) => loadSub(lanes([thing("a", { row: "R7" }), thing("b", { row: "R7" })], [], TODAY), TODAY, 0, joined).split(",")[0])).toEqual(["Two more can wait", "One more can wait", "Two more can wait"]);
    // Every one of his is in the number or among those that can wait, and never in both.
    const his = [thing("n", { when: "now" }), thing("w", { by: TODAY }), thing("l"), thing("t", { when: "now", told: true } as Partial<Thing>)];
    expect([his.filter((t) => pressing(t, TODAY)).map((t) => t.k), sub(his)]).toEqual([["n", "w"], "One more can wait, not counting health. Cain is moving one of your things."]);
  });
  test("the day beside a row is a real one, never a guess, and one still ahead before one gone by", () => {
    const near = (...t: Thing[]) => nearLine(lanes(t, [], TODAY).find((l) => l.a === "farm")!, TODAY);
    expect([near(thing("a", { by: "2027-03-12", guess: true })), near(thing("a", { by: "2027-03-01" }), thing("b", { by: "2027-03-12" })), near(thing("a", { by: "2027-03-01" }))]).toEqual([null, "Due Friday", "Was due March 1"]);
  });
  test("a thing whose safe day has passed counts by its own last day while that is ahead, in its row, read out and on Today", () => {
    const choice = { q: "Which one?", opts: [{ t: "One" }, { t: "Two" }], safe: "2027-03-08" };
    const a = thing("a", { t: "Gate", by: "2027-03-11", choice });
    const b = thing("b", { t: "Fence", by: "2027-03-31" });
    const said = (...t: Thing[]) => {
      const l = lanes(t, [], TODAY).find((x) => x.a === "farm")!;
      return [l.near!.k, nearLine(l, TODAY), laneSpoken(l, TODAY).split(". ")[2]];
    };
    for (const list of [[a, b], [b, a]]) expect(said(...list)).toEqual(["a", "Due tomorrow", "Gate, due tomorrow"]);
    // An older safe day puts nothing first: the soonest day still to come does.
    expect(said({ ...a, by: "2027-03-31" }, { ...b, by: "2027-03-11" })).toEqual(["b", "Due tomorrow", "Fence, due tomorrow"]);
    // Its own last day gone by, and the safe day still ahead: that one orders it, and is the one said.
    expect(said({ ...a, by: "2027-03-01", choice: { ...choice, safe: "2027-03-12" } }, b)).toEqual(["a", "Decide by Friday", "Gate, decide by Friday"]);
    expect(needs({ things: [{ ...a, by: "2027-03-01", choice: { ...choice, safe: "2027-03-12" } }], today: TODAY })[0]).toMatchObject({ due: "2027-03-12", line: "Decide by Friday. Was due March 1. Still open.", late: true });
    // A safe day still ahead is the one named, and with none ahead the latest gone one is.
    expect(said({ ...a, choice: { ...choice, safe: TODAY } }, b)).toEqual(["a", "Decide by today", "Gate, decide by today"]);
    expect(said({ ...a, by: "2027-03-09" }, { ...b, by: "2027-03-01" })).toEqual(["a", "Was due yesterday", "Gate, was due yesterday"]);
    expect(said({ ...a, by: "2027-03-11", guess: true }, b)).toEqual(["b", "Due March 31", "Fence, due March 31"]);
    // Today: by the same day, ahead of one due later in the week, and still not a day to rest on.
    const soon = thing("c", { t: "Hay", by: "2027-03-13" });
    const list = needs({ things: [soon, a], today: TODAY });
    expect(list.map((n) => [n.ref, n.due])).toEqual([["a", "2027-03-11"], ["c", "2027-03-13"]]);
    expect([moreLine(list, TODAY), restful(list, TODAY)]).toEqual(["Two more, earliest by tomorrow", false]);
    // One with weeks left after its safe day is still among what is just past, before a question.
    const far = needs({ things: [{ ...a, by: "2027-03-31" }], asks: [{ id: "q", title: "Q" }], today: TODAY });
    expect([far.map((n) => n.from), restful(far, TODAY)]).toEqual([["thing", "ask"], false]);
  });
  test("the day beside a row is his, never Cain's, and health's is never in what its row says", () => {
    const [, , farm, , , health] = lanes([thing("a", { who: "cain", by: "2027-03-12" }), thing("b", { a: "health", t: "Blood test", by: "2027-03-12" })], [{ a: "health", t: "Refill", how: "monthly" }], TODAY);
    expect(farm.near).toBeNull();
    expect(laneSpoken(health, TODAY)).toBe("Health and fitness. One yours. One regular job");
  });
  test("whose move it is, settled once: a row Cain has says his step, and one whose next step is his isn't Cain's", () => {
    const cain = thing("c", { who: "cain", next: "Ring the mill", mine: "Sign for it" });
    expect([holder(cain), thingLine(cain, TODAY)]).toEqual(["cain", "Ring the mill"]);
    const his = [thing("m", { who: "cain", mine: "Sign for it" }), thing("s", { who: "cain", next: "Sign for it.", mine: "Sign for it" }), thing("o", { who: "cain", next: "Sign", steps: [{ t: "Ask", s: "done" }, { t: "Sign", s: "now", who: "me" }, { t: "File", s: "later" }] })];
    expect(his.map(holder)).toEqual(["me", "me", "me"]);
    const farm = lanes([cain, ...his], [], TODAY).find((l) => l.a === "farm")!;
    expect([farm.cain, farm.his].map((l) => l.map((t) => t.k).sort())).toEqual([["c"], ["m", "o", "s"]]);
    expect(needs({ things: his.map((t) => ({ ...t, when: "now" })), today: TODAY })).toHaveLength(3);
  });
  describe("a question of Cain's and the one thing of his it is about are one entry, which says the thing's day", () => {
    const at = (things: Thing[], asks: Waiting[] = [{ id: "1", title: "Which one?", rows: ["R7"] }]) => needs({ things, asks, today: TODAY });
    const said = (l: ReturnType<typeof at>) => l.map((n) => [n.id, n.line, n.due, !!n.late]);
    const [late, soon, far] = [thing("a", { row: "R7", by: "2027-03-08" }), thing("a", { row: "R7", by: "2027-03-12" }), thing("a", { row: "R7", when: "month", by: "2027-04-20" })];
    test("once, in its own words, with the day of it, and restful knows", () => {
      const list = at([late, thing("b", { when: "now" })]);
      expect(said(list)).toEqual([["ask-1", "Was due Monday. Still open.", "2027-03-08", true], ["thing-b", "No day yet", null, false]]);
      expect([list[0].title, list[0].with, list[0].aloud, restful(list, TODAY)]).toEqual(["Which one?", ["a"], "A question from Cain, Was due Monday. Still open.", false]);
    });
    test("its place is the sooner of the two: a near day brings it up, a far one never puts it down", () => {
      const other = thing("b", { by: "2027-03-15" });
      expect(at([other, soon]).map((n) => n.id)).toEqual(["ask-1", "thing-b"]);
      expect(said(at([other, far]))[1]).toEqual(["ask-1", "Due April 20", "2027-04-20", false]);
    });
    test("with two open ones on the row each is itself, and so is the question, whoever has the other; one that is over is none of them", () => {
      expect(said(at([late, thing("b", { row: "R7", when: "now" })]))).toEqual([["thing-a", "Was due Monday. Still open.", "2027-03-08", true], ["ask-1", null, null, false], ["thing-b", "No day yet", null, false]]);
      expect(at([late, thing("b", { row: "R7", who: "cain" })]).map((n) => n.id)).toEqual(["thing-a", "ask-1"]);
      expect(at([late, thing("c", { row: "R7", end: "done" })]).map((n) => n.id)).toEqual(["ask-1"]);
      expect(at([thing("a", { row: "R7", who: "cain", by: "2027-03-08" })])).toMatchObject([{ id: "ask-1", line: null, due: null }]);
    });
    test("someone who could get hurt is said on it, comes first, and is nobody's second row", () => {
      const list = at([thing("b", { by: TODAY }), thing("a", { row: "R7", danger: true, by: "2027-04-20" })]);
      expect(list.map((n) => [n.id, n.line, n.hurts])).toEqual([["ask-1", "Someone could get hurt. Due April 20", ["a"]], ["thing-b", "Due today", undefined]]);
      expect(list[0].aloud).toBe("A question from Cain, Someone could get hurt. Due April 20");
    });
    test("two questions about one thing: nobody can say whose it is, so it is itself, whichever was asked first", () => {
      for (const ids of [["1", "2"], ["2", "1"]]) expect(said(at([late], ids.map((id) => ({ id, title: id, rows: ["R7"] }))))).toEqual([["thing-a", "Was due Monday. Still open.", "2027-03-08", true], ...ids.map((id) => [`ask-${id}`, null, null, false])]);
    });
    test("several things under one line: its day is the soonest that binds, in any order, and one he set aside is none of them", () => {
      const days = [undefined, "2027-03-08", TODAY, "2027-03-12", "2027-04-20"], rows = ["R7", "R8", "R9"];
      const line = (things: Thing[]) => at(things, [{ id: "locked", title: "Three", bare: true, many: 3, rows }])[0];
      for (const a of days) for (const b of days) for (const c of days) {
        const n = line([a, b, c].map((by, i) => thing("abc"[i], { row: rows[i], by, danger: i === 2 || undefined })));
        expect([a, b, c, n.due, !!n.late]).toEqual([a, b, c, [a, b, c].filter(Boolean).sort()[0] ?? null, [a, b, c].some((d) => d && d <= TODAY)]);
      }
      expect(line([soon, thing("b", { row: "R8", when: "later", back: "2027-04-01" })]).with).toEqual(["a"]);
    });
    test("that someone could get hurt is heard on a private row, and nothing else of it is", () => {
      const aloud = (danger?: true) => at([thing("h", { a: "health", when: "now", by: TODAY, danger })], []).map((n) => n.aloud ?? "");
      expect(aloud(true)).toEqual([expect.stringMatching(/, Someone could get hurt$/)]);
      expect(aloud()[0]).not.toMatch(/hurt|due|Blood|Thing/i);
    });
    test("one line for several questions says the nearest day, and of money and health none", () => {
      const line = (...things: Thing[]) => at(things, [{ id: "locked", title: "Three", bare: true, many: 3, rows: ["R7", "R8", "R9"] }]).map((n) => [n.line, n.due, !!n.late, n.aloud, n.with]);
      expect(line(soon, thing("b", { row: "R8", by: "2027-04-20" }))).toEqual([["One is due by Friday", "2027-03-12", false, "Three. One is due by Friday", ["a", "b"]]]);
      for (const a of ["money", "health"] as const) expect(line(thing("a", { a, row: "R7", by: "2027-03-08" }))).toEqual([[null, null, true, "Three", ["a"]]]);
    });
  });
  test("a row said in one go", () => {
    const [, work, farm] = lanes([thing("a", { by: "2027-03-12", t: "Fence" }), thing("b", { who: "cain" })], [{ a: "farm", t: "Chores", how: "twice a day" }], TODAY);
    expect(laneSpoken(farm, TODAY)).toBe("Farm. One yours, Cain is moving one. Fence, due Friday. One regular job");
    const money = lanes([thing("m", { a: "money", t: "Sample bill", by: "2027-03-12" })], [], TODAY).find((l) => l.a === "money")!;
    expect([nearLine(money, TODAY), laneSpoken(money, TODAY)]).toEqual(["Due Friday", "Money. One yours"]);
    expect(laneSpoken(work, TODAY)).toBe("Work. Nothing open. Busy hours only");
  });
});

describe("what needs him today", () => {
  test("a row is never a bare name, shut or open: his step, his day, or that it is held back", () => {
    const line = (o: Partial<Thing>, cut?: "shut" | "open") => needLine({ ...thing("a", { a: "home", ...o }), ...(cut && { cut }) } as One, TODAY);
    expect([line({ next: "Call the mill" }), line({ by: "2027-03-12" }), line({}, "open"), line({}, "shut"), line({ by: "2027-03-12" }, "shut"), line({})]).toEqual(["Call the mill", "Due Friday", "Tap for the details", "Details locked", "By Friday", "No day yet"]);
  });
  const matter = (k: string, o: Partial<Matter> = {}): Matter => ({ k, what: `Answer ${k}`, who: "Robin", w: "person", n: "keeps_waiting", since: "2027-03-08", ...o });
  const mail = (...items: Matter[]): MailOwed => ({ v: 1, made: "2027-03-10T14:00:00Z", tz: "UTC", read: "2027-03-10T14:00:00Z", stop: null, items, more: 0 });
  const ids = (o: Omit<Parameters<typeof needs>[0], "today">) => needs({ ...o, today: TODAY }).map((n) => n.id);

  test("the order: the nearest last day, what is just past, Cain's questions, mail that lapses, then the rest", () => {
    expect(
      ids({
        things: [thing("now", { when: "now" }), thing("past", { by: "2027-03-01" }), thing("fri", { by: "2027-03-12" }), thing("wk", { when: "week" }), thing("far", { by: "2027-05-01", when: "month" })],
        asks: [{ id: "q", title: "Book it?" }],
        mail: mail(matter("slow"), matter("lapse", { n: "lapses" }), matter("thu", { by: "2027-03-11" }), matter("back", { f: true }), matter("maybe", { u: true })),
      }),
    ).toEqual(["mail-thu", "thing-fri", "thing-past", "ask-q", "mail-lapse", "thing-now", "mail-slow", "thing-wk", "mail-back"]);
  });
  test("what is past both its days goes by the latest of them", () => {
    const choice = { q: "Which hay?", opts: [{ t: "One" }, { t: "Two" }], safe: "2027-03-01" };
    const both = thing("both", { by: "2027-03-09", choice });
    expect(ids({ things: [thing("week", { by: "2027-03-05" }), both] })).toEqual(["thing-both", "thing-week"]);
    // With its last day still to come, only the safe day is past.
    expect(ids({ things: [thing("week", { by: "2027-03-05" }), { ...both, by: "2027-05-01" }] })).toEqual(["thing-week", "thing-both"]);
  });
  test("only his, only what is open, and nothing he has answered here", () => {
    const n = { when: "now" } as const;
    expect(ids({ things: [thing("a", { ...n, who: "cain" }), thing("b", { ...n, who: "wait" }), thing("c", { ...n, end: "done", ended: TODAY }), thing("d", { ...n, back: "2027-03-20" }), { ...thing("e", n), told: true }, thing("f", n)] })).toEqual(["thing-f"]);
  });
  test("a question asks itself, and its last safe day is the day it goes by", () => {
    const choice = { q: "Which hay?", opts: [{ t: "One" }, { t: "Two" }], safe: "2027-03-12" };
    const [n] = needs({ things: [thing("a", { when: "month", by: "2027-03-30", choice })], today: TODAY });
    expect([n.title, n.line, n.due]).toEqual(["Which hay?", "Decide by Friday", "2027-03-12"]);
  });
  test("the earliest day that binds is the one every page goes by: a safe day counts until it is chosen, a guess never", () => {
    const choice = { q: "Which hay?", opts: [{ t: "One" }, { t: "Two" }], safe: "2027-03-12" };
    const at = (o: Partial<One>) => ((t) => [bindDay(t), dayLines(t, TODAY).join(" / "), bindLine(t, TODAY)])({ ...thing("a", {}), choice, ...o });
    expect(at({})).toEqual(["2027-03-12", "Decide by Friday", "Decide by Friday"]);
    expect(at({ by: "2027-03-30" })).toEqual(["2027-03-12", "Decide by Friday / Due March 30", "Decide by Friday"]);
    expect(at({ by: "2027-03-12" })).toEqual(["2027-03-12", "Decide by Friday", "Decide by Friday"]);
    expect(at({ by: "2027-03-11" })).toEqual(["2027-03-11", "Due tomorrow", "Due tomorrow"]);
    expect(at({ by: "2027-03-11", guess: true })).toEqual(["2027-03-12", "Decide by Friday / Around tomorrow, a guess", "Decide by Friday"]);
    // Gone by with its last day still to come: the row says both, so the one ahead isn't lost.
    // The other way round: its last day gone by hides no safe day still ahead, which comes first. With none ahead, the latest.
    expect(at({ by: "2027-03-01" })).toEqual(["2027-03-01", "Decide by Friday / Was due March 1. Still open.", "Decide by Friday. Was due March 1. Still open."]);
    expect(at({ by: "2027-03-01", choice: { ...choice, safe: "2027-03-08" } })[1]).toBe("Your answer was due Monday / Was due March 1. Still open.");
    expect(at({ by: "2027-03-30", choice: { ...choice, safe: "2027-03-01" } })).toEqual(["2027-03-01", "Your answer was due March 1 / Due March 30", "Your answer was due March 1. Due March 30"]);
    // None of them will do, or ended: only its own last day is left.
    expect(at({ by: "2027-03-30", told: true })).toEqual(["2027-03-30", "Due March 30", "Due March 30"]);
    expect(at({ end: "done" })[0]).toBeNull();
    // Put away or put off, it is back on that day. In time, and in order, by the same day.
    const [off, late] = [{ ...thing("off", { when: "parked", back: "2027-04-01", by: "2027-03-30" }), choice }, thing("late", { when: "later", by: "2027-03-13" })];
    expect([isAside(off, "2027-03-11"), isAside(off, "2027-03-12")]).toEqual([true, false]);
    expect(asideOf(lanes([off], [], "2027-03-10"), null, "2027-03-10").look).toBe("One needs a look by Friday.");
    const far = { ...thing("far", { when: "later", by: "2027-03-30" }), choice };
    expect(byTime([late, far], TODAY).map((g) => [g.id, g.things.map((t) => t.k)])).toEqual([["week", ["far", "late"]]]);
    expect(lanes([late, far], [], TODAY).find((l) => l.near)!.near!.k).toBe("far");
    expect(moneyOf([{ ...late, a: "money" }, { ...far, a: "money", choice: undefined, decideBy: "2027-03-12" }], TODAY).dated.map((t) => t.k)).toEqual(["far", "late"]);
  });
  test("money and health give one line each, with no word, sum or day of theirs, and nothing to read aloud", () => {
    const got = needs({ things: [thing("a", { a: "money", when: "now", t: "Secret bill", mine: "Pay $90" }), thing("b", { a: "money", by: "2027-03-11", t: "Other bill" }), thing("c", { a: "health", when: "now", t: "Blood test" })], today: TODAY });
    expect(got.map((n) => [n.id, n.title, n.line, n.aloud])).toEqual([["private-money", "Money needs a look", null, ""], ["private-health", "Something private needs a look", null, ""]]);
    expect(JSON.stringify(got)).not.toMatch(/bill|90|Blood|Health/);
  });
  test("a danger of money's or health's is on its one row, whichever of them comes first and whatever is locked", () => {
    for (const a of ["money", "health"] as const)
      for (const cut of [undefined, "open", "shut"] as const)
        for (const at of [0, 1]) {
          const two = [0, 1].map((n) => ({ ...thing(`${n}`, { a, when: "now", ...(n === at ? { danger: true } : null) }), cut }) as One);
          expect(needs({ things: two, today: TODAY }).map((n) => [n.line, n.hurts])).toEqual([["Someone could get hurt", [`${at}`]]]);
        }
  });
  test("with several of money's just past, its one row stands where the newest of them would, whichever comes first in the list", () => {
    const [old, late, farm] = [thing("a", { a: "money", by: "2027-02-20" }), thing("b", { a: "money", by: "2027-03-08" }), thing("f", { by: "2027-03-05" })];
    for (const list of [[old, late, farm], [late, old, farm]]) expect(ids({ things: list })).toEqual(["private-money", "thing-f"]);
    expect(ids({ things: [old, farm] })).toEqual(["thing-f", "private-money"]);
  });
  test("an email or a question is read aloud without its words", () => {
    const got = needs({ things: [], asks: [{ id: "q", title: "Refill the tablets?" }, { id: "s", title: "Cain has two questions", bare: true }], mail: mail(matter("a", { what: "Pay the clinic" })), today: TODAY });
    expect(got.map((n) => n.aloud)).toEqual(["A question from Cain", "Cain has two questions", "An email that is waiting on you"]);
  });
  test("the words over them, and what is under the first three", () => {
    const got = needs({ things: ["11", "12", "13", "15"].map((d) => thing(d, { by: `2027-03-${d}` })), today: TODAY });
    expect([needTitle(0), needTitle(1), needTitle(4)]).toEqual(["Nothing needs you", "One thing needs you", "Four things need you"]);
    expect([moreLine(got.slice(0, 0), TODAY), moreLine(got.slice(3), TODAY), moreLine([{ ...got[0], due: null }], TODAY)]).toEqual([null, "One more, earliest by Monday", "One more"]);
  });
});

test("an empty day offers up to three of his that nothing else asks for, and calls it restful only when it is", () => {
  const all: One[] = [thing("a", { when: "month" }), thing("b"), thing("c", { when: "later" }), thing("d", { when: "week" }), thing("e", { a: "money" }), thing("f", { a: "health" }), thing("g", { who: "cain" }), thing("h", { when: "parked" }), thing("i")];
  const asked = needs({ things: all, today: TODAY });
  expect(names(goodFor(all, asked, TODAY))).toEqual(["a", "c", "b"]);
  // One that Cain's question stands for is on the page already.
  const tied = all.map((t) => (t.k === "a" ? { ...t, row: "P7" } : t)), q = needs({ things: tied, asks: [{ id: "q", title: "Which?", rows: ["P7"] }], today: TODAY });
  expect(q.map((n) => n.ref)).not.toContain("a");
  expect(names(goodFor(tied, q, TODAY))).toEqual(["c", "b", "i"]);
  expect(restful(asked, TODAY)).toBe(true);
  // A private one behind its last day counts, though a nearer one of the same part speaks for both.
  for (const a of ["money", "health"] as const)
    for (const flip of [false, true]) {
      const two = [thing("x", { a, by: "2027-03-12" }), thing("y", { a, by: "2027-03-01" })];
      const got = needs({ things: flip ? two.reverse() : two, today: TODAY });
      expect(got).toHaveLength(1);
      expect(restful(got, TODAY)).toBe(false);
      expect(moreLine(got, TODAY)).toBe("One more");
    }
  expect(restful(needs({ things: [thing("a", { by: TODAY })], today: TODAY }), TODAY)).toBe(false);
  expect(restful(needs({ things: [thing("a", { by: "2027-03-01" })], today: TODAY }), TODAY)).toBe(false);
});

test("the made-up list has the shape the parcel has", () => {
  const life: Life = makeLife(new Date("2027-03-10T15:00:00Z"));
  for (const t of life.things) expect([t.t.length <= 28, t.k.length]).toEqual([true, 22]);
});

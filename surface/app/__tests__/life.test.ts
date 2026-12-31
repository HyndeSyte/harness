import type { Life, Thing } from "../../shared/life";
import type { MailOwed, Matter } from "../../shared/mail";
import { makeLife } from "../src/dev/fixture";
import { backLine, bindDay, bindLine, byTime, dayLines, dueLine, goodFor, isAside, laid, lanes, laneSpoken, loadHead, moreLine, moveLine, nearLine, needs, needTitle, onDay, restful, saidLine, timeOf, type One, type Said } from "../src/life";
import { asideOf } from "../src/part";
import { moneyOf } from "../src/sums";

const TODAY = "2027-03-10"; // a Wednesday
const thing = (k: string, over: Partial<Thing> = {}): Thing => ({ k, t: `Thing ${k}`, a: "farm", who: "me", when: "none", ...over });
const said = (k: string, act: Said["act"], over: Partial<Said> = {}): Said => ({ k, act, at: "2027-03-10T10:00:00Z", ...over });
const over = (things: Thing[], ...s: Said[]) => laid({ things }, s, TODAY);
const names = (l: { k: string }[]) => l.map((t) => t.k);

test("an answer here is laid over the record, the newest one, and nothing else in it changes", () => {
  const a = thing("a", { by: "2027-03-20", when: "week" });
  expect(over([a])[0]).toBe(a);
  expect(over([a], said("b", "done"))[0]).toBe(a);
  expect(over([a], said("a", "take"), said("a", "done", { at: "2027-03-10T11:00:00Z" }))[0]).toMatchObject({ end: "done", ended: TODAY, by: "2027-03-20" });
  expect(over([a], said("a", "done", { at: "2027-03-10T11:00:00Z" }), said("a", "take"))[0].end).toBe("done");
});

test("putting a thing off never moves its last day, and it is back by itself on the day", () => {
  const [t] = over([thing("a", { by: "2027-03-20", when: "week" })], said("a", "off", { day: "2027-03-15" }));
  expect([t.by, t.back, isAside(t, TODAY), isAside(t, "2027-03-15"), timeOf(t, "2027-03-15")]).toEqual(["2027-03-20", "2027-03-15", true, false, "now"]);
  expect(saidLine(t, TODAY)).toBe("You put it off. It comes back Monday.");
  expect(over([thing("a")], said("a", "off"))[0].back).toBeUndefined();
});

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
  const off = (day: string, by?: string) => saidLine(over([thing("a", { by })], said("a", "off", { day }))[0], TODAY);
  expect([off("2027-04-01", TODAY), off("2027-03-09")]).toEqual(["You put it off, but its last day has come.", "You put it off. It came back yesterday."]);
});

test("brought back: from ended, from put off and from put away", () => {
  const got = over([thing("a", { end: "gone", ended: "2027-03-01" }), thing("b", { back: "2027-04-01" }), thing("c", { when: "parked" })], said("a", "back"), said("b", "back"), said("c", "back"));
  expect(got.map((t) => [t.end, t.back, t.when, isAside(t, TODAY)])).toEqual([[undefined, undefined, "none", false], [undefined, undefined, "none", false], [undefined, undefined, "none", false]]);
});

test("asked of Cain is not started: it stays his until home says otherwise", () => {
  const [t] = over([thing("a")], said("a", "take"));
  expect([t.who, saidLine(t, TODAY)]).toEqual(["me", "You asked Cain to take it. He hasn't started yet."]);
  expect(saidLine({ ...t, who: "cain" }, TODAY)).toBeNull();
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
  expect([move({}), move({ next: "Ring them" }), move({ mine: "Pick a day", next: "Ring them" }), move({ who: "cain" }), move({ who: "wait" }), move({ who: "wait", whom: "the shop" }), move({ end: "done", ended: "2027-03-09" })]).toEqual(["Yours", "Ring them", "Pick a day", "Cain is on it", "Waiting on someone else", "Waiting on the shop", "Done yesterday"]);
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
  test("the finding: the crowded one, or how many are his, and no score", () => {
    const head = (t: Thing[], more = 0) => loadHead(lanes(t, [], TODAY), more);
    expect(head([...four, thing("e", { who: "cain" })])).toEqual({ finding: "Farm is the crowded one", sub: "Four things are yours there. Cain is moving one." });
    expect(head([...four, ...["f", "g", "h", "i", "j"].map((k) => thing(k, { a: "home" }))]).finding).toBe("Home and Farm are crowded");
    expect(head([thing("a"), thing("e", { who: "cain" })])).toEqual({ finding: "One thing is yours", sub: "Cain is moving one." });
    expect(head([], 3)).toEqual({ finding: "The list here isn't whole", sub: "Three more stayed home." });
    expect(head([thing("a")], 1).sub).toBe("One more stayed home.");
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
    expect(laneSpoken(health, TODAY)).toBe("Health. One yours. One regular job");
  });
  test("counts beside each other are all words, or all figures once one is past twelve", () => {
    const many = Array.from({ length: 13 }, (_, i) => thing(`c${i}`, { who: "cain" }));
    expect(loadHead(lanes([thing("a"), ...many], [], TODAY))).toEqual({ finding: "1 thing is yours", sub: "Cain is moving 13." });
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
    expect(ids({ things: laid({ things: [thing("a", { ...n, who: "cain" }), thing("b", { ...n, who: "wait" }), thing("c", { ...n, end: "done", ended: TODAY }), thing("d", { ...n, back: "2027-03-20" }), thing("e", n), thing("f", n)] }, [said("e", "pick", { opt: 0 })], TODAY) })).toEqual(["thing-f"]);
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
    expect(at({ by: "2027-03-01", choice: { ...choice, safe: "2027-03-08" } })[1]).toBe("The last safe day was Monday / Was due March 1. Still open.");
    expect(at({ by: "2027-03-30", choice: { ...choice, safe: "2027-03-01" } })).toEqual(["2027-03-01", "The last safe day was March 1 / Due March 30", "The last safe day was March 1. Due March 30"]);
    // Chosen here, or ended: only its own last day is left.
    expect(at({ by: "2027-03-30", said: { k: "a", act: "pick", opt: 0, at: "" } })).toEqual(["2027-03-30", "Due March 30", "Due March 30"]);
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

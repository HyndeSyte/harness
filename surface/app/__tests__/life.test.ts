import type { Life, Thing } from "../../shared/life";
import { makeLife } from "../src/dev/fixture";
import { backLine, byTime, dueLine, isAside, laid, lanes, laneSpoken, loadHead, moveLine, nearLine, onDay, saidLine, timeOf, type Said } from "../src/life";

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
  expect(see({ when: "parked", by: TODAY, guess: true })).toEqual([true, 0, 1, "No day to come back", "No day to come back", "none"]);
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
  expect([backLine(thing("a", { when: "parked" }), TODAY), backLine(thing("a", { back: "2027-04-01" }), TODAY)]).toEqual(["No day to come back", "Back April 1"]);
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
    expect(head([thing("a"), thing("e", { who: "cain" })])).toEqual({ finding: "One thing is yours", sub: "Cain is moving one. No part counted here is piling up." });
    expect(head([], 3)).toEqual({ finding: "The list here isn't whole", sub: "Three more stayed home." });
    expect(head([thing("a")], 1).sub).toBe("One more stayed home.");
  });
  test("the day beside a row is a real one, never a guess, and one still ahead before one gone by", () => {
    const near = (...t: Thing[]) => nearLine(lanes(t, [], TODAY).find((l) => l.a === "farm")!, TODAY);
    expect([near(thing("a", { by: "2027-03-12", guess: true })), near(thing("a", { by: "2027-03-01" }), thing("b", { by: "2027-03-12" })), near(thing("a", { by: "2027-03-01" }))]).toEqual([null, "Due Friday", "Was due March 1"]);
  });
  test("the day beside a row is his, never Cain's, and health's is never in what its row says", () => {
    const [, , farm, , , health] = lanes([thing("a", { who: "cain", by: "2027-03-12" }), thing("b", { a: "health", t: "Blood test", by: "2027-03-12" })], [{ a: "health", t: "Refill", how: "monthly" }], TODAY);
    expect(farm.near).toBeNull();
    expect(laneSpoken(health, TODAY)).toBe("Health. One yours. One regular job");
  });
  test("counts beside each other are all words, or all figures once one is past twelve", () => {
    const many = Array.from({ length: 13 }, (_, i) => thing(`c${i}`, { who: "cain" }));
    expect(loadHead(lanes([thing("a"), ...many], [], TODAY))).toEqual({ finding: "1 thing is yours", sub: "Cain is moving 13. No part counted here is piling up." });
  });
  test("a row said in one go", () => {
    const [, work, farm] = lanes([thing("a", { by: "2027-03-12", t: "Fence" }), thing("b", { who: "cain" })], [{ a: "farm", t: "Chores", how: "twice a day" }], TODAY);
    expect(laneSpoken(farm, TODAY)).toBe("Farm. One yours, Cain is moving one. Fence, due Friday. One regular job");
    const money = lanes([thing("m", { a: "money", t: "Sample bill", by: "2027-03-12" })], [], TODAY).find((l) => l.a === "money")!;
    expect([nearLine(money, TODAY), laneSpoken(money, TODAY)]).toEqual(["Due Friday", "Money. One yours"]);
    expect(laneSpoken(work, TODAY)).toBe("Work. Nothing open. Busy hours only");
  });
});

test("the made-up list has the shape the parcel has", () => {
  const life: Life = makeLife(new Date("2027-03-10T15:00:00Z"));
  for (const t of life.things) expect([t.t.length <= 28, t.k.length]).toEqual([true, 22]);
});

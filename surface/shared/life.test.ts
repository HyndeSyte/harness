// His open things and their sealed parcel (life.ts): the shape, what a bad thing costs, who can open it, and what the
// site's host could learn. Made-up things only.
import { describe, expect, test } from "bun:test";
import { turns } from "../../tests/fixtures/site-turns";
import { actSet } from "./act";
import { CALENDAR } from "./calendar";
import { fromBase64 } from "./canonical";
import { asItCame, cleanLife, isLink, type Duty, fitLife, LIFE, LIFE_BYTES_MAX, LIFE_MORE_MAX, LIFE_PARCEL_MAX, type Life, lifeProblem, type Moves, movesProblem, NO_WORDS, onlyKnownLife, SHORTENERS, lighter, openLife, saysSame, sealLife, type Thing, type Step, THINGS_MAX, whoOf } from "./life";
import { MAIL } from "./mail";
import * as sealed from "./sealed";
import { KEYS_MAX, makeBoxPair, rawOf } from "./talk";

const DEV = "0123456789abcdef", DEV2 = "fedcba9876543210", MADE = "2027-01-07T14:00:00Z", N = Date.parse(MADE) + 1;
const key = (i: number | string) => `made-up-key-${String(i).padStart(10, "0")}`;
const choice = () => ({ q: "Which zebra barn plan do you want?", opts: [{ t: "Repair it", cost: "about $1,900", time: "two weekends", crowds: "the March trip", good: "Lasts ten years", bad: "Two weekends gone" }, { t: "Leave it" }], pick: 0, why: "The roof won't last", safe: "2027-02-01", none: "It leaks again in spring", lacks: ["What the roofer charges"] });
const thing = (over: Partial<Thing> = {}): Thing => ({ k: key(1), t: "Fix the zebra barn roof", a: "farm", who: "me", when: "month", by: "2027-02-10", guess: true, about: "The north side leaks.", next: "Pick a plan", mine: "Choose", can: "Get two prices, and stop before booking", cost: "$1,900 to $2,400", time: "two weekends", ends: "No drip after rain", choice: choice(), moved: "2027-01-05", from: "your message", on: "2027-01-04", ...over });
const duty = (over: Partial<Duty> = {}): Duty => ({ a: "farm", t: "Morning chores", how: "twice a day", sure: true, ...over });
const life = (over: Partial<Life> = {}): Life => ({
  v: 1, made: MADE, tz: "America/New_York", more: 0, duties: [duty()],
  things: [thing(), { k: key(2), t: "County permit", a: "home", who: "wait", whom: "The zebra office", when: "week", back: "2027-03-01" }, { k: key(3), t: "Old gate", a: "home", who: "cain", when: "none", end: "gone", ended: "2027-01-07" }],
  ...over,
});
const loose = () => JSON.parse(JSON.stringify(life()));
type Loose = ReturnType<typeof loose>;
const set = async () => {
  const pi = await makeBoxPair(), one = await makeBoxPair(), two = await makeBoxPair();
  return { pi, one, two, inbox: await rawOf(pi.publicKey), boxes: { [DEV]: await rawOf(one.publicKey), [DEV2]: await rawOf(two.publicKey) } };
};
// Every way one thing can be wrong: where it is named, and how to make it.
const WRONG: [string, (t: Loose) => void][] = [
  ["k:", (t) => delete t.k], ["k:", (t) => (t.k = "Z17")], ["k:", (t) => (t.k = "k".repeat(23))],
  ["t:", (t) => delete t.t], ["t:", (t) => (t.t = "z".repeat(29))], ["t:", (t) => (t.t = 7)],
  ["a:", (t) => (t.a = "zebra")], ["who:", (t) => (t.who = "zebra")], ["when:", (t) => delete t.when],
  ["whom:", (t) => (t.whom = "The zebra office")], ["by:", (t) => (t.by = "Friday, zebra")], ["guess:", (t) => delete t.by], ["guess:", (t) => (t.guess = "zebra")], ["cost:", (t) => (t.cost = "about $1\u200B900")], ["k:", (t) => (t.k = `${t.k}\n`)], ["when:", (t) => (t.when = "week\u2060")], ["a:", (t) => (t.a = "farm ")],
  ["back:", (t) => (t.back = "2027-02-30")], ["about:", (t) => (t.about = "z".repeat(161))], ["next:", (t) => (t.next = "z".repeat(91))], ["mine:", (t) => (t.mine = "z".repeat(91))],
  ["about:", (t) => (t.about = "See https://zebra.example")], ["next:", (t) => (t.next = "zebra.example/pay")], ["can:", (t) => (t.can = "Go to www.zebra.example")],
  ["mine:", (t) => (t.mine = "Write to zebra@farm.example")], ["cost:", (t) => (t.cost = "ask zebra\uFF20farm.example")], ["from:", (t) => (t.from = "mailto:zebra")],
  ["moved:", (t) => (t.moved = "2027-01-08")], ["on:", (t) => (t.on = "2027-01-08")], ["end, ended:", (t) => (t.end = "done")], ["end, ended:", (t) => (t.ended = "2027-01-07")], ["end:", (t) => (t.end = "zebra")],
  ["ended:", (t) => { t.end = "done"; t.ended = "2027-01-08"; }],
  ["choice:", (t) => (t.choice = "zebra")], ["choice.q:", (t) => delete t.choice.q], ["choice.opts:", (t) => (t.choice.opts = [{ t: "One zebra" }])], ["choice.opts:", (t) => (t.choice.opts = Array(5).fill({ t: "zebra" }))],
  ["choice.opts[1]: t:", (t) => (t.choice.opts[1].t = "z".repeat(41))], ["choice.opts[0]: cost:", (t) => (t.choice.opts[0].cost = "https://zebra.example")], ["choice.opts[1]:", (t) => (t.choice.opts[1] = "zebra")],
  ["choice.pick:", (t) => (t.choice.pick = 2)], ["choice.pick:", (t) => (t.choice.pick = -1)], ["choice.pick:", (t) => (t.choice.pick = 0.5)],
  ["choice.safe:", (t) => (t.choice.safe = "soon, zebra")], ["choice.lacks:", (t) => (t.choice.lacks = Array(4).fill("zebra"))], ["choice.lacks:", (t) => (t.choice.lacks = ["zebra@farm.example"])],
];

describe("his things", () => {
  test("a good list passes, an empty one too, money and days are plain text; what is wrong is named by its place, never by his words", () => {
    expect(lifeProblem(life())).toBeNull();
    expect(lifeProblem(life({ things: [], duties: [], more: 4 }))).toBeNull();
    for (const cost of ["$1,900.50/month", "about $40 @ 2 a week", "$90 by 2/14/2027", "between $1.5k and $2k"]) expect(lifeProblem(life({ things: [thing({ cost })] }))).toBeNull();
    const whole: [string, (d: Loose) => void][] = [
      ["v:", (d) => (d.v = 2)], ["made:", (d) => (d.made = "zebra")], ["tz:", (d) => (d.tz = "Not/AZebra")], ["things:", (d) => (d.things = {})], ["duties:", (d) => delete d.duties], ["more:", (d) => (d.more = -1)], ["more:", (d) => (d.more = LIFE_MORE_MAX + 1)],
      ["things[1]: k: a key twice", (d) => (d.things[1].k = d.things[0].k)], ["things[1]: not", (d) => (d.things[1] = "zebra")], ["things: not at most", (d) => (d.things = Array(THINGS_MAX + 1).fill(d.things[0]))],
      ["duties[0]: t:", (d) => delete d.duties[0].t], ["duties[0]: how:", (d) => (d.duties[0].how = "z".repeat(121))], ["duties[0]: sure:", (d) => (d.duties[0].sure = false)], ["duties[0]: a:", (d) => (d.duties[0].a = "zebra")],
    ];
    for (const [says, f] of [...whole, ...WRONG.map(([s, f]): [string, (d: Loose) => void] => [`things[0]: ${s}`, (d) => f(d.things[0])])]) {
      const d = loose(); f(d);
      expect(lifeProblem(d)).toStartWith(says);
      expect(lifeProblem(d)).not.toMatch(/ebra|zzz/);
    }
  });
  test("each bad thing is left out and counted, named by its place; the others stay as they were", () => {
    for (const [says, f] of WRONG) {
      const d = loose(); f(d.things[0]);
      const { list, left } = cleanLife(d);
      expect(left).toEqual([expect.stringMatching(/^things\[0\]: /)]);
      expect(left[0]).toStartWith(`things[0]: ${says}`);
      expect(left[0]).not.toMatch(/ebra|zzz/);
      expect(list).toEqual(life({ things: life().things.slice(1), more: 1 }));
      expect(lifeProblem(list)).toBeNull();
    }
  });
  test("the writer's mark goes with the thing; one that can't be true goes alone, named by its place, and the thing stays whole", async () => {
    const bare = { ...thing(), cost: undefined, choice: { q: "Which zebra plan?", opts: [{ t: "Repair it" }, { t: "Leave it" }] } };
    const put = (over: object) => ({ ...loose(), things: [{ ...bare, ...over }] });
    const opts = (o: object) => ({ choice: { ...bare.choice, opts: [{ t: "Repair it" }, { t: "Leave it", ...o }] } });
    // True as far as a check can tell: "forty a week" is the writer's to see.
    for (const over of [{ shows: "all" }, { shows: "all", about: "The zebra costs forty a week." }, { shows: "name" }, { shows: "name", cost: "zebra", about: "Over $40, zebra", choice: { q: "Pay the zebra $5?", opts: [{ t: "Yes", cost: "$5", bad: "$9" }, { t: "No" }] } }, { shows: null }]) {
      const { list, left } = cleanLife(put(over) as Loose);
      expect(left).toEqual([]);
      expect(list.things[0]!.shows).toBe((over.shows ?? undefined) as Thing["shows"]);
    }
    const wrong: object[] = [{ shows: "zebra" }, { shows: true }, { shows: ["all"] }, { shows: "all", cost: "zebra" }, { shows: "all", ...opts({ cost: "zebra" }) },
      ...["$", "\u20AC", "\u00A3"].flatMap((s) => [{ t: `Zebra ${s}4`, shows: "name" }, { choice: { ...bare.choice, q: `Zebra ${s}4?` }, shows: "all" }, { t: `Zebra ${s}4`, shows: "all" },
        ...["whom", "about", "next", "mine", "can", "time", "ends", "from"].map((f) => ({ shows: "all", who: "wait", [f]: `Zebra ${s}4` })), { shows: "all", ...opts({ bad: `Zebra ${s}4` }) }, { shows: "all", choice: { ...bare.choice, lacks: [`Zebra ${s}4`] } }])];
    for (const over of wrong) {
      expect(lifeProblem(put(over))).toStartWith("things[0]: shows: ");
      const { list, left } = cleanLife(put(over) as Loose);
      expect(left).toEqual([expect.stringMatching(/^things\[0\]: shows: /)]);
      expect(left[0]).not.toMatch(/ebra/);
      expect(list).toEqual(cleanLife(put({ ...over, shows: undefined }) as Loose).list);
      expect([list.things.length, list.more, lifeProblem(list)]).toEqual([1, 0, null]);
    }
    const d = { ...loose(), duties: [duty({ shows: "all" }), { ...duty(), shows: "name" }, duty({ how: "$4 a zebra", shows: "all" }), duty()] };
    expect(lifeProblem(d)).toStartWith("duties[1]: shows: ");
    expect(cleanLife(d).left).toEqual([expect.stringMatching(/^duties\[1\]: shows: /), expect.stringMatching(/^duties\[2\]: shows: /)]);
    expect(cleanLife(d).list.duties.map((x) => x.shows)).toEqual(["all", undefined, undefined, undefined]);
    // What it needs to be judged is only what is sealed: the record's own proof may hold a sum.
    expect(lifeProblem(put({ shows: "all", proof: "$4" }))).toBeNull();
    const { pi, one, inbox, boxes } = await set();
    const at = await openLife(one.privateKey, inbox, DEV, await sealLife(pi.privateKey, { ...loose(), things: [{ ...bare, shows: "all" }, { ...bare, k: key(2), shows: "all", cost: "zebra" }], duties: [duty({ shows: "all" })] }, boxes, N)) as Life;
    expect([at.things.map((t) => t.shows), at.duties[0]!.shows]).toEqual([["all", undefined], "all"]);
  });
  test("two things on one row of the board: the first one open has it, and the others are named", () => {
    const at = (...ends: boolean[]): Life => ({ ...life(), things: ends.map((end, i) => ({ ...thing({ cost: undefined, choice: undefined }), k: key(i + 1), row: "P7", ...(end && { end: "done" as const, ended: "2027-01-03" }) })) });
    for (const [ends, first] of [[[false, false], 0], [[true, false, false], 1], [[true, true], 0]] as const) {
      const sent = at(...ends), { list, left, odd } = cleanLife(sent), rest = ends.map((_, i) => i).filter((i) => i !== first);
      expect([list.things.map((t) => t.row), left, odd]).toEqual([ends.map((_, i) => (i === first ? "P7" : undefined)), [], rest.map((i) => `things[${i}]: row: the one things[${first}] has`)]);
      expect(cleanLife(list)).toEqual({ list, left: [], odd: [] });
    }
  });
  describe("a track", () => {
    const track = (): Step[] => [{ t: "Measure the zebra barn", s: "done", who: "me", on: "2027-01-03", note: "Forty feet" }, { t: "Ask two builders", s: "done" }, { t: "Pick one", s: "now", who: "me", on: "2027-02-01" }, { t: "They build it", s: "later", who: "wait" }, { t: "Pay the rest", s: "later" }];
    const put = (steps: unknown, over: object = {}): Loose => ({ ...loose(), things: [{ ...thing({ cost: undefined, choice: undefined }), ...over, steps }] });
    const run = (row: string) => [...row].map((c, i) => ({ t: `Part ${i}`, s: { d: "done", n: "now", l: "later" }[c] }));
    test("says whose move it is, unless the next step is another one, and a thing that says otherwise is named and kept", () => {
      const on = (who?: Step["who"]) => track().map((s) => (s.s === "now" ? { ...s, who } : s));
      const got = (step: Step["who"], over: object) => { const { list, left, odd } = cleanLife(put(on(step), over)); return [list.things[0]!.who, list.things[0]!.whom, left.length, odd]; };
      const says = (thing: string, step: string) => [`things[0]: who: ${thing}, and its next step says ${step}`];
      for (const next of [undefined, "Pick one", "pick one."]) {
        expect(got("wait", { who: "me", next })).toEqual(["wait", undefined, 0, says("me", "wait")]);
        expect(got("cain", { who: "me", next })).toEqual(["cain", undefined, 0, says("me", "cain")]);
        expect(got("me", { who: "wait", whom: "the maker", next })).toEqual(["me", undefined, 0, says("wait", "me")]);
      }
      expect(got("wait", { who: "me", next: "Pick one and call them" })).toEqual(["me", undefined, 0, []]);
      expect(got("wait", { who: "wait", whom: "the maker", next: "Pick one" })).toEqual(["wait", "the maker", 0, []]);
      expect(got(undefined, { who: "cain", next: "Pick one" })).toEqual(["cain", undefined, 0, []]);
      expect(got("wait", { who: "me", next: "Pick one", end: "done", ended: "2027-01-03" })).toEqual(["me", undefined, 0, []]);
      expect(cleanLife(put("zebra", { who: "me" })).odd).toEqual([]);
      expect(lifeProblem(cleanLife(put(on("me"), { who: "wait", whom: "the maker", next: "Pick one" })).list)).toBeNull();
    });
    test("whose move it is and what is next, over every pair, beside a next in the words of a step that is done", () => expect(turns({ cleanLife, whoOf, actSet })).toEqual({ n: 75, wrong: [] }));
    test("Cain's own whose only move written is his part in it is his, and one whose step that is on is another is Cain's", () => {
      const on = (who?: Step["who"]) => track().map((s) => (s.s === "now" ? { ...s, who } : s));
      const got = (over: Partial<Thing>) => whoOf({ who: "cain", mine: "Sign for it", ...over });
      expect([{}, { next: "Sign for it." }, { next: "Ring the mill" }, { steps: on() }, { steps: on("me") }, { steps: on(), next: "Sign for it" }].map(got)).toEqual(["me", "me", "cain", "cain", "me", "me"]);
    });
    test("two lines are the same only word for word, and a number in them is never read as another", () => {
      for (const [a, b] of [["Pick one", " pick  ONE. "], ["Don't wait", "Don\u2019t wait!"], ["Pay 1.5 tons", "pay 1.5 tons."]] as const) expect(saysSame(a, b)).toBe(true);
      for (const [a, b] of [["Pay 1.5 tons", "Pay 15 tons"], ["Set it to -5", "Set it to 5"], ["Take 5%", "Take 5"], ["Take .5 mg", "Take 5 mg"], ["", "."], [undefined, undefined], ["Pick one", "Pick"]] as const) expect(saysSame(a, b)).toBe(false);
    });
    // Every thing there can be by the fields that say whose move it is, each present, left out and null. The answer is reckoned
    // a second way, from who is named where, so a slip in the one isn't in the other. "Look" is a step already done, and no answer beside one that is on.
    test("whose move it is, over every thing there can be", () => {
      const WORDS = ["Ring them", "Pick one"], put = (f: string, v: unknown) => (v === undefined ? {} : { [f]: v });
      const reckoned = (who: string, end: unknown, on: { who?: string | null; t: string } | null, next: unknown, mine: unknown) => {
        const live = end === "done" ? null : on, written = [live && next === "Look" ? null : next, live?.t].find((w) => typeof w === "string");
        const named = live?.who && written === live.t ? live.who : who;
        const only = end !== "done" && who === "cain" && typeof mine === "string" && (written === undefined || written === mine);
        return named === who && !(live?.who && written === live.t) && only ? "me" : named;
      };
      let n = 0;
      const wrong: unknown[] = [];
      for (const who of ["me", "cain", "wait"]) for (const end of [undefined, null, "done"]) for (const next of [undefined, null, "Look", ...WORDS]) for (const mine of [undefined, null, ...WORDS])
        for (const on of [null, ...[undefined, null, "me", "cain", "wait"].flatMap((w) => WORDS.map((t) => ({ t, ...put("who", w) })))] as ({ who?: string; t: string } | null)[])
          for (const steps of on ? [[{ t: "Look", s: "done" }, { ...on, s: "now" }, { t: "Pay", s: "later" }]] : [undefined, null, []]) {
            const t = { who, ...put("end", end), ...put("next", next), ...put("mine", mine), ...put("steps", steps) } as object as Thing, want = reckoned(who, end, on, next, mine);
            n++;
            if (whoOf(t) !== want) wrong.push([t, want, whoOf(t)]);
          }
      expect([n, wrong]).toEqual([3 * 3 * 5 * 4 * 13, []]);
      // Cain's step with no name on it, beside a part of his: Cain's.
      expect(whoOf({ who: "cain", mine: "Pick one", steps: [{ t: "Look", s: "done" }, { t: "Ring them", s: "now" }, { t: "Pay", s: "later" }] })).toBe("cain");
    });
    test("one that has ended keeps whose it was, and nothing of it is at odds", () => {
      for (const who of ["cain", "me", "wait"] as const) {
        const { list, odd } = cleanLife(put(track(), { who, mine: "Pick one", next: undefined, end: "done", ended: "2027-01-03" }));
        expect([list.things[0]!.who, odd]).toEqual([who, []]);
      }
    });
    test("the step that is on is his, with nothing written next: next takes that step's words, and only then", () => {
      const on = (who?: Step["who"]) => track().map((s) => (s.s === "now" ? { ...s, who } : s));
      const got = (steps: unknown, over: object) => { const { list, left } = cleanLife(put(steps, { next: undefined, ...over })); expect([left, lifeProblem(list), cleanLife(list).list]).toEqual([[], null, list]); return [list.things[0]!.who, list.things[0]!.next]; };
      expect(got(on("me"), { who: "me" })).toEqual(["me", "Pick one"]);
      expect(got(on("me"), { who: "wait", whom: "the maker" })).toEqual(["me", "Pick one"]);
      expect(got(on(), { who: "me", mine: "Call them", shows: "all" })).toEqual(["me", "Pick one"]);
      expect(got(on("me"), { who: "me", next: "Pick one of them" })).toEqual(["me", "Pick one of them"]);
      for (const who of ["cain", "wait"] as const) expect(got(on(who), { who: "me" })).toEqual([who, undefined]);
      expect(got(run("ddd"), { who: "me" })).toEqual(["me", undefined]);
      expect(got(undefined, { who: "me" })).toEqual(["me", undefined]);
      expect(got(on("me"), { who: "me", end: "done", ended: "2027-01-03" })).toEqual(["me", undefined]);
    });
    test("goes with its thing, and a list with none is as good as before", () => {
      for (const steps of [track(), run("nll"), run("ddn"), run("ddd"), run("ddddddd"), run("dddnlll")]) {
        expect(lifeProblem(put(steps))).toBeNull();
        expect(cleanLife(put(steps))).toEqual({ list: put(steps), left: [], odd: [] });
        expect(onlyKnownLife(put(steps)).things[0]!.steps).toEqual(steps as Step[]);
      }
    });
    test("one that isn't sound is named by its place and costs only itself, never the thing or the list", () => {
      const one = (over: object, i = 0) => track().map((s, n) => (n === i ? { ...s, ...over } : s));
      const bad: [string, unknown][] = [
        ["steps: not three to seven", "zebra"], ["steps: not three to seven", []], ["steps: not three to seven", run("dn")], ["steps: not three to seven", run("dddnllll")],
        ...["dnnl", "dll", "ndl", "dnd", "dln", "ldn", "lll"].map((r): [string, unknown] => ["steps: not those done", run(r)]),
        ["steps[0]: not what", ["zebra", ...track()]], ["steps[0]: not what", [null, ...track()]], ["steps[0]: t:", one({ t: "z".repeat(41) })], ["steps[2]: t:", one({ t: undefined }, 2)], ["steps[0]: t:", one({ t: "zebra.example/pay" })],
        ["steps[1]: s:", one({ s: "zebra" }, 1)], ["steps[1]: s:", one({ s: undefined }, 1)], ["steps[2]: who:", one({ who: "zebra" }, 2)], ["steps[0]: on:", one({ on: "zebra day" })], ["steps[0]: on: after", one({ on: "2027-01-08" })],
        ["steps[3]: note:", one({ note: "z".repeat(61) }, 3)], ["steps[3]: note:", one({ note: "zebra@farm.example" }, 3)],
      ];
      for (const [says, steps] of bad) {
        expect(lifeProblem(put(steps))).toStartWith(`things[0]: ${says}`);
        const { list, left } = cleanLife(put(steps, { shows: "all" }));
        expect(left).toEqual([expect.stringMatching(/^things\[0\]: /)]);
        expect(left[0]).toStartWith(`things[0]: ${says}`);
        expect(left[0]).not.toMatch(/ebra|zzz/);
        const { steps: _, ...bare } = put(null, { shows: "all" }).things[0];
        expect([list.things, list.more, lifeProblem(list)]).toEqual([cleanLife({ ...put(null), things: [bare] }).list.things.map((t) => ({ ...t, slim: true })), 0, null]); // and says that it has one
      }
    });
    test("its words are words: a sum in one takes the mark `all` off, and only what the rules name is sealed", () => {
      for (const over of [{ t: "Pay the $40" }, { note: "It was \u20AC40" }]) {
        const steps = track().map((s, i) => (i ? s : { ...s, ...over }));
        expect(cleanLife(put(steps, { shows: "all" })).left).toEqual(["things[0]: shows: over a currency sign"]);
        expect(cleanLife(put(steps, { shows: "name" })).left).toEqual([]);
      }
      expect(NO_WORDS).not.toContain("steps");
      const src = put(track().map((s) => ({ ...s, src: "$4 of zebra proof" })), { shows: "all" });
      expect(lifeProblem(src)).toBeNull();
      expect([onlyKnownLife(src).things[0]!.steps, cleanLife(src).list.things[0]!.steps]).toEqual([track(), track()]);
      expect(cleanLife(put(track().map((s) => ({ ...s, t: ` ${s.t}\n`, note: "" })))).list.things[0]!.steps!.map((s) => [s.t, "note" in s])).toEqual(track().map((s) => [s.t, false]));
    });
    test("from a newer home, one this page finds unsound for any reason goes alone: the list opens, and the thing is still there as it came", async () => {
      const { pi, one, inbox, boxes } = await set(), road = { ...LIFE, problem: () => null, known: (x: Life) => x };
      const with1 = (over: object) => [{ ...track()[0], ...over }, ...track().slice(1)];
      for (const steps of [with1({ s: "skipped" }), with1({ who: "robot" }), run("ddnlllll"), run("dn"), run("dnnl"), with1({ note: "z".repeat(70) }), with1({ t: "z".repeat(41) }), with1({ on: "2027-02-01" }), "Zebra", null]) {
        const { steps: _, ...bare } = put(null).things[0], d = put(steps);
        const p = await sealed.seal(road, pi.privateKey, d, boxes, N);
        const at = await openLife(one.privateKey, inbox, DEV, p);
        if (typeof at === "string") throw new Error(at);
        expect([at.things, at.more]).toEqual([[{ ...JSON.parse(JSON.stringify(bare)), slim: true }], 0]);
        expect(asItCame(at.things[0]!)).toEqual(JSON.parse(JSON.stringify(d.things[0])));
      }
    });
    test("what this page left out is nowhere in the opened list, and the things beside one it can't take keep their own", async () => {
      const { pi, one, inbox, boxes } = await set(), road = { ...LIFE, problem: () => null, known: (x: Life) => x };
      const d = loose();
      d.things[0].a = "boats"; d.things[1].zebra = "Forty stripes"; d.things[2].steps = run("ddnlllll");
      const at = await openLife(one.privateKey, inbox, DEV, await sealed.seal(road, pi.privateKey, d, boxes, N));
      if (typeof at === "string") throw new Error(at);
      expect(at).toEqual(life({ things: life().things.slice(1).map((t, i) => (i === 1 ? { ...t, slim: true as const } : t)), more: 1 }));
      expect(JSON.stringify(at)).not.toMatch(/stripes|Part/);
      expect(at.things.map(asItCame)).toEqual(d.things.slice(1));
      expect(asItCame(thing())).toEqual(thing()); // one that came from nowhere is itself
      // Sealed again, only what the rules name goes.
      expect(await openLife(one.privateKey, inbox, DEV, await sealLife(pi.privateKey, at, boxes, N))).toEqual(at);
    });
  });
  test("the fields said to hold no words hold none", () => {
    for (const f of NO_WORDS) expect(lifeProblem({ ...loose(), things: [{ ...loose().things[0], [f]: "Forty zebras a week" }] })).toStartWith(`things[0]: ${f}`);
  });
  test("of two with one key the first stays; a bad duty is left out and counted too, one over midnight with it; what isn't a list is not mended", () => {
    const d = loose();
    d.things[2].k = d.things[0].k; d.things.push(null); d.duties.unshift({ a: "farm" }, { a: "farm", t: "Night shift", how: "weekly", hours: [{ from: "22:00", to: "06:00" }] });
    const { list, left } = cleanLife(d);
    expect(left).toEqual(["things[2]: k: a key twice", "things[3]: not what belongs there", "duties[0]: t: missing", expect.stringMatching(/^duties\[1\]: hours: /)]);
    expect(list).toEqual(life({ things: life().things.slice(0, 2), more: 4 }));
    for (const bad of [{ things: {} }, { duties: null }, { tz: "x" }]) expect(lifeProblem(cleanLife({ ...loose(), ...bad }).list)).not.toBeNull();
  });
  test("a break becomes a space and a field with nothing in it is one left out; a line is never cut short", () => {
    const d = loose();
    d.things[0] = { ...d.things[0], about: " The north\nside  leaks. ", next: "", mine: null, guess: false, cost: undefined, choice: { ...choice(), none: " ", lacks: ["", null, " What a new\tone costs "], opts: [{ t: "Repair\tit", bad: null }, { t: "Leave it" }] } };
    const { list, left } = cleanLife(d);
    expect(left).toEqual([]);
    const t = list.things[0]!;
    expect([t.about, "next" in t, "mine" in t, t.choice!.opts, "none" in t.choice!]).toEqual(["The north side leaks.", false, false, [{ t: "Repair it" }, { t: "Leave it" }], false]);
    expect(["guess" in t, "cost" in t, t.choice!.lacks]).toEqual([false, false, ["What a new one costs"]]);
  });
  test("something nested past any depth costs only its own thing", () => {
    const deep = (n: number) => { let v: unknown = "zebra"; for (let i = 0; i < n; i++) v = i % 2 ? [v] : { t: v }; return v; };
    for (const f of ["cost", "choice", "steps", "zebra"]) {
      const d = loose(); d.things[0][f] = deep(200_000);
      expect(cleanLife(d).left).toEqual(f === "zebra" ? [] : [expect.stringMatching(new RegExp(`^things\\[0\\]: ${f}`))]);
    }
    const d = loose(); d.things[0].choice.opts[1] = deep(200_000); d.duties.push({ a: "farm", t: deep(200_000), how: "daily" });
    expect(cleanLife(d).left).toEqual(["things[0]: choice.opts[1]: not what belongs there", expect.stringMatching(/^duties\[1\]: t: /)]);
  });
  test("a mark is judged on the entry as it goes, a thing's and a duty's: off alone and named, or as it was, and a field nobody decided on goes neither way", () => {
    const bare = { ...thing(), cost: undefined, choice: undefined }, put = (t: object, d: object = {}) => cleanLife({ ...loose(), things: [{ ...bare, ...t }], duties: [{ ...duty(), ...d }] } as Loose);
    const { list: { things: [clean], duties: [chore] } } = put({});
    for (const [t, d, says] of [
      [{ shows: "all", cost: " zebra\t" }, {}, /^things\[0\]: shows: all, on one with a cost$/], [{ shows: "all", about: "\n$4\u3000a zebra" }, {}, /^things\[0\]: shows: over a currency/], [{ shows: "zebra" }, {}, /^things\[0\]: shows: /], [{ shows: " all" }, {}, /^things\[0\]: shows: /],
      [{}, { shows: "all", how: "\t\u20AC4\u00A0a zebra" }, /^duties\[0\]: shows: over a currency/], [{}, { shows: "zebra" }, /^duties\[0\]: shows: /], [{}, { shows: ["all"] }, /^duties\[0\]: shows: /],
    ] as [Record<string, string>, Record<string, string>, RegExp][]) {
      const { list, left } = put(t, d), words = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([f]) => f !== "shows").map(([f, v]) => [f, v.replace(/\s+/g, " ").trim()]));
      expect(left).toEqual([expect.stringMatching(says)]);
      expect([list.things, list.duties, list.more]).toEqual([[{ ...clean!, ...words(t) }], [{ ...chore!, ...words(d) }], 0]);
    }
    // A cost of only spaces is none, and a sum in a field that stays home is not in what goes.
    const { list, left } = put({ shows: "all", cost: " \t ", zebra: "$4" }, { shows: "all", zebra: "$4" });
    expect(left).toEqual([]);
    expect([list.things, list.duties]).toEqual([[{ ...clean!, shows: "all" }], [{ ...chore!, shows: "all" }]]);
  });
  test("a list from a newer home opens without the things this page has no word for, and counts them", async () => {
    const { pi, one, inbox, boxes } = await set(), d = loose();
    d.things[0].a = "boats"; d.things[1].who = "robot"; d.duties.push({ ...duty(), a: "boats" });
    const road = { ...LIFE, problem: () => null, known: (x: Life) => x };   // a home that knows those words
    const read = await openLife(one.privateKey, inbox, DEV, await sealed.seal(road, pi.privateKey, d, boxes, N));
    expect(read).toEqual(life({ things: life().things.slice(2), more: 3 }));
    // One duty with such a word, and nothing else.
    const e = { ...loose(), duties: [duty(), { ...duty(), a: "boats" }] };
    expect(await openLife(one.privateKey, inbox, DEV, await sealed.seal(road, pi.privateKey, e, boxes, N))).toEqual(life({ more: 1 }));
    // What is no word at all is still a fault, and home itself takes only the words it knows.
    d.things[2].when = "Zebra time";
    expect(await openLife(one.privateKey, inbox, DEV, await sealed.seal(road, pi.privateKey, d, boxes, N))).toBe("unreadable");
    expect(cleanLife(d).left).toHaveLength(4);
  });
  test("the record's own id and proof, and any field nobody decided on, are never sealed at any level", async () => {
    const d = loose();
    d.secret = "zebra"; d.duties[0].proof = "zebra";
    Object.assign(d.things[0], { id: "Z17", proof: { by: "notes: zebra" } }); d.things[0].choice.proof = "zebra"; d.things[0].choice.opts[0].proof = "zebra";
    expect(lifeProblem(d)).toBeNull();
    expect(onlyKnownLife(d)).toEqual(life());
    const { pi, one, inbox, boxes } = await set();
    expect(await openLife(one.privateKey, inbox, DEV, await sealLife(pi.privateKey, d, boxes, N))).toEqual(life());
  });
});

describe("the size", () => {
  const long = (i: number, over: Partial<Thing> = {}) => thing({ k: key(i), about: "\u{1F993}".repeat(160), can: "\u{1F993}".repeat(160), ...over });
  test("a list too long leaves the least pressing home, counted: ended first, then the farthest off; what stays keeps its order", () => {
    const kinds: Partial<Thing>[] = [{ when: "now", by: undefined, guess: undefined }, { when: "parked" }, { when: "week", by: "2027-01-09" }, { when: "week", by: "2027-01-12" }, { when: "now", end: "done", ended: "2027-01-02" }, { when: "now", end: "done", ended: "2027-01-06" }, { when: "none" }];
    const left = (n: number) => {
      const d = life({ things: [...kinds.map((o, i) => thing({ k: key(i), ...o })), ...Array.from({ length: THINGS_MAX - kinds.length + n }, (_, i) => thing({ k: key(100 + i), when: "now", by: "2027-01-07" }))], duties: [] });
      const out = fitLife({ ...d, things: d.things.map((t) => ({ k: t.k, t: t.t, a: t.a, who: t.who, when: t.when, ...(t.by ? { by: t.by } : {}), ...(t.end ? { end: t.end, ended: t.ended } : {}) })), more: 3 });
      expect([lifeProblem(out), out.more, out.things.length]).toEqual([null, 3 + n, THINGS_MAX]);
      const kept = out.things.map((t) => t.k);
      expect(kept).toEqual(d.things.map((t) => t.k).filter((k) => kept.includes(k)));
      return kinds.flatMap((_, i) => (kept.includes(key(i)) ? [] : [i]));
    };
    expect([1, 2, 3, 4, 5, 6].map((n) => left(n))).toEqual([[4], [4, 5], [1, 4, 5], [1, 4, 5, 6], [1, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6]]);
  });
  test("a list that fits is left alone; one past the bytes comes back just inside them, and one more thing would not fit", () => {
    expect(fitLife(life())).toEqual(life());
    const d = life({ things: Array.from({ length: 300 }, (_, i) => long(i)) });
    expect(lifeProblem(d)).toBe(`things: over ${LIFE_BYTES_MAX} bytes as sealed`);
    const out = fitLife(d);
    expect(lifeProblem(out)).toBeNull();
    expect(out.more).toBe(300 - out.things.length);
    expect(lifeProblem({ ...out, things: [...out.things, long(999)] })).toStartWith("things: over");
  });
  test("the tracks' notes go first, then what has ended, then whole tracks, then the rest, each from the least pressing up, and no more than it takes", () => {
    const Z = "\u{1F993}", kinds: Partial<Thing>[] = [{ when: "now", by: "2027-01-08" }, { when: "week" }, { when: "month" }, { when: "parked" }, { when: "now", end: "done", ended: "2027-01-02" }], least = [4, 3, 2, 1, 0];
    const steps: Step[] = [..."ddnllll"].map((c) => ({ t: Z.repeat(20), s: ({ d: "done", n: "now", l: "later" } as const)[c as "d"], note: Z.repeat(30) }));
    const size = (d: Life) => sealed.bodyBytes(d).length, tracks = (n: number) => kinds.map((o, i) => thing({ k: key(n + i), by: undefined, guess: undefined, ...o, steps }));
    const fill = (room: number): Life => {   // five with a full track, and plain ones up to `room` under the limit, or over it
      const d = life({ duties: [], more: 0, things: tracks(0) }), to = LIFE_BYTES_MAX - room, one = (about: string): Thing => ({ k: key(1000 + d.things.length), t: "zebra", a: "home", who: "me", when: "now", by: "2027-01-07", about });
      const big = one(Z.repeat(160)), each = size({ ...d, things: [...d.things, big] }) - size(d);
      for (let n = Math.ceil((to - 1900 - size(d)) / each); n > 0; n--) d.things.push(one(big.about!));
      for (let i = 0; i < 9; i++) d.things.push(one("z"));
      for (const t of d.things.slice(-9)) t.about = "z".repeat(1 + Math.min(159, to - size(d)));
      expect([size(d), d.things.length < THINGS_MAX]).toEqual([to, true]);
      return d;
    };
    const how = (d: Life) => { const out = fitLife(d); expect([lifeProblem(out), out.things.length]).toEqual([null, d.things.length - out.more]); return [out.more, ...d.things.slice(0, 5).map((x) => out.things.find((t) => t.k === x.k)).map((t) => (!t ? "gone" : !t.steps ? "none" : t.steps.some((s) => s.note) ? "whole" : "bare"))]; };
    const [notes, rest] = [size(life({ things: tracks(0) })) - size(life({ things: tracks(0).map((t) => lighter(t)[0]!) })), size(life({ things: tracks(0).map((t) => lighter(t)[0]!) })) - size(life({ things: tracks(0).map((t) => lighter(t)[1]!) }))].map((n) => n! / 5) as [number, number];
    const lean = tracks(0).map((t) => lighter(t)[0]!), ended = size(life({ things: lean })) - size(life({ things: lean.slice(0, 4) })), all = 5 * notes + ended;
    const want = (bare: number, none: number, gone: number) => [gone, ...kinds.map((_, i) => (least.indexOf(i) < gone ? "gone" : least.indexOf(i) < none ? "none" : least.indexOf(i) < bare ? "bare" : "whole"))];
    expect(how(fill(0))).toEqual(want(0, 0, 0));
    // The one that has ended goes before the track of any that hasn't.
    for (const [over, bare, none, gone] of [[1, 1, 0, 0], [notes, 1, 0, 0], [notes + 1, 2, 0, 0], [5 * notes, 5, 0, 0], [5 * notes + 1, 5, 0, 1], [all, 5, 0, 1], [all + 1, 5, 2, 1], [all + rest + 1, 5, 3, 1], [all + 4 * rest, 5, 5, 1], [all + 4 * rest + 1, 5, 5, 2]] as const) expect(how(fill(-over))).toEqual(want(bare, none, gone));
    const short = fitLife(fill(-all - 4 * rest)), slim = short.things.filter((t) => t.slim);   // each one without its track says so, and an older page, which can't tell, is no worse off
    expect([slim.map((t) => t.k).sort(), lifeProblem({ ...short, things: [{ ...short.things[0]!, slim: false }] })]).toEqual([tracks(0).slice(0, 4).map((t) => t.k).sort(), "things[0]: slim: not true or left out"]);
    const many = life({ duties: [], things: [...tracks(0), ...Array.from({ length: THINGS_MAX - 4 }, (_, i): Thing => ({ k: key(100 + i), t: "zebra", a: "home", who: "me", when: "now", by: "2027-01-07" }))] }), out = fitLife(many);
    expect([out.things.length, out.things.slice(0, 4)]).toEqual([THINGS_MAX, many.things.slice(0, 4)]);   // one too many costs no track
  });
  test("a list exactly as long as fits loses nothing, whatever its count", () => {
    const d = life({ more: 7, things: Array.from({ length: 100 }, (_, i) => long(i)) }), room = () => LIFE_BYTES_MAX - sealed.bodyBytes(d).length;
    const fill = (n: number) => { d.things.push({ k: key(1000 + d.things.length), t: "zebra", a: "home", who: "me", when: "now", about: "z".repeat(n) }); };
    while (room() > 700) fill(160);
    for (let i = 0; i < 3; i++) fill(1);
    for (const t of d.things.slice(-3)) t.about = "z".repeat(1 + Math.min(159, room()));
    expect(sealed.bodyBytes(d).length).toBe(LIFE_BYTES_MAX);
    expect(fitLife(d)).toEqual(d);
    expect(lifeProblem(d)).toBeNull();
  });
  test("whether home takes taps is kept, counted in the size, and never anything but true", () => {
    const d = life({ acts: true, things: Array.from({ length: 300 }, (_, i) => long(i)) }), out = fitLife(cleanLife(d).list);
    expect([out.acts, lifeProblem(out)]).toEqual([true, null]);
    expect(out.things.length).toBeLessThan(300);
    expect(onlyKnownLife(d).acts).toBe(true);
    for (const acts of [false, "yes", 1, null]) expect(lifeProblem({ ...life(), acts })).toBe("acts: not true or left out");
  });
  test("150 full things in plain letters all go", () => {
    const d = life({ things: Array.from({ length: 150 }, (_, i) => thing({ k: key(i), about: "a".repeat(160), can: "b".repeat(160), next: "c".repeat(90), mine: "d".repeat(90) })) });
    expect(fitLife(d).more).toBe(0);
  });
});

describe("the sealed parcel", () => {
  test("each added device opens it, one left out does not; changed on the way it doesn't open", async () => {
    const { pi, one, two, inbox, boxes } = await set();
    const p = await sealLife(pi.privateKey, life(), { [DEV]: boxes[DEV]! }, N);
    expect(await openLife(one.privateKey, inbox, DEV, p)).toEqual(life());
    expect(await openLife(two.privateKey, inbox, DEV2, p)).toBe("not-for-this-device");
    expect(typeof (await openLife(one.privateKey, inbox, DEV, { ...p, at: "2027-01-07T14:00:01Z" }))).toBe("string");
  });
  test("every list is one size, empty or full, inside what the site takes, and says nothing in the open", async () => {
    const { pi, inbox, boxes } = await set();
    const full = life({ things: Array.from({ length: 150 }, (_, i) => thing({ k: key(i) })), more: 40 });
    const sizes = await Promise.all([life({ things: [], duties: [] }), life(), full].map(async (d) => {
      const p = await sealLife(pi.privateKey, d, boxes, N);
      // Words with a space or a quote: 256 KB of base64 holds any short word by chance.
      expect([Buffer.from(fromBase64(p.ct)).includes("zebra barn"), /zebra barn|"more"|"things"/i.test(JSON.stringify(p))]).toEqual([false, false]);
      expect([p.at, sealed.parcelProblem(LIFE, p)]).toEqual([MADE, null]);
      return fromBase64(p.ct).length;
    }));
    expect(new Set(sizes).size).toBe(1);
    const many = Object.fromEntries(Array.from({ length: KEYS_MAX }, (_, i) => [String(i).padStart(16, "0"), inbox]));
    expect(JSON.stringify({ key_id: "k".repeat(64), sig: "s".repeat(88), parcel: await sealLife(pi.privateKey, full, many, N) }).length).toBeLessThan(LIFE_PARCEL_MAX);
  });
  test("the sender hears what was left out, even when the rest is then refused, and no error holds a word of his", async () => {
    const { pi, boxes } = await set();
    const d = loose(); d.things[0].t = "z".repeat(29);
    const heard: string[][] = [];
    await sealLife(pi.privateKey, d, boxes, N, (l) => heard.push(l));
    const e = await sealLife(pi.privateKey, { ...d, more: -1 }, boxes, N, (l) => heard.push(l)).catch((x) => String(x));
    expect(heard).toEqual([[expect.stringMatching(/^things\[0\]: t: /)], [expect.stringMatching(/^things\[0\]: t: /)]]);
    expect(e).toBe("Error: more: not a count");
  });
  test("no other page's parcel passes for it, nor it for another's", async () => {
    const { pi, one, inbox, boxes } = await set();
    expect(Object.keys(sealed.roads<sealed.Names>([CALENDAR, MAIL, LIFE]))).toEqual(["/calendar", "/mail", "/life"]);
    const p = await sealLife(pi.privateKey, life(), boxes, N);
    for (const road of [CALENDAR, MAIL]) {
      expect(sealed.parcelProblem(road, p)).not.toBeNull();
      expect(typeof (await sealed.open<unknown, string>(road as sealed.Road<unknown>, one.privateKey, inbox, DEV, { ...p, purpose: road.purpose }))).toBe("string");
      expect(sealed.uploadBytes<string>(road, p, "k")).not.toEqual(sealed.uploadBytes(LIFE, p, "k"));
    }
  });
});

describe("his workouts, beside the list", () => {
  const moves = (over: object = {}): Moves => ({ whole: "2027-01-07", next: "B", did: [{ d: "2027-01-06", n: "A", m: 41 }, { d: "2027-01-05", n: "aerobic", m: 30 }, { d: "2026-12-30", n: "old", part: true }], ...over });
  const did = (over: object) => moves({ did: [{ d: "2027-01-06", n: "A", ...over }] });
  test("they reach a device whole, and a word beside them stays home", async () => {
    const { pi, one, inbox, boxes } = await set();
    const sent = moves({ note: "zebra", did: [{ d: "2027-01-06", n: "A", m: 41, note: "zebra" }] });
    const got = await openLife(one.privateKey, inbox, DEV, await sealLife(pi.privateKey, life({ moves: sent }), boxes, N));
    expect((got as Life).moves).toEqual(moves({ did: [{ d: "2027-01-06", n: "A", m: 41 }] }));
  });
  test("a kind it doesn't know is another one: its word never leaves home, and one from a newer home costs this page nothing", async () => {
    const { pi, one, inbox, boxes } = await set();
    const sent = life({ moves: moves({ next: "zebra", did: [{ d: "2027-01-06", n: "zebra", m: 20, part: true }, { d: "2027-01-05", n: "A" }] }) });
    const read = { whole: "2027-01-07", did: [{ d: "2027-01-06", n: "other", m: 20, part: true }, { d: "2027-01-05", n: "A" }] } as Moves;
    expect(onlyKnownLife(sent).moves).toEqual(read); // what is sealed
    const newer = await sealed.seal({ ...LIFE, known: (d: Life) => d }, pi.privateKey, sent, boxes, N); // a home that knows it
    const got = (await openLife(one.privateKey, inbox, DEV, newer)) as Life;
    expect(got.moves).toEqual(read);
    expect(movesProblem(got.moves)).toBeNull();
  });
  test("one with no minutes, or too many to be true, keeps its day and loses only its minutes", async () => {
    const { pi, one, inbox, boxes } = await set();
    const days = ["2027-01-06", "2027-01-05", "2027-01-04", "2027-01-03", "2027-01-02"];
    const sent = moves({ did: [0, 301, 300, -5, 12.5].map((m, i) => ({ d: days[i], n: "A", m })) });
    const got = (await openLife(one.privateKey, inbox, DEV, await sealLife(pi.privateKey, life({ moves: sent }), boxes, N))) as Life;
    expect(got.moves).toEqual(moves({ did: days.map((d, i) => ({ d, n: "A", ...(i === 2 && { m: 300 }) })) }));
  });
  test("a list too long loses his oldest workouts first, and a thing of his only once none is left", () => {
    const many = moves({ did: Array.from({ length: 200 }, (_, i) => ({ d: new Date(Date.UTC(2027, 0, 7 - i)).toISOString().slice(0, 10), n: "A", m: 41 })) });
    const full = (i: number) => thing({ k: key(i), about: "\u{1F993}".repeat(160), can: "\u{1F993}".repeat(160) });
    const bare = fitLife(life({ things: Array.from({ length: 300 }, (_, i) => full(i)) }));
    const fits = { ...bare, things: bare.things.slice(1) }; // room for some of them, not all
    const out = fitLife({ ...fits, moves: many });
    expect([lifeProblem(out), out.things, out.more]).toEqual([null, fits.things, fits.more]);
    const kept = out.moves!.did;
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(200);
    expect(kept).toEqual(many.did.slice(0, kept.length));
    expect(lifeProblem({ ...out, moves: { ...many, did: many.did.slice(0, kept.length + 1) } })).toStartWith("things: over");
    // No room for one: no history, which isn't an empty one.
    const none = fitLife({ ...bare, things: [...bare.things, full(999)], moves: many });
    expect([lifeProblem(none), "moves" in none, none.things.length]).toEqual([null, false, bare.things.length]);
    // Too many things, with room in bytes: they take no workout with them.
    const short = Array.from({ length: THINGS_MAX + 1 }, (_, i) => ({ k: key(i), t: "Zebra", a: "farm", who: "me", when: "month" }) as Thing);
    const count = fitLife(life({ things: short, moves: many }));
    expect([count.things.length, count.moves]).toEqual([THINGS_MAX, many]);
  });
  test("his money goes before his workouts, and his workouts before a word of any track", () => {
    const Z = "\u{1F993}", size = (d: Life) => sealed.bodyBytes(onlyKnownLife(d)).length;
    const steps: Step[] = (["done", "now", "later"] as const).map((s) => ({ t: "zebra", s, note: Z.repeat(30) }));
    const many = moves({ did: Array.from({ length: 200 }, (_, i) => ({ d: new Date(Date.UTC(2027, 0, 7 - i)).toISOString().slice(0, 10), n: "A", m: 41 })) });
    const money = { at: "2027-01-05", in: [], bills: Array.from({ length: 20 }, (_, i) => ({ t: `Zebra ${i}`, amount: 30, per: "month", kind: "other", sure: "seen", seen: "2026-12-20" }) as const), owed: [], coming: [], missing: [] };
    const d = life({ duties: [], more: 0, things: [] });
    while (LIFE_BYTES_MAX - size(d) > 4000) d.things.push(thing({ k: key(d.things.length), steps, about: Z.repeat(20) }));
    const say = (x: Life) => { const { list } = cleanLife(x), out = fitLife(list); return [lifeProblem(out), "money" in out, out.moves?.did.length ?? 0, out.things.length, JSON.stringify(out.things) === JSON.stringify(list.things)]; };
    const all = { ...d, moves: many }, [, , some] = say(all);
    expect(say(all)).toEqual([null, false, some, d.things.length, true]);
    expect([(some as number) > 0, (some as number) < 200]).toEqual([true, true]);
    expect(say({ ...all, money })).toEqual(say(all)); // it costs no workout
    expect(say({ ...d, things: d.things.slice(5), money })).toEqual([null, true, 0, d.things.length - 5, true]); // with room, it is there
    while (size(d) <= LIFE_BYTES_MAX) d.things.push(thing({ k: key(d.things.length), steps, about: Z.repeat(20) }));
    const out = fitLife(cleanLife({ ...d, moves: many, money }).list);
    expect(["money" in out, "moves" in out, out.things.length, out.things.every((t) => t.steps?.length === 3)]).toEqual([false, false, d.things.length, true]); // then notes, and no thing or track
    expect(out.things.some((t) => t.steps!.every((s) => !s.note))).toBe(true);
  });
  test("bad ones are named by place, left out, and never cost him the list", async () => {
    const { pi, one, inbox, boxes } = await set();
    const bad: [string, unknown][] = [["not what", "zebra"], ["whole:", moves({ whole: "zebra" })], ["next:", moves({ next: 7 })], ["did:", moves({ did: Array(201).fill({ d: "2027-01-06", n: "A" }) })], ["did[0]: n:", did({ n: 7 })], ["did[0]: n:", did({ n: undefined })], ["did[0]: d:", did({ d: "zebra" })], ["did[0]: m:", did({ m: "41" })], ["did[0]: part:", did({ part: false })]];
    for (const [where, m] of bad) {
      expect(movesProblem(m)).toStartWith(where);
      let left: string[] = [];
      const got = (await openLife(one.privateKey, inbox, DEV, await sealLife(pi.privateKey, life({ moves: m as Moves }), boxes, N, (l) => (left = l)))) as Life;
      expect(left).toHaveLength(1);
      expect(left[0]).toStartWith(`moves: ${where}`);
      expect(left[0]).not.toContain("zebra");
      expect(got.things).toHaveLength(life().things.length);
      expect("moves" in got).toBe(false);
    }
  });
});

describe("where he finds what his step needs", () => {
  const put = (where: unknown): Life => ({ v: 1, made: "2026-11-11T15:00:00Z", tz: "America/New_York", things: [{ k: "A".repeat(22), t: "Order the feed", a: "farm", who: "me", when: "now", where } as Thing], duties: [], more: 0 });
  const GOOD = ["https://shop.example", "https://a.shop.example/cart?a=1&b=2#top", "https://mail.example/mail/u/0/#drafts", "https://wiki.example/wiki/Help:Home?at=10:30", "https://t.co.example/a",
    "https://SHOP.example/A", "https://maps.example/@40.1,-73.2,15z", "https://video.example/@zebra", "https://code.example/zebra@18.2.0/index.js", "https://shop.example/$40?who='me'", "https://shop.example/xn--a", "https://a-b.shop.example", "HTTPS://shop.example/A", "https://maps.example/maps/dir//Place+One/@40.1,-73.2", "https://maps.example/maps/dir//40.12,-73.45", "https://shop.example/a//", "https://shop.example/docs//index.html", "https://shop.example/files/%2Freport.pdf", "https://shop.example/a///other.example/b", "https://shop.example/caf%C3%A9/a@1", "https://shop.example//index.html", "https://files.example/pkg@1.2.3%C2%A0notes.pdf", "https://files.example/logo@2x%E2%80%93dark.png", "https://files.example/a%2Fb..c/.well-known/...", "https://shop.example/?q=50%&r=%E9", "https://shop.example/?p=../a", "https://shop.example/%D0%B5/?q=a//%D0%B5", "https://shop.example/?f[0]=a|b", "https://notbit.ly/a", `https://${"a".repeat(63)}.example`, `https://${"a.".repeat(123)}example`];
  const BAD = ["http://shop.example", "javascript:alert(1)", "https://me@shop.example", "https://shop.example:8080/", "https://xn--shp-example.example/", "https://a.XN--shp.example/", "https://a.xn--shp", "https://-a.example", "https://a-.example", "https://a..example", `https://${"a".repeat(64)}.example`, `https://${"a.".repeat(124)}example`, "https://10.0.0.1/", "https://shop", "https://shop.example/a b", "https://shop.example/\"x", `https://shop.example/${"a".repeat(300)}`,
    "https://shop.example/?who=me%40mail.example", "https://shop.example/?who=me%2540mail.example", "https://shop.example/u/me@mail.example", "https://shop.example/?who=m%65%40mail%2Eexample", "https://shop.example/?who=me%40m%C3%BCll.example", "https://shop.example/?who=me%2540m%25C3%25BCll.example", "https://shop.example/u/me@mail%E3%80%82example", // a mail address in it
    "https://go.example/?u=https://other.example", "https://go.example/?u=https%3A%2F%2Fother.example", "https://go.example/?u=//other.example", "https://go.example/?u=%2f%2fother.example", "https://go.example/?u=www.other.example", "https://go.example//other.example/b", "https://go.example/%2F/other.example", "https://go.example/a?u=b#//other.example", "https://go.example/?u=//me:pw@other.example", "https://go.example/?u=//10.0.0.1/", "https://go.example/?u=//[::1]/", "https://go.example/?u=//localhost/", "https://go.example/?u=%0A//other.example", "https://go.example/a/ftp://other", "https://go.example/a/..//127.0.0.1/admin", "https://go.example/a/%2E%2E//127.0.0.1/admin", "https://go.example/.//other.example", "https://bit.ly/abc", "https://t.co", "HTTPS://BIT.LY/a", "https://go.bitly.com/a", ...SHORTENERS.flatMap((h) => [`https://${h}/a`, `https://www.${h}/a`]), // opens somewhere else
    "https://printer.local/", "https://box.home.arpa/a", "https://nas.lan"]; // on a network at home
  test("an https address with a plain host is one, and nothing else is", () => {
    for (const s of GOOD) expect([s, isLink(s)]).toEqual([s, true]);
    for (const s of BAD) expect([s, isLink(s)]).toEqual([s, false]);
  });
  // Every address one of these could carry, in every place it can stand, written in every way a browser or the other side undoes.
  const once = (s: string) => [...new TextEncoder().encode(s)].map((b) => `%${b.toString(16).padStart(2, "0")}`).join("");
  const again = (s: string) => s.replaceAll("%", "%25"), halves = (s: string) => s.replace(/%(.)/g, (_, c: string) => `%${once(c)}`);
  test("a carried address is refused wherever it stands and however it is written, and an ordinary one isn't", () => {
    const hosts = ["other.example", "OTHER.example:80", "me:pw@other.example", "a&b@other.example", "10.0.0.1", "127.1", "0", "2130706433", "0x7f000001", "[::1]", "localhost", "me:pw@localhost", "me@[::1]", "xn--a.xn--p1ai", "b\u00fccher.example", "other.\u0440\u0444", "other\u3002example", "\uff4fther\uff0eexample", "other.\u00adexample"];
    const bad = [...hosts.flatMap((h) => [`//${h}`, `\\\\${h}`, `/\\${h}/a`, `https://${h}`, `ftp://${h}/a`]), "https:/other.example", "https:other.example", "ftp:other.example", "wss:/other.example"];
    const passed: string[] = [];
    let n = 0;
    for (const b of bad) for (const at of ["", "/", "/go/", "/?u=", "/go?", "/go?a=1&u=", "/go#", "/go#a=", "?u="]) for (const before of ["", "/a/..", "/./", "x/../", "\n", "\t ", "\0", "\u0085", "\u2028", " "]) {
      // Two slashes alone hand nothing on in the middle of a path. After a place that goes up they do, and that is refused.
      if (at === "/go/" && !/^\w+:/.test(b) && (before === "" || before === " ")) continue;
      for (const how of [(s: string) => s, once, (s: string) => again(once(s)), (s: string) => halves(once(s))]) {
        const raw = how(before + b), s = `https://go.example${!at && !/^[/?#]/.test(raw) ? "/" : at}${raw}`;
        n++;
        if (isLink(s)) passed.push(s);
      }
    }
    expect([n > 20_000, passed.length, passed.slice(0, 5)]).toEqual([true, 0, []]);
  });
  test("one a browser would read another way is refused: nothing but the case of its host and a first slash may differ", () => {
    const [up, here] = [["..", "%2E%2e", ".%2e", "%252e%252e"], [".", "%2e", "%252E"]];
    for (const dots of [...up, ...here]) for (const s of [`/a/${dots}//127.0.0.1/admin`, `/${dots}//other.example`, `/a/${dots}/b`, `/a/${dots}`, `/${dots}?a=1`]) expect([s, isLink(`https://shop.example${s}`)]).toEqual([s, false]);
    for (const s of GOOD) expect(new URL(s).href.replaceAll("%27", "'").toLowerCase().replace(/^(https:\/\/[^/?#]+)\//, "$1")).toBe(s.toLowerCase().replace(/^(https:\/\/[^/?#]+)\//, "$1"));
  });
  test("one to three, of addresses and plain words; an empty one is none", () => {
    for (const w of [GOOD.slice(0, 3), ["in your Gmail drafts"]]) expect([cleanLife(put(w)).left, lifeProblem(put(w))]).toEqual([[], null]);
    expect(cleanLife(put([" in the\nshed ", "", null])).list.things[0]!.where).toEqual(["in the shed"]);
    expect("where" in cleanLife(put([])).list.things[0]!).toBe(false);
  });
  test("an unsound one goes alone, at home and on a page whose home sent it: the thing stays, and a tap signs it as it came", () => {
    const gone = (w: unknown, kept: string[] | undefined, says: RegExp) => {
      const { list, left } = cleanLife(put(w));
      expect([list.things.length, list.things[0]!.where, list.more, left, lifeProblem(list)]).toEqual([1, kept, 0, [expect.stringMatching(says)], null]);
      expect(LIFE.problem(put(w))).toBeNull();
      const got = LIFE.known(put(w)).things[0]!;
      expect([got.t, got.where, asItCame(got).where]).toEqual(["Order the feed", kept, w]);
    };
    // The sound ones stay, in their order, and each that isn't is named.
    for (const s of BAD) gone([GOOD[0], s, "in the shed"], [GOOD[0]!, "in the shed"], /^things\[0\]: where\[1\]: /);
    gone(["https:1", "https: in the shed", 7, GOOD[1]], [GOOD[1]!], /where\[0\].*where\[1\].*where\[2\]/);
    for (const w of [...BAD.map((s) => [s]), "in the shed", GOOD.slice(0, 4), [7], ["a".repeat(61)]]) gone(w, undefined, /^things\[0\]: where: /);
  });
  test("so does an option's day or whose it is: the option stays with all else it says", () => {
    const choice = { q: "Which?", opts: [{ t: "Red", day: "2026-12-01", who: "cain", good: "Lasts" }, { t: "Blue", day: true, who: "me" }] };
    const d = put([GOOD[0]]), sent: Life = JSON.parse(JSON.stringify({ ...d, things: [{ ...d.things[0]!, choice }] })), plain = { q: "Which?", opts: [{ t: "Red", good: "Lasts" }, choice.opts[1]!] };
    const { list, left } = cleanLife(sent);
    expect([list.things[0]!.choice, left.length]).toEqual([plain, 1]);
    expect(left[0]).toMatch(/opts\[0\]: day: .*opts\[0\]: who: /);
    expect(LIFE.problem(sent)).toBeNull();
    const got = LIFE.known(sent).things[0]!;
    expect([got.choice, asItCame(got).choice]).toEqual([plain, choice]);
  });
});

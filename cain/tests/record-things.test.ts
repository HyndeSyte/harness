// His open things (state/life.json) in step with the record: the thing op, the ends, and what a request leaves owed.
// Every item and thing here is invented.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MAX_BYTES, owedThings, parseRequest, plan, thingsText, type Request, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { thingHash } from "../rootfs/opt/cain/record/things.ts";
import { blobSha, cycle } from "../rootfs/opt/cain/record/main.ts";
import { stamped, unstale } from "../rootfs/opt/cain/record/marks.ts";
import { A, PENDING, T0, cleanEnv, rig, sh } from "./rig.ts";

const P = "state/PENDING.md", S = "state/surface.md", L = "state/later.md", F = "state/life.json";
const line = (id: string, area = "home") => `| ${id} | ${area} |  | A thing of his | Being built now. |  | It works. | cain |  | 2026-11-10T12:00:00.000Z |\n`;
const LINES = "# Surface lines\n\n| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|---|---|---|---|---|---|---|---|---|---|\n"
  + line("P11") + line("P33", "dock") + line("P44");
const LATER = "# Later\n\n| Id | Area | Title | Asked | Written |\n|---|---|---|---|---|\n| L001 | farm | Paint the shed |  | 2026-10-01 |\n| L002 | dock | A tool |  | 2026-10-01 |\n| L003 | home | New shelves |  | 2026-10-01 |\n";
const thing = (id: string, more = {}) => ({ id, t: "Fix the gate", a: "home", who: "cain", when: "week", proof: "note 12", ...more });
const THINGS = [thing("P11"), thing("P44", { who: "wait", whom: "the county", by: "2026-12-01", guess: true }), thing("L001", { when: "parked" }), thing("L003", { when: "parked" }), thing("N7")];
const life = (things: unknown[] = THINGS, more = {}) => JSON.stringify({ tz: "America/New_York", things, duties: [{ a: "farm", t: "Chores", how: "twice a day" }], ...more }, null, 1) + "\n";
const FILES: Record<string, string> = { [P]: PENDING, [S]: LINES, [L]: LATER, [F]: life() };
const GOOD = { t: "Porch light", a: "home", who: "cain", when: "week" };
const LINE = { Area: "home", Title: "Fix the porch light", Status: "The part is ordered.", Done: "The light comes on.", Move: "cain" };
const run = (ops: unknown[], files: Record<string, string | undefined> = FILES, from = "cain") => {
  const { req, error } = parseRequest(JSON.stringify({ id: "things-1", from, kind: "change", summary: "s", ops }));
  if (error) return { state: "rejected", reason: error } as any;
  const tree: Tree = { read: (p) => files[p] ?? null, sha: (p) => (files[p] !== undefined ? blobSha(files[p]!) : null) };
  return plan(req as Request, tree, { at: T0 }) as any;
};
const day = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/New_York" }).format(T0);
const kept = (out: any) => Object.fromEntries(JSON.parse(out.writes.get(F)).things.map((t: any) => [t.id, t]));
const add = (item: string) => ({ op: "row-add", item, cells: { Item: "Porch light", Who: "Cain" } });
const close = (item: string) => ({ op: "row-close", item, evidence: "it works" });
const set = (item: string, set: unknown, more = {}) => ({ op: "thing", item, set, ...more });
const put = (path: string, content: string, was: string | null = FILES[path]) => ({ op: "put", path, content, base: was === null ? "new" : blobSha(was) });
const without = (id: string) => LATER.replace(new RegExp(`\\| ${id} .*\\n`), "");

describe("what ends an item ends its thing", () => {
  test("a closed row, in the same request, and nothing else in the file moves", () => {
    const out = run([close("P11")]);
    expect(out).toMatchObject({ state: "ok" });
    expect(out.things).toBeUndefined();
    expect(out.writes.get(F)).toBe(life([thing("P11", { end: "done", ended: day, moved: day }), ...THINGS.slice(1)]));
  });
  test("and his money beside the list stays to the letter", () => {
    const money = { at: "2026-11-01", bills: [{ t: "Zebra feed", amount: 40.25 }] };
    const out = run([set("P44", { when: "month" })], { ...FILES, [F]: life(THINGS, { money }) });
    expect(out.state).toBe("ok");
    expect(JSON.parse(out.writes.get(F)).money).toEqual(money);
  });
  test("a row taken out of later.md, and only that one; a row edited there ends nothing", () => {
    const out = run([put(L, without("L001"))]);
    expect(kept(out).L001).toMatchObject({ end: "done", ended: day, proof: "note 12" });
    expect(kept(out).L003.end).toBeUndefined();
    expect(run([put(L, LATER.replace("Paint the shed", "Paint it"))]).writes.has(F)).toBe(false);
  });
  test("let go, when the request says so, and never open again in the request that closes it", () => {
    expect(kept(run([set("P11", { end: "gone" }), close("P11")])).P11).toMatchObject({ end: "gone", ended: day });
    expect(kept(run([set("P11", { when: "now" }), close("P11")])).P11).toMatchObject({ end: "done", when: "now" });
    const gone = { ...FILES, [F]: life([thing("P11", { end: "gone", ended: "2026-10-02" }), ...THINGS.slice(1)]) };
    expect(run([close("P11")], gone).writes.has(F)).toBe(false);
  });
  test("an end for an item that never had a thing is dropped, said, and the rest lands", () => {
    const none = { ...FILES, [F]: life(THINGS.slice(1)) };
    for (const ops of [[close("P11"), set("P11", { end: "gone" })], [set("p11", { end: "gone" }), close("P11")]]) {
      const out = run([...ops, set("P44", { when: "now" })], none);
      expect(out).toMatchObject({ state: "ok", note: "P11: no thing to end" });
      expect(out.things).toBeUndefined();
      expect(out.writes.get(P)).toContain("it works");
      expect(kept(out).P44.when).toBe("now");
      expect(kept(out).P11).toBeUndefined();
    }
    const later = { ...FILES, [F]: life(THINGS.filter((t) => t.id !== "L001")) };
    expect(run([put(L, without("L001")), set("L001", { end: "gone" })], later)).toMatchObject({ state: "ok", note: "L001: no thing to end" });
    // Only an end, and only beside what closes it: anything else about no item is still refused.
    expect(run([close("P11"), set("P11", { when: "now" })], none).state).toBe("rejected");
    const both = run([close("P11"), set("P11", { end: "gone", when: "now" })], none);
    expect(both.state).toBe("rejected");
    expect(both.reason).toStartWith("thing P11: it is neither an open item");
    expect(run([close("P44"), set("P99", { end: "gone" })]).state).toBe("rejected");
  });
  test("one put off keeps its id or takes a new one, and one started too: never shown as done", () => {
    const off = PENDING.replace(/\| P44 .*\n/, ""), L044 = LATER + "| P44 | home | Fix the gate |  | 2026-11-10 |\n";
    const same = run([put(P, off), put(L, L044), set("P44", { when: "parked" })], FILES);
    expect(same).toMatchObject({ state: "ok" });
    expect(same.things).toBeUndefined();
    expect(kept(same).P44).toMatchObject({ when: "parked", by: "2026-12-01" });
    const start = run([add("P50"), { op: "line", item: "P50", set: LINE }, put(L, without("L001")), set("P50", { when: "now" }, { was: "l001" })]);
    expect(start).toMatchObject({ state: "ok" });
    expect(start.things).toBeUndefined();
    expect(kept(start).L001).toBeUndefined();
    expect(kept(start).P50).toMatchObject({ t: "Fix the gate", when: "now", proof: "note 12" });
    expect(run([set("P44", { when: "now" }, { was: "L001" })]).reason).toContain("it has a thing already");
    expect(run([add("P50"), set("P50", { when: "now" }, { was: "L009" })]).reason).toBe("thing P50: L009 has no thing");
  });
  test("a thing op that ends one put off takes its row out; one on an open row leaves the row, and names it", () => {
    const out = run([set("L003", { end: "gone" })]);
    expect(out.writes.get(L)).toBe(without("L003"));
    expect(kept(out).L003).toMatchObject({ end: "gone", ended: day });
    expect(out.things).toBeUndefined();
    const open = run([set("P11", { end: "done" })]);
    expect(open.writes.has(P)).toBe(false);
    expect(open.things).toEqual({ count: 1, items: ["P11"] });
  });
  test("so is one with only its proof beside it; any other field with it still asks for a thing", () => {
    const none = { ...FILES, [F]: life(THINGS.slice(1)) }, to = (more: object) => run([close("P11"), set("P11", { end: "gone", ...more }), set("P44", { when: "now" })], none);
    expect(to({ proof: "note 14" })).toMatchObject({ state: "ok", note: "P11: no thing to end" });
    expect(to({ next: "Call" })).toMatchObject({ state: "rejected" });
  });
  test("lists that can't be read end nothing", () => {
    expect(run([put(L, "# Later\n\nmoved\n")])).toMatchObject({ state: "ok" });
    expect(run([put(L, "# Later\n\nmoved\n")]).writes.has(F)).toBe(false);
  });
});

describe("owed, and named, never stopped", () => {
  test("a new item outside Dry dock with no thing; none for Dry dock, or with its thing", () => {
    const row = (area: string) => [add("P50"), { op: "line", item: "P50", set: { ...LINE, Area: area } }];
    expect(run(row("home"))).toMatchObject({ state: "ok", things: { count: 1, items: ["P50"] } });
    expect(run(row("dock")).things).toBeUndefined();
    expect(run([...row("home"), set("P50", GOOD)]).things).toBeUndefined();
    expect(run([put(L, LATER + "| L004 | home | A lamp |  | 2026-11-10 |\n| L005 | dock | A tool |  | 2026-11-10 |\n")]).things).toEqual({ count: 1, items: ["L004"] });
  });
  test("one brought back or put off whose thing says otherwise", () => {
    const closed = PENDING.replace(/\| P44 .*\n/, ""), ended = life([THINGS[0], thing("P44", { end: "done", ended: "2026-11-01" }), ...THINGS.slice(2)]);
    expect(run([put(P, PENDING, closed)], { ...FILES, [P]: closed, [F]: ended }).things).toEqual({ count: 1, items: ["P44"] });
    expect(run([put(P, closed), put(L, LATER + "| P44 | home | It |  | 2026-11-10 |\n")]).things).toEqual({ count: 1, items: ["P44"] });
    expect(run([set("L001", { when: "now" })]).things).toEqual({ count: 1, items: ["L001"] });
  });
  test("a request is told only what it did; the check-in is told all of it, with a fault of the file", () => {
    const files = { ...FILES, [F]: life([thing("P44"), thing("L001", { when: "parked" }), thing("P90"), thing("N7")]) };
    expect(run([{ op: "note", item: "P44", text: "x" }], files).things).toBeUndefined();
    expect(run([close("P44")], files).things).toBeUndefined();
    const all = (text: string | null) => owedThings(text, PENDING, LINES, LATER, T0);
    expect(all(files[F])).toEqual({ count: 3, items: ["P11", "L003", "P90"] });
    expect(all(life())).toBeNull();
    expect(all(null)).toBeNull();
    expect(all(life([...THINGS, thing("N8", { t: "x".repeat(40) })]))).toEqual({ count: 0, items: [], why: "things[5]: t: not one plain line of at most 28 characters with no link or address" });
    // Two rows there with no id are two, whatever is in the last.
    const two = LATER.replace("| L001 |", "|  |").replace("| L002 | dock |", "|  | dock |").replace("| L003 |", "|  |");
    expect(owedThings(life(), PENDING, LINES, two, T0)?.why).toEndWith(`no item id on line ${[1, 3].map((n) => two.split("\n").findIndex((l) => l.startsWith("|  |")) + n).join(", ")}`);
    // Words where an id belongs, in any of the lists, are named by none of them.
    const words = life([...THINGS, thing("a secret plan"), thing("N8", { secret: 1 })]), good = life(THINGS);
    const row = PENDING.replace("| P11 |", "| a secret row |"), shed = LATER.replace("| L001 |", "| a secret shed |");
    // Each by itself, so one that is caught can't hide another, then all three.
    for (const [list, pending, later, says] of [[words, PENDING, LATER, "things[5]: id: not one"], [good, row, LATER, "P11"], [good, PENDING, shed, "state/later.md: no item id on line 5"], [words, row, shed, "things[5]: id: not one"]] as const) {
      const told = JSON.stringify(owedThings(list, pending, LINES, later, T0));
      expect(told).toContain(says);
      expect(told.toLowerCase()).not.toContain("secret");
    }
    const bad = LATER.replace("| L001 |", "| |").replace("| L002 |", "| a tool |");   // Dry dock owes nothing, so nothing is said
    expect(thingsText(owedThings(life([THINGS[0], THINGS[1], THINGS[3]]), PENDING, LINES, bad, T0)!)).toBe("state/later.md: no item id on line 5");
    expect(all("{ not json")).toEqual({ count: 0, items: [], why: "not JSON" });
  });
});

describe("the thing op", () => {
  test("changes the fields named and nothing else; null takes one out, with what stands only beside it", () => {
    const out = run([set("p44", { who: "me", by: null, about: "The gate by the road." })]);
    expect(out.writes.get(F)).toBe(life([THINGS[0], { ...thing("P44"), who: "me", about: "The gate by the road.", moved: day }, ...THINGS.slice(2)]));
    expect(kept(run([set("P11", { about: "The gate." })])).P11.moved).toBeUndefined();   // words, not a move
    const ended = { ...FILES, [F]: life([thing("N7", { end: "done", ended: "2026-11-01" })]) };
    expect(kept(run([set("N7", { end: null })], ended)).N7).toEqual({ ...thing("N7"), moved: day });
    expect(run([set("P11", { when: "week" })])).toMatchObject({ state: "rejected", reason: "changes nothing" });
  });
  test("a track whose step says another has the move is no reason to refuse, and stays as it was written", () => {
    const steps = [{ t: "Ask the maker", s: "done" }, { t: "They cut it", s: "now", who: "wait" }, { t: "Hang it", s: "later" }];
    expect(kept(run([set("P11", { who: "me", next: "They cut it", steps })])).P11).toMatchObject({ who: "me", steps });
  });
  test("with a base, changes the thing only as it was read, and never says done of one it couldn't write", () => {
    const p44 = THINGS[1], base = thingHash(p44), done = { end: "done" };
    expect(run([set("P44", done, { base })])).toMatchObject({ state: "ok" });
    // The hash is of the thing, not of how the file lays it out; one word changed in it, `proof` too, is another thing.
    expect(thingHash(Object.fromEntries(Object.entries(p44).reverse()))).toBe(base);
    for (const now of [{ ...p44, next: "Call" }, { ...p44, proof: "note 13" }]) {
      const out = run([set("P44", done, { base })], { ...FILES, [F]: life([now]) });
      expect(out).toMatchObject({ state: "conflict", reason: "thing P44: it changed since it was read" });
    }
    expect(run([set("P44", done, { base })], { ...FILES, [F]: life([]) }).state).toBe("conflict");
    for (const file of [undefined, "{"]) expect(run([set("P44", done, { base })], { ...FILES, [F]: file }).state).toBe("rejected");
    // A mark that is off is no change to it: the hash of the thing as read is the one the keeper compares.
    const stale = { ...stamped({ ...p44, shows: "all" }), t: "Something else" };
    expect(thingHash(stale)).toBe(thingHash(unstale(stale)));
    expect(run([set("P44", done, { base: thingHash(stale) })], { ...FILES, [F]: life(THINGS.map((x) => (x.id === "P44" ? stale : x))) }).state).toBe("ok");
    for (const bad of [set("P44", done, { base: "x" }), { op: "thing", new: GOOD, base }, { op: "thing", new: GOOD, over: GOOD }]) expect(run([bad]).state).toBe("rejected");
  });
  test("a thing that takes a new id is held to its base under the one it had", () => {
    const base = thingHash(THINGS[2]), files = { ...FILES, [P]: PENDING, [F]: life(THINGS.filter((t) => t.id !== "P11")) };
    const out = run([set("P11", { when: "now" }, { was: "L001", base })], files);
    expect(out).toMatchObject({ state: "ok" });
    expect(kept(out).P11).toMatchObject({ when: "now", proof: "note 12" });
    expect(run([set("P11", { when: "now" }, { was: "L001", base: thingHash(THINGS[1]) })], files)).toMatchObject({ state: "conflict", reason: "thing P11: it changed since it was read" });
    expect(run([set("P11", { when: "now" }, { base })], files)).toMatchObject({ state: "conflict", reason: "thing P11: it isn't in the list" });
  });
  test("an N id is given once: one that took a new id, or was taken out by hand, never lends it to another", () => {
    const add2 = { op: "thing", new: GOOD }, next = (out: any) => run([add2], { ...FILES, [F]: out.writes.get(F) }).made;
    const moved = run([add("P60"), set("P60", { who: "cain" }, { was: "N7" })]);
    expect(JSON.parse(moved.writes.get(F)).last).toBe(7);
    expect(next(moved)).toEqual(["N8"]);
    const byHand = run([put(F, life(THINGS.slice(0, 4)))]);
    expect(next(byHand)).toEqual(["N8"]);
    expect(run([set("N7", { end: "done" })]).writes.get(F)).not.toContain('"last"');   // still there to see
    for (const last of [-1, "9", 1.5]) expect(run([put(F, life(THINGS, { last }))])).toMatchObject({ state: "rejected", reason: `${F}: last: not a count` });
  });
  test("one put off that a request ends and brings back keeps its row", () => {
    const back = run([set("L001", { end: "done" }), set("L001", { end: null, when: "parked" })]);
    expect(back).toMatchObject({ state: "ok" });
    expect(back.writes.has(L)).toBe(false);
    const on = run([add("P60"), set("L001", { end: "done" }), set("P60", { end: null }, { was: "L001" })]);
    expect(on).toMatchObject({ state: "ok", things: { items: ["L001"] } });
    expect(on.writes.has(L)).toBe(false);
  });
  test("an id the list has twice is changed by nobody's guess, and still ends with its row", () => {
    const files = { ...FILES, [F]: life([...THINGS, thing("p11", { when: "now" })]) };
    expect(run([set("P11", { who: "me" })], files)).toMatchObject({ state: "rejected", reason: "thing P11: the list has it twice" });
    expect(kept(run([close("P11")], files))).toMatchObject({ P11: { end: "done" }, p11: { end: "done" } });
  });
  test("id is item by another name; new makes one with no item, named in the answer", () => {
    expect(kept(run([{ op: "thing", id: "P11", set: { when: "now" } }])).P11.when).toBe("now");
    const out = run([{ op: "thing", new: GOOD }, { op: "thing", new: { ...GOOD, proof: "his words" } }]);
    expect(out.made).toEqual(["N8", "N9"]);
    expect(kept(out).N9).toEqual({ id: "N9", ...GOOD, proof: "his words", moved: day });
  });
  const NO_OVER = "P11 (shows came without over, the words as read)", OTHER = "P11 (it has other words now than over says: read it again)";
  test("a mark never lands on words its writer didn't read: another's change first, then the older mark", () => {
    const read = { t: "Fix the gate", next: "Call them" }, start = { ...FILES, [F]: life([thing("P11", { next: "Call them" }), ...THINGS.slice(1)]) };
    const then = (s: object) => ({ ...FILES, [F]: run([set("P11", s)], start).writes.get(F) as string });
    const mark = (s: object, over: unknown, files: Record<string, string> = start) => { const out = run([set("P11", { when: "now", ...s }, { over })], files), t = kept(out).P11; expect([out.state, t.when]).toEqual(["ok", "now"]); return [t.shows, out.unmarked?.[0]]; };
    const no = [undefined, OTHER], all = ["all", undefined], name = ["name", undefined];
    for (const b of [{ about: "Forty a week." }, { next: "Pay forty" }, { next: null }, { cost: "forty" }, { choice: { q: "Forty?", opts: [{ t: "Yes" }, { t: "No" }] } }]) {
      expect(mark({ shows: "all" }, read, then(b))).toEqual(no);
      expect(mark({ shows: "name" }, read, then(b))).toEqual(name);
    }
    for (const shows of ["all", "name"]) {
      expect(mark({ shows }, read, then({ t: "Forty a week" }))).toEqual(no);
      expect(mark({ shows }, undefined)).toEqual([undefined, NO_OVER]);
      expect(mark({ shows }, {})).toEqual(no);
    }
    // In any order; what holds no words isn't compared; the op's own words count as read.
    expect(mark({ shows: "all" }, { next: "Call them", when: "month", t: "Fix the gate" }, then({ by: "2026-12-01" }))).toEqual(all);
    expect(mark({ shows: "all", next: "Go", about: "A gate." }, read, then({ next: "Pay forty" }))).toEqual(all);
    expect(mark({ shows: "all", next: null }, read)).toEqual(all);
    expect(mark({ shows: "name" }, { t: "Fix the gate" })).toEqual(name);
    expect(mark({ shows: null }, undefined)).toEqual([undefined, "P11"]);
    // Nothing else in the op: the outcome still says why.
    expect(run([set("P11", { shows: "all" }, { over: read })], then({ next: "Pay forty" }))).toMatchObject({ state: "rejected", reason: `changes nothing; no mark (shows): ${OTHER}` });
    // Two ops in one request: the second is over what the first leaves. One under a new id: over the thing it had.
    const two = (over: object) => { const out = run([set("P11", { next: "Go" }), set("P11", { shows: "all" }, { over })], start); return [kept(out).P11.shows, out.unmarked?.[0]]; };
    expect([two({ ...read, next: "Go" }), two(read)]).toEqual([all, no]);
    const moved = (over?: object) => { const out = run([add("P50"), set("P50", { shows: "all" }, { was: "N7", over })]); return [kept(out).P50.shows, out.unmarked?.[0]]; };
    expect([moved({ t: "Fix the gate" }), moved({ t: "Fix it" }), moved()]).toEqual([all, [undefined, OTHER.replace("P11", "P50")], [undefined, NO_OVER.replace("P11", "P50")]]);
    // No thing yet: every word is in the op.
    expect(kept(run([add("P50"), set("P50", { ...GOOD, shows: "all" })])).P50.shows).toBe("all");
    const why = (o: object) => { const out = run([{ op: "thing", item: "P11", set: { shows: "all" }, ...o }]); return [out.state, out.reason]; };
    expect(why({ over: { t: "x", zebra: "x" } })).toEqual(["rejected", "thing P11: field 2 of over isn't one a thing has"]);
    for (const o of [{ over: "x" }, { over: null }, { over: ["x"] }, { set: { t: "x" }, over: { t: "x" } }]) expect(why(o)).toEqual(["rejected", "thing P11: over is the thing's words as read, and goes with shows or steps in set"]);
  });
  test("a mark stands only for the words it was set over, and the outcome names what has none", () => {
    const choice = { q: "Now?", opts: [{ t: "Yes" }, { t: "No" }] };
    const at = (more: object) => ({ ...FILES, [F]: life([stamped(thing("P11", more)), ...THINGS.slice(1)]) });
    const all = at({ shows: "all", about: "A gate.", choice });
    const over = { t: "Fix the gate", about: "A gate.", choice };
    const after = (s: object, files: Record<string, string> = all) => { const out = run([set("P11", s, "shows" in s ? { over } : {})], files); expect(out.reason).toBeUndefined(); return [kept(out).P11.shows, out.unmarked]; };
    for (const s of [{ when: "now" }, { by: "2026-12-01" }, { end: "done" }, { proof: "note 13" }, { a: "farm" }, { about: "A gate.", choice, when: "now" }]) expect(after(s)).toEqual(["all", undefined]);
    // Any field of words, a cost, one taken out and a word deep in a choice too.
    for (const s of [{ t: "Fix it" }, { about: "Two gates." }, { about: null }, { next: "Go" }, { mine: "Go" }, { can: "Go" }, { cost: "a lot" }, { time: "a day" }, { ends: "It shuts" }, { from: "your note" }, { who: "wait", whom: "Them" }, { choice: null }, { choice: { ...choice, opts: [{ t: "Yes", bad: "Slow" }, { t: "No" }] } }]) {
      expect(after(s)).toEqual([undefined, ["P11"]]);
      if (!("cost" in s)) expect(after({ ...s, shows: "all" })).toEqual(["all", undefined]);
    }
    expect(after({ shows: null })).toEqual([undefined, ["P11"]]);
    expect(kept(run([set("P11", { t: "Fix it", shows: null })], all)).P11).not.toHaveProperty("shows_of");
    // One that can't be true, or is no mark, refuses the op by the field's name.
    for (const s of [{ shows: "zebra" }, { shows: "all", cost: "zebra" }, { shows: "all", about: "$4 zebra" }, { shows: "name", t: "$4 zebra" }]) {
      const out = run([set("P11", s, { over })], all);
      expect([out.state, String(out.reason).slice(0, 18)]).toEqual(["rejected", "thing P11: shows: "]);
      expect(out.reason).not.toMatch(/zebra|\$/);
    }
    expect(run([set("P11", { shows: "all", shows_of: "zebra" })], all)).toMatchObject({ state: "rejected", reason: "thing P11: field 2 of it isn't one a thing has" });
    // Named once, as the request leaves them; those it didn't name aren't.
    expect(run([set("P11", { t: "Fix it" }), set("P44", { when: "now" }), set("P11", { shows: "name" }, { over: { t: "Fix it" } }), { op: "thing", new: GOOD }, { op: "thing", new: { ...GOOD, shows: "all" } }], all)).toMatchObject({ unmarked: ["P44", "N8"], made: ["N8", "N9"] });
    // An item closed keeps its mark: its end is no word.
    const done = kept(run([close("P11")], all)).P11;
    expect([done.end, unstale(done).shows]).toEqual(["done", "all"]);
  });
  test("a mark written any other way than the op, over other words or with no hash, goes at the next op, a duty's too", () => {
    const duty = { a: "farm", t: "Chores", how: "twice a day", shows: "all" };
    const by = (t: object, d: object) => ({ ...FILES, [F]: life([t, ...THINGS.slice(1)], { duties: [d, { a: "home", t: "Bins", how: "Tuesdays" }] }) });
    const good = stamped(thing("P11", { shows: "all" }));
    const left = (t: object, d: object) => { const out = run([set("P44", { when: "now", shows: "name" }, { over: { t: "Fix the gate" } })], by(t, d)), f = JSON.parse(out.writes.get(F)); return [f.things[0].shows, f.duties[0].shows, out.unmarked]; };
    expect(left(good, stamped(duty))).toEqual(["all", "all", undefined]);
    expect(left({ ...good, about: "Forty a week." }, { ...stamped(duty), how: "Forty a week" })).toEqual([undefined, undefined, ["P11", "duty:0"]]);
    expect(left({ ...good, cost: "a lot" }, stamped(duty))).toEqual([undefined, "all", ["P11"]]);
    expect(left(thing("P11", { shows: "name" }), duty)).toEqual([undefined, undefined, ["P11", "duty:0"]]);
    // One mark's hash is no other mark's.
    expect(left({ ...stamped(thing("P11", { shows: "name" })), shows: "all" }, stamped(duty))).toEqual([undefined, "all", ["P11"]]);
    // A whole file put is held to what can be true at once.
    expect(run([put(F, life([thing("P11", { shows: "all", cost: "zebra" })]))])).toMatchObject({ state: "rejected", reason: `${F}: things[0]: shows: all, on one with a cost` });
  });
  test("the laptop's command sets a mark over the words there are, prints what is seen while locked, and writes nothing on a fault", () => {
    const file = join(mkdtempSync(join(tmpdir(), "marks-")), "copy.json"), tool = resolve(import.meta.dir, "../tools/life-marks.ts");
    writeFileSync(file, life());
    const go = (...a: string[]) => { const p = Bun.spawnSync([process.execPath, tool, file, ...a]); return [p.exitCode, p.stdout.toString() + p.stderr.toString()] as const; };
    const [code, said] = go("p11=all", "P44=name", "duty:0=all");
    expect(code).toBe(0);
    expect(said).toContain('P11  all  {"t":"Fix the gate"}');
    expect(said).toContain("P44  name  Fix the gate\n");
    expect(said).toContain("L001  none  (home, no words)");
    const f = JSON.parse(readFileSync(file, "utf8"));
    expect([...f.things, ...f.duties].map((o: any) => unstale(o).shows)).toEqual(["all", "name", undefined, undefined, undefined, "all"]);
    const text = readFileSync(file, "utf8");
    for (const bad of [["P99=all"], ["P11=most"], ["duty:0=name"], ["P44=none", "duty:4=all"]]) expect(go(...bad)[0]).toBe(1);
    expect(readFileSync(file, "utf8")).toBe(text);
    expect(go("P11=none", "duty:0=none", "P44=none")[0]).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(life());
    // Only what the site is sent is printed. A bad mark, on another thing too, stops neither the reading nor the clearing.
    writeFileSync(file, life([thing("P11", { memo: "zebra" }), thing("P44", { shows: "zebra" }), thing("N7", { shows: "all", cost: "a lot" })]));
    expect(go()[1]).toContain("P44  none (its mark was over other words)");
    expect(go("P11=all")).toEqual([0, expect.stringContaining('P11  all  {"t":"Fix the gate"}\n')]);
    expect(JSON.parse(readFileSync(file, "utf8")).things.map((t: any) => [t.shows, t.memo])).toEqual([["all", "zebra"], [undefined, undefined], [undefined, undefined]]);
    expect(go("N7=all")[0]).toBe(1);
  });
  test("is refused with the field, never its words", () => {
    const why = (op: unknown) => { const out = run([op]); expect(out.state).toBe("rejected"); expect(out.reason).not.toContain("secret"); return out.reason; };
    expect(why(set("P11", { next: "secret ".repeat(20) }))).toStartWith("thing P11: next: not one plain line");
    expect(why(set("P11", { choice: { q: "secret", opts: [{ t: "one" }] } }))).toBe("thing P11: choice.opts: not two to four");
    for (const no of [{ nxt: "secret" }, { slim: true }]) expect(why(set("P11", no))).toBe("thing P11: field 1 of it isn't one a thing has");
    expect(why(set("P11", { when: "now", secret: "x" }))).toBe("thing P11: field 2 of it isn't one a thing has");
    expect(why(set("P11", { id: "P12" }))).toBe("thing P11: field 1 of it isn't one a thing has");
    expect(why(set("P11", {}))).toContain("needs set");
    expect(why({ op: "thing", set: { secret: "x" }, was: "L001" })).toBe("thing: needs an item id, like P33, or new");
    expect(why({ op: "thing", new: GOOD, item: "P11" })).toContain("new goes with no item");
    expect(why(set("P99", GOOD))).toContain("neither an open item nor one put off");
    expect(why({ op: "thing", new: { a: "home" } })).toBe("thing N8: t: missing");
  });
});

describe("the file", () => {
  test("a missing one changes nothing: no request is stopped, and only a thing op hears of it", () => {
    const none = { ...FILES, [F]: undefined };
    for (const ops of [[close("P11")], [add("P50")], [put(L, without("L001"))]]) {
      const out = run(ops, none);
      expect(out.state).toBe("ok");
      expect(out.things).toBeUndefined();
      expect(out.writes.has(F)).toBe(false);
    }
    expect(run([add("P50"), set("P50", GOOD)], none)).toMatchObject({ state: "ok", things: { items: ["P50"], why: "state/life.json isn't in the record yet" } });
    expect(run([set("P11", GOOD)], none)).toMatchObject({ state: "rejected", reason: "state/life.json: state/life.json isn't in the record yet, so no thing was written" });
  });
  test("one put broken is refused with its place; the first one put is told what it lacks", () => {
    const why = (text: string) => run([put(F, text)]).reason;
    expect(why("{")).toBe("state/life.json: not JSON");
    expect(why(life([...THINGS, thing("P11")]))).toBe("state/life.json: things[5]: id: P11 twice");
    expect(why(life([...THINGS, thing("")]))).toBe("state/life.json: things[5]: id: not one");
    expect(why(life(THINGS, { tz: "Mars" }))).toBe("state/life.json: tz: not a time zone");
    expect(why(life(THINGS, { duties: [{ a: "farm" }] }))).toBe("state/life.json: duties[0]: t: missing");
    expect(run([{ op: "append", path: F, text: "x" }]).reason).toBe("state/life.json: not JSON");
    expect(run([put(F, life(THINGS.slice(1)), null)], { ...FILES, [F]: undefined }).things).toEqual({ count: 1, items: ["P11"] });
  });
  test("one broken before stops no other change, and one thing of it can be put right", () => {
    const bad = { ...FILES, [F]: life([...THINGS, thing("N8", { when: "soon" }), thing("N9", { a: "sea" })]) };
    expect(kept(run([close("P11")], bad)).P11.end).toBe("done");
    expect(kept(run([set("N8", { when: "month" })], bad)).N8.when).toBe("month");
    const torn = { ...FILES, [F]: "{ torn" };
    expect(run([close("P11")], torn)).toMatchObject({ state: "ok" });
    expect(run([close("P11"), set("P44", { when: "now" })], torn)).toMatchObject({ state: "ok", things: { items: ["P44"], why: "not JSON" } });
  });
  test("keeps its layout, line ends too", () => {
    for (const text of [life().replace(/\n/g, "\r\n"), JSON.stringify(JSON.parse(life())), JSON.stringify(JSON.parse(life()), null, 2)])
      expect(run([set("P11", { t: "Fix the door" })], { ...FILES, [F]: text }).writes.get(F)).toBe(text.replace("Fix the gate", "Fix the door"));
  });
  test("full, it lets the oldest ended things go first, and never an open one", () => {
    const fat = (n: number, more: object) => Array.from({ length: n }, (_, i) => thing(`N${100 + i}`, { proof: "p".repeat(1000), ...more }));
    const size = (t: unknown[]) => Buffer.byteLength(life(t)), old = fat(20, { end: "done", ended: "2026-01-05" });
    const open = fat(160, {}).map((t, i) => ({ ...t, id: `N${200 + i}` })), n = Math.floor((MAX_BYTES - size([...THINGS, ...old])) / (size(open) / 160));
    const odd = { ...old[0], id: "N119", ended: "2026-01-01" } as any; delete odd.end; old[19] = odd;   // a date alone is no end
    const full = [...THINGS, ...old, ...open.slice(0, n)], more = { proof: "p".repeat(3000) };
    const out = run([set("P11", more)], { ...FILES, [F]: life(full) });
    expect(Buffer.byteLength(out.writes.get(F))).toBeLessThanOrEqual(MAX_BYTES);
    const left = kept(out);
    expect(full.filter((t: any) => !left[t.id]).every((t: any) => t.end === "done")).toBe(true);
    const gone = full.filter((t: any) => !left[t.id]).map((t: any) => t.id);
    expect(gone.length).toBeGreaterThan(0);
    expect(out.note).toStartWith(`let go to make room, ended long ago: ${gone[0]}`);
    // The highest N id let go is still never given again.
    const top = [...THINGS.slice(0, 4), ...open.slice(0, n).map((t, i) => ({ ...t, id: `P${2000 + i}` })), ...old.slice(0, 19).map((t, i) => ({ ...t, id: `N${918 - i}` }))];
    const trimmed = JSON.parse(run([set("P11", { proof: "p".repeat(3000) })], { ...FILES, [F]: life(top) }).writes.get(F));
    expect([trimmed.things.some((t: any) => t.id === "N918"), trimmed.last]).toEqual([false, 918]);
    const stuck = run([close("P11"), set("P44", { proof: "p".repeat(150_000) })], { ...FILES, [F]: life([...THINGS, ...open.slice(0, 100)]) });
    expect(stuck).toMatchObject({ state: "ok", things: { items: ["P44", "P11"], why: "it is at its 200 KB limit" } });
    expect(stuck.writes.has(F)).toBe(false);
  });
});

test("the keeper logs what is owed, keeps all of it for the check-in, and record.sh says it", () => {
  const r = rig(FILES as Record<string, string>);
  r.inbox(["1.json", { id: "lap-add-1", from: A, ops: [add("P50"), { op: "line", item: "P50", set: LINE }, { op: "thing", new: GOOD }] }]);
  r.cain({ id: "cain-add-2", ops: [set("L001", { when: "now" })] });
  cycle(r.cfg);
  expect(r.log().find((o: any) => o.id === "lap-add-1")).toMatchObject({ state: "done", reason: "new: N8; no mark (shows): N8", things: { count: 1, items: ["P50"] }, knows: ["line", "thing"] });
  expect(r.upstream(F)).toContain('"id": "N8"');
  expect(r.kept().things).toEqual({ count: 2, items: ["P50", "L001"] });
  if (!Bun.which("jq")) return;   // CI has it
  const status = sh(["bash", resolve(import.meta.dir, "../rootfs/opt/cain/record.sh"), "status", "cain-add-2"], r.root, { env: cleanEnv({ RECORD_OUTCOMES: r.cfg.outcomes }) });
  expect(status).toBe("done: no mark (shows): L001. Still owed: his open things (state/life.json) for L001 (1)");
}, 60_000);

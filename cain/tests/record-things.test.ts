// His open things (state/life.json) in step with the record: the thing op, the ends, and what a request leaves owed.
// Every item and thing here is invented.
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { MAX_BYTES, owedThings, parseRequest, plan, thingsText, type Request, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { thingHash } from "../rootfs/opt/cain/record/things.ts";
import { blobSha, cycle } from "../rootfs/opt/cain/record/main.ts";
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
    for (const bad of [set("P44", done, { base: "x" }), { op: "thing", new: GOOD, base }]) expect(run([bad]).state).toBe("rejected");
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
  test("is refused with the field, never its words", () => {
    const why = (op: unknown) => { const out = run([op]); expect(out.state).toBe("rejected"); expect(out.reason).not.toContain("secret"); return out.reason; };
    expect(why(set("P11", { next: "secret ".repeat(20) }))).toStartWith("thing P11: next: not one plain line");
    expect(why(set("P11", { choice: { q: "secret", opts: [{ t: "one" }] } }))).toBe("thing P11: choice.opts: not two to four");
    expect(why(set("P11", { nxt: "secret" }))).toBe("thing P11: field 1 of it isn't one a thing has");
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
  expect(r.log().find((o: any) => o.id === "lap-add-1")).toMatchObject({ state: "done", reason: "new: N8", things: { count: 1, items: ["P50"] }, knows: ["line", "thing"] });
  expect(r.upstream(F)).toContain('"id": "N8"');
  expect(r.kept().things).toEqual({ count: 2, items: ["P50", "L001"] });
  if (!Bun.which("jq")) return;   // CI has it
  const status = sh(["bash", resolve(import.meta.dir, "../rootfs/opt/cain/record.sh"), "status", "cain-add-2"], r.root, { env: cleanEnv({ RECORD_OUTCOMES: r.cfg.outcomes }) });
  expect(status).toBe("done. Still owed: his open things (state/life.json) for L001 (1)");
}, 60_000);

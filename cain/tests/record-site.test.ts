// A tap on his own list, as the keeper takes it (record/site.ts): the thing, the row that goes with it, and what taking it
// back needs. Every item and thing here is invented.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_BYTES, owedThings, parseRequest, plan, type Hold, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { thingHash } from "../rootfs/opt/cain/record/things.ts";
import { stamped, unstale } from "../rootfs/opt/cain/record/marks.ts";
import { siteSummary } from "../rootfs/opt/cain/record/site.ts";
import { blobSha, cycle } from "../rootfs/opt/cain/record/main.ts";
import { actSet, STEP_NEXT } from "../rootfs/opt/cain/surface/shared/act.ts";
import EXAMPLES from "../../tests/fixtures/site-acts.json";
import { PENDING, T0, cleanEnv, rig, sh } from "./rig.ts";

const P = "state/PENDING.md", L = "state/later.md", F = "state/life.json", C = "state/commitments.json";
const LATER = "# Later\n\n| Id | Area | Title | Asked | Written |\n|---|---|---|---|---|\n| L001 | farm | Paint the shed |  | 2026-10-01 |\n| L003 | home | Shelves |  |  |\n";
const thing = (id: string, more = {}) => ({ id, t: "Fix the gate", a: "home", who: "wait", whom: "the county", when: "week", proof: "note 12", ...more });
const THINGS = [thing("P11"), thing("P44"), thing("L001", { when: "parked" }), thing("N7")];
const life = (things: unknown[] = THINGS) => JSON.stringify({ tz: "America/New_York", things, duties: [] }, null, 1) + "\n";
type Files = Record<string, string | undefined>;
const FILES: Files = { [P]: PENDING, [L]: LATER, [F]: life() };
const AT = T0.toISOString();
const thingOf = (files: Files, id: string) => JSON.parse(files[F]!).things.find((t: any) => t.id === id);
const request = (act: string, item: string, set: unknown, base: string, more = {}, id = "site-0123456789abcdef-1") =>
  ({ id, from: "site", kind: "change", summary: siteSummary(act), ops: [{ op: "thing", item, base, act, at: AT, set, ...more }] });
const send = (req: unknown, files: Files, holds: Record<string, Hold> = {}, before?: (id: string) => any): any => {
  const r = parseRequest(JSON.stringify(req));
  if (r.error) return { state: "rejected", reason: r.error };
  const tree: Tree = { read: (p) => files[p] ?? null, sha: (p) => (files[p] !== undefined ? blobSha(files[p]!) : null) };
  return plan(r.req!, tree, { at: T0, holds, before });
};
const tap = (act: string, item: string, set: unknown, files = FILES, more = {}, holds: Record<string, Hold> = {}) =>
  send(request(act, item, set, thingHash(thingOf(files, item)), more), files, holds);
// Taking back the tap that left `out`: the keeper has its outcome under TAP, with the row it moved.
const TAP = "site-0123456789abcdef-0";
const undoOf = (item: string, out: any, files: Files, row = out.tapped.row) =>
  send(request("undo", item, BACK, out.tapped.now, { undoes: TAP }), files, {}, (id) => (id === TAP ? { ...out, tapped: { ...out.tapped, row } } : undefined));
const after = (files: Files, out: any): Files => ({ ...files, ...Object.fromEntries(out.writes) });
const hold = (holder: string): Hold => ({ holder, for: "a chat", branches: [], taken: AT, renewed: AT });
const rows = (text: string | undefined, id: string) => text!.split("\n").filter((l) => l.startsWith(`| ${id} `));
const DONE = { end: "done" }, BACK = { end: null, ended: null, moved: null };

describe("what may be sent as his site", () => {
  const good = request("done", "P11", DONE, thingHash(THINGS[0]));
  const op = good.ops[0];
  test("one thing, at its base, with its few fields", () => expect(send(good, FILES)).toMatchObject({ state: "ok" }));
  for (const [name, bad] of Object.entries({
    "two ops": { ...good, ops: [op, op] },
    "another op": { ...good, ops: [{ op: "row-close", item: "P11", evidence: "x" }] },
    "a file": { ...good, ops: [{ op: "put", path: P, content: "x", base: blobSha(PENDING) }] },
    "a note": { ...good, kind: "note", note: { text: "x" } },
    "no base": { ...good, ops: [{ ...op, base: undefined }] },
    "a new thing": { ...good, ops: [{ op: "thing", new: { t: "x" }, act: "done", at: AT }] },
    "another id": { ...good, ops: [{ ...op, was: "N7" }] },
    "its words": { ...good, ops: [{ ...op, set: { t: "Other words" } }] },
    "a mark of what may be seen while locked": { ...good, ops: [{ ...op, set: { ...op.set, shows: "all" } }] },
    "a mark with the words as read": { ...good, ops: [{ ...op, set: { ...op.set, shows: "all" }, over: { t: "Fix the gate" } }] },
    "a mark's hash": { ...good, ops: [{ ...op, set: { ...op.set, shows_of: "x" } }] },
    "its last day": { ...good, ops: [{ ...op, set: { by: null } }] },
    "a step that leaves the thing with him": { ...good, ops: [{ ...op, act: "step", set: { next: "Ring", mine: null } }], summary: siteSummary("step") },
    "a step with nothing next": { ...good, ops: [{ ...op, act: "step", set: { who: "cain", mine: null } }], summary: siteSummary("step") },
    "a step that ends the thing": { ...good, ops: [{ ...op, act: "step", set: { who: "cain", next: "Ring", mine: null, end: "done" } }], summary: siteSummary("step") },
    "a step that leaves his part on it": { ...good, ops: [{ ...op, act: "step", set: { who: "cain", next: "Ring" } }], summary: siteSummary("step") },
    "his part, by another tap": { ...good, ops: [{ ...op, set: { ...op.set, mine: null } }] },
    "a choice that leaves his part": { ...good, ops: [{ ...op, act: "pick", set: { who: "cain", next: "Ring", choice: null } }], summary: siteSummary("pick") },
    "a mark of its own": { ...good, ops: [{ ...op, act: "step", set: { who: "cain", next: "Ring", mine: null, shows: "all" } }], summary: siteSummary("step") },
    "a tap it doesn't know": { ...good, ops: [{ ...op, act: "burn" }] },
    "an end by another tap": { ...good, ops: [{ ...op, act: "take" }], summary: siteSummary("take") },
    "a done that ends nothing": { ...good, ops: [{ ...op, set: { who: "cain" } }] },
    "words of its own": { ...good, summary: "Fix the gate" },
    "a null end by a tap that brings nothing back": { ...good, ops: [{ ...op, act: "take", set: { who: "cain", end: null } }], summary: siteSummary("take") },
    "a row": { ...good, ops: [{ ...op, act: "undo", set: BACK, undoes: TAP, row: { list: "open", line: "| P11 | x |" } }], summary: siteSummary("undo") },
    "a tap taken back that isn't named": { ...good, ops: [{ ...op, act: "undo", set: BACK }], summary: siteSummary("undo") },
    "one taken back by another tap": { ...good, ops: [{ ...op, undoes: TAP }] },
  })) test(`never ${name}`, () => expect(send(bad, FILES)).toMatchObject({ state: "rejected" }));
  test("from anyone else the same op moves no row and tells nothing", () => {
    const out = send({ ...good, from: "cain" }, FILES);
    expect([...out.writes.keys()]).toEqual([F]);
    expect([out.tell, out.tapped]).toEqual([undefined, undefined]);
  });
  test("a thing that changed or left the list since is a conflict for every tap, and its open row stays", () => {
    for (const [now, why] of [[[thing("P11", { next: "Ring them" })], "it changed since it was read"], [THINGS.slice(1), "it isn't in the list"]] as const)
    for (const [act, set] of Object.entries({ done: DONE, gone: { end: "gone" }, later: { when: "later", back: "2026-12-01" }, take: { who: "cain" }, pick: { next: "x", mine: null }, back: { ...BACK, back: null }, undo: BACK }))
      expect(send(request(act, "P11", set, op.base, act === "undo" ? { undoes: TAP } : {}), { ...FILES, [F]: life([...now]) }, {}, () => ({ tapped: { now: op.base } }))).toEqual({ state: "conflict", reason: `thing P11: ${why}` });
  });
  test("what a full list lets go for his tap is named to Cain, with a count of the rest", () => {
    const old = Array.from({ length: 25 }, (_, i) => thing(`N${100 + i}`, { end: "done", ended: "2026-01-05" }));
    const pad = (n: number) => life([thing("P11", { proof: "p".repeat(n) }), ...old]), tell = (over: number) => tap("pick", "P11", { next: "Ring", mine: null }, { ...FILES, [F]: pad(MAX_BYTES - pad(0).length + over) }).tell;
    expect(tell(0)).toEndWith("Tell him what his tap on P11 let go to make room, ended long ago: N100.");
    expect(tell(4000)).toMatch(/ago: N100, .*N119 and [1-5] more\.$/);
    // All of them are in the outcome.
    const all = tap("pick", "P11", { next: "Ring", mine: null }, { ...FILES, [F]: pad(MAX_BYTES - pad(0).length + 4000) }), left = JSON.parse(all.writes.get(F)).things.map((t: any) => t.id);
    expect(all.dropped.length).toBeGreaterThan(20);
    expect([...all.dropped, ...left].sort()).toEqual(["P11", ...old.map((t) => t.id)].sort());
  });
});

describe("done and let go", () => {
  test("close the row with his tap as the evidence, and taking it back puts both as they were", () => {
    const out = tap("done", "P11", DONE), now = after(FILES, out);
    expect(out).toMatchObject({ state: "ok", tapped: { row: { list: "open", line: rows(PENDING, "P11")[0] } } });
    expect(rows(now[P], "P11")).toHaveLength(1);
    expect(rows(now[P], "P11")[0]).toMatch(/: his tap on his site, [A-Z][a-z]{2} \d+, .*\d:\d\d [AP]M \|/);
    expect(out.tapped.now).toBe(thingHash(thingOf(now, "P11")));
    const undo = undoOf("P11", out, now), back = after(now, undo);
    expect(undo).toMatchObject({ state: "ok" });
    expect(undo.tell).toContain("took back his tap on P11");
    expect(thingOf(back, "P11")).toEqual(THINGS[0]);
    expect(back[P]!.split("\n").sort()).toEqual(PENDING.split("\n").sort());
    expect(rows(back[P], "P11")).toEqual(rows(PENDING, "P11"));
  });
  test("one put off leaves that list, and comes back to it", () => {
    const out = tap("gone", "L001", { end: "gone" }), now = after(FILES, out);
    expect(rows(now[L], "L001")).toEqual([]);
    expect(out.tapped.row).toEqual({ list: "later", line: rows(LATER, "L001")[0] });
    const back = after(now, undoOf("L001", out, now));
    expect(back[L]!.split("\n").sort()).toEqual(LATER.split("\n").sort());
    expect(thingOf(back, "L001")).toEqual(THINGS[2]);
  });
  test("a list with Windows line ends keeps them", () => {
    const win = { ...FILES, [P]: PENDING.replace(/\n/g, "\r\n") }, out = tap("done", "P11", DONE, win), now = after(win, out);
    expect(after(now, undoOf("P11", out, now))[P]!.split("\n").sort()).toEqual(win[P].split("\n").sort());
  });
  test("a thing with no item ends alone, and Cain isn't told", () => {
    const out = tap("done", "N7", DONE);
    expect([...out.writes.keys()]).toEqual([F]);
    expect(out.tell).toBeUndefined();
  });
  test("a row a session holds stays open: the thing ends, the session gets a note and Cain is told", () => {
    const out = tap("done", "P11", DONE, FILES, {}, { P11: hold("laptop:abc") });
    expect(out.writes.has(P)).toBe(false);
    expect(thingOf(after(FILES, out), "P11").end).toBe("done");
    expect(out.writes.get("state/notes/P11.md")).toContain("you hold it");
    expect(out.tell).toContain("held by laptop:abc");
    expect(out.tapped.row).toBeUndefined();
    expect(tap("done", "P11", DONE, FILES, {}, { P11: hold("cain") })).toMatchObject({ state: "ok", tell: expect.stringContaining("You hold it") });
  });
  test("a row with a commitment still out stays open, and Cain is told", () => {
    const c = { format: 1, next: 2, list: [{ id: "K1", item: "P11", step: { type: "do", text: "ring them" }, due: "2026-12-01", waits: "assistant", class: "assistant", made: AT, by: "cain", state: "outstanding" }] };
    for (const text of [JSON.stringify(c), "not readable"]) {
      const out = tap("done", "P11", DONE, { ...FILES, [C]: text });
      expect(out).toMatchObject({ state: "ok" });
      expect(out.writes.has(P)).toBe(false);
      expect(out.tell).toContain("its row is still open");
    }
  });
});

describe("taking a tap back", () => {
  const out = tap("done", "P11", DONE), now = after(FILES, out), undo = (files: Files, row?: any) => undoOf("P11", out, files, row);
  test("never over a later change", () => {
    expect(undo({ ...now, [F]: now[F]!.replace("note 12", "note 13") })).toMatchObject({ state: "conflict" });
  });
  test("a row that moved since is left, the thing still comes back, and Cain is told", () => {
    const line = out.tapped.row.done as string;
    for (const files of [{ ...now, [P]: PENDING }, { ...now, [P]: now[P]!.replace(line, line.replace("his tap", "a new look, his tap")) }, { ...now, [P]: now[P]!.replace(line, `${line}\n${line}`) }]) {
      const u = undo(files);
      expect(u.writes.has(P)).toBe(false);
      expect(u.tell).toContain("had moved since");
      expect(thingOf(after(files, u), "P11").end).toBeUndefined();
    }
  });
  test("only a tap the record knows, by what it left", () => {
    const req = request("undo", "P11", BACK, out.tapped.now, { undoes: TAP });
    for (const was of [undefined, { state: "conflict" }, { tapped: { ...out.tapped, now: "x" } }]) expect(send(req, now, {}, () => was)).toMatchObject({ state: "rejected" });
  });
  test("another item's row, or one of another shape, never goes in", () => {
    for (const line of ["| P99 | a | b | c | d | e | f |", "| P11 | short |"]) expect(undo(now, { ...out.tapped.row, line }).writes.has(P)).toBe(false);
    const other = after(now, tap("done", "P44", DONE, now)), done = rows(other[P], "P44")[0];   // nor does another item's Done row go
    expect(undo(other, { ...out.tapped.row, done }).writes.has(P)).toBe(false);
  });
  test("with commitments in force the open row gets one", () => {
    const u = undo({ ...now, [C]: JSON.stringify({ format: 1, next: 1, enforced: true, list: [] }) });
    expect(u).toMatchObject({ state: "ok" });
    expect(JSON.parse(u.writes.get(C)).list).toMatchObject([{ item: "P11", state: "outstanding", waits: "assistant" }]);
  });
  test("brought back days later with no row kept: Cain opens it again", () => {
    const u = send(request("back", "P11", { end: null, ended: null, back: null, when: "now" }, out.tapped.now), now);
    expect(u).toMatchObject({ state: "ok" });
    expect(u.tell).toContain("open it again");
  });
});

test("given to Cain, or answered: he hears it in one line that says nothing of the thing", () => {
  for (const [act, set] of [["take", { who: "cain" }], ["pick", { next: "Ring the county", mine: null }]] as const) {
    const out = tap(act, "P44", set);
    expect(out.tell).toContain("start on it");
    expect(out.tell).toContain("P44");
    expect(out.tell).not.toMatch(/gate|county/i);
  }
});

const GONE = 'His own part (mine) was there too and was cleared; the record\'s commit of this tap shows it (git log -1 -p --grep="request site-0123456789abcdef-1," -- state/life.json).';
test("a choice he made clears his part, and Cain hears that it was there; taken back, it is there again", () => {
  const f = { ...FILES, [F]: life([thing("P11", { who: "me", whom: undefined, next: "Choose", mine: "Say how big" })]) };
  const out = tap("pick", "P11", { who: "cain", next: "The big one", mine: null }, f);
  expect([out.tell.includes(GONE), /how big|big one/i.test(out.tell), thingOf(after(f, out), "P11").mine]).toEqual([true, false, undefined]);
  expect(tap("pick", "P11", { who: "cain", next: "The big one", mine: null }, { ...FILES, [F]: life([thing("P11")]) }).tell).not.toContain("(mine)");
  const back = send(request("undo", "P11", { who: "me", next: "Choose", mine: "Say how big" }, out.tapped.now, { undoes: TAP }), after(f, out), {}, () => out);
  expect(thingOf(after(after(f, out), back), "P11").mine).toBe("Say how big");
});

describe("the step he did", () => {
  const mine = { who: "me", whom: undefined, next: "Call the maker" }, files = (more = {}) => ({ ...FILES, [F]: life([thing("P11", { ...mine, ...more })]) });
  const SHORT = { who: "cain", next: STEP_NEXT, mine: null }, KEPT = { who: "cain", next: "Cain works out what comes after: Call the maker", mine: null };
  test("the thing is Cain's to carry on, its row stays open, and he hears where the words are, not what they say", () => {
    const f = files({ mine: "The call" }), out = tap("step", "P11", KEPT, f), now = after(f, out);
    expect(thingOf(now, "P11").mine).toBeUndefined();
    expect(thingOf(now, "P11")).toMatchObject({ who: "cain", next: KEPT.next, when: "week", proof: "note 12" });
    expect(thingOf(now, "P11").end).toBeUndefined();
    expect(out.writes.has(P)).toBe(false);
    expect(out.tell).toMatch(/did the step of P11 .*its next step in state\/life\.json: write the next step and whose it is there, and bring its row along .*, or end it if that was the last one/);
    expect(out.tell).not.toMatch(/maker|gate/i);
  });
  test("words too long to keep: he is told where the record has them", () => {
    const f = files({ next: "Measure the gate, then ask both of the makers for a price and a day" });
    expect(tap("step", "P11", SHORT, f).tell).toContain('git log -1 -p --grep="request site-0123456789abcdef-1," -- state/life.json');
    expect(tap("step", "P11", KEPT, files()).tell).not.toContain("git log");
  });
  test("a part of his that said something else is told of, with where its words are; the same words aren't", () => {
    const long = "Measure the gate, then ask both of the makers for a price and a day";
    for (const [set, more] of [[KEPT, {}], [SHORT, { next: long }]] as const) {
      const out = tap("step", "P11", set, files({ mine: "The bill", ...more }));
      expect(out.tell).toContain(GONE);
      expect(out.tell).not.toMatch(/bill|maker|gate/i);
      expect(tap("step", "P11", set, files({ mine: "call THE maker.", ...more, ...(set === SHORT ? { mine: long } : {}) })).tell).not.toContain("(mine)");
      expect(tap("step", "P11", set, files(more)).tell).not.toContain("(mine)");
    }
    const held = tap("step", "P11", KEPT, files({ mine: "The bill" }), {}, { P11: hold("laptop:abc") });
    expect(held.writes.get("state/notes/P11.md")).toContain(GONE);
    expect(held.writes.get("state/notes/P11.md")).not.toContain("bill");
  });
  test("its row still says his step: whoever carries on is told to bring it along, where there is one", () => {
    expect(tap("step", "P11", KEPT, files()).tell).toContain("bring its row along (its step and Who are still the old ones)");
    expect(tap("step", "P11", KEPT, files(), {}, { P11: hold("laptop:abc") }).writes.get("state/notes/P11.md")).toContain("bring its row along");
    const f = { ...FILES, [F]: life([thing("N7", mine)]) };
    expect(tap("step", "N7", KEPT, f).tell).not.toContain("row");
  });
  test("it is owed until somebody writes what comes next, or it isn't Cain's any more", () => {
    const owed = (t: object) => owedThings(life([thing("P44"), t]), PENDING, null, null, T0)?.steps;
    for (const [set, more] of [[KEPT, {}], [SHORT, { next: "Measure the gate, then ask both of the makers for a price and a day" }]] as const)
      expect(owedThings(after(files(more), tap("step", "P11", set, files(more)))[F]!, PENDING, null, null, T0)!.steps).toEqual({ count: 1, items: ["P11"] });
    const left = thing("P11", { who: "cain", next: STEP_NEXT });
    expect(owed(left)).toEqual({ count: 1, items: ["P11"] });
    for (const t of [{ ...left, next: "Order the gate" }, { ...left, who: "me" }, { ...left, end: "done", ended: "2026-11-01" }, { ...left, next: undefined }]) expect(owed(t)).toBeUndefined();
    // One he put off waits for its day, and one a session holds is that session's to write.
    for (const [t, named] of [[{ ...left, when: "later", back: "2099-01-01" }, false], [{ ...left, when: "later", back: "2020-01-01" }, true], [{ ...left, when: "parked" }, false]] as const) expect(owed(t) !== undefined).toBe(named);
    for (const [who, named] of [["laptop:abc", false], ["cain", true]] as const) expect(owedThings(life([thing("P44"), left]), PENDING, null, null, T0, { P11: hold(who) })?.steps !== undefined).toBe(named);
  });
  test("a session that holds the item gets the note, and Cain hears it has", () => {
    const f = files(), out = tap("step", "P11", KEPT, f, {}, { P11: hold("laptop:abc") });
    expect(out.writes.get("state/notes/P11.md")).toContain("write the next step");
    expect(out.tell).toContain("held by laptop:abc");
    expect(out.tell).not.toContain("write the next step");
    const his = tap("step", "P11", KEPT, f, {}, { P11: hold("cain") });
    expect([his.tell.includes("write the next step"), his.writes.has("state/notes/P11.md")]).toEqual([true, false]);
  });
  const marked = (more: object, stamp = stamped) => ({ ...FILES, [F]: life([stamp(JSON.parse(JSON.stringify(thing("P11", { ...mine, mine: "The call", ...more }))))]) });
  const MARK = "took off its mark";
  test("a mark in force stays, set over the new words, and Cain isn't told it came off", () => {
    for (const shows of ["all", "name"]) for (const set of [KEPT, SHORT]) {
      const f = marked({ shows, ...(set === SHORT ? { next: "Measure the gate, then ask both of the makers for a price and a day" } : {}) }), out = tap("step", "P11", set, f), now = thingOf(after(f, out), "P11");
      expect([now.shows, unstale(now), now.shows_of === thingOf(f, "P11").shows_of]).toEqual([shows, now, false]);
      expect(unstale({ ...now, next: "Pay the maker" }).shows).toBeUndefined();
      expect(out.tell).not.toContain("mark");
      const was = thingOf(f, "P11"), back = send(request("undo", "P11", { who: "me", next: was.next, mine: was.mine }, out.tapped.now, { undoes: TAP }), after(f, out), {}, () => out);
      expect(back).toMatchObject({ state: "ok" });
      const again = thingOf(after(after(f, out), back), "P11");
      expect([again.who, again.next, again.mine, again.shows]).toEqual(["me", was.next, "The call", undefined]);   // no mark, as with any tap taken back
    }
  });
  test("one not over its words, or gone, isn't made again", () => {
    for (const f of [marked({ shows: "all" }, (o) => ({ ...o, shows_of: "x" })), marked({ shows: "all" }, (o) => o), files()]) {
      const out = tap("step", "P11", KEPT, f), now = thingOf(after(f, out), "P11");
      expect([now.shows, now.shows_of]).toEqual([undefined, undefined]);
      expect(out.tell).not.toContain(MARK);
    }
  });
  test("one that can't be true is dropped, not made again, and the step still lands", () => {
    for (const more of [{ shows: "all", cost: "40 zebras" }, { shows: "all", about: "It is \u20ac40" }, { shows: "yes" }]) {
      const f = marked(more), out = tap("step", "P11", KEPT, f);
      expect([out.state, thingOf(after(f, out), "P11").shows]).toEqual(["ok", undefined]);
      expect(out.tell).toContain(MARK);
    }
  });
  test("a step that sets other words than its own keeps none", () => {
    const f = marked({ shows: "all" }), out = tap("step", "P11", { ...KEPT, next: "Pay the maker" }, f);
    expect(thingOf(after(f, out), "P11").shows).toBeUndefined();
    expect(out.tell).toContain(MARK);
  });
});

test("the shared examples: what each act sets is what the keeper takes, and the thing it leaves", () => {
  for (const { thing: { k: _, ...was }, act } of EXAMPLES.rules) {
    const a = actSet({ ...was, k: "x" } as any, act as any, EXAMPLES.today);
    if ("no" in a || !Object.keys(a.set).length) continue;
    const f = { ...FILES, [F]: life([{ id: "P44", ...was }]) }, out = tap(act.act, "P44", a.set, f);
    expect(out, JSON.stringify(act)).toMatchObject({ state: "ok" });
    for (const [field, v] of Object.entries(a.set)) expect(thingOf(after(f, out), "P44")[field] ?? null).toEqual(v);
  }
});

test("a tap that takes a mark off says so to Cain; one that takes none, or finds it off already, doesn't", () => {
  const OFF = "That took off its mark (shows), as its words changed: read it and set it again.", all = (more = {}) => ({ ...FILES, [F]: life([stamped(thing("P44", { shows: "all" })), { ...thing("P11", { shows: "all" }), shows_of: "x", ...more }]) });
  const out = tap("pick", "P44", { next: "Ring the county", mine: null }, all());
  expect(out.tell).toEndWith(`start on it. ${OFF}`);
  expect(undoOf("P44", out, after(all(), out)).tell ?? "").not.toContain("mark");
  expect(tap("take", "P44", { who: "cain", whom: null }, all()).tell).toEndWith(OFF);
  for (const [act, id, set] of [["done", "P44", DONE], ["pick", "P11", { next: "Ring", mine: null }]] as const) expect(tap(act, id, set, all()).tell ?? "").not.toContain("mark");
});

describe("through the keeper", () => {
  cleanEnv();
  const req = request("take", "P11", { who: "cain" }, thingHash(THINGS[0]));
  test("from this machine's queue; the outcome is kept for the link, and Cain hears one line, once", () => {
    const r = rig(FILES as Record<string, string>), send = () => { writeFileSync(join(r.cfg.queue, "a.json"), JSON.stringify(req)); return cycle(r.cfg); };
    expect(send().ok).toBe(true);
    expect(r.outcome(req.id)).toMatchObject({ state: "done", from: "site", tapped: { now: thingHash(JSON.parse(r.upstream(F)!).things[0]) } });
    expect(r.relayed()).toContain("gave you P11");
    send();
    expect(r.outcome(req.id)).toMatchObject({ state: "done", tapped: { now: expect.any(String) } });
    expect(r.relayed().match(/gave you P11/g)).toHaveLength(1);
    writeFileSync(join(r.cfg.queue, "b.json"), JSON.stringify({ ...req, id: "site-0123456789abcdef-2" }));
    cycle(r.cfg);
    expect(r.outcome("site-0123456789abcdef-2")).toMatchObject({ state: "conflict" });
    expect(r.relayed()).not.toContain("Your record change");
    // Stopped once GitHub had it, before its outcome: the link sends it again, and both hear of it.
    rmSync(join(r.cfg.outcomes, `${req.id}.json`));
    send();
    expect(r.outcome(req.id)).toMatchObject({ state: "done", tapped: { now: expect.any(String) } });
    expect(r.relayed().match(/gave you P11/g)).toHaveLength(2);
  });
  test("taken by one rename before it is read, and in the queue until its outcome is there", () => {
    const r = rig(FILES as Record<string, string>), file = join(r.cfg.queue, `${req.id}.json`), out = join(r.cfg.outcomes, `${req.id}.json`);
    const left = () => readdirSync(r.cfg.queue), push = (max: string) => sh(["git", "config", "receive.maxInputSize", max], r.remote);
    writeFileSync(file, JSON.stringify(req));
    push("1");
    expect(cycle(r.cfg).ok).toBe(false);
    expect(left()).toEqual([`${req.id}.taken.json`]);
    push("0");
    mkdirSync(out, { recursive: true });               // its outcome can't be written
    expect(() => cycle(r.cfg)).toThrow();
    expect(left()).toEqual([`${req.id}.taken.json`]);
    rmSync(out, { recursive: true });
    cycle(r.cfg);
    expect([left(), r.outcome(req.id)?.state, r.states(req.id)]).toEqual([[], "done", ["done"]]);
  }, 30_000);
  test("an outcome that can't be read is written again from the record, and nothing is done or told twice", () => {
    const r = rig(FILES as Record<string, string>), out = join(r.cfg.outcomes, `${req.id}.json`), cain = { ...req, id: "cain-0001", from: "cain" };
    for (const x of [req, cain]) r.cain(x);
    cycle(r.cfg);
    const was = r.outcome(req.id), list = r.upstream(F);
    for (const x of [req, cain]) {
      writeFileSync(join(r.cfg.outcomes, `${x.id}.json`), JSON.stringify(was).slice(0, 40));
      r.cain(x);
    }
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.outcome(req.id)).toMatchObject({ state: "done", tapped: was.tapped, tell: was.tell });
    expect([r.upstream(F), readdirSync(r.cfg.queue)]).toEqual([list, []]);
    expect(r.outcome(cain.id)?.id).toBe(cain.id);
    expect(r.relayed().match(/gave you P11/g)).toHaveLength(1);
    expect(readdirSync(r.cfg.outcomes).sort()).toEqual([`${cain.id}.json`, `${req.id}.json`]);
  }, 30_000);
  test("a claimed request is never written over by another of its name", () => {
    const r = rig(FILES as Record<string, string>), file = join(r.cfg.queue, `${req.id}.json`), claimed = join(r.cfg.queue, `${req.id}.taken.json`);
    writeFileSync(claimed, JSON.stringify(req));
    writeFileSync(file, JSON.stringify({ ...req, ops: [{ ...req.ops[0], set: { who: "me" } }] }));
    cycle(r.cfg);
    expect([JSON.parse(r.upstream(F)!).things[0].who, readdirSync(r.cfg.queue)]).toEqual(["cain", [`${req.id}.json`]]);
    cycle(r.cfg);
    expect([readdirSync(r.cfg.queue), r.states(req.id)]).toEqual([[], ["done"]]);
  }, 30_000);
  test("done and taken back, each by the record's own word", () => {
    const r = rig(FILES as Record<string, string>), id = "site-0123456789abcdef-7", back = "site-0123456789abcdef-8";
    r.cain(request("done", "P11", DONE, thingHash(THINGS[0]), {}, id));
    cycle(r.cfg);
    r.cain(request("undo", "P11", BACK, r.outcome(id).tapped.now, { undoes: id }, back));
    cycle(r.cfg);
    expect([r.outcome(back)?.state, rows(r.upstream(P)!, "P11"), r.upstream(F)]).toEqual(["done", rows(PENDING, "P11"), FILES[F]!]);
  }, 30_000);
  test("a step whose words didn't fit: the record shows them just as Cain is told to look", () => {
    const did = "Measure the gate, then ask both of the makers for a price and a day", was = { ...THINGS[0], who: "me", whom: undefined, next: did };
    const r = rig({ ...FILES, [F]: life([was]) } as Record<string, string>), id = "site-0123456789abcdef-9";
    r.cain(request("step", "P11", { who: "cain", next: STEP_NEXT, mine: null }, thingHash(JSON.parse(JSON.stringify(was))), {}, id));
    cycle(r.cfg);
    const [, grep] = /git log -1 -p --grep="([^"]+)" -- state\/life\.json/.exec(r.relayed())!;
    expect(sh(["git", "log", "-1", "-p", `--grep=${grep}`, "--", F], r.cfg.dir)).toContain(`"next": "${did}"`);
    expect(r.relayed()).not.toContain("makers");
  }, 30_000);
  test("never from the inbox, by its name or by its ids", () => {
    const r = rig(FILES as Record<string, string>);
    r.inbox(["a.json", req], ["b.json", { ...req, id: "other-0001" }], ["c.json", { id: "site-0123456789abcdef-3", from: "laptop:abc", ops: [{ op: "take", item: "P11", for: "a chat" }] }]);
    cycle(r.cfg);
    for (const id of [req.id, "other-0001", "site-0123456789abcdef-3"]) expect(r.states(id)).toEqual(["rejected"]);
    expect(r.upstream(F)).toBe(FILES[F]!);
    expect(r.outcome(req.id)).toBeNull();
    // Nor from this machine's queue, one name with the other's ids.
    for (const x of [{ ...req, id: "other-0002" }, { ...req, from: "cain" }]) r.cain(x);
    cycle(r.cfg);
    expect([r.outcome("other-0002")?.state, r.outcome(req.id)?.state, r.upstream(F)]).toEqual(["rejected", "rejected", FILES[F]!]);
  });
});

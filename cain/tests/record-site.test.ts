// A tap on his own list, as the keeper takes it (record/site.ts): what it changes, the row that goes with it, and what
// taking it back needs. Every item and thing here is invented.
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_BYTES, owedThings, parseRequest, plan, rowHash, type Hold, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { thingHash } from "../rootfs/opt/cain/record/things.ts";
import { sameWords, stamped, unstale } from "../rootfs/opt/cain/record/marks.ts";
import { NOT_SENT, siteDir, siteProblem, siteSummary } from "../rootfs/opt/cain/record/site.ts";
import { blobSha, cycle, queued } from "../rootfs/opt/cain/record/main.ts";
import { ACT_WHY, actSet, STEP_NEXT } from "../rootfs/opt/cain/surface/shared/act.ts";
import EXAMPLES from "../../tests/fixtures/site-acts.json";
import { PENDING, T0, cleanEnv, rig, sh } from "./rig.ts";

const P = "state/PENDING.md", L = "state/later.md", F = "state/life.json", C = "state/commitments.json";
const LATER = "# Later\n\n| Id | Area | Title | Asked | Written |\n|---|---|---|---|---|\n| L001 | farm | Paint the shed |  | 2026-10-01 |\n| L003 | home | Shelves |  |  |\n";
const thing = (id: string, more = {}) => JSON.parse(JSON.stringify({ id, t: "Fix the gate", a: "home", who: "wait", whom: "the county", can: "Ring them", when: "week", proof: "note 12", ...more }));
const THINGS = [thing("P11"), thing("P44"), thing("L001", { when: "parked" }), thing("N7")];
const life = (things: unknown[] = THINGS) => JSON.stringify({ tz: "America/New_York", things, duties: [] }, null, 1) + "\n";
type Files = Record<string, string | undefined>;
const FILES: Files = { [P]: PENDING, [L]: LATER, [F]: life() };
const AT = T0.toISOString();
const thingOf = (files: Files, id: string) => JSON.parse(files[F]!).things.find((t: any) => t.id === id);
const request = (act: string, item: string, base: string, more = {}, id = "site-0123456789abcdef-1") =>
  ({ id, from: "site", kind: "change", summary: siteSummary(act), ops: [{ op: "thing", item, base, act, at: AT, ...more }] });
const send = (req: unknown, files: Files, holds: Record<string, Hold> = {}, before?: (id: string) => any, at = T0): any => {
  const r = parseRequest(JSON.stringify(req));
  if (r.error) return { state: "rejected", reason: r.error };
  const tree: Tree = { read: (p) => files[p] ?? null, sha: (p) => (files[p] !== undefined ? blobSha(files[p]!) : null) };
  return plan(r.req!, tree, { at, holds, before });
};
const tap = (act: string, item: string, files = FILES, more = {}, holds: Record<string, Hold> = {}) =>
  send(request(act, item, thingHash(thingOf(files, item)), more), files, holds);
// Taking back the tap that left `out`: the keeper has its outcome under TAP, with what it changed and the row it moved.
const TAP = "site-0123456789abcdef-0";
const undoOf = (item: string, out: any, files: Files, row = out.tapped.row) =>
  send(request("undo", item, out.tapped.now, { undoes: TAP }), files, {}, (id) => (id === TAP ? { ...out, tapped: { ...out.tapped, row } } : undefined));
const bare = (t: any) => stamped({ ...t, shows: undefined });   // without its mark
const after = (files: Files, out: any): Files => ({ ...files, ...Object.fromEntries(out.writes) });
const hold = (holder: string): Hold => ({ holder, for: "a chat", branches: [], taken: AT, renewed: AT });
const rows = (text: string | undefined, id: string) => text!.split("\n").filter((l) => l.startsWith(`| ${id} `));
const same = (files: Files, was: Files) => expect(JSON.parse(files[F]!)).toEqual(JSON.parse(was[F]!));
const CHOICE = { who: "me", whom: undefined, choice: { q: "Which one?", opts: [{ t: "Ring the county" }, { t: "Write to them" }] } };
const MINE = { who: "me", whom: undefined, can: undefined, next: "Call the maker" };
const LONG = "Measure the gate, then ask both of the makers for a price and a day";
const list = (...things: unknown[]): Files => ({ ...FILES, [F]: life(things) });

describe("what may be sent as his site", () => {
  const good = request("done", "P11", thingHash(THINGS[0]));
  const op = good.ops[0]!, as = (act: string, more: object) => ({ ...good, summary: siteSummary(act), ops: [{ ...op, act, ...more }] });
  test("which thing, as read when, and what he tapped, with the one field that act has", () => {
    for (const ok of [good, as("later", { day: "2026-12-01" }), as("pick", { pick: "none" }), as("undo", { undoes: TAP })]) expect(siteProblem(ok)).toBeNull();
  });
  for (const [name, bad] of Object.entries({
    "two ops": { ...good, ops: [op, op] },
    "another op": { ...good, ops: [{ op: "row-close", item: "P11", evidence: "x" }] },
    "a file": { ...good, ops: [{ op: "put", path: P, content: "x", base: blobSha(PENDING) }] },
    "a note": { ...good, kind: "note", note: { text: "x" } },
    "no item": { ...good, ops: [{ ...op, item: undefined }] },
    "no base": { ...good, ops: [{ ...op, base: undefined }] },
    "a base of another shape": { ...good, ops: [{ ...op, base: "x" }] },
    "no time": { ...good, ops: [{ ...op, at: "today" }] },
    "a tap it doesn't know": as("burn", {}),
    "words of its own": { ...good, summary: "Fix the gate" },
    "a day that is none": as("later", { day: "soon" }),
    "no day": as("later", {}),
    "a choice that is none": as("pick", { pick: "9" }),
    "a tap taken back that isn't named": as("undo", {}),
    "a tap taken back by another's name": as("undo", { undoes: "cain-0001" }),
  })) test(`never ${name}`, () => expect(send(bad, FILES)).toMatchObject({ state: "rejected" }));
  test("never what becomes of the thing, nor any other field, and what it was isn't repeated", () => {
    const more = { set: { end: "done" }, over: { t: "Fix the gate" }, new: { t: "x" }, was: "N7", id: "P11", row: { list: "open", line: "x" }, day: "2026-12-01", pick: "0", undoes: TAP, tapped: {}, "the gate, $40": 1 };
    for (const [f, v] of Object.entries(more)) expect(send({ ...good, ops: [{ ...op, [f]: v }] }, FILES)).toEqual({ state: "rejected", reason: NOT_SENT });
    for (const x of ["set", "day"]) expect(send(as("undo", { undoes: TAP, [x]: {} }), FILES).reason).toBe(NOT_SENT);
    expect(send({ ...good, note: { text: "x" } }, FILES).reason).toBe(NOT_SENT);
  });
  test("from anyone else the same op moves no row and tells nothing", () => {
    const out = send({ ...good, from: "cain", ops: [{ op: "thing", item: "P11", base: op.base, set: { end: "done" } }] }, FILES);
    expect([...out.writes.keys()]).toEqual([F]);
    expect([out.tell, out.tapped]).toEqual([undefined, undefined]);
  });
  test("a thing that changed or left the list since is a conflict for every tap, and its open row stays", () => {
    for (const [now, why] of [[[thing("P11", { next: "Ring them" })], "it changed since it was read"], [THINGS.slice(1), "it isn't in the list"]] as const)
    for (const [act, more] of Object.entries({ done: {}, step: {}, gone: {}, later: { day: "2026-12-01" }, take: {}, pick: { pick: "0" }, back: {}, undo: { undoes: TAP } }))
      expect(send(request(act, "P11", op.base, more), list(...now), {}, () => ({ tapped: { now: op.base, was: { end: null } } }))).toEqual({ state: "conflict", reason: `thing P11: ${act === "undo" ? why.replace("it was read", "that tap") : why}` });
  });
  test("what a full list lets go for his tap is named to Cain, with a count of the rest", () => {
    const old = Array.from({ length: 25 }, (_, i) => thing(`N${100 + i}`, { end: "done", ended: "2026-01-05" }));
    const pad = (n: number) => life([thing("P11", { proof: "p".repeat(n) }), ...old]), tell = (over: number) => tap("later", "P11", { ...FILES, [F]: pad(MAX_BYTES - pad(0).length + over) }, { day: "2026-12-01" }).tell;
    expect(tell(0)).toEndWith("Tell him what his tap on P11 let go to make room, ended long ago: N100.");
    expect(tell(4700)).toMatch(/ago: N100, .*N119 and [1-5] more \(all are in its commit: git log -1 -p --grep="request site-0123456789abcdef-1," -- state\/life\.json\)\.$/);
  });
});

describe("done and let go", () => {
  test("close the row with his tap as the evidence, and taking it back puts both as they were", () => {
    const out = tap("done", "P11"), now = after(FILES, out);
    expect(out).toMatchObject({ state: "ok", tapped: { row: { list: "open", line: rows(PENDING, "P11")[0] } } });
    expect(rows(now[P], "P11")).toHaveLength(1);
    expect(rows(now[P], "P11")[0]).toMatch(/: his tap on his site, [A-Z][a-z]{2} \d+, .*\d:\d\d [AP]M \|/);
    expect(out.tapped.now).toBe(thingHash(bare(thingOf(now, "P11"))));
    const undo = undoOf("P11", out, now), back = after(now, undo);
    expect(undo).toMatchObject({ state: "ok" });
    expect(undo.tell).toContain("took back his tap on P11");
    expect(thingOf(back, "P11")).toEqual(THINGS[0]);
    expect(back[P]!.split("\n").sort()).toEqual(PENDING.split("\n").sort());
    expect(rows(back[P], "P11")).toEqual(rows(PENDING, "P11"));
  });
  test("one put off leaves that list, and comes back to it", () => {
    const out = tap("gone", "L001"), now = after(FILES, out);
    expect(rows(now[L], "L001")).toEqual([]);
    expect(out.tapped.row).toMatchObject({ list: "later", line: rows(LATER, "L001")[0] });
    const back = after(now, undoOf("L001", out, now));
    expect(back[L]!.split("\n").sort()).toEqual(LATER.split("\n").sort());
    expect(thingOf(back, "L001")).toEqual(THINGS[2]);
  });
  test("a list with Windows line ends keeps them", () => {
    const win = { ...FILES, [P]: PENDING.replace(/\n/g, "\r\n") }, out = tap("done", "P11", win), now = after(win, out);
    expect(after(now, undoOf("P11", out, now))[P]!.split("\n").sort()).toEqual(win[P].split("\n").sort());
  });
  test("a thing with no item ends alone, and Cain isn't told", () => {
    const out = tap("done", "N7");
    expect([...out.writes.keys()]).toEqual([F]);
    expect(out.tell).toBeUndefined();
  });
  test("a row a session holds stays open: the thing ends, the session gets a note and Cain is told", () => {
    const out = tap("done", "P11", FILES, {}, { P11: hold("laptop:abc") });
    expect(out.writes.has(P)).toBe(false);
    expect(thingOf(after(FILES, out), "P11").end).toBe("done");
    expect(out.writes.get("state/notes/P11.md")).toContain("you hold it");
    expect(out.tell).toContain("held by laptop:abc");
    expect(out.tapped.row).toBeUndefined();
    expect(tap("done", "P11", FILES, {}, { P11: hold("cain") })).toMatchObject({ state: "ok", tell: expect.stringContaining("you hold it") });
  });
  test("a row with a commitment still out stays open, and Cain is told", () => {
    const c = { format: 1, next: 2, list: [{ id: "K1", item: "P11", step: { type: "do", text: "ring them" }, due: "2026-12-01", waits: "assistant", class: "assistant", made: AT, by: "cain", state: "outstanding" }] };
    for (const text of [JSON.stringify(c), "not readable"]) {
      const out = tap("done", "P11", { ...FILES, [C]: text });
      expect(out).toMatchObject({ state: "ok" });
      expect(out.writes.has(P)).toBe(false);
      expect(out.tell).toContain("its row is still open");
    }
  });
});

describe("taking a tap back", () => {
  const out = tap("done", "P11"), now = after(FILES, out), undo = (files: Files, row?: any) => undoOf("P11", out, files, row);
  test("never over a later change", () => {
    expect(undo({ ...now, [F]: now[F]!.replace("note 12", "note 13") })).toMatchObject({ state: "conflict" });
  });
  const AGAIN = "Dane took back his tap on P11 on his site. Its row isn't open (it's in Done): open it again.";
  test("a row that moved since, or whose columns did, is left, the thing still comes back, and Cain is told what to do", () => {
    const line = out.tapped.row.done as string, { head } = out.tapped.row, turned = head.split("|").toReversed().join("|");
    for (const [from, to, told] of [[now[P]!, PENDING, "on his site, but its row had moved since, so it was left. Read it again before your next step on it."], [line, line.replace("his tap", "a new look, his tap"), AGAIN], [line, `${line}\n${line}`, AGAIN], [head, turned, AGAIN]]) {
      const files = { ...now, [P]: now[P]!.replace(from, to) }, u = undo(files);
      expect([files[P] === now[P], u.writes.has(P), thingOf(after(files, u), "P11").end]).toEqual([false, false, undefined]);
      expect(u.tell).toContain(told);
    }
  });
  test("a session that holds the item reads in its note too that the row was left, and that all is as it was only when it is", () => {
    const note = (files: Files) => send(request("undo", "P11", out.tapped.now, { undoes: TAP }), files, { P11: hold("laptop:abc") }, () => out).writes.get("state/notes/P11.md") as string;
    expect(note({ ...now, [P]: PENDING })).toContain("but its row had moved since, so it was left. Read it again");
    expect(note({ ...now, [P]: PENDING })).not.toContain("as it was before");
    expect(note(now)).toContain(": it is as it was before. Read it again");
  });
  test("a row the tap left alone is looked at too: whoever has it hears what it needs, never that all is as it was", () => {
    const end = (t: object) => ({ ...THINGS[0], ...t, end: "done", ended: "2026-11-01" }), off = { [L]: LATER.replaceAll("L001", "P11"), [P]: now[P]! };
    const { row: _, ...left } = out.tapped;
    for (const [was, files, told] of [[left.was, now, AGAIN.split("site. ")[1]!], [end({}), { [P]: PENDING }, "Its row is open: close it."], [end({}), off, "It's still among those put off: take it out."], [{ ...THINGS[0], end: null, ended: null }, off, "It's still among those put off: start it."]] as const) {
      const f = { ...now, ...files }, ask = (holds = {}) => send(request("undo", "P11", left.now, { undoes: TAP }), f, holds, () => ({ tapped: { now: left.now, was } }));
      expect(ask().tell).toStartWith(`Dane took back his tap on P11 on his site. ${told}`);
      expect(ask({ P11: hold("laptop:abc") }).writes.get("state/notes/P11.md")).toContain(told);
    }
  });
  test("only a tap the record knows, by what it left", () => {
    const req = request("undo", "P11", out.tapped.now, { undoes: TAP }), { was: _, ...old } = out.tapped;
    for (const was of [undefined, { state: "conflict" }, { tapped: old }]) expect(send(req, now, {}, () => was)).toEqual({ state: "rejected", reason: "thing P11: nothing is kept to put it back to" });
    expect(send(req, now, {}, () => ({ tapped: { ...out.tapped, now: "x" } }))).toEqual({ state: "conflict", reason: "thing P11: it changed since that tap" });
  });
  test("another item's row, or one of another shape, never goes in", () => {
    for (const line of ["| P99 | a | b | c | d | e | f |", "| P11 | short |"]) expect(undo(now, { ...out.tapped.row, line }).writes.has(P)).toBe(false);
    const other = after(now, tap("done", "P44", now)), done = rows(other[P], "P44")[0];   // nor does another item's Done row go
    expect(undo(other, { ...out.tapped.row, done }).writes.has(P)).toBe(false);
  });
  test("brought back days later: one with no open row is opened again, one still put off is started", () => {
    expect(send(request("back", "P11", out.tapped.now), now).tell).toContain("open it again");
    const f = { ...list(thing("P50", { when: "later", back: "2026-12-01" })), [L]: LATER.replaceAll("L001", "P50") };
    expect(tap("back", "P50", f).tell).toStartWith("Dane brought P50 back on his site. It's still among those put off: start it.");
  });
  test("with commitments in force the open row gets one", () => {
    const u = undo({ ...now, [C]: JSON.stringify({ format: 1, next: 1, enforced: true, list: [] }) });
    expect(u).toMatchObject({ state: "ok" });
    expect(JSON.parse(u.writes.get(C)).list).toMatchObject([{ item: "P11", state: "outstanding", waits: "assistant" }]);
  });
});

test("given to Cain, or answered: he hears it in one line that says nothing of the thing", () => {
  for (const [act, more] of [["take", {}], ["pick", { pick: "0" }]] as const) {
    const out = tap(act, "P44", list(thing("P44", CHOICE)), more);
    expect(out.tell).toContain("start on it");
    expect(out.tell).toContain("P44");
    expect(out.tell).not.toMatch(/gate|county/i);
  }
});

test("none of the choices: nothing is written, and Cain hears that the question is open; taken back, that he can stop looking", () => {
  const ASK = "Dane wants none of the choices for P44 on his site. Its question stays open: find him others, or ask him what is missing.";
  const BACK = 'Dane took back "none of the choices" for P44 on his site. Its question is open again as it was: stop looking for others, it is his to answer.';
  const { choice, ...first }: any = stamped(thing("P44", { shows: "all", ...CHOICE }));   // its mark is not its last field
  for (const t of [thing("P44", CHOICE), { ...first, choice }, { shows_of: "x", shows: "all", ...thing("P44", CHOICE) }]) {
    const f = list(t), out = tap("pick", "P44", f, { pick: "none" }), now = after(f, out), back = undoOf("P44", { ...out, summary: siteSummary("pick") }, now);
    expect([out.state, out.tell, out.tapped]).toEqual(["ok", ASK, { now: thingHash(bare(thingOf(now, "P44"))), was: {} }]);
    expect([back.state, back.writes.size, back.tell, back.tapped]).toEqual(["ok", 0, BACK, undefined]);
  }
  const f = list(thing("P44", CHOICE));
  expect(tap("pick", "P44", f, { pick: "none" }).writes.size).toBe(0);
  const held = send(request("undo", "P44", thingHash(thingOf(f, "P44")), { undoes: TAP }), f, { P44: hold("laptop:abc") }, () => ({ ...tap("pick", "P44", f, { pick: "none" }), summary: siteSummary("pick") }));
  expect([held.writes.size, held.tell]).toEqual([0, BACK.replace("site.", "site. P44 is held by laptop:abc.")]);   // whoever holds it never heard of the tap
});

test("put off again to the day it had: nothing changes, and it can be taken back all the same", () => {
  const f = list(thing("P44", { when: "later", back: "2026-12-01", ...CHOICE })), out = tap("later", "P44", f, { day: "2026-12-01" });
  const back = undoOf("P44", { ...out, summary: siteSummary("later") }, after(f, out));
  expect([out.state, out.writes.size, out.tapped.was, back.state, back.writes.size]).toEqual(["ok", 0, {}, "ok", 0]);
  expect(back.tell).toBe("Dane took back his tap on P44 on his site: it is as it was before. Read it again before your next step on it.");
});

const GONE = 'His own part (mine) was there too and was cleared; the record\'s commit of this tap shows it (git log -1 -p --grep="request site-0123456789abcdef-1," -- state/life.json).';
test("a choice he made clears his part, and Cain hears that it was there; taken back, it is there again", () => {
  const f = list(thing("P11", { ...MINE, ...CHOICE, mine: "Say how big" }));
  const out = tap("pick", "P11", f, { pick: "1" }), now = after(f, out);
  expect([out.tell.includes(GONE), /how big|write to/i.test(out.tell), thingOf(now, "P11").next, thingOf(now, "P11").mine]).toEqual([true, false, "Write to them", undefined]);
  expect(tap("pick", "P11", list(thing("P11", CHOICE)), { pick: "1" }).tell).not.toContain("(mine)");
  same(after(now, undoOf("P11", out, now)), f);
});

describe("the step he did", () => {
  const files = (more = {}) => list(thing("P11", { ...MINE, ...more })), KEPT = "Cain works out what comes after: Call the maker";
  test("the thing is Cain's to carry on, its row stays open, and he hears where the words are, not what they say", () => {
    const f = files({ mine: "The call" }), out = tap("step", "P11", f), now = after(f, out);
    expect(thingOf(now, "P11").mine).toBeUndefined();
    expect(thingOf(now, "P11")).toMatchObject({ who: "cain", next: KEPT, when: "week", proof: "note 12" });
    expect(thingOf(now, "P11").end).toBeUndefined();
    expect(out.writes.has(P)).toBe(false);
    expect(out.tell).toMatch(/did the step of P11 .*its next step in state\/life\.json: write the next step and whose it is there, and bring its row along .*, or end it if that was the last one/);
    expect(out.tell).not.toMatch(/maker|gate/i);
    expect(tap("step", "N7", list(thing("N7", MINE))).tell).not.toContain("row");
    // Words too long to keep: he is told where the record has them.
    const g = files({ next: LONG }), long = tap("step", "P11", g);
    expect(thingOf(after(g, long), "P11").next).toBe(STEP_NEXT);
    expect(long.tell).toContain('git log -1 -p --grep="request site-0123456789abcdef-1," -- state/life.json');
  });
  test("a part of his that said something else is told of, with where its words are; the same words aren't", () => {
    for (const more of [{}, { next: LONG }]) {
      const out = tap("step", "P11", files({ mine: "The bill", ...more }));
      expect(out.tell).toContain(GONE);
      expect(out.tell).not.toMatch(/bill|maker|gate/i);
      expect(tap("step", "P11", files({ mine: more.next ?? "call THE maker.", ...more })).tell).not.toContain("(mine)");
      expect(tap("step", "P11", files(more)).tell).not.toContain("(mine)");
    }
    const held = tap("step", "P11", files({ mine: "The bill" }), {}, { P11: hold("laptop:abc") });
    expect(held.writes.get("state/notes/P11.md")).toContain(GONE);
    expect(held.writes.get("state/notes/P11.md")).not.toContain("bill");
  });
  test("it is owed until somebody writes what comes next, or it isn't Cain's any more", () => {
    const owed = (t: object) => owedThings(life([thing("P44"), t]), PENDING, null, null, T0)?.steps;
    for (const more of [{}, { next: "Measure the gate, then ask both of the makers for a price and a day" }])
      expect(owedThings(after(files(more), tap("step", "P11", files(more)))[F]!, PENDING, null, null, T0)!.steps).toEqual({ count: 1, items: ["P11"] });
    const left = thing("P11", { who: "cain", next: STEP_NEXT });
    expect(owed(left)).toEqual({ count: 1, items: ["P11"] });
    for (const t of [{ ...left, next: "Order the gate" }, { ...left, who: "me" }, { ...left, end: "done", ended: "2026-11-01" }, { ...left, next: undefined }]) expect(owed(t)).toBeUndefined();
    // One he put off waits for its day, and one a session holds is that session's to write.
    for (const [t, named] of [[{ ...left, when: "later", back: "2099-01-01" }, false], [{ ...left, when: "later", back: "2020-01-01" }, true], [{ ...left, when: "parked" }, false],
      [{ ...left, when: "later", back: "2099-01-01", by: "2020-01-01" }, true], [{ ...left, when: "parked", by: "2020-01-01", guess: true }, false], [{ ...left, when: "parked", by: "2020-01-01" }, true]] as const) expect(owed(t) !== undefined).toBe(named);
    for (const [who, named] of [["laptop:abc", false], ["cain", true]] as const) expect(owedThings(life([thing("P44"), left]), PENDING, null, null, T0, { P11: hold(who) })?.steps !== undefined).toBe(named);
  });
  test("a session that holds the item gets the note, and Cain hears it has", () => {
    const f = files(), out = tap("step", "P11", f, {}, { P11: hold("laptop:abc") });
    expect(out.writes.get("state/notes/P11.md")).toMatch(/write the next step .* bring its row along \(its step and Who are still the old ones\)/);
    expect(out.tell).toContain("held by laptop:abc");
    expect(out.tell).not.toContain("write the next step");
    const his = tap("step", "P11", f, {}, { P11: hold("cain") });
    expect([his.tell.includes("write the next step"), his.writes.has("state/notes/P11.md")]).toEqual([true, false]);
  });
  const marked = (more: object, stamp = stamped) => ({ ...FILES, [F]: life([stamp(thing("P11", { ...MINE, mine: "The call", ...more }))]) });
  const MARK = "took off its mark";
  test("a mark in force stays, set over the new words, and Cain isn't told it came off", () => {
    for (const shows of ["all", "name"]) for (const next of [MINE.next, LONG]) {
      const f = marked({ shows, next }), out = tap("step", "P11", f), now = thingOf(after(f, out), "P11");
      expect([now.shows, unstale(now), now.shows_of === thingOf(f, "P11").shows_of]).toEqual([shows, now, false]);
      expect(unstale({ ...now, next: "Pay the maker" }).shows).toBeUndefined();
      expect(out.tell).not.toContain("mark");
      same(after(after(f, out), undoOf("P11", out, after(f, out))), f);   // the mark too, over the words it had
    }
  });
  test("one not over its words, or gone, isn't made again", () => {
    for (const f of [marked({ shows: "all" }, (o) => ({ ...o, shows_of: "x" })), marked({ shows: "all" }, (o) => o), files()]) {
      const out = tap("step", "P11", f), now = thingOf(after(f, out), "P11");
      expect([now.shows, now.shows_of]).toEqual([undefined, undefined]);
      expect(out.tell).not.toContain(MARK);
    }
  });
  test("one that can't be true is dropped, not made again, and the step still lands", () => {
    for (const more of [{ shows: "all", cost: "40 zebras" }, { shows: "all", about: "It is \u20ac40" }, { shows: "yes" }]) {
      const f = marked(more), out = tap("step", "P11", f);
      expect([out.state, thingOf(after(f, out), "P11").shows]).toEqual(["ok", undefined]);
      expect(out.tell).toContain(MARK);
    }
  });
});

test("the shared examples: the keeper gives each act what his page shows, or says why not and writes nothing; taken back, all is as it was", () => {
  for (const { thing: { k: _, ...was }, act } of EXAMPLES.rules) {
    const a = actSet({ ...was, k: "x" } as any, act as any, EXAMPLES.today), { act: name, ...more } = act as any;
    const f = list(stamped({ id: "P44", ...was })), at = new Date(`${EXAMPLES.today}T15:00:00Z`), why = JSON.stringify(act);
    const out = send(request(name, "P44", thingHash(thingOf(f, "P44")), more), f, {}, undefined, at);
    if ("no" in a) { expect(out, why).toEqual({ state: "rejected", reason: `thing P44: ${ACT_WHY[a.no]}` }); continue; }
    expect(out, why).toMatchObject({ state: "ok" });
    const now = after(f, out);
    for (const [field, v] of Object.entries(a.set)) expect(thingOf(now, "P44")[field] ?? null, why).toEqual(v);
    // Only what changed is kept, and days later that is what comes back.
    for (const field of Object.keys({ ...thingOf(f, "P44"), ...thingOf(now, "P44") })) expect([field, field in out.tapped.was]).toEqual([field, field === "shows" ? !sameWords(thingOf(f, "P44"), thingOf(now, "P44")) : field !== "shows_of" && JSON.stringify(thingOf(f, "P44")[field]) !== JSON.stringify(thingOf(now, "P44")[field])]);
    const back = send(request("undo", "P44", out.tapped.now, { undoes: TAP }), now, {}, () => out, new Date(at.getTime() + 5 * 86_400_000));
    expect(back.tapped).toBeUndefined();
    same(after(now, back), f);
  }
});

test("today is the keeper's own, in the list's time zone: a day past since he tapped is refused in words", () => {
  const night = (iso: string) => send(request("later", "P44", thingHash(THINGS[1]), { day: "2026-11-11" }), FILES, {}, undefined, new Date(iso));
  expect(night("2026-11-12T04:59:00Z").state).toBe("ok");   // 11:59 PM in New York
  expect(night("2026-11-12T05:01:00Z")).toEqual({ state: "rejected", reason: "thing P44: That day has passed." });
});

test("taking a tap back puts the day it last moved back too, whether the tap changed it or not", () => {
  for (const moved of [undefined, "2026-10-01", "2026-11-11"]) {
    const f = list(thing("P44", { moved })), at = new Date("2026-11-11T15:00:00Z");
    const out = send(request("take", "P44", thingHash(thingOf(f, "P44"))), f, {}, undefined, at), now = after(f, out);
    expect([thingOf(now, "P44").moved, "moved" in out.tapped.was]).toEqual(["2026-11-11", moved !== "2026-11-11"]);
    same(after(now, send(request("undo", "P44", out.tapped.now, { undoes: TAP }), now, {}, () => out, new Date("2026-11-20T15:00:00Z"))), f);
  }
});

test("one his site can't show, and a list that can't be read, take no tap", () => {
  expect(tap("done", "P11", list(thing("P11", { t: "x".repeat(5000) })))).toEqual({ state: "rejected", reason: "thing P11: his site can't show it as it is" });
  // An entry that is no thing costs only itself.
  expect(send(request("done", "P11", thingHash(THINGS[0])), list(null, THINGS[0])).state).toBe("ok");
  expect(send(request("done", "P11", thingHash(THINGS[0])), { ...FILES, [F]: "{" })).toEqual({ state: "rejected", reason: "state/life.json: not JSON" });
  expect(send(request("done", "P11", thingHash(THINGS[0])), { ...FILES, [F]: undefined })).toMatchObject({ state: "rejected" });
});

test("a tap that takes a mark off says so to Cain; one that takes none, or finds it off already, doesn't", () => {
  const OFF = "That took off its mark (shows), as its words changed: read it and set it again.";
  const all = { ...FILES, [F]: life([stamped(thing("P44", { shows: "all", ...CHOICE })), { ...thing("P11", { shows: "all", ...CHOICE }), shows_of: "x" }]) };
  const out = tap("pick", "P44", all, { pick: "0" }), now = after(all, out), back = undoOf("P44", out, now);
  expect(out.tell).toEndWith(`start on it. ${OFF}`);
  expect(back.tell ?? "").not.toContain("mark");
  expect(thingOf(after(now, back), "P44")).toEqual(thingOf(all, "P44"));
  expect(tap("take", "P44", list(stamped(thing("P44", { shows: "all" })))).tell).toEndWith(OFF);
  for (const [act, id, more] of [["done", "P44", {}], ["pick", "P11", { pick: "0" }]] as const) expect(tap(act, id, all, more).tell ?? "").not.toContain("mark");
});

describe("Cain sets the mark again after a tap, as he was told to", () => {
  const cain = (files: Files, set: object, over?: object) => after(files, plan({ id: "c-1", from: "cain", kind: "change", summary: "x", ops: [{ op: "thing", item: "P44", set, ...(over ? { over } : {}) }] } as any, { read: (p) => files[p] ?? null, sha: (p) => (files[p] !== undefined ? blobSha(files[p]!) : null) }, { at: T0, holds: {} }));
  const start = (shows?: string) => list(stamped(thing("P44", { ...(shows ? { shows } : {}), ...CHOICE })));
  const words = (f: Files) => { const { id: _, ...w } = bare(thingOf(f, "P44")); return w; };
  test("taking a pick back still works, and puts back the mark that was over those words, or none", () => {
    for (const shows of ["all", "name", undefined]) {
      const f = start(shows), out = tap("pick", "P44", f, { pick: "0" }), now = after(f, out), again = cain(now, { shows: "all" }, words(now));
      expect([thingOf(now, "P44").shows, thingOf(again, "P44").shows]).toEqual([undefined, "all"]);
      same(after(again, undoOf("P44", out, again)), f);
      // Marked between the page's reading and the keeper's.
      same(after(again, send(request("undo", "P44", thingHash(thingOf(now, "P44")), { undoes: TAP }), again, {}, () => out)), f);
    }
  });
  test("a mark set over words the tap left alone stays when it is taken back", () => {
    const f = start("all"), out = tap("later", "P44", f, { day: "2026-12-01" }), again = cain(after(f, out), { shows: "name" }, words(f));
    expect(thingOf(again, "P44").shows).toBe("name");
    const back = thingOf(after(again, undoOf("P44", out, again)), "P44");
    expect([back, unstale(back).shows]).toEqual([{ ...thingOf(f, "P44"), shows: "name", shows_of: back.shows_of }, "name"]);
  });
  test("a word, whose it is, its day or its choice changed since: refused, and nothing is written", () => {
    const f = start("all"), out = tap("pick", "P44", f, { pick: "0" }), now = after(f, out);
    for (const set of [{ next: "Ring the city" }, { who: "wait", whom: "the city" }, { by: "2026-12-01" }, { when: "later", back: "2026-12-01" }, { choice: CHOICE.choice }]) {
      const later = cain(now, set);
      expect([JSON.stringify(set), later[F] === now[F], undoOf("P44", out, later)]).toEqual([JSON.stringify(set), false, { state: "conflict", reason: "thing P44: it changed since that tap" }]);
    }
  });
});

test("put off while somebody holds it: they are told to stop, no row moves, and with no holder nobody is told", () => {
  const day = { day: "2026-12-01" }, said = "Dane put P11 off until 2026-12-01 on his site.";
  const out = tap("later", "P11", FILES, day, { P11: hold("laptop:abc") });
  expect([...out.writes.keys()].sort()).toEqual([F, "state/notes/P11.md"].sort());
  expect(out.writes.get("state/notes/P11.md")).toContain(`${said} You hold it: stop until then.`);
  expect([out.tell, out.tapped.row]).toEqual([`${said} P11 is held by laptop:abc. They have a note.`, undefined]);
  const his = tap("later", "P11", FILES, day, { P11: hold("cain") });
  expect([[...his.writes.keys()], his.tell]).toEqual([[F], `${said} You hold it: stop until then.`]);
  expect([...tap("later", "P11", FILES, day).writes.keys(), tap("later", "P11", FILES, day).tell]).toEqual([F, undefined]);
});

describe("through the keeper", () => {
  cleanEnv();
  const req = request("take", "P11", thingHash(THINGS[0])), id = (n: number) => `site-0123456789abcdef-${n}`;
  // tap: one the link files, in the folder only root can write.
  const keeper = (files = FILES) => {
    const r = rig(files as Record<string, string>), dir = siteDir(r.cfg.queue);
    mkdirSync(dir, { mode: 0o700 });
    return { ...r, dir, left: () => readdirSync(dir), tap: (q: any, name = `${q.id}.json`) => writeFileSync(join(dir, name), JSON.stringify(q)) };
  };
  // What the record's own log keeps of it, which no outcome file does.
  const kept = (r: ReturnType<typeof keeper>, id = req.id) => { const d = join(r.cfg.dir, "log", "requests"); return readFileSync(join(d, readdirSync(d)[0]!), "utf8").trim().split("\n").map((l) => JSON.parse(l)).findLast((o) => o.id === id); };
  test("the outcome is kept for the link, and Cain hears one line, once", () => {
    const r = keeper(), send = () => { r.tap(req, "a.json"); return cycle(r.cfg); };
    expect(send().ok).toBe(true);
    expect(r.outcome(req.id)).toMatchObject({ state: "done", from: "site" });
    expect(kept(r)).toMatchObject({ tell: expect.any(String), tapped: { now: thingHash(JSON.parse(r.upstream(F)!).things[0]), was: { who: "wait", whom: "the county" } } });
    expect(r.relayed()).toContain("gave you P11");
    send();
    expect(r.outcome(req.id)).toMatchObject({ state: "done" });
    expect(r.relayed().match(/gave you P11/g)).toHaveLength(1);
    r.tap({ ...req, id: id(2) });
    cycle(r.cfg);
    expect(r.outcome(id(2))).toMatchObject({ state: "conflict" });
    expect(r.relayed()).not.toContain("Your record change");
    // Stopped once GitHub had it, before its outcome: the link sends it again, and both hear of it.
    rmSync(join(r.cfg.outcomes, `${req.id}.json`));
    send();
    expect(r.outcome(req.id)).toMatchObject({ state: "done" });
    expect(r.relayed().match(/gave you P11/g)).toHaveLength(2);
  }, 120_000);
  test("taken by one rename before it is read, and there until its outcome is", () => {
    const r = keeper(), out = join(r.cfg.outcomes, `${req.id}.json`), push = (max: string) => sh(["git", "config", "receive.maxInputSize", max], r.remote);
    r.tap(req);
    push("1");
    expect(cycle(r.cfg).ok).toBe(false);
    expect(r.left()).toEqual([`${req.id}.taken.json`]);
    push("0");
    mkdirSync(out, { recursive: true });               // its outcome can't be written
    expect(() => cycle(r.cfg)).toThrow();
    expect(r.left()).toEqual([`${req.id}.taken.json`]);
    rmSync(out, { recursive: true });
    cycle(r.cfg);
    expect([r.left(), r.outcome(req.id)?.state, r.states(req.id)]).toEqual([[], "done", ["done"]]);
  }, 120_000);
  test("an outcome that can't be read is written again from the record, and nothing is done or told twice", () => {
    const r = keeper(), cain = { ...req, id: "cain-0001", from: "cain" }, send = () => { r.tap(req); r.cain(cain); return cycle(r.cfg).ok; };
    send();
    const was = r.outcome(req.id), list = r.upstream(F);
    for (const x of [req, cain]) writeFileSync(join(r.cfg.outcomes, `${x.id}.json`), JSON.stringify(was).slice(0, 40));
    expect(send()).toBe(true);
    expect(r.outcome(req.id)).toMatchObject({ state: "done", summary: was.summary, reason: was.reason });
    expect([Object.keys(r.outcome(req.id)!).filter((k) => k === "tapped" || k === "tell"), JSON.stringify(r.outcome(req.id)).includes("county")]).toEqual([[], false]);
    expect([r.upstream(F), r.left(), readdirSync(r.cfg.queue), r.outcome(cain.id)?.id]).toEqual([list, [], [], cain.id]);
    expect(r.relayed().match(/gave you P11/g)).toHaveLength(1);
    expect(readdirSync(r.cfg.outcomes).sort()).toEqual([`${cain.id}.json`, `${req.id}.json`]);
  }, 120_000);
  test("a claimed request is never written over by another of its name", () => {
    const r = keeper();
    r.tap(req, `${req.id}.taken.json`);
    r.tap(request("gone", "P11", req.ops[0]!.base));
    cycle(r.cfg);
    expect([JSON.parse(r.upstream(F)!).things[0].who, r.left()]).toEqual(["cain", [`${req.id}.json`]]);
    cycle(r.cfg);
    expect([r.left(), r.states(req.id)]).toEqual([[], ["done"]]);
  }, 120_000);
  test("done and taken back, each by the record's own word", () => {
    const r = keeper();
    r.tap(request("done", "P11", thingHash(THINGS[0]), {}, id(7)));
    cycle(r.cfg);
    r.tap(request("undo", "P11", kept(r, id(7)).tapped.now, { undoes: id(7) }, id(8)));
    cycle(r.cfg);
    expect([r.outcome(id(8))?.state, rows(r.upstream(P)!, "P11")]).toEqual(["done", rows(PENDING, "P11")]);
    same({ [F]: r.upstream(F)! }, FILES);
    // One undo is not itself taken back.
    r.tap(request("undo", "P11", thingHash(JSON.parse(r.upstream(F)!).things[0]), { undoes: id(8) }, id(6)));
    cycle(r.cfg);
    expect(r.outcome(id(6))).toMatchObject({ state: "rejected" });
  }, 120_000);
  test("a tap and its undo in one round: the tap goes first, whatever their files are called, also after a stop at the first rename", () => {
    for (const [a, b] of [["a.json", "b.json"], ["b.json", "a.json"], ["b.taken.json", "a.json"], ["b.json", "a.taken.json"]] as const) {
      const r = keeper(), t = request("done", "P11", thingHash(THINGS[0]), {}, id(7));
      r.tap(t, a);
      r.tap(request("undo", "P11", tap("done", "P11").tapped.now, { undoes: id(7) }, id(8)), b);
      cycle(r.cfg);
      expect([a, r.outcome(id(7))?.state, r.outcome(id(8))?.state, rows(r.upstream(P)!, "P11"), r.left()]).toEqual([a, "done", "done", rows(PENDING, "P11"), []]);
      same({ [F]: r.upstream(F)! }, FILES);
    }
  }, 120_000);
  test("a row changed after he tapped closes with the tap, whole, and whoever changed it last is told; one changed before is nobody's news", () => {
    for (const [from, told, later] of [["cain", 1, false], ["laptop:abc", 1, false], ["laptop:abc", 0, true]] as const) {
      const r = keeper(), row = { op: "row", item: "P11", base: rowHash(rows(PENDING, "P11")[0]!), set: { "Next step": "Call the county again" } };
      const edit = { id: "other-0001", from, summary: "s", kind: "change", ops: from === "cain" ? [row] : [{ op: "take", item: "P11", for: "a chat" }, row, { op: "release", item: "P11" }] };
      if (from === "cain") r.cain(edit); else r.inbox(["a.json", edit]);
      cycle(r.cfg);
      expect(rows(r.upstream(P)!, "P11")[0]).toContain("Call the county again");
      const q = request("done", "P11", thingHash(THINGS[0]), later ? { at: new Date(Date.now() + 60_000).toISOString() } : {});
      r.tap(q);
      cycle(r.cfg);
      expect(r.outcome(req.id)).toMatchObject({ state: "done" });
      expect(rows(r.upstream(P)!, "P11")[0]).toContain("his tap on his site");
      expect(kept(r).tapped.row.line).toContain("Call the county again");
      expect([from, r.relayed().match(new RegExp(`closed the row of P11, which ${from} had changed since`, "g"))?.length ?? 0, (r.upstream("state/notes/P11.md") ?? "").includes("closed the row of P11")]).toEqual([from, told, told === 1 && from !== "cain"]);
      if (told) expect(sh(["git", "log", "-1", "-p", `--grep=${/--grep="([^"]+)"/.exec(r.relayed())![1]}`], r.cfg.dir)).toContain("Call the county again");
    }
  }, 120_000);
  test("while their folder isn't root's own with only plain files in it, his taps wait: all else goes on, and Cain hears it once", () => {
    const bad: [string, (r: ReturnType<typeof keeper>) => void, (r: ReturnType<typeof keeper>) => void][] = [
      ["a file there", (r) => { rmSync(r.dir, { recursive: true }); writeFileSync(r.dir, "x"); }, (r) => { rmSync(r.dir); mkdirSync(r.dir); }],
      ["a link", (r) => { renameSync(r.dir, `${r.dir}-2`); symlinkSync(`${r.dir}-2`, r.dir, "junction"); }, (r) => { unlinkSync(r.dir); renameSync(`${r.dir}-2`, r.dir); }],
      ["a folder in it", (r) => mkdirSync(join(r.dir, "x.json")), (r) => rmSync(join(r.dir, "x.json"), { recursive: true })],
    ];
    if (process.getuid) bad.push(["others can write", (r) => chmodSync(r.dir, 0o770), (r) => chmodSync(r.dir, 0o700)]);
    for (const [name, spoil, mend] of bad) {
      const r = keeper(), waits = () => r.relayed().match(/His taps on his site wait/g)?.length ?? 0;
      r.tap(req);
      spoil(r);
      for (const n of [1, 2]) {
        r.cain({ id: `cain-000${n}`, ops: [{ op: "note", item: "P44", text: "x" }] });
        expect([name, queued(r.cfg), cycle(r.cfg).ok, r.outcome(`cain-000${n}`)?.state, r.outcome(req.id), queued(r.cfg), waits()]).toEqual([name, true, true, "done", null, false, 1]);
      }
      mend(r);
      r.tap(req);
      cycle(r.cfg);
      expect([name, r.outcome(req.id)?.state, waits()]).toEqual([name, "done", 1]);
    }
  }, 120_000);
  test("none of the choices, taken back once: a second time, in the same round or later, is a conflict, and Cain hears one line", () => {
    const f = list(thing("P11", CHOICE)), r = keeper(f), base = thingHash(thingOf(f, "P11"));
    const send = (...xs: unknown[]) => { for (const x of xs) r.tap(x); expect(cycle(r.cfg).ok).toBe(true); };
    const none = (n: number) => request("pick", "P11", base, { pick: "none" }, id(n)), undo = (n: number, of: number) => request("undo", "P11", base, { undoes: id(of) }, id(n));
    const states = (...ns: number[]) => ns.map((n) => r.outcome(id(n))?.state), told = () => r.relayed().match(/stop looking for others/g)?.length ?? 0;
    send(none(1));
    expect(kept(r, id(1)).tapped).toEqual({ now: base, was: {} });
    send(undo(2, 1), undo(3, 1));
    send(undo(4, 1));
    expect([states(1, 2, 3, 4), told()]).toEqual([["done", "done", "conflict", "conflict"], 1]);
    // The buttons are his again: the same answer, and taking that one back, go the same way, in one round too.
    send(none(5), undo(6, 5));
    expect([states(5, 6), told(), r.upstream(F)]).toEqual([["done", "done"], 2, f[F]!]);
  }, 60_000);
  test("a step whose words didn't fit: the record shows them just as Cain is told to look", () => {
    const was = thing("P11", { ...MINE, next: LONG }), r = keeper(list(was));
    r.tap(request("step", "P11", thingHash(was)));
    cycle(r.cfg);
    const [, grep] = /git log -1 -p --grep="([^"]+)" -- state\/life\.json/.exec(r.relayed())!;
    expect(sh(["git", "log", "-1", "-p", `--grep=${grep}`, "--", F], r.cfg.dir)).toContain(`"next": "${LONG}"`);
    expect(r.relayed()).not.toContain("makers");
  }, 120_000);
  test("from nowhere else, by its name or its ids, and nobody else's spends a tap's id", () => {
    const r = keeper(), cain = (name: string, q: object) => writeFileSync(join(r.cfg.queue, name), JSON.stringify(q)), other = { ...req, id: "other-0001" };
    r.inbox(["a.json", req], ["b.json", other], ["c.json", { id: id(3), from: "laptop:abc", ops: [{ op: "take", item: "P11", for: "a chat" }] }]);
    cain(`${req.id}.json`, req);
    cain("d.json", { ...req, from: "cain" });
    cain("e.json", other);
    r.tap({ ...other, from: "cain" }, "f.json");
    cycle(r.cfg);
    for (const was of [`${req.id}~a.json`, "other-0001~b.json", `${id(3)}~c.json`, `${req.id}~${req.id}.json`, `${req.id}~d.json`, "other-0001~e.json", "other-0001"]) expect([was, r.states(was)]).toEqual([was, ["rejected"]]);
    expect([r.outcome(req.id), r.states(req.id), r.upstream(F), readdirSync(r.cfg.queue), r.left()]).toEqual([null, [], FILES[F]!, [], []]);
    r.tap(req);
    expect(queued(r.cfg)).toBe(true);
    cycle(r.cfg);
    expect(r.outcome(req.id)).toMatchObject({ state: "done" });
  }, 120_000);
  test.skipIf(!Bun.which("jq"))("record.sh submit takes neither his site's name nor its ids", () => {
    const r = rig(FILES), q = join(r.root, "q"), file = join(r.root, "ask.json");
    const submit = (more: object) => {
      writeFileSync(file, JSON.stringify({ ...req, id: "cain-0001", from: "cain", ...more }));
      return Bun.spawnSync(["bash", join(import.meta.dir, "../rootfs/opt/cain/record.sh"), "submit", file], { env: cleanEnv({ RECORD_QUEUE: q }) }).exitCode;
    };
    expect([submit({ from: "site" }), submit({ id: id(1) }), submit({ id: "Site-1" })]).toEqual([2, 2, 2]);
    expect(submit({})).toBe(0);
    expect(readdirSync(q).length).toBe(1);
  }, 60_000);
});

// A tap on his own list, as the keeper takes it (record/site.ts): what it changes, the row that goes with it, and what
// taking it back needs. Every item and thing here is invented.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_BYTES, owedThings, parseRequest, plan, type Hold, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { thingHash } from "../rootfs/opt/cain/record/things.ts";
import { sameWords, stamped as stampedOver, unstale } from "../rootfs/opt/cain/record/marks.ts";
import { brokeBy, siteProblem, siteSummary } from "../rootfs/opt/cain/record/site.ts";
import { blobSha, cycle } from "../rootfs/opt/cain/record/main.ts";
import { ACT_WHY, actSet, afterStep, STEP_NEXT } from "../rootfs/opt/cain/surface/shared/act.ts";
import EXAMPLES from "../../tests/fixtures/site-acts.json";
import { turns } from "../../tests/fixtures/site-turns.ts";
import { cleanLife, whoOf } from "../rootfs/opt/cain/surface/shared/life.ts";
import { PENDING, T0, cleanEnv, rig, sh } from "./rig.ts";
// A mark set over what the file keeps: a field that is undefined here is none there.
const stamped: typeof stampedOver = (t) => stampedOver(JSON.parse(JSON.stringify(t)));

const P = "state/PENDING.md", L = "state/later.md", F = "state/life.json", C = "state/commitments.json";
const LATER = "# Later\n\n| Id | Area | Title | Asked | Written |\n|---|---|---|---|---|\n| L001 | farm | Paint the shed |  | 2026-10-01 |\n| L003 | home | Shelves |  |  |\n";
const thing = (id: string, more = {}) => ({ id, t: "Fix the gate", a: "home", who: "wait", whom: "the county", can: "Ring them", when: "week", proof: "note 12", ...more });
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
    for (const ok of [good, as("later", { day: "2026-12-01" }), as("pick", { pick: "none" }), as("pick", { pick: "0", day: "2026-12-01" }), as("undo", { undoes: TAP })]) expect(siteProblem(ok)).toBeNull();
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
    "a day with none of these": as("pick", { pick: "none", day: "2026-12-01" }),
    "a day that is no day, with a pick": as("pick", { pick: "0", day: "soon" }),
    "a choice that is none": as("pick", { pick: "9" }),
    "a tap taken back that isn't named": as("undo", {}),
    "a tap taken back by another's name": as("undo", { undoes: "cain-0001" }),
  })) test(`never ${name}`, () => expect(send(bad, FILES)).toMatchObject({ state: "rejected" }));
  test("never what becomes of the thing, nor any other field: each is refused by its name, and one that is no name isn't said", () => {
    const more = { set: { end: "done" }, over: { t: "Fix the gate" }, new: { t: "x" }, was: "N7", id: "P11", row: { list: "open", line: "x" }, day: "2026-12-01", pick: "0", undoes: TAP, tapped: {} };
    for (const [f, v] of Object.entries(more)) expect(send({ ...good, ops: [{ ...op, [f]: v }] }, FILES)).toEqual({ state: "rejected", reason: `site can't send ${f}` });
    for (const x of ["set", "day"]) expect(send(as("undo", { undoes: TAP, [x]: {} }), FILES).reason).toBe(`site can't send ${x}`);
    expect(send({ ...good, note: { text: "x" } }, FILES).reason).toBe("site can't send note");
    expect(send({ ...good, ops: [{ ...op, "the gate, $40": 1 }] }, FILES).reason).toBe("site can't send that");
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

test("home and his page have one answer to whose move a thing is and what is next", () => expect(turns({ cleanLife, whoOf, actSet })).toEqual({ n: 75, wrong: [] }));

describe("done and let go", () => {
  test("close the row with his tap as the evidence, and taking it back puts both as they were", () => {
    const out = tap("done", "P11"), now = after(FILES, out);
    expect(out).toMatchObject({ state: "ok", tapped: { row: { list: "open", line: rows(PENDING, "P11")[0], head: PENDING.split("\n").find((l) => l.startsWith("| ID |")) } } });
    expect(rows(now[P], "P11")).toHaveLength(1);
    expect(rows(now[P], "P11")[0]).toMatch(/: his tap on his site, [A-Z][a-z]{2} \d+, .*\d:\d\d [AP]M \|/);
    expect(out.tapped.now).toBe(thingHash(bare(thingOf(now, "P11"))));
    const undo = undoOf("P11", out, now), back = after(now, undo);
    expect(undo).toMatchObject({ state: "ok" });
    expect(undo.tell).toContain("took back his tap on P11");
    expect(thingOf(back, "P11")).toEqual(THINGS[0]);
    expect(back[P]!.split("\n").sort()).toEqual(PENDING.split("\n").sort());
    expect(rows(back[P], "P11")).toEqual(rows(PENDING, "P11"));
    // A tap from before the columns were kept with the row comes back too, unless the row no longer fits under them.
    const { head: _, ...old } = out.tapped.row;
    expect(after(now, undoOf("P11", out, now, old))[P]).toBe(back[P]!);
    expect(undoOf("P11", out, now, { ...old, line: `${old.line} one more |` }).writes.has(P)).toBe(false);
    // Nor when two of the columns have changed places since: as many, and every cell would stand under another name.
    const other = { ...now, [P]: now[P]!.replace("| Who | Next step |", "| Next step | Who |") }, kept = undoOf("P11", out, other, old);
    expect([rows(after(other, kept)[P], "P11"), kept.tell]).toEqual([rows(other[P], "P11"), expect.stringContaining("so it was left: put it right")]);
  });
  test("one put off leaves that list, and comes back to it", () => {
    const out = tap("gone", "L001"), now = after(FILES, out);
    expect(rows(now[L], "L001")).toEqual([]);
    expect(out.tapped.row).toEqual({ list: "later", line: rows(LATER, "L001")[0], head: LATER.split("\n")[2] });
    // Under other columns the row would say another thing, so it isn't put back by itself.
    const other = { ...now, [L]: now[L]!.replace("| Asked | Written |", "| Written | Asked |") };
    expect(rows(after(other, undoOf("L001", out, other))[L], "L001")).toEqual([]);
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
    const req = request("undo", "P11", out.tapped.now, { undoes: TAP }), { was: _, ...old } = out.tapped;
    for (const was of [undefined, { state: "conflict" }, { tapped: old }]) expect(send(req, now, {}, () => was)).toEqual({ state: "rejected", reason: "thing P11: nothing is kept to put it back to" });
    expect(send(req, now, {}, () => ({ tapped: { ...out.tapped, now: "x" } }))).toEqual({ state: "conflict", reason: "thing P11: it changed since that tap" });
  });
  test("another item's row, or one of another shape, never goes in", () => {
    for (const line of ["| P99 | a | b | c | d | e | f |", "| P11 | short |"]) expect(undo(now, { ...out.tapped.row, line }).writes.has(P)).toBe(false);
    const other = after(now, tap("done", "P44", now)), done = rows(other[P], "P44")[0];   // nor does another item's Done row go
    expect(undo(other, { ...out.tapped.row, done }).writes.has(P)).toBe(false);
  });
  test("with commitments in force the open row gets one", () => {
    const u = undo({ ...now, [C]: JSON.stringify({ format: 1, next: 1, enforced: true, list: [] }) });
    expect(u).toMatchObject({ state: "ok" });
    expect(JSON.parse(u.writes.get(C)).list).toMatchObject([{ item: "P11", state: "outstanding", waits: "assistant" }]);
  });
  test("brought back days later with no row kept: Cain opens it again", () => {
    const u = send(request("back", "P11", out.tapped.now), now);
    expect(u).toMatchObject({ state: "ok" });
    expect(u.tell).toContain("open it again");
  });
});

test("given to Cain, or answered: he hears it in one line that says nothing of the thing", () => {
  for (const [act, of, more] of [["take", { who: "me", whom: undefined }, {}], ["pick", CHOICE, { pick: "0" }]] as const) {
    const out = tap(act, "P44", list(thing("P44", of)), more);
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

test("a choice with a day: home keeps both, Cain hears whose it is now, and undone it is as it was", () => {
  const LAST = new Date(T0.getTime() + 20 * 86_400_000).toISOString().slice(0, 10), f = list(thing("P11", { ...MINE, where: ["in your drafts"], choice: { q: "Which one?", opts: [{ t: "Ring the county", day: true, who: "me" }, { t: "Write to them", day: true }] } }));
  for (const [pick, who, words] of [["0", "me", "his own to do, so leave it with him"], ["1", "cain", "start on it"]]) {
    const out = tap("pick", "P11", f, { pick, day: LAST }), now = after(f, out), t = thingOf(now, "P11");
    expect([t.who, t.by, t.where, out.tell.includes(`for the day he named (by): ${words}.`)]).toEqual([who, LAST, undefined, true]);
    same(after(now, undoOf("P11", out, now)), f);
  }
  expect(tap("pick", "P11", f, { pick: "0" }).state).not.toBe("ok");
  // Put off with no day to come back: it comes forward, and undone it is put off as it was.
  const off = list(thing("P11", { ...MINE, when: "later", ...(({ choice }) => ({ choice }))(thingOf(f, "P11")) })), out = tap("pick", "P11", off, { pick: "1", day: LAST }), now = after(off, out);
  expect(thingOf(now, "P11").when).toBe("now");
  same(after(now, undoOf("P11", out, now)), off);
});
test("a pick while someone owes an answer, on the thing or on its step: home refuses it and nothing of it changes", () => {
  for (const more of [{ who: "wait", whom: "the county" }, { next: "They send the form", steps: [{ t: "They send the form", s: "now", who: "wait" }, { t: "Send it in", s: "later" }, { t: "File it", s: "later" }] }]) {
    const f = list(thing("P44", { ...CHOICE, ...more })), out = tap("pick", "P44", f, { pick: "0" });
    expect([out.state, out.writes]).toEqual(["rejected", undefined]);
  }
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
  });
  test("words too long to keep: he is told where the record has them", () => {
    const f = files({ next: LONG }), out = tap("step", "P11", f);
    expect(thingOf(after(f, out), "P11").next).toBe(STEP_NEXT);
    expect(out.tell).toContain('git log -1 -p --grep="request site-0123456789abcdef-1," -- state/life.json');
    expect(tap("step", "P11", files()).tell).not.toContain("git log");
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
  test("its row still says his step: whoever carries on is told to bring it along, where there is one", () => {
    expect(tap("step", "P11", files()).tell).toContain("bring its row along (its step and Who are still the old ones)");
    expect(tap("step", "P11", files(), {}, { P11: hold("laptop:abc") }).writes.get("state/notes/P11.md")).toContain("bring its row along");
    const f = list(thing("N7", MINE));
    expect(tap("step", "N7", f).tell).not.toContain("row");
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
    expect(out.writes.get("state/notes/P11.md")).toContain("write the next step");
    expect(out.tell).toContain("held by laptop:abc");
    expect(out.tell).not.toContain("write the next step");
    const his = tap("step", "P11", f, {}, { P11: hold("cain") });
    expect([his.tell.includes("write the next step"), his.writes.has("state/notes/P11.md")]).toEqual([true, false]);
  });
  const marked = (more: object, stamp = stamped) => ({ ...FILES, [F]: life([stamp(JSON.parse(JSON.stringify(thing("P11", { ...MINE, mine: "The call", ...more }))))]) });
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
  test("its track moves with it: his step done, the next one on, or the one he gave Cain his; the mark stays, and a tap taken back puts all of it back", () => {
    const steps = [{ t: "Measure it", s: "done" }, { t: "Call the maker", s: "now", who: "me" }, { t: "Hang it", s: "later" }];
    const did = [steps[0], { ...steps[1], s: "done", on: AT.slice(0, 10) }, { ...steps[2], s: "now" }], his = [steps[0], { ...steps[1], who: "cain" }, steps[2]];
    for (const shows of ["all", "name", undefined]) for (const [act, now] of [["step", did], ["take", his]] as const) {
      const f = marked({ steps, shows, can: "Call them", mine: undefined }), out = tap(act, "P11", f), got = thingOf(after(f, out), "P11");
      expect([got.who, got.steps, got.shows, unstale(got)]).toEqual(["cain", now, shows, got]);
      expect(out.tell).not.toContain(MARK);
      same(after(after(f, out), undoOf("P11", out, after(f, out))), f);
    }
    const part = marked({ steps, next: "Call the maker about a day", shows: "all" }), out = tap("step", "P11", part), got = thingOf(after(part, out), "P11");
    expect([got.who, got.steps, got.shows]).toEqual(["cain", steps, "all"]);
    const waits = marked({ steps, who: "wait", whom: "The maker" });   // the step that is on says it is his
    expect(thingOf(after(waits, tap("step", "P11", waits)), "P11")).toMatchObject({ who: "cain", steps: did });
  });
  test("a track that was never sound is no fault of his tap: it stays as it was, and only Cain is told to put it right", () => {
    for (const steps of ["Measure it", [], [{ t: "Measure it", s: "now", who: "wait" }, { t: "Call the maker", s: "now" }, { t: "Hang it", s: "later" }]]) {
      const f = marked({ steps, shows: "all", can: "Call them", mine: undefined });
      for (const [act, more] of [["step"], ["take"], ["done"], ["later", { day: "2026-12-01" }]] as const) {
        const out = tap(act, "P11", f, more), now = after(f, out);
        expect([act, out.state, thingOf(now, "P11").steps]).toEqual([act, "ok", steps]);
        same(after(now, undoOf("P11", out, now)), f);
      }
      const op = { op: "thing", item: "P11", set: { when: "now" } };
      expect(send({ id: "cain-1", from: "cain", kind: "change", summary: "Sooner", ops: [op] }, f)).toMatchObject({ state: "rejected", reason: expect.stringMatching(/^thing P11: steps/) });
    }
  });
  test("nor is one read for his tap when its first step on is the very one he taps under", () => {
    const [a, b, c] = ["Call the maker", "Measure it", "Hang it"].map((t) => ({ t, s: "now", who: "me" }));
    for (const steps of [[a, b, { ...c, s: "later" }], [a, { ...b, s: "later" }], [a, b]]) {
      const f = marked({ steps, can: "Call them", mine: undefined, shows: "all" });
      for (const act of ["step", "take"]) {
        const out = tap(act, "P11", f), now = after(f, out), got = thingOf(now, "P11");
        expect([act, out.state, got.who, got.steps]).toEqual([act, "ok", "cain", steps]);
        same(after(now, undoOf("P11", out, now)), f);
      }
    }
  });
  test("nor is a place, an option or a mark that was never sound: every tap is taken, and can be taken back", () => {
    const choice = { q: "Which?", opts: [{ t: "Red", who: "wait" }, { t: "Blue" }] };
    for (const odd of [{ where: ["http://shop.example"] }, { where: "in the shed" }, { choice }, { shows: "some" }] as Record<string, unknown>[]) {
      const f = marked({ ...odd, can: "Call them", mine: undefined });
      for (const [act, more] of [...("choice" in odd ? [["pick", { pick: "0" }] as const] : [["step"] as const, ["take"] as const]), ["done"], ["later", { day: "2026-12-01" }]] as const) {
        const out = tap(act, "P11", f, more), now = after(f, out);
        expect([act, out.state, out.reason]).toEqual([act, "ok", undefined]);
        if (act !== "done" && act !== "later") expect(thingOf(now, "P11").who).toBe("cain");
        same(after(now, undoOf("P11", out, now)), f);
      }
    }
  });
  test("a sound track stays sound whatever he taps on it, and were a tap ever to break one, Cain would hear which part", () => {
    for (const done of [0, 1, 3]) for (const left of [0, 1, 2]) for (const who of ["me", "cain", "wait", undefined]) for (const [act, more] of [["step"], ["take"], ["pick", { pick: "0" }]] as const) {
      const steps = [...Array(done).fill(0).map((_, i) => ({ t: `Part ${i}`, s: "done" })), { t: "Call the maker", s: "now", who }, ...Array(left).fill(0).map((_, i) => ({ t: `Rest ${i}`, s: "later" }))];
      if (steps.length < 3) continue;
      const f = marked({ steps, shows: "all", can: "Call them", mine: undefined, ...(act === "pick" && { choice: CHOICE.choice }) }), out = tap(act, "P11", f, more);
      if (out.state !== "ok") continue;
      expect([brokeBy(thingOf(f, "P11"), thingOf(after(f, out), "P11"), "America/New_York", T0), out.tell.includes("can't show all")]).toEqual([null, false]);
    }
    const sound = thingOf(marked({ steps: [{ t: "Measure it", s: "done" }, { t: "Call the maker", s: "now" }, { t: "Hang it", s: "later" }] }), "P11"), bad = { ...sound, steps: [] };
    expect([brokeBy(sound, bad, "America/New_York", T0), brokeBy(bad, bad, "America/New_York", T0)]).toEqual([expect.stringMatching(/^steps: /), null]);
  });
  test("once Cain changed its track, a tap isn't taken back over it, and a change he made to the track from before the tap doesn't land over the tap", () => {
    const steps = [{ t: "Call the maker", s: "now", who: "me" }, { t: "Hang it", s: "later", who: "cain" }, { t: "Paint it", s: "later" }], f = marked({ steps, shows: "all" }), out = tap("step", "P11", f), now = after(f, out), [did, on, last] = thingOf(now, "P11").steps;
    const cain = (files: Files, op: object) => send({ id: "cain-1", from: "cain", kind: "change", summary: "The track", ops: [{ op: "thing", item: "P11", ...op }] }, files);
    for (const track of [[did, on, { ...last, t: "Paint it green" }], [did, { ...on, s: "done" }, { ...last, s: "now" }], [did, { ...on, who: "wait" }, last]]) {
      const wrote = cain(now, { set: { steps: track }, over: { steps: [did, on, last] } }), then = after(now, wrote);
      expect([wrote.state, thingOf(then, "P11").steps]).toEqual(["ok", track]);
      expect(undoOf("P11", out, then)).toEqual({ state: "conflict", reason: "thing P11: it changed since that tap" });
    }
    const { id: _, shows: __, shows_of: ___, ...read } = thingOf(f, "P11"), set = { steps: [steps[0], steps[1], { ...steps[2], t: "Paint it green" }], shows: "all" };
    for (const over of [undefined, { t: read.t }]) {   // never over a track he says nothing of
      const out = cain(f, { set: { steps: set.steps }, over });
      expect([out.state, out.reason]).toEqual(over ? ["conflict", "thing P11: its steps changed since they were read"] : ["rejected", "thing P11: it has steps, and these came without over, the steps as read"]);
    }
    expect(cain(marked({ shows: "all" }), { set: { steps: set.steps }, over: { t: read.t } }).state).toBe("ok");   // there were none
    for (const op of [{ set, over: read }, { set: { steps: set.steps }, over: { steps } }]) {
      expect(cain(f, op).state).toBe("ok");
      expect(cain(now, op)).toEqual({ state: "conflict", reason: "thing P11: its steps changed since they were read" });
    }
    expect(cain(now, { set: { steps: [did, on] }, over: { steps: [did, on, last] } }).state).toBe("rejected");   // still judged
  });
  test("his last step leaves every step done and the thing open with Cain, and taken back it is as it was", () => {
    const steps = [{ t: "Measure it", s: "done" }, { t: "Order it", s: "done" }, { t: "Call the maker", s: "now", who: "me" }], f = marked({ steps, shows: "all" }), out = tap("step", "P11", f), now = after(f, out), got = thingOf(now, "P11");
    expect([out.state, got.end, got.ended, got.who, got.next, got.steps]).toEqual(["ok", undefined, undefined, "cain", afterStep("Call the maker"), [steps[0], steps[1], { ...steps[2], s: "done", on: AT.slice(0, 10) }]]);
    expect(out.tell).toContain("or end it if that was the last one");
    const back = after(now, undoOf("P11", out, now));
    same(back, f);
    expect([back[P], back[L]]).toEqual([f[P], f[L]]);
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

describe("today is the keeper's own, in the list's time zone", () => {
  const night = (iso: string, day: string) => send(request("later", "P44", thingHash(THINGS[1]), { day }), FILES, {}, undefined, new Date(iso));
  test("a day that was today when he tapped and is past now: refused in words, and nothing is written", () => {
    expect(night("2026-11-12T04:59:00Z", "2026-11-11").state).toBe("ok");   // 11:59 PM in New York
    expect(night("2026-11-12T05:01:00Z", "2026-11-11")).toEqual({ state: "rejected", reason: "thing P44: That day has passed." });
  });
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
  const waits = { ...FILES, [F]: life([stamped(thing("P44", { shows: "all", who: "wait", whom: "the county" }))]) };
  expect(tap("take", "P44", waits).tell).toEndWith(OFF); // whom it waited on is one of its words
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
    for (const set of [{ next: "Ring the city" }, { who: "wait", whom: "the city" }, { by: "2026-12-01" }, { when: "later", back: "2026-12-01" }, CHOICE]) {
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

test("one put off and brought back is to be started, not opened again", () => {
  const f = { ...list(thing("P50", { when: "later", back: "2026-12-01" })), [L]: LATER.replaceAll("L001", "P50") };
  expect(tap("back", "P50", f).tell).toStartWith("Dane brought P50 back on his site. It's still among those put off: start it.");
});

describe("through the keeper", () => {
  cleanEnv();
  const req = request("take", "P11", thingHash(THINGS[0]));
  // What the record's own log keeps of it, which no outcome file does.
  const kept = (r: ReturnType<typeof rig>, id = req.id) => readFileSync(join(r.cfg.dir, "log", "requests", readdirSync(join(r.cfg.dir, "log", "requests"))[0]!), "utf8").trim().split("\n").map((l) => JSON.parse(l)).findLast((o) => o.id === id);
  test("from this machine's queue; the outcome is kept for the link, and Cain hears one line, once", () => {
    const r = rig(FILES as Record<string, string>), send = () => { writeFileSync(join(r.cfg.queue, "a.json"), JSON.stringify(req)); return cycle(r.cfg); };
    expect(send().ok).toBe(true);
    expect(r.outcome(req.id)).toMatchObject({ state: "done", from: "site" });
    expect(kept(r)).toMatchObject({ tell: expect.any(String), tapped: { now: thingHash(JSON.parse(r.upstream(F)!).things[0]), was: { who: "wait", whom: "the county" } } });
    expect(r.relayed()).toContain("gave you P11");
    send();
    expect(r.outcome(req.id)).toMatchObject({ state: "done" });
    expect(r.relayed().match(/gave you P11/g)).toHaveLength(1);
    writeFileSync(join(r.cfg.queue, "b.json"), JSON.stringify({ ...req, id: "site-0123456789abcdef-2" }));
    cycle(r.cfg);
    expect(r.outcome("site-0123456789abcdef-2")).toMatchObject({ state: "conflict" });
    expect(r.relayed()).not.toContain("Your record change");
    // Stopped once GitHub had it, before its outcome: the link sends it again, and both hear of it.
    rmSync(join(r.cfg.outcomes, `${req.id}.json`));
    send();
    expect(r.outcome(req.id)).toMatchObject({ state: "done" });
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
    expect(r.outcome(req.id)).toMatchObject({ state: "done", summary: was.summary, reason: was.reason });
    expect([Object.keys(r.outcome(req.id)!).filter((k) => k === "tapped" || k === "tell"), JSON.stringify(r.outcome(req.id)).includes("county")]).toEqual([[], false]);
    expect([r.upstream(F), readdirSync(r.cfg.queue)]).toEqual([list, []]);
    expect(r.outcome(cain.id)?.id).toBe(cain.id);
    expect(r.relayed().match(/gave you P11/g)).toHaveLength(1);
    expect(readdirSync(r.cfg.outcomes).sort()).toEqual([`${cain.id}.json`, `${req.id}.json`]);
  }, 30_000);
  test("a claimed request is never written over by another of its name", () => {
    const r = rig(FILES as Record<string, string>), file = join(r.cfg.queue, `${req.id}.json`), claimed = join(r.cfg.queue, `${req.id}.taken.json`);
    writeFileSync(claimed, JSON.stringify(req));
    writeFileSync(file, JSON.stringify({ ...req, ops: [{ ...req.ops[0], act: "gone" }], summary: siteSummary("gone") }));
    cycle(r.cfg);
    expect([JSON.parse(r.upstream(F)!).things[0].who, readdirSync(r.cfg.queue)]).toEqual(["cain", [`${req.id}.json`]]);
    cycle(r.cfg);
    expect([readdirSync(r.cfg.queue), r.states(req.id)]).toEqual([[], ["done"]]);
  }, 30_000);
  test("done and taken back, each by the record's own word", () => {
    const r = rig(FILES as Record<string, string>), id = "site-0123456789abcdef-7", back = "site-0123456789abcdef-8";
    r.cain(request("done", "P11", thingHash(THINGS[0]), {}, id));
    cycle(r.cfg);
    r.cain(request("undo", "P11", kept(r, id).tapped.now, { undoes: id }, back));
    cycle(r.cfg);
    expect([r.outcome(back)?.state, rows(r.upstream(P)!, "P11")]).toEqual(["done", rows(PENDING, "P11")]);
    same({ [F]: r.upstream(F)! }, FILES);
    // One undo is not itself taken back.
    r.cain(request("undo", "P11", thingHash(JSON.parse(r.upstream(F)!).things[0]), { undoes: back }, "site-0123456789abcdef-6"));
    cycle(r.cfg);
    expect(r.outcome("site-0123456789abcdef-6")).toMatchObject({ state: "rejected" });
  }, 30_000);
  test("none of the choices, taken back once: a second time, in the same round or later, is a conflict, and Cain hears one line", () => {
    const f = list(thing("P11", CHOICE)), r = rig(f as Record<string, string>), id = (n: number) => `site-0123456789abcdef-${n}`, base = thingHash(thingOf(f, "P11"));
    const send = (...xs: Record<string, unknown>[]) => { for (const x of xs) r.cain(x); expect(cycle(r.cfg).ok).toBe(true); };
    const none = (n: number) => request("pick", "P11", base, { pick: "none" }, id(n)), undo = (n: number, of: number, b = base) => request("undo", "P11", b, { undoes: id(of) }, id(n));
    const states = (...ns: number[]) => ns.map((n) => r.outcome(id(n))?.state), told = () => r.relayed().match(/stop looking for others/g)?.length ?? 0;
    send(none(1));
    expect([kept(r, id(1)).tapped, r.upstream(F)]).toEqual([{ now: base, was: {} }, f[F]!]);
    send(undo(2, 1), undo(3, 1));
    send(undo(4, 1));
    expect([states(1, 2, 3, 4), told(), r.upstream(F)]).toEqual([["done", "done", "conflict", "conflict"], 1, f[F]!]);
    // The buttons are his again: the same answer, and taking that one back, go the same way.
    send(none(5));
    send(undo(6, 5));
    expect([states(5, 6), told()]).toEqual([["done", "done"], 2]);
    // Once Cain changed the question there is nothing to go back to.
    send(none(7));
    send({ id: "cain-0001", from: "cain", kind: "change", summary: "x", ops: [{ op: "thing", item: "P11", set: { choice: { q: "Which one?", opts: [{ t: "Ring the city" }, { t: "Leave it" }] } } }] });
    const now = r.upstream(F)!;
    expect([r.outcome("cain-0001")?.state, now === f[F]]).toEqual(["done", false]);
    send(undo(8, 7, thingHash(JSON.parse(now).things[0])));
    expect([states(8), r.outcome(id(8))?.reason, told(), r.upstream(F)]).toEqual([["conflict"], "thing P11: it changed since that tap", 2, now]);
  }, 60_000);
  test("a step whose words didn't fit: the record shows them just as Cain is told to look", () => {
    const did = LONG, was = { ...THINGS[0], ...MINE, next: did };
    const r = rig({ ...FILES, [F]: life([was]) } as Record<string, string>), id = "site-0123456789abcdef-9";
    r.cain(request("step", "P11", thingHash(JSON.parse(JSON.stringify(was))), {}, id));
    cycle(r.cfg);
    const [, grep] = /git log -1 -p --grep="([^"]+)" -- state\/life\.json/.exec(r.relayed())!;
    expect(sh(["git", "log", "-1", "-p", `--grep=${grep}`, "--", F], r.cfg.dir)).toContain(`"next": "${did}"`);
    expect(r.relayed()).not.toContain("makers");
  }, 30_000);
  test("one an older link filed, with what becomes of the thing in it: refused by name, and nothing is written", () => {
    const r = rig(FILES as Record<string, string>);
    r.cain({ ...req, ops: [{ ...req.ops[0], set: { who: "cain" } }] });
    cycle(r.cfg);
    expect([r.outcome(req.id)?.state, r.outcome(req.id)?.reason, r.upstream(F)]).toEqual(["rejected", "site can't send set", FILES[F]!]);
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

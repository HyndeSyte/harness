// The expect op (a check that changes nothing and fails the whole request), and the one
// change the nightly stall check may make to a row someone else holds. The keeper's rules
// (core.ts), then one round end to end for what Cain hears (main.ts).
import { describe, expect, test } from "bun:test";
import {
  NEVER, STALL, openCell, openRow, parseRequest, plan, rowHash,
  type Holds, type Plan, type Request, type Tree,
} from "../rootfs/opt/cain/record/core.ts";
import { cycle, lentLines } from "../rootfs/opt/cain/record/main.ts";
import { A, B, PENDING, T0, rig } from "./rig.ts";

const P = "state/PENDING.md";
const take = (item: string, f: string) => ({ op: "take", item, for: f });
const want = (item: string, x: Record<string, unknown>) => ({ op: "expect", item, ...x });
const note = (item: string, text = "a word") => ({ op: "note", item, text });
const hold = (holder: string) => ({ holder, for: "x", branches: [], taken: T0.toISOString(), renewed: T0.toISOString() });

function world(text = PENDING, held: Holds = {}) {
  const files: Record<string, string> = { [P]: text };
  let holds = held, n = 0;
  const t: Tree = { read: (p) => files[p] ?? null, sha: () => null };
  return {
    files,
    get holds() { return holds; },
    run(from: string, ops: any[]): Plan {
      const parsed = parseRequest(JSON.stringify({ id: `req-${++n}-abcd`, from, kind: "change", summary: "s", ops }));
      if (parsed.error) return { state: "rejected", reason: parsed.error };
      const p = plan(parsed.req as Request, t, { at: T0, holds, tz: "America/New_York" });
      if (p.state === "ok") {
        for (const [k, v] of p.writes) { if (v === null) delete files[k]; else files[k] = v; }
        holds = p.holds;
      }
      return p;
    },
    row: (id: string) => openRow(files[P], id)!,
    base: (id: string) => rowHash(openRow(files[P], id)!),
  };
}
// The reopen the stall check sends for a held row: the expect, then the two cells.
const reopen = (w: ReturnType<typeof world>, id: string, set: Record<string, string> = { "Waits for": "", "Next step": "Reopened 2026-11-11: P33 is closed. Start the Build" }) =>
  [want(id, { hash: w.base(id) }), { op: "row", item: id, base: w.base(id), set }];

describe("expect", () => {
  test("its shape: an item, and a hash or a state, never both or neither", () => {
    const r = (op: any) => parseRequest(JSON.stringify({ id: "abc123", from: A, kind: "change", summary: "s", ops: [op] })).error;
    expect(r(want("P33", { hash: "a".repeat(40) }))).toBeUndefined();
    expect(r(want("p33", { state: "open" }))).toBeUndefined();
    expect(r(want("P33", { state: "done" }))).toBeUndefined();
    expect(r(want("P33", {}))).toContain("needs hash");
    expect(r(want("P33", { hash: "a".repeat(40), state: "open" }))).toContain("one of them");
    expect(r(want("P33", { hash: "xyz" }))).toContain("hash must be");
    // Upper-case hex is the same hash: read in lower case.
    const up = parseRequest(JSON.stringify({ id: "abc123", from: A, kind: "change", summary: "s", ops: [want("P33", { hash: "AB".repeat(20) })] }));
    expect(up.error).toBeUndefined();
    expect((up.req!.ops![0] as any).hash).toBe("ab".repeat(20));
    expect(r(want("P33", { state: "closed" }))).toContain("state must be open or done");
    expect(r({ op: "expect", hash: "a".repeat(40) })).toContain("needs an item id");
  });

  test("one that holds lets the rest through and writes nothing of its own", () => {
    const w = world();
    const before = w.files[P];
    const p = w.run(A, [want("P33", { hash: w.base("P33") }), want("P44", { state: "open" }), want("P06", { state: "done" }), note("P33")]);
    expect(p.state).toBe("ok");
    expect(w.files[P]).toBe(before);
    expect(Object.keys(w.files).sort()).toEqual(["state/PENDING.md", "state/notes/P33.md"]);
    expect(w.holds).toEqual({});
  });

  test("one that doesn't hold is a conflict, and nothing in the request is applied", () => {
    for (const [op, why] of [
      [want("P33", { hash: "b".repeat(40) }), "expect P33: its row changed since it was read"],
      [want("P99", { hash: "b".repeat(40) }), "expect P99: it isn't an open row in state/PENDING.md"],
      [want("P06", { state: "open" }), "expect P06: it isn't open"],
      [want("P33", { state: "done" }), "expect P33: it isn't in Done"],
      [want("P99", { state: "done" }), "expect P99: it isn't in Done"],
    ] as const) {
      const w = world();
      // The check comes last: the take and the note before it are dropped with it.
      const p = w.run(A, [take("P44", "x"), note("P44"), op]);
      expect(p).toEqual({ state: "conflict", reason: why });
      expect(w.files).toEqual({ [P]: PENDING });
      expect(w.holds).toEqual({});
    }
  });

  test("it reads the record as the ops before it left it", () => {
    const w = world();
    const was = w.base("P44");
    // After the edit the old hash no longer holds; after the close the item is in Done.
    expect(w.run("cain", [{ op: "row", item: "P44", base: was, set: { "Waits for": "" } }, want("P44", { hash: was })]).state).toBe("conflict");
    expect(w.run("cain", [want("P44", { state: "open" }), { op: "row-close", item: "P44", evidence: "done" }, want("P44", { state: "done" })]).state).toBe("ok");
    expect(w.run("cain", [want("P44", { state: "open" }), note("P44")]).state).toBe("conflict");
  });

  test("ids that differ only in case are one item: a doubled row or a variant still open is a conflict", () => {
    const twin = PENDING.replace("| P44 |", "| p44 | A twin in lower case | Build | x | | y | Nov 11 |\n| P44 |");
    let w = world(twin);
    const hash = rowHash(openRow(twin, "P44")!);
    expect(w.run(A, [want("P44", { hash }), note("P33")])).toEqual({ state: "conflict", reason: "expect P44: more than one open row has that id (in any case)" });
    expect(w.run(A, [want("P44", { state: "open" }), note("P33")])).toEqual({ state: "conflict", reason: "expect P44: more than one open row has that id (in any case)" });
    // The held row is not lent either, whatever the expect.
    w = world(twin, { P44: hold(B) });
    expect(w.run(STALL, [want("P44", { hash }), { op: "row", item: "P44", base: hash, set: { "Waits for": "" } }]).state).toBe("conflict");
    expect(w.files[P]).toBe(twin);
    // In Done, and open again in lower case: not done.
    const back = PENDING.replace("| P44 |", "| p06 | Open again in lower case | Build | x | | y | Nov 11 |\n| P44 |");
    w = world(back);
    expect(w.run(A, [want("P06", { state: "done" }), note("P33")])).toEqual({ state: "conflict", reason: "expect P06: it isn't in Done" });
    expect(w.run(A, [want("P06", { state: "open" }), note("P33")]).state).toBe("ok");
    // A sole row written in lower case is that item's row; an upper-case hash is the same hash.
    const lower = PENDING.replace("| P44 |", "| p44 |");
    w = world(lower);
    expect(w.run(A, [want("P44", { hash: rowHash(openRow(lower, "p44")!).toUpperCase() }), want("p44", { state: "open" }), note("P33")]).state).toBe("ok");
  });

  test("the hash is of the line as it stands, trailing spaces included: the hash from before they came is stale", () => {
    const w = world(PENDING, { P44: hold(B) });
    const old = reopen(w, "P44");
    w.files[P] = w.files[P].replace("| Nov 11 |\n\n## Done", "| Nov 11 |  \n\n## Done");
    expect(w.row("P44").endsWith("|  ")).toBe(true);
    expect(w.run(A, [want("P44", { hash: (old[0] as any).hash }), note("P33")])).toEqual({ state: "conflict", reason: "expect P44: its row changed since it was read" });
    expect(w.run(STALL, old).state).toBe("conflict");
    expect(w.run(A, [want("P44", { hash: w.base("P44") }), note("P33")]).state).toBe("ok");
    // The lend reads the same line: the current hash lends, and the edit lands on that row.
    expect(w.run(STALL, reopen(w, "P44"))).toMatchObject({ state: "ok", lent: [{ item: "P44", holder: B }] });
    expect(w.row("P44")).toContain("| Reopened 2026-11-11: P33 is closed. Start the Build | |");
  });

  test("alone it is a request that changes nothing; anyone may send one, held item or not", () => {
    const w = world(PENDING, { P33: hold(B) });
    expect(w.run(A, [want("P33", { state: "open" })])).toEqual({ state: "rejected", reason: "changes nothing" });
    expect(w.run("page", [want("P33", { hash: w.base("P33") }), note("P33")]).state).toBe("ok");
    expect(w.holds.P33.renewed).toBe(T0.toISOString());
  });
});

describe("a held row and the stall check", () => {
  test("it sets Waits for and Next step on a row someone else holds, with the expect; the hold stays as it was", () => {
    const held = { P44: { ...hold(B), renewed: "2026-11-11T09:00:00.000Z" } };
    const w = world(PENDING, held);
    const p = w.run(STALL, reopen(w, "P44"));
    expect(p).toMatchObject({ state: "ok", holdsChanged: false, lent: [{ item: "P44", holder: B }] });
    expect(w.row("P44")).toBe("| P44 | Calendar specialist fails his plain commands | Build | Reopened 2026-11-11: P33 is closed. Start the Build | | His words find his PT event | Nov 11 |");
    expect(w.holds).toEqual(held);
    // One cell alone is the same rule.
    const one = world(PENDING, held);
    expect(one.run(STALL, reopen(one, "P44", { "Waits for": "" })).state).toBe("ok");
  });

  test("refused as before: no expect, an expect of another hash or item, or after the row op", () => {
    const refused = { state: "refused", reason: `P44 is held by ${B}` };
    const edit = (w: ReturnType<typeof world>) => ({ op: "row", item: "P44", base: w.base("P44"), set: { "Waits for": "" } });
    let w = world(PENDING, { P44: hold(B) });
    expect(w.run(STALL, [edit(w)])).toEqual(refused);
    expect(w.run(STALL, [want("P44", { state: "open" }), edit(w)])).toEqual(refused);
    expect(w.run(STALL, [want("P33", { hash: w.base("P33") }), edit(w)])).toEqual(refused);
    expect(w.run(STALL, [edit(w), want("P44", { hash: w.base("P44") })])).toEqual(refused);
    // A row that changed after it was read: the expect itself stops it.
    w = world(PENDING, { P44: hold(B) });
    const stale = reopen(w, "P44");
    w.files[P] = w.files[P].replace("Hold the Build until P33 lifts", "Hold the Build");
    expect(w.run(STALL, stale)).toEqual({ state: "conflict", reason: "expect P44: its row changed since it was read" });
    expect(w.row("P44")).toContain("| Hold the Build | after P33 |");
  });

  test("refused as before: any other cell, any other sender, a take, a close, a put of the list", () => {
    const refused = { state: "refused", reason: `P44 is held by ${B}` };
    const w = world(PENDING, { P44: hold(B) });
    for (const set of [{ Who: "Cain" }, { "Waits for": "", "Done when": "x" }, { Item: "x", "Next step": "y" }])
      expect(w.run(STALL, reopen(w, "P44", set))).toEqual(refused);
    for (const from of [A, "cain", "laptop", "laptop:stall-check-2"]) expect(w.run(from, reopen(w, "P44")).state).toBe("refused");
    const ok = want("P44", { hash: w.base("P44") });
    expect(w.run(STALL, [ok, take("P44", "nightly stall check")])).toEqual(refused);
    expect(w.run(STALL, [ok, { op: "row-close", item: "P44", evidence: "x" }])).toEqual(refused);
    expect(w.run(STALL, [ok, { op: "put", path: P, content: PENDING.replace("after P33", ""), base: "new" }]).state).toBe("refused");
    // The allowed edit doesn't open the row to the ops after it.
    expect(w.run(STALL, [...reopen(w, "P44"), { op: "put", path: P, content: PENDING.replace("His words find his PT event", "x"), base: "new" }]).state).toBe("refused");
    expect(w.files[P]).toBe(PENDING);
  });

  test("never when Waits for starts as an approval or a safety hold, the stall check's own list", () => {
    for (const waits of ["approval", "his approval of the plan", "Owner approval", "the owner's approval", "hold", "Safety hold: the drill", "HOLD until spring"]) {
      expect(NEVER.test(waits)).toBe(true);
      const w = world(PENDING.replace("| after P33 |", `| ${waits} |`), { P44: hold(B) });
      expect(openCell(w.files[P], "P44", "Waits for")).toBe(waits);
      expect(w.run(STALL, reopen(w, "P44"))).toEqual({ state: "refused", reason: `P44 is held by ${B}` });
    }
    for (const waits of ["after P33", "approvals from the county", "holding pattern", "after his approval"]) expect(NEVER.test(waits)).toBe(false);
    // A row whose cells can't be told apart safely is never lent.
    const w = world(PENDING.replace("Hold the Build until P33 lifts", "Hold \\| wait"), { P44: hold(B) });
    expect(openCell(w.files[P], "P44", "Waits for")).toBeNull();
    expect(w.run(STALL, reopen(w, "P44")).state).toBe("refused");
  });

  test("a free row is still taken first, and its own held row is edited as any holder's", () => {
    const w = world();
    expect(w.run(STALL, reopen(w, "P44"))).toEqual({ state: "refused", reason: "P44 is Cain's (nobody holds it); take it first" });
    const p = w.run(STALL, [take("P44", "nightly stall check"), ...reopen(w, "P44"), { op: "release", item: "P44" }]);
    expect(p.state).toBe("ok");
    expect((p as any).lent).toBeUndefined();
  });

  test("Cain hears of his own row only: one line for each", () => {
    const o = { id: "stall-1", from: STALL, kind: "change", summary: "s", state: "done" as const, at: T0.toISOString() };
    expect(lentLines(o)).toEqual([]);
    expect(lentLines(o, [{ item: "P44", holder: B }])).toEqual([]);
    expect(lentLines(o, [{ item: "P44", holder: "cain" }, { item: "P33", holder: B }])).toEqual([
      "The nightly stall check changed P44, which you hold (request stall-1): it set Waits for or Next step, nothing else. Read the row again before your next step on it.",
    ]);
  });

  test("end to end: a request that waited behind one of Cain's jobs still tells him when it goes through", () => {
    const r = rig();
    r.cain({ id: "cain-take-44", ops: [take("P44", "his Start tap")] });
    r.cain({ id: "cain-job-33", ops: [{ ...take("P33", "his Start tap"), job: "build one" }] });
    cycle(r.cfg);
    const base = rowHash(openRow(PENDING, "P44")!);
    r.inbox(["1.json", { id: "stall-wait-0001", from: STALL, ops: [take("P33", "nightly stall check"), want("P44", { hash: base }), { op: "row", item: "P44", base, set: { "Waits for": "" } }] }]);
    cycle(r.cfg);
    expect(r.states("stall-wait-0001")).toEqual(["waiting"]);
    expect(r.relayed()).not.toContain("nightly stall check changed");
    r.cain({ id: "cain-job-done", ops: [{ op: "release", item: "P33" }] });
    cycle(r.cfg);
    expect(r.states("stall-wait-0001")).toEqual(["waiting", "done"]);
    expect(r.relayed().match(/The nightly stall check changed P44, which you hold \(request stall-wait-0001\)/g)).toHaveLength(1);
  }, 30_000);

  test("end to end: the keeper applies it, keeps Cain's hold, and tells him once", () => {
    const r = rig();
    r.cain({ id: "cain-take-44", ops: [take("P44", "his Start tap")] });
    cycle(r.cfg);
    const base = rowHash(openRow(PENDING, "P44")!);
    const ops = [want("P44", { hash: base }), want("P33", { state: "open" }), { op: "row", item: "P44", base, set: { "Waits for": "", "Next step": "Reopened 2026-11-11: Nov 11 has come. Start the Build" } }];
    r.inbox(["1.json", { id: "stall-20261111T081700-001", from: STALL, ops }]);
    expect(cycle(r.cfg)).toEqual({ applied: 1, ok: true });
    expect(r.states("stall-20261111T081700-001")).toEqual(["done"]);
    expect(openRow(r.upstream(P)!, "P44")).toContain("| Reopened 2026-11-11: Nov 11 has come. Start the Build | |");
    expect(r.holds().P44).toMatchObject({ holder: "cain" });
    expect(r.relayed().match(/The nightly stall check changed P44, which you hold \(request stall-20261111T081700-001\)/g)).toHaveLength(1);
    // The same edit again: the row moved on, so the expect stops it and Cain hears nothing more.
    r.inbox(["2.json", { id: "stall-20261112T081700-001", from: STALL, ops }]);
    cycle(r.cfg);
    expect(r.states("stall-20261112T081700-001")).toEqual(["conflict"]);
    expect(r.relayed().match(/nightly stall check/g)).toHaveLength(1);
  }, 30_000);
});

// Commitments in the record keeper (docs/design/nothing-stalls.md, part 1: sections 1, 2 and 4, and
// section 8's dry run). Each test names the design rule it holds.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { COMMITMENTS_PATH, PENDING_PATH, commitmentState, notesPath, doneId, inDone, migrationDryRun, nextBy, areasOf, overdueOrder, waitsOnOwner, okDay, overdue, parseCommitments, parseRequest, plan, rowHash,
  type Commitment, type Commitments, type LinkRecords, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { gateDigest } from "../rootfs/opt/cain/record/gates.ts";
import { blobSha, cycle, gitFileAt, migrateDryRunText, overdueLines } from "../rootfs/opt/cain/record/main.ts";
import { A, PENDING, rig, sh } from "./rig.ts";
const sh0 = (cmd: string[]) => sh(cmd, tmpdir());

const AT = new Date("2026-12-19T15:00:00Z");           // 10 AM in his time zone, Saturday Dec 19
const MADE = "2026-12-19T14:00:00.000Z";
const ASK = "1312345678901234567", ASK2 = "1312345678901234568", ASK3 = "1312345678901234569";
const tree = (files: Record<string, string>): Tree => ({ read: (p) => files[p] ?? null, sha: (p) => (p in files ? blobSha(files[p]) : null) });
const store = (list: Partial<Commitment>[], extra: Partial<Commitments> = {}): string => JSON.stringify({
  format: 1, next: list.length + 1, ...extra,
  list: list.map((c, i) => ({ id: `K${i + 1}`, item: "P33", step: { type: "outcome-recorded", text: "ship the fix" }, due: "2026-12-22",
    waits: "assistant", class: "assistant", made: MADE, by: "cain", state: "outstanding", ...c })),
});
const files = (commitments?: string, pending = PENDING) => ({ [PENDING_PATH]: pending, ...(commitments ? { [COMMITMENTS_PATH]: commitments } : {}) });
// An ask of Cain's as the link records it, once he answered it.
const ask = (o: Record<string, unknown> = {}) => ({ kind: "ask", item: "P33", question: "Q1", outcome: "answered", label: "Yes",
  posted: Date.parse("2026-12-19T14:30:00Z"), buttons: false, digest: "d", until: 0, q: { q: "?", options: ["Yes", "No"], used: true }, ...o });
const link = (messages: Record<string, unknown>): LinkRecords => ({ messages });
function run(ops: any[], f: Record<string, string>, o: { from?: string; link?: LinkRecords; at?: Date } = {}) {
  const raw = JSON.stringify({ id: "req-commit-1", from: o.from ?? "cain", kind: "change", summary: "s", ops });
  const p = parseRequest(raw);
  if (p.error) return { state: "parse", reason: p.error } as const;
  return plan(p.req!, tree(f), { at: o.at ?? AT, tz: "America/New_York", link: o.link ?? null });
}
const written = (p: any): Commitments => JSON.parse(p.writes.get(COMMITMENTS_PATH));
const commit = (extra: Record<string, unknown> = {}) => ({ op: "commit", item: "P33", step: { type: "outcome-recorded", text: "ship the fix" }, due: "2026-12-22", waits: "assistant", ...extra });

describe("section 1: every open item holds commitments", () => {
  test("a commitment is a typed promised step, a due date, who it waits on and its class, made outstanding", () => {
    const p = run([commit()], files());
    expect(p.state).toBe("ok");
    const s = written(p);
    expect(s.list).toEqual([{ id: "K1", item: "P33", step: { type: "outcome-recorded", text: "ship the fix" }, due: "2026-12-22",
      waits: "assistant", class: "assistant", made: AT.toISOString(), by: "cain", state: "outstanding" }]);
    expect(s.next).toBe(2);
  });

  test("the step is one of the typed list; anything else is refused", () => {
    expect(run([commit({ step: { type: "note", text: "x" } })], files())).toMatchObject({ state: "parse" });
    expect(run([commit({ step: { type: "outcome-recorded" } })], files())).toMatchObject({ state: "parse" });
    expect(run([commit({ step: { type: "gate-closed", text: "after P11" } })], files())).toMatchObject({ state: "parse" });   // names its gate
    expect(run([commit({ step: { type: "outcome-recorded", text: "x", gate: "P11" } })], files())).toMatchObject({ state: "parse" });
  });

  test("a message sent is refused until the mail log part; a third party waits for the chases part", () => {
    expect(run([commit({ step: { type: "message-sent", text: "x" } })], files()).reason).toContain("mail log");
    expect(run([commit({ waits: "third-party" })], files()).reason).toContain("third party");
  });

  test("a first date is bounded: not past, at most 7 days out", () => {
    expect(run([commit({ due: "2026-12-18" })], files())).toMatchObject({ state: "rejected" });
    expect(run([commit({ due: "2026-12-26" })], files()).state).toBe("ok");
    expect(run([commit({ due: "2026-12-27" })], files()).reason).toContain("at most 7 days out");
    expect(run([commit({ due: "2026-02-30" })], files())).toMatchObject({ state: "parse" });
  });

  test("the class follows who it waits on: owner is his answer, assistant is the assistant's step", () => {
    expect(run([commit({ waits: "owner" })], files()).reason).toContain("owner-answer");
    expect(run([commit({ waits: "assistant", step: { type: "owner-answer", text: "his call", question: "Q2" } })], files())).toMatchObject({ state: "rejected" });
    const p = run([commit({ waits: "owner", step: { type: "owner-answer", text: "his call", question: "Q2" } })], files());
    expect(written(p).list[0]).toMatchObject({ waits: "owner", class: "owner", step: { question: "Q2" } });
  });

  test("a commitment is made only on an open item, by its holder", () => {
    expect(run([commit({ item: "P06" })], files())).toMatchObject({ state: "conflict" });     // in Done
    expect(run([commit()], files(), { from: A })).toMatchObject({ state: "refused" });       // Cain's, nobody holds it
  });

  test("a gate-closed step names another item the record knows", () => {
    expect(run([commit({ item: "P44", step: { type: "gate-closed", text: "after P33", gate: "p33" } })], files()).state).toBe("ok");
    expect(run([commit({ item: "P44", step: { type: "gate-closed", text: "x", gate: "P99" } })], files())).toMatchObject({ state: "rejected" });
    expect(run([commit({ item: "P44", step: { type: "gate-closed", text: "x", gate: "P44" } })], files())).toMatchObject({ state: "rejected" });
  });

  test("only the keeper writes the commitments file: a put or append of it is refused", () => {
    expect(run([{ op: "put", path: COMMITMENTS_PATH, content: "{}", base: "new" }], files())).toMatchObject({ state: "parse" });
    expect(run([{ op: "append", path: COMMITMENTS_PATH, text: "x" }], files())).toMatchObject({ state: "parse" });
  });

  test("a store that can't be read changes nothing and closes nothing", () => {
    expect(run([commit()], files("not json"))).toMatchObject({ state: "rejected" });
    expect(run([{ op: "row-close", item: "P11", evidence: "done" }], files("not json")).reason).toContain("can't be read");
  });

  test("always an outstanding commitment: keeping the last one alone is refused", () => {
    const f = files(store([{}]));
    const keepIt = { op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-tap", message: ASK } };
    const l = link({ [ASK]: ask({ question: "K1", label: "Done" }) });
    expect(run([keepIt], f, { link: l }).reason).toContain("would hold no outstanding commitment");
    // ... accepted when the same request names the next commitment, or closes the item.
    const next = run([keepIt, commit()], f, { link: l });
    expect(next.state).toBe("ok");
    expect(written(next).list.map((c) => [c.id, c.state])).toEqual([["K1", "kept"], ["K2", "outstanding"]]);
    expect(run([keepIt, { op: "row-close", item: "P33", evidence: "shipped" }], f, { link: l }).state).toBe("ok");
  });

  test("once the migration has written (enforced), a row-add needs its first commitment in the same request", () => {
    const f = files(store([], { enforced: true }));
    const add = { op: "row-add", item: "P45", cells: { Item: "New thing", Who: "Cain", "Next step": "start" } };
    expect(run([add], f).reason).toContain("needs a first commitment");
    expect(run([add, commit({ item: "P45" })], f).state).toBe("ok");
    // Before then, an item with no commitments is left as it is.
    expect(run([add], files()).state).toBe("ok");
  });

  test("Next by is derived: the earliest due among outstanding commitments", () => {
    const s = parseCommitments(store([{ due: "2026-12-24" }, { due: "2026-12-21" }, { due: "2026-12-20", state: "kept" }]))!;
    expect(nextBy(s, "P33")).toBe("2026-12-21");
    expect(nextBy(s, "P11")).toBeNull();
  });
});

describe("section 2: kept only with evidence the keeper checks itself", () => {
  test("a gate closed: the record itself, the gate's row in Done", () => {
    const f = files(store([{ item: "P44", step: { type: "gate-closed", text: "after P33", gate: "P33" } }, { item: "P44" }]));
    const keepIt = { op: "keep", item: "P44", commitment: "K1", evidence: { type: "gate-closed" } };
    expect(run([keepIt], f).reason).toContain("isn't closed");
    // Closed in the same request, before the keep: the record as it then stands shows it.
    // Since section 5 (gates.test.ts) the close carries its outcome: a commitment kept in the same request
    // still makes P33 a gate.
    expect(run([{ op: "row-close", item: "P33", evidence: "x" }, keepIt], f).reason).toContain("P33 is a gate (P44 waits on it)");
    const ok = run([{ op: "row-close", item: "P33", evidence: "x", outcome: "done" }, keepIt], f);
    expect(ok.state).toBe("ok");
    expect(written(ok).list[0]).toMatchObject({ state: "kept", kept: { evidence: { type: "gate-closed", gate: "P33", outcome: "done" }, late: false } });
    // The explicit keep never hides P44 from section 5: the keeper still names its next step, notes it and
    // queues it for the digest, as it does when it keeps the commitment itself.
    expect(written(ok).list[2]).toMatchObject({ id: "K3", item: "P44", step: { type: "next-named" }, by: "keeper", state: "outstanding" });
    expect(ok.writes.get(notesPath("P44"))).toContain("| keeper | Unblocked:");
    expect(gateDigest(written(ok)).opened).toEqual(["P44"]);
  });

  test("an owner answer: the link's record of his tap or his message on an ask about the item", () => {
    const f = files(store([{ step: { type: "owner-answer", text: "his call", question: "Q1" }, waits: "owner", class: "owner" }, {}]));
    const keepIt = (m = ASK) => ({ op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-answer", message: m } });
    const tap = run([keepIt()], f, { link: link({ [ASK]: ask() }) });
    expect(written(tap).list[0].kept!.evidence).toEqual({ type: "owner-answer", message: ASK, via: "tap", label: "Yes" });
    const words = run([keepIt()], f, { link: link({ [ASK]: ask({ words: true, label: undefined }) }) });
    expect(written(words).list[0].kept!.evidence).toEqual({ type: "owner-answer", message: ASK, via: "words" });
  });

  test("an owner answer is never Cain's word: no record, another item, unanswered, an older ask, or no link refuses", () => {
    const f = files(store([{ step: { type: "owner-answer", text: "his call", question: "Q1" }, waits: "owner", class: "owner" }, {}]));
    const keepIt = { op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-answer", message: ASK } };
    expect(run([keepIt], f, { link: link({}) }).reason).toContain("no record");
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ kind: "ship" }) }) }).reason).toContain("isn't one of Cain's asks");
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ item: "P11" }) }) }).reason).toContain("about P11");
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ outcome: "expired" }) }) }).reason).toContain("no answer");
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ posted: Date.parse("2026-12-19T13:00:00Z") }) }) }).reason).toContain("before K1 was made");
    expect(run([keepIt], f, { link: null })).toMatchObject({ state: "conflict" });   // sent again once the link's records read
  });

  test("an owner answer to a named question must be on that question", () => {
    const f = files(store([{ step: { type: "owner-answer", text: "his call", question: "Q2" }, waits: "owner", class: "owner" }, {}]));
    const keepIt = { op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-answer", message: ASK } };
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ question: "Q1" }) }) }).reason).toContain("isn't question Q2");
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ question: "Q2" }) }) }).state).toBe("ok");
  });

  test("one answer of his counts for one commitment", () => {
    const f = files(store([{ step: { type: "owner-answer", text: "a", question: "Q1" }, waits: "owner", class: "owner", state: "kept",
      kept: { at: MADE, late: false, evidence: { type: "owner-answer", message: ASK, via: "tap" } } } as any,
    { step: { type: "owner-answer", text: "b", question: "Q1" }, waits: "owner", class: "owner" }, {}]));
    expect(run([{ op: "keep", item: "P33", commitment: "K2", evidence: { type: "owner-answer", message: ASK } }], f, { link: link({ [ASK]: ask() }) }).reason)
      .toContain("already counted for K1");
  });

  test("an outcome recorded is kept only on his tap of Done on an ask about that commitment, never on words", () => {
    const f = files(store([{}, {}]));
    const keepIt = { op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-tap", message: ASK } };
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ question: "K1", label: "Done" }) }) }).state).toBe("ok");
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ question: "K1", label: "Not done" }) }) }).reason).toContain(`not "Done"`);
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ question: "K1", words: true }) }) }).reason).toContain("needs his tap");
    expect(run([keepIt], f, { link: link({ [ASK]: ask({ question: "K2", label: "Done" }) }) }).reason).toContain("isn't question K1");
    // Evidence of another type than the step promised is refused.
    expect(run([{ ...keepIt, evidence: { type: "gate-closed" } }], f).reason).toContain("kept only with owner-tap evidence");
  });

  test("a missed commitment kept late is kept, and says it was late", () => {
    const f = files(store([{ due: "2026-12-15" }, {}]));
    const p = run([{ op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-tap", message: ASK } }], f,
      { link: link({ [ASK]: ask({ question: "K1", label: "Done" }) }) });
    expect(written(p).list[0]).toMatchObject({ state: "kept", kept: { late: true } });
  });

  test("a re-date makes a new commitment and never clears the miss", () => {
    const f = files(store([{ due: "2026-12-15" }]));
    expect(run([commit({ redates: "K1" })], f)).toMatchObject({ state: "parse" });        // a reason is needed
    const p = run([commit({ redates: "K1", reason: "waited on a part" })], f);
    const s = written(p);
    expect(s.list.map((c) => [c.id, c.state, c.due])).toEqual([["K1", "outstanding", "2026-12-15"], ["K2", "outstanding", "2026-12-22"]]);
    expect(s.list[1]).toMatchObject({ redates: "K1", reason: "waited on a part" });
    expect(overdue(s, AT).list.map((c) => c.id)).toEqual(["K1"]);
    // Re-dating before the date passes doesn't move it either: the earlier one stands.
    const early = written(run([commit({ redates: "K1", reason: "sooner" })], files(store([{ due: "2026-12-24" }]))));
    expect(early.list[0]).toMatchObject({ state: "outstanding", due: "2026-12-24" });
    // Only an outstanding commitment is re-dated.
    expect(run([commit({ redates: "K1", reason: "x" })], files(store([{ state: "released", released: { at: MADE, message: ASK } } as any, {}]))))
      .toMatchObject({ state: "rejected" });
  });

  test("closing never drops a commitment: an item closes only with none outstanding, by any path", () => {
    const f = files(store([{ due: "2026-12-15" }]));
    expect(run([{ op: "row-close", item: "P33", evidence: "done" }], f).reason).toContain("still holds outstanding commitments (K1)");
    const without = PENDING.split("\n").filter((l) => !l.startsWith("| P33 ")).join("\n");
    expect(run([{ op: "put", path: PENDING_PATH, content: without, base: blobSha(PENDING) }], f)).toMatchObject({ state: "rejected" });
    // An item with every commitment kept or released closes.
    expect(run([{ op: "row-close", item: "P33", evidence: "done" }], files(store([{ state: "kept" }]))).state).toBe("ok");
  });

  test("a commitment's class is fixed when made: keeping or re-dating it never changes it", () => {
    const p = run([{ op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-tap", message: ASK }, class: "owner" },
      commit({ redates: "K2", reason: "later", waits: "owner", step: { type: "owner-answer", text: "his call", question: "Q3" } })], files(store([{}, {}])),
    { link: link({ [ASK]: ask({ question: "K1", label: "Done" }) }) });
    expect(written(p).list.map((c) => [c.id, c.class])).toEqual([["K1", "assistant"], ["K2", "assistant"], ["K3", "owner"]]);
  });
});

describe("release: the owner's tap only", () => {
  const f = files(store([{ due: "2026-12-15" }]));
  const rel = { op: "commit-release", item: "P33", commitment: "K1", tap: ASK };

  test("his tap of Release it on an ask about that commitment releases it, and only that", () => {
    expect(run([rel], f, { link: link({ [ASK]: ask({ question: "K1", label: "Keep it" }) }) }).reason).toContain(`not "Release it"`);
    expect(run([rel], f, { link: link({ [ASK]: ask({ question: "K1", words: true }) }) }).reason).toContain("needs his tap");
    expect(run([rel], f, { link: link({ [ASK]: ask({ question: "Q1", label: "Release it" }) }) }).reason).toContain("isn't question K1");
    expect(run([{ ...rel, tap: "nope" }], f)).toMatchObject({ state: "parse" });
    const p = run([rel], f, { link: link({ [ASK]: ask({ question: "K1", label: "Release it" }) }) });
    expect(written(p).list[0]).toMatchObject({ state: "released", released: { message: ASK } });
  });

  test("his release is never refused for leaving nothing outstanding: the keeper names an assistant commitment due within a day", () => {
    const p = run([rel], f, { link: link({ [ASK]: ask({ question: "K1", label: "Release it" }) }) });
    const s = written(p);
    expect(s.list[1]).toMatchObject({ id: "K2", step: { type: "next-named" }, due: "2026-12-20", waits: "assistant", class: "assistant", by: "keeper" });
    // ... kept only on his Done tap (point 3 of the first review), never by naming another commitment.
    const after = files(JSON.stringify(s));
    const done = link({ [ASK2]: ask({ question: "K2", label: "Done", posted: AT.getTime() + 60_000 }) });
    const named = run([commit(), { op: "keep", item: "P33", commitment: "K2", evidence: { type: "owner-tap", message: ASK2 } }], after, { link: done });
    expect(written(named).list.map((c) => [c.id, c.state])).toEqual([["K1", "released"], ["K2", "kept"], ["K3", "outstanding"]]);
    // Released and closed in one request: nothing more is named.
    const closed = run([rel, { op: "row-close", item: "P33", evidence: "let go" }], f, { link: link({ [ASK]: ask({ question: "K1", label: "Release it" }) }) });
    expect(written(closed).list).toHaveLength(1);
  });
});

describe("section 4: the overdue count", () => {
  const s = parseCommitments(store([
    { due: "2026-12-15" }, { due: "2026-12-16" },                                   // two missed on one open item: two
    { item: "P06", due: "2026-12-10" },                                             // missed on a closed item: counted
    { due: "2026-12-12", state: "kept" }, { due: "2026-12-12", state: "released" }, // kept or released: not counted
    { due: "2026-12-19" },                                                          // due today: not yet
  ]))!;

  test("counts commitments, not items, missed ones on closed items included", () => {
    const o = overdue(s, AT);
    expect(o.count).toBe(3);
    expect(o.list.map((c) => [c.id, c.item, c.days])).toEqual([["K3", "P06", 9], ["K1", "P33", 4], ["K2", "P33", 3]]);
  });

  test("of the ones missed on one day, the one made first comes first: K9 before K11", () => {
    const many = parseCommitments(store(Array.from({ length: 11 }, () => ({ due: "2026-12-15" }))))!;
    expect(overdue(many, AT).list.map((c) => c.id)).toEqual(Array.from({ length: 11 }, (_, i) => `K${i + 1}`));
  });

  // Review of 0.31.2, points 1 and 4: each entry carries its item's area, the order puts his life before Dry
  // dock on one day (resolved before any cut), and the freeze is worked out over the whole list.
  const SURFACE = ["| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |",
    "|---|---|---|---|---|---|---|---|---|---|",
    "| P40 | dock | checks | Fix a check | Under way. | | It passes. | cain | | |",
    "| P41 | dock | checks | Fix another | Under way. | | It passes. | cain | | |",
    "| P42 | dock | checks | Fix a third | Under way. | | It passes. | cain | | |",
    "| P50 | home | | Call the plumber | Asked. | | Booked. | you | | |", ""].join("\n");

  test("the areas come from state/surface.md; an unreadable file gives none", () => {
    expect([...areasOf(SURFACE)]).toEqual([["P40", "dock"], ["P41", "dock"], ["P42", "dock"], ["P50", "home"]]);
    expect(areasOf(null).size).toBe(0);
    expect(areasOf(SURFACE + "\n" + SURFACE).size).toBe(0);   // two tables: refused, so every item reads as his life
  });

  test("of one day's, his life comes before Dry dock, then the one made first, before the three are cut", () => {
    const tie = parseCommitments(store([
      { item: "P40", due: "2026-12-14" }, { item: "P41", due: "2026-12-15" }, { item: "P42", due: "2026-12-15" },
      { item: "P50", due: "2026-12-15", class: "owner", waits: "owner" },
    ]))!;
    const o = overdue(tie, AT, "America/New_York", areasOf(SURFACE));
    expect(o.list.map((c) => [c.id, c.area])).toEqual([["K1", "dock"], ["K4", "home"], ["K2", "dock"], ["K3", "dock"]]);
    expect(o.list.slice(0, 3).map((c) => c.id)).toContain("K4");
    expect(overdueOrder({ due: "d", area: "", id: "K11" }, { due: "d", area: "", id: "K9" })).toBeGreaterThan(0);
    expect(o.freeze).toBe(true);
  });

  test("the freeze: three Dry dock promises shown and a fourth of his life overdue is on; Dry dock alone is off", () => {
    const four = parseCommitments(store([
      { item: "P40", due: "2026-12-10" }, { item: "P41", due: "2026-12-10" }, { item: "P42", due: "2026-12-11" },
      { item: "P50", due: "2026-12-16", class: "owner", waits: "owner" },
    ]))!;
    const o = overdue(four, AT, "America/New_York", areasOf(SURFACE));
    expect(o.list.slice(0, 3).every((c) => c.area === "dock")).toBe(true);
    expect(o.freeze).toBe(true);
    const dock = parseCommitments(store([{ item: "P40", due: "2026-12-10" }, { item: "P41", due: "2026-12-11" }]))!;
    expect(overdue(dock, AT, "America/New_York", areasOf(SURFACE)).freeze).toBe(false);
    // An item with no line in state/surface.md is read as his life: the freeze never lifts for a missing line.
    expect(overdue(dock, AT).freeze).toBe(true);
    expect(overdue(parseCommitments(store([]))!, AT).freeze).toBe(false);
  });

  test("a due date is the end of that day in his time zone", () => {
    const c = s.list[5];
    expect(commitmentState(c, new Date("2026-12-20T04:59:00Z"))).toBe("outstanding");   // 11:59 PM Dec 19 in New York
    expect(commitmentState(c, new Date("2026-12-20T05:00:00Z"))).toBe("missed");
    expect(commitmentState(s.list[3], AT)).toBe("kept");
  });

  test("record.sh overdue prints the count from the keeper's status, never the working copy (point 8)", () => {
    const dir = mkdtempSync(join(tmpdir(), "overdue-"));
    mkdirSync(join(dir, "state"), { recursive: true });
    // The working copy says nothing is overdue; the status, from the last round, says three.
    writeFileSync(join(dir, COMMITMENTS_PATH), store([]));
    const status = join(dir, "record-holds.json");
    writeFileSync(status, JSON.stringify({ holds: {}, overdue: overdue(s, AT) }));
    const sh = (env: Record<string, string> = {}) => Bun.spawnSync(["bash", resolve(import.meta.dir, "../rootfs/opt/cain/record.sh"), "overdue"], {
      env: { ...process.env, RECORD_DIR: dir, RECORD_HOLDS: status, RECORD_NOW: AT.toISOString(), CAIN_RECORD_MAIN: resolve(import.meta.dir, "../rootfs/opt/cain/record/main.ts"),
        PATH: `${process.execPath.replace(/\/[^/]+$/, "")}:${process.env.PATH}`, ...env }, stdout: "pipe", stderr: "pipe" });
    const p = sh();
    expect(p.exitCode).toBe(0);
    expect(p.stdout.toString().trim().split("\n")).toEqual([
      "overdue: 3",
      "K3 P06 due 2026-12-10, 9 days over (assistant): ship the fix",
      "K1 P33 due 2026-12-15, 4 days over (assistant): ship the fix",
      "K2 P33 due 2026-12-16, 3 days over (assistant): ship the fix",
    ]);
    // A failed round marks it stale, and the line says so.
    writeFileSync(status, JSON.stringify({ holds: {}, overdue: { ...overdue(s, AT), stale: { since: "2026-12-19T16:00:00.000Z", why: "the keeper's round stopped" } } }));
    expect(overdueLines(status, dir, "origin/main", AT, "America/New_York").text.split("\n")[0])
      .toBe("overdue: 3 (stale: the keeper's round stopped at 2026-12-19T16:00:00.000Z; this is the count from 2026-12-19T15:00:00.000Z)");
    // An error in the status (a store gone missing): said, never a zero.
    writeFileSync(status, JSON.stringify({ holds: {}, overdue: { error: "state/commitments.json is missing, though it held 3 commitment(s)", at: AT.toISOString() } }));
    expect(overdueLines(status, dir, "origin/main", AT, "America/New_York")).toMatchObject({ code: 1, text: expect.stringContaining("is missing") });
    // No status yet: from the last pushed revision, not the working copy.
    const r = rig({ [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: JSON.stringify(s) });
    sh0(["git", "clone", "--quiet", r.remote, join(dir, "copy")]);
    writeFileSync(join(dir, "copy", COMMITMENTS_PATH), store([]));
    const none = overdueLines(join(dir, "absent.json"), join(dir, "copy"), "origin/main", AT, "America/New_York");
    expect(none.code).toBe(0);
    expect(none.text.split("\n")[0]).toBe("overdue: 3");
    expect(none.text).toContain("from the last pushed revision (origin/main)");
  }, 30_000);

  test("a failed round marks the count stale in the status; the next good round clears it (point 8)", () => {
    const r = rig({ [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: store([{ due: "2026-12-15" }]) });
    r.at(AT);
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().overdue).toMatchObject({ count: 1 });
    expect(r.kept().overdue.stale).toBeUndefined();
    const remote = r.cfg.remote;
    r.cfg.remote = join(r.root, "gone.git");
    sh0(["git", "-C", r.cfg.dir, "remote", "set-url", "origin", r.cfg.remote]);
    expect(cycle(r.cfg).ok).toBe(false);
    expect(r.kept().overdue).toMatchObject({ count: 1, stale: { why: expect.any(String) } });
    r.cfg.remote = remote;
    sh0(["git", "-C", r.cfg.dir, "remote", "set-url", "origin", remote]);
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().overdue.stale).toBeUndefined();
  }, 30_000);

  test("the keeper writes it into its status at the end of each round, and keeps with the link's records", () => {
    const r = rig({ [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: store([{ due: "2026-12-15" }, { item: "P06", due: "2026-12-10" },
      { step: { type: "owner-answer", text: "his call", question: "Q1" }, waits: "owner", class: "owner" }]) });
    r.at(AT);
    const linkFile = join(r.root, "pi/link-state.json");
    writeFileSync(linkFile, JSON.stringify({ messages: { [ASK]: ask() } }));
    r.cfg.link = linkFile;
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().overdue).toMatchObject({ count: 2, at: AT.toISOString() });
    r.cain({ id: "cain-keep-k3", ops: [{ op: "keep", item: "P33", commitment: "K3", evidence: { type: "owner-answer", message: ASK } }] });
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.states("cain-keep-k3")).toEqual(["done"]);
    expect(JSON.parse(r.upstream(COMMITMENTS_PATH)!).list[2]).toMatchObject({ state: "kept", kept: { evidence: { type: "owner-answer", via: "tap" } } });
    // The link's records unreadable: his answer can't be checked, so it isn't taken.
    writeFileSync(linkFile, "{");
    r.cain({ id: "cain-keep-k1", ops: [{ op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-tap", message: ASK2 } }] });
    cycle(r.cfg);
    expect(r.states("cain-keep-k1")).toEqual(["conflict"]);
  }, 30_000);
});

describe("section 8: the migration's dry run", () => {
  const P = [
    "# Pending", "", "## Open", "",
    "| ID | Item | Who | Next step | Waits for | Done when | Since |",
    "|---|---|---|---|---|---|---|",
    "| P11 | Calendar watch | Build | Waiting on Dane (Ship) | | Both alert | Nov 7 |",
    "| P33 | Trust boundary | Cain | Finish the drills by Dec 22 | | Drills pass | Nov 10 |",
    "| P44 | Plain commands | Cain | Hold until P33 lifts | after P33 | Found by Dec 12 | Nov 11 |",
    "| P50 | Fence quotes | Cain | Call the second fencer | | Quote in hand | Dec 1 |",
    "| P51 | Taxes | Cain | File by 2027-01-30 | | Filed | Dec 2 |",
    "", "## Done", "", "| Item | Date |", "|---|---|", "| P06 Turkey block | Nov 10 |", "",
  ].join("\n");

  test("each open item gets a first commitment from its own date and next step; nothing is written", () => {
    const { lines, skipped } = migrationDryRun(P, parseCommitments(store([{ item: "P51" }]))!, AT);
    expect(skipped).toEqual(["P51"]);
    const by = Object.fromEntries(lines.map((l) => [l.item, l]));
    expect(Object.keys(by)).toEqual(["P11", "P33", "P44", "P50"]);
    expect(by.P11.commitment).toMatchObject({ step: { type: "owner-answer" }, waits: "owner", class: "owner", due: "2026-12-26", state: "outstanding" });
    expect(by.P11).toMatchObject({ date: "none", triage: true });
    expect(by.P33.commitment).toMatchObject({ step: { type: "outcome-recorded", text: "Finish the drills by Dec 22" }, due: "2026-12-22", class: "assistant" });
    expect(by.P33.triage).toBe(false);
    expect(by.P44.commitment).toMatchObject({ step: { type: "gate-closed", gate: "P33" }, due: "2026-12-12", state: "missed" });
    expect(by.P44).toMatchObject({ date: `from "Dec 12"`, triage: true });
    expect(by.P50.note).toContain("listed in triage");
  });

  test("record.sh migrate-dry-run prints the revision and every line, and leaves the record as it was", () => {
    const r = rig({ [PENDING_PATH]: P });
    r.at(AT);
    cycle(r.cfg);
    const out = migrateDryRunText(r.cfg.dir, AT, "America/New_York");
    expect(out.code).toBe(0);
    const head = sh(["git", "rev-parse", "HEAD"], r.cfg.dir).trim();
    const lines = out.text.split("\n");
    expect(lines[0]).toBe(`dry run against record revision ${head}: 5 open item(s) would get a first commitment (1 missed, 3 for triage); nothing written`);
    expect(lines.slice(1).map((l) => JSON.parse(l).item)).toEqual(["P11", "P33", "P44", "P50", "P51"]);
    expect(existsSync(join(r.cfg.dir, COMMITMENTS_PATH))).toBe(false);
    expect(sh(["git", "status", "--porcelain"], r.cfg.dir).trim()).toBe("");
    expect(readFileSync(join(r.cfg.dir, PENDING_PATH), "utf8")).toBe(P);
  }, 30_000);
});

// The first outside review of this part (pull request 249): one test, at least, for each point.
describe("the first review's fixes", () => {
  const without = (id: string, text = PENDING) => text.split("\n").filter((l) => !l.startsWith(`| ${id} `)).join("\n");
  const put = (content: string) => ({ op: "put", path: PENDING_PATH, content, base: blobSha(PENDING) });

  test("1: add, commit and row-close in one request is refused: every item open at any point is checked", () => {
    const add = { op: "row-add", item: "P45", cells: { Item: "New thing", Who: "Cain", "Next step": "start" } };
    const p = run([add, commit({ item: "P45" }), { op: "row-close", item: "P45", evidence: "done" }], files());
    expect(p).toMatchObject({ state: "rejected", reason: expect.stringContaining("P45 still holds outstanding commitments (K1)") });
    // The same with nothing promised on it closes.
    expect(run([add, { op: "row-close", item: "P45", evidence: "done" }], files()).state).toBe("ok");
  });

  test("1: a whole-file put that drops a row with an outstanding commitment is refused, also one made in the same request", () => {
    expect(run([commit(), put(without("P33"))], files())).toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 still holds") });
    expect(run([put(without("P33"))], files(store([{}])))).toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 still holds") });
  });

  test("1: moving a row to another section, or changing its id, is closing it", () => {
    const row = PENDING.split("\n").find((l) => l.startsWith("| P33 "))!;
    const moved = without("P33").replace("## Done", ["## Later", "", "| ID | Item | Who | Next step | Waits for | Done when | Since |", "|---|---|---|---|---|---|---|", row, "", "## Done"].join("\n"));
    expect(run([put(moved)], files(store([{}])))).toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 still holds") });
    const renamed = PENDING.replace("| P33 |", "| P33X |");
    expect(run([put(renamed)], files(store([{}])))).toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 still holds") });
    // A row reopened by a put and closed again in one request is checked too.
    const reopened = PENDING.replace("| P06 Turkey harvest block on Gmail: made by the specialist 7:26 AM | Nov 10 |\n", "")
      .replace("| P44 |", "| P06 | Turkey | Cain | x | | y | Nov 10 |\n| P44 |");
    expect(run([put(reopened), commit({ item: "P06" }), { op: "row-close", item: "P06", evidence: "z" }], files()))
      .toMatchObject({ state: "rejected", reason: expect.stringContaining("P06 still holds") });
  });

  const gated = () => files(store([{ item: "P44", step: { type: "gate-closed", text: "after P33", gate: "P33" } }, { item: "P44" }]));
  const keepGate = { op: "keep", item: "P44", commitment: "K1", evidence: { type: "gate-closed" } };

  test("2: gate evidence is judged on the request's final record: close the gate, keep, restore it is refused", () => {
    const p = run([{ op: "row-close", item: "P33", evidence: "x" }, keepGate, put(PENDING)], gated());
    expect(p).toMatchObject({ state: "rejected", reason: expect.stringContaining("K1's gate P33 isn't closed in the record this request leaves") });
  });

  test("2: a gate dropped from Open without reaching Done, or only mentioned elsewhere, isn't closed", () => {
    expect(run([put(without("P33")), keepGate], gated())).toMatchObject({ state: "rejected", reason: expect.stringContaining("isn't closed in the record (a row in Done)") });
    const mentioned = without("P33").replace("## Done", "P33 is finished, by the way.\n\n## Done");
    expect(run([put(mentioned), keepGate], gated())).toMatchObject({ state: "rejected", reason: expect.stringContaining("isn't closed") });
    // Closed for real: its row in Done.
    expect(run([{ op: "row-close", item: "P33", evidence: "x", outcome: "done" }, keepGate], gated()).state).toBe("ok");
  });

  test("2: a gate-closed commitment is made only on a gate that is open", () => {
    expect(run([commit({ item: "P44", step: { type: "gate-closed", text: "x", gate: "P06" } })], files()))
      .toMatchObject({ state: "rejected", reason: expect.stringContaining("isn't another open item") });
  });

  test("3: the keeper's name-the-next commitment is kept only by his Done tap; naming another can't clear it", () => {
    const s0 = store([{ state: "released", released: { at: MADE, message: ASK3 } } as any,
      { step: { type: "next-named", text: "name the next commitment, after his release" }, by: "keeper", due: "2026-12-20" }]);
    // The old next-named evidence is gone from the request format.
    expect(run([commit(), { op: "keep", item: "P33", commitment: "K2", evidence: { type: "next-named", commitment: "K3" } }], files(s0)))
      .toMatchObject({ state: "parse", reason: expect.stringContaining("Done tap") });
    // Naming the next commitment alone leaves it outstanding.
    const named = written(run([commit()], files(s0)));
    expect(named.list.map((c) => [c.id, c.state])).toEqual([["K1", "released"], ["K2", "outstanding"], ["K3", "outstanding"]]);
    // Cain's word of any kind is refused; his Done tap keeps it.
    expect(run([{ op: "keep", item: "P33", commitment: "K2", evidence: { type: "owner-answer", message: ASK } }], files(JSON.stringify(named)),
      { link: link({ [ASK]: ask() }) }).reason).toContain("kept only with owner-tap evidence");
    const ok = run([{ op: "keep", item: "P33", commitment: "K2", evidence: { type: "owner-tap", message: ASK } }], files(JSON.stringify(named)),
      { link: link({ [ASK]: ask({ question: "K2", label: "Done", posted: AT.getTime() + 60_000 }) }) });
    expect(written(ok).list[1]).toMatchObject({ state: "kept", kept: { evidence: { type: "owner-tap", label: "Done" } } });
  });

  test("4: an invalid date is a validation error, never a throw: request, store and dry run", () => {
    for (const due of ["2026-13-01", "2026-02-30", "2026-00-10", "2026-12-32"]) {
      expect(okDay(due)).toBe(false);
      expect(() => run([commit({ due })], files())).not.toThrow();
      expect(run([commit({ due })], files())).toMatchObject({ state: "parse", reason: expect.stringContaining("due must be a date") });
      expect(() => parseCommitments(store([{ due }]))).not.toThrow();
      expect(parseCommitments(store([{ due }]))).toBeNull();
    }
    expect(okDay("2028-02-29")).toBe(true);
    const P = PENDING.replace("| P44 | Calendar specialist fails his plain commands | Build | Hold the Build until P33 lifts | after P33 |",
      "| P44 | Calendar specialist fails his plain commands | Build | File by 2026-13-01, or Feb 30 | after P33 |");
    expect(() => migrationDryRun(P, parseCommitments(null)!, AT)).not.toThrow();
    const l = migrationDryRun(P, parseCommitments(null)!, AT).lines.find((x) => x.item === "P44")!;
    expect(l).toMatchObject({ date: "none", commitment: { due: "2026-12-26" } });
  });

  test("5: an owner-answer step carries its question, never a commitment's id", () => {
    expect(run([commit({ waits: "owner", step: { type: "owner-answer", text: "his call" } })], files()))
      .toMatchObject({ state: "parse", reason: expect.stringContaining("names its question") });
    expect(run([commit({ waits: "owner", step: { type: "owner-answer", text: "his call", question: "K2" } })], files()))
      .toMatchObject({ state: "parse", reason: expect.stringContaining("commitment's id") });
    // One kept from before without a question can't be kept by any answer: it is re-dated with one.
    const f = files(store([{ step: { type: "owner-answer", text: "his call" }, waits: "owner", class: "owner" }, {}]));
    expect(run([{ op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-answer", message: ASK } }], f, { link: link({ [ASK]: ask() }) }).reason)
      .toContain("names no question");
  });

  test("5: his Release tap on one commitment cited to keep another is refused, and stays usable for its own release", () => {
    const f = files(store([{}, { step: { type: "owner-answer", text: "his call", question: "K1" }, waits: "owner", class: "owner" } as any,
      { step: { type: "owner-answer", text: "his call", question: "Q1" }, waits: "owner", class: "owner" }, {}]));
    const l = link({ [ASK]: ask({ question: "K1", label: "Release it" }) });
    // Even a commitment that (from before) names K1 as its question doesn't take K1's tap as an answer.
    expect(run([{ op: "keep", item: "P33", commitment: "K2", evidence: { type: "owner-answer", message: ASK } }], f, { link: l }).reason)
      .toContain("K1's keep or release tap");
    expect(run([{ op: "keep", item: "P33", commitment: "K3", evidence: { type: "owner-answer", message: ASK } }], f, { link: l }).reason)
      .toContain("keep or release tap");
    expect(run([{ op: "keep", item: "P33", commitment: "K4", evidence: { type: "owner-tap", message: ASK } }], f, { link: l }).reason)
      .toContain("isn't question K4");
    const rel = run([{ op: "commit-release", item: "P33", commitment: "K1", tap: ASK }], f, { link: l });
    expect(written(rel).list[0]).toMatchObject({ state: "released", released: { message: ASK } });
  });

  test("6: the release fallback is due the next local calendar day, across both clock changes", () => {
    const at = (iso: string) => new Date(iso);
    const cases: [string, string][] = [
      ["2026-03-08T04:30:00Z", "2026-03-08"],   // 11:30 PM Mar 7 (EST); clocks go forward that night
      ["2026-03-08T06:30:00Z", "2026-03-09"],   // 1:30 AM Mar 8 (EST), just before the change
      ["2026-11-01T04:30:00Z", "2026-11-02"],   // 12:30 AM Nov 1 (EDT); clocks go back that night
      ["2026-11-01T06:30:00Z", "2026-11-02"],   // 1:30 AM Nov 1, the second time (EST)
    ];
    for (const [when, due] of cases) {
      const t = at(when);
      const f = files(store([{ made: "2026-01-01T00:00:00.000Z" }]));
      const p = run([{ op: "commit-release", item: "P33", commitment: "K1", tap: ASK }], f,
        { at: t, link: link({ [ASK]: ask({ question: "K1", label: "Release it", posted: t.getTime() - 60_000 }) }) });
      expect([when, written(p).list[1].due]).toEqual([when, due]);
    }
  });

  test("7: once the store has existed, a missing or shrunken one refuses closes and commitment ops", () => {
    const seen = { next: 4, count: 3 };
    const go = (ops: any[], f: Record<string, string>) => plan(parseRequest(JSON.stringify({ id: "req-r7", from: "cain", kind: "change", summary: "s", ops })).req!,
      tree(f), { at: AT, tz: "America/New_York", link: null, storeSeen: seen });
    expect(go([commit()], files())).toMatchObject({ state: "rejected", reason: expect.stringContaining("is missing, though it held 3") });
    expect(go([{ op: "row-close", item: "P11", evidence: "x" }], files())).toMatchObject({ state: "rejected", reason: expect.stringContaining("no item closes") });
    const shrunk = store([{}]);
    expect(go([commit()], files(shrunk))).toMatchObject({ state: "rejected", reason: expect.stringContaining("can't be read") });
    expect(go([{ op: "row-close", item: "P11", evidence: "x" }], files(shrunk)).state).toBe("rejected");
    // The store as last seen (or grown) works.
    expect(go([commit()], files(store([{}, {}, {}]))).state).toBe("ok");
    // Edits that close nothing still go through.
    expect(go([{ op: "row", item: "P11", base: rowHash(PENDING.split("\n").find((l) => l.startsWith("| P11 "))!), set: { "Next step": "y" } }], files()).state).toBe("ok");
  });

  test("7: the keeper records the store in its /data state; a store deleted behind it is an error in the status", () => {
    const r = rig({ [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: store([{}, { item: "P11" }]) });
    r.at(AT);
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().commitments).toEqual({ next: 3, count: 2 });
    r.cain({ id: "cain-c7", ops: [commit({ item: "P44" })] });
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().commitments).toEqual({ next: 4, count: 3 });
    // Someone deletes it on GitHub.
    r.pull(); r.g("rm", "--quiet", COMMITMENTS_PATH); r.g("commit", "--quiet", "-m", "gone"); r.g("push", "--quiet", "origin", "HEAD:main");
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().overdue).toMatchObject({ error: expect.stringContaining("is missing, though it held 3") });
    expect(r.kept().commitments).toEqual({ next: 4, count: 3 });
    r.cain({ id: "cain-c7-close", ops: [{ op: "row-close", item: "P11", evidence: "x" }] });
    cycle(r.cfg);
    expect(r.states("cain-c7-close")).toEqual(["rejected"]);
  }, 30_000);

  test("9: the dry run reads both files from one revision, HEAD, not the working copy, and the fixture covers owner, gate and no-date rows", () => {
    const P = [
      "# Pending", "", "## Open", "",
      "| ID | Item | Who | Next step | Waits for | Done when | Since |",
      "|---|---|---|---|---|---|---|",
      "| P11 | Calendar watch | Build | Waiting on Dane (Ship) | | Both alert | Nov 7 |",
      "| P33 | Trust boundary | Cain | Finish the drills by Dec 22 | | Drills pass | Nov 10 |",
      "| P44 | Plain commands | Cain | Hold until P33 lifts | after P33 | Found by Dec 23 | Nov 11 |",
      "| P45 | Vet | Cain | Book it | after the vet visit, see P06 | Booked | Nov 12 |",
      "| P50 | Fence quotes | Cain | Call the second fencer | | Quote in hand | Dec 1 |",
      "", "## Done", "", "| Item | Date |", "|---|---|", "| P06 Turkey block | Nov 10 |", "",
    ].join("\n");
    const r = rig({ [PENDING_PATH]: P });
    r.at(AT);
    cycle(r.cfg);
    // The working copy moves on after HEAD: the dry run doesn't see it.
    writeFileSync(join(r.cfg.dir, PENDING_PATH), P.replace("| P50 |", "| P51 | x | Cain | y | | z | Dec 2 |\n| P50 |"));
    writeFileSync(join(r.cfg.dir, COMMITMENTS_PATH), "not json");
    const out = migrateDryRunText(r.cfg.dir, AT, "America/New_York");
    expect(out.code).toBe(0);
    const head = sh(["git", "rev-parse", "HEAD"], r.cfg.dir).trim();
    const lines = out.text.split("\n");
    expect(lines[0]).toStartWith(`dry run against record revision ${head}: 5 open item(s)`);
    const by = Object.fromEntries(lines.slice(1).map((l) => JSON.parse(l)).map((l) => [l.item, l]));
    expect(Object.keys(by)).toEqual(["P11", "P33", "P44", "P45", "P50"]);
    expect(by.P11).toMatchObject({ commitment: { step: { type: "owner-answer" }, waits: "owner" }, triage: true, note: expect.stringContaining("its question is named") });
    expect(by.P44.commitment).toMatchObject({ step: { type: "gate-closed", gate: "P33" }, due: "2026-12-23" });
    // "after the vet visit, see P06": no open row named, so no gate (P06 is closed).
    expect(by.P45.commitment.step.type).toBe("outcome-recorded");
    expect(by.P50).toMatchObject({ date: "none", triage: true, commitment: { due: "2026-12-26" } });
    // A store the keeper's status says existed, missing at HEAD: refused.
    expect(migrateDryRunText(r.cfg.dir, AT, "America/New_York", { next: 2, count: 1 })).toMatchObject({ code: 1 });
  }, 30_000);

  test("10: a tap logged after the round's link read is looked for again once before any refusal", () => {
    const f = files(store([{}, {}]));
    const keepIt = { op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-tap", message: ASK } };
    const req = parseRequest(JSON.stringify({ id: "req-r10", from: "cain", kind: "change", summary: "s", ops: [keepIt] })).req!;
    let reads = 0;
    const later = link({ [ASK]: ask({ question: "K1", label: "Done" }) });
    expect(plan(req, tree(f), { at: AT, tz: "America/New_York", link: link({}), relink: () => { reads++; return later; } }).state).toBe("ok");
    expect(reads).toBe(1);
    reads = 0;
    expect(plan(req, tree(f), { at: AT, tz: "America/New_York", link: link({}), relink: () => { reads++; return link({}); } }))
      .toMatchObject({ state: "rejected", reason: expect.stringContaining("no record") });
    expect(reads).toBe(1);
    // Unreadable on the second read too: a conflict, sent again.
    expect(plan(req, tree(f), { at: AT, tz: "America/New_York", link: link({}), relink: () => null }).state).toBe("conflict");
  });

  test("11: CI's names-and-imports check covers the record keeper, and proves it with a planted undefined name", () => {
    const cfgText = readFileSync(resolve(import.meta.dir, "../tsconfig.check.json"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(JSON.parse(cfgText).include).toContain("rootfs/opt/cain/**/*.ts");
    const wf = readFileSync(resolve(import.meta.dir, "../../.github/workflows/tests.yml"), "utf8");
    expect(wf).toContain("cain/rootfs/opt/cain/record/names-canary.ts");
    expect(wf).toContain(String.raw`grep -qE "^cain/rootfs/opt/cain/record/names-canary\.ts\([0-9,]+\): error TS2304" /tmp/tsc-canary.txt`);
  });
});

// The second outside review of this part (pull request 249): one test, at least, for each point.
describe("the second review's fixes", () => {
  const P = [
    "# Pending", "", "## Open", "",
    "| ID | Item | Who | Next step | Waits for | Done when | Since |",
    "|---|---|---|---|---|---|---|",
    "| P20 | Paint the fence | Cain | Paint it by Dec 23 | | Painted | Dec 1 |",
    "| P21 | Sign the lease | Dane | Read it and sign it by Dec 22 | | Signed | Dec 1 |",
    "| P22 | Hang the gate | Cain | Hang it | after P20 | Hung by Dec 24 | Dec 1 |",
    "| P23 | Call the vet | Cain | Call the vet | | Called | Dec 1 |",
    "", "## Done", "", "| Item | Date |", "|---|---|", "| P06 Turkey block | Nov 10 |", "",
  ].join("\n");

  test("1: the dry run's owner is the row's Who cell against the owner's role: open, owner, gate and no-date items", () => {
    expect(waitsOnOwner("Dane")).toBe(true);
    expect(waitsOnOwner("owner")).toBe(true);
    expect(waitsOnOwner("Cain", "Paint it")).toBe(false);
    expect(waitsOnOwner("Build", "Waiting on Dane (Ship)")).toBe(true);
    const { lines, skipped } = migrationDryRun(P, parseCommitments(store([]))!, AT);
    expect(skipped).toEqual([]);
    const by = Object.fromEntries(lines.map((l) => [l.item, l]));
    expect(Object.keys(by)).toEqual(["P20", "P21", "P22", "P23"]);
    // An open item with no gate, the assistant's: its own date, not triage.
    expect(by.P20).toMatchObject({ commitment: { step: { type: "outcome-recorded" }, waits: "assistant", class: "assistant", due: "2026-12-23", state: "outstanding" },
      date: `from "Dec 23"`, triage: false });
    // The owner's item, by its Who cell alone (nothing else on the row names him).
    expect(by.P21).toMatchObject({ commitment: { step: { type: "owner-answer" }, waits: "owner", class: "owner", due: "2026-12-22" }, triage: true });
    // A gate item: another open row in Waits for.
    expect(by.P22).toMatchObject({ commitment: { step: { type: "gate-closed", gate: "P20" }, waits: "assistant", due: "2026-12-24" } });
    // No date anywhere: the 7-day bound, listed in triage.
    expect(by.P23).toMatchObject({ commitment: { due: "2026-12-26", class: "assistant" }, date: "none", triage: true, note: expect.stringContaining("listed in triage") });
    // The same through record.sh's reader, from one revision.
    const r = rig({ [PENDING_PATH]: P });
    r.at(AT);
    cycle(r.cfg);
    const out = migrateDryRunText(r.cfg.dir, AT, "America/New_York");
    expect(out.code).toBe(0);
    expect(out.text.split("\n").slice(1).map((l) => [JSON.parse(l).item, JSON.parse(l).commitment.class]))
      .toEqual([["P20", "assistant"], ["P21", "owner"], ["P22", "assistant"], ["P23", "assistant"]]);
  }, 30_000);

  test("2: a Done table with a blank or malformed line is skipped, never a throw; bold and linked ids count, in any case", () => {
    const done = (...rows: string[]) => ["# Pending", "", "## Open", "", "| ID | Item |", "|---|---|", "| P33 | x |", "", "## Done", "", "| Item | Date |", "|---|---|", ...rows, ""].join("\n");
    for (const bad of ["|", "||", "| |", "|   |   |", "|\r", "| : | Dec 1 |"]) {
      expect(() => inDone(done(bad), "P12")).not.toThrow();
      expect(inDone(done(bad), "P12")).toBe(false);
      expect(inDone(done(bad, "| P12 Fence | Dec 2 |"), "P12")).toBe(true);
    }
    expect(doneId(undefined)).toBe("");
    expect(doneId("")).toBe("");
    expect(inDone(done("| **P12** | Dec 2 |"), "P12")).toBe(true);
    expect(inDone(done("| [P12](https://example.com/p12) | Dec 2 |"), "P12")).toBe(true);
    expect(inDone(done("| [p12](x) fence | Dec 2 |"), "P12")).toBe(true);
    expect(inDone(done("| **[P12](x)** | Dec 2 |"), "p12")).toBe(true);
    expect(inDone(done("| p12: fence | Dec 2 |"), "P12")).toBe(true);
    // Only the id itself: a longer id, or one named later in the cell, isn't it.
    expect(inDone(done("| **P120** | Dec 2 |"), "P12")).toBe(false);
    expect(inDone(done("| Fence, see P12 | Dec 2 |"), "P12")).toBe(false);
    expect(inDone(done("| P12 | Dec 2 |"), "")).toBe(false);
    // A keep whose gate closed as a bold row in Done goes through the plan too.
    const pend = PENDING.replace(/^\| P11 .*\n/m, "").replace("| Item | Date |\n|---|---|\n", "| Item | Date |\n|---|---|\n|\n| **P11** | Dec 18 |\n");
    expect(pend).toContain("| **P11** |");
    const f = files(store([{ step: { type: "gate-closed", text: "after P11", gate: "P11" } }, {}],
      { gates: { closes: { P11: { outcome: "done", at: MADE, by: "cain", row: "", effects: [] } }, digest: [] } }), pend);
    const p = run([{ op: "keep", item: "P33", commitment: "K1", evidence: { type: "gate-closed" } }], f);
    expect(p.state).toBe("ok");
  });

  test("3: CI's names check fails on an undefined name anywhere in Cain's code, tsc never swallowed", () => {
    const wf = readFileSync(resolve(import.meta.dir, "../../.github/workflows/tests.yml"), "utf8");
    const step = wf.slice(wf.indexOf("- name: Names and imports in Cain's code resolve"), wf.indexOf("# C1's image test"));
    expect(step).not.toContain("|| true");
    expect(step).toContain(`if grep -qE "error TS2304:" /tmp/tsc.txt; then`);
    expect(step).toMatch(/if grep -E "error TS\(2304\|2552\|2580\|2581\|2582\|2583\|2584\|2662\|2663\|18004\):" \/tmp\/tsc\.txt; then [^\n]*exit 1; fi/);
    // The worker.ts exception filters only TS2300 lines, never an undefined name.
    const filtered = step.split("\n").find((l) => l.includes("grep -vE"))!;
    expect(filtered).not.toContain("2304");
    // tsc's own exit is checked: 0 or 2 with diagnostics, anything else fails.
    expect(step).toContain(`tsc didn't run on $1 (exit $rc)`);
  });

  test("4: the original open rows are parsed once per plan: a long list plans in linear time", () => {
    const rows = Array.from({ length: 3000 }, (_, i) => `| Q${i} | Item ${i} | Cain | step | | done | Dec 1 |`);
    const big = PENDING.replace(/^(\|---\|.*\n)/m, `$1${rows.join("\n")}\n`);
    expect(big.split("\n").length).toBeGreaterThan(3000);
    const line = PENDING.split("\n").find((l) => l.startsWith("| P11 "))!;
    const t0 = performance.now();
    const p = run([{ op: "row", item: "P11", base: rowHash(line), set: { "Next step": "y" } }], files(store([{}]), big));
    const ms = performance.now() - t0;
    expect(p.state).toBe("ok");
    expect(ms).toBeLessThan(2_000);
  }, 30_000);

  test("5: the git readers tell a confirmed absent path from a failed revision, tree or blob read", () => {
    const dir = mkdtempSync(join(tmpdir(), "gitread-"));
    const g = (...a: string[]) => sh(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...a], dir);
    g("init", "--quiet", "-b", "main");
    mkdirSync(join(dir, "state"), { recursive: true });
    writeFileSync(join(dir, PENDING_PATH), PENDING);
    writeFileSync(join(dir, COMMITMENTS_PATH), store([{ due: "2026-12-15" }]));
    g("add", "-A"); g("commit", "--quiet", "-m", "seed");
    g("update-ref", "refs/remotes/origin/main", "HEAD");
    expect(gitFileAt(dir, "HEAD", COMMITMENTS_PATH)).toEqual({ text: store([{ due: "2026-12-15" }]) });
    expect(gitFileAt(dir, "HEAD", "state/none.json")).toEqual({ text: null });
    expect(gitFileAt(dir, "HEAD", "nowhere/none.json")).toEqual({ text: null });
    expect(gitFileAt(dir, "origin/gone", COMMITMENTS_PATH)).toMatchObject({ error: expect.stringContaining("revision") });
    expect(gitFileAt(join(dir, "not-a-repo"), "HEAD", COMMITMENTS_PATH)).toMatchObject({ error: expect.any(String) });
    // No status yet and an unknown ref: an error, never "overdue: 0".
    const noStatus = join(dir, "absent.json");
    expect(overdueLines(noStatus, dir, "origin/gone", AT, "America/New_York")).toMatchObject({ code: 1, text: expect.stringContaining("can't be worked out") });
    expect(overdueLines(noStatus, dir, "origin/main", AT, "America/New_York")).toMatchObject({ code: 0, text: expect.stringMatching(/^overdue: 1\n/) });
    // The store's blob lost: an error from both readers, never an empty store.
    const blob = g("rev-parse", `HEAD:${COMMITMENTS_PATH}`);
    const obj = join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2));
    expect(existsSync(obj)).toBe(true);
    chmodSync(obj, 0o644); rmSync(obj);
    expect(gitFileAt(dir, "HEAD", COMMITMENTS_PATH)).toMatchObject({ error: expect.stringContaining("blob") });
    const o = overdueLines(noStatus, dir, "origin/main", AT, "America/New_York");
    expect(o.code).toBe(1);
    expect(o.text).not.toContain("overdue: 0");
    expect(migrateDryRunText(dir, AT, "America/New_York")).toMatchObject({ code: 1, text: expect.stringContaining("blob") });
    // The state folder's tree lost: an error too, never "absent".
    const tr = g("rev-parse", "HEAD:state");
    const tobj = join(dir, ".git/objects", tr.slice(0, 2), tr.slice(2));
    chmodSync(tobj, 0o644); rmSync(tobj);
    expect(gitFileAt(dir, "HEAD", COMMITMENTS_PATH)).toMatchObject({ error: expect.stringContaining("tree") });
    expect(migrateDryRunText(dir, AT, "America/New_York").code).toBe(1);
  }, 30_000);

  test("6: the seen marker rises only after the round's commit is pushed: a round that fails after planning leaves it", () => {
    const r = rig({ [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: store([{}]) });
    r.at(AT);
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().commitments).toEqual({ next: 2, count: 1 });
    // A commitment is planned and committed locally, then GitHub refuses every push.
    const hook = join(r.remote, "hooks/pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    r.cain({ id: "cain-r6", ops: [commit({ item: "P44" })] });
    expect(cycle(r.cfg).ok).toBe(false);
    expect(JSON.parse(r.upstream(COMMITMENTS_PATH)!).list.length).toBe(1);
    expect(r.kept().commitments).toEqual({ next: 2, count: 1 });
    // The real store, as it stands, never looks shrunken: the request set aside, a good round counts it.
    rmSync(hook);
    for (const f of require("node:fs").readdirSync(r.cfg.queue)) rmSync(join(r.cfg.queue, f));
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().overdue).toMatchObject({ count: 0 });
    expect(r.kept().overdue.error).toBeUndefined();
    expect(r.kept().commitments).toEqual({ next: 2, count: 1 });
    // A round that stops after planning and committing, before the push (its record of what it pushes
    // can't be written), leaves it too.
    const nextFile = `${r.cfg.holds}.next`;
    mkdirSync(join(nextFile, "blocked"), { recursive: true });
    r.cain({ id: "cain-r6b", ops: [commit({ item: "P44" })] });
    expect(cycle(r.cfg).ok).toBe(false);
    expect(r.kept().commitments).toEqual({ next: 2, count: 1 });
    expect(JSON.parse(r.upstream(COMMITMENTS_PATH)!).list.length).toBe(1);
    rmSync(nextFile, { recursive: true });
    // Once pushed, it rises.
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.states("cain-r6b")).toEqual(["done"]);
    expect(r.kept().commitments).toEqual({ next: 3, count: 2 });
  }, 60_000);
});

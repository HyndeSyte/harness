// Commitments in the record keeper (docs/design/nothing-stalls.md, part 1: sections 1, 2 and 4, and
// section 8's dry run). Each test names the design rule it holds.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { COMMITMENTS_PATH, PENDING_PATH, commitmentState, migrationDryRun, nextBy, overdue, parseCommitments, parseRequest, plan,
  type Commitment, type Commitments, type LinkRecords, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { blobSha, cycle, migrateDryRunText, overdueLines } from "../rootfs/opt/cain/record/main.ts";
import { A, PENDING, rig, sh } from "./rig.ts";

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
    expect(run([commit({ waits: "assistant", step: { type: "owner-answer", text: "his call" } })], files())).toMatchObject({ state: "rejected" });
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
    const ok = run([{ op: "row-close", item: "P33", evidence: "x" }, keepIt], f);
    expect(ok.state).toBe("ok");
    expect(written(ok).list[0]).toMatchObject({ state: "kept", kept: { evidence: { type: "gate-closed", gate: "P33" }, late: false } });
  });

  test("an owner answer: the link's record of his tap or his message on an ask about the item", () => {
    const f = files(store([{ step: { type: "owner-answer", text: "his call" }, waits: "owner", class: "owner" }, {}]));
    const keepIt = (m = ASK) => ({ op: "keep", item: "P33", commitment: "K1", evidence: { type: "owner-answer", message: m } });
    const tap = run([keepIt()], f, { link: link({ [ASK]: ask() }) });
    expect(written(tap).list[0].kept!.evidence).toEqual({ type: "owner-answer", message: ASK, via: "tap", label: "Yes" });
    const words = run([keepIt()], f, { link: link({ [ASK]: ask({ words: true, label: undefined }) }) });
    expect(written(words).list[0].kept!.evidence).toEqual({ type: "owner-answer", message: ASK, via: "words" });
  });

  test("an owner answer is never Cain's word: no record, another item, unanswered, an older ask, or no link refuses", () => {
    const f = files(store([{ step: { type: "owner-answer", text: "his call" }, waits: "owner", class: "owner" }, {}]));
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
    const f = files(store([{ step: { type: "owner-answer", text: "a" }, waits: "owner", class: "owner", state: "kept",
      kept: { at: MADE, late: false, evidence: { type: "owner-answer", message: ASK, via: "tap" } } } as any,
    { step: { type: "owner-answer", text: "b" }, waits: "owner", class: "owner" }, {}]));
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
      commit({ redates: "K2", reason: "later", waits: "owner", step: { type: "owner-answer", text: "his call" } })], files(store([{}, {}])),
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
    // ... kept once the next commitment is named, from the keeper's own records.
    const after = files(JSON.stringify(s));
    const named = run([commit(), { op: "keep", item: "P33", commitment: "K2", evidence: { type: "next-named", commitment: "K3" } }], after);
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

  test("a due date is the end of that day in his time zone", () => {
    const c = s.list[5];
    expect(commitmentState(c, new Date("2026-12-20T04:59:00Z"))).toBe("outstanding");   // 11:59 PM Dec 19 in New York
    expect(commitmentState(c, new Date("2026-12-20T05:00:00Z"))).toBe("missed");
    expect(commitmentState(s.list[3], AT)).toBe("kept");
  });

  test("record.sh overdue prints it from the keeper's copy", () => {
    const dir = mkdtempSync(join(tmpdir(), "overdue-"));
    mkdirSync(join(dir, "state"), { recursive: true });
    writeFileSync(join(dir, COMMITMENTS_PATH), JSON.stringify(s));
    const p = Bun.spawnSync(["bash", resolve(import.meta.dir, "../rootfs/opt/cain/record.sh"), "overdue"], {
      env: { ...process.env, RECORD_DIR: dir, RECORD_NOW: AT.toISOString(), CAIN_RECORD_MAIN: resolve(import.meta.dir, "../rootfs/opt/cain/record/main.ts"),
        PATH: `${process.execPath.replace(/\/[^/]+$/, "")}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe" });
    expect(p.exitCode).toBe(0);
    expect(p.stdout.toString().trim().split("\n")).toEqual([
      "overdue: 3",
      "K3 P06 due 2026-12-10, 9 days over (assistant): ship the fix",
      "K1 P33 due 2026-12-15, 4 days over (assistant): ship the fix",
      "K2 P33 due 2026-12-16, 3 days over (assistant): ship the fix",
    ]);
    // No store yet: nothing overdue. One that can't be read: said, never a zero.
    expect(overdueLines(mkdtempSync(join(tmpdir(), "none-")), AT, "America/New_York").text).toBe("overdue: 0");
    writeFileSync(join(dir, COMMITMENTS_PATH), "{");
    expect(overdueLines(dir, AT, "America/New_York")).toMatchObject({ code: 1 });
  });

  test("the keeper writes it into its status at the end of each round, and keeps with the link's records", () => {
    const r = rig({ [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: store([{ due: "2026-12-15" }, { item: "P06", due: "2026-12-10" },
      { step: { type: "owner-answer", text: "his call" }, waits: "owner", class: "owner" }]) });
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

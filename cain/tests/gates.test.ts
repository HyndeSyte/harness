// Gates open safely (docs/design/nothing-stalls.md, section 5; record/gates.ts). Each test names the
// design rule it holds. None passes on main: it has no record/gates.ts and no outcome values.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { COMMITMENTS_PATH, PENDING_PATH, inDone, nextBy, notesPath, openRows, parseCommitments, parseRequest, plan,
  type Commitment, type Commitments, type LinkRecords, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { gateDigest, readiness } from "../rootfs/opt/cain/record/gates.ts";
import { blobSha } from "../rootfs/opt/cain/record/main.ts";
import { PENDING } from "./rig.ts";

const AT = new Date("2026-12-19T15:00:00Z");   // 10 AM in his time zone, Saturday Dec 19
type Files = Record<string, string>;
const tree = (f: Files): Tree => ({ read: (p) => f[p] ?? null, sha: (p) => (p in f ? blobSha(f[p]) : null) });
// P44 waits on P33 (K1), and on anything else given: each a gate-closed commitment due Dec 22, made by
// this version (needs done) unless a test gives its step.
const waits = (...more: Partial<Commitment>[]): Files => {
  const list = [{}, ...more].map((c, i) => ({ id: `K${i + 1}`, item: "P44", step: { type: "gate-closed", text: "after P33", gate: "P33", needs: "done" }, due: "2026-12-22",
    waits: "assistant", class: "assistant", made: "2026-12-19T14:00:00.000Z", by: "cain", state: "outstanding", ...c }));
  return { [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: JSON.stringify({ format: 1, next: list.length + 1, list }) };
};
let n = 0;
function run(ops: any[], f: Files, at = AT, link: LinkRecords = null): any {
  const p = parseRequest(JSON.stringify({ id: `req-gates-${++n}`, from: "cain", kind: "change", summary: "s", ops }));
  return p.error ? { state: "parse", reason: p.error } : plan(p.req!, tree(f), { at, tz: "America/New_York", link });
}
// The record after a request that went through.
function after(ops: any[], f: Files, at = AT, link: LinkRecords = null): Files {
  const p = run(ops, f, at, link), out = { ...f };
  if (p.state !== "ok") throw new Error(`${p.state}: ${p.reason}`);
  for (const [k, v] of p.writes) if (v === null) delete out[k]; else out[k] = v;
  return out;
}
const st = (f: Files): Commitments => JSON.parse(f[COMMITMENTS_PATH]);
const k = (f: Files, id: string) => st(f).list.find((c) => c.id === id)!;
const ready = (f: Files, item = "P44") => readiness(st(f), item, { open: openRows(f[PENDING_PATH]), done: (id) => inDone(f[PENDING_PATH], id) }).state;
const close = (item: string, outcome?: string) => ({ op: "row-close", item, evidence: "x", ...(outcome ? { outcome } : {}) });
const gate = (g: string, needs = "done") => ({ step: { type: "gate-closed", text: `after ${g}`, gate: g, needs } }) as Partial<Commitment>;
const withBook = (f: Files, gates: any): Files => ({ ...f, [COMMITMENTS_PATH]: JSON.stringify({ ...st(f), gates }) });
const rec = (outcome: string, o: any = {}) => ({ outcome, at: AT.toISOString(), by: "cain", row: "", effects: [], ...o });
// The open list with an item moved to Done (closed before this version: no outcome recorded), or gone from both.
const toDone = (pend: string, id: string) => pend.replace(new RegExp(`^\\| ${id} .*\\n`, "m"), "").replace("|---|---|\n| P06", `|---|---|\n| ${id} closed before outcomes | Dec 1 |\n| P06`);
const gone = (pend: string, id: string) => pend.replace(new RegExp(`^\\| ${id} .*\\n`, "m"), "");
const keep = (c: string, item = "P44") => ({ op: "keep", item, commitment: c, evidence: { type: "gate-closed" } });

describe("section 5: outcome values", () => {
  test("a gate records its actual outcome value when it closes; a dependency records the value it needs", () => {
    expect(run([close("P33", "maybe")], waits())).toMatchObject({ state: "parse", reason: expect.stringContaining("outcome must be one of done, cancelled, failed") });
    const f = after([close("P33", "failed")], waits());
    expect(st(f).gates!.closes.P33).toMatchObject({ outcome: "failed", by: "cain", at: AT.toISOString() });
    const step = { type: "gate-closed", text: "once P11 is decided", gate: "P11", needs: "decided-yes" };
    const c = after([{ op: "commit", item: "P33", step, due: "2026-12-22", waits: "assistant" }], { [PENDING_PATH]: PENDING });
    expect(k(c, "K1").step).toEqual(step);
    expect(run([{ op: "commit", item: "P33", step: { ...step, needs: "soon" }, due: "2026-12-22", waits: "assistant" }], waits()).state).toBe("parse");
    expect(run([{ op: "commit", item: "P33", step: { type: "outcome-recorded", text: "x", needs: "done" }, due: "2026-12-22", waits: "assistant" }], waits()).state).toBe("parse");
  });

  test("a gate closes under the same rule as any item: a cancelled or failed outcome is no exception", () => {
    const f = waits({ item: "P33", step: { type: "outcome-recorded", text: "ship it" } });
    for (const o of ["cancelled", "failed"]) expect(run([close("P33", o)], f)).toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 still holds outstanding commitments (K2)") });
  });

  test("a gate that open items wait on closes only with its outcome, by row-close, on every path", () => {
    expect(run([close("P33")], waits())).toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 is a gate (P44 waits on it)") });
    const moved = PENDING.replace(/^\| P33 .*\n/m, "").replace("|---|---|\n| P06", "|---|---|\n| P33 done by hand | Dec 19 |\n| P06");
    expect(run([{ op: "put", path: PENDING_PATH, content: moved, base: blobSha(PENDING) }], waits())).toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 is a gate") });
    // An item nobody waits on closes as before, and nothing is recorded for it.
    expect([...run([close("P11")], waits()).writes.keys()]).toEqual([PENDING_PATH]);
  });
});

describe("section 5: row-close recomputes the open dependents still waiting on that gate", () => {
  test("gates all met: unblocked, its gate commitments kept from the record, a next-step commitment one grace day past the bound, one digest line for all", () => {
    const f = after([close("P33", "done")], waits({ item: "P11" }));
    for (const id of ["K1", "K2"]) expect(k(f, id)).toMatchObject({ state: "kept", kept: { evidence: { type: "gate-closed", gate: "P33", outcome: "done" }, late: false } });
    expect(k(f, "K3")).toMatchObject({ item: "P44", step: { type: "next-named" }, due: "2026-12-27", waits: "assistant", class: "assistant", by: "keeper", state: "outstanding" });
    expect(k(f, "K4")).toMatchObject({ item: "P11", due: "2026-12-27", state: "outstanding" });
    expect(gateDigest(st(f))).toEqual({ opened: ["P44", "P11"], blocked: [] });
    expect(f[notesPath("P44")]).toContain("| keeper | Unblocked:");
    expect(ready(f)).toBe("none");
  });

  test("a mismatch moves the dependent to Blocked, with a note naming the gate and the value, never to ready; it keeps its commitments and a date", () => {
    for (const [got, needs] of [["cancelled", undefined], ["failed", undefined], ["decided-no", "decided-yes"], ["done", "delivered"]] as const) {
      const start = waits(), s0 = st(start);
      if (needs) s0.list[0].step.needs = needs;   // otherwise done, the fixture's
      start[COMMITMENTS_PATH] = JSON.stringify(s0);
      const f = after([close("P33", got)], start);
      expect(ready(f)).toBe("blocked");
      expect(st(f).list.length).toBe(1);                       // no next-step commitment: it is not ready
      expect(k(f, "K1")).toMatchObject({ state: "outstanding", due: "2026-12-22" });
      expect(nextBy(st(f), "P44")).toBe("2026-12-22");          // Blocked still holds an outstanding commitment with a date
      expect(f[notesPath("P44")]).toContain(`Blocked, not ready: P33 closed ${got}, and K1 needs ${needs ?? "done"}`);
      expect(gateDigest(st(f))).toEqual({ opened: [], blocked: [{ item: "P44", gate: "P33", outcome: got }] });
      expect(st(f).gates!.digest[0]).toMatchObject({ kind: "blocked", item: "P44", gate: "P33", outcome: got });
      // The assistant's own keep is refused the same way.
      expect(run([{ op: "keep", item: "P44", commitment: "K1", evidence: { type: "gate-closed" } }], f)).toMatchObject({ state: "rejected", reason: expect.stringContaining("Blocked, P33 closed") });
    }
  });

  test("each dependent is judged against all of its gates: one gate opening never makes it ready, and never clears another blocker", () => {
    const two = waits(gate("P11"));
    const one = after([close("P33", "done")], two);
    expect(ready(one)).toBe("waiting");                         // P11 is still open
    expect(st(one).list.map((c) => c.state)).toEqual(["outstanding", "outstanding"]);
    expect(nextBy(st(one), "P44")).toBe("2026-12-22");          // waiting on a gate still holds a dated commitment
    expect(one[notesPath("P44")]).toBeUndefined();
    const both = after([close("P11", "done")], one);
    expect(st(both).list.map((c) => c.state)).toEqual(["kept", "kept", "outstanding"]);
    // Blocked by P33 (cancelled): P11 closing as needed leaves the block, the commitments and the sheet as they are.
    const blocked = after([close("P33", "cancelled")], two);
    const still = after([close("P11", "done")], blocked);
    expect(ready(still)).toBe("blocked");
    expect(st(still).list.map((c) => c.state)).toEqual(["outstanding", "outstanding"]);
    expect(still[notesPath("P44")]).toBe(blocked[notesPath("P44")]);
    expect(gateDigest(st(still)).opened).toEqual([]);
  });

  test("a dependent no longer waiting on the gate (released, kept or closed) is left as it is", () => {
    const f = after([close("P33", "done")], waits({ state: "released" } as any, { step: { type: "outcome-recorded", text: "x" } }));
    expect(st(f).list.map((c) => c.state)).toEqual(["kept", "released", "outstanding", "outstanding"]);   // K2 untouched; K4 is P44's next step
    const none = waits();
    none[COMMITMENTS_PATH] = none[COMMITMENTS_PATH].replace('"outstanding"', '"released"');
    const g = after([close("P33", "done")], none);
    expect(st(g).list).toEqual(st(none).list);
    expect(st(g).gates!.closes.P33.effects).toEqual([]);
  });

  test("fail closed: a gate with no recorded outcome, or a gate book that can't be read, opens nothing and says so", () => {
    const done = waits();
    done[PENDING_PATH] = toDone(PENDING, "P33");
    expect(ready(done)).toBe("blocked");
    expect(run([{ op: "keep", item: "P44", commitment: "K1", evidence: { type: "gate-closed" } }, { op: "commit", item: "P44", step: { type: "outcome-recorded", text: "y" }, due: "2026-12-22", waits: "assistant" }], done))
      .toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 closed with no recorded outcome") });
    // An outcome recorded for an earlier close of a gate since reopened is not the outcome of this close.
    const stale = waits();
    stale[COMMITMENTS_PATH] = JSON.stringify({ ...st(stale), gates: { closes: { P33: { outcome: "done", at: AT.toISOString(), by: "cain", row: "", effects: [] } }, digest: [] } });
    const next = { op: "commit", item: "P44", step: { type: "outcome-recorded", text: "y" }, due: "2026-12-22", waits: "assistant" };
    // A commitment kept in the same request still makes P33 a gate: it closes only with its outcome.
    expect(run([close("P33"), { op: "keep", item: "P44", commitment: "K1", evidence: { type: "gate-closed" } }, next], stale))
      .toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 is a gate (P44 waits on it)") });
    const bad = waits();
    bad[COMMITMENTS_PATH] = JSON.stringify({ ...st(bad), gates: { closes: { P11: { outcome: "fine", at: "x", row: "", effects: [] } }, digest: [] } });
    expect(parseCommitments(bad[COMMITMENTS_PATH])).toBeNull();
  });
});

describe("section 5: closing twice", () => {
  test("closing the same item twice is a no-op: nothing is recomputed or written again", () => {
    const f = after([close("P33", "done")], waits());
    expect(run([close("P33")], f)).toMatchObject({ state: "rejected", reason: "P33 already closed: closing again changes nothing" });
    expect(run([close("P33", "done")], f)).toMatchObject({ state: "rejected", reason: "P33 already closed: closing again changes nothing" });
    const p = run([close("P33", "done"), { op: "note", item: "P11", text: "hello" }], f);
    expect(p.state).toBe("ok");
    expect([...p.writes.keys()]).toEqual([notesPath("P11")]);
  });

  test("review 1, fix 5: a second close naming another outcome is refused with the recorded one, never swallowed beside other ops", () => {
    const f = after([close("P33", "done")], waits());
    for (const ops of [[close("P33", "cancelled")], [close("P33", "cancelled"), { op: "note", item: "P11", text: "hello" }]])
      expect(run(ops, f)).toMatchObject({ state: "rejected", reason: expect.stringContaining("row-close P33: already closed done, so closing it again as cancelled changes nothing; undoing a close isn't built yet") });
    // One closed before outcomes existed has none to match.
    const old = waits();
    old[PENDING_PATH] = toDone(PENDING, "P33");
    expect(run([close("P33", "done"), { op: "note", item: "P11", text: "hello" }], old)).toMatchObject({ state: "rejected", reason: expect.stringContaining("already closed with no outcome recorded") });
  });
});

describe("the first outside review's fixes", () => {
  test("1: several closes in one request: every outcome is installed before any dependent is judged, each dependent judged once", () => {
    // P44 waits on P33 and P11; P11 holds an outcome recorded for a close before it was reopened.
    const start = withBook(waits(gate("P11")), { closes: { P11: rec("done", { row: "| P11 | old |" }) }, digest: [] });
    const p33first = { ...start, [PENDING_PATH]: PENDING.replace(/^(\| P11 .*\n)(\| P33 .*\n)/m, "$2$1") };   // P33's row before P11's
    for (const f0 of [start, p33first]) for (const ops of [[close("P33", "done"), close("P11", "failed")], [close("P11", "failed"), close("P33", "done")]]) {
      const f = after(ops, f0);
      expect(ready(f)).toBe("blocked");
      expect(st(f).list.map((c) => c.state)).toEqual(["outstanding", "outstanding"]);   // never opened: nothing kept, no next step
      expect(f[notesPath("P44")]).toContain("Blocked, not ready: P11 closed failed, and K2 needs done");
      expect(f[notesPath("P44")]).not.toContain("Unblocked");
      expect(f[notesPath("P44")].match(/\| keeper \|/g)!.length).toBe(1);               // judged once
      expect(gateDigest(st(f))).toEqual({ opened: [], blocked: [{ item: "P44", gate: "P11", outcome: "failed" }] });
      expect(st(f).gates!.past).toEqual([{ ...rec("done", { row: "| P11 | old |" }), item: "P11", until: AT.toISOString() }]);
      // Each close names what it did to P44.
      expect(st(f).gates!.closes.P33.effects.map((e) => e.did)).toEqual(["blocked"]);
      expect(st(f).gates!.closes.P11.effects.map((e) => e.did)).toEqual(["blocked"]);
    }
  });

  test("2: automatic evidence needs a real close: a saved matching outcome with no row in Done opens nothing", () => {
    const f0 = withBook(waits(gate("P11")), { closes: { P33: rec("done") }, digest: [] });
    f0[PENDING_PATH] = gone(PENDING, "P33");
    expect(ready(f0)).toBe("blocked");
    const f = after([close("P11", "done")], f0);
    expect(ready(f)).toBe("blocked");
    expect(st(f).list.filter((c) => c.item === "P44").map((c) => c.state)).toEqual(["outstanding", "outstanding"]);
    expect(f[notesPath("P44")]).toContain("P33 isn't open and has no row in Done, so it can't be read as closed (K1)");
    expect(gateDigest(st(f)).opened).toEqual([]);
    expect(run([keep("K1")], f0)).toMatchObject({ state: "rejected", reason: expect.stringContaining("isn't closed") });
  });

  test("3: an explicit keep in the same request never hides its item: it is judged, and opened the same way", () => {
    const f = after([close("P33", "done"), keep("K1")], waits());
    expect(k(f, "K1")).toMatchObject({ state: "kept", kept: { evidence: { type: "gate-closed", gate: "P33", outcome: "done" } } });
    expect(k(f, "K2")).toMatchObject({ item: "P44", step: { type: "next-named" }, due: "2026-12-27", by: "keeper", state: "outstanding" });
    expect(f[notesPath("P44")]).toContain("| keeper | Unblocked:");
    expect(gateDigest(st(f)).opened).toEqual(["P44"]);
    expect(st(f).gates!.closes.P33.effects).toMatchObject([{ item: "P44", did: "opened", kept: [], made: "K2" }]);
    // Its evidence is judged the same way: a mismatch refuses the keep.
    expect(run([close("P33", "cancelled"), keep("K1")], waits())).toMatchObject({ state: "rejected", reason: expect.stringContaining("keep P44: Blocked, P33 closed cancelled, and K1 needs done") });
  });

  test("4a: a gate-closed commitment made before this version (no needs) is met by any recorded outcome", () => {
    const old = waits(), s0 = st(old);
    s0.list[0].step = { type: "gate-closed", text: "after P33", gate: "P33" };   // no needs
    old[COMMITMENTS_PATH] = JSON.stringify(s0);
    for (const o of ["decided-yes", "delivered", "done", "cancelled"]) {
      const f = after([close("P33", o)], old);
      expect(k(f, "K1")).toMatchObject({ state: "kept", kept: { evidence: { type: "gate-closed", gate: "P33", outcome: o } } });
      expect(k(f, "K2")).toMatchObject({ step: { type: "next-named" } });
    }
    // One made now always carries the outcome it needs: done when Cain names none.
    const c = after([{ op: "commit", item: "P33", step: { type: "gate-closed", text: "after P11", gate: "P11" }, due: "2026-12-22", waits: "assistant" }], { [PENDING_PATH]: PENDING });
    expect(k(c, "K1").step).toEqual({ type: "gate-closed", text: "after P11", gate: "P11", needs: "done" });
  });

  test("4b: a gate closed before outcomes existed is said on the dependent's sheet and in the digest, once, whichever gate closes", () => {
    const pend = toDone(PENDING, "P33").replace(/^(\| P44 .*\n)/m, "$1| P50 | Another gate | Build | x | | x | Dec 1 |\n");
    const f0 = { ...waits(gate("P11"), gate("P50")), [PENDING_PATH]: pend };
    const one = after([close("P11", "done")], f0);
    expect(ready(one)).toBe("blocked");
    expect(one[notesPath("P44")]).toContain("Blocked, not ready: P33 closed with no recorded outcome, so it can't be read as done (K1): its outcome was never recorded");
    expect(gateDigest(st(one)).blocked).toEqual([{ item: "P44", gate: "P33", outcome: null }]);
    const two = after([close("P50", "done")], one);
    expect(two[notesPath("P44")]).toBe(one[notesPath("P44")]);   // said once
    expect(gateDigest(st(two)).blocked).toEqual([{ item: "P44", gate: "P33", outcome: null }]);
    expect(st(two).list.filter((c) => c.item === "P44").map((c) => c.state)).toEqual(["outstanding", "outstanding", "outstanding"]);
  });

  test("4c: the outcome of an already-closed gate is recorded only on his tap, the link's record of it", () => {
    const TAP = "1312345678901234567";
    const f0 = { ...waits(), [PENDING_PATH]: toDone(PENDING, "P33") };
    const ask = (o: any = {}) => ({ messages: { [TAP]: { kind: "ask", item: "P44", question: "OUTCOME-P33", outcome: "answered", label: "Done", posted: AT.getTime() - 60_000, ...o } } });
    const op = (outcome = "done", item = "P33") => ({ op: "gate-outcome", item, outcome, tap: TAP });
    const p = run([op()], f0, AT, ask());
    expect(p.state).toBe("ok");
    const f = after([op()], f0, AT, ask());
    expect(st(f).gates!.closes.P33).toMatchObject({ outcome: "done", row: "", tap: TAP, effects: [{ item: "P44", did: "opened" }] });
    expect(k(f, "K1")).toMatchObject({ state: "kept", kept: { evidence: { outcome: "done" } } });
    expect(k(f, "K2")).toMatchObject({ step: { type: "next-named" } });
    // What he tapped is what is recorded: a cancelled close blocks it, with the note.
    const c = after([op("cancelled")], f0, AT, ask({ label: "Cancelled" }));
    expect(ready(c)).toBe("blocked");
    expect(c[notesPath("P44")]).toContain("P33 closed cancelled, and K1 needs done");
    // Refused: another label, words, another question, no link record, a tap used twice, one already recorded, an open item.
    expect(run([op("delivered")], f0, AT, ask())).toMatchObject({ state: "rejected", reason: expect.stringContaining(`he tapped "Done", not "Delivered"`) });
    expect(run([op()], f0, AT, ask({ words: true }))).toMatchObject({ state: "rejected" });
    expect(run([op()], f0, AT, ask({ question: "Q2" }))).toMatchObject({ state: "rejected", reason: expect.stringContaining("outcome-P33") });
    expect(run([op()], f0, AT, ask({ item: "P11" }))).toMatchObject({ state: "rejected", reason: expect.stringContaining("not an open item waiting on P33") });
    expect(run([op()], f0)).toMatchObject({ state: "conflict" });
    expect(run([op()], f, AT, ask())).toMatchObject({ state: "rejected", reason: expect.stringContaining("already recorded (done)") });
    expect(run([op("done", "P11")], f0, AT, ask())).toMatchObject({ state: "rejected", reason: expect.stringContaining("isn't closed") });
    expect(run([{ op: "gate-outcome", item: "P33", outcome: "maybe", tap: TAP }], f0)).toMatchObject({ state: "parse" });
    // The instructions say how.
    expect(readFileSync(new URL("../rootfs/opt/cain/CLAUDE.md", import.meta.url), "utf8")).toContain(`"op": "gate-outcome"`);
  });

  test("6: the gate book is read strictly; any entry out of shape refuses every close before writing, an item nobody waits on included", () => {
    const base = { closes: { P33: rec("done") }, digest: [{ kind: "opened", item: "P44", gate: "P33", outcome: "done", at: AT.toISOString() }] };
    expect(parseCommitments(withBook(waits(), base)[COMMITMENTS_PATH])).not.toBeNull();
    const bads: any[] = [
      { ...base, extra: 1 },
      { ...base, closes: { p33: rec("done") } },
      { ...base, closes: { P33: { ...rec("done"), by: undefined } } },
      { ...base, closes: { P33: { ...rec("done"), mood: "x" } } },
      { ...base, closes: { P33: rec("done", { effects: [{ item: "P44", did: "opened", row: "x", fp: "y" }] }) } },
      { ...base, closes: { P33: rec("done", { effects: [{ item: "P44", did: "maybe", row: "a".repeat(40), fp: "b".repeat(40) }] }) } },
      { ...base, digest: [{ kind: "opened", item: "P44", gate: "P33", outcome: null, at: AT.toISOString() }] },
      { ...base, digest: [{ kind: "sent", item: "P44", gate: "P33", outcome: "done", at: AT.toISOString() }] },
      { ...base, digest: [{ kind: "blocked", item: "P44", gate: "P33", at: AT.toISOString() }] },
      { ...base, past: [rec("done")] },
      { ...base, noted: ["P44"] },
      { closes: {} },
    ];
    for (const b of bads) {
      const f = withBook(waits(), b);
      expect(parseCommitments(f[COMMITMENTS_PATH])).toBeNull();
      // P11: nobody waits on it. The store guard refuses the close itself.
      expect(run([close("P11")], f)).toMatchObject({ state: "rejected", reason: expect.stringContaining("so no item closes until it can be read") });
      expect(run([close("P11", "done")], f)).toMatchObject({ state: "rejected", reason: expect.stringContaining("so no item closes until it can be read") });
    }
  });

  test("7: a digest entry keeps the outcome it was made with; a reclose adds an entry and never rewrites one", () => {
    const blocked = after([close("P33", "cancelled")], waits());
    // Reopened (its row back in the open list), then closed done.
    const reopened = after([{ op: "put", path: PENDING_PATH, content: PENDING, base: blobSha(blocked[PENDING_PATH]) }], blocked);
    expect(openRows(reopened[PENDING_PATH]).has("P33")).toBe(true);
    const f = after([close("P33", "done")], reopened);
    expect(gateDigest(st(f))).toEqual({ opened: ["P44"], blocked: [{ item: "P44", gate: "P33", outcome: "cancelled" }] });
    expect(st(f).gates!.past!.map((c) => [c.item, c.outcome, c.effects.map((e) => e.did)])).toEqual([["P33", "cancelled", ["blocked"]]]);
  });

  test("8: a close without an outcome never deletes an earlier close's effects, and is recorded only when it carries one", () => {
    const effects = [{ item: "P44", did: "blocked", row: "a".repeat(40), fp: "b".repeat(40) }];
    const f0 = withBook(waits(), { closes: { P11: rec("failed", { effects }) }, digest: [] });   // P11 open again since
    const f = after([close("P11")], f0);
    expect(st(f).gates!.closes.P11).toBeUndefined();
    expect(st(f).gates!.past).toEqual([{ ...rec("failed", { effects }), item: "P11", until: AT.toISOString() }]);
    // An item nobody waits on, with nothing recorded, closes without touching the store.
    expect([...run([close("P11")], waits()).writes.keys()]).toEqual([PENDING_PATH]);
    // gates.ts and core.ts don't import each other: the shared types are in shared.ts.
    expect(readFileSync(new URL("../rootfs/opt/cain/record/gates.ts", import.meta.url), "utf8")).not.toMatch(/from "\.\/core\.ts"/);
  });
});

describe("the second outside review's fixes", () => {
  test("1: one tap, one use: a tap a request accepts is reserved at once, so no other op in it counts it again, in either order", () => {
    const TAP = "1312345678901234567";
    // P44 waits on P33 (closed before outcomes), and also holds an owner-answer bound to the same ask's question.
    const f0 = { ...waits({ step: { type: "owner-answer", text: "how P33 ended", question: "outcome-P33" }, waits: "owner", class: "owner" }), [PENDING_PATH]: toDone(PENDING, "P33") };
    const link = { messages: { [TAP]: { kind: "ask", item: "P44", question: "outcome-P33", outcome: "answered", label: "Done", posted: AT.getTime() - 60_000 } } };
    const outcome = { op: "gate-outcome", item: "P33", outcome: "done", tap: TAP };
    const keepIt = { op: "keep", item: "P44", commitment: "K2", evidence: { type: "owner-answer", message: TAP } };
    // Each alone goes through: the same tap would satisfy both.
    expect(run([outcome], f0, AT, link).state).toBe("ok");
    expect(run([keepIt], f0, AT, link).state).toBe("ok");
    // Together, in either order: the second is refused, and the whole request applies nothing.
    const a = run([outcome, keepIt], f0, AT, link);
    expect(a).toMatchObject({ state: "rejected", reason: expect.stringContaining("keep P44: that answer already counted for P33's outcome") });
    expect(a.writes).toBeUndefined();
    const b = run([keepIt, outcome], f0, AT, link);
    expect(b).toMatchObject({ state: "rejected", reason: expect.stringContaining("gate-outcome P33: that tap already counted for K2") });
    expect(b.writes).toBeUndefined();
  });

  test("2: no silent block: a mismatch from a close made before the wait existed is said on the dependent's sheet and in the digest, once", () => {
    // P33 closes failed while nothing waits on it.
    const empty = { [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: JSON.stringify({ format: 1, next: 1, list: [] }) };
    const closed = after([close("P33", "failed")], empty);
    expect(st(closed).gates!.closes.P33).toMatchObject({ outcome: "failed" });
    // Afterwards P44 gets a gate-closed commitment on P33 and one on P11 (and one on P50, a third gate).
    const pend = closed[PENDING_PATH].replace(/^(\| P44 .*\n)/m, "$1| P50 | Another gate | Build | x | | x | Dec 1 |\n");
    const f0 = { ...withBook(waits(gate("P11"), gate("P50")), st(closed).gates), [PENDING_PATH]: pend };
    const one = after([close("P11", "done")], f0);
    expect(ready(one)).toBe("blocked");
    const note = one[notesPath("P44")];
    expect(note).toContain("Blocked, not ready: P33 closed failed, and K1 needs done");
    expect(note.split("P33 closed failed").length).toBe(2);
    expect(gateDigest(st(one))).toEqual({ opened: [], blocked: [{ item: "P44", gate: "P33", outcome: "failed" }] });
    // Judged again when another gate closes: said once.
    const two = after([close("P50", "done")], one);
    expect(two[notesPath("P44")]).toBe(note);
    expect(gateDigest(st(two)).blocked).toEqual([{ item: "P44", gate: "P33", outcome: "failed" }]);
  });
});

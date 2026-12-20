// Gates open safely (docs/design/nothing-stalls.md, section 5; record/gates.ts). Each test names the
// design rule it holds. None passes on main: it has no record/gates.ts and no outcome values.
import { describe, expect, test } from "bun:test";
import { COMMITMENTS_PATH, PENDING_PATH, nextBy, notesPath, openRows, parseCommitments, parseRequest, plan,
  type Commitment, type Commitments, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { gateDigest, readiness } from "../rootfs/opt/cain/record/gates.ts";
import { blobSha } from "../rootfs/opt/cain/record/main.ts";
import { PENDING } from "./rig.ts";

const AT = new Date("2026-12-19T15:00:00Z");   // 10 AM in his time zone, Saturday Dec 19
type Files = Record<string, string>;
const tree = (f: Files): Tree => ({ read: (p) => f[p] ?? null, sha: (p) => (p in f ? blobSha(f[p]) : null) });
// P44 waits on P33 (K1), and on anything else given: each a gate-closed commitment due Dec 22.
const waits = (...more: Partial<Commitment>[]): Files => {
  const list = [{}, ...more].map((c, i) => ({ id: `K${i + 1}`, item: "P44", step: { type: "gate-closed", text: "after P33", gate: "P33" }, due: "2026-12-22",
    waits: "assistant", class: "assistant", made: "2026-12-19T14:00:00.000Z", by: "cain", state: "outstanding", ...c }));
  return { [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: JSON.stringify({ format: 1, next: list.length + 1, list }) };
};
let n = 0;
function run(ops: any[], f: Files, at = AT): any {
  const p = parseRequest(JSON.stringify({ id: `req-gates-${++n}`, from: "cain", kind: "change", summary: "s", ops }));
  return p.error ? { state: "parse", reason: p.error } : plan(p.req!, tree(f), { at, tz: "America/New_York", link: null });
}
// The record after a request that went through.
function after(ops: any[], f: Files, at = AT): Files {
  const p = run(ops, f, at), out = { ...f };
  if (p.state !== "ok") throw new Error(`${p.state}: ${p.reason}`);
  for (const [k, v] of p.writes) if (v === null) delete out[k]; else out[k] = v;
  return out;
}
const st = (f: Files): Commitments => JSON.parse(f[COMMITMENTS_PATH]);
const k = (f: Files, id: string) => st(f).list.find((c) => c.id === id)!;
const ready = (f: Files, item = "P44") => readiness(st(f), item, openRows(f[PENDING_PATH])).state;
const close = (item: string, outcome?: string) => ({ op: "row-close", item, evidence: "x", ...(outcome ? { outcome } : {}) });
const gate = (g: string, needs?: string) => ({ step: { type: "gate-closed", text: `after ${g}`, gate: g, ...(needs ? { needs } : {}) } }) as Partial<Commitment>;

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
      if (needs) s0.list[0].step.needs = needs;
      start[COMMITMENTS_PATH] = JSON.stringify(s0);
      const f = after([close("P33", got)], start);
      expect(ready(f)).toBe("blocked");
      expect(st(f).list.length).toBe(1);                       // no next-step commitment: it is not ready
      expect(k(f, "K1")).toMatchObject({ state: "outstanding", due: "2026-12-22" });
      expect(nextBy(st(f), "P44")).toBe("2026-12-22");          // Blocked still holds an outstanding commitment with a date
      expect(f[notesPath("P44")]).toContain(`Blocked, not ready: P33 closed ${got}, and K1 needs ${needs ?? "done"}`);
      expect(gateDigest(st(f))).toEqual({ opened: [], blocked: [{ item: "P44", gate: "P33", outcome: got }] });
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
    done[PENDING_PATH] = PENDING.replace(/^\| P33 .*\n/m, "").replace("|---|---|\n| P06", "|---|---|\n| P33 closed before outcomes | Dec 1 |\n| P06");
    expect(ready(done)).toBe("blocked");
    expect(run([{ op: "keep", item: "P44", commitment: "K1", evidence: { type: "gate-closed" } }, { op: "commit", item: "P44", step: { type: "outcome-recorded", text: "y" }, due: "2026-12-22", waits: "assistant" }], done))
      .toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 closed with no recorded outcome") });
    // An outcome recorded for an earlier close of a gate since reopened is not the outcome of this close.
    const stale = waits();
    stale[COMMITMENTS_PATH] = JSON.stringify({ ...st(stale), gates: { closes: { P33: { outcome: "done", at: AT.toISOString(), by: "cain", row: "", effects: [] } }, digest: [] } });
    const next = { op: "commit", item: "P44", step: { type: "outcome-recorded", text: "y" }, due: "2026-12-22", waits: "assistant" };
    expect(run([close("P33"), { op: "keep", item: "P44", commitment: "K1", evidence: { type: "gate-closed" } }, next], stale))
      .toMatchObject({ state: "rejected", reason: expect.stringContaining("P33 closed with no recorded outcome") });
    const bad = waits();
    bad[COMMITMENTS_PATH] = JSON.stringify({ ...st(bad), gates: { closes: { P11: { outcome: "fine", at: "x", row: "", effects: [] } }, digest: [] } });
    expect(parseCommitments(bad[COMMITMENTS_PATH])).toBeNull();
    expect(run([close("P33", "done")], bad)).toMatchObject({ state: "rejected", reason: expect.stringContaining("no item closes until it can be read") });
  });
});

describe("section 5: closing twice", () => {
  test("closing the same item twice is a no-op: nothing is recomputed or written again, whatever outcome it names", () => {
    const f = after([close("P33", "done")], waits());
    expect(run([close("P33", "cancelled")], f)).toMatchObject({ state: "rejected", reason: "P33 already closed: closing again changes nothing" });
    const p = run([close("P33", "cancelled"), { op: "note", item: "P11", text: "hello" }], f);
    expect(p.state).toBe("ok");
    expect([...p.writes.keys()]).toEqual([notesPath("P11")]);
  });
});

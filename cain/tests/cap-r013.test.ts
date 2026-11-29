// Cain 0.19.5: the review cap follows his review rule as changed on Nov 28 (R-013): a change is held only for
// serious findings it causes itself. Cain records his sort of a round (review.sh sort, review/sorts.ts), and the
// link's cap check (link/cap.ts capStateFor, behind the Ship card) counts it for the round that made the hold.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, Runner, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { decisionOf, emptyRounds, readRounds, type Rounds } from "../rootfs/opt/cain/review/rounds.ts";
import { causedFor, makeSort, readSorts, type SortRec } from "../rootfs/opt/cain/review/sorts.ts";
import type { SeatAnswer } from "../rootfs/opt/cain/review/seats/common.ts";
import { capStateFor } from "../rootfs/opt/cain/link/cap.ts";
import { capFileRules, capPaths } from "../rootfs/opt/cain/capfiles.ts";
import { keeperHolds, PR, rig, SHA1 } from "./link-rig";

const NOW = new Date("2026-11-28T15:00:00Z");
const PRN = (n: number) => `https://github.com/HyndeSyte/harness/pull/${n}`;

// pr-5 at the cap: three rounds, the third (r-3) left two serious findings, so the runner holds it (pr-5#3).
function capped(serious = 2): Rounds {
  const r = emptyRounds();
  r.changes["pr-5"] = {
    pr: PR, topic: "t",
    rounds: [
      { id: "r-1", at: "2026-11-26T00:00:00Z", kind: "full", state: "answered", done: true },
      { id: "r-2", at: "2026-11-27T00:00:00Z", kind: "fixes", state: "answered", done: true, serious: 1 },
      { id: "r-3", at: "2026-11-28T00:00:00Z", kind: "fixes", state: "answered", done: true, serious },
    ],
    decision: { id: "pr-5#3", key: "pr-5", round: 3, serious, topic: "t", finding: "f", item: null, pr: PR, state: "owed", at: "x" },
  };
  return r;
}
const sort = (over: Partial<SortRec> = {}): SortRec => ({ id: "r-3", change: "pr-5", round: 3, serious: 2, caused: 0,
  reasons: ["older: the token refresh already did this before the change", "older: the log rotation was there before"], at: "t", by: "cain", ...over });

describe("capStateFor counts Cain's sort of the round that made the hold", () => {
  test("a capped round with serious findings but a sort of zero caused clears the hold", () => {
    expect(capStateFor(PR, capped(), {})).toMatchObject({ state: "waiting" });            // the seats' count holds it
    expect(capStateFor(PR, capped(), {}, [sort()])).toEqual({ state: "none" });
  });
  test("a sort of one or more caused holds it as before", () => {
    expect(capStateFor(PR, capped(), {}, [sort({ caused: 1 })])).toMatchObject({ state: "waiting" });
    expect(capStateFor(PR, capped(), {}, [sort({ caused: 2 })])).toMatchObject({ state: "waiting" });
  });
  test("with no sort recorded, or a sorts file that can't be read, nothing changes", () => {
    expect(capStateFor(PR, capped(), {}, [])).toMatchObject({ state: "waiting" });
    expect(capStateFor(PR, capped(), {}, null)).toMatchObject({ state: "waiting" });
    expect(capStateFor(PR, capped(), null, [sort()])).toMatchObject({ state: "unknown" });   // his decisions unreadable: fails closed as before
    expect(capStateFor(PR, null, {}, [sort()])).toMatchObject({ state: "unknown" });
  });
  test("only the recorded round's sort counts", () => {
    // A sort of an earlier round, or of another change, or one recorded for another serious count, doesn't clear it.
    expect(capStateFor(PR, capped(), {}, [sort({ id: "r-2", round: 2, serious: 1, reasons: ["older"] })])).toMatchObject({ state: "waiting" });
    expect(capStateFor(PR, capped(), {}, [sort({ change: "pr-6" })])).toMatchObject({ state: "waiting" });
    expect(capStateFor(PR, capped(3), {}, [sort()])).toMatchObject({ state: "waiting" });
    // The newest sort for the round counts: zero then one holds, one then zero clears.
    expect(capStateFor(PR, capped(), {}, [sort(), sort({ caused: 1 })])).toMatchObject({ state: "waiting" });
    expect(capStateFor(PR, capped(), {}, [sort({ caused: 1 }), sort()])).toEqual({ state: "none" });
    // Another pull request is untouched.
    expect(capStateFor(PRN(6), capped(), {}, [sort()])).toEqual({ state: "none" });
  });
  test("a lost last round has nothing to sort and stays held", () => {
    const r = capped();
    r.changes["pr-5"].rounds[2] = { id: "r-3", at: "2026-11-28T00:00:00Z", kind: "fixes", state: "lost", done: true };
    r.changes["pr-5"].decision = { ...r.changes["pr-5"].decision!, serious: 0, lost: true };
    expect(capStateFor(PR, r, {}, [sort({ serious: 0 } as any)])).toMatchObject({ state: "waiting" });
  });
  test("a granted round after the decision counts its own sort", () => {
    const r = capped();
    r.changes["pr-5"].rounds.push({ id: "r-4", at: "2026-11-28T12:00:00Z", kind: "fixes", state: "answered", done: true, serious: 1 });
    expect(capStateFor(PR, r, {})).toMatchObject({ state: "pending" });
    expect(capStateFor(PR, r, {}, [sort()])).toMatchObject({ state: "pending" });     // the decision round's sort: not the last round
    expect(capStateFor(PR, r, {}, [sort({ id: "r-4", round: 4, serious: 1, reasons: ["older"] })])).toEqual({ state: "none" });
  });
});

describe("the sort record", () => {
  test("bad lines are no sort; the reasons must be one per serious finding; caused within 0 to serious", () => {
    const dir = mkdtempSync(join(tmpdir(), "sorts-"));
    const f = join(dir, "s.jsonl");
    expect(readSorts(f)).toEqual([]);
    writeFileSync(f, ["not json", JSON.stringify(sort({ caused: 3 })), JSON.stringify(sort({ reasons: ["one"] })),
      JSON.stringify({ ...sort(), by: "seat" }), JSON.stringify(sort())].join("\n") + "\n");
    expect(readSorts(f)).toEqual([sort()]);
    expect(causedFor(readSorts(f), { id: "r-3", key: "pr-5", serious: 2 })).toBe(0);
    const rev = { id: "r-3", change: "pr-5", round: 3, round_kind: "fixes", status: "done" };
    expect(makeSort(rev, 2, "0", ["a", "b"], "t")).toMatchObject({ rec: { caused: 0, reasons: ["a", "b"], serious: 2 } });
    expect(makeSort(rev, 2, "3", ["a", "b"], "t")).toMatchObject({ why: expect.stringContaining("0 to 2") });
    expect(makeSort(rev, 2, "x", ["a", "b"], "t")).toMatchObject({ why: expect.stringContaining("whole number") });
    expect(makeSort(rev, 2, "0", ["a", "", "  "], "t")).toMatchObject({ why: expect.stringContaining("one line of reason per serious finding") });
    expect(makeSort(rev, 0, "0", [], "t")).toMatchObject({ why: expect.stringContaining("nothing to sort") });
    expect(makeSort({ ...rev, status: "running" }, 2, "0", ["a", "b"], "t")).toMatchObject({ why: expect.stringContaining("once it has a result") });
  });
  test("its file is Cain's to append and the link's to read: owner and group checked, readable to him by the contract", () => {
    expect(capPaths({}).sorts).toBe("/data/review-sorts.jsonl");
    expect(capFileRules(capPaths({})).find((x) => x.path === "/data/review-sorts.jsonl")).toMatchObject({ uid: 0, gid: 1000, optional: true });
    expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/c1/contract.ts"), "utf8")).toContain("/^\\/data\\/review-sorts\\.jsonl$/,");
    const lock = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/c1/lock.sh"), "utf8");
    expect(lock).toContain("for f in review-useful.jsonl review-sorts.jsonl review-private-terms.txt session.log; do");
    expect(lock).toMatch(/his="[^"]*review-sorts\.jsonl/);
  });
});

describe("end to end: the runner holds the capped round, Cain's review.sh sort records zero caused, the Ship card goes", () => {
  const PR40 = PRN(40);
  const runnerRig = (problems: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), "r013-"));
    const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
      termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"),
      roundsFile: join(dir, "rounds.json"), roundCap: 3, settingsFile: join(dir, "settings.json") };
    writeFileSync(cfg.termsFile, "# terms\nAcme Corp\n");
    const seat = async (): Promise<SeatAnswer> => ({ verdict: "approve_with_changes", findings: problems.map((p) => ({ rank: 1, problem: p, fix: "fix it" })), model: "m", cost_usd: 0.01 });
    const runner = new Runner(cfg, { seats: { gemini: seat }, now: () => NOW, rand: () => 0.5, log: () => {},
      plan: () => ({ fraction: 0.1, at: NOW.toISOString(), reason: "test", tokens_week: 1, files: 1 }) });
    runner.writeSettings();
    const sorts = join(dir, "sorts.jsonl");
    const env = { ...process.env, REVIEW_QUEUE: cfg.queueDir, REVIEW_SPEND: cfg.spendFile, REVIEW_ROUNDS: cfg.roundsFile, REVIEW_SETTINGS: cfg.settingsFile,
      REVIEW_SORTS: sorts, CAIN_HOME: join(dir, "home"), REVIEW_GUARD_LOG: join(dir, "guard.log"), CAIN_TEST_MODE: "1" };
    mkdirSync(join(dir, "home"), { recursive: true });
    const cli = (...a: string[]) => spawnSync("bun", [join(import.meta.dir, "../rootfs/opt/cain/review/cli.ts"), ...a], { encoding: "utf8", env });
    const relays = () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).text as string) : [];
    return { dir, cfg, runner, sorts, cli, relays, rounds: () => readRounds(cfg.roundsFile!)! };
  };
  const three = async (t: ReturnType<typeof runnerRig>) => {
    for (const id of ["e-1", "e-2", "e-3"]) {
      t.runner.admitAndQueue({ id, topic: "The cap follows the rule", question: "Is this sound?", body: "Count the sort.", needs_facts: false,
        consequential: false, seats: ["gemini"], pr: PR40, label: "necessary-fix" } as any);
      await t.runner.tick();
    }
  };
  const FACTS = { head: SHA1, commits: 1, files: 2, areas: ["Cain's link"], bumps: [{ app: "Cain", version: "0.19.5" }], merged: false };
  const shipWith = async (rounds: Rounds, sorts: SortRec[] | null) => {
    const r = rig({ facts: true, holds: keeperHolds({}) });
    r.github.facts = structuredClone(FACTS) as any;
    Object.assign((r.link as any).d, { capState: (pr: string) => capStateFor(pr, rounds, {}, sorts) });
    return r.link.ship({ text: "Older risks no longer hold a change.", item: "none", pr: PR40, head: SHA1 });
  };

  test("sorted to zero caused: the Ship card is posted; sorted to one: held; not sorted: held", async () => {
    const t = runnerRig(["SERIOUS: an older crash window in the token refresh", "SERIOUS: the old log rotation can drop a line"]);
    await three(t);
    expect(decisionOf(t.rounds(), "pr-40")).toMatchObject({ id: "pr-40#3", serious: 2 });
    const held = t.relays().find((l) => l.includes("The review cap is reached for pr-40"))!;
    expect(held).toContain("Sort them first, with review.sh sort for that review");
    expect(held).toContain("ask him nothing about rounds, risk or cuts");

    // Not sorted: held, as before.
    await expect(shipWith(t.rounds(), readSorts(t.sorts))).rejects.toThrow("held by the owner's review rule");

    // Cain's sort, as his user would record it: the reasons file must have one line per serious finding.
    const reasons = join(t.dir, "reasons.txt");
    writeFileSync(reasons, "older: the token refresh had this window before the change\n");
    const bad = t.cli("sort", "e-3", "0", reasons);
    expect(bad.status).not.toBe(0);
    expect(bad.stderr).toContain("one line of reason per serious finding");
    expect(existsSync(t.sorts)).toBe(false);

    writeFileSync(reasons, "older: the token refresh had this window before the change\nolder: the log rotation was there before\n");
    // Only the recorded round's sort counts: the second round, sorted to zero, leaves the hold of the third.
    expect(t.cli("sort", "e-2", "0", reasons).status).toBe(0);
    await expect(shipWith(t.rounds(), readSorts(t.sorts))).rejects.toThrow("held by the owner's review rule");

    const one = t.cli("sort", "e-3", "1", reasons);
    expect(one.status).toBe(0);
    expect(one.stdout).toContain("pr-40 round 3, 1 of 2 serious findings caused by the change");
    await expect(shipWith(t.rounds(), readSorts(t.sorts))).rejects.toThrow("held by the owner's review rule");

    const zero = t.cli("sort", "e-3", "0", reasons);
    expect(zero.status).toBe(0);
    expect(zero.stdout).toContain("0 of 2 serious findings caused by the change");
    expect(zero.stdout).toContain("log each older risk as its own item");
    expect((await shipWith(t.rounds(), readSorts(t.sorts))).status).toBe("posted");

    // The seats' results are untouched: the round still says what the seats left.
    expect(t.rounds().changes["pr-40"].rounds[2]).toMatchObject({ id: "e-3", serious: 2, state: "answered" });
    expect(decisionOf(t.rounds(), "pr-40")).toMatchObject({ serious: 2 });

  });
});

// Cain 0.21.0: the review service follows the owner's review rule. Every round's seats get his severity test as he
// set it on Nov 28; a held change may have one cut check (rounds.ts admitCut, runner.ts), on one outside seat that
// isn't Claude, never counted as a round; and the Gemini seat has room to finish a fix-only round or a cut check.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CUT_RULE, FIX_RULE, SEVERITY_TEST, SeatError, cutLine, diffBody, cutOutcome, outbound, parseBrief, prompt, relayLine, resultJson, sayLine, validateAnswer, verdictsMd, type Brief, type SeatName,
} from "../rootfs/opt/cain/review/core.ts";
import { DEFAULTS, GEMINI_CHECK_OUT, Runner, loadReview, maxOutFor, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { admit, countedRounds, readRounds, usedCuts } from "../rootfs/opt/cain/review/rounds.ts";
import type { SeatAnswer, SeatFn, SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import { geminiSeat } from "../rootfs/opt/cain/review/seats/gemini.ts";
import { readReviewed } from "../rootfs/opt/cain/reviewed.ts";
import { CHECKS_PASSED, REVIEW_CUT, REVIEW_READ } from "../rootfs/opt/cain/link/core";
import { NOV11_8AM, MIN, PR as RIG_PR, rig as linkRig, SHA1 } from "./link-rig";

// The owner's words, as the job gave them: the prompt must carry them exactly.
const OWNER_TEST = "SERIOUS: this change itself causes it (the harm comes from what the diff adds or changes), and in ordinary use it could lose or corrupt something of the owner's, act wrongly or without his go, expose a secret or widen what anyone can reach, or let something fail without anyone hearing of it. A risk that already exists without the change is never SERIOUS, however bad: mark it FOLLOW-UP and say it is pre-existing. FOLLOW-UP: everything else, including a window that needs a crash or rare timing and fails safe, hardening, edge cases, wording, polish, and tests for those. A change that removes or simplifies something is judged on what it leaves. Where the brief contains the diff, judge the diff; a finding that the summary does not state something is FOLLOW-UP when the diff shows it.";
const MARK = 'Mark every finding: start its problem with "SERIOUS:" or "FOLLOW-UP:".';

const NOW = new Date("2026-12-02T15:00:00Z");
const TERMS = "# terms\nAcme Corp\n";
const PRN = (n: number) => `https://github.com/HyndeSyte/harness/pull/${n}`;
const HEAD = "a".repeat(40);
const brief = (over: Partial<Brief> = {}): Brief => ({
  id: "cut-r1", topic: "Widget sorter", question: "Is this change sound?", body: "diff --git a/x.ts b/x.ts\n+sort widgets",
  needs_facts: false, consequential: false, seats: ["gemini"], pr: PRN(70), head: HEAD, label: "core", ...over,
});
const cutBrief = (over: Partial<Brief> = {}): Brief => {
  const b = brief({ id: "cut-c1", round_kind: "cut", body: "diff --git a/x.ts b/x.ts\n-the risky part", ...over });
  if (!("seats" in over)) delete b.seats;
  return b;
};
const finding = (problem: string) => ({ rank: 1, problem, fix: "fix it" });
const says = (verdict: SeatAnswer["verdict"], ...problems: string[]) => async (): Promise<SeatAnswer> =>
  ({ verdict, findings: problems.map(finding), model: "m", cost_usd: 0.01 });

function cutRig(o: { cap?: number; terms?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cut-"));
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"),
    reviewedFile: join(dir, "reviewed.json"), roundsFile: join(dir, "rounds.json"), roundCap: o.cap ?? 3, settingsFile: join(dir, "settings.json") };
  writeFileSync(cfg.termsFile, o.terms ?? TERMS);
  const answers: Partial<Record<SeatName, () => Promise<SeatAnswer>>> = {};
  const calls: { seat: SeatName; input: SeatInput }[] = [];
  const seat = (name: SeatName): SeatFn => async (i) => { calls.push({ seat: name, input: i }); return (answers[name] ?? says("approve"))(); };
  const unavailable: Partial<Record<SeatName, any>> = {};
  const runner = new Runner(cfg, { seats: { openai: seat("openai"), gemini: seat("gemini"), claude: seat("claude") },
    now: () => NOW, rand: () => 0.5, log: () => {}, unavailable: (s) => unavailable[s] ?? null });
  runner.writeSettings();
  const relays = () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).text as string) : [];
  // Three rounds, the last leaving one serious finding: the change is held.
  const held = async (key: Partial<Brief> = {}) => {
    for (const id of ["cut-r1", "cut-r2", "cut-r3"]) {
      answers.gemini = id === "cut-r3" ? says("reject", "SERIOUS: the sorter drops a widget", "FOLLOW-UP: a log line is long") : says("approve_with_changes", "FOLLOW-UP: wording");
      expect(runner.admitAndQueue(brief({ id, ...key }))).toBeNull();
      await runner.tick();
    }
    delete answers.gemini;
  };
  return { dir, cfg, runner, answers, calls, unavailable, relays, held,
    rounds: () => readRounds(cfg.roundsFile!)!, get: (id: string) => loadReview(cfg.queueDir, id)! };
}

describe("1: the owner's severity test in every round's prompt", () => {
  const out = (o: Partial<Brief> = {}) => outbound(brief(o));
  test("the constant is his words exactly", () => {
    expect(SEVERITY_TEST).toBe(OWNER_TEST);
  });
  test("a full round tells every seat to mark every finding by it", () => {
    for (const role of ["reviewer", "stand-in", "facts", "facts-stand-in"] as const) {
      const p = prompt(out(), role);
      expect(p.system).toContain(MARK);
      expect(p.system).toContain(OWNER_TEST);
      expect(p.system).not.toContain("fix-only");
    }
  });
  test("a fix-only round carries it too, and the older test is gone", () => {
    const p = prompt(outbound(brief(), { earlier: ["Gemini [serious]: x"] }), "reviewer");
    expect(p.system).toContain("This is a fix-only re-review.");
    expect(p.system).toContain(MARK);
    expect(p.system).toContain(OWNER_TEST);
    expect(p.system).not.toContain("widen reach, or fail silently");
    expect(FIX_RULE).toContain(OWNER_TEST);
  });
  test("the answer's shape is unchanged: a marked full-round finding is read, an unmarked one stays unmarked there", () => {
    const v = validateAnswer({ verdict: "approve_with_changes", findings: [finding("SERIOUS: a"), finding("no mark")] }).answer!;
    expect(v.findings.map((f) => f.severity)).toEqual(["serious", undefined]);
  });
  test("an unmarked finding in a fix-only round still counts as serious", async () => {
    const t = cutRig();
    t.runner.admitAndQueue(brief()); await t.runner.tick();
    t.answers.gemini = says("approve_with_changes", "no mark");
    t.runner.admitAndQueue(brief({ id: "cut-r2" })); await t.runner.tick();
    expect(t.get("cut-r2").seats[0].findings![0].severity).toBe("serious");
  });
});

describe("3: the cut check is admitted only once, after the last allowed round, on one outside seat", () => {
  test("a cut brief parses; one naming a Claude seat is refused", async () => {
    expect(parseBrief(JSON.stringify(cutBrief())).brief?.round_kind).toBe("cut");
    const t = cutRig();
    await t.held();
    const why = t.runner.admitAndQueue(cutBrief({ seats: ["claude"] }))!;
    expect(why).toContain("never Claude");
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-c0", seats: ["openai"] }))).toContain("leave seats out");
    expect(loadReview(t.cfg.queueDir, "cut-c1")).toBeNull();
  });
  test("refused before the last round", async () => {
    const t = cutRig();
    t.answers.gemini = says("reject", "SERIOUS: x");
    for (const id of ["cut-r1", "cut-r2"]) { t.runner.admitAndQueue(brief({ id })); await t.runner.tick(); }
    expect(t.runner.admitAndQueue(cutBrief())).toContain("has had 2 of 3");
    expect(usedCuts(t.rounds(), "pr-70")).toEqual([]);
  });
  test("refused when the last round left nothing serious, or was lost", async () => {
    const t = cutRig();
    for (const id of ["cut-r1", "cut-r2", "cut-r3"]) { t.answers.gemini = says("approve", "FOLLOW-UP: wording"); t.runner.admitAndQueue(brief({ id })); await t.runner.tick(); }
    expect(t.runner.admitAndQueue(cutBrief())).toContain("left no serious finding");
  });
  test("a held change gets one: OpenAI's seat, not counted as a round, with only the serious findings", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief())).toBeNull();
    const r = t.get("cut-c1");
    expect(r).toMatchObject({ change: "pr-70", round_kind: "cut", cut_of: "cut-r3", consequential: false });
    expect(r.round).toBeUndefined();
    expect(r.seats.map((s) => s.seat)).toEqual(["openai"]);
    expect(r.earlier).toEqual(["Gemini [serious]: the sorter drops a widget"]);
    expect(countedRounds(t.rounds(), "pr-70").length).toBe(3);
    expect(t.rounds().changes["pr-70"].cuts).toMatchObject([{ id: "cut-c1", of: "cut-r3", state: "started" }]);
    await t.runner.tick();
    const call = t.calls.at(-1)!;
    expect(call.seat).toBe("openai");
    expect(call.input.brief).toMatchObject({ round_kind: "cut", body: "diff --git a/x.ts b/x.ts\n-the risky part", earlier: ["Gemini [serious]: the sorter drops a widget"] });
    const p = prompt(call.input.brief, "reviewer");
    expect(p.system).toContain("This is a cut check.");
    expect(p.system).toContain("1. Does the cut remove each serious finding listed inside <earlier>? 2. Does the cut add a serious problem? 3. Does what is left pass its tests, as the body shows?");
    expect(p.system).toContain(OWNER_TEST);
    expect(p.user).toContain("<earlier>\n1. Gemini [serious]: the sorter drops a widget\n</earlier>");
    expect(CUT_RULE).toContain(MARK);
  });
  test("refused a second time, under a new id or through a supersedes link", async () => {
    const t = cutRig();
    await t.held();
    t.runner.admitAndQueue(cutBrief()); await t.runner.tick();
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-c2" }))).toContain("has had its one cut check already");
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-c3", pr: PRN(71), supersedes: PRN(70) }))).toContain("has had its one cut check already");
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-c4", pr: undefined, change: "widget-cut", supersedes: PRN(70) }))).toContain("has had its one cut check already");
    // The same id again, or a cut check's id as an ordinary round, is refused too.
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-r3" }))).toContain("refused");
    expect(usedCuts(t.rounds(), "pr-70").length).toBe(1);
  });
  test("a first cut on a replacement pull request that supersedes the held one is allowed, once for the group", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief({ pr: PRN(71), supersedes: PRN(70) }))).toBeNull();
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-c2", pr: PRN(70) }))).toContain("has had its one cut check already");
  });
  test("the fourth ordinary round is refused exactly as before, before and after a cut check", async () => {
    const t = cutRig();
    await t.held();
    const before = t.runner.admitAndQueue(brief({ id: "cut-r4" }))!;
    expect(before).toContain("pr-70 has had 3 outside review rounds, and the owner's rule allows at most 3");
    t.runner.admitAndQueue(cutBrief()); await t.runner.tick();
    expect(t.runner.admitAndQueue(brief({ id: "cut-r5" }))).toBe(before.replace("cut-r4", "cut-r5"));
    expect(admit(t.rounds(), brief({ id: "cut-r6", pr: PRN(72), supersedes: PRN(70) }), 3)).toMatchObject({ ok: false });
  });
  test("OpenAI's seat down: Gemini takes it; never a Claude stand-in", async () => {
    const t = cutRig();
    await t.held();
    t.unavailable.openai = { kind: "auth", detail: "signed out" };
    t.runner.admitAndQueue(cutBrief());
    expect(t.get("cut-c1").seats.map((s) => s.seat)).toEqual(["gemini"]);
    await t.runner.tick();
    expect(t.calls.at(-1)!.seat).toBe("gemini");
    expect(t.calls.filter((c) => c.seat === "claude").length).toBe(0);
  });
  test("OpenAI failing during the check moves it to Gemini, once", async () => {
    const t = cutRig();
    await t.held();
    t.answers.openai = async () => { throw new SeatError("auth", "refused"); };
    t.runner.admitAndQueue(cutBrief()); await t.runner.tick();
    const r = t.get("cut-c1");
    expect(r.seats.map((s) => [s.seat, s.state])).toEqual([["openai", "failed"], ["gemini", "done"]]);
    expect(r.seats.some((s) => s.seat === "claude")).toBe(false);
    expect(cutOutcome(r)).toBe("passed");
  });
});

describe("3: the cut check's outcomes, recorded and usable on a Ship card", () => {
  const run = async (answer: () => Promise<SeatAnswer>) => {
    const t = cutRig();
    await t.held();
    t.answers.openai = answer;
    t.runner.admitAndQueue(cutBrief()); await t.runner.tick();
    return { t, r: t.get("cut-c1") };
  };
  test("pass: approve with only follow-ups; its line is published for this exact head", async () => {
    const { t, r } = await run(says("approve_with_changes", "FOLLOW-UP: a comment is stale"));
    expect(cutOutcome(r)).toBe("passed");
    expect(sayLine(r)).toBe("Reviewed: OpenAI, approve with changes (cut check).");
    expect(cutLine(r)).toBe("Cut check for pr-70 (not a round) passed, by OpenAI: its Reviewed line may go on the Ship card for this head.");
    expect(verdictsMd(r)).toContain(cutLine(r)!);
    expect(JSON.parse(resultJson(r))).toMatchObject({ change: "pr-70", round_kind: "cut", cut_of: "cut-r3", cut: { outcome: "passed", seat: "openai" }, serious_left: 0 });
    expect(t.rounds().changes["pr-70"].cuts).toMatchObject([{ id: "cut-c1", state: "passed", seat: "openai" }]);
    expect(readReviewed(t.cfg.reviewedFile!, NOW.getTime())!.filter((x) => x.id === "cut-c1")).toEqual([{ id: "cut-c1", line: "Reviewed: OpenAI, approve with changes (cut check).",
      finished_at: r.finished_at!, pr: PRN(70), head: HEAD }]);
    expect(t.relays().at(-1)).toContain("Say it as: Reviewed: OpenAI, approve with changes (cut check).");
  });
  test("fail: a SERIOUS finding, or a reject", async () => {
    const a = await run(says("approve_with_changes", "SERIOUS: the cut still drops a widget"));
    expect(cutOutcome(a.r)).toBe("failed");
    expect(sayLine(a.r)).toBeNull();
    expect(cutLine(a.r)).toContain("did not pass, by OpenAI: 1 serious finding. It was the change's one cut check, so the change stays held.");
    expect(readReviewed(a.t.cfg.reviewedFile!, NOW.getTime())!.map((x) => x.id)).not.toContain("cut-c1");
    expect(a.t.rounds().changes["pr-70"].cuts![0].state).toBe("failed");
    expect(JSON.parse(resultJson(a.r)).cut).toEqual({ outcome: "failed", seat: "openai" });
    const b = await run(says("reject"));
    expect(cutOutcome(b.r)).toBe("failed");
    expect(relayLine(b.r)).not.toContain("Say it as");
  });
  test("an unmarked finding fails it, and so does an unreadable answer", async () => {
    const a = await run(says("approve", "the cut looks fine but this note has no mark"));
    expect(a.r.seats[0].findings![0].severity).toBe("serious");
    expect(cutOutcome(a.r)).toBe("failed");
    const b = await run(async () => { throw new SeatError("bad_output", "the answer was not JSON"); });
    expect(cutOutcome(b.r)).not.toBe("passed");
    expect(sayLine(b.r)).toBeNull();
  });
  test("lost: no outside seat answers; it counts as used and the change stays held", async () => {
    const t = cutRig();
    await t.held();
    t.unavailable.gemini = { kind: "unconfigured", detail: "no key" };
    t.answers.openai = async () => { throw new SeatError("auth", "refused"); };
    t.runner.admitAndQueue(cutBrief()); await t.runner.tick();
    const r = t.get("cut-c1");
    expect(r.status).toBe("incomplete");
    expect(cutOutcome(r)).toBe("lost");
    expect(r.seats.map((s) => s.seat)).toEqual(["openai"]);
    expect(cutLine(r)).toBe("Cut check for pr-70 (not a round) was lost: no outside seat answered. It counts as the change's one cut check, and the change stays held.");
    expect(JSON.parse(resultJson(r)).cut).toEqual({ outcome: "lost", seat: null });
    expect(t.rounds().changes["pr-70"].cuts![0].state).toBe("lost");
    delete t.unavailable.gemini;
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-c2" }))).toContain("has had its one cut check already");
  });
  test("the Ship card shows a passed cut check with its own plain line", async () => {
    const line = "Reviewed: OpenAI, approve (cut check).";
    const r = linkRig({ facts: true });
    r.github.facts = { head: SHA1, commits: 1, files: 2, areas: ["Cain's link"], title: "t", bumps: [{ app: "Cain", version: "0.21.0" }], merged: false };
    r.reviews.list = [{ id: "cut-c1", line, finished_at: new Date(NOV11_8AM - 10 * MIN).toISOString(), pr: RIG_PR, head: SHA1 }];
    const id = ((await r.link.ship({ text: "Widgets sort again.", item: "P64", pr: RIG_PR, head: SHA1, review: "cut-c1" })) as any).message as string;
    const last = String(r.msg(id).content).split("\n").at(-1);
    expect(last).toBe(`${line} ${REVIEW_CUT}`);
    expect(String(r.msg(id).content)).toContain(CHECKS_PASSED);
    expect(last).not.toContain(REVIEW_READ);
  });
});

describe("the privacy check still blocks a cut check's body or earlier finding that matches a term", () => {
  test("a body with a private term is blocked, sends nothing, and leaves the cut unused", async () => {
    const t = cutRig();
    await t.held();
    const before = t.calls.length;
    t.runner.admitAndQueue(cutBrief({ body: "diff for Acme Corp" })); await t.runner.tick();
    expect(t.get("cut-c1").status).toBe("blocked: privacy");
    expect(t.calls.length).toBe(before);
    expect(t.rounds().changes["pr-70"].cuts![0].blocked).toBe(true);
    expect(usedCuts(t.rounds(), "pr-70")).toEqual([]);
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-c2" }))).toBeNull();
  });
  test("an earlier serious finding that matches a term blocks it before anything is sent", async () => {
    const t = cutRig();
    for (const id of ["cut-r1", "cut-r2", "cut-r3"]) { t.answers.gemini = says("reject", "SERIOUS: it leaks the Nightjar list"); t.runner.admitAndQueue(brief({ id })); await t.runner.tick(); }
    writeFileSync(t.cfg.termsFile, `${TERMS}Nightjar\n`);
    const before = t.calls.length;
    t.runner.admitAndQueue(cutBrief()); await t.runner.tick();
    const r = t.get("cut-c1");
    expect(r.status).toBe("blocked: privacy");
    expect(r.blocked_why!.join(" ")).toContain("in the earlier findings");
    expect(t.calls.length).toBe(before);
  });
});

describe("the Gemini seat has room to finish a fix-only round or a cut check, within the per-review limit", () => {
  // A synthetic long answer: it needs 20,000 output tokens; with less room the API stops at MAX_TOKENS.
  const NEED = 20_000;
  const long = JSON.stringify({ verdict: "approve_with_changes", findings: Array.from({ length: 15 }, (_, i) => ({ rank: i + 1, problem: `FOLLOW-UP: finding ${i + 1} ${"x".repeat(1_400)}`, fix: "y".repeat(1_400) })) });
  const fakeGemini = (seen: number[]) => geminiSeat({ key: "test-key-0000000000", fetch: (async (_url: string, init: RequestInit) => {
    const max = JSON.parse(String(init.body)).generationConfig.maxOutputTokens;
    seen.push(max);
    const done = max >= NEED;
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: done ? long : long.slice(0, 4_000) }] }, finishReason: done ? "STOP" : "MAX_TOKENS" }],
      usageMetadata: { promptTokenCount: 30_000, candidatesTokenCount: done ? NEED : max } }), { status: 200 });
  }) as any });
  test("the budget is raised only for fix-only rounds and cut checks", () => {
    expect(maxOutFor(DEFAULTS as any, "gemini", "fixes")).toBe(GEMINI_CHECK_OUT);
    expect(maxOutFor(DEFAULTS as any, "gemini", "cut")).toBe(GEMINI_CHECK_OUT);
    expect(maxOutFor(DEFAULTS as any, "gemini", "full")).toBe(DEFAULTS.maxOut.gemini);
    expect(maxOutFor(DEFAULTS as any, "claude", "fixes")).toBe(DEFAULTS.maxOut.claude);
  });
  test("a long answer runs out of room in a full round, and finishes in a fix-only round", async () => {
    const seen: number[] = [];
    const dir = mkdtempSync(join(tmpdir(), "gem-"));
    const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
      termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "rq"), relayFile: join(dir, "relay"), roundsFile: join(dir, "rounds.json"), settingsFile: join(dir, "s.json") };
    writeFileSync(cfg.termsFile, TERMS);
    const runner = new Runner(cfg, { seats: { gemini: fakeGemini(seen) }, now: () => NOW, rand: () => 0.5, log: () => {} });
    runner.admitAndQueue(brief());
    await runner.tick();
    const full = loadReview(cfg.queueDir, "cut-r1")!.seats[0];
    expect(full.error?.detail).toBe("the answer ran out of room before it finished");
    runner.admitAndQueue(brief({ id: "cut-r2" }));
    await runner.tick();
    const fix = loadReview(cfg.queueDir, "cut-r2")!;
    expect(fix.seats[0].state).toBe("done");
    expect(fix.seats[0].findings!.length).toBe(15);
    expect(seen.at(-1)).toBe(GEMINI_CHECK_OUT);
    expect(fix.cost_usd).toBeLessThan(cfg.reviewLimit);
  });
  test("the raised budget's estimate stays under the per-review limit, on the big model with a full body", () => {
    const dir = mkdtempSync(join(tmpdir(), "gem-"));
    const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "h.json"),
      termsFile: join(dir, "t"), recordQueue: join(dir, "rq"), relayFile: join(dir, "r") };
    const runner = new Runner(cfg, { seats: {}, now: () => NOW, log: () => {} });
    const out = outbound(brief({ consequential: true, body: "x".repeat(60_000) }), { earlier: [], kind: "fixes" });
    expect(runner.capCheck("gemini", out, 0, false, maxOutFor(cfg, "gemini", "fixes"))).toBeNull();
  });
});

describe("2: a pull request's diff as a ready body part (review.sh diff)", () => {
  const file = (path: string, n: number) => `diff --git a/${path} b/${path}\nindex 1..2 100644\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n${"+line\n".repeat(n)}`;
  test("lock, vendored and generated files are left out and named; the rest is shown whole", () => {
    const d = [file("cain/rootfs/opt/cain/a.ts", 3), file("bun.lock", 50), file("x/vendor/lib.js", 5), file("cain/tests/a.test.ts", 2)].join("");
    const body = diffBody(d, 50_000, "git diff b...h");
    expect(body.split("\n")[0]).toBe("The diff (git diff b...h): 4 files.");
    expect(body).toContain("Left out as lock, vendored or generated files: bun.lock, x/vendor/lib.js.");
    expect(body).toContain("diff --git a/cain/rootfs/opt/cain/a.ts");
    expect(body).toContain("diff --git a/cain/tests/a.test.ts");
    expect(body).not.toContain("diff --git a/bun.lock");
    expect(body).not.toContain("Left out for room");
  });
  test("past the room, tests go before docs before code, and what was cut is named", () => {
    const d = [file("cain/tests/big.test.ts", 2_000), file("cain/DOCS.md", 1_500), file("cain/rootfs/opt/cain/review/core.ts", 1_000)].join("");
    const body = diffBody(d, 12_000);
    expect(body.length).toBeLessThanOrEqual(12_000);
    expect(body).toContain("diff --git a/cain/rootfs/opt/cain/review/core.ts");
    expect(body).toContain("Left out for room, not shown here: cain/tests/big.test.ts, cain/DOCS.md.");
  });
  test("an ordinary change's diff fits the body limit with room for its scope statement", () => {
    const d = Array.from({ length: 8 }, (_, i) => file(`cain/rootfs/opt/cain/f${i}.ts`, 80)).join("");
    const body = diffBody(d);
    expect(body).not.toContain("Left out for room");
    expect(parseBrief(JSON.stringify(brief({ body: `Scope: sort widgets. Not in scope: the sorter's UI.\n\n${body}` }))).brief).toBeTruthy();
  });
});

describe("3: a cut check fails closed without the last round's serious findings", () => {
  test("its last round's record gone from the queue: refused, and the cut stays unused", async () => {
    const t = cutRig();
    await t.held();
    const { rmSync } = await import("node:fs");
    rmSync(join(t.cfg.queueDir, "cut-r3.json"));
    expect(t.runner.admitAndQueue(cutBrief())).toContain("nothing to check a cut against");
    expect(usedCuts(t.rounds(), "pr-70")).toEqual([]);
  });
});

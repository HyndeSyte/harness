// Cain 0.21.0: the review service follows the owner's review rule. Every round's seats get his severity test as he
// set it on Nov 28; a held change may have one cut check (rounds.ts admitCut, runner.ts), on one outside seat that
// isn't Claude, never counted as a round; and the Gemini seat has room to finish a fix-only round or a cut check.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CUT_RULE, CUT_STATEMENT_ROOM, DIFF_ROOM, FIX_RULE, SEVERITY_TEST, SeatError, cutLine, cutUnused, diffBody, cutOutcome, markBlocked, outbound, parseBrief, privacyCheck, prompt, relayLine, resultJson, sayLine, seatRun,
  seatStatusLine, validateAnswer, verdictsMd, type Brief, type Review, type SeatName,
} from "../rootfs/opt/cain/review/core.ts";
import { CUT_EARLIER_ROOM, CUT_ROOM, DEFAULTS, GEMINI_CHECK_OUT, Runner, cutRebuild, loadReview, maxOutFor, readDiff, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { admit, admitCut, countedRounds, readRounds, usedCuts } from "../rootfs/opt/cain/review/rounds.ts";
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
// A pull request's repository, as the runner fetches it (round 2): main at the held code's base, and the pull request's
// head (refs/pull/<n>/head) at the cut. The runner fetches both into its own copy and builds the cut's diff itself.
function gitRepo(cutFiles: Record<string, string> = { "x.ts": "sort widgets\n" }) {
  const dir = mkdtempSync(join(tmpdir(), "cut-git-"));
  const git = (...a: string[]) => {
    const g = spawnSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
    if (g.status !== 0) throw new Error(g.stderr);
    return g.stdout.trim();
  };
  git("init", "-q", "-b", "work");
  writeFileSync(join(dir, "x.ts"), "sort widgets\nthe risky part\n");
  git("add", "."); git("commit", "-q", "-m", "held");
  const base = git("rev-parse", "HEAD");
  for (const [f, text] of Object.entries(cutFiles)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), text); }
  git("add", "."); git("commit", "-q", "-m", "cut");
  const head = git("rev-parse", "HEAD");
  git("update-ref", "refs/heads/main", base);
  for (const n of [70, 71]) git("update-ref", `refs/pull/${n}/head`, head);
  return { dir, base, head, git };
}
const REPO = gitRepo();
const CUT_HEAD = REPO.head;
const CUT_DIFF = (() => { const d = readDiff(REPO.dir, REPO.base, REPO.head); if (!d.ok) throw new Error(d.why); return diffBody(d.diff, DIFF_ROOM, true); })();
const CUT_STATEMENT = "Scope: the sorter, cut down. Not in scope: its UI.";
// What the seat gets: the brief's statement, then the runner's own diff.
const CUT_BODY = `${CUT_STATEMENT}\n\n${CUT_DIFF}`;
const brief = (over: Partial<Brief> = {}): Brief => ({
  id: "cut-r1", topic: "Widget sorter", question: "Is this change sound?", body: "diff --git a/x.ts b/x.ts\n+sort widgets",
  needs_facts: false, consequential: false, seats: ["gemini"], pr: PRN(70), head: HEAD, label: "core", ...over,
});
const cutBrief = (over: Partial<Brief> = {}): Brief => {
  const b = brief({ id: "cut-c1", round_kind: "cut", body: CUT_STATEMENT, head: CUT_HEAD, ...over });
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
    reviewedFile: join(dir, "reviewed.json"), roundsFile: join(dir, "rounds.json"), roundCap: o.cap ?? 3, settingsFile: join(dir, "settings.json"),
    caps: { ...DEFAULTS.caps }, checkout: join(dir, "review-repo.git"), cutRemote: REPO.dir };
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
  test("a full round tells a reviewer and its stand-in to mark every finding by it; a facts check isn't told (round 1, 8)", () => {
    for (const role of ["reviewer", "stand-in"] as const) {
      const p = prompt(out(), role);
      expect(p.system).toContain(MARK);
      expect(p.system).toContain(OWNER_TEST);
      expect(p.system).not.toContain("fix-only");
    }
    for (const role of ["facts", "facts-stand-in"] as const) {
      const p = prompt(out({ needs_facts: true }), role);
      expect(p.system).not.toContain(MARK);
      expect(p.system).not.toContain("SERIOUS:");
    }
  });
  test("his Nov 28 test word for word, whole and on a line of its own, in full, fix-only and cut prompts (round 1, 4)", () => {
    const kinds = [outbound(brief()), outbound(brief(), { earlier: ["Gemini [serious]: x"] }), outbound(brief(), { earlier: ["Gemini [serious]: x"], kind: "cut" })];
    for (const o of kinds) for (const role of ["reviewer", "stand-in"] as const) {
      const lines = prompt(o, role).system.split("\n");
      expect(lines.filter((l) => l === OWNER_TEST).length).toBe(1);
      expect(lines.filter((l) => l.includes("SERIOUS: this change itself causes it")).length).toBe(1);
    }
    expect(SEVERITY_TEST.length).toBe(OWNER_TEST.length);
  });
  test("a full round's marked finding is read off its problem, and an unmarked one stays unmarked (round 1, 8)", async () => {
    const t = cutRig();
    t.answers.gemini = async () => ({ verdict: "approve_with_changes", findings: [{ rank: 1, problem: "SERIOUS: it drops a widget", fix: "f" }, finding("no mark")], model: "m", cost_usd: 0.01 });
    t.runner.admitAndQueue(brief()); await t.runner.tick();
    expect(t.get("cut-r1").seats[0].findings!.map((f) => [f.severity, f.problem])).toEqual([["serious", "it drops a widget"], [undefined, "no mark"]]);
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
    expect(call.input.brief).toMatchObject({ round_kind: "cut", body: CUT_BODY, earlier: ["Gemini [serious]: the sorter drops a widget"] });
    expect(t.rounds().changes["pr-70"].cuts![0].head).toBe(CUT_HEAD);
    const p = prompt(call.input.brief, "reviewer");
    expect(p.system).toContain("This is a cut check.");
    expect(p.system).toContain("1. Does the cut remove each serious finding listed inside <earlier>? 2. Does the cut add a serious problem? 3. Does the body show tests covering what is left?");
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
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-c4", pr: undefined, change: "widget-cut", supersedes: PRN(70) }))).toContain("refused");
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
  test("OpenAI failing after it was sent the prompt: no second seat, the cut is lost and used (round 1, 2)", async () => {
    const t = cutRig();
    await t.held();
    t.answers.openai = async () => { throw new SeatError("auth", "refused"); };
    t.runner.admitAndQueue(cutBrief()); await t.runner.tick();
    const r = t.get("cut-c1");
    expect(r.seats.map((s) => [s.seat, s.state])).toEqual([["openai", "failed"]]);
    expect(t.calls.filter((c) => c.input.brief.round_kind === "cut").map((c) => c.seat)).toEqual(["openai"]);
    expect(cutOutcome(r)).toBe("lost");
    expect(usedCuts(t.rounds(), "pr-70").length).toBe(1);
  });
  test("OpenAI fails before it was sent anything, Gemini is added, OpenAI later answers: it is never sent, one seat decides (round 1, 2)", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief())).toBeNull();
    expect(t.get("cut-c1").seats.map((s) => s.seat)).toEqual(["openai"]);
    t.unavailable.openai = { kind: "transient", detail: "down for a moment" };
    t.answers.gemini = says("approve", "FOLLOW-UP: a comment is stale");
    await t.runner.tick();
    delete t.unavailable.openai;
    t.answers.openai = says("reject", "SERIOUS: it would say otherwise");
    await t.runner.tick(); await t.runner.tick();
    const r = t.get("cut-c1");
    expect(r.seats.map((s) => [s.seat, s.state])).toEqual([["openai", "substituted"], ["gemini", "done"]]);
    expect(t.calls.filter((c) => c.input.brief.round_kind === "cut").map((c) => c.seat)).toEqual(["gemini"]);
    expect(cutOutcome(r)).toBe("passed");
  });
  test("any outside seat that answered with a reject or a SERIOUS mark fails it, whichever answered first (round 1, 2)", () => {
    const done = (seat: SeatName, verdict: any, ...sev: ("serious" | "follow-up")[]) =>
      ({ ...seatRun(seat, "reviewer"), state: "done" as const, verdict, findings: sev.map((severity, i) => ({ rank: i + 1, problem: "p", fix: "f", severity })) });
    const of = (...seats: any[]) => ({ round_kind: "cut", status: "done", seats } as Pick<Review, "seats" | "round_kind" | "status">);
    expect(cutOutcome(of(done("gemini", "approve", "follow-up")))).toBe("passed");
    expect(cutOutcome(of(done("openai", "reject"), done("gemini", "approve")))).toBe("failed");
    expect(cutOutcome(of(done("openai", "approve"), done("gemini", "approve_with_changes", "serious")))).toBe("failed");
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
      finished_at: r.finished_at!, pr: PRN(70), head: CUT_HEAD }]);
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
  test("a cut check's line goes on the card only for the exact head it checked, never a later one (round 1, 1)", async () => {
    const line = "Reviewed: OpenAI, approve (cut check).";
    const SHA2 = "2".repeat(40);
    const r = linkRig({ facts: true, onlyMain: true });
    r.github.facts = { head: SHA1, commits: 1, files: 2, areas: ["Cain's link"], title: "t", bumps: [{ app: "Cain", version: "0.21.0" }], merged: false };
    r.reviews.list = [{ id: "cut-c1", line, finished_at: new Date(NOV11_8AM - 10 * MIN).toISOString(), pr: RIG_PR, head: SHA2 }];
    const id = ((await r.link.ship({ text: "Widgets sort again.", item: "P64", pr: RIG_PR, head: SHA1, review: "cut-c1" })) as any).message as string;
    const text = String(r.msg(id).content);
    expect(text).not.toContain(line);
    expect(text).not.toContain(REVIEW_CUT);
  });
});

describe("round 2, 1: the runner alone builds the cut's diff from the pull request", () => {
  test("it names a head, and the held last round's head is refused", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief({ head: undefined }))).toContain("name its pr and the full head sha of the cut");
    expect(t.runner.admitAndQueue(cutBrief({ head: HEAD }))).toContain("the one pr-70's last round held");
    expect(usedCuts(t.rounds(), "pr-70")).toEqual([]);
    expect(admitCut(t.rounds(), cutBrief({ head: HEAD }), 3, null, () => null)).toMatchObject({ ok: false });
  });
  test("the caller's base is ignored: a base on the held head still gets the runner's merge-base and its own diff", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief({ base: CUT_HEAD }))).toBeNull();
    const r = t.get("cut-c1");
    expect(r.brief!.base).toBe(REPO.base);
    expect(r.brief!.body).toBe(CUT_BODY);
    expect(r.brief!.body).toContain(`room ${CUT_ROOM}`);
    await t.runner.tick();
    expect(t.calls.at(-1)!.input.brief.body).toBe(CUT_BODY);
  });
  test("a body with diff lines in it, or longer than a short statement, is refused, unrecorded", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief({ body: CUT_BODY }))).toContain("with no diff lines in it");
    expect(t.runner.admitAndQueue(cutBrief({ body: "Scope: x.\n\ndiff --git a/x.ts b/x.ts\n-the risky part" }))).toContain("with no diff lines in it");
    expect(t.runner.admitAndQueue(cutBrief({ body: "Scope: x.\n@@ -1 +1 @@\n-the risky part" }))).toContain("with no diff lines in it");
    expect(t.runner.admitAndQueue(cutBrief({ body: "s".repeat(CUT_STATEMENT_ROOM + 1) }))).toContain(`at most ${CUT_STATEMENT_ROOM} characters`);
    expect(t.rounds().changes["pr-70"].cuts ?? []).toEqual([]);
  });
  test("a head that isn't the pull request's current head is refused, unrecorded", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief({ head: REPO.base }))).toContain("isn't the pull request's current head");
    expect(t.runner.admitAndQueue(cutBrief({ head: "e".repeat(40) }))).toContain("isn't the pull request's current head");
    expect(t.rounds().changes["pr-70"].cuts ?? []).toEqual([]);
  });
  test("a shipped file left out for room refuses the cut; a test file left out doesn't", async () => {
    const big = Array.from({ length: 2_000 }, (_, i) => `line ${i} of the big part`).join("\n") + "\n";
    const shipped = gitRepo({ "x.ts": "sort widgets\n", "cain/rootfs/opt/cain/big.ts": big, "cain/rootfs/opt/cain/small.ts": "small\n" });
    const t = cutRig();
    await t.held();
    t.cfg.cutRemote = shipped.dir;
    const why = t.runner.admitAndQueue(cutBrief({ head: shipped.head }))!;
    expect(why).toContain("shipped files would be left out for room (cain/rootfs/opt/cain/big.ts)");
    expect(t.rounds().changes["pr-70"].cuts ?? []).toEqual([]);
    const tests = gitRepo({ "x.ts": "sort widgets\n", "cain/tests/big.test.ts": big });
    const u = cutRig();
    await u.held();
    u.cfg.cutRemote = tests.dir;
    expect(u.runner.admitAndQueue(cutBrief({ head: tests.head }))).toBeNull();
    expect(u.get("cut-c1").brief!.body).toContain("Left out for room, not shown here: cain/tests/big.test.ts.");
    expect(u.get("cut-c1").brief!.body).toContain("-the risky part");
  });
  test("no git copy, or a fetch that fails: refused with a plain reason, and the cut stays unused", async () => {
    const t = cutRig();
    await t.held();
    t.cfg.cutRemote = mkdtempSync(join(tmpdir(), "empty-"));
    expect(t.runner.admitAndQueue(cutBrief())).toContain("couldn't fetch the pull request and main");
    t.cfg.checkout = undefined;
    expect(t.runner.admitAndQueue(cutBrief())).toContain("has no git copy");
    expect(usedCuts(t.rounds(), "pr-70")).toEqual([]);
    t.cfg.checkout = join(t.dir, "again.git"); t.cfg.cutRemote = REPO.dir;
    expect(t.runner.admitAndQueue(cutBrief())).toBeNull();
  });
});

// Round 2, 2: the copy may be another user's. git refuses such a copy unless safe.directory names it; the runner does.
const asRoot = process.getuid?.() === 0;
const sudo = !asRoot && spawnSync("sudo", ["-n", "true"]).status === 0;
describe("round 2, 2: a copy another user owns", () => {
  test.skipIf(!asRoot && !sudo)("is read and fetched into, with safe.directory", () => {
    const dir = join(mkdtempSync(join(tmpdir(), "other-uid-")), "copy.git");
    expect(spawnSync("git", ["init", "--bare", "-q", dir]).status).toBe(0);
    const run = (...a: string[]) => { const g = asRoot ? spawnSync(a[0], a.slice(1)) : spawnSync("sudo", ["-n", ...a]); expect(g.status).toBe(0); };
    run("chmod", "-R", "a+rwX", dir);
    run("chown", "-R", "4242:4242", dir);
    // Plain git refuses it, with no global or system config that could mark every folder safe (GitHub's runners do).
    const home = mkdtempSync(join(tmpdir(), "home-"));
    const plain = spawnSync("git", ["-C", dir, "rev-parse", "--git-dir"], { encoding: "utf8",
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, GIT_CONFIG_NOSYSTEM: "1" } });
    expect(plain.status).not.toBe(0);
    expect(plain.stderr).toContain("dubious ownership");
    const was = process.env.HOME;
    process.env.HOME = home;
    let got: ReturnType<typeof cutRebuild>;
    try { got = cutRebuild(dir, PRN(70), CUT_HEAD, REPO.dir); } finally { process.env.HOME = was; }
    expect(got).toMatchObject({ ok: true, base: REPO.base, head: CUT_HEAD, part: CUT_DIFF });
    expect(readDiff(dir, REPO.base, CUT_HEAD)).toMatchObject({ ok: true });
  });
});

describe("round 2, 4: a cut's substituted seat is terminal everywhere, and a try counts before it leaves", () => {
  // OpenAI down before it was sent anything; Gemini takes the seat, and Gemini's first try fails, so the cut stays open.
  const substituted = async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief())).toBeNull();
    t.unavailable.openai = { kind: "transient", detail: "down for a moment" };
    t.answers.gemini = async () => { throw new SeatError("transient", "busy"); };
    await t.runner.tick();
    delete t.unavailable.openai;
    t.answers.openai = says("reject", "SERIOUS: should never be asked");
    const r = t.get("cut-c1");
    expect(r.seats.map((s) => [s.seat, s.state])).toEqual([["openai", "substituted"], ["gemini", "queued"]]);
    return { t, r };
  };
  const openaiCalls = (t: ReturnType<typeof cutRig>) => t.calls.filter((c) => c.seat === "openai" && c.input.brief.round_kind === "cut").length;
  test("dispatch: never sent, even marked due and consequential", async () => {
    const { t, r } = await substituted();
    Object.assign(r, { consequential: true, wait_until: "2099-01-01T00:00:00.000Z" });
    r.seats[0].next_at = "2000-01-01T00:00:00.000Z";
    saveReview(t.cfg.queueDir, r);
    await t.runner.tick();
    await t.runner.runSeat(t.get("cut-c1"), t.get("cut-c1").seats[0]);
    expect(openaiCalls(t)).toBe(0);
  });
  test("retry: a failure never puts it back in line", async () => {
    const { t, r } = await substituted();
    (t.runner as any).fail(r, r.seats[0], "transient", "x", false, 1);
    expect(r.seats[0].state).toBe("substituted");
    expect(r.seats[0].next_at).toBeUndefined();
  });
  test("completion: the cut settles on Gemini alone, and a privacy block leaves it substituted", async () => {
    const { t } = await substituted();
    t.answers.gemini = says("approve", "FOLLOW-UP: a comment is stale");
    const r0 = t.get("cut-c1"); r0.seats[1].next_at = "2000-01-01T00:00:00.000Z"; saveReview(t.cfg.queueDir, r0);
    await t.runner.tick();
    const r = t.get("cut-c1");
    expect(r.status).toBe("done");
    expect(r.seats.map((s) => [s.seat, s.state])).toEqual([["openai", "substituted"], ["gemini", "done"]]);
    expect(cutOutcome(r)).toBe("passed");
    expect(openaiCalls(t)).toBe(0);
    const b = { ...r, status: "running" as const, seats: r.seats.map((s) => ({ ...s, state: s.seat === "gemini" ? "queued" as const : s.state, next_at: "2000-01-01T00:00:00.000Z" })) };
    markBlocked(b as any, ["x"], NOW.toISOString());
    expect(b.seats.map((s) => [s.state, s.next_at])).toEqual([["substituted", undefined], ["blocked", undefined]]);
  });
  test("unused cut: substituted, then lost to a cap before Gemini was sent it, doesn't count", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief())).toBeNull();
    t.unavailable.openai = { kind: "unconfigured", detail: "not set up" };
    t.cfg.caps.gemini = 0;
    await t.runner.tick();
    const r = t.get("cut-c1");
    expect(r.seats.map((s) => [s.seat, s.state, s.attempts])).toEqual([["openai", "substituted", 0], ["gemini", "blocked", 0]]);
    expect(cutOutcome(r)).toBe("lost");
    expect(cutUnused(r)).toBe(true);
    expect(usedCuts(t.rounds(), "pr-70")).toEqual([]);
  });
  test("status: says it was never sent, with no next try", async () => {
    const { r } = await substituted();
    r.seats[0].next_at = "2000-01-01T00:00:00.000Z";
    const line = seatStatusLine(r, r.seats[0]);
    expect(line).toBe("  openai: substituted, down (transient) before it was sent anything; Gemini took the seat, and this one is never sent");
    expect(line).not.toContain("next try");
  });
  test("a try is counted and on disk before the request leaves", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief())).toBeNull();
    let seen: any = null;
    t.answers.openai = async () => { const s = t.get("cut-c1").seats[0]; seen = { state: s.state, attempts: s.attempts }; throw new SeatError("transient", "cut off"); };
    await t.runner.tick();
    expect(seen).toEqual({ state: "running", attempts: 1 });
    // Sent once, so OpenAI's seat is never handed to Gemini.
    expect(t.get("cut-c1").seats.map((s) => s.seat)).toEqual(["openai"]);
  });
});

describe("round 1, 3 and round 2, 5: every serious finding goes whole, or this change can't have a cut check", () => {
  test("a long serious finding is sent whole, not cut short", async () => {
    const t = cutRig();
    const long = `SERIOUS: the sorter drops a widget ${"w".repeat(1_500)} end`;
    for (const id of ["cut-r1", "cut-r2", "cut-r3"]) { t.answers.gemini = says("reject", long); t.runner.admitAndQueue(brief({ id })); await t.runner.tick(); }
    expect(t.runner.admitAndQueue(cutBrief())).toBeNull();
    expect(t.get("cut-c1").earlier).toEqual([`Gemini [serious]: ${long.slice("SERIOUS: ".length)}`]);
  });
  test("more than fits: refused, nothing kept, the cut unused", async () => {
    const t = cutRig();
    const many = Array.from({ length: 40 }, (_, i) => `SERIOUS: finding ${i} ${"v".repeat(1_000)}`);
    for (const id of ["cut-r1", "cut-r2", "cut-r3"]) { t.answers.gemini = says("reject", ...many); t.runner.admitAndQueue(brief({ id })); await t.runner.tick(); }
    expect(t.runner.admitAndQueue(cutBrief())).toContain(`of ${CUT_EARLIER_ROOM} characters), so this change can't have a cut check: it ships only through a passing round.`);
    expect(usedCuts(t.rounds(), "pr-70")).toEqual([]);
    expect(loadReview(t.cfg.queueDir, "cut-c1")).toBeNull();
  });
});

describe("round 1, 5: a cut check no outside seat can take", () => {
  test("both down or capped at intake: refused and not recorded", async () => {
    const t = cutRig();
    await t.held();
    t.unavailable.openai = { kind: "auth", detail: "signed out" };
    t.cfg.caps.gemini = 0;
    expect(t.runner.admitAndQueue(cutBrief())).toContain("neither OpenAI's nor Gemini's seat can take a cut check now");
    expect(t.rounds().changes["pr-70"].cuts ?? []).toEqual([]);
    expect(loadReview(t.cfg.queueDir, "cut-c1")).toBeNull();
    t.cfg.caps.gemini = DEFAULTS.caps.gemini;
    expect(t.runner.admitAndQueue(cutBrief())).toBeNull();
    expect(t.get("cut-c1").seats.map((s) => s.seat)).toEqual(["gemini"]);
  });
  test("lost only to caps before any seat was sent it: unused, so the change may still have its cut check", async () => {
    const t = cutRig();
    await t.held();
    expect(t.runner.admitAndQueue(cutBrief())).toBeNull();
    t.cfg.caps.openaiRuns = 0; t.cfg.caps.gemini = 0;
    await t.runner.tick();
    const r = t.get("cut-c1");
    expect(cutOutcome(r)).toBe("lost");
    expect(cutUnused(r)).toBe(true);
    expect(cutLine(r)).toContain("It doesn't count");
    expect(t.rounds().changes["pr-70"].cuts![0]).toMatchObject({ state: "lost", unused: true });
    expect(usedCuts(t.rounds(), "pr-70")).toEqual([]);
    t.cfg.caps.openaiRuns = DEFAULTS.caps.openaiRuns; t.cfg.caps.gemini = DEFAULTS.caps.gemini;
    expect(t.runner.admitAndQueue(cutBrief({ id: "cut-c2" }))).toBeNull();
  });
});

describe("round 1, 6: missing tests are a follow-up in a cut check, never a reject", () => {
  test("question 3 judges only whether the body shows tests covering what is left", () => {
    const sys = CUT_RULE.join("\n");
    expect(sys).toContain("3. Does the body show tests covering what is left?");
    expect(sys).toContain("Tests the body does not show, or that are missing for what is left, are a FOLLOW-UP finding, never a reason to reject.");
    expect(sys).toContain("Verdict: approve or approve_with_changes only when the cut removes every serious finding and adds no serious problem; otherwise reject.");
    expect(sys).not.toContain("passes its tests");
    expect(sys).not.toContain("failing or missing");
  });
});

describe("the privacy check still blocks a cut check's body or earlier finding that matches a term", () => {
  test("a body with a private term is blocked, sends nothing, and leaves the cut unused", async () => {
    const t = cutRig();
    await t.held();
    const before = t.calls.length;
    expect(t.runner.admitAndQueue(cutBrief({ body: "Scope: the Acme Corp sorter." }))).toBeNull(); await t.runner.tick();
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
    const body = diffBody(d, 50_000, true);
    expect(body.split("\n")[0]).toBe("The diff (git diff base...head, room 50000): 4 files.");
    expect(diffBody(d).split("\n")[0]).toBe("The diff (git diff): 4 files.");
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
  test("the shipped CLAUDE.md is kept before docs; build/ and dist/ are left out only at the root (round 1, 7)", () => {
    const d = [file("cain/DOCS.md", 300), file("cain/rootfs/opt/cain/CLAUDE.md", 300), file("build/out.js", 5), file("cain/src/build/step.ts", 5), file("dist/a.js", 5)].join("");
    const body = diffBody(d, 4_000);
    expect(body).toContain("Left out as lock, vendored or generated files: build/out.js, dist/a.js.");
    expect(body).toContain("diff --git a/cain/rootfs/opt/cain/CLAUDE.md");
    expect(body).toContain("diff --git a/cain/src/build/step.ts");
    expect(body).toContain("Left out for room, not shown here: cain/DOCS.md.");
  });
  test("its length counts the final newline, and an explicit error when no file fits with the notice (round 1, 7)", () => {
    const d = file("cain/rootfs/opt/cain/a.ts", 3);
    const exact = diffBody(d, 100_000);
    expect(exact.endsWith("\n")).toBe(true);
    expect(diffBody(d, exact.length)).toBe(exact);
    expect(() => diffBody(d, exact.length - 1)).toThrow("no file of the diff fits in");
    expect(() => diffBody(file("bun.lock", 3))).toThrow("no file to review");
  });
  test("at least one kept code hunk: a part of only renames, mode changes or binary files is refused (round 2, 6)", () => {
    const rename = "diff --git a/cain/a.ts b/cain/b.ts\nsimilarity index 100%\nrename from cain/a.ts\nrename to cain/b.ts\n";
    const mode = "diff --git a/cain/c.sh b/cain/c.sh\nold mode 100644\nnew mode 100755\n";
    const bin = "diff --git a/cain/i.png b/cain/i.png\nBinary files a/cain/i.png and b/cain/i.png differ\n";
    expect(() => diffBody(rename + mode + bin)).toThrow("keeps no code hunk");
    expect(diffBody(rename + file("cain/rootfs/opt/cain/a.ts", 2))).toContain("+line");
    // The only hunk cut for room: nothing with code is left, so it's refused rather than sent as file entries.
    expect(() => diffBody(mode + file("cain/tests/a.test.ts", 400), 400)).toThrow("keeps no code hunk");
  });
  test("git's index lines are stripped, so the privacy check passes the brief (round 1, 9)", () => {
    const d = "diff --git a/cain/a.ts b/cain/a.ts\nindex 3f1c2d9a7e..8b0e4f2c61 100644\n--- a/cain/a.ts\n+++ b/cain/a.ts\n@@ -1 +1 @@\n-old\n+new\n"
      + "diff --git a/cain/b.sh b/cain/b.sh\nold mode 100644\nnew mode 100755\nindex 1234567..7654321\n";
    const body = diffBody(d);
    expect(body).not.toMatch(/^index /m);
    expect(body).toContain("+new");
    expect(body).toContain("new mode 100755");
    expect(privacyCheck(brief({ body }), TERMS)).toEqual({ ok: true });
    expect(privacyCheck(brief({ body: d }), TERMS).ok).toBe(false);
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
    expect(t.runner.admitAndQueue(cutBrief())).toMatch(/can't be read/);
    expect(usedCuts(t.rounds(), "pr-70")).toEqual([]);
  });
});

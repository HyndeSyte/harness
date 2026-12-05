// The cut check (Cain 0.26.0; review/cut.ts, the runner, review.sh cut-check and the link's Ship card). After a
// change's third and last review round left a serious finding, one outside check of the cut, on the cut diff only,
// made by the runner itself from the head the record says the last round reviewed. Pass: a Ship card for exactly the
// cut head, with the last round's line and the cut check's. Fail: held, no second check. Real git, in a temp dir.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { newReview, prompt, seatRun, type Review, type SeatName } from "../rootfs/opt/cain/review/core.ts";
import { DIFFISH, checkCutBrief, fetchCutDiff } from "../rootfs/opt/cain/review/cut.ts";
import { DEFAULTS, Runner, loadReview, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { readRounds } from "../rootfs/opt/cain/review/rounds.ts";
import type { SeatAnswer, SeatFn, SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import { parseReviewed, readReviewed } from "../rootfs/opt/cain/reviewed.ts";
import { CUT_NAMED, REVIEW_READ } from "../rootfs/opt/cain/link/core";
import { rig as linkRig, NOV11_8AM, MIN } from "./link-rig";

const PR = "https://github.com/HyndeSyte/harness/pull/170";
const TERMS = "# terms\nAcme Corp\n";
const LAST_LINE = "Reviewed: OpenAI, reject; Gemini, approve with changes.";
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_TERMINAL_PROMPT: "0" };
const git = (dir: string, args: string[]) => {
  const r = spawnSync("git", ["-C", dir, ...args], { env: ENV, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return String(r.stdout).trim();
};

// A repository: B (main), R (the reviewed head: adds a risky sender and a safe reader), C (the cut: the sender removed).
function repo() {
  const dir = mkdtempSync(join(tmpdir(), "cut-src-"));
  git(dir, ["init", "--quiet", "-b", "main"]);
  const put = (f: string, s: string) => writeFileSync(join(dir, f), s);
  const commit = (m: string) => { git(dir, ["add", "-A"]); git(dir, ["commit", "--quiet", "-m", m]); return git(dir, ["rev-parse", "HEAD"]); };
  put("app.ts", "export const base = 1;\n");
  const B = commit("B");
  put("app.ts", "export const base = 1;\nexport function sendTwice() { return 2; }\nexport function read() { return base; }\n");
  const R = commit("R");
  put("app.ts", "export const base = 1;\nexport function read() { return base; }\n");
  const C = commit("C");
  // A commit on another branch, to show only the record's reviewed head is diffed from.
  git(dir, ["checkout", "--quiet", "-b", "other", B]);
  put("other.ts", "export const other = 9;\n");
  const O = commit("O");
  git(dir, ["checkout", "--quiet", "main"]);
  return { dir, B, R, C, O };
}

type Over = { rounds?: number; serious?: number; lost?: boolean; head?: string | null; pr?: string };
// The runner with a change at its cap: three rounds, the last of R, leaving a serious finding (unless over says).
function setup(seats: Partial<Record<SeatName, SeatFn>>, over: Over = {}) {
  const g = repo();
  const dir = mkdtempSync(join(tmpdir(), "cut-run-"));
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"),
    reviewedFile: join(dir, "trust", "reviewed.json"), roundsFile: join(dir, "rounds.json"), cutDir: join(dir, "cut"),
    cutRemote: () => g.dir };
  writeFileSync(cfg.termsFile, TERMS);
  const clock = new Date("2026-12-04T15:00:00Z");
  const unavailable: Partial<Record<SeatName, any>> = {};
  const runner = new Runner(cfg, { seats, now: () => clock, rand: () => 0.5, log: () => {}, unavailable: (s) => unavailable[s] ?? null });
  const n = over.rounds ?? 3;
  const ids = Array.from({ length: n }, (_, i) => `2026-12-0${i + 1}-pr170-r${i + 1}`);
  const head = over.head === undefined ? g.R : over.head;
  // Each round's review in the queue: the last of R, answered, with a serious finding.
  ids.forEach((id, i) => {
    const r: Review = newReview({ id, topic: "Calendar fix", question: "Sound?", body: "a diff", needs_facts: false, consequential: false,
      pr: over.pr ?? PR, ...(head ? { head } : {}) }, new Date(clock.getTime() - (n - i) * 3_600_000));
    Object.assign(r, { status: "done", change: "pr-170", round: i + 1, cap: 3, round_kind: i ? "fixes" : "full", finished_at: r.created_at, rounded: true, relayed: true, recorded: true });
    r.seats = [{ ...seatRun("openai", "reviewer"), state: "done", verdict: "reject", findings: [{ rank: 1, problem: "it sends the change twice", fix: "send it once", severity: "serious" }] },
      { ...seatRun("gemini", "reviewer"), state: "done", verdict: "approve_with_changes", findings: [{ rank: 1, problem: "a name could be clearer", fix: "rename", severity: "follow-up" }] }];
    saveReview(cfg.queueDir, r);
  });
  const rounds = { format: 1, changes: { "pr-170": { pr: over.pr ?? PR, topic: "Calendar fix",
    rounds: ids.map((id, i) => ({ id, at: new Date(clock.getTime() - (n - i) * 3_600_000).toISOString(), kind: i ? "fixes" : "full", state: "answered", done: true,
      ...(i === n - 1 && i ? { serious: over.serious ?? 1 } : {}) })),
    ...(n >= 3 ? { decision: { id: `pr-170#${n}`, key: "pr-170", round: n, serious: over.serious ?? 1, topic: "Calendar fix", finding: "it sends the change twice",
      item: null, pr: over.pr ?? PR, state: "owed", at: clock.toISOString(), ...(over.lost ? { lost: true } : {}) } } : {}) } } };
  if ((over.serious ?? 1) === 0) delete (rounds.changes["pr-170"] as any).decision;
  writeFileSync(cfg.roundsFile!, JSON.stringify(rounds));
  const brief = (b: Record<string, unknown> = {}) => ({ id: "2026-12-05-pr170-cut", pr: PR, reviewed_head: g.R, cut_head: g.C,
    cut: "Took out the second send, which the last round found could send a change twice.", label: "necessary-fix", ...b }) as any;
  return {
    g, cfg, runner, brief, unavailable,
    get: (id: string) => loadReview(cfg.queueDir, id)!,
    relays: () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).text as string) : [],
    records: () => existsSync(cfg.recordQueue) ? readdirSync(cfg.recordQueue).map((f) => JSON.parse(readFileSync(join(cfg.recordQueue, f), "utf8"))) : [],
    rounds: () => readRounds(cfg.roundsFile!)!,
  };
}
const answer = (over: Partial<SeatAnswer> = {}): SeatAnswer => ({ verdict: "approve", findings: [], model: "m", cost_usd: 0, ...over });
const spy = (impl: (i: SeatInput) => Promise<SeatAnswer> = async () => answer()) => {
  const calls: SeatInput[] = [];
  const fn: SeatFn = async (i) => { calls.push(i); return impl(i); };
  return Object.assign(fn, { calls });
};

describe("the cut check's brief", () => {
  test("a statement with diff-looking lines is refused; words are fine", () => {
    const ok = { id: "2026-12-05-cut", pr: PR, reviewed_head: "a".repeat(40), cut_head: "b".repeat(40), cut: "Took out the second send." };
    expect(checkCutBrief(ok).brief?.cut).toBe("Took out the second send.");
    for (const bad of ["Took it out.\n+ export function sendTwice()", "- sendTwice", "@@ -1,3 +1,2 @@", "line one\n   -removed"])
      expect(checkCutBrief({ ...ok, cut: bad }).error).toContain("looks like a diff line");
    expect(DIFFISH.test("a - b, then c + d @ noon")).toBe(false);   // signs inside a line are words
    expect(checkCutBrief({ ...ok, diff: "x" }).error).toContain("a field that isn't allowed");
    expect(checkCutBrief({ ...ok, cut_head: ok.reviewed_head }).error).toContain("nothing was cut");
  });

  test("a brief naming another repository is refused", () => {
    const ok = { id: "2026-12-05-cut", reviewed_head: "a".repeat(40), cut_head: "b".repeat(40), cut: "Took out the second send." };
    expect(checkCutBrief({ ...ok, pr: "https://github.com/someone/else/pull/170" }).error).toContain("pr must be the held change's pull request address");
    expect(checkCutBrief({ ...ok, pr: "https://github.com/HyndeSyte/harness-fork/pull/170" }).error).toContain("pr must be");
  });
});

describe("one cut check, only after a capped held change", () => {
  test("runs once after three rounds with a serious finding left; a second is refused", async () => {
    const openai = spy();
    const t = setup({ openai, gemini: spy(), claude: spy() });
    expect(t.runner.admitCutCheck(t.brief())).toBeNull();
    const r = t.get("2026-12-05-pr170-cut");
    expect(r.seats.map((s) => s.seat)).toEqual(["openai"]);
    expect(r.cut).toMatchObject({ key: "pr-170", reviewed: t.g.R, head: t.g.C, owner: "HyndeSyte", repo: "harness", base: "main", last: LAST_LINE });
    expect(r.change).toBeUndefined();                                   // not a round
    expect(t.rounds().changes["pr-170"].cut).toMatchObject({ id: "2026-12-05-pr170-cut", reviewed: t.g.R, head: t.g.C, seat: "openai" });
    expect(t.rounds().changes["pr-170"].rounds.length).toBe(3);
    // A second, under any id, is refused, whatever came of the first.
    expect(t.runner.admitCutCheck(t.brief({ id: "2026-12-05-pr170-cut-2" }))).toContain("already had its one cut check (2026-12-05-pr170-cut)");
    expect(t.get("2026-12-05-pr170-cut-2")).toBeNull();
  });

  test("refused before the last round, after a lost last round, and with nothing serious left", () => {
    const early = setup({ openai: spy() }, { rounds: 2 });
    expect(early.runner.admitCutCheck(early.brief())).toContain("has had 2 of its 3 review rounds");
    const lost = setup({ openai: spy() }, { lost: true });
    expect(lost.runner.admitCutCheck(lost.brief())).toContain("didn't leave a serious finding (it was lost)");
    const clean = setup({ openai: spy() }, { serious: 0 });
    expect(clean.runner.admitCutCheck(clean.brief())).toContain("didn't leave a serious finding");
    for (const t of [early, lost, clean]) expect(t.rounds().changes["pr-170"].cut).toBeUndefined();
  });

  test("a brief naming another change, or a reviewed head that isn't the record's, is refused", () => {
    const t = setup({ openai: spy() });
    expect(t.runner.admitCutCheck(t.brief({ pr: "https://github.com/HyndeSyte/harness/pull/171" }))).toContain("pr-171 has no review rounds on record");
    expect(t.runner.admitCutCheck(t.brief({ reviewed_head: t.g.O }))).toContain(`isn't the one pr-170's last round reviewed (${t.g.R})`);
    expect(t.runner.admitCutCheck(t.brief({ pr: "https://github.com/someone/else/pull/170" }))).toContain("not a cut check's brief");
    expect(t.rounds().changes["pr-170"].cut).toBeUndefined();          // refusals spend nothing
  });

  test("the runner diffs from the record's reviewed head to the cut head itself, the statement labelled a claim", async () => {
    const openai = spy();
    const t = setup({ openai });
    expect(t.runner.admitCutCheck(t.brief())).toBeNull();
    await t.runner.tick();
    const sent = openai.calls[0].brief;
    expect(sent.cut).toBe(true);
    expect(sent.body).toContain("<claim>\nThe author's statement of what was cut (a claim, not a fact");
    expect(sent.body).toContain("The diff (git diff reviewed head..cut head): 1 file.");
    expect(sent.body).toContain("-export function sendTwice() { return 2; }");
    expect(sent.body).not.toContain("other.ts");                       // only R..C, never another branch
    expect(sent.body).not.toContain("+export function read()");        // R..C, not B..C
    expect(sent.earlier).toEqual(["OpenAI (Codex): it sends the change twice"]);   // the last round's serious findings only
    const p = prompt(sent, "reviewer");
    expect(p.system).toContain("This is a cut check, not a review round.");
    expect(p.user).toContain("<earlier>\n1. OpenAI (Codex): it sends the change twice\n</earlier>");
    // The fetch left nothing behind, and the folder is the runner's alone.
    expect(readdirSync(t.cfg.cutDir!)).toEqual([]);
    expect(statSync(t.cfg.cutDir!).mode & 0o777).toBe(0o700);
  });

  test("the fetch reads no repo-local config and gets only the two heads it was given", () => {
    const g = repo();
    const dir = mkdtempSync(join(tmpdir(), "cut-fetch-"));
    const ok = fetchCutDiff({ dir, owner: "HyndeSyte", repo: "harness", reviewed: g.R, head: g.C, remote: () => g.dir });
    expect(ok.ok).toBe(true);
    expect((ok as any).diff).toContain("-export function sendTwice()");
    expect(fetchCutDiff({ dir, owner: "HyndeSyte", repo: "harness", reviewed: g.R, head: "f".repeat(40), remote: () => g.dir }).ok).toBe(false);
  });
});

describe("its verdict and line", () => {
  test("a pass: the line, the record under reviews/, the published entry for exactly the cut head", async () => {
    const t = setup({ openai: spy() });
    t.runner.admitCutCheck(t.brief());
    await t.runner.tick();
    const r = t.get("2026-12-05-pr170-cut");
    expect(r.status).toBe("done");
    const rec = t.records().find((x) => x.id === "cain-review-2026-12-05-pr170-cut")!;
    const verdicts = rec.ops.find((o: any) => o.path === "reviews/2026-12-05-pr170-cut/verdicts.md").content;
    expect(verdicts).toContain("Cut checked: OpenAI, pass. Cost");
    expect(verdicts).toContain(`the diff from the reviewed head ${t.g.R} to the cut head ${t.g.C}`);
    const pub = readReviewed(t.cfg.reviewedFile!, new Date("2026-12-04T15:00:00Z").getTime())!;
    expect(pub.find((x) => x.id === "2026-12-05-pr170-cut")).toEqual({ id: "2026-12-05-pr170-cut", line: "Cut checked: OpenAI, pass.",
      finished_at: r.finished_at!, pr: PR, head: t.g.C, cut: { pass: true, reviewed: t.g.R, last: LAST_LINE } });
    expect(t.relays().find((l) => l.startsWith("Review 2026-12-05-pr170-cut done"))).toContain("Say it as: Cut checked: OpenAI, pass.");
    expect(t.rounds().changes["pr-170"].cut?.state).toBe("pass");
  });

  test("a fail: a reject, or an approve with a serious finding, says fail and keeps it held", async () => {
    const t = setup({ openai: spy(async () => answer({ verdict: "approve", findings: [{ rank: 1, problem: "SERIOUS: the retry still sends twice", fix: "x" }] })) });
    t.runner.admitCutCheck(t.brief());
    await t.runner.tick();
    const pub = readReviewed(t.cfg.reviewedFile!, new Date("2026-12-04T15:00:00Z").getTime())!;
    expect(pub.find((x) => x.id === "2026-12-05-pr170-cut")).toMatchObject({ line: "Cut checked: OpenAI, fail.", cut: { pass: false } });
    expect(t.relays().find((l) => l.startsWith("Review 2026-12-05-pr170-cut done"))).toContain("did not pass, so the change stays held: no second cut and no second check");
    expect(t.rounds().changes["pr-170"].cut?.state).toBe("fail");
    expect(t.runner.admitCutCheck(t.brief({ id: "2026-12-05-again" }))).toContain("already had its one cut check");
  });

  test("OpenAI down: Gemini answers it instead; never a Claude stand-in", async () => {
    const claude = spy(), gemini = spy();
    const t = setup({ openai: spy(), gemini, claude });
    t.unavailable.openai = { kind: "auth", detail: "signed out" };
    t.runner.admitCutCheck(t.brief());
    expect(t.get("2026-12-05-pr170-cut").seats.map((s) => s.seat)).toEqual(["gemini"]);
    await t.runner.tick();
    expect(claude.calls.length).toBe(0);
    expect(t.get("2026-12-05-pr170-cut").status).toBe("done");
    // And when OpenAI fails mid-check, Gemini, not Claude, takes it.
    const t2 = setup({ openai: spy(async () => { throw new Error("boom"); }), gemini: spy(), claude });
    t2.runner.admitCutCheck(t2.brief());
    for (let i = 0; i < 6; i++) { (t2.runner as any).now = () => new Date(Date.now() + i * 3_600_000); await t2.runner.tick(); }
    const r2 = t2.get("2026-12-05-pr170-cut");
    expect(r2.seats.some((s) => s.seat === "claude")).toBe(false);
    expect(claude.calls.length).toBe(0);
  });

  test("a published cut entry that doesn't hold together is dropped", () => {
    const base = { id: "c", line: "Cut checked: OpenAI, pass.", finished_at: "2026-12-04T15:00:00Z", pr: PR, head: "c".repeat(40) };
    expect(parseReviewed(JSON.stringify({ reviews: [{ ...base, cut: { pass: true, reviewed: "a".repeat(40), last: LAST_LINE } }] }))!.length).toBe(1);
    expect(parseReviewed(JSON.stringify({ reviews: [{ ...base, cut: { pass: false, reviewed: "a".repeat(40), last: LAST_LINE } }] }))).toEqual([]);
    expect(parseReviewed(JSON.stringify({ reviews: [{ ...base }] }))).toEqual([]);   // a cut line with no cut
    expect(parseReviewed(JSON.stringify({ reviews: [{ ...base, line: "Cut checked: Claude, pass.", cut: { pass: true, reviewed: "a".repeat(40), last: LAST_LINE } }] }))).toEqual([]);
  });
});

describe("the Ship card on a cut check", () => {
  const R = "2".repeat(40), C = "1".repeat(40);   // link-rig's SHA2 and SHA1
  const LPR = "https://github.com/HyndeSyte/harness/pull/5";
  const FACTS = { head: C, commits: 5, files: 3, areas: ["the calendar specialist"], title: "x", bumps: [{ app: "Harness", version: "0.27.1" }], merged: false };
  const CUT = { id: "2026-11-11-cut", line: "Cut checked: OpenAI, pass.", finished_at: new Date(NOV11_8AM - 10 * MIN).toISOString(), pr: LPR, head: C,
    cut: { pass: true, reviewed: R, last: LAST_LINE } };
  const cardRig = (list: any[]) => { const r = linkRig({ facts: true, onlyMain: true }); r.github.facts = structuredClone(FACTS) as any; r.reviews.list = list; return r; };
  const card = (r: ReturnType<typeof linkRig>, head = C) => r.link.ship({ text: "Calendar changes go once.", item: "P64", pr: LPR, head, review: CUT.id });

  test("a pass: the card for exactly the cut head, the cut named, the last round's line and the cut check's", async () => {
    const r = cardRig([CUT]);
    const id = ((await card(r)) as any).message as string;
    const lines = String(r.msg(id).content).split("\n");
    expect(lines.slice(-3)).toEqual([CUT_NAMED, `${LAST_LINE} ${REVIEW_READ}`, "Cut checked: OpenAI, pass."]);
    expect(r.github.asked.some((a) => a.startsWith("only main"))).toBe(false);
  });

  test("a fail, a missing cut check, or any other head is refused", async () => {
    const fail = cardRig([{ ...CUT, line: "Cut checked: OpenAI, fail.", cut: { ...CUT.cut, pass: false } }]);
    await expect(card(fail)).rejects.toThrow("didn't pass, so the change stays held");
    const none = cardRig([]);
    await expect(card(none)).rejects.toThrow("isn't finished, or has no answers");
    const other = cardRig([CUT]);
    other.github.facts = { ...structuredClone(FACTS), head: R } as any;
    await expect(card(other, R)).rejects.toThrow("cut check 2026-11-11-cut was of another head or pull request");
    // Never through the only-adds-main path either: a merge of main onto the cut head needs its own review.
    expect(other.github.asked.some((a) => a.startsWith("only main"))).toBe(false);
    for (const x of [fail, none, other]) expect(x.posts()).toBe(0);
  });
});

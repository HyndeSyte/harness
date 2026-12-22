// The review runner's gaps that made a review wrong or incomplete.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SeatError, classifyHttp, estimate, fixFor, outbound, parseBrief, prompt, resultJson, sayLine, showsDiff, type Brief } from "../rootfs/opt/cain/review/core.ts";
import { diffBody } from "../rootfs/opt/cain/review/diff.ts";
import { DEFAULTS, GEMINI_OUT, Runner, loadReview, maxOutFor, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { countedRounds, readRounds } from "../rootfs/opt/cain/review/rounds.ts";
import { postJson, type SeatFn, type SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";

const plan = (id: string, change: string, over: Partial<Brief> = {}): Brief => ({ id, topic: "A change", question: "Is this sound?", body: "The plan.",
  needs_facts: false, consequential: false, seats: ["gemini"], change, label: "core", ...over });

function rig(say: (n: number) => string[] | Error = () => [], claude?: SeatFn) {
  const dir = mkdtempSync(join(tmpdir(), "gaps-"));
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record"), relayFile: join(dir, "relay"), roundsFile: join(dir, "rounds.json") };
  writeFileSync(cfg.termsFile, "Acme Corp\n");
  const calls: SeatInput[] = [];
  let clock = Date.parse("2026-12-20T15:00:00Z");
  const gemini: SeatFn = async (i) => {
    calls.push(i);
    const s = say(calls.length);
    if (s instanceof Error) throw s;
    return { verdict: "approve", findings: s.map((problem, k) => ({ rank: k + 1, problem, fix: "fix it" })), model: "m", cost_usd: 0.01 };
  };
  const runner = new Runner(cfg, { seats: { gemini, ...(claude ? { claude } : {}) }, now: () => new Date(clock), rand: () => 0.5, log: () => {} });
  return { cfg, runner, calls, get: (id: string) => loadReview(cfg.queueDir, id)!,
    go: async (b: Brief) => { const why = runner.admitAndQueue(b); await runner.tick(); clock += 60_000; return why; } };
}

test("a fix-only round gets the findings of the change it supersedes, through a chain, then its own; never a sibling's", async () => {
  const t = rig((n) => [["the root's"], [], ["a sibling's"], ["its own"]][n - 1] ?? []);
  t.cfg.roundCap = 9;
  for (const b of [plan("c-1", "one"), plan("c-2", "two", { supersedes: "one" }), plan("c-3", "side", { supersedes: "one" }),
    plan("c-4", "three", { supersedes: "two" }), plan("c-5", "three")]) expect(await t.go(b)).toBeNull();
  expect(["c-2", "c-3", "c-4", "c-5"].map((id) => t.get(id).earlier)).toEqual([["Gemini: the root's"], ["Gemini: the root's"], ["Gemini: the root's"], [expect.stringContaining("its own")]]);
  expect(t.get("c-4").status).toBe("done");
});

test("a fix-only round is refused while no earlier one has answered, and isn't counted; a clean answer lets it go", async () => {
  const t = rig();
  expect(t.runner.admitAndQueue(plan("n-1", "slow"))).toBeNull();
  expect(t.runner.admitAndQueue(plan("n-2", "slow"))).toContain("no findings to check the fixes against");
  expect(countedRounds(readRounds(t.cfg.roundsFile!)!, "slow").length).toBe(1);
  await t.runner.tick();
  expect(await t.go(plan("n-3", "slow"))).toBeNull();
  expect(prompt(t.calls[1].brief, "reviewer").user).toContain("(none: the earlier rounds answered with no findings)");
});

test("after only lost rounds the seats read the change whole, and an unmarked finding still counts as serious", async () => {
  const t = rig((n) => (n === 1 ? new SeatError("refused", "x") : ["it loses a record"]));
  await t.go(plan("l-1", "lost"));
  expect(readRounds(t.cfg.roundsFile!)!.changes.lost.rounds[0].state).toBe("lost");
  expect(await t.go(plan("l-2", "lost"))).toBeNull();
  expect(t.calls.at(-1)!.brief.round_kind).toBeUndefined();
  expect(JSON.parse(resultJson(t.get("l-2")))).toMatchObject({ round: 2, serious_left: 1 });
});

test("a pull request's brief without a diff is refused; a change of only documents has one to give", () => {
  const pr = (body: string) => parseBrief(JSON.stringify({ ...plan("p-1", ""), change: undefined, pr: "https://github.com/HyndeSyte/harness/pull/60", body }));
  expect(pr("It moves a file.").error).toContain("no diff");
  const doc = diffBody("diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n+The rule.\n", "Acme Corp\n");
  expect(pr(doc).brief?.body).toContain("+The rule.");
  expect(["@@ -1,3 +1,3 @@ f()\n a\n\n-b", "diff --git a/x b/y\nsimilarity index 100%", "- a list\n+ of points", "@@ -1 +1 @@\n only context"].map(showsDiff)).toEqual([true, true, false, false]);
});

test("a usage limit is its own kind and says when it is back", async () => {
  const LIMIT = "You have reached your specified API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.";
  expect([[400, LIMIT], [429, "exceeded its monthly spending cap"], [429, "over your usage limit, retry in 20 seconds"], [400, "credit balance is too low"], [400, "max_tokens is over the limit"]]
    .map(([s, m]) => classifyHttp(s as number, m as string))).toEqual(["limit", "limit", "quota", "credit", "refused"]);
  const e = await postJson(async () => new Response(JSON.stringify({ error: { message: `${LIMIT} (org Initech)` } }), { status: 400 }), "http://x", {}, {}, new AbortController().signal, []).catch((x) => x);
  expect(e.message).toBe("HTTP 400: the usage limit set on this API account is reached, back on 2026-12-01 at 00:00 UTC");
  expect(fixFor("claude", e.kind, e.message)).toContain("Claude API account is reached, back on 2026-12-01 at 00:00 UTC; to have it sooner");
  const t = rig(() => e);
  await t.go(plan("u-1", "usage"));
  expect([t.calls.length, t.runner.health().gemini.kind]).toEqual([1, "limit"]);
});

test("Gemini stopped by the per-review limit at the room it really gets: the Reviewed line says why Claude stood in", async () => {
  const t = rig(undefined, async () => ({ verdict: "approve", findings: [], model: "c", cost_usd: 0.01 }));
  const b = plan("s-1", "cost"), est = (out: number) => estimate("gemini", DEFAULTS.models.gemini, outbound(b), out, "2026-12-20");
  t.runner.admitAndQueue(b);
  const r = t.get("s-1"); r.cost_usd = t.runner.cfg.reviewLimit - (est(8_192) + est(GEMINI_OUT)) / 2; saveReview(t.cfg.queueDir, r);
  const cap = t.runner.capCheck.bind(t.runner);
  t.runner.capCheck = (s, ...rest) => (s === "claude" ? null : cap(s, ...rest));
  await t.runner.tick();
  expect(t.calls.length).toBe(0);
  expect(maxOutFor({ maxOut: { ...DEFAULTS.maxOut, gemini: 65_536 } }, "gemini")).toBe(65_536);
  expect(sayLine(t.get("s-1"))).toBe("Reviewed: Claude standing in for Gemini (stopped by a cost limit), approve (not independent).");
});

// Cain 0.35.35: the trial seat in a round (review/runner.ts runTrial), with made-up reviewers; nothing here is sent anywhere.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIP_REPO } from "../rootfs/opt/cain/link/shipgate.ts";
import { configFromEnv } from "../rootfs/opt/cain/review/config.ts";
import { SeatError, independent, newReview, wantsTrial, type Brief } from "../rootfs/opt/cain/review/core.ts";
import { TRIALS, trialFor } from "../rootfs/opt/cain/review/models.ts";
import { DEFAULTS, Runner, loadReview, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { SeatFn, SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import { spendLines } from "../rootfs/opt/cain/security/core.ts";

const MODEL = "z-ai/glm-5.4", PR = `https://github.com/${SHIP_REPO}/pull/1`;
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const brief = (over: Partial<Brief> = {}): Brief => ({ id: "r-1", topic: "Plan", question: "Sound?", body: "A made-up plan.", needs_facts: false, consequential: false, ...over });

const DIFF = (line = "const made = 1;") => `diff --git a/src/made.ts b/src/made.ts\nindex 1111111..2222222 100644\n--- a/src/made.ts\n+++ b/src/made.ts\n@@ -1 +1 @@\n-old\n+${line}\n`;
const reply = (n = 1) => ({ verdict: "reject" as const, findings: Array.from({ length: n }, (_, i) => ({ rank: i + 1, problem: `TRIAL-TEXT ${i}`, fix: "change it" })), model: MODEL, cost_usd: 0.02 });
const yes: SeatFn = async () => ({ verdict: "approve", findings: [], model: "test-model", cost_usd: 0.01 });
function rig(trial?: SeatFn, over: Partial<RunnerConfig> = {}, seats: any = { openai: yes, gemini: yes, claude: yes }, diff: () => Promise<string> = async () => DIFF()) {
  const dir = mkdtempSync(join(tmpdir(), "router-")); dirs.push(dir);
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "rq"), relayFile: join(dir, "relay"), ...over };
  writeFileSync(cfg.termsFile, "Acme Corp\n");
  const calls: SeatInput[] = [], logs: string[] = [];
  const runner = new Runner(cfg, { seats, trial: trial && (async (i) => { calls.push(i); return trial(i); }), publicDiff: diff, now: () => new Date("2026-12-27T15:00:00Z"), rand: () => 0.5, log: (m) => logs.push(m) });
  const run = async (b: Partial<Brief> = {}, set: any = {}) => {
    const r = Object.assign(newReview(brief({ pr: PR, head: "a".repeat(40), ...b }), new Date("2026-12-27T15:00:00Z"), 24, set.round_kind), set);
    saveReview(cfg.queueDir, r);
    await runner.tick();
    return loadReview(cfg.queueDir, r.id)!;
  };
  return { cfg, runner, calls, logs, run, spend: () => JSON.parse(readFileSync(cfg.spendFile, "utf8"))["2026-12"],
    relay: () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8") : "",
    record: () => Object.fromEntries(JSON.parse(readFileSync(join(cfg.recordQueue, readdirSync(cfg.recordQueue)[0]), "utf8")).ops.map((o: any) => [o.path.split("/").pop(), o.content])) };
}

describe("an extra opinion, on trial", () => {
  test("filed under its model's name, and in no count, verdict line or other seat's cost", async () => {
    const t = rig(async () => reply(2)), r = await t.run(), name = trialFor("r-1").name;
    expect(t.calls[0].ask).toEqual(trialFor("r-1"));
    expect(r.status).toBe("done");
    expect(r.seats.map((s) => s.seat)).toEqual(["openai", "gemini", "claude"]);
    expect(independent(r)).toEqual(["openai", "gemini"]);
    expect(r.cost_usd).toBeCloseTo(0.03, 6);
    expect(r.trial!.cost_usd).toBe(0.02);
    expect(t.spend().router).toMatchObject({ usd: 0.02, runs: 1, findings: 2 });
    const { "verdicts.md": md, "result.json": json } = t.record();
    const [review, own] = md.split(`## Trial: ${name}, reject`);
    expect(review).toContain("Cost $0.030");
    expect(review).not.toContain("TRIAL-TEXT");
    expect(own).toContain("holds nothing");
    expect(own).toContain("TRIAL-TEXT 1");
    expect(md.split("\n").find((l: string) => l.startsWith("Reviewed:"))).not.toContain(name);
    expect(JSON.parse(json).seats.length).toBe(3);
    expect(JSON.parse(json)).toMatchObject({ cost_usd: 0.03, trial: { name, model: MODEL, verdict: "reject", cost_usd: 0.02 } });
    expect(t.relay()).toContain(`${name} read the change too, on trial`);
    expect(t.relay()).not.toContain("TRIAL-TEXT");
  });
  test("it gets the public change and fixed words, nothing of the brief, labelled public", async () => {
    const t = rig(async () => reply());
    await t.run({ topic: "BRIEF-A", question: "BRIEF-B?", body: "BRIEF-C", consequential: true });
    expect(t.calls[0].label).toBe("public");
    expect(t.calls[0].brief.body).toContain("+const made = 1;");
    expect(JSON.stringify(t.calls[0].brief)).not.toContain("BRIEF-");
  });
  test("a change that isn't public is never sent, and a line with a private term is left out", async () => {
    const t = rig(async () => reply(), {}, undefined, async () => { throw new SeatError("refused", "not public"); }), r = await t.run();
    expect(r).toMatchObject({ status: "done", trial: { state: "failed" } });
    expect(t.calls).toEqual([]);
    expect(t.spend().router).toBeUndefined();
    const u = rig(async () => reply(), {}, undefined, async () => DIFF("for Acme Corp"));
    await u.run();
    expect(u.calls[0].brief.body).toContain("by the privacy check: 1 line");
    expect(JSON.stringify(u.calls)).not.toContain("Acme");
  });
  test("its worst case is set aside before the call, and goes back only when it cost less", async () => {
    let during = 0; let t: ReturnType<typeof rig>;
    t = rig(async () => { during = t.spend().router.usd; return reply(); });
    await t.run();
    expect(during).toBeGreaterThan(0.05);
    expect(t.spend().router).toMatchObject({ usd: 0.02, runs: 1 });
    for (const [kind, kept] of [["timeout", true], ["transient", true], ["credit", false]] as const) {
      t = rig(async () => { throw new SeatError(kind, "no"); });
      const r = await t.run();
      expect(t.spend().router.usd > 0.05).toBe(kept);
      expect(r.trial!.cost_usd).toBe(t.spend().router.usd);
    }
  });
  test("skipped when the round is short of time or money", async () => {
    let t = rig(async () => reply(), { trialS: 601 });
    expect((await t.run()).trial!.error!.detail).toContain("short of time");
    t = rig(async () => reply(), { reviewLimit: 0.4 });
    const r = await t.run();
    expect(r.trial!.error!.detail).toContain("short of money");
    expect(r.status).toBe("done");
    expect(t.calls).toEqual([]);
  });
  test("with no key it isn't called and nothing is said", async () => {
    const t = rig(), r = await t.run();
    expect(r.trial).toBeUndefined();
    expect(Object.values(t.record()).join() + t.relay() + t.logs.join()).not.toMatch(/trial|openrouter/i);
    expect(t.spend().router).toBeUndefined();
  });
  test("only a first, full review of a pull request that Gemini reads", async () => {
    const t = rig(async () => reply());
    await t.run({ id: "no-pr", pr: undefined, head: undefined });
    await t.run({ id: "no-head", head: undefined });
    await t.run({ id: "no-gemini", seats: ["openai", "claude"] });
    await t.run({ id: "second" }, { round: 2, round_kind: "full" });
    await t.run({ id: "fixes" }, { round: 1, round_kind: "fixes", earlier: [] });
    expect(t.calls).toEqual([]);
    const whole = newReview(brief({ pr: PR, head: "a".repeat(40) }), new Date());
    expect(wantsTrial(whole)).toBe(true);
    for (const over of [{ cut: {} }, { round_kind: "fixes" }, { round: 2 }, { brief: { ...whole.brief!, pr: undefined } }] as any[]) expect(wantsTrial({ ...whole, ...over })).toBe(false);
    await t.run({ id: "first" });
    expect(t.calls.length).toBe(1);
  });
  test("a private term stops it with the rest", async () => {
    const t = rig(async () => reply()), r = await t.run({ body: "for Acme Corp" });
    expect(r.status).toBe("blocked: privacy");
    expect(t.calls).toEqual([]);
  });
  test("a term added while the round starts stops it too, and a Stop stops the call", async () => {
    const t = rig(async () => reply(), {}, { openai: yes, gemini: yes, claude: async (i: SeatInput) => { writeFileSync(t.cfg.termsFile, "made-up plan\n"); return yes(i); } });
    expect((await t.run()).status).toBe("blocked: privacy");
    expect(t.calls).toEqual([]);
    let stop = false;
    const u = rig(async () => reply(), {}, undefined, async () => { stop = true; return DIFF(); });
    u.runner.deps.stopped = () => stop;
    await u.run();
    expect(u.calls).toEqual([]);
  });
  test("a failure is asked once, stood in for by no one, and the round is done", async () => {
    const t = rig(async () => { throw new SeatError("auth", "HTTP 401: the key was refused", 0.005); }), r = await t.run();
    expect(r).toMatchObject({ status: "done", trial: { state: "failed", cost_usd: 0.005, error: { kind: "auth" } } });
    expect(r.seats.length).toBe(3);
    expect(t.spend().router.usd).toBe(0.005);
    expect(t.relay()).toContain("openrouter_api_key");
    await t.runner.tick();
    expect(t.calls.length).toBe(1);
  });
  test("a trial that never answers holds the round only for its own time limit", async () => {
    let cut = false;
    const t = rig((i) => new Promise(() => { i.signal.addEventListener("abort", () => { cut = true; }); }), { trialS: 0.05 });
    const at = Date.now(), r = await t.run();
    expect(Date.now() - at).toBeLessThan(2_000);
    expect(r).toMatchObject({ status: "done", trial: { error: { kind: "timeout" } } });
    expect(cut).toBe(true);
  });
  test("it never makes up a missing answer", async () => {
    const down: SeatFn = async () => { throw new SeatError("auth", "refused"); };
    expect((await rig(async () => reply(), {}, { openai: down, gemini: down }).run()).status).toBe("incomplete");
    const r = await rig(async () => reply(), {}, { openai: yes, gemini: down }).run({ consequential: true });
    expect(r.trial!.state).toBe("done");
    expect(r.status).toBe("waiting for seats");
  });
  test("its own cap, and zero for off", async () => {
    const caps = (router: number) => ({ caps: { ...DEFAULTS.caps, router } });
    let t = rig(async () => reply(), caps(0.01));
    expect((await t.run()).trial).toMatchObject({ state: "blocked", error: { kind: "cap" } });
    expect(t.calls).toEqual([]);
    t = rig(async () => reply(), caps(0));
    expect((await t.run()).trial).toBeUndefined();
    expect(t.calls).toEqual([]);
  });
  test("a restart mid-call ends it; it isn't asked again", async () => {
    const t = rig(async () => reply());
    const r = await t.run({}, { trial: { key: "router", seat: "router", name: "GLM", role: "reviewer", state: "running", provider: "OpenRouter", family: "glm", counts: false, attempts: 1, cost_usd: 0 } });
    expect(r).toMatchObject({ status: "done", trial: { state: "failed" } });
    expect(t.calls).toEqual([]);
  });
  test("the cap is $5 unless set, and never above Gemini's", () => {
    const of = (env: any) => configFromEnv(env).caps.router;
    expect(of({})).toBe(5);
    expect(of({ REVIEW_CAP_OPENROUTER_USD: "50" })).toBe(DEFAULTS.caps.gemini);
    expect(of({ REVIEW_CAP_OPENROUTER_USD: "2", REVIEW_CAP_GEMINI_USD: "1" })).toBe(1);
  });
  test("its spend shows in the morning lines once there is some", () => {
    const say = (l: any) => spendLines({ ledger: l, days: {}, caps: { ...DEFAULTS.caps }, today: "2026-12-27", morning: true }).join("\n");
    expect(say({})).not.toMatch(/trial/i);
    expect(say({ "2026-12": { router: { usd: 1, runs: 3, findings: 0, searches: 0 } } })).toMatch(/trial reviewer.*\$5/);
  });
});

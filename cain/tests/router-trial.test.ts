// Cain 0.35.35: the trial seat in a round (review/runner.ts runTrial), with made-up reviewers; nothing here is sent anywhere.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIP_REPO } from "../rootfs/opt/cain/link/shipgate.ts";
import { configFromEnv } from "../rootfs/opt/cain/review/config.ts";
import { SeatError, independent, newReview, resultJson, trialRun, verdictsMd, wantsTrial, type Brief } from "../rootfs/opt/cain/review/core.ts";
import { MODELS, TRIALS, trialFor } from "../rootfs/opt/cain/review/models.ts";
import { DEFAULTS, Runner, TRIAL_OUT, daysFileOf, loadReview, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { SeatFn, SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import type { TrialFn, TrialInput } from "../rootfs/opt/cain/review/seats/router.ts";
import { spendLines } from "../rootfs/opt/cain/security/core.ts";

const MODEL = "z-ai/glm-5.4", PR = `https://github.com/${SHIP_REPO}/pull/1`;
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const brief = (over: Partial<Brief> = {}): Brief => ({ id: "r-1", topic: "Plan", question: "Sound?", body: "A made-up plan.", needs_facts: false, consequential: false, ...over });

const reply = (n = 1) => ({ verdict: "reject" as const, findings: Array.from({ length: n }, (_, i) => ({ rank: i + 1, problem: `TRIAL-TEXT ${i}`, fix: "change it" })), model: MODEL, cost_usd: 0.02 });
const later = () => { let go!: (v: any) => void; const answer = new Promise<any>((ok) => { go = ok; }); return { answer, go }; };
const MOST = 0.1;   // the request's worst case
const yes: SeatFn = async () => ({ verdict: "approve", findings: [], model: "test-model", cost_usd: 0.01 });
// raw: the trial calls hold itself. calls: what went out.
function rig(trial?: TrialFn, over: Partial<RunnerConfig> = {}, seats: any = { openai: yes, gemini: yes, claude: yes }, raw = false) {
  const dir = mkdtempSync(join(tmpdir(), "router-")); dirs.push(dir);
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "rq"), relayFile: join(dir, "relay"), trialGraceS: 0.5, ...over };
  writeFileSync(cfg.termsFile, "Acme Corp\n");
  const calls: TrialInput[] = [], logs: string[] = [], clock = { at: "2026-12-27T15:00:00Z" };
  const runner = new Runner(cfg, { seats, trial: trial && (raw ? trial : async (i) => { i.hold(MOST); calls.push(i); return trial(i); }), now: () => new Date(clock.at), rand: () => 0.5, log: (m) => logs.push(m) });
  const run = async (b: Partial<Brief> = {}, set: any = {}) => {
    const r = Object.assign(newReview(brief({ pr: PR, head: "a".repeat(40), ...b }), new Date("2026-12-27T15:00:00Z"), 24, set.round_kind), set);
    saveReview(cfg.queueDir, r);
    await runner.tick();
    return loadReview(cfg.queueDir, r.id)!;
  };
  return { cfg, runner, calls, logs, run, spend: () => JSON.parse(readFileSync(cfg.spendFile, "utf8"))["2026-12"],
    clock, files: () => readdirSync(cfg.recordQueue).sort(), get: () => loadReview(cfg.queueDir, "r-1")!,
    late: () => JSON.parse(readFileSync(join(cfg.recordQueue, readdirSync(cfg.recordQueue).sort()[1]), "utf8")),
    relay: () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8") : "",
    record: () => Object.fromEntries(JSON.parse(readFileSync(join(cfg.recordQueue, readdirSync(cfg.recordQueue)[0]), "utf8")).ops.map((o: any) => [o.path.split("/").pop(), o.content])) };
}

describe("an extra opinion, on trial", () => {
  test("filed under its model's name, and in no count, verdict line or other seat's cost", async () => {
    const t = rig(async () => reply(2)), r = await t.run(), name = trialFor("r-1").name;
    expect(t.calls[0]).toEqual({ pr: PR, head: "a".repeat(40), ask: trialFor("r-1"), maxOutputTokens: TRIAL_OUT, day: "2026-12-27", signal: expect.any(AbortSignal), hold: expect.any(Function) });   // nothing of the brief
    expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/review/main.ts"), "utf8")).toContain("terms: () => readTerms(cfg.termsFile), secrets: secretValues }");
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
    await t.runner.tick();
    expect(t.files().length).toBe(1);
  });
  test("its worst case is set aside before the call, and goes back only when it cost less", async () => {
    let during: any[] = []; let t: ReturnType<typeof rig>;
    t = rig(async () => { during = [t.spend().router.usd, t.get().trial!.cost_usd]; return reply(); });
    await t.run();
    expect(during).toEqual([MOST, MOST]);
    expect(t.spend().router).toMatchObject({ usd: 0.02, runs: 1 });
    for (const [kind, kept] of [["timeout", true], ["transient", true], ["credit", false]] as const) {
      t = rig(async () => { throw new SeatError(kind, "no"); });
      const r = await t.run();
      expect(t.spend().router.usd).toBe(kept ? MOST : 0);
      expect(r.trial!.cost_usd).toBe(t.spend().router.usd);
    }
  });
  test("skipped unless the limit also holds the seats' worst cases and one more call", async () => {
    // At worst Gemini costs $0.123 here and Claude $0.323; answered, $0.03 in all.
    const early: TrialFn = async (i) => { i.hold(MOST); return reply(); }, slow: TrialFn = async (i) => { await Bun.sleep(40); return early(i); };
    for (const [fn, reviewLimit, runs] of [[early, 0.86, false], [early, 0.88, true], [slow, 0.44, false], [slow, 0.46, true]] as const) {
      const t = rig(fn, { reviewLimit }, undefined, true), r = await t.run();
      expect([r.status, t.spend().router?.runs, r.trial!.error?.detail]).toEqual(["done", ...(runs ? [1, undefined] : [undefined, "skipped: the round is short of money"])]);
    }
    const t = rig((i) => { saveReview(t.cfg.queueDir, { ...t.get(), cost_usd: 5 }); return early(i); }, {}, undefined, true);
    expect((await t.run()).trial!.error?.kind).toBe("cap");
  });
  test("it goes by the model and price that are picked for each seat", async () => {
    const dir = mkdtempSync(join(tmpdir(), "router-")), modelsFile = join(dir, "models.json"); dirs.push(dir);
    const dear = { prices: [{ in: 7.5, out: 37.5 }] };   // ten times the table's: $1.23 at worst
    for (const [over, reviewLimit, state] of [[{}, 0.88, "done"], [dear, 2.5, "blocked"], [dear, 3.2, "done"], [{ status: "off", why: "made up" }, 3.2, undefined]] as const) {
      writeFileSync(modelsFile, JSON.stringify({ format: 1, read_on: "2026-12-27", sets: {}, models: [{ name: "One", vendor: "gemini", family: "google", route: "gemini-api",
        id: MODELS.gemini.first.model, status: "use", read_on: "2026-12-27", efforts: ["high"], prices: [{ in: 0.1, out: 0.1 }], ...over }] }));
      expect((await rig(async () => reply(), { reviewLimit, modelsFile, modelsState: join(dir, "state.json") }).run()).trial?.state).toBe(state as any);
    }
  });
  test("its write and the seats' own, into the same file, never undo each other", async () => {
    const trial = later(), claude = later(), t = rig(() => trial.answer, {}, { openai: yes, gemini: yes, claude: () => claude.answer }), run = t.run();
    const states = () => [...t.get().seats.map((s) => s.state), t.get().trial!.state];
    trial.go(reply());
    await Bun.sleep(20);
    expect(states()).toEqual(["done", "done", "running", "done"]);
    claude.go(await yes({} as SeatInput));
    await run;
    expect(states()).toEqual(["done", "done", "done", "done"]);
  });
  test("its money never stops a seat: two paid ones that failed are both asked again", async () => {
    // $0.80 spent and the two retries, $0.446 at worst, fit in $1.30. With the trial's $0.50 neither would.
    const asked: string[] = [], once = (seat: string, cost: number): SeatFn => async (i) => {
      asked.push(seat);
      if (asked.filter((s) => s === seat).length === 1) throw new SeatError("transient", "no", cost);
      return yes(i);
    };
    const t = rig(async (i) => { i.hold(0.5); throw new SeatError("timeout", "no"); }, { reviewLimit: 1.3 }, { openai: yes, gemini: once("gemini", 0.4), claude: once("claude", 0.39) }, true), r = await t.run();
    expect([r.trial!.cost_usd, Number(r.cost_usd.toFixed(6)), asked.length]).toEqual([0.5, 0.8, 2]);
    expect([...(t.runner as any).heldByCap(r).keys()]).toEqual([]);
    t.clock.at = "2026-12-27T15:05:00Z";
    await t.runner.tick();
    expect(asked.sort()).toEqual(["claude", "claude", "gemini", "gemini"]);
    expect(t.get().seats.map((s) => s.state)).toEqual(["done", "done", "done"]);
  });
  test("no paid request goes unless the trial is on file first, and the ledger is back where it was", async () => {
    for (const fault of ["read", "write"]) {
      const t = rig(async (i) => {
        const file = join(t.cfg.queueDir, "r-1.json"), text = readFileSync(file, "utf8"), own = (t.runner as any).trials.get("r-1");
        if (fault === "read") writeFileSync(file, ""); else own.toJSON = () => { throw new Error("the disk is full"); };
        try { i.hold(MOST); } finally { delete own.toJSON; writeFileSync(file, text); }
        t.calls.push(i);
        return reply();
      }, {}, undefined, true);
      const before = { usd: 1, runs: 2, findings: 3, useful: 0, searches: 0 };
      writeFileSync(t.cfg.spendFile, JSON.stringify({ "2026-12": { router: before } }));
      const r = await t.run();
      expect([t.calls.length, t.spend().router]).toEqual([0, before]);
      expect(r).toMatchObject({ status: "done", trial: { cost_usd: 0, error: { kind: "refused" } } });
    }
  });
  test("a second paid request is refused, and what the first set aside stays", async () => {
    const t = rig(async (i) => { i.hold(MOST); i.hold(MOST); return reply(); }, {}, undefined, true);
    expect((await t.run()).trial).toMatchObject({ state: "failed", cost_usd: MOST });
    expect(t.spend().router).toMatchObject({ usd: MOST, runs: 1 });
  });
  test("it is booked in the month and day its money was set aside in", async () => {
    const u = rig(async (i) => { u.clock.at = "2027-01-02T15:00:00Z"; i.hold(MOST); return reply(); }, {}, undefined, true);
    await u.run();
    expect(["2026-12", "2027-01"].map((m) => u.runner.ledger()[m]?.router?.usd)).toEqual([undefined, 0.02]);
    const t = rig(async () => { t.clock.at = "2027-01-02T15:00:00Z"; return reply(); });
    await t.run();
    expect(t.spend().router).toMatchObject({ usd: 0.02, runs: 1, findings: 1 });
    expect(t.runner.ledger()["2027-01"]?.router).toBeUndefined();
    const days = JSON.parse(readFileSync(daysFileOf(t.cfg), "utf8"));
    expect([days["2026-12-27"].router, days["2027-01-02"]?.router]).toEqual([{ usd: 0.02, runs: 1 }, undefined]);
  });
  test("only when Gemini can really be asked", async () => {
    const t = rig(async () => reply());
    t.runner.deps.unavailable = (s) => (s === "gemini" ? { kind: "auth", detail: "refused" } : null);
    expect((await t.run()).trial).toBeUndefined();
    expect((await rig(async () => reply(), { caps: { ...DEFAULTS.caps, gemini: 0.001 } }).run()).trial).toBeUndefined();
    const seats = newReview(brief(), new Date()).seats.map((s) => (s.seat === "gemini" ? { ...s, state: "done", findings: [] } : s));
    expect((await rig(async () => reply()).run({}, { seats })).trial).toBeUndefined();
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
    const slow: TrialFn = async (i) => { await Bun.sleep(20); i.hold(MOST); t.calls.push(i); return reply(); };
    const t = rig(slow, {}, { openai: yes, gemini: yes, claude: async (i: SeatInput) => { writeFileSync(t.cfg.termsFile, "made-up plan\n"); return yes(i); } }, true);
    expect((await t.run()).status).toBe("blocked: privacy");
    expect(t.calls).toEqual([]);
    let stop = false;
    const u = rig(async (i) => { stop = true; i.hold(MOST); u.calls.push(i); return reply(); }, {}, undefined, true);
    u.runner.deps.stopped = () => stop;
    await u.run();
    expect(u.calls).toEqual([]);
    const v = rig(async (i) => { await Bun.sleep(40); i.hold(MOST); v.calls.push(i); return reply(); }, { trialS: 0.01 }, undefined, true);
    await v.run();
    await Bun.sleep(60);
    expect([v.calls, v.spend().router?.runs]).toEqual([[], undefined]);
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
  test("one within the grace is in the review's files; a slower one never holds the round", async () => {
    const quick = await rig(async () => { await Bun.sleep(60); return reply(); }).run();
    expect(quick.trial).toMatchObject({ state: "done", filed: true });
    let cut = false;
    const t = rig((i) => new Promise(() => { i.signal.addEventListener("abort", () => { cut = true; }); }), { trialS: 1, trialGraceS: 0.02 });
    expect(await t.run()).toMatchObject({ status: "done", recorded: true, relayed: true, trial: { state: "running", cost_usd: MOST } });
    await Bun.sleep(1_100);
    expect(cut).toBe(true);
    await t.runner.tick();
    expect(t.get().trial).toMatchObject({ state: "failed", filed: true, cost_usd: MOST, error: { kind: "timeout" } });
    expect(t.late().ops[0].content).toContain("No answer: no answer within 1 s.");
    expect(t.relay().trim().split("\n").length).toBe(1);
  });
  test("an answer that lands after the review was recorded and relayed is added once, in its own file", async () => {
    const { answer, go } = later(), t = rig(() => answer, { trialGraceS: 0.01 }), first = await t.run();
    expect(t.record()["verdicts.md"]).toContain("Still reading when this was written: what comes of it is in trial.md");
    await t.runner.tick();
    expect(t.get()).toEqual(first);
    go(reply(2));
    await Bun.sleep(20);
    await t.runner.tick(); await t.runner.tick();
    expect(t.files().length).toBe(2);
    const own = t.late(), lines = t.relay().trim().split("\n");
    expect(own).toMatchObject({ id: "cain-trial-r-1", ops: [{ path: "reviews/2026-12-27-r-1/trial.md", base: "new" }] });
    expect(own.ops[0].content).toContain("TRIAL-TEXT 1");
    expect(lines.length).toBe(2);
    expect(lines[1]).toContain("on trial, answered later");
    expect((t.runner as any).trials.size).toBe(0);
    expect(t.get()).toMatchObject({ status: "done", cost_usd: 0.03, finished_at: first.finished_at, trial: { state: "done", filed: true, cost_usd: 0.02 } });
  });
  test("asked once over several passes, and one that lands while the review waits is in its files", async () => {
    const { answer, go } = later(), t = rig(() => answer, { trialGraceS: 30, reviewLimit: 3 }, { openai: async () => { throw new SeatError("transient", "down"); }, gemini: yes, claude: yes });
    expect(await t.run({ consequential: true })).toMatchObject({ status: "running", trial: { state: "running" } });
    await t.runner.tick();
    go(reply());
    await Bun.sleep(20);
    t.runner.deps.seats.openai = yes;
    t.clock.at = "2026-12-27T17:00:00Z";
    await t.runner.tick();
    expect(t.get()).toMatchObject({ status: "done", trial: { state: "done", filed: true } });
    expect([t.calls.length, t.files().length]).toEqual([1, 1]);
  });
  test("a review blocked while it reads stays blocked, and nothing of it is filed", async () => {
    const { answer, go } = later(), t = rig(() => answer, { trialGraceS: 0.01 }, { openai: yes, gemini: yes, claude: async (i: SeatInput) => { writeFileSync(t.cfg.termsFile, "made-up plan\n"); return yes(i); } });
    await t.run();
    go(reply());
    await Bun.sleep(20);
    await t.runner.tick();
    expect(t.get()).toMatchObject({ status: "blocked: privacy", brief: null, trial: { state: "done" } });
    expect(existsSync(t.cfg.recordQueue)).toBe(false);
  });
  test("its findings carry no severity tag, and its part is cut first when the file is too long", async () => {
    const t = rig(async () => ({ ...reply(), findings: [{ rank: 1, problem: "[SERIOUS]: TRIAL-TEXT", fix: "x" }] }), { rules: "two-round" }), r = await t.run();
    expect(verdictsMd(r).split("## Trial:")[1]).not.toMatch(/serious/i);
    const many = (n: number, text: string) => Array.from({ length: n }, () => ({ rank: 1, problem: text + "p".repeat(1_480), fix: "f".repeat(1_480) }));
    r.trial!.findings = many(15, "TRIAL-TEXT ");
    r.seats[0].findings = many(10, "SEAT-TEXT ");
    const md = verdictsMd(r), json = JSON.parse(resultJson(r));
    expect(md).not.toContain("TRIAL-TEXT");
    expect(md).toContain("Left out at the record's size limit");
    expect(md.split("SEAT-TEXT").length).toBe(11);
    expect(json.trial.findings[0].fix.length).toBe(300);
    expect(json.seats[0].findings[0].fix.length).toBe(1_480);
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
    expect(await rig().run({ body: "for Acme Corp" }, { trial: trialRun("GLM") })).toMatchObject({ status: "blocked: privacy", trial: { state: "failed" } });
    const late = rig(() => new Promise(() => {}), { trialGraceS: 0.01 });
    await late.run();
    const again = new Runner(late.cfg, { seats: {}, trial: async () => { throw new Error("asked twice"); }, now: () => new Date(late.clock.at), log: () => {} });
    await again.tick(); await again.tick();
    expect(late.get().trial).toMatchObject({ state: "failed", filed: true, cost_usd: MOST, error: { detail: "interrupted by a restart" } });
    expect(late.files().length).toBe(2);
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

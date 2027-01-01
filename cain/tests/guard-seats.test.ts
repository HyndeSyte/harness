// The usage guard looks at the seats a review needs, and a hold by the per-review limit that can never clear is final
// at once. Made-up briefs, seats and spend; nothing is sent anywhere.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, guard, guardLines, monthOf, onlySeats, seatSpare, seatsLeft, type Settings } from "../rootfs/opt/cain/guard.ts";
import { SHIP_REPO } from "../rootfs/opt/cain/link/shipgate.ts";
import type { PlanReading } from "../rootfs/opt/cain/plan-usage.ts";
import { SeatError, estimate, newReview, outbound, relayLine, seatsToGuard, waitLine, type Brief, type SeatName } from "../rootfs/opt/cain/review/core.ts";
import { MODELS } from "../rootfs/opt/cain/review/models.ts";
import { JOB } from "../rootfs/opt/cain/review/picker.ts";
import { DEFAULTS, Runner, loadReview, maxOutFor, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { SeatFn } from "../rootfs/opt/cain/review/seats/common.ts";
import type { TrialFn } from "../rootfs/opt/cain/review/seats/router.ts";
import { readModels } from "../rootfs/opt/cain/review/vendors.ts";
import { rig as linkRig } from "./link-rig";

const NOW = new Date("2026-11-21T15:00:00Z"), PR = `https://github.com/${SHIP_REPO}/pull/40`, HOUR = 3_600_000;
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const plan = (fraction: number | null = 0.1): PlanReading => ({ fraction, at: NOW.toISOString(), reason: "test", tokens_week: 1, files: 1 });
const brief = (over: Partial<Brief> = {}): Brief => ({ id: "g-1", topic: "Plan", question: "Sound?", body: "A made-up plan.",
  needs_facts: false, consequential: false, pr: PR, label: "other", ...over });
const CAPS = { ...DEFAULTS.caps, gemini: 10, perplexity: 4, claude: 30, openaiRuns: 200, router: 5 };
// The share of each seat's cap already used, as the spend file has it.
const used = (of: Partial<Record<SeatName | "router", number | string>>) => JSON.stringify({ "2026-11": Object.fromEntries(Object.entries(of).map(([s, x]) =>
  [s, s === "openai" ? { usd: 0, runs: typeof x === "number" ? x * 200 : x, findings: 0, searches: 0 } : { usd: typeof x === "number" ? x * (CAPS as any)[s] : x, runs: 1, findings: 0, searches: 0 }])) });

function rig(o: { over?: Partial<RunnerConfig>; seats?: Partial<Record<SeatName, SeatFn>>; trial?: TrialFn; fraction?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "guard-seats-")); dirs.push(dir);
  const cfg: RunnerConfig = { ...DEFAULTS, caps: CAPS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "rq"), relayFile: join(dir, "relay"), roundsFile: join(dir, "rounds.json"), roundCap: 3,
    settingsFile: join(dir, "settings.json"), guardLog: join(dir, "guard.log"), trialGraceS: 0.5, ...o.over };
  writeFileSync(cfg.termsFile, "Acme Corp\n");
  const calls: string[] = [], down: Partial<Record<SeatName, any>> = {};
  let clock = NOW;
  const seat = (s: SeatName): SeatFn => async (i) => { calls.push(s); return o.seats?.[s] ? o.seats[s]!(i) : { verdict: "approve", findings: [], model: "test-model", cost_usd: 0.01 }; };
  const start = () => new Runner(cfg, { seats: { openai: seat("openai"), gemini: seat("gemini"), perplexity: seat("perplexity"), claude: seat("claude") }, trial: o.trial,
    now: () => clock, rand: () => 0.5, log: () => {}, plan: () => plan(o.fraction), unavailable: (s) => down[s] ?? null }), runner = start();
  runner.writeSettings();
  return { cfg, runner, start, calls, down, later: (ms: number) => { clock = new Date(clock.getTime() + ms); },
    spend: (of: Parameters<typeof used>[0]) => writeFileSync(cfg.spendFile, used(of)),
    put: (b: Partial<Brief> = {}, set: any = {}) => { const r = Object.assign(newReview(brief(b), clock, 24, set.round_kind), set); saveReview(cfg.queueDir, r); return r; },
    get: (id = "g-1") => loadReview(cfg.queueDir, id)!,
    relay: () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8") : "" };
}
// Round 1 goes in while all is well, then the spend is set, then round 2 asks.
const second = (of: Parameters<typeof used>[0], b: Partial<Brief> = {}, o: Parameters<typeof rig>[0] = {}) => {
  const t = rig(o);
  expect(t.runner.admitAndQueue(brief({ ...b, id: "g-0", label: "core" }))).toBeNull();
  t.spend(of);
  return { t, why: t.runner.admitAndQueue(brief({ ...b, id: "g-2" })) };
};

describe("the usage guard looks at the seats a review needs", () => {
  test("a fix-only round without Gemini goes while Gemini is low; one that uses Gemini is still refused", () => {
    const { t, why } = second({ gemini: 0.97 });
    expect(why).toBeNull();
    expect(t.get("g-2")).toMatchObject({ round: 2, round_kind: "fixes" });
    expect(t.get("g-2").seats.map((s) => s.seat)).not.toContain("gemini");
    for (const b of [{ consequential: true }, { seats: ["openai", "gemini"] as SeatName[] }]) {
      const held = second({ gemini: 0.97 }, b);
      expect(held.why).toContain("Gemini has 3% of its monthly cap left");
      expect(held.t.get("g-2")).toBeNull();
    }
    const first = rig(); first.spend({ gemini: 0.97 });
    expect(first.runner.admitAndQueue(brief())).toContain("Gemini has 3%");              // a first round reads with Gemini
  });

  test("a low seat it does need refuses, and so do spend that can't be read, Claude (who stands in) and the plan", () => {
    expect(second({ openai: 0.9 }).why).toContain("OpenAI has 10%");
    expect(second({ claude: 0.9 }).why).toContain("Claude has 10%");
    expect(second({ openai: "x" }).why).toContain("OpenAI has an unknown share");
    expect(second({ gemini: "x" }).why).toBeNull();
    expect(second({ perplexity: 0.9 }).why).toBeNull();
    expect(second({ perplexity: 0.9 }, { needs_facts: true }).why).toContain("Perplexity has 10%");
    const low = rig({ fraction: 0.9 });
    expect(low.runner.admitAndQueue(brief())).toContain("the plan has 10%");
    const t = rig(); writeFileSync(t.cfg.spendFile, "{");
    expect(t.runner.admitAndQueue(brief({ seats: ["openai"] }))).toContain("spend file can't be read");
  });

  test("no seats named, or one the guard doesn't know, is every seat; Builds name none", () => {
    const r = { plan: plan(), floor: 25, seats: [{ seat: "openai", left: 0.9 }, { seat: "gemini", left: 0.03 }] };
    expect(decide("other", onlySeats(r, ["openai", "claude"]), NOW)).toEqual({ ok: true });
    for (const named of [undefined, [], ["openai", "grok"]]) expect(decide("other", onlySeats(r, named), NOW)).toMatchObject({ ok: false, floor: "seat gemini" });
    expect(seatsToGuard(brief(), "fixes")).toEqual(["openai", "claude"]);
    expect(seatsToGuard(brief({ seats: ["openai"] }))).toEqual(["openai", "claude"]);
    expect(seatsToGuard(brief({ consequential: true }), "fixes")).toEqual(["openai", "gemini", "claude"]);
    const caps = { format: 1, written_at: "", round_cap: 3, reserve_percent: 25, caps: CAPS, review_limit: 1.5 } as Settings;
    expect(seatsLeft(JSON.parse(used({ gemini: "x" })), caps, "2026-11").seats!.find((s) => s.seat === "gemini")!.left).toBeNull();
    const line = guardLines(r, NOW)[1];
    expect(line).toContain("other work is held (seat gemini), except a review that doesn't need a seat named here;");
    expect(guardLines({ ...r, plan: plan(0.9) }, NOW)[1]).toContain("other work is held (plan);");
  });

  test("a spend file that isn't as the runner writes it is unknown spend; none yet, or no row yet, is no spend", () => {
    const t = rig(), o = { settingsFile: t.cfg.settingsFile!, spendFile: t.cfg.spendFile, tz: t.cfg.tz, now: NOW, plan: () => plan() };
    const row = (gemini: unknown) => JSON.stringify({ "2026-11": { gemini } });
    const look = () => [seatSpare("gemini", o), guard("other", "a", { ...o, seats: ["gemini"] }).ok];
    expect(look()).toEqual([true, true]);                                                  // no file yet
    for (const ok of ["{}", '{"2026-10":null}', '{"2026-11":{}}', row({ usd: 1, runs: 1 })]) { writeFileSync(o.spendFile, ok); expect([ok, ...look()]).toEqual([ok, true, true]); }
    for (const bad of ["null", "[]", "5", '"x"', "", '{"2026-11":null}', '{"2026-11":[]}', '{"2026-11":3}', row(null), row([]), row(0), row({}), row({ usd: null }), row({ usd: "0" }), row({ usd: [] })]) {
      writeFileSync(o.spendFile, bad); expect([bad, ...look()]).toEqual([bad, false, false]);
    }
  });

  test("Gemini doesn't step in for OpenAI while it is low: Claude does, and it doesn't count", async () => {
    for (const [label, share, who] of [["other", 0.97, "claude"], ["other", "x", null], ["other", 0.5, "gemini"], ["core", 0.97, "gemini"]] as const) {
      const t = rig(); t.spend({ gemini: share });
      t.down.openai = { kind: "auth", detail: "signed out" };
      t.put({ label }, { round_kind: "fixes", round: 2, earlier: [] });
      await t.runner.tick();
      if (!who) { expect(t.calls).toEqual([]); continue; }                          // an amount that can't be read: nothing paid goes
      expect(t.calls).toContain(who);
      expect(t.calls.includes("gemini")).toBe(who === "gemini");
      expect(t.get().seats.some((s) => s.stands_in_for === "openai")).toBe(who === "claude");
    }
  });

  test("review.sh submit itself: the fix-only round goes in while Gemini is low, and is refused while OpenAI is", () => {
    const t = second({}).t, dir = join(t.cfg.queueDir, ".."), home = join(dir, "home"), inbox = join(dir, "in"), now = new Date(), f = join(dir, "brief.json");
    mkdirSync(home); mkdirSync(inbox);
    writeFileSync(join(home, "plan-usage.json"), JSON.stringify({ used_percentage: 10, resets_at: Math.floor(now.getTime() / 1000) + 86_400, at: now.toISOString() }));
    writeFileSync(f, JSON.stringify(brief({ id: "g-3" })));
    const submit = (of: Parameters<typeof used>[0]) => {
      writeFileSync(t.cfg.spendFile, used(of).replace("2026-11", monthOf(now, t.cfg.tz)));
      return spawnSync(process.execPath, [join(import.meta.dir, "../rootfs/opt/cain/review/cli.ts"), "submit", f], { encoding: "utf8", env: { ...process.env,
        REVIEW_QUEUE: t.cfg.queueDir, REVIEW_INBOX: inbox, REVIEW_TERMS: t.cfg.termsFile, REVIEW_SPEND: t.cfg.spendFile, REVIEW_ROUNDS: t.cfg.roundsFile,
        REVIEW_SETTINGS: t.cfg.settingsFile!, REVIEW_GUARD_LOG: t.cfg.guardLog!, CAIN_TRUST: join(dir, "trust"), CAIN_STOP: join(dir, "trust", "stop.json"),
        CAIN_HOME: home, CAIN_PLAN_UID: String(process.getuid?.() ?? 0), CAIN_TEST_MODE: "1" } });
    };
    const no = submit({ openai: 0.9, gemini: 0.97 });
    expect(no.stderr).toContain("OpenAI has 10% of its monthly cap left, below");           // and Gemini isn't named
    expect(no.status).toBe(3);
    expect(readdirSync(inbox)).toEqual([]);
    const go = submit({ gemini: 0.97 });
    expect([go.status, go.stdout.trim()]).toEqual([0, "g-3"]);
  });

  test("the trial reviewer is left out while it is low, and holds nothing", async () => {
    for (const [share, asked] of [[0.9, 0], [0.5, 1]] as const) {
      let n = 0;
      const t = rig({ trial: async (i) => { i.hold(0.01); n++; return { verdict: "approve", findings: [], model: "m", cost_usd: 0.01 } as any; } });
      t.spend({ router: share });
      expect(t.runner.admitAndQueue(brief({ head: "a".repeat(40) }))).toBeNull();
      await t.runner.tick();
      expect(n).toBe(asked);
      expect(t.get().status).toBe("done");
    }
  });

  test("the link words the same refusal, and naming fewer seats never makes it pass", () => {
    const t = rig(), lines: string[] = [], r = linkRig();
    const o = { settingsFile: t.cfg.settingsFile!, spendFile: t.cfg.spendFile, tz: "America/New_York", now: NOW, plan: () => plan() };
    Object.assign((r.link as any).d, { guardHold: (label: any, what: string, seats?: string[]) => guard(label, what, { ...o, seats }), holdLog: (l: string) => { lines.push(l); } });
    const ask = (b: any) => (r.link as any).guardHoldFor({ label: "other", ...b });
    t.spend({ gemini: 0.97, openai: 0.9 });
    const why = (guard("other", "a", { ...o, seats: ["openai", "claude"] }) as any).why;
    expect(ask({ what: "a", seats: ["openai", "claude"] })).toEqual({ status: "held", why });      // as review.sh said it
    expect(why).not.toContain("Gemini");
    t.spend({ gemini: 0.97 });
    for (const [i, seats] of [["openai", "claude"], [], "openai"].entries())
      expect(ask({ what: `b${i}`, seats })).toMatchObject({ status: "held", why: expect.stringContaining("Gemini has 3%") });
    expect(ask({ what: "c", kind: "build", seats: ["openai"] }).status).toBe("held");
    expect(lines).toHaveLength(5);
    t.spend({});
    expect(ask({ what: "d", seats: ["openai"] })).toEqual({ status: "passes" });
  });
});

describe("a hold by the per-review limit that can't clear is final at once", () => {
  const LIMIT = 1.5, full = brief({ consequential: true, label: "core" });
  const worst = estimate("gemini", MODELS.gemini.consequential.model, outbound(full), maxOutFor(DEFAULTS, "gemini"), "2026-11-21");
  // What the review has spent before OpenAI answers leaves no room for Gemini's call.
  const spentRig = (o: Parameters<typeof rig>[0] = {}, set: any = {}) => { const t = rig(o); t.put(full, { cost_usd: LIMIT - 0.0001, ...set }); return t; };

  test("the review ends in the same look with the answers it has, never as complete, and Gemini isn't asked again", async () => {
    expect(worst).toBeGreaterThan(0.0001);
    const t = spentRig();
    await t.runner.tick();
    const r = t.get(), g = r.seats.find((s) => s.seat === "gemini")!;
    expect(r.status).toBe("incomplete");
    expect(g).toMatchObject({ state: "blocked", over_limit: true, error: { kind: "cap", detail: "over the per-review limit of $1.5" } });
    expect(g.next_at).toBeUndefined();
    expect(t.calls.filter((c) => c === "gemini")).toHaveLength(0);
    expect(relayLine(r)).toContain("got 1 within the per-review cost limit, so the decision waits.");
    t.later(2 * HOUR); await t.runner.tick();
    expect(t.calls.filter((c) => c === "openai")).toHaveLength(1);
    expect(t.get().status).toBe("incomplete");
  });

  test("the monthly cap still waits and is asked again; with both limits reached the review's own one is final", async () => {
    const t = rig(); t.spend({ gemini: 1 }); t.put(full);
    await t.runner.tick();
    expect(t.get().status).toBe("waiting for seats");
    expect(t.get().seats.find((s) => s.seat === "gemini")).toMatchObject({ error: { detail: expect.stringContaining("the monthly cap") }, next_at: expect.any(String) });
    t.spend({}); t.later(HOUR + 1000); await t.runner.tick();                      // it cleared, and the review is whole
    expect(t.get().status).toBe("done");
    const both = rig(); both.spend({ gemini: 1 }); both.put(full, { cost_usd: LIMIT - 0.0001 });
    await both.runner.tick();
    expect(both.get().status).toBe("incomplete");
  });

  test("calls still out that push it over are waited for, not counted: it goes once they cost less", async () => {
    // Claude's call goes first here; beside its worst case Gemini's doesn't fit, and beside its real cost it does.
    const claude = estimate("claude", MODELS.claude.consequential.model, outbound(full), maxOutFor(DEFAULTS, "claude"), "2026-11-21");
    const t = rig({ over: { reviewLimit: Math.max(worst, claude) * 1.1 } }), r = t.put(full);
    r.seats.reverse(); saveReview(t.cfg.queueDir, r);
    const held: string[] = [], check = t.runner.capCheck.bind(t.runner);
    t.runner.capCheck = (...a: Parameters<typeof check>) => { const v = check(...a); if (a[6] && v) held.push(a[0]); return v; };
    await t.runner.tick();
    expect(held).toContain("gemini");                                              // it really was held by the other call
    expect(t.get().seats.some((s) => s.over_limit)).toBe(false);
    expect(t.calls).toContain("gemini");
    expect(t.get().status).toBe("done");
  });

  test("a cheaper approved model that would fit keeps the hold from being final: the month's cap or an unread list can clear", async () => {
    // A model the code has no price for counts as a dear one; gemini-helium's price is known, and low.
    const model = (id: string) => ({ name: id.toUpperCase(), vendor: "gemini", family: "google", route: "gemini-api", id, status: "use", read_on: "2026-11-20",
      efforts: ["high"], prices: [{ in: 1, out: 1 }] });
    for (const [cheaper, ids, spent, final] of [["gemini-helium", true, 1, false], ["gemini-helium", false, 0, false], ["gemini-other", true, 0, true], ["gemini-other", false, 0, true]] as const) {
      const t = rig({ over: { reviewLimit: 0.5 } }), dir = t.cfg.queueDir.slice(0, -1), models = [model("gemini-dear"), model(cheaper)];
      t.cfg.modelsFile = join(dir, "models.json"); t.cfg.modelsState = join(dir, "state.json");
      writeFileSync(t.cfg.modelsFile, JSON.stringify({ format: 1, read_on: "2026-11-20", models, sets: { [JOB.consequential]: models.map((m) => ({ model: m.name })) } }));
      writeFileSync(t.cfg.modelsState, JSON.stringify({ format: 1, told: [], notes: [], vendors: ids ? { gemini: { ids: models.map((m) => m.id) } } : {} }));
      t.spend({ gemini: spent }); t.put(full);
      expect(readModels(t.cfg.modelsFile)!.sets[JOB.consequential]).toHaveLength(2);
      await t.runner.tick();
      expect(t.calls).not.toContain("gemini");
      expect(t.get().status).toBe(final ? "incomplete" : "waiting for seats");
    }
  });

  test("a model briefly off its vendor's list, or a list of models that can't be read, keeps the hold from being final", async () => {
    const model = (id: string) => ({ name: id.toUpperCase(), vendor: "gemini", family: "google", route: "gemini-api", id, status: "use", read_on: "2026-11-20",
      efforts: ["high"], prices: [{ in: 1, out: 1 }] });
    for (const brief of ["model", "list"]) {
      const t = rig({ over: { reviewLimit: 0.5 } }), dir = join(t.cfg.queueDir, ".."), models = [model("gemini-dear"), model("gemini-helium")];
      t.cfg.modelsFile = join(dir, "models.json"); t.cfg.modelsState = join(dir, "state.json");
      const set = (all: boolean) => {
        writeFileSync(t.cfg.modelsFile!, all || brief === "model" ? JSON.stringify({ format: 1, read_on: "2026-11-20", models, sets: { [JOB.consequential]: models.map((m) => ({ model: m.name })) } }) : "{");
        writeFileSync(t.cfg.modelsState!, JSON.stringify({ format: 1, told: [], notes: [], vendors: { gemini: { ids: [MODELS.gemini.consequential.model, "gemini-dear", ...(all ? ["gemini-helium"] : [])] } } }));
      };
      set(false); t.put(full);
      await t.runner.tick();
      expect(t.calls).not.toContain("gemini");
      expect([brief, t.get().status]).toEqual([brief, "waiting for seats"]);
      set(true); t.later(HOUR + 1000); await t.runner.tick();                      // back: it answers, and the review is whole
      expect(t.calls).toContain("gemini");
      expect(t.get().status).toBe("done");
    }
  });

  test("a cheaper model marked not connected, or one that refused this review, doesn't keep the hold open", async () => {
    const model = (id: string, more = {}) => ({ name: id.toUpperCase(), vendor: "gemini", family: "google", route: "gemini-api", id, status: "use", read_on: "2026-11-20",
      efforts: ["high"], prices: [{ in: 1, out: 1 }], ...more });
    for (const mark of ["none", "not connected", "refused"]) {
      const t = rig({ over: { reviewLimit: 0.5 }, seats: mark === "refused" ? { gemini: async () => { throw new SeatError("refused", "no"); } } : {} }), dir = join(t.cfg.queueDir, "..");
      const models = [model("gemini-dear"), model("gemini-helium", mark === "not connected" ? { route: "none", status: mark } : {})];
      t.cfg.modelsFile = join(dir, "models.json"); t.cfg.modelsState = join(dir, "state.json");
      writeFileSync(t.cfg.modelsFile, JSON.stringify({ format: 1, read_on: "2026-11-20", models, sets: { [JOB.consequential]: models.map((m) => ({ model: m.name })) } }));
      writeFileSync(t.cfg.modelsState, JSON.stringify({ format: 1, told: [], notes: [], vendors: { gemini: { ids: [MODELS.gemini.consequential.model, "gemini-dear", "gemini-helium"] } } }));
      t.put(full);
      await t.runner.tick();
      if (mark === "refused") {                                                    // it was asked and said no: kept with the review, over a restart
        expect([t.calls.filter((c) => c === "gemini").length, t.get().status]).toEqual([1, "waiting for seats"]);
        t.calls.length = 0; t.later(HOUR + 1000); await t.start().tick();
      }
      const fits = mark === "none";                                                // with no mark it fits, so only the mark decides
      expect([mark, t.get().status, t.calls.includes("gemini")]).toEqual([mark, fits ? "done" : "incomplete", fits]);
      if (fits) continue;
      expect(t.get().seats[1]).toMatchObject({ seat: "gemini", state: mark === "refused" ? "substituted" : "blocked", over_limit: true });
      if (mark === "refused") expect(t.get().seats[1].skip).toEqual(["gemini-helium"]);
    }
  });

  test("a seat asked again hourly reads as running while its call is out: the review ends only once its answer and cost are in", async () => {
    let answer = () => {};
    const t = rig({ seats: { openai: () => new Promise((ok) => { answer = () => ok({ verdict: "approve", findings: [], model: "m", cost_usd: 0.02 }); }) } });
    const r = t.put(full, { cost_usd: LIMIT - 0.0001, status: "waiting for seats" }), next_at = NOW.toISOString();
    Object.assign(r.seats[0], { state: "failed", attempts: 1, error: { kind: "auth", detail: "d", fix: "f" }, next_at });
    Object.assign(r.seats[1], { state: "blocked", error: { kind: "cap", detail: "the monthly cap", fix: "f" }, next_at });
    saveReview(t.cfg.queueDir, r);
    let over = false;
    const tick = t.runner.tick().then(() => { over = true; });
    await new Promise((ok) => setTimeout(ok, 50));
    expect(t.calls).toEqual(["openai"]);
    expect(over).toBe(false);
    expect(t.get().status).toBe("running");
    expect(t.get().seats[0]).toMatchObject({ seat: "openai", state: "running" });
    answer(); await tick;
    const end = t.get();
    expect(end.status).toBe("incomplete");
    expect(end.seats[0]).toMatchObject({ state: "done", verdict: "approve", cost_usd: 0.02 });
    expect(end.seats[1]).toMatchObject({ state: "blocked", over_limit: true });
    expect(end.cost_usd).toBeCloseTo(LIMIT - 0.0001 + 0.02, 6);
    expect(t.relay()).toContain("got 1 within the per-review cost limit");
  });

  test("a review an older version left waiting on the limit ends at its next try", async () => {
    const t = rig(), at = new Date(NOW.getTime() + HOUR).toISOString();
    const r = t.put(full, { cost_usd: LIMIT - 0.0001, status: "waiting for seats" });
    Object.assign(r.seats[0], { state: "done", verdict: "approve", findings: [], attempts: 1 });
    Object.assign(r.seats[1], { state: "blocked", error: { kind: "cap", detail: "over the per-review limit of $1.5", fix: "f" }, next_at: at });
    saveReview(t.cfg.queueDir, r);
    await t.runner.tick();
    expect(t.get().status).toBe("waiting for seats");
    t.later(HOUR + 1000); await t.runner.tick();
    expect(t.get()).toMatchObject({ status: "incomplete" });
    expect(t.calls).toEqual([]);
  });

  test("the notice for a review with a seat over the limit has its own words: what is still out, and that it then ends incomplete", () => {
    const r = newReview(full, NOW), [openai, gemini, claude] = r.seats;
    Object.assign(gemini, { state: "blocked", over_limit: true, error: { kind: "cap", detail: "d", fix: "f" } });
    const says = (waits: string) => {
      const line = waitLine(r);
      expect(line).toContain(`Gemini is over the per-review cost limit and isn't asked again. ${waits} ends incomplete, with the answers it has.`);
      for (const no of ["goes on by itself", "once the limit allows", "limit raised", "tried again by itself", "No seat can be named"]) expect(line).not.toContain(no);
    };
    claude.state = "done";
    says("It waits only on OpenAI (Codex) (not tried yet, 0 tries); then it");
    // OpenAI held by its month's cap isn't waited for: the review ends when the calls in line are over.
    Object.assign(openai, { state: "blocked", error: { kind: "cap", detail: "d", fix: "f" }, next_at: NOW.toISOString() });
    Object.assign(claude, { state: "running", attempts: 1 });
    says("It waits only on Claude (its call is out); then it");
    claude.state = "done";
    says("It");
  });
});

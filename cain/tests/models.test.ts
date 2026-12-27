// Cain 0.35.33: one table (review/models.ts) says which model and effort each review seat uses in each kind of round.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SEATS, SeatError, newReview, resultJson, seatsFor, verdictsMd, type Brief, type SeatName } from "../rootfs/opt/cain/review/core.ts";
import { MODELS, PRICES, pick, price } from "../rootfs/opt/cain/review/models.ts";
import { DEFAULTS, Runner, loadReview, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { SeatFn, SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import { claudeSeat } from "../rootfs/opt/cain/review/seats/claude.ts";
import { geminiSeat } from "../rootfs/opt/cain/review/seats/gemini.ts";
import { codexModelRefused, codexSeat, type Exec } from "../rootfs/opt/cain/review/seats/openai.ts";
import { perplexitySeat } from "../rootfs/opt/cain/review/seats/perplexity.ts";

const REVIEW = join(import.meta.dir, "../rootfs/opt/cain/review");
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "models-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const brief = (over: Partial<Brief> = {}): Brief => ({ id: "m-1", topic: "Plan", question: "Sound?", body: "A plan.", needs_facts: false, consequential: false, ...over });
const input = (over: Partial<SeatInput> = {}): SeatInput => ({ brief: brief(), role: "reviewer", signal: AbortSignal.timeout(5_000), maxOutputTokens: 1000, day: "2026-12-27", ...over });
const later = { ...brief(), round_kind: "fixes" as const, earlier: [] };
const ok = '{"verdict":"approve","findings":[]}';

describe("the table", () => {
  test("no other review file names a model", () => {
    const named = (readdirSync(REVIEW, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts") && f !== "models.ts")
      .filter((f) => /\b(gpt-\d|o\d-|gemini-\d|claude-(opus|sonnet|haiku|fable)|sonar-|perplexity\/)/.test(readFileSync(join(REVIEW, f), "utf8")));
    expect(named).toEqual([]);
  });
  test("every model in it has a price, and an unknown one is dear, never free", () => {
    for (const s of SEATS) for (const p of Object.values(MODELS[s])) {
      expect(Object.keys(PRICES)).toContain(p.model);
      if (s !== "openai") expect(price(p.model, "2027-01-02").out).toBeGreaterThan(0);
    }
    expect(price("some-new-model", "2027-01-02").out).toBe(50);
    expect(price(MODELS.gemini.first.model, "2027-01-01").out).toBe(7.5);
  });
  test("who runs, by round", () => {
    const seats = (b: Brief, kind?: "full" | "fixes") => seatsFor(b, kind).map((s) => s.seat);
    expect(seats(brief())).toEqual(["openai", "gemini", "claude"]);
    expect(seats(brief(), "fixes")).toEqual(["openai", "claude"]);
    expect(seats(brief({ needs_facts: true }), "fixes")).toEqual(["openai", "perplexity", "claude"]);
    // Costly to undo: both outside judges, in every round. Named seats are kept.
    expect(seats(brief({ consequential: true }), "fixes")).toEqual(["openai", "gemini", "claude"]);
    expect(seats(brief({ seats: ["claude"], consequential: true }), "fixes")).toEqual(["openai", "gemini", "claude"]);
    expect(seats(brief({ seats: ["gemini", "claude"] }), "fixes")).toEqual(["gemini", "claude"]);
  });
  test("a costly-to-undo fix round gets the consequential row", () => {
    const b = { consequential: true, round_kind: "fixes" };
    expect(pick("openai", b)).toBe(MODELS.openai.consequential);
    expect(pick("openai", b).effort).toBe("high");
    expect(pick("claude", b).effort).toBe("high");
    expect(pick("claude", { ...b, consequential: false })).toMatchObject({ model: MODELS.claude.first.model, effort: "medium" });
  });
});

describe("what each seat sends", () => {
  test("the row's model and effort, in each service's own words", async () => {
    let url = "", body: any;
    const fetch = (reply: any) => async (u: string, i: RequestInit) => { url = u; body = JSON.parse(String(i.body)); return Response.json(reply); };
    await claudeSeat({ key: "k", fetch: fetch({ stop_reason: "end_turn", content: [{ type: "text", text: ok }] }) })(input({ brief: later }));
    expect(body).toMatchObject({ model: MODELS.claude.later.model, output_config: { effort: "medium", format: { type: "json_schema" } } });
    await geminiSeat({ key: "k", fetch: fetch({ candidates: [{ content: { parts: [{ text: ok }] }, finishReason: "STOP" }] }) })(input({ brief: brief({ consequential: true }) }));
    expect(url).toContain(`/${MODELS.gemini.consequential.model}:`);
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
    await perplexitySeat({ key: "k", fetch: fetch({ output_text: ok }) })(input());
    expect(body).toMatchObject({ model: MODELS.perplexity.first.model, reasoning: { effort: "low" } });
  });

  const REFUSED = "The model is not supported when using Codex with a ChatGPT account.";
  const codex = (run: (cmd: string[]) => { code: number; stdout?: string; stderr?: string }) => {
    const home = tmp(), cmds: string[][] = [];
    writeFileSync(join(home, "auth.json"), "{}");
    const exec: Exec = async (c) => { cmds.push(c); writeFileSync(c[c.indexOf("-o") + 1], ok); return { stdout: "", stderr: "", ...run(c) }; };
    return { seat: codexSeat({ home, exec }), cmds };
  };
  const failed = (message: string) => ({ code: 1, stdout: JSON.stringify({ type: "turn.failed", error: { message } }) });

  test("Codex is given the model and the effort; one it was moved to is named", async () => {
    const c = codex(() => ({ code: 0, stdout: JSON.stringify({ type: "item.completed", item: { type: "error", message: "model rerouted: a -> gpt-x (Busy)" } }) }));
    const a = await c.seat(input({ brief: later }));
    expect(c.cmds[0][c.cmds[0].indexOf("-m") + 1]).toBe(MODELS.openai.later.model);
    expect(c.cmds[0]).toContain('model_reasoning_effort="medium"');
    expect(a.model).toBe(`${MODELS.openai.later.model} (answered as gpt-x)`);
  });
  test("a model the plan refuses runs once more on Codex's default, and says so, failed or not", async () => {
    const note = `Codex default model (${MODELS.openai.first.model} was refused)`;
    const c = codex((cmd) => (cmd.includes("-m") ? failed(REFUSED) : { code: 0 }));
    expect((await c.seat(input())).model).toBe(note);
    expect(c.cmds).toHaveLength(2);
    expect(c.cmds[1]).not.toContain("-m");
    const both = codex(() => failed(REFUSED));
    await expect(both.seat(input())).rejects.toMatchObject({ kind: "transient", model: note });
    expect(both.cmds).toHaveLength(2);
  });
  test("a usage limit, a sign-in failure or a busy model is not a refusal", async () => {
    for (const m of ["You've hit your usage limit. Switch to another model now", "401 Unauthorized: this model is not available", "Selected model is at capacity. Please try a different model."])
      expect(codexModelRefused(m)).toBe(false);
    for (const m of [REFUSED, "The 'gpt-9.9-x' model requires a newer version of Codex.", "The model `gpt-9.9` does not exist or you do not have access to it."])
      expect(codexModelRefused(m)).toBe(true);
    const c = codex(() => failed("You've hit your usage limit."));
    await expect(c.seat(input())).rejects.toMatchObject({ kind: "quota" });
    expect(c.cmds).toHaveLength(1);
  });
});

describe("the runner", () => {
  const says: SeatFn = async () => ({ verdict: "approve", findings: [], model: "answered", cost_usd: 0.01 });
  const down = (kind: any): SeatFn => async () => { throw new SeatError(kind, "down"); };
  async function run(seats: Partial<Record<SeatName, SeatFn>>, over: Partial<Brief> = {}, kind: "full" | "fixes" = "fixes") {
    const dir = tmp();
    const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
      termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "rq"), relayFile: join(dir, "relay") };
    writeFileSync(cfg.termsFile, "Acme Corp\n");
    let clock = new Date("2026-12-27T15:00:00Z");
    const runner = new Runner(cfg, { seats, now: () => clock, rand: () => 0.5, log: () => {} });
    const r = newReview(brief(over), clock, 24, kind);
    if (kind === "fixes") Object.assign(r, { round_kind: kind, round: 2, earlier: [] });
    saveReview(cfg.queueDir, r);
    for (let i = 0; i < 4; i++) { await runner.tick(); clock = new Date(clock.getTime() + 40 * 60_000); }
    const done = loadReview(cfg.queueDir, r.id)!;
    return { r: done, keys: done.seats.map((s) => `${s.key}:${s.state}`), result: JSON.parse(resultJson(done)) };
  }

  test("a later round with OpenAI out of quota: Gemini answers as itself, and no second Claude", async () => {
    const t = await run({ openai: down("quota"), gemini: says, claude: says });
    expect(t.keys).toEqual(["openai:substituted", "claude:done", "gemini:done"]);
    expect(t.result.independent).toEqual(["gemini"]);
  });
  test("Gemini down too, or with no key: Claude stands in, once", async () => {
    expect((await run({ openai: down("quota"), gemini: down("credit"), claude: says })).keys)
      .toEqual(["openai:substituted", "claude:done", "gemini:substituted", "claude-for-gemini:done"]);
    expect((await run({ openai: down("quota"), claude: says })).keys).toEqual(["openai:substituted", "claude:done", "claude-for-openai:done"]);
  });
  test("OpenAI well: Gemini isn't called. A first round, or a brief that names its seats, is as before", async () => {
    expect((await run({ openai: says, gemini: says, claude: says })).keys).toEqual(["openai:done", "claude:done"]);
    expect((await run({ openai: down("quota"), gemini: says, claude: says }, {}, "full")).keys)
      .toEqual(["openai:substituted", "gemini:done", "claude:done", "claude-for-openai:done"]);
    expect((await run({ openai: down("quota"), gemini: says, claude: says }, { seats: ["openai"] })).keys).toEqual(["openai:substituted", "claude-for-openai:done"]);
  });
  test("the result names each seat's model and effort, on a failure too; a seat never sent names none", async () => {
    const t = await run({ openai: async () => { throw new SeatError("refused", "no", 0, "the default"); }, gemini: down("refused"), claude: says }, { needs_facts: true }, "full");
    const by = (k: string) => { const s = t.result.seats.find((x: any) => x.key === k); return [s.model, s.effort]; };
    expect(by("openai")).toEqual(["the default", "high"]);
    expect(by("gemini")).toEqual([MODELS.gemini.first.model, "low"]);
    expect(by("claude")).toEqual(["answered", "high"]);
    expect(by("perplexity")).toEqual([undefined, undefined]);
    expect(verdictsMd(t.r)).toContain("| answered, high |");
  });
});

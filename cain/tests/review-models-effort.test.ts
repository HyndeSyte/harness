// Reasoning effort per review (a consequential brief runs every seat that has a setting at high effort)
// and the monthly model check (runner.ts modelCheck, review/models.ts).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS, newReview, outbound, type Brief, type SeatName } from "../rootfs/opt/cain/review/core.ts";
import { DEFAULTS, Runner, loadReview, modelsFileOf, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { familyOf, modelNotes } from "../rootfs/opt/cain/review/models.ts";
import type { Fetch, ListModels, ModelInfo, SeatAnswer, SeatFn, SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import { claudeModels, claudeSeat } from "../rootfs/opt/cain/review/seats/claude.ts";
import { geminiModels, geminiSeat } from "../rootfs/opt/cain/review/seats/gemini.ts";
import { perplexityModels, perplexitySeat } from "../rootfs/opt/cain/review/seats/perplexity.ts";
import { codexSeat, type Exec } from "../rootfs/opt/cain/review/seats/openai.ts";

const KEY = "test-key-0123456789abcdef";
const ok = '{"verdict":"approve","findings":[]}';
const brief = (over: Partial<Brief> = {}): Brief => ({
  id: "2026-11-29-effort", topic: "Storage plan", question: "Is this plan sound?", body: "Move the backups to a second disk.",
  needs_facts: false, consequential: false, ...over,
});
const input = (over: Partial<SeatInput> & { b?: Partial<Brief> } = {}): SeatInput => {
  const { b, ...rest } = over;
  return { brief: outbound(brief(b)), role: "reviewer", signal: AbortSignal.timeout(5_000), maxOutputTokens: 1000, day: "2026-11-29", ...rest };
};
// A fake fetch that keeps each request and answers from a function.
function fakeFetch(answer: (url: string, body: any) => unknown) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: any }[] = [];
  const f: Fetch = async (url, init) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ url, method: String(init.method), headers: init.headers as Record<string, string>, body });
    const a = answer(url, body);
    return a instanceof Response ? a : Response.json(a);
  };
  return Object.assign(f, { calls });
}

describe("effort per review: each seat's request", () => {
  const claudeOk = { model: "claude-opus-5-5", stop_reason: "end_turn", content: [{ type: "text", text: ok }], usage: { input_tokens: 10, output_tokens: 10 } };

  test("Claude: adaptive thinking at high effort only for a consequential brief, the JSON format kept", async () => {
    const f = fakeFetch(() => claudeOk);
    await claudeSeat({ key: KEY, fetch: f })(input({ b: { consequential: true } }));
    expect(f.calls[0].body.thinking).toEqual({ type: "adaptive" });
    expect(f.calls[0].body.output_config.effort).toBe("high");
    expect(f.calls[0].body.output_config.format.type).toBe("json_schema");
    await claudeSeat({ key: KEY, fetch: f })(input());
    expect(f.calls[1].body.thinking).toBeUndefined();
    expect(f.calls[1].body.output_config).toEqual({ format: expect.anything() });
    expect(JSON.stringify(f.calls[1].body)).not.toContain("effort");
    // The nightly self-test keeps the default, whatever the brief says.
    await claudeSeat({ key: KEY, fetch: f })(input({ b: { consequential: true }, selftest: true }));
    expect(JSON.stringify(f.calls[2].body)).not.toContain("effort");
  });

  test("Claude with search: effort without the JSON format (citations don't mix with it)", async () => {
    const f = fakeFetch(() => ({ ...claudeOk, content: [{ type: "text", text: `Checked. ${ok}` }] }));
    await claudeSeat({ key: KEY, fetch: f })(input({ b: { consequential: true, needs_facts: true } }));
    expect(f.calls[0].body.output_config).toEqual({ effort: "high" });
    expect(f.calls[0].body.tools[0].type).toBe("web_search_20250305");
  });

  test("Gemini: thinkingLevel high on the flagship only for a consequential brief", async () => {
    const f = fakeFetch(() => ({ candidates: [{ content: { parts: [{ text: ok }] }, finishReason: "STOP" }], usageMetadata: {} }));
    await geminiSeat({ key: KEY, fetch: f })(input({ b: { consequential: true } }));
    expect(f.calls[0].url).toContain("/models/gemini-4-argon:generateContent");
    expect(f.calls[0].body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "high" });
    expect(f.calls[0].body.generationConfig.responseFormat).toBeTruthy();
    await geminiSeat({ key: KEY, fetch: f })(input());
    expect(f.calls[1].url).toContain("/models/gemini-3.8-flash:generateContent");
    expect(f.calls[1].body.generationConfig.thinkingConfig).toBeUndefined();
    await geminiSeat({ key: KEY, fetch: f })(input({ b: { consequential: true }, selftest: true }));
    expect(f.calls[2].body.generationConfig.thinkingConfig).toBeUndefined();
  });

  test("Codex: -c model_reasoning_effort=\"high\" only for a consequential brief", async () => {
    const home = mkdtempSync(join(tmpdir(), "codex-home-"));
    writeFileSync(join(home, "auth.json"), "{}");
    const cmds: string[][] = [];
    const exec: Exec = async (c) => { cmds.push(c); writeFileSync(c[c.indexOf("-o") + 1], ok); return { code: 0, stdout: "", stderr: "" }; };
    await codexSeat({ home, exec })(input({ b: { consequential: true } }));
    await codexSeat({ home, exec })(input());
    const at = cmds[0].indexOf('model_reasoning_effort="high"');
    expect(at).toBeGreaterThan(0);
    expect(cmds[0][at - 1]).toBe("-c");
    expect(cmds[1].join(" ")).not.toContain("model_reasoning_effort");
  });

  test("Perplexity: no effort setting either way (Sonar has none it documents)", async () => {
    const f = fakeFetch(() => ({ status: "completed", output_text: ok, usage: { cost: { total_cost: 0.001 } } }));
    await perplexitySeat({ key: KEY, fetch: f })(input({ b: { consequential: true }, role: "facts" }));
    await perplexitySeat({ key: KEY, fetch: f })(input({ role: "facts" }));
    expect(Object.keys(f.calls[0].body).sort()).toEqual(Object.keys(f.calls[1].body).sort());
    expect(JSON.stringify(f.calls[0].body)).not.toMatch(/effort|reasoning/);
  });
});

describe("Claude's answer when thinking comes first", () => {
  test("thinking and redacted thinking blocks before the text: the text is the answer", async () => {
    const f = fakeFetch(() => ({ model: "claude-opus-5-5", stop_reason: "end_turn",
      content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "redacted_thinking", data: "x" }, { type: "text", text: ok }],
      usage: { input_tokens: 100, output_tokens: 3000 } }));
    const a = await claudeSeat({ key: KEY, fetch: f })(input({ b: { consequential: true } }));
    expect(a.verdict).toBe("approve");
    expect(a.tokens).toEqual({ input: 100, output: 3000 });      // thinking is billed as output
  });

  test("a note, more thinking, then the JSON: the last text block is taken", async () => {
    const f = fakeFetch(() => ({ model: "claude-opus-5-5", stop_reason: "end_turn",
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Here is the review." }, { type: "thinking", thinking: "" }, { type: "text", text: ok }],
      usage: {} }));
    expect((await claudeSeat({ key: KEY, fetch: f })(input())).verdict).toBe("approve");
  });

  test("a stop at max_tokens is still bad output, and only thinking is no answer", async () => {
    const cut = fakeFetch(() => ({ stop_reason: "max_tokens", content: [{ type: "thinking", thinking: "" }], usage: { output_tokens: 32000 } }));
    await expect(claudeSeat({ key: KEY, fetch: cut })(input({ b: { consequential: true } }))).rejects.toMatchObject({ kind: "bad_output" });
    const none = fakeFetch(() => ({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }], usage: {} }));
    await expect(claudeSeat({ key: KEY, fetch: none })(input())).rejects.toMatchObject({ kind: "bad_output" });
  });
});

// ---- the runner: output caps and the per-review limit ----

function rig(seats: Partial<Record<SeatName, SeatFn>>, over: Partial<RunnerConfig> = {}, listModels: Partial<Record<SeatName, ListModels>> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "review-me-"));
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"), ...over };
  writeFileSync(cfg.termsFile, "# nothing private in this test\nzzzz-not-a-word\n");
  const state = { clock: new Date("2026-11-29T08:00:00Z"), stopped: false };
  const logs: string[] = [];
  const runner = new Runner(cfg, { seats, listModels, now: () => state.clock, rand: () => 0.5, log: (m) => logs.push(m), stopped: () => state.stopped });
  return {
    cfg, runner, logs, state,
    days: (n: number) => { state.clock = new Date(state.clock.getTime() + n * 86_400_000); },
    submit: (b: Brief) => saveReview(cfg.queueDir, newReview(b, state.clock)),
    get: (id: string) => loadReview(cfg.queueDir, id)!,
    relays: () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).text as string) : [],
  };
}
const answerOk = (): SeatAnswer => ({ verdict: "approve", findings: [], model: "m", cost_usd: 0.01 });
const spy = () => { const calls: SeatInput[] = []; const fn: SeatFn = async (i) => { calls.push(i); return answerOk(); }; return Object.assign(fn, { calls }); };

describe("the runner's output caps and the per-review limit", () => {
  test("a consequential brief's calls get the larger cap; any other keeps maxOut", async () => {
    const gemini = spy(), claude = spy(), openai = spy();
    const t = rig({ gemini, claude, openai });
    t.submit(brief({ id: "big-call", consequential: true }));
    t.submit(brief({ id: "small-call" }));
    await t.runner.tick();
    expect(gemini.calls.map((c) => c.maxOutputTokens).sort()).toEqual([DEFAULTS.maxOutHigh!.gemini!, DEFAULTS.maxOut.gemini].sort());
    expect(claude.calls.map((c) => c.maxOutputTokens).sort()).toEqual([DEFAULTS.maxOut.claude, DEFAULTS.maxOutHigh!.claude!].sort());
    expect(claude.calls.find((c) => c.brief.consequential)!.maxOutputTokens).toBe(32_000);
  });

  test("seats run together, so each check counts the others' worst case: the limit holds for the review", async () => {
    const t = rig({ gemini: spy(), claude: spy(), openai: spy() });
    const b = outbound(brief({ consequential: true }));
    const g = t.runner.estFor("gemini", b), c = t.runner.estFor("claude", b);
    // Each fits alone, but not both together: the later seat (Claude) is held, said as the per-review limit.
    const limited = rig({ gemini: spy(), claude: spy(), openai: spy() }, { reviewLimit: Math.max(g, c) + Math.min(g, c) / 2 });
    limited.submit(brief({ id: "two-seats", consequential: true }));
    await limited.runner.tick();
    const r = limited.get("two-seats");
    expect(r.seats.find((s) => s.seat === "gemini")!.state).toBe("done");
    expect(r.seats.find((s) => s.seat === "claude")!.error?.detail).toContain("per-review limit");
  });

  test("at the defaults, a consequential brief at the longest body, with facts, fits with every seat counted together", () => {
    const t = rig({});
    t.state.clock = new Date("2026-12-15T15:00:00Z");     // gemini-4-argon at its later, higher price
    const b = outbound(brief({ consequential: true, needs_facts: true, topic: "t".repeat(LIMITS.topic), question: "q".repeat(LIMITS.question), body: "b".repeat(LIMITS.body) }));
    const total = (["openai", "gemini", "perplexity", "claude"] as SeatName[]).reduce((n, s) => n + t.runner.estFor(s, b), 0);
    expect(total).toBeLessThan(DEFAULTS.reviewLimit);
    expect(t.runner.estFor("claude", b)).toBeGreaterThan(t.runner.estFor("claude", outbound(brief({ needs_facts: true, body: "b".repeat(LIMITS.body) }))));
  });
});

// ---- the monthly model check ----

const listed = (...ids: string[]): ModelInfo[] => ids.map((id) => ({ id }));
function reader(get: () => ModelInfo[] | Error) {
  let n = 0;
  const fn: ListModels = async () => { n++; const g = get(); if (g instanceof Error) throw g; return g; };
  return Object.assign(fn, { count: () => n });
}
const CLAUDE_NOW = ["claude-opus-5-5", "claude-haiku-5-5", "claude-sonnet-5-5"];
const GEMINI_NOW = ["gemini-3.8-flash", "gemini-4-argon", "gemini-3.5-flash-lite", "embedding-002"];

describe("the monthly model check", () => {
  test("families: the version is taken out, the kind kept", () => {
    expect(familyOf("claude", "claude-opus-5-6")).toBe("claude-opus");
    expect(familyOf("claude", "claude-opus-6", "claude-opus")).toBe("claude-opus");
    expect(familyOf("gemini", "gemini-3.9-flash-preview")).toBe(familyOf("gemini", "gemini-3.8-flash"));
    expect(familyOf("gemini", "gemini-3.5-flash-lite")).not.toBe(familyOf("gemini", "gemini-3.8-flash"));
    expect(familyOf("gemini", "gemini-5-argon")).toBe(familyOf("gemini", "gemini-4-argon"));
    expect(familyOf("gemini", "gemini-3.1-pro-preview")).toBe("gemini-pro");
    expect(familyOf("perplexity", "perplexity/sonar-pro")).toBe("perplexity/sonar");
  });

  test("first run: records the lists and says only which pinned model is missing", async () => {
    const claude = reader(() => listed(...CLAUDE_NOW)), gemini = reader(() => listed("gemini-3.8-flash", "gemini-3.9-flash", "gemini-3.5-flash-lite"));
    const t = rig({}, {}, { claude, gemini });
    const line = await t.runner.modelCheck();
    expect(line).toContain("Gemini's pinned model gemini-4-argon is no longer listed, so that seat is at risk");
    expect(line).not.toContain("gemini-3.9-flash");        // nothing counts as new on the first run
    expect(line).not.toContain("Claude");
    expect(line).not.toContain(String.fromCharCode(0x2014));   // no em dash
    expect(t.relays()).toEqual([line!]);
    const kept = JSON.parse(readFileSync(modelsFileOf(t.cfg), "utf8"));
    expect(kept.seats.claude.models).toEqual([...CLAUDE_NOW].sort());
    expect(kept.seats.gemini.models).toContain("gemini-3.9-flash");
    expect(kept.seats.perplexity).toBeUndefined();          // no key, no reader: not checked
  });

  test("first run with every pinned model there says nothing, and the lists are kept", async () => {
    const t = rig({}, {}, { claude: reader(() => listed(...CLAUDE_NOW)), gemini: reader(() => listed(...GEMINI_NOW)), perplexity: reader(() => listed("perplexity/sonar")) });
    expect(await t.runner.modelCheck()).toBeNull();
    expect(t.relays()).toEqual([]);
    expect(existsSync(modelsFileOf(t.cfg))).toBe(true);
  });

  test("30-day spacing; then new models in a pinned family are named, others ignored; silence when nothing changed", async () => {
    let claudeList = CLAUDE_NOW, geminiList = GEMINI_NOW, sonar = ["perplexity/sonar"];
    const claude = reader(() => listed(...claudeList)), gemini = reader(() => listed(...geminiList)), perplexity = reader(() => listed(...sonar));
    const t = rig({}, {}, { claude, gemini, perplexity });
    expect(await t.runner.modelCheck()).toBeNull();
    expect(claude.count()).toBe(1);
    // The same night again: not tried.
    expect(await t.runner.modelCheck()).toBeNull();
    expect(claude.count()).toBe(1);
    // New models arrive, but the lists aren't read again before 30 days.
    claudeList = [...CLAUDE_NOW, "claude-opus-5-6", "claude-sonnet-6"];
    geminiList = [...GEMINI_NOW, "gemini-3.9-flash", "gemini-5-argon", "gemini-3.9-flash-lite", "gemini-4-neon"];
    sonar = ["perplexity/sonar", "perplexity/sonar-pro", "openai/gpt-6-luna"];
    for (let d = 0; d < 29; d++) { t.days(1); expect(await t.runner.modelCheck()).toBeNull(); }
    expect([claude.count(), gemini.count(), perplexity.count()]).toEqual([1, 1, 1]);
    t.days(1);
    const line = (await t.runner.modelCheck())!;
    expect([claude.count(), gemini.count(), perplexity.count()]).toEqual([2, 2, 2]);
    expect(line).toContain("new on Claude since the last check, in a pinned model's family: claude-opus-5-6");
    expect(line).not.toContain("claude-sonnet-6");           // not a pinned family
    expect(line).toContain("new on Gemini since the last check, in a pinned model's family: gemini-3.9-flash, gemini-5-argon");
    expect(line).not.toContain("flash-lite");
    expect(line).not.toContain("neon");
    expect(line).toContain("new on Perplexity since the last check, in a pinned model's family: perplexity/sonar-pro");
    expect(line).not.toContain("gpt-6");
    expect(line).not.toContain("at risk");
    expect(line).toContain("Nothing was changed");
    expect(t.relays()).toEqual([line]);
    // 30 days later with nothing new: read again, nothing said.
    t.days(30);
    expect(await t.runner.modelCheck()).toBeNull();
    expect(claude.count()).toBe(3);
    expect(t.relays()).toHaveLength(1);
  });

  test("a pinned model that goes missing, or is listed as deprecated, puts that seat at risk", async () => {
    let list: ModelInfo[] = listed(...CLAUDE_NOW);
    const t = rig({}, {}, { claude: reader(() => list) });
    await t.runner.modelCheck();
    t.days(30);
    list = [{ id: "claude-opus-5-5", deprecated: true, retires_at: "2027-03-01" }, { id: "claude-sonnet-5-5" }];
    const line = (await t.runner.modelCheck())!;
    expect(line).toContain("Claude's pinned model claude-opus-5-5 is listed as deprecated, retiring 2027-03-01, so that seat is at risk");
    expect(line).toContain("Claude's pinned model claude-haiku-5-5 is no longer listed, so that seat is at risk");
    expect(t.relays()).toHaveLength(1);
  });

  test("a listing that fails is logged, says nothing, and is tried again the next night; the others are kept", async () => {
    let fail = true;
    const gemini = reader(() => (fail ? new Error("HTTP 503: the service had an error") : listed(...GEMINI_NOW)));
    const claude = reader(() => listed(...CLAUDE_NOW));
    const t = rig({}, {}, { claude, gemini });
    expect(await t.runner.modelCheck()).toBeNull();
    expect(t.relays()).toEqual([]);
    expect(t.logs.some((l) => l.includes("couldn't list Gemini's models") && l.includes("tried again next night"))).toBe(true);
    const kept = JSON.parse(readFileSync(modelsFileOf(t.cfg), "utf8"));
    expect(kept.seats.claude).toBeTruthy();
    expect(kept.seats.gemini).toBeUndefined();
    // Failing again the next night: still nothing relayed.
    t.days(1);
    expect(await t.runner.modelCheck()).toBeNull();
    expect([claude.count(), gemini.count()]).toEqual([1, 2]);
    // An empty list counts as a failure too: it would make every pinned model look gone.
    const empty = rig({}, {}, { gemini: reader(() => []) });
    expect(await empty.runner.modelCheck()).toBeNull();
    expect(empty.relays()).toEqual([]);
    // Once it answers, it is a first run for that seat.
    fail = false; t.days(1);
    expect(await t.runner.modelCheck()).toBeNull();
    expect(gemini.count()).toBe(3);
    expect(t.relays()).toEqual([]);
  });

  test("while everything is stopped, nothing is listed", async () => {
    const claude = reader(() => listed(...CLAUDE_NOW));
    const t = rig({}, {}, { claude });
    t.state.stopped = true;
    expect(await t.runner.modelCheck()).toBeNull();
    expect(claude.count()).toBe(0);
    t.state.stopped = false;
    await t.runner.modelCheck();
    expect(claude.count()).toBe(1);
  });

  test("modelNotes alone: no earlier list, no new models", () => {
    expect(modelNotes("gemini", ["gemini-3.8-flash"], listed("gemini-3.8-flash", "gemini-3.9-flash"))).toEqual([]);
    expect(modelNotes("gemini", ["gemini-3.8-flash"], listed("gemini-3.8-flash", "gemini-3.9-flash"), ["gemini-3.8-flash"])).toHaveLength(1);
  });
});

describe("the model lists' requests", () => {
  test("Anthropic: GET /v1/models with the key in its header, paged by after_id; line and lifecycle read", async () => {
    const f = fakeFetch((url) => url.includes("after_id")
      ? { data: [{ id: "claude-haiku-5-5", line: "haiku", lifecycle: "active", retires_at: null }], has_more: false, last_id: "claude-haiku-5-5" }
      : { data: [{ id: "claude-opus-5-5", line: "opus", lifecycle: "deprecated", retires_at: "2027-03-01T00:00:00Z" }], has_more: true, last_id: "claude-opus-5-5" });
    const got = await claudeModels({ key: KEY, base: "https://api.example", fetch: f })(AbortSignal.timeout(5_000));
    expect(f.calls.map((c) => c.url)).toEqual(["https://api.example/v1/models?limit=1000", "https://api.example/v1/models?limit=1000&after_id=claude-opus-5-5"]);
    expect(f.calls[0].method).toBe("GET");
    expect(f.calls[0].headers["x-api-key"]).toBe(KEY);
    expect(f.calls[0].headers["anthropic-version"]).toBeTruthy();
    expect(got).toEqual([{ id: "claude-opus-5-5", family: "claude-opus", deprecated: true, retires_at: "2027-03-01" }, { id: "claude-haiku-5-5", family: "claude-haiku" }]);
  });

  test("Gemini: GET /v1beta/models with the key in its header, never the address, paged by pageToken", async () => {
    const f = fakeFetch((url) => url.includes("pageToken")
      ? { models: [{ name: "models/gemini-4-argon" }] }
      : { models: [{ name: "models/gemini-3.8-flash" }], nextPageToken: "p2" });
    const got = await geminiModels({ key: KEY, base: "https://g.example", fetch: f })(AbortSignal.timeout(5_000));
    expect(got.map((m) => m.id)).toEqual(["gemini-3.8-flash", "gemini-4-argon"]);
    expect(f.calls[1].url).toBe("https://g.example/v1beta/models?pageSize=1000&pageToken=p2");
    expect(f.calls.every((c) => !c.url.includes(KEY) && c.headers["x-goog-api-key"] === KEY)).toBe(true);
  });

  test("Perplexity: GET /v1/models; a refused key is an error that never carries the key", async () => {
    const f = fakeFetch(() => ({ object: "list", data: [{ id: "perplexity/sonar", object: "model" }, { id: "openai/gpt-6-luna" }] }));
    expect((await perplexityModels({ key: KEY, base: "https://p.example", fetch: f })(AbortSignal.timeout(5_000))).map((m) => m.id))
      .toEqual(["perplexity/sonar", "openai/gpt-6-luna"]);
    expect(f.calls[0].url).toBe("https://p.example/v1/models");
    const bad = fakeFetch(() => new Response(JSON.stringify({ error: { message: `invalid key ${KEY}` } }), { status: 401 }));
    const e = await perplexityModels({ key: KEY, fetch: bad })(AbortSignal.timeout(5_000)).catch((x) => x as Error);
    expect((e as any).kind).toBe("auth");
    expect(e.message).not.toContain(KEY);
  });
});

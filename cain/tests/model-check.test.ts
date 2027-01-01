// Cain 0.35.37: the daily check of the vendors' own lists (review/vendors.ts), and the runner using the pick.
import { AGAIN_MOST, choose } from "../rootfs/opt/cain/review/picker.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SeatError, inputTokens, newReview, resultJson, type Brief, type SeatName } from "../rootfs/opt/cain/review/core.ts";
import { MODELS } from "../rootfs/opt/cain/review/models.ts";
import { DEFAULTS, Runner, loadReview, saveReview, seatTimeoutS, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { SeatFn, SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import { checkLists, claudeLister, codexLister, geminiLister, modelsNow, perplexityLister, readState, type CheckOptions } from "../rootfs/opt/cain/review/vendors.ts";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "model-check-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// Made-up models throughout.
const entry = (id: string, over: any = {}) => ({ name: id.toUpperCase(), vendor: "claude", family: "anthropic", route: "claude-api", id, status: "use", read_on: "2026-12-27",
  efforts: ["low", "medium", "high"], prices: [{ in: 4, out: 20 }], ...over });
const far = (name: string, over: any = {}) => ({ name, vendor: "elsewhere", family: "elsewhere", route: "none", status: "not connected", read_on: "2026-12-27", ...over });
// Every job's set: the models marked use, in the order given.
const JOBS = ["first review", "fix check", "cut check", "costly-to-undo decision"];
const file = (models: any[], sets: any = Object.fromEntries(JOBS.map((j) => [j, models.filter((m) => m.status === "use").map((m) => ({ model: m.name, effort: "high" }))]))) =>
  JSON.stringify({ format: 1, read_on: "2026-12-27", models, sets });

describe("the daily check", () => {
  const at = (iso: string) => new Date(iso);
  function setup(models: string) {
    const dir = tmp(), listFile = join(dir, "models.json"), stateFile = join(dir, "state.json"), said: string[] = [];
    writeFileSync(listFile, models);
    const check = (now: string, listers: CheckOptions["listers"]) => checkLists({ listFile, stateFile, listers, now: at(now), tz: "America/New_York",
      save: (f, t) => writeFileSync(f, t), relay: (t) => { said.push(t); }, log: () => {} });
    return { listFile, stateFile, said, check, ids: () => modelsNow(listFile, stateFile).live.claude };
  }
  test("first a silent start; then new and gone ids, said once, as a note for Cain", async () => {
    const t = setup(file([entry("claude-one")]));
    expect(await t.check("2026-12-01T15:00:00Z", { claude: async () => ["claude-one", "claude-old", "other-1", "claude-bad id"] })).toBe(true);
    expect(t.said).toEqual([]); expect(t.ids()).toEqual(["claude-old", "claude-one"]);
    expect(await t.check("2026-12-01T19:00:00Z", { claude: async () => { throw new Error("asked twice in a day"); } })).toBe(false);
    for (const d of ["02", "03"]) await t.check(`2026-12-${d}T15:00:00Z`, { claude: async () => ["claude-new"] });
    expect(t.said).toHaveLength(1);
    for (const x of ["new at Claude: claude-new", "own list any more: claude-old", "so not used: claude-one", "Nothing to tell him."]) expect(t.said[0]).toContain(x);
    expect(readState(t.stateFile).notes).toHaveLength(1);
  });
  test("a failed or empty answer keeps the last good one, and is tried again an hour later", async () => {
    const t = setup(file([]));
    await t.check("2026-12-01T15:00:00Z", { claude: async () => ["claude-one"] });
    for (const bad of [async () => { throw new Error("HTTP 500"); }, async () => [], async () => ["other-1"]]) {
      const day = "2026-12-02";
      await t.check(`${day}T15:00:00Z`, { claude: bad });
      expect(t.ids()).toEqual(["claude-one"]);
      expect(await t.check(`${day}T15:30:00Z`, { claude: bad })).toBe(false);
      writeFileSync(t.stateFile, JSON.stringify({ ...readState(t.stateFile), vendors: { claude: { ...readState(t.stateFile).vendors.claude, tried_at: "2026-12-01T00:00:00Z" } } }));
    }
    expect(t.said).toEqual([]);
  });
  test("a price step within 14 days, a dropped entry or place, and a list older than 8 days are each said once", async () => {
    const t = setup(file([entry("claude-one", { prices: [{ in: 4, out: 20, until: "2027-01-10" }, { in: 8, out: 40 }] }), "x", far("Far One")], { "fix check": [{ model: "Far One" }] }));
    const claude = async () => ["claude-one"];
    await t.check("2026-12-26T15:00:00Z", { claude });
    for (const x of ["entry 2", "place 1 for a fix check"]) expect(t.said[0]).toContain(x);
    for (const x of ["price", "Far One", "last read"]) expect(t.said[0]).not.toContain(x);
    for (const d of ["2026-12-27", "2026-12-28", "2027-01-04"]) await t.check(`${d}T15:00:00Z`, { claude });
    expect(t.said).toHaveLength(2); expect(t.said[1]).toContain("the price of CLAUDE-ONE changes after 2027-01-10");
    for (const d of ["05", "06"]) await t.check(`2027-01-${d}T15:00:00Z`, { claude });
    expect(t.said).toHaveLength(3); expect(t.said[2]).toContain("last read against its sources on 2026-12-27");
  });
  test("more than 30 lines: the rest go with the next check; a note that couldn't be sent goes again, whole", async () => {
    const t = setup(file([])), ids = Array.from({ length: 40 }, (_, i) => `claude-n${i}`), claude = async () => ["claude-one", ...ids];
    await t.check("2026-12-01T15:00:00Z", { claude: async () => ["claude-one"] });
    const down = checkLists({ listFile: t.listFile, stateFile: t.stateFile, listers: { claude }, now: at("2026-12-02T15:00:00Z"), tz: "America/New_York",
      save: (f, x) => writeFileSync(f, x), relay: () => { throw new Error("no way to Cain"); }, log: () => {} });
    await expect(down).rejects.toThrow("no way");
    expect(readState(t.stateFile)).toMatchObject({ told: [], notes: [] }); expect(readState(t.stateFile).owed).toHaveLength(40);
    for (const d of ["03", "04", "05"]) await t.check(`2026-12-${d}T15:00:00Z`, { claude });
    const count = (x: string) => x.split("new at Claude").length - 1;
    expect(t.said.map(count)).toEqual([30, 10]); expect(t.said[0]).toContain("10 more with the next check");
    for (const id of ids) expect(t.said.join(" ").match(new RegExp(`${id}\\b`, "g"))).toHaveLength(1);
    expect(readState(t.stateFile)).toMatchObject({ owed: [] }); expect(readState(t.stateFile).told).toHaveLength(40);
  });
  test("a line found again before it was said is owed once; a lister is given the check's own clock", async () => {
    const t = setup(file(["x"])), clocks: string[] = [];
    for (const d of ["02", "03"]) await expect(checkLists({ listFile: t.listFile, stateFile: t.stateFile, now: at(`2026-12-${d}T15:00:00Z`), tz: "America/New_York",
      listers: { claude: async (now) => { clocks.push(now.toISOString().slice(0, 10)); return ["claude-one"]; } },
      save: (f, x) => writeFileSync(f, x), relay: () => { throw new Error("no way to Cain"); }, log: () => {} })).rejects.toThrow("no way");
    const keys = readState(t.stateFile).owed!.map((l) => l.key);
    expect(keys.length).toBeGreaterThan(0); expect(new Set(keys).size).toBe(keys.length); expect(clocks).toEqual(["2026-12-02", "2026-12-03"]);
  });
  test("a line that turned round before it was said isn't said", async () => {
    const t = setup(file([]));
    await t.check("2026-12-01T15:00:00Z", { claude: async () => ["claude-one"] });
    writeFileSync(t.stateFile, JSON.stringify({ ...readState(t.stateFile), owed: [{ key: "gone:claude-two", line: "claude-two is gone" }] }));
    await t.check("2026-12-02T15:00:00Z", { claude: async () => ["claude-one", "claude-two"] });
    expect(t.said).toHaveLength(1); expect(t.said[0]).toContain("new at Claude: claude-two"); expect(t.said[0]).not.toContain("is gone");
  });
  test("every page is read, and never half a list; the key stays out of errors", async () => {
    const page = (n: number) => async (u: string) => Response.json(u.includes(`p${n}`) ? { data: [{ id: "claude-two" }] } : { data: [{ id: "claude-one" }], has_more: true, last_id: "p1" });
    expect(await claudeLister("k", page(1))(new Date())).toEqual(["claude-one", "claude-two"]);
    await expect(claudeLister("k", page(2))(new Date())).rejects.toThrow("more pages");
    // More to come and no cursor, or a row that names no model: an error, never a whole list.
    const NOW = new Date();
    for (const last_id of [undefined, null, "", 7]) await expect(claudeLister("k", async () => Response.json({ data: [{ id: "claude-one" }], has_more: true, last_id }))(NOW)).rejects.toThrow("no way to ask");
    await expect(geminiLister("k", async () => Response.json({ models: [], nextPageToken: 7 }))(NOW)).rejects.toThrow("no way to ask");
    for (const bad of [{}, null, "claude-two", { id: 5 }, { id: "" }]) for (const f of [claudeLister, perplexityLister])
      await expect(f("k", async () => Response.json({ data: [{ id: "claude-one" }, bad] }))(NOW)).rejects.toThrow("no name");
    await expect(geminiLister("k", async () => Response.json({ models: [{ supportedGenerationMethods: ["generateContent"] }] }))(NOW)).rejects.toThrow("no name");
    await expect(claudeLister("a-made-up-key", async () => { throw new Error("a-made-up-key"); })(new Date())).rejects.toThrow("no answer");
    await expect(claudeLister("k", async () => Response.json({ error: 1 }))(new Date())).rejects.toThrow("not a list");
    expect(await geminiLister("k", async () => Response.json({ models: [{ name: "models/gemini-x", supportedGenerationMethods: ["generateContent"] }, { name: "models/gemini-embed", supportedGenerationMethods: ["embedContent"] }] }))(new Date())).toEqual(["gemini-x"]);
    let auth = "";
    expect(await perplexityLister("k", async (_, i) => { auth = (i.headers as any).authorization; return Response.json({ data: [{ id: "perplexity/x" }] }); })(new Date())).toEqual(["perplexity/x"]);
    expect(auth).toBe("Bearer k");
  });
  test("Codex's list counts only when it was fetched within the day, without its hidden models", async () => {
    const now = new Date("2026-12-01T15:00:00Z"), home = tmp(), exec = async () => ({ code: 0, stderr: "", stdout: JSON.stringify({ models: [{ slug: "gpt-x", visibility: "list" }, { slug: "gpt-y", visibility: "hide" }] }) });
    await expect(codexLister(home, exec as any)(now)).rejects.toThrow("hadn't fetched");
    const fetched = (ms: number) => writeFileSync(join(home, "models_cache.json"), JSON.stringify({ fetched_at: new Date(now.getTime() - ms).toISOString() }));
    fetched(2 * 86_400_000); await expect(codexLister(home, exec as any)(now)).rejects.toThrow("hadn't fetched");
    fetched(1000); expect(await codexLister(home, exec as any)(now)).toEqual(["gpt-x"]);
  });
});

describe("the runner", () => {
  const says: SeatFn = async (i) => ({ verdict: "approve", findings: [], model: i.use?.model ?? "table", cost_usd: 0.01 });
  const no: SeatFn = async () => { throw new SeatError("refused", "HTTP 404"); };
  const CLAUDES = [entry("claude-one"), entry("claude-two"), far("Far One")];
  async function round(seats: Partial<Record<SeatName, SeatFn>>, over: Partial<Brief> = {}, models: any[] = CLAUDES, cfgMore: Partial<RunnerConfig> = {}, live: any = {}, ticks = 7, tweak = (_: any) => {}, sets?: any) {
    const dir = tmp(), cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"), termsFile: join(dir, "terms.txt"),
      recordQueue: join(dir, "rq"), relayFile: join(dir, "relay"), modelsFile: join(dir, "models.json"), modelsState: join(dir, "state.json"), ...cfgMore };
    writeFileSync(cfg.termsFile, "Acme Corp\n"); writeFileSync(cfg.modelsFile!, file(models, sets));
    writeFileSync(cfg.modelsState!, JSON.stringify({ format: 1, told: [], notes: [], vendors: { claude: { ids: models.map((m) => m.id).filter(Boolean) },
      ...Object.fromEntries(Object.entries(live).map(([k, ids]) => [k, { ids }])) } }));
    let clock = new Date("2026-12-27T15:00:00Z");
    const said: string[] = [], runner = new Runner(cfg, { seats: { openai: says, gemini: says, claude: says, ...seats }, now: () => clock, rand: () => 0.5, log: () => {} });
    runner.relay = (x: string) => { said.push(x); };
    const r = newReview({ id: "r-1", topic: "Plan", question: "Sound?", body: "A plan.", needs_facts: false, consequential: false, ...over }, clock, 24, "full");
    tweak(r); saveReview(cfg.queueDir, r);
    for (let i = 0; i < ticks; i++) { await runner.tick(); clock = new Date(clock.getTime() + 40 * 60_000); }
    const done = loadReview(cfg.queueDir, r.id)!, filed = JSON.parse(resultJson(done));
    return { runner, done, filed, said: said.join("\n"), claude: filed.seats.find((x: any) => x.key === "claude"), spend: runner.ledger()["2026-12"] };
  }
  const run = (claude: SeatFn, models?: any[], cfg?: Partial<RunnerConfig>) => round({ claude }, { seats: ["claude"] }, models, cfg);

  test("the seat gets the pick with its price, and the record says which, by what route and why, and names what isn't connected", async () => {
    let use: SeatInput["use"];
    const t = await run(async (i) => { use = i.use; return says(i); });
    expect(use).toEqual({ model: "claude-one", effort: "high", price: { in: 10, out: 50 } });
    expect(t.claude).toMatchObject({ model: "claude-one", effort: "high", route: "claude-api", picked: "leads for a first review", attempts: 1 });
    expect(t.filed.not_connected).toEqual(["Far One"]);
  });
  test("refused or gone: the next in order answers the next try, it counts, and the switch is counted by why", async () => {
    const tried: (string | undefined)[] = [];
    const t = await run(async (i) => { tried.push(i.use?.model); return i.use?.model === "claude-one" ? no(i) : says(i); });
    expect(tried).toEqual(["claude-one", "claude-two"]);
    expect(t.claude).toMatchObject({ state: "done", model: "claude-two", attempts: 2, picked: "next in order for a first review: CLAUDE-ONE was refused" });
    expect(t.filed.switches).toEqual({ "claude: refused": 1 }); expect(t.spend.claude!.switches).toEqual({ refused: 1 });
    const all = async (models: any[]) => { tried.length = 0; return run(async (i) => { tried.push(i.use?.model); return no(i); }, models); };
    const table = MODELS.claude.first.model;
    expect((await all([...CLAUDES, entry(table, { status: "trial" })])).claude.state).toBe("failed");
    expect(tried).toEqual(["claude-one", "claude-two", table]);                  // the table once, then it fails as it does today
    await all(["a", "b", "c", "d", "e", "f"].map((x) => entry(`claude-${x}`)));
    expect(tried).toHaveLength(4);                                                   // never more than four tries
    expect((await all([entry(table)])).filed.switches).toBeUndefined();
    expect(tried).toHaveLength(1);                                                   // the table's own isn't asked again
  });
  test("a cut-off gives one ask the picked model's lowest level; the next model is asked normally, and its own cut-off gives it one too", async () => {
    const asks: any[] = [], list = [["gemini-4-carbon", ["low", "medium", "high"]], ["gemini-4-neon", ["low", "high"]]].map(([m, efforts]: any) =>
      entry(m, { vendor: "gemini", family: "google", route: "gemini-api", efforts, prices: [{ in: 3, out: 15 }] }));
    const gemini: SeatFn = async (i) => {
      asks.push([i.use!.model, i.use!.effort, i.maxOutputTokens]);
      if (asks.length % 2) throw new SeatError("bad_output", "stopped", 0.1, i.use!.model, true);
      return i.use!.model === "gemini-4-carbon" ? no(i) : says(i);
    };
    const t = await round({ gemini }, { consequential: true }, list, {}, { gemini: list.map((m) => m.id) }, 7, () => {},
      { "costly-to-undo decision": list.map((m) => ({ model: m.name })) });
    expect(asks).toEqual([["gemini-4-carbon", undefined, 32_768], ["gemini-4-carbon", "low", AGAIN_MOST], ["gemini-4-neon", undefined, 32_768], ["gemini-4-neon", "low", AGAIN_MOST]]);
    expect(t.done.status).toBe("done");
    expect(t.filed.seats.find((s: any) => s.key === "gemini")).toMatchObject({ less_thinking: true, attempts: 4 });
  });
  test("the model that was cut off leaves the vendor's list before the next ask: the model picked then is asked as the table says", async () => {
    const asks: any[] = [], modelsState = join(tmp(), "state.json"), list = ["gemini-4-carbon", "gemini-4-neon"].map((m) =>
      entry(m, { vendor: "gemini", family: "google", route: "gemini-api", prices: [{ in: 3, out: 15 }] }));
    const gemini: SeatFn = async (i) => {
      asks.push([i.use!.model, i.use!.effort, i.maxOutputTokens]);
      if (asks.length > 1) return says(i);
      writeFileSync(modelsState, JSON.stringify({ format: 1, told: [], notes: [], vendors: { gemini: { ids: ["gemini-4-neon"] } } }));
      throw new SeatError("bad_output", "stopped", 0.1, i.use!.model, true);
    };
    const t = await round({ gemini }, { consequential: true }, list, { modelsState }, { gemini: list.map((m) => m.id) }, 7, () => {},
      { "costly-to-undo decision": list.map((m) => ({ model: m.name })) });
    expect(asks).toEqual([["gemini-4-carbon", undefined, 32_768], ["gemini-4-neon", undefined, 32_768]]);
    const g = t.done.seats.find((s) => s.key === "gemini")!;
    expect(g).toMatchObject({ state: "done", attempts: 2, paid_tries: 1 }); expect(g.less_thinking).toBeUndefined(); expect(g.ask_less).toBeUndefined();
  });
  test("the lowest level is one that is listed and that a call may use", () => {
    const ask = (efforts: string[], less = "gemini-4-carbon") => {
      const e: any = entry("gemini-4-carbon", { vendor: "gemini", family: "google", route: "gemini-api", efforts });
      const c = choose({ entries: [e], sets: { "costly-to-undo decision": [{ entry: e }] } } as any,
        { seat: "gemini", job: "consequential", needsFacts: false, input: 1_000, output: 32_768, day: "2026-12-27", usdLeft: 1, live: null, less });
      return [c.model, c.effort, c.output];
    };
    expect(ask(["minimal", "low", "high"])).toEqual(["gemini-4-carbon", "low", AGAIN_MOST]);
    expect(ask(["minimal", "high", "max"])).toEqual(["gemini-4-carbon", undefined, undefined]);
    expect(ask(["low"], "gemini-4-neon")).toEqual(["gemini-4-carbon", undefined, undefined]);
  });
  test("the caps use the picked model's price: one that would pass the limit isn't sent", async () => {
    // At the price of a model the code has none for, 16,000 tokens out are $0.80; the table's are $0.32.
    const table = MODELS.claude.first.model;
    expect((await run(says, [...CLAUDES, entry(table, { status: "trial" })], { reviewLimit: 0.5 })).claude).toMatchObject({ model: table, state: "done" });
    expect((await run(says, [entry(MODELS.claude.selftest.model, { prices: [{ in: 0.1, out: 0.5 }] })], { reviewLimit: 0.1 })).claude).toMatchObject({ model: MODELS.claude.selftest.model, state: "done" });
  });
  test("a model only a limit stops is held by that limit; one that is gone is never sent, and the seat says so", async () => {
    const t = await run(says, [entry("claude-one")], { reviewLimit: 0.5 });
    expect(t.claude.state).not.toBe("done"); expect([...(t.runner as any).heldByCap(t.done).keys()]).toEqual(["claude"]);
    const sent: string[] = [], g = await round({ claude: async (i) => { sent.push("claude"); return says(i); } }, { seats: ["claude"] }, [], {}, { claude: ["claude-else"] });
    expect(sent).toEqual([]); expect(g.claude).toMatchObject({ state: "failed", error: { kind: "no_model" } });
  });
  test("a fix-only round: Gemini stepping in for OpenAI is a counted switch, and the earlier findings count in the estimate", async () => {
    const t = await round({ openai: no }, {}, [], {}, { claude: [MODELS.claude.later.model] }, 7, (r) => { r.round_kind = "fixes"; r.round = 2; r.earlier = []; r.seats = r.seats.filter((s: any) => s.seat !== "gemini"); });
    expect(t.filed.seats.find((s: any) => s.key === "gemini").state).toBe("done"); expect(t.filed.switches).toEqual({ "openai: refused": 1 });
    const b = { topic: "", question: "", body: "", needs_facts: false, consequential: false };
    expect(inputTokens({ ...b, earlier: ["x".repeat(3_000)] }) - inputTokens(b)).toBe(1_000);
  });
  test("what a call may cost is set aside while it is out: two that fit alone and not together go one after the other", async () => {
    for (const [reviewLimit, most] of [[0.9, 1], [1.5, 2]]) {
      let out = 0, max = 0;
      const slow: SeatFn = async (i) => { max = Math.max(max, ++out); await new Promise((ok) => setTimeout(ok, 5)); out--; return says(i); };
      const t = await round({ gemini: slow, claude: slow }, { consequential: true, seats: ["gemini", "claude"] }, [], { reviewLimit }, { claude: [MODELS.claude.consequential.model] });
      expect(max).toBe(most); expect(t.filed.status).toBe("done"); expect(t.filed.seats.every((s: any) => s.state === "done")).toBe(true);
    }
  });
  test("a queue file that can't be written sets nothing aside: the next try isn't held by a call that never went", async () => {
    let bad = true, calls = 0;
    const t = await round({ claude: async (i) => { calls++; return says(i); } }, { seats: ["claude"] }, [], { reviewLimit: 0.5 }, { claude: [MODELS.claude.first.model] }, 0);
    const cfg = (t.runner as any).cfg as RunnerConfig, dir = cfg.queueDir, blocked = join(tmp(), "a-file");
    writeFileSync(blocked, "");
    Object.defineProperty(cfg, "queueDir", { get: () => (bad ? join(blocked, "q") : dir) });
    const r = loadReview(dir, "r-1")!;
    await expect(t.runner.runSeat(r, r.seats[0])).rejects.toThrow();
    expect(calls).toBe(0); expect((t.runner as any).aside("claude")).toEqual({ seat: 0, all: 0 });
    bad = false;                                                 // loaded again, as the next pass does; two of these don't fit in $0.50
    await t.runner.tick();
    expect(calls).toBe(1); expect(loadReview(dir, "r-1")!.seats[0].state).toBe("done");
  });
  test("a switch that can't be counted in the spend file doesn't stop the next try", async () => {
    const dir = tmp(), real = Runner.prototype as any, was = real.ledger;
    let broken = false;
    real.ledger = function () { const l = was.call(this); if (broken) { broken = false; Object.defineProperty(l, this.month(), { get() { throw new Error(dir); } }); } return l; };
    const sw = real.switched;
    real.switched = function (...a: any[]) { broken = true; return sw.apply(this, a); };
    try {
      const t = await run(async (i) => (i.use?.model === "claude-one" ? no(i) : says(i)));
      expect(t.claude).toMatchObject({ state: "done", model: "claude-two", attempts: 2 });
      expect(t.claude.error).toBeUndefined(); expect(t.filed.switches).toEqual({ "claude: refused": 1 }); expect(t.spend.claude!.switches).toBeUndefined();
      // The failed try is still written up as one: queued, with its wait and why.
      const one = (await round({ claude: no }, { seats: ["claude"] }, undefined, {}, {}, 1)).done.seats[0]!;
      expect(one).toMatchObject({ state: "queued", attempts: 1, error: { kind: "refused" } }); expect(one.next_at! > "2026-12-27T15:00:00Z").toBe(true);
    } finally { real.ledger = was; real.switched = sw; }
  });
  test("each vendor failing in turn: a costly-to-undo review keeps two outside families or says out loud that it can't", async () => {
    for (const seat of ["openai", "gemini", "perplexity", "claude"] as const) for (const how of ["fails", "has no model left"]) {
      const sent: string[] = [], log = (n: SeatName, f: SeatFn): SeatFn => (i) => { sent.push(n); return f(i); };
      const seats = Object.fromEntries((["openai", "gemini", "perplexity", "claude"] as const).map((n) => [n, log(n, n === seat && how === "fails" ? no : says)]));
      const id = { openai: "gpt-else", gemini: "gemini-else", perplexity: "perplexity/else", claude: "claude-else" }[seat];
      const models = seat === "claude" ? [] : [entry(MODELS.claude.consequential.model)];
      const t = await round(seats, { consequential: true, needs_facts: true }, models, {}, how === "fails" ? {} : { [seat]: [id] }, 40);
      const label = `${seat} ${how}`, outside = seat === "openai" || seat === "gemini";
      if (seat === "openai" && how !== "fails") { expect([label, t.filed.status]).toEqual([label, "done"]); continue; }   // Codex's own default is never on a list
      expect([label, t.filed.status]).toEqual([label, outside ? "incomplete" : "done"]);
      expect(new Set(t.filed.independent).size).toBe(outside ? 1 - Number(how !== "fails") : 2);
      if (outside) expect(t.said).toContain("needs two non-Claude families");
      if (outside && how !== "fails") { expect(sent).toEqual([]); expect(t.said).toContain("that have a model that may take it"); }
      if (how === "fails" && seat !== "claude") expect(t.filed.switches).toEqual({ [`${seat}: refused`]: 1 });
    }
  });
  test("a listed Gemini model gets the time its whole answer can take", () => {
    const b = { topic: "", question: "", body: "", needs_facts: false, consequential: false };
    expect(seatTimeoutS(DEFAULTS, "gemini", b)).toBe(240);
    expect(seatTimeoutS(DEFAULTS, "gemini", b, true)).toBe(360);
  });
});

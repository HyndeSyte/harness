// Cain 0.35.36: the model picker (review/picker.ts).
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchCost } from "../rootfs/opt/cain/review/core.ts";
import { MODELS, PRICES } from "../rootfs/opt/cain/review/models.ts";
import { TAKES, asUse, choose, chooseRound, onList, priceOn, readList, stops, type Ask, type List } from "../rootfs/opt/cain/review/picker.ts";
import type { SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import { claudeSeat } from "../rootfs/opt/cain/review/seats/claude.ts";
import { geminiSeat } from "../rootfs/opt/cain/review/seats/gemini.ts";
import { codexSeat } from "../rootfs/opt/cain/review/seats/openai.ts";
import { perplexitySeat } from "../rootfs/opt/cain/review/seats/perplexity.ts";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "picker-")); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// Made-up models throughout.
const entry = (id: string, over: any = {}) => ({ name: id.toUpperCase(), vendor: "claude", family: "anthropic", route: "claude-api", id, status: "use", read_on: "2026-12-27",
  efforts: ["low", "medium", "high"], prices: [{ in: 4, out: 20 }], ...over });
const far = (name: string, over: any = {}) => ({ name, vendor: "elsewhere", family: "elsewhere", route: "none", status: "not connected", read_on: "2026-12-27", ...over });
// Every job's set: the models marked use, in the order given.
const JOBS = ["first review", "fix check", "cut check", "costly-to-undo decision"];
const file = (models: any[], sets: any = Object.fromEntries(JOBS.map((j) => [j, models.filter((m) => m.status === "use").map((m) => ({ model: m.name, effort: m.vendor === "gemini" && j === JOBS[3] ? undefined : "high" }))]))) =>
  JSON.stringify({ format: 1, read_on: "2026-12-27", models, sets });
const list = (models: any[], sets?: any) => { const l = readList(file(models, sets))!; expect(l.problems).toEqual([]); return l; };
const LIVE = ["claude-one", "claude-two", "claude-three"];
const ask = (over: Partial<Ask> = {}): Ask => ({ seat: "claude", job: "first", needsFacts: false, input: 10_000, output: 16_000, day: "2026-12-27", usdLeft: 1.5, live: LIVE, ...over });

describe("the list", () => {
  test("a bad entry is dropped alone and named by its place, never by its words", () => {
    const bad: [any, string][] = [
      [entry("claude-one", { vendor: "gemini", family: "google", route: "gemini-api" }), "no id that its vendor could have"],
      [entry("claude-one", { route: "gemini-api" }), "not its vendor's own route"],
      [entry("claude-one", { route: "router" }), "not its vendor's own route"],
      [entry("claude-one", { vendor: "constructor" }), "not its vendor's own route"],
      [entry("claude-one", { family: "openai" }), "not its vendor's own family"],
      [entry("claude-one", { family: undefined }), "no usable family"],
      [entry("claude-one --flag"), "no id that its vendor could have"],
      [entry("claude-one", { prices: [] }), "no price, on a paid route"],
      [entry("claude-one", { prices: [{ in: 0, out: 1 }] }), "a price it can't read"],
      [entry("claude-one", { takes: ["private"] }), "a field it can't have"],
      [entry("claude-one", { label: "public" }), "a field it can't have"],
      [entry("claude-one", { name: "Say <this>" }), "no usable name"],
      [entry("claude-one", { status: "off" }), "off with no reason"],
      [entry("claude-one", { status: "not connected" }), "yet it has a route"],
      [far("Far", { status: "use" }), "no route"],
      [entry("claude-one", { scores: [{ score: 50, board: "Board A", date: "2026-12-20", effort: "huge" }] }), "a score it can't read"],
      ["text", "not an entry"],
    ];
    for (const [e, why] of bad) {
      const l = readList(file([e, entry("claude-two")], {}))!;
      expect(l.entries.map((x) => x.id)).toEqual(["claude-two"]);
      expect(l.problems).toHaveLength(1);
      expect(l.problems[0]).toStartWith("entry 1: "); expect(l.problems[0]).toContain(why);
    }
    expect(readList(file([entry("claude-one"), entry("claude-one")], {}))!.problems).toEqual(["entry 2: the same model twice"]);
    for (const raw of [null, "", "{", "[]", file([]).replace("1", "2"), file([], { "first review": [], router: [] }), file([]).replace("{", '{"caps":{"claude":999},')]) expect(readList(raw)).toBeNull();
  });
  test("a place in a job's order that can't be used is dropped alone and named", () => {
    const models = [entry("claude-one"), entry("claude-two", { status: "trial" }), entry("claude-three", { id: undefined }), entry("claude-max", { efforts: ["max"] }), far("Far")];
    const places: [any, string][] = [[{ model: "NONE" }, "no such model"], [{ model: "CLAUDE-TWO", effort: "high" }, "isn't marked use"], [{ model: "Far" }, "isn't marked use"],
      [{ model: "CLAUDE-THREE", effort: "high" }, "no id yet"], [{ model: "CLAUDE-MAX", effort: "max" }, "an effort"], [{ model: "CLAUDE-ONE", takes: "private" }, "a field"], ["x", "not a place"]];
    for (const [p, why] of places) {
      const l = readList(file(models, { "fix check": [p, { model: "CLAUDE-ONE", effort: "low" }] }))!;
      expect(l.sets["fix check"].map((x) => [x.entry.id, x.effort])).toEqual([["claude-one", "low"]]);
      expect(l.problems).toHaveLength(1); expect(l.problems[0]).toStartWith("place 1 for a fix check: "); expect(l.problems[0]).toContain(why);
    }
    const costly = (m: any, effort?: string) => readList(file([m], { "costly-to-undo decision": [{ model: m.name, effort }] }))!;
    expect(costly(models[0], "medium").problems[0]).toContain("less effort");
    // The table sends the big Gemini no effort, so a place that names one could lower it.
    const big = entry("gemini-x", { vendor: "gemini", family: "google", route: "gemini-api" });
    for (const effort of ["low", "medium", "high"]) expect(costly(big, effort).problems[0]).toContain("less effort");
    expect(costly(big).sets["costly-to-undo decision"].map((x) => x.effort)).toEqual([undefined]);
  });
  test("a place with no effort gets the table's for that job, unless its entry says it hasn't got it", () => {
    const l = list([entry("claude-one"), entry("claude-two", { efforts: undefined })], Object.fromEntries(JOBS.map((j) => [j, [{ model: "CLAUDE-ONE" }, { model: "CLAUDE-TWO" }]])));
    for (const [i, job] of (["first", "later", "cut", "consequential"] as const).entries()) expect(l.sets[JOBS[i]].map((x) => x.effort)).toEqual([MODELS.claude[job].effort, MODELS.claude[job].effort]);
    const models = [entry("claude-one", { efforts: ["low"] })];
    expect(readList(file(models, { "first review": [{ model: "CLAUDE-ONE" }] }))!.problems[0]).toContain("an effort");
    expect(readList(file(models, { "current facts": [{ model: "CLAUDE-ONE" }] }))!.problems[0]).toContain("doesn't do this job");
  });
  test("a price goes by date and size, and never under the one in code", () => {
    const e = list([entry("claude-opus-9", { prices: [{ in: 15, out: 75, until: "2026-12-31" }, { in: 16, out: 80, up_to_input: 100 }] })]).entries[0];
    expect(priceOn(e, "2026-12-31", 9_000)).toEqual({ in: 15, out: 75 });
    expect(priceOn(e, "2027-01-01", 100)).toEqual({ in: 16, out: 80 });
    expect(priceOn(e, "2027-01-01", 101)).toBeNull();
    const cheap = (id: string) => priceOn(list([entry(id, { prices: [{ in: 0.001, out: 0.001 }] })]).entries[0], "2026-12-27", 1);
    expect(cheap(MODELS.claude.first.model)).toEqual({ in: 4, out: 20 });
    // No price in the code: the dearest, whatever family its name says.
    for (const id of ["claude-opus-9", "claude-haiku-9", "claude-unheard-of"]) { expect(PRICES[id]).toBeUndefined(); expect(cheap(id)).toEqual({ in: 10, out: 50 }); }
  });
});

describe("the pick", () => {
  const l = list([entry("claude-one", { prices: [{ in: 10, out: 50 }] }), entry("claude-two", { prices: [{ in: 10, out: 50 }] })]), table = MODELS.claude.first.model;
  test("the job's leader answers at the effort its place says, and the next in order is named", () => {
    const x = list([entry("claude-one"), entry("claude-two")], { "first review": [{ model: "CLAUDE-TWO", effort: "low" }, { model: "CLAUDE-ONE", effort: "medium" }], "fix check": [{ model: "CLAUDE-ONE", effort: "low" }] });
    expect(choose(x, ask())).toMatchObject({ model: "claude-two", effort: "low", listed: true, reason: "leads for a first review", next: { model: "claude-one", effort: "medium" } });
    expect(choose(x, ask())).toEqual(choose(x, ask()));
    expect(choose(x, ask({ job: "later" }))).toMatchObject({ model: "claude-one", effort: "low", next: undefined });       // the table's is gone, so it isn't next either
    expect(choose(x, ask({ job: "later", live: [...LIVE, table] })).next).toEqual({ model: table, effort: MODELS.claude.later.effort });
    expect(choose(list([entry(table)]), ask({ live: [table] })).next).toBeUndefined();          // never itself
    expect(choose(x, ask({ job: "cut", live: null })).reason).toBe("today's table: no approved model for a cut check");
  });
  // One table of what stops a model, run for the leader, the next in order and the table's own.
  test("one check stops a leader, the next in order and the table alike", () => {
    const why: [Partial<Ask>, any, string][] = [
      [{ skip: ["ID"] }, {}, "refused"], [{ live: ["claude-else"] }, {}, "gone"], [{ needsFacts: true }, { search: false }, "facts"],
      [{}, { max_input: 9_999 }, "size"], [{ usdLeft: 0.1 }, {}, "cost"], [{}, { status: "off", why: "Too dear." }, "off"],
    ];
    for (const [over, more, stop] of why) for (const listed of [true, false]) {
      const id = listed ? "claude-one" : table, e = entry(id, more), a = ask({ live: [...LIVE, table], ...over, ...(over.skip ? { skip: [id] } : {}) });
      expect(stops({ model: id, price: { in: 4, out: 20 }, entry: e as any, listed }, a)).toBe(stop as any);
      if (!listed) expect(choose(list([e], {}), a).stop).toBe(stop as any);
      else if (stop !== "off" && stop !== "cost" && stop !== "gone") {
        const c = choose(list([e, entry("claude-two")]), a);
        expect(c.model).toBe("claude-two"); expect(c.reason).toStartWith("next in order for a first review: CLAUDE-ONE ");
        expect(choose(list([entry("claude-two"), e]), { ...a, skip: [...(a.skip ?? []), "claude-two"] }).model).toBe(table);
      }
    }
    expect(choose(l, ask({ live: ["claude-two", table] })).model).toBe("claude-two");
    expect(choose(l, ask({ usdLeft: 0.5, live: [...LIVE, table] }))).toMatchObject({ model: table, listed: false, stop: undefined });    // dearer than what's left; the table's isn't
    expect(choose(l, ask({ usdLeft: 0.5 }))).toMatchObject({ model: "claude-one", stop: "cost" });      // the table's is gone, so the limit is what stands in the way
  });
  test("a stopped pick, the list's or the table's, throws; what may go is sent as a pick, the table's row too", () => {
    const listed = choose(l, ask({ usdLeft: 0.5 })), gone = choose(null, ask()), dear = choose(null, ask({ usdLeft: 0.1, live: [table] }));
    expect([listed.listed, listed.stop, gone.stop, dear.stop]).toEqual([true, "cost", "gone", "cost"]);
    for (const c of [listed, gone, dear]) expect(() => asUse(c)).toThrow("not to be called");
    expect(asUse(choose(null, ask({ live: null })))).toEqual({ model: table, effort: "high", price: { in: 4, out: 20 } });
    expect(asUse(choose(l, ask()))).toEqual({ model: "claude-one", effort: "high", price: { in: 10, out: 50 } });
  });
  test("the table's model costs the higher of the list's and the code's; searches count toward the limit", () => {
    const at = (i: number, o: number) => choose(list([entry(table, { status: "trial", prices: [{ in: i, out: o }] })]), ask({ live: [table] })).price;
    expect(at(9, 90)).toEqual({ in: 9, out: 90 }); expect(at(1, 1)).toEqual({ in: 4, out: 20 });
    expect(choose(null, ask({ seat: "openai", live: null, usdLeft: -1 })).stop).toBeUndefined();   // over the limit already: the plan's seat still answers
    expect(choose(null, ask({ live: [table], usdLeft: -1 })).stop).toBe("cost");
    const usdLeft = 0.36 + searchCost("claude", true) / 2;        // 10,000 in and 16,000 out at the table's price is $0.36
    expect(choose(null, ask({ live: [table], usdLeft })).stop).toBeUndefined();
    expect(choose(null, ask({ live: [table], usdLeft, needsFacts: true })).stop).toBe("cost");
  });
  test("no usable list: the table, under the same check; a vendor's list never read stops only a listed model", () => {
    expect(choose(null, ask({ live: null }))).toMatchObject({ model: table, listed: false, stop: undefined, reason: "today's table: no usable list" });
    expect(choose(l, ask({ live: null }))).toMatchObject({ model: table, stop: undefined });
    expect(choose(null, ask())).toMatchObject({ model: table, stop: "gone" });
    expect(choose(null, ask({ seat: "openai", live: ["gpt-x"] })).stop).toBeUndefined();        // Codex's own default has no id
  });
  test("a route takes only the text the code says; unknown text is private; a router is for public text", () => {
    const c = { model: "claude-one", price: { in: 1, out: 1 }, listed: true };
    for (const label of [undefined, "private", "Public", 1]) expect(stops(c, ask({ label }), "router")).toBe("label");
    expect(stops(c, ask({ label: "public" }), "router")).toBeNull();
    expect(stops(c, ask({ label: "public" }), "elsewhere")).toBe("label");
    const was = TAKES["claude-api"];
    try { TAKES["claude-api"] = ["public"]; for (const x of [l, null]) expect(choose(x, ask({ live: [...LIVE, table] })).stop).toBe("label"); } finally { TAKES["claude-api"] = was; }
  });
  test("a dated name on the vendor's list is the model without its date, and nothing else is", () => {
    expect(onList(["claude-one-20261201"], "claude-one")).toBe(true);
    for (const x of ["claude-one-mini", "claude-one-2026", "claude-on"]) expect(onList([x], "claude-one")).toBe(false);
  });
  test("the round is picked as one, and is short when two outside families can't be had, whoever stands in", () => {
    const ids = { openai: "gpt-x", gemini: "gemini-x", claude: "claude-one" } as const;
    const x: List = list([entry("claude-one"), entry("gpt-x", { vendor: "openai", family: "openai", route: "codex-plan" }), entry("gpt-y", { vendor: "openai", family: "openai", route: "codex-plan" }),
      entry("gemini-x", { vendor: "gemini", family: "google", route: "gemini-api" })]);
    const seats = (over: any = {}) => (["openai", "gemini", "claude"] as const).map((seat) => ({ ...ask({ seat, job: "consequential", live: [ids[seat], "gpt-y"] }), outside: seat !== "claude", ...over[seat] }));
    const full = chooseRound(x, seats(), true);
    expect(full.picks.map((p) => p.model)).toEqual(["gpt-x", "gemini-x", "claude-one"]); expect(full.short).toBe(false);
    expect(chooseRound(x, seats({ openai: { skip: ["gpt-x"] } }), true)).toMatchObject({ short: false, picks: [{ model: "gpt-y" }, {}, {}] });
    const gone = { live: ["gemini-else"] };                      // the table's is gone as well
    expect(chooseRound(x, seats({ gemini: gone }), true).short).toBe(true);
    expect(chooseRound(x, seats({ gemini: gone }), false).short).toBe(false);
    expect(chooseRound(x, seats({ gemini: { ...gone, done: true } }), true).short).toBe(false);
    expect(chooseRound(x, seats({ claude: { live: ["claude-else"] } }), true).short).toBe(false);
    const other = { ...ask({ seat: "perplexity", job: "consequential", live: null }), outside: true };   // outside, but no judge
    expect(chooseRound(x, [...seats({ gemini: gone }), other], true).short).toBe(true);
    expect(chooseRound(x, seats({ gemini: { usdLeft: 0 } }), true).short).toBe(false);          // a limit can be raised while it waits
  });
});

describe("the seats", () => {
  const i: SeatInput = { brief: { topic: "t", question: "q", body: "b", needs_facts: false, consequential: false }, role: "reviewer", signal: AbortSignal.timeout(5_000), maxOutputTokens: 100, day: "2026-12-27" };
  test("each sends the picked model, and counts its price", async () => {
    const text = '{"verdict":"approve","findings":[]}', use = (model: string) => ({ model, effort: "medium" as const, price: { in: 1e6, out: 0 } });
    let sent = "";
    const fetch = (reply: any) => async (u: string, r: RequestInit) => { sent = u + r.body; return Response.json(reply); };
    const all = {
      claude: claudeSeat({ key: "k", fetch: fetch({ stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 7, output_tokens: 1 } }) }),
      gemini: geminiSeat({ key: "k", fetch: fetch({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 1 } }) }),
      perplexity: perplexitySeat({ key: "k", fetch: fetch({ output_text: text, usage: { input_tokens: 7, output_tokens: 1 } }) }),
    };
    for (const [name, seat] of Object.entries(all)) {
      const a = await seat({ ...i, use: use(`${name}-x`) });
      expect(sent).toContain(`${name}-x`);
      expect(a.cost_usd).toBeCloseTo(7, 5);
    }
  });
  test("Codex is given a model only when the list picked one", async () => {
    const seen: string[][] = [];
    const exec = async (cmd: string[]) => { seen.push(cmd); writeFileSync(cmd[cmd.indexOf("-o") + 1], '{"verdict":"approve","findings":[]}'); return { code: 0, stdout: "", stderr: "" }; };
    const home = tmp(); writeFileSync(join(home, "auth.json"), "{}");
    const seat = codexSeat({ home, exec: exec as any });
    await seat(i); await seat({ ...i, use: asUse(choose(null, ask({ seat: "openai", live: null }))) });
    for (const cmd of seen.splice(0)) { expect(cmd).not.toContain("-m"); expect(cmd).toContain('model_reasoning_effort="high"'); }
    expect((await seat({ ...i, use: { model: "gpt-x", effort: "low", price: { in: 0, out: 0 } } })).model).toBe("gpt-x");
    expect(seen[0][seen[0].indexOf("-m") + 1]).toBe("gpt-x");
    expect(seen[0]).toContain('model_reasoning_effort="low"');
  });
});

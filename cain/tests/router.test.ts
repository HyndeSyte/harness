// Cain 0.35.34: the trial seat (review/seats/router.ts), against a server of our own; nothing here reaches OpenRouter.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { SHIP_REPO } from "../rootfs/opt/cain/link/shipgate.ts";
import { SeatError, prompt, type Brief } from "../rootfs/opt/cain/review/core.ts";
import { PRICES, TRIALS, trialFor } from "../rootfs/opt/cain/review/models.ts";
import type { SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import { publicDiff, routerModel, routerSeat, strictHosts } from "../rootfs/opt/cain/review/seats/router.ts";

const KEY = "made-up-key-for-tests", MODEL = "z-ai/glm-5.4";
const host = (tag: string, over: any = {}) => ({ model_id: MODEL, provider_name: tag.split("/")[0].toUpperCase(), tag, safety_retention: false, supported_parameters: ["max_tokens"], ...over });
const good = (over: any = {}) => ({ model: MODEL, provider: "ALPHA", choices: [{ finish_reason: "stop", message: { content: '{"verdict":"approve","findings":[]}' } }],
  usage: { prompt_tokens: 1000, completion_tokens: 100, cost: 0.0123 }, ...over });
let hosts: any, answer: any, status = 200, listStatus = 200, seen: { method: string; path: string; auth: string | null; body: any }[] = [];
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  const path = new URL(req.url).pathname, text = await req.text();
  seen.push({ method: req.method, path, auth: req.headers.get("authorization"), body: text ? JSON.parse(text) : null });
  return path === "/endpoints/zdr" ? Response.json(hosts, { status: listStatus }) : Response.json(answer, { status });
} });
afterAll(() => { server.stop(true); });
beforeEach(() => { hosts = { data: [host("alpha")] }; answer = good(); status = listStatus = 200; seen = []; });

const seat = routerSeat({ key: KEY, base: `http://127.0.0.1:${server.port}` });
const brief = (over: Partial<Brief> = {}): Brief => ({ id: "r-1", topic: "Plan", question: "Sound?", body: "A made-up plan.", needs_facts: false, consequential: false, ...over });
const ask = (over: Partial<SeatInput> = {}) => seat({ brief: brief(), label: "public", role: "reviewer", signal: AbortSignal.timeout(4_000), maxOutputTokens: 1000, day: "2026-12-27", ask: { model: MODEL, effort: "medium" }, ...over });
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as SeatError; } throw new Error("it answered"); };
const chats = () => seen.filter((s) => s.path === "/chat/completions");

describe("the call", () => {
  test("asks for no retention, no training, named hosts and a top price, and no second model", async () => {
    hosts.data.push(host("beta/fp8"), host("gamma", { safety_retention: true }), host("delta", { model_id: "z-ai/glm-5.3" }));
    const a = await ask();
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /endpoints/zdr", "POST /chat/completions"]);
    const b = chats()[0].body;
    expect(b.provider).toEqual({ zdr: true, data_collection: "deny", only: ["alpha", "beta/fp8"], max_price: { prompt: 1.4, completion: 4.4 } });
    expect(b).toMatchObject({ model: MODEL, max_tokens: 1000, stream: false, reasoning: { effort: "medium" } });
    for (const k of ["models", "plugins", "tools", "route"]) expect(b).not.toHaveProperty(k);
    expect(chats()[0].auth).toBe(`Bearer ${KEY}`);
    expect(a).toEqual({ verdict: "approve", findings: [], model: MODEL, cost_usd: 0.0123, tokens: { input: 1000, output: 100 } });
    expect(b.messages).toEqual(((p) => [{ role: "system", content: p.system }, { role: "user", content: p.user }])(prompt(brief(), "reviewer")));
    await ask({ brief: brief({ needs_facts: true }), ask: { model: MODEL } });
    expect(chats()[1].body.messages).toEqual(b.messages);
    expect(chats()[1].body).not.toHaveProperty("reasoning");
  });
  test("their bill first, our price when they don't say, a dated id kept as answered", async () => {
    answer = good({ model: `${MODEL}-20261201`, usage: { prompt_tokens: 1000, completion_tokens: 100 } });
    const a = await ask();
    expect(a.model).toBe(`${MODEL}-20261201`);
    expect(a.cost_usd).toBeCloseTo((1000 * 1.4 + 100 * 4.4) / 1e6, 9);
  });
  test("nothing is sent: a bad id, no price, no strict host, or a list that can't be read", async () => {
    for (const model of ["glm", "z-ai/glm:free", "Z-AI/glm", "openrouter/auto", "a/b/c", "../x", ""]) {
      expect(routerModel(model)).toBe(false);
      expect((await fails(ask({ ask: { model } }))).message).toContain("not a model id");
    }
    expect((await fails(ask({ ask: { model: "z-ai/no-price-known" } }))).message).toContain("no price");
    expect((await fails(ask({ ask: undefined }))).kind).toBe("refused");
    expect(seen).toEqual([]);
    for (const h of [{ data: [] }, {}, { data: [host("a", { safety_retention: true })] }, { data: [host("a", { safety_retention: undefined })] }, { data: [host("a", { supported_parameters: [] })] }]) {
      hosts = h;
      expect((await fails(ask())).message).toContain("no host");
    }
    listStatus = 500;
    expect((await fails(ask())).kind).toBe("transient");
    expect(chats()).toEqual([]);
  });
  test("only text labelled public: private, unknown or no label is refused before anything is read", async () => {
    for (const label of ["private", "Public", "", undefined] as any[]) expect((await fails(ask({ label }))).message).toContain("labelled public");
    expect(seen).toEqual([]);
  });
  test("a public change is read with no login, by its full sha; anything else is refused", async () => {
    const got: any[] = [], as = (status: number, text: string) => (async (u: any, i: any) => { got.push([u, i]); return new Response(text, { status }); }) as any;
    const repo = `https://github.com/${SHIP_REPO}`, pr = `${repo}/pull/7`, sha = "a".repeat(40), sig = AbortSignal.timeout(1000);
    expect(await publicDiff(pr, sha, sig, as(200, "diff --git a/x b/x\n"))).toStartWith("diff --git");
    expect(got[0][0]).toBe(`${repo}/compare/main...${sha}.diff`);
    expect(got[0][1]).toMatchObject({ redirect: "error", credentials: "omit" });
    expect(got[0][1]).not.toHaveProperty("headers");
    for (const [code, text] of [[404, "diff --git a/x b/x"], [200, ""], [200, "<html>sign in"]] as const) expect((await fails(publicDiff(pr, sha, sig, as(code, text)))).kind).toBe("refused");
    expect((await fails(publicDiff(pr, "main", sig, as(200, "diff --git a/x b/x")))).kind).toBe("refused");
    for (const other of ["https://github.com/example/other/pull/7", `${repo}/issues/7`, `${pr}/files`, ""]) expect((await fails(publicDiff(other, sha, sig, as(200, "diff --git a/x b/x")))).kind).toBe("refused");
    expect(got.length).toBe(4);
  });
  test("a host whose name covers a flagged one is left out", () => {
    const list = { data: [host("alpha"), host("alpha/eu", { safety_retention: true }), host("alpha/us"), host("alphabet")] };
    expect(strictHosts(list, MODEL).map((h) => h.tag)).toEqual(["alpha/us", "alphabet"]);
  });
  test("another model's or another host's answer is dropped, its cost kept", async () => {
    for (const over of [{ model: "x-ai/grok-4.7" }, { model: `${MODEL}-air` }, { model: undefined }, { provider: "OTHER" }]) {
      answer = good(over);
      expect(await fails(ask())).toMatchObject({ kind: "bad_output", cost_usd: 0.0123 });
    }
  });
  test("the error kinds, with no key and no words of theirs", async () => {
    for (const [code, kind] of [[401, "auth"], [402, "credit"], [403, "auth"], [429, "quota"], [503, "transient"]] as const) {
      status = code; answer = { error: { code, message: `it broke: ${KEY}` } };
      const e = await fails(ask());
      expect(e.kind).toBe(kind);
      expect(e.message).not.toContain(KEY);
    }
    status = 200; answer = { error: { code: 502, message: `it broke: ${KEY}` } };
    const e = await fails(ask());
    expect(e.kind).toBe("transient");
    expect(e.message).toBe("the service answered with an error");
    const choice = (finish_reason: string, content: string) => good({ choices: [{ finish_reason, message: { content } }] });
    for (const a of [choice("length", '{"verdict":"approve","findings":[]}'), choice("stop", ""), choice("stop", "not an answer")]) {
      answer = a;
      expect(await fails(ask())).toMatchObject({ kind: "bad_output", cost_usd: 0.0123 });
    }
  });
  test("the list: priced, well formed, in turn by the review's id", () => {
    for (const t of TRIALS) { expect(routerModel(t.model)).toBe(true); expect(Object.keys(PRICES)).toContain(t.model); }
    expect(trialFor("r-1")).toBe(trialFor("r-1"));
    expect(new Set(Array.from({ length: 60 }, (_, i) => trialFor(`r-${i}`).name)).size).toBe(TRIALS.length);
  });
});

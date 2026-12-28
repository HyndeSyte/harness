// Cain 0.35.34: the trial seat (review/seats/router.ts), against a server of our own; nothing here reaches OpenRouter.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { SHIP_REPO } from "../rootfs/opt/cain/link/shipgate.ts";
import { SeatError, type TermsText } from "../rootfs/opt/cain/review/core.ts";
import { PRICES, TRIALS, trialFor } from "../rootfs/opt/cain/review/models.ts";
import { publicDiff, routerModel, routerSeat, strictHosts, type TrialInput } from "../rootfs/opt/cain/review/seats/router.ts";

const KEY = "made-up-key-for-tests", MODEL = "z-ai/glm-5.4";
const host = (tag: string, over: any = {}) => ({ model_id: MODEL, provider_name: tag.split("/")[0].toUpperCase(), tag, safety_retention: false, supported_parameters: ["max_tokens", "response_format", "reasoning"], ...over });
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

// GitHub, as anyone sees it: the pull request and its diff.
const REPO = `https://github.com/${SHIP_REPO}`, PR = `${REPO}/pull/7`, SHA = "a".repeat(40);
const DIFF = "diff --git a/cain/x.ts b/cain/x.ts\n--- a/cain/x.ts\n+++ b/cain/x.ts\n@@ -1,2 +1,3 @@\n same\n-old line\n+new line\n+--two\n";
const pull = (over: any = {}) => ({ head: { sha: SHA }, base: { ref: "main" }, ...over });
const FROM = "c".repeat(40), list = (...files: number[][]) => ({ merge_base_commit: { sha: FROM }, files: files.map(([additions, deletions]) => ({ additions, deletions })) });
let gh: { pull: any; list: any; diff: string; code: number; diffCode: number }, got: [string, any][], held: number[], terms: TermsText, secrets: () => string[];
beforeEach(() => { gh = { pull: pull(), list: list([2, 1]), diff: DIFF, code: 200, diffCode: 200 }; got = []; held = []; terms = "Examplename"; secrets = () => ["made-up-secret-value"]; });
const github = (async (u: string, i: any) => { got.push([u, i]);
  return u.startsWith("https://api.github.com/") ? new Response(...((x) => [typeof x === "string" ? x : JSON.stringify(x), { status: gh.code }] as const)(u.includes("/pulls/") ? gh.pull : gh.list)) : new Response(gh.diff, { status: gh.diffCode }); }) as any;
const base = `http://127.0.0.1:${server.port}`;
const seat = routerSeat({ key: KEY, base, terms: () => terms, secrets: () => secrets(), fetcher: ((u: string, i: any) => (u.startsWith(base) ? fetch(u, i) : github(u, i))) as any });
const ask = (over: Partial<TrialInput> = {}) => seat({ pr: PR, head: SHA, signal: AbortSignal.timeout(4_000), maxOutputTokens: 1000, day: "2026-12-27", ask: { model: MODEL, effort: "medium" }, hold: (m) => { held.push(m); }, ...over });
const fails = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as SeatError; } throw new Error("it answered"); };
const chats = () => seen.filter((s) => s.path === "/chat/completions");

describe("the call", () => {
  test("asks for no retention, no training, named hosts and a top price, and no second model", async () => {
    hosts.data.push(host("beta/fp8"), host("gamma", { safety_retention: true }), host("delta", { model_id: "z-ai/glm-5.3" }));
    const a = await ask();
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(["GET /endpoints/zdr", "POST /chat/completions"]);
    const b = chats()[0].body;
    expect(b.provider).toEqual({ zdr: true, data_collection: "deny", require_parameters: true, only: ["alpha", "beta/fp8"], max_price: { prompt: 1.4, completion: 4.4, request: 0, image: 0 } });
    expect(b).toMatchObject({ model: MODEL, max_tokens: 1000, stream: false, reasoning: { effort: "medium" } });
    for (const k of ["models", "plugins", "tools", "route"]) expect(b).not.toHaveProperty(k);
    expect(chats()[0].auth).toBe(`Bearer ${KEY}`);
    expect(a).toEqual({ verdict: "approve", findings: [], model: MODEL, cost_usd: 0.0123, tokens: { input: 1000, output: 100 } });
    await ask({ ask: { model: MODEL } });
    expect(chats()[1].body.messages).toEqual(b.messages);
    expect(chats()[1].body).not.toHaveProperty("reasoning");
  });
  test("a caller can only name the change: what is sent is its public diff and fixed words", async () => {
    await ask({ topic: "private topic", question: "private question", body: "private body", brief: { topic: "private topic", question: "private question", body: "private body" }, label: "public" } as any);
    const sent = JSON.stringify(chats()[0].body);
    expect(sent).not.toContain("private ");
    expect(chats()[0].body.messages[1].content).toStartWith("Topic: A change to a public repository\nQuestion: Is this change right and safe?");
    expect(sent).toContain("+new line");
    expect(chats()[0].body.messages[0].content).not.toContain("web search");
  });
  test("the diff is checked first: a private line is left out, a secret value or a check that can't run stops it, a long one is cut", async () => {
    gh.diff = DIFF.replace("new line", "for Examplename");
    await ask();
    expect(JSON.stringify(chats()[0].body)).not.toContain("Examplename");
    expect(JSON.stringify(chats()[0].body)).toContain("Left out by the privacy check");
    const long = DIFF.replaceAll("x.ts", "y.ts") + "+a line of words\n".repeat(4_000);
    gh = { ...gh, diff: DIFF + long, list: list([2, 1], [4_002, 1]) };
    await ask();
    expect(chats()[1].body.messages[1].content).toContain("Left out for room, not shown and not reviewed here: cain/y.ts");
    gh = { ...gh, diff: long, list: list([4_002, 1]) };
    expect((await fails(ask())).message).toContain("keeps no code hunk");
    gh = { ...gh, diff: DIFF.replace("new line", "k = made-up-secret-value"), list: list([2, 1]) };
    expect((await fails(ask())).message).toBe("the diff holds one of the App's own secret values; nothing was sent");
    gh.diff = DIFF.replace("new line", KEY);
    expect((await fails(ask())).message).toContain("secret values");
    gh.diff = DIFF;
    secrets = () => { throw new Error("made-up-secret-value"); };
    expect((await fails(ask())).message).toBe("the App's secret values can't be read to check the diff; nothing was sent");
    secrets = () => []; terms = null;
    expect((await fails(ask())).kind).toBe("refused");
    expect(chats().length).toBe(2);
  });
  test("the most it can cost is given before the send, and a no there sends nothing", async () => {
    await ask({ hold: (m) => { held.push(m); expect(chats()).toEqual([]); } });
    expect(held[0]).toBeCloseTo((Buffer.byteLength(JSON.stringify(chats()[0].body)) * 1.4 + 1000 * 4.4) / 1e6, 9);
    expect((await fails(ask({ hold: () => { throw new SeatError("cap", "no money"); } }))).kind).toBe("cap");
    expect((await fails(ask({ maxOutputTokens: NaN }))).message).toContain("no size limit");
    expect(chats().length).toBe(1);
  });
  test("their bill first, then our price for their count, then the most it can cost; a dated id kept as answered", async () => {
    answer = good({ model: `${MODEL}-20261201`, usage: { prompt_tokens: 1000, completion_tokens: 100 } });
    const a = await ask();
    expect(a.model).toBe(`${MODEL}-20261201`);
    answer = good({ model: `${MODEL}-2026-12-01` });
    expect((await ask()).model).toBe(`${MODEL}-2026-12-01`);
    expect(a.cost_usd).toBeCloseTo((1000 * 1.4 + 100 * 4.4) / 1e6, 9);
    for (const usage of [undefined, {}, { prompt_tokens: 1000 }, { completion_tokens: 5 }, { prompt_tokens: "1000", completion_tokens: 100, cost: -1 }]) {
      answer = good({ usage });
      const b = await ask();
      expect(b.cost_usd).toBe(held.at(-1)!);
      expect(b).not.toHaveProperty("tokens");
    }
    const cutOff = (f: (u: string, i: any) => Promise<Response>) => routerSeat({ key: KEY, base, terms: () => terms, secrets: () => [], fetcher: ((u: string, i: any) => (u.endsWith("/completions") ? f(u, i) : u.startsWith(base) ? fetch(u, i) : github(u, i))) as any })({
      pr: PR, head: SHA, signal: AbortSignal.timeout(4_000), maxOutputTokens: 1000, day: "2026-12-27", ask: { model: MODEL }, hold: (m) => { held.push(m); } });
    for (const f of [async () => new Response("<html>"), async () => { throw new Error("cut off"); }]) expect(await fails(cutOff(f))).toMatchObject({ cost_usd: held.at(-1)!, model: MODEL });
    expect(await fails(cutOff(async () => new Response("{}", { status: 503 })))).toMatchObject({ kind: "transient", cost_usd: 0 });
  });
  test("nothing is sent: a bad id, no price, no strict host, or a list that can't be read", async () => {
    for (const model of ["glm", "z-ai/glm:free", "Z-AI/glm", "openrouter/auto", "a/b/c", "../x", ""]) {
      expect(routerModel(model)).toBe(false);
      expect((await fails(ask({ ask: { model } }))).message).toContain("not a model id");
    }
    expect((await fails(ask({ ask: { model: "z-ai/no-price-known" } }))).message).toContain("no price");
    expect(seen).toEqual([]);
    expect(got).toEqual([]);
    for (const h of [{ data: [] }, {}, { data: [host("a", { safety_retention: true })] }, { data: [host("a", { safety_retention: undefined })] }, { data: [host("a", { model_id: `${MODEL}-20261201` })] },
      ...["max_tokens", "response_format", "reasoning"].map((k) => ({ data: [host("a", { supported_parameters: ["max_tokens", "response_format", "reasoning"].filter((x) => x !== k) })] }))]) {
      hosts = h;
      expect((await fails(ask())).message).toContain("no host");
    }
    listStatus = 500;
    expect((await fails(ask())).kind).toBe("transient");
    expect(chats()).toEqual([]);
  });
  test("a public change is read with no login, by its full sha, from its own base branch", async () => {
    const sig = AbortSignal.timeout(1000);
    gh.pull = pull({ base: { ref: "part/one" } });
    expect(await publicDiff(PR, SHA.toUpperCase(), sig, github)).toBe(DIFF);
    expect(got.map(([u]) => u)).toEqual([`https://api.github.com/repos/${SHIP_REPO}/pulls/7`, `https://api.github.com/repos/${SHIP_REPO}/compare/part/one...${SHA}?per_page=1`, `${REPO}/compare/${FROM}...${SHA}.diff`]);
    for (const [, i] of got) { expect(i).toMatchObject({ redirect: "manual", credentials: "omit" }); expect(i).not.toHaveProperty("headers"); }
  });
  test("anything else is refused or tried later, and never sent", async () => {
    for (const over of [{ head: "main" }, { head: SHA.slice(1) }, { pr: "https://github.com/example/other/pull/7" }, { pr: `${REPO}/issues/7` }, { pr: `${PR}/files` }, { pr: "" }]) expect((await fails(ask(over))).kind).toBe("refused");
    expect(got).toEqual([]);
    const now = { pull: pull(), list: list([2, 1]), diff: DIFF, code: 200, diffCode: 200 };
    const bad: [Partial<typeof gh>, string][] = [
      [{ pull: pull({ head: { sha: "b".repeat(40) } }) }, "own head"], [{ pull: {} }, "own head"], [{ pull: "<html>" }, "can't be read"], [{ pull: pull({ base: { ref: "a..b" } }) }, "base branch"], [{ pull: pull({ base: { ref: "a?b" } }) }, "base branch"],
      [{ code: 404 }, "without a login"], [{ code: 302 }, "without a login"], [{ diffCode: 404 }, "without a login"], [{ diffCode: 302 }, "without a login"], [{ diff: "" }, "no diff"], [{ diff: "<html>sign in" }, "no diff"],
      [{ list: "<html>" }, "can't be read"], [{ list: { files: [] } }, "can't be read"], [{ list: { merge_base_commit: { sha: FROM } } }, "can't be read"],
      [{ list: list([2, 1], [0, 0]) }, "cut off"], [{ list: list([3, 1]) }, "cut off"], [{ list: list([2, 2]) }, "cut off"], [{ diff: DIFF.slice(0, -2) }, "cut off"]];
    for (const [over, why] of bad) {
      gh = { ...now, ...over };
      const e = await fails(ask());
      expect(e).toMatchObject({ kind: "refused", cost_usd: 0 });
      expect(e.message).toContain(why);
    }
    for (const over of [{ code: 403 }, { code: 429 }, { diffCode: 502 }]) { gh = { ...now, ...over }; expect((await fails(ask())).kind).toBe("transient"); }
    const down = (async () => { throw new Error("made-up reason"); }) as any, off = AbortSignal.abort();
    expect(await fails(publicDiff(PR, SHA, AbortSignal.timeout(1000), down))).toMatchObject({ kind: "transient", message: "GitHub couldn't be reached; nothing was sent" });
    expect(await fails(publicDiff(PR, SHA, off, down))).toMatchObject({ kind: "timeout" });
    expect(seen).toEqual([]);
  });
  test("a host whose name covers a flagged one is left out", () => {
    const list = { data: [host("alpha"), host("alpha/eu", { safety_retention: true }), host("alpha/us"), host("alphabet")] };
    expect(strictHosts(list, MODEL, ["max_tokens"]).map((h) => h.tag)).toEqual(["alpha/us", "alphabet"]);
  });
  test("another model's or another host's answer is dropped, its cost kept", async () => {
    for (const over of [{ model: "x-ai/grok-4.7" }, { model: `${MODEL}-air` }, { model: `${MODEL}-2` }, { model: `${MODEL}-2507` }, { model: `${MODEL}-20261399` }, { model: undefined }, { provider: "OTHER" }, { provider: undefined }, { provider: "" }]) {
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

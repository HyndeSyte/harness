// The trial seat (Cain 0.35.34): one key at OpenRouter reaches model families no other seat has. Any model id of the
// form vendor/name, one call, no tools. The privacy fields and the hosts list are read from OpenRouter's own pages on
// 2026-12-27: docs/guides/routing/provider-selection, docs/guides/features/zdr, api-reference/endpoints/list-endpoints-zdr.
//  - provider.zdr: only hosts that keep nothing by default. By itself that still lets in "Safety Retention" hosts, which
//    may keep a prompt their safety check flags, unless the account forbids them. So the public list of such hosts is
//    read before each call, those marked safety_retention are left out, and the rest are named in provider.only.
//  - provider.data_collection "deny": only hosts that don't store or train on what is sent.
//  - no "models" list is ever sent: that is the only way OpenRouter moves a call to another model. The model that
//    answered is checked as well.
import { ANSWER_SCHEMA, REVIEW_PR, SeatError, classifyHttp, prompt, tokenCost, validateAnswer } from "../core.ts";
import { PRICES, price } from "../models.ts";
import { postJson, type Fetch, type SeatFn } from "./common.ts";

// What this route may take, set here and nowhere else: public text. A call with another label, or none, is refused.
const TAKES: readonly unknown[] = ["public"];
// How text gets that label: it is a change of our public repo (REVIEW_PR) as GitHub shows it to anyone. Read with no login and by its full sha (git's
// diff from where it left main), so a change that isn't public can't be read this way at all.
export async function publicDiff(pr: string, head: string, signal: AbortSignal, fetcher: Fetch = fetch): Promise<string> {
  if (!/^[0-9a-f]{40}$/i.test(head)) throw new SeatError("refused", "not a full commit id; nothing was sent");
  if (!REVIEW_PR.test(pr)) throw new SeatError("refused", "not a pull request of the public repo; nothing was sent");
  const res = await fetcher(`${pr.replace(/\/pull\/\d+$/, "")}/compare/main...${head}.diff`, { signal, redirect: "error", credentials: "omit" });
  const text = res.status === 200 ? await res.text() : "";
  if (!text.startsWith("diff --git ")) throw new SeatError("refused", "GitHub doesn't show this change without a login, or it is empty; nothing was sent");
  return text;
}

// vendor/name, lower case. No ":" (OpenRouter's variants) and never its own "openrouter/" names, which pick a model.
const MODEL = /^(?!openrouter\/)[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9.-]{0,79}$/;
export const routerModel = (id: unknown): id is string => typeof id === "string" && MODEL.test(id);
// The same model: its id, or that id with a date after it.
const same = (asked: string, got: unknown) => typeof got === "string" && (got === asked || (got.startsWith(`${asked}-`) && /^[\d-]+$/.test(got.slice(asked.length + 1))));

// The hosts of a model that keep nothing at all, from the list's rows. A row that doesn't say so plainly is no host. A
// host's name also covers its variants ("x" is x, x/fp8 and x/eu), so one that covers a flagged row is left out too.
export function strictHosts(list: any, model: string): { tag: string; name: string }[] {
  const rows = (Array.isArray(list?.data) ? list.data : []).filter((e: any) => same(model, e?.model_id) && typeof e.tag === "string" && e.tag);
  const flagged = rows.filter((e: any) => e.safety_retention !== false).map((e: any) => e.tag as string);
  return rows.filter((e: any) => e.safety_retention === false && Array.isArray(e.supported_parameters) && e.supported_parameters.includes("max_tokens")
    && !flagged.some((f: string) => f === e.tag || f.startsWith(`${e.tag}/`))).map((e: any) => ({ tag: e.tag, name: String(e.provider_name ?? "") }));
}

export function routerSeat(o: { key: string; base?: string; fetcher?: Fetch }): SeatFn {
  const base = o.base ?? "https://openrouter.ai/api/v1", fetcher = o.fetcher ?? fetch;
  const auth = { authorization: `Bearer ${o.key}` };
  return async (input) => {
    if (!TAKES.includes(input.label)) throw new SeatError("refused", "the text isn't labelled public; nothing was sent");
    const model = input.ask?.model;
    if (!routerModel(model)) throw new SeatError("refused", "not a model id of the form vendor/name; nothing was sent");
    if (!Object.hasOwn(PRICES, model)) throw new SeatError("refused", "no price is known for the model; nothing was sent");
    const hosts = strictHosts(await postJson(fetcher, `${base}/endpoints/zdr`, auth, undefined, input.signal, [o.key]), model);
    if (!hosts.length) throw new SeatError("refused", "no host of the model promises to keep nothing; nothing was sent");
    const most = price(model, input.day);
    // It has no web search, so its instructions don't ask for one.
    const p = prompt({ ...input.brief, needs_facts: false }, input.role);
    const j = await postJson(fetcher, `${base}/chat/completions`, auth, {
      model, stream: false, max_tokens: input.maxOutputTokens,
      messages: [{ role: "system", content: p.system }, { role: "user", content: p.user }],
      ...(input.ask!.effort ? { reasoning: { effort: input.ask!.effort } } : {}),
      response_format: { type: "json_schema", json_schema: { name: "review", strict: true, schema: ANSWER_SCHEMA } },
      provider: { zdr: true, data_collection: "deny", only: [...new Set(hosts.map((h) => h.tag))],
        max_price: { prompt: most.in, completion: most.out } },   // so our price is the most it can cost
    }, input.signal, [o.key]);
    const u = j?.usage ?? {}, inT = Number(u.prompt_tokens) || 0, outT = Number(u.completion_tokens) || 0;
    // Their own bill first; our price only when they don't say.
    const cost = typeof u.cost === "number" && u.cost >= 0 ? u.cost : tokenCost(model, input.day, inT, outT);
    const choice = j?.choices?.[0], failed = j?.error ?? choice?.error;
    // A 200 can still carry an error. Its words decide the kind only; they are never kept.
    if (failed) throw new SeatError(classifyHttp(Number(failed.code) || 500, JSON.stringify(failed)), "the service answered with an error", cost, model);
    if (!same(model, j?.model)) throw new SeatError("bad_output", "another model answered, or none was named; its answer was dropped", cost, model);
    if (j.provider && !hosts.some((h) => h.name === j.provider)) throw new SeatError("bad_output", "a host that wasn't asked for answered; its answer was dropped", cost, j.model);
    if (choice?.finish_reason === "length") throw new SeatError("bad_output", "the answer was cut off at its size limit", cost, j.model);
    const text = choice?.message?.content;
    if (typeof text !== "string" || !text.trim()) throw new SeatError("bad_output", "an empty answer", cost, j.model);
    const v = validateAnswer(text, true);
    if (!v.answer) throw new SeatError("bad_output", v.error!, cost, j.model);
    return { ...v.answer, model: j.model, cost_usd: cost, tokens: { input: inT, output: outT } };
  };
}

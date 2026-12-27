// The trial seat (Cain 0.35.34): one key at OpenRouter reaches model families no other seat has. Any model id of the
// form vendor/name, one call, no tools. The privacy fields and the hosts list are read from OpenRouter's own pages on
// 2026-12-27: docs/guides/routing/provider-selection, docs/guides/features/zdr, api-reference/endpoints/list-endpoints-zdr.
//  - provider.zdr: only hosts that keep nothing by default. By itself that still lets in "Safety Retention" hosts, which
//    may keep a prompt their safety check flags, unless the account forbids them. So the public list of such hosts is
//    read before each call, those marked safety_retention are left out, and the rest are named in provider.only.
//    The account's own "zero retention only" setting stays the backstop for what the list gets wrong.
//  - provider.data_collection "deny": only hosts that don't store or train on what is sent.
//  - no "models" list is ever sent: that is the only way OpenRouter moves a call to another model. The model that
//    answered is checked as well.
import { ANSWER_SCHEMA, REVIEW_HEAD, REVIEW_PR, SeatError, classifyHttp, prompt, tokenCost, validYmd, validateAnswer, type TermsText } from "../core.ts";
import { diffBody, diffFiles } from "../diff.ts";
import { PRICES, price } from "../models.ts";
import { postJson, type Fetch, type SeatAnswer } from "./common.ts";

// What a caller hands over: which change, never a text. What is sent is that change's public diff, read here, and the
// fixed words below. hold gets the most the call can cost right before it is sent; if it throws, nothing is sent.
export type TrialInput = { pr: string; head: string; ask: { model: string; effort?: string }; signal: AbortSignal;
  maxOutputTokens: number; day: string; hold: (most: number) => void };
export type TrialFn = (input: TrialInput) => Promise<SeatAnswer>;
const TOPIC = "A change to a public repository", QUESTION = "Is this change right and safe? Name what is wrong, the most serious first.";

const no = (why: string) => new SeatError("refused", `${why}; nothing was sent`);
// One read from GitHub as anyone could make it: no login, no redirect followed.
async function readPublic(url: string, signal: AbortSignal, fetcher: Fetch): Promise<string> {
  let status = 0, text = "";
  try {
    const res = await fetcher(url, { signal, redirect: "manual", credentials: "omit" });
    status = res.status;
    if (status === 200) text = await res.text();
  } catch {
    if (signal.aborted) throw new SeatError("timeout", "GitHub didn't answer before the deadline; nothing was sent");
    throw new SeatError("transient", "GitHub couldn't be reached; nothing was sent");
  }
  if (status === 403 || status === 429 || status >= 500) throw new SeatError("transient", `GitHub answered HTTP ${status}; nothing was sent`);
  if (status !== 200) throw no("GitHub doesn't show this change without a login");
  return text;
}
// A pull request's change as GitHub shows it to anyone. head must be the pull request's own. The diff is read by full
// shas, from where the change left the branch it goes to, and must hold every file and line GitHub lists for that same
// comparison, so one cut off at a size limit is refused. (The pull request's own counts go stale when part of it lands.)
export async function publicDiff(pr: string, head: string, signal: AbortSignal, fetcher: Fetch = fetch): Promise<string> {
  if (!REVIEW_HEAD.test(head)) throw no("not a full commit id");
  if (!REVIEW_PR.test(pr)) throw no("not a pull request of the public repo");
  const [, repo, n] = /github\.com\/(.+)\/pull\/(\d+)$/i.exec(pr)!, sha = head.toLowerCase();
  const about = async (path: string): Promise<any> => {
    try { return JSON.parse(await readPublic(`https://api.github.com/repos/${repo}/${path}`, signal, fetcher)); }
    catch (e) { throw e instanceof SeatError ? e : no("GitHub's word on the change can't be read"); }
  };
  const pull = await about(`pulls/${n}`), ref = pull?.base?.ref;
  if (pull?.head?.sha !== sha) throw no("the commit isn't the pull request's own head");
  if (typeof ref !== "string" || !/^[\w.\/-]+$/.test(ref) || ref.includes("..")) throw no("the pull request's base branch can't be read");
  const listed = await about(`compare/${ref}...${sha}?per_page=1`), from = listed?.merge_base_commit?.sha;   // per_page: its commits, not its files
  if (!REVIEW_HEAD.test(from) || !Array.isArray(listed.files)) throw no("GitHub's word on the change can't be read");
  const text = await readPublic(`https://github.com/${repo}/compare/${from}...${sha}.diff`, signal, fetcher);
  if (!text.startsWith("diff --git ")) throw no("GitHub shows no diff for this change");
  let files: string[];
  try { files = diffFiles(text).map((f) => f.text); } catch (e) { throw no((e as Error).message); }
  const lines = files.flatMap((f) => { const all = f.split("\n"), at = all.findIndex((l) => l.startsWith("@@")); return at < 0 ? [] : all.slice(at); });
  const count = (c: string) => lines.filter((l) => l.startsWith(c)).length;
  const says = (k: string) => listed.files.reduce((t: number, f: any) => t + f?.[k], 0);
  if (!text.endsWith("\n") || files.length !== listed.files.length || count("+") !== says("additions") || count("-") !== says("deletions")) throw no("the diff may be cut off");
  return text;
}

// vendor/name, lower case. No ":" (OpenRouter's variants) and never its own "openrouter/" names, which pick a model.
const MODEL = /^(?!openrouter\/)[a-z0-9][a-z0-9-]{0,39}\/[a-z0-9][a-z0-9.-]{0,79}$/;
export const routerModel = (id: unknown): id is string => typeof id === "string" && MODEL.test(id);
// The model that answered is the one asked for: its id, or that id with a date after it.
const same = (asked: string, got: unknown) => typeof got === "string" && (got === asked
  || (got.startsWith(`${asked}-`) && validYmd(got.slice(asked.length + 1).replace(/^(\d{4})-(\d\d)-(\d\d)$/, "$1$2$3"))));

// The hosts of a model that keep nothing at all, from the list's rows. A row that doesn't say so plainly is no host. A
// host's name also covers its variants ("x" is x, x/fp8 and x/eu), so one that covers a flagged row is left out too.
// needs: the settings a host must say it follows; one it doesn't know could be ignored, the size limit with them.
export function strictHosts(list: any, model: string, needs: string[]): { tag: string; name: string }[] {
  const rows = (Array.isArray(list?.data) ? list.data : []).filter((e: any) => e?.model_id === model && typeof e.tag === "string" && e.tag);
  const flagged = rows.filter((e: any) => e.safety_retention !== false).map((e: any) => e.tag as string);
  return rows.filter((e: any) => e.safety_retention === false && Array.isArray(e.supported_parameters) && needs.every((n) => e.supported_parameters.includes(n))
    && !flagged.some((f: string) => f === e.tag || f.startsWith(`${e.tag}/`))).map((e: any) => ({ tag: e.tag, name: String(e.provider_name ?? "") }));
}

// terms and secrets have no default: the private-terms list as the runner reads it, and the App's own secret values.
export function routerSeat(o: { key: string; terms: () => TermsText; secrets: () => string[]; base?: string; fetcher?: Fetch }): TrialFn {
  const base = o.base ?? "https://openrouter.ai/api/v1", fetcher = o.fetcher ?? fetch;
  const auth = { authorization: `Bearer ${o.key}` };
  return async (input) => {
    const { model, effort } = input.ask, max = input.maxOutputTokens;
    if (!routerModel(model)) throw no("not a model id of the form vendor/name");
    if (!Object.hasOwn(PRICES, model)) throw no("no price is known for the model");
    if (!Number.isSafeInteger(max) || max < 1) throw no("no size limit for the answer");
    const diff = await publicDiff(input.pr, input.head, input.signal, fetcher);
    let secrets: string[], body: string;
    try { secrets = [o.key, ...o.secrets()]; } catch { throw no("the App's secret values can't be read to check the diff"); }
    if (secrets.some((s) => diff.includes(s))) throw no("the diff holds one of the App's own secret values");
    // It leaves out each private line, cuts to the review's own room, then checks the whole of what is left.
    try { body = diffBody(diff, o.terms()); } catch (e) { throw no((e as Error).message); }
    const p = prompt({ topic: TOPIC, question: QUESTION, body, needs_facts: false, consequential: false }, "reviewer");
    const hosts = strictHosts(await postJson(fetcher, `${base}/endpoints/zdr`, auth, undefined, input.signal, [o.key]), model,
      ["max_tokens", "response_format", ...(effort ? ["reasoning"] : [])]);
    if (!hosts.length) throw no("no host of the model promises to keep nothing and follows every setting");
    const top = price(model, input.day);
    const request = {
      model, stream: false, max_tokens: max,
      messages: [{ role: "system", content: p.system }, { role: "user", content: p.user }],
      ...(effort ? { reasoning: { effort } } : {}),
      response_format: { type: "json_schema", json_schema: { name: "review", strict: true, schema: ANSWER_SCHEMA } },
      provider: { zdr: true, data_collection: "deny", require_parameters: true, only: [...new Set(hosts.map((h) => h.tag))],
        // No host dearer per token than our price, and none that adds a fee per request or image.
        max_price: { prompt: top.in, completion: top.out, request: 0, image: 0 } },
    };
    // The most it can cost at those prices: a token is never less than a byte of the request, and the answer, its
    // reasoning included, is at most max tokens.
    const most = tokenCost(model, input.day, Buffer.byteLength(JSON.stringify(request)), max);
    input.hold(most);
    let j: any;
    try { j = await postJson(fetcher, `${base}/chat/completions`, auth, request, input.signal, [o.key]); }
    catch (e) {
      // Only an HTTP error says it wasn't run; with no readable answer it may be billed, so it counts at the most.
      if (e instanceof SeatError && !e.message.startsWith("HTTP ")) { e.cost_usd = most; e.model = model; }
      throw e;
    }
    const u = j?.usage ?? {}, inT = u.prompt_tokens, outT = u.completion_tokens;
    const counted = Number.isSafeInteger(inT) && inT > 0 && Number.isSafeInteger(outT) && outT >= 0;
    // Their own bill first, then our price for the tokens they counted; with neither, the most it can cost.
    const cost = Number.isFinite(u.cost) && u.cost >= 0 ? u.cost : counted ? tokenCost(model, input.day, inT, outT) : most;
    const choice = j?.choices?.[0], failed = j?.error ?? choice?.error;
    // A 200 can still carry an error. Its words decide the kind only; they are never kept.
    if (failed) throw new SeatError(classifyHttp(Number(failed.code) || 500, JSON.stringify(failed)), "the service answered with an error", cost, model);
    if (!same(model, j?.model)) throw new SeatError("bad_output", "another model answered, or none was named; its answer was dropped", cost, model);
    if (!hosts.some((h) => h.name && h.name === j.provider)) throw new SeatError("bad_output", "a host that wasn't asked for answered, or none was named; its answer was dropped", cost, j.model);
    if (choice?.finish_reason === "length") throw new SeatError("bad_output", "the answer was cut off at its size limit", cost, j.model);
    const text = choice?.message?.content;
    if (typeof text !== "string" || !text.trim()) throw new SeatError("bad_output", "an empty answer", cost, j.model);
    const v = validateAnswer(text, true);
    if (!v.answer) throw new SeatError("bad_output", v.error!, cost, j.model);
    return { ...v.answer, model: j.model, cost_usd: cost, ...(counted ? { tokens: { input: inT, output: outT } } : {}) };
  };
}

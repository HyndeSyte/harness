// Claude seat: a fresh Claude with no access to Cain's conversation, on the API
// key from his linked Console org (the plan's monthly API credit). It is the
// fourth seat and the stand-in; it never counts as an independent family.
// Read 2026-11-08 (platform.claude.com): model "claude-opus-5-5", JSON outputs via
// output_config.format {type: "json_schema", schema}; the web search tool
// (web_search_20250305, $10 per 1,000 searches) always cites, and citations can't
// be combined with output_config.format, so a search run asks for JSON in text and
// the answer is checked against the same schema.
// Effort, read 2026-11-29 (platform.claude.com/docs/en/build-with-claude/effort and /thinking):
// output_config.effort ("low" | "medium" | "high" | "xhigh" | "max"); claude-opus-5-5 defaults to
// "medium" and its adaptive thinking is always on (thinking: {type: "adaptive"} is the default and
// the only accepted mode). A consequential brief sends both explicitly at "high"; thinking counts
// toward max_tokens, so the runner gives that call a larger max_tokens (runner.ts maxOutHigh).
// Thinking blocks ("thinking", "redacted_thinking") can come before the answer's text block.
// The models list, read 2026-11-29 (platform.claude.com/docs/en/api/models/list): GET /v1/models,
// limit up to 1000, after_id paging while has_more; each entry has id, line, lifecycle, retires_at.
import { ANSWER_SCHEMA, CLAUDE_SEARCH_USD, SeatError, prompt, tokenCost, validateAnswer } from "../core.ts";
import { getJson, highEffort, modelLabel, postJson, type Fetch, type ListModels, type ModelInfo, type SeatFn } from "./common.ts";

export type ClaudeOptions = { key: string; base?: string; model?: string; selftestModel?: string; version?: string; fetch?: Fetch };

export function claudeSeat(o: ClaudeOptions): SeatFn {
  const base = o.base ?? "https://api.anthropic.com";
  const fetcher = o.fetch ?? fetch;
  return async (input) => {
    const model = input.selftest ? (o.selftestModel ?? o.model ?? "claude-opus-5-5") : (o.model ?? "claude-opus-5-5");
    const p = prompt(input.brief, input.role);
    const search = !input.selftest && (input.brief.needs_facts || input.role === "facts-stand-in");
    const body: any = { model, max_tokens: input.maxOutputTokens, system: p.system, messages: [{ role: "user", content: p.user }] };
    if (search) {
      body.tools = [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }];
      body.system += `\nEnd your answer with only a JSON object of this shape, nothing after it: ${JSON.stringify(ANSWER_SCHEMA)}`;
    } else {
      body.output_config = { format: { type: "json_schema", schema: ANSWER_SCHEMA } };
    }
    if (highEffort(input)) {
      body.thinking = { type: "adaptive" };
      body.output_config = { ...(body.output_config ?? {}), effort: "high" };
    }
    const headers = { "x-api-key": o.key, "anthropic-version": o.version ?? "2026-10-21" };
    let inT = 0, outT = 0, searches = 0, text = "", answered = "", stop = "";
    const texts: string[] = [];
    // A long search turn can pause; it continues by sending the turn back as is.
    for (let round = 0; round < 3; round++) {
      const j = await postJson(fetcher, `${base}/v1/messages`, headers, body, input.signal, [o.key]);
      const u = j?.usage ?? {};
      inT += Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
      outT += Number(u.output_tokens ?? 0);
      searches += Number(u.server_tool_use?.web_search_requests ?? 0);
      answered = j?.model ?? answered;
      stop = String(j?.stop_reason ?? "");
      const blocks = Array.isArray(j?.content) ? j.content : [];
      // Only text blocks are the answer: thinking blocks, which can come first, and tool blocks are not.
      for (const c of blocks) if (c?.type === "text" && typeof c.text === "string") { texts.push(c.text); text += c.text; }
      if (stop !== "pause_turn") break;
      body.messages = [...body.messages, { role: "assistant", content: blocks }];
    }
    const cost = tokenCost(model, input.day, inT, outT) + searches * CLAUDE_SEARCH_USD;
    if (stop === "refusal") throw new SeatError("refused", "Claude declined the brief", cost);
    if (stop === "max_tokens") throw new SeatError("bad_output", "the answer ran out of room before it finished", cost);
    if (!text.trim()) throw new SeatError("bad_output", "an empty answer", cost);
    // The whole text first (a search answer's text comes split around its citations); failing that,
    // the last text block alone, which is the answer when a note came before it.
    let v = validateAnswer(text, search);
    const last = [...texts].reverse().find((t) => t.trim());
    if (!v.answer && last && last !== text) { const w = validateAnswer(last, search); if (w.answer) v = w; }
    if (!v.answer) throw new SeatError("bad_output", v.error!, cost);
    return { ...v.answer, model: modelLabel(model, answered), cost_usd: cost, tokens: { input: inT, output: outT }, searches };
  };
}

// The models the key can use, for the monthly model check (runner.ts). Read only.
export function claudeModels(o: Pick<ClaudeOptions, "key" | "base" | "version" | "fetch">): ListModels {
  const base = o.base ?? "https://api.anthropic.com";
  const fetcher = o.fetch ?? fetch;
  return async (signal) => {
    const headers = { "x-api-key": o.key, "anthropic-version": o.version ?? "2026-10-21" };
    const out: ModelInfo[] = [];
    let after = "";
    for (let page = 0; page < 10; page++) {
      const j = await getJson(fetcher, `${base}/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ""}`, headers, signal, [o.key]);
      for (const m of Array.isArray(j?.data) ? j.data : []) {
        if (typeof m?.id !== "string") continue;
        out.push({ id: m.id, ...(typeof m.line === "string" ? { family: `claude-${m.line}` } : {}),
          ...(m.lifecycle === "deprecated" ? { deprecated: true } : {}),
          ...(typeof m.retires_at === "string" ? { retires_at: m.retires_at.slice(0, 10) } : {}) });
      }
      if (!j?.has_more || typeof j?.last_id !== "string" || !j.last_id) break;
      after = j.last_id;
    }
    return out;
  };
}

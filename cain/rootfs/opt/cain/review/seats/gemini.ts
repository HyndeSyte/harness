// Gemini seat: the Gemini API's generateContent with a JSON schema, and Google
// Search grounding when the brief needs current facts. Paid (prepaid) key only:
// the paid tier doesn't use prompts to improve Google's products.
// Request shape read 2026-11-08 at aistudio.google.com/docs/structured-output
// (REST: generationConfig.responseFormat.text {mimeType, schema}; the SDK name
// responseJsonSchema is the same setting). GEMINI_SCHEMA_FIELD switches between them.
// Thinking, read 2026-11-29 (aistudio.google.com/docs/thinking?generate-content=true, the
// generateContent version of ai.google.dev/gemini-api/docs/thinking): generationConfig.thinkingConfig
// .thinkingLevel; gemini-3.8-flash and gemini-4-argon both default to "medium" and take "low",
// "medium" or "high" (thinkingBudget is deprecated on Gemini 4 and refused beside thinkingLevel).
// A consequential brief sends "high"; thought tokens count toward maxOutputTokens, so the runner
// gives that call a larger cap (runner.ts maxOutHigh).
// The models list, read 2026-11-29 (aistudio.google.com/api-reference/models/list-models):
// GET /v1beta/models, pageSize up to 1000, pageToken paging; each entry's name is "models/<id>".
import { ANSWER_SCHEMA, SeatError, prompt, tokenCost, validateAnswer } from "../core.ts";
import { getJson, highEffort, modelLabel, postJson, type Fetch, type ListModels, type ModelInfo, type SeatFn } from "./common.ts";

export type GeminiOptions = {
  key: string; base?: string; model?: string; bigModel?: string;
  schemaField?: "responseFormat" | "responseJsonSchema"; fetch?: Fetch;
};

export function geminiSeat(o: GeminiOptions): SeatFn {
  const base = o.base ?? "https://generativelanguage.googleapis.com";
  const fetcher = o.fetch ?? fetch;
  return async (input) => {
    const b = input.brief;
    // High-stakes reviews get the flagship; everything else the Flash model.
    const model = input.selftest ? (o.model ?? "gemini-3.8-flash")
      : b.consequential ? (o.bigModel ?? "gemini-4-argon") : (o.model ?? "gemini-3.8-flash");
    const p = prompt(b, input.role);
    const schema = o.schemaField === "responseJsonSchema"
      ? { responseMimeType: "application/json", responseJsonSchema: ANSWER_SCHEMA }
      : { responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: ANSWER_SCHEMA } } };
    const body: any = {
      systemInstruction: { parts: [{ text: p.system }] },
      contents: [{ role: "user", parts: [{ text: p.user }] }],
      generationConfig: { maxOutputTokens: input.maxOutputTokens, ...schema,
        ...(highEffort(input) ? { thinkingConfig: { thinkingLevel: "high" } } : {}) },
    };
    if (b.needs_facts && !input.selftest) body.tools = [{ googleSearch: {} }];
    const j = await postJson(fetcher, `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { "x-goog-api-key": o.key }, body, input.signal, [o.key]);
    const cand = j?.candidates?.[0];
    if (j?.promptFeedback?.blockReason) throw new SeatError("refused", `Gemini blocked the brief (${String(j.promptFeedback.blockReason).slice(0, 40)})`);
    const text = (cand?.content?.parts ?? []).filter((x: any) => typeof x?.text === "string" && !x.thought).map((x: any) => x.text).join("");
    const u = j?.usageMetadata ?? {};
    const input_t = Number(u.promptTokenCount ?? 0) + Number(u.toolUsePromptTokenCount ?? 0);
    const output_t = Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0);
    const cost = tokenCost(model, input.day, input_t, output_t);
    if (cand?.finishReason === "MAX_TOKENS") throw new SeatError("bad_output", "the answer ran out of room before it finished", cost);
    if (!text.trim()) throw new SeatError("bad_output", `an empty answer (${String(cand?.finishReason ?? "no reason given").slice(0, 40)})`, cost);
    const v = validateAnswer(text);
    if (!v.answer) throw new SeatError("bad_output", v.error!, cost);
    const searches = (cand?.groundingMetadata?.webSearchQueries ?? []).length;
    return { ...v.answer, model: modelLabel(model, j?.modelVersion), cost_usd: cost,
      tokens: { input: input_t, output: output_t }, searches };
  };
}

// The models the key can use, for the monthly model check (runner.ts). Read only; the key goes in
// its header, never in the address.
export function geminiModels(o: Pick<GeminiOptions, "key" | "base" | "fetch">): ListModels {
  const base = o.base ?? "https://generativelanguage.googleapis.com";
  const fetcher = o.fetch ?? fetch;
  return async (signal) => {
    const out: ModelInfo[] = [];
    let token = "";
    for (let page = 0; page < 10; page++) {
      const j = await getJson(fetcher, `${base}/v1beta/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`,
        { "x-goog-api-key": o.key }, signal, [o.key]);
      for (const m of Array.isArray(j?.models) ? j.models : [])
        if (typeof m?.name === "string") out.push({ id: m.name.replace(/^models\//, "") });
      if (typeof j?.nextPageToken !== "string" || !j.nextPageToken) break;
      token = j.nextPageToken;
    }
    return out;
  };
}

// Gemini seat: the Gemini API's generateContent with a JSON schema, and Google
// Search grounding when the brief needs current facts. Paid (prepaid) key only:
// the paid tier doesn't use prompts to improve Google's products.
// Request shape read 2026-11-08 at aistudio.google.com/docs/structured-output
// (REST: generationConfig.responseFormat.text {mimeType, schema}; the SDK name
// responseJsonSchema is the same setting). GEMINI_SCHEMA_FIELD switches between them.
// thinkingConfig.thinkingLevel (LOW, MEDIUM, HIGH): ai.google.dev/api/generate-content, read 2026-12-27.
import { ANSWER_SCHEMA, SeatError, prompt, tokenCost, validateAnswer } from "../core.ts";
import { pick } from "../models.ts";
import { modelLabel, postJson, type Fetch, type SeatFn } from "./common.ts";

export type GeminiOptions = {
  key: string; base?: string;
  schemaField?: "responseFormat" | "responseJsonSchema"; fetch?: Fetch;
};

export function geminiSeat(o: GeminiOptions): SeatFn {
  const base = o.base ?? "https://generativelanguage.googleapis.com";
  const fetcher = o.fetch ?? fetch;
  return async (input) => {
    const b = input.brief;
    const { model, effort } = input.use ?? pick("gemini", b, input.selftest);
    const p = prompt(b, input.role);
    const schema = o.schemaField === "responseJsonSchema"
      ? { responseMimeType: "application/json", responseJsonSchema: ANSWER_SCHEMA }
      : { responseFormat: { text: { mimeType: "APPLICATION_JSON", schema: ANSWER_SCHEMA } } };
    const body: any = {
      systemInstruction: { parts: [{ text: p.system }] },
      contents: [{ role: "user", parts: [{ text: p.user }] }],
      generationConfig: { maxOutputTokens: input.maxOutputTokens, ...(effort ? { thinkingConfig: { thinkingLevel: effort.toUpperCase() } } : {}), ...schema },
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
    const cost = tokenCost(model, input.day, input_t, output_t, input.use?.price);
    const label = modelLabel(model, j?.modelVersion);
    if (cand?.finishReason === "MAX_TOKENS") throw new SeatError("bad_output", "the answer ran out of room before it finished", cost, label, true);
    if (!text.trim()) throw new SeatError("bad_output", `an empty answer (${String(cand?.finishReason ?? "no reason given").slice(0, 40)})`, cost, label);
    const v = validateAnswer(text);
    if (!v.answer) throw new SeatError("bad_output", v.error!, cost, label);
    const searches = (cand?.groundingMetadata?.webSearchQueries ?? []).length;
    return { ...v.answer, model: label, cost_usd: cost,
      tokens: { input: input_t, output: output_t }, searches };
  };
}

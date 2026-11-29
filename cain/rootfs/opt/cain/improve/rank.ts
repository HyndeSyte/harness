// The problem-finder's two Claude calls a day (Cain 0.20.0), on the Claude seat's key only (the
// review service's anthropic key; never another seat's):
//   1. classify (claude-haiku-5-5): each of his messages in the window, a push or not, and which merged
//      pull requests fix something a change merged in the 14 days before them shipped (escaped defects).
//      Judgment, not keyword rules: he has said more than once that title-word rules are too blunt.
//   2. rank (claude-opus-5-5, adaptive thinking): given the signals, up to 3 causes, each with its
//      evidence, the smallest fix that would stop it recurring (the record's rule R-005), and whether
//      that fix would loosen a limit or need his OK.
// Both ask for JSON in a fixed shape (structured outputs) and are checked against it here: any answer
// out of shape is a failure, and a failed rank files nothing that day. Only text that passed the privacy
// check (signals.ts redact) goes into a prompt, and the prompt is checked again whole before it is sent.
// Nothing a model writes ever goes into a relay line: those are templates (main.ts).
import { tokenCost, SeatError } from "../review/core.ts";
import { postJson, type Fetch } from "../review/seats/common.ts";

export type Effort = "low" | "medium" | "high";
export type CallInput = { model: string; system: string; user: string; schema: object; maxTokens: number; effort: Effort; signal: AbortSignal };
export type CallOutput = { text: string; model: string; input: number; output: number; stop: string };
export type ClaudeCall = (i: CallInput) => Promise<CallOutput>;

// One Messages call. Thinking is adaptive (the only kind these models take); structured outputs and
// effort sit in output_config. A refusal or an answer cut at max_tokens is a failure the caller sees.
export function claudeCall(o: { key: string; base?: string; version?: string; fetch?: Fetch }): ClaudeCall {
  const base = o.base ?? "https://api.anthropic.com";
  const fetcher = o.fetch ?? fetch;
  return async (i) => {
    const body = {
      model: i.model, max_tokens: i.maxTokens, system: i.system,
      messages: [{ role: "user", content: i.user }],
      thinking: { type: "adaptive" },
      output_config: { effort: i.effort, format: { type: "json_schema", schema: i.schema } },
    };
    const headers = { "x-api-key": o.key, "anthropic-version": o.version ?? "2026-10-21" };
    const j = await postJson(fetcher, `${base}/v1/messages`, headers, body, i.signal, [o.key]);
    const u = j?.usage ?? {};
    const input = Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0);
    const output = Number(u.output_tokens ?? 0);
    const blocks = Array.isArray(j?.content) ? j.content : [];
    const text = blocks.filter((c: any) => c?.type === "text").map((c: any) => String(c.text ?? "")).join("");
    return { text, model: String(j?.model ?? i.model), input, output, stop: String(j?.stop_reason ?? "") };
  };
}

// The most a call could cost, before it is sent: the prompt's length (3 characters a token, as the
// review seats estimate) and the whole output cap.
export function estimateUsd(model: string, day: string, system: string, user: string, maxTokens: number): number {
  return tokenCost(model, day, Math.ceil((system.length + user.length) / 3), maxTokens);
}
export const costOf = (model: string, day: string, o: Pick<CallOutput, "input" | "output">) => tokenCost(model, day, o.input, o.output);

// ---- 1. classify ----
export const CLASSIFY_MAX_TOKENS = 6_000;
export const CLASSIFY_SCHEMA = {
  type: "object", additionalProperties: false, required: ["messages", "escaped"],
  properties: {
    messages: { type: "array", items: { type: "object", additionalProperties: false, required: ["n", "push"],
      properties: { n: { type: "integer" }, push: { type: "boolean" } } } },
    escaped: { type: "array", items: { type: "object", additionalProperties: false, required: ["pr", "fixes"],
      properties: { pr: { type: "integer" }, fixes: { type: "integer" } } } },
  },
};
export const CLASSIFY_SYSTEM = [
  "You sort messages a busy owner sent to the AI staff that runs his personal systems, and you read short pull request summaries from the same system.",
  "Part 1. For each numbered message, decide if it is a push: he had to chase, correct or complain about something stuck, slow, wasteful, broken, forgotten or repeated, or ask again for something that should already have happened. A message that only asks for new work, answers a question, says yes or no, or gives a go is not a push. A message shown as [private] is hidden: decide from nothing and answer push false.",
  "Part 2. Each pull request is listed with its number, when it merged, its title and the start of its description. Name each merged pull request in the 'recent' list that fixes something a pull request in the 'earlier' list (merged at most 14 days before it) shipped: the later one repairs a defect the earlier one introduced. Only clear cases; a follow-up that adds new behavior is not a fix.",
  "Answer every message number exactly once. Answer only in the JSON shape asked for.",
].join("\n");
export type ClassifyIn = { messages: string[]; recent: { pr: number; merged: string; text: string }[]; earlier: { pr: number; merged: string; text: string }[] };
export function classifyPrompt(c: ClassifyIn): string {
  const m = c.messages.map((t, i) => `[${i + 1}] ${t}`).join("\n") || "(none)";
  const line = (p: ClassifyIn["recent"][number]) => `#${p.pr} merged ${p.merged.slice(0, 10)}: ${p.text}`;
  return `Messages:\n${m}\n\nRecent merged pull requests:\n${c.recent.map(line).join("\n") || "(none)"}\n\nEarlier merged pull requests:\n${c.earlier.map(line).join("\n") || "(none)"}\n`;
}
export type Classified = { push: boolean[]; escaped: { pr: number; fixes: number }[] };
export function validateClassify(text: string, c: ClassifyIn): { ok: true; value: Classified } | { ok: false; why: string } {
  let j: any;
  try { j = JSON.parse(text); } catch { return { ok: false, why: "not JSON" }; }
  if (!j || typeof j !== "object" || Array.isArray(j) || Object.keys(j).sort().join() !== "escaped,messages") return { ok: false, why: "not the agreed shape" };
  if (!Array.isArray(j.messages) || !Array.isArray(j.escaped)) return { ok: false, why: "not the agreed shape" };
  const push: (boolean | undefined)[] = c.messages.map(() => undefined);
  for (const x of j.messages) {
    if (!x || typeof x !== "object" || Object.keys(x).sort().join() !== "n,push" || !Number.isInteger(x.n) || typeof x.push !== "boolean") return { ok: false, why: "a message's answer is out of shape" };
    if (x.n < 1 || x.n > push.length || push[x.n - 1] !== undefined) return { ok: false, why: "a message number is wrong or doubled" };
    push[x.n - 1] = x.push;
  }
  if (push.some((p) => p === undefined)) return { ok: false, why: "a message has no answer" };
  const recent = new Map(c.recent.map((p) => [p.pr, p])), earlier = new Map(c.earlier.map((p) => [p.pr, p]));
  const escaped: Classified["escaped"] = [];
  for (const x of j.escaped) {
    if (!x || typeof x !== "object" || Object.keys(x).sort().join() !== "fixes,pr" || !Number.isInteger(x.pr) || !Number.isInteger(x.fixes)) return { ok: false, why: "an escaped-defect answer is out of shape" };
    const a = recent.get(x.pr), b = earlier.get(x.fixes) ?? recent.get(x.fixes);
    // Kept only when it is a pair the data allows: the fix merged after what it fixes, within 14 days.
    if (!a || !b || x.pr === x.fixes) continue;
    const gap = Date.parse(a.merged) - Date.parse(b.merged);
    if (!(gap > 0 && gap <= 14 * 86_400_000)) continue;
    if (!escaped.some((e) => e.pr === x.pr)) escaped.push({ pr: x.pr, fixes: x.fixes });
  }
  return { ok: true, value: { push: push as boolean[], escaped } };
}

// ---- 2. rank ----
export const RANK_MAX_TOKENS = 12_000;
export const RANK_SCHEMA = {
  type: "object", additionalProperties: false, required: ["causes"],
  properties: {
    causes: { type: "array", items: { type: "object", additionalProperties: false,
      required: ["key", "title", "evidence", "smallest_fix", "loosens"],
      properties: {
        key: { type: "string" }, title: { type: "string" },
        evidence: { type: "array", items: { type: "string" } },
        smallest_fix: { type: "string" }, loosens: { type: "boolean" },
      } } },
  },
};
export const RANK_SYSTEM = [
  "You find the causes behind recurring problems in a small automated system that builds, reviews and ships code changes for its owner, and runs his errands. The owner should not have to push on anything: the system finds its own problems.",
  "You get this week's signals: numbers and short evidence lines about his pushes, stuck open items, failed checks, rework on shipped changes, time to land, review rounds, spend and defects that escaped.",
  "Return up to 3 causes, most costly first (his time first, then repeated rework, then money). A cause is the kind of failure, not one instance: ask what else would fail the same way, and name that.",
  "For each cause:",
  "- key: a short stable slug for the cause, lower case letters, digits and hyphens, 3 to 40 characters (the same cause on another day should get the same key, so name the mechanism, not today's instance).",
  "- title: one plain sentence the owner understands, no internal codes (no item numbers like P12, no pull request numbers, no commit hashes, no jargon).",
  "- evidence: 1 to 6 short lines, each naming its source (a file, a pull request number, an item id, a check name, a count).",
  "- smallest_fix: the smallest test, gate or code change that would have caught it or stops it coming back, general enough to catch the same kind of failure elsewhere. Not a reminder, not a note, not a process step for a person.",
  "- loosens: true when the fix would loosen a security limit, a spend cap, a permission, a review rule or anything else that needs the owner's own OK; false otherwise.",
  "If nothing in the signals points to a real recurring cause, return an empty list. Answer only in the JSON shape asked for.",
].join("\n");
export type Cause = { key: string; title: string; evidence: string[]; smallest_fix: string; loosens: boolean };
export const CAUSE_KEY = /^[a-z0-9][a-z0-9-]{2,39}$/;
export function validateRank(text: string): { ok: true; causes: Cause[] } | { ok: false; why: string } {
  let j: any;
  try { j = JSON.parse(text); } catch { return { ok: false, why: "not JSON" }; }
  if (!j || typeof j !== "object" || Array.isArray(j) || Object.keys(j).join() !== "causes" || !Array.isArray(j.causes)) return { ok: false, why: "not the agreed shape" };
  if (j.causes.length > 3) return { ok: false, why: "more than 3 causes" };
  const out: Cause[] = [];
  for (const c of j.causes) {
    if (!c || typeof c !== "object" || Object.keys(c).sort().join() !== "evidence,key,loosens,smallest_fix,title") return { ok: false, why: "a cause is out of shape" };
    if (typeof c.key !== "string" || !CAUSE_KEY.test(c.key)) return { ok: false, why: "a cause's key isn't a short slug" };
    if (out.some((x) => x.key === c.key)) return { ok: false, why: "a cause's key is doubled" };
    if (typeof c.title !== "string" || !c.title.trim() || c.title.length > 200) return { ok: false, why: "a cause's title is empty or too long" };
    if (!Array.isArray(c.evidence) || c.evidence.length < 1 || c.evidence.length > 8 || !c.evidence.every((e: unknown) => typeof e === "string" && e.trim() && e.length <= 400))
      return { ok: false, why: "a cause's evidence is out of shape" };
    if (typeof c.smallest_fix !== "string" || !c.smallest_fix.trim() || c.smallest_fix.length > 1_200) return { ok: false, why: "a cause's smallest fix is empty or too long" };
    if (typeof c.loosens !== "boolean") return { ok: false, why: "a cause's loosens isn't true or false" };
    out.push({ key: c.key, title: c.title.trim(), evidence: c.evidence.map((e: string) => e.trim()), smallest_fix: c.smallest_fix.trim(), loosens: c.loosens });
  }
  return { ok: true, causes: out };
}

// A call with its own deadline. A refusal, a cut answer or an empty one throws: the caller files nothing.
export async function callOnce(call: ClaudeCall, i: Omit<CallInput, "signal">, timeoutMs: number): Promise<CallOutput> {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call({ ...i, signal: ctl.signal }).then((o) => {
        if (o.stop === "refusal") throw Object.assign(new SeatError("refused", "Claude declined"), { out: o });
        if (o.stop === "max_tokens") throw Object.assign(new SeatError("bad_output", "the answer ran out of room"), { out: o });
        if (!o.text.trim()) throw Object.assign(new SeatError("bad_output", "an empty answer"), { out: o });
        return o;
      }),
      new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new SeatError("timeout", "no answer in time")); }, timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

// Which model each review seat uses in each kind of round, how hard it thinks, whether it runs at all, and what each
// model costs. The ONE place a review model is named: the runner, the seats and the cost estimates all read it, and
// tests/models.test.ts fails if another file here names one or a model in the table has no price.
import type { SeatName } from "./core.ts";

// first: a change's first, full round. later: a fix-only round. cut: the cut check (cut.ts). consequential: any round
// of a costly-to-undo decision, whatever its number. selftest: the nightly seat check.
export type ReviewRound = "first" | "later" | "cut" | "consequential" | "selftest";
// runs: yes; facts (only when the brief needs current facts); stand-in (only when OpenAI is down); no. It picks the
// seats of a brief that names none; one that names its seats keeps them.
export type Runs = "yes" | "facts" | "stand-in" | "no";
export type Effort = "low" | "medium" | "high";
export type Pick = { model: string; effort?: Effort; runs: Runs };

// OpenAI isn't pinned: a name for the record, never passed as -m.
const CODEX = "Codex default model (ChatGPT plan)", OPUS = "claude-opus-5-5", FLASH = "gemini-3.8-flash", SONAR = "perplexity/sonar";
const row = (model: string, effort?: Effort, runs: Runs = "yes"): Pick => ({ model, effort, runs });

export const MODELS: Record<SeatName, Record<ReviewRound, Pick>> = {
  openai: {
    first: row(CODEX, "high"), later: row(CODEX, "medium"), cut: row(CODEX, "medium"),
    consequential: row(CODEX, "high"), selftest: row(CODEX, "low"),
  },
  gemini: {
    first: row(FLASH, "low"), later: row(FLASH, "low", "stand-in"), cut: row(FLASH, "low", "stand-in"),
    // Google sends calls for the earlier flagship, gemini-4-argon, to this one since Dec 15, 2026, at the same rates.
    consequential: row("gemini-4-carbon"), selftest: row(FLASH, "low"),
  },
  perplexity: {
    first: row(SONAR, undefined, "facts"), later: row(SONAR, undefined, "facts"), cut: row(SONAR, undefined, "no"),
    consequential: row(SONAR, undefined, "facts"), selftest: row(SONAR),
  },
  claude: {
    // Later rounds: medium is what the API used when no effort was sent.
    first: row(OPUS, "high"), later: row(OPUS, "medium"), cut: row(OPUS, "medium", "no"),
    consequential: row(OPUS, "high"), selftest: row("claude-haiku-5-5", "medium"),
  },
};

export type RoundOf = { consequential: boolean; round_kind?: string; cut?: unknown };
export function roundOf(b: RoundOf, selftest = false): ReviewRound {
  return selftest ? "selftest" : b.consequential ? "consequential" : b.cut ? "cut" : b.round_kind === "fixes" ? "later" : "first";
}
export const pick = (seat: SeatName, b: RoundOf, selftest = false): Pick => MODELS[seat][roundOf(b, selftest)];

// USD per 1M tokens, read 2026-12-27 (aistudio.google.com/docs/pricing, platform.claude.com pricing, docs.perplexity.ai
// agent-api models). Codex runs on the ChatGPT plan: counted in runs, never dollars.
export type Price = { in: number; out: number; until?: string };
export const PRICES: Record<string, Price[]> = {
  [CODEX]: [{ in: 0, out: 0 }],
  [FLASH]: [{ in: 0.75, out: 3.75, until: "2026-12-31" }, { in: 1.5, out: 7.5 }],
  "gemini-4-carbon": [{ in: 4, out: 20 }],
  [OPUS]: [{ in: 4, out: 20 }],
  "claude-haiku-5-5": [{ in: 0.1, out: 0.5 }],
  [SONAR]: [{ in: 0.25, out: 2.5 }],
  // Not in the table above, but known to the picker's list (picker.ts), at the same pages' rates.
  "claude-opus-5-6": [{ in: 4, out: 20 }], "gemini-4-neon": [{ in: 3, out: 15 }], "gemini-helium": [{ in: 1.5, out: 7.5 }],
};
const UNKNOWN: Price = { in: 10, out: 50 };   // an unknown model is priced high, never as free
export function price(model: string, day: string): Price {
  const list = PRICES[model];
  if (!list) return UNKNOWN;
  return list.find((p) => !p.until || day <= p.until) ?? list[list.length - 1];
}

// ---- The trial seat (Cain 0.35.34, seats/router.ts): one of these reads a first review of public code, in turn. ----
// price: the most we pay per 1M tokens, sent with the call so a dearer host is refused; read on openrouter.ai's model
// pages 2026-12-27.
export type Trial = { model: string; name: string; effort?: Effort };
export const TRIALS: Trial[] = [
  { model: "moonshotai/kimi-k3.1-pro", name: "Kimi", effort: "medium" },
  { model: "z-ai/glm-5.4", name: "GLM", effort: "medium" },
  { model: "x-ai/grok-4.7", name: "Grok", effort: "medium" },
  { model: "nvidia/nemotron-3-ultra-550b-a55b", name: "Nemotron", effort: "medium" },
  { model: "deepseek/deepseek-v4-pro", name: "DeepSeek", effort: "medium" },
];
Object.assign(PRICES, {
  "moonshotai/kimi-k3.1-pro": [{ in: 2, out: 10 }],
  "z-ai/glm-5.4": [{ in: 1.4, out: 4.4 }],
  "x-ai/grok-4.7": [{ in: 2.2, out: 6.6 }],
  "nvidia/nemotron-3-ultra-550b-a55b": [{ in: 0.75, out: 3.3 }],
  "deepseek/deepseek-v4-pro": [{ in: 1.95, out: 3.9 }],
});
// The same review always gets the same one.
export function trialFor(id: string, list = TRIALS): Trial {
  let h = 0;
  for (const c of id) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return list[h % list.length];
}

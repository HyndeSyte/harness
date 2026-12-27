// Where the review service keeps things, and its limits, from the environment the
// run script gives it (the add-on's options). Shared by the runner and review.sh.
import { DEFAULTS, type RunnerConfig } from "./runner.ts";
import { TWO_ROUND_CAP } from "./rounds.ts";
import { capPaths } from "../capfiles.ts";

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return v !== undefined && v !== "" && v !== "null" && Number.isFinite(n) && n >= 0 ? n : d;
};

export function configFromEnv(env: Record<string, string | undefined> = process.env): RunnerConfig {
  const d = DEFAULTS;
  return {
    queueDir: env.REVIEW_QUEUE ?? "/data/review-queue",
    inboxDir: env.REVIEW_INBOX ?? "/data/review-inbox",
    spendFile: env.REVIEW_SPEND ?? "/data/review-spend.json",
    spendDaysFile: env.REVIEW_SPEND_DAYS || undefined,
    healthFile: env.REVIEW_HEALTH ?? "/data/review-health.json",
    termsFile: env.REVIEW_TERMS ?? "/data/review-private-terms.txt",
    recordQueue: env.RECORD_QUEUE ?? "/data/record-queue",
    relayFile: env.RELAY_QUEUE ?? "/data/relay.queue",
    reviewedFile: env.CAIN_REVIEWED ?? "/data/trust/reviewed.json",   // ../reviewed.ts
    caps: {
      gemini: num(env.REVIEW_CAP_GEMINI_USD, d.caps.gemini),
      perplexity: num(env.REVIEW_CAP_PERPLEXITY_USD, d.caps.perplexity),
      claude: num(env.REVIEW_CAP_ANTHROPIC_USD, d.caps.claude),
      openaiRuns: num(env.REVIEW_CAP_CODEX_RUNS, d.caps.openaiRuns),
      // The trial seat reads only what Gemini reads, so its cap is never above Gemini's.
      router: Math.min(num(env.REVIEW_CAP_OPENROUTER_USD, d.caps.router!), num(env.REVIEW_CAP_GEMINI_USD, d.caps.gemini)),
    },
    reviewLimit: num(env.REVIEW_LIMIT_USD, d.reviewLimit),
    timeoutS: { ...d.timeoutS },
    maxOut: { ...d.maxOut },
    hourlyS: d.hourlyS,
    tz: env.CHECKIN_TZ ?? d.tz,
    // Cain 0.16.0: set by the run script from the App's options (root's /data/options.json) in the
    // runner's environment only. review.sh, run as Cain, never trusts its own environment for these:
    // it reads what the runner wrote to settingsFile (../guard.ts readSettings).
    // Cain 0.32.0: the App's review_rules option. Two-round: the cap is 2 unless the round cap option gives one.
    rules: env.REVIEW_RULES === "two-round" ? "two-round" : "today",
    roundCap: Math.max(1, Math.floor(num(env.REVIEW_ROUND_CAP, env.REVIEW_RULES === "two-round" ? TWO_ROUND_CAP : d.roundCap!))) || d.roundCap,
    reservePercent: Math.min(100, num(env.USAGE_RESERVE_PERCENT, d.reservePercent!)),
    // Round 2: the cap's and guard's paths are constants (../capfiles.ts), overridden only in test mode.
    roundsFile: capPaths(env).rounds,
    settingsFile: capPaths(env).settings,
    guardLog: capPaths(env).guardLog,
    grantsFile: capPaths(env).grants,
    // 0.20.0: root's start counts (../other-cap.ts), shared with the link; only the runner (root) records in it.
    otherStartsFile: capPaths(env).otherStarts,
    // Cain 0.26.0: where the runner (root) fetches and diffs a cut (review/cut.ts), a folder only it writes.
    cutDir: env.REVIEW_CUT_DIR || "/data/review-cut",
    // Review round 1: the owner's taps at the review cap, which refuse a cut check once he has answered (cut.ts).
    decisionsFile: capPaths(env).decisions,
    // Cain 0.35.37: the record's list of models, and what the daily check of it found (vendors.ts).
    modelsFile: env.REVIEW_MODELS || "/data/record/state/models.json",
    modelsState: env.REVIEW_MODELS_STATE || "/data/review-models.json",
  };
}

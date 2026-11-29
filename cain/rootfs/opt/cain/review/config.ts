// Where the review service keeps things, and its limits, from the environment the
// run script gives it (the add-on's options). Shared by the runner and review.sh.
import { DEFAULTS, daysFileOf, type RunnerConfig } from "./runner.ts";
import { capPaths } from "../capfiles.ts";
import { IMPROVE_DEFAULTS, type ImproveConfig } from "../improve/main.ts";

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
    },
    reviewLimit: num(env.REVIEW_LIMIT_USD, d.reviewLimit),
    timeoutS: { ...d.timeoutS },
    maxOut: { ...d.maxOut },
    models: {
      gemini: env.REVIEW_GEMINI_MODEL || d.models.gemini,
      geminiBig: env.REVIEW_GEMINI_BIG_MODEL || d.models.geminiBig,
      perplexity: env.REVIEW_PERPLEXITY_MODEL || d.models.perplexity,
      claude: env.REVIEW_CLAUDE_MODEL || d.models.claude,
      improveClassify: env.REVIEW_IMPROVE_CLASSIFY_MODEL || d.models.improveClassify,
      improveRank: env.REVIEW_IMPROVE_RANK_MODEL || d.models.improveRank,
    },
    hourlyS: d.hourlyS,
    tz: env.CHECKIN_TZ ?? d.tz,
    // Cain 0.16.0: set by the run script from the App's options (root's /data/options.json) in the
    // runner's environment only. review.sh, run as Cain, never trusts its own environment for these:
    // it reads what the runner wrote to settingsFile (../guard.ts readSettings).
    roundCap: Math.max(1, Math.floor(num(env.REVIEW_ROUND_CAP, d.roundCap!))) || d.roundCap,
    reservePercent: Math.min(100, num(env.USAGE_RESERVE_PERCENT, d.reservePercent!)),
    // Round 2: the cap's and guard's paths are constants (../capfiles.ts), overridden only in test mode.
    roundsFile: capPaths(env).rounds,
    settingsFile: capPaths(env).settings,
    guardLog: capPaths(env).guardLog,
    grantsFile: capPaths(env).grants,
  };
}

// The daily problem-finder's settings (Cain 0.20.0, ../improve/main.ts), beside the runner's: its own files
// in /data/improve, the record keeper's copy and queue, the runner's rounds, queue and day ledger, and the
// models above. REVIEW_IMPROVE_AT is its time of day (after the 03:00 seat check), REVIEW_IMPROVE_USD the
// most both of its calls may cost in a day, REVIEW_IMPROVE_GH_READS its GitHub reads a day.
export function improveConfigFromEnv(cfg: RunnerConfig, env: Record<string, string | undefined> = process.env): ImproveConfig {
  const at = env.REVIEW_IMPROVE_AT ?? "";
  return {
    dir: env.IMPROVE_DIR ?? "/data/improve",
    recordDir: env.RECORD_DIR ?? "/data/record",
    recordQueue: cfg.recordQueue,
    recordOutcomes: env.RECORD_OUTCOMES ?? "/data/record-outcomes",
    roundsFile: cfg.roundsFile, queueDir: cfg.queueDir, spendDaysFile: daysFileOf(cfg), termsFile: cfg.termsFile,
    planFile: env.IMPROVE_PLAN_FILE ?? "/data/cain/plan-usage.json",
    tz: cfg.tz, days: IMPROVE_DEFAULTS.days, at: /^\d{4}$/.test(at) ? at : IMPROVE_DEFAULTS.at,
    models: { classify: cfg.models.improveClassify || IMPROVE_DEFAULTS.models.classify, rank: cfg.models.improveRank || IMPROVE_DEFAULTS.models.rank },
    dailyUsd: num(env.REVIEW_IMPROVE_USD, IMPROVE_DEFAULTS.dailyUsd),
    roundCap: cfg.roundCap ?? DEFAULTS.roundCap!,
    ghBudget: Math.floor(num(env.REVIEW_IMPROVE_GH_READS, IMPROVE_DEFAULTS.ghBudget)),
  };
}

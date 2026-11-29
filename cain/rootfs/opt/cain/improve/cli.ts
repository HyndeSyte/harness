// The problem-finder's dry run, for checking it on the laptop (Cain 0.21.0):
//   bun cain/rootfs/opt/cain/improve/cli.ts --record <a clone of the record> [--days 7] [--no-model]
//       [--terms <private-terms file>] [--gh-budget 25]
// It reads the record clone from disk and GitHub's public API live, computes the signals and the
// scoreboard, and prints them. It writes nothing and sends nothing to the record, Cain or Discord.
// --no-model: no Claude call; his messages in the window are listed for classification instead. Without
// it, the two calls run on REVIEW_ANTHROPIC_KEY from the environment, after the privacy check against
// --terms (both are needed), and the causes it would file are printed.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeCall } from "./rank.ts";
import { GitHub } from "./github.ts";
import { IMPROVE_DEFAULTS, Improver, computeSignals, readInputs, type ImproveConfig } from "./main.ts";
import { daysBefore, inWindow, parseIntake, ymd } from "./signals.ts";
import { renderBoard, rollWeeks } from "./scoreboard.ts";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const record = opt("--record");
if (!record) { console.error("usage: cli.ts --record <path to a record clone> [--days 7] [--no-model] [--terms <file>] [--gh-budget 25]"); process.exit(2); }
const days = Math.max(1, Math.min(31, Number(opt("--days") ?? IMPROVE_DEFAULTS.days) || IMPROVE_DEFAULTS.days));
const noModel = args.includes("--no-model");
const scratch = mkdtempSync(join(tmpdir(), "improve-dry-"));   // empty: the finder's own files start fresh
const cfg: ImproveConfig = {
  dir: scratch, recordDir: record, recordQueue: join(scratch, "queue"), recordOutcomes: join(scratch, "outcomes"),
  roundsFile: undefined, queueDir: join(scratch, "review-queue"), spendDaysFile: join(scratch, "days.json"),
  termsFile: opt("--terms") ?? join(scratch, "no-terms.txt"), planFile: join(scratch, "plan.json"),
  tz: process.env.CHECKIN_TZ ?? "America/New_York", days, at: "0000",
  models: { ...IMPROVE_DEFAULTS.models }, dailyUsd: IMPROVE_DEFAULTS.dailyUsd, roundCap: 3,
  ghBudget: Number(opt("--gh-budget") ?? IMPROVE_DEFAULTS.ghBudget) || IMPROVE_DEFAULTS.ghBudget,
};
const now = new Date();
const today = ymd(now, cfg.tz);
console.log(`Dry run for the ${days} days to ${today} (record: ${record}). Nothing is written or sent.\n`);

if (noModel) {
  const gh = new GitHub({ budget: cfg.ghBudget, log: (m) => console.log(`  (${m})`) });
  const inputs = await readInputs(cfg, { now, gh });
  const sig = computeSignals(inputs);
  console.log("Signals:");
  for (const l of sig.lines) console.log(`- ${l}`);
  console.log("\nRead:");
  for (const l of sig.read) console.log(`- ${l}`);
  console.log(`\nHis messages in the window, for classification (push or not), ${daysBefore(today, days - 1)} to ${today}:`);
  inWindow(parseIntake(inputs.intakeText, today), today, days).forEach((m, i) => console.log(`[${i + 1}] ${m.day} ${m.channel}: ${m.words}`));
  console.log(`\nPull requests the escaped-defect judgment would see: ${sig.recent.length} merged in the window, ${sig.earlier.length} in the 14 days before.`);
  const board = renderBoard({ day: today, days, weeks: rollWeeks([], sig.week), signalLines: sig.lines, causes: null,
    rankWhy: "this dry run didn't call a model (--no-model)", filing: { kind: "none", why: "dry run" }, filedKeys: {}, read: sig.read });
  console.log(`\n---- state/scoreboard.md as it would be written (${Buffer.byteLength(board)} bytes) ----\n`);
  console.log(board);
} else {
  const key = process.env.REVIEW_ANTHROPIC_KEY ?? "";
  if (!key || !opt("--terms")) { console.error("the model run needs REVIEW_ANTHROPIC_KEY in the environment and --terms <private-terms file>; or use --no-model"); process.exit(2); }
  let spent = 0;
  const imp = new Improver(cfg, {
    now: () => now, log: (m) => console.log(`  (${m})`), relay: () => {}, stopped: () => false,
    claude: claudeCall({ key }), claudeSpent: () => 0, claudeCap: 30, addSpend: (u) => { spent += u; },
  });
  const r = await imp.run(today, true);
  console.log(r.board);
  console.log(`\nWould relay to Cain:\n${(r.relays ?? []).map((l) => `- ${l}`).join("\n") || "- nothing"}`);
  console.log(`Would queue: ${(r.requests ?? []).map((q) => q.id).join(", ")}. Spent $${spent.toFixed(4)}.`);
}

// The scoreboard (Cain 0.20.0): state/scoreboard.md in the record, rewritten whole each day by the
// problem-finder. On top, a few plain lines for Dane (no item ids, pull request numbers or commit hashes:
// he can't tell what those are); then a row per week, 8 weeks rolling; then today's signals and today's
// causes with their evidence, where ids are fine because Cain reads them to write the Build job.
// Pure: main.ts writes it through the record keeper. Kept under 20 KB.
import type { Cause } from "./rank.ts";

// One week's figures: the 7 days ending on the last day the finder ran in that week.
export type WeekRow = {
  week: string; day: string;
  messages: number; pushes: number | null;
  stuck: number; manyRuns: number;
  repeatChecks: number; failedPrs: number;
  merged: number; redoMean: number | null; mergesAfterOpen: number;
  landedHours: number | null;
  roundsPerChange: number | null; held: number; movedAfterCap: number;
  spendUsd: number; planShare: number | null;
  escaped: number | null; cameBack: number;
};
export const WEEKS_KEPT = 8;
export const MAX_BOARD_BYTES = 20_000;

// Today's figures written into this week's row (a later day of the same week replaces it), newest first,
// 8 kept. A came-back count already in the row stays (it is counted once, on the day it was filed).
export function rollWeeks(rows: WeekRow[], today: WeekRow): WeekRow[] {
  const prev = rows.find((r) => r.week === today.week);
  const row = { ...today, cameBack: (prev?.cameBack ?? 0) + today.cameBack };
  return [row, ...rows.filter((r) => r.week !== today.week)].sort((a, b) => b.week.localeCompare(a.week)).slice(0, WEEKS_KEPT);
}

// Plain words only: no item ids, pull request numbers, hashes or em dashes (for the summary section).
export function plain(s: string): string {
  return s.replace(/[\u2014\u2013]/g, ", ")
    .replace(/\b(?:item\s+)?P\d{1,4}\b/gi, "an item")
    .replace(/\b(?:pull request|PR)\s*#?\d+\b/gi, "a change").replace(/#\d+\b/g, "a change")
    .replace(/\b[0-9a-f]{7,40}\b/gi, "").replace(/\s{2,}/g, " ").replace(/\s+([,.])/g, "$1").trim();
}
// Text inside the record: one line, no table breaks, no em dashes.
export const line = (s: string, max = 300) => {
  let t = String(s ?? "").replace(/[\u2014\u2013]/g, ", ").replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ").replace(/\|/g, "/").replace(/ {2,}/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};

const n = (v: number | null, d = 1) => (v === null || !Number.isFinite(v) ? "not read" : Number(v.toFixed(d)).toString());
const usd = (v: number) => `$${v.toFixed(2)}`;
const pct = (v: number | null) => (v === null ? "not read" : `${Math.round(v * 100)}%`);

export type Filing = { kind: "filed"; item: string; key: string; cameBack: boolean } | { kind: "asked"; key: string } | { kind: "none"; why: string };
export type BoardIn = {
  day: string; days: number; weeks: WeekRow[]; signalLines: string[]; causes: Cause[] | null; rankWhy?: string;
  filing: Filing; filedKeys: Record<string, string>; read: string[];
};

export function renderBoard(b: BoardIn): string {
  const w = b.weeks[0];
  const top: string[] = [];
  if (w) {
    top.push(w.pushes === null
      ? `- Your messages in the last ${b.days} days: ${w.messages}. Whether any of them were you pushing on something wasn't judged today.`
      : `- You had to push on something ${w.pushes} time${w.pushes === 1 ? "" : "s"} in the last ${b.days} days (of ${w.messages} message${w.messages === 1 ? "" : "s"}). The goal is none.`);
    top.push(`- ${w.stuck} open item${w.stuck === 1 ? "" : "s"} for Cain or a Build ha${w.stuck === 1 ? "s" : "ve"} had no movement for over a day; ${w.manyRuns} took 3 or more Build runs.`);
    top.push(`- ${w.repeatChecks} check${w.repeatChecks === 1 ? "" : "s"} failed on more than one change this week.`);
    top.push(`- ${w.merged} change${w.merged === 1 ? "" : "s"} landed in main; each needed ${n(w.redoMean)} more commits after it opened, and the middle one took ${n(w.landedHours)} hours from opened to landed (landed, not installed: the install time isn't read here).`);
    top.push(`- Outside reviews cost ${usd(w.spendUsd)} this week${w.merged ? `, ${usd(w.spendUsd / w.merged)} a landed change` : ""}${w.planShare !== null ? `; ${pct(w.planShare)} of the plan's week is used` : ""}.`);
  }
  if (b.causes?.length) top.push(`- Top cause today: ${plain(b.causes[0].title)}`);
  if (b.filing.kind === "filed") top.push(`- It is filed for a Build${b.filing.cameBack ? ", because it came back after it was fixed" : ""}.`);
  else if (b.filing.kind === "asked") top.push("- Its fix would loosen a limit, so Cain asks you first.");

  const table = [
    "| Week of | Your pushes | Your messages | Stuck items | Items with 3+ Builds | Checks failing on 2+ changes | Landed | More commits per landed change | Hours opened to landed | Review rounds per change | Held at the round cap | Moved after the last round | Review spend | Plan used | Escaped defects |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...b.weeks.map((r) => `| ${r.week} | ${r.pushes ?? "not judged"} | ${r.messages} | ${r.stuck} | ${r.manyRuns} | ${r.repeatChecks} | ${r.merged} | ${n(r.redoMean)} | ${n(r.landedHours)} | ${n(r.roundsPerChange)} | ${r.held} | ${r.movedAfterCap} | ${usd(r.spendUsd)} | ${pct(r.planShare)} | ${r.escaped === null ? "not judged" : r.escaped + r.cameBack} |`),
  ];

  const causes: string[] = [];
  if (b.causes === null) causes.push(`No causes today: ${line(b.rankWhy ?? "the ranking didn't run", 200)}. Nothing was filed.`, "");
  else if (!b.causes.length) causes.push("No recurring cause found today.", "");
  else b.causes.forEach((c, i) => {
    const state = b.filing.kind === "filed" && b.filing.key === c.key ? `filed today as ${b.filing.item}${b.filing.cameBack ? " (came back)" : ""}`
      : b.filing.kind === "asked" && b.filing.key === c.key ? "needs Dane's OK: Cain puts it to him as one question"
      : b.filedKeys[c.key] ? `already filed (${b.filedKeys[c.key]})` : "not filed today (one a day)";
    causes.push(`### ${i + 1}. ${line(c.title, 200)}`, "", `Cause key: \`${c.key}\`. ${state}. Loosens a limit or needs his OK: ${c.loosens ? "yes" : "no"}.`, "",
      "Evidence:", ...c.evidence.map((e) => `- ${line(e, 300)}`), "", `Smallest fix: ${line(c.smallest_fix, 900)}`, "");
  });

  const head = [
    "# Scoreboard", "",
    `Written ${b.day} by the review service's daily problem-finder (Cain's App), from the record, GitHub and the review service's own files. Rewritten whole each day; don't edit it by hand.`, "",
    "## In plain words", "", ...top, "",
    `## Week by week (the ${b.days} days to the last run in each week)`, "", ...table, "",
  ];
  const tail = [
    "## Today's causes", "", ...causes,
    "## Today's signals", "", ...b.signalLines.map((l) => `- ${line(l, 300)}`), "",
    "## What was read", "", ...b.read.map((l) => `- ${line(l, 300)}`), "",
  ];
  let out = [...head, ...tail].join("\n");
  // Bounded: the signal lines go first, then the causes' evidence, so the summary and table always fit.
  if (Buffer.byteLength(out) > MAX_BOARD_BYTES) {
    const lines = [...b.signalLines];
    while (lines.length && Buffer.byteLength([...head, ...tail.slice(0, tail.indexOf("## Today's signals")), "## Today's signals", "", ...lines.map((l) => `- ${line(l, 300)}`), "(cut to fit)", ""].join("\n")) > MAX_BOARD_BYTES - 1_000) lines.pop();
    out = [...head, ...tail.slice(0, tail.indexOf("## Today's signals")), "## Today's signals", "", ...lines.map((l) => `- ${line(l, 300)}`), "- (cut to fit the record's limit)", ""].join("\n");
    if (Buffer.byteLength(out) > MAX_BOARD_BYTES) out = Buffer.from(out).subarray(0, MAX_BOARD_BYTES - 64).toString("utf8").replace(/\uFFFD$/, "") + "\n\n(cut to fit the record's limit)\n";
  }
  return out;
}

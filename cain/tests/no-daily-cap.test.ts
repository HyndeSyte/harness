// Cain 0.30.2: Cain's own instructions say what the code does about ordinary work.
// 0.20.3 took the daily cap of ordinary builds and reviews out of the code, but Cain's CLAUDE.md
// still said "at most 4 other runs and reviews start in any 24 hours", so Cain kept queueing work for
// the next day that the guard would have let through. These tests pin the two together: the code
// never refuses on a count, and the instructions never claim one.
// Cain 0.30.4: the instructions may name no daily limit in any words (a number of starts, runs, builds,
// reviews or jobs next to "per day", "a day", "daily", "in 24 hours" and the like), not only the old phrase;
// they say "no daily cap; the App still counts starts". guard-floor.test.ts proves the floor on the real path.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, type Readings } from "../rootfs/opt/cain/guard.ts";
import { countStarts, recordStart } from "../rootfs/opt/cain/other-cap.ts";

const CLAUDE_MD = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/CLAUDE.md"), "utf8");
const flat = CLAUDE_MD.replace(/\s+/g, " ");

describe("no daily cap on ordinary work", () => {
  // The start counts' lock is the kernel's flock, which the Pi has and Windows doesn't: CI runs this one.
  test.skipIf(process.platform === "win32")("the code: a tenth ordinary start in a day is recorded, never refused", () => {
    const file = join(mkdtempSync(join(tmpdir(), "nocap-")), "other-starts.json");
    for (let i = 0; i < 10; i++) expect(recordStart(file, i % 2 ? "build" : "review", "other", `start ${i}`).ok).toBe(true);
    const c = countStarts(file);
    expect(typeof c === "string" ? c : c.other).toBe(10);
  });

  test("the code: the guard decides ordinary work on the floor alone, with no count among its inputs", () => {
    const now = new Date();
    const healthy: Readings = { plan: { fraction: 0.1, at: now.toISOString(), reason: "test" },
      seats: [{ seat: "openai", left: 0.9 }, { seat: "gemini", left: 0.9 }], floor: 25 };
    expect(decide("other", healthy, now)).toEqual({ ok: true });
    expect(decide.length).toBe(3);                       // label, readings, now: nothing that counts the day
  });

  // A number, in digits or words, of starts, runs, builds, reviews or jobs, within a few words of a span of a day.
  const NUM = String.raw`(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty)`;
  const WORK = String.raw`(?:(?:other|ordinary|urgent|outside|review|build|cloud)\s+)*(?:starts?|runs?|builds?|reviews?|jobs?|rounds?)`;
  const DAY = String.raw`(?:per\s+day|a\s+day|each\s+day|every\s+day|in\s+a\s+day|in\s+one\s+day|daily|per\s+24\s+hours|(?:in|within|over|for)\s+(?:any\s+|each\s+|the\s+last\s+|every\s+)?24\s+hours|a\s+24[- ]hour)`;
  const GAP = String.raw`[^.;:]{0,40}?`;
  const DAILY_LIMITS: RegExp[] = [
    new RegExp(String.raw`\b${NUM}\s+${WORK}\b${GAP}\b${DAY}\b`, "i"),                  // "4 other runs ... in any 24 hours"
    new RegExp(String.raw`\b${DAY}\b${GAP}\b${NUM}\s+${WORK}\b`, "i"),                  // "per day, at most 4 builds"
    new RegExp(String.raw`\b(?:daily|day's)\s+(?:cap|limit|maximum|max|budget|quota|allowance)\s+(?:is\s+|of\s+)${NUM}\b`, "i"),
    new RegExp(String.raw`\b${NUM}\s+(?:a|per)\s+day\b`, "i"),                             // "four a day"
    /at most \d+ (other|ordinary) (runs|starts|builds|reviews)/i,
    /(other|ordinary) runs and reviews start in any 24 hours/i,
    /\b\d+ of \d+ (other|ordinary)/i,
  ];

  test("the negative patterns catch a daily limit in other words, and not the words that say there is none", () => {
    for (const bad of [
      "at most 4 other runs and reviews start in any 24 hours",
      "No more than 4 ordinary builds per day.",
      "Start at most five other runs a day.",
      "Limit: 10 reviews in 24 hours.",
      "Per day, at most 3 starts.",
      "The daily cap is 4.",
      "There's a daily limit of six.",
      "two builds daily",
      "Ordinary work runs four a day.",
      "4 starts within the last 24 hours, then hold",
      "3 of 4 other starts used",
    ]) expect(DAILY_LIMITS.some((re) => re.test(bad)), bad).toBe(true);
    for (const ok of [
      "there is no daily cap; the App still counts starts (since 0.20.3)",
      "a fifth or tenth other start in a day goes whenever the floor allows it",
      "checks the message is his, from the last 24 hours and not used for another change",
      "under 24 hours old",
    ]) expect(DAILY_LIMITS.some((re) => re.test(ok)), ok).toBe(false);
  });

  test("the instructions: no daily limit on starts, runs or reviews in any words, and they say the floor is the only hold", () => {
    for (const re of DAILY_LIMITS) expect(flat).not.toMatch(re);
    expect(flat).toContain("there is no daily cap; the App still counts starts (since 0.20.3)");
    expect(flat).toContain("Never hold or queue work for a count of the day's starts");
    expect(flat).not.toMatch(/no daily count/i);
  });
});

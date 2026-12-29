// Cain 0.35.43: an unbroken eight-digit valid date in a diff line (a compact date a test writes, "20261120") is put as
// "[date]", as an ISO date already is, instead of the line being left out by the account-or-card pattern. The runs and
// the excuse are core.ts's own (accountRuns, excusedRun); every other account or card run still leaves the line out.
import { describe, expect, test } from "bun:test";
import { privacyCheck, type Brief } from "../rootfs/opt/cain/review/core.ts";
import { cutDiffPart } from "../rootfs/opt/cain/review/cut.ts";
import { PartialDiff, diffBody, placeholders } from "../rootfs/opt/cain/review/diff.ts";

const TERMS = "# terms\nAcme Corp\nre:zorblax\\d+\n";
const file = (path: string, lines: string[]) =>
  `diff --git a/${path} b/${path}\nindex 1234567..7654321 100644\n--- a/${path}\n+++ b/${path}\n@@ -1,1 +1,${lines.length + 1} @@\n context\n${lines.map((l) => `+${l}`).join("\n")}\n`;
const LINE = 'ON_FAMILY = ["20261120 Last day: Walmart return window: Lamp"]';
const KEPT = '+ON_FAMILY = ["[date] Last day: Walmart return window: Lamp"]';
// Spelled in pieces so no scanner reads a card number in this file.
const CARD = ["4111", "1111", "1111", "1111"];
const BAD = [
  "x = 12345678 // eight digits, no date",
  "x = 202611201 // nine digits",
  `x = "${CARD.join(" ")}" // spaced card number`,
  `x = "${CARD.join("")}" // Luhn-valid card number`,
  "x = 20261320 // month thirteen",
  "x = 18991231 // before 1900",
  "x = 20261120\t5 // a tab joins it to a ninth digit",
  "x = 20261120\u200b5 // an invisible character joins it to a ninth digit",
];
const brief = (body: string): Brief => ({ id: "rd-2", topic: "A change", question: "Is it sound?", body, needs_facts: false, consequential: false });

describe("an eight-digit valid date in a diff line", () => {
  test("placeholders put it as [date]; other account runs are left as they are", () => {
    expect(placeholders(LINE)).toBe('ON_FAMILY = ["[date] Last day: Walmart return window: Lamp"]');
    expect(placeholders("web_search_20250305 and 2026-11-20")).toBe("web_search_[date] and [date]");
    expect(placeholders("x = 12345678")).toBe("x = 12345678");
    expect(placeholders("x = 202611201")).toBe("x = 202611201");
  });

  test("diffBody keeps the line with [date], in code and in tests, and names nothing as left out", () => {
    const t = diffBody(file("cain/x.ts", ["const a = 1;"]) + file("cain/tests/x.test.ts", [LINE]), TERMS);
    expect(t.split("\n")).toContain(KEPT);
    expect(t).not.toContain("20261120");
    expect(t).not.toContain("Left out");
    const c = diffBody(file("cain/x.ts", [LINE]), TERMS);
    expect(c.split("\n")).toContain(KEPT);
  });

  test("the cut check keeps it and stays whole", () => {
    const t = cutDiffPart(file("cain/x.ts", ["const a = 1;"]) + file("cain/tests/x.test.ts", Array(9).fill(LINE)), TERMS);
    expect(t.split("\n").filter((l) => l === KEPT).length).toBe(9);
    expect(t).not.toContain("Left out");
  });

  test("every other account or card run still leaves the line out of diffBody and makes the cut check throw", () => {
    for (const bad of BAD) {
      const d = file("cain/x.ts", ["const a = 1;", bad]);
      const t = diffBody(d, TERMS);
      expect(t).toContain("+const a = 1;");
      expect(t).not.toContain("// " + bad.split("// ")[1]);
      expect(t).toContain("Left out by the privacy check: 1 line of cain/x.ts.");
      expect(() => cutDiffPart(d, TERMS)).toThrow(PartialDiff);
    }
  });

  test("an owner's term in a line with a valid date still drops the line", () => {
    const d = file("cain/x.ts", ["const a = 1;", 'x = "20261120 Acme Corp"', 'y = "20261120 zorblax42"']);
    const t = diffBody(d, TERMS);
    expect(t).not.toContain("Acme");
    expect(t).not.toContain("zorblax");
    expect(t).toContain("Left out by the privacy check: 2 lines of cain/x.ts.");
    expect(() => cutDiffPart(d, TERMS)).toThrow(PartialDiff);
  });

  test("the brief's own privacy check is unchanged: a bare eight-digit date there still blocks", () => {
    expect(privacyCheck(brief("due 20261120"), TERMS).ok).toBe(false);
    expect(privacyCheck(brief("due [date]"), TERMS).ok).toBe(true);
  });
});

// First review fixes: a date run is excused only on its own. One that touches another digit group, follows a "+", or
// is part of a phone or SSN-shaped match is not, so the line is left out as before Cain 0.35.43. All numbers fictional.
const GROUPED = [
  "+44 (20) 20240101",
  "+19840101",
  "12.20240101.34",
  "sort 12/20240101_9",
  "call + 20240101",
  "ref 20240101 / 77",
  "+1\u200b20261120",
];
const INTENDED: [string, string][] = [
  ["web_search_20250305", "web_search_[date]"],
  ['"20261120 Last day: Lamp"', '"[date] Last day: Lamp"'],
  ["x = 20261120;", "x = [date];"],
  ["[20261120, 20261121]", "[[date], [date]]"],
];

describe("a date run that is part of a longer number", () => {
  test("placeholders leaves it as it is", () => {
    for (const l of GROUPED) expect(placeholders(l)).toBe(l);
  });

  test("diffBody leaves the line out and the cut check throws", () => {
    for (const l of GROUPED) {
      const d = file("cain/x.ts", ["const a = 1;", l]);
      const t = diffBody(d, TERMS);
      expect(t).toContain("+const a = 1;");
      expect(t).not.toContain("[date]");
      expect(t).not.toContain("20240101");
      expect(t).not.toContain("20261120");
      expect(t).toContain("Left out by the privacy check: 1 line of cain/x.ts.");
      expect(() => cutDiffPart(d, TERMS)).toThrow(PartialDiff);
    }
  });

  test("the intended forms still give [date] and a whole cut check", () => {
    for (const [l, shown] of INTENDED) {
      expect(placeholders(l)).toBe(shown);
      const d = file("cain/tests/x.test.ts", [l]);
      const t = cutDiffPart(file("cain/x.ts", ["const a = 1;"]) + d, TERMS);
      expect(t.split("\n")).toContain("+" + shown);
      expect(t).not.toContain("Left out");
    }
  });

  test("a zero-width or full-width character well before a date, and two dates apart, are shown as the code says", () => {
    expect(placeholders("a\u200b = 1; due = 20261120;")).toBe("a\u200b = 1; due = [date];");
    expect(placeholders("n = \uff11; due = 20261120;")).toBe("n = \uff11; due = [date];");
    expect(placeholders("from 20261120 until 20261121 then")).toBe("from [date] until [date] then");
    const d = file("cain/x.ts", ["a\u200b = 1; due = 20261120;", "n = \uff11; due = 20261120;", "from 20261120 until 20261121 then"]);
    const t = cutDiffPart(d, TERMS).split("\n");
    expect(t).toContain("+a\u200b = 1; due = [date];");
    expect(t).toContain("+n = \uff11; due = [date];");
    expect(t).toContain("+from [date] until [date] then");
  });
});

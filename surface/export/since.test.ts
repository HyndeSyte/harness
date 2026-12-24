import "../../cain/tests/own-git.ts";
import { describe, expect, test } from "bun:test";
import { toTime } from "./lib";

// The open list's Since cell has no year ("Nov 15"). Read bare, Date.parse puts it in 2001, and the
// site showed "moved 25 years ago" on every row with no notes.
describe("a Since day with no year", () => {
  const now = Date.UTC(2026, 11, 3, 19, 0);
  test("lands in this year when that is not ahead of now", () => {
    expect(new Date(toTime("Nov 15", now)!).toISOString()).toBe("2026-11-15T00:00:00.000Z");
    expect(new Date(toTime("Dec 3", now)!).toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });
  test("a day more than a day ahead of now is last year's", () => {
    expect(new Date(toTime("Dec 20", now)!).toISOString()).toBe("2025-12-20T00:00:00.000Z");
  });
  test("tomorrow stays this year (a clock a few hours off)", () => {
    expect(new Date(toTime("Dec 4", now)!).toISOString()).toBe("2026-12-04T00:00:00.000Z");
  });
  test("never earlier than last year", () => {
    expect(now - toTime("Jan 1", now)!).toBeLessThan(366 * 24 * 3600 * 1000);
  });
  test("Dec 31 reading Jan 1 (a clock ahead of UTC) is next year's", () => {
    const eve = Date.UTC(2026, 11, 31, 18, 0);
    expect(new Date(toTime("Jan 1", eve)!).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
  test("Feb 29 lands on the last leap year even two years on", () => {
    expect(new Date(toTime("Feb 29", Date.UTC(2027, 2, 1))!).toISOString()).toBe("2024-02-29T00:00:00.000Z");
  });
  test("a day that does not exist, or a word that is not a month, is no time", () => {
    expect(toTime("Feb 30", now)).toBeNull();
    expect(toTime("Foo 3", now)).toBeNull();
  });
  test("ISO days and times read as written", () => {
    expect(toTime("2026-11-17", now)).toBe(Date.UTC(2026, 10, 17));
    expect(toTime("2026-11-15T14:03:56.461Z", now)).toBe(Date.parse("2026-11-15T14:03:56.461Z"));
  });
});

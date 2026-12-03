import { ageInWords, calendarDays, daysAgo, isStale, longDate, relative, STALE_AFTER, updatedLabel } from "../src/time";

const now = new Date("2026-12-03T14:02:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const M = 60_000, H = 60 * M, D = 24 * H;

describe("relative times", () => {
  test.each([
    [10_000, "just now"],
    [1 * M, "1 minute ago"],
    [5 * M, "5 minutes ago"],
    [1 * H, "1 hour ago"],
    [3 * H, "3 hours ago"],
    [30 * H, "yesterday"],
    [4 * D, "4 days ago"],
    [15 * D, "over two weeks ago"],
    [45 * D, "six weeks ago"],
    [400 * D, "over a year ago"],
  ])("%d ms is %s", (ms, want) => {
    expect(relative(ago(ms), now)).toBe(want);
  });
  test("ahead of the device's clock is labelled, never a negative age", () => {
    expect(relative("2026-12-03T15:00:00Z", now)).toBe("ahead of this device's clock");
  });
  test("ages in words", () => expect(ageInWords(29 * D)).toBe("four weeks"));
});

describe("days, as the prototype says them", () => {
  test("by calendar day", () => {
    expect(daysAgo("2026-12-03T01:00:00Z", now)).toBe("today");
    expect(daysAgo("2026-12-02T23:00:00Z", now)).toBe("yesterday");
    expect(daysAgo("2026-11-15T12:00:00Z", now)).toBe("18 days ago");
    expect(daysAgo("2026-12-05T12:00:00Z", now)).toBe("today");
    expect(daysAgo("2026-08-01T12:00:00Z", now)).toBe("four months ago");
  });
  test("an asked day (midnight UTC) is its own date in any time zone", () => {
    expect(calendarDays("2026-11-15T00:00:00.000Z", now, true)).toBe(18);
  });
  test("the date under the state line", () => expect(longDate(now)).toBe("Thursday, December 3"));
});

describe("updated, and stale after 30 minutes", () => {
  test("the threshold", () => {
    expect(STALE_AFTER).toBe(30 * M);
    expect(isStale(ago(30 * M), now)).toBe(false);
    expect(isStale(ago(30 * M + 1), now)).toBe(true);
    expect(isStale("2026-12-03T15:00:00Z", now)).toBe(false);
    expect(isStale("not a time", now)).toBe(false);
  });
  test("the bar's words: a time while fresh, plainly how old once stale", () => {
    expect(updatedLabel("2026-12-03T14:02:00Z", now)).toBe("Updated 2:02 PM");
    expect(updatedLabel(ago(12 * M), now)).toBe("Updated 1:50 PM");
    expect(updatedLabel(ago(3 * H), now)).toBe("Updated 3 hours ago");
    expect(updatedLabel(ago(31 * M), now)).toBe("Updated 31 minutes ago");
  });
});

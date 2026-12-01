import { ageInWords, isOld, isStale, relative, snapshotAge, STALE_BANNER_AFTER, staleBanner, stateLine } from "../src/time";

const now = new Date("2026-11-18T12:00:00Z");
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
    [14 * D, "14 days ago"],
    [15 * D, "over two weeks ago"],
    [22 * D, "three weeks ago"],
    [45 * D, "six weeks ago"],
    [90 * D, "three months ago"],
    [400 * D, "over a year ago"],
  ])("%d ms is %s", (ms, want) => {
    expect(relative(ago(ms), now)).toBe(want);
  });

  test("older than 14 days is old, and its age is in words", () => {
    expect(isOld(ago(14 * D), now)).toBe(false);
    expect(isOld(ago(15 * D), now)).toBe(true);
    expect(ageInWords(29 * D)).toBe("four weeks");
    expect(relative(ago(29 * D), now)).not.toMatch(/\d/);
  });
});

describe("the state line", () => {
  test("fresh", () => {
    expect(stateLine("2026-11-18T09:14:00Z", now)).toBe("As of 9:14 AM");
  });
  test("stale after six hours", () => {
    expect(stateLine("2026-11-18T05:00:00Z", now)).toBe("as of 5:00 AM, 7 hours old");
  });
  test("in the future is labelled, never a negative age", () => {
    expect(stateLine("2026-11-18T14:00:00Z", now)).toBe("As of 2:00 PM, dated ahead of this device's clock");
    expect(stateLine("2026-11-18T12:00:30Z", now)).toBe("As of 12:00 PM");
    expect(relative("2026-11-18T13:00:00Z", now)).toBe("ahead of this device's clock");
  });
  test("another day names the day", () => {
    expect(stateLine("2026-11-17T23:00:00Z", now)).toBe("as of Tue, Nov 17, 11:00 PM, 13 hours old");
  });
});

describe("the stale threshold (pull request 109's follow-up, item 2)", () => {
  test("is 30 minutes", () => expect(STALE_BANNER_AFTER).toBe(30 * M));
  test("stale only once older than the threshold", () => {
    expect(isStale(ago(0), now)).toBe(false);
    expect(isStale(ago(29 * M), now)).toBe(false);
    expect(isStale(ago(30 * M), now)).toBe(false);
    expect(isStale(ago(30 * M + 1), now)).toBe(true);
    expect(isStale(ago(3 * H), now)).toBe(true);
    expect(isStale("2026-11-18T13:00:00Z", now)).toBe(false);
    expect(isStale("not a time", now)).toBe(false);
  });
  test("the age and the banner in words", () => {
    expect(snapshotAge(ago(12 * M), now)).toBe("Snapshot made 12 minutes ago");
    expect(staleBanner(ago(2 * H), now)).toBe("Stale: the newest snapshot was made 2 hours ago. Updates may have stopped.");
  });
});

import { ageInWords, calendarDays, daysAgo, isStale, longDate, madeWhen, STALE_AFTER, staleLine, updatedLabel } from "../src/time";

const now = new Date("2026-12-03T14:02:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const M = 60_000, H = 60 * M, D = 24 * H;

describe("ages in words", () => {
  test("weeks, months, years", () => {
    expect(ageInWords(15 * D)).toBe("over two weeks");
    expect(ageInWords(29 * D)).toBe("four weeks");
    expect(ageInWords(400 * D)).toBe("over a year");
  });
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

// Every age bucket, said two ways: the bar ("Updated ...") and the stale notice ("No new update ...").
// now is Thursday Dec 3, 2:02 PM (UTC in tests).
describe("how old the newest update is, in every bucket", () => {
  test.each([
    ["31 minutes", ago(31 * M), "Updated 31 minutes ago", "No new update for 31 minutes."],
    ["59 minutes", ago(59 * M), "Updated 59 minutes ago", "No new update for 59 minutes."],
    ["one hour", ago(1 * H), "Updated an hour ago", "No new update for an hour."],
    ["3 hours", ago(3 * H), "Updated 3 hours ago", "No new update for 3 hours."],
    ["23 hours, across midnight", ago(23 * H), "Updated 23 hours ago", "No new update for 23 hours."],
    ["25 hours: yesterday", "2026-12-02T13:02:00Z", "Updated yesterday at 1:02 PM", "No new update since yesterday at 1:02 PM."],
    ["47 hours, still yesterday's date", "2026-12-02T00:10:00Z", "Updated yesterday at 12:10 AM", "No new update since yesterday at 12:10 AM."],
    ["30 hours but two calendar days back", "2026-12-01T08:00:00Z", "Updated Tuesday", "No new update since Tuesday."],
    ["two calendar days", "2026-12-01T14:02:00Z", "Updated Tuesday", "No new update since Tuesday."],
    ["six days", "2026-11-27T09:00:00Z", "Updated Friday", "No new update since Friday."],
    ["a week or more", "2026-11-20T09:00:00Z", "Updated Nov 20", "No new update since Nov 20."],
    ["last year", "2025-11-20T09:00:00Z", "Updated Nov 20, 2025", "No new update since Nov 20, 2025."],
  ])("%s", (_name, at, bar, line) => {
    expect(updatedLabel(at, now)).toBe(bar);
    expect(staleLine(at, now)).toBe(line);
  });

  test("never 'for yesterday', and two calendar days back is never 'yesterday'", () => {
    for (let h = 24; h <= 72; h++) {
      const at = ago(h * H);
      expect(staleLine(at, now)).not.toMatch(/for yesterday/);
      if (calendarDays(at, now) >= 2) {
        expect(updatedLabel(at, now)).not.toMatch(/yesterday/);
        expect(staleLine(at, now)).not.toMatch(/yesterday/);
      }
    }
  });

  test("when it came in, for the offline and problem lines", () => {
    expect(madeWhen("2026-12-03T14:02:00Z", now)).toBe("at 2:02 PM");
    expect(madeWhen("2026-12-02T23:00:00Z", now)).toBe("yesterday at 11:00 PM");
    expect(madeWhen("2026-12-01T23:00:00Z", now)).toBe("on Tuesday");
    expect(madeWhen("2026-11-20T09:00:00Z", now)).toBe("on Nov 20");
  });
});

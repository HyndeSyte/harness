import { ageInWords, asOf, calendarDays, elapsedAgo, instant, daysAgo, isStale, longDate, madeWhen, STALE_AFTER, updatedLabel } from "../src/time";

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

// Every age bucket, as the bar says it ("Updated ...").
// now is Thursday Dec 3, 2:02 PM (UTC in tests).
describe("how old the newest update is, in every bucket", () => {
  test.each([
    ["31 minutes", ago(31 * M), "Updated 31 minutes ago"],
    ["59 minutes", ago(59 * M), "Updated 59 minutes ago"],
    ["one hour", ago(1 * H), "Updated an hour ago"],
    ["3 hours", ago(3 * H), "Updated 3 hours ago"],
    ["23 hours, across midnight", ago(23 * H), "Updated 23 hours ago"],
    ["25 hours: yesterday", "2026-12-02T13:02:00Z", "Updated yesterday at 1:02 PM"],
    ["47 hours, still yesterday's date", "2026-12-02T00:10:00Z", "Updated yesterday at 12:10 AM"],
    ["30 hours but two calendar days back", "2026-12-01T08:00:00Z", "Updated Tuesday"],
    ["two calendar days", "2026-12-01T14:02:00Z", "Updated Tuesday"],
    ["six days", "2026-11-27T09:00:00Z", "Updated Friday"],
    ["a week or more", "2026-11-20T09:00:00Z", "Updated Nov 20"],
    ["last year", "2025-11-20T09:00:00Z", "Updated Nov 20, 2025"],
  ])("%s", (_name, at, bar) => {
    expect(updatedLabel(at, now)).toBe(bar);
  });

  test("two calendar days back is never 'yesterday'", () => {
    for (let h = 24; h <= 72; h++) {
      const at = ago(h * H);
      if (calendarDays(at, now) >= 2) {
        expect(updatedLabel(at, now)).not.toMatch(/yesterday/);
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

// Dec 18: the In motion proof line and its titles (model.ts, movedLine and motionTitles).
describe("instants, elapsed spans and as of", () => {
  test("only an ISO time with its offset is an instant", () => {
    expect(instant("2026-12-03T14:02:00.000Z")).toBe(now.getTime());
    expect(instant("2026-12-03T09:02:00-05:00")).toBe(now.getTime());
    // A leap day is real.
    expect(instant("2028-02-29T10:00:00Z")).toBe(Date.UTC(2028, 1, 29, 10));
    // The first year read: 0100.
    expect(instant("0100-01-01T00:00:00Z")).toBe(Date.parse("0100-01-01T00:00:00Z"));
  });
  // Each refused case on its own line, named.
  test.each([
    ["no offset", "2026-12-03T14:02:00"],
    ["not an ISO time", "Dec 3 2026"],
    ["missing", undefined],
    ["empty", ""],
    ["February 30", "2026-02-30T10:00:00Z"],
    ["February 29 outside a leap year", "2026-02-29T10:00:00Z"],
    ["April 31, with an offset", "2026-04-31T10:00:00+02:00"],
    ["month 13", "2026-13-01T10:00:00Z"],
    ["hour 24", "2026-12-03T24:00:00Z"],
    ["year 0000", "0000-06-01T00:00:00Z"],
    ["year 0050", "0050-06-01T00:00:00Z"],
    ["year 0099, its last instant", "0099-12-31T23:59:59.999Z"],
  ])("refused: %s", (_name, bad) => expect(instant(bad)).toBeNaN());
  // Third follow-ups, item 6: years 0000 to 0099 are refused on purpose, not by Date.UTC's reading of them
  // as 1900 plus the year: with a Date.UTC that takes them literally, they are still refused.
  test("refused: years 0000 to 0099, on purpose, even where Date.UTC reads them literally", () => {
    const real = Date.UTC;
    const utc = jest.spyOn(Date, "UTC").mockImplementation((y: number, mo = 0, d = 1, h = 0, mi = 0, sec = 0, ms = 0) => {
      const t = new Date(real(2000, mo, d, h, mi, sec, ms));
      t.setUTCFullYear(y);
      return t.getTime();
    });
    try {
      expect(Date.UTC(50, 5, 1)).toBe(Date.parse("0050-06-01T00:00:00Z"));
      for (const bad of ["0000-06-01T00:00:00Z", "0050-06-01T00:00:00Z", "0099-12-31T23:59:59Z"]) expect([bad, instant(bad)]).toEqual([bad, NaN]);
      expect(instant("0100-06-01T00:00:00Z")).toBe(Date.parse("0100-06-01T00:00:00Z"));
    } finally {
      utc.mockRestore();
    }
  });
  // Dec 20: each part of the clock and the offset is checked by instant itself, never left to the
  // engine's Date.parse (here made as lenient as the most lenient engine, which reads anything).
  describe("refused by instant itself, whatever Date.parse would say", () => {
    let parse: jest.SpyInstance;
    beforeEach(() => {
      parse = jest.spyOn(Date, "parse").mockImplementation(() => 0);
    });
    afterEach(() => parse.mockRestore());
    test.each([
      ["offset minutes of 60", "2026-12-03T10:00:00+05:60"],
      ["offset minutes of 99", "2026-12-03T10:00:00-05:99"],
      ["an offset of 24 hours", "2026-12-03T10:00:00+24:00"],
      ["an offset of 99 hours", "2026-12-03T10:00:00-99:00"],
      ["a leap second, T23:59:60", "2026-12-31T23:59:60Z"],
      ["a second of 60 with an offset", "2026-12-31T18:59:60-05:00"],
      ["hour 24", "2026-12-03T24:00:00Z"],
      ["minute 60", "2026-12-03T10:60:00Z"],
      ["February 30", "2026-02-30T10:00:00Z"],
      ["year 0050 (refused on purpose)", "0050-06-01T00:00:00Z"],
    ])("refused: %s", (_name, bad) => expect(instant(bad)).toBeNaN());
    test.each([
      ["the largest offset, +23:59", "2026-12-03T10:00:00+23:59"],
      ["the last second of a day", "2026-12-03T23:59:59.999Z"],
    ])("%s is read", (_name, good) => expect(instant(good)).toBe(0));
  });
  test("elapsed, never calendar days", () => {
    expect(elapsedAgo(0)).toBe("within the hour");
    expect(elapsedAgo(H)).toBe("an hour ago");
    expect(elapsedAgo(23 * H)).toBe("23 hours ago");
    expect(elapsedAgo(D)).toBe("a day ago");
    expect(elapsedAgo(3 * D - 1)).toBe("2 days ago");
    expect(elapsedAgo(3 * D)).toBe("3 days ago");
    expect(elapsedAgo(3 * D + 1)).toBe("over 3 days ago");
    expect(elapsedAgo(4 * D)).toBe("4 days ago");
    expect(elapsedAgo(90 * D)).toBe("three months ago");
  });
  test("as of, in the bar's words", () => {
    expect(asOf(ago(4 * H), now)).toBe("as of 10:02\u00a0AM");
    expect(asOf(ago(D), now)).toBe("as of yesterday at 2:02\u00a0PM");
    expect(asOf(ago(5 * D), now)).toBe("as of Saturday");
    expect(asOf(ago(20 * D), now)).toBe("as of Nov 13");
  });
});

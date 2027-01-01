import { momentOf, type DayEvent, type DaysAhead } from "../../shared/calendar";
import type { Moves } from "../../shared/life";
import { didDay, didLine, fits, toldOf } from "../src/moves";

// What is said of his workouts, before any page shows it. Made-up ones only.
const now = new Date(2027, 0, 5, 9, 0); // a Tuesday
const TODAY = "2027-01-05";
const moves = (over: Partial<Moves> = {}): Moves => ({ whole: TODAY, next: "B", did: [{ d: "2027-01-04", n: "A", m: 41 }, { d: "2027-01-03", n: "MVS", m: 14 }], ...over });
const at = (h: number, m = 0) => momentOf(new Date(2027, 0, 5, h, m).getTime());
const made = momentOf(now.getTime() - 60_000);
const ev = (s: string, e: string, over: Partial<DayEvent> = {}): DayEvent => ({ k: `k${s}`, t: "Thing", s, e, c: "me", ...over });
const daysOf = (events: DayEvent[], over: Partial<DaysAhead> = {}): DaysAhead => ({ v: 1, made, tz: "UTC", from: TODAY, to: "2027-02-15", read: { me: made, family: made, work: made }, events, work: [], ...over });

test("this week is one line, from Monday, and says which day it is from, today's copy too: he may have trained since", () => {
  expect(toldOf(undefined, TODAY)).toEqual({ today: null, asOf: null, week: null, all: [], next: null, ahead: 0 });
  const t = toldOf(moves({ did: [{ d: "2027-01-06", n: "A" }, ...moves().did] }), TODAY);
  expect(t.week).toBe("As of Tuesday, one workout this week, Monday.");
  expect(t.all.map((x) => x.d)).toEqual(["2027-01-04", "2027-01-03"]);
  const week = (today: string, whole: string, ...days: number[]) => toldOf(moves({ whole, did: days.map((d) => ({ d: `2027-01-0${d}`, n: "A" as const })) }), today).week;
  expect(week("2027-01-06", "2027-01-06", 6, 4)).toBe("As of Wednesday, two workouts this week, Monday and Wednesday.");
  expect(week("2027-01-08", "2027-01-08", 8, 6, 4)).toBe("As of Friday, three workouts this week, Monday, Wednesday and Friday.");
  expect(week("2027-01-06", "2027-01-06", 4, 4)).toBe("As of Wednesday, two workouts this week, Monday.");
  expect(week(TODAY, TODAY, 3)).toBeNull(); // none is never said
  expect(week("2027-01-10", "2027-01-06", 4)).toBe("As of Wednesday, one workout this week, Monday.");
  expect(week("2027-01-10", "2027-01-06", 3)).toBeNull();
  expect(week("2027-01-11", "2027-01-10", 4)).toBeNull();
  expect(week(TODAY, "2027-01-06", 4)).toBeNull(); // a copy from a day that hasn't come
  expect(didDay("2026-12-30", TODAY)).toMatch(/December 30, 2026$/);
});
test("one cutoff for all of it: what the week leaves out is not done today either, nor in the history, and is counted", () => {
  const did = [{ d: TODAY, n: "A" as const }, { d: "2027-01-04", n: "A" as const }];
  const of = (whole: string) => (({ today, week, all, ahead }) => [today?.d ?? null, week, all.length, ahead])(toldOf(moves({ whole, did }), TODAY));
  expect(of(TODAY)).toEqual([TODAY, "As of Tuesday, two workouts this week, Monday and Tuesday.", 2, 0]);
  expect(of("2027-01-04")).toEqual([null, "As of Monday, one workout this week, Monday.", 1, 1]); // copied before today
  expect(of("2027-01-06")).toEqual([null, null, 2, 0]); // from a day that hasn't come
});
test("room before the next thing is said when it fits, and never over a calendar that is short or old", () => {
  expect(fits(daysOf([ev(at(16), at(17))]), now)).toBe("Fits before 4:00 PM");
  expect(fits(daysOf([ev(at(9, 30), at(10))]), now)).toBe("The short one fits before 9:30 AM");
  expect(fits(daysOf([ev(at(9, 10), at(10))]), now)).toBeNull();
  expect(fits(daysOf([ev(at(8), at(10)), ev(at(16), at(17))]), now)).toBeNull();
  expect(fits(daysOf([ev(at(12), at(13), { c: "family" }), ev(at(16), at(17))]), now)).toBe("Fits before 4:00 PM");
  expect(fits(daysOf([]), now)).toBeNull();
  expect(fits(null, now)).toBeNull();
  expect(fits(daysOf([ev(at(16), at(17))], { made: momentOf(now.getTime() - 2 * 3_600_000) }), now)).toBeNull();
  expect(fits(daysOf([ev(at(16), at(17))], { read: { me: made, family: made } as DaysAhead["read"] }), now)).toBeNull();
});
test("one of a kind not on the list is another session, in the history alone: no workout done, today or this week", () => {
  const others = [{ d: TODAY, n: "other" as const, m: 20 }, { d: "2027-01-04", n: "other" as const, part: true as const }];
  const t = toldOf(moves({ did: [...others, { d: "2027-01-04", n: "A" }] }), TODAY);
  expect(t.week).toBe("As of Tuesday, one workout this week, Monday.");
  expect(t.today).toBeNull();
  expect(t.all.map(didLine)).toEqual(["Another session, 20 minutes", "Another session, part done", "Squat and pull"]);
  expect(toldOf(moves({ did: others }), TODAY).week).toBeNull();
});

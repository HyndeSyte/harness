import { spawnSync } from "child_process";
import type { DaysAhead } from "../../shared/calendar";
import { type Entry } from "../src/calendar";
import { lanes } from "../src/life";
import { comingUp } from "../src/part";
import { weekPlaces } from "../src/plan";

// The tests run in UTC, which never changes its clocks. This file runs itself again where they do: New York, in March and November.
const THERE = "America/New_York";
if (process.env.TZ !== THERE)
  test("the cases below hold where the clocks change", () => {
    const run = spawnSync(process.execPath, [require.resolve("jest/bin/jest"), "--runTestsByPath", __filename], { env: { ...process.env, TZ: THERE }, encoding: "utf8" });
    if (run.status !== 0) throw new Error(`${run.stdout}\n${run.stderr}`);
    expect(run.stderr).toMatch(/Tests: +\d+ passed/);
  }, 120_000);
else {
  const lane = lanes([], [], "2027-01-01").find((l) => l.a === "family")!;
  const on = (day: string, from: number, to: number, k = `${day} ${from}`): Entry => {
    const at = (h: number) => new Date(`${day}T00:00`).setHours(h);
    return { k, title: "Practice", from: at(from), to: at(to), allDay: null, family: true, work: false, his: false, leave: null, place: null, trip: false, series: true };
  };
  // In both orders, as the page says them on that day.
  const rows = (today: string, ...all: Entry[]) => {
    const say = (list: Entry[]) => comingUp({ lane, all: list, named: new Map(all.map((e) => [e.k, e.title])), told: new Set(), today, now: new Date(`${today}T09:00`) }).map((r) => r.under);
    const said = say(all);
    expect(say([...all].reverse())).toEqual(said);
    return said;
  };
  test("the clocks do change here", () => {
    expect([new Date("2027-03-14T12:00"), new Date("2027-03-13T12:00"), new Date("2027-11-07T12:00"), new Date("2027-11-06T12:00")].map((d) => d.getTimezoneOffset())).toEqual([240, 300, 300, 240]);
  });
  // The day itself and the week after it, then the week before and the day itself.
  test.each([
    ["2027-03-12", "2027-03-14", "2027-03-21", "March 21"],
    ["2027-03-05", "2027-03-07", "2027-03-14", "March 14"],
    ["2027-11-05", "2027-11-07", "2027-11-14", "November 14"],
    ["2027-10-29", "2027-10-31", "2027-11-07", "November 7"],
  ])("on %s, a series on %s and %s is one row only at one hour of the clock", (today, first, next, said) => {
    for (const hour of [0, 8, 14, 17, 23]) expect(rows(today, on(first, hour, hour + 1), on(next, hour, hour + 1))).toEqual([expect.stringMatching(new RegExp(`^Sunday, ${hour % 12 || 12}:00 ${hour < 12 ? "AM" : "PM"}, and ${said}$`))]);
    for (const [a, b] of [[14, 15], [15, 14]]) {
      const two = rows(today, on(first, a, a + 1), on(next, b, b + 1));
      expect(two).toEqual([`Sunday, ${a - 12}:00 PM`, `${said}, ${b - 12}:00 PM`]);
    }
    expect(rows(today, on(first, 14, 15), on(next, 14, 16))).toHaveLength(2); // one is longer
  });
  // Plan's picture, its places and a daily job's hours, by the clock on each day of the week the clocks change in.
  test.each(["2027-03-12", "2027-11-05"])("the week from %s has its places at the same hours of the clock every day", (from) => {
    const read = `${from}T10:00:00Z`;
    const days: DaysAhead = { v: 1, made: read, tz: THERE, from, to: from.replace(/-\d\d$/, "-28"), read: { me: read, family: read, work: read }, events: [], work: [] };
    const now = new Date(`${from}T05:00`);
    for (const jobs of [[], [{ a: "farm" as const, t: "Rounds", how: "daily", hours: [{ from: "08:00", to: "09:30" }] }]]) {
      const week = weekPlaces(days, [], [], 3, now, now, jobs);
      const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
      expect(week).toHaveLength(7);
      for (const d of week) expect([d.view, ...d.slots.map((s) => [s.from, s.to])].map((l) => l.map(clock))).toEqual([["06:00", "22:00"], [jobs.length ? "09:30" : "08:00", "18:00"], ["18:00", "22:00"]]);
    }
  });
}

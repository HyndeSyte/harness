import { spawnSync } from "child_process";
import type { DaysAhead } from "../../shared/calendar";
import { clockAt, midnight, type Entry } from "../src/calendar";
import { lanes } from "../src/life";
import { comingUp } from "../src/part";
import { jobsOn, weekPlaces } from "../src/plan";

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
  // Every five minutes of the clock on both days, held to what a clock there shows from one midnight to the next.
  const minute = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const shows = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
  test.each([["2027-03-14", 12], ["2027-11-07", 0]])("each time on %s is the first moment a clock there shows it, and one the clocks skip is an hour later by them", (day, skips) => {
    const start = new Date(`${day}T00:00`).getTime();
    const first = new Map<string, number>();
    for (let at = start; new Date(at).getDate() === new Date(start).getDate(); at += 300_000) if (!first.has(shows(at))) first.set(shows(at), at);
    let skipped = 0;
    for (let m = 0; m < 1440; m += 5) {
      const there = first.get(minute(m));
      if (there === undefined) skipped++;
      expect([minute(m), clockAt(day, m / 60, THERE)]).toEqual([minute(m), there ?? first.get(minute(m + 60))]);
    }
    expect(skipped).toBe(skips);
    expect([midnight(day, THERE), clockAt(day, 24, THERE)]).toEqual([start, new Date(start).setHours(24)]);
  });
  test.each([
    ["2027-03-14", "01:45", "02:15", "06:45", "07:15"],
    ["2027-03-14", "02:00", "02:30", "07:00", "07:30"],
    ["2027-03-14", "02:30", "03:00", "07:30", "08:00"], // its end is before its start by the clock there: it keeps its length
    ["2027-11-07", "01:30", "02:30", "05:30", "07:30"],
  ])("a job on %s from %s to %s ends after it starts", (day, from, to, a, z) => {
    expect(jobsOn([{ a: "farm", t: "Rounds", how: "daily", hours: [{ from, to }] }], day, THERE).map((b) => [b.from, b.to].map((ms) => new Date(ms).toISOString().slice(11, 16)))).toEqual([[a, z]]);
  });
  test.each(["2027-03-14", "2027-11-07"])("no job on %s, from any quarter hour to any later one, ends before it starts", (day) => {
    const bad: string[] = [];
    for (let a = 0; a < 1440; a += 15)
      for (let z = a + 15; z <= 1440; z += 15) {
        const [b] = jobsOn([{ a: "farm", t: "Rounds", how: "daily", hours: [{ from: minute(a), to: minute(z) }] }], day, THERE);
        if (b.to <= b.from) bad.push(`${minute(a)} to ${minute(z)}`);
      }
    expect(bad).toEqual([]);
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

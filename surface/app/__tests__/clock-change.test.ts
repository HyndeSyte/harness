import { spawnSync } from "child_process";
import type { DaysAhead } from "../../shared/calendar";
import { clockAt, midnight, plusDays, type Entry } from "../src/calendar";
import { lanes } from "../src/life";
import { comingUp } from "../src/part";
import { jobsOn, weekPlaces } from "../src/plan";

// Every five minutes of the clock on the days the clocks change, here and elsewhere, held to what a clock there shows.
const MIN = 60_000;
test.each([
  ["America/New_York", "2027-03-14", 60],
  ["America/New_York", "2027-11-07", -60],
  ["Europe/Berlin", "2027-03-28", 60],
  ["Europe/Berlin", "2027-10-31", -60],
  ["Pacific/Auckland", "2027-09-26", 60],
  ["Pacific/Auckland", "2027-04-04", -60],
  ["America/Santiago", "2027-09-05", 60], // midnight itself is skipped
  ["America/Santiago", "2027-04-03", -60],
  ["Australia/Lord_Howe", "2027-10-03", 30],
  ["Australia/Lord_Howe", "2027-04-04", -30],
])("in %s each time on %s is the first moment a clock shows it, and a skipped one is as much later as the clocks moved", (tz, day, moved) => {
  const there = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const shown = (ms: number) => there.format(ms).split(", ");
  const ahead = (ms: number) => (Date.parse(`${shown(ms).join("T")}:00Z`) - ms) / MIN;
  const [from, to] = [-16, 40].map((h) => Date.parse(`${day}T00:00:00Z`) + h * 60 * MIN);
  const gap = ahead(to) - ahead(from);
  expect(gap).toBe(moved);
  const first = new Map<number, number>();
  for (let at = from; at < to; at += 5 * MIN) {
    const [on, clock] = shown(at);
    const m = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
    if (on === day && !first.has(m)) first.set(m, at);
  }
  expect(first.size).toBe((1440 - Math.max(0, gap)) / 5);
  for (let m = 0; m < 1440; m += 5) expect([m, clockAt(day, m / 60, tz)]).toEqual([m, first.get(m) ?? first.get(m + gap)]);
  expect([midnight(day, tz), clockAt(day, 24, tz)]).toEqual([clockAt(day, 0, tz), midnight(plusDays(day, 1), tz)]);
});
test.each([
  ["Europe/Berlin", "2027-03-28", ["27T23:00", "28T01:30", "28T01:00"], 2.5, 3],
  ["Europe/Berlin", "2027-10-31", ["30T22:00", "31T00:30", "31T02:00"], 2.5, 3],
  ["Pacific/Auckland", "2027-09-26", ["25T12:00", "25T14:30", "25T14:00"], 2.5, 3],
  ["Pacific/Auckland", "2027-04-04", ["03T11:00", "03T13:30", "03T15:00"], 2.5, 3],
  ["America/Santiago", "2027-09-05", ["05T04:00", "05T04:30", "05T04:00"], 0.5, 1],
  ["America/Santiago", "2027-04-03", ["03T03:00", "04T02:30", "04T04:00"], 23.5, 24],
  ["Australia/Lord_Howe", "2027-10-03", ["02T13:30", "02T15:45", "02T15:30"], 2.25, 2.5],
  ["Australia/Lord_Howe", "2027-04-04", ["03T13:00", "03T14:45", "03T15:30"], 1.75, 2],
] as const)("in %s on %s midnight and two times by the change are these moments", (tz, day, want, a, z) => {
  expect([midnight(day, tz), clockAt(day, a, tz), clockAt(day, z, tz)].map((ms) => new Date(ms).toISOString().slice(8, 16))).toEqual(want);
});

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
  const minute = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  test.each([
    ["2027-03-14", "01:45", "02:15", "06:45", "07:00"], // no clock there shows its end: it is over when they pass it
    ["2027-03-14", "02:00", "02:30", "07:00", "07:30"],
    ["2027-03-14", "02:30", "03:00", "07:30", "08:00"], // no clock there shows its start: it keeps its length
    ["2027-03-14", "02:30", "03:45", "07:30", "08:45"],
    ["2027-03-14", "01:00", "05:00", "06:00", "09:00"],
    ["2027-11-07", "01:30", "02:30", "05:30", "07:30"],
  ])("a job on %s from %s to %s ends after it starts", (day, from, to, a, z) => {
    expect(jobsOn([{ a: "farm", t: "Rounds", how: "daily", hours: [{ from, to }] }], day, THERE).map((b) => [b.from, b.to].map((ms) => new Date(ms).toISOString().slice(11, 16)))).toEqual([[a, z]]);
  });
  test.each(["2027-03-14", "2027-11-07"])("no job on %s, from any quarter hour to any later one, ends before it starts, and a later end is never earlier", (day) => {
    const bad: string[] = [];
    for (let a = 0; a < 1440; a += 15) {
      let last = 0;
      for (let z = a + 15; z <= 1440; z += 15) {
        const [b] = jobsOn([{ a: "farm", t: "Rounds", how: "daily", hours: [{ from: minute(a), to: minute(z) }] }], day, THERE);
        if (b.to <= b.from || b.to < last) bad.push(`${minute(a)} to ${minute(z)}`);
        last = b.to;
      }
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

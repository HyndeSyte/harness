import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { DaysAhead } from "../../shared/calendar";
import type { Duty, Life } from "../../shared/life";
import { CALENDAR_OFF } from "../src/calendar-live";
import { makeLife, sampleDays } from "../src/dev/fixture";
import { shut, unlock } from "../src/lock";
import { doubtOf, lockedOf, looseJobs, weekPlaces } from "../src/plan";
import { hiddenDuty, NO_NAME } from "../src/sums";

// What a page gets of a locked job, and what Plan makes of it: the real way from the list to the page, over made-up lists.
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }), useNavigation: () => ({ getState: () => ({ routes: [], index: -1 }) }), useRoute: () => ({ key: "k" }), usePathname: () => "/plan" }));
const mockAt = new Date(2027, 0, 5, 14, 7); // a Tuesday
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useNow: () => mockAt }));
const mockRest = { state: "open", reason: null, offline: false, busy: false, refresh: async () => {} };
const mockDays = { ...CALENDAR_OFF, ...mockRest, days: sampleDays(mockAt) };
jest.mock("../src/calendar-live", () => ({ ...jest.requireActual("../src/calendar-live"), useCalendar: () => mockDays }));
let mockLife: { body: Life };
jest.mock("../src/life-live", () => ({ ...jest.requireActual("../src/life-live"), useLife: () => mockLife }));
const mockEvent = jest.fn();
jest.mock("../src/sheet", () => ({ useSheet: () => ({ openEvent: mockEvent, openThing: mockEvent }) }));

import PlanPage from "../src/app/plan";
import * as lifeNow from "../src/life-now";

const plain: Life = { ...makeLife(mockAt), more: 0 };
const list = (duties: Duty[]) => void (mockLife = { ...mockRest, body: { ...plain, duties } } as typeof mockLife);
const open = () => act(async () => unlock(async () => true));
const text = (id: string) => screen.getByTestId(id).textContent!.replace(/\s/g, " ");
const show = (duties: Duty[]) => {
  list(duties);
  render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 375, height: 812 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><PlanPage /></SafeAreaProvider>);
};
beforeEach(() => act(shut));
afterEach(cleanup);

// Random jobs, the same each run: every day, on some weekdays, or once a year, with hours or none.
let seed = 7;
const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const pad = (n: number) => String(n).padStart(2, "0");
const randomJobs = (days: readonly string[]): Duty[] =>
  Array.from({ length: 1 + rnd(4) }, (_, i) => {
    const from = 5 + rnd(17);
    const hours = rnd(4) ? [{ ...(rnd(2) ? { on: String(rnd(7)) } : {}), from: `${pad(from)}:30`, to: `${pad(from + 1 + rnd(2))}:00` }] : undefined;
    return { a: (["farm", "home", "money", "health"] as const)[rnd(4)], t: `Zebra ${i}`, how: "Zebra", hours, day: rnd(3) ? undefined : days[rnd(days.length)].slice(5), shows: rnd(3) ? undefined : "all" };
  });
const week = (from: string) => [0, 1, 2, 3, 4, 5, 6].map((n) => new Date(Date.parse(`${from}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10));
const isLocked = (d: Duty) => d.shows !== "all" || d.a === "money";

test("what a page gets of a locked job has no day and no hours, whichever page asks", () => {
  for (let i = 0; i < 60; i++) {
    const duties = randomJobs(week("2027-01-05"));
    for (const all of [false, true]) {
      const got = (of: Duty[]) => (list(of), JSON.stringify(renderHook(() => lifeNow.useThings(all)).result.current.live.body!.duties));
      // The same text as from a list that never had them.
      expect(got(duties)).toBe(got(duties.map((d) => (isLocked(d) ? { ...d, hours: undefined, day: undefined } : d))));
      expect(JSON.parse(got(duties)).filter((d: object) => "cut" in d && ("hours" in d || "day" in d))).toEqual([]);
    }
  }
});

// Whether a job falls in from..to, asked another way: each quarter hour of it is read off a New York clock.
const NY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
const falls = (d: Duty, from: number, to: number) => {
  for (let at = from + 450_000; at < to; at += 900_000) {
    const [day, clock] = NY.format(at).split(", ");
    const on = String(new Date(`${day}T00:00:00Z`).getUTCDay());
    if (d.day && d.day !== day.slice(5)) continue;
    if (d.hours ? d.hours.some((h) => (d.day || !h.on || h.on.includes(on)) && h.from <= clock && clock < h.to) : d.day) return true;
  }
  return false;
};
// A plain week, and the two the clocks change in.
test.each(["2027-01-08", "2027-03-12", "2027-11-05"])("the week from %s has the same places locked and open, and one might work for a locked job only where it falls", (from) => {
  const read = `${from}T11:00:00Z`;
  const days: DaysAhead = { v: 1, made: read, tz: "America/New_York", from, to: from.replace(/-\d\d$/, "-28"), read: { me: read, family: read, work: read }, events: [], work: [] };
  const now = new Date(read);
  let [hit, free] = [0, 0];
  for (let i = 0; i < 60; i++) {
    // Health's are never counted, shut or open: the page is the one without them (below).
    const all = randomJobs(week(from)), duties = all.filter((d) => d.a !== "health");
    const places = (of: Duty[], locked: ReturnType<typeof lockedOf> | null = null) => weekPlaces(days, [], [], 1, now, now, of, days.tz, locked).flatMap((d) => d.slots);
    const seen = duties.filter((d) => !isLocked(d));
    const hidden = duties.filter(isLocked);
    const [whole, closed, without] = [places(duties), places(seen, lockedOf(all, days.tz, false)), places(seen.filter((d) => d.hours || d.day))];
    // Those with no hours and no day are on every place alike, and are as many locked as open.
    const loose = looseJobs(all);
    const unset = loose ? expect.stringMatching(loose === 1 ? /one regular job has no hours here/ : /regular jobs have no hours here/) : null;
    expect(closed.map((s) => [s.from, s.to])).toEqual(without.map((s) => [s.from, s.to]));
    closed.forEach((s, n) => {
      const touched = hidden.some((d) => falls(d, s.from, s.to));
      expect(s.why).toEqual(without[n].why ?? (touched ? "Something may be in the way." : unset));
      if (!touched) expect(whole).toContainEqual(s);
      touched ? hit++ : free++;
    });
    for (const s of whole) expect(closed.some((c) => c.from <= s.from && s.to <= c.to)).toBe(true);
  }
  expect(Math.min(hit, free)).toBeGreaterThan(50);
});
test("whatever a job's part and mark, Plan counts the same ones without hours shut and open, and no place is sure shut that isn't open", () => {
  const [from, now] = ["2027-01-08", new Date("2027-01-08T11:00:00Z")];
  const read = now.toISOString();
  const days: DaysAhead = { v: 1, made: read, tz: "America/New_York", from, to: "2027-01-28", read: { me: read, family: read, work: read }, events: [], work: [] };
  const when = [{}, { day: "01-10" }, { hours: [{ from: "09:00", to: "12:00" }] }, { day: "01-10", hours: [{ from: "09:00", to: "12:00" }] }];
  const every = (Object.keys(NO_NAME) as Duty["a"][]).flatMap((a) => ([undefined, "name", "all"] as const).flatMap((shows) => when.map((w) => ({ a, t: "Zebra", how: "Zebra", shows, ...w }) as Duty)));
  for (const d of [...every.map((d) => [d]), every]) {
    const [shut, open] = [false, true].map((open) => {
      const [jobs, locked] = [d.map((j) => (open ? j : hiddenDuty(j))), lockedOf(d, days.tz, open)];
      // As plan.tsx gives them: Health's are never among them.
      const mine = jobs.filter((j) => j.a !== "health");
      const sure = weekPlaces(days, [], [], 1, now, now, mine, days.tz, locked).flatMap((w) => w.slots.filter((s) => !s.why).map((s) => [s.from, s.to]));
      return { sure, loose: doubtOf({ made: read, more: 0, tz: days.tz, duties: jobs }, days, now, locked).loose };
    });
    expect([d, shut.loose]).toEqual([d, open.loose]);
    for (const s of shut.sure) expect(open.sure).toContainEqual(s);
  }
});
test("on the day the clocks change a locked job is in the way at its own hour, and one of Health's never is", () => {
  const job = (a: Duty["a"]): Duty => ({ a, t: "Zebra", how: "daily", hours: [{ from: "09:00", to: "10:00" }] });
  const at = (day: string, h: number) => Date.parse(`${day}T${pad(h)}:00:00Z`);
  const ask = (day: string, h: number, a: Duty["a"] = "farm", open = false) => lockedOf([job(a)], "America/New_York", open).touches(day, at(day, h), at(day, h + 1));
  expect([12, 13, 14].map((h) => ask("2027-03-14", h))).toEqual([false, true, false]);
  expect([13, 14, 15].map((h) => ask("2027-11-07", h))).toEqual([false, true, false]);
  expect([12, 13, 14].map((h) => ask("2027-03-14", h, "health"))).toEqual([false, false, false]);
  expect([12, 13, 14].map((h) => ask("2027-03-14", h, "health", true))).toEqual([false, false, false]);
  expect([12, 13, 14].map((h) => ask("2027-03-14", h, "farm", true))).toEqual([false, false, false]);
});
test("what Plan may ask is nothing once the lock opens, and answers from the list of now", async () => {
  const job = (from: string, to: string): Duty => ({ a: "farm", t: "Zebra", how: "daily", hours: [{ from, to }] });
  const asked = () => result.current && [8, 14].map((h) => result.current!.touches("2027-01-09", new Date(2027, 0, 9, h).getTime(), new Date(2027, 0, 9, h + 1).getTime()));
  plain.tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  list([job("08:00", "09:00")]);
  const { result, rerender } = renderHook(() => lifeNow.useLocked());
  expect(asked()).toEqual([true, false]);
  list([job("14:00", "15:00")]);
  rerender();
  expect(asked()).toEqual([false, true]);
  await open();
  expect(asked()).toEqual([false, false]);
});
test("a locked job is only said to be in the way where it is, and once open it has its hours under a plain name", async () => {
  const rounds = { a: "farm" as const, t: "Zebra rounds", how: "daily", hours: [{ from: "08:00", to: "17:00" }] };
  for (const cut of ["shut", "open"]) {
    if (cut === "open") await open();
    show([rounds]);
    expect(text("finding")).toBe("No sure place for three hours this week");
    act(() => void fireEvent.click(screen.getByTestId("day-2027-01-09")));
    expect(text("day")).toMatch(cut === "open" ? `${NO_NAME.farm}, 8 AM to 5 PM` : /8 AM to 6 PM: might work\. Something may be in the way\./);
    expect(text("plan")).not.toMatch(cut === "open" ? /Zebra/ : /Zebra|farm|5 PM/);
    cleanup();
  }
  act(shut);
  const said = (duties: Duty[]) => {
    show(duties);
    const finding = text("finding");
    cleanup();
    return finding;
  };
  expect([said([]), said([{ ...rounds, day: "01-09", hours: [{ from: "09:20", to: "10:10" }] }])]).toEqual(["Two places for three hours are clear of everything outside Health", "One place for three hours is clear of everything outside Health"]);
  // One with no hours is said in the headline only when it has no day either: with one it is that day's doubt alone.
  expect(["01-09", "06-09", undefined].map((day) => said([{ ...rounds, hours: undefined, day }]))).toEqual(["One place for three hours is clear of everything outside Health", "Two places for three hours are clear of everything outside Health", "No sure place for three hours this week"]);
});
// What it does today, not what was settled: whether a job's name should hide an event's is still to be decided.
test("an event called what a job of Health is called loses its name, so that one is told from a page with no such job", async () => {
  const days = mockDays.days!;
  mockDays.days = { ...days, events: [...days.events, { ...days.events.find((e) => e.c === "me" && e.s.length > 10)!, k: "zebra", t: "Zebra walk", s: "2027-01-09T20:00:00Z", e: "2027-01-09T20:30:00Z" }] };
  const page = (duties: Duty[]) => {
    show(duties);
    act(() => void fireEvent.click(screen.getByTestId("day-2027-01-09")));
    const said = [text("finding"), text("day")];
    cleanup();
    return said;
  };
  try {
    const none = page([]), job = page([{ a: "health", t: "Zebra walk", how: "daily" }]);
    expect(none[1]).toContain("Zebra walk");
    expect(job).toEqual([none[0], none[1].replace("Zebra walk", "Something private")]);
  } finally {
    mockDays.days = days;
  }
});
test("a job of Health is never on Plan, locked or open, and nothing there is other than with none", async () => {
  const job: Duty = { a: "health", t: "Zebra walk", how: "daily" };
  const hours = [{ from: "09:20", to: "10:10" }];
  const page = (duties: Duty[]) => {
    show(duties);
    act(() => void fireEvent.click(screen.getByTestId("day-2027-01-09")));
    act(() => void fireEvent.click(screen.getByTestId("fold-times")));
    const said = [text("finding"), text("day"), text("plan") + document.body.innerHTML.replace(/r-[\w-]+|css-[\w-]+/g, "")];
    cleanup();
    return said;
  };
  for (const cut of ["shut", "open"]) {
    if (cut === "open") await open();
    const none = page([]);
    for (const shows of ["all", undefined] as const) {
      const on = (over: Partial<Duty>) => page([{ ...job, shows, ...over }]);
      const every = [{}, { day: "06-09", hours }, { hours }, { day: "01-09", hours }, { day: "01-09" }].map(on);
      expect(every).toEqual(every.map(() => none));
      expect(none[0]).toBe("Two places for three hours are clear of everything outside Health");
    }
  }
}, 60_000);

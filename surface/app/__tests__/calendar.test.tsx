import { QueryClient, QueryClientProvider, dehydrate } from "@tanstack/react-query";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { DEVICE_HEADER, daysProblem, momentOf, sealCalendar, type DayEvent, type DaysAhead } from "../../shared/calendar";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { ANSWERING_OFF, AnsweringContext, AnsweringProvider, useAnswering, type Answering, type WebEnv } from "../src/answering";
import { awayLine, bandsOf, calendarNotice, clash, dayCount, dayHeading, dayOf, directions, entries, eventAt, eventAway, eventDrive, eventWhen, fiveWeeks, homeRow, isStreet, leaveLine, mark, missing, nameAt, nextOf, plusDays, times, todayAt, weekHeading, weekOf, workLine } from "../src/calendar";
import { CALENDAR_KEY, CalendarContext, CALENDAR_OFF, fetchParcel, useCalendar, type Calendar } from "../src/calendar-live";
import { BOARD_KEY, makePersister, makeQueryClient, persistOptions, wireDevice, type BoardState } from "../src/data";
import { clearDevice, dropCalendar, keepCalendar, loadCalendar, type StoredDevice } from "../src/device";
import { makeDays, makeFixture } from "../src/dev/fixture";
import { toBoard, type Board } from "../src/snapshot";
import { countCrypto, settle } from "./fixtures/settle";

// His calendar on the site: what a parcel becomes on the page and on Home, what each fault says, and that this
// device keeps only the sealed copy, takes only a newer one, and drops it when it is removed.
const mockPush = jest.fn();
let mockParams: Record<string, string | undefined> = {};
const mockRouter = { push: mockPush, setParams: (p: object) => void Object.assign(mockParams, p) };
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => mockRouter, useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => mockParams, usePathname: () => "/days", Redirect: () => null }));
let mockWidth = 390;
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });
let mockState: BoardState;
const mockNow = jest.fn(() => mockState.now);
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockNow() }));

import Days from "../src/app/days";
import Home from "../src/app/index";
import { FontScale } from "../src/components/Text";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const now = new Date(2027, 0, 5, 9, 0);
const metrics = { frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } };
const text = (id: string) => screen.getByTestId(id).textContent;
const label = (id: string) => screen.getByTestId(id).getAttribute("aria-label");
const tap = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
const setBoard = (at: Date, board: Board | null = toBoard(makeFixture(at)), over: Partial<BoardState> = {}) => (mockState = { board, condition: "ready", reason: null, refreshing: false, now: at, refresh: async () => {}, ...over });
const page = (el: ReactElement) => (
  <SafeAreaProvider initialMetrics={metrics}>
    <ToastProvider>
      <SheetProvider>{el}</SheetProvider>
    </ToastProvider>
  </SafeAreaProvider>
);
const show = (days: DaysAhead | null, over: Partial<Calendar> = {}, at = now, el = <Days />) => {
  setBoard(at);
  act(() => void window.dispatchEvent(new Event("resize")));
  return render(<CalendarContext.Provider value={{ ...CALENDAR_OFF, state: days ? "open" : "none", days, ...over }}>{page(el)}</CalendarContext.Provider>);
};
beforeEach(() => {
  mockWidth = 390;
  window.dispatchEvent(new Event("resize"));
  window.location.hash = "";
  mockPush.mockClear();
  mockParams = {};
});

const at = (day: number, h: number, m = 0) => momentOf(new Date(2027, 0, day, h, m).getTime());
const ev = (k: string, s: string, e: string, over: Partial<DayEvent> = {}): DayEvent => ({ k, t: `Thing ${k}`, s, e, c: "me", ...over });
const made = momentOf(now.getTime() - 60_000);
const daysOf = (events: DayEvent[], over: Partial<DaysAhead> = {}): DaysAhead => {
  const d: DaysAhead = { v: 1, made, tz: "UTC", from: "2027-01-05", to: "2027-02-15", read: { me: made, family: made, work: null }, events: [...events].sort((a, b) => (`${a.s}\n${a.k}` < `${b.s}\n${b.k}` ? -1 : 1)), work: [], ...over };
  expect(daysProblem(d)).toBeNull();
  return d;
};

// Each line as a screen reader has it: a button's label, or the text of one that opens nothing.
const lines = () => screen.getAllByTestId(/^event-/).map((n) => n.getAttribute("aria-label") ?? within(n).getByTestId("spoken").textContent!);

describe("a parcel as days", () => {
  test("a drive folds into its event, there and back; one whose event isn't here keeps its own line", () => {
    const d = daysOf([
      ev("dentist", at(5, 10, 30), at(5, 11)), ev("there", at(5, 10, 5), at(5, 10, 30), { c: "drive", o: "dentist" }), ev("back", at(5, 11), at(5, 11, 25), { c: "drive", o: "dentist" }),
      ev("lost", at(5, 15), at(5, 15, 20), { c: "drive", o: "gone" }),
    ]);
    const all = entries(d);
    expect(all.map((e) => e.k)).toEqual(["dentist", "lost"]);
    expect(all[0].leave).toBe(Date.parse(at(5, 10, 5)));
  });

  test("an all-day event is on each day it names and no other; one past midnight is on both; one ending at midnight on one", () => {
    const d = daysOf([ev("trip", "2027-01-06", "2027-01-08", { c: "family" }), ev("night", at(5, 22), at(6, 2)), ev("late", at(6, 22), at(7, 0))]);
    expect([5, 6, 7, 8].map((n) => dayOf(d, entries(d), `2027-01-0${n}`)!.list.map((e) => e.k))).toEqual([["night"], ["trip", "night", "late"], ["trip"], []]);
  });

  test("something that lasts days says which day this is", () => {
    const d = daysOf([ev("trip", "2027-01-04", "2027-01-08", { t: "Lake trip" }), ev("one", "2027-01-05", "2027-01-06")]);
    const day = dayOf(d, entries(d), "2027-01-05")!;
    expect(day.list.map((e) => dayCount(e, day))).toEqual(["Day 2 of 4", null]);
    expect(times(day.list[0], day)[0]).toBe("All day");
  });

  test("an all-day event ends the day before its end: one day is never two, over the clocks changing and a year's end too", () => {
    // Each day that lists it, and what it says there. Home is New York, whose clocks change on March 14 and November 7.
    const days = (s: string, e: string, from = plusDays(s, -2)) => {
      const d: DaysAhead = { ...daysOf([], { tz: "America/New_York" }), events: [ev("t", s, e)], from, to: plusDays(from, 12) };
      return Array.from({ length: 13 }, (_, n) => dayOf(d, entries(d), plusDays(from, n))!).flatMap((x) => (x.list.length ? [`${x.day.slice(5)} ${dayCount(x.list[0], x)}`] : []));
    };
    const one = ["2027-01-05", "2027-03-13", "2027-03-14", "2027-11-06", "2027-11-07", "2026-12-31"];
    expect(one.map((s) => days(s, plusDays(s, 1)))).toEqual(one.map((s) => [`${s.slice(5)} null`]));
    expect(days("2027-01-06", "2027-01-08")).toEqual(["01-06 Day 1 of 2", "01-07 Day 2 of 2"]);
    expect(days("2027-03-13", "2027-03-16")).toEqual(["03-13 Day 1 of 3", "03-14 Day 2 of 3", "03-15 Day 3 of 3"]);
    expect(days("2027-11-06", "2027-11-09")).toEqual(["11-06 Day 1 of 3", "11-07 Day 2 of 3", "11-08 Day 3 of 3"]);
    expect(days("2026-12-30", "2027-01-02", "2026-12-31")).toEqual(["12-31 Day 2 of 3", "01-01 Day 3 of 3"]);
  });

  test("a mark counts only as true itself, and free only on his own calendar", () => {
    const his = (over: object) => entries({ ...daysOf([]), events: [ev("a", at(5, 10), at(5, 11), over)] })[0].his;
    expect([{}, { f: true }, { f: "no" }, { f: 1 }].map(his)).toEqual([true, false, true, true]);
    expect([{}, { h: true }, { h: "false" }, { h: 1 }, { h: true, f: true }].map((o) => his({ c: "family", ...o }))).toEqual([false, true, false, false, true]);
    expect(["drive", "school"].map((c) => his({ c, f: true }))).toEqual([true, true]);
  });

  // Every calendar read whole and lately, work with a time in it or none.
  const all = { read: { me: made, family: made, work: made } };
  const week = (d: DaysAhead, at = now) => weekOf(d, entries(d), todayAt(d, at), at);

  test("the week's title counts events, never work, and is plain only when every calendar was read whole and lately", () => {
    const say = (d: DaysAhead, at = now) => weekHeading(week(d, at), false);
    const work = { ...all, work: [[at(6, 9), at(6, 10)]] as [string, string][] };
    const two = [ev("a", at(5, 9), at(5, 10)), ev("t", "2027-01-06", "2027-01-08")];
    expect(say(daysOf(two, work))).toBe("Two things this week");
    expect(say(daysOf([], work))).toBe("Only work this week");
    expect(say(daysOf([], all))).toBe("Nothing on your calendar this week");
    // Work missing, work old, Family not read: each says no more than it knows, and never "only".
    expect(say(daysOf(two))).toBe("Two things here this week");
    expect(say(daysOf([]))).not.toBe("Nothing on your calendar this week");
    expect(say(daysOf([], { read: { ...all.read, work: at(5, 1) } }))).not.toBe("Nothing on your calendar this week");
    expect(say(daysOf([], { ...work, read: { ...all.read, family: null } }))).toBe("Some of this week may be missing");
    // Busy is by what is his to be at: a day full of Family's own, or of things marked free, isn't his busy day.
    const five = (o: Partial<DayEvent>) => daysOf([1, 2, 3, 4, 5].map((n) => ev(`e${n}`, at(8, 8 + n), at(8, 9 + n), o)), all);
    expect([five({}), five({ c: "family", h: true }), five({ c: "family" }), five({ f: true })].map((d) => say(d))).toEqual(["Busy Friday", "Busy Friday", "Five things this week", "Five things this week"]);
    // A week the copy doesn't reach the end of says how far it goes, whatever is in it.
    const short = { to: "2027-01-07" };
    expect([daysOf(two, { ...work, ...short }), daysOf([], { ...all, ...short }), daysOf([], { ...work, ...short }), daysOf([], { ...all, to: "2027-01-10" })].map((d) => say(d))).toEqual([
      "Two things through Thursday", "Nothing on your calendar through Thursday", "Only work through Thursday", "Nothing on your calendar through Sunday",
    ]);
    // What was read is asked of every day, not the first.
    const later = week(daysOf([], work)).map((d, n) => (n < 6 ? d : { ...d, read: { ...d.read, family: false } }));
    expect(weekHeading(later, false)).toBe("Some of this week may be missing");
    expect(weekHeading(later.map((d) => ({ ...d, list: [] })), false)).toBe("Nothing on your own calendar or your work calendar this week");
    // Only as long as it holds.
    expect(week(daysOf([], { ...work, to: "2027-01-07" })).map(workLine)).toEqual([null, "Work from 9:00 AM to 10:00 AM", null]);
  });

  test("no day outside the parcel is ever made, so it is never drawn as empty", () => {
    const d = daysOf([], { to: "2027-01-07" });
    expect(dayOf(d, [], "2027-01-07")).not.toBeNull();
    expect(dayOf(d, [], "2027-01-08")).toBeNull();
    expect(dayOf(d, [], "2027-01-04")).toBeNull();
  });

  test("a day is a day at home: late in the evening west of it, or early east of it, today is still home's", () => {
    // Home is five hours behind this device (UTC): at 3 AM here it is 10 PM there, still the 5th.
    const d = daysOf([ev("late", "2027-01-06T03:30:00Z", "2027-01-06T04:00:00Z"), ev("trip", "2027-01-06", "2027-01-07")], { tz: "America/New_York" });
    const night = new Date("2027-01-06T03:00:00Z");
    expect(todayAt(d, night)).toBe("2027-01-05");
    expect(["2027-01-05", "2027-01-06"].map((n) => dayOf(d, entries(d), n)!).map((x) => [x.day, x.list.map((e) => e.k)])).toEqual([["2027-01-05", ["late"]], ["2027-01-06", ["trip"]]]);
    expect(todayAt({ ...d, tz: "Asia/Tokyo" }, new Date("2027-01-05T16:00:00Z"))).toBe("2027-01-06");
    const line = (h: string) => `Days are home's, times this device's. Home is ${h}.`;
    expect(["America/New_York", "UTC", "Asia/Tokyo", "Europe/Paris", "Asia/Kolkata"].map((tz) => awayLine({ ...d, tz }, night))).toEqual([line("5 hours behind"), null, line("9 hours ahead"), line("an hour ahead"), line("5.5 hours ahead")]);
    // The day the clocks go back has 25 hours.
    const fall = dayOf({ ...d, from: "2027-11-01", to: "2027-11-30" }, [], "2027-11-07")!;
    expect((fall.to - fall.from) / 3_600_000).toBe(25);
  });

  test("work is a line for each busy stretch, joined where it touches, in the day's order and nobody's event", () => {
    const d = daysOf([ev("lunch", at(5, 12, 30), at(5, 13))], { read: { me: made, family: made, work: made }, work: [[at(5, 9), at(5, 10)], [at(5, 10), at(5, 12)], [at(5, 13), at(5, 14)]] });
    const day = dayOf(d, entries(d), "2027-01-05")!;
    expect(day.list.map((e) => [e.title, ...times(e, day)])).toEqual([["Work", "9:00 AM", "to 12:00 PM"], ["Thing lunch", "12:30 PM", "to 1:00"], ["Work", "1:00 PM", "to 2:00"]]);
    expect(missing(d, now)).toEqual([]);
  });

  const one = (events: DayEvent[], over: Partial<DaysAhead> = {}) => {
    const d = daysOf(events, over);
    return dayOf(d, entries(d), "2027-01-05")!;
  };
  test("work over a whole day at home is only a blocked calendar, over the clocks changing too; the hours on either side stay work", () => {
    // What each day has of it. Home is New York, five hours behind this clock in winter and four in summer.
    const says = (from: string, ...work: [string, string][]) => {
      const d = { ...daysOf([], { tz: "America/New_York" }), from, to: plusDays(from, 4), work };
      return [0, 1, 2, 3, 4].map((n) => dayOf(d, entries(d), plusDays(from, n))!).map((x) => x.blocked ?? x.list.map((e) => `${e.title}, ${(e.to - e.from) / 3_600_000}h`).join(" + "));
    };
    const block = "Work calendar blocked";
    expect(says("2027-01-05", ["2027-01-06T05:00:00Z", "2027-01-07T05:00:00Z"])).toEqual(["", block, "", "", ""]);
    // The clocks go forward on March 14 and back on November 7.
    expect(says("2027-03-13", ["2027-03-14T05:00:00Z", "2027-03-15T04:00:00Z"])).toEqual(["", block, "", "", ""]);
    expect(says("2027-11-06", ["2027-11-07T04:00:00Z", "2027-11-08T05:00:00Z"])).toEqual(["", block, "", "", ""]);
    // An hour short of that day is work, not a blocked day.
    expect(says("2027-11-06", ["2027-11-07T04:00:00Z", "2027-11-08T04:00:00Z"])).toEqual(["", "Work, 24h", "", "", ""]);
    // Several days, sent as one or as pieces that touch; and a day and a bit at both ends.
    expect(says("2027-01-05", ["2027-01-06T05:00:00Z", "2027-01-07T05:00:00Z"], ["2027-01-07T05:00:00Z", "2027-01-09T05:00:00Z"])).toEqual(["", block, block, block, ""]);
    expect(says("2027-01-05", ["2027-01-05T22:00:00Z", "2027-01-07T17:00:00Z"])).toEqual(["Work, 7h", block, "Work, 12h", "", ""]);
    // Over midnight without a whole day in it: one stretch on both days, as it was.
    expect(says("2027-01-05", ["2027-01-05T22:00:00Z", "2027-01-06T17:00:00Z"])).toEqual(["Work, 19h", "Work, 19h", "", "", ""]);
  });

  test("a time says its half of the day, and an end says it only when it changes", () => {
    const day = one([ev("trip", "2027-01-04", "2027-01-07"), ev("a", at(4, 23), at(5, 1)), ev("b", at(5, 9), at(5, 9)), ev("c", at(5, 10, 30), at(5, 11, 15)), ev("d", at(5, 11), at(5, 13)), ev("e", at(5, 22), at(6, 1))]);
    expect(day.list.map((e) => times(e, day))).toEqual([["All day", null], ["Until 1:00 AM", null], ["9:00 AM", null], ["10:30 AM", "to 11:15"], ["11:00 AM", "to 1:00 PM"], ["10:00 PM", "to 1:00 AM, Jan 6"]]);
    // One that lasts a day or more ends on a date, and one the sender couldn't show has no time to say.
    const odd = one([ev("long", at(5, 15), at(7, 11)), ev("x", "2027-01-05", "2027-01-06", { t: "Something here couldn't be shown" })]);
    expect(odd.list.map((e) => times(e, odd))).toEqual([["Time not known", null], ["3:00 PM", "to 11:00 AM, Jan 7"]]);
    expect(dayHeading(odd, "today", new Date(2027, 0, 5, 16, 0))).toBe("Thing long until 11:00 AM, Jan 7");
    const cabin = one([ev("cabin", at(3, 15), at(5, 11))]);
    expect(dayHeading(cabin, "today", now)).toBe("Thing cabin until 11:00 AM");
  });

  test("two of his things that overlap say so on the later one, the drive to it counted; the family's own don't", () => {
    const day = one([
      ev("a", at(5, 9), at(5, 10), { t: "Vet" }), ev("b", at(5, 9, 30), at(5, 10, 30), { t: "Call" }), ev("c", at(5, 10, 45), at(5, 11), { t: "Pickup", c: "family" }), ev("there", at(5, 10, 20), at(5, 10, 45), { c: "drive", o: "c" }),
      ev("d", at(5, 10, 50), at(5, 12), { t: "Her lunch", c: "family" }), ev("e", at(5, 11), at(5, 12), { t: "Piano" }),
    ]);
    expect(day.list.map((e) => [e.title, clash(e, day)])).toEqual([["Vet", null], ["Call", "Starts before Vet ends"], ["Pickup", "Time to leave is before Call ends"], ["Her lunch", null], ["Piano", null]]);
  });

  test("of two things in its way, the one still on when it starts is named", () => {
    const day = one([ev("a", at(5, 9), at(5, 12), { t: "Workshop" }), ev("b", at(5, 10), at(5, 10, 50), { t: "Call" }), ev("c", at(5, 11), at(5, 12)), ev("there", at(5, 10, 40), at(5, 11), { c: "drive", o: "c" })]);
    expect(clash(day.list[2], day)).toBe("Starts before Workshop ends");
  });

  test("school isn't his to be at, its runs are: each has its own line, is next in its turn, and clashes for itself", () => {
    const events = [
      ev("school", at(5, 8), at(5, 15), { t: "School", c: "family" }), ev("drop", at(5, 7, 45), at(5, 8, 15), { t: "School drop-off", c: "school", o: "school" }), ev("pick", at(5, 14, 45), at(5, 15, 15), { t: "School pickup", c: "school", o: "school" }),
      ev("dentist", at(5, 11), at(5, 12), { t: "Dentist" }),
    ];
    const day = one(events);
    expect(day.list.map((e) => [e.title, e.his, clash(e, day)])).toEqual([["School drop-off", true, null], ["School", false, null], ["Dentist", true, null], ["School pickup", true, null]]);
    expect([[7, 50], [10, 5], [14, 20], [15, 30]].map(([h, m]) => dayHeading(day, "today", new Date(2027, 0, 5, h, m)))).toEqual(["Next here: School drop-off at 8:00 AM", "Next here: Dentist at 11:00 AM", "Next here: School pickup at 3:00 PM", "Nothing else on your own calendar or Family today"]);
  });

  test("a school run's time is the bell and its start is when to leave; with no school day to tell the bell, it is the run's own", () => {
    const run = (s: string, e: string, over: Partial<DayEvent> = {}) => {
      const d = daysOf([ev("school", at(5, 8), at(5, 15), { t: "School", c: "family" }), ev("run", s, e, { c: "school", o: "school", ...over })]);
      const day = dayOf(d, entries(d), "2027-01-05")!;
      const x = day.list.find((e) => e.k === "run")!;
      return [...times(x, day), leaveLine(x, now, day)];
    };
    expect(run(at(5, 14, 45), at(5, 15, 15))).toEqual(["3:00 PM", "to 3:15", "Leave by 2:45 PM"]);
    // Straight on from the school: the run ends at the bell.
    expect(run(at(5, 14, 45), at(5, 15))).toEqual(["3:00 PM", null, "Leave by 2:45 PM"]);
    expect(run(at(5, 14, 45), at(5, 15, 15), { o: undefined })).toEqual(["2:45 PM", "to 3:15", null]);
    expect(run(at(5, 10), at(5, 10, 30))).toEqual(["10:00 AM", "to 10:30", null]);
    const d = daysOf([ev("school", at(5, 8), at(5, 15), { t: "School", c: "family" }), ev("run", at(5, 7, 45), at(5, 8, 15), { c: "school", o: "school" })]);
    expect(entries(d).find((e) => e.k === "run")).toMatchObject({ from: Date.parse(at(5, 8)), to: Date.parse(at(5, 8, 15)), leave: Date.parse(at(5, 7, 45)) });
  });

  test("a drive to a school run that starts earlier keeps its time; a run that holds both bells is told by neither", () => {
    const run = (school: [string, string], over: DayEvent[] = []) => {
      const d = daysOf([ev("school", ...school, { t: "School", c: "family" }), ev("run", at(5, 7, 45), at(5, 8, 15), { c: "school", o: "school" }), ...over]);
      return entries(d).find((e) => e.k === "run")!;
    };
    const day: [string, string] = [at(5, 8), at(5, 15)];
    expect(run(day, [ev("early", at(5, 7, 20), at(5, 7, 45), { c: "drive", o: "run" })])).toMatchObject({ from: Date.parse(at(5, 8)), leave: Date.parse(at(5, 7, 20)) });
    expect(run(day)).toMatchObject({ from: Date.parse(at(5, 8)), leave: Date.parse(at(5, 7, 45)) });
    expect(run([at(5, 7, 50), at(5, 8, 10)])).toMatchObject({ from: Date.parse(at(5, 7, 45)), leave: null });
  });

  test("an end on another date than its start says so, in the line and in the title", () => {
    const d = daysOf([ev("late", at(5, 21), at(6, 1), { t: "Party" })]);
    const [five, six] = ["2027-01-05", "2027-01-06"].map((k) => dayOf(d, entries(d), k)!);
    expect([times(five.list[0], five), times(six.list[0], six)]).toEqual([["9:00 PM", "to 1:00 AM, Jan 6"], ["Until 1:00 AM", null]]);
    expect(dayHeading(five, "today", new Date(2027, 0, 5, 22, 0))).toBe("Party until 1:00 AM, Jan 6");
    expect(dayHeading(six, "today", new Date(2027, 0, 6, 0, 30))).toBe("Party until 1:00 AM");
  });

  test("what he leaves for tonight is on tonight's day, whatever day it starts on", () => {
    const d = daysOf([ev("f", at(6, 0, 30), at(6, 3), { t: "Flight" }), ev("there", at(5, 23, 15), at(6, 0, 30), { c: "drive", o: "f" })]);
    const [today, tomorrow] = ["2027-01-05", "2027-01-06"].map((x) => dayOf(d, entries(d), x, now)!);
    expect([dayHeading(today, "today", new Date(2027, 0, 5, 21, 5)), times(today.list[0], today), times(tomorrow.list[0], tomorrow)]).toEqual(["Next here: Flight at 12:30 AM, Jan 6", ["12:30 AM, Jan 6", "to 3:00"], ["12:30 AM", "to 3:00"]]);
    expect([today, tomorrow].map((x) => leaveLine(x.list[0], now, x))).toEqual(["Leave by 11:15 PM", "Leave by 11:15 PM, Jan 5"]);
    // Two days on, it is still the day he left.
    const stay = daysOf([ev("r", at(5, 15), at(7, 11)), ev("go", at(5, 14), at(5, 15), { c: "drive", o: "r" })]);
    const last = dayOf(stay, entries(stay), "2027-01-07")!;
    expect([times(last.list[0], last), leaveLine(last.list[0], null, last)]).toEqual([["Until 11:00 AM", null], "Planned to leave by 2:00 PM, Jan 5"]);
  });

  test("next is what he is due at: time to leave, then what is on, then what starts; never the family's own, never hidden by work", () => {
    const work = { read: { me: made, family: made, work: made }, work: [[at(5, 8), at(5, 17)]] as [string, string][] };
    const day = (over = {}) => one([ev("vet", at(5, 9), at(5, 10)), ev("hers", at(5, 10), at(5, 10, 30), { c: "family" }), ev("dentist", at(5, 11), at(5, 12)), ev("there", at(5, 9, 50), at(5, 11), { c: "drive", o: "dentist" })], over);
    const next = (h: number, m: number, d = day()) => nextOf(d, new Date(2027, 0, 5, h, m))?.k ?? null;
    expect([next(8, 30), next(9, 30), next(9, 55), next(10, 15), next(11, 30), next(12, 0)]).toEqual(["vet", "vet", "dentist", "dentist", "dentist", null]);
    expect([next(8, 30, day(work)), next(13, 0, day(work))]).toEqual(["vet", `work:${at(5, 8)}`]);
  });

  test("when to leave stays true: the time, then that it was, then nothing once it has begun", () => {
    const day = one([ev("a", at(5, 10, 30), at(5, 11)), ev("there", at(5, 10, 5), at(5, 10, 30), { c: "drive", o: "a" })]);
    const say = (h: number, m: number) => leaveLine(day.list[0], new Date(2027, 0, 5, h, m));
    expect([say(10, 4), say(10, 5), say(10, 29), say(10, 30), leaveLine(day.list[0], null)]).toEqual(["Leave by 10:05 AM", "Time to leave was 10:05 AM", "Time to leave was 10:05 AM", null, "Planned to leave by 10:05 AM"]);
  });
});

// Why Today has no calendar, as its line under the date says it.
const why = () => text("finding-sub").replace(/^[^.]*\.\s*/, "") || null;

describe("Home's row", () => {
  const events = [
    ev("dentist", at(5, 10, 30), at(5, 11), { t: "Dentist" }), ev("there", at(5, 10, 5), at(5, 10, 30), { c: "drive", o: "dentist" }), ev("call", at(5, 10, 45), at(5, 11, 30), { t: "Call" }),
    ev("hers", at(5, 14), at(5, 15), { t: "Her lunch", c: "family" }), ev("choir", at(5, 19), at(5, 20), { t: "Choir" }), ev("flight", at(6, 6), at(6, 8), { t: "Flight" }), ev("ride", at(6, 4), at(6, 6), { c: "drive", o: "flight" }),
  ];
  const say = (h: number, m = 0, d = daysOf(events)) => {
    const n = at(5, h, m);
    return homeRow({ state: "open", reason: null, offline: false, days: { ...d, made: n, read: { me: n, family: n, work: d.read.work && n } } }, new Date(2027, 0, 5, h, m));
  };
  test("the page's own title, when to leave, what else is there, and its age", () => {
    expect(say(9)).toEqual({ title: "Next here: Dentist at 10:30 AM", strong: "Leave by 10:05 AM", line: "Also Call at 10:45 AM. Starts before Dentist ends. 2 more listed. Work times aren't here yet. As of 9:00\u00a0AM." });
    expect(say(10, 10)!.strong).toBe("Time to leave was 10:05 AM");
    expect(say(10, 40)).toEqual({ title: "Dentist until 11:00 AM", strong: null, line: "Also Call at 10:45 AM. Starts before Dentist ends. 2 more listed. Work times aren't here yet. As of 10:40\u00a0AM." });
    expect(say(12)).toEqual({ title: "Next here: Choir at 7:00 PM", strong: null, line: "1 more listed. Work times aren't here yet. As of 12:00\u00a0PM." });
  });
  test("with nothing left it says of which calendars, and tomorrow's first with its drive beside it", () => {
    expect(say(21)).toEqual({ title: "Nothing else on your own calendar or Family today", strong: null, line: "Tomorrow, next here: Flight at 6:00 AM. Leave by 4:00 AM. Work times aren't here yet. As of 9:00\u00a0PM." });
    expect(say(9, 0, daysOf([]))).toEqual({ title: "Nothing on your own calendar or Family today", strong: null, line: "Work times aren't here yet. As of 9:00\u00a0AM." });
    expect(say(9, 0, daysOf([ev("trip", "2027-01-04", "2027-01-08", { t: "Lake trip" })]))!.title).toBe("Nothing with a time today, but some may be missing");
    expect(say(9, 0, daysOf([], { read: { me: made, family: made, work: made }, work: [[at(5, 9, 30), at(5, 17)]] }))!.title).toBe("Work at 9:30 AM");
  });
  test("with a calendar unread the row claims no more than the page: work missing, work stale, Family not read whole", () => {
    const row = (events: DayEvent[], read: Partial<DaysAhead["read"]>) => homeRow({ state: "open", reason: null, offline: false, days: daysOf(events, { read: { me: made, family: made, work: made, ...read } }) }, now)!;
    const old = at(5, 1);
    expect([row([], {}), row([], { work: null }), row([], { work: old }), row([], { family: null }), row([], { me: null, family: old, work: null })].map((r) => [r.title, r.line])).toEqual([
      ["Nothing on your calendar today", "As of 8:59\u00a0AM."],
      ["Nothing on your own calendar or Family today", "Work times aren't here yet. As of 8:59\u00a0AM."],
      ["Nothing on your own calendar or Family today", "Some work times may be missing. As of 8:59\u00a0AM."],
      ["Nothing on your own calendar or your work calendar today", "Some of Family may be missing. As of 8:59\u00a0AM."],
      ["Some of today may be missing", "Some of your own calendar may be missing. Some of Family may be missing. Work times aren't here yet. As of 8:59\u00a0AM."],
    ]);
    // With something named its title says next only of what is here; his own and Family are still said when they may be short.
    expect(row([ev("a", at(5, 10), at(5, 11))], {}).title).toBe("Thing a at 10:00 AM");
    for (const read of [{ work: null }, { work: old }, { family: null }]) {
      const r = row([ev("a", at(5, 10), at(5, 11)), ev("b", at(5, 12), at(5, 13))], read);
      expect([r.title, /next|only|then|nothing|free/i.test(r.line), r.line.includes("Family may be missing")]).toEqual(["Next here: Thing a at 10:00 AM", false, "family" in read]);
    }
  });
  test("a Family event he goes to is his; one marked free is only listed, on the page and on Home, unless he drives to it", () => {
    const all = { read: { me: made, family: made, work: made } };
    const go = ev("game", at(5, 18), at(5, 20), { t: "Game", c: "family", h: true });
    const note = ev("note", at(5, 17), at(5, 19), { t: "Put bins out", f: true });
    const say = (events: DayEvent[], over: Partial<DaysAhead> = all) => {
      const d = daysOf(events, over);
      const day = dayOf(d, entries(d), "2027-01-05", now)!;
      const row = homeRow({ state: "open", reason: null, offline: false, days: d }, now)!;
      return [dayHeading(day, "today", now), row.title, row.line.replace(" As of 8:59\u00a0AM.", "").replace("As of 8:59\u00a0AM.", "")];
    };
    // Going to it: the heading, next, and it can clash. It keeps its Family tag.
    expect(say([go, ev("choir", at(5, 19), at(5, 21), { t: "Choir" })])).toEqual(["Game at 6:00 PM", "Game at 6:00 PM", "Also Choir at 7:00 PM. Starts before Game ends."]);
    expect(entries(daysOf([go]))[0]).toMatchObject({ his: true, family: true });
    expect(say([{ ...go, h: undefined }])[0]).toBe("Only Family events left today");
    // Marked free: listed, never the title, next, "Also", "Tomorrow" or a clash.
    expect(say([note, go])).toEqual(["Game at 6:00 PM", "Game at 6:00 PM", "1 more listed."]);
    expect(say([note])).toEqual(["Nothing to be at on your calendar today", "Nothing to be at on your calendar today", ""]);
    expect(say([note], {})[0]).toBe("Nothing to be at on your own calendar or Family today");
    expect(say([{ ...note, s: at(6, 8), e: at(6, 9) }, ev("pt", at(6, 10), at(6, 11), { t: "PT" })])[2]).toBe("Tomorrow: PT at 10:00 AM.");
    // All day: no title of its own, and Family's are still the only ones; one with a time is left too, so then they aren't.
    const day = ev("cards", "2027-01-05", "2027-01-06", { t: "Post the cards", f: true });
    expect([say([day])[0], say([day, { ...go, h: undefined }])[0], say([note, { ...go, h: undefined }])[0]]).toEqual(["Nothing to be at on your calendar today", "Only Family events left today", "Family events left today"]);
    expect(say([day, ev("trip", "2027-01-05", "2027-01-06", { t: "Lake trip" })])[0]).toBe("Nothing with a time today");
    // One marked free is still to come, so there is something with a time, and nothing he has to be at.
    expect(say([note, ev("trip", "2027-01-05", "2027-01-06", { t: "Lake trip" })])[0]).toBe("Nothing to be at today");
    // He has to leave for it, so it is his after all.
    expect(say([note, ev("d", at(5, 16, 30), at(5, 17), { c: "drive", o: "note" })])[0]).toBe("Put bins out at 5:00 PM");
  });
  test("with something next, work that is missing or old is still said, and all read says nothing of it", () => {
    const line = (work: string | null) => homeRow({ state: "open", reason: null, offline: false, days: daysOf([ev("a", at(5, 10), at(5, 11))], { read: { me: made, family: made, work } }) }, now)!.line;
    expect([null, at(5, 1), made].map(line)).toEqual(["Work times aren't here yet. As of 8:59\u00a0AM.", "Some work times may be missing. As of 8:59\u00a0AM.", "As of 8:59\u00a0AM."]);
  });
  test("tomorrow's first is said plainly only when every calendar was read whole and lately", () => {
    const line = (read: Partial<DaysAhead["read"]>) => homeRow({ state: "open", reason: null, offline: false, days: daysOf([ev("pt", at(6, 8), at(6, 9), { t: "PT" })], { read: { me: made, family: made, work: made, ...read } }) }, now)!.line;
    const old = at(5, 1);
    expect(line({})).toBe("Tomorrow: PT at 8:00 AM. As of 8:59\u00a0AM.");
    for (const read of [{ family: null }, { family: old }, { work: null }, { work: old }, { me: old }]) expect(line(read)).toMatch(/^Tomorrow, next here: PT at 8:00 AM\. Some|^Tomorrow, next here: PT at 8:00 AM\. Work/);
  });
  test("one date rule, tomorrow's first included: ahead of home, behind it and at home", () => {
    const row = (t: Date, tz: string, s: Date) => {
      const m = momentOf(t.getTime() - 60_000);
      return homeRow({ state: "open", reason: null, offline: false, days: daysOf([ev("x", momentOf(s.getTime()), momentOf(s.getTime() + 1_800_000), { t: "Dinner" })], { tz, made: m, read: { me: m, family: m, work: m } }) }, t)!.line;
    };
    // This device (UTC) is ahead of New York: 3 AM on the 6th here is the 5th at home, and home's tomorrow is today here.
    const late6 = new Date(2027, 0, 6, 3, 0);
    expect(row(late6, "America/New_York", new Date(2027, 0, 6, 10, 0))).toBe("Wednesday, January 6, home time: Dinner at 10:00 AM. As of 2:59\u00a0AM.");
    expect(row(late6, "America/New_York", new Date(2027, 0, 7, 1, 0))).toBe("Wednesday, January 6, home time: Dinner at 1:00 AM, Jan 7. As of 2:59\u00a0AM.");
    // The same date in both places, six hours of it still to come at home: tomorrow's carries its own here too.
    expect(row(new Date(2027, 0, 5, 10, 0), "America/New_York", new Date(2027, 0, 6, 19, 0))).toBe("Wednesday, January 6, home time: Dinner at 7:00 PM, Jan 6. As of 9:59\u00a0AM.");
    // Behind Tokyo: 5 PM on the 5th here is the 6th at home, and home's tomorrow, the 7th, starts here on the 6th.
    const five = new Date(2027, 0, 5, 17, 0);
    expect(row(five, "Asia/Tokyo", new Date(2027, 0, 6, 20, 0))).toBe("Thursday, January 7, home time: Dinner at 8:00 PM, Jan 6. As of 4:59\u00a0PM.");
    expect(row(five, "Asia/Tokyo", new Date(2027, 0, 7, 10, 0))).toBe("Thursday, January 7, home time: Dinner at 10:00 AM, Jan 7. As of 4:59\u00a0PM.");
    // At home "Tomorrow" is the date, so its time needs none.
    expect(row(new Date(2027, 0, 5, 9, 0), "UTC", new Date(2027, 0, 6, 19, 0))).toBe("Tomorrow: Dinner at 7:00 PM. As of 8:59\u00a0AM.");
  });
  test("Home says a device is added only when home's list has it, and to add it only when the page has the card for that", () => {
    const line = (state: Calendar["state"], over: Partial<Answering>) => {
      cleanup();
      setBoard(now);
      render(<AnsweringContext.Provider value={{ ...ANSWERING_OFF, ...over }}><CalendarContext.Provider value={{ ...CALENDAR_OFF, state }}>{page(<Home />)}</CalendarContext.Provider></AnsweringContext.Provider>);
      return why();
    };
    expect([line("add", { phase: "none" }), line("add", { phase: "busy" })]).toEqual(Array(2).fill("Add this device to see it here."));
    expect(line("add", { phase: "ready" })).toBe("This device is added.");
    expect(line("add", { phase: "waiting", enrollment: "home" })).toBe("Finish adding this device to see it here.");
    expect([line("add", { phase: "waiting" }), line("add", { phase: "loading" })]).toEqual(Array(2).fill("Your calendar shows on devices you've added."));
    expect(line("add", { phase: "off" })).toBe("This browser can't open it. It shows on devices you've added.");
    const off = "This device was removed, so your calendar isn't kept on it.";
    expect([line("removed", { phase: "none", note: "removed" }), line("removed", { phase: "ready" }), line("removed", { phase: "loading" })]).toEqual([`${off} Add it again to see it here.`, off, off]);
  });
  test("away from home it says no today or tomorrow", () => {
    const t = new Date("2027-01-06T03:00:00Z");
    const m = momentOf(t.getTime() - 60_000);
    const d = daysOf([ev("dinner", "2027-01-06T10:00:00Z", "2027-01-06T11:00:00Z", { t: "Dinner" })], { tz: "America/New_York", made: m, read: { me: m, family: m, work: m } });
    expect(homeRow({ state: "open", reason: null, offline: false, days: d }, t)).toEqual({ title: "Nothing on your calendar on Tuesday, January 5, home time", strong: null, line: "Wednesday, January 6, home time: Dinner at 10:00 AM. As of 2:59\u00a0AM." });
  });
  test("away from home a time that isn't on this device's today carries its date, and one that is doesn't", () => {
    // 5 PM here on the 5th is already the 6th at home.
    const t = new Date(2027, 0, 5, 17, 0);
    const m = momentOf(t.getTime() - 60_000);
    const d = daysOf([ev("din", at(5, 19), at(5, 21), { t: "Dinner" }), ev("pt", at(6, 8), at(6, 9), { t: "PT" }), ev("go", at(6, 7, 30), at(6, 8), { c: "drive", o: "pt" })], { tz: "Asia/Tokyo", made: m, read: { me: m, family: m, work: m } });
    expect(homeRow({ state: "open", reason: null, offline: false, days: d }, t)).toEqual({ title: "Dinner at 7:00 PM", strong: null, line: "Also PT at 8:00 AM, Jan 6. Leave by 7:30 AM, Jan 6. As of 4:59\u00a0PM." });
  });
  test("past an hour old, or with today not in it, it names nothing and says so", () => {
    const row = (now: Date, over = {}) => homeRow({ state: "open", reason: null, offline: false, days: daysOf(events, over) }, now);
    expect(row(new Date(2027, 0, 5, 10, 0))).toEqual({ title: "Your calendar", strong: null, line: "As of 8:59\u00a0AM. Changes since may be missing." });
    expect(row(new Date(2027, 0, 6, 10, 0), { to: "2027-01-06" })!.line).toBe("As of yesterday at 8:59\u00a0AM. It may be wrong about today.");
    expect(row(new Date(2027, 0, 9, 10, 0), { to: "2027-01-06" })!.title).toBe("Your calendar");
  });
  test("with none here Home says why", () => {
    show(daysOf(events), {}, now, <Home />);
    expect(text("finding-sub")).toMatch(/It starts at 10:30/);
    for (const [state, reason, says] of [
      ["off", null, null], ["opening", null, null],
      ["none", "signin", "Your sign-in ran out."],
      ["none", "fault", "Something went wrong getting your calendar. It's tried again every few minutes."],
      ["none", "slow", "The site is taking too long to answer. It's tried again every few minutes."],
      ["nokey", null, "This device couldn't make the key that opens your calendar. It tries again each time the site opens."],
      ["stopped", null, "The site isn't giving this device your calendar right now. If you just added it, that's usual for a few minutes. It's checked again by itself."],
    ] as const) {
      cleanup();
      show(null, { state, reason }, now, <Home />);
      expect(why()).toBe(says);
    }
  });
});

describe("the page", () => {
  test("today: what is over is folded, the next is raised, Family is the only pill, and no work times is said once", () => {
    show(makeDays(now));
    expect(text("heading")).toBe("Next here: Dentist at 10:30 AM");
    expect(text("sub")).toBe("Tuesday, January 5 · as of 8:56\u00a0AM");
    expect(screen.getAllByTestId("missing").map((n) => n.textContent)).toEqual(["Work times aren't here yet."]);
    expect(text("done")).toBe("2 earlier");
    expect(screen.queryByText("Feed the hens")).toBeNull();
    tap("done");
    expect(screen.getByText("Feed the hens")).toBeTruthy();
    expect(screen.getAllByText("Leave by 10:05 AM")).toHaveLength(1);
    expect(screen.queryByText("Drive")).toBeNull();
    const words = document.body.textContent!;
    expect(words).not.toMatch(/\bfree\b|\bYou\b|Talk to Cain|Move it/i);
    expect([text("sec-today"), text("sec-tomorrow")]).toEqual(["Today", "Tomorrow"]);
  });

  test("where a device isn't added the page always says something: the card, or a line whenever the card isn't shown", () => {
    const at = (state: Calendar["state"], over: Partial<Answering>) => {
      cleanup();
      setBoard(now);
      render(<AnsweringContext.Provider value={{ ...ANSWERING_OFF, ...over }}><CalendarContext.Provider value={{ ...CALENDAR_OFF, state }}>{page(<Days />)}</CalendarContext.Provider></AnsweringContext.Provider>);
      return [!!screen.queryByTestId("calendar-setup"), screen.queryByTestId("why")?.textContent ?? null];
    };
    expect(at("add", { phase: "none" })).toEqual([true, null]);
    expect(at("add", { phase: "busy" })).toEqual([true, null]);
    expect(at("add", { phase: "waiting", enrollment: "home" })).toEqual([true, null]);
    expect(at("add", { phase: "ready" })).toEqual([false, "This device is added."]);
    for (const over of [{ phase: "waiting" }, { phase: "loading" }] as const) expect(at("add", over)).toEqual([false, "Your calendar shows on devices you've added."]);
    expect(at("add", { phase: "off" })).toEqual([false, "This browser can't open it. It shows on devices you've added."]);
    expect(at("removed", { phase: "none", note: "removed" })).toEqual([true, "This device was removed, so your calendar isn't kept on it."]);
  });

  test("a screen reader hears each line once and whole", () => {
    show(makeDays(now));
    const said = screen.getAllByTestId(/^event-/).map((n) => n.getAttribute("aria-label"));
    expect(said).toContain("Next here. 10:30 AM to 11:15, Dentist. Leave by 10:05 AM. Mill House Dental, 12 Mill Lane, Appleford");
    expect(said).toContain("3:15 PM to 3:45, Pickup. Family. Maple School");
    // Everything else in a line is hidden from it.
    for (const row of screen.getAllByTestId(/^event-/)) for (const el of row.querySelectorAll("*")) if ([...el.childNodes].some((n) => n.nodeType === 3)) expect(el.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  test("the week: each day one control, a full one cut with its count, an empty one said; a day opens and comes back", () => {
    show(makeDays(now));
    expect(screen.getAllByRole("tab").map((t) => [t.textContent, t.getAttribute("aria-selected")])).toEqual([["Today", "true"], ["Week", "false"], ["5 weeks", "false"]]);
    tap("view-week");
    expect(screen.getByTestId("view-week").getAttribute("aria-selected")).toBe("true");
    expect([text("heading"), text("sub")]).toEqual(["Busy Friday", "January 5 to 11 · as of 8:56\u00a0AM"]);
    expect(screen.getAllByTestId(/^day-\d+$/)).toHaveLength(7);
    expect(text("day-8")).toContain("7 more");
    // Work isn't in this copy, so an empty day says only what is here.
    expect(label("day-9")).toBe("Saturday, January 9. Nothing here");
    expect(label("day-6")).toContain("Wednesday, January 6. Two things. ");
    tap("day-8");
    expect(text("heading")).toBe("Friday, January 8");
    expect(document.activeElement).toBe(screen.getByTestId("all-week"));
    expect(screen.getAllByTestId(/^event-/)).toHaveLength(10);
    tap("all-week");
    expect(document.activeElement).toBe(screen.getByTestId("day-8"));
  });

  test("a day in the week says its work in one line and that things overlap; an old copy's week is titled by its age and claims nothing", () => {
    const read = { me: made, family: made, work: made };
    const d = daysOf([ev("a", at(6, 9), at(6, 10)), ev("b", at(6, 9, 30), at(6, 11))], { read, work: [[at(6, 13), at(6, 14)], [at(6, 15), at(6, 17)], [at(7, 9), at(7, 12)]] });
    show(d);
    tap("view-week");
    expect(text("heading")).toBe("Two things this week");
    expect(text("day-6")).toMatch(/Some overlap.*Work, two times from\u00a01:00\u00a0PM\u00a0to\u00a05:00\u00a0PM$/);
    expect(text("day-7")).toBe("Thu7Work from\u00a09:00\u00a0AM\u00a0to\u00a012:00\u00a0PM");
    expect(label("day-8")).toBe("Friday, January 8. Nothing");
    // The day opened counts as the week did: its events, not its work.
    tap("day-6");
    expect([text("heading"), text("sub")]).toEqual(["Wednesday, January 6", "Two things · as of 8:59\u00a0AM"]);
    cleanup();
    show(d, {}, new Date(now.getTime() + 2 * 3_600_000));
    tap("view-week");
    expect(text("heading")).toBe("Your calendar, as of 8:59\u00a0AM");
    expect(label("day-8")).toBe("Friday, January 8. Nothing in this copy");
  });

  test("a day his work calendar is blocked is never Work or a thing he has on: on the day, the week, the five weeks and Home", () => {
    const [read, says] = [{ me: made, family: made, work: made }, "Work calendar blocked"];
    const none = "Nothing on your own calendar or Family";
    const only = daysOf([], { read, work: [[at(5, 0), at(7, 0)]] });
    show(only);
    expect(text("heading")).toBe(`${none} today`);
    // Nothing on, and that line under it, on both days.
    expect(text("days")).toContain(`Today${none} today.${says}Tomorrow${none} tomorrow.${says}`);
    expect([screen.queryAllByTestId(/^event-/), /Work all day|All day/.test(text("days")!)]).toEqual([[], false]);
    tap("view-week");
    expect([text("heading"), text("day-6"), label("day-6")]).toEqual([`${none} this week`, `Wed6Nothing${says}`, `Wednesday, January 6. Nothing. ${says}`]);
    tap("day-6");
    expect(text("days")).toContain(`${none} on Wednesday, January 6.${says}`);
    tap("view-five");
    expect([text("heading"), label("cell-2027-01-06")]).toEqual([`${none} in five weeks`, `Wednesday, January 6. Nothing. ${says}`]);
    cleanup();
    // Beside other things it isn't counted, and work with a time is still work.
    const two = [ev("a", "2027-01-05", "2027-01-06"), ev("b", "2027-01-05", "2027-01-06", { c: "family" })];
    show(daysOf(two, { read, work: [[at(5, 0), at(6, 0)], [at(6, 9), at(6, 17)]] }));
    expect([text("heading"), lines().length, screen.getAllByText(says).length]).toEqual(["Nothing with a time today", 3, 1]);
    tap("view-week");
    expect([label("day-5"), label("day-6")]).toEqual([expect.stringMatching(/^Today\. Tuesday, January 5\. Two things\. .*\. Work calendar blocked$/), "Wednesday, January 6. Work from 9:00 AM to 5:00 PM"]);
    cleanup();
    // Not all was read, and an old copy: no more is claimed than on another day.
    show(daysOf([], { read: { ...read, family: null }, work: only.work }));
    expect(text("heading")).toBe("Nothing on your own calendar today");
    cleanup();
    show(only, {}, new Date(now.getTime() + 2 * 3_600_000));
    expect(screen.getAllByText(says)).toHaveLength(2);
    // Home says it of today, whatever it names.
    const row = (events: DayEvent[]) => homeRow({ state: "open", reason: null, offline: false, days: { ...only, events } }, now)!;
    expect([row([]).title, row([]).line]).toEqual([`${none} today`, `${says} today. As of 8:59\u00a0AM.`]);
    expect([row([ev("a", at(5, 10), at(5, 11))]).title, row([ev("a", at(5, 10), at(5, 11))]).line]).toEqual(["Thing a at 10:00 AM", `${says} today. As of 8:59\u00a0AM.`]);
  });

  test("a day with only work still says what may be missing, on the week and in the five weeks", () => {
    const say = (read: Partial<DaysAhead["read"]>, clock = now) => {
      cleanup();
      show(daysOf([], { read: { me: made, family: made, work: made, ...read }, work: [[at(6, 13), at(6, 14)]] }), {}, clock);
      tap("view-week");
      const week = [text("day-6")!.replaceAll("\u00a0", " "), label("day-6")];
      tap("view-five");
      return [...week, label("cell-2027-01-06")];
    };
    const [day, work] = ["Wednesday, January 6. ", "Work from 1:00 PM to 2:00 PM"];
    const told = (line: string) => [`Wed6${line}${work}`, `${day}${line}. ${work}`, `${day}${line}. ${work}`];
    expect(say({ family: null })).toEqual(told("Events may be missing"));
    expect(say({ me: null })).toEqual(told("Events may be missing"));
    expect(say({ work: at(5, 1) })).toEqual(told("Work times may be missing"));
    expect(say({})).toEqual([`Wed6${work}`, `${day}${work}`, `${day}${work}`]);
    // An old copy, all read when it was made, claims nothing more.
    expect(say({}, new Date(now.getTime() + 2 * 3_600_000))).toEqual([`Wed6${work}`, `${day}${work}`, `${day}${work}`]);
  });

  test("a week with nothing in it is one line, by what was read", () => {
    const one = (d: DaysAhead, at = now) => {
      show(d, {}, at);
      tap("view-week");
      const said = [text("heading"), text("week-empty")];
      expect(screen.queryAllByTestId(/^day-\d+$/)).toHaveLength(0);
      cleanup();
      return said;
    };
    expect(one(daysOf([], { read: { me: made, family: made, work: made } }))).toEqual(["Nothing on your calendar this week", "Nothing on any of these days."]);
    expect(one(daysOf([]))).toEqual(["Nothing on your own calendar or Family this week", "Nothing here on any of these days."]);
    expect(one(daysOf([], { read: { me: null, family: null, work: null } }))[1]).toBe("Events may be missing on any of these days.");
    expect(one(daysOf([]), new Date(now.getTime() + 2 * 3_600_000))[1]).toBe("Nothing in this copy on any of these days.");
    // Work alone is something: its day shows it.
    show(daysOf([], { read: { me: made, family: made, work: made }, work: [[at(6, 9), at(6, 10)]] }));
    tap("view-week");
    expect(screen.getAllByTestId(/^day-\d+$/)).toHaveLength(7);
  });

  test("five weeks: each day one control that says its count, a trip a band over its days; a day opens and comes back", () => {
    const d = daysOf([ev("a", at(6, 9), at(6, 10)), ...[8, 9, 10, 11, 12].map((h) => ev(`f${h}`, at(7, h), at(7, h, 30))), ev("trip", "2027-01-09", "2027-01-12", { t: "Lake trip", c: "family" }), ev("g", at(10, 9), at(10, 10))], {
      to: "2027-02-08", read: { me: made, family: made, work: made }, work: [[at(6, 13), at(6, 14)]],
    });
    show(d);
    tap("view-five");
    expect([text("heading"), text("sub")]).toEqual(["Eight things in five weeks", "January 5 to February 6 · as of 8:59\u00a0AM"]);
    // The two days gone by are only dates.
    expect(screen.getAllByTestId(/^cell-/)).toHaveLength(33);
    expect(screen.queryByTestId("cell-2027-01-04")).toBeNull();
    const dots = (day: string) => within(screen.getByTestId(`cell-${day}`)).queryAllByTestId("dot").length;
    // The band is not a dot too, and more than four events are a few dots and a number.
    expect(["2027-01-06", "2027-01-07", "2027-01-09", "2027-01-10"].map(dots)).toEqual([1, 3, 0, 1]);
    expect(text("cell-2027-01-07")).toContain("+2");
    // Its name is said once, in the piece with the most room, and the other piece is a plain band.
    expect(screen.getAllByTestId("band").map((b) => b.textContent)).toEqual(["", "Lake trip"]);
    expect(label("cell-2027-01-09")).toBe("Saturday, January 9. One thing. Lake trip, Day 1 of 3");
    expect(["2027-01-05", "2027-01-06", "2027-01-10"].map((c) => label(`cell-${c}`))).toEqual([
      "Today. Tuesday, January 5. Nothing",
      "Wednesday, January 6. One thing. Work from 1:00 PM to 2:00 PM",
      "Sunday, January 10. Two things. Lake trip, Day 2 of 3",
    ]);
    expect(text("five")).toContain("Each dot is an event. Work times aren't counted.");
    tap("cell-2027-01-07");
    expect(text("heading")).toBe("Thursday, January 7");
    tap("all-week");
    expect(document.activeElement).toBe(screen.getByTestId("cell-2027-01-07"));
  });

  test("three trips on one day: two are bands, the third a dot, and every one is named to a screen reader", () => {
    const trip = (k: string, s: string, e: string) => ev(k, s, e, { t: `Trip ${k}` });
    show(daysOf([trip("a", "2027-01-02", "2027-01-08"), trip("b", "2027-01-05", "2027-01-09"), trip("c", "2027-01-06", "2027-01-08"), ev("d", "2027-01-06", "2027-01-07")], { read: { me: made, family: made, work: made } }));
    tap("view-five");
    expect(screen.getAllByTestId("band")).toHaveLength(2);
    expect(within(screen.getByTestId("cell-2027-01-06")).getAllByTestId("dot")).toHaveLength(2);
    // The first began before the copy and the grid.
    expect(label("cell-2027-01-06")).toBe("Wednesday, January 6. Four things. Trip a, Day 5 of 6. Trip b, Day 2 of 4. Trip c, Day 1 of 2");
    expect(label("cell-2027-01-08")).toBe("Friday, January 8. One thing. Trip b, Day 4 of 4");
  });

  test("a trip's band covers its own days over a year's end and the clocks changing", () => {
    const bands = (today: string, s: string, e: string) => {
      const d: DaysAhead = { ...daysOf([], { tz: "America/New_York" }), events: [ev("t", s, e)], from: today, to: plusDays(today, 40) };
      return fiveWeeks(d, entries(d), today, null).flatMap((row) => bandsOf(row).map((b) => [row[b.from].date, row[b.to].date]));
    };
    expect(bands("2026-12-29", "2026-12-24", "2027-01-05")).toEqual([["2026-12-29", "2027-01-02"], ["2027-01-03", "2027-01-04"]]);
    expect(bands("2027-03-01", "2027-03-13", "2027-03-16")).toEqual([["2027-03-13", "2027-03-13"], ["2027-03-14", "2027-03-15"]]);
    expect(bands("2027-11-01", "2027-11-06", "2027-11-09")).toEqual([["2027-11-06", "2027-11-06"], ["2027-11-07", "2027-11-08"]]);
  });

  test("the five weeks say what isn't there: a day gone by, a day past the copy, a calendar not read", () => {
    show(daysOf([ev("a", at(6, 9), at(6, 10))], { to: "2027-01-07", read: { me: made, family: made, work: made } }));
    tap("view-five");
    expect(text("heading")).toBe("One thing through January 7");
    const bare = screen.getAllByTestId("bare").map((n) => n.textContent);
    expect(bare).toHaveLength(32);
    expect(bare.slice(0, 3)).toEqual(["Sunday, January 3. Gone by", "Monday, January 4. Gone by", "Friday, January 8. Not in this copy"]);
    const key = (read: DaysAhead["read"]) => {
      cleanup();
      show(daysOf([ev("a", at(6, 9), at(6, 10))], { read }));
      tap("view-five");
      return text("five")!.slice(text("five")!.indexOf("Each dot"));
    };
    expect(key({ me: made, family: made, work: made })).toBe("Each dot is an event. Work times aren't counted.");
    expect(key({ me: made, family: null, work: made })).toBe("Each dot is an event. Work times aren't counted. Not every calendar was read lately, so events may be missing.");
    // Work is no dot, so an unread one leaves none out.
    expect(key({ me: made, family: made, work: null })).toBe("Each dot is an event.");
  });

  test("away from home each day of the week and the five weeks says it is home's", () => {
    show(daysOf([ev("a", at(6, 9), at(6, 10))], { tz: "Asia/Tokyo" }));
    tap("view-week");
    expect(label("day-6")).toMatch(/^Wednesday, January 6, home time\. One thing\. /);
    tap("view-five");
    expect(label("cell-2027-01-06")).toBe("Wednesday, January 6, home time. One thing");
    expect(screen.getAllByTestId("bare")[0].textContent).toBe("Sunday, January 3, home time. Gone by");
    // An old copy at home says nothing of home time, on the week either.
    cleanup();
    show(daysOf([ev("a", at(6, 9), at(6, 10))]), {}, new Date(now.getTime() + 26 * 3_600_000));
    tap("view-week");
    expect(label("day-6")).toMatch(/^Today\. Wednesday, January 6\. One thing\. /);
    tap("view-five");
    expect(screen.getAllByTestId("bare").slice(1, 3).map((n) => n.textContent)).toEqual(["Monday, January 4. Gone by", "Tuesday, January 5. Gone by"]);
    expect(label("cell-2027-01-06")).toBe("Today. Wednesday, January 6. One thing");
  });

  test("the sample's clock runs only for the sample: what reads his calendar isn't drawn again each minute", () => {
    const Reads = () => <>{useCalendar().state}</>;
    mockNow.mockClear();
    render(<Reads />);
    expect(mockNow).not.toHaveBeenCalled();
  });

  test("a trip's name goes where all of it fits first, else under the widest piece", () => {
    expect([nameAt([42, 92], 60), nameAt([92, 340], 60), nameAt([42], 60), nameAt([42, 42], 60), nameAt([92, 142, 142], 200), nameAt([42, 92], undefined)]).toEqual([
      { at: 1, under: false }, { at: 0, under: false }, { at: 0, under: true }, { at: 0, under: true }, { at: 1, under: true }, { at: 1, under: false },
    ]);
  });

  test("five weeks start on this week's Sunday, over a month's end, a year's end and the clocks changing", () => {
    const span = (today: string) => {
      const d: DaysAhead = { ...daysOf([]), from: today, to: plusDays(today, 40) };
      const rows = fiveWeeks(d, [], today, now);
      const all = rows.flat();
      return [rows.map((r) => r.length).join(""), all[0].date, all[34].date, new Set(all.map((c) => c.date)).size, all.findIndex((c) => c.day)];
    };
    expect(span("2027-01-05")).toEqual(["77777", "2027-01-03", "2027-02-06", 35, 2]);
    expect(span("2026-12-27")).toEqual(["77777", "2026-12-27", "2027-01-30", 35, 0]);
    expect(span("2027-02-28")).toEqual(["77777", "2027-02-28", "2027-04-03", 35, 0]);
    expect(span("2027-10-30")).toEqual(["77777", "2027-10-24", "2027-11-27", 35, 6]);
  });

  test("five weeks speak only for what was read: here, an old copy, away from home, and nothing at all", () => {
    const five = (d: DaysAhead, clock = now) => {
      cleanup();
      show(d, {}, clock);
      tap("view-five");
      return text("heading");
    };
    const all = { me: made, family: made, work: made };
    expect(five(daysOf([ev("a", at(6, 9), at(6, 10))]))).toBe("One thing here in five weeks");
    expect(label("cell-2027-01-08")).toBe("Friday, January 8. Nothing here");
    expect(text("five")).toContain("Each dot is an event.");
    expect(text("five")).not.toContain("Work times");
    expect(five(daysOf([ev("a", at(6, 9), at(6, 10))], { read: all }), new Date(now.getTime() + 2 * 3_600_000))).toBe("Your calendar, as of 8:59\u00a0AM");
    expect(label("cell-2027-01-08")).toBe("Friday, January 8. Nothing in this copy");
    expect(five(daysOf([], { read: all }))).toBe("Nothing on your calendar in five weeks");
    expect(text("five-empty")).toBe("Nothing on any of these days.");
    expect(five(daysOf([], { read: all, work: [[at(6, 13), at(6, 14)]] }))).toBe("Only work in five weeks");
    expect(five(daysOf([], { read: { me: null, family: null, work: null } }))).toBe("Some of the five weeks may be missing");
    // A copy that ends early: the days past it are only dates, never drawn as empty.
    five(daysOf([ev("a", at(6, 9), at(6, 10))], { to: "2027-01-07" }));
    expect(screen.getAllByTestId(/^cell-/).map((c) => c.getAttribute("data-testid"))).toEqual(["cell-2027-01-05", "cell-2027-01-06", "cell-2027-01-07"]);
  });

  test("a desktop puts the five weeks beside today and the week's days side by side", () => {
    mockWidth = 1400;
    show(makeDays(now));
    expect(getComputedStyle(screen.getByTestId("column")).maxWidth).toBe("1120px");
    expect(screen.getByText("Tomorrow")).toBeTruthy();
    // A day opened from beside today goes back to today.
    tap("cell-2027-01-08");
    expect(text("heading")).toBe("Friday, January 8");
    expect(label("all-week")).toBe("Today");
    tap("all-week");
    expect(document.activeElement).toBe(screen.getByTestId("cell-2027-01-08"));
    tap("view-week");
    expect(getComputedStyle(screen.getByTestId("week")).flexDirection).toBe("row");
    expect(text("day-8")).toContain("5 more");
  });

  test("work is a line to read, not one to open", () => {
    show(daysOf([ev("a", at(5, 10), at(5, 11))], { read: { me: made, family: made, work: made }, work: [[at(5, 13), at(5, 14)]] }));
    const work = screen.getByTestId(`event-work:${at(5, 13)}`);
    expect([work.tagName, work.getAttribute("role"), work.firstElementChild!.textContent]).toEqual(["DIV", null, "1:00 PM to 2:00, Work"]);
    expect(work.textContent).toContain("Work");
  });

  test("an event opens its own sheet: when, the drive, where, and Directions only for a street; it offers no change", async () => {
    const open = jest.spyOn(window, "open").mockReturnValue(null);
    show(makeDays(now));
    const row = (t: RegExp) => screen.getAllByTestId(/^event-/).find((n) => t.test(n.textContent!))!;
    act(() => void fireEvent.click(row(/Dentist/)));
    expect(text("event-when")).toBe("Tuesday, January 5, 10:30 AM to 11:15 AM");
    expect(text("event-sheet")).toContain("Leave by 10:05 AM");
    expect(label("directions")).toBe("Directions to Mill House Dental, 12 Mill Lane, Appleford");
    // The map gets the place alone: no referrer, so never this site's address.
    await act(async () => void fireEvent.click(screen.getByTestId("directions")));
    expect(open.mock.calls).toEqual([[directions("Mill House Dental, 12 Mill Lane, Appleford"), "_blank", "noopener,noreferrer"]]);
    expect(screen.queryByTestId("maps-shut")).toBeNull();
    open.mockImplementation(() => {
      throw new Error("blocked");
    });
    await act(async () => void fireEvent.click(screen.getByTestId("directions")));
    expect(text("maps-shut")).toBe("Maps didn't open.");
    expect(text("sheet")).not.toMatch(/Cain|change|move/i);
    tap("sheet-close");
    act(() => void fireEvent.click(row(/Lunch/)));
    expect(screen.queryByTestId("directions")).toBeNull();
    open.mockRestore();
  });

  test("a sheet left open follows the newest copy, names no event that is gone, and closes when the days go", () => {
    const at10 = ev("a", at(5, 10), at(5, 11), { t: "Vet" });
    const el = (d: DaysAhead) => <CalendarContext.Provider value={{ ...CALENDAR_OFF, state: "open", days: d }}>{page(<Days />)}</CalendarContext.Provider>;
    setBoard(now);
    const x = render(el(daysOf([at10])));
    tap("event-a");
    x.rerender(el(daysOf([{ ...at10, s: at(5, 12), e: at(5, 13) }])));
    expect(text("event-when")).toBe("Tuesday, January 5, 12:00 PM to 1:00 PM");
    x.rerender(el(daysOf([])));
    expect(text("event-sheet")).toBe("This event isn't hereIt isn't in the newest update of your calendar.");
    // An old copy says how old it is and what was planned, never what to do now.
    const d = daysOf([{ ...at10, p: "12 Mill Lane, Appleford" }, ev("go", at(5, 9, 35), at(5, 10), { c: "drive", o: "a" }), ev("home", at(5, 11), at(5, 11, 25), { c: "drive", o: "a" })]);
    x.rerender(el(d));
    expect(text("event-sheet")).toContain("Leave by 9:35 AM");
    expect(screen.getByTestId("directions")).toBeTruthy();
    setBoard(new Date(now.getTime() + 60 * 60_000));
    x.rerender(el(d));
    expect(text("event-sheet")).toContain("As of 8:59\u00a0AM. Changes since may be missing.The drivePlanned to leave by 9:35 AM");
    expect(screen.queryByTestId("directions")).toBeNull();
    // The Worker says this isn't one of his devices: the sheet goes with the days.
    x.rerender(<CalendarContext.Provider value={{ ...CALENDAR_OFF, state: "stopped" }}>{page(<Days />)}</CalendarContext.Provider>);
    expect([screen.queryByTestId("sheet"), screen.queryByTestId("event-sheet")]).toEqual([null, null]);
    expect(document.body.textContent).not.toMatch(/Vet|Mill Lane/);
    // They come back without it.
    x.rerender(el(d));
    expect(screen.queryByTestId("event-sheet")).toBeNull();
  });

  test("the sheet of an event that is over says so; one still on, or ahead, doesn't", () => {
    show(daysOf([ev("a", at(5, 8), at(5, 8, 30)), ev("b", at(5, 8, 45), at(5, 9, 30))]));
    tap("done");
    tap("event-a");
    expect(text("event-age")).toBe("This is over.");
    tap("sheet-close");
    tap("event-b");
    expect(screen.queryByTestId("event-age")).toBeNull();
  });

  test("away from home the sheet says whose time it gives, and home's day when that is the one it is listed under", () => {
    const say = (tz: string, e: DayEvent) => {
      const d = daysOf([e], { tz });
      return eventAway(entries(d)[0], d, now);
    };
    const late = ev("a", at(5, 22), at(5, 23));
    expect(say("UTC", late)).toBeNull();
    expect(say("America/New_York", late)).toBe("This is this device's time.");
    expect(say("Asia/Tokyo", late)).toBe("This is this device's time. At home it starts on Wednesday, January 6.");
    expect(say("Asia/Tokyo", ev("b", "2027-01-05", "2027-01-06"))).toBeNull();
    const d = daysOf([late], { tz: "Asia/Tokyo" });
    show(d);
    tap("event-a");
    expect([text("event-when"), text("event-away")]).toEqual(["Tuesday, January 5, 10:00 PM to 11:00 PM", "This is this device's time. At home it starts on Wednesday, January 6."]);
    expect(text("sec-tomorrow")).toBe("Wednesday, January 6, home time");
  });

  test("what can be opened, and whose calendar it says: never one for a drive or a school run", () => {
    show(daysOf([ev("x", "2027-01-05", "2027-01-06", { t: "Something here couldn't be shown" }), ev("run", at(5, 14, 45), at(5, 15, 15), { t: "School pickup", c: "school", o: "sch" }), ev("sch", at(5, 8), at(5, 15), { t: "School", c: "family" })]));
    expect(["event-x", "event-run", "event-sch"].map((id) => screen.getByTestId(id).tagName === "BUTTON" || screen.getByTestId(id).getAttribute("role") === "button")).toEqual([false, true, true]);
    tap("event-run");
    expect(text("event-sheet")).toBe("School pickupTuesday, January 5, 3:00 PM to 3:15 PMThe driveLeave by 2:45 PM");
    tap("sheet-close");
    tap("event-sch");
    expect(text("event-sheet")).toBe("SchoolTuesday, January 5, 8:00 AM to 3:00 PMCalendarFamily");
  });

  test("one event has an address: its sheet opens once there are days, once, and never by itself again after it is closed", async () => {
    const d = daysOf([ev("vet", at(5, 10), at(5, 11), { t: "Vet" })]);
    const el = (days: DaysAhead | null) => <CalendarContext.Provider value={{ ...CALENDAR_OFF, state: days ? "open" : "opening", days }}>{page(<Days />)}</CalendarContext.Provider>;
    const up = () => screen.queryByTestId("event-sheet") !== null;
    const shut = async () => {
      tap("sheet-close");
      await waitFor(() => expect(up()).toBe(false));
    };
    // The browser says a # changed by itself, a moment later.
    const go = (hash: string) => act(async () => { window.location.hash = hash; await new Promise((r) => setTimeout(r, 20)); });
    expect(["event=vet", "#event=vet", "event=", "event=a b", "x=vet", undefined].map(eventAt)).toEqual(["vet", "vet", null, null, null, null]);
    setBoard(now);
    await go("event=vet");
    const x = render(el(null));
    expect(up()).toBe(false);
    x.rerender(el(d));
    expect(text("event-sheet")).toContain("VetTuesday, January 5, 10:00 AM to 11:00 AM");
    expect(window.location.hash).toBe("");
    await shut();
    x.rerender(el({ ...d }));
    expect(up()).toBe(false);
    // The same address again opens it again, with the page already up.
    await go("event=vet");
    expect(up()).toBe(true);
    await shut();
    // Even where the # can't be taken off, a closed one stays closed.
    const kept = jest.spyOn(window.history, "replaceState").mockImplementation(() => {});
    await go("event=vet");
    expect([up(), window.location.hash]).toEqual([true, "#event=vet"]);
    await shut();
    x.rerender(el({ ...d }));
    expect(up()).toBe(false);
    kept.mockRestore();
    cleanup();
    await go("event=gone");
    render(el(d));
    expect(text("event-sheet")).toBe("This event isn't hereIt isn't in the newest update of your calendar.");
  });

  test("a drive on another date than its event carries that date on the sheet", () => {
    const d = daysOf([ev("fly", at(6, 0, 30), at(6, 23)), ev("go", at(5, 23, 15), at(6, 0, 30), { c: "drive", o: "fly" })]);
    expect(eventDrive(entries(d)[0], now)).toBe("Leave by 11:15 PM, Jan 5");
  });

  test("when, in full: across midnight, a moment, a day, several days; and which places are a street", () => {
    const d = daysOf([ev("a", at(5, 22), at(6, 1)), ev("b", at(5, 9), at(5, 9)), ev("c", "2027-01-05", "2027-01-06"), ev("d", "2027-01-05", "2027-01-08")]);
    const say = Object.fromEntries(entries(d).map((e) => [e.k, eventWhen(e)]));
    expect(say).toEqual({ a: "Tuesday, January 5, 10:00 PM to Wednesday, January 6, 1:00 AM", b: "Tuesday, January 5, 9:00 AM", c: "Tuesday, January 5, all day", d: "Tuesday, January 5 to Thursday, January 7" });
    expect(["12 Mill Lane, Appleford", "Mill House Dental, 12 Mill Lane, Appleford", "Pool, 221B Weir Rd"].map(isStreet)).toEqual([true, true, true]);
    expect(["4 N Main St Suite 200, Appleford", "1200 US Route 9, Appleford", "10 The Green, Appleford, NY 10001"].map(isStreet)).toEqual([true, true, true]);
    for (const p of [null, "Maple School", "Room 4", "Appleford", "https://video.example/j/123 abc", "Zoom 555", "101 Conference Room", "101 Conference Room, Main building", "2 PM pickup", "2 pm Dr. Lee"]) expect([p, isStreet(p)]).toEqual([p, false]);
    // One that ends on the day it starts, which the parcel's own check refuses, is still that day.
    expect(eventWhen(entries({ ...d, events: [ev("e", "2027-01-05", "2027-01-05")] })[0])).toBe("Tuesday, January 5, all day");
    expect(directions("1 A&B St")).toBe("https://maps.apple.com/?daddr=1%20A%26B%20St");
  });

  test("a line on now says so, and an old copy calls nothing now, next or over", () => {
    const d = daysOf([ev("a", at(5, 8), at(5, 8, 30)), ev("b", at(5, 8, 45), at(5, 9, 30)), ev("c", at(5, 10), at(5, 11)), ev("there", at(5, 9, 40), at(5, 10), { c: "drive", o: "c" })]);
    show(d);
    expect(text("heading")).toBe("Thing b until 9:30 AM");
    expect(text("event-b")).toContain("Now");
    cleanup();
    show(d, {}, new Date(now.getTime() + 60 * 60_000));
    expect(text("heading")).toBe("Your calendar, as of 8:59\u00a0AM");
    expect(screen.queryByTestId("done")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\bNow\b|\bNext\b|Leave by|Nothing (else )?on/);
    expect(document.body.textContent).toContain("This copy has nothing on this day.");
  });

  test("what the sender couldn't place is a line of its day like any other, so the day never reads as empty", () => {
    show(daysOf([ev("x", "2027-01-05", "2027-01-06", { t: "Something here couldn't be shown" })]));
    expect(text("heading")).toBe("Something here couldn't be shown");
    expect(document.body.textContent).not.toMatch(/Nothing on .* today|All day/);
  });

  test("large text puts the time over the title and cuts no place short", () => {
    setBoard(now);
    render(<FontScale.Provider value={1.4}><CalendarContext.Provider value={{ ...CALENDAR_OFF, state: "open", days: makeDays(now) }}>{page(<Days />)}</CalendarContext.Provider></FontScale.Provider>);
    for (const row of screen.getAllByTestId(/^event-/)) expect(getComputedStyle(row).flexDirection).toBe("column");
  });

  test("large text widens the week's day column with it, so no day's name breaks", () => {
    setBoard(now);
    render(<FontScale.Provider value={1.4}><CalendarContext.Provider value={{ ...CALENDAR_OFF, state: "open", days: makeDays(now) }}>{page(<Days />)}</CalendarContext.Provider></FontScale.Provider>);
    tap("view-week");
    expect(parseFloat(getComputedStyle(within(screen.getByTestId("day-5")).getByText("Today").parentElement!).width)).toBeCloseTo(52 * 1.4);
  });

  test("every control is at least 44 points tall", () => {
    show(makeDays(now));
    for (const el of screen.getAllByRole("tab")) expect(parseFloat(getComputedStyle(el).minHeight)).toBeGreaterThanOrEqual(44);
    for (const el of screen.getAllByTestId(/^(event-|done|update)/)) expect(parseFloat(getComputedStyle(el).minHeight)).toBeGreaterThanOrEqual(44);
  });

  // What a line may claim of a day: only what the calendars read whole and lately can say. The heading and tomorrow's line.
  const all = { me: made, family: made, work: made };
  const old = at(5, 1);
  const gone = ev("a", at(5, 8), at(5, 8, 30));
  const hers = ev("b", at(5, 15), at(5, 16), { c: "family" });
  test.each<[string, DayEvent[], Partial<DaysAhead["read"]>, string, string | null]>([
    ["everything read", [], {}, "Nothing on your calendar today", "Nothing on your calendar tomorrow."],
    ["work never read", [], { work: null }, "Nothing on your own calendar or Family today", "Nothing on your own calendar or Family tomorrow."],
    ["work read long ago", [], { work: old }, "Nothing on your own calendar or Family today", "Nothing on your own calendar or Family tomorrow."],
    ["Family not read whole", [], { family: null }, "Nothing on your own calendar or your work calendar today", "Nothing on your own calendar or your work calendar tomorrow."],
    ["Family read long ago, work never", [], { family: old, work: null }, "Nothing on your own calendar today", "Nothing on your own calendar tomorrow."],
    ["his own not read, work never", [], { me: null, work: null }, "Nothing on Family today", "Nothing on Family tomorrow."],
    ["only work read lately", [], { me: old, family: old }, "Your own calendar and Family weren't fully read lately", "Your own calendar and Family weren't fully read lately."],
    ["all over, only work read", [gone], { me: null, family: old }, "Your own calendar and Family weren't fully read lately", null],
    ["none of them read", [], { me: old, family: null, work: null }, "Some of today may be missing", "Some of tomorrow may be missing."],
    ["all over, everything read", [gone], {}, "Nothing else on your calendar today", null],
    ["all over, work never read", [gone], { work: null }, "Nothing else on your own calendar or Family today", null],
    ["all over, none read", [gone], { me: old, family: old, work: old }, "Some of today may be missing", null],
    ["all over, tomorrow starts early", [gone, ev("f", at(6, 6), at(6, 7), { t: "Flight" })], { work: null }, "Nothing else on your own calendar or Family today", null],
    ["the family's own left, everything read", [gone, hers], {}, "Only Family events left today", null],
    ["the family's own left, Family read long ago", [gone, hers], { family: old }, "Only Family events left today", null],
    ["the family's own left, work never read", [gone, hers], { work: null }, "Family events left today", null],
    ["the family's own left, work read long ago", [gone, hers], { work: old }, "Family events left today", null],
    ["the family's own left, his own not read", [gone, hers], { me: null }, "Family events left today", null],
    ["the family's own left, one of his all day", [hers, ev("t", "2027-01-05", "2027-01-06")], {}, "Family events left today", null],
    ["two things all day", [ev("a", "2027-01-05", "2027-01-06"), ev("b", "2027-01-04", "2027-01-06")], {}, "Nothing with a time today", null],
    ["one all day with a place", [ev("a", "2027-01-05", "2027-01-06", { t: "Open day", p: "Maple School" })], {}, "All day: Open day", null],
    ["one of the family's that he goes to", [ev("a", "2027-01-05", "2027-01-06", { t: "Sports day", c: "family", h: true }), ev("b", "2027-01-05", "2027-01-06")], {}, "All day: Sports day", null],
  ])("a quiet day: %s", (_n, events, read, says, tomorrow) => {
    show(daysOf(events, { read: { ...all, ...read } }));
    expect(text("heading")).toBe(says);
    if (tomorrow) expect(screen.getByText(tomorrow)).toBeTruthy();
    const words = document.body.textContent!;
    expect(words).not.toMatch(/\bfree\b|undefined/i);
    if (Object.keys(read).length) expect(screen.getAllByTestId("missing").length).toBe(Object.keys(read).length);
  });

  test("work alone on a day is its next, and nothing says the day is empty", () => {
    show(daysOf([], { read: all, work: [[at(5, 9, 30), at(5, 17)]] }));
    expect(text("heading")).toBe("Work at 9:30 AM");
  });

  test("next is sure only when every calendar was read and every event could be shown; else it is next here", () => {
    const word = (read: Partial<DaysAhead["read"]>, more: DayEvent[] = []) => {
      const d = daysOf([ev("a", at(5, 10), at(5, 11)), ...more], { read: { ...all, ...read } });
      const day = dayOf(d, entries(d), "2027-01-05", now)!;
      return mark(day.list.find((e) => e.k === "a")!, day, nextOf(day, now), now);
    };
    expect([word({}), word({ work: null }), word({ work: old }), word({ family: null }), word({ me: old })]).toEqual(["Next", "Next here", "Next here", "Next here", "Next here"]);
    expect(word({}, [ev("x", "2027-01-05", "2027-01-06", { t: "Something here couldn't be shown" })])).toBe("Next here");
  });

  test("the title says next by the same rule as the line: plain only when all was read, else next here", () => {
    const title = (read: Partial<DaysAhead["read"]>, more: DayEvent[] = [], start = at(5, 10)) => {
      show(daysOf([ev("a", start, at(5, 11)), ...more], { read: { ...all, ...read } }));
      const [says, line] = [text("heading"), text("event-a")];
      cleanup();
      return [says, /Next here/.test(line!)];
    };
    expect([title({}), title({ work: null }), title({ work: old }), title({ family: null }), title({ me: old })]).toEqual([["Thing a at 10:00 AM", false], ...Array(4).fill(["Next here: Thing a at 10:00 AM", true])]);
    expect(title({}, [ev("x", "2027-01-05", "2027-01-06", { t: "Something here couldn't be shown" })])).toEqual(["Next here: Thing a at 10:00 AM", true]);
    // What is on now is no claim about what is next.
    expect(title({ work: null }, [], at(5, 8))).toEqual(["Thing a until 11:00 AM", false]);
  });

  test("how lately is counted to now, not to when the copy was made", () => {
    const d = daysOf([], { read: { ...all, work: at(5, 6, 30) } });
    expect(missing(daysOf([], { read: { ...all, me: at(5, 8, 10) } }), now)).toEqual(["Some of your own calendar may be missing."]);
    expect([missing(d, now), missing(d, new Date(2027, 0, 5, 9, 40))]).toEqual([[], ["Some work times may be missing."]]);
  });

  test("one across midnight is on now tonight, and not under tomorrow", () => {
    show(daysOf([ev("n", at(5, 8, 30), at(6, 2))]));
    expect(screen.getAllByTestId("event-n").map((n) => /Now/.test(n.textContent!))).toEqual([true, false]);
    cleanup();
    show(daysOf([ev("n", at(5, 22), at(6, 2))]));
    expect(screen.getAllByTestId("event-n").map((n) => /Next/.test(n.textContent!))).toEqual([true, false]);
  });

  test("the board's own fault is said when the page has no days, or no board; never over days that are right", () => {
    const off = "You're offline. Showing what came in";
    const at_ = (board: Board | null, days: DaysAhead | null, over: Partial<Calendar>) => {
      cleanup();
      setBoard(now, board, { condition: board ? "offline" : "failed", reason: "offline" });
      render(<CalendarContext.Provider value={{ ...CALENDAR_OFF, days, ...over }}>{page(<Days />)}</CalendarContext.Provider>);
      return screen.queryByTestId("notice-text")?.textContent ?? null;
    };
    const board = toBoard(makeFixture(now));
    expect(at_(board, null, { state: "removed" })).toContain(off);
    expect(at_(board, null, { state: "none", reason: "slow" })).toContain("too long to answer");
    expect(at_(board, daysOf([]), { state: "open" })).toBeNull();
    expect(at_(null, null, { state: "none", reason: "slow" })).toContain("too long to answer");
    expect(at_(null, daysOf([]), { state: "open" })).toContain("You're offline");
  });

  test("away from home a day goes by its date, never as today or tomorrow, and the page says whose clock its times are on", () => {
    // Noon here is still yesterday evening at home; dinner is tonight here.
    const noon = new Date("2027-01-06T03:00:00Z");
    const fresh = momentOf(noon.getTime() - 60_000);
    show(daysOf([ev("dinner", "2027-01-06T10:00:00Z", "2027-01-06T11:00:00Z", { t: "Dinner" })], { tz: "America/New_York", made: fresh, read: { me: fresh, family: fresh, work: null } }), {}, noon);
    expect(screen.getAllByTestId("missing").map((n) => n.textContent)).toEqual(["Work times aren't here yet.", "Days are home's, times this device's. Home is 5 hours behind."]);
    expect([text("heading"), text("sec-tomorrow")]).toEqual(["Nothing on your own calendar or Family on Tuesday, January 5, home time", "Wednesday, January 6, home time"]);
    expect(text("sub")).toBe("Tuesday, January 5, home time · as of 2:59\u00a0AM");
    expect(document.body.textContent).not.toMatch(/today|tomorrow/i);
    cleanup();
    show(daysOf([], { tz: "America/New_York", made: fresh, read: { me: null, family: null, work: null } }), {}, noon);
    expect(text("heading")).toBe("Some of Tuesday, January 5, home time may be missing");
  });

  // This device is on UTC. Two things either side of midnight at home: 11:30 PM on the 5th and 12:30 AM on the 6th, with
  // the drive to it from 11:45 PM.
  test.each<[string, string, number, string[], string[]]>([
    ["three hours behind home", "Africa/Nairobi", 3, ["8:30 PM to 8:40, Late call", "9:30 PM to 11:00, Flight. Leave by 8:45 PM"], ["9:30 PM, Jan 5 to 11:00, Flight. Leave by 8:45 PM, Jan 5"]],
    ["five hours ahead of home", "America/New_York", -5, ["4:30 AM, Jan 6 to 4:40, Late call", "5:30 AM, Jan 6 to 7:00, Flight. Leave by 4:45 AM, Jan 6"], ["5:30 AM to 7:00, Flight. Leave by 4:45 AM"]],
    ["nine and a half hours behind home", "Australia/Darwin", 9.5, ["2:00 PM to 2:10, Late call", "3:00 PM to 4:30, Flight. Leave by 2:15 PM"], ["3:00 PM, Jan 5 to 4:30, Flight. Leave by 2:15 PM, Jan 5"]],
  ])("a time whose date here isn't the day it is listed under carries its own: %s", (_n, tz, ahead, first, second) => {
    const home = (day: number, h: number, m: number) => momentOf(Date.UTC(2027, 0, day, h, m) - ahead * 3_600_000);
    const noon = new Date(home(5, 12, 0));
    const fresh = momentOf(noon.getTime() - 60_000);
    show(daysOf([ev("call", home(5, 23, 30), home(5, 23, 40), { t: "Late call" }), ev("fly", home(6, 0, 30), home(6, 2, 0), { t: "Flight" }), ev("go", home(5, 23, 45), home(6, 0, 30), { c: "drive", o: "fly" })], { tz, made: fresh, read: { me: fresh, family: fresh, work: fresh } }), {}, noon);
    expect([text("sec-today"), text("sec-tomorrow")]).toEqual(["Tuesday, January 5, home time", "Wednesday, January 6, home time"]);
    expect(lines().map((l) => l.replace(/^Next\. /, ""))).toEqual([...first, ...second]);
    expect(text("heading")).toBe(`Late call at ${first[0].split(" to ")[0]}`);
  });

  test("at home the title says the date of a start after midnight", () => {
    show(daysOf([ev("fly", at(6, 1, 30), at(6, 4), { t: "Flight" }), ev("go", at(5, 23, 45), at(6, 1, 30), { c: "drive", o: "fly" })]));
    expect([text("heading"), text("sub")]).toEqual(["Next here: Flight at 1:30 AM, Jan 6", "Tuesday, January 5 · as of 8:59\u00a0AM"]);
  });

  const again = "It's tried again every few minutes.";
  test.each<[string, Partial<Calendar>, number, string, string | null]>([
    ["no signal", { offline: true }, 5, `No signal. This is from 8:59 AM. ${again}`, "retry"],
    ["signed out", { reason: "signin" }, 5, "Your sign-in ran out. This is from 8:59 AM.", "sign-in"],
    ["slow", { reason: "slow" }, 5, `The site is taking too long to answer. This is from 8:59 AM. ${again}`, "retry"],
    ["refused", { reason: "notallowed" }, 5, `The site didn't let this device's request through. This is from 8:59 AM. ${again}`, "retry"],
    ["one that didn't open", { reason: "unverified" }, 5, `A new update came but couldn't be opened. This is from 8:59 AM. ${again}`, "retry"],
    ["one of a kind it doesn't know", { reason: "unsupported" }, 5, `A new update came in a form this page doesn't know. This is from 8:59 AM. ${again}`, "retry"],
    ["one that couldn't be read", { reason: "unreadable" }, 5, `A new update came but couldn't be read. This is from 8:59 AM. ${again}`, "retry"],
    ["over an hour old", {}, 70, `No update has come for a while. This is from 8:59 AM, and changes since may be missing. ${again}`, "retry"],
    ["no signal and over a day old", { offline: true }, 25 * 60, `No signal. This is from yesterday at 8:59 AM, so it may be wrong about today. ${again}`, "retry"],
    ["nothing wrong", {}, 5, "", null],
  ])("%s", (_n, over, minutes, says, action) => {
    show(daysOf([ev("a", at(5, 15), at(5, 16)), ev("b", at(6, 15), at(6, 16), { t: "Thing a" })]), over, new Date(now.getTime() + minutes * 60_000));
    if (says) expect(text("notice-text")).toBe(says);
    else expect(screen.queryByTestId("notice")).toBeNull();
    if (action) expect(screen.getByTestId(action)).toBeTruthy();
    expect(screen.getAllByText("Thing a").length).toBeGreaterThan(0);
    if (minutes > 60) expect(text("heading")).toMatch(/^Your calendar, as of /);
  });

  test("a held copy with a sign-in that ran out says the sign-in, with or without a signal", () => {
    const d = daysOf([]);
    for (const offline of [false, true]) expect(calendarNotice(d, "signin", offline, now)).toEqual({ text: "Your sign-in ran out. This is from 8:59 AM.", action: "signin" });
  });

  test.each<[Calendar["state"], Calendar["reason"], string, string, string | null]>([
    ["removed", null, "Your calendar isn't on this device", "This device was removed, so your calendar isn't kept on it.", null],
    ["nokey", null, "Your calendar isn't on this device", "This device couldn't make the key that opens your calendar. It tries again each time the site opens.", null],
    ["nohome", null, "Your calendar isn't here right now", "Home hasn't sent what this device needs to open your calendar. It's checked again by itself.", null],
    ["noboard", null, "Your calendar isn't here right now", "It shows here once the site has loaded.", null],
    ["stopped", null, "Your calendar isn't here right now", "The site isn't giving this device your calendar right now. If you just added it, that's usual for a few minutes. It's checked again by itself.", null],
    ["none", null, "Your calendar isn't here right now", "It shows here as soon as it comes.", `Your calendar hasn't come yet. ${again}`],
    ["none", "slow", "Your calendar isn't here right now", "It shows here as soon as it comes.", `The site is taking too long to answer. ${again}`],
    ["none", "unverified", "Your calendar isn't here right now", "It shows here as soon as it comes.", `A new update came but couldn't be opened. ${again}`],
  ])("with none to show (%s, %s) the page says why", (state, reason, heading, why, note) => {
    show(null, { state, reason });
    expect([text("heading"), text("why"), screen.queryByTestId("notice-text")?.textContent ?? null]).toEqual([heading, why, note]);
  });
});

// A test cut off half way leaves act open, and every test after it then fails too, with nothing said but the limit. So
// the limit is far above any wait in here, and a wait that fails says what it was waiting for.
jest.setTimeout(60_000);

// The real parts together: this device's keys, the board's device list, the fetch, the sealed copy.
describe("this device's copy", () => {
  let last: QueryClient;
  const flush = () => settle(last);
  beforeAll(countCrypto);
  const ID = "0123456789abcdef";
  const today = new Date();
  const real = globalThis.fetch;
  // How far this device's clock is from the one the test runs on.
  const clock = Date.now;
  let ahead = 0;
  beforeEach(() => {
    ahead = 0;
    Date.now = () => clock() + ahead;
  });
  afterEach(() => void (Date.now = clock));
  let over = () => {};
  const Grab = () => ((over = useAnswering().startOver), null);
  afterEach(() => void (globalThis.fetch = real));
  const create = jest.fn(async () => null);
  beforeEach(() => void create.mockClear());
  async function start(first: (seal: Awaited<ReturnType<typeof sealer>>) => Promise<Response | unknown>, listed = true, has = true, inbox = true, kept_: Record<string, string> = {}, held?: () => unknown, before?: Map<string, unknown>, waits: StoredDevice | null = null) {
    const s = await sealer();
    const board = (on: boolean): Board => ({ ...toBoard(makeFixture(today)), answers: [], devices: on ? [{ id: ID, label: "Phone" }] : [], talk: { ...(inbox ? { inbox: s.inbox } : null), thread: [] } }) as Board;
    setBoard(today, board(listed));
    const client = (last = new QueryClient({ defaultOptions: { queries: { retry: false, networkMode: "always" } } }));
    client.setQueryData(BOARD_KEY, board(listed));
    const answer = { now: await first(s) };
    if (held) client.setQueryData([...CALENDAR_KEY, ID], held());
    const asked: [string, Record<string, string>][] = [];
    globalThis.fetch = jest.fn(async (url: string, init: { headers: Record<string, string> }) => {
      if (url !== "/calendar") throw new Error("no board");
      asked.push([url, init.headers]);
      const a = answer.now as { status?: number };
      return { ok: !a.status, status: a.status ?? 200, type: "basic", redirected: false, json: async () => a };
    }) as never;
    const m = new Map(Object.entries({ ...(has ? { "cain-answers-enrolled": ID } : null), ...kept_ }));
    const ls: Storage = {
      get length() { return m.size; },
      key: (i) => [...m.keys()][i] ?? null,
      getItem: (k) => m.get(k) ?? null,
      setItem: (k, v) => void m.set(k, v),
      removeItem: (k) => void m.delete(k),
      clear: () => m.clear(),
    };
    const device: StoredDevice = { id: ID, pair: s.box, box: s.box, credential: "Y3JlZC0x", code: "123 456", made: today.toISOString() };
    const idb = fakeIdb(before);
    const none = async () => null;
    const env: WebEnv = {
      credentials: { create, get: none, preventSilentAccess: async () => {}, store: async () => {} },
      ua: "Chrome", touchPoints: 0, standalone: false, ls,
      store: { load: async () => (has ? device : null), save: async () => {}, clear: (id) => ((has = false), clearDevice(idb, id)), keep: (c) => keepCalendar(idb, c), drop: (but) => dropCalendar(idb, but), next: waits ? { load: async () => waits, add: async (d) => d, take: async () => waits, drop: async () => null } : undefined },
    };
    render(<QueryClientProvider client={client}><AnsweringProvider env={env}><Grab />{page(<Days />)}</AnsweringProvider></QueryClientProvider>);
    await flush();
    await waitFor(() => expect(text("heading")).not.toBe("Calendar"), { timeout: 10_000 });
    await flush();
    const again = async (a: unknown) => {
      answer.now = a;
      await act(async () => void (await client.refetchQueries({ queryKey: CALENDAR_KEY })));
      await flush();
    };
    const setListed = async (on: boolean) => {
      await act(async () => { setBoard(today, board(on)); client.setQueryData(BOARD_KEY, board(on)); });
      await flush();
    };
    const kept = () => JSON.stringify(dehydrate(client, persistOptions.dehydrateOptions));
    return { s, answer, asked, again, setListed, kept, client, ls, startOver: () => over(), idb, copy: () => loadCalendar(idb) };
  }
  async function sealer() {
    const [pi, box] = [await makeBoxPair(), await makeBoxPair()];
    const raw = await rawOf(box.publicKey);
    const days = (title: string, minutes = 1) => {
      const d = makeDays(today);
      return { ...d, made: momentOf(today.getTime() - minutes * 60_000), events: d.events.map((e) => ({ ...e, t: title })) };
    };
    return { box, inbox: await rawOf(pi.publicKey), sealed: (d: DaysAhead) => sealCalendar(pi.privateKey, d, { [ID]: raw }, Date.parse(d.made)), seal: (title: string, n: number, minutes = 1, id = ID) => sealCalendar(pi.privateKey, days(title, minutes), { [id]: raw }, today.getTime() + n) };
  }
  const shows = (t: string) => screen.queryAllByText(t).length > 0 || !!document.body.textContent?.includes(t);

  test("it names itself when it asks, opens the parcel in memory, and keeps only the sealed one", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    expect(x.asked[0][1]).toEqual({ [DEVICE_HEADER]: ID });
    expect(shows("Zebra walk")).toBe(true);
    expect(x.kept()).toContain('"purpose":"heycain-calendar"');
    expect(x.kept()).not.toContain("Zebra");
  });

  test("the same again, an older, a broken or no parcel changes nothing; a newer takes its place", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const first = x.client.getQueryData([...CALENDAR_KEY, ID]);
    const same = (first as { parcel: unknown }).parcel;
    for (const a of [same, await x.s.seal("Old thing", 4, 30), await x.s.seal("Old thing", 6, 30), { ...(await x.s.seal("Broken thing", 7, 0)), id: "0".repeat(32) }, { status: 404 }, { status: 500 }]) {
      await x.again(a);
      expect(x.client.getQueryData([...CALENDAR_KEY, ID])).toEqual(first);
      expect(shows("Zebra walk")).toBe(true);
    }
    await x.again(await x.s.seal("Fresh thing", 8, 0));
    await waitFor(() => expect([shows("Zebra walk"), shows("Fresh thing")]).toEqual([false, true]), { timeout: 10_000 });
  });

  test("not a device: nothing is shown from then on, signal or not, until one comes for it; the copy is wiped, and off his list it says it was removed", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    for (const a of [{ status: 410 }, { status: 500 }, { status: 404 }, await x.s.seal("Old thing", 4, 30)]) {
      await x.again(a);
      // It had one, so it isn't told it is added or that one is on its way.
      expect([shows("Zebra walk"), shows("Old thing"), text("heading")]).toEqual([false, false, "Your calendar isn't here right now"]);
      expect(text("why")).not.toMatch(/is added/);
    }
    await x.again(await x.s.seal("Zebra run", 6));
    await waitFor(() => expect(shows("Zebra run")).toBe(true), { timeout: 10_000 });
    // The copy goes with that answer, before the list says so too.
    await x.again({ status: 410 });
    expect([shows("Zebra run"), x.kept().includes("heycain-calendar")]).toEqual([false, false]);
    await x.setListed(false);
    expect(text("why")).toBe("This device was removed, so your calendar isn't kept on it.");
    expect(x.kept()).not.toContain("heycain-calendar");
    // Added again: the empty device takes none it was past, and not the last one it held either; only a newer one.
    await x.setListed(true);
    for (const n of [5, 6]) {
      await x.again(await x.s.seal("Old thing", n, 0));
      expect([shows("Old thing"), text("heading")]).toEqual([false, "Your calendar isn't here right now"]);
    }
    await x.again(await x.s.seal("Zebra trot", 7, 0));
    await waitFor(() => expect(shows("Zebra trot")).toBe(true), { timeout: 10_000 });
  });

  test("the phone's word that there is no signal gives way to a read of the calendar that gets through", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const { addEventListener, useNetInfo } = jest.requireMock("@react-native-community/netinfo") as Record<string, jest.Mock>;
    const before = useNetInfo.getMockImplementation();
    wireDevice();
    const tell = addEventListener.mock.calls[0][0] as (s: { isConnected: boolean }) => void;
    try {
      tell({ isConnected: false });
      useNetInfo.mockReturnValue({ isConnected: false });
      await x.again({ status: 500 });
      expect(text("notice-text")).toMatch(/^No signal\./);
      await x.again(await x.s.seal("Zebra run", 6));
      await waitFor(() => expect(shows("Zebra run")).toBe(true), { timeout: 10_000 });
      expect(screen.queryByTestId("notice-text")).toBeNull();
    } finally {
      tell({ isConnected: true });
      useNetInfo.mockImplementation(before);
    }
  });

  test("a device whose copy was lost, not wiped, takes the same one again", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const same = (x.client.getQueryData([...CALENDAR_KEY, ID]) as { parcel: unknown }).parcel;
    await act(async () => void (await x.client.resetQueries({ queryKey: CALENDAR_KEY })));
    await x.again(await x.s.seal("Old thing", 4, 0));
    await x.again(same);
    await waitFor(() => expect([shows("Zebra walk"), shows("Old thing")]).toEqual([true, false]), { timeout: 10_000 });
  });

  test("a parcel that won't open is said, not waited on; one of an earlier set-up is dropped", async () => {
    const other = await sealer();
    const x = await start(() => other.seal("Not mine", 5));
    expect([text("heading"), text("notice-text")]).toEqual(["Your calendar isn't here right now", "A new update came but couldn't be opened. It's tried again every few minutes."]);
    x.client.setQueryData([...CALENDAR_KEY, "feedfeedfeedfeed"], { parcel: null, stopped: false });
    await x.again(await x.s.seal("Zebra walk", 6));
    await waitFor(() => expect(shows("Zebra walk")).toBe(true), { timeout: 10_000 });
    expect(x.kept()).not.toContain("feedfeed");
  });

  test("a key that throws leaves no page stuck on opening", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const parcel = await x.s.seal("Zebra run", 6);
    const spy = jest.spyOn(globalThis.crypto.subtle, "deriveBits").mockRejectedValue(new Error("no"));
    const spy2 = jest.spyOn(globalThis.crypto.subtle, "decrypt").mockRejectedValue(new Error("no"));
    await act(async () => void x.client.setQueryData([...CALENDAR_KEY, ID], { parcel, stopped: false }));
    await flush();
    spy.mockRestore();
    spy2.mockRestore();
    expect(text("heading")).toBe("Your calendar isn't here right now");
  });

  test("adding from the page is the questions' own set-up: the same passkey step, for a new device and a removed one", async () => {
    await start(async () => ({ status: 410 }), false, false);
    expect(text("calendar-setup-line")).toBe("Your calendar shows on devices you've added. Add this one to see it.");
    expect(text("calendar-setup-go")).toBe("Add this device");
    tap("calendar-setup-go");
    await flush();
    expect(create).toHaveBeenCalledTimes(1);
    cleanup();
    const x = await start((s) => s.seal("Zebra walk", 5));
    await x.setListed(false);
    expect(text("calendar-setup-line")).toBe("Set this device up again to see your calendar here.");
    tap("calendar-setup-go");
    await flush();
    expect(create).toHaveBeenCalledTimes(2);
    // Nothing was made, so nothing is added and no day is shown.
    expect([shows("Zebra walk"), text("heading")]).toEqual([false, "Your calendar isn't on this device"]);
  });

  test("a device just added, before home seals for it, says when it comes", async () => {
    await start(async () => ({ status: 404 }));
    expect([text("heading"), text("why")]).toEqual(["Your calendar isn't here yet", "This device is added. Your calendar shows here by itself once home sends it, usually within 15 minutes."]);
    expect(screen.queryByTestId("retry")).toBeNull();
  });

  test("a fault kept from an earlier visit isn't called an update that couldn't be read", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    await act(async () => x.client.getQueryCache().find({ queryKey: [...CALENDAR_KEY, ID] })!.setState({ error: JSON.parse('{"name":"LoadError","reason":"offline"}'), status: "error" }));
    expect([shows("Zebra walk"), screen.queryByTestId("notice")]).toEqual([true, null]);
  });

  test("a failed fetch says its own reason; only what came and can't be read says that", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const says = async (a: unknown) => {
      await x.again(a);
      expect(shows("Zebra walk")).toBe(true);
      return text("notice-text")!.split(" This is")[0];
    };
    expect(await says({ status: 500 })).toBe("Something went wrong getting your calendar.");
    expect(await says({ status: 403 })).toBe("Something went wrong getting your calendar.");
    expect(await says({ not: "a parcel" })).toBe("A new update came but couldn't be read.");
    const good = globalThis.fetch;
    globalThis.fetch = jest.fn(async () => { throw new TypeError("Failed to fetch"); }) as never;
    expect(await says(null)).toBe("No signal.");
    globalThis.fetch = good;
    await act(async () => x.client.getQueryCache().find({ queryKey: [...CALENDAR_KEY, ID] })!.setState({ error: new Error("no"), status: "error", fetchStatus: "idle" }));
    await flush();
    expect(text("notice-text")).toMatch(/^Something went wrong getting your calendar\./);
  });

  test("another tab that took a newer one hides this tab's copy, and this one asks for it at once", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const asked = x.asked.length;
    x.answer.now = await x.s.seal("Zebra run", 9);
    x.ls.setItem(`cain-calendar-floor:${ID}`, String(today.getTime() + 9));
    await act(async () => void x.client.setQueryData<Board>(BOARD_KEY, (b) => b && { ...b, devices: [...b.devices!, { id: "feedfeedfeedfeed", label: "Tablet" }] }));
    await flush();
    await waitFor(() => expect([shows("Zebra walk"), shows("Zebra run")]).toEqual([false, true]), { timeout: 10_000 });
    expect(x.asked.length).toBe(asked + 1);
  });

  test("another tab raising the lowest number is seen at once, with nothing else changing here", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    x.answer.now = await x.s.seal("Zebra run", 9);
    const key = `cain-calendar-floor:${ID}`;
    x.ls.setItem(key, String(today.getTime() + 9));
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key })));
    expect(shows("Zebra walk")).toBe(false);
    await waitFor(() => expect(shows("Zebra run")).toBe(true), { timeout: 10_000 });
  });

  test("Update now asks the site for the calendar again and shows what came", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const asked = x.asked.length;
    x.answer.now = await x.s.seal("Zebra run", 9);
    tap("update");
    await waitFor(() => expect([shows("Zebra walk"), shows("Zebra run"), x.asked.length]).toEqual([false, true, asked + 1]), { timeout: 10_000 });
  });

  describe("a copy over three days old by this device's clock", () => {
    const HOUR = 3_600_000;
    const GONE = "Your calendar here is too old to show";
    const WHY_OLD = "The copy on this device was over 3 days old, so it was removed. Your calendar comes back with the next update.";
    // The app opened at a moment, on what its own storage held when it was last closed; then closed.
    async function world() {
      await AsyncStorage.clear();
      const s = await sealer();
      // On every one of the days a copy could still be up.
      const from = (hours: number) => {
        const at = new Date(today.getTime() + hours * HOUR);
        const d = makeDays(at);
        return s.sealed({ ...d, made: momentOf(at.getTime()), events: [{ k: "long", t: "Zebra walk", s: d.from, e: plusDays(d.from, 10), c: "me" }] });
      };
      const parcel = await from(0);
      const disk = async () => (await AsyncStorage.getItem("cain-app-cache")) ?? "";
      const m = new Map([["cain-answers-enrolled", ID]]);
      const ls = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } as Storage;
      const device: StoredDevice = { id: ID, pair: s.box, box: s.box, credential: "Y3JlZC0x", code: "123 456", made: today.toISOString() };
      const none = async () => null;
      const idb = fakeIdb();
      const env: WebEnv = { credentials: { create, get: none, preventSilentAccess: async () => {}, store: async () => {} }, ua: "Chrome", touchPoints: 0, standalone: false, ls, store: { load: async () => device, save: async () => {}, clear: async () => {}, keep: (c) => keepCalendar(idb, c), drop: (but) => dropCalendar(idb, but) } };
      const board = { ...toBoard(makeFixture(today)), answers: [], devices: [{ id: ID, label: "Phone" }], talk: { inbox: s.inbox, thread: [] } } as Board;
      // `site`: the hour by the site's clock, when this device's is wrong. `on`: null, where this browser can't hold the keys.
      const open = async (hours: number, answer: unknown, el = <Days />, { site = hours, on = env as WebEnv | null, cache = "private, no-store", then = async (_: QueryClient) => {} } = {}) => {
        cleanup();
        ahead = hours * HOUR;
        const at = new Date(today.getTime() + hours * HOUR);
        setBoard(at, board);
        const client = (last = makeQueryClient());
        client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } });
        client.setQueryData(BOARD_KEY, board);
        globalThis.fetch = jest.fn(async (url: string) => {
          const a = answer as { status?: number } | null;
          if (url !== "/calendar" || !a) throw new TypeError("Failed to fetch");
          return { ok: !a.status, status: a.status ?? 200, type: "basic", redirected: false, json: async () => a, headers: new Headers({ "cache-control": cache, date: new Date(clock() + site * HOUR).toUTCString() }) };
        }) as never;
        render(<PersistQueryClientProvider client={client} persistOptions={{ ...persistOptions, persister: makePersister() }}><AnsweringProvider env={on}>{page(el)}</AnsweringProvider></PersistQueryClientProvider>);
        await flush();
        await waitFor(() => expect(document.body.textContent).not.toContain("Opening your calendar"), { timeout: 10_000 });
        await flush();
        await then(client);
        // The board's own read, which every opening makes and this test's board doesn't, then past the moment the app waits
        // before it saves.
        act(() => void client.setQueryData<Board>(BOARD_KEY, (b) => b && { ...b }));
        await act(async () => void (await new Promise((r) => setTimeout(r, 500))));
        client.unmount();
        return { shown: shows("Zebra walk"), kept: (await disk()).includes("heycain-calendar") };
      };
      return { from, parcel, open, ls, inbox: s.inbox, copy: () => loadCalendar(idb) };
    }
    const [OFFLINE, LAPSED, SILENT] = [null, { status: 401 }, { status: 404 }];

    test("the service worker's copy is emptied then too, keeping home's key, and the next update fills it", async () => {
      const w = await world();
      await w.open(0, w.parcel);
      await waitFor(async () => expect((await w.copy())?.parcel).toEqual(w.parcel));
      await w.open(71, OFFLINE);
      expect((await w.copy())?.parcel).toEqual(w.parcel);
      await w.open(73, OFFLINE);
      await waitFor(async () => expect(await w.copy()).toEqual({ device: ID, inbox: w.inbox, parcel: null }));
      const next = await w.from(73);
      await w.open(73, next);
      await waitFor(async () => expect((await w.copy())?.parcel).toEqual(next));
    });

    test.each([["with no signal", OFFLINE, null], ["with the sign-in run out", LAPSED, "Your sign-in ran out."], ["with home silent", SILENT, null]])("%s: there at 2 days 23 hours, off the screen and out of storage at 3 days 1", async (_, answer, note) => {
      const w = await world();
      expect(await w.open(0, w.parcel)).toEqual({ shown: true, kept: true });
      expect(await w.open(71, answer)).toEqual({ shown: true, kept: true });
      expect(await w.open(73, answer)).toEqual({ shown: false, kept: false });
      expect([text("heading"), text("why"), screen.queryByTestId("notice-text")?.textContent ?? null]).toEqual([GONE, WHY_OLD, note]);
      await w.open(74, answer, <Home />);
      expect(why()).toBe(`${GONE}. It comes back with the next update.${note ? ` ${note}` : ""}`);
      // The lowest number stays, so an older one is never taken; the next real one shows as usual.
      expect(w.ls.getItem(`cain-calendar-floor:${ID}`)).toBe(String(w.parcel.n));
    });

    test("opened every day it still goes on the third, the same one again brings nothing back, and a new one does", async () => {
      const w = await world();
      for (const h of [0, 24, 48, 71]) expect(await w.open(h, h ? OFFLINE : w.parcel)).toEqual({ shown: true, kept: true });
      expect(await w.open(73, OFFLINE)).toEqual({ shown: false, kept: false });
      expect(await w.open(74, w.parcel)).toEqual({ shown: false, kept: false });
      expect(text("why")).toBe(WHY_OLD);
      expect(await w.open(75, await w.from(75))).toEqual({ shown: true, kept: true });
    });

    test("one from the future by this clock isn't fresh either", async () => {
      const w = await world();
      expect(await w.open(0, w.parcel)).toEqual({ shown: true, kept: true });
      expect(await w.open(-30, OFFLINE)).toEqual({ shown: false, kept: false });
      expect(text("heading")).toBe(WRONG);
    }, 60_000);

    const WRONG = "This device's clock is wrong";
    test.each([["2 hours slow", -2], ["4 days fast", 96]])("a clock %s: it says the clock is wrong and what to do, never that a new copy is too old, and shows it once the clock is right", async (_, off) => {
      const w = await world();
      const wrong = () => {
        expect([text("heading"), text("why")]).toEqual([WRONG, "This device's date or time is wrong, so your calendar can't show here. Set both to automatic in its settings (on an iPhone: General, Date & Time, Set Automatically), and it shows here by itself."]);
        expect(screen.queryByTestId("notice")).toBeNull();
      };
      // From nothing, then with a copy held from when the clock was right.
      for (let i = 0; i < 2; i++) {
        expect(await w.open(off, w.parcel, <Days />, { site: 0 })).toEqual({ shown: false, kept: false });
        wrong();
        expect(await w.open(0, w.parcel)).toEqual({ shown: true, kept: true });
      }
      await w.open(off, w.parcel, <Home />, { site: 0 });
      expect(why()).toBe(`${WRONG}. Set its date and time to automatic in its settings, and your calendar shows here.`);
    }, 90_000);

    test("the browser says there is no signal while the site answers: new days take the place of the too-old line at once, with no word of a signal", async () => {
      const w = await world();
      expect(await w.open(0, w.parcel)).toEqual({ shown: true, kept: true });
      const { addEventListener, useNetInfo } = jest.requireMock("@react-native-community/netinfo") as Record<string, jest.Mock>;
      const before = useNetInfo.getMockImplementation();
      wireDevice();
      const tell = addEventListener.mock.calls[0][0] as (s: { isConnected: boolean }) => void;
      try {
        tell({ isConnected: false });
        useNetInfo.mockReturnValue({ isConnected: false });
        expect(await w.open(73, OFFLINE)).toEqual({ shown: false, kept: false });
        expect(text("heading")).toBe(GONE);
        expect(await w.open(73.01, await w.from(73))).toEqual({ shown: true, kept: true });
        expect(screen.queryByTestId("notice")).toBeNull();
      } finally {
        tell({ isConnected: true });
        useNetInfo.mockImplementation(before);
      }
    }, 60_000);

    test("opened on a copy older than the last one it showed, as when it was closed before that was saved, it asks at once", async () => {
      const w = await world();
      expect(await w.open(0, w.parcel)).toEqual({ shown: true, kept: true });
      const next = await w.from(0.01);
      w.ls.setItem(`cain-calendar-floor:${ID}`, String(next.n));
      expect(await w.open(0.012, next)).toEqual({ shown: true, kept: true });
    }, 60_000);

    test("a kept one that can't be opened, or is past its time, is no fresh answer: the site is asked at once", async () => {
      const w = await world();
      const good = await w.from(0.01);
      for (const n of [0, 1]) {
        expect(await w.open(0, w.parcel)).toEqual({ shown: true, kept: true });
        const saved = (await AsyncStorage.getItem("cain-app-cache"))!;
        const kept = n ? saved.replace(`"at":"${w.parcel.at}"`, '"at":"2020-01-05T09:00:00Z"') : saved.replace(w.parcel.iv, good.iv);
        expect(kept).not.toBe(saved);
        await AsyncStorage.setItem("cain-app-cache", kept);
        expect(await w.open(0.012, good)).toEqual({ shown: true, kept: true });
        w.ls.removeItem(`cain-calendar-floor:${ID}`);
        await AsyncStorage.clear();
      }
    }, 60_000);

    test("a clock a few minutes out is not called wrong when home has been silent for three days", async () => {
      const w = await world();
      await w.open(73, w.parcel, <Days />, { site: 72.9 });
      expect([text("heading"), text("why")]).toEqual([GONE, WHY_OLD]);
    }, 60_000);

    test("the site's time counts only from an answer nothing on the way may keep", async () => {
      const w = await world();
      await w.open(73, w.parcel, <Days />, { site: 0, cache: "max-age=60" });
      expect(text("heading")).toBe(GONE);
      await w.open(73, w.parcel, <Days />, { site: 0 });
      expect(text("heading")).toBe(WRONG);
    }, 60_000);

    test("the board alone takes the days off a device he removed: gone in the draw that hears it, and out of storage, with the site never asked", async () => {
      const w = await world();
      const draws: string[] = [];
      const Watch = () => (draws.push(`${useAnswering().phase} ${useCalendar().days ? "days" : "no days"}`), null);
      let [asked, stored] = [-1, ""];
      const then = async (client: QueryClient) => {
        const calls = () => (globalThis.fetch as jest.Mock).mock.calls.filter(([u]) => u === "/calendar").length;
        await act(async () => void (await new Promise((r) => setTimeout(r, 400))));
        expect([draws.at(-1), (await AsyncStorage.getItem("cain-app-cache"))!.includes("heycain-calendar")]).toEqual(["ready days", true]);
        const [before, from] = [calls(), draws.length];
        await act(async () => void client.setQueryData<Board>(BOARD_KEY, (b) => b && { ...b, devices: [] }));
        await flush();
        expect([...new Set(draws.slice(from))]).toEqual(["none no days"]);
        expect(client.getQueryCache().findAll({ queryKey: CALENDAR_KEY }).filter((q) => q.state.data)).toEqual([]);
        // Nothing else happens on the page: the drop itself is what saves.
        await act(async () => void (await new Promise((r) => setTimeout(r, 400))));
        [asked, stored] = [calls() - before, (await AsyncStorage.getItem("cain-app-cache"))!];
      };
      expect(await w.open(0, w.parcel, <><Watch /><Days /></>, { then })).toEqual({ shown: false, kept: false });
      expect([asked, stored.includes("heycain-calendar"), stored.includes('"queryKey":["board"]')]).toEqual([0, false, true]);
    }, 60_000);

    test("one past its time is neither opened nor kept as it comes in", async () => {
      const w = await world();
      ahead = 73 * HOUR;
      const [opens, raise] = [jest.fn(), jest.fn()];
      const got = await fetchParcel(ID, { get: () => 0, raise }, undefined, opens, async () => ({ ok: true, status: 200, json: async () => w.parcel }));
      expect([got, opens.mock.calls.length, raise.mock.calls.length]).toEqual([{ parcel: null, stopped: false, gone: { at: w.parcel.at, clock: false } }, 0, 0]);
    }, 60_000);

    test("it goes from the app's cache as that is read back, where nothing of the calendar runs", async () => {
      const w = await world();
      expect(await w.open(0, w.parcel)).toEqual({ shown: true, kept: true });
      expect((await w.open(71, OFFLINE, <Home />, { on: null })).kept).toBe(true);
      expect((await w.open(73, OFFLINE, <Home />, { on: null })).kept).toBe(false);
      // What else was saved stays.
      expect(await AsyncStorage.getItem("cain-app-cache")).toContain('"queryKey":["board"]');
    }, 60_000);

    test("one left on the screen goes when its time comes", async () => {
      const x = await start((s) => s.seal("Zebra walk", 5));
      ahead = 73 * HOUR;
      setBoard(new Date(today.getTime() + ahead));
      await act(async () => void x.client.setQueryData<Board>(BOARD_KEY, (b) => b && { ...b, devices: [...b.devices!, { id: "feedfeedfeedfeed", label: "Tablet" }] }));
      await flush();
      expect([shows("Zebra walk"), x.kept().includes("heycain-calendar")]).toEqual([false, false]);
    });
  });

  test("told it isn't a device with nothing held, it is never told it is added", async () => {
    const x = await start(async () => ({ status: 410 }));
    for (const a of [{ status: 410 }, { status: 404 }]) {
      await x.again(a);
      expect([text("heading"), /is added|on its way/.test(document.body.textContent!)]).toEqual(["Your calendar isn't here right now", false]);
    }
    await x.again(await x.s.seal("Zebra walk", 5));
    await waitFor(() => expect(shows("Zebra walk")).toBe(true), { timeout: 10_000 });
  });

  // This device was not on home's list as the page opened, and is now.
  const justAdded = async (first: Parameters<typeof start>[0]) => {
    const x = await start(first, false, true, true, { "cain-answers-enrolled": "" });
    await x.setListed(true);
    return x;
  };
  test("just added is timed by the page, never by this device's clock, and only then is it asked every few seconds", async () => {
    const real = performance.now.bind(performance);
    let later = 0;
    const page = jest.spyOn(performance, "now").mockImplementation(() => real() + later);
    try {
      const x = await justAdded(async () => ({ status: 410 }));
      const every = () => {
        const q = x.client.getQueryCache().find({ queryKey: [...CALENDAR_KEY, ID] })!;
        return (q.observers[0].options.refetchInterval as (q: unknown) => number)(q);
      };
      ahead = 40 * 86_400_000;
      await x.again({ status: 410 });
      expect([text("heading"), every()]).toEqual(["Your calendar isn't here yet", 5_000]);
      later = 4 * 60_000;
      await x.again({ status: 410 });
      expect([text("heading"), every()]).toEqual(["Your calendar isn't here right now", 30_000]);
    } finally {
      page.mockRestore();
    }
    // A plain no to a device that was on the list already is no just added.
    cleanup();
    ahead = 0;
    const y = await start(async () => ({ status: 410 }));
    expect([text("heading"), y.asked.length]).toEqual(["Your calendar isn't here right now", 1]);
  });
  test("a new key that takes the old one's place is just added too: nothing is sealed to it yet, so it waits and asks every few seconds", async () => {
    const box = await makeBoxPair();
    const waits: StoredDevice = { id: "b".repeat(32), pair: box, box, credential: "Y3JlZC0y", code: "654 321", made: today.toISOString() };
    const x = await start((s) => s.seal("Zebra walk", 5), true, true, true, {}, undefined, undefined, waits);
    expect(shows("Zebra walk")).toBe(true);
    x.answer.now = { status: 410 };
    // A list that is short for a moment doesn't say this device was removed.
    await x.setListed(false);
    expect(document.body.textContent).not.toMatch(/was removed/);
    await x.setListed(true);
    await act(async () => void x.client.setQueryData<Board>(BOARD_KEY, (b) => b && { ...b, devices: [...b.devices!, { id: waits.id, label: "Chrome on Windows" }] }));
    await flush();
    const q = x.client.getQueryCache().find({ queryKey: [...CALENDAR_KEY, waits.id] })!;
    await waitFor(() => expect(q.state.fetchStatus).toBe("idle"));
    expect(x.asked.at(-1)![1]).toEqual({ [DEVICE_HEADER]: waits.id });
    expect([text("heading"), (q.observers[0].options.refetchInterval as (q: unknown) => number)(q)]).toEqual(["Your calendar isn't here yet", 5_000]);
  });

  test("a newer one another tab took counts from the next draw: the one here is hidden and the site is asked, each time", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const mine = `cain-calendar-floor:${ID}`;
    for (const n of [6, 7]) {
      const asked = x.asked.length;
      x.answer.now = await x.s.seal("Zebra run", n);
      await act(async () => {
        x.ls.setItem(mine, String(today.getTime() + n));
        x.client.setQueryData<Board>(BOARD_KEY, (b) => b && { ...b, devices: [...b.devices!, { id: `${n}`.repeat(16), label: "Tablet" }] });
      });
      await flush();
      await waitFor(() => expect([shows("Zebra run"), x.asked.length]).toEqual([true, asked + 1]), { timeout: 4_000 });
    }
  });

  test.each([["the site says so", { status: 410 }], ["it comes sealed for another device", null]])("just added while another device has days (%s): it says the calendar is coming, never that it couldn't be opened, asks again soon, and shows it", async (_, says) => {
    const x = await justAdded(async (s) => says ?? (await s.seal("Zebra walk", 5, 1, "feedfeedfeedfeed")));
    expect([text("heading"), text("why"), screen.queryByTestId("notice")]).toEqual(["Your calendar isn't here yet", "This device was just added. Your calendar comes in a minute or two.", null]);
    x.answer.now = await x.s.seal("Zebra run", 6);
    await waitFor(() => expect(shows("Zebra run")).toBe(true), { timeout: 8_000 });
    // One it opened, then one that isn't for it: that is not just added.
    await x.again(await x.s.seal("Zebra trot", 7, 0, "feedfeedfeedfeed"));
    expect([shows("Zebra run"), text("heading")]).toEqual([false, "Your calendar isn't here right now"]);
  }, 60_000);

  test("a board with no key of home's asks for nothing, says it waits on home, and with no board it only isn't here", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5), true, true, false);
    expect([text("heading"), text("why")]).toEqual(["Your calendar isn't here right now", "Home hasn't sent what this device needs to open your calendar. It's checked again by itself."]);
    expect([x.asked.length, screen.queryByTestId("notice")]).toEqual([0, null]);
    await act(async () => void x.client.getQueryCache().find({ queryKey: BOARD_KEY })!.setState({ data: undefined, status: "pending" }));
    await flush();
    expect([text("heading"), text("why")]).toEqual(["Your calendar isn't here right now", "It shows here once the site has loaded."]);
    // Nothing asks for the calendar then, so no retry is promised.
    expect([screen.queryByTestId("notice"), /tried again|checked again/.test(document.body.textContent!), x.asked.length]).toEqual([null, false, 0]);
  });

  // What a service worker reads with nobody at the site (src/device.ts): beside this device's keys, in their store.
  test("the service worker's copy is written once a parcel opens here: sealed, with home's key and this device's id", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const first = (x.client.getQueryData([...CALENDAR_KEY, ID]) as { parcel: { n: number } }).parcel;
    await waitFor(async () => expect(await x.copy()).toEqual({ device: ID, inbox: x.s.inbox, parcel: first }));
    expect(JSON.stringify(await x.copy())).not.toContain("Zebra");
    // An older one, one that doesn't open and no answer change nothing; a newer takes its place.
    const other = await sealer();
    for (const a of [await x.s.seal("Old thing", 4, 30), await other.seal("Not mine", 9), { status: 404 }, { status: 500 }]) {
      await x.again(a);
      expect((await x.copy())?.parcel?.n).toBe(first.n);
    }
    await x.again(await x.s.seal("Fresh thing", 8, 0));
    await waitFor(async () => expect((await x.copy())?.parcel?.n).toBe(today.getTime() + 8));
  });

  test("the service worker's copy never goes back to an older parcel, whoever writes it, and is another device's no longer", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    await waitFor(async () => expect(await x.copy()).not.toBeNull());
    const got = (await x.copy())!, held = { ...got, parcel: got.parcel! };
    const older = await x.s.seal("Old thing", 4, 30);
    await keepCalendar(x.idb, { ...held, parcel: older });
    await keepCalendar(x.idb, { ...held, parcel: { ...held.parcel } });
    expect(await x.copy()).toEqual(held);
    // Not a parcel, or no key of home's: nothing is written.
    await keepCalendar(x.idb, like({ ...held, parcel: { n: held.parcel.n + 9 } }));
    await keepCalendar(x.idb, { ...held, inbox: "", parcel: await x.s.seal("Zebra run", 7) });
    expect(await x.copy()).toEqual(held);
    // Another device set up in this browser: its own, even an older one, replaces what the last left.
    await keepCalendar(x.idb, { device: "feedfeedfeedfeed", inbox: held.inbox, parcel: older });
    expect(await x.copy()).toEqual({ device: "feedfeedfeedfeed", inbox: held.inbox, parcel: older });
    // Kept for one device only: every other's goes.
    await dropCalendar(x.idb, "feedfeedfeedfeed");
    expect(await x.copy()).not.toBeNull();
    await dropCalendar(x.idb, ID);
    expect(await x.copy()).toBeNull();
  });

  test("the service worker's copy is wiped with the app's: told it isn't a device, off his list, and when set-up starts over", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    await waitFor(async () => expect(await x.copy()).not.toBeNull());
    await x.again({ status: 410 });
    await waitFor(async () => expect(await x.copy()).toBeNull());
    await x.again(await x.s.seal("Zebra run", 6));
    await waitFor(async () => expect((await x.copy())?.parcel?.n).toBe(today.getTime() + 6));
    await x.setListed(false);
    await waitFor(async () => expect(await x.copy()).toBeNull());
    await x.setListed(true);
    await x.again(await x.s.seal("Zebra trot", 7, 0));
    await waitFor(async () => expect(await x.copy()).not.toBeNull());
    act(() => x.startOver());
    await waitFor(async () => expect(await x.copy()).toBeNull());
    // One an earlier set-up left, for a device this isn't, goes as soon as this one is ready.
    cleanup();
    const left = new Map<string, unknown>([["calendar", { device: "feedfeedfeedfeed", inbox: x.s.inbox, parcel: await x.s.seal("Not mine", 3) }]]);
    const y = await start(async () => ({ status: 404 }), true, true, true, {}, undefined, left);
    await waitFor(async () => expect(await y.copy()).toBeNull());
    expect(left.size).toBe(0);
  });

  test("the lowest number taken is this device's alone, and goes when set-up starts over", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    const mine = `cain-calendar-floor:${ID}`;
    expect(x.ls.getItem(mine)).toBe(String(today.getTime() + 5));
    expect([...Array(x.ls.length).keys()].map((i) => x.ls.key(i)).filter((k) => k!.includes("floor"))).toEqual([mine]);
    await act(async () => x.startOver());
    await waitFor(() => expect(x.ls.getItem(mine)).toBeNull());
    // One left by another set-up holds nothing back.
    cleanup();
    const y = await start((s) => s.seal("Zebra run", 5), true, true, true, { "cain-calendar-floor:feedfeedfeedfeed": String(today.getTime() + 99) });
    expect([shows("Zebra run"), y.ls.getItem(mine)]).toEqual([true, String(today.getTime() + 5)]);
  });

  test("the lowest number an earlier version kept holds for this device: a copy under it stays hidden, until a newer one comes", async () => {
    const [plain, mine] = ["cain-calendar-floor", `cain-calendar-floor:${ID}`];
    const n = (k: number) => String(today.getTime() + k);
    // It opens with no answer from the site, on the copy it holds.
    let four: unknown;
    const x = await start(async (s) => ((four = await s.seal("Zebra walk", 4)), { status: 500 }), true, true, true, { [plain]: n(5) }, () => ({ parcel: four, stopped: false }));
    expect([shows("Zebra walk"), text("heading"), text("why")]).toEqual([false, "Your calendar isn't here right now", "It shows here as soon as it comes."]);
    expect([x.ls.getItem(plain), x.ls.getItem(mine)]).toEqual([null, n(5)]);
    await x.again(four);
    expect(shows("Zebra walk")).toBe(false);
    await x.again(await x.s.seal("Zebra run", 6));
    await waitFor(() => expect(shows("Zebra run")).toBe(true), { timeout: 10_000 });
    // Starting over leaves neither, so the next set-up begins clean.
    x.ls.setItem(plain, n(9));
    await act(async () => x.startOver());
    await waitFor(() => expect([x.ls.getItem(plain), x.ls.getItem(mine)]).toEqual([null, null]));
    // The higher of the two holds, and with no device here the old one is left alone.
    cleanup();
    const y = await start((s) => s.seal("Zebra trot", 7), true, true, true, { [plain]: n(3), [mine]: n(6) });
    expect([y.ls.getItem(plain), y.ls.getItem(mine), shows("Zebra trot")]).toEqual([null, n(7), true]);
    cleanup();
    const z = await start((s) => s.seal("Zebra trot", 7), false, false, true, { [plain]: n(5) });
    expect([...Array(z.ls.length).keys()].map((k) => z.ls.key(k)).filter((k) => k!.includes("floor"))).toEqual([plain]);
  });
});

const like = <T,>(v: unknown): T => v as T;
// A small IndexedDB stand-in, as in talk.test.ts: one store, transactions one at a time in the order they were made.
function fakeIdb(data = new Map<string, unknown>()): IDBFactory {
  let chain: Promise<void> = Promise.resolve();
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  type Req = { result: unknown; onsuccess: null | (() => void) };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    close: () => undefined,
    transaction() {
      const t = { oncomplete: null as null | (() => void), onerror: null, onabort: null, error: null, objectStore: () => store };
      const queue: (() => void)[] = [];
      const op = (f: () => unknown): Req => {
        const q: Req = { result: undefined, onsuccess: null };
        queue.push(() => {
          q.result = f();
          q.onsuccess?.();
        });
        return q;
      };
      const store = { get: (k: string) => op(() => data.get(k)), put: (v: unknown, k: string) => op(() => void data.set(k, v)), delete: (k: string) => op(() => void data.delete(k)) };
      const prev = chain;
      chain = (async () => {
        await prev;
        await tick();
        while (queue.length) {
          queue.shift()!();
          await tick();
        }
        t.oncomplete?.();
      })();
      return t;
    },
  };
  return like<IDBFactory>({
    open() {
      const r = { result: db, onupgradeneeded: null, onsuccess: null as null | (() => void), onerror: null };
      setTimeout(() => r.onsuccess?.(), 0);
      return r;
    },
  });
}

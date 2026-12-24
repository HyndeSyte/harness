import { QueryClient, QueryClientProvider, dehydrate } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { Linking } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { DEVICE_HEADER, daysProblem, momentOf, sealCalendar, type DayEvent, type DaysAhead } from "../../shared/calendar";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { AnsweringProvider, type WebEnv } from "../src/answering";
import { awayLine, clash, dayCount, dayOf, directions, entries, eventWhen, homeRow, isStreet, leaveLine, missing, nextOf, times, todayAt, weekHeading, weekOf, workLine } from "../src/calendar";
import { CALENDAR_KEY, CalendarContext, CALENDAR_OFF, type Calendar } from "../src/calendar-live";
import { BOARD_KEY, persistOptions, type BoardState } from "../src/data";
import type { StoredDevice } from "../src/device";
import { makeDays, makeFixture } from "../src/dev/fixture";
import { toBoard, type Board } from "../src/snapshot";

// His calendar on the site: what a parcel becomes on the page and on Home, what each fault says, and that this
// device keeps only the sealed copy, takes only a newer one, and drops it when it is removed.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), usePathname: () => "/days", Redirect: () => null }));
let mockWidth = 390;
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));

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
const setBoard = (at: Date, board = toBoard(makeFixture(at))) => (mockState = { board, condition: "ready", reason: null, refreshing: false, now: at, refresh: async () => {} });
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
  mockPush.mockClear();
});

const at = (day: number, h: number, m = 0) => momentOf(new Date(2027, 0, day, h, m).getTime());
const ev = (k: string, s: string, e: string, over: Partial<DayEvent> = {}): DayEvent => ({ k, t: `Thing ${k}`, s, e, c: "me", ...over });
const made = momentOf(now.getTime() - 60_000);
const daysOf = (events: DayEvent[], over: Partial<DaysAhead> = {}): DaysAhead => {
  const d: DaysAhead = { v: 1, made, tz: "UTC", from: "2027-01-05", to: "2027-02-15", read: { me: made, family: made, work: null }, events: [...events].sort((a, b) => (`${a.s}\n${a.k}` < `${b.s}\n${b.k}` ? -1 : 1)), work: [], ...over };
  expect(daysProblem(d)).toBeNull();
  return d;
};

describe("a parcel as days", () => {
  test("a drive folds into its event, there and back; one whose event isn't here keeps its own line", () => {
    const d = daysOf([
      ev("dentist", at(5, 10, 30), at(5, 11)), ev("there", at(5, 10, 5), at(5, 10, 30), { c: "drive", o: "dentist" }), ev("back", at(5, 11), at(5, 11, 25), { c: "drive", o: "dentist" }),
      ev("lost", at(5, 15), at(5, 15, 20), { c: "drive", o: "gone" }),
    ]);
    const all = entries(d);
    expect(all.map((e) => e.k)).toEqual(["dentist", "lost"]);
    expect([all[0].leave, all[0].back]).toEqual([Date.parse(at(5, 10, 5)), Date.parse(at(5, 11, 25))]);
  });

  test("an all-day event is on each day it names and no other; one past midnight is on both; one ending at midnight on one", () => {
    const d = daysOf([ev("trip", "2027-01-06", "2027-01-08", { c: "family" }), ev("night", at(5, 22), at(6, 2)), ev("late", at(6, 22), at(7, 0))]);
    expect([5, 6, 7, 8].map((n) => dayOf(d, entries(d), `2027-01-0${n}`)!.list.map((e) => e.k))).toEqual([["night"], ["trip", "night", "late"], ["trip"], []]);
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
    const line = (h: string) => `Times are on this device's clock. Home is ${h}.`;
    expect(["America/New_York", "UTC", "Asia/Tokyo", "Europe/Paris", "Asia/Kolkata"].map((tz) => awayLine({ ...d, tz }, night))).toEqual([line("5 hours behind"), null, line("9 hours ahead"), line("an hour ahead"), line("5.5 hours ahead")]);
    // The day the clocks go back has 25 hours.
    const fall = dayOf({ ...d, from: "2027-11-01", to: "2027-11-30" }, [], "2027-11-07")!;
    expect((fall.to - fall.from) / 3_600_000).toBe(25);
  });

  test("work is a line for each busy stretch, joined where it touches, in the day's order and nobody's event", () => {
    const d = daysOf([ev("lunch", at(5, 12, 30), at(5, 13))], { read: { me: made, family: made, work: made }, work: [[at(5, 9), at(5, 10)], [at(5, 10), at(5, 12)], [at(5, 13), at(5, 14)]] });
    const day = dayOf(d, entries(d), "2027-01-05")!;
    expect(day.list.map((e) => [e.title, ...times(e, day)])).toEqual([["Work", "9:00 AM", "to 12:00 PM"], ["Thing lunch", "12:30 PM", "to 1:00"], ["Work", "1:00 PM", "to 2:00"]]);
    expect(missing(d)).toEqual([]);
  });

  test("the week's title counts events and never work; an empty one claims no more than it knows", () => {
    const say = (d: DaysAhead) => weekHeading(d, weekOf(d, entries(d), now));
    const work = { read: { me: made, family: made, work: made }, work: [[at(6, 9), at(6, 10)]] as [string, string][] };
    expect(say(daysOf([ev("a", at(5, 9), at(5, 10)), ev("t", "2027-01-06", "2027-01-08")], work))).toBe("Two things this week");
    expect(say(daysOf([], work))).toBe("Only work this week");
    expect(say(daysOf([]))).toBe("Nothing at a set time this week");
    expect(say(daysOf([], { read: { me: made, family: null, work: null } }))).toBe("Nothing here at a set time this week");
    // A week the copy doesn't reach the end of is only as long as it holds.
    const short = daysOf([], { ...work, to: "2027-01-07" });
    expect(weekOf(short, entries(short), now).map(workLine)).toEqual([null, "Work from 9:00 AM to 10:00 AM", null]);
  });

  const one = (events: DayEvent[], over: Partial<DaysAhead> = {}) => {
    const d = daysOf(events, over);
    return dayOf(d, entries(d), "2027-01-05")!;
  };
  test("a time says its half of the day, and an end says it only when it changes", () => {
    const day = one([ev("trip", "2027-01-04", "2027-01-07"), ev("a", at(4, 23), at(5, 1)), ev("b", at(5, 9), at(5, 9)), ev("c", at(5, 10, 30), at(5, 11, 15)), ev("d", at(5, 11), at(5, 13)), ev("e", at(5, 22), at(6, 1))]);
    expect(day.list.map((e) => times(e, day))).toEqual([["All day", null], ["Until 1:00 AM", null], ["9:00 AM", null], ["10:30 AM", "to 11:15"], ["11:00 AM", "to 1:00 PM"], ["10:00 PM", "to 1:00 AM"]]);
  });

  test("two of his things that overlap say so on the later one, the drive to it counted; the family's own don't", () => {
    const day = one([
      ev("a", at(5, 9), at(5, 10), { t: "Vet" }), ev("b", at(5, 9, 30), at(5, 10, 30), { t: "Call" }), ev("c", at(5, 10, 45), at(5, 11), { t: "Pickup", c: "family" }), ev("there", at(5, 10, 20), at(5, 10, 45), { c: "drive", o: "c" }),
      ev("d", at(5, 10, 50), at(5, 12), { t: "Her lunch", c: "family" }), ev("e", at(5, 11), at(5, 12), { t: "Piano" }),
    ]);
    expect(day.list.map((e) => [e.title, clash(e, day)])).toEqual([["Vet", null], ["Call", "Starts before Vet ends"], ["Pickup", "Time to leave is before Call ends"], ["Her lunch", null], ["Piano", null]]);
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
    expect([say(10, 4), say(10, 5), say(10, 29), say(10, 30), leaveLine(day.list[0], null)]).toEqual(["Leave by 10:05 AM", "Time to leave was 10:05 AM", "Time to leave was 10:05 AM", null, "Leave by 10:05 AM"]);
  });
});

describe("Home's row", () => {
  const events = [
    ev("dentist", at(5, 10, 30), at(5, 11), { t: "Dentist" }), ev("there", at(5, 10, 5), at(5, 10, 30), { c: "drive", o: "dentist" }), ev("call", at(5, 10, 45), at(5, 11, 30), { t: "Call" }),
    ev("hers", at(5, 14), at(5, 15), { t: "Her lunch", c: "family" }), ev("choir", at(5, 19), at(5, 20), { t: "Choir" }), ev("flight", at(6, 6), at(6, 8), { t: "Flight" }), ev("ride", at(6, 4), at(6, 6), { c: "drive", o: "flight" }),
  ];
  const say = (h: number, m = 0, d = daysOf(events)) => {
    const n = at(5, h, m);
    return homeRow({ state: "open", reason: null, offline: false, days: { ...d, made: n, read: { me: n, family: n, work: d.read.work && n } } }, new Date(2027, 0, 5, h, m));
  };
  test("what he is due at, when to leave, what follows, how many more, and its age", () => {
    expect(say(9)).toEqual({ title: "Next: Dentist, 10:30 AM", strong: "Leave by 10:05 AM", line: "Then Call at 10:45 AM. Starts before Dentist ends. 2 more today. As of 9:00 AM." });
    expect(say(10, 10)!.strong).toBe("Time to leave was 10:05 AM");
    expect(say(10, 40)).toEqual({ title: "Now: Dentist, until 11:00 AM", strong: null, line: "Then Call at 10:45 AM. Starts before Dentist ends. 2 more today. As of 10:40 AM." });
    expect(say(12)).toEqual({ title: "Next: Choir, 7:00 PM", strong: null, line: "1 more today. As of 12:00 PM." });
  });
  test("with nothing left it is tomorrow's first and its drive; an empty day never reads as free", () => {
    expect(say(21)).toEqual({ title: "Tomorrow: Flight at 6:00 AM", strong: "Leave by 4:00 AM", line: "Work times aren't here yet. As of 9:00 PM." });
    expect(say(9, 0, daysOf([]))).toEqual({ title: "Nothing at a set time today", strong: null, line: "Work times aren't here yet. As of 9:00 AM." });
    expect(say(9, 0, daysOf([ev("trip", "2027-01-04", "2027-01-08", { t: "Lake trip" })]))!.title).toBe("All day: Lake trip");
    expect(say(9, 0, daysOf([], { read: { me: made, family: made, work: made }, work: [[at(5, 9, 30), at(5, 17)]] }))!.title).toBe("Next: Work, 9:30 AM");
  });
  test("past an hour old, or with today not in it, it names nothing and says so", () => {
    const row = (now: Date, over = {}) => homeRow({ state: "open", reason: null, offline: false, days: daysOf(events, over) }, now);
    expect(row(new Date(2027, 0, 5, 10, 0))).toEqual({ title: "Your calendar", strong: null, line: "As of 8:59 AM. Changes since may be missing." });
    expect(row(new Date(2027, 0, 6, 10, 0), { to: "2027-01-06" })!.line).toBe("As of yesterday at 8:59 AM. It may be wrong about today.");
    expect(row(new Date(2027, 0, 9, 10, 0), { to: "2027-01-06" })!.title).toBe("Your calendar");
  });
  test("it opens the calendar, and with none here says why", () => {
    show(daysOf(events), {}, now, <Home />);
    expect(label("calendar-row")).toBe("Calendar. Next: Dentist, 10:30 AM. Leave by 10:05 AM. Then Call at 10:45 AM. Starts before Dentist ends. 2 more today. As of 8:59 AM.");
    tap("calendar-row");
    expect(mockPush).toHaveBeenCalledWith("/days");
    const add = "Your calendarAdd this device to see it here.";
    for (const [state, reason, says] of [
      ["off", null, null], ["opening", null, null], ["add", null, add], ["removed", null, add],
      ["none", "slow", "Your calendarThe site is taking too long to answer. It's tried again every few minutes."],
      ["nokey", null, "Your calendarThis device couldn't finish setting up for your calendar. It tries again each time the site opens."],
      ["stopped", null, "Your calendarThis device can't get your calendar right now. Checking whether it's still one of your devices."],
    ] as const) {
      cleanup();
      show(null, { state, reason }, now, <Home />);
      expect(screen.queryByTestId("calendar-row")?.textContent ?? null).toBe(says);
    }
  });
});

describe("the page", () => {
  test("today: what is over is folded, the next is raised, Family is the only pill, and no work times is said once", () => {
    show(makeDays(now));
    expect(text("heading")).toBe("Dentist at 10:30 AM");
    expect(text("sub")).toBe("Tuesday, January 5 · as of 8:56 AM");
    expect(screen.getAllByTestId("missing").map((n) => n.textContent)).toEqual(["Work times aren't here yet."]);
    expect(text("done")).toBe("2 earlier today");
    expect(screen.queryByText("Feed the hens")).toBeNull();
    tap("done");
    expect(screen.getByText("Feed the hens")).toBeTruthy();
    expect(screen.getAllByText("Leave by 10:05 AM")).toHaveLength(1);
    expect(screen.queryByText("Drive")).toBeNull();
    const words = document.body.textContent!;
    expect(words).not.toMatch(/\bfree\b|\bYou\b|Talk to Cain|Move it/i);
    expect([text("sec-today"), text("sec-tomorrow")]).toEqual(["Today", "Tomorrow"]);
  });

  test("a screen reader hears each line once and whole", () => {
    show(makeDays(now));
    const said = screen.getAllByTestId(/^event-/).map((n) => n.getAttribute("aria-label"));
    expect(said).toContain("Next. 10:30 AM to 11:15, Dentist. Leave by 10:05 AM. Mill House Dental, 12 Mill Lane, Appleford");
    expect(said).toContain("3:15 PM to 3:45, Pickup. Family. Maple School");
    // Everything else in a line is hidden from it.
    for (const row of screen.getAllByTestId(/^event-/)) for (const el of row.querySelectorAll("*")) if ([...el.childNodes].some((n) => n.nodeType === 3)) expect(el.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  test("the week: each day one control, a full one cut with its count, an empty one said; a day opens and comes back", () => {
    show(makeDays(now));
    expect(screen.getAllByRole("tab").map((t) => [t.textContent, t.getAttribute("aria-selected")])).toEqual([["Today", "true"], ["Week", "false"]]);
    tap("view-week");
    expect(screen.getByTestId("view-week").getAttribute("aria-selected")).toBe("true");
    expect([text("heading"), text("sub")]).toEqual(["Busy Friday", "January 5 to 11 · as of 8:56 AM"]);
    expect(screen.getAllByTestId(/^day-\d+$/)).toHaveLength(7);
    expect(text("day-8")).toContain("7 more");
    expect(text("day-8")).toContain("8:00 AM  Farrier");
    expect(label("day-9")).toBe("Saturday, January 9. Nothing at a set time");
    expect(label("day-6")).toBe("Wednesday, January 6. Two things. 8:00 AM to 9:00, PT. Room 4. 6:00 PM to 7:00, Parents' evening. Family. Maple School");
    tap("day-8");
    expect(text("heading")).toBe("Friday, January 8");
    expect(document.activeElement).toBe(screen.getByTestId("all-week"));
    expect(screen.getAllByTestId(/^event-/)).toHaveLength(10);
    tap("all-week");
    expect(document.activeElement).toBe(screen.getByTestId("day-8"));
  });

  test("a day in the week says its work in one line and that things overlap; an old copy's week is titled by its age", () => {
    const d = daysOf([ev("a", at(6, 9), at(6, 10)), ev("b", at(6, 9, 30), at(6, 11))], { read: { me: made, family: made, work: made }, work: [[at(6, 13), at(6, 14)], [at(6, 15), at(6, 17)], [at(7, 9), at(7, 12)]] });
    show(d);
    tap("view-week");
    expect(text("heading")).toBe("Two things this week");
    expect(text("day-6")).toMatch(/Some overlap.*Work, two times from 1:00 PM to 5:00 PM$/);
    expect(text("day-7")).toBe("Thu7Work from 9:00 AM to 12:00 PM");
    cleanup();
    show(d, {}, new Date(now.getTime() + 2 * 3_600_000));
    tap("view-week");
    expect(text("heading")).toBe("Your calendar, as of 8:59 AM");
  });

  test("a desktop puts tomorrow beside today and the week's days side by side", () => {
    mockWidth = 1400;
    show(makeDays(now));
    expect(getComputedStyle(screen.getByTestId("column")).maxWidth).toBe("1120px");
    expect(text("sec-tomorrow")).toBe("Tomorrow");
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

  test("something that lasts days says which day this is", () => {
    const d = daysOf([ev("trip", "2027-01-04", "2027-01-08", { t: "Lake trip" }), ev("one", "2027-01-05", "2027-01-06")]);
    const day = dayOf(d, entries(d), "2027-01-05")!;
    expect(day.list.map((e) => dayCount(e, day))).toEqual(["Day 2 of 4", null]);
    show(d);
    expect(screen.getAllByTestId("event-trip").map((n) => n.getAttribute("aria-label"))).toEqual(["All day, Lake trip. Day 2 of 4", "All day, Lake trip. Day 3 of 4"]);
  });

  test("an event opens its own sheet: when, the drive, where, and Directions only for a street; it offers no change", () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
    show(makeDays(now));
    const row = (t: RegExp) => screen.getAllByTestId(/^event-/).find((n) => t.test(n.textContent!))!;
    act(() => void fireEvent.click(row(/Dentist/)));
    expect(text("event-when")).toBe("Tuesday, January 5, 10:30 AM to 11:15 AM");
    expect(text("event-sheet")).toContain("Leave by 10:05 AM");
    expect(text("event-sheet")).toContain("Other people are on it.");
    expect(label("directions")).toBe("Directions to Mill House Dental, 12 Mill Lane, Appleford");
    tap("directions");
    expect(open).toHaveBeenCalledWith(directions("Mill House Dental, 12 Mill Lane, Appleford"));
    expect(text("sheet")).not.toMatch(/Cain|change|move/i);
    tap("sheet-close");
    act(() => void fireEvent.click(row(/Lunch/)));
    expect(screen.queryByTestId("directions")).toBeNull();
    open.mockRestore();
  });

  test("a sheet left open follows the newest copy, and says when its event is gone", () => {
    const at10 = ev("a", at(5, 10), at(5, 11), { t: "Vet" });
    const el = (d: DaysAhead) => <CalendarContext.Provider value={{ ...CALENDAR_OFF, state: "open", days: d }}>{page(<Days />)}</CalendarContext.Provider>;
    setBoard(now);
    const x = render(el(daysOf([at10])));
    tap("event-a");
    x.rerender(el(daysOf([{ ...at10, s: at(5, 12), e: at(5, 13) }])));
    expect(text("event-when")).toBe("Tuesday, January 5, 12:00 PM to 1:00 PM");
    x.rerender(el(daysOf([])));
    expect(text("event-sheet")).toContain("This isn't on your calendar any more.");
  });

  test("when, in full: across midnight, a moment, a day, several days; and which places are a street", () => {
    const d = daysOf([ev("a", at(5, 22), at(6, 1)), ev("b", at(5, 9), at(5, 9)), ev("c", "2027-01-05", "2027-01-06"), ev("d", "2027-01-05", "2027-01-08")]);
    const say = Object.fromEntries(entries(d).map((e) => [e.k, eventWhen(e)]));
    expect(say).toEqual({ a: "Tuesday, January 5, 10:00 PM to Wednesday, January 6, 1:00 AM", b: "Tuesday, January 5, 9:00 AM", c: "Tuesday, January 5, all day", d: "Tuesday, January 5 to Thursday, January 7" });
    expect(["12 Mill Lane, Appleford", "Mill House Dental, 12 Mill Lane, Appleford", "Pool, 221B Weir Rd"].map(isStreet)).toEqual([true, true, true]);
    expect([null, "Maple School", "Room 4", "Appleford", "https://video.example/j/123 abc", "Zoom 555"].map(isStreet)).toEqual([false, false, false, false, false, false]);
    expect(directions("1 A&B St")).toBe("https://maps.apple.com/?daddr=1%20A%26B%20St");
  });

  test("a line on now says so, and an old copy calls nothing now, next or over", () => {
    const d = daysOf([ev("a", at(5, 8), at(5, 8, 30)), ev("b", at(5, 8, 45), at(5, 9, 30)), ev("c", at(5, 10), at(5, 11))]);
    show(d);
    expect(text("heading")).toBe("Thing b until 9:30 AM");
    expect(text("event-b")).toContain("Now");
    cleanup();
    show(d, {}, new Date(now.getTime() + 60 * 60_000));
    expect(text("heading")).toBe("Your calendar, as of 8:59 AM");
    expect(screen.queryByTestId("done")).toBeNull();
    expect(document.body.textContent).not.toMatch(/\bNow\b|\bNext\b/);
  });

  test("what the sender couldn't place is a line of its day like any other, so the day never reads as empty", () => {
    show(daysOf([ev("x", "2027-01-05", "2027-01-06", { t: "Something here couldn't be shown" })]));
    expect(text("heading")).toBe("All day: Something here couldn't be shown");
    expect(document.body.textContent).not.toMatch(/Nothing at a set time today/);
  });

  test("large text puts the time over the title and cuts no place short", () => {
    setBoard(now);
    render(<FontScale.Provider value={1.4}><CalendarContext.Provider value={{ ...CALENDAR_OFF, state: "open", days: makeDays(now) }}>{page(<Days />)}</CalendarContext.Provider></FontScale.Provider>);
    for (const row of screen.getAllByTestId(/^event-/)) expect(getComputedStyle(row).flexDirection).toBe("column");
  });

  test("every control is at least 44 points tall", () => {
    show(makeDays(now));
    for (const el of [...screen.getAllByRole("tab"), ...screen.getAllByTestId(/^(event-|done|update)/)]) expect(parseFloat(getComputedStyle(el).minHeight)).toBeGreaterThanOrEqual(44);
  });

  // Whatever is known of the day, never that it is empty of everything: work may not be in it.
  test.each<[string, DayEvent[], Partial<DaysAhead>, string]>([
    ["nothing, work never read", [ev("pt", at(6, 8), at(6, 9), { t: "PT" })], {}, "Nothing at a set time today"],
    ["nothing, work read long ago", [], { read: { me: made, family: made, work: at(5, 1) } }, "Nothing at a set time today"],
    ["nothing but work", [], { read: { me: made, family: made, work: made }, work: [[at(5, 9, 30), at(5, 17)]] }, "Work at 9:30 AM"],
    ["his own calendar not read", [], { read: { me: null, family: made, work: made } }, "Nothing here at a set time today"],
    ["only the family's own left", [ev("a", at(5, 8), at(5, 8, 30)), ev("b", at(5, 15), at(5, 16), { c: "family" })], {}, "Only Family events left today"],
    ["all over, and tomorrow starts early", [ev("a", at(5, 8), at(5, 8, 30)), ev("b", at(6, 6), at(6, 7), { t: "Flight" })], {}, "Tomorrow: Flight at 6:00 AM"],
    ["all over, nothing tomorrow", [ev("a", at(5, 8), at(5, 8, 30))], {}, "Nothing else at a set time today"],
    ["two things all day", [ev("a", "2027-01-05", "2027-01-06"), ev("b", "2027-01-04", "2027-01-07")], {}, "Two things all day"],
  ])("a quiet day: %s", (_n, events, over, says) => {
    show(daysOf(events, over));
    expect(text("heading")).toBe(says);
    const words = document.body.textContent!;
    expect(words).not.toMatch(/on your calendar|\bfree\b/i);
    if (over.read?.work !== made) expect(words).toMatch(/Work times aren't/);
  });

  test("away from home the page says whose clock its times are on", () => {
    show(daysOf([], { tz: "America/New_York" }));
    expect(screen.getAllByTestId("missing").map((n) => n.textContent)).toContain("Times are on this device's clock. Home is 5 hours behind.");
  });

  const again = "It's tried again every few minutes.";
  test.each<[string, Partial<Calendar>, number, string, string | null]>([
    ["no signal", { offline: true }, 5, `No signal. This is from 8:59 AM. ${again}`, "retry"],
    ["signed out", { reason: "signin" }, 5, "Your sign-in ran out. This is from 8:59 AM.", "sign-in"],
    ["slow", { reason: "slow" }, 5, `The site is taking too long to answer. This is from 8:59 AM. ${again}`, "retry"],
    ["refused", { reason: "notallowed" }, 5, `The site didn't let this device's request through. This is from 8:59 AM. ${again}`, "retry"],
    ["one that didn't open", { reason: "unverified" }, 5, `A new update came but couldn't be opened. This is from 8:59 AM. ${again}`, "retry"],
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

  test.each<[Calendar["state"], Calendar["reason"], string, string, string | null]>([
    ["removed", null, "Your calendar isn't on this device", "This device was removed, so your calendar was cleared from it.", null],
    ["nokey", null, "Your calendar isn't on this device", "This device couldn't finish setting up for your calendar. It tries again each time the site opens.", null],
    ["stopped", null, "Your calendar isn't here right now", "This device can't get your calendar right now. Checking whether it's still one of your devices.", null],
    ["none", null, "Your calendar isn't here right now", "It shows here as soon as it comes.", `Your calendar hasn't come yet. ${again}`],
    ["none", "slow", "Your calendar isn't here right now", "It shows here as soon as it comes.", `The site is taking too long to answer. ${again}`],
    ["none", "unverified", "Your calendar isn't here right now", "It shows here as soon as it comes.", `A new update came but couldn't be opened. ${again}`],
  ])("with none to show (%s, %s) the page says why", (state, reason, heading, why, note) => {
    show(null, { state, reason });
    expect([text("heading"), text("why"), screen.queryByTestId("notice-text")?.textContent ?? null]).toEqual([heading, why, note]);
  });
});

// The real parts together: this device's keys, the board's device list, the fetch, the sealed copy.
describe("this device's copy", () => {
  const flush = () => act(async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5)); });
  const ID = "0123456789abcdef";
  const today = new Date();
  const real = globalThis.fetch;
  afterEach(() => void (globalThis.fetch = real));
  const create = jest.fn(async () => null);
  beforeEach(() => void create.mockClear());
  async function start(first: (seal: Awaited<ReturnType<typeof sealer>>) => Promise<Response | unknown>, listed = true, has = true) {
    const s = await sealer();
    const board = (on: boolean): Board => ({ ...toBoard(makeFixture(today)), answers: [], devices: on ? [{ id: ID, label: "Phone" }] : [], talk: { inbox: s.inbox, thread: [] } }) as Board;
    setBoard(today, board(listed));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(BOARD_KEY, board(listed));
    const answer = { now: await first(s) };
    const asked: [string, Record<string, string>][] = [];
    globalThis.fetch = jest.fn(async (url: string, init: { headers: Record<string, string> }) => {
      if (url !== "/calendar") throw new Error("no board");
      asked.push([url, init.headers]);
      const a = answer.now as { status?: number };
      return { ok: !a.status, status: a.status ?? 200, type: "basic", redirected: false, json: async () => a };
    }) as never;
    const m = new Map(has ? [["cain-answers-enrolled", ID]] : []);
    const ls: Storage = {
      get length() { return m.size; },
      key: (i) => [...m.keys()][i] ?? null,
      getItem: (k) => m.get(k) ?? null,
      setItem: (k, v) => void m.set(k, v),
      removeItem: (k) => void m.delete(k),
      clear: () => m.clear(),
    };
    const device: StoredDevice = { id: ID, pair: s.box, box: s.box, credential: "Y3JlZC0x", code: "123 456", made: today.toISOString() };
    const none = async () => null;
    const env: WebEnv = {
      credentials: { create, get: none, preventSilentAccess: async () => {}, store: async () => {} },
      ua: "Chrome", touchPoints: 0, standalone: false, ls,
      store: { load: async () => (has ? device : null), save: async () => {}, clear: async () => {} },
    };
    render(<QueryClientProvider client={client}><AnsweringProvider env={env}>{page(<Days />)}</AnsweringProvider></QueryClientProvider>);
    await flush();
    await waitFor(() => expect(text("heading")).not.toBe("Calendar"), { timeout: 10_000 });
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
    return { s, asked, again, setListed, kept, client };
  }
  async function sealer() {
    const [pi, box] = [await makeBoxPair(), await makeBoxPair()];
    const raw = await rawOf(box.publicKey);
    const days = (title: string, minutes = 1) => {
      const d = makeDays(today);
      return { ...d, made: momentOf(today.getTime() - minutes * 60_000), events: d.events.map((e) => ({ ...e, t: title })) };
    };
    return { box, inbox: await rawOf(pi.publicKey), seal: (title: string, n: number, minutes = 1, id = ID) => sealCalendar(pi.privateKey, days(title, minutes), { [id]: raw }, today.getTime() + n) };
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

  test("not a device: nothing is shown from then on, signal or not, until one comes for it; off his list wipes it", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    for (const a of [{ status: 410 }, { status: 500 }, { status: 404 }, await x.s.seal("Old thing", 4, 30)]) {
      await x.again(a);
      // It had one, so it isn't told it is added or that one is on its way.
      expect([shows("Zebra walk"), shows("Old thing"), text("heading")]).toEqual([false, false, "Your calendar isn't here right now"]);
      expect(text("why")).not.toMatch(/is added/);
    }
    await x.again(await x.s.seal("Zebra run", 6));
    await waitFor(() => expect(shows("Zebra run")).toBe(true), { timeout: 10_000 });
    await x.again({ status: 410 });
    expect(x.kept()).toContain("heycain-calendar");
    await x.setListed(false);
    expect(text("why")).toBe("This device was removed, so your calendar was cleared from it.");
    expect(x.kept()).not.toContain("heycain-calendar");
    // Added again: the empty device takes none it was past, and not the last one it held either; only a newer one.
    await x.setListed(true);
    for (const n of [5, 6]) {
      await x.again(await x.s.seal("Old thing", n, 0));
      expect([shows("Old thing"), text("heading")]).toEqual([false, "Your calendar is on its way"]);
    }
    await x.again(await x.s.seal("Zebra trot", 7, 0));
    await waitFor(() => expect(shows("Zebra trot")).toBe(true), { timeout: 10_000 });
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
    await start(async () => ({ status: 410 }));
    expect([text("heading"), text("why")]).toEqual(["Your calendar is on its way", "This device is added. Your calendar shows here by itself, usually within 15 minutes."]);
    expect(screen.queryByTestId("retry")).toBeNull();
  });
});

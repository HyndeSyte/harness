import { QueryClient, QueryClientProvider, dehydrate } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { Linking } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { DEVICE_HEADER, daysProblem, momentOf, sealCalendar, type DayEvent, type DaysAhead } from "../../shared/calendar";
import { makeBoxPair, rawOf } from "../../shared/talk";
import { AnsweringProvider, type WebEnv } from "../src/answering";
import { away, dayOf, directions, entries, homeLine, isStreet, missing, spoken, todayAt, weekHeading, weekOf } from "../src/calendar";
import { CALENDAR_KEY, CalendarContext, CALENDAR_OFF, type Calendar } from "../src/calendar-live";
import { BOARD_KEY, persistOptions, type BoardState } from "../src/data";
import type { StoredDevice } from "../src/device";
import { makeDays, makeFixture } from "../src/dev/fixture";
import { toBoard, type Board } from "../src/snapshot";

// His calendar on the site: what a parcel becomes on the page and on Home, what each fault says, and that this
// device keeps only the sealed copy, takes only a newer one, and drops it when it is removed.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }), usePathname: () => "/days", Redirect: () => null }));
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
let mockWidth = 390;
Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, get: () => mockWidth });

import Days from "../src/app/days";
import Home from "../src/app/index";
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
    expect(spoken(all[0], dayOf(d, all, "2027-01-05")!)).toBe("10:30 AM, Thing dentist. Leave 10:05 AM");
  });

  test("an all-day event is on each day it names and no other; one past midnight is on both; one ending at midnight on one", () => {
    const d = daysOf([ev("trip", "2027-01-06", "2027-01-08", { c: "family" }), ev("night", at(5, 22), at(6, 2)), ev("late", at(6, 22), at(7, 0))]);
    expect(weekOf(d, entries(d), now).map((x) => x.list.map((e) => e.k))).toEqual([["night"], ["trip", "night", "late"], ["trip"], [], [], [], []]);
  });

  test("no day outside the parcel is ever made, so it is never drawn as empty", () => {
    const d = daysOf([], { to: "2027-01-07" });
    expect(weekOf(d, [], now)).toHaveLength(3);
    expect(dayOf(d, [], "2027-01-08")).toBeNull();
    expect(dayOf(d, [], "2027-01-04")).toBeNull();
  });

  test("a day is a day at home: late in the evening west of it, or early east of it, today is still home's", () => {
    // Home is five hours behind this device (UTC): at 3 AM here it is 10 PM there, still the 5th.
    const d = daysOf([ev("late", "2027-01-06T03:30:00Z", "2027-01-06T04:00:00Z"), ev("trip", "2027-01-06", "2027-01-07")], { tz: "America/New_York" });
    const night = new Date("2027-01-06T03:00:00Z");
    expect(todayAt(d, night)).toBe("2027-01-05");
    expect(weekOf(d, entries(d), night).slice(0, 2).map((x) => [x.day, x.list.map((e) => e.k)])).toEqual([["2027-01-05", ["late"]], ["2027-01-06", ["trip"]]]);
    expect(todayAt({ ...d, tz: "Asia/Tokyo" }, new Date("2027-01-05T16:00:00Z"))).toBe("2027-01-06");
    expect([away(d, night), away({ ...d, tz: "UTC" }, night), away({ ...d, tz: "Not/AZone" }, night)]).toEqual([true, false, false]);
    // The day the clocks go back has 25 hours.
    const fall = dayOf({ ...d, from: "2027-11-01", to: "2027-11-30" }, [], "2027-11-07")!;
    expect((fall.to - fall.from) / 3_600_000).toBe(25);
  });

  test("work is one line a day, joined where it touches, and never an event", () => {
    const d = daysOf([], { read: { me: made, family: made, work: made }, work: [[at(5, 9), at(5, 10)], [at(5, 10), at(5, 12)], [at(5, 13), at(5, 14)]] });
    expect(dayOf(d, [], "2027-01-05")!.work).toBe("Work, busy 9:00 AM to 12:00 PM, 1:00 to 2:00 PM");
    expect(missing(d)).toEqual([]);
  });

  test("the week's title counts, and an empty one says less while a calendar is missing", () => {
    const busy = [9, 10, 11, 12, 13].map((h) => ev(`b${h}`, at(7, h), at(7, h, 30)));
    const say = (d: DaysAhead) => weekHeading(d, weekOf(d, entries(d), now));
    expect(say(daysOf([...busy, ev("a", at(5, 9), at(5, 10))]))).toBe("Busy Thursday");
    expect(say(daysOf([ev("a", at(5, 9), at(5, 10)), ev("t", "2027-01-06", "2027-01-08")]))).toBe("Two things this week");
    expect(say(daysOf([]))).toBe("Nothing on your calendar this week");
    expect(say(daysOf([], { read: { me: made, family: null, work: null } }))).toBe("Nothing here for this week");
  });

  test("only a street gets Directions, and the address goes whole and escaped", () => {
    expect(["12 Mill Lane, Appleford", "Mill House Dental, 12 Mill Lane, Appleford", "Pool, 221B Weir Rd"].map(isStreet)).toEqual([true, true, true]);
    expect([null, "Maple School", "Room 4", "Appleford", "https://video.example/j/123 abc", "Zoom 555"].map(isStreet)).toEqual([false, false, false, false, false, false]);
    expect(directions("1 A&B St")).toBe("https://maps.apple.com/?daddr=1%20A%26B%20St");
  });
});

describe("Home's row", () => {
  const dentist = [ev("dentist", at(5, 10, 30), at(5, 11), { t: "Dentist" }), ev("there", at(5, 10, 5), at(5, 10, 30), { c: "drive", o: "dentist" }), ev("pickup", at(5, 15, 15), at(5, 15, 30), { t: "Pickup", c: "family" })];
  test("the next thing, when to leave, what follows, and its age", () => {
    const say = (h: number, m = 0, d = daysOf(dentist)) => homeLine({ ...d, made: at(5, h, m), read: { me: at(5, h, m), family: at(5, h, m), work: null } }, new Date(2027, 0, 5, h, m));
    expect(say(9)).toEqual({ title: "Next: Dentist, 10:30 AM", line: "Leave by 10:05. Then Pickup at 3:15 PM. As of 9:00 AM." });
    expect(say(10, 10)!.line).toBe("Then Pickup at 3:15 PM. As of 10:10 AM.");
    expect(say(12)).toEqual({ title: "Next: Pickup, 3:15 PM", line: "On the Family calendar. As of 12:00 PM." });
    expect(say(20)!.title).toBe("Nothing else on your calendar today");
  });
  test("past an hour old it names nothing, only the way to the last copy; a day it doesn't hold, nothing at all", () => {
    expect(homeLine(daysOf(dentist), new Date(2027, 0, 5, 10, 0))).toEqual({ title: "Your calendar", line: "As of 8:59 AM. Changes may be missing." });
    expect(homeLine(daysOf(dentist), new Date(2027, 0, 6, 10, 0))).toEqual({ title: "Your calendar", line: "An old copy, as of yesterday at 8:59 AM." });
    expect(homeLine(daysOf(dentist, { to: "2027-01-05" }), new Date(2027, 0, 6, 0, 10))).toBeNull();
  });
  test("it opens the calendar, and isn't there without one", () => {
    show(daysOf(dentist), {}, now, <Home />);
    expect(label("calendar-row")).toBe("Calendar. Next: Dentist, 10:30 AM. Leave by 10:05. Then Pickup at 3:15 PM. As of 8:59 AM.");
    tap("calendar-row");
    expect(mockPush).toHaveBeenCalledWith("/days");
    for (const [state, says] of [["none", null], ["off", null], ["waiting", null], ["add", "Your calendarAdd this device to see it here."], ["removed", "Your calendarAdd this device to see it here."]] as const) {
      cleanup();
      show(null, { state }, now, <Home />);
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
    expect(text("done")).toBe("2 done earlier");
    expect(screen.queryByText("Feed the hens")).toBeNull();
    tap("done");
    expect(screen.getByText("Feed the hens")).toBeTruthy();
    expect(screen.getAllByText("Leave 10:05")).toHaveLength(1);
    expect(screen.queryByText("Drive")).toBeNull();
    const words = document.body.textContent!;
    expect(words).not.toMatch(/\bfree\b|\bYou\b|Talk to Cain|Move it/i);
    expect(screen.queryByTestId("sec-tomorrow")).toBeNull();
  });

  test("the switch shows only the views there are, and says which is on", () => {
    show(makeDays(now));
    expect(screen.getAllByRole("tab").map((t) => [t.textContent, t.getAttribute("aria-selected")])).toEqual([["Today", "true"], ["Week", "false"]]);
    tap("view-week");
    expect(screen.getByTestId("view-week").getAttribute("aria-selected")).toBe("true");
    expect(text("heading")).toBe("Busy Friday");
    expect(text("sub")).toBe("January 5 to 11 · as of 8:56 AM");
  });

  test("the week: each day one control, a full one cut with its count, an empty one said; a day opens and comes back", () => {
    show(makeDays(now));
    tap("view-week");
    expect(screen.getAllByTestId(/^day-\d+$/)).toHaveLength(7);
    expect(text("day-8")).toContain("7 more");
    expect(label("day-9")).toBe("Saturday, January 9. Nothing on it.");
    tap("day-8");
    expect(text("heading")).toBe("Friday, January 8");
    expect(document.activeElement).toBe(screen.getByTestId("all-week"));
    expect(screen.getAllByTestId(/^event-/)).toHaveLength(10);
    tap("all-week");
    expect(document.activeElement).toBe(screen.getByTestId("day-8"));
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

  test("every control is at least 44 points tall", () => {
    show(makeDays(now));
    for (const el of [...screen.getAllByRole("tab"), ...screen.getAllByTestId(/^(event-|done)/)]) expect(parseFloat(getComputedStyle(el).minHeight)).toBeGreaterThanOrEqual(44);
  });

  test("an empty day shows tomorrow, and never says he is free", () => {
    show(daysOf([ev("pt", at(6, 8), at(6, 9), { t: "PT" })]));
    expect(text("heading")).toBe("Nothing on your calendar today");
    expect(text("sec-tomorrow")).toBe("Tomorrow");
    expect(screen.getByText("PT")).toBeTruthy();
  });

  test("away from home the page says whose clock its times are on", () => {
    show(daysOf([], { tz: "America/New_York" }));
    expect(screen.getAllByTestId("missing").map((n) => n.textContent)).toContain("Times are on this device's clock, not home's.");
  });

  test("the sheet says when, where and whose; Directions opens Maps; nothing offers a change", () => {
    const open = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined as never);
    show(makeDays(now));
    const dentist = screen.getAllByTestId(/^event-/).find((n) => /Dentist/.test(n.textContent!))!;
    act(() => void fireEvent.click(dentist));
    expect(text("event-when")).toBe("Tuesday, January 5, 10:30 to 11:15 AM");
    expect(text("event-sheet")).toContain("Leave10:05 AM");
    expect(text("event-sheet")).toContain("Other people are on it.");
    tap("directions");
    expect(open).toHaveBeenCalledWith(directions("Mill House Dental, 12 Mill Lane, Appleford"));
    expect(text("sheet")).not.toMatch(/Cain|change|move/i);
    tap("sheet-close");
    act(() => void fireEvent.click(screen.getAllByTestId(/^event-/).find((n) => /Lunch/.test(n.textContent!))!));
    expect(screen.queryByTestId("directions")).toBeNull();
    open.mockRestore();
  });

  test.each<[string, Partial<Calendar>, number, string, string | null]>([
    ["no signal", { offline: true }, 5, "No signal. Your calendar as of 8:59 AM.", "retry"],
    ["signed out", { reason: "signin" }, 5, "Your sign-in ran out. Your calendar as of 8:59 AM.", "sign-in"],
    ["over an hour old", {}, 70, "Your calendar hasn't updated since 8:59 AM. Changes may be missing.", "retry"],
    ["over a day old", {}, 25 * 60, "This is an old copy of your calendar, from yesterday at 8:59 AM. Don't plan by it.", "retry"],
    ["no signal and over a day old", { offline: true }, 25 * 60, "No signal. This is an old copy of your calendar, from yesterday at 8:59 AM. Don't plan by it.", "retry"],
    ["nothing wrong", {}, 5, "", null],
  ])("%s", (_n, over, minutes, says, action) => {
    show(daysOf([ev("a", at(5, 15), at(5, 16)), ev("b", at(6, 15), at(6, 16), { t: "Thing a" })]), over, new Date(now.getTime() + minutes * 60_000));
    if (says) expect(text("notice-text")).toBe(says);
    else expect(screen.queryByTestId("notice")).toBeNull();
    if (action) expect(screen.getByTestId(action)).toBeTruthy();
    expect(screen.getAllByText("Thing a").length).toBeGreaterThan(0);
    if (minutes > 24 * 60) expect(text("heading")).toBe("An old copy");
  });

  test.each<[Calendar["state"], string]>([
    ["removed", "This device was removed, so its copy of your calendar is gone."],
    ["none", "It shows here once it can be fetched."],
    ["nokey", "This device couldn't make or keep the key that opens it."],
  ])("with none to show (%s) the page says why", (state, says) => {
    show(null, { state });
    expect(text("heading")).toBe("Your calendar isn't on this device");
    expect(text("why")).toBe(says);
  });
});

// The real parts together: this device's keys, the board's device list, the fetch, the sealed copy.
describe("this device's copy", () => {
  const flush = () => act(async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5)); });
  const ID = "0123456789abcdef";
  const today = new Date();
  const real = globalThis.fetch;
  afterEach(() => void (globalThis.fetch = real));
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
    const ls = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) } as unknown as Storage;
    const device = { id: ID, pair: {}, box: s.box, credential: "Y3JlZC0x", code: "123 456", made: today.toISOString() } as unknown as StoredDevice;
    const env = { credentials: {}, ua: "Chrome", touchPoints: 0, standalone: false, ls, store: { load: async () => (has ? device : null), save: async () => {}, clear: async () => {} } } as unknown as WebEnv;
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
    return { box, inbox: await rawOf(pi.publicKey), seal: (title: string, n: number, minutes = 1, id = ID) => sealCalendar(pi.privateKey, days(title, minutes), { [id]: raw }, n) };
  }
  const shows = (t: string) => screen.queryAllByText(t).length > 0 || !!document.body.textContent?.includes(t);

  test("it names itself when it asks, opens the parcel in memory, and keeps only the sealed one", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    expect(x.asked[0][1]).toEqual({ [DEVICE_HEADER]: ID });
    tap("view-week");
    expect(shows("Zebra walk")).toBe(true);
    expect(x.kept()).toContain('"purpose":"heycain-calendar"');
    expect(x.kept()).not.toContain("Zebra");
  });

  test("the same again, an older, a broken or no parcel changes nothing; a newer takes its place", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    tap("view-week");
    const first = x.client.getQueryData(CALENDAR_KEY);
    const same = (first as { parcel: unknown }).parcel;
    for (const a of [same, await x.s.seal("Old thing", 4, 30), await x.s.seal("Old thing", 6, 30), { ...(await x.s.seal("Broken thing", 7, 0)), id: "0".repeat(32) }, { status: 404 }, { status: 500 }]) {
      await x.again(a);
      expect(x.client.getQueryData(CALENDAR_KEY)).toEqual(first);
      expect(shows("Zebra walk")).toBe(true);
    }
    await x.again(await x.s.seal("Fresh thing", 8, 0));
    await waitFor(() => expect([shows("Zebra walk"), shows("Fresh thing")]).toEqual([false, true]), { timeout: 10_000 });
  });

  test("not a device: nothing is shown from then on, signal or not, until one comes for it; off his list wipes it", async () => {
    const x = await start((s) => s.seal("Zebra walk", 5));
    tap("view-week");
    for (const a of [{ status: 410 }, { status: 500 }, { status: 404 }, await x.s.seal("Old thing", 4, 30)]) {
      await x.again(a);
      expect([shows("Zebra walk"), shows("Old thing"), text("heading")]).toEqual([false, false, "Your calendar is on its way"]);
    }
    await x.again(await x.s.seal("Zebra run", 6));
    await waitFor(() => expect(shows("Zebra run")).toBe(true), { timeout: 10_000 });
    await x.again({ status: 410 });
    expect(x.kept()).toContain("heycain-calendar");
    await x.setListed(false);
    expect(text("why")).toBe("This device was removed, so its copy of your calendar is gone.");
    expect(x.kept()).not.toContain("heycain-calendar");
  });

  test("a device not added yet gets the same set-up card a question shows, with no question open", async () => {
    await start(async () => ({ status: 410 }), false, false);
    expect(text("calendar-setup-line")).toBe("Your calendar shows on devices you've added. Add this one to see it.");
    expect(text("calendar-setup-go")).toBe("Add this device");
  });

  test("a device just added, before home seals for it, says when it comes", async () => {
    await start(async () => ({ status: 410 }));
    expect([text("heading"), text("why")]).toEqual(["Your calendar is on its way", "This device is added. Your calendar shows here by itself with the next update from home."]);
    expect(screen.queryByTestId("retry")).toBeNull();
  });
});

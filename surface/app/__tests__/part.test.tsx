import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { DayEvent, DaysAhead } from "../../shared/calendar";
import type { Life } from "../../shared/life";
import { makeFixture, makeLife } from "../src/dev/fixture";
import { lanes } from "../src/life";
import { asideOf, columns, columnsSpoken, partHead } from "../src/part";
import type { Live } from "../src/sealed-live";
import { toBoard } from "../src/snapshot";

// The page of one part, and what is set aside: one shape for all eight, and health named nowhere but on its own.
const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockId = "farm";
let mockPath = "/part/farm";
const mockBack = jest.fn();
let mockStack: { key?: string; name: string; params?: object }[] = [];
const mockNav = { getState: () => ({ routes: mockStack, index: mockStack.length - 1 }) };
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack, canGoBack: () => mockStack.length > 1 }), useNavigation: () => mockNav, useRoute: () => ({ key: "here" }), useLocalSearchParams: () => ({ id: mockId }), usePathname: () => mockPath, Redirect: () => null }));
const mockNow = new Date(2027, 0, 5, 9, 0);
const mockBoard = toBoard(makeFixture(mockNow));
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
let mockDays: DaysAhead | null = null;
let mockState = "none";
jest.mock("../src/calendar-live", () => ({ ...jest.requireActual("../src/calendar-live"), useCalendar: () => ({ state: mockDays ? "open" : mockState, days: mockDays }) }));
let mockLive: Live<Life>;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: mockLive, things: mockLive.body?.things ?? null }), useHealthNames: () => mockLive.body?.things.filter((t) => t.a === "health") ?? null }));

import { ACTS_OFF, ActsContext } from "../src/acts";
import AsidePage from "../src/app/aside/[id]";
import Part from "../src/app/part/[id]";
import { shut, unlock } from "../src/lock";
import { seedBack } from "../src/components/Back";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

let taken = false; // whether home takes his taps
const today = "2027-01-05";
const life = makeLife(mockNow);
const rows = lanes(life.things, life.duties, today);
const row = (a: string) => rows.find((l) => l.a === a)!;
const of = (t: string) => life.things.find((x) => x.t === t)!;
const show = (page: "part" | "aside", id: string, over: Partial<Live<Life>> = {}) => {
  [mockId, mockPath] = [id, `/${page}/${id}`];
  mockLive = { state: "open", body: life, reason: null, offline: false, busy: false, refresh: async () => {}, ...over };
  render(
    <SafeAreaProvider>
      <ToastProvider>
        <SheetProvider>
          <ActsContext.Provider value={{ ...ACTS_OFF, on: taken, held: () => false }}>{page === "part" ? <Part /> : <AsidePage />}</ActsContext.Provider>
        </SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
};
const tap = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
const text = (id: string) => screen.getByTestId(id).textContent!;
beforeEach(() => void (mockPush.mockClear(), mockReplace.mockClear()));
afterEach(() => (cleanup(), shut(), (mockDays = null), (mockState = "none"), (taken = false)));

// Found by what is pressed, so a row drawn without the shared arrow is caught too. Buttons in a row, and the way back, open nothing.
test("every row that opens something ends in the arrow, out of its name, and a row that is only read has none", () => {
  taken = true;
  for (const [page, id] of [["part", "farm"], ["part", "home"], ["part", "family"], ["aside", "all"], ["aside", "farm"]] as const) {
    show(page, id);
    const main = screen.getByTestId(page === "part" ? "part" : "aside-page");
    const opens = within(main).getAllByRole("button").filter((b) => !/^(back|corner|act-|gone-|chip-|unlock)/.test(b.getAttribute("data-testid")!));
    expect(opens.length).toBeGreaterThan(1);
    for (const b of opens) {
      const [arrow, ...more] = within(b).queryAllByTestId(/^arrow-/);
      expect([b.getAttribute("data-testid"), !!arrow, more.length, b.getAttribute("aria-label")]).toEqual([expect.any(String), true, 0, expect.any(String)]);
      const shown = b.getAttribute("aria-expanded");
      if (shown) expect(arrow.getAttribute("data-testid")).toBe(shown === "true" ? "arrow-up" : "arrow-down");
    }
    expect(within(main).getAllByTestId(/^arrow-/).every((a) => a.closest("[role=button]"))).toBe(true);
    cleanup();
  }
});

test("a part has what is coming up in date order, from its own calendar and the list, with nothing said twice", () => {
  const on = (day: number, h: number) => new Date(2027, 0, day, h).toISOString();
  const ev = (k: string, t: string, s: string, e: string, c: "family" | "me" | "drive" = "family") => ({ k, t, s, e, c });
  const events = [
    { r: true, ...ev("swim", "Swimming", on(5, 7), on(5, 8)) },
    { r: true, ...ev("swim2", "Swimming", on(12, 17), on(12, 18)) },
    { r: true, ...ev("swim3", "Swimming", on(19, 17), on(19, 18)) },
    ev("club", "Art club", on(12, 19), on(12, 20)),
    ev("fair", "School fair", "2027-01-09", "2027-01-11"),
    ev("mine", "Barber", on(7, 9), on(7, 10), "me"),
    ev("dup", "Recital tickets", on(8, 9), on(8, 10)),
  ];
  mockDays = { v: 1, made: mockNow.toISOString(), tz: life.tz, from: "2027-01-05", to: "2027-02-15", read: { me: null, family: null, work: null }, events, work: [] } as DaysAhead;
  const body: Life = {
    ...life,
    things: [...life.things, { ...of("Kayak rack"), k: "tent", a: "family", t: "Bigger tent", back: "2027-01-15" }, { ...of("Library card renewal"), k: "pass", t: "Passports", by: "2027-01-10" }],
    duties: [...life.duties, { a: "family", t: "Smoke alarms", how: "once a year", day: "01-11" }],
  };
  show("part", "family", { body });
  expect(text("coming-more")).toContain("2 more");
  tap("coming-more");
  const said = () => screen.getAllByTestId(/^coming-\d/).map((r) => r.textContent!.replace(/\s/g, " "));
  expect(said()).toEqual(["Recital ticketsFriday, 9:00 AM", "School fairJanuary 9 to 10", "PassportsBy Sunday", "Smoke alarmsBy Monday", expect.stringMatching(/^SwimmingJanuary 12, \d/), expect.stringMatching(/^Art clubJanuary 12, \d/), "Bigger tentBack January 15"]);
  // Opened above, it is no longer said here.
  tap("fold-cain");
  expect(said().join()).not.toContain("Passports");
  cleanup();
  show("part", "farm", { body });
  expect(screen.queryByTestId("coming")).toBeNull(); // its one day is past the two weeks
  cleanup();
  show("part", "farm", { body: { ...body, things: body.things.map((t) => (t.t === "Seed order" ? { ...t, by: "2027-01-18" } : t)) } });
  expect(text("coming")).toBe("The next two weeksSeed orderBy January 18");
  cleanup();
  show("part", "self", { body: { ...life, things: life.things.filter((t) => t.t !== "Kayak rack") } });
  expect(screen.queryByTestId("coming")).toBeNull();
});

const family = (events: Omit<DayEvent, "k" | "c">[], over: Partial<DaysAhead> = {}) => {
  const made = mockNow.toISOString();
  mockDays = { v: 1, made, tz: life.tz, from: "2027-01-05", to: "2027-02-15", read: { me: made, family: made, work: made }, work: [], events: events.map((e, i) => ({ k: `e${i}`, c: "family", ...e })), ...over };
};
const hour = (day: number, h: number) => new Date(2027, 0, day, h).toISOString();
const coming = () => screen.queryAllByTestId(/^coming-\d/).map((r) => r.textContent!.replace(/\s/g, " "));
test("two events of one title are both there, a series names each of its days, and the list hides no event with a time", () => {
  const game = (day: number, h: number, over = {}) => ({ t: "Game", s: hour(day, h), e: hour(day, h + 1), ...over });
  const things = [{ ...of("Kayak rack"), k: "a", a: "family" as const, t: "Game", back: undefined }, { ...of("Kayak rack"), k: "b", a: "family" as const, t: "Play", back: "2027-01-15" }];
  const play = (day: number) => ({ t: "Play", s: hour(day, 10), e: hour(day, 11) });
  family([game(8, 9), game(8, 9), game(13, 15), { ...game(7, 18), t: "Choir", r: true }, { ...game(14, 18), t: "Choir", r: true }, { ...game(16, 9), t: "Choir", r: true }, play(15), play(20)]);
  show("part", "family", { body: { ...life, duties: [], things } });
  tap("coming-more");
  expect(coming()).toEqual(["ChoirThursday, 6:00 PM, and January 14", "GameFriday, 9:00 AM", "GameFriday, 9:00 AM", "GameJanuary 13, 3:00 PM", "PlayBack January 15", "PlayJanuary 15, 10:00 AM", "ChoirJanuary 16, 9:00 AM"]);
});
test("no event goes without a word: two the same day, a series on two weekdays, and one his list names but has no row for", () => {
  const ev = (t: string, day: number, h: number, over = {}) => ({ t, s: hour(day, h), e: hour(day, h + 1), ...over });
  const r = { r: true };
  // "Recital" is in a closed fold with a guessed day, so no row says it. "Choir" has a row above, but that one doesn't say its time.
  const own = { ...of("Kayak rack"), who: "me" as const, a: "family" as const, when: "week" as const, back: undefined };
  const things = [{ ...own, k: "a", t: "Recital", by: "2027-01-15", guess: true as const, who: "cain" as const }, { ...own, k: "b", t: "Choir", by: "2027-01-14" }];
  family([ev("Game", 8, 9), ev("Game", 8, 15), ev("Swim", 11, 17, r), ev("Swim", 13, 17, r), ev("Swim", 18, 17, r), ev("Swim", 20, 17, r), ev("Recital", 15, 10), ev("Choir", 14, 18, r), ev("Choir", 21, 18, r)]);
  show("part", "family", { body: { ...life, duties: [], things } });
  expect(coming()).toEqual(["GameFriday, 9:00 AM", "GameFriday, 3:00 PM", "SwimMonday, 5:00 PM, and January 18", "SwimJanuary 13, 5:00 PM", "ChoirJanuary 14, 6:00 PM", "RecitalJanuary 15, 10:00 AM"]);
});
test("one that is still on says until when, and one that Plan hides by name is hidden here too", () => {
  const body = { ...life, duties: [], things: life.things.filter((t) => t.a === "health") };
  const hid = body.things[0].t;
  family([{ t: "Sleepover", s: hour(4, 17), e: hour(5, 11) }, { t: `${hid}, again`, s: hour(6, 9), e: hour(6, 10) }]);
  show("part", "family", { body });
  expect(coming()).toEqual(["SleepoverOn now, until 11:00 AM", "Something privateTomorrow, 9:00 AM"]);
});
test("Family says when its calendar is missing, old or not read, in one line, and no other part does", () => {
  const body = { ...life, duties: [], things: [] };
  const note = (id = "family") => {
    show("part", id, { body });
    const n = screen.queryByTestId("coming-note")?.textContent?.replace(/\s/g, " ") ?? null;
    cleanup();
    return n;
  };
  expect([note(), note("farm")]).toEqual(["Your calendar isn't here, so nothing from it is.", null]);
  mockState = "old";
  expect(note()).toBe("Your calendar here is too old to show.");
  mockState = "opening";
  expect(note()).toBeNull();
  family([], { made: hour(5, 6) });
  expect(note()).toBe("Your calendar here is as of 6:00 AM. Changes since may be missing.");
  const made = mockNow.toISOString();
  family([], { read: { me: made, family: null, work: made } });
  expect(note()).toBe("Some of Family may be missing.");
  family([]);
  expect(note()).toBeNull();
});
test("everything set aside says what it is and has the same buttons, whoever has it", () => {
  const body: Life = { ...life, acts: true, things: [
    { ...of("Learn to sharpen a saw"), k: "a" },
    { ...of("Learn to sharpen a saw"), k: "b", t: "Newer printer", who: "cain", about: "A quicker one for the desk." },
    { ...of("Learn to sharpen a saw"), k: "c", t: "Choose a school", about: "Two are left.", by: "2027-01-12", guess: true },
  ] };
  taken = true;
  show("aside", "self", { body });
  expect(["a", "b", "c"].map((k) => text(`thing-${k}`))).toEqual([expect.stringContaining("You saved this for a quiet month"), expect.stringContaining("A quicker one for the desk"), expect.stringContaining("Two are left")]);
  const buttons = (k: string) => screen.getAllByRole("button").map((b) => b.getAttribute("data-testid") ?? "").filter((id) => id.endsWith(`-${k}`) && !id.startsWith("thing-")).map((id) => id.slice(0, -2));
  expect(buttons("a").length).toBeGreaterThan(1);
  expect(buttons("b")).toEqual(buttons("a"));
  // One near its day is not among those that ask for nothing, guessed or not.
  expect(text("early")).toContain("Two are left. Around January 12, a guess");
  expect(screen.getAllByRole("heading").map((h) => h.textContent)).toContain("Look at these first");
  const aside = asideOf(lanes(body.things, [], today), "self", today);
  expect([aside.early.map((t) => t.k), aside.sub.includes("ask for nothing")]).toEqual([["c"], false]);
});

test("a part says how much is his, draws when it is for, and puts the next thing first", () => {
  show("part", "farm");
  expect(text("finding")).toBe("Farm: four things are yours");
  expect(text("finding-sub")).toBe("Two need you. One waits on someone. Cain is moving one. One set aside.");
  expect(within(screen.getByTestId("when")).getAllByTestId(/^when-/).map((c) => c.textContent)).toEqual(["Now", "Week", "Month", "Later", "No day"]);
  expect(within(screen.getByTestId("when-week")).getAllByTestId(/^block-/).map((b) => b.getAttribute("data-testid"))).toEqual(["block-his", "block-waits"]);
  expect(text("next")).toContain("Fence by the gate");
  expect(text("also")).toContain("Winter hay");
  tap(`thing-${of("Winter hay").k}`);
  expect(mockPush).toHaveBeenLastCalledWith(`/decide/${of("Winter hay").k}`);
  expect(screen.queryByText("Compare feed prices")).toBeNull();
  tap("fold-cain");
  expect(screen.getByText("Compare feed prices")).toBeTruthy();
  tap("aside");
  expect(mockPush).toHaveBeenLastCalledWith("/aside/farm");
  // On its own page the sheet doesn't offer the page he is on.
  tap(`thing-${of("Fence by the gate").k}`);
  expect(screen.queryByTestId("thing-part")).toBeNull();
});
test("all eight have the page, and one with nothing of his opens on what Cain has", async () => {
  await act(async () => unlock(async () => true));
  for (const l of rows) {
    show("part", l.a);
    expect(text("finding").startsWith(l.a === "health" ? l.name : l.a === "money" ? "Bills take about " : `${l.name}: `)).toBe(true);
    cleanup();
  }
  show("part", "cain");
  expect(text("finding")).toBe("Cain: nothing open is yours");
  expect(screen.getByText("Quicker calendar reading")).toBeTruthy();
  expect(screen.queryByTestId("next")).toBeNull();
  cleanup();
  show("part", "money");
  expect(text("part-note")).toBe("Bills, days and choices here come from your list. No bank is linked, so what was paid and what is spent in stores aren't here.");
  cleanup();
  show("part", "nothing");
  expect(text("finding")).toBe("There is no part by that name");
});
test("a thing a question of Cain's stands for needs him now on its part's page, as Load never has it among what can wait", () => {
  const row = mockBoard.items[0].id, waiting = mockBoard.waiting, two = (tied?: string) => [0, 1].map((n) => ({ k: `${n}`.repeat(22), t: `Look at ${n}`, a: "home" as const, who: "me" as const, when: "month" as const, ...(n === 0 && tied ? { row: tied } : {}) }));
  mockBoard.waiting = [{ text: "May I book it?", link: "https://discord.com/channels/@me/1/900000000000000001", posted: mockBoard.madeAt, item: row }];
  for (const [tied, sub] of [[undefined, "Nothing else is open here."], [row, "One needs you."]] as const) {
    show("part", "home", { body: { ...life, things: two(tied) } });
    expect(text("finding-sub")).toBe(sub);
    cleanup();
  }
  mockBoard.waiting = waiting;
});
test("a part with nothing at all says so, and with no list it claims nothing", () => {
  const [bare] = lanes([], [], today);
  expect(partHead(bare, today)).toEqual({ finding: "Family: nothing open is yours", sub: "Nothing is open here." });
  expect(columnsSpoken(columns(bare, today))).toBe("Nothing open.");
  expect(columnsSpoken(columns(row("farm"), today))).toContain("This week: one yours, one waiting.");
  show("part", "money", { state: "add", body: null });
  expect(text("finding")).toBe("Your list isn't here yet");
  expect(document.body.textContent).not.toMatch(/check-up/);
});
test("what is set aside: a last day that comes first, then what comes back, then the rest, and never health's beside the others", async () => {
  const all = asideOf(rows, null, today);
  expect([all.early, all.back, all.still].map((g) => g.map((t) => t.t))).toEqual([["Seed order"], ["Kayak rack"], ["Learn to sharpen a saw"]]);
  expect(all.sub).toBe("One needs a look by January 31. One comes back on a day, starting February 4.");
  // Back in time for its last day, it is only coming back.
  const inTime = lanes([{ ...of("Seed order"), back: "2027-01-20" }], [], today);
  expect(asideOf(inTime, null, today)).toMatchObject({ early: [], sub: "They ask for nothing. One comes back on a day, starting January 20." });
  show("aside", "all");
  expect(text("finding")).toBe("Three set aside here");
  expect(document.body.innerHTML).not.toMatch(/Health|New glasses/);
  tap("still-self");
  expect(screen.getByText("Learn to sharpen a saw")).toBeTruthy();
  tap("chip-farm");
  expect(mockReplace).toHaveBeenCalledWith("/aside/farm");
  cleanup();
  await act(async () => unlock(async () => true));
  show("aside", "health");
  expect(text("finding")).toBe("Health and fitness: one set aside");
  expect(screen.getByText("New glasses")).toBeTruthy();
  expect(screen.queryByTestId("chips")).toBeNull();
});
test("a way back: the page he came from by name, and opened cold the page above, for the phone's own back too", () => {
  mockStack = [{ name: "load" }, { key: "here", name: "part/[id]", params: { id: "farm" } }];
  show("part", "farm");
  expect(text("back")).toBe("Load");
  tap("back");
  expect(mockBack).toHaveBeenCalledTimes(1);
  cleanup();
  mockStack = [{ name: "part/[id]", params: { id: "farm" } }, { key: "here", name: "aside/[id]", params: { id: "farm" } }];
  show("aside", "farm");
  expect(text("back")).toBe("Farm");
  cleanup();
  mockStack = [{ key: "here", name: "part/[id]", params: { id: "farm" } }];
  show("part", "farm");
  expect(text("back")).toBe("Load");
  tap("back");
  expect(mockReplace).toHaveBeenLastCalledWith("/load");
  cleanup();
  mockStack = [];
  // Cold: the pages above behind it, and the page itself still in front. A place, or a page that was only reloaded, is left alone.
  const push = jest.spyOn(window.history, "pushState");
  window.history.replaceState(null, "", "/load");
  seedBack();
  window.history.replaceState({ id: "kept" }, "", "/part/farm");
  seedBack();
  expect(push).not.toHaveBeenCalled();
  window.history.replaceState(null, "", "/aside/farm");
  seedBack();
  // Counted by its own pushes: a step back from a test before this one may still be on its way, and changes the length.
  expect([window.location.pathname, push.mock.calls.map((c) => c[2])]).toEqual(["/aside/farm", ["/part/farm", "/aside/farm"]]);
  push.mockRestore();
});
test("one set aside with its last day near says so on its part, and every part's page never claims there is none anywhere", () => {
  show("part", of("Seed order").a);
  expect(text("aside")).toContain("One needs a look by January 31.");
  cleanup();
  show("aside", "all", { body: { ...life, things: [of("New glasses")] } });
  expect(text("finding")).toBe("Nothing set aside here");
  expect(document.body.innerHTML).not.toMatch(/Health|New glasses/);
});
test("a thing put off is in one place on every day: aside until the day it comes back, and his from then on", () => {
  const t = { ...of("Kayak rack"), who: "me" as const, back: "2027-02-04", by: undefined };
  const where = (day: string) => lanes([t], [], day).flatMap((l) => [...l.his.map(() => "his"), ...l.aside.map(() => "aside"), ...l.cain.map(() => "cain"), ...l.waits.map(() => "waits")]);
  expect(["2027-02-03", "2027-02-04", "2027-02-05"].map(where)).toEqual([["aside"], ["his"], ["his"]]);
});

const made = (k: string, over: object = {}) => ({ ...life.things[0], k, t: `Made up ${k}`, a: "farm" as const, choice: undefined, who: "me" as const, whom: undefined, by: undefined, guess: undefined, back: undefined, danger: undefined, ...over });
test("a danger is never behind a count or a shut row on a part's page", () => {
  const his = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => made(`h${n}`, { by: `2027-02-0${n}` }));
  show("part", "farm", { body: { ...life, things: [...his, made("h9", { by: "2027-02-20", danger: true }), made("c1", { who: "cain", danger: true }), made("a1", { when: "parked", danger: true })] } });
  expect(text("more")).toBe("2 more of yours");
  expect(text("thing-h9")).toContain("Someone could get hurt");
  expect(text("fold-cain")).toContain("Someone could get hurt");
  expect(text("aside")).toContain("Someone could get hurt");
});

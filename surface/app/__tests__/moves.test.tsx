import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Linking } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { momentOf, type DayEvent, type DaysAhead } from "../../shared/calendar";
import type { Life, Moves } from "../../shared/life";
import { ANSWERING_OFF, AnsweringContext } from "../src/answering";
import { MoveRow } from "../src/components/Moves";
import { config } from "../src/config";
import { makeLife } from "../src/dev/fixture";
import { shut, unlock } from "../src/lock";
import { didDay, fits, toldOf, trainLink } from "../src/moves";
import type { Live } from "../src/sealed-live";

// His workouts: what is said of them, on Today and on their page, with home's half there and without it. Made-up ones only.
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => false }), useNavigation: () => ({ getState: () => ({ routes: [], index: 0 }) }), useRoute: () => ({ key: "here" }), useLocalSearchParams: () => ({ id: "health" }), usePathname: () => "/part/health" }));
const now = new Date(2027, 0, 5, 9, 0); // a Tuesday
const mockNow = now;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useNow: () => mockNow, useBoard: () => ({ board: null, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }) }));
let mockLive: Live<Life>;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: mockLive, things: mockLive.body?.things ?? null }) }));
import Part from "../src/app/part/[id]";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const TODAY = "2027-01-05";
const moves = (over: Partial<Moves> = {}): Moves => ({ whole: TODAY, next: "B", did: [{ d: "2027-01-04", n: "A", m: 41 }, { d: "2027-01-03", n: "MVS", m: 14 }], ...over });
const at = (h: number, m = 0) => momentOf(new Date(2027, 0, 5, h, m).getTime());
const made = momentOf(now.getTime() - 60_000);
const ev = (s: string, e: string, over: Partial<DayEvent> = {}): DayEvent => ({ k: `k${s}`, t: "Thing", s, e, c: "me", ...over });
const daysOf = (events: DayEvent[], over: Partial<DaysAhead> = {}): DaysAhead => ({ v: 1, made, tz: "UTC", from: TODAY, to: "2027-02-15", read: { me: made, family: made, work: made }, events, work: [], ...over });
const open = jest.spyOn(Linking, "openURL");
beforeEach(() => void (config.trainUrl = "https://train.example/?x=1", open.mockReset().mockResolvedValue(undefined)));
afterEach(() => (cleanup(), shut()));
const text = (id: string) => screen.getByTestId(id).textContent!;
const row = (m?: Moves, days: DaysAhead | null = null) => render(<MoveRow moves={m} days={days} today={TODAY} now={now} onPress={() => {}} />);
const page = (body: Life | null, over: Partial<Live<Life>> = {}) => {
  mockLive = { state: body ? "open" : "add", body, reason: null, offline: false, busy: false, refresh: async () => {}, ...over };
  render(
    <SafeAreaProvider>
      <ToastProvider>
        <SheetProvider>
          <Part />
        </SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
};

test("the address comes from the build, and only a secure one leads anywhere", () => {
  expect(trainLink("next")).toBe("https://train.example/?x=1&start=next");
  expect(trainLink("MVS", "https://train.example/app")).toBe("https://train.example/app?start=MVS");
  for (const bad of ["", "http://train.example", "javascript:alert(1)", "https://"]) expect(trainLink("next", bad)).toBeNull();
});
test("this week is one line, from Monday, and says which day it is from, today's copy too: he may have trained since", () => {
  expect(toldOf(undefined, TODAY)).toEqual({ today: null, asOf: null, week: null, all: [] });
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
test("Today's row is there from the first day with both buttons, and a full day leaves it", async () => {
  row();
  expect(text("move-open")).toBe("Workout");
  await act(async () => void fireEvent.click(screen.getByTestId("move-start")));
  expect(open).toHaveBeenLastCalledWith("https://train.example/?x=1&start=next");
  await act(async () => void fireEvent.click(screen.getByTestId("move-short")));
  expect(open).toHaveBeenLastCalledWith("https://train.example/?x=1&start=MVS");
  cleanup();
  row(moves(), daysOf([ev(at(9), at(17))]));
  expect(text("move-open")).toBe("Workout");
  expect(screen.getByTestId("move-short")).toBeTruthy();
});
test("once one is done today it is one quiet row with no button, and with no address there is no dead one", () => {
  row(moves({ did: [{ d: TODAY, n: "MVS", m: 1 }] }));
  expect(text("move")).toBe("Workout doneShort workout, 1 minute");
  expect(screen.queryByTestId("move-start")).toBeNull();
  cleanup();
  config.trainUrl = "";
  row(moves());
  expect(screen.queryByTestId("move")).toBeNull();
  cleanup();
  page({ ...makeLife(now), moves: moves() });
  expect([screen.queryByTestId("move-start"), screen.queryByTestId("finding-sub")]).toEqual([null, null]);
  expect(text("did-0")).toContain("Squat and pull");
});
test("one he didn't finish isn't a workout done: Start and Short stay, and the history keeps it", () => {
  const half = moves({ did: [{ d: TODAY, n: "B", m: 12, part: true }] });
  row(half);
  expect(text("move-open")).toBe("Workout");
  expect(screen.getByTestId("move-start").getAttribute("aria-label")).toBe("Start a workout");
  expect(screen.getByTestId("move-short")).toBeTruthy();
  cleanup();
  page({ ...makeLife(now), moves: half });
  expect(text("finding-sub")).toBe("Start opens your training app.");
  expect(screen.queryByTestId("move-week")).toBeNull();
  expect(text("did-0")).toBe("TodayHinge and press, part done, 12 minutes");
});
test("signed out, locked too, his page says so with the way back in, over a list it has or none", () => {
  for (const body of [{ ...makeLife(now), moves: moves() }, null]) {
    page(body, { state: body ? "open" : "none", reason: "signin" });
    expect(screen.getByTestId("locked")).toBeTruthy();
    expect(text("note")).toMatch(/^Your sign-in ran out\..*Sign in again$/);
    cleanup();
  }
});
test("an aerobic one is a workout by its own name, in the week's line, the history and Today's row", () => {
  const m = moves({ did: [{ d: TODAY, n: "aerobic", m: 30 }] });
  page({ ...makeLife(now), moves: m });
  expect(text("move-week")).toBe("As of Tuesday, one workout this week, Tuesday.");
  expect(text("did-0")).toBe("TodayAerobic, 30 minutes");
  cleanup();
  row(m);
  expect(text("move")).toBe("Workout doneAerobic, 30 minutes");
});

test("locked, the page has his workouts and nothing medical", () => {
  page({ ...makeLife(now), moves: moves() });
  expect(text("finding")).toBe("Health and fitness");
  expect(text("finding-sub")).toBe("Start opens your training app.");
  expect(screen.getByTestId("move-start")).toBeTruthy();
  expect(text("move-week")).toBe("As of Tuesday, one workout this week, Monday.");
  expect(text("move-history")).toBe("History as of January 5");
  expect(text("did-0")).toBe("Monday, January 4Squat and pull, 41 minutes");
  expect(screen.getByTestId("locked")).toBeTruthy();
  for (const t of makeLife(now).things.filter((x) => x.a === "health")) expect(document.body.innerHTML).not.toContain(t.t);
  expect(screen.queryByTestId("medical-head")).toBeNull();
});
test("open, what is medical stands under them as before", async () => {
  await act(async () => unlock(async () => true));
  page({ ...makeLife(now), moves: moves() });
  expect(screen.queryByTestId("locked")).toBeNull();
  expect(text("medical-head")).toMatch(/^[A-Z][a-z]+ things? (is|are) yours\. /);
  expect(screen.getByTestId("when")).toBeTruthy();
});
test("before home sends any, and with no list at all, Start works and nothing is made up", async () => {
  const { moves: _, ...bare } = makeLife(now);
  for (const body of [bare as Life, null]) {
    page(body);
    expect(text("finding-sub")).toBe("Start opens your training app.");
    expect(text("move-none")).toBe("History not loaded yet");
    expect(screen.getByTestId("move-short")).toBeTruthy();
    expect(screen.queryByTestId("move-week")).toBeNull();
    expect(screen.getByTestId("locked")).toBeTruthy();
    cleanup();
  }
  await act(async () => unlock(async () => true));
  page(null);
  expect(text("no-list")).toContain("Your list isn't here yet");
});
test("an old copy says its day, one from a day not come says it isn't known, and the rest is a tap away", () => {
  page({ ...makeLife(now), moves: moves({ whole: "2026-12-30", did: Array.from({ length: 9 }, (_, i) => ({ d: `2026-12-${20 - i}`, n: "C" as const })) }) });
  expect(text("move-history")).toBe("History as of December 30, 2026");
  expect(screen.queryByTestId("did-5")).toBeNull();
  act(() => void fireEvent.click(screen.getByTestId("move-more")));
  expect(screen.getByTestId("did-8")).toBeTruthy();
  cleanup();
  page({ ...makeLife(now), moves: moves({ whole: "2027-01-06" }) });
  expect(text("move-history")).toBe("History");
  expect(screen.getByText("How new it is isn't known")).toBeTruthy();
});
test("each workout stands under its day on the phone and beside it on a wide window, the whole list one way", () => {
  let width = 375;
  const was = jest.spyOn(document.documentElement, "clientWidth", "get").mockImplementation(() => width);
  for (const [w, way] of [[375, "column"], [1280, "row"]] as const) {
    width = w;
    act(() => void window.dispatchEvent(new Event("resize")));
    page({ ...makeLife(now), moves: moves({ did: [{ d: "2027-01-04", n: "aerobic", m: 30 }, { d: "2027-01-02", n: "B", m: 41, part: true }] }) });
    for (const id of ["did-0", "did-1"]) expect([getComputedStyle(screen.getByTestId(id)).flexDirection, getComputedStyle(screen.getByTestId(id)).flexWrap === "wrap"]).toEqual([way, false]);
    cleanup();
  }
  was.mockRestore();
  act(() => void window.dispatchEvent(new Event("resize")));
});
test("Medical is not named over nothing while this device's keys are still being read", () => {
  mockLive = { state: "open", body: makeLife(now), reason: null, offline: false, busy: false, refresh: async () => {} };
  const at = (phase: "loading" | "none") => render(<AnsweringContext.Provider value={{ ...ANSWERING_OFF, phase }}><SafeAreaProvider><ToastProvider><SheetProvider><Part /></SheetProvider></ToastProvider></SafeAreaProvider></AnsweringContext.Provider>);
  at("loading");
  expect(screen.queryByTestId("medical")).toBeNull();
  expect(screen.getByTestId("move-start")).toBeTruthy();
  cleanup();
  at("none");
  expect(text("medical")).toContain("Medical");
  expect(screen.getByTestId("locked")).toBeTruthy();
});

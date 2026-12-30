import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Life, Thing } from "../../shared/life";
import { CALENDAR_OFF, type Calendar } from "../src/calendar-live";
import { makeLife, sampleDays } from "../src/dev/fixture";
import type { Live } from "../src/sealed-live";

// The Plan page over a made-up week and list: the places first, no button that does nothing, and nothing of Health's.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: mockPush, back: jest.fn(), canGoBack: () => false }), useNavigation: () => ({ getState: () => ({ routes: [], index: -1 }) }), useRoute: () => ({ key: "k" }), usePathname: () => "/plan" }));
const mockAt = new Date(2027, 0, 5, 14, 7); // a Tuesday
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useNow: () => mockAt }));
let mockCalendar: Calendar;
jest.mock("../src/calendar-live", () => ({ ...jest.requireActual("../src/calendar-live"), useCalendar: () => mockCalendar }));
let mockLife: Live<Life>;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: mockLife, things: mockLife.body?.things ?? null }), useHealthNames: () => mockLife.body?.things.filter((t) => t.a === "health") ?? null }));
const mockEvent = jest.fn();
const mockThing = jest.fn();
jest.mock("../src/sheet", () => ({ useSheet: () => ({ openEvent: mockEvent, openThing: mockThing }) }));

import PlanPage, { told } from "../src/app/plan";

const rest = { reason: null, offline: false, busy: false, refresh: async () => {} };
const show = (calendar: Partial<Calendar> = {}, life: Partial<Live<Life>> = {}) => {
  mockCalendar = { ...CALENDAR_OFF, state: "open", days: sampleDays(mockAt), ...calendar };
  mockLife = { ...rest, state: "open", body: makeLife(mockAt), ...life };
  render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 375, height: 812 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><PlanPage /></SafeAreaProvider>);
};
const text = (id: string) => screen.getByTestId(id).textContent!.replace(/\s/g, " ");
const tap = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
beforeEach(() => [mockPush, mockEvent, mockThing].forEach((f) => f.mockReset()));
afterEach(cleanup);

test("the first picture is where three hours could go, and only the sure ones are counted", () => {
  show();
  expect(text("finding")).toBe("Two good places for three hours this week");
  expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["Two good places for three hours this week", "Where could three hours go?", "The weeks ahead", "What doesn't fit", "Last days that don't move", "What comes back"]);
  expect(text("sure")).toBe("SureSaturday, 8 AM to 6 PMSunday, 8 AM to 6 PM");
  expect(text("may")).toMatch(/it is a workday/);
  expect(text("duties")).toMatch(/^Three regular jobs aren't checked.*Any that is on your calendar is counted\.$/);
  tap("need-1");
  expect(screen.getByText("Where could an hour go?")).toBeTruthy();
});
test("a day opens under the picture with what is on it and why a place isn't sure", () => {
  show();
  tap("day-2027-01-06");
  expect(text("day")).toMatch(/Wednesday, January 6.*PT.*might work\. Nothing is booked then/);
  act(() => void fireEvent.click(screen.getByTestId("day").querySelector('[data-testid^="on-"]')!));
  expect(mockEvent).toHaveBeenCalled();
  tap("day-2027-01-06");
  expect(screen.queryByTestId("day")).toBeNull();
});
test("the days that matter lead to their things; none of Health's is here", () => {
  const life = makeLife(mockAt);
  life.things.find((t) => t.t === "Book a check-up")!.by = "2027-01-06";
  show({}, { body: life });
  expect(text("plan")).not.toMatch(/check-up|glasses|\$/);
  expect(text("last-0")).not.toMatch(/tomorrow/);
  tap("health");
  expect(mockPush).toHaveBeenCalledWith("/part/health");
  tap("last-0");
  expect(mockThing).toHaveBeenCalledWith(expect.objectContaining({ t: "Fence by the gate" }));
});
test("a long list is cut: the nearest rows, then one row for the rest, and nothing far off that comes back", () => {
  const life = makeLife(mockAt);
  const day = (n: number) => `2027-01-${String(n).padStart(2, "0")}`;
  const made = (i: number, over: Partial<Thing>): Thing => ({ k: `row-${i}`, t: `Row ${i}`, a: "farm", who: "me", when: "week", ...over });
  const back = (i: number, n: number) => made(i, { when: "parked", back: day(n) });
  show({}, { body: { ...life, things: [...[6, 7, 8, 9, 10, 11, 12].map((n, i) => made(i, { by: day(n) })), back(10, 9), back(11, 19), back(12, 20), back(13, 30), made(14, { when: "parked" }), made(15, { by: day(20), guess: true }), made(16, { by: day(15), guess: true })] } });
  expect([screen.queryByTestId("last-4"), screen.queryByTestId("last-5")].map((r) => !!r)).toEqual([true, false]);
  expect(text("more")).toBe("Two more last days");
  tap("more");
  expect(screen.getByTestId("last-6")).toBeTruthy();
  expect(text("around")).toBe("Two more are only guesses. The nearest is Row 16, around January 15.");
  expect([text("back-0"), text("back-1")].map((s) => s.slice(0, 6))).toEqual(["Row 10", "Row 11"]);
  expect(screen.queryByTestId("back-2")).toBeNull();
  expect(text("aside")).toBe("Two more come back laterOne with no day to come back");
  tap("aside");
  expect(mockPush).toHaveBeenCalledWith("/aside/all");
});
test("no work times and an old copy count no place, and say so", () => {
  const days = sampleDays(mockAt);
  show({ days: { ...days, work: [], read: { ...days.read, work: null } } });
  expect(text("finding")).toBe("No sure place for three hours this week");
  expect(text("missing")).toBe("Work times aren't here yet.");
});
test("without the calendar the list's days still show, and without the list the weeks do", () => {
  show({ days: null, state: "none", reason: "offline" });
  expect(text("finding")).toBe("Your calendar isn't here");
  expect(screen.getByTestId("last-0")).toBeTruthy();
  cleanup();
  show({}, { state: "none", body: null });
  expect(screen.getByTestId("weeks")).toBeTruthy();
  expect(text("no-list")).toMatch(/aren't here/);
});
test("an event is named as his calendar names it, and one of Health's not at all", () => {
  const days = sampleDays(mockAt);
  const [a, b] = days.events.filter((e) => e.c !== "drive" && e.s.startsWith("2027-01-06"));
  const life = makeLife(mockAt);
  const knee = { ...life.things[0], k: "knee", t: "Ring about the knee", a: "health" as const };
  const events = days.events.map((e) => (e === a ? { ...e, t: "Pay the made-up shop $850" } : e === b ? { ...e, t: knee.t } : e));
  show({ days: { ...days, events } }, { body: { ...life, things: [...life.things, knee] } });
  tap("day-2027-01-06");
  expect(text("day")).toContain("Pay the made-up shop $850");
  expect(text("day")).toContain("Something private");
  expect(document.body.textContent).not.toMatch(/knee/);
});
test("a Health name is found wherever it stands in a title, however it is written, and never inside a longer word", () => {
  const life = makeLife(mockAt);
  const health = (t: string, over: Partial<Thing> = {}): Thing => ({ ...life.things[0], k: `h-${t}`, choice: undefined, t, a: "health", ...over });
  const things = [health("Ring about the knee"), health("Dr. Sample"), health("See to it", { choice: { q: "Which made-up brace?", opts: [] } }), health("Pay the clinic for scan 2"), health("Made-up refill on Jan 12")];
  const base = sampleDays(mockAt);
  const names = (...t: string[]) => told({ ...base, events: t.map((x, i) => ({ k: `e${i}`, t: x, s: "2027-01-06", e: "2027-01-07", c: "me" })) }, things).events.map((e) => e.t);
  const shut = ["Ring about the knee, 9 AM", "RING  about\u00a0the Knee", "Re: ring about the knee!", "ring about the kn\u200bee", "dr sample", "Lunch, then Dr. Sample (bring card)", "which made-up brace", "Pay the clinic $95 for scan 2", "Pay the clinic for scan", "Made-up refill on Jan 14th, 9 AM"];
  expect(names(...shut)).toEqual(shut.map(() => "Something private"));
  expect(names("Ring about the kneeler", "Hydr. sampler", "Ring about the hay")).toEqual(["Ring about the kneeler", "Hydr. sampler", "Ring about the hay"]);
  const drive = told({ ...base, events: [{ k: "a", t: "Dr. Sample", s: "2027-01-06T14:00:00Z", e: "2027-01-06T15:00:00Z", c: "me" }, { k: "b", t: "Drive to 5 Sample Road", s: "2027-01-06T13:00:00Z", e: "2027-01-06T14:00:00Z", c: "drive", o: "a" }] }, things);
  expect(drive.events.map((e) => e.t)).toEqual(["Something private", "Something private"]);
});
test.each(["opening", "none", "stopped", "nokey", "off"] as const)("while his list is %s no title is shown or said, and the page still says when", (state) => {
  const days = sampleDays(mockAt);
  const events = days.events.map((e, i) => ({ ...e, t: `Zebra ${i} knee` }));
  show({ days: { ...days, events } }, { state, body: null });
  tap("day-2027-01-06");
  expect(document.documentElement.outerHTML).not.toMatch(/zebra|knee/i);
  expect(text("day")).toMatch(/Something of yours|Something on Family/);
  expect(text("day")).toMatch(/\d (AM|PM)/);
  expect(text("finding")).toMatch(/places? for three hours/);
  expect(screen.getByTestId("weeks")).toBeTruthy();
});
test("two things at one time are still said to be when neither can be named, and one held on both calendars is still one", () => {
  const days = sampleDays(mockAt);
  const on = (k: string, t: string, c: "me" | "family" = "me") => ({ k, t, c, h: c === "family" || undefined, s: "2027-01-09T08:00:00Z", e: "2027-01-09T10:00:00Z" });
  const odd = (...events: ReturnType<typeof on>[]) => {
    show({ days: { ...days, tz: "UTC", events: events.map(({ h, ...e }) => (h ? { ...e, h } : e)) } }, { state: "none", body: null });
    const said = screen.queryByTestId("odd-0")?.textContent ?? null;
    cleanup();
    return said;
  };
  expect(odd(on("a", "Zebra"), on("b", "Lion"))).toMatch(/^Two things on your calendar/);
  expect(odd(on("a", "Zebra"), on("b", "Lion", "family"))).toMatch(/^Something on Family and something of yours/);
  expect(odd(on("a", "Zebra"), on("b", "Zebra", "family"))).toBeNull();
});
test("a place of one hour says so", () => {
  const days = sampleDays(mockAt);
  const on = (k: string, s: string, e: string) => ({ ...days.events.find((x) => x.c === "me" && x.s.length > 10)!, k, t: k, s: `2027-01-09T${s}:00Z`, e: `2027-01-09T${e}:00Z` });
  show({ days: { ...days, tz: "UTC", events: [on("one", "08:00", "12:00"), on("two", "13:00", "22:00")] } });
  tap("need-1");
  expect(text("day-2027-01-09")).toMatch(/(^|\D)1 hour(?!s)/);
});

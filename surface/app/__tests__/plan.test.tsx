import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Life, Thing } from "../../shared/life";
import { CALENDAR_OFF, type Calendar } from "../src/calendar-live";
import { makeLife, sampleDays } from "../src/dev/fixture";
import type { Live } from "../src/sealed-live";
import { shut, unlock } from "../src/lock";
import { hidden, NO_NAME } from "../src/sums";

// The Plan page over a made-up week and list: the places first, no button that does nothing, and nothing of Health's.
const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush, replace: mockPush, back: jest.fn(), canGoBack: () => false }), useNavigation: () => ({ getState: () => ({ routes: [], index: -1 }) }), useRoute: () => ({ key: "k" }), usePathname: () => "/plan" }));
const mockAt = new Date(2027, 0, 5, 14, 7); // a Tuesday
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useNow: () => mockAt }));
let mockCalendar: Calendar;
jest.mock("../src/calendar-live", () => ({ ...jest.requireActual("../src/calendar-live"), useCalendar: () => mockCalendar }));
let mockLife: Live<Life>;
jest.mock("../src/life-now", () => ({ useLocked: () => null, useThings: () => ({ live: mockLife, things: mockLife.body?.things ?? null }), useHealthNames: () => mockLife.body?.things.filter((t) => t.a === "health") ?? null }));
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
// Each tap is a second after the one before; two at once are press() twice.
const press = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
const began = Date.now(); // the clock stands still between taps
let ahead = 0;
const tap = (id: string) => {
  ahead += 1000;
  press(id);
};
beforeEach(() => {
  [mockPush, mockEvent, mockThing].forEach((f) => f.mockReset());
  jest.spyOn(Date, "now").mockImplementation(() => began + ahead);
});
afterEach(() => {
  cleanup();
  shut();
});

test("the first picture is where three hours could go, and only the sure ones are counted", () => {
  const life = makeLife(mockAt);
  show();
  // Regular jobs with no hours here: no day of the week is free for sure.
  expect([text("finding"), text("finding-sub")]).toEqual(["No sure place for three hours this week", expect.stringMatching(/^Three regular jobs have no hours yet\. \w+ places might work\.$/)]);
  tap("day-2027-01-09");
  expect(text("day")).toMatch(/8 AM to 6 PM: might work\. Nothing is on the calendar then, but three regular jobs have no hours here\./);
  cleanup();
  show({}, { body: { ...life, duties: [] } });
  const LOCKED = "Two places for three hours are clear of everything outside Health";
  expect(text("finding")).toBe(LOCKED);
  expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([LOCKED, "Where could three hours go?", "The weeks ahead", "What doesn't fit", "Last days that don't move"]);
  expect(["sure", "may", "said", "later", "backs"].filter((id) => screen.queryByTestId(id))).toEqual([]);
  // What a fold holds back about its own numbers is on its row.
  expect([text("fold-times"), text("fold-said")]).toEqual(["Exact timesShow", "Week by weekShow"]);
  expect(text("finding-sub")).toMatch(/^\w+ more might work\.$/);
  tap("fold-times");
  expect(text("sure")).toBe("Clear of everything outside HealthSaturday, 8 AM to 6 PMSunday, 8 AM to 6 PMNothing is on your calendar, Family or work then.");
  expect(text("may")).toMatch(/^Might work.*it is a workday/);
  tap("fold-times");
  expect(screen.queryByTestId("may")).toBeNull();
  tap("days"); // on the page itself, no fold opened
  expect(mockPush).toHaveBeenLastCalledWith("/days");
  tap("fold-said");
  expect(text("week-0")).toMatch(/busy on your work calendar/);
  tap("need-1");
  expect(screen.getByText("Where could an hour go?")).toBeTruthy();
});
const open = () => act(async () => unlock(async () => true));
test("an old list, or one some of which was left out, makes no place good or sure, and a job under Work takes its hours", async () => {
  await open();
  const life = makeLife(mockAt);
  const duties = (a: Thing["a"], from: string, to: string) => [{ a, t: "Made-up shift", how: "weekly", shows: "all" as const, hours: [{ from, to }] }];
  const good = { ...life, duties: duties("farm", "05:00", "06:00"), more: 0 };
  for (const [body, says] of [
    [{ ...good, made: new Date(mockAt.getTime() - 3 * 86_400_000).toISOString().replace(/\.\d+/, "") }, "but your list here is an old copy"],
    [{ ...good, more: 1 }, "but part of your list isn't here"],
  ] as const) {
    show({}, { body });
    expect(text("finding")).toBe(`Two places for three hours look clear of everything outside Health, ${says}`);
    tap("fold-times");
    tap("day-2027-01-09");
    expect([text("sure"), text("day"), text("key")].join()).not.toMatch(/(?<!looks )clear of/i);
    cleanup();
  }
  show({}, { body: good });
  expect(text("finding")).toBe("Two places for three hours are clear of everything outside Health");
  cleanup();
  show({}, { body: { ...good, duties: duties("work", "08:00", "17:00") } });
  expect(text("finding")).toBe("No sure place for three hours this week");
  tap("day-2027-01-09");
  expect(text("day")).toMatch(/Made-up shift, 8 AM to 5 PM/);
});
test("once every regular job has hours and the lock is open, a place is sure, and the day lists the jobs on it", async () => {
  await open();
  const life = makeLife(mockAt);
  show({}, { body: { ...life, duties: life.duties.map((d) => ({ ...d, hours: [{ from: "06:00", to: "09:00" }] })) } });
  expect(text("finding")).toBe("Two places for three hours are clear of everything outside Health");
  tap("day-2027-01-09");
  expect(text("key")).toMatch(/^clear of everything outside Health/);
  expect(text("day")).toMatch(/, 6 AM to 9 AM.*9 AM to 6 PM: clear of everything outside Health/);
});
test("with no list here, whatever the reason, no place is called good or sure, and the headline says why", async () => {
  await open();
  for (const state of ["none", "opening"] as const) {
    show({}, { state, body: null });
    expect(text("finding")).toBe("Two places for three hours look clear of everything outside Health, but your regular jobs aren't known yet");
    tap("fold-times");
    tap("day-2027-01-09");
    expect([text("sure"), text("day"), text("key")].join()).not.toMatch(/(?<!looks )clear of/i);
    cleanup();
  }
});
test("nothing tells of a health job, locked or open, and the same words always say that they aren't counted", async () => {
  const life = makeLife(mockAt);
  const all = (a: Thing["a"], hours?: { from: string; to: string }[]) => ({ body: { ...life, duties: [{ a, t: "Made-up exercises", how: "daily", hours }] } });
  const hours = [{ from: "08:00", to: "17:00" }];
  // The same words with one behind it and with none.
  for (const a of ["health", "farm"] as const) {
    show({}, all(a, [{ from: "05:00", to: "06:00" }]));
    expect(text("finding")).toBe("Two places for three hours are clear of everything outside Health");
    tap("day-2027-01-09");
    expect(text("day")).toMatch(/: clear of everything outside Health/);
    cleanup();
  }
  await open();
  for (const body of [all("health", hours), all("health"), all("farm", [{ from: "05:00", to: "06:00" }])]) {
    show({}, body);
    expect(text("finding")).toBe("Two places for three hours are clear of everything outside Health");
    tap("day-2027-01-09");
    expect(text("day")).not.toMatch(/private|5 PM/);
    expect(text("plan")).not.toMatch(/exercises/);
    cleanup();
  }
});
test("two jobs of one name at one time are two lines of their day", () => {
  const said = jest.spyOn(console, "error").mockImplementation(() => undefined);
  const duty = { a: "farm" as const, t: "Made-up rounds", how: "daily", hours: [{ from: "08:00", to: "17:00" }] };
  show({}, { body: { ...makeLife(mockAt), duties: [duty, duty] } });
  tap("day-2027-01-09");
  expect(text("day").split(`${NO_NAME.farm}, 8 AM to 5 PM`).length).toBe(3);
  expect(said).not.toHaveBeenCalled(); // no two lines with one key
  said.mockRestore();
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
test("a long list is three rows and one that says how many more, and each fold opens exactly what it counted", () => {
  const life = makeLife(mockAt);
  const day = (n: number) => `2027-01-${String(n).padStart(2, "0")}`;
  const made = (i: number, over: Partial<Thing>): Thing => ({ k: `row-${i}`, t: `Row ${i}`, a: "farm", who: "me", when: "week", ...over });
  const back = (i: number, n: number) => made(i, { when: "parked", back: day(n) });
  const things = [...[6, 7, 8, 9, 10, 11, 12].map((n, i) => made(i, { by: day(n) })), ...[9, 19, 20, 28, 29, 30].map((n, i) => back(10 + i, n)), made(20, { when: "parked" }), made(21, { by: day(20), guess: true }), made(22, { by: day(15), guess: true })];
  show({}, { body: { ...life, things } });
  const seen = () => things.filter((t) => screen.getByTestId("plan").textContent!.match(new RegExp(`${t.t}(?!\\d)`))).length;
  expect(screen.getAllByTestId(/^last-/).map((r) => r.textContent!.slice(0, 5))).toEqual(["Row 0", "Row 1", "Row 2"]);
  expect(seen()).toBe(3);
  expect(text("fold-later")).toBe("Four moreNext is SaturdayShow");
  tap("fold-later");
  expect(seen()).toBe(7);
  expect(text("fold-around")).toBe("Two guessed daysThe first is around January 15Show");
  tap("fold-around");
  expect(seen()).toBe(9);
  expect(text("guess-0")).toBe("Row 22Your moveAround January 15");
  expect(text("fold-backs")).toBe("Six set aside, first back SaturdayShow");
  tap("fold-backs");
  expect(seen()).toBe(14);
  expect(text("back-more")).toBe("One more");
  tap("back-more");
  expect(mockPush).toHaveBeenLastCalledWith("/aside/all");
  expect(text("aside")).toBe("One set aside with no date");
  tap("aside");
  expect(mockPush).toHaveBeenCalledTimes(2);
  // A guess never stands among the firm days, however near it is.
  cleanup();
  show({}, { body: { ...life, things: [made(23, { by: day(8), guess: true })] } });
  expect([screen.queryByTestId("fold-later"), screen.queryByTestId("last-0"), text("fold-around")]).toEqual([null, null, "One guessed dayAround FridayShow"]);
  // Three or fewer have no row for more, and nothing set aside says so.
  cleanup();
  show({}, { body: { ...life, things: things.slice(0, 3) } });
  expect(["fold-later", "fold-backs", "aside"].filter((id) => screen.queryByTestId(id))).toEqual([]);
  expect(text("plan")).toContain("Nothing here is set aside.");
});
test("whose a thing with a last day is: his, Cain's by the one name for it, or someone else's", () => {
  const life = makeLife(mockAt);
  const made = (i: number, over: Partial<Thing>): Thing => ({ k: `row-${i}`, t: `Row ${i}`, a: "farm", who: "me", when: "week", by: `2027-01-${20 + i}`, shows: "all", ...over });
  const told = { ...made(3, {}), told: true };
  const says = [made(0, {}), made(1, { who: "cain" }), made(2, { who: "wait" }), told].map((t) => {
    cleanup();
    show({}, { body: { ...life, things: [t] } });
    return text("last-0").match(/Your move|With Cain|Cain has it|Waiting on Cain|Waiting on someone else/g);
  });
  expect(says).toEqual([["Your move"], ["Cain has it"], ["Waiting on someone else"], ["Waiting on Cain"]]);
});
test("a locked row is its name and its day, and one block under them counts the ones he can see", () => {
  const life = makeLife(mockAt);
  const made = (i: number, over: Partial<Thing>): Thing => ({ k: `row-${i}`, t: `Row ${i}`, a: "farm", who: "me", when: "week", by: `2027-01-${20 + i}`, ...over });
  const health = made(9, { a: "health", by: "2027-01-19" });
  show({}, { body: { ...life, things: [made(0, { shows: "all" }), made(1, { shows: "name", next: "Call" }), made(2, {}), made(3, {}), made(4, { shows: "name", next: "Call", by: undefined, when: "parked", back: "2027-01-25" }), health].map((t) => hidden(t)) } });
  expect(text("last-0")).toMatch(/^Row 0Your move/);
  expect(text("last-1")).toMatch(/^Row 1January 21$/);
  expect(text("last-2")).toMatch(/^Something for the farmJanuary 22$/);
  expect(text("locked-rows")).toMatch(/^Two of these are locked/);
  tap("fold-later");
  expect(text("locked-rows")).toMatch(/^Three of these/);
  tap("fold-backs");
  expect(text("back-0")).toMatch(/^Row 4January 25$/);
  expect(text("locked-rows")).toMatch(/^Four of these/);
  expect(screen.getAllByTestId("locked-rows")).toHaveLength(1);
  tap("fold-backs");
  expect(text("locked-rows")).toMatch(/^Three of these/);
  // One with a day to choose by, a guess and one put off: a name, a day, and nothing of what kind of thing it is.
  cleanup();
  const q = { q: "Which made-up fence?", opts: [], safe: "2027-01-18" };
  show({ days: null, state: "none" }, { body: { ...life, things: [made(5, { by: "2027-01-25", choice: q }), made(6, { by: "2027-01-26", who: "wait", whom: "the yard" }), made(7, { by: "2027-01-27", guess: true }), made(8, { by: undefined, when: "parked", back: "2027-01-28" })].map((t) => hidden(t)) } });
  tap("fold-around");
  tap("fold-backs");
  const farm = "Something for the farm";
  expect(["last-0", "last-1", "guess-0", "back-0"].map(text)).toEqual([`${farm}January 18`, `${farm}January 26`, `${farm}Around January 27`, `${farm}January 28`]);
  // The first has two days, and stands on one row with the one that binds, as any other does.
  expect(text("locked-rows")).toMatch(/^Four of these/);
  // That one of them is a choice is not told: it is gone from what the page has, and a short row would not say it if it were there.
  const held = made(5, { choice: q }), short = hidden(held);
  expect([short.choice, JSON.stringify(short).includes("hoice")]).toEqual([undefined, false]);
  cleanup();
  show({ days: null, state: "none" }, { body: { ...life, things: [{ ...short, by: undefined, choice: q }] } });
  expect(text("last-0")).toBe(`${farm}January 18`);
});
test("a danger that comes back later is never behind the count of those that do", () => {
  const things = [20, 21, 22, 23, 24, 25, 26, 27, 28].map((n): Thing => ({ k: `row-${n}`, t: `Row ${n}`, a: "farm", who: "me", when: "parked", back: `2027-01-${n}`, ...(n === 28 ? { danger: true } : {}) }));
  show({}, { body: { ...makeLife(mockAt), things } });
  tap("fold-backs");
  expect(document.body.textContent).toContain("Row 28");
  expect(document.body.textContent).not.toContain("Row 27");
});
test("a day to choose by says whose it is while it is to come, and one gone by is never one to choose by then", () => {
  const made = (k: string, over: Partial<Thing>, safe: string): Thing => ({ k, t: `Row ${k}`, a: "farm", who: "me", when: "week", choice: { q: "Which fence?", opts: [{ t: "One" }, { t: "Two" }], safe }, ...over });
  const things = [made("his", {}, "2027-01-18"), made("cains", { who: "cain" }, "2027-01-19"), made("gone", {}, "2027-01-02"), made("late", { who: "cain" }, "2027-01-02")];
  show({}, { body: { ...makeLife(mockAt), things } });
  expect([text("last-0"), text("last-1")]).toEqual(["Row hisTo decide by thenJanuary 18", "Row cainsCain is to ask you by thenJanuary 19"]);
  expect([screen.queryByTestId("last-2"), text("odd-0")]).toEqual([null, expect.stringMatching(/^Row goneYour answer was due /)]);
  cleanup();
  show({}, { body: { ...makeLife(mockAt), things: things.map((t) => hidden(t)) } });
  expect([screen.queryByTestId("last-2"), text("odd-0")]).toEqual([null, expect.stringMatching(/^Something for the farmWas due /)]);
});
test("what is due this week with no hours is said with the folds shut, and so is a calendar that wasn't read", () => {
  const life = makeLife(mockAt);
  const things = [6, 7, 8, 9].map((n): Thing => ({ k: `row-${n}`, t: `Row ${n}`, a: "farm", who: "me", when: "week", by: `2027-01-0${n}` }));
  const days = sampleDays(mockAt);
  show({ days: { ...days, events: [], read: { ...days.read, family: null } } }, { body: { ...life, things, duties: life.duties.slice(0, 1).map((d) => ({ ...d, a: "farm" as const })) } });
  expect(["odd", "later", "said", "times"].filter((id) => screen.queryByTestId(id))).toEqual([]);
  expect(text("unknown")).toBe("Four of yours are due in the next seven days with no hours given, so whether they fit isn't known.");
  expect(text("fold-later")).toBe("One moreNext is SaturdayShow");
  expect([text("fold-times"), text("fold-said")]).toEqual(["Exact timesShow", "Week by weekSome may be missingShow"]);
  tap("fold-later");
  expect(screen.getAllByTestId("unknown")).toHaveLength(1);
});
test("a day that is in no sum is said with the fold shut: in the picture it looks empty", () => {
  const days = sampleDays(mockAt);
  const day = (n: number): [string, string] => [new Date(2027, 0, n).toISOString(), new Date(2027, 0, n + 1).toISOString()];
  const over = (n: number[], read = days.read) => ({ days: { ...days, events: [], work: n.map(day), read } });
  show(over([12]));
  expect(text("fold-said")).toBe("Week by weekOne day blocked all day, left out of the hoursShow");
  cleanup();
  show(over([12, 20], { ...days.read, family: null }));
  expect(text("fold-said")).toBe("Week by weekTwo days blocked all day, left out of the hours. Some may be missingShow");
});
test("a quick second press on a fold is the same one, and a later one shuts it", () => {
  show();
  tap("fold-said");
  press("fold-said");
  expect(screen.getByTestId("said")).toBeTruthy();
  tap("fold-said");
  expect(screen.queryByTestId("said")).toBeNull();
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
  expect(text("finding")).toMatch(/places? for three hours looks? clear of everything outside Health, but your regular/);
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
  show({ days: { ...days, tz: "UTC", events: [on("one", "08:00", "12:00"), on("two", "13:00", "22:00")] } }, { body: { ...makeLife(mockAt), duties: [] } });
  tap("need-1");
  expect(text("day-2027-01-09")).toMatch(/(^|\D)1 hour(?!s)/);
});

test("rows pressed one right after another all open", async () => {
  show();
  const rows = ["fold-times", "fold-said", "fold-later", "fold-backs"].map((id) => screen.getByTestId(id));
  // As a browser does it: nothing is drawn between the presses, so none of them may go by what was drawn before.
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = false;
  rows.forEach((row) => row.click());
  await new Promise((done) => setTimeout(done, 50));
  env.IS_REACT_ACT_ENVIRONMENT = true;
  expect(["times", "said", "later", "backs"].filter((id) => !screen.queryByTestId(id))).toEqual([]);
});

test("a last day on something that could hurt someone is shown whatever its place, and a shut row says what it holds", () => {
  const life = makeLife(mockAt);
  const made = (k: string, over: Partial<Thing>): Thing => ({ ...life.things[0], k, t: `Made up ${k}`, a: "farm", choice: undefined, who: "me", whom: undefined, by: undefined, guess: undefined, back: undefined, danger: undefined, ...over });
  const things = [1, 2, 3, 4, 5].map((n) => made(`d${n}`, { by: `2027-03-0${n}` }));
  show({}, { body: { ...life, things: [...things, made("d6", { by: "2027-03-09", danger: true }), made("g1", { by: "2027-04-09", guess: true, danger: true }), made("b1", { back: "2027-05-01", danger: true })] } });
  expect(text("last-3")).toContain("Made up d6");
  expect(text("last-3")).toContain("Someone could get hurt");
  expect(text("fold-around")).toMatch(/Someone could get hurt\. Around/); // a guessed day has its own fold
  expect(text("fold-backs")).toContain("Someone could get hurt");
});

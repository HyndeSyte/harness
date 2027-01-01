import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { House, HouseRead } from "../../shared/house";
import type { Life } from "../../shared/life";
import { makeFixture, makeHouse, makeLife } from "../src/dev/fixture";
import type { Live } from "../src/sealed-live";
import { toBoard } from "../src/snapshot";
import { NO_NAME, hiddenDuty } from "../src/sums";

// Money and home, and the page of one room, over a made-up house.
const mockPush = jest.fn();
let mockN = "1";
let mockSpot: string | undefined;
let mockName: string | undefined;
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: mockPush, back: jest.fn(), canGoBack: () => false }), useNavigation: () => ({ getState: () => ({ routes: [], index: -1 }) }), useRoute: () => ({ key: "here" }), useLocalSearchParams: () => ({ n: mockN, spot: mockSpot, name: mockName }), usePathname: () => `/room/${mockN}` }));
const at = new Date(2027, 0, 5, 14, 7);
let mockNow = at;
const mockBoard = toBoard(makeFixture(at));
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
// The drawing itself, so a gap in a line can be counted.
jest.mock("react-native-svg", () => {
  const { createElement } = jest.requireActual<typeof import("react")>("react");
  const Svg = (p: { children?: import("react").ReactNode }) => createElement("svg", null, p.children);
  const Path = (p: { d: string; fill: string }) => createElement("path", { d: p.d, fill: p.fill });
  return { __esModule: true, default: Svg, Svg, Path, Circle: () => null, Line: () => null, Rect: () => null };
});
let mockLife: Live<Life>;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: mockLife, things: mockLife.body?.things ?? null }) }));
let mockHouse: Live<House>;
jest.mock("../src/house-live", () => ({ useHouse: () => mockHouse }));

import HousePage from "../src/app/house";
import RoomPage from "../src/app/room/[n]";
import { usePageWidth } from "../src/frame";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const house = makeHouse(at);
const life = makeLife(at);
const base = { reason: null, offline: false, busy: false, refresh: async () => {} };
const later = (minutes: number) => new Date(at.getTime() + minutes * 60_000);
const show = (page: "house" | number, over: Partial<Live<House>> = {}) => {
  if (page !== "house") mockN = String(page);
  mockHouse = { ...base, state: "open", body: house, ...over };
  render(
    <SafeAreaProvider>
      <ToastProvider>
        <SheetProvider>{page === "house" ? <HousePage /> : <RoomPage />}</SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
};
const tap = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
const text = (id: string) => screen.getByTestId(id).textContent!.replace(/\s/g, " ");
beforeEach(() => {
  mockPush.mockClear();
  mockNow = at;
  mockLife = { ...base, state: "open", body: life };
});
afterEach(cleanup);

test("one finding first, then what is off, then every room and plug, and what no reading covers", () => {
  show("house");
  expect(text("finding")).toBe("Two things at home are off");
  expect(text("off-0")).toBe("AtticSilent since 6:45 AM");
  expect(text("off-1")).toMatch(/^Seed shelf\d\d%, too damp since .+ or before\. Usually 45% to 60%$/);
  expect(screen.getAllByTestId(/^tile-/).map((t) => t.getAttribute("data-testid"))).toEqual(["Front room", "Study", "Attic", "Seed shelf", "Cellar floor", "Outside", "Guest unit"].map((n) => `tile-${n}`));
  expect(text("tile-Front room")).toMatch(/^Front room\d\d°\d\d% humidityHeating to 70°$/);
  expect(text("tile-Guest unit")).toBe("Guest unitOff");
  expect(text("plug-0")).toBe("Water pumpPump house2.4 watts");
  expect(text("blind")).toBe("No reading comes here for a leak, smoke, a door, a circuit or the freezer.");
});

test("a silent reading shows since when and never a number; one half silent is named beside the half that speaks", () => {
  show("house");
  expect(text("tile-Attic")).toBe("AtticSilent since 6:45 AM");
  cleanup();
  const reads = house.reads.map((r) => (r.k === "r2" ? { ...r, val: null, silent: true as const, at: house.reads.find((x) => x.k === "r7")!.at } : r));
  show("house", { body: { ...house, reads } });
  expect(text("tile-Front room")).toMatch(/^Front room\d\d°Humidity: silent since 6:45 AMHeating to 70°$/);
});

test("a room's unit that is off is named as the unit", () => {
  show("house", { body: { ...house, reads: house.reads.map((r) => (r.k === "r3" ? { ...r, state: "off" as const } : r)) } });
  expect(text("tile-Front room")).toMatch(/humidityUnit off$/);
});

test("with no range set, nothing is judged and the page says so", () => {
  show("house", { body: { ...house, reads: house.reads.map(({ low, high, ...r }) => r) } });
  expect(text("finding")).not.toMatch(/two/i);
  expect(screen.getByTestId("off").textContent).not.toMatch(/damp|warm/);
  expect(text("blind")).toMatch(/No reading has a usual range set, so nothing is called too warm or too damp\.$/);
});

test("a room opens by its place in the list, so no name is in the address", () => {
  show("house");
  tap("tile-Seed shelf");
  tap("plug-0");
  tap("off-0");
  expect(mockPush.mock.calls).toEqual([["/room/4"], ["/room/7"], ["/room/3"]]);
});

test("a tent opens its room at the tent, and the room's first thing opens it at the top", () => {
  const body: House = { ...house, reads: house.reads.map((r) => (r.name === "Seed shelf" ? { ...r, room: "Study" } : r)) };
  show("house", { body });
  tap("tile-Seed shelf");
  tap("tile-Study");
  expect(mockPush.mock.calls.map(([to]) => to)).toEqual(["/room/2?spot=2&name=Seed%20shelf", "/room/2"]);
  cleanup();
  const went: (string | null)[] = [];
  HTMLElement.prototype.scrollIntoView = function () { went.push(this.getAttribute("data-testid")); };
  [mockSpot, mockName] = ["2", "Seed shelf"];
  show(2, { body });
  expect(went).toEqual(["spot-Seed shelf"]);
  cleanup();
  // The list has changed since: another thing stands there, so the page stays at its top.
  mockName = "Boot rack";
  show(2, { body });
  expect(went.length).toBe(1);
  cleanup();
  mockSpot = mockName = undefined;
  show(2, { body });
  expect(went.length).toBe(1);
});

test("a resting unit is named as the unit, whatever it is called", () => {
  const body: House = { ...house, reads: house.reads.map((r) => (r.kind === "unit" && r.room === "Front room" ? { ...r, name: "Front room", state: "idle", val: 66 } : r)) };
  show("house", { body });
  expect(text("tile-Front room")).toMatch(/humidityUnit resting, set at 66°$/);
});

test("the last month is offered where the readings reach past a week, and says where they start", () => {
  show(2);
  tap("range-month");
  expect(text("chart-r4-said")).toMatch(/over the last month\. Nothing came on January 2\.$/);
  expect(text("chart-r4")).toMatch(/Dec 6Dec 16Dec 26Today/);
  tap("chart-r4-all");
  expect(within(screen.getByTestId("chart-r4-values")).getAllByRole("listitem").length).toBe(31);
  cleanup();
  const from = (n: number): House => ({ ...house, reads: house.reads.map((r) => ({ ...r, days: r.days.map((d, i) => (i < r.days.length - n ? null : d)) })) });
  show(1, { body: from(12) });
  tap("range-month");
  expect(text("chart-r1-said")).toMatch(/Nothing before December 25\.$/);
  cleanup();
  show(1, { body: from(7) });
  expect([screen.queryByTestId("range-month"), !!screen.queryByTestId("range-week")]).toEqual([null, true]);
});

test("what has to be done at home once a year stands in date order, and is not there without a day", () => {
  show("house");
  expect(screen.queryByTestId("upkeep")).toBeNull();
  cleanup();
  const job = (t: string, day: string, a: "home" | "farm" = "home") => ({ a, t, how: "once a year", day, shows: "all" as const });
  mockLife = { ...mockLife, body: { ...life, duties: [...life.duties, job("Gutters", "01-04"), job("Chimney", "02-29"), job("Hay barn", "03-01", "farm"), job("Filters", "01-20")] } };
  show("house");
  expect(screen.getAllByTestId(/^upkeep-/).map((r) => r.textContent)).toEqual(["FiltersBy January 20", "ChimneyBy February 28", "GuttersBy January 4, 2028"]);
});

test("a yearly job at home that is locked keeps its row without its name, and is counted among the locked", () => {
  const job = (t: string, day: string) => ({ a: "home" as const, t, how: "once a year", day });
  const duties = [{ ...job("Gutters", "01-14"), shows: "all" as const }, hiddenDuty(job("Made-up job", "01-20"))];
  mockLife = { ...mockLife, body: { ...life, things: [], duties } };
  show("house");
  expect(screen.getAllByTestId(/^upkeep-/).map((r) => r.textContent)).toEqual(["GuttersBy January 14", `${NO_NAME.home}By January 20`]);
  expect(screen.getByTestId("locked-rows").textContent).toMatch(/^One of these is locked/);
});

test("a page's width leaves out what the scrollbar takes", () => {
  const Wide = () => <>{usePageWidth()}</>;
  const wide = () => Number(render(<Wide />).container.textContent);
  const none = wide();
  jest.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(60);
  const some = wide();
  jest.restoreAllMocks();
  expect(none - some).toBe(60);
});

test("old readings say when they are from, and nothing in them is shown as now", () => {
  mockNow = later(45);
  show("house");
  expect(text("finding")).toBe("These readings are from 2:03 PM");
  expect(screen.queryByTestId("off")).toBeNull();
  for (const t of screen.getAllByTestId(/^(tile|plug)-/)) expect(t.textContent).not.toMatch(/\d(°|%| watts)/);
  // One silence in a tile is said once, however many of its readings share it.
  for (const t of screen.getAllByTestId(/^tile-/)) expect(t.textContent!.match(/Last heard/g)?.length ?? 0).toBeLessThan(2);
  cleanup();
  show(1);
  expect(text("chart-r1-at")).toBe("Last heard 2:03 PM");
});

test("with no readings it says why, and still shows what is open at home", () => {
  show("house", { state: "add", body: null });
  expect(text("finding")).toBe("The house readings aren't here yet");
  expect(text("finding-sub")).toBe("They show on devices you've added.");
  expect(text("open")).toContain("Hall paint");
  tap("has-home");
  tap("has-money");
  expect(mockPush.mock.calls).toEqual([["/part/home"], ["/part/money"]]);
  cleanup();
  mockLife = { ...base, state: "add", body: null };
  show("house", { state: "none", body: null });
  expect(text("open")).toMatch(/^MoreAll of home/);
});

test("no amount of money is on the page", () => {
  show("house");
  expect(screen.getByTestId("house").textContent).not.toMatch(/[$€£]|dollars/);
  expect(text("has-money")).toMatch(/No balances yet\.$/);
});

test("a day's line leaves its gap open, and says it in words", () => {
  show(2);
  const lines = screen.getByTestId("chart-r4-line");
  expect(lines.getAttribute("aria-hidden")).toBe("true");
  expect(lines.querySelectorAll('path[fill="none"]').length).toBe(2);
  expect(text("chart-r4-said")).toMatch(/Nothing came from 1:45 AM to 6:15 AM\.$/);
  expect(text("chart-r4-at")).toMatch(/^Now \d\d°$/);
});

test("every value is a list away, by the hour or the day", () => {
  show(2);
  expect(screen.getByTestId("chart-r4-all").getAttribute("aria-expanded")).toBe("false");
  tap("chart-r4-all");
  expect(within(screen.getByTestId("chart-r4-values")).getAllByRole("listitem").length).toBe(24);
  tap("range-week");
  const days = within(screen.getByTestId("chart-r4-values")).getAllByRole("listitem").map((d) => d.textContent);
  expect(days.length).toBe(7);
  expect(days.filter((d) => /Nothing came$/.test(d!)).length).toBe(1);
  expect(text("chart-r4-said")).toMatch(/over the last week\. Nothing came on Saturday\.$/);
});

test("a plug has its power, what it used, and each day of the week", () => {
  show(7);
  expect(text("finding")).toBe("Water pump is using 2.4 watts");
  expect(text("used")).toMatch(/^Used [\d.]+ kWh today so far and [\d.]+ kWh yesterday\.$/);
  expect(screen.queryByTestId("chart-r15")).toBeNull();
  tap("range-week");
  expect(text("chart-r15-said")).toMatch(/kWh in the last week\.$/);
});

test("a plug that measured nothing says that, with no watts, meter or line", () => {
  const body: House = { ...house, reads: house.reads.map((r) => (r.kind === "power" ? { ...r, val: 0, qs: r.qs.map(() => 0), days: r.days.map(() => [0, 0, 0]) } : r.kind === "energy" ? { ...r, val: 0, qs: r.qs.map(() => 0), days: r.days.map(() => [0, 0, 0]) } : r)) };
  show("house", { body });
  expect(text("plug-0")).toBe("Water pumpPump houseNo power measured in the last week, on or off not known");
  cleanup();
  show(7, { body });
  expect([text("finding"), text("room")]).toEqual(["Water pump: no power measured in the last week", expect.stringContaining("Whether it is on or off doesn't come here yet.")]);
  expect(text("room")).not.toMatch(/watt|\skWh|Last week|No temperature/);
  // The only plug, by the room's own name, is in the line at the top and isn't said again; beside a unit that line leaves it out.
  const as = (change: (r: HouseRead) => HouseRead[]): House => ({ ...body, reads: body.reads.flatMap((r) => (r.kind === "power" || r.kind === "energy" ? change({ ...r, name: "Pump house", room: "Pump house" }) : [r])) });
  const unit = house.reads.find((r) => r.kind === "unit")!;
  const temp = house.reads.find((r) => r.kind === "temp")!;
  const blank = () => screen.queryByTestId("blank")?.textContent ?? null;
  const words = "No power measured in the last week. Whether it is on or off doesn't come here yet.";
  cleanup();
  show(7, { body: as((r) => [r]) });
  expect([text("finding"), blank()]).toEqual(["Pump house: no power measured in the last week", null]);
  cleanup();
  show(7, { body: as((r) => (r.kind === "power" ? [r, { ...unit, k: "u9", name: "Pump unit", room: "Pump house" }] : [r])) });
  expect([text("finding"), blank()]).toEqual(["Pump house", words]);
  // A thermometer by the same name keeps its line.
  cleanup();
  show(7, { body: as((r) => (r.kind === "power" ? [r, { ...temp, k: "t9", name: "Pump house", room: "Pump house" }] : [r])) });
  expect([blank(), !!screen.queryByTestId("chart-t9"), !!screen.queryByTestId("chart-r14")]).toEqual([words, true, false]);
  tap("range-week");
  expect(text("room")).not.toMatch(/watt|\skWh/);
  expect([screen.getAllByTestId(/^chart-[a-z]+\d+$/).map((c) => c.getAttribute("data-testid")), screen.queryByTestId("used")]).toEqual([["chart-t9"], null]);
});

test("a plug that measured nothing with a silent meter says both, beside what else is off in the room too", () => {
  const at0 = (r: HouseRead): HouseRead => ({ ...r, val: 0, qs: r.qs.map(() => 0), days: r.days.map(() => [0, 0, 0]) });
  const reads = house.reads.map((r) => (r.kind === "power" ? at0(r) : r.kind === "energy" ? { ...at0(r), silent: true as const } : r));
  const temp = house.reads.find((r) => r.kind === "temp")!;
  const plug = reads.find((r) => r.kind === "power")!;
  for (const more of [[], [{ ...temp, k: "t9", name: "Shelf", room: plug.room, silent: true as const }]]) {
    cleanup();
    show(7, { body: { ...house, reads: [...reads, ...more] } });
    expect(text("blank")).toMatch(/^No power measured in the last week\. Meter: silent since .+\. Whether it is on or off doesn't come here yet\.$/);
  }
});

test("a room with a unit alone says so and draws nothing; one that isn't there says that", () => {
  show(6);
  expect(text("finding")).toBe("Guest unit: off");
  expect(screen.getByTestId("room").textContent).toContain("No temperature comes from this room.");
  expect(screen.queryByTestId("range-day")).toBeNull();
  cleanup();
  show(99);
  expect(text("finding")).toBe("That room isn't on the list");
});

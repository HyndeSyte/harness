import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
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
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack, canGoBack: () => mockStack.length > 1 }), useNavigation: () => mockNav, useRoute: () => ({ key: "here" }), useLocalSearchParams: () => ({ id: mockId }), usePathname: () => mockPath, Redirect: () => null }));
const mockNow = new Date(2027, 0, 5, 9, 0);
const mockBoard = toBoard(makeFixture(mockNow));
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
let mockLive: Live<Life>;
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: mockLive, things: mockLive.body?.things ?? null }) }));

import AsidePage from "../src/app/aside/[id]";
import Part from "../src/app/part/[id]";
import { shut, unlock } from "../src/lock";
import { seedBack } from "../src/components/Back";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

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
        <SheetProvider>{page === "part" ? <Part /> : <AsidePage />}</SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>,
  );
};
const tap = (id: string) => act(() => void fireEvent.click(screen.getByTestId(id)));
const text = (id: string) => screen.getByTestId(id).textContent!;
beforeEach(() => void (mockPush.mockClear(), mockReplace.mockClear()));
afterEach(() => (cleanup(), shut()));

test("a part says how much is his, draws when it is for, and puts the next thing first", () => {
  show("part", "farm");
  expect(text("finding")).toBe("Farm: four things are yours");
  expect(text("finding-sub")).toBe("Two need you now. One waits on someone. Cain is moving one. One set aside.");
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
    expect(text("finding").startsWith(l.a === "health" ? l.name : `${l.name}: `)).toBe(true);
    cleanup();
  }
  show("part", "cain");
  expect(text("finding")).toBe("Cain: nothing open is yours");
  expect(screen.getByText("Quicker calendar reading")).toBeTruthy();
  expect(screen.queryByTestId("next")).toBeNull();
  cleanup();
  show("part", "money");
  expect(text("part-note")).toBe("Bills, days and choices here come from your list. Balances, paid bills and spending aren't here, and won't be until a bank link is chosen.");
  cleanup();
  show("part", "nothing");
  expect(text("finding")).toBe("There is no part by that name");
});
test("a thing a question of Cain's stands for needs him now on its part's page, as Load never has it among what can wait", () => {
  const row = mockBoard.items[0].id, waiting = mockBoard.waiting, two = (tied?: string) => [0, 1].map((n) => ({ k: `${n}`.repeat(22), t: `Look at ${n}`, a: "home" as const, who: "me" as const, when: "month" as const, ...(n === 0 && tied ? { row: tied } : {}) }));
  mockBoard.waiting = [{ text: "May I book it?", link: "https://discord.com/channels/@me/1/900000000000000001", posted: mockBoard.madeAt, item: row }];
  for (const [tied, sub] of [[undefined, "Nothing else is open here."], [row, "One needs you now."]] as const) {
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
  const had = window.history.length;
  seedBack();
  expect([window.location.pathname, window.history.length]).toEqual(["/aside/farm", had + 2]);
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

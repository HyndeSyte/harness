import { act, cleanup, render, screen } from "@testing-library/react";
import { ExpoRoot, router, Stack } from "expo-router";
import { inMemoryContext } from "expo-router/build/testing-library/context-stubs";
import { type ReactNode, useEffect, useState } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Kept } from "../src/act-keep";

// A refusal counts as seen only where he can see its line. The app's own pages, sheet and bar, in the real router and its Stack:
// a page under another one stays drawn there, and runs.
jest.mock("../src/config", () => ({ config: { ...jest.requireActual("../src/config").config, fixture: true } }));
const mockBoard = { board: null, condition: "ready", reason: null, refreshing: false, refresh: async () => {} };
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ ...mockBoard, now: new Date() }) }));

// As it is in the package, which jest can't read.
jest.mock("standard-navigation", () => ({ createStandardNavigator: (NavigatorContent: unknown) => ({ type: "standard", version: 1, NavigatorContent }) }));

import { ACTS_OFF, ActsContext, type Acts } from "../src/acts";
import Decide from "../src/app/decide/[k]";
import Taps from "../src/app/taps";
import { Frame } from "../src/components/Frame";
import { makeLife } from "../src/dev/fixture";
import { plusDays } from "../src/calendar";
import { shut, unlock, watchAway } from "../src/lock";
import { SheetProvider, useSheet } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const life = makeLife(new Date());
const [ask, other] = life.things.filter((t) => t.choice && !t.end && t.a !== "health" && t.a !== "money");
const plain = life.things.find((t) => !t.choice && !t.end && t.who === "me" && t.a !== "health" && t.a !== "money")!;
const today = new Date().toISOString().slice(0, 10);
const drew = jest.fn<void, [string]>();
const no = (id: string, thing: Kept["thing"], over: Partial<Kept> = {}) => ({ id, thing, on: { act: "later", day: plusDays(today, 5) }, at: Date.now() - 1000, state: "refused", why: "It changed since", sends: [], ...over }) as Kept;
const taken = () => no("taken", plain, { state: "applied", on: { act: "done" }, heard: Date.now() });

const g = globalThis as { mockAway?: (e: Element) => boolean; mockOver?: (e: Element) => boolean; mockScroll?: () => void };
let sheet: ReturnType<typeof useSheet>, bar = false;
function Spy() {
  const s = useSheet();
  useEffect(() => void (sheet = s));
  return null;
}
const Layout = () => {
  const stack = <Stack screenOptions={{ headerShown: false, animation: "none" }} />;
  return <SheetProvider><Spy />{bar ? <Frame>{stack}</Frame> : stack}</SheetProvider>;
};
const context = inMemoryContext({ _layout: Layout, index: () => null, taps: Taps, "decide/[k]": Decide });
let more: (all: Kept[]) => Promise<void>;
/** His taps over the app. Newer ones come to it as it stands. */
function His({ first, children }: { first: Kept[]; children: ReactNode }) {
  const [all, setAll] = useState(first);
  useEffect(() => void (more = (next) => act(async () => setAll(next))), []);
  const acts: Acts = { ...ACTS_OFF, on: true, now: Date.now(), all, held: () => false, short: () => false, shut: () => false, drew };
  return <ActsContext.Provider value={acts}>{children}</ActsContext.Provider>;
}
const at = async (to: string, first: Kept[]) => {
  render(<SafeAreaProvider><ToastProvider><His first={first}><ExpoRoot context={context} location={to} /></His></ToastProvider></SafeAreaProvider>);
  await act(async () => {});
};
const go = (f: () => void) => act(async () => f());
/** What he has seen, once each line had its time to stand before him. */
const seen = async () => (await act(async () => void (await new Promise((f) => setTimeout(f, 600)))), [...new Set(drew.mock.calls.map(([id]) => id))]);
const look = (state: "hidden" | "visible") => go(() => { jest.spyOn(document, "visibilityState", "get").mockReturnValue(state); document.dispatchEvent(new Event("visibilitychange")); });

beforeAll(() => void (window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }));
beforeEach(async () => { bar = false; drew.mockClear(); await act(() => unlock(async () => true)); });
afterEach(() => { cleanup(); act(() => shut()); jest.restoreAllMocks(); g.mockAway = g.mockOver = undefined; });

test("on a page under another it isn't seen, and it is once he comes back to that page", async () => {
  await at("/taps", []);
  await go(() => router.push(`/decide/${ask!.k}`));
  await more([no("1", other!)]);
  expect(screen.getByTestId("taps-page").textContent).toContain("It changed since"); // drawn, under the question
  expect(screen.getByTestId("decide")).toBeTruthy();
  expect(await seen()).toEqual([]);
  await go(() => router.back());
  expect(screen.queryByTestId("decide")).toBeNull();
  expect(await seen()).toEqual(["1"]);
});
test("on the page in front it is, and the same question's page under another says nothing seen", async () => {
  await at(`/decide/${ask!.k}`, [no("1", ask!)]);
  expect(await seen()).toEqual(["1"]);
  await go(() => router.push(`/decide/${other!.k}`));
  await more([no("2", ask!)]);
  expect(await seen()).toEqual(["1"]);
  await more([no("3", other!), no("2", ask!)]);
  expect(await seen()).toEqual(["1", "3"]);
});
test("under a sheet it isn't, in the sheet it is, and once the sheet is gone it is on the page", async () => {
  await at("/taps", []);
  await go(() => sheet.openThing(plain));
  await more([no("2", plain), no("1", other!)]);
  expect(await seen()).toEqual(["2"]);
  jest.useFakeTimers();
  await go(() => sheet.close());
  await act(async () => void jest.advanceTimersByTime(1000));
  jest.useRealTimers();
  expect(await seen()).toEqual(["2", "1"]);
});
test("in the bar it is, on any page, but not under a sheet", async () => {
  bar = true;
  await at("/", []);
  await more([no("1", other!)]);
  expect(screen.getByTestId("tap-bar-line").textContent).toContain("It changed since");
  expect(await seen()).toEqual(["1"]);
  await go(() => router.push(`/decide/${ask!.k}`));
  await more([no("2", other!)]);
  expect(await seen()).toEqual(["1", "2"]);
  await more([taken()]);
  await go(() => sheet.openThing(plain));
  await more([no("3", other!)]);
  expect(await seen()).toEqual(["1", "2"]);
});
test("nor in a tab behind, or while the lock's cover lies over the page: it is when that is off", async () => {
  bar = true;
  const frames: FrameRequestCallback[] = [];
  const frame = () => act(async () => frames.splice(0).forEach((f) => f(0)));
  await at("/", []);
  jest.spyOn(window, "requestAnimationFrame").mockImplementation((f) => frames.push(f));
  const stop = watchAway(() => "black");
  await look("hidden");
  await more([no("1", other!)]);
  await look("visible");
  await frame();
  expect(document.getElementById("cover")).toBeTruthy();
  expect(await seen()).toEqual([]);
  await frame();
  await frame();
  expect(document.getElementById("cover")).toBeNull();
  expect(await seen()).toEqual(["1"]);
  stop();
});
test("a list of them: only a line that stood in view, with nothing over it, not the rest of the list", async () => {
  const row = (e: Element) => Number(e.closest('[role="group"]')!.getAttribute("data-testid")!.slice(4));
  let from = 0;
  g.mockAway = (e) => row(e) < from || row(e) > from + 1;
  g.mockOver = (e) => row(e) === 1;
  await at("/taps", ["0", "1", "2", "3", "4"].map((id) => no(id, other!)));
  expect(await seen()).toEqual(["0"]);
  from = 3;
  await go(() => g.mockScroll!());
  expect(await seen()).toEqual(["0", "3", "4"]);
  // Clear at one look only, it was passing.
  let looks = 0;
  g.mockOver = (e) => row(e) === 2 && looks++ > 0;
  from = 2;
  await go(() => g.mockScroll!());
  expect(await seen()).toEqual(["0", "3", "4"]);
});
test("a thing's own page and its sheet say an older one he hasn't seen, under the newest", async () => {
  await at(`/decide/${ask!.k}`, [no("2", ask!, { shown: Date.now() - 60_000 }), no("1", ask!)]);
  expect([screen.getByTestId("tap-older").textContent, await seen()]).toEqual([expect.stringMatching(/^An earlier tap: Not done/), ["1"]]);
  await go(() => sheet.openThing(plain));
  await more([taken(), no("3", plain)]);
  expect([screen.getByTestId("tap-older").textContent, await seen()]).toEqual([expect.stringMatching(/^An earlier tap: Not done/), ["1", "3"]]);
});

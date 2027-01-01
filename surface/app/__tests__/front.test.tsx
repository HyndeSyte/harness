import { act, cleanup, render, screen, within } from "@testing-library/react";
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

const g = globalThis as { mockAway?: (e: Element) => boolean; mockOver?: (e: Element) => boolean };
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
  expect(await seen()).toEqual(["0", "3", "4"]);
  // Clear at one look only, which asks at twelve points, it was passing.
  let asked = 0;
  g.mockOver = (e) => row(e) === 2 && asked++ >= 12;
  from = 2;
  expect(await seen()).toEqual(["0", "3", "4"]);
});
test("a thing's own page and its sheet say an older one he hasn't seen, under the newest", async () => {
  await at(`/decide/${ask!.k}`, [no("2", ask!, { shown: Date.now() - 60_000 }), no("1", ask!)]);
  expect([screen.getByTestId("tap-older").textContent, await seen()]).toEqual([expect.stringMatching(/^An earlier tap: Not done/), ["1"]]);
  await go(() => sheet.openThing(plain));
  await more([taken(), no("3", plain)]);
  expect([screen.getByTestId("tap-older").textContent, await seen()]).toEqual([expect.stringMatching(/^An earlier tap: Not done/), ["1", "3"]]);
});

// Where things lie, in points from the top of the window. The page scrolls from there down to `end`, under a top bar that ends at `bar`.
// The refusal's name starts at `top`, with its words right under it. `over`: where a bar of 20 lies over the page.
const LIE = { top: 100, name: 25, words: 42, bar: 52, end: 700, over: NaN };
let lie = LIE;
beforeEach(() => void (lie = LIE));
const lay = (over: Partial<typeof LIE> = {}) => {
  lie = { ...lie, ...over };
  const w = [...document.querySelectorAll('[role="status"]')].find((e) => e.textContent!.includes("It changed since"))!;
  const scrolls = (() => { let e = w.parentElement!; while (e.parentElement && !/auto|scroll/.test(getComputedStyle(e).overflowY)) e = e.parentElement; return e; })();
  Object.defineProperty(scrolls, "scrollHeight", { configurable: true, value: 5000 });
  const rect = (top: number, height: number) => ({ left: 20, right: 320, width: 300, top, height, bottom: top + height }) as DOMRect;
  jest.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const both = lie.top + lie.name;
    return this === scrolls ? rect(0, lie.end) : this === w ? rect(both, lie.words) : lie.name && this === w.previousElementSibling ? rect(lie.top, lie.name) : this === w.parentElement ? rect(lie.top, lie.name + lie.words) : rect(0, 0);
  });
  jest.spyOn(document, "elementFromPoint").mockImplementation((_x, y) => {
    const from = y - lie.top;
    return y < lie.bar || y >= lie.end || (y >= lie.over && y < lie.over + 20) ? document.body : from < 0 || from >= lie.name + lie.words ? scrolls : from < lie.name ? w.previousElementSibling : w;
  });
};
test("with its name under the top bar it isn't seen, though the words are clear: it is with both", async () => {
  await at("/taps", [no("1", other!)]);
  lay({ top: 30, name: 25, words: 42 });
  expect(await seen()).toEqual([]);
  lay({ top: 60 });
  expect(await seen()).toEqual(["1"]);
});
test("nor with half of its first line under the bar, though its middle is clear", async () => {
  bar = true;
  await at("/", [no("1", other!)]);
  lay({ top: 40, name: 0, words: 42 });
  expect(await seen()).toEqual([]);
  lay({ top: 52 });
  expect(await seen()).toEqual(["1"]);
});
test("nor with its last line cut off at the bottom", async () => {
  await at("/taps", [no("1", other!)]);
  lay({ top: 638, name: 25, words: 42 });
  expect(await seen()).toEqual([]);
  lay({ top: 633 });
  expect(await seen()).toEqual(["1"]);
});
test("nor with a bar over one line in the middle, clear as its top, middle and bottom are", async () => {
  await at("/taps", [no("1", other!)]);
  lay({ name: 25, words: 125, over: 200 }); // from 100 to 250: the bar lies from 200 to 220
  expect(await seen()).toEqual([]);
  lay({ over: NaN });
  expect(await seen()).toEqual(["1"]);
});
test("one taller than the room there is never counts, wherever it is scrolled to, and is still said", async () => {
  await at("/taps", [no("1", other!)]);
  for (const top of [200, 100, 52, 0, -100, -200, -250, -300]) { // 950 tall, in the 648 from 52 to 700
    lay({ top, name: 50, words: 900 });
    expect([top, await seen(), screen.getByTestId("tap-0").textContent]).toEqual([top, [], expect.stringContaining("It changed since")]);
  }
}, 20_000);
test("zoomed in with two fingers it counts only inside the part he sees", async () => {
  await at("/taps", [no("1", other!)]);
  const see = (o: object) => Object.defineProperty(window, "visualViewport", { configurable: true, value: { offsetLeft: 0, offsetTop: 0, width: 375, height: 700, ...o } });
  try {
    lay({ top: 400 }); // it ends at 467, and goes from 20 to 320 across
    for (const part of [{ height: 350 }, { height: 440 }, { offsetTop: 420, height: 250 }, { width: 200 }, { offsetLeft: 100, width: 275 }]) {
      see(part);
      expect([part, await seen()]).toEqual([part, []]);
    }
    see({});
    expect(await seen()).toEqual(["1"]);
  } finally {
    Reflect.deleteProperty(window, "visualViewport");
  }
}, 20_000);
test("and zoomed in, with all of it inside that part, it counts", async () => {
  await at("/taps", [no("1", other!)]);
  Object.defineProperty(window, "visualViewport", { configurable: true, value: { offsetLeft: 10, offsetTop: 390, width: 320, height: 90 } });
  try {
    lay({ top: 400 });
    expect(await seen()).toEqual(["1"]);
  } finally {
    Reflect.deleteProperty(window, "visualViewport");
  }
});
test("nor behind a toast, which no touch lands on", async () => {
  const toast = document.body.appendChild(Object.assign(document.createElement("div"), { id: "toast" }));
  await at("/taps", [no("1", other!)]);
  lay();
  expect(await seen()).toEqual([]);
  toast.remove();
  expect(await seen()).toEqual(["1"]);
});
test("a refusal on a thing's own page and sheet has its name in the box that is looked at", async () => {
  const told = (on: string) => ["tap-line", "tap-older"].map((id) => within(screen.getByTestId(on)).getByTestId(id).parentElement!.textContent);
  await at(`/decide/${ask!.k}`, [no("2", ask!), no("1", ask!)]);
  for (const s of told("decide")) expect(s!.startsWith(ask!.t)).toBe(true);
  await go(() => sheet.openThing(plain));
  await more([no("4", plain), no("3", plain)]);
  for (const s of told("thing-sheet")) expect(s!.startsWith(plain.t)).toBe(true);
});

// An opening with no signal: noted on the device, and counted once there is signal (src/counts.ts).
import { render } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { makeFixture } from "../src/dev/fixture";
import { toBoard, type Board } from "../src/snapshot";

const mockKept = new Map<string, string>();
let mockRefuses = false;
jest.mock("@react-native-async-storage/async-storage", () => {
  const or = <T,>(v: T) => (mockRefuses ? Promise.reject(new Error("no storage")) : Promise.resolve(v));
  return { __esModule: true, default: { getItem: (k: string) => or(mockKept.get(k) ?? null), setItem: async (k: string, v: string) => void mockKept.set(k, await or(v)), removeItem: async () => {} } };
});
jest.mock("expo-router", () => ({ usePathname: () => "/", useRouter: () => ({ push: jest.fn() }) }));

let signal = false;
Object.defineProperty(navigator, "onLine", { configurable: true, get: () => signal });
// Loaded here, with no signal, as the page would be.
const { Screen } = require("../src/components/Screen") as typeof import("../src/components/Screen");
// Each load of the page is a fresh copy of the module.
type Page = typeof import("../src/counts");
function load(has: boolean): Page {
  signal = has;
  let page: Page | undefined;
  jest.isolateModules(() => (page = require("../src/counts")));
  return page!;
}
// What the Worker is sent; `takes` is its answer to a no-signal count.
let takes: () => object | Promise<object>;
let sent: string[];
const yes = { ok: true, status: 202, headers: { get: () => "application/json" }, json: async () => ({ v: 1 }) };
const g = globalThis as { __DEV__?: boolean };
beforeEach(() => {
  g.__DEV__ = false;
  jest.useFakeTimers({ now: new Date("2026-12-03T14:00:00Z") });
  mockKept.clear();
  mockRefuses = false;
  sent = [];
  takes = () => yes;
  globalThis.fetch = jest.fn(async (_, init) => {
    if (!signal) throw new TypeError("offline");
    const screen = init?.body ? (JSON.parse(String(init.body)) as { screen: string }).screen : null;
    if (screen) sent.push(screen);
    return (screen === "no-signal" ? await takes() : yes) as Response;
  });
});
afterEach(() => {
  g.__DEV__ = true;
  jest.useRealTimers();
});
const open = async (has: boolean) => {
  const page = load(has);
  await page.drawn();
  page.count("home");
  await jest.advanceTimersByTimeAsync(2000);
  return page;
};
const owed = () => sent.splice(0).filter((s) => s === "no-signal").length;
const nextDay = () => jest.setSystemTime(Date.now() + 86_400_000);

test("opened with no signal, then with it: counted once, after that opening's own count, and never again", async () => {
  await open(false);
  expect(sent).toEqual([]);
  expect([...mockKept.values()]).toEqual(["1 2026-12-03"]); // a number and a day, and nothing else
  await open(true);
  expect(sent).toEqual(["home", "no-signal"]);
  sent = [];
  await open(true);
  expect(sent).toEqual(["home"]);
});

test("a day has one at most, before it is counted and after; each other day has its own", async () => {
  await open(false);
  await open(false);
  await open(true);
  expect(owed()).toBe(1);
  await open(false);
  await open(true);
  expect(owed()).toBe(0);
  for (let i = 0; i < 2; i++) {
    nextDay();
    await open(false);
  }
  await open(true);
  expect(owed()).toBe(2);
});

test("one the Worker refuses, or that doesn't get there, is kept for the next time", async () => {
  await open(false);
  for (const fails of [() => ({ ok: false, status: 400 }), () => ({ ok: false, status: 0 }), () => Promise.reject(new TypeError("cut off"))]) {
    takes = fails;
    await open(true);
    expect(owed()).toBe(1);
  }
  takes = () => yes;
  await open(true);
  await open(true);
  expect(owed()).toBe(1);
});

test("two screens opened close together count it once", async () => {
  await open(false);
  takes = () => new Promise((r) => setTimeout(() => r(yes), 5000));
  const page = load(true);
  page.count("home");
  await jest.advanceTimersByTimeAsync(2000);
  page.count("roadmap");
  await jest.advanceTimersByTimeAsync(20_000);
  expect(sent).toEqual(["home", "no-signal", "roadmap"]);
});

test("two open tabs count it once: the second waits for the first, then finds nothing left to count", async () => {
  await open(false);
  takes = () => new Promise((r) => setTimeout(() => r(yes), 5000));
  let turn: Promise<unknown> = Promise.resolve();
  const names: string[] = [];
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: (name: string, f: () => Promise<void>) => (names.push(name), (turn = turn.then(f))) } });
  try {
    for (const tab of [load(true), load(true)]) tab.count("home");
    await jest.advanceTimersByTimeAsync(20_000);
  } finally {
    Reflect.deleteProperty(navigator, "locks");
  }
  expect([sent.sort(), new Set(names).size]).toEqual([["home", "home", "no-signal"], 1]);
});

test("only the kept things, shown on a page that loaded with no signal: not one already open as it went, nor one it came back to first", async () => {
  const page = load(true);
  signal = false;
  await page.drawn();
  const late = load(false); // nothing was kept: the first view came with the signal, which then went
  signal = true;
  await late.drawn();
  signal = false;
  await late.drawn();
  expect(mockKept.size).toBe(0);
});

test("with nowhere to keep it (a private window), nothing is noted and the screen is counted as before", async () => {
  mockRefuses = true;
  await open(false);
  await open(true);
  expect([sent, mockKept.size]).toEqual([["home"], 0]);
});

test("a screen notes it once his things are on it, not before", async () => {
  signal = false;
  const now = new Date();
  const at = (board: Board | null) => (
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
      <Screen state={{ board, condition: board ? "offline" : "loading", reason: null, refreshing: false, now, refresh: async () => {} }} heading={() => "Home"} testID="home">
        {() => null}
      </Screen>
    </SafeAreaProvider>
  );
  const { rerender, getByTestId } = render(at(null));
  await jest.advanceTimersByTimeAsync(0);
  expect(mockKept.size).toBe(0);
  rerender(at(toBoard(makeFixture(now))));
  await jest.advanceTimersByTimeAsync(0);
  expect([getByTestId("notice-text").textContent, mockKept.size]).toEqual([expect.stringContaining("offline"), 1]);
});

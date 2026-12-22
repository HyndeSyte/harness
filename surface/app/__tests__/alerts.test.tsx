import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { look, setOver, WANTED } from "../src/alerts";
import { AlertOver, Alerts, AlertTaps, OVER, WORDS } from "../src/components/Alerts";
import type { BoardState } from "../src/data";
import { makeFixture } from "../src/dev/fixture";
import { toBoard } from "../src/snapshot";

let mockPath = "/";
const mockRouter = { push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn(), setParams: jest.fn(), back: jest.fn(), canGoBack: () => true };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => mockPath, useLocalSearchParams: () => ({}) }));
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState }));
import Question from "../src/app/question";

// A browser and the Worker, stood in for: what each allows, and every ask of the Worker.
const URL_HERE = "https://web.push.apple.com/here";
const KEY = "BAEC";
type Sub = { endpoint: string; options: { applicationServerKey: ArrayBuffer }; unsubscribe: () => Promise<boolean> };
const subOf = (key = [4, 1, 2]): Sub => ({ endpoint: URL_HERE, options: { applicationServerKey: new Uint8Array(key).buffer }, unsubscribe: async () => ((sub = null), true) });
let sub: Sub | null;
let devices: Set<string>;
let key: string | null;
let last: string[];
let failed: object | null;
let site: "up" | "down" | "old";
let permission: string;
let alertsWorker: boolean;
let never: boolean;
let asked: [string, unknown][];
let hear: ((e: unknown) => void) | undefined;
const request = jest.fn(async () => (permission = "granted"));
const agent = (ua: string) => Object.defineProperty(navigator, "userAgent", { configurable: true, value: ua });
const PC = "Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15";

beforeEach(async () => {
  sub = null;
  devices = new Set();
  key = KEY;
  last = [];
  failed = null;
  site = "up";
  permission = "granted";
  alertsWorker = true;
  never = false;
  asked = [];
  agent(PC);
  setOver(false);
  jest.clearAllMocks();
  await AsyncStorage.clear();
  globalThis.fetch = jest.fn(async (path, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    asked.push([String(path), body]);
    if (site === "down") throw new TypeError("offline");
    const res = (type: string, more = {}): object => ({ ok: true, status: 200, headers: { get: () => type }, ...more });
    if (site === "old") return res("text/html") as Response;
    if (body?.on === true) devices.add(body.url);
    if (body?.on === false) devices.delete(body.url);
    return res("application/json", { json: async () => ({ v: 1, key, on: devices.has(body?.url), last, failed }) }) as Response;
  });
  AbortSignal.timeout ??= () => new AbortController().signal;
  const reg = {
    active: { postMessage: (_: string, [port]: MessagePort[]) => void (alertsWorker && port.postMessage(true)) },
    pushManager: { getSubscription: async () => sub, subscribe: () => (never ? new Promise(() => {}) : Promise.resolve((sub = subOf()))) },
  };
  const serviceWorker = { ready: Promise.resolve(reg), addEventListener: (_: string, f: typeof hear) => (hear = f), removeEventListener: () => (hear = undefined) };
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  // The page's half and the worker's of a message channel.
  class Channel {
    port1: { onmessage?: () => void; close: () => void } = { close: () => {} };
    port2 = { postMessage: () => this.port1.onmessage?.() };
  }
  Object.assign(window, { PushManager: class {}, MessageChannel: Channel, Notification: { get permission() { return permission; }, requestPermission: request } });
});
const words = () => screen.getByTestId("alerts-line").textContent;
const button = () => screen.queryByTestId("alerts-change");
const settle = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });

test("one tap turns this device on, one turns it off, and the line says which it is", async () => {
  permission = "default";
  render(<Alerts />);
  await settle();
  expect([words(), button()?.getAttribute("aria-label")]).toEqual([WORDS.off, "Turn on alerts"]);
  expect(request).not.toHaveBeenCalled(); // never asked before his tap
  fireEvent.click(button()!);
  expect(request).toHaveBeenCalledTimes(1); // straight from it
  await settle();
  expect([words(), button()?.getAttribute("aria-label"), [...devices]]).toEqual([WORDS.on, "Turn off alerts", [URL_HERE]]);
  fireEvent.click(button()!);
  await settle();
  expect([words(), sub, devices.size, await AsyncStorage.getItem(WANTED)]).toEqual([WORDS.off, null, 0, null]);
});

test("on, but its pushes don't get through: it says so in words, and off is still one tap", async () => {
  sub = subOf();
  devices.add(URL_HERE);
  failed = { status: 403, at: "2026-12-22T20:00:00.000Z" };
  render(<Alerts />);
  await settle();
  expect([words(), button()?.getAttribute("aria-label")]).toEqual([WORDS.failing, "Turn off alerts"]);
  fireEvent.click(button()!);
  await settle();
  expect([words(), devices.size]).toEqual([WORDS.off, 0]);
});

test("off works with no signal, since the browser ends it; on doesn't, and says so", async () => {
  sub = subOf();
  devices.add(URL_HERE);
  render(<Alerts />);
  await settle();
  site = "down";
  fireEvent.click(button()!);
  await settle();
  expect([words(), sub]).toEqual([WORDS.off, null]);
  fireEvent.click(button()!);
  await settle();
  expect(words()).toMatch(/didn't go through/);
});

test("a browser that never answers the ask ends in words, never a button left waiting", async () => {
  render(<Alerts />);
  await settle();
  never = true;
  jest.useFakeTimers();
  fireEvent.click(button()!);
  expect([words(), button()!.hasAttribute("disabled")]).toEqual(["Turning alerts on…", true]);
  await act(() => jest.advanceTimersByTimeAsync(31_000));
  jest.useRealTimers();
  expect(words()).toMatch(/didn't go through/);
  expect(button()!.hasAttribute("disabled")).toBe(false);
});

test("where alerts can't be on it says why, with no dead button", async () => {
  const cases: [string, () => void][] = [
    ["notsetup", () => (key = null)],
    ["notsetup", () => (site = "old")],
    ["unknown", () => (site = "down")],
    ["blocked", () => (permission = "denied")],
    ["homescreen", () => agent(IPHONE)],
    ["unsupported", () => delete (window as { PushManager?: unknown }).PushManager],
  ];
  for (const [state, make] of cases) {
    key = KEY;
    site = "up";
    permission = "granted";
    agent(PC);
    make();
    const { unmount } = render(<Alerts />);
    await settle();
    expect([state, words(), button()]).toEqual([state, WORDS[state as keyof typeof WORDS], null]);
    unmount();
  }
});

test("a worker that can't show alerts (the off switch) is never subscribed", async () => {
  jest.useFakeTimers();
  alertsWorker = false;
  await AsyncStorage.setItem(WANTED, "1");
  const got = look();
  await jest.advanceTimersByTimeAsync(15_000);
  expect([(await got).state, sub]).toEqual(["notready", null]);
  jest.useRealTimers();
});

test("ones he had on that ended are put back when the browser allows it; otherwise it says they stopped", async () => {
  await AsyncStorage.setItem(WANTED, "1");
  expect([(await look()).state, [...devices]]).toEqual(["on", [URL_HERE]]);
  sub = subOf([4, 9, 9]); // made with a key since replaced
  expect([(await look()).state, sub?.options.applicationServerKey.byteLength]).toEqual(["on", 3]);
  expect(new Uint8Array(sub!.options.applicationServerKey)[1]).toBe(1);
  sub = null;
  permission = "default";
  expect((await look()).state).toBe("stopped");
  expect(request).not.toHaveBeenCalled();
});

test("a tapped alert with the site open goes to the question, once per tap", () => {
  const { rerender } = render(<AlertTaps />);
  hear!({ data: { shell: [] } });
  expect(mockRouter.push).not.toHaveBeenCalled();
  hear!({ data: { question: true } });
  expect(mockRouter.push).toHaveBeenCalledWith("/question");
  mockPath = "/question";
  rerender(<AlertTaps />);
  hear!({ data: { question: true } });
  expect([mockRouter.push.mock.calls.length, mockRouter.setParams.mock.calls.length]).toEqual([1, 1]);
  mockPath = "/";
});

const q = (n: number) => `10000000000000000${n}`;
const rows = [1, 2].map((n) => ({ text: `Question ${n}?`, link: `https://discord.com/channels/@me/${q(0)}/${q(n)}`, posted: new Date().toISOString(), item: null }));
async function open(over: Partial<BoardState> = {}) {
  const now = new Date();
  mockState = { board: toBoard({ ...makeFixture(now), waiting: rows }), condition: "ready", reason: null, refreshing: false, now, refresh: jest.fn(async () => {}), ...over };
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
      <Question />
      <AlertOver />
    </SafeAreaProvider>,
  );
  await settle();
  await act(async () => new Promise((r) => setTimeout(r, 350)));
}

test("the question an alert was about opens alone, from a fresh view", async () => {
  last = [q(2)];
  await open();
  expect(mockState.refresh).toHaveBeenCalled();
  expect(screen.queryAllByTestId(/^wait-\d+$/).map((n) => n.getAttribute("data-testid"))).toEqual([`wait-${q(2)}`]);
  expect(screen.getByTestId("question-all")).toBeTruthy();
  expect([mockRouter.replace.mock.calls, mockRouter.dismissTo.mock.calls]).toEqual([[], []]);
});

test("one already answered goes to Home, which says so until he leaves", async () => {
  last = [q(7)];
  await open();
  expect(mockRouter.dismissTo).toHaveBeenCalledWith("/");
  expect(screen.getByTestId("alert-over").textContent).toBe(OVER);
  const shown = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  shown.mockRestore();
  expect(screen.queryByTestId("alert-over")).toBeNull();
});

test("when it can't be checked, everything that needs him opens, and nothing claims it is over", async () => {
  site = "down";
  await open({ condition: "offline" });
  expect([mockRouter.replace.mock.calls, screen.queryByTestId("alert-over")]).toEqual([[["/needs-you"]], null]);
});

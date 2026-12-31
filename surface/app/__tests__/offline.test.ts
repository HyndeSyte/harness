import { AWAY_MS, keepOffline, MISSING, signInAddress } from "../src/offline";

// The router's own start: where it finds the page.
let mockStarted = "";
jest.mock("expo-router/entry", () => void (mockStarted = globalThis.location.href));

// The page's side of the service worker: registered once the page has loaded, a new version looked for on
// every return, and an open page moved onto it only after he was away, never over words he typed.
const listeners: Record<string, (e: unknown) => void> = {};
const update = jest.fn(async () => undefined);
const register = jest.fn(async () => ({ update }));
let shown: "visible" | "hidden" = "visible";
let now = 1_000_000;
const show = (v: typeof shown) => {
  shown = v;
  document.dispatchEvent(new Event("visibilitychange"));
};
const away = (ms: number) => {
  show("hidden");
  now += ms;
  show("visible");
};
const reload = jest.fn();

beforeAll(() => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => shown });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { register, getRegistration: async () => ({ update }), addEventListener: (k: string, f: (e: unknown) => void) => void (listeners[k] = f) },
  });
  jest.spyOn(Date, "now").mockImplementation(() => now);
  document.body.innerHTML = '<script src="/_expo/entry-a.js"></script><textarea></textarea>';
  keepOffline(reload);
});
beforeEach(() => {
  reload.mockClear();
  update.mockClear();
});

test("registers the worker, and a return looks for a new version without a reload", async () => {
  expect(register).toHaveBeenCalledWith("/sw.js", { updateViaCache: "none" });
  listeners.message({ data: { shell: ["/_expo/entry-a.js"] } });
  away(AWAY_MS * 10);
  await Promise.resolve();
  expect(update).toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

test("a newer version reloads the page as he comes back, but not after a moment away or over typed words", () => {
  listeners.message({ data: { shell: ["/_expo/entry-b.js"] } });
  expect(reload).not.toHaveBeenCalled();
  away(AWAY_MS - 1);
  const box = document.querySelector("textarea")!;
  box.value = "half a message";
  away(AWAY_MS);
  expect(reload).not.toHaveBeenCalled();
  box.value = "";
  away(AWAY_MS);
  expect(reload).toHaveBeenCalledTimes(1);
});

test("a screen's file that is gone brings one clear question, and reloads on his yes", () => {
  const ask = jest.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const fail = (tag: string) => document.body.appendChild(document.createElement(tag)).dispatchEvent(new Event("error"));
  fail("img");
  expect(ask).not.toHaveBeenCalled();
  fail("script");
  expect(ask).toHaveBeenCalledWith(MISSING);
  expect(reload).not.toHaveBeenCalled();
  fail("script");
  expect(reload).toHaveBeenCalledTimes(1);
});

test("Sign in again marks its own address, on the screen he was on", () => {
  expect(signInAddress("https://app.example/area/farm?x=1")).toBe("https://app.example/area/farm?x=1&signin=1");
  expect(signInAddress("https://app.example/cain")).toBe("https://app.example/cain?signin=1");
  expect(signInAddress("https://app.example/?signin=1")).toBe("https://app.example/?signin=1");
});

// Left there, every later reload of the page would wait a minute on a weak signal instead of 4 seconds.
test("the mark is off the address before the router reads it, and the rest of the address stays", () => {
  const before = window.location.pathname;
  window.history.replaceState({ id: "k" }, "", "/area/farm?x=1&signin=1#top");
  jest.isolateModules(() => require("../entry"));
  expect(mockStarted).toBe(`${window.location.origin}/area/farm?x=1#top`);
  expect([window.location.href, window.history.state]).toEqual([mockStarted, { id: "k" }]);
  window.history.replaceState(null, "", before);
});

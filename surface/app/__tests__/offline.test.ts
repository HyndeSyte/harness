import { AWAY_MS, askNetwork, keepOffline } from "../src/offline";

// The page's side of the service worker: registered once the page has loaded, a new version looked for on
// every return, and an open page moved onto it only after he was away, never over words he typed.
const listeners: Record<string, (e: unknown) => void> = {};
const update = jest.fn(async () => undefined);
const register = jest.fn(async () => ({ update }));
const postMessage = jest.fn();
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
    value: { register, controller: { postMessage }, getRegistration: async () => ({ update }), addEventListener: (k: string, f: (e: unknown) => void) => void (listeners[k] = f) },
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

test("Sign in again asks the worker to wait for the network", () => {
  askNetwork();
  expect(postMessage).toHaveBeenCalledWith("network");
});

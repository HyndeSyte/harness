import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { clearAlert, look, setNotes, turnOff, turnOn, WANTED } from "../src/alerts";
import { AlertNotes, Alerts, AlertTaps, elsewhereLine, FULL, OVER, useSaw, WORDS } from "../src/components/Alerts";
import type { BoardState } from "../src/data";
import { makeFixture } from "../src/dev/fixture";
import { toBoard } from "../src/snapshot";

let mockPath = "/";
const mockRouter = { push: jest.fn(), replace: jest.fn(), dismissTo: jest.fn(), setParams: jest.fn(), back: jest.fn(), canGoBack: () => true };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, usePathname: () => mockPath, useLocalSearchParams: () => ({}) }));
let mockState: BoardState;
const mockCount = jest.fn();
jest.mock("../src/counts", () => {
  const real = jest.requireActual("../src/counts");
  return { ...real, count: (what: string) => (mockCount(what), real.count(what)) };
});
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState }));
import Question from "../src/app/question";

// A browser and the Worker, stood in for: what each allows, and every ask of the Worker.
const URL_HERE = "https://web.push.apple.com/here";
const PHONE_THERE = "https://web.push.apple.com/phone"; // another device of his
const KEY = "BAEC";
type Sub = { endpoint: string; options: { applicationServerKey: ArrayBuffer }; unsubscribe: () => Promise<boolean> };
const subOf = (key = [4, 1, 2], endpoint = URL_HERE): Sub => ({ endpoint, options: { applicationServerKey: new Uint8Array(key).buffer }, unsubscribe: async () => ((sub = null), true) });
let sub: Sub | null;
let made: number;
let devices: Set<string>;
let key: string | null;
let last: string[];
let failed: object | null;
let stopped: Record<string, string>;
let showing: { close: () => void }[];
let site: "up" | "down" | "old" | "full";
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
  stopped = {};
  showing = [];
  site = "up";
  permission = "granted";
  alertsWorker = true;
  never = false;
  asked = [];
  agent(PC);
  setNotes(null);
  jest.clearAllMocks();
  await AsyncStorage.clear();
  globalThis.fetch = jest.fn(async (path, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    asked.push([String(path), body]);
    if (site === "down") throw new TypeError("offline");
    const res = (type: string, more = {}): object => ({ ok: true, status: 200, headers: { get: () => type }, ...more });
    if (site === "old") return res("text/html") as Response;
    if (site === "full" && body?.on) return res("application/json", { ok: false, status: 507 }) as Response;
    if (body?.on === true) devices.add(body.url);
    if (body?.on === false) devices.delete(body.url);
    if (body?.on !== undefined) delete stopped[body.name];
    const says = { v: 1, key, on: devices.has(body?.url), last, failed, stopped: { ...stopped } };
    return res("application/json", { json: async () => says }) as Response;
  });
  AbortSignal.timeout ??= () => new AbortController().signal;
  const reg = {
    active: { postMessage: (_: string, [port]: MessagePort[]) => void (alertsWorker && port.postMessage(true)) },
    pushManager: { getSubscription: async () => sub, subscribe: () => (never ? new Promise(() => {}) : Promise.resolve((sub = subOf(undefined, `${URL_HERE}${++made}`)))) },
    getNotifications: async ({ tag }: { tag: string }) => (tag === "question" ? showing : []),
  };
  made = 0;
  const serviceWorker = { ready: Promise.resolve(reg), getRegistration: async () => reg, addEventListener: (_: string, f: typeof hear) => (hear = f), removeEventListener: () => (hear = undefined) };
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
  // The page's half and the worker's of a message channel.
  class Channel {
    port1: { onmessage?: () => void; close: () => void } = { close: () => {} };
    port2 = { postMessage: () => this.port1.onmessage?.() };
  }
  Object.assign(window, { PushManager: class {}, MessageChannel: Channel, Notification: { get permission() { return permission; }, requestPermission: request } });
});
const g = globalThis as { __DEV__?: boolean };
const q = (n: number) => `10000000000000000${n}`;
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
  expect([words(), button()?.getAttribute("aria-label"), [...devices]]).toEqual([WORDS.on, "Turn off alerts", [`${URL_HERE}1`]]);
  expect(await AsyncStorage.getItem(WANTED)).toBe(`${URL_HERE}1`);
  expect(asked.at(-1)).toEqual(["/alerts", { url: `${URL_HERE}1`, on: true, name: "Chrome on Windows" }]); // fixed words only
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

test("a browser that lost its address by itself: the Worker is told to drop that one before the new one, so dead ones never fill its list", async () => {
  devices.add(URL_HERE);
  await AsyncStorage.setItem(WANTED, URL_HERE);
  expect([(await look()).state, [...devices]]).toEqual(["back", [`${URL_HERE}1`]]);
  expect(await AsyncStorage.getItem(WANTED)).toBe(`${URL_HERE}1`);
  // With no way to tell it, nothing changes, and the old one is still known the next time.
  sub = null;
  const real = globalThis.fetch;
  globalThis.fetch = jest.fn(async (path, init) => (String(init?.body).includes('"on":false') ? Promise.reject(new TypeError("offline")) : real(path, init)));
  expect([(await look()).state, [...devices], await AsyncStorage.getItem(WANTED)]).toEqual(["stopped", [`${URL_HERE}1`], `${URL_HERE}1`]);
  globalThis.fetch = real;
  expect([(await look()).state, [...devices]]).toEqual(["back", [`${URL_HERE}2`]]);
});

test("Turn on takes a new address when the Worker dropped the browser's: its push service may have ended that one", async () => {
  sub = subOf(); // the browser still has it, the Worker doesn't
  render(<Alerts />);
  await settle();
  expect(words()).toBe(WORDS.off);
  fireEvent.click(button()!);
  await settle();
  expect([words(), sub?.endpoint, [...devices], await AsyncStorage.getItem(WANTED)]).toEqual([WORDS.on, `${URL_HERE}1`, [`${URL_HERE}1`], `${URL_HERE}1`]);
  // One the Worker holds, turned on again from an old view of this page, is kept.
  const { ready } = await look();
  expect([await turnOn(ready!), sub?.endpoint, [...devices]]).toEqual(["on", `${URL_HERE}1`, [`${URL_HERE}1`]]);
});

test("Turn off drops the address the browser lost too, and what the Worker didn't hear is told again at the next check", async () => {
  const lost = `${URL_HERE}-lost`;
  sub = subOf();
  devices = new Set([URL_HERE, lost, PHONE_THERE]);
  await AsyncStorage.setItem(WANTED, lost);
  const { ready } = await look();
  expect(await turnOff(ready!)).toBe("off");
  expect([[...devices], await AsyncStorage.getItem(WANTED)]).toEqual([[PHONE_THERE], null]);
  // Off with no signal: the browser ended both, and the Worker still counts them until the next check it hears.
  sub = subOf();
  devices = new Set([URL_HERE, lost, PHONE_THERE]);
  await AsyncStorage.setItem(WANTED, lost);
  site = "down";
  expect([await turnOff(ready!), sub, devices.size]).toEqual(["off", null, 3]);
  expect([(await look()).state, devices.size]).toEqual(["unknown", 3]);
  site = "up";
  stopped = { "Chrome on Windows": "2026-12-22T20:00:00.000Z" }; // a push failed there meanwhile: off, not stopped
  expect([(await look()).state, [...devices], stopped]).toEqual(["off", [PHONE_THERE], {}]);
  asked = [];
  expect([(await look()).state, asked]).toEqual(["off", [["/alerts", undefined]]]); // told once
});

test("a Turn off that did nothing leaves the device on, at the next check too", async () => {
  sub = { ...subOf(), unsubscribe: async () => false };
  devices.add(URL_HERE);
  await AsyncStorage.setItem(WANTED, URL_HERE);
  const { ready } = await look();
  site = "down";
  expect(await turnOff(ready!)).toBe("failed");
  site = "up";
  expect([(await look()).state, [...devices], await AsyncStorage.getItem(WANTED)]).toEqual(["on", [URL_HERE], URL_HERE]);
});

test("while Turn off waits for the Worker, a check in another tab finds alerts not wanted and doesn't put them back", async () => {
  sub = subOf();
  devices.add(URL_HERE);
  await AsyncStorage.setItem(WANTED, URL_HERE);
  const { ready } = await look();
  const real = globalThis.fetch;
  const kept: (string | null)[] = [];
  globalThis.fetch = jest.fn(async (path, init) => {
    if (String(init?.body).includes('"on":false')) kept.push(await AsyncStorage.getItem(WANTED), await AsyncStorage.getItem("cain-alerts-unheard"));
    return real(path, init);
  });
  // The address is written down before the ask, so a phone that sleeps during it still tells the Worker later.
  expect([await turnOff(ready!), kept]).toEqual(["off", [null, URL_HERE]]);
  expect(await AsyncStorage.getItem("cain-alerts-unheard")).toBeFalsy();
});

test("a storage fault once the browser has ended them doesn't turn alerts back on", async () => {
  sub = subOf();
  devices.add(URL_HERE);
  await AsyncStorage.setItem(WANTED, URL_HERE);
  const { ready } = await look();
  const end = sub.unsubscribe;
  sub.unsubscribe = async () => ((AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(new Error("full")), end());
  expect(await turnOff(ready!)).toBe("off");
  expect([(await look()).state, sub, devices.size, await AsyncStorage.getItem(WANTED)]).toEqual(["off", null, 0, null]);
});

test("an address the browser gives out again after a Turn off the Worker didn't hear stays on", async () => {
  sub = subOf(undefined, `${URL_HERE}1`);
  devices.add(`${URL_HERE}1`);
  const { ready } = await look();
  site = "down";
  expect(await turnOff(ready!)).toBe("off");
  site = "up";
  expect([await turnOn(ready!), sub?.endpoint]).toEqual(["on", `${URL_HERE}1`]);
  expect([(await look()).state, [...devices]]).toEqual(["on", [`${URL_HERE}1`]]);
});

test("a Turn off in another tab meanwhile keeps its own unheard address", async () => {
  await AsyncStorage.setItem("cain-alerts-unheard", URL_HERE);
  const real = globalThis.fetch;
  globalThis.fetch = jest.fn(async (path, init) => {
    if (String(init?.body).includes('"on":false')) await AsyncStorage.setItem("cain-alerts-unheard", `${URL_HERE}\n${PHONE_THERE}`);
    return real(path, init);
  });
  await look();
  expect(await AsyncStorage.getItem("cain-alerts-unheard")).toBe(PHONE_THERE);
});

// Holds up the answer to one ask of each kind named (or the read of what he was told), and notes every ask by its kind.
function slow() {
  const holds: Record<string, Promise<void>> = {};
  const asks: string[] = [];
  const wait = (kind: string) => {
    const held = holds[kind];
    delete holds[kind];
    return held;
  };
  const [fetchNow, read] = [globalThis.fetch, AsyncStorage.getItem];
  globalThis.fetch = jest.fn(async (path, init) => {
    const body = String(init?.body ?? "");
    const kind = /"on":false/.test(body) ? "the drop of an address" : /"on":true/.test(body) ? "a new address" : body ? "the ask about this device" : "the first ask";
    asks.push(kind);
    const answer = await fetchNow(path, init);
    await wait(kind);
    return answer;
  });
  AsyncStorage.getItem = async (k: string) => {
    const v = await read(k);
    if (k === "cain-alerts-said") await wait("what he was told");
    return v;
  };
  const hold = (kind: string) => {
    let go = () => {};
    holds[kind] = new Promise<void>((r) => (go = r));
    return () => (expect(holds).toEqual({}), go()); // it was reached
  };
  return { asks, hold, end: () => ([globalThis.fetch, AsyncStorage.getItem] = [fetchNow, read]) };
}
const comeBack = async () => {
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  await settle();
};

test.each([
  ["the first ask", ""],
  ["the ask about this device", ""],
  ["the ask about this device", ", having found them still on,"],
  ["the ask about this device", " and let go before his tap is done"],
  ["the drop of an address", ""],
  ["a new address", ""],
  ["what he was told", ""],
])("his tap is the last word: a check held at %s%s when he turns them off asks for nothing more, and neither turns them on again nor says they are", async (when, how) => {
  [sub, devices] = [subOf(), new Set([URL_HERE])];
  await AsyncStorage.setItem(WANTED, URL_HERE);
  render(<><AlertNotes /><Alerts /></>);
  await settle();
  expect(words()).toBe(WORDS.on);
  // Its push service ended it; he comes back to the page, and the check that would put it back is held up.
  if (!how.includes("still on")) devices.clear();
  const { asks, hold, end } = slow();
  const go = hold(when);
  await comeBack();
  asks.length = 0;
  const tapGoes = how.includes("before") ? hold("the drop of an address") : () => {};
  fireEvent.click(button()!);
  await settle();
  go();
  await settle();
  tapGoes();
  await settle();
  end();
  expect(asks).toEqual(["the drop of an address"]); // his own
  expect([words(), sub, [...devices], await AsyncStorage.getItem(WANTED), screen.queryByTestId("alert-stopped")]).toEqual([WORDS.off, null, [], null, null]);
});

test("two checks at once put his alerts back once, and his tap waits for both", async () => {
  [sub, devices] = [subOf(), new Set([URL_HERE])];
  await AsyncStorage.setItem(WANTED, URL_HERE);
  render(<Alerts />);
  await settle();
  devices.clear();
  const { asks, hold, end } = slow();
  // The first is held as it gives the new address, which the second finds the Worker without.
  const go = hold("a new address");
  await comeBack();
  devices.clear();
  await comeBack();
  fireEvent.click(button()!);
  await settle();
  go();
  await settle();
  end();
  expect([words(), sub, [...devices], await AsyncStorage.getItem(WANTED)]).toEqual([WORDS.off, null, [], null]);
  expect([made, asks.filter((a) => a === "a new address")]).toEqual([1, ["a new address"]]);
});

test("ten devices already on: it says to turn one off first, and the button works again once he has", async () => {
  site = "full";
  render(<Alerts />);
  await settle();
  fireEvent.click(button()!);
  await settle();
  expect([words(), button()?.getAttribute("aria-label"), button()?.hasAttribute("disabled")]).toEqual([FULL, "Turn on alerts", false]);
  site = "up";
  fireEvent.click(button()!);
  await settle();
  expect(words()).toBe(WORDS.on);
});

test("the sending key gone, or its Worker put back, where he had alerts on: it says they stopped, not that they were never set up", async () => {
  await AsyncStorage.setItem(WANTED, URL_HERE);
  sub = subOf();
  for (const make of [() => (key = null), () => (site = "old")]) {
    await AsyncStorage.removeItem("cain-alerts-said");
    setNotes(null);
    make();
    const { unmount } = render(<><AlertNotes /><Alerts /></>);
    await settle();
    expect([words(), screen.getByTestId("alert-stopped").textContent, button()]).toEqual([WORDS.ended, WORDS.ended, null]);
    unmount();
  }
  // A key again: back on by itself, at a new address, and both are news, one after the other.
  site = "up";
  key = KEY;
  const top = async () => {
    setNotes(null);
    const { unmount } = render(<><AlertNotes /><Alerts /></>);
    await settle();
    const said = screen.queryByTestId("alert-stopped")?.textContent;
    unmount();
    return said;
  };
  expect(await top()).toBe(WORDS.back);
  // Read at the top of Home, away from the Alerts title, so its first words say what is on again.
  expect(WORDS.back).toMatch(/^Alerts are on for this device again\./);
  key = null;
  expect([await top(), await top()]).toEqual([WORDS.ended, undefined]);
});

test("each tap on Turn on is counted by how it ended, by its name alone: he said no, the device refused, the Worker or the push service failed, it worked", async () => {
  const tapOn = async (wait = settle) => {
    fireEvent.click(button()!);
    await wait();
    return mockCount.mock.calls.splice(0).map(([what]) => what);
  };
  permission = "default";
  render(<Alerts />);
  await settle();
  expect(mockCount).not.toHaveBeenCalled(); // looking counts nothing
  request.mockImplementationOnce(async () => "default");
  expect(await tapOn()).toEqual(["on-no"]);
  request.mockImplementationOnce(async () => Promise.reject(new Error("private words")));
  expect(await tapOn()).toEqual(["on-refused"]);
  site = "full";
  expect(await tapOn()).toEqual(["on-worker"]);
  site = "up";
  sub = null; // the address the full Worker didn't take
  never = true;
  jest.useFakeTimers();
  expect(await tapOn(() => act(() => jest.advanceTimersByTimeAsync(31_000)))).toEqual(["on-push"]);
  jest.useRealTimers();
  never = false;
  expect(await tapOn()).toEqual(["on-worked"]);
  expect(await tapOn()).toEqual([]); // turning off is no try
  (AsyncStorage.getItem as jest.Mock).mockRejectedValueOnce(new Error("private words"));
  expect(await tapOn()).toEqual([]); // nor is a fault of the device's own storage any of the five
  if (button()?.getAttribute("aria-label") === "Turn off alerts") await tapOn();
  permission = "default";
  request.mockImplementationOnce(async () => (permission = "denied"));
  expect([await tapOn(), button()]).toEqual([["on-no"], null]);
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

test("a browser that never answers when an address is given up holds nothing: the check ends, the next one works, and so does off", async () => {
  await AsyncStorage.setItem(WANTED, URL_HERE);
  const stuck = () => ({ ...subOf(), unsubscribe: () => new Promise<boolean>(() => {}) });
  sub = stuck(); // the Worker dropped it, so the check gives it up for a new one
  jest.useFakeTimers();
  try {
    render(<Alerts />);
    await act(() => jest.advanceTimersByTimeAsync(31_000));
    expect([words(), made, [...devices]]).toEqual([WORDS.stopped, 0, []]); // never put back on the address that ended
    sub = subOf();
    await comeBack();
    expect([words(), [...devices]]).toEqual([WORDS.back, [`${URL_HERE}1`]]);
    sub = { ...stuck(), endpoint: `${URL_HERE}1` };
    fireEvent.click(button()!);
    await act(() => jest.advanceTimersByTimeAsync(31_000));
    expect([words(), devices.size, await AsyncStorage.getItem(WANTED)]).toEqual([WORDS.off, 0, null]);
  } finally {
    jest.useRealTimers();
  }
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
  await AsyncStorage.setItem(WANTED, URL_HERE);
  const got = look();
  await jest.advanceTimersByTimeAsync(15_000);
  expect([(await got).state, sub]).toEqual(["notready", null]);
  jest.useRealTimers();
});

test("ones he had on that ended are put back when the browser allows it; otherwise it says they stopped", async () => {
  await AsyncStorage.setItem(WANTED, URL_HERE);
  expect([(await look()).state, [...devices]]).toEqual(["back", [`${URL_HERE}1`]]);
  expect((await look()).state).toBe("on");
  sub = subOf([4, 9, 9]); // made with a key since replaced
  expect([(await look()).state, sub?.options.applicationServerKey.byteLength]).toEqual(["back", 3]);
  expect(new Uint8Array(sub!.options.applicationServerKey)[1]).toBe(1);
  sub = null;
  permission = "default";
  expect((await look()).state).toBe("stopped");
  expect(request).not.toHaveBeenCalled();
});

test("refused in the device's settings after he had them on: the Worker lets go of the address, and allowing it again puts alerts back", async () => {
  await AsyncStorage.setItem(WANTED, URL_HERE);
  sub = subOf();
  devices.add(URL_HERE);
  permission = "denied";
  site = "down";
  expect([(await look()).state, [...devices]]).toEqual(["unknown", [URL_HERE]]);
  site = "up";
  expect([(await look()).state, [...devices], await AsyncStorage.getItem(WANTED)]).toEqual(["blocked", [], URL_HERE]);
  expect(asked.at(-1)).toEqual(["/alerts", { url: URL_HERE, on: false }]);
  permission = "granted";
  expect([(await look()).state, [...devices]]).toEqual(["back", [`${URL_HERE}1`]]);
  // Never on here: nothing to let go of.
  await AsyncStorage.clear();
  permission = "denied";
  asked = [];
  expect([(await look()).state, asked]).toEqual(["blocked", [["/alerts", undefined]]]);
});

test("an address its push service ended is given up for a new one, and Home says at the top that alerts had stopped", async () => {
  await AsyncStorage.setItem(WANTED, URL_HERE);
  sub = subOf(); // the browser still has it, the Worker dropped it
  stopped = { "Chrome on Windows": "2026-12-22T20:00:00.000Z" };
  const top = () => screen.queryByTestId("alert-stopped")?.textContent;
  const { rerender } = render(<><AlertNotes /><Alerts key="1" /></>);
  await settle();
  expect([[...devices], sub?.endpoint, stopped]).toEqual([[`${URL_HERE}1`], `${URL_HERE}1`, {}]);
  expect([words(), top()]).toEqual([WORDS.back, WORDS.back]);
  // Said until he leaves, whatever is asked meanwhile.
  rerender(<><AlertNotes /><Alerts key="2" /></>);
  await settle();
  expect([words(), top()]).toEqual([WORDS.on, WORDS.back]);
  const shown = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  shown.mockRestore();
  expect(top()).toBeUndefined();
});

test("ones that stopped on another device: said at the top once for each time, and in the Alerts line until they are on again", async () => {
  stopped = { "Safari on iPhone": "2026-12-22T20:00:00.000Z" };
  const opening = async () => {
    setNotes(null);
    const { unmount } = render(<><AlertNotes /><Alerts /></>);
    await settle();
    const said = ["alert-stopped", "alerts-elsewhere"].map((id) => screen.queryByTestId(id)?.textContent);
    unmount();
    return said;
  };
  const line = elsewhereLine(["Safari on iPhone"]);
  expect([await opening(), await opening()]).toEqual([[line, line], [undefined, line]]);
  stopped = { "Safari on iPhone": "2026-12-23T20:00:00.000Z" };
  expect(await opening()).toEqual([line, line]);
  stopped = {};
  expect(await opening()).toEqual([undefined, undefined]);
});

const Shows = ({ ids }: { ids: string[] }) => (useSaw(ids), null);
const openedOf = () => asked.flatMap(([, b]) => ((b as { opened?: string[] } | undefined)?.opened ? [(b as { opened: string[] }).opened] : []));

test("questions he has on screen are said to be seen, once; one that comes to a page left open waits for a sign of him", async () => {
  jest.useFakeTimers();
  const { rerender } = render(<Shows ids={[q(1)]} />);
  await settle();
  rerender(<Shows ids={[q(1), q(2)]} />);
  await settle();
  rerender(<Shows ids={[q(2)]} />); // nothing new
  expect(openedOf()).toEqual([[q(1)], [q(1), q(2)]]);
  jest.advanceTimersByTime(61_000);
  rerender(<Shows ids={[q(2), q(3)]} />);
  await settle();
  expect(openedOf()).toHaveLength(2);
  // Under another screen, or in a hidden page, it isn't seen; a touch on it says it is.
  mockPath = "/item";
  rerender(<Shows ids={[q(2), q(3)]} />);
  fireEvent.pointerDown(document.body);
  mockPath = "/";
  const shown = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  rerender(<Shows ids={[q(2), q(3)]} />);
  fireEvent.keyDown(document.body);
  await settle();
  shown.mockRestore();
  expect(openedOf()).toHaveLength(2);
  site = "down";
  fireEvent.pointerDown(document.body);
  await settle();
  // It couldn't be said, so it is said again at a touch, but not at every one: 30 seconds on, then a minute.
  const touches = async (s: number) => {
    for (let i = 0; i < s; i += 5) {
      jest.advanceTimersByTime(5000);
      fireEvent.pointerDown(document.body);
      await settle();
    }
    return openedOf().length;
  };
  expect([await touches(25), await touches(5), await touches(55)]).toEqual([3, 4, 4]);
  site = "up";
  expect([await touches(5), await touches(120)]).toEqual([5, 5]);
  expect(openedOf().at(-1)).toEqual([q(2), q(3)]);
  jest.useRealTimers();
});

test("an alert still showing goes once he has seen or answered all it was about", async () => {
  const close = jest.fn();
  showing = [{ close }];
  last = [q(4), q(5), q(6)];
  const { rerender } = render(<Shows ids={[q(4)]} />);
  await settle();
  await clearAlert([q(5)]); // answered here
  expect(close).not.toHaveBeenCalled();
  rerender(<Shows ids={[q(4), q(6)]} />);
  await settle();
  expect(close).toHaveBeenCalledTimes(1);
  // With none showing, an answer asks nothing of the Worker.
  showing = [];
  asked = [];
  await clearAlert([q(5)]);
  expect(asked).toEqual([]);
});

test("a tapped alert with the site open goes to the question, once per tap", () => {
  const { rerender } = render(<AlertTaps />);
  hear!({ data: { shell: [] } });
  expect(mockRouter.push).not.toHaveBeenCalled();
  const taken = jest.fn();
  hear!({ data: { question: true }, ports: [{ postMessage: taken }] });
  expect(taken).toHaveBeenCalledTimes(1); // or the worker opens the question itself
  expect(mockRouter.push).toHaveBeenCalledWith("/question");
  mockPath = "/question";
  rerender(<AlertTaps />);
  hear!({ data: { question: true } });
  expect([mockRouter.push.mock.calls.length, mockRouter.setParams.mock.calls.length]).toEqual([1, 1]);
  mockPath = "/";
});

const rows = [1, 2].map((n) => ({ text: `Question ${n}?`, link: `https://discord.com/channels/@me/${q(0)}/${q(n)}`, posted: new Date().toISOString(), item: null }));
// `gets`: what the refresh after the tap does. By default a view comes from the site.
const fresh = async () => void (mockState = { ...mockState, loadedAt: Date.now() });
async function open(over: Partial<BoardState> = {}, gets: () => Promise<void> = fresh) {
  const now = new Date();
  mockState = { board: toBoard({ ...makeFixture(now), waiting: rows }), condition: "ready", reason: null, refreshing: false, now, loadedAt: 1, refresh: jest.fn(gets), ...over };
  render(
    <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } }}>
      <Question />
      <AlertNotes />
    </SafeAreaProvider>,
  );
  await settle();
  await act(async () => new Promise((r) => setTimeout(r, 350)));
}

test("the question an alert was about opens alone, from a fresh view", async () => {
  last = [q(2)];
  const close = jest.fn();
  showing = [{ close }];
  await open();
  expect(close).toHaveBeenCalled();
  expect(asked).toEqual([["/alerts", undefined], ["/alerts", { opened: [q(2)] }]]); // so it isn't told again in the morning
  expect(mockState.refresh).toHaveBeenCalled();
  expect(screen.queryAllByTestId(/^wait-\d+$/).map((n) => n.getAttribute("data-testid"))).toEqual([`wait-${q(2)}`]);
  expect(screen.getByTestId("question-all")).toBeTruthy();
  expect([mockRouter.replace.mock.calls, mockRouter.dismissTo.mock.calls]).toEqual([[], []]);
});

test("Back from an alert's question goes Home, as it says, whichever page the alert was tapped over", async () => {
  last = [q(2)];
  await open();
  fireEvent.click(screen.getByLabelText("Back to Home"));
  expect([mockRouter.dismissTo.mock.calls, mockRouter.back.mock.calls]).toEqual([[["/"]], []]);
});

test("a Worker from before alerts is asked once and never posted to, by a question seen or a screen counted", async () => {
  g.__DEV__ = false;
  try {
    for (const [where, posts] of [["old", []], ["up", ["/alerts", "/counts"]]] as const) {
      jest.resetModules();
      site = where;
      asked = [];
      const [{ sawQuestions }, { count }] = [require("../src/alerts"), require("../src/counts")] as [typeof import("../src/alerts"), typeof import("../src/counts")];
      expect(await sawQuestions([q(1)])).toBe(true);
      jest.useFakeTimers();
      count("home");
      await jest.advanceTimersByTimeAsync(2000);
      jest.useRealTimers();
      expect([where, asked.filter(([, body]) => body).map(([path]) => path), asked[0]]).toEqual([where, posts, ["/alerts", undefined]]);
    }
  } finally {
    g.__DEV__ = true;
  }
});

const cards = () => screen.queryAllByTestId(/^wait-\d+$/).length;
const went = () => [mockRouter.replace.mock.calls, mockRouter.dismissTo.mock.calls, screen.queryByTestId("alert-over")?.textContent];
const NEEDS_YOU = [[["/needs-you"]], [], undefined];

test("one already answered goes to Home, which says so until he leaves", async () => {
  last = [q(7)];
  const close = jest.fn();
  showing = [{ close }];
  await open();
  expect([went(), openedOf(), close.mock.calls.length]).toEqual([[[], [["/"]], OVER], [], 1]); // never shown, so never said to be opened
  expect(screen.getByTestId("alert-over").textContent).toBe(OVER);
  const shown = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  shown.mockRestore();
  expect(screen.queryByTestId("alert-over")).toBeNull();
});

test("when it can't be checked, everything that needs him opens, and nothing claims it is over", async () => {
  site = "down";
  await open({ condition: "offline" });
  expect(went()).toEqual(NEEDS_YOU);
});

// The view held is from before the question: it isn't there, which says nothing about whether it still waits.
test.each([
  ["stale", "up"],
  ["ready", "up"],
  ["problem", "up"],
  ["offline", "up"],
  ["stale", "down"],
  ["ready", "down"],
] as const)("no fresh view after the tap (%s, the Worker %s): never called answered, and still told again in the morning", async (condition, is) => {
  last = [q(7)];
  site = is;
  const close = jest.fn();
  showing = [{ close }];
  await open({ condition }, async () => {});
  expect([went(), openedOf(), close.mock.calls]).toEqual([NEEDS_YOU, [], []]);
});

test("a fresh view that is itself old, or doesn't carry every question, doesn't say one is answered", async () => {
  last = [q(7)];
  await open({ condition: "stale" });
  expect([went(), openedOf()]).toEqual([NEEDS_YOU, []]);
  cleanup();
  jest.clearAllMocks();
  await open({ board: { ...mockState.board!, waitingMore: 1 } });
  expect([went(), openedOf()]).toEqual([NEEDS_YOU, []]);
});

test("a slow refresh: nothing is judged or posted until it ends, then the question shows and is said once", async () => {
  last = [q(2)];
  const full = toBoard({ ...makeFixture(new Date()), waiting: rows });
  let done = () => {};
  await open({ board: { ...full, waiting: [] } }, () => new Promise((r) => (done = () => (void fresh(), (mockState.board = full), r()))));
  expect([went(), cards(), openedOf()]).toEqual([[[], [], undefined], 0, []]);
  await act(async () => done());
  await settle();
  expect([went(), cards(), openedOf()]).toEqual([[[], [], undefined], 1, [[q(2)]]]);
  for (let i = 0; i < 3; i++) fireEvent.pointerDown(document);
  await settle();
  expect(openedOf()).toEqual([[q(2)]]);
});

test("a question the kept view already holds shows with no fresh view, and counts as opened", async () => {
  last = [q(2)];
  await open({ condition: "offline" }, async () => {});
  expect([went(), cards(), openedOf()]).toEqual([[[], [], undefined], 1, [[q(2)]]]);
});

test("a new alert's tap takes away what Home said about the one before", async () => {
  setNotes({ over: true, stopped: "Stopped." });
  last = [q(2)];
  await open();
  expect([went(), screen.getByTestId("alert-stopped").textContent]).toEqual([[[], [], undefined], "Stopped."]);
});

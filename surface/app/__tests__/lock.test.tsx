import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { RP_ID, SITE_ORIGIN, toBase64url } from "../../shared/answer";
import type { Answering } from "../src/answering";
import { makeFixture, makeLife } from "../src/dev/fixture";
import { lanes } from "../src/life";
import { DAY_MS, endOf, hold, isLocked, LOCK_KEY, lockNow, prove, saysYes, shut, unlock, type Holder } from "../src/lock";
import { toBoard } from "../src/snapshot";

// The lock: what opens it, what never does, when it shuts, and that nothing behind it is on the page before then.
let mockK = "";
let mockPath = "";
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ k: mockK, id: "health" }), usePathname: () => mockPath, Redirect: () => null }));
const mockNow = new Date(2027, 0, 5, 9, 0);
const mockBoard = toBoard(makeFixture(mockNow));
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
const mockLife = makeLife(mockNow);
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: { state: "open", body: mockLife, reason: null, offline: false, busy: false, refresh: async () => {} }, things: mockLife.things }) }));
let mockDoor: Partial<Answering> = { phase: "ready", prove: null };
jest.mock("../src/answering", () => ({ ...jest.requireActual("../src/answering"), useAnswering: () => ({ ...jest.requireActual("../src/answering").ANSWERING_OFF, ...mockDoor }) }));

import Area from "../src/app/area/[id]";
import AsidePage from "../src/app/aside/[id]";
import Decide from "../src/app/decide/[k]";
import Part from "../src/app/part/[id]";
import { LockWatch, lockWords } from "../src/components/Lock";
import { ThingSheet } from "../src/components/Thing";
import { SheetProvider, useSheet } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const mine = lanes(mockLife.things, mockLife.duties, "2027-01-05").find((l) => l.a === "health")!;
const one = mockLife.things.find((x) => x.t === "Book a check-up")!;
const PAGES: Record<string, () => React.JSX.Element> = { part: () => <Part />, aside: () => <AsidePage />, decide: () => <Decide />, area: () => <Area />, sheet: () => <ThingSheet k={one.k} /> };
let again: (() => void) | null = null;
const show = (page: string) => {
  [mockK, mockPath] = [one.k, `/${page}/${page === "decide" ? one.k : "health"}`];
  const tree = () => (
    <SafeAreaProvider>
      <ToastProvider>
        <SheetProvider>
          <LockWatch />
          {PAGES[page]()}
        </SheetProvider>
      </ToastProvider>
    </SafeAreaProvider>
  );
  const { rerender } = render(tree());
  again = () => rerender(tree());
};
const press = () => act(async () => void fireEvent.click(screen.getByTestId("unlock")));
const locked = () => screen.queryByText("This is locked") !== null;
// Nothing of any health thing, in words, labels or anything else on the page. The area's own page is open for his workouts, so it says its name.
const nothing = (page = "") => {
  const html = document.documentElement.outerHTML;
  for (const t of mockLife.things.filter((x) => x.a === "health")) for (const s of [t.t, t.k]) expect(html).not.toContain(s);
  if (page !== "part") expect(html).not.toContain(mine.name);
};
let seen: DocumentState = "visible";
type DocumentState = "visible" | "hidden";
const turn = (to: DocumentState) => act(() => ((seen = to), void document.dispatchEvent(new Event("visibilitychange"))));
beforeAll(() => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => seen }));
beforeEach(() => void (mockDoor = { phase: "ready", prove: async () => true }));
afterEach(() => (cleanup(), act(() => (hold(null), shut())), localStorage.clear(), (seen = "visible"), jest.useRealTimers()));

// What a passkey sends back, with any part of it wrong.
const enc = new TextEncoder();
const ID = toBase64url(new Uint8Array([1, 2, 3]));
const asked = new Uint8Array(32).fill(7);
const like = <T,>(v: unknown): T => v as T;
async function reply(over: { id?: string; type?: string; origin?: string; challenge?: string; site?: string; flags?: number; short?: boolean } = {}, challenge = asked) {
  const said = { type: over.type ?? "webauthn.get", challenge: over.challenge ?? toBase64url(challenge), origin: over.origin ?? SITE_ORIGIN };
  const site = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(over.site ?? RP_ID)));
  const auth = new Uint8Array([...site, over.flags ?? 0x05, 0, 0, 0, 0]);
  const rawId = over.id ? enc.encode(over.id) : new Uint8Array([1, 2, 3]);
  return like<Credential>({ rawId, response: { clientDataJSON: enc.encode(JSON.stringify(said)), authenticatorData: over.short ? auth.slice(0, 36) : auth } });
}

test("only this passkey's answer to this question, here, with him verified, is a yes", async () => {
  expect(await saysYes(await reply(), ID, asked)).toBe(true);
  // Present without being verified (no Face ID) is a no.
  for (const wrong of [{ flags: 0x01 }, { flags: 0x04 }, { id: "other" }, { type: "webauthn.create" }, { origin: "https://elsewhere.example" }, { challenge: "AAAA" }, { site: "elsewhere.example" }, { short: true }])
    expect([wrong, await saysYes(await reply(wrong), ID, asked)]).toEqual([wrong, false]);
  expect(await saysYes(null, ID, asked)).toBe(false);
  expect(await saysYes(like<Credential>({ rawId: new Uint8Array([1, 2, 3]) }), ID, asked)).toBe(false);
});
test("it asks inside the tap, for the one passkey, verification required, a new question each time", async () => {
  const get = jest.fn(async (o?: CredentialRequestOptions) => reply({}, new Uint8Array(like<ArrayBuffer>(o!.publicKey!.challenge))));
  const first = prove({ get }, ID);
  expect(get).toHaveBeenCalledTimes(1);
  expect(await first).toBe(true);
  await prove({ get }, ID);
  const [a, b] = get.mock.calls.map(([o]) => o!.publicKey!);
  expect(a).toMatchObject({ userVerification: "required", rpId: RP_ID });
  expect(a.allowCredentials!.map((c) => toBase64url(new Uint8Array(like<ArrayBuffer>(c.id))))).toEqual([ID]);
  expect(toBase64url(new Uint8Array(like<ArrayBuffer>(a.challenge)))).not.toBe(toBase64url(new Uint8Array(like<ArrayBuffer>(b.challenge))));
  expect(await prove({ get: async () => Promise.reject(new Error("cancelled")) }, ID)).toBe(false);
  expect(
    await prove(
      {
        get: () => {
          throw new Error("no such thing");
        },
      },
      ID,
    ),
  ).toBe(false);
});
test.each(Object.keys(PAGES))("%s: nothing of it is on the page until the lock opens", async (page) => {
  show(page);
  expect(locked()).toBe(true);
  nothing(page);
  await press();
  expect(locked()).toBe(false);
  expect(screen.queryByTestId("unlock")).toBeNull();
});
test("money's things stay open; only health is behind it", () => {
  expect(["health", "money", "farm", null, undefined].map(isLocked)).toEqual([true, false, false, false, false]);
});
test("cancelled, it says it is still locked, and the one button tries again", async () => {
  let yes = false;
  mockDoor.prove = async () => yes;
  show("area");
  await press();
  expect(screen.getByText("It didn't open, so it is still locked.")).toBeTruthy();
  expect(screen.getByTestId("unlock").textContent).toBe("Try again");
  nothing();
  yes = true;
  await press();
  expect(locked()).toBe(false);
});
test("with no passkey here it says so and has no button", () => {
  for (const [phase, says] of [["none", /no passkey for the site/], ["off", /can't use a passkey/]] as const) {
    mockDoor = { phase, prove: null };
    show("area");
    expect(document.body.textContent).toMatch(says);
    expect(screen.queryByTestId("unlock")).toBeNull();
    nothing();
    cleanup();
  }
});
describe("a sheet that is up when the lock shuts", () => {
  const items = { health: { ...mockBoard.items[0], id: "check-up", area: "health" as const, move: "cain" as const, title: "Sample check-up", status: "Sample status" }, "his move": { ...mockBoard.items[0], id: "quote", area: "money" as const, move: "you" as const, title: "Sample quote", status: "Sample status" } };
  const WAYS: Record<string, () => void> = {
    "it is shut": () => act(shut),
    "4:00 AM comes": () => act(() => void jest.advanceTimersByTime(DAY_MS)),
  };
  test.each((["health", "his move"] as const).flatMap((i) => Object.keys(WAYS).map((way) => [i, way] as const)))("%s, %s: neither the item nor the message about it shows, and what he typed is there after", async (which, way) => {
    jest.useFakeTimers({ now: mockNow, doNotFake: ["queueMicrotask", "nextTick", "setImmediate"] });
    const item = items[which], board = { ...mockBoard, items: [...mockBoard.items, item] };
    function Opens() {
      const { openItem, openTalk } = useSheet();
      return <><button data-testid="opens" onClick={() => openItem(item, board)} /><button data-testid="talks" onClick={() => openTalk(item, "Sample words")} /></>;
    }
    mockBoard.items.push(item);
    render(<SafeAreaProvider><ToastProvider><SheetProvider><LockWatch /><Opens /></SheetProvider></ToastProvider></SafeAreaProvider>);
    const shown = () => /Sample/.test(document.documentElement.outerHTML);
    const box = () => document.querySelector("textarea");
    fireEvent.click(screen.getByTestId("talks"));
    expect([locked(), shown()]).toEqual([true, false]);
    fireEvent.click(screen.getByTestId("opens"));
    expect([locked(), shown()]).toEqual([true, false]);
    await press();
    expect([locked(), shown()]).toEqual([false, true]);
    WAYS[way]();
    expect([locked(), shown()]).toEqual([true, false]);
    await press();
    fireEvent.click(screen.getByTestId("sheet-talk"));
    expect(screen.getByTestId("talk-pin").textContent).toContain(item.title);
    fireEvent.change(box()!, { target: { value: "Half a thought" } });
    WAYS[way]();
    expect([locked(), shown(), box()]).toEqual([true, false, null]);
    await press();
    expect(box()!.value).toBe("Half a thought");
    mockBoard.items.pop();
  });
});
test("a yes to an earlier question opens nothing while a later one stands", async () => {
  const say: ((yes: boolean) => void)[] = [];
  const ask = () => new Promise<boolean>((r) => void say.push(r));
  const first = unlock(ask);
  act(shut);
  const second = unlock(ask);
  say[0](true);
  await first;
  show("area");
  expect(locked()).toBe(true);
  await act(async () => (say[1](true), await second));
  expect(locked()).toBe(false);
});
test("a yes that comes after it was shut opens nothing", async () => {
  let say = (_: boolean) => {};
  const asking = unlock(() => new Promise<boolean>((r) => (say = r)));
  act(shut);
  say(true);
  await asking;
  show("area");
  expect(locked()).toBe(true);
});
describe("a message sheet that is up when its item changes", () => {
  const health = { ...mockBoard.items[0], id: "check-up", area: "health" as const, move: "cain" as const, title: "Sample check-up" };
  const plain = { ...health, area: "home" as const, title: "Sample shelf" };
  const waits = { ...plain, move: "you" as const };
  const money = { ...plain, area: "money" as const, title: "Sample statement" };
  const priced = { ...plain, waits: "Sample quote of $350" };
  type Filed = typeof health | typeof plain | typeof waits | typeof money;
  // As it was opened, then as the board has it after (null: it left), one change after the other. The board
  // may already have it otherwise when an old copy of it is opened.
  test.each<[string, Filed, (Filed | null)[], Filed?]>([
    ["filed out of health", health, [plain]],
    ["filed out of health, then gone", health, [plain, null]],
    ["made his move, then gone", plain, [waits, null]],
    ["made his move, then not", plain, [waits, plain]],
    ["filed out of health before it was opened", health, [plain], plain],
    ["filed out of Money, then gone", money, [plain, null]],
    ["filed under Money, then not", plain, [money, plain]],
    ["given an amount, then not", plain, [priced, plain]],
  ])("%s: it stays locked, and open it shows what it was opened on", async (_, opened, after, before = opened) => {
    function Opens() {
      const { openTalk } = useSheet();
      return <button data-testid="talks" onClick={() => openTalk(opened, "Sample words")} />;
    }
    const tree = () => <SafeAreaProvider><ToastProvider><SheetProvider><LockWatch /><Opens /></SheetProvider></ToastProvider></SafeAreaProvider>;
    const items = mockBoard.items;
    mockBoard.items = [...items, before];
    const { rerender } = render(tree());
    const shown = () => /Sample/.test(document.documentElement.outerHTML);
    fireEvent.click(screen.getByTestId("talks"));
    expect(locked()).toBe(opened !== plain);
    for (const a of after) {
      mockBoard.items = a ? [...items, a] : items;
      rerender(tree());
      expect([locked(), shown()]).toEqual([true, false]);
    }
    await press();
    expect(screen.getByTestId("talk-pin").textContent).toContain(opened.title);
    act(shut);
    expect([locked(), shown()]).toEqual([true, false]);
    // The next sheet is judged afresh.
    mockBoard.items = [...items, plain];
    rerender(tree());
    if (opened === plain) {
      fireEvent.click(screen.getByTestId("talks"));
      expect(locked()).toBe(false);
    }
    mockBoard.items = items;
  });
});
// A phone that is one of his, and what its yes leaves behind.
const PHONE = { device: "one", passkey: "pass", free: false };
const FAKE = { doNotFake: ["queueMicrotask", "nextTick", "setImmediate"] as ("queueMicrotask" | "nextTick" | "setImmediate")[] };
const NINE = new Date(2027, 0, 5, 9, 0);
const FOUR = new Date(2027, 0, 6, 4, 0).getTime();
const clock = (at: Date | number) => jest.useFakeTimers({ ...FAKE, now: at });
const phone = async (at: Date = NINE) => {
  clock(at);
  mockDoor = { phase: "ready", id: "one", lock: PHONE, prove: async () => true };
  show("area");
  await press();
  expect(locked()).toBe(false);
};
// Nothing in memory is left, only what is stored.
const reload = () => {
  cleanup();
  const kept = localStorage.getItem(LOCK_KEY);
  act(() => hold(null));
  if (kept !== null) localStorage.setItem(LOCK_KEY, kept);
  show("area");
};
const wait = (ms: number) => act(() => void jest.advanceTimersByTime(ms));
const cover = () => document.getElementById("cover");
describe("a phone: one yes until 4:00 AM", () => {
  test("untouched, away, and loaded again it stays open; only the time and whose it was are kept", async () => {
    await phone();
    wait(3 * 3600_000);
    turn("hidden");
    wait(3 * 3600_000);
    turn("visible");
    expect(locked()).toBe(false);
    expect(JSON.parse(localStorage.getItem(LOCK_KEY)!)).toEqual({ at: NINE.getTime(), seen: Date.now(), device: "one", passkey: "pass" });
    mockDoor.prove = jest.fn(async () => true);
    reload();
    expect(locked()).toBe(false);
    expect(mockDoor.prove).not.toHaveBeenCalled();
  });
  test("in view it shuts by itself as 4:00 AM comes, not a moment before, and what was kept is gone", async () => {
    await phone();
    wait(FOUR - NINE.getTime() - 1);
    expect(locked()).toBe(false);
    wait(1);
    expect(locked()).toBe(true);
    nothing();
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
    await press();
    wait(3600_000);
    expect(locked()).toBe(false);
  });
  test("a phone that stopped its timers: coming back after 4:00 AM shuts it before the cover comes off, and a tap finds it shut", async () => {
    await phone();
    turn("hidden");
    jest.setSystemTime(FOUR);
    expect(locked()).toBe(false);
    turn("visible");
    expect([locked(), cover() !== null]).toEqual([true, true]);
    nothing();
    wait(100);
    expect(cover()).toBeNull();
    await press();
    jest.setSystemTime(FOUR + DAY_MS);
    act(() => void expect(lockNow()).toBe("shut"));
  });
  test("loaded a moment before 4:00 AM it is open, and at 4:00 AM it isn't", async () => {
    await phone();
    jest.setSystemTime(FOUR - 1);
    reload();
    expect(locked()).toBe(false);
    jest.setSystemTime(FOUR);
    reload();
    expect(locked()).toBe(true);
  });
  test("the next 4:00 AM, each side of it and over a change of the clocks, and never more than 24 hours on", () => {
    const end = (...a: [number, number, number, number, number]) => new Date(endOf(new Date(...a).getTime()));
    expect(end(2027, 0, 5, 3, 59)).toEqual(new Date(2027, 0, 5, 4, 0));
    expect(end(2027, 0, 5, 4, 0)).toEqual(new Date(2027, 0, 6, 4, 0));
    expect(end(2026, 11, 31, 23, 0)).toEqual(new Date(2027, 0, 1, 4, 0));
    // In New York the clocks go on at 2:00 AM on March 14 2027 and back on November 7. In UTC these are plain days.
    for (const [m, d] of [[2, 13], [10, 6]] as const) {
      expect(end(2027, m, d, 21, 0)).toEqual(new Date(2027, m, d + 1, 4, 0));
      expect(end(2027, m, d + 1, 0, 30)).toEqual(new Date(2027, m, d + 1, 4, 0));
      const at = new Date(2027, m, d, 4, 0).getTime();
      expect(endOf(at)).toBe(Math.min(at + DAY_MS, new Date(2027, m, d + 1, 4, 0).getTime()));
    }
  });
  test("a clock set back to before the yes shuts it, in the page and loaded again", async () => {
    await phone();
    const kept = localStorage.getItem(LOCK_KEY)!;
    // Put right by a moment it stays.
    jest.setSystemTime(NINE.getTime() - 5000);
    turn("visible");
    expect(locked()).toBe(false);
    reload();
    expect([locked(), localStorage.getItem(LOCK_KEY)]).toEqual([false, kept]);
    jest.setSystemTime(NINE.getTime() - 5001);
    turn("visible");
    expect(locked()).toBe(true);
    localStorage.setItem(LOCK_KEY, kept);
    reload();
    expect(locked()).toBe(true);
  });
  test("a clock set back after the yes makes it no longer in an open page: the steady clock counts on", async () => {
    await phone();
    wait(18 * 3600_000);
    jest.setSystemTime(NINE.getTime() + 60_000);
    wait(3600_000 - 1);
    expect(locked()).toBe(false);
    wait(1);
    expect(locked()).toBe(true);
    reload();
    expect(locked()).toBe(true);
  });
  const at = NINE.getTime();
  const said = (o: object) => JSON.stringify({ at, seen: at, device: "one", passkey: "pass", ...o });
  test.each<[string, string]>([
    ["not JSON", "{"],
    ["nothing", "null"],
    ["no time", said({ at: undefined })],
    ["a time in words", said({ at: String(at) })],
    ["another device", said({ device: "two" })],
    ["another passkey", said({ passkey: "other" })],
    ["no passkey", said({ passkey: undefined })],
    ["a time to come", said({ at: at + 65_001 })],
    ["the day before", said({ at: at - DAY_MS })],
    ["never seen", said({ seen: undefined })],
  ])("what is stored is %s: shut, and it is thrown away when it was this device's", (_, stored) => {
    clock(at + 60_000);
    mockDoor = { phase: "ready", lock: PHONE, prove: async () => true };
    localStorage.setItem(LOCK_KEY, stored);
    show("area");
    expect(locked()).toBe(true);
    nothing();
    // Another tab's, with a newer passkey, isn't this one's to throw away.
    const own = /"one","passkey":"pass"/.test(stored);
    expect(localStorage.getItem(LOCK_KEY)).toBe(own ? null : stored);
  });
  test("a store that can't be read or written: open for this visit after a yes, and shut at 4:00 AM all the same", async () => {
    const no = () => {
      throw new Error("no store");
    };
    const spies = (["getItem", "setItem", "removeItem"] as const).map((k) => jest.spyOn(Storage.prototype, k).mockImplementation(no));
    await phone();
    turn("hidden");
    wait(3600_000);
    turn("visible");
    expect(locked()).toBe(false);
    wait(FOUR - Date.now());
    expect(locked()).toBe(true);
    await press();
    spies.forEach((s) => s.mockRestore());
    reload();
    expect(locked()).toBe(true);
  });
  test("what is stored can't be taken away: it still shuts at 4:00 AM, and when the device is no longer his", async () => {
    const stuck = jest.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new Error("no");
    });
    await phone();
    wait(FOUR - Date.now());
    expect(locked()).toBe(true);
    await press();
    expect(locked()).toBe(false);
    mockDoor = { ...mockDoor, lock: null };
    again!();
    expect(locked()).toBe(true);
    stuck.mockRestore();
  });
  test.each<[string, Holder | null]>([["is taken off his list", null], ["is another one", { ...PHONE, device: "two" }], ["has another passkey", { ...PHONE, passkey: "other" }]])("the device %s while it is open, phone or computer: shut at once, and the old yes never counts again", async (_, next) => {
    await phone();
    for (const lock of [next, PHONE, { ...PHONE, free: true }, next]) {
      mockDoor = { ...mockDoor, lock };
      again!();
      expect([lock, locked()]).toEqual([lock, !lock?.free]);
    }
  });
  test("a later yes in another tab counts when he comes back to this one; a stale one of this tab's doesn't", async () => {
    await phone();
    const old = localStorage.getItem(LOCK_KEY)!;
    turn("hidden");
    jest.setSystemTime(FOUR + 1000);
    localStorage.setItem(LOCK_KEY, said({ at: FOUR + 500 }));
    turn("visible");
    expect(locked()).toBe(false);
    turn("hidden");
    jest.setSystemTime(FOUR + DAY_MS);
    localStorage.setItem(LOCK_KEY, old);
    turn("visible");
    expect(locked()).toBe(true);
  });
  test("before the device is read nothing says locked, and what is kept is left alone", async () => {
    await phone();
    mockDoor = { phase: "loading", prove: null };
    reload();
    turn("visible");
    expect(document.body.textContent).not.toMatch(/lock/i);
    nothing();
    mockDoor = { phase: "ready", lock: PHONE, prove: async () => true };
    again!();
    expect(locked()).toBe(false);
  });
});
test("no passkey here when the site is opened: what is kept opens nothing, and is left for whose it is", () => {
  clock(NINE);
  const kept = JSON.stringify({ at: NINE.getTime(), seen: NINE.getTime(), device: "one", passkey: "pass" });
  localStorage.setItem(LOCK_KEY, kept);
  mockDoor = { phase: "none", lock: null, prove: null };
  show("area");
  expect([locked(), localStorage.getItem(LOCK_KEY)]).toEqual([true, kept]);
});
test("a request the phone dropped without an answer ends on the way back, once past its own time; its late yes opens nothing", async () => {
  clock(NINE);
  let say = (_: boolean) => {};
  mockDoor = { phase: "ready", lock: PHONE, prove: () => new Promise((r) => (say = r)) };
  show("area");
  await press();
  const off = () => (screen.getByTestId("unlock") as HTMLButtonElement).disabled;
  jest.setSystemTime(NINE.getTime() + 119_999);
  turn("visible");
  expect(off()).toBe(true);
  jest.setSystemTime(NINE.getTime() + 120_000);
  turn("visible");
  expect(off()).toBe(false);
  await act(async () => say(true));
  expect([locked(), localStorage.getItem(LOCK_KEY)]).toEqual([true, null]);
  await press();
  await act(async () => say(true));
  expect(locked()).toBe(false);
});
describe("an answer that comes late", () => {
  const T = NINE.getTime();
  const off = () => (screen.getByTestId("unlock") as HTMLButtonElement).disabled;
  let say = (_: boolean) => {};
  beforeEach(async () => {
    clock(NINE);
    mockDoor = { phase: "ready", lock: PHONE, prove: () => new Promise((r) => (say = r)) };
    show("area");
    await press();
  });
  // The page was frozen: no timer ran and nothing told it so.
  test.each([["just in time", 119_999, false], ["two minutes on", 120_000, true], ["the clock put right", -5000, false], ["the clock set back", -5001, true]])("%s", async (_, by, shuts) => {
    jest.setSystemTime(T + by);
    await act(async () => say(true));
    expect([locked(), localStorage.getItem(LOCK_KEY) === null]).toEqual([shuts, shuts]);
  });
  test("by the steady clock alone it is late too", async () => {
    jest.spyOn(performance, "now").mockReturnValue(performance.now() + 120_000);
    await act(async () => say(true));
    jest.restoreAllMocks();
    expect([locked(), localStorage.getItem(LOCK_KEY)]).toEqual([true, null]);
  });
  test("in view, one never answered ends by itself after two minutes; a no or another device ends its timer", async () => {
    wait(119_999);
    expect(off()).toBe(true);
    wait(1);
    expect(off()).toBe(false);
    for (const end of [() => say(false), () => hold({ ...PHONE, device: "two" })]) {
      await press();
      const n = jest.getTimerCount();
      await act(async () => end());
      expect(jest.getTimerCount()).toBe(n - 1);
    }
  });
});
describe("a page that slept in full view", () => {
  // None of these bubbles here, so only a listener that comes before the page's own hears those on the body.
  test.each([["focus", window], ["pageshow", window], ["online", window], ["resume", document], ["pointerdown", document.body], ["touchstart", document.body], ["keydown", document.body]] as [string, EventTarget][])("%s after 4:00 AM shuts it, and before then doesn't", async (name, at) => {
    await phone();
    const wake = () => act(() => void at.dispatchEvent(name === "keydown" ? new KeyboardEvent(name, { key: "a" }) : new Event(name)));
    jest.setSystemTime(FOUR - 1);
    wake();
    expect(locked()).toBe(false);
    jest.setSystemTime(FOUR);
    wake();
    expect(locked()).toBe(true);
  });
  test("it shuts at the end of whichever clock comes first, to the moment", async () => {
    await phone(new Date(NINE.getTime() + 7000));
    wait(3600_000);
    jest.setSystemTime(NINE.getTime() + 60_000);
    wait(18 * 3600_000 - 7001);
    expect(locked()).toBe(false);
    wait(1);
    expect(locked()).toBe(true);
  });
});
test("a yes a moment ahead of the clock doesn't cross 4:00 AM, stored or in the page", async () => {
  await phone(new Date(FOUR + 1000));
  const kept = localStorage.getItem(LOCK_KEY)!;
  jest.setSystemTime(FOUR);
  turn("visible");
  expect(locked()).toBe(false);
  jest.setSystemTime(FOUR - 1);
  turn("visible");
  expect(locked()).toBe(true);
  localStorage.setItem(LOCK_KEY, kept);
  reload();
  expect(locked()).toBe(true);
});
describe("the latest time the clock has shown", () => {
  test.each([["hours", 3600_000, true], ["a few minutes, as a phone puts it right", 600_000, false]])("set back by %s and loaded again", async (_, by, shuts) => {
    await phone();
    jest.setSystemTime(NINE.getTime() + 13 * 3600_000);
    turn("hidden");
    jest.setSystemTime(Date.now() - by);
    seen = "visible";
    reload();
    expect(locked()).toBe(shuts);
  });
  test("a clock that ran fast for a while and was put right: loaded again it is still open", async () => {
    await phone();
    jest.setSystemTime(NINE.getTime() + 3 * 3600_000);
    wait(60_000);
    jest.setSystemTime(NINE.getTime() + 120_000);
    wait(15_000);
    reload();
    expect(locked()).toBe(false);
  });
  test("set back while the page is open, its own clock lowers nothing: loaded again it is shut", async () => {
    await phone();
    wait(13 * 3600_000);
    jest.setSystemTime(NINE.getTime() + 60_000);
    wait(15_000);
    reload();
    expect(locked()).toBe(true);
  });
  test("it is written once a minute at most", async () => {
    await phone();
    const set = jest.spyOn(Storage.prototype, "setItem");
    wait(10 * 60_000);
    expect(set).toHaveBeenCalledTimes(10);
    set.mockRestore();
  });
});
test("a yes in another tab opens this one at once, asking or not, even one earlier than this tab's that ran out", async () => {
  clock(NINE);
  let say = (_: boolean) => {};
  mockDoor = { phase: "ready", lock: PHONE, prove: () => new Promise((r) => (say = r)) };
  show("area");
  const other = (at: number) => (localStorage.setItem(LOCK_KEY, JSON.stringify({ at, seen: at, device: "one", passkey: "pass" })), act(() => void window.dispatchEvent(new Event("storage"))));
  await press();
  other(NINE.getTime() - 1000);
  expect(locked()).toBe(false);
  await act(async () => say(false));
  expect(locked()).toBe(false);
  jest.setSystemTime(NINE.getTime() - 3600_000);
  other(Date.now());
  expect([locked(), localStorage.getItem(LOCK_KEY) !== null]).toEqual([false, true]);
});
test("with no browser, what opens it still has a name", () => {
  const no = jest.spyOn(globalThis, "navigator", "get").mockReturnValue(like<Navigator>(undefined));
  const words = lockWords("shut", "ready", true);
  no.mockRestore();
  expect(words).toBe("Face ID opens it for today.");
});
describe("a computer that is one of his has no lock", () => {
  const FREE = { ...PHONE, free: true };
  test.each(Object.keys(PAGES))("%s: it is simply there, with no button and no question, and stays past 4:00 AM", (page) => {
    clock(NINE);
    mockDoor = { phase: "ready", id: "one", lock: FREE, prove: jest.fn(async () => true) };
    show(page);
    const there = () => [locked(), screen.queryByTestId("unlock"), /lock/i.test(document.body.textContent!)];
    expect(there()).toEqual([false, null, false]);
    turn("hidden");
    expect(cover()).toBeNull();
    wait(2 * DAY_MS);
    turn("visible");
    expect(there()).toEqual([false, null, false]);
    expect(lockNow()).toBe("open");
    expect(mockDoor.prove).not.toHaveBeenCalled();
    expect(localStorage.getItem(LOCK_KEY)).toBeNull();
  });
});
describe("the cover", () => {
  test("out of sight an open page is covered at once, and shown again while still out of sight it stays", async () => {
    await phone();
    turn("hidden");
    // The whole page, above everything, in the page's own colour.
    expect(cover()!.style).toMatchObject({ position: "fixed", inset: "0", zIndex: "2147483647" });
    expect(cover()!.style.background).not.toBe("");
    act(() => void window.dispatchEvent(new Event("pageshow")));
    wait(100);
    expect(cover()).not.toBeNull();
    turn("visible");
    wait(100);
    expect([locked(), cover()]).toEqual([false, null]);
  });
  test("a yes read back while the page is out of sight is covered before it is drawn", async () => {
    await phone();
    seen = "hidden";
    reload();
    expect([locked(), cover() !== null]).toEqual([false, true]);
    turn("visible");
    wait(100);
    expect(cover()).toBeNull();
  });
  test("a locked page needs no cover", () => {
    show("area");
    turn("hidden");
    expect(cover()).toBeNull();
  });
});

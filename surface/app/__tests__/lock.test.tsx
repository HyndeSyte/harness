import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { RP_ID, SITE_ORIGIN, toBase64url } from "../../shared/answer";
import type { Answering } from "../src/answering";
import { makeFixture, makeLife } from "../src/dev/fixture";
import { lanes } from "../src/life";
import { AWAY_MS, isLocked, prove, QUIET_MS, saysYes, shut, unlock } from "../src/lock";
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
import { LockWatch } from "../src/components/Lock";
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
// Nothing of any health thing, in words, labels or anything else on the page.
const nothing = () => {
  const html = document.documentElement.outerHTML;
  for (const t of mockLife.things.filter((x) => x.a === "health")) for (const s of [t.t, t.k]) expect(html).not.toContain(s);
  expect(html).not.toContain(mine.name);
};
let seen: DocumentState = "visible";
type DocumentState = "visible" | "hidden";
const turn = (to: DocumentState) => act(() => ((seen = to), void document.dispatchEvent(new Event("visibilitychange"))));
beforeAll(() => Object.defineProperty(document, "visibilityState", { configurable: true, get: () => seen }));
beforeEach(() => void (mockDoor = { phase: "ready", prove: async () => true }));
afterEach(() => (cleanup(), act(shut), (seen = "visible"), jest.useRealTimers()));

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
  nothing();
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
    "two minutes away": () => (turn("hidden"), act(() => void jest.advanceTimersByTime(AWAY_MS)), turn("visible")),
    "five idle minutes": () => act(() => void jest.advanceTimersByTime(QUIET_MS + 100)), // a sheet takes the focus just after it opens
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
test("the lock shuts when this device's passkey goes or is another one", async () => {
  for (const next of [{ id: null, prove: null }, { id: "two", prove: async () => true }]) {
    mockDoor = { phase: "ready", id: "one", prove: async () => true };
    show("area");
    await press();
    expect(locked()).toBe(false);
    mockDoor = { phase: "ready", ...next };
    again!();
    expect(locked()).toBe(true);
    cleanup();
  }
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
describe("in view with nothing touched", () => {
  const FAKE = { now: mockNow, doNotFake: ["queueMicrotask", "nextTick", "setImmediate"] as ("queueMicrotask" | "nextTick" | "setImmediate")[] };
  const open = async () => {
    jest.useFakeTimers(FAKE);
    show("area");
    await press();
    expect(locked()).toBe(false);
  };
  const wait = (ms: number) => act(() => void jest.advanceTimersByTime(ms));
  const at = (type: string, x = 0) => act(() => void window.dispatchEvent(type === "pointermove" ? new MouseEvent(type, { screenX: x }) : new Event(type)));
  test("five minutes shuts it, and not a moment before", async () => {
    await open();
    wait(QUIET_MS - 1);
    expect(locked()).toBe(false);
    wait(1);
    expect(locked()).toBe(true);
    nothing();
  });
  test.each(["pointerdown", "pointermove", "touchstart", "touchmove", "wheel", "keydown", "input"])("a %s starts the five minutes again", async (type) => {
    await open();
    wait(QUIET_MS - 1000);
    at(type, 7);
    wait(QUIET_MS - 1);
    expect(locked()).toBe(false);
    wait(1);
    expect(locked()).toBe(true);
  });
  test.each([["scroll"], ["focusin"], ["focusin", "scroll"]])("a %s with no touch or key just before it is the page's own, and holds nothing open", async (...types) => {
    await open();
    at("pointerdown");
    for (let i = 0; i < 4; i++) (wait(60_000), types.forEach((t) => at(t)));
    wait(60_000 - 1);
    expect(locked()).toBe(false);
    wait(1);
    expect(locked()).toBe(true);
  });
  test("a move of the focus just after a key counts", async () => {
    await open();
    at("keydown");
    wait(5000);
    at("focusin");
    wait(QUIET_MS - 1);
    expect(locked()).toBe(false);
    wait(1);
    expect(locked()).toBe(true);
  });
  test("a scroll just after a touch counts, inside a list too, though it doesn't rise to the page", async () => {
    await open();
    at("touchmove");
    wait(5000);
    act(() => void document.body.firstElementChild!.dispatchEvent(new Event("scroll")));
    wait(QUIET_MS - 1);
    expect(locked()).toBe(false);
    wait(1);
    expect(locked()).toBe(true);
  });
  const WAKES: Record<string, () => void> = {
    "the page is hidden": () => turn("hidden"),
    "the page is shown": () => turn("visible"),
    "the page resumes": () => act(() => void document.dispatchEvent(new Event("resume"))),
    "the window has the focus": () => act(() => void window.dispatchEvent(new Event("focus"))),
    "nothing at all is said": () => wait(15_000),
  };
  test.each(Object.keys(WAKES))("a laptop that slept with the page in view and wakes with no input shuts: %s", async (wake) => {
    await open();
    jest.setSystemTime(mockNow.getTime() + QUIET_MS);
    expect(locked()).toBe(false);
    WAKES[wake]();
    expect(locked()).toBe(true);
    turn("visible");
    expect(locked()).toBe(true);
  });
  test("the window having the focus is no sign of him by itself", async () => {
    await open();
    wait(QUIET_MS - 1000);
    WAKES["the window has the focus"]();
    wait(1000);
    expect(locked()).toBe(true);
  });
  test("a pointer that is said to move but stays where it was is nobody", async () => {
    await open();
    at("pointermove", 7);
    wait(QUIET_MS - 1000);
    at("pointermove", 7);
    wait(1000);
    expect(locked()).toBe(true);
  });
  test("a laptop that slept with the page in view: the touch that wakes it shuts it, by either clock; so does a clock set back", async () => {
    for (const by of [QUIET_MS, -60_000]) {
      await open();
      jest.setSystemTime(mockNow.getTime() + by);
      expect(locked()).toBe(false);
      at("pointerdown");
      expect(locked()).toBe(true);
      cleanup();
      jest.useRealTimers();
    }
    await open();
    const steady = jest.spyOn(performance, "now").mockReturnValue(performance.now() + QUIET_MS);
    at("pointerdown");
    expect(locked()).toBe(true);
    steady.mockRestore();
  });
  test("a clock put right by a second shuts nothing", async () => {
    await open();
    jest.setSystemTime(mockNow.getTime() - 1000);
    at("pointerdown");
    wait(1000);
    expect(locked()).toBe(false);
  });
  test("out of sight isn't counted here, and coming back starts it again", async () => {
    await open();
    wait(QUIET_MS - 1000);
    turn("hidden");
    wait(AWAY_MS - 1000);
    turn("visible");
    wait(QUIET_MS - 1);
    expect(locked()).toBe(false);
    wait(1);
    expect(locked()).toBe(true);
  });
  test("opened again it counts from then, not from the last time", async () => {
    await open();
    wait(QUIET_MS);
    expect(locked()).toBe(true);
    wait(QUIET_MS);
    await press();
    wait(QUIET_MS - 1);
    expect(locked()).toBe(false);
  });
});
describe("away", () => {
  const cover = () => document.getElementById("cover");
  const open = async () => {
    jest.useFakeTimers({ now: mockNow, doNotFake: ["queueMicrotask", "nextTick", "setImmediate"] });
    show("area");
    await press();
  };
  test("out of sight it is covered at once; back within two minutes it is still open and uncovered", async () => {
    await open();
    turn("hidden");
    // The whole page, above everything, in the page's own colour.
    expect(cover()!.style).toMatchObject({ position: "fixed", inset: "0", zIndex: "2147483647" });
    expect(cover()!.style.background).not.toBe("");
    act(() => void jest.advanceTimersByTime(AWAY_MS - 1000));
    turn("visible");
    act(() => void jest.advanceTimersByTime(100));
    expect([locked(), cover()]).toEqual([false, null]);
  });
  test("two minutes away shuts it while still away", async () => {
    await open();
    turn("hidden");
    act(() => void jest.advanceTimersByTime(AWAY_MS));
    expect(locked()).toBe(true);
    nothing();
  });
  test("a phone that stopped its timers shuts it on the way back, before the cover comes off; so does a clock set back", async () => {
    for (const by of [AWAY_MS, -60_000]) {
      await open();
      turn("hidden");
      jest.setSystemTime(mockNow.getTime() + by);
      expect(locked()).toBe(false);
      turn("visible");
      expect(locked()).toBe(true);
      expect(cover()).not.toBeNull();
      nothing();
      act(() => void jest.advanceTimersByTime(100));
      expect(cover()).toBeNull();
      cleanup();
      jest.useRealTimers();
    }
  });
  test("shown again while still out of sight, he hasn't come back: the time away goes on", async () => {
    await open();
    turn("hidden");
    jest.setSystemTime(mockNow.getTime() + AWAY_MS - 1000);
    act(() => void window.dispatchEvent(new Event("pageshow")));
    expect(cover()).not.toBeNull();
    jest.setSystemTime(mockNow.getTime() + AWAY_MS + 1000);
    turn("visible");
    expect(locked()).toBe(true);
  });
  test("a locked page needs no cover", () => {
    show("area");
    turn("hidden");
    expect(cover()).toBeNull();
  });
});

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { RP_ID, SITE_ORIGIN, toBase64url } from "../../shared/answer";
import type { Answering } from "../src/answering";
import { makeFixture, makeLife } from "../src/dev/fixture";
import { AnsweredCard } from "../src/components/Answer";
import { laid, lanes } from "../src/life";
import { AWAY_MS, isLocked, prove, saysYes, shut, unlock } from "../src/lock";
import { sameWords, useShut } from "../src/asks";
import { needsYou } from "../src/model";
import { toBoard } from "../src/snapshot";

// The lock: what opens it, what never does, when it shuts, and that nothing behind it is on the page before then.
let mockK = "";
let mockPath = "";
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), useNavigation: () => ({ getState: () => undefined }), useRoute: () => ({ key: "" }), useLocalSearchParams: () => ({ k: mockK, id: "health" }), usePathname: () => mockPath, Redirect: () => null }));
const mockNow = new Date(2027, 0, 5, 9, 0);
let mockBoard = toBoard(makeFixture(mockNow));
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => ({ board: mockBoard, now: mockNow, condition: "ready", reason: null, refreshing: false, refresh: async () => {} }), useNow: () => mockNow }));
const mockLife = makeLife(mockNow);
let mockNone: string | false = false; // no list on this device, and why
jest.mock("../src/life-now", () => ({ useThings: () => ({ live: { state: mockNone || "open", body: mockNone ? null : mockLife, reason: null, offline: false, busy: false, refresh: async () => {} }, things: mockNone ? null : mockLife.things }) }));
let mockDoor: Partial<Answering> = { phase: "ready", prove: null };
jest.mock("../src/answering", () => ({ ...jest.requireActual("../src/answering"), useAnswering: () => ({ ...jest.requireActual("../src/answering").ANSWERING_OFF, ...mockDoor }) }));

import Area from "../src/app/area/[id]";
import AsidePage from "../src/app/aside/[id]";
import Decide from "../src/app/decide/[k]";
import Cain from "../src/app/cain";
import NeedsYou from "../src/app/needs-you";
import Part from "../src/app/part/[id]";
import { LockWatch } from "../src/components/Lock";
import { ThingSheet } from "../src/components/Thing";
import { SheetProvider, useSheet } from "../src/sheet";
import { ToastProvider } from "../src/toast";

const mine = lanes(mockLife.things, mockLife.duties, "2027-01-05").find((l) => l.a === "health")!;
const one = mockLife.things.find((x) => x.t === "Book a check-up")!;
const PAGES: Record<string, () => React.JSX.Element> = { part: () => <Part />, aside: () => <AsidePage />, decide: () => <Decide />, area: () => <Area />, sheet: () => <ThingSheet k={one.k} /> };
let again: (() => void) | null = null;
const AnswerCardHere = () => <AnsweredCard rows={[]} now={mockNow} shut={useShut(mockBoard)} />;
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
test.each([["the page of what needs him", () => <NeedsYou />], ["Cain's page", () => <Cain />]])("%s: a question about his health is only that there is one until the lock opens", async (_, page) => {
  const was = mockBoard;
  const link = (n: number) => `https://discord.com/channels/@me/111111111111111111/22222222222222222${n}`;
  const posted = mockNow.toISOString();
  const item = { ...needsYou(was)[0], id: "h1", title: "Ring about the knee", area: "health" as const };
  mockBoard = { ...was, items: [item], waiting: [{ text: one.t, link: link(1), posted, item: null }, { text: "Which hay to buy?", link: link(2), posted, item: null }] };
  render(<SafeAreaProvider><ToastProvider><SheetProvider>{page()}</SheetProvider></ToastProvider></SafeAreaProvider>);
  const all = () => document.documentElement.outerHTML;
  expect(screen.getAllByText("Something private needs your answer")).toHaveLength(2);
  expect(all()).toContain("Which hay to buy?");
  for (const s of [one.t, item.title, link(1)]) expect(all()).not.toContain(s);
  await act(async () => void fireEvent.click(screen.getAllByTestId("unlock")[0]));
  expect(screen.queryByText("Something private needs your answer")).toBeNull();
  for (const s of [one.t, item.title]) expect(all()).toContain(s);
  mockBoard = was;
});
test("an answered question whose row has left is only that there was one, unless his list says it isn't health", () => {
  const { result } = renderHook(() => useShut(mockBoard));
  expect(result.current({ text: "Ring about the knee?" })).toBe("A question from Cain");
  expect(result.current({ text: "Ring about the knee?", item: null })).toBeNull(); // still on the board
  expect(result.current({ text: mockLife.things.find((t) => t.a === "farm")!.t })).toBeNull();
});
// The card itself, over every state his list can be in and with it there. What it is about is on his list or nowhere.
test.each([false, "off", "none", "stopped", "opening", "waiting"] as const)("the card of one he answered has neither the question nor his answer while it is locked (list: %s)", async (state) => {
  const [was, door] = [mockBoard, mockDoor];
  const sent = (n: number, text: string, label: string) => ({ nonce: `${n}`.repeat(32), card: `${n}`.repeat(18), text, label, sent: mockNow.toISOString(), state: "sent" as const });
  mockNone = state;
  mockDoor = { phase: "ready", prove: async () => true, pending: [sent(1, "Ring about the knee?", "Use the left brace"), sent(2, one.t, "Morning is best")] };
  render(<SafeAreaProvider><AnswerCardHere /></SafeAreaProvider>);
  const html = () => document.documentElement.outerHTML;
  expect(screen.getByTestId(`answered-${"1".repeat(18)}`)).toBeTruthy();
  expect(screen.getByTestId(`answered-${"2".repeat(18)}`)).toBeTruthy();
  for (const s of ["knee", "brace", one.t, "Morning"]) expect(html()).not.toContain(s);
  await act(async () => void unlock(async () => true));
  for (const s of ["Ring about the knee?", "Use the left brace", one.t, "Morning is best"]) expect(html()).toContain(s);
  [mockNone, mockBoard, mockDoor] = [false, was, door];
});
test("with no list here, a question whose part of life isn't known is only that there is one, until the lock opens", async () => {
  const was = mockBoard;
  const ask = (text: string, n: number, item: string | null) => ({ text, link: `https://discord.com/channels/@me/111111111111111111/22222222222222222${n}`, posted: mockNow.toISOString(), item });
  mockNone = "none";
  mockBoard = { ...was, items: [{ ...needsYou(was)[0], id: "f1", title: "Which hay to buy?", area: "farm" }], waiting: [ask("Ring about the knee?", 1, null), ask("Which hay to buy?", 2, "f1")] };
  render(<SafeAreaProvider><ToastProvider><SheetProvider><NeedsYou /></SheetProvider></ToastProvider></SafeAreaProvider>);
  expect(screen.getAllByText("A question from Cain")).toHaveLength(1);
  expect(document.documentElement.outerHTML).not.toContain("knee");
  expect(document.documentElement.outerHTML).toContain("Which hay to buy?");
  await act(async () => void fireEvent.click(screen.getByTestId("unlock")));
  expect(document.documentElement.outerHTML).toContain("Ring about the knee?");
  [mockNone, mockBoard] = [false, was];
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
describe("an older item's sheet", () => {
  const item = { ...mockBoard.items[0], id: "check-up", area: "health" as const, title: "Sample check-up" };
  const board = { ...mockBoard, items: [...mockBoard.items, item] };
  function Opens() {
    const { openItem } = useSheet();
    return <button data-testid="opens" onClick={() => openItem(item, board)} />;
  }
  test("neither it nor the message about it shows once the lock shuts, and what he typed is still there after", async () => {
    mockBoard.items.push(item);
    render(
      <SafeAreaProvider>
        <ToastProvider>
          <SheetProvider>
            <Opens />
          </SheetProvider>
        </ToastProvider>
      </SafeAreaProvider>,
    );
    const shown = () => document.documentElement.outerHTML.includes(item.title);
    fireEvent.click(screen.getByTestId("opens"));
    expect([locked(), shown()]).toEqual([true, false]);
    await press();
    expect(shown()).toBe(true);
    fireEvent.click(screen.getByTestId("sheet-talk"));
    expect(screen.getByTestId("talk-pin").textContent).toContain(item.title);
    fireEvent.change(document.querySelector("textarea")!, { target: { value: "Half a thought" } });
    act(shut);
    expect([locked(), shown(), screen.queryByTestId("talk-pin")]).toEqual([true, false, null]);
    await press();
    expect(document.querySelector("textarea")!.value).toBe("Half a thought");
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
describe("away", () => {
  const cover = () => document.getElementById("cover");
  const open = async () => {
    show("area");
    await press();
    jest.useFakeTimers({ now: mockNow });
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

test("a question is the same one on his list when only its date or its amount is another", () => {
  const things = laid({ things: [{ ...mockLife.things[0], choice: undefined, t: "Made-up knee visit on Jan 12, $40?", a: "health" }] }, [], "2027-01-05");
  expect(things).toHaveLength(1);
  for (const q of ["Made-up knee visit on Jan 12?", "Made-up knee visit on Jan 14th?", "made-up knee visit on Jan 3, $55?"]) expect([q, sameWords(q, things).length]).toEqual([q, 1]);
  expect(sameWords("Made-up hay visit on Jan 12?", things)).toEqual([]);
});

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { bytesOf, challengeOf, deviceIdOf, verifyDeviceSig } from "../../shared/answer";
import { makeBoxPair, rawOf } from "../../shared/talk";
import type { Offer } from "../../shared/v6";
import { ActKeep } from "../src/act-keep";
import { ENROLL_AGAIN_MS, PENDING_KEY, WRITE_HEADER, type Pending } from "../src/answers";
import { ANSWERING_OFF, AnsweringContext, AnsweringProvider, useAnswering, type Answering, type WebEnv } from "../src/answering";
import type { BoardState } from "../src/data";
import { BOARD_KEY } from "../src/data";
import { deviceStore, type StoredDevice } from "../src/device";
import { FIXTURE_ASKS, makeFixture } from "../src/dev/fixture";
import { toBoard, type Board, type Row } from "../src/snapshot";

// Answering from the site, as he sees it on Needs you and Home: set-up once, a row's buttons, its line,
// Clear these, and the taps (a strong one asks for the passkey inside the tap itself).
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };
let mockPath = "/";
jest.mock("expo-router", () => ({ useIsFocused: () => true, useRouter: () => mockRouter, useLocalSearchParams: () => ({}), usePathname: () => mockPath, Redirect: () => null }));
let mockState: BoardState;
// The board and the app's one clock (a row reads only the clock: useNow).
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));

import Home from "../src/app/cain";
import NeedsYou from "../src/app/needs-you";
import { LockedPage, LockWatch } from "../src/components/Lock";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";
import { fakeIdb } from "./fixtures/idb";
import { countCrypto, settle } from "./fixtures/settle";
import { LOCK_KEY, shut, unlock, useLock } from "../src/lock";

// These are about the cards themselves, so the lock is open. What they are while it is shut is in marks.test.tsx.
beforeEach(async () => void (await unlock(async () => true)));
afterEach(shut);

// A stand-in browser object (a passkey, a credentials container) read as the type the code takes.
const like = <T,>(v: unknown): T => v as T;
const now = new Date("2026-12-07T14:02:00.000Z");
const DM = "100000000000000001";
const card = (n: number) => String(200000000000000000n + BigInt(n));
const offer = (n: number, choices: [string, boolean][]): Offer => ({ card: card(n), rev: "0123456789abcdef", choices: choices.map(([label, strong]) => ({ label, strong })) });
const row = (n: number, text: string, o: Offer | null): Row => ({
  text,
  link: `https://discord.com/channels/@me/${DM}/${card(n)}`,
  posted: new Date(now.getTime() - n * 3_600_000).toISOString(),
  item: null,
  ...(o ? { offer: o } : {}),
});
const ROWS = [
  row(1, "Is the shed layout right?", offer(1, [["Yes", false], ["Not needed", false]])),
  row(2, "Ship Cain 0.28.0?", offer(2, [["Ship it", true], ["Not needed", false]])),
  row(3, "A question waits in Discord", null),
];
const boardOf = (over: Partial<Board> = {}): Board => ({ ...toBoard({ ...makeFixture(now), waiting: ROWS }), asks: FIXTURE_ASKS, answers: [], devices: [], ...over });
const set = (board: Board) => {
  mockState = { board, condition: "ready", reason: null, refreshing: false, now, refresh: jest.fn(async () => {}) };
};
const metrics = { frame: { x: 0, y: 0, width: 375, height: 812 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const frame = (el: ReactElement) => (
  <SafeAreaProvider initialMetrics={metrics}>
    <ToastProvider>
      <SheetProvider>{el}</SheetProvider>
    </ToastProvider>
  </SafeAreaProvider>
);
const text = (id: string) => screen.getByTestId(id).textContent;

// --- as drawn, with the answering state handed in -----------------------------------------------

const answering = (over: Partial<Answering> = {}): Answering => ({ ...ANSWERING_OFF, setUp: jest.fn(), startOver: jest.fn(), choose: jest.fn(), clear: jest.fn(), ...over });
const showWith = (a: Answering, el: ReactElement) => render(<AnsweringContext.Provider value={a}>{frame(el)}</AnsweringContext.Provider>);

describe("as drawn", () => {
  beforeEach(() => set(boardOf()));

  test("a browser that can't answer here: every row stays a link to Discord, and nothing new shows", () => {
    showWith(ANSWERING_OFF, <NeedsYou />);
    expect(screen.queryByTestId("answer-setup")).toBeNull();
    expect(screen.queryAllByTestId(/choice/).length).toBe(0);
    expect(text(`wait-${card(1)}`)).toBe("Is the shed layout right?In Discord · asked todayOpen in Discord");
  });

  test("not set up: one Set up this device above the rows, and the rows stay links until it is done", () => {
    const a = answering({ phase: "none" });
    showWith(a, <NeedsYou />);
    expect(text("answer-setup-line")).toBe("Answer these here instead of in Discord. Set this device up once.");
    expect(text("answer-setup-go")).toBe("Set up this device");
    expect(screen.queryAllByTestId(/choice/).length).toBe(0);
    fireEvent.click(screen.getByTestId("answer-setup-go"));
    expect(a.setUp).toHaveBeenCalledTimes(1);
  });

  test("no row offers an answer: no set-up", () => {
    set(boardOf({ waiting: [ROWS[2]] }));
    showWith(answering({ phase: "none" }), <NeedsYou />);
    expect(screen.queryByTestId("answer-setup")).toBeNull();
  });

  test("a key Safari evicted, or a device removed, offers set-up again in plain words", () => {
    const { unmount } = showWith(answering({ phase: "none", note: "lost" }), <NeedsYou />);
    expect(text("answer-setup-line")).toBe("This device's answer key is gone. Set it up again to answer here.");
    unmount();
    showWith(answering({ phase: "none", note: "removed" }), <NeedsYou />);
    expect(text("answer-setup-line")).toBe("This device can't answer here any more. Set it up again to answer here.");
  });

  test("on iPhone or iPad in Safari, the Home Screen tip; a set-up that failed says why", () => {
    showWith(answering({ phase: "none", homeTip: true, error: "Set-up was cancelled. Tap Set up this device to try again." }), <NeedsYou />);
    expect(text("answer-home-tip")).toMatch(/^Tip: add this site to your Home Screen/);
    expect(text("answer-setup-error")).toBe("Set-up was cancelled. Tap Set up this device to try again.");
  });

  test("waiting on Discord: the six-digit code and what to tap, only when the signed snapshot holds this very device", () => {
    const a = answering({ phase: "waiting", enrollment: "yours", code: "123 456" });
    showWith(a, <Home />);
    expect(text("answer-setup")).toContain("Check Discord: tap Add it on the card showing this same code.");
    expect(text("answer-code")).toBe("123 456");
    fireEvent.click(screen.getByTestId("answer-start-over"));
    expect(a.startOver).toHaveBeenCalled();
  });

  test("waiting on home, another device waiting, or set-up ended: no code, plain words, and Start over", () => {
    for (const [enrollment, line] of [
      ["home", "Your code shows here within a minute or two, to check against the card in Discord. This page catches up by itself, so there's no need to start over."],
      ["another", "Another device is waiting for your OK in Discord. Tap No on that card, then start over here."],
      ["ended", "This set-up ended without your OK in Discord. Start over to try again."],
      ["unsure", "Not confirmed yet: this set-up may not have reached home. It's sent again by itself, so there's no need to start over."],
      ["lost", "No word from home about this set-up, so it may never have got there. Start over to try again."],
    ] as const) {
      const a = answering({ phase: "waiting", enrollment });
      const { unmount } = showWith(a, <NeedsYou />);
      expect(text("answer-setup-line")).toBe(line);
      expect(screen.queryByTestId("answer-code")).toBeNull();
      expect(text("answer-setup")).not.toContain("Add it");
      expect(getComputedStyle(screen.getByTestId("answer-start-over")).minHeight).toBe("44px");
      fireEvent.click(screen.getByTestId("answer-start-over"));
      expect(a.startOver).toHaveBeenCalled();
      unmount();
    }
  });

  test("set up: each row's choices as buttons, in order, and one tap answers; Open in Discord steps back", () => {
    const a = answering({ phase: "ready" });
    showWith(a, <NeedsYou />);
    expect(screen.queryByTestId("answer-setup")).toBeNull();
    expect([0, 1].map((i) => text(`wait-${card(1)}-choice-${i}`))).toEqual(["Yes", "Not needed"]);
    expect(screen.getByTestId(`wait-${card(2)}-choice-0`).getAttribute("aria-label")).toBe("Ship it");
    expect(screen.queryByTestId(`wait-${card(3)}-choices`)).toBeNull();
    fireEvent.click(screen.getByTestId(`wait-${card(1)}-choice-1`));
    expect(a.choose).toHaveBeenCalledWith(ROWS[0], 1);
    expect(text(`wait-${card(1)}`)).toContain("Open in Discord");
  });

  test("Clear these: one control for the ordinary choice two rows share; a strong choice never", () => {
    const a = answering({ phase: "ready" });
    showWith(a, <NeedsYou />);
    expect(screen.getAllByTestId(/^answer-clear-\d+$/).map((n) => n.textContent)).toEqual(["Not needed on all 2"]);
    fireEvent.click(screen.getByTestId("answer-clear-0"));
    const group = (a.clear as jest.Mock).mock.calls[0][0];
    expect(group.label).toBe("Not needed");
    expect(group.members.map((m: { row: Row; choice: number }) => [m.row.offer!.card, m.choice])).toEqual([[card(1), 1], [card(2), 1]]);
  });

  test("Clear these is on the Needs you screen only, where every row it covers shows", () => {
    showWith(answering({ phase: "ready" }), <Home />);
    expect(screen.queryByTestId("answer-clear")).toBeNull();
  });

  const sentAt = new Date(now.getTime() - 60_000).toISOString();
  const pending = (over: Partial<Pending> = {}): Pending => ({ nonce: "d".repeat(32), card: card(1), label: "Yes", text: "Is the shed layout right?", sent: sentAt, state: "sent", ...over });

  test("once tapped, the row's buttons give way to its line, and it leaves Clear these", () => {
    showWith(answering({ phase: "ready", pending: [pending()] }), <NeedsYou />);
    expect(screen.queryByTestId(`wait-${card(1)}-choices`)).toBeNull();
    expect(text(`wait-${card(1)}-status`)).toBe("Yes · Sent, waiting for home since 2:01 PM");
    // One row is left offering Not needed: no batch.
    expect(screen.queryByTestId("answer-clear")).toBeNull();
  });

  test("three minutes on with no result: Home hasn't picked this up; applied: Done", () => {
    const old = pending({ sent: new Date(now.getTime() - 4 * 60_000).toISOString() });
    const { unmount } = showWith(answering({ phase: "ready", pending: [old] }), <NeedsYou />);
    expect(text(`wait-${card(1)}-status`)).toBe("Yes · Home hasn't picked this up. Sent at 1:58 PM.");
    unmount();
    set(boardOf({ answers: [{ nonce: "d".repeat(32), state: "applied", why: null }] }));
    showWith(answering({ phase: "ready", pending: [old] }), <NeedsYou />);
    expect(text(`wait-${card(1)}-status`)).toBe("Yes · Done");
  });

  test("a refusal shows the Pi's own words and brings the buttons back", () => {
    set(boardOf({ answers: [{ nonce: "d".repeat(32), state: "refused", why: "The card was already answered in Discord" }] }));
    showWith(answering({ phase: "ready", pending: [pending()] }), <NeedsYou />);
    expect(text(`wait-${card(1)}-status`)).toBe("Yes · The card was already answered in Discord");
    expect(screen.getByTestId(`wait-${card(1)}-choices`)).toBeTruthy();
  });

  test("an applied answer whose row has left shows Done a while under Answered here", () => {
    set(boardOf({ waiting: ROWS.slice(1), answers: [{ nonce: "d".repeat(32), state: "applied", why: null }] }));
    showWith(answering({ phase: "ready", pending: [pending()] }), <Home />);
    expect(text(`answered-${card(1)}`)).toBe("Is the shed layout right?Yes · Done");
    // The question is never cut short: no dots, no number of lines.
    const drawn = getComputedStyle(screen.getByText("Is the shed layout right?"));
    expect([drawn.textOverflow === "ellipsis", drawn.getPropertyValue("-webkit-line-clamp") || "none"]).toEqual([false, "none"]);
  });

  test("every new control is at least 44 points tall", () => {
    showWith(answering({ phase: "ready" }), <NeedsYou />);
    for (const id of [`wait-${card(1)}-choice-0`, `wait-${card(2)}-choice-0`, "answer-clear-0"]) {
      expect(getComputedStyle(screen.getByTestId(id)).minHeight).toBe("44px");
    }
  });
});

// --- the real provider, with a stand-in browser -------------------------------------------------

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
async function storedDevice(): Promise<StoredDevice> {
  const pair = (await crypto.subtle.generateKey(P256, false, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { pair, id: await deviceIdOf(raw), credential: "Y3JlZC0x", code: "123 456", made: now.toISOString(), raw } as StoredDevice & { raw: Uint8Array };
}

function memoryStorage(seed: Record<string, string> = {}): Storage {
  const m = new Map(Object.entries(seed));
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

function live(env: Partial<WebEnv> & { store: WebEnv["store"] }, board: Board, el: ReactElement = <NeedsYou />) {
  set(board);
  // A tap is stamped with the real clock, so the screens' minute clock is the real one here too.
  mockState = { ...mockState, now: new Date() };
  const client = (last = new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  client.setQueryData(BOARD_KEY, board);
  const full: WebEnv = {
    credentials: like<CredentialsContainer>({ create: jest.fn(), get: jest.fn(), preventSilentAccess: jest.fn(), store: jest.fn() }),
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    touchPoints: 0,
    standalone: false,
    ls: memoryStorage(),
    ...env,
  };
  // What is cleared is gone, as in a browser. A test of two places keeps its own.
  const { load, save, clear } = env.store;
  let now: StoredDevice | null | undefined; // none said: as handed in
  if (!env.store.next) full.store = { ...env.store, load: async () => (now === undefined ? load() : now), save: async (d, from) => ((now = (await save(d, from)) ?? d), now), clear: async (id) => void (await clear(id), (now = null)) };
  const utils = render(
    <QueryClientProvider client={client}>
      <AnsweringProvider env={full}>{frame(el)}</AnsweringProvider>
    </QueryClientProvider>,
  );
  return { ...utils, env: full, client };
}
// An answer is signed before it is posted: a test looks only once that is done, so its post is its own.
let last: QueryClient;
const flush = () => settle(last);
beforeAll(countCrypto);
// Far above any wait in here, as in calendar.test.tsx.
jest.setTimeout(60_000);

describe("whose lock it is", () => {
  let onTestDone = () => {};
  afterEach(() => (onTestDone(), void (onTestDone = () => {})));
  const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15";
  const Says = () => <i data-testid="lock">{JSON.stringify(useAnswering().lock)}</i>;
  const storeOf = (d: StoredDevice | null) => ({ load: async () => d, save: async () => {}, clear: async () => {} });
  const says = async (d: StoredDevice | null, over: object, env: Partial<WebEnv> = {}) => {
    const { unmount } = live({ store: storeOf(d), ...env }, boardOf(over), <Says />);
    await flush();
    const said = JSON.parse(text("lock")!);
    unmount();
    return said;
  };
  test("free only on a computer his list calls one, or did when last told; a device taken off it has none", async () => {
    const d = await storedDevice();
    const as = (label: string) => ({ devices: [{ id: d.id, label }] });
    const on = as("Chrome on Windows");
    const off = { devices: [{ id: "fedcba9876543210", label: "Sample" }] };
    const was = (computer = true) => memoryStorage({ "cain-answers-enrolled": d.id, "cain-answers-computer": `${d.id} ${computer}` });
    const lock = (free: boolean) => ({ device: d.id, passkey: d.credential, free });
    expect(await says(d, on)).toEqual(lock(true));
    expect(await says(d, on, { ua: PHONE, touchPoints: 5 })).toEqual(lock(false));
    // A tablet that says it is a computer now, and a name that only looks like one.
    for (const label of ["Safari on iPad", "Chrome on Android", "a browser on a device", "Chrome on Windows 2", "on Mac"]) expect([label, await says(d, as(label))]).toEqual([label, lock(false)]);
    // Waiting for his OK, or not known yet to be added: it asks, as before.
    expect(await says(d, off)).toEqual(lock(false));
    expect(await says(d, { devices: undefined })).toEqual(lock(false));
    expect(await says(d, { devices: undefined }, { ls: was() })).toEqual(lock(true));
    expect(await says(d, { devices: undefined }, { ls: was(false) })).toEqual(lock(false));
    // What the list says now goes before what it said, and is what is kept.
    const ls = was(false);
    expect(await says(d, on, { ls })).toEqual(lock(true));
    expect(ls.getItem("cain-answers-computer")).toBe(`${d.id} true`);
    expect(await says(d, off, { ls: was() })).toBeNull();
    expect(await says(null, on)).toBeNull();
  });
  test("a computer the list has not named yet, added earlier or not: nothing says locked or opens until the board says whose it is", async () => {
    const d = await storedDevice();
    const page = <LockedPage testID="page" />;
    const door = () => [/lock/i.test(text("page")!), screen.queryByTestId("unlock") !== null];
    const { client } = live({ store: storeOf(d), ls: memoryStorage({ "cain-answers-enrolled": d.id }) }, like<Board>(undefined), <>{page}<Says /></>);
    await flush();
    expect([...door(), text("lock")]).toEqual([false, false, "null"]);
    act(() => void client.setQueryData(BOARD_KEY, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] })));
    await flush();
    expect(JSON.parse(text("lock")!).free).toBe(true);
    cleanup();
    // A phone is locked either way, and says so.
    live({ store: storeOf(d), ua: PHONE, touchPoints: 5 }, like<Board>(undefined), page);
    await flush();
    expect(door()).toEqual([true, true]);
  });
  test("a board kept from last time isn't shown before this device's keys are read", async () => {
    const real = jest.requireActual<typeof import("../src/data")>("../src/data").useBoard;
    const Shown = () => {
      const { board, condition } = real();
      return <i data-testid="board">{board ? "board" : condition}</i>;
    };
    let read = (_: StoredDevice | null) => {};
    live({ store: { ...storeOf(null), load: () => new Promise((r) => (read = r)) } }, boardOf(), <Shown />);
    await flush();
    expect(text("board")).toBe("loading");
    await act(async () => read(null));
    await flush();
    expect(text("board")).toBe("board");
  });
  test.each(["never come", "fail"])("keys that %s: after five seconds the board shows, what is private stays shut with a way to try again, and a yes is kept", async (how) => {
    const real = jest.requireActual<typeof import("../src/data")>("../src/data").useBoard;
    const Shown = () => <i data-testid="board">{real().board ? "board" : "none"}</i>;
    const d = await storedDevice();
    const kept = JSON.stringify({ at: Date.now(), seen: Date.now(), device: d.id, passkey: d.credential });
    localStorage.setItem(LOCK_KEY, kept);
    act(shut);
    // What was still to be told when the clock is given back is told first, or the next test waits for it.
    onTestDone = () => (cleanup(), jest.runOnlyPendingTimers(), jest.useRealTimers(), localStorage.removeItem(LOCK_KEY));
    jest.useFakeTimers({ doNotFake: ["queueMicrotask", "nextTick", "setImmediate"], now: Date.now() });
    const load = jest.fn((): Promise<StoredDevice | null> => (how === "fail" ? Promise.reject(new Error("no")) : new Promise(() => {})));
    const PAGE = "It is all here";
    const Private = () => (useLock() === "open" ? <i data-testid="page">{PAGE}</i> : <LockedPage testID="page" />);
    live({ store: { ...storeOf(null), load }, ua: PHONE, touchPoints: 5 }, boardOf({ devices: [{ id: d.id, label: "Safari on iPhone" }] }), <><LockWatch /><Shown /><Private /></>);
    if (how === "never come") {
      await act(async () => void jest.advanceTimersByTime(4999));
      expect([text("board"), screen.queryByTestId("unlock")]).toEqual(["none", null]);
    }
    await act(async () => void jest.advanceTimersByTime(1));
    expect(text("board")).toBe("board");
    expect(text("page")).toContain("This device's keys didn't load, so it stays locked.");
    expect(localStorage.getItem(LOCK_KEY)).toBe(kept);
    load.mockResolvedValue(d);
    await act(async () => void fireEvent.click(screen.getByTestId("unlock")));
    expect(text("page")).toBe(PAGE);
  });
});

describe("the real provider", () => {
  const fetchMock = jest.fn();
  // What the site posted as answers or set-up (a refresh of /snapshot after a post is not one, nor is what /alerts is asked).
  const posts = () => (fetchMock.mock.calls as [string, RequestInit][]).filter(([u]) => u !== "/snapshot" && u !== "/alerts");
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 202, type: "basic", redirected: false });
    (globalThis as { fetch?: unknown }).fetch = fetchMock;
  });

  test("an ordinary tap: Sent at once, signed by this device's key, posted to /answers with the write header, kept in localStorage", async () => {
    const d = (await storedDevice()) as StoredDevice & { raw: Uint8Array };
    const ls = memoryStorage();
    live({ store: { load: async () => d, save: async () => {}, clear: async () => {} }, ls }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
    await flush();
    // What Home shows is said to be seen, so it isn't told again in the morning (Alerts): the cards on it, no others.
    const cards = screen.getAllByTestId(/^wait-\d+$/).map((n) => n.getAttribute("data-testid")!.slice(5));
    expect(fetchMock.mock.calls.filter(([u, i]) => u === "/alerts" && i?.body).map(([, i]) => JSON.parse(i.body))).toEqual([{ opened: cards }]);
    fireEvent.click(screen.getByTestId(`wait-${card(1)}-choice-0`));
    expect(text(`wait-${card(1)}-status`)).toBe("Yes · Sent");
    await flush();
    expect(posts().length).toBe(1);
    const [url, init] = posts()[0];
    expect(url).toBe("/answers");
    expect((init.headers as Record<string, string>)[WRITE_HEADER]).toBe("answers");
    const env = JSON.parse(init.body as string);
    expect(env.kind).toBe("answer");
    expect(env.answer).toMatchObject({ card: card(1), choice: 0, label: "Yes", device: d.id, rev: "0123456789abcdef" });
    expect(await verifyDeviceSig(d.raw, bytesOf(env.answer), env.sig)).toBe(true);
    expect(text(`wait-${card(1)}-status`)).toMatch(/^Yes · Sent, waiting for home since /);
    expect(JSON.parse(ls.getItem(PENDING_KEY)!)[0]).toMatchObject({ nonce: env.answer.nonce, card: card(1), state: "sent" });
  });

  test("a strong tap asks for the passkey inside the tap itself, with the answer's own challenge", async () => {
    const d = (await storedDevice()) as StoredDevice & { raw: Uint8Array };
    const get = jest.fn(() => new Promise<Credential | null>(() => {}));
    const credentials = like<CredentialsContainer>({ create: jest.fn(), get });
    live({ credentials, store: { load: async () => d, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
    await flush();
    fireEvent.click(screen.getByTestId(`wait-${card(2)}-choice-0`));
    // Called before the click returned: no await (and no IndexedDB read) between the tap and the prompt.
    expect(get).toHaveBeenCalledTimes(1);
    const o = like<[CredentialRequestOptions]>(get.mock.calls[0])[0].publicKey!;
    expect(o.userVerification).toBe("required");
    expect(o.rpId).toBe("heycain.com");
    expect(posts().length).toBe(0);
    // Nothing says Sent while the prompt is still up.
    expect(screen.queryByTestId(`wait-${card(2)}-status`)).toBeNull();
  });

  test("a strong tap he confirms posts the assertion for that very answer to /answers", async () => {
    const d = await storedDevice();
    const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    const get = jest.fn(async () => like<Credential>({ rawId: buf("cred-1"), response: { authenticatorData: buf("auth"), clientDataJSON: buf("{}"), signature: buf("sig") } }));
    live({ credentials: like<CredentialsContainer>({ create: jest.fn(), get }), store: { load: async () => d, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
    await flush();
    fireEvent.click(screen.getByTestId(`wait-${card(2)}-choice-0`));
    await flush();
    expect(posts().length).toBe(1);
    const env = JSON.parse(posts()[0][1].body as string);
    expect(env.kind).toBe("strong");
    expect(env.answer).toMatchObject({ card: card(2), choice: 0, label: "Ship it", device: d.id });
    expect(env.assertion.credential).toBe("Y3JlZC0x");
    const challenge = like<[CredentialRequestOptions]>(get.mock.calls[0])[0].publicKey!.challenge as Uint8Array;
    expect(Array.from(challenge)).toEqual(Array.from(await challengeOf(env.answer)));
    expect(text(`wait-${card(2)}-status`)).toMatch(/^Ship it · Sent, waiting for home since /);
  });

  test("a strong tap he cancels says Not sent and brings the buttons back", async () => {
    const d = await storedDevice();
    const credentials = like<CredentialsContainer>({ create: jest.fn(), get: jest.fn(async () => { throw new DOMException("no", "NotAllowedError"); }) });
    live({ credentials, store: { load: async () => d, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
    await flush();
    fireEvent.click(screen.getByTestId(`wait-${card(2)}-choice-0`));
    await flush();
    expect(text(`wait-${card(2)}-status`)).toBe("Ship it · Not sent.");
    expect(screen.getByTestId(`wait-${card(2)}-choices`)).toBeTruthy();
    expect(posts().length).toBe(0);
  });

  test("an answer whose post got no answer back isn't said to have failed, whatever the browser says of a signal; with nothing sent it says so", async () => {
    const line = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const d = await storedDevice();
    live({ store: { load: async () => d, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
    await flush();
    const sent = () => posts().filter(([u]) => u === "/answers").length;
    try {
      // The read that asks the site first fails: nothing went.
      fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      fireEvent.click(screen.getByTestId(`wait-${card(1)}-choice-0`));
      await flush();
      expect([text(`wait-${card(1)}-status`), sent(), !!screen.queryByTestId(`wait-${card(1)}-choices`)]).toEqual(["Yes · You're offline, so it didn't send.", 0, true]);
      // It gets through, home takes the answer, and only the word back is lost.
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200, type: "basic" }).mockRejectedValueOnce(new TypeError("Failed to fetch"));
      fireEvent.click(screen.getByTestId(`wait-${card(1)}-choice-0`));
      await flush();
      expect([text(`wait-${card(1)}-status`), sent(), !!screen.queryByTestId(`wait-${card(1)}-choices`)]).toEqual(["Yes · Not confirmed yet. Checking with home.", 1, false]);
    } finally {
      line.mockRestore();
    }
  });

  test("a full queue (507) and too many (429) say so", async () => {
    const d = await storedDevice();
    live({ store: { load: async () => d, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
    await flush();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 507, type: "basic", redirected: false, json: async () => ({ error: "no" }) });
    fireEvent.click(screen.getByTestId(`wait-${card(1)}-choice-0`));
    await flush();
    expect(text(`wait-${card(1)}-status`)).toBe("Yes · The answer queue is full, so it didn't send. Try again in a while.");
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, type: "basic", redirected: false, json: async () => ({ error: "no" }) });
    fireEvent.click(screen.getByTestId(`wait-${card(1)}-choice-1`));
    await flush();
    expect(text(`wait-${card(1)}-status`)).toBe("Not needed · Too many at once. Wait a minute, then try again.");
  });

  test("Clear these: one batch, signed once, each answer its own nonce", async () => {
    const d = (await storedDevice()) as StoredDevice & { raw: Uint8Array };
    live({ store: { load: async () => d, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
    await flush();
    fireEvent.click(screen.getByTestId("answer-clear-0"));
    await flush();
    expect(posts().length).toBe(1);
    const env = JSON.parse(posts()[0][1].body as string);
    expect(env.kind).toBe("batch");
    expect(env.batch.answers.map((a: { card: string; label: string }) => [a.card, a.label])).toEqual([[card(1), "Not needed"], [card(2), "Not needed"]]);
    expect(new Set(env.batch.answers.map((a: { nonce: string }) => a.nonce)).size).toBe(2);
    expect(await verifyDeviceSig(d.raw, bytesOf(env.batch), env.sig)).toBe(true);
    expect(text(`wait-${card(1)}-status`)).toMatch(/^Not needed · Sent, waiting for home/);
    expect(text(`wait-${card(2)}-status`)).toMatch(/^Not needed · Sent, waiting for home/);
  });

  test("set-up: the passkey is asked for inside the tap; the code once the signed snapshot holds this device; once it lists this device, the buttons", async () => {
    const pk = (await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair;
    const spki = await crypto.subtle.exportKey("spki", pk.publicKey);
    const create = jest.fn(async () => like<Credential>({ rawId: new Uint8Array([9, 9, 9]).buffer, response: { getPublicKey: () => spki } }));
    let saved: StoredDevice | null = null;
    const ls = memoryStorage();
    const { client } = live(
      {
        credentials: like<CredentialsContainer>({ create, get: jest.fn() }),
        ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
        touchPoints: 5,
        ls,
        store: { load: async () => null, save: async (d) => void (saved = d), clear: async () => {} },
      },
      boardOf(),
    );
    await flush();
    expect(text("answer-home-tip")).toMatch(/Home Screen/);
    fireEvent.click(screen.getByTestId("answer-setup-go"));
    expect(create).toHaveBeenCalledTimes(1);
    await flush();
    expect(posts().map(([u]) => u)).toEqual(["/devices"]);
    expect((posts()[0][1].headers as Record<string, string>)[WRITE_HEADER]).toBe("devices");
    expect(saved).not.toBeNull();
    // Nothing pending in the snapshot yet: no code, home hasn't sent the card.
    expect(text("answer-setup-line")).toBe("Your code shows here within a minute or two, to check against the card in Discord. This page catches up by itself, so there's no need to start over.");
    expect(screen.queryByTestId("answer-code")).toBeNull();
    expect(screen.queryByTestId("answer-home-tip")).toBeNull();
    expect(screen.queryAllByTestId(/choice/).length).toBe(0);
    // The signed snapshot holds this very device: its code and what to tap.
    const held = boardOf({ enrolling: { id: saved!.id, code: saved!.code } });
    await act(async () => {
      set(held);
      client.setQueryData(BOARD_KEY, held);
    });
    await flush();
    expect(text("answer-code")).toBe(saved!.code);
    expect(text("answer-setup")).toContain("Check Discord: tap Add it on the card showing this same code.");
    const enrolled = boardOf({ devices: [{ id: saved!.id, label: "Safari on iPhone" }], enrolling: null });
    await act(async () => {
      set(enrolled);
      client.setQueryData(BOARD_KEY, enrolled);
    });
    await flush();
    expect(screen.queryByTestId("answer-setup")).toBeNull();
    expect(screen.getByTestId(`wait-${card(1)}-choice-0`)).toBeTruthy();
  });

  test("set up here, but the signed snapshot holds another device (or this id with another code): tap No there, start over here; his No on this one ends it", async () => {
    const d = await storedDevice();
    const clear = jest.fn(async () => {});
    const other = boardOf({ enrolling: { id: "fedcba9876543210", code: d.code } });
    const { client } = live({ store: { load: async () => d, save: async () => {}, clear } }, other);
    await flush();
    expect(text("answer-setup-line")).toBe("Another device is waiting for your OK in Discord. Tap No on that card, then start over here.");
    expect(screen.queryByTestId("answer-code")).toBeNull();
    const swapped = boardOf({ enrolling: { id: d.id, code: "999 999" } });
    await act(async () => {
      set(swapped);
      client.setQueryData(BOARD_KEY, swapped);
    });
    await flush();
    expect(text("answer-setup-line")).toBe("Another device is waiting for your OK in Discord. Tap No on that card, then start over here.");
    expect(screen.queryByTestId("answer-code")).toBeNull();
    // This very device held, then gone without being added (his No): ended.
    for (const b of [boardOf({ enrolling: { id: d.id, code: d.code } }), boardOf({ enrolling: null })]) {
      await act(async () => {
        set(b);
        client.setQueryData(BOARD_KEY, b);
      });
      await flush();
    }
    expect(text("answer-setup-line")).toBe("This set-up ended without your OK in Discord. Start over to try again.");
    fireEvent.click(screen.getByTestId("answer-start-over"));
    await flush();
    expect(clear).toHaveBeenCalled();
    expect(text("answer-setup-line")).toBe("Answer these here instead of in Discord. Set this device up once.");
  });

  test("set-up while another device waits for his OK (409): kept, said as not confirmed, and sent again by itself", async () => {
    const pk = (await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair;
    const spki = await crypto.subtle.exportKey("spki", pk.publicKey);
    const create = jest.fn(async () => like<Credential>({ rawId: new Uint8Array([7]).buffer, response: { getPublicKey: () => spki } }));
    let kept: StoredDevice | null = null;
    live({ credentials: like<CredentialsContainer>({ create, get: jest.fn() }), store: { load: async () => kept, save: async (d) => void (kept = d), clear: async () => void (kept = null) } }, boardOf());
    await flush();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 409, type: "basic", redirected: false, json: async () => ({ error: "no" }) });
    fireEvent.click(screen.getByTestId("answer-setup-go"));
    await flush();
    expect(text("answer-setup-line")).toMatch(/^Not confirmed yet/);
    expect([kept, screen.queryByTestId("answer-setup-error")]).toEqual([expect.objectContaining({ credential: "Bw" }), null]);
    expect(screen.queryByTestId("answer-code")).toBeNull();
  });

  // What only a browser makes: its word on where a key is, read by a getter that takes nothing else.
  class BrowsersOwn {
    #said: string | null;
    static isUserVerifyingPlatformAuthenticatorAvailable = async () => true;
    constructor(said: string | null, rest: object) {
      this.#said = said;
      Object.assign(this, rest);
    }
    get authenticatorAttachment() {
      return this.#said;
    }
  }
  beforeAll(() => void Object.defineProperty(globalThis, "PublicKeyCredential", { value: BrowsersOwn, configurable: true }));
  afterAll(() => void Reflect.deleteProperty(globalThis, "PublicKeyCredential"));

  test.each([
    ["Windows", {}, "Try again and choose Windows Hello, not your phone."],
    ["Linux", { ua: "Mozilla/5.0 (X11; Linux x86_64) Chrome" }, "Try again and save it on this computer, not on your phone."],
    ["Windows with no Windows Hello", { builtIn: async () => false }, "Windows Hello isn't set up here, so answer in Discord instead. You can delete the unused key from your phone."],
  ])("set-up on a computer (%s) whose new key went to his phone: nothing kept or posted, and what to choose", async (_, over, choose) => {
    const spki = await crypto.subtle.exportKey("spki", ((await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair).publicKey);
    const create = jest.fn(async () => like<Credential>(new BrowsersOwn("cross-platform", { rawId: new Uint8Array([9]).buffer, response: { getPublicKey: () => spki } })));
    const save = jest.fn(async () => {});
    live({ credentials: like<CredentialsContainer>({ create, get: jest.fn() }), store: { load: async () => null, save, clear: async () => {} }, ...over }, boardOf());
    await flush();
    fireEvent.click(screen.getByTestId("answer-setup-go"));
    await flush();
    expect(text("answer-setup-error")).toBe(`That key wasn't made on this computer, so it isn't used here. ${choose}`);
    expect([posts().length, save.mock.calls.length, !!screen.queryByTestId("answer-setup-go")]).toEqual([0, 0, true]);
  });

  // --- a passkey that is on his phone, on a computer --------------------------------------------
  const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
  const MOVE = "cain-answers-move";
  const SENT_MARK = "cain-answers-enroll-sent";
  // A computer already added, `tabs` of it open. `used`: where the browser says each answer came from.
  async function computer(used: string | null | Error, over: Partial<WebEnv> = {}, seed: Record<string, string> = {}, tabs = 1) {
    const spki = await crypto.subtle.exportKey("spki", ((await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair).publicKey);
    const first = await storedDevice();
    const x = { kept: { this: first, next: null as StoredDevice | null }, used, made: "platform", transports: ["internal"] };
    const get = jest.fn(async (_: CredentialRequestOptions) => {
      if (x.used instanceof Error) throw x.used;
      return like<Credential>(new BrowsersOwn(x.used, { rawId: buf("cred-1"), response: { authenticatorData: buf("auth"), clientDataJSON: buf("{}"), signature: buf("sig") } }));
    });
    const create = jest.fn(async () => like<Credential>(new BrowsersOwn(x.made, { rawId: buf("new-1"), response: { getPublicKey: () => spki, getTransports: () => x.transports } })));
    const ls = memoryStorage(seed);
    const board = (o: Partial<Board> = {}) => boardOf({ devices: [{ id: first.id, label: "Chrome on Windows" }], ...o });
    const take = async (id: string) => {
      if (x.kept.next?.id === id) x.kept = { this: x.kept.next, next: null };
      return x.kept.this.id === id ? x.kept.this : null;
    };
    const next = { load: async () => x.kept.next, add: async (d: StoredDevice) => (x.kept.next ??= d), drop: async () => (x.kept.next = null), take };
    const stay = async (id: string) => void (x.kept.this.id === id && (x.kept = { ...x.kept, this: { ...x.kept.this, stay: true } }));
    const store: WebEnv["store"] = { load: async () => x.kept.this, save: async () => {}, clear: async () => {}, next, stay };
    const env = { credentials: like<CredentialsContainer>({ create, get }), store, ls, ...over };
    const drawn = Array.from({ length: tabs }, () => live(env, board()));
    await flush();
    const at = (tab: number) => within(drawn[tab].container);
    const show = async (o: Partial<Board>, only = drawn) => {
      const b = board(o);
      for (const d of only) {
        await act(async () => {
          mockState = { ...mockState, board: b };
          d.client.setQueryData(BOARD_KEY, b);
        });
        // The mocked board tells no one it changed: the screens are drawn again by hand.
        d.rerender(<QueryClientProvider client={d.client}><AnsweringProvider env={d.env}>{frame(<NeedsYou />)}</AnsweringProvider></QueryClientProvider>);
        await flush();
      }
    };
    const approve = async (tab = 0) => (fireEvent.click(at(tab).getByTestId(`wait-${card(2)}-choice-0`)), await flush());
    const go = async () => (fireEvent.click(at(0).getByTestId("answer-move-go")), await flush());
    const askedFor = () => new TextDecoder().decode(new Uint8Array(get.mock.calls.at(-1)![0].publicKey!.allowCredentials![0].id as ArrayBuffer));
    const has = (id: string, tab = 0) => !!at(tab).queryByTestId(id);
    const reload = async () => {
      drawn[0].unmount();
      drawn[0] = live(env, board());
      await flush();
    };
    return Object.assign(x, { reload, first, create, ls, drawn, show, approve, go, askedFor, has, now: () => new Date(Date.parse(x.kept.next!.made)) });
  }
  // Another tab wrote a mark: what is in storage now.
  const heard = async (key = MOVE) => (await act(async () => void window.dispatchEvent(new StorageEvent("storage", { key }))), await flush());
  const listing = (...ids: string[]) => ({ devices: ids.map((id) => ({ id, label: "Chrome on Windows" })) });
  const PHONE = { ua: "Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome Mobile", touchPoints: 5 };
  const TABLET = { ua: "Mozilla/5.0 (X11; Linux x86_64) Chrome", touchPoints: 5 };
  beforeEach(() => void (mockPath = "/"));

  test.each<[string, string | null | Error, Partial<WebEnv>, boolean]>([
    ["his phone answered", "cross-platform", {}, true],
    ["Windows Hello answered", "platform", {}, false],
    ["the browser doesn't say", null, {}, false],
    ["a cancelled prompt", new DOMException("no", "NotAllowedError"), {}, false],
    ["on a phone", "cross-platform", PHONE, false],
    ["on a tablet asking for the desktop site", "cross-platform", TABLET, false],
    ["on a computer that can't check him itself", "cross-platform", { builtIn: async () => false }, false],
  ])("the quiet offer: %s", async (_, used, over, want) => {
    const x = await computer(used, over);
    expect(x.has("answer-move")).toBe(false);
    await x.approve();
    expect(x.has("answer-move-go")).toBe(want);
  });

  test("Keep using my phone: not offered again", async () => {
    const x = await computer("cross-platform");
    await x.approve();
    fireEvent.click(screen.getByTestId("answer-move-no"));
    const { nonce } = JSON.parse(posts()[0][1].body as string).answer;
    await x.show({ answers: [{ nonce, state: "refused", why: "Not applied" }] });
    await x.approve();
    expect([posts().length, x.has("answer-move"), x.ls.getItem(MOVE)]).toEqual([2, false, "no"]);
  });

  test("a new key: posted as a new device; the old one is used until his list has the new; what he sent stays", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    fireEvent.click(screen.getByTestId(`wait-${card(1)}-choice-0`));
    await flush();
    const sent = JSON.parse(x.ls.getItem(PENDING_KEY)!);
    await x.go();
    const next = x.kept.next!;
    const { enroll } = JSON.parse(posts()[1][1].body as string);
    expect([posts()[1][0], enroll.passkey.id, enroll.nonce, x.kept.this, next.id === x.first.id]).toEqual(["/devices", "bmV3LTE", next.nonce, x.first, false]);
    expect(x.ls.getItem("cain-answers-enroll-sent")).toBe(next.id); // taken, so a reload doesn't send it again
    expect(text("answer-move-line")).toContain("Everything works as before until you tap Add it.");
    await x.show({ enrolling: { id: next.id, code: "000 000" } });
    expect(x.has("answer-move-code")).toBe(false); // another's code never shows as his
    await x.show({ enrolling: { id: next.id, code: next.code } });
    expect(text("answer-move-code")).toBe(next.code);
    await x.approve();
    expect([x.askedFor(), x.kept.this]).toEqual(["cred-1", x.first]);
    const strong = JSON.parse(posts()[2][1].body as string).answer.nonce;
    // No result of the set-up is needed: his list is what counts.
    await x.show({ ...listing(x.first.id, next.id), enrolling: null, answers: [{ nonce: strong, state: "refused", why: "Not applied" }] });
    expect([x.kept, x.has("answer-move-go"), x.has("answer-setup"), x.ls.getItem(MOVE)]).toEqual([{ this: next, next: null }, false, false, null]);
    expect(JSON.parse(x.ls.getItem(PENDING_KEY)!)).toEqual(expect.arrayContaining(sent));
    await x.approve();
    expect(x.askedFor()).toBe("new-1");
  });

  test("a prompt he cancels, or one that goes to his phone: nothing posted, the old one untouched", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    x.create.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"));
    await x.go();
    expect(text("answer-move-error")).toBe("Cancelled. Nothing changed.");
    x.made = "cross-platform";
    await x.go();
    expect(text("answer-move-error")).toBe("That key wasn't made on this computer, so it isn't used here. Try again and choose Windows Hello, not your phone.");
    expect([posts().length, x.kept]).toEqual([0, { this: x.first, next: null }]);
  });

  const later = (d: Date, min: number) => new Date(d.getTime() + min * 60_000).toISOString();
  test.each<[string, boolean, string | null, string | null, "no" | "offer"]>([
    ["his No in Discord", true, "refused", "you said No in Discord", "no"],
    ["his No, whatever home calls it", true, "refused", null, "no"],
    ["a phone's card is still up", false, "refused", "another device is waiting to be added: answer that card in Discord first", "offer"],
    ["no room", false, "refused", "10 devices are already added", "offer"],
    ["refused with no card seen here, in any words", false, "refused", "you said No in Discord", "no"],
    ["refused for no reason given, its card not seen here", false, "refused", null, "no"],
    ["no word of it from home in time", false, null, null, "no"],
    ["no word of it, once seen waiting", true, null, null, "no"],
    ["its time ran out", true, "expired", "the card in Discord wasn't answered in time.", "offer"],
  ])("how it ends without him adding it: %s. Offered again only when it surely wasn't his No", async (_, held, state, why, mark) => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    const { id, code, nonce = "" } = x.kept.next!;
    const made = x.now(); // home goes by the time signed in it
    if (held) await x.show({ madeAt: later(made, 2), enrolling: { id, code } });
    // None named for a moment is no word, not even as its time runs out: its card may still be up.
    for (const m of [2, 13, 41]) await x.show({ madeAt: later(made, m), enrolling: null });
    expect([x.kept.next?.id, x.has("answer-move-go")]).toEqual([id, false]);
    await x.show(state ? { enrolling: null, answers: [{ nonce, state: state as "refused", why }] } : { madeAt: later(made, 42), enrolling: null });
    expect([x.kept, x.ls.getItem(MOVE)]).toEqual([{ this: mark === "no" ? { ...x.first, stay: true } : x.first, next: null }, mark]);
    const line = `The new key wasn't added, so nothing changed.${why ? ` Home says: ${why.replace(/\.$/, "")}.` : state ? "" : " No word of it came from home."}`;
    expect([text("answer-move-line"), text("answer-move-go"), x.has("answer-move-no"), x.has("answer-move-error")]).toEqual([line, "Try again", false, false]);
    // Until he leaves the page. Then offered as before, or never again after his No, whatever answers.
    mockPath = "/days";
    await x.show({});
    mockPath = "/";
    await x.show({});
    await x.approve();
    expect([x.has("answer-move"), x.has("answer-move-no"), x.ls.getItem(MOVE)]).toEqual([mark === "offer", mark === "offer", mark]);
  });

  test("a computer whose clock is an hour slow: its time isn't up at once, but by home's own times since", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    const at = later(new Date(), 60);
    await x.show({ madeAt: at });
    await x.go();
    const { id } = x.kept.next!;
    for (const m of [0, 1, 41]) await x.show({ madeAt: later(new Date(at), m) });
    expect([x.kept.next?.id, x.has("answer-move-go")]).toEqual([id, false]);
    await x.show({ madeAt: later(new Date(at), 42) });
    expect([x.kept.next, text("answer-move-go"), x.ls.getItem(MOVE)]).toEqual([null, "Try again", "no"]);
  });

  // The posts made again by themselves, each run by hand.
  const resends = () => {
    const turns: (() => void)[] = [];
    const real = globalThis.setInterval;
    const spy = jest.spyOn(globalThis, "setInterval").mockImplementation(((f: () => void, ms: number) => (ms === ENROLL_AGAIN_MS && turns.push(f), real(f, ms))) as never);
    return { next: async () => (await act(async () => turns.at(-1)?.()), await flush()), done: () => spy.mockRestore() };
  };
  const answerPost = (by: () => unknown) => {
    const real = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (u: string, ...rest: unknown[]) => (u === "/devices" ? by() : real?.(u, ...rest)));
    return () => void fetchMock.mockImplementation(real!);
  };
  const refuse = (status: number) => ({ ok: false, status, type: "basic", redirected: false, json: async () => ({ error: "x" }) });

  // The passkeys the browser is told to forget.
  const givenUp = () => {
    const gone: string[] = [];
    const api = globalThis.PublicKeyCredential;
    Object.assign(api, { signalUnknownCredential: async (o: { credentialId: string }) => void gone.push(o.credentialId) });
    return { gone, done: () => Reflect.deleteProperty(api, "signalUnknownCredential") };
  };

  test.each([["too many at once", 429, false], ["another set-up waits", 409, false], ["the sign-in ran out", 401, false], ["it is full", 507, false], ["another tab sent it meanwhile", 409, true]])("the site refuses the new key (%s): it is kept, the card says so, it is sent again by itself, and its passkey is never given up", async (_, status, other) => {
    const [again, { gone, done }] = [resends(), givenUp()];
    try {
      const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
      const open = answerPost(() => (other && x.ls.setItem("cain-answers-enroll-sent", x.kept.next!.id), refuse(status)));
      await x.go();
      expect([gone, x.kept.next?.credential, x.has("answer-move-go"), x.has("answer-move-error")]).toEqual([[], "bmV3LTE", false, false]);
      expect(text("answer-move-line")).toContain(other ? "in a minute or two" : "hasn't gone out yet");
      open();
      await again.next();
      expect([posts().filter(([u]) => u === "/devices").length, text("answer-move-line")]).toEqual([other ? 1 : 2, expect.stringContaining("in a minute or two")]);
      const { id } = x.kept.next!;
      await x.show(listing(x.first.id, id));
      await x.approve();
      expect([x.kept.this.id, x.askedFor(), gone]).toEqual([id, "new-1", []]);
    } finally {
      again.done();
      done();
    }
  });

  test.each(["another tab's waits", "it can't be saved"])("the new key is never kept (%s): not posted, and its passkey is given up", async (how) => {
    const { gone, done } = givenUp();
    try {
      const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
      const other = { ...(await storedDevice()), id: "b".repeat(16) };
      jest.spyOn(x.drawn[0].env.store.next!, "add").mockImplementationOnce(async () => (how === "it can't be saved" ? Promise.reject(new Error("full")) : (x.kept.next = other)));
      await x.go();
      expect([gone, posts().filter(([u]) => u === "/devices").length, x.has("answer-move-go")]).toEqual([["bmV3LTE"], 0, how === "it can't be saved"]);
    } finally {
      done();
    }
  });

  test("one the site never takes ends once home would be too late for it, and is offered again", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    answerPost(() => refuse(400));
    await x.go();
    const made = x.now();
    await x.show({ madeAt: later(made, 39) });
    expect([x.has("answer-move-go"), text("answer-move-line")]).toEqual([false, expect.stringContaining("hasn't gone out yet")]);
    await x.show({ madeAt: later(made, 42) });
    expect([x.kept.next, text("answer-move-go"), x.ls.getItem(MOVE)]).toEqual([null, "Try again", "offer"]);
  });

  test("one that hasn't gone out says so, until this tab or another has sent it", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    answerPost(() => Promise.reject(new TypeError("Failed to fetch")));
    await x.go();
    expect([text("answer-move-line"), text("answer-move-line")]).toEqual([expect.stringContaining("hasn't gone out yet"), expect.not.stringContaining("in a minute or two")]);
    x.ls.setItem("cain-answers-enroll-sent", x.kept.next!.id);
    await heard("cain-answers-enroll-sent");
    expect(text("answer-move-line")).toContain("in a minute or two");
  });

  test("one no longer kept here, as after a Start over in another tab, is never sent again", async () => {
    const again = resends();
    try {
      const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
      x.ls.setItem("cain-answers-device", x.first.id);
      answerPost(() => refuse(429));
      await x.go();
      x.kept.next = null;
      await again.next();
      expect([posts().filter(([u]) => u === "/devices").length, x.has("answer-move-code"), x.has("answer-move")]).toEqual([1, false, false]);
    } finally {
      again.done();
    }
  });

  test.each([["a phone", PHONE], ["a tablet asking for the desktop site", TABLET]])("%s set up again under a short list, and the list is back: its code shows, and nothing of a computer, however it ends", async (_, on) => {
    for (const state of ["expired", "refused", "added"] as const) {
      const x = await computer("cross-platform", on);
      await x.show(listing());
      fireEvent.click(screen.getByTestId("answer-setup-go"));
      await flush();
      const { id, code, nonce = "" } = x.kept.next!;
      await x.show({ ...listing(x.first.id), enrolling: { id, code } });
      expect([text("answer-move-code"), x.has("answer-move-go")]).toEqual([code, false]);
      expect(screen.getByTestId("answer-move").outerHTML).not.toMatch(/computer/i);
      await x.show(state === "added" ? listing(x.first.id, id) : { ...listing(x.first.id), answers: [{ nonce, state, why: null }] });
      expect([x.kept.this.id, x.kept.next, x.has("answer-move")]).toEqual([state === "added" ? id : x.first.id, null, false]);
      x.drawn[0].unmount();
    }
  });

  test.each([true, false])("refused while he was on another page, then tried again and added in the other tab: the first says what the list says (told of each step: %s)", async (each) => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" }, 2);
    await x.go();
    await heard();
    mockPath = "/days";
    await x.show({ enrolling: null, answers: [{ nonce: x.kept.next!.nonce!, state: "refused", why: null }] });
    mockPath = "/";
    await x.show({}, [x.drawn[1]]);
    fireEvent.click(within(x.drawn[1].container).getByTestId("answer-move-go"));
    mockPath = "/days"; // the first is still there
    await flush();
    if (each) await heard();
    const { id } = x.kept.next!;
    await x.show(listing(id), [x.drawn[1]]);
    await heard();
    await heard("cain-answers-device");
    await x.show({}, [x.drawn[0]]); // its list is a little behind
    mockPath = "/";
    await x.show({}, [x.drawn[0]]);
    expect(x.has("answer-move-go")).toBe(false);
    await x.show(listing(id));
    expect([x.kept.this.id, x.has("answer-move"), x.has("answer-move", 1)]).toEqual([id, false, false]);
  });

  test("cancelled here, then made in the other tab: nothing says it was cancelled", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" }, 2);
    x.create.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"));
    await x.go();
    fireEvent.click(within(x.drawn[1].container).getByTestId("answer-move-go"));
    await flush();
    await heard();
    expect([x.has("answer-move"), x.has("answer-move-error")]).toEqual([true, false]);
    await x.show(listing(x.first.id, x.kept.next!.id));
    await heard("cain-answers-device");
    expect([within(x.drawn[0].container).getByTestId("answer-move-line").textContent, x.has("answer-move-error")]).toEqual([expect.stringContaining("Ask Cain to remove it."), false]);
  });

  test("Try again after a refusal: one he cancels, and one that goes", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    await x.show({ enrolling: null, answers: [{ nonce: x.kept.next!.nonce!, state: "refused", why: null }] });
    x.create.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"));
    await x.go();
    expect([text("answer-move-line"), text("answer-move-error"), text("answer-move-go")]).toEqual(["The new key wasn't added, so nothing changed.", "Cancelled. Nothing changed.", "Try again"]);
    await x.go();
    expect([x.has("answer-move-go"), text("answer-move-line"), x.ls.getItem(MOVE)]).toEqual([false, expect.stringContaining("Everything works as before"), "sent"]);
  });

  test("Try again in one tab: the other, still saying it wasn't added, says one waits now", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" }, 2);
    const heard = async () => (act(() => void window.dispatchEvent(new StorageEvent("storage", { key: MOVE, newValue: x.ls.getItem(MOVE) }))), await flush());
    await x.go();
    await heard();
    await x.show({ enrolling: null, answers: [{ nonce: x.kept.next!.nonce!, state: "refused", why: null }] });
    expect(x.has("answer-move-go", 1)).toBe(true);
    await x.go();
    await heard();
    expect([x.has("answer-move-go", 1), within(x.drawn[1].container).getByTestId("answer-move-line").textContent]).toEqual([false, expect.stringContaining("Everything works as before")]);
  });

  test("a refusal that comes while he is on another page waits for him on this one", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    mockPath = "/days";
    await x.show({ enrolling: null, answers: [{ nonce: x.kept.next!.nonce!, state: "refused", why: null }] });
    mockPath = "/";
    await x.show({});
    expect(text("answer-move-go")).toBe("Try again");
  });

  test("its time ran out here, after he said no in another tab: his no stands", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    x.ls.setItem(MOVE, "no");
    await x.show({ enrolling: null, answers: [{ nonce: x.kept.next!.nonce!, state: "expired", why: null }] });
    expect(x.ls.getItem(MOVE)).toBe("no");
  });

  test.each<[string, (old: string) => { id: string; label: string }[], (old: string) => string | null]>([
    ["by its tag", (id) => [{ id, label: "Chrome on Windows" }], (id) => id.slice(0, 8)],
    ["by all of its id, when another's starts the same", (id) => [{ id, label: "Chrome on Windows" }, { id: `${id.slice(0, 8)}zz`, label: "Safari on iPad" }], (id) => id],
    ["not at all, when its label tells it apart", (id) => [{ id, label: "Edge on Windows" }], () => null],
    ["not at all, when it is off the list", () => [], () => null],
  ])("once the new one is in use, the old one is named: %s", async (_, others, tag) => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    const next = x.kept.next!;
    await x.show({ devices: [...others(x.first.id), { id: next.id, label: "Chrome on Windows" }] });
    expect(x.kept.this).toBe(next);
    const want = tag(x.first.id);
    if (!want) return expect(x.has("answer-move")).toBe(false);
    expect([text("answer-move-line"), x.has("answer-move-go")]).toEqual([`The key on this computer is in use now. Your list has Chrome on Windows more than once: this computer's old one is device ${want}. Ask Cain to remove it.`, false]);
    // Said for as long as his list has both, after a reload too.
    x.drawn[0].unmount();
    x.drawn[0] = live(x.drawn[0].env, boardOf(listing(x.first.id, next.id)));
    await flush();
    expect(text("answer-move-line")).toContain("Ask Cain to remove it.");
    await x.show(listing(next.id));
    expect(x.has("answer-move")).toBe(false);
  });

  test("Keep both puts the line about two away for good: in each open tab, after a reload, and in a tab that takes up the new key later", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" }, 3);
    await x.go();
    await heard();
    const both = listing(x.first.id, x.kept.next!.id);
    await x.show(both, x.drawn.slice(0, 2));
    expect([0, 1].map((t) => [x.has("answer-move-no", t), x.has("answer-move-go", t)])).toEqual([[true, false], [true, false]]);
    fireEvent.click(within(x.drawn[0].container).getByText("Keep both"));
    await heard("cain-answers-old");
    await x.show(both);
    expect([0, 1, 2].map((t) => x.has("answer-move", t))).toEqual([false, false, false]);
    x.drawn[0].unmount();
    x.drawn[0] = live(x.drawn[0].env, boardOf(both));
    await flush();
    await x.show(both);
    expect([x.has("answer-move"), x.has("answer-setup"), x.ls.getItem(MOVE)]).toEqual([false, false, null]);
  });

  test("the page closes after the post and before its answer: opened again, the same new key and code wait", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    let answer = (_: unknown) => {};
    const real = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (u: string, ...rest: unknown[]) => (u === "/devices" ? new Promise((r) => (answer = r)) : real?.(u, ...rest)));
    await x.go();
    const { id, code } = x.kept.next!;
    x.drawn[0].unmount();
    x.drawn[0] = live(x.drawn[0].env, boardOf(listing(x.first.id)));
    await flush();
    expect(x.has("answer-move-go")).toBe(false);
    await x.show({ enrolling: { id, code } });
    expect([text("answer-move-code"), x.create.mock.calls.length]).toEqual([expect.stringContaining(code), 1]);
    await x.show(listing(x.first.id, id));
    expect(x.kept.this.id).toBe(id);
    answer({ ok: true, status: 202, type: "basic", redirected: false });
  });

  test("a tap on his list kept under the old key is there under the new one", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    x.first.box = await makeBoxPair();
    const sender = (d: StoredDevice) => ({ id: d.id, key: d.pair.privateKey, box: d.box! });
    const page = (d: StoredDevice) => new ActKeep({ ls: x.ls, sender: sender(d), inbox: () => null, post: async () => ({ ok: false, failure: "offline" }), list: () => null, now: () => Date.now() });
    expect(await page(x.first).tap({ act: "done" }, { k: "0123456789abcdefABCDEF", t: "Mend the gate", a: "farm", who: "me", when: "week" } as never)).toBe("kept");
    await x.go();
    const next = x.kept.next!;
    await x.show(listing(x.first.id, next.id));
    await waitFor(() => expect(x.kept.this).toBe(next));
    const [then, was] = [page(next), page(x.first)];
    await Promise.all([then.look(), was.look()]);
    expect([then.list().map((r) => r.thing.t), was.list()]).toEqual([["Mend the gate"], []]);
  });

  test("home's word on a tap is kept with the time of the board it came on, as home gave it", async () => {
    const box = await makeBoxPair(), d = { ...(await storedDevice()), box };
    const x = await computer("cross-platform", { store: { load: async () => d, save: async () => {}, clear: async () => {} } });
    const inbox = await rawOf((await makeBoxPair()).publicKey), at = Date.now();
    const page = new ActKeep({ ls: x.ls, sender: { id: d.id, key: d.pair.privateKey, box }, inbox: () => inbox, post: async () => ({ ok: true }), list: () => null, now: () => Date.now() });
    await page.tap({ act: "done" }, { k: "0123456789abcdefABCDEF", t: "Mend the gate", a: "farm", who: "me", when: "week" } as never);
    await waitFor(() => expect(page.list()[0].sends).toHaveLength(1));
    const { act: signed, sends } = page.list()[0], madeAt = new Date(at + 7_777_000).toISOString();
    await x.show({ ...listing(d.id), madeAt, answers: [{ nonce: sends[0].m, state: "applied", why: null, t: signed.t.at }] as never });
    await waitFor(async () => (await page.look(), expect(page.list()[0]).toMatchObject({ state: "applied", made: madeAt })));
  });

  test.each([["still on his list", true], ["off his list", false]])("no room for a waiting tap under the new key, the old one %s", async (_, both) => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    x.first.box = await makeBoxPair();
    const page = (d: StoredDevice) => new ActKeep({ ls: x.ls, sender: { id: d.id, key: d.pair.privateKey, box: d.box! }, inbox: () => null, post: async () => ({ ok: false, failure: "offline" }), list: () => null, now: () => Date.now() });
    const thing = (k: string, t: string) => ({ k: k.repeat(22), t, a: "farm", who: "me", when: "week" }) as never;
    const old = page(x.first);
    expect([await old.tap({ act: "done" }, thing("a", "Mend the gate")), await old.tap({ act: "done" }, thing("b", "Paint the door"))]).toEqual(["kept", "kept"]);
    await x.go();
    const next = x.kept.next!, set = x.ls.setItem;
    const theirs = () => Array.from({ length: x.ls.length }, (_, i) => x.ls.key(i)!).filter((n) => n.startsWith("cain-act:") && n.includes(next.id));
    // Room for one of the two.
    x.ls.setItem = (k, v) => {
      if (k.includes(next.id) && theirs().length && !theirs().includes(k)) throw new Error("full");
      set(k, v);
    };
    const list = listing(...(both ? [x.first.id] : []), next.id);
    await x.show(list);
    await waitFor(() => expect(both ? x.has("answer-move-line") && text("answer-move-line") : x.kept.this).toEqual(both ? expect.stringContaining("The old key stays in use until they are sent.") : next));
    if (!both) return;
    await old.look();
    expect([x.kept.this, theirs(), old.list().length, x.has("answer-move-code"), x.has("answer-move-keep")]).toEqual([x.first, [], 2, false, false]);
    x.ls.setItem = set;
    await x.show({ ...list, madeAt: new Date(now.getTime() + 60_000).toISOString() });
    await waitFor(() => expect(x.kept.this).toBe(next));
    const then = page(next);
    await Promise.all([then.look(), old.look()]);
    expect([then.list().length, old.list().length, text("answer-move-line").includes("The old key stays")]).toEqual([2, 0, false]);
  });

  // What his list is without on one board may be back on the next: no key goes for it.
  test("an empty list while the new one waits: its card and code show, both are kept, and once the list is back the old one approves", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    const next = x.kept.next!;
    const waits = { enrolling: { id: next.id, code: next.code } };
    await x.show({ ...listing(), ...waits });
    expect([x.kept, text("answer-code"), x.has("answer-setup-go")]).toEqual([{ this: x.first, next }, next.code, false]);
    await x.show({ ...listing(x.first.id), ...waits });
    expect([x.kept, text("answer-move-code")]).toEqual([{ this: x.first, next }, next.code]);
    await x.approve();
    expect([x.askedFor(), JSON.parse(posts().at(-1)![1].body as string).answer.device]).toEqual(["cred-1", x.first.id]);
  });

  test("the old one really gone: the new one is taken up once it is listed", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    const next = x.kept.next!;
    await x.show(listing());
    await x.show(listing(next.id));
    expect([x.kept, x.has("answer-setup"), x.has("answer-move")]).toEqual([{ this: next, next: null }, false, false]);
  });

  test("set up again, or started over, under an empty list: the key before it stays, and works once the list is back", async () => {
    const x = await computer("cross-platform");
    const tap = async (id: string) => (fireEvent.click(screen.getByTestId(id)), await flush());
    await x.show(listing());
    await tap("answer-setup-go");
    expect([x.kept.this, x.kept.next?.credential, x.has("answer-start-over")]).toEqual([x.first, expect.any(String), true]);
    await tap("answer-start-over");
    expect([x.kept, x.has("answer-setup-go")]).toEqual([{ this: x.first, next: null }, true]);
    await tap("answer-setup-go");
    await x.show({ ...listing(), answers: [{ nonce: x.kept.next!.nonce!, state: "refused", why: null }] });
    expect([x.kept, text("answer-setup-error")]).toEqual([{ this: x.first, next: null }, "The new key wasn't added, so nothing changed."]);
    await x.show(listing(x.first.id));
    await x.approve();
    expect(x.askedFor()).toBe("cred-1");
  });

  test("what the browser couldn't save or take out isn't taken as done: the next board tries again", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    const store = x.drawn[0].env.store.next!;
    const [drop, take] = [jest.spyOn(store, "drop"), jest.spyOn(store, "take")];
    await x.go();
    const next = x.kept.next!;
    const no = { answers: [{ nonce: next.nonce!, state: "refused" as const, why: null }] };
    drop.mockRejectedValueOnce(new Error("disk"));
    await x.show({ ...no, madeAt: later(x.now(), 1) });
    expect([x.kept.next, x.has("answer-move-go"), x.ls.getItem(MOVE)]).toEqual([next, false, "sent"]);
    await x.show({ ...no, madeAt: later(x.now(), 2) });
    expect([x.kept.next, text("answer-move-go")]).toEqual([null, "Try again"]);
    await x.go();
    const id = x.kept.next!.id;
    take.mockRejectedValueOnce(new Error("disk"));
    await x.show({ ...listing(x.first.id, id), madeAt: later(x.now(), 4) });
    expect([x.kept.this, text("answer-move-line")]).toEqual([{ ...x.first, stay: true }, expect.stringContaining("Everything works as before")]);
    await x.show({ ...listing(x.first.id, id), madeAt: later(new Date(), 5) });
    expect(x.kept.this.id).toBe(id);
  });

  test("a new one that ended in another tab: this one's waiting card goes, by what it hears or by what it finds", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" }, 3);
    await x.go();
    await heard();
    const { id } = x.kept.next!;
    x.kept.next = null;
    await x.show(listing(x.first.id, id), [x.drawn[1]]);
    expect([1, 2].map((t) => x.has("answer-move", t))).toEqual([false, true]);
    x.ls.setItem(MOVE, "no");
    await heard();
    expect(x.has("answer-move", 2)).toBe(false);
  });

  test.each(["its time ran out", "Start over", "he added it"])("two tabs, the old one off his list, and in one of them: %s. The other goes by what is stored", async (how) => {
    const x = await computer("cross-platform", {}, {}, 2);
    const tap = async (id: string) => (fireEvent.click(within(x.drawn[0].container).getByTestId(id)), await flush());
    await x.show(listing());
    await tap("answer-setup-go");
    await heard("cain-answers-device"); // whichever of the marks it hears
    const { id, nonce = "" } = x.kept.next!;
    expect([x.has("answer-start-over", 1), x.has("answer-setup-go", 1)]).toEqual([true, false]);
    if (how === "Start over") await tap("answer-start-over");
    else await x.show(how === "he added it" ? listing(id) : { ...listing(), answers: [{ nonce, state: "expired", why: null }] }, [x.drawn[0]]);
    expect([x.kept.next, x.ls.getItem(MOVE)]).toEqual([null, null]);
    await heard();
    expect([x.has("answer-start-over", 1), x.has("answer-setup-go", 1)]).toEqual(how === "he added it" ? [true, false] : [false, true]);
    if (how !== "he added it") return expect(x.kept.this).toBe(x.first);
    await x.show(listing(id), [x.drawn[1]]);
    await x.approve(1);
    expect(x.askedFor()).toBe("new-1");
  });

  test("set up with no line, closed, opened again while home still takes it: sent then, the same one", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    const real = fetchMock.getMockImplementation();
    fetchMock.mockImplementation(async (u: string, ...rest: unknown[]) => (u === "/devices" ? Promise.reject(new TypeError("Failed to fetch")) : real?.(u, ...rest)));
    const turns: (() => void)[] = [];
    const set0 = globalThis.setInterval;
    const spy = jest.spyOn(globalThis, "setInterval").mockImplementation(((f: () => void, ms: number) => (ms === ENROLL_AGAIN_MS && turns.push(f), set0(f, ms))) as never);
    try {
      await x.go();
      const { id } = x.kept.next!;
      x.drawn[0].unmount();
      x.drawn[0] = live(x.drawn[0].env, boardOf({ ...listing(x.first.id), madeAt: later(x.now(), 5) }));
      await flush();
      await x.show({ madeAt: later(x.now(), 9) });
      expect([x.kept.next?.id, x.has("answer-move-go")]).toEqual([id, false]);
      fetchMock.mockImplementation(real!);
      await act(async () => turns.at(-1)!());
      await flush();
      const sent = posts().filter(([u]) => u === "/devices").map(([, i]) => i.body);
      expect([sent.length, new Set(sent).size]).toEqual([2, 1]);
      expect([x.kept.this.id, x.kept.next?.id, text("answer-move-line")]).toEqual([x.first.id, id, expect.stringContaining("in a minute or two")]);
    } finally {
      spy.mockRestore();
    }
  });

  test.each(["load", "next"] as const)("one read fails (%s) with the new key on his list and the old one off it: no set-up, and the new one is taken up", async (which) => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    const { id } = x.kept.next!;
    x.drawn[0].unmount();
    x.ls.setItem("cain-answers-enrolled", x.first.id);
    const { store } = x.drawn[0].env;
    jest.spyOn(which === "load" ? store : store.next!, "load").mockRejectedValueOnce(new Error("disk"));
    x.drawn[0] = live(x.drawn[0].env, boardOf(listing(id)));
    await flush();
    expect([x.has("answer-setup-go"), x.has(`wait-${card(2)}-choice-0`), x.ls.getItem(MOVE)]).toEqual([false, which === "load", "sent"]);
    await x.show({ ...listing(id), madeAt: later(x.now(), 1) });
    await x.approve();
    expect([x.kept.this.id, x.kept.next, x.askedFor()]).toEqual([id, null, "new-1"]);
  });

  test("one said to wait with none there may have had his No: not offered again, and nothing is said of it while it can't be read", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    x.drawn[0].unmount();
    for (const [k, v] of [[MOVE, "sent"], ["cain-answers-device", x.first.id]]) x.ls.setItem(k, v);
    jest.spyOn(x.drawn[0].env.store.next!, "load").mockRejectedValueOnce(new Error("disk"));
    x.drawn[0] = live(x.drawn[0].env, boardOf(listing(x.first.id)));
    await flush();
    expect([x.has("answer-move"), x.ls.getItem(MOVE)]).toEqual([false, "sent"]);
    await x.show({ madeAt: later(new Date(), 1) });
    expect([x.has("answer-move"), x.ls.getItem(MOVE)]).toEqual([false, "no"]);
  });

  test("Start over that couldn't clear says so and changes nothing; once it has, what to do with the card still up", async () => {
    const x = await computer("cross-platform");
    const tap = async (id: string) => (fireEvent.click(screen.getByTestId(id)), await flush());
    await x.show(listing());
    await tap("answer-setup-go");
    const was = x.kept;
    jest.spyOn(x.drawn[0].env.store.next!, "drop").mockRejectedValueOnce(new Error("disk"));
    await tap("answer-start-over");
    expect([x.kept, x.ls.getItem(MOVE), text("answer-setup-error")]).toEqual([was, "sent", "That couldn't be cleared. Try again."]);
    await tap("answer-start-over");
    expect([x.kept.next, text("answer-setup-error")]).toEqual([null, "If Discord still shows a card for the set-up before, tap No on it."]);
  });

  test("a browser that keeps no marks gets no offer: his answer to it couldn't be kept", async () => {
    const x = await computer("cross-platform", { ls: { ...memoryStorage(), setItem: () => { throw new Error("full"); } } });
    await x.approve();
    expect([posts().length, x.has("answer-move")]).toEqual([1, false]);
  });

  test.each([["written", []], ["not written", ["setItem"]], ["neither written nor taken away", ["setItem", "removeItem"]]] as [string, ("setItem" | "removeItem")[]][])("his no holds after a reload, its mark %s", async (_, refused) => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    const were = refused.map((f) => [f, x.ls[f]] as const);
    for (const f of refused) x.ls[f] = () => { throw new Error("refused"); };
    fireEvent.click(screen.getByTestId("answer-move-no"));
    await flush();
    await heard(SENT_MARK); // another mark is heard of: the offer still stored is not news
    expect(x.has("answer-move")).toBe(false);
    for (const again of [0, 1]) {
      if (again) for (const [f, real] of were) x.ls[f] = real as never; // the browser takes marks again
      if (again) x.ls.setItem("cain-answers-pending", "[]"); // the card is up again
      await x.reload();
      await x.approve();
      expect([again, x.has("answer-move")]).toEqual([again, false]);
    }
  });

  test("his No in Discord holds after a reload, with its card seen before it and not since", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    const { id, code, nonce = "" } = x.kept.next!;
    await x.show({ enrolling: { id, code } });
    await x.reload();
    await x.show({ enrolling: null, answers: [{ nonce, state: "refused", why: "you said No in Discord" }] });
    expect(x.ls.getItem(MOVE)).toBe("no");
    await x.reload();
    await x.approve();
    expect([x.kept.next, x.has("answer-move")]).toEqual([null, false]);
  });

  test("two reads of the keys at once: the one begun last has the word, whichever lands first", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    const { store } = x.drawn[0].env;
    const late: (() => void)[] = [];
    const made = { ...(await storedDevice()), enroll: undefined };
    jest.spyOn(store.next!, "load").mockImplementation(() => { const now = x.kept.next; return new Promise((r) => late.push(() => r(now))); });
    await heard();
    x.kept = { ...x.kept, next: made }; // another tab's, after the first read began
    await heard();
    for (const land of late) await act(async () => land());
    await flush();
    expect([late.length, text("answer-move-line")]).toEqual([2, expect.stringContaining("Everything works as before")]);
  });

  test.each([["added", "take", null], ["his No", "drop", "no"]] as const)("how it ended is written down though a later read has the keys first: %s", async (_, how, mark) => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
    await x.go();
    const { id, nonce = "" } = x.kept.next!;
    const { next } = x.drawn[0].env.store;
    const real = next![how] as (id: string) => Promise<StoredDevice | null>;
    let land = () => {};
    jest.spyOn(next!, how).mockImplementation((async (k: string) => {
      const out = await real(k);
      await new Promise<void>((r) => (land = r));
      return out;
    }) as never);
    await x.show(how === "take" ? listing(x.first.id, id) : { enrolling: null, answers: [{ nonce, state: "refused", why: "you said No in Discord" }] });
    await heard(SENT_MARK); // done in the store, not said yet: this read has it first
    await act(async () => land());
    await flush();
    const marks = [MOVE, "cain-answers-old", "cain-answers-device"].map((k) => x.ls.getItem(k));
    expect(marks).toEqual(how === "take" ? [mark, x.first.id, id] : [mark, null, marks[2]]);
    if (how === "drop") expect(text("answer-move-line")).toContain("The new key wasn't added");
  });

  test("a browser that doesn't say where it saved the key: the card that waits says so, and only then", async () => {
    const said = "Your browser didn't say where it saved this key. If it's on your phone, you'll need your phone to approve.";
    for (const made of ["platform", null]) {
      for (const go of ["answer-move-go", "answer-setup-go"]) {
        const x = await computer("cross-platform", {}, { [MOVE]: "offer" });
        x.made = made as string;
        x.transports = made ? ["internal"] : [];
        if (go === "answer-setup-go") await x.show(listing());
        expect(x.has("answer-vague")).toBe(false);
        fireEvent.click(screen.getByTestId(go));
        await flush();
        expect(screen.queryByTestId("answer-vague")?.textContent).toBe(made ? undefined : said);
        cleanup();
      }
    }
  });

  test("another open tab: works on with the old one, then follows by its own board, with no reload", async () => {
    const x = await computer("cross-platform", {}, { [MOVE]: "offer" }, 2);
    await x.go();
    const next = x.kept.next!;
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: MOVE, newValue: "sent" })));
    await flush();
    expect([x.has("answer-move-go", 1), x.has("answer-move-line", 1)]).toEqual([false, true]);
    await x.show(listing(x.first.id, next.id), [x.drawn[0]]);
    await x.approve(1);
    // His phone answered for the old one, no longer in use: no offer.
    expect([x.kept.this, x.askedFor(), x.ls.getItem(MOVE)]).toEqual([next, "cred-1", null]);
    const strong = JSON.parse(posts().at(-1)![1].body as string).answer.nonce;
    await x.show({ ...listing(x.first.id, next.id), answers: [{ nonce: strong, state: "refused", why: null }] }, [x.drawn[1]]);
    await x.approve(1);
    expect(x.askedFor()).toBe("new-1");
  });

  // Two tabs over one browser's real store. The second knows nothing of what the first has done since it opened.
  async function twoTabs(had: StoredDevice | null = null) {
    const spki = await crypto.subtle.exportKey("spki", ((await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair).publicKey);
    let n = 0;
    const create = jest.fn(async () => like<Credential>({ rawId: new Uint8Array([++n]).buffer, response: { getPublicKey: () => spki } }));
    const store = deviceStore(fakeIdb(new Map(had ? [["this", had]] : [])));
    const env = { store, ls: memoryStorage(had ? { "cain-answers-enrolled": had.id } : {}), credentials: like<CredentialsContainer>({ create, get: jest.fn() }) };
    const gone = boardOf({ devices: [] });
    const tabs = [live(env, gone), live(env, gone)].map((t) => within(t.container));
    await flush();
    const tap = async (tab: number, id: string, status = 202) => {
      fetchMock.mockResolvedValue({ ok: status < 300, status, type: "basic", redirected: false, json: async () => ({ error: "x" }) });
      fireEvent.click(tabs[tab].getByTestId(id));
      await flush();
      return ((await store.next.load()) ?? (await store.load()))?.id ?? null;
    };
    return { tabs, tap, store };
  }
  const SETUP = "answer-setup-go";

  test.each([
    [409, false],
    [429, false],
    [401, false],
    [202, false],
    [409, true],
    [202, true],
  ])("set up in one tab, then in another that doesn't know (the site would say %s; an old removed device: %s): the first one's key stays, and both go on with it", async (status, old) => {
    const had = old ? await storedDevice() : null;
    const { tabs, tap, store } = await twoTabs(had);
    const first = await tap(0, SETUP);
    if (had) expect((await store.load())?.id).toBe(had.id); // kept, in case his list has it again
    expect([first === null, first === had?.id, posts().length]).toEqual([false, false, 1]);
    expect(await tap(1, SETUP, status)).toBe(first);
    expect(posts().length).toBe(1); // nothing of the second is sent
    for (const t of tabs) expect([t.queryByTestId("answer-setup-error"), t.getByTestId("answer-setup-line").textContent]).toEqual([null, expect.stringMatching(/^Your code shows here/)]);
  });

  test("a set-up the site turns down leaves the one before it where it is, and waits to be sent again", async () => {
    const had = await storedDevice();
    const { tap, store } = await twoTabs(had);
    const id = await tap(0, SETUP, 409);
    expect([id === had.id, (await store.load())?.id, (await store.next.load())?.id]).toEqual([false, had.id, id]);
  });

  test("Start over in a tab whose device another tab has replaced leaves the new one", async () => {
    const store = deviceStore(fakeIdb());
    const [d, other] = [await storedDevice(), { ...(await storedDevice()), id: "f".repeat(16) }];
    await store.save(d, null);
    live({ store }, boardOf({ enrolling: { id: "0".repeat(16), code: "000 000" } }));
    await flush();
    await store.save(other, d.id);
    fireEvent.click(screen.getByTestId("answer-start-over"));
    await flush();
    expect((await store.load())?.id).toBe(other.id);
  });

  describe("adding a device when its post gets no answer", () => {
    const [no, taken, held] = [
      async () => { throw new TypeError("Failed to fetch"); },
      async () => ({ ok: true, status: 202, type: "basic", redirected: false }),
      async () => ({ ok: false, status: 409, type: "basic", redirected: false, json: async () => ({ error: "held" }) }),
    ];
    // Set up by a real tap, over a store that keeps what it is given. `again` is one turn of the page's own repeat.
    async function adding(first: () => Promise<unknown>) {
      let site = first;
      fetchMock.mockImplementation(async (u: string) => (u === "/devices" ? site() : navigator.onLine ? taken() : no()));
      const every = new Map<unknown, () => void>();
      const [set0, clear0] = [globalThis.setInterval, globalThis.clearInterval];
      const spies = [
        jest.spyOn(globalThis, "setInterval").mockImplementation(((f: () => void, ms: number) => {
          const t = set0(ms === ENROLL_AGAIN_MS ? () => {} : f, ms);
          if (ms === ENROLL_AGAIN_MS) every.set(t, f);
          return t;
        }) as never),
        jest.spyOn(globalThis, "clearInterval").mockImplementation(((t: never) => (every.delete(t), clear0(t))) as never),
      ];
      const pk = (await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair;
      const spki = await crypto.subtle.exportKey("spki", pk.publicKey);
      const create = jest.fn(async () => like<Credential>({ rawId: new Uint8Array([7]).buffer, response: { getPublicKey: () => spki } }));
      let stored: StoredDevice | null = null;
      const env = {
        credentials: like<CredentialsContainer>({ create, get: jest.fn() }),
        store: { load: async () => stored, save: async (d: StoredDevice) => void (stored = d), clear: async () => void (stored = null) },
        ls: memoryStorage(),
      };
      let page = live(env, boardOf());
      const from = Date.now();
      const show = async (over: Partial<Board>, minutes = 0) => {
        const b = boardOf({ answers: [{ nonce: String(minutes), state: "applied", why: null }], ...over }); // each a new one
        await act(async () => {
          set(b);
          mockState = { ...mockState, now: new Date(from + minutes * 60_000) };
          page.client.setQueryData(BOARD_KEY, b);
        });
        await flush();
        return screen.queryByTestId("answer-code") ? "code" : text("answer-setup-line")!;
      };
      await flush();
      fireEvent.click(screen.getByTestId("answer-setup-go"));
      await flush();
      return {
        show,
        device: () => stored!,
        sent: () => posts().filter(([u]) => u === "/devices").map(([, i]) => i.body),
        repeating: () => every.size,
        again: async (now: () => Promise<unknown>) => {
          site = now;
          await act(async () => every.forEach((f) => f()));
          await flush();
        },
        reopen: async () => {
          page.unmount();
          page = live(env, boardOf());
          await flush();
        },
        done: () => spies.forEach((s) => s.mockRestore()),
      };
    }

    test("it never left: the same one is sent again by itself, after a reopening too, until the site has it", async () => {
      const x = await adding(no);
      try {
        expect(await x.show({})).toMatch(/^Not confirmed yet: this set-up may not have reached home/);
        await x.again(no);
        await x.reopen();
        expect(await x.show({}, 9)).toMatch(/^Not confirmed yet/);
        await x.again(taken);
        expect([x.sent().length, new Set(x.sent()).size, x.repeating()]).toEqual([3, 1, 0]);
        expect(await x.show({})).toMatch(/^Your code shows here within a minute or two/);
        await x.reopen();
        expect([await x.show({}), x.repeating()]).toEqual([expect.stringMatching(/^Your code shows here/), 0]);
      } finally {
        x.done();
      }
    });

    test("tapped with no signal at all: nothing is posted, the card says so, and it goes by itself once the line is back", async () => {
      const line = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);
      const x = await adding(taken);
      try {
        await x.again(taken);
        expect([await x.show({}), x.sent().length]).toEqual([expect.stringMatching(/^Not confirmed yet: this set-up may not have reached home/), 0]);
        line.mockReturnValue(true);
        await x.again(taken);
        expect([await x.show({}, 1), x.sent().length, x.repeating()]).toEqual([expect.stringMatching(/^Your code shows here/), 1, 0]);
      } finally {
        x.done();
        line.mockRestore();
      }
    });

    test("it never left and never does: past the time home would take it, it stops and offers to start over", async () => {
      const x = await adding(no);
      try {
        expect([await x.show({}, 12.1), x.repeating()]).toEqual(["No word from home about this set-up, so it may never have got there. Start over to try again.", 0]);
        fireEvent.click(screen.getByTestId("answer-start-over"));
        await flush();
        expect([x.device(), screen.queryByTestId("answer-setup-go") !== null]).toEqual([null, true]);
      } finally {
        x.done();
      }
    });

    test("it went and the answer was lost: home's own word shows the code and ends the repeat, and his No isn't asked again", async () => {
      const x = await adding(no);
      try {
        await x.again(held); // the first is still in the site's queue
        expect(await x.show({})).toMatch(/^Not confirmed yet/);
        const { id, code } = x.device();
        expect([await x.show({ enrolling: { id, code } }, 1), x.repeating()]).toEqual(["code", 0]);
        expect([await x.show({ enrolling: null }, 2), x.repeating()]).toEqual(["This set-up ended without your OK in Discord. Start over to try again.", 0]);
        await x.reopen();
        expect([x.repeating(), x.sent().length]).toEqual([0, 2]);
      } finally {
        x.done();
      }
    });

    test("one the site took is not sent again when the page opens again", async () => {
      const x = await adding(taken);
      try {
        await x.reopen();
        expect([await x.show({}), x.repeating()]).toEqual([expect.stringMatching(/^Your code shows here/), 0]);
      } finally {
        x.done();
      }
    });

    test("the page closes after the post and before its answer: opened again, it goes on with the same key and code", async () => {
      let answer = (_: unknown) => {};
      const x = await adding(() => new Promise((r) => (answer = r)));
      try {
        const { id, code } = x.device();
        await x.reopen();
        expect([await x.show({}), x.repeating()]).toEqual([expect.stringMatching(/^Not confirmed yet/), 1]);
        await x.again(taken);
        expect([x.sent()[1], x.repeating()]).toEqual([x.sent()[0], 0]);
        expect([await x.show({ enrolling: { id, code } }), text("answer-code"), x.device().id]).toEqual(["code", expect.stringContaining(code), id]);
      } finally {
        answer(await taken());
        x.done();
      }
    });

    test("home is down for an hour: once it is too late for home to take it, the page says so and offers to start over", async () => {
      for (const [first, early, late] of [
        [taken, /^Your code shows here/, /^This set-up ended without your OK in Discord/],
        [no, /^Not confirmed yet/, /^No word from home about this set-up/],
      ] as const) {
        const x = await adding(first);
        try {
          expect(await x.show({}, 11)).toMatch(early);
          for (const m of [12.1, 60]) expect([await x.show({}, m), x.repeating(), screen.queryByTestId("answer-start-over") !== null]).toEqual([expect.stringMatching(late), 0, true]);
          // One home did take in time, named late: the code, whatever this page said before.
          const { id, code } = x.device();
          expect(await x.show({ enrolling: { id, code } }, 13)).toBe("code");
        } finally {
          x.done();
          cleanup();
        }
      }
    });
  });

  test("a stored key that is gone (Safari evicted it) offers set-up again", async () => {
    live({ ls: memoryStorage({ "cain-answers-device": "0123456789abcdef" }), store: { load: async () => null, save: async () => {}, clear: async () => {} } }, boardOf());
    await flush();
    expect(text("answer-setup-line")).toBe("This device's answer key is gone. Set it up again to answer here.");
  });
});

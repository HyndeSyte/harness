import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { bytesOf, challengeOf, deviceIdOf, strongBytes, verifyDeviceSig } from "../../shared/answer";
import type { Offer } from "../../shared/v6";
import { PENDING_KEY, WRITE_HEADER, type Pending } from "../src/answers";
import { ANSWERING_OFF, AnsweringContext, AnsweringProvider, type Answering, type WebEnv } from "../src/answering";
import type { BoardState } from "../src/data";
import { BOARD_KEY } from "../src/data";
import type { StoredDevice } from "../src/device";
import { FIXTURE_ASKS, makeFixture } from "../src/dev/fixture";
import { toBoard, type Board, type Row } from "../src/snapshot";

// Answering from the site, as he sees it on Needs you and Home: set-up once, a row's buttons, its line,
// Clear these, and the taps (a strong one asks for the passkey inside the tap itself).
const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), dismissTo: jest.fn(), canGoBack: jest.fn(() => true) };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useLocalSearchParams: () => ({}), usePathname: () => "/", Redirect: () => null }));
let mockState: BoardState;
// The board and the app's one clock (a row reads only the clock: useNow).
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));

import Home from "../src/app/index";
import NeedsYou from "../src/app/needs-you";
import Question from "../src/app/question";
import { SheetProvider } from "../src/sheet";
import { ToastProvider } from "../src/toast";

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

  test("not set up: one Answer from here above the rows, and the rows stay links until it is done", () => {
    const a = answering({ phase: "none" });
    showWith(a, <NeedsYou />);
    expect(text("answer-setup-line")).toBe("Answer these here instead of in Discord. Set this device up once.");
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
    showWith(answering({ phase: "none", homeTip: true, error: "Set-up was cancelled. Tap Answer from here to try again." }), <NeedsYou />);
    expect(text("answer-home-tip")).toMatch(/^Tip: add this site to your Home Screen/);
    expect(text("answer-setup-error")).toBe("Set-up was cancelled. Tap Answer from here to try again.");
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
    expect(text(`wait-${card(1)}-status`)).toBe("Yes · Home hasn't picked this up. Sent at 1:58 PM. If its card is still up in Discord, you can answer there.");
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
  });

  test("a row that has left with no result three minutes on: Answered here says what to do only if its card is still up", () => {
    set(boardOf({ waiting: ROWS.slice(1) }));
    showWith(answering({ phase: "ready", pending: [pending({ sent: new Date(now.getTime() - 4 * 60_000).toISOString() })] }), <Home />);
    expect(text(`answered-${card(1)}`)).toBe("Is the shed layout right?Yes · Home hasn't picked this up. Sent at 1:58 PM. If its card is still up in Discord, you can answer there.");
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(BOARD_KEY, board);
  const full: WebEnv = {
    credentials: like<CredentialsContainer>({ create: jest.fn(), get: jest.fn(), preventSilentAccess: jest.fn(), store: jest.fn() }),
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    touchPoints: 0,
    standalone: false,
    ls: memoryStorage(),
    ...env,
  };
  const utils = render(
    <QueryClientProvider client={client}>
      <AnsweringProvider env={full}>{frame(el)}</AnsweringProvider>
    </QueryClientProvider>,
  );
  return { ...utils, env: full, client };
}
const flush = () => act(async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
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
  // The Worker has alerts, as it says when asked: nothing is posted there before.
  const hasAlerts = () => fetchMock.mockImplementation(async (u: string) => ({ ok: true, status: u === "/alerts" ? 200 : 202, type: "basic", redirected: false, headers: { get: () => "application/json" }, json: async () => ({ v: 1 }) }));

  test("an ordinary tap: Sent at once, signed by this device's key, posted to /answers with the write header, kept in localStorage", async () => {
    hasAlerts();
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

  test("a strong tap he confirms posts the device's signature and the assertion, both for that very answer, to /answers", async () => {
    const d = (await storedDevice()) as StoredDevice & { raw: Uint8Array };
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
    expect(await verifyDeviceSig(d.raw, strongBytes(env.answer, env.assertion), env.sig)).toBe(true);
    expect(env.assertion.credential).toBe("Y3JlZC0x");
    const challenge = like<[CredentialRequestOptions]>(get.mock.calls[0])[0].publicKey!.challenge as Uint8Array;
    expect(Array.from(challenge)).toEqual(Array.from(await challengeOf(env.answer)));
    expect(text(`wait-${card(2)}-status`)).toMatch(/^Ship it · Sent, waiting for home since /);
  });

  test("a strong tap he cancels says Not sent, and what to do if nothing asked him, and brings the buttons back", async () => {
    const d = await storedDevice();
    const credentials = like<CredentialsContainer>({ create: jest.fn(), get: jest.fn(async () => { throw new DOMException("no", "NotAllowedError"); }) });
    live({ credentials, store: { load: async () => d, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
    await flush();
    fireEvent.click(screen.getByTestId(`wait-${card(2)}-choice-0`));
    await flush();
    expect(text(`wait-${card(2)}-status`)).toBe("Ship it · Not sent. If Face ID or Windows Hello didn't ask, answer in Discord, and ask Cain to remove this device so you can set it up again.");
    expect(screen.getByTestId(`wait-${card(2)}-choices`)).toBeTruthy();
    expect(posts().length).toBe(0);
  });

  test("a strong tap that can't be sent says so and points to Discord: a device key that can't sign, a site on another version (400)", async () => {
    const d = await storedDevice();
    const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    const get = jest.fn(async () => like<Credential>({ rawId: buf("cred-1"), response: { authenticatorData: buf("auth"), clientDataJSON: buf("{}"), signature: buf("sig") } }));
    const verifyOnly: StoredDevice = { ...d, pair: { publicKey: d.pair.publicKey, privateKey: d.pair.publicKey } };
    const lines = [[verifyOnly, 0, "It didn't send. Try again, or answer in Discord."], [d, 1, "It didn't send. Reload the page, then try again, or answer in Discord."]] as const;
    for (const [stored, posted, line] of lines) {
      fetchMock.mockClear();
      fetchMock.mockResolvedValue({ ok: false, status: 400, type: "basic", redirected: false });
      const { unmount } = live({ credentials: like<CredentialsContainer>({ create: jest.fn(), get }), store: { load: async () => stored, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
      await flush();
      fireEvent.click(screen.getByTestId(`wait-${card(2)}-choice-0`));
      await flush();
      expect(posts().length).toBe(posted);
      expect(text(`wait-${card(2)}-status`)).toBe(`Ship it · ${line}`);
      expect(screen.getByTestId(`wait-${card(2)}-choices`)).toBeTruthy();
      unmount();
    }
  });

  test("a strong tap whose post throws, or comes back as nothing, says it didn't send: its line never stays at Sent", async () => {
    const d = await storedDevice();
    const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    const get = jest.fn(async () => like<Credential>({ rawId: buf("cred-1"), response: { authenticatorData: buf("auth"), clientDataJSON: buf("{}"), signature: buf("sig") } }));
    const ends: [() => unknown, string][] = [
      [() => { throw new Error("no"); }, "You're offline, so it didn't send."],
      [() => Promise.resolve(undefined), "It didn't send. Try again, or answer in Discord."],
    ];
    for (const [post, line] of ends) {
      fetchMock.mockImplementation(post);
      const { unmount } = live({ credentials: like<CredentialsContainer>({ create: jest.fn(), get }), store: { load: async () => d, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
      await flush();
      fireEvent.click(screen.getByTestId(`wait-${card(2)}-choice-0`));
      await flush();
      expect(text(`wait-${card(2)}-status`)).toBe(`Ship it · ${line}`);
      expect(screen.getByTestId(`wait-${card(2)}-choices`)).toBeTruthy();
      unmount();
    }
  });

  // A tapped alert about a Ship question seen by no test before; the Worker says which it was, and can't be told he saw it.
  const SHIP = [ROWS[0], row(9, "Ship Cain 0.29.0?", offer(9, [["Ship it", true], ["Not needed", false]]))];
  const tapped = async (env: Partial<WebEnv> & { store: WebEnv["store"] }, board: Board, answers = 202) => {
    const close = jest.fn();
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => ({ getNotifications: async () => [{ close }] }) } });
    fetchMock.mockImplementation(async (u: string, i?: RequestInit) => {
      const status = u !== "/alerts" ? answers : i?.body ? 503 : 200;
      return { ok: status < 300, status, type: "basic", redirected: false, headers: { get: () => "application/json" }, json: async () => ({ v: 1, last: [card(9)] }) };
    });
    const utils = live(env, board, <Question />);
    await flush();
    return { ...utils, close };
  };
  afterEach(() => void Reflect.deleteProperty(navigator, "serviceWorker"));

  test("a tapped alert's Ship question: both proofs from its own page, and the alert goes only once the answer is taken", async () => {
    const d = (await storedDevice()) as StoredDevice & { raw: Uint8Array };
    const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    const cred = like<Credential>({ rawId: buf("cred-1"), response: { authenticatorData: buf("auth"), clientDataJSON: buf("{}"), signature: buf("sig") } });
    const store = { load: async () => d, save: async () => {}, clear: async () => {} };
    for (const [got, answers, sent, line, closed] of [
      [null, 202, 0, /^Ship it · Not sent\. If Face ID or Windows Hello didn't ask, answer in Discord/, 0],
      [cred, 400, 1, /^Ship it · It didn't send\. Reload the page, then try again, or answer in Discord\.$/, 0],
      [cred, 202, 1, /^Ship it · Sent, waiting for home since /, 1],
    ] as const) {
      fetchMock.mockReset();
      const { close, unmount } = await tapped({ credentials: like<CredentialsContainer>({ get: async () => got }), store }, boardOf({ waiting: SHIP, devices: [{ id: d.id, label: "Chrome on Windows" }] }), answers);
      expect(screen.queryByTestId(`wait-${card(1)}`)).toBeNull();
      fireEvent.click(screen.getByTestId(`wait-${card(9)}-choice-0`));
      await flush();
      expect([text(`wait-${card(9)}-status`), posts().length, close.mock.calls.length]).toEqual([expect.stringMatching(line), sent, closed]);
      if (sent) {
        const env = JSON.parse(posts()[0][1].body as string);
        expect([env.kind, env.answer.card, await verifyDeviceSig(d.raw, strongBytes(env.answer, env.assertion), env.sig)]).toEqual(["strong", card(9), true]);
      }
      unmount();
    }
  });

  test("a tapped alert's Ship question on a device that isn't set up: no Ship button, set-up offered, and its card in Discord", async () => {
    await tapped({ store: { load: async () => null, save: async () => {}, clear: async () => {} } }, boardOf({ waiting: SHIP }));
    expect(screen.queryAllByTestId(/choice/).length).toBe(0);
    expect(screen.getByTestId("answer-setup-go")).toBeTruthy();
    expect(text(`wait-${card(9)}`)).toContain("Open in Discord");
  });

  test("a full queue (507) and too many (429) say so", async () => {
    const d = await storedDevice();
    live({ store: { load: async () => d, save: async () => {}, clear: async () => {} } }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
    await flush();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 507, type: "basic", redirected: false });
    fireEvent.click(screen.getByTestId(`wait-${card(1)}-choice-0`));
    await flush();
    expect(text(`wait-${card(1)}-status`)).toBe("Yes · The answer queue is full, so it didn't send. Try again in a while.");
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, type: "basic", redirected: false });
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

  test("set-up while another device waits for his OK (409) says so, and keeps nothing", async () => {
    const pk = (await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair;
    const spki = await crypto.subtle.exportKey("spki", pk.publicKey);
    const create = jest.fn(async () => like<Credential>({ rawId: new Uint8Array([7]).buffer, response: { getPublicKey: () => spki } }));
    const save = jest.fn(async () => {});
    live({ credentials: like<CredentialsContainer>({ create, get: jest.fn() }), store: { load: async () => null, save, clear: async () => {} } }, boardOf());
    await flush();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 409, type: "basic", redirected: false });
    fireEvent.click(screen.getByTestId("answer-setup-go"));
    await flush();
    expect(text("answer-setup-error")).toBe("A device is already waiting for your OK in Discord.");
    expect(save).not.toHaveBeenCalled();
    expect(screen.queryByTestId("answer-code")).toBeNull();
  });

  test("a stored key that is gone (Safari evicted it) offers set-up again", async () => {
    live({ ls: memoryStorage({ "cain-answers-device": "0123456789abcdef" }), store: { load: async () => null, save: async () => {}, clear: async () => {} } }, boardOf());
    await flush();
    expect(text("answer-setup-line")).toBe("This device's answer key is gone. Set it up again to answer here.");
  });
});

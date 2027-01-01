import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { boxBytes, messageBytes, makeBoxPair, newContentKey, openMessage, rawOf, sealEntry, type Entry, type Message, type Talk } from "../../shared/talk";
import { deviceIdOf, verifyDeviceSig } from "../../shared/answer";
import { canonical } from "../../shared/canonical";
import { shownOf, signTap } from "../../shared/tap";
import type { postEnvelope } from "../src/answers";
import { AnsweringProvider, type WebEnv } from "../src/answering";
import { BOX_NOTE_KEY, SENDING_MS, SENT_KEY, type Sent } from "../src/conversation";
import type { BoardState } from "../src/data";
import { BOARD_KEY } from "../src/data";
import type { StoredDevice } from "../src/device";
import { makeFixture } from "../src/dev/fixture";
import { shut, unlock } from "../src/lock";
import { NOT_SAVED, OUT_PREFIX, putOut, readOut } from "../src/outbox";
import { toBoard, type Board } from "../src/snapshot";
import { boxRetryMs, postTimed, TALK_POST_MS, TALK_TIMING } from "../src/talking";

// Talking to Cain on the site, as he sees it in the Talk sheet: the conversation opened with this device's box
// key, then the box; Send seals and posts from a device he added whose box key home confirmed, and each line
// says where it stands (Sending, whether home or Cain has it, a refusal's why, Home hasn't picked this up yet, Not confirmed yet,
// Send again); on a device not added yet Send offers set-up with Open Discord instead; while the device loads,
// has no box key, or home hasn't confirmed its box key, Send waits, the sheet says why, and Open Discord instead
// is its own tap; only with no talk in the snapshot (a Pi not updated yet) does Send copy and open Discord.
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), useLocalSearchParams: () => ({}), usePathname: () => "/", Redirect: () => null }));
let mockState: BoardState;
// The board and the app's one clock (a row reads only the clock: useNow).
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState, useNow: () => mockState.now }));
const mockCopy = jest.fn(async () => ({ copied: true, told: "Copied. Paste it to Cain." }));
jest.mock("../src/talk", () => ({ ...jest.requireActual("../src/talk"), send: (...a: unknown[]) => mockCopy(...(a as [])) }));

import { unavailableLine } from "../src/components/Sheets";
import { TalkBar } from "../src/components/TalkBar";
import { SheetProvider, useSheet } from "../src/sheet";
import { ToastProvider } from "../src/toast";
import { countCrypto, settle } from "./fixtures/settle";

const like = <T,>(v: unknown): T => v as T;
const OTHER = "fedcba9876543210";
const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const metrics = { frame: { x: 0, y: 0, width: 375, height: 812 }, insets: { top: 47, left: 0, right: 0, bottom: 34 } };
const text = (id: string) => screen.getByTestId(id).textContent;

type Dev = StoredDevice & { raw: Uint8Array; box: CryptoKeyPair };
async function storedDevice(box = true): Promise<Dev> {
  const pair = (await crypto.subtle.generateKey(P256, false, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const d = { pair, raw, id: await deviceIdOf(raw), credential: "Y3JlZC0x", code: "123 456", made: new Date().toISOString() };
  return (box ? { ...d, box: await makeBoxPair() } : d) as Dev;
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

// The Pi's side: its inbox key, and entries sealed for the device box keys it knows.
let inbox: CryptoKeyPair;
let inboxRaw: string;
beforeAll(async () => {
  inbox = await makeBoxPair();
  inboxRaw = await rawOf(inbox.publicKey);
});
let n = 0;
const entry = (from: Entry["from"], text: string, nonce: string | null = null): Entry => ({
  id: String(300000000000000000n + BigInt(++n)),
  from,
  at: new Date(Date.parse("2026-12-09T10:00:00Z") + n * 60_000).toISOString(),
  about: null,
  text,
  nonce,
  key: newContentKey(),
});
async function talkOf(entries: Entry[], boxes: Record<string, CryptoKeyPair>): Promise<Talk> {
  const raw: Record<string, string> = {};
  for (const [id, b] of Object.entries(boxes)) raw[id] = await rawOf(b.publicKey);
  return { inbox: inboxRaw, thread: await Promise.all(entries.map((e) => sealEntry(inbox.privateKey, e, raw))) };
}

const boardOf = (over: Partial<Board> = {}): Board => ({ ...toBoard(makeFixture(new Date())), answers: [], devices: [], ...over });

// Opens the message about an item, as an item's sheet does.
function Opener() {
  const { openTalk } = useSheet();
  return <button data-testid="open-about" onClick={() => openTalk({ ...makeFixture(new Date()).items[0], title: "Bike tune-up" })} />;
}

function live(env: Partial<WebEnv> & { store: WebEnv["store"] }, board: Board, about = false) {
  mockState = { board, condition: "ready", reason: null, refreshing: false, now: new Date(), refresh: jest.fn(async () => {}) };
  const client = (last = new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  client.setQueryData(BOARD_KEY, board);
  const full: WebEnv = {
    credentials: like<CredentialsContainer>({ create: jest.fn(), get: jest.fn() }),
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    touchPoints: 0,
    standalone: false,
    ls: memoryStorage(),
    ...env,
  };
  const utils = render(
    <QueryClientProvider client={client}>
      <AnsweringProvider env={full}>
        <SafeAreaProvider initialMetrics={metrics}>
          <ToastProvider>
            <SheetProvider>
              <TalkBar />
              {about ? <Opener /> : null}
            </SheetProvider>
          </ToastProvider>
        </SafeAreaProvider>
      </AnsweringProvider>
    </QueryClientProvider>,
  );
  const swap = async (b: Board) => {
    await act(async () => {
      mockState = { ...mockState, board: b };
      client.setQueryData(BOARD_KEY, b);
    });
    await flush();
  };
  return { ...utils, env: full, client, swap };
}
// His words are sealed and signed before they are posted: a test looks only once that is done, so its post is its own.
let last: QueryClient;
const flush = () => settle(last);
beforeAll(countCrypto);
const store = (d: StoredDevice | null, addBox: (d: StoredDevice) => Promise<StoredDevice | null> = async () => null): WebEnv["store"] => ({
  load: async () => d,
  save: async () => {},
  clear: async () => {},
  addBox,
});
const added = (d: Dev) => [{ id: d.id, label: "Chrome on Windows" }];
// A thread whose newest entry is sealed for this device's box key: home has confirmed it.
const confirmedTalk = (d: Dev, entries: Entry[] = [entry("cain", "Morning.")]) => talkOf(entries, { [d.id]: d.box });
// A conversation another device started: this one's box key opens none of it until home has sealed it for this one.
const othersTalk = async () => talkOf([entry("cain", "For the other device")], { [OTHER]: await makeBoxPair() });
const disabled = (id: string) => screen.getByTestId(id).getAttribute("aria-disabled") === "true";
const outbox = (ls: Storage) => {
  const out: Record<string, Sent> = {};
  for (let i = 0; i < ls.length; i++) {
    const k = ls.key(i)!;
    if (k.startsWith(OUT_PREFIX)) out[k.slice(OUT_PREFIX.length)] = JSON.parse(ls.getItem(k)!);
  }
  return out;
};
// A fetch answer held until the test lets it go.
function held() {
  let let_go!: (v: unknown) => void;
  const p = new Promise((r) => (let_go = r));
  return { p, go: (v: unknown = { ok: true, status: 202, type: "basic", redirected: false }) => let_go(v) };
}
const opened = async () => (await act(() => unlock(async () => true)), await flush());
afterEach(() => {
  act(shut);
  TALK_TIMING.postMs = 30_000;
  TALK_TIMING.retryMs = boxRetryMs;
});
const open = async () => {
  fireEvent.click(screen.getByTestId("talk-bar"));
  await flush();
};
const type = (v: string) => fireEvent.change(screen.getByTestId("talk-input"), { target: { value: v } });

// Far above any wait in here, as in calendar.test.tsx.
jest.setTimeout(60_000);
const fetchMock = jest.fn();
const posts = () => (fetchMock.mock.calls as [string, RequestInit][]).filter(([u]) => u !== "/snapshot");
const bodies = () => posts().map(([, init]) => JSON.parse(init.body as string));
beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 202, type: "basic", redirected: false });
  // The calendar and the mail he owes each ask for their own parcel beside the talk (sealed-live.ts): none yet, and never one of these posts.
  (globalThis as { fetch?: unknown }).fetch = async (u: string, init?: RequestInit) => (u === "/calendar" || u === "/mail" || u === "/life" || u === "/readings" ? { ok: false, status: 404, type: "basic", redirected: false } : fetchMock(u, init));
});

describe("on a device he added, with the conversation in the snapshot", () => {
  test("the thread opens with this device's box key, his lines and Cain's named, one it can't open said plainly; then the box", async () => {
    const d = await storedDevice();
    const other = await makeBoxPair();
    const early = entry("you", "From the laptop");
    const talk = await talkOf([early, entry("you", "Is the dock booked?"), entry("cain", "Booked for Friday.")], { [d.id]: d.box });
    // The first entry is sealed only for another device: this one can't open it.
    talk.thread[0] = (await talkOf([early], { [OTHER]: other })).thread[0];
    live({ store: store(d) }, boardOf({ devices: added(d), talk }));
    await flush();
    await open();
    const thread = screen.getByTestId("talk-thread");
    expect(thread.getAttribute("role")).toBe("list");
    const items = thread.querySelectorAll('[role="listitem"]');
    expect(items.length).toBe(3);
    expect(items[0].textContent).toBe("Sent before this device could read the conversation");
    expect(items[1].textContent).toMatch(/^You · .*Is the dock booked\?Home has it\. Waiting for Cain\.$/);
    expect(items[2].textContent).toMatch(/^Cain · .*Booked for Friday\.$/);
    expect(items[2].querySelector("[aria-label]")!.getAttribute("aria-label")).toMatch(/^Cain, .*: Booked for Friday\.$/);
    // The thread comes before the box.
    expect(thread.compareDocumentPosition(screen.getByTestId("talk-input")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text("talk-note")).toBe("Your message goes to Cain at home, sealed so only your devices and home can read it. A copy also shows in your Discord messages with Cain.");
    expect(text("talk-note")).not.toContain("—");
    expect(screen.queryByTestId("talk-unavailable")).toBeNull();
  });

  test("a thing Cain's entry offers shows exactly the calendar's lines with a button for each answer; a tap signs those lines with the answer and goes sealed inside a message", async () => {
    const d = await storedDevice();
    const offer = { kind: "change", id: "n0nce-1", strings: ["Change your calendar? Add Dentist, today, 3:00 to 4:00 (Gmail)", 'Exactly: add "Dentist" on Gmail; starts 2026-11-11 15:00', "Answers: Do it / Not now"], answers: { do: "Do it", not: "Not now" } };
    const asks = { ...entry("cain", offer.strings[0]), offer };
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await confirmedTalk(d, [asks]) }));
    await flush();
    await open();
    await opened();
    const id = `talk-line-${asks.id}-offer`;
    expect(offer.strings.map((_, i) => text(`${id}-line-${i}`))).toEqual(offer.strings);
    expect([text(`${id}-do`), text(`${id}-not`)]).toEqual(["Do it", "Not now"]);
    fireEvent.click(screen.getByTestId(`${id}-not`));
    await flush();
    const env = bodies()[0];
    expect(env.kind).toBe("message");
    expect(JSON.stringify(env)).not.toContain("n0nce-1");                  // nothing of the tap travels in the open
    const said = (await openMessage(inbox.privateKey, env.message))!;
    expect([said.about, said.text]).toEqual([null, "Not now"]);
    const { t, sig } = said.tap!;
    expect([t.kind, t.id, t.answer, t.device, t.shown]).toEqual(["change", "n0nce-1", "not", d.id, await shownOf(offer.strings)]);
    expect(await verifyDeviceSig(d.raw, new TextEncoder().encode(canonical(t)), sig)).toBe(true);
    expect(text(`${id}-state`)).toBe("On its way.");
    expect(disabled(`${id}-do`)).toBe(true);                              // no second tap while this one is out
  });

  test("one tap on a card: a double click, or Do it and then Not now, sends one; a reload still knows; the buttons come back only when home has said what came of it", async () => {
    const d = await storedDevice();
    const offer = { kind: "change", id: "n0nce-1", strings: ["Change your calendar? Add Dentist", "Answers: Do it / Not now"], answers: { do: "Do it", not: "Not now" } };
    const asks = { ...entry("cain", offer.strings[0]), offer };
    const ls = memoryStorage();
    const first = live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d, [asks]) }));
    await flush();
    await open();
    await opened();
    const id = `talk-line-${asks.id}-offer`;
    const hit = (word: string) => screen.getByTestId(`${id}-${word}`).click();   // the raw click: nothing renders between two
    await act(async () => { hit("do"); hit("do"); hit("not"); });
    await flush();
    fireEvent.click(screen.getByTestId(`${id}-not`));
    await flush();
    const taps = bodies().filter((b) => b.kind === "message");
    expect(taps.length).toBe(1);
    expect((await openMessage(inbox.privateKey, taps[0].message))!.tap!.t.answer).toBe("do");
    expect([disabled(`${id}-do`), disabled(`${id}-not`), text(`${id}-state`)]).toEqual([true, true, "On its way."]);
    // The page loaded again: the tap is kept with its message, so the buttons are still off.
    first.unmount();
    const again = live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d, [asks]) }));
    await flush();
    await open();
    await opened();
    expect([disabled(`${id}-do`), disabled(`${id}-not`)]).toEqual([true, true]);
    // Home has his tap but hasn't said what came of it: still off. Once it has (and the card is still open): on again.
    const mine = entry("you", "Do it", taps[0].message.nonce);
    await again.swap(boardOf({ devices: added(d), talk: await confirmedTalk(d, [asks, { ...mine, got: false }]) }));
    expect(disabled(`${id}-do`)).toBe(true);
    await again.swap(boardOf({ devices: added(d), talk: await confirmedTalk(d, [asks, { ...mine, got: true }]) }));
    expect([disabled(`${id}-do`), disabled(`${id}-not`), screen.queryByTestId(`${id}-state`)]).toEqual([false, false, null]);
    expect(bodies().filter((b) => b.kind === "message").length).toBe(1);
  });

  test("a tap whose fate isn't known never shuts the card for good: Not confirmed with Send again of the same signed tap while it can still count, and the buttons back once it can't, or once it failed or was refused", async () => {
    const offer = { kind: "change", id: "n0nce-1", strings: ["Change your calendar? Add Dentist", "Answers: Do it / Not now"], answers: { do: "Do it", not: "Not now" } };
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const cases: [string, number, Partial<Sent>, boolean, "back" | "unsure" | "sent"][] = [
      ["answer lost, a minute ago", 1, { state: "sent", unconfirmed: true }, false, "unsure"],
      ["still sending after its time", 2, { state: "sending" }, false, "unsure"],
      ["answer lost, past the time a tap can count", 6, { state: "sent", unconfirmed: true }, false, "back"],
      ["posted, never arrived, a day on", 26 * 60, { state: "sent" }, false, "back"],
      ["the post failed", 1, { state: "failed", failure: "offline" }, false, "back"],
      ["home refused it", 1, { state: "sent" }, true, "back"],
      ["posted a moment ago", 0, { state: "sent" }, false, "sent"],
    ];
    for (const [name, min, over, refused, want] of cases) {
      cleanup();
      fetchMock.mockClear();
      const d = await storedDevice();
      const nonce = "5".repeat(32);
      const tap = await signTap(d.pair.privateKey, d.id, { kind: offer.kind, id: offer.id, answer: "do" }, offer.strings, ago(min));
      const ls = memoryStorage({ [OUT_PREFIX + nonce]: JSON.stringify({ nonce, about: null, text: "Do it", sent: ago(min).toISOString(), state: "sent", tap, ...over }) });
      const asks = { ...entry("cain", offer.strings[0]), offer };
      live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d, [asks]), answers: refused ? [{ nonce, state: "refused", why: "Not applied" }] : [] }));
      await flush();
      await open();
      await opened();
      const id = `talk-line-${asks.id}-offer`;
      const state = screen.queryByTestId(`${id}-state`)?.textContent ?? null;
      expect([name, disabled(`${id}-do`), disabled(`${id}-not`), state, !!screen.queryByTestId(`${id}-again`)])
        .toEqual([name, want !== "back", want !== "back", want === "unsure" ? "Not confirmed yet." : want === "sent" ? "On its way." : null, want === "unsure"]);
      if (want === "sent") continue;
      // The way out: Send again sends the very tap he signed, under the same message id; a button signs a new one.
      fireEvent.click(screen.getByTestId(want === "unsure" ? `${id}-again` : `${id}-not`));
      await flush();
      const sent = bodies().filter((b) => b.kind === "message");
      expect([name, sent.length]).toEqual([name, 1]);
      const now = (await openMessage(inbox.privateKey, sent[0].message))!.tap!;
      if (want === "unsure") expect([name, sent[0].message.nonce, now]).toEqual([name, nonce, tap]);
      else expect([name, now.t.nonce !== tap.t.nonce, now.t.answer]).toEqual([name, true, "not"]);
    }
  });

  test("Send seals his words for home, signs them with this device's key, posts to /answers, and shows Sending; then that home has it, then that Cain does, as home says, on any device", async () => {
    const d = await storedDevice();
    const talk = await confirmedTalk(d);
    const ls = memoryStorage();
    const { swap } = live({ store: store(d), ls }, boardOf({ devices: added(d), talk }));
    await flush();
    await open();
    type("  Book the dentist  ");
    fireEvent.click(screen.getByTestId("talk-send"));
    expect((screen.getByTestId("talk-input") as HTMLTextAreaElement).value).toBe("");
    await flush();
    expect(posts().map(([u]) => u)).toEqual(["/answers"]);
    const env = bodies()[0];
    expect(env.kind).toBe("message");
    const m: Message = env.message;
    expect(m.device).toBe(d.id);
    expect(await verifyDeviceSig(d.raw, messageBytes(m), env.sig)).toBe(true);
    expect(JSON.stringify(env)).not.toContain("dentist");
    expect(await openMessage(inbox.privateKey, m)).toEqual({ about: null, text: "Book the dentist" });
    expect(text(`talk-sent-${m.nonce}-status`)).toBe("Sent. On its way to Cain.");
    expect(text(`talk-sent-${m.nonce}-text`)).toBe("Book the dentist");
    expect(outbox(ls)[m.nonce]).toMatchObject({ nonce: m.nonce, text: "Book the dentist", state: "sent" });
    // Home took it: his entry, carrying this message's nonce, is in the thread.
    const mine = entry("you", "Book the dentist", m.nonce);
    const first = entry("cain", "Morning.");
    await swap(boardOf({ devices: added(d), talk: await confirmedTalk(d, [first, mine]) }));
    expect(screen.queryByTestId(`talk-sent-${m.nonce}`)).toBeNull();
    expect(text(`talk-line-${mine.id}-status`)).toBe("Home has it. Waiting for Cain.");
    expect(screen.queryByTestId(`talk-line-${mine.id}-again`)).toBeNull();
    expect(outbox(ls)[m.nonce].state).toBe("delivered");
    // Review round 1: Cain's session took it, and 10 minutes on no answer is threaded to it: home says so, plainly.
    await swap(boardOf({ devices: added(d), talk: await confirmedTalk(d, [first, { ...mine, got: true, late: true }]) }));
    expect(text(`talk-line-${mine.id}-status`)).toBe("No answer here yet. Cain has been reminded; it may be in Discord.");
    // Cain's session took it, and he answers: home seals both anew.
    const reply = entry("cain", "Booked for Tuesday at 9.");
    await swap(boardOf({ devices: added(d), talk: await confirmedTalk(d, [first, { ...mine, got: true }, reply]) }));
    expect(text(`talk-line-${reply.id}-text`)).toBe("Booked for Tuesday at 9.");
    expect(text(`talk-line-${mine.id}-status`)).toBe("Cain has it");
    expect(screen.queryByTestId(`talk-line-${reply.id}-status`)).toBeNull();
  });

  test("a message about an item carries the item's title, sealed with it", async () => {
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }), true);
    await flush();
    fireEvent.click(screen.getByTestId("open-about"));
    await opened();
    expect(text("talk-pin")).toBe("About: Bike tune-up");
    type("Book me a slot");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(await openMessage(inbox.privateKey, bodies()[0].message)).toEqual({ about: "Bike tune-up", text: "Book me a slot" });
  });

  test("a refusal on the signed answers list shows home's plain why; Send again then goes as a new message", async () => {
    const d = await storedDevice();
    const nonce = "9".repeat(32);
    const ls = memoryStorage({ [OUT_PREFIX + nonce]: JSON.stringify({ nonce, about: null, text: "Ship it", sent: new Date().toISOString(), state: "sent" } satisfies Sent) });
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d), answers: [{ nonce, state: "refused", why: "Couldn't be read at home" }] }));
    await flush();
    await open();
    expect(text(`talk-sent-${nonce}-status`)).toBe("Couldn't be read at home");
    fireEvent.click(screen.getByTestId(`talk-sent-${nonce}-again`));
    await flush();
    const fresh = bodies()[0].message.nonce;
    expect(fresh).not.toBe(nonce);
    expect(screen.queryByTestId(`talk-sent-${nonce}`)).toBeNull();
    expect(Object.keys(outbox(ls))).toEqual([fresh]);
  });

  test("no word for three minutes: Home hasn't picked this up yet; past ten: not confirmed yet (never Not delivered), and Send again goes under the same message id", async () => {
    const d = await storedDevice();
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const slow = "7".repeat(32), lost = "8".repeat(32);
    const ls = memoryStorage({
      [OUT_PREFIX + slow]: JSON.stringify({ nonce: slow, about: null, text: "Slow one", sent: at(4), state: "sent" } satisfies Sent),
      [OUT_PREFIX + lost]: JSON.stringify({ nonce: lost, about: "Bike tune-up", text: "Lost one", sent: at(11), state: "sent" } satisfies Sent),
    });
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    expect(text(`talk-sent-${slow}-status`)).toBe("Sent. No word back yet.");
    expect(screen.queryByTestId(`talk-sent-${slow}-again`)).toBeNull();
    expect(text(`talk-sent-${lost}-status`)).toBe("Not confirmed yet");
    // What it is about waits on him, so neither that nor its words are here until the lock opens.
    expect(text(`talk-sent-${lost}`)).toContain("About something that is locked.");
    expect(document.documentElement.outerHTML).not.toMatch(/Bike tune-up|Lost one/);
    expect(screen.queryByTestId(`talk-sent-${lost}-again`)).toBeNull();
    await opened();
    expect(text(`talk-sent-${lost}`)).toContain("About Bike tune-up");
    expect(getComputedStyle(screen.getByTestId(`talk-sent-${lost}-again`)).minHeight).toBe("44px");
    fireEvent.click(screen.getByTestId(`talk-sent-${lost}-again`));
    await flush();
    const env = bodies()[0];
    expect(env.kind).toBe("message");
    expect(env.message.nonce).toBe(lost);
    expect(await openMessage(inbox.privateKey, env.message)).toEqual({ about: "Bike tune-up", text: "Lost one" });
    expect(text(`talk-sent-${lost}-status`)).toBe("Sent. On its way to Cain.");
    expect(outbox(ls)[lost]).toMatchObject({ nonce: lost, text: "Lost one", state: "sent" });
  });

  test("while the lock is shut a card he can answer shows nothing of the event, and neither does his tap on it; a tap that raced the shutting sends nothing", async () => {
    const d = await storedDevice();
    const offer = { kind: "change", id: "n0nce-1", strings: ["Change your calendar? Add Dentist", "Answers: Do it / Not now"], answers: { do: "Do it", not: "Not now" } };
    const asks = { ...entry("cain", offer.strings[0]), offer };
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await confirmedTalk(d, [asks]) }));
    await flush();
    await open();
    const id = `talk-line-${asks.id}-offer`;
    const dark = () => [document.documentElement.outerHTML.includes("Dentist"), !!screen.queryByTestId(id), !!screen.queryByTestId("locked-sums")];
    expect(dark()).toEqual([false, false, true]);
    await opened();
    expect(dark()).toEqual([true, true, false]);
    await act(async () => { const it = screen.getByTestId(`${id}-do`); shut(); it.click(); });
    await flush();
    expect([dark(), bodies().filter((b) => b.kind === "message").length]).toEqual([[false, false, true], 0]);
    await opened();
    fireEvent.click(screen.getByTestId(`${id}-do`));
    await flush();
    expect(bodies().filter((b) => b.kind === "message").length).toBe(1);
    await act(async () => shut());
    expect([dark(), document.documentElement.outerHTML.includes("Do it")]).toEqual([[false, false, true], false]);
  });

  test("while the lock is shut a line is told only when it is about nothing, or about an item that is open", async () => {
    const d = await storedDevice();
    const [base] = makeFixture(new Date()).items;
    const items = [{ ...base, id: "a", move: "cain", title: "New fence" }, { ...base, id: "b", move: "cain", area: "health", title: "Check-up" }, { ...base, id: "c", move: "you", title: "Roof quote" }, { ...base, id: "d", move: "you", title: "Same name" }, { ...base, id: "e", move: "cain", title: "Same name" }];
    const about = [null, "New fence", "Check-up", "Roof quote", "Same name", "Long gone"];
    const ls = memoryStorage(Object.fromEntries(about.map((a, i) => [OUT_PREFIX + `${i}`.repeat(32), JSON.stringify({ nonce: `${i}`.repeat(32), about: a, text: `Words ${i}`, sent: new Date().toISOString(), state: "sent" } satisfies Sent)])));
    live({ store: store(d), ls }, { ...boardOf({ devices: added(d), talk: await confirmedTalk(d) }), items: toBoard({ ...makeFixture(new Date()), items }).items });
    await flush();
    await open();
    const told = () => about.map((a, i) => document.documentElement.outerHTML.includes(`Words ${i}`) && (!a || text(`talk-sent-${`${i}`.repeat(32)}`).includes(a)));
    expect(told()).toEqual([true, true, false, false, false, false]);
    expect(document.documentElement.outerHTML).not.toMatch(/Check-up|Roof quote|Same name|Long gone/);
    expect(text("locked-sums")).toMatch(/The rest is locked/);
    await opened();
    expect(told()).toEqual(about.map(() => true));
    expect(screen.queryByTestId("locked-sums")).toBeNull();
    await act(async () => shut());
    expect(told()).toEqual([true, true, false, false, false, false]);
  });

  test("a failed post says why, and Send again is there, under the same message id", async () => {
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, type: "basic", redirected: false, json: async () => ({ error: "no" }) });
    type("Hello");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    const nonce = bodies()[0].message.nonce;
    expect(text(`talk-sent-${nonce}-status`)).toBe("Too many at once. Wait a minute, then send again.");
    fireEvent.click(screen.getByTestId(`talk-sent-${nonce}-again`));
    await flush();
    expect(bodies()[1].message.nonce).toBe(nonce);
  });

  test("more than one message holds: said plainly, and Send waits", async () => {
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    type("x".repeat(1801));
    expect(text("talk-long")).toBe("That's more than one message holds (1,800 characters). Shorten it, or send the rest next.");
    expect(disabled("talk-send")).toBe(true);
  });

  test("no box note when the newest entry opens with this device's box key", async () => {
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await confirmedTalk(d, [entry("cain", "Hi")]) }));
    await flush();
    expect(posts().length).toBe(0);
  });

  test("a device set up before the conversation gets its box key on load (withBox), with no new enrollment; its first word home is the box note", async () => {
    const d = await storedDevice(false);
    const box = await makeBoxPair();
    const addBox = jest.fn(async (x: StoredDevice) => ({ ...x, box }));
    live({ store: store(d, addBox) }, boardOf({ devices: added(d), talk: await talkOf([entry("cain", "Hi")], {}) }));
    // Making the box key and sealing take real WebCrypto time: wait for the note itself.
    await waitFor(() => expect(posts().length).toBe(1), { timeout: 10_000 });
    expect(addBox).toHaveBeenCalledTimes(1);
    expect(addBox.mock.calls[0][0].id).toBe(d.id);
    expect(posts().map(([u]) => u)).toEqual(["/answers"]);
    expect(bodies()[0].kind).toBe("box");
    expect(bodies()[0].box.key).toBe(await rawOf(box.publicKey));
  });
});

describe("review round 1, point 1: no silent fallback to Discord", () => {
  test("while the device is still loading, Send waits with his words kept, says why, and Open Discord instead is its own tap", async () => {
    const never: WebEnv["store"] = { load: () => new Promise(() => {}), save: async () => {}, clear: async () => {} };
    live({ store: never }, boardOf({ talk: await talkOf([entry("cain", "Hi")], {}) }));
    await flush();
    await open();
    type("Hello");
    expect(disabled("talk-send")).toBe(true);
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(mockCopy).not.toHaveBeenCalled();
    expect((screen.getByTestId("talk-input") as HTMLTextAreaElement).value).toBe("Hello");
    expect(text("talk-unavailable-line")).toBe("Getting this device ready to send from here. Your words stay in the box.");
    await act(async () => {
      fireEvent.click(screen.getByTestId("talk-discord"));
    });
    expect(mockCopy).toHaveBeenCalledWith(null, "Hello");
    expect(posts().length).toBe(0);
  });

  test("a device whose box key couldn't be made or kept: Send waits, the sheet says so, Open Discord instead is its own tap", async () => {
    const d = await storedDevice(false);
    const addBox = jest.fn(async () => null);
    live({ store: store(d, addBox) }, boardOf({ devices: added(d), talk: await talkOf([entry("cain", "Hi")], {}) }));
    await flush();
    await open();
    expect(addBox).toHaveBeenCalledTimes(1);
    type("Hello");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(mockCopy).not.toHaveBeenCalled();
    expect(posts().length).toBe(0);
    expect((screen.getByTestId("talk-input") as HTMLTextAreaElement).value).toBe("Hello");
    expect(text("talk-unavailable-line")).toBe(
      "This device couldn't make or keep its message key, so it can't send sealed messages from here. Your words stay in the box.",
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId("talk-discord"));
    });
    expect(mockCopy).toHaveBeenCalledWith(null, "Hello");
  });

  test("a box key that fails to be added (withBox throws) reads as no box key, never as copy", async () => {
    const d = await storedDevice(false);
    live({ store: store(d, async () => Promise.reject(new Error("quota"))) }, boardOf({ devices: added(d), talk: await talkOf([], {}) }));
    await flush();
    await open();
    expect(text("talk-unavailable-line")).toContain("couldn't make or keep its message key");
    expect(text("talk-note")).not.toBe("Send copies your message and opens Cain's Discord, ready to paste.");
  });
});

describe("review round 1, point 2: unconfirmed is not failed", () => {
  test("a post whose answer was lost shows Not confirmed yet with Send again, which reuses the message id", async () => {
    const d = await storedDevice();
    const ls = memoryStorage();
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    fetchMock.mockRejectedValueOnce(new TypeError("network connection was lost"));
    type("Hello");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    const nonce = bodies()[0].message.nonce;
    expect(text(`talk-sent-${nonce}-status`)).toBe("Not confirmed yet");
    expect(outbox(ls)[nonce]).toMatchObject({ state: "sent", unconfirmed: true });
    fireEvent.click(screen.getByTestId(`talk-sent-${nonce}-again`));
    await flush();
    expect(bodies()[1].message.nonce).toBe(nonce);
    expect(text(`talk-sent-${nonce}-status`)).toBe("Sent. On its way to Cain.");
  });

  test("a post with no answer in time shows Not confirmed yet, not Not delivered", async () => {
    TALK_TIMING.postMs = 20;
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    fetchMock.mockImplementationOnce(() => new Promise(() => {}));
    type("Hello");
    fireEvent.click(screen.getByTestId("talk-send"));
    await waitFor(() => expect(posts().length).toBe(1));
    const nonce = bodies()[0].message.nonce;
    await waitFor(() => expect(text(`talk-sent-${nonce}-status`)).toBe("Not confirmed yet"));
    expect(screen.getByTestId(`talk-sent-${nonce}-again`)).toBeTruthy();
  });

  test("postTimed: no answer in time, or a network failure, is unconfirmed; an HTTP refusal is definite", async () => {
    const e = { kind: "box" } as never;
    expect(await postTimed(() => new Promise(() => {}), e, 5)).toEqual({ ok: false, failure: "unconfirmed" });
    expect(await postTimed(async () => ({ ok: false, failure: "offline" }), e, 1000)).toEqual({ ok: false, failure: "offline" });
    expect(await postTimed(async () => Promise.reject(new Error("x")), e, 1000)).toEqual({ ok: false, failure: "unconfirmed" });
    expect(await postTimed(async () => ({ ok: false, failure: "busy" }), e, 1000)).toEqual({ ok: false, failure: "busy" });
    expect(await postTimed(async () => ({ ok: true }), e, 1000)).toEqual({ ok: true });
    // The phone's word that it has no connection changes none of it once it was handed over.
    const line = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      expect(await postTimed(async () => ({ ok: true }), e, 1000)).toEqual({ ok: true });
      expect(await postTimed(async () => Promise.reject(new Error("x")), e, 1000)).toEqual({ ok: false, failure: "unconfirmed" });
      expect(await postTimed(async () => ({ ok: false, failure: "signin" }), e, 1000)).toEqual({ ok: false, failure: "signin" });
      expect(await postTimed(() => new Promise(() => {}), e, 5)).toEqual({ ok: false, failure: "unconfirmed" });
    } finally {
      line.mockRestore();
    }
  });

  test("its time starts at the post itself, not at the small read before it", async () => {
    let go = () => {};
    const slow = like<typeof postEnvelope>(async (_: string, __: unknown, ___: unknown, handed = () => {}) => {
      await new Promise((r) => setTimeout(r, 150));
      handed();
      return new Promise((r) => (go = () => r({ ok: true })));
    });
    const said = postTimed(slow, { kind: "box" } as never, 200);
    await new Promise((r) => setTimeout(r, 260)); // past the time from the start, not from the post
    go();
    expect(await said).toEqual({ ok: true });
  });

  test("with no signal it says it didn't send; once handed over it never does, though the phone still says there is none", async () => {
    const line = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      const d = await storedDevice();
      live({ store: store(d) }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
      await flush();
      await open();
      const sent = () => posts().filter(([u]) => u === "/answers").map(([, i]) => JSON.parse(i.body as string).message.nonce);
      // The read that asks the site first fails: nothing went.
      fetchMock.mockRejectedValueOnce(new TypeError("offline"));
      type("Hello");
      fireEvent.click(screen.getByTestId("talk-send"));
      await flush();
      const status = screen.getByText("You're offline, so it didn't send.");
      const nonce = status.getAttribute("data-testid")!.replace(/^talk-sent-|-status$/g, "");
      expect(sent()).toEqual([]);
      // It gets through, home takes the message, and only the word back is lost.
      const again = async () => (fireEvent.click(screen.getByTestId(`talk-sent-${nonce}-again`)), await flush(), [sent().length, text(`talk-sent-${nonce}-status`)]);
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200, type: "basic" }).mockRejectedValueOnce(new TypeError("offline"));
      expect(await again()).toEqual([1, "Not confirmed yet"]);
      // Taken again, and a gateway on the way answers for it. Home knows it by its id and takes it once.
      fetchMock.mockResolvedValueOnce({ ok: true, status: 200, type: "basic" }).mockResolvedValueOnce({ ok: false, status: 504, type: "basic", redirected: false });
      expect(await again()).toEqual([2, "Not confirmed yet"]);
      expect(await again()).toEqual([3, "Sent. On its way to Cain."]);
      expect(new Set(sent())).toEqual(new Set([nonce]));
    } finally {
      line.mockRestore();
    }
  });

  test("a second tap while a send is in flight sends nothing more; Send and Send again wait until it settles", async () => {
    const d = await storedDevice();
    const nonce = "6".repeat(32);
    const ls = memoryStorage({ [OUT_PREFIX + nonce]: JSON.stringify({ nonce, about: null, text: "Earlier", sent: new Date().toISOString(), state: "failed", failure: "busy" } satisfies Sent) });
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    const h = held();
    fetchMock.mockImplementationOnce(() => h.p);
    type("First");
    fireEvent.click(screen.getByTestId("talk-send"));
    await waitFor(() => expect(posts().length).toBe(1));
    type("Second");
    expect(disabled("talk-send")).toBe(true);
    fireEvent.click(screen.getByTestId("talk-send"));
    expect(disabled(`talk-sent-${nonce}-again`)).toBe(true);
    fireEvent.click(screen.getByTestId(`talk-sent-${nonce}-again`));
    await flush();
    expect(posts().length).toBe(1);
    expect((screen.getByTestId("talk-input") as HTMLTextAreaElement).value).toBe("Second");
    await act(async () => h.go());
    await flush();
    expect(disabled("talk-send")).toBe(false);
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(posts().length).toBe(2);
  });
});

describe("review round 1, point 3: the outbox, and the draft cleared only after it is kept", () => {
  test("each message is its own record keyed by its nonce, so two tabs writing at once keep both", () => {
    const ls = memoryStorage();
    const now = new Date();
    const a: Sent = { nonce: "a".repeat(32), about: null, text: "From tab A", sent: now.toISOString(), state: "sending" };
    const b: Sent = { nonce: "b".repeat(32), about: null, text: "From tab B", sent: now.toISOString(), state: "sending" };
    // Each tab read the outbox before the other wrote: under one list, the last write would drop the other's.
    const tabA = readOut(ls, now);
    const tabB = readOut(ls, now);
    expect([tabA, tabB]).toEqual([[], []]);
    expect(putOut(ls, a)).toEqual({ kept: true });
    expect(putOut(ls, b)).toEqual({ kept: true });
    expect(readOut(ls, now).map((s) => s.text).sort()).toEqual(["From tab A", "From tab B"]);
    // A record once delivered never goes back, whichever tab writes last.
    putOut(ls, { ...a, state: "delivered" });
    putOut(ls, { ...a, state: "sent" });
    expect(readOut(ls, now).find((s) => s.nonce === a.nonce)!.state).toBe("delivered");
  });

  test("another tab's message shows in this one as its record is written", async () => {
    const d = await storedDevice();
    const ls = memoryStorage();
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    const nonce = "c".repeat(32);
    putOut(ls, { nonce, about: null, text: "From the other tab", sent: new Date().toISOString(), state: "sent" });
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: OUT_PREFIX + nonce }));
    });
    expect(text(`talk-sent-${nonce}-text`)).toBe("From the other tab");
  });

  test("a message another tab is still posting says Sending, with no Send again; one whose page closed says Not confirmed yet", async () => {
    expect(SENDING_MS).toBeGreaterThan(TALK_POST_MS);
    const d = await storedDevice();
    const ls = memoryStorage();
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    const [posting, left] = ["c".repeat(32), "d".repeat(32)];
    for (const [nonce, ago] of [[posting, 0], [left, 2 * SENDING_MS]] as const) {
      putOut(ls, { nonce, about: null, text: "From the other tab", sent: new Date(Date.now() - ago).toISOString(), state: "sending" });
      await act(async () => {
        window.dispatchEvent(new StorageEvent("storage", { key: OUT_PREFIX + nonce }));
      });
    }
    expect(text(`talk-sent-${posting}-status`)).toBe("Sending");
    expect(screen.queryByTestId(`talk-sent-${posting}-again`)).toBeNull();
    expect(text(`talk-sent-${left}-status`)).toBe("Not confirmed yet");
    expect(screen.getByTestId(`talk-sent-${left}-again`)).toBeTruthy();
  });

  test("when the outbox record can't be written, nothing is posted, his words stay in the box, and the sheet says why", async () => {
    const d = await storedDevice();
    const ls = memoryStorage();
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    ls.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    type("Keep me");
    fireEvent.click(screen.getByTestId("talk-send"));
    expect((screen.getByTestId("talk-input") as HTMLTextAreaElement).value).toBe("Keep me");
    expect(text("talk-kept")).toBe(NOT_SAVED);
    await flush();
    expect(posts()).toEqual([]);
    expect(outbox(ls)).toEqual({});
  });
});

describe("review round 2", () => {
  test("point 1: a failed outbox write posts nothing; once it can be saved, the next tap sends and clears the box", async () => {
    const d = await storedDevice();
    const ls = memoryStorage();
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d) }));
    await flush();
    await open();
    const setItem = ls.setItem;
    ls.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    type("Try me");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(posts()).toEqual([]);
    expect(text("talk-kept")).toBe(NOT_SAVED);
    expect(screen.queryByTestId(/^talk-sent-/)).toBeNull();
    ls.setItem = setItem;
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(bodies().map((b) => b.kind)).toEqual(["message"]);
    expect(Object.keys(outbox(ls))).toEqual([bodies()[0].message.nonce]);
    expect((screen.getByTestId("talk-input") as HTMLTextAreaElement).value).toBe("");
    expect(screen.queryByTestId("talk-kept")).toBeNull();
  });

  test("point 2: a failed replacement write keeps the old entry and posts nothing", async () => {
    const d = await storedDevice();
    const nonce = "9".repeat(32);
    const old = JSON.stringify({ nonce, about: null, text: "Ship it", sent: new Date().toISOString(), state: "sent" } satisfies Sent);
    const ls = memoryStorage({ [OUT_PREFIX + nonce]: old });
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d), answers: [{ nonce, state: "refused", why: "Couldn't be read at home" }] }));
    await flush();
    await open();
    const setItem = ls.setItem;
    ls.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    fireEvent.click(screen.getByTestId(`talk-sent-${nonce}-again`));
    await flush();
    expect(posts()).toEqual([]);
    expect(text("talk-kept")).toBe(NOT_SAVED);
    expect(ls.getItem(OUT_PREFIX + nonce)).toBe(old);
    expect(Object.keys(outbox(ls))).toEqual([nonce]);
    expect(text(`talk-sent-${nonce}-status`)).toBe("Couldn't be read at home");
    expect(screen.getByTestId(`talk-sent-${nonce}-again`)).toBeTruthy();
    // Once it can be saved, Send again writes the replacement first, then posts it and drops the old record.
    ls.setItem = setItem;
    fireEvent.click(screen.getByTestId(`talk-sent-${nonce}-again`));
    await flush();
    const fresh = bodies()[0].message.nonce;
    expect(fresh).not.toBe(nonce);
    expect(Object.keys(outbox(ls))).toEqual([fresh]);
    expect(screen.queryByTestId("talk-kept")).toBeNull();
  });

  test("point 2: the replacement record is kept before the post starts and before the old record goes", async () => {
    const d = await storedDevice();
    const nonce = "9".repeat(32);
    const ls = memoryStorage({ [OUT_PREFIX + nonce]: JSON.stringify({ nonce, about: null, text: "Ship it", sent: new Date().toISOString(), state: "sent" } satisfies Sent) });
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await confirmedTalk(d), answers: [{ nonce, state: "refused", why: "Couldn't be read at home" }] }));
    await flush();
    await open();
    const seen: string[][] = [];
    fetchMock.mockImplementation(async (u: string) => {
      if (u !== "/snapshot") seen.push(Object.keys(outbox(ls)));
      return { ok: true, status: 202, type: "basic", redirected: false };
    });
    fireEvent.click(screen.getByTestId(`talk-sent-${nonce}-again`));
    await flush();
    const fresh = bodies()[0].message.nonce;
    expect(seen).toEqual([[fresh]]);
  });

  test("point 3: readOut reads only the per-message records, never the old single list", () => {
    const now = new Date();
    const nonce = "d".repeat(32);
    const ls = memoryStorage({ [SENT_KEY]: JSON.stringify([{ nonce, about: null, text: "Old", sent: now.toISOString(), state: "sent" }]) });
    expect(readOut(ls, now)).toEqual([]);
  });

  test("point 3: a bare timestamp under the box note key is no note: registration goes at once", async () => {
    const d = await storedDevice();
    const ls = memoryStorage({ [BOX_NOTE_KEY]: new Date().toISOString() });
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await talkOf([], {}) }));
    await waitFor(() => expect(bodies().map((b) => b.kind)).toEqual(["box"]));
  });

  test("point 3: a recent note for another box key doesn't hold registration back; one for the current key does", async () => {
    const d = await storedDevice();
    const key = await rawOf(d.box.publicKey);
    const other = await rawOf((await makeBoxPair()).publicKey);
    const at = new Date().toISOString();
    const ls = memoryStorage({ [BOX_NOTE_KEY]: JSON.stringify({ at, nonce: "1".repeat(32), key: other }) });
    const { unmount } = live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await talkOf([], {}) }));
    await waitFor(() => expect(bodies().map((b) => b.kind)).toEqual(["box"]));
    expect(bodies()[0].box.key).toBe(key);
    unmount();
    fetchMock.mockClear();
    const held2 = memoryStorage({ [BOX_NOTE_KEY]: JSON.stringify({ at, nonce: "2".repeat(32), key }) });
    live({ store: store(d), ls: held2 }, boardOf({ devices: added(d), talk: await talkOf([], {}) }));
    await flush();
    expect(posts()).toEqual([]);
  });

  test("point 4: an applied note enables Send even when localStorage couldn't save it", async () => {
    const d = await storedDevice();
    const talk = await othersTalk();
    const ls = memoryStorage();
    ls.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    const { swap } = live({ store: store(d), ls }, boardOf({ devices: added(d), talk }));
    await waitFor(() => expect(bodies().map((b) => b.kind)).toEqual(["box"]));
    await flush();
    await open();
    expect(ls.getItem(BOX_NOTE_KEY)).toBeNull();
    expect(screen.getByTestId("talk-unavailable")).toBeTruthy();
    const note = bodies()[0].box.nonce;
    await swap(boardOf({ devices: added(d), talk, answers: [{ nonce: note, state: "applied", why: null }] }));
    expect(screen.queryByTestId("talk-unavailable")).toBeNull();
    type("Now it goes");
    expect(disabled("talk-send")).toBe(false);
  });

  test("point 4: a stale kept note (another box key) gives way to this page's note for the current key", async () => {
    const d = await storedDevice();
    const talk = await othersTalk();
    const other = await rawOf((await makeBoxPair()).publicKey);
    const stale = JSON.stringify({ at: new Date(Date.now() - 2 * 3_600_000).toISOString(), nonce: "3".repeat(32), key: other });
    const ls = memoryStorage({ [BOX_NOTE_KEY]: stale });
    const setItem = ls.setItem;
    ls.setItem = (k, v) => {
      if (k === BOX_NOTE_KEY) throw new Error("QuotaExceededError");
      setItem(k, v);
    };
    const { swap } = live({ store: store(d), ls }, boardOf({ devices: added(d), talk }));
    await waitFor(() => expect(bodies().map((b) => b.kind)).toEqual(["box"]));
    await flush();
    await open();
    expect(ls.getItem(BOX_NOTE_KEY)).toBe(stale);
    const note = bodies()[0].box.nonce;
    await swap(boardOf({ devices: added(d), talk, answers: [{ nonce: note, state: "applied", why: null }] }));
    expect(screen.queryByTestId("talk-unavailable")).toBeNull();
    type("Now it goes");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(bodies().map((b) => b.kind)).toEqual(["box", "message"]);
  });
});

describe("the first message: a device just added, with nothing said yet (Dec 12, 2026: Send never opened)", () => {
  test("Send is on at once, with no wait and no word from home; the message carries this device's box key", async () => {
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await talkOf([], {}) }));
    await flush();
    await open();
    expect(screen.queryByTestId("talk-unavailable")).toBeNull();
    type("What calendar card is waiting on me?");
    expect(disabled("talk-send")).toBe(false);
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    const sent = bodies().find((b) => b.kind === "message")!;
    expect(sent.message.box).toBe(await rawOf(d.box.publicKey));
    expect((await openMessage(inbox.privateKey, sent.message))?.text).toBe("What calendar card is waiting on me?");
    expect(await verifyDeviceSig(d.raw, messageBytes(sent.message), sent.sig)).toBe(true);
  });

  test("the box note still goes, once: not again once home's queue took it, even hours later", async () => {
    const d = await storedDevice();
    const ls = memoryStorage();
    const { unmount } = live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await talkOf([], {}) }));
    await waitFor(() => expect(bodies().map((b) => b.kind)).toEqual(["box"]));
    await waitFor(() => expect(ls.getItem(BOX_NOTE_KEY)).not.toBeNull());
    unmount();
    fetchMock.mockClear();
    const kept = JSON.parse(ls.getItem(BOX_NOTE_KEY)!);
    ls.setItem(BOX_NOTE_KEY, JSON.stringify({ ...kept, at: new Date(Date.now() - 5 * 3_600_000).toISOString() }));
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk: await talkOf([], {}) }));
    await flush();
    expect(posts()).toEqual([]);
  });

  test("a box note that can't go never holds Send back", async () => {
    const d = await storedDevice();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, type: "basic", redirected: false });
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await talkOf([], {}) }));
    await waitFor(() => expect(bodies().map((b) => b.kind)).toEqual(["box"]));
    await flush();
    await open();
    expect(screen.queryByTestId("talk-unavailable")).toBeNull();
    type("Hello");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(bodies().map((b) => b.kind)).toEqual(["box", "message"]);
  });
});

describe("review round 1, point 4: the box key registered with home", () => {
  test("the newest entry has no key for this device: the box note goes, signed; Send waits until home confirms it; not again within the hour", async () => {
    const d = await storedDevice();
    const other = await makeBoxPair();
    const talk = await talkOf([entry("cain", "For the other device")], { [OTHER]: other });
    const ls = memoryStorage();
    const { unmount } = live({ store: store(d), ls }, boardOf({ devices: added(d), talk }));
    await waitFor(() => expect(bodies().map((b) => b.kind)).toEqual(["box"]));
    await flush();
    const b = bodies()[0];
    expect([b.box.device, b.box.key]).toEqual([d.id, await rawOf(d.box.publicKey)]);
    expect(await verifyDeviceSig(d.raw, boxBytes(b.box), b.sig)).toBe(true);
    expect(JSON.parse(ls.getItem(BOX_NOTE_KEY)!)).toMatchObject({ nonce: b.box.nonce, key: b.box.key });
    await open();
    expect(text("talk-unavailable-line")).toBe("Home has this device's message key in its queue. Sending from here starts once home confirms it. Your words stay in the box.");
    type("Hello");
    expect(disabled("talk-send")).toBe(true);
    unmount();
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk }));
    await flush();
    expect(bodies().length).toBe(1);
  });

  test("a box note home's queue didn't take is said, not counted as sent, and tried again after a wait", async () => {
    TALK_TIMING.retryMs = () => 1_000;
    const d = await storedDevice();
    const talk = await othersTalk();
    const ls = memoryStorage();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, type: "basic", redirected: false });
    live({ store: store(d), ls }, boardOf({ devices: added(d), talk }));
    await waitFor(() => expect(bodies().map((b) => b.kind)).toEqual(["box"]));
    await open();
    expect(ls.getItem(BOX_NOTE_KEY)).toBeNull();
    // A fault can come after it was taken, so it never says it didn't get there.
    expect(text("talk-unavailable-line")).toMatch(/^Home hasn't confirmed this device's message key yet\. Trying again in 1 second\./);
    expect(unavailableLine("copy", { kind: "failed", failure: "full", retryMs: 60_000 })).toMatch(/^This device's message key didn't reach home \(the queue is full\)/);
    await waitFor(() => expect(bodies().length).toBe(2), { timeout: 5_000 });
    await waitFor(() => expect(ls.getItem(BOX_NOTE_KEY)).not.toBeNull());
    expect(bodies()[1].kind).toBe("box");
    expect(JSON.parse(ls.getItem(BOX_NOTE_KEY)!).nonce).toBe(bodies()[1].box.nonce);
  });

  test("boxRetryMs: the wait grows and stays bounded", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 12].map(boxRetryMs)).toEqual([15_000, 30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000]);
  });

  test("home's applied result for the box note confirms it: Send opens", async () => {
    const d = await storedDevice();
    const talk = await othersTalk();
    const ls = memoryStorage();
    const { swap } = live({ store: store(d), ls }, boardOf({ devices: added(d), talk }));
    await waitFor(() => expect(ls.getItem(BOX_NOTE_KEY)).not.toBeNull());
    await open();
    expect(bodies().map((b) => b.kind)).toEqual(["box"]);
    const note = bodies()[0].box.nonce;
    expect(screen.getByTestId("talk-unavailable")).toBeTruthy();
    await swap(boardOf({ devices: added(d), talk, answers: [{ nonce: note, state: "applied", why: null }] }));
    expect(screen.queryByTestId("talk-unavailable")).toBeNull();
    type("Now it goes");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(bodies().map((b) => b.kind)).toEqual(["box", "message"]);
  });

  test("home refused the box note: its why is said, and Send still waits", async () => {
    const d = await storedDevice();
    const talk = await othersTalk();
    const ls = memoryStorage();
    const { swap } = live({ store: store(d), ls }, boardOf({ devices: added(d), talk }));
    await waitFor(() => expect(ls.getItem(BOX_NOTE_KEY)).not.toBeNull());
    await open();
    expect(bodies().map((b) => b.kind)).toEqual(["box"]);
    const note = bodies()[0].box.nonce;
    await swap(boardOf({ devices: added(d), talk, answers: [{ nonce: note, state: "refused", why: "Not a device home knows." }] }));
    expect(text("talk-unavailable-line")).toMatch(/^Home couldn't take this device's message key: Not a device home knows\./);
    expect(disabled("talk-send")).toBe(true);
  });

  test("the newest entry sealed for an older box key of this device isn't confirmation: the current key goes home", async () => {
    const d = await storedDevice();
    const old = await makeBoxPair();
    live({ store: store(d) }, boardOf({ devices: added(d), talk: await talkOf([entry("cain", "Sealed for the old key")], { [d.id]: old }) }));
    await waitFor(() => expect(bodies().map((b) => b.kind)).toEqual(["box"]));
    expect(bodies()[0].box.key).toBe(await rawOf(d.box.publicKey));
  });
});

describe("where the real path can't go yet", () => {
  test("this device's ID is under the message box on a device he added, whatever Send can do there", async () => {
    const [d, bare] = [await storedDevice(), await storedDevice(false)];
    const mine = async (x: Dev) => {
      const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", await crypto.subtle.exportKey("raw", x.pair.publicKey)));
      return `This device's ID: ${[...sum.slice(0, 8)].map((b, i) => (i && i % 2 === 0 ? " " : "") + b.toString(16).padStart(2, "0")).join("")}`;
    };
    // Nothing said yet; an older snapshot with no conversation; no box key; a thread not sealed for it yet.
    for (const [x, talk] of [[d, await talkOf([], {})], [d, undefined], [bare, await talkOf([], {})], [d, await talkOf([entry("cain", "Hi")], {})]] as const) {
      live({ store: store(x) }, boardOf({ devices: added(x), ...(talk ? { talk } : {}) }));
      await flush();
      await open();
      expect(text("talk-device-id")).toBe(await mine(x));
      expect(text("talk-device-id")).toMatch(/: [0-9a-f]{4}( [0-9a-f]{4}){3}$/);
      expect(screen.getByTestId("talk-input").compareDocumentPosition(screen.getByTestId("talk-device-id")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByTestId("talk-device-id").compareDocumentPosition(screen.getByTestId("talk-send")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      cleanup();
    }
  });

  test("a device not added shows no code: none set up, one waiting for his OK, one the list doesn't have", async () => {
    const d = await storedDevice();
    for (const [x, over] of [[null, {}], [d, { enrolling: { id: d.id, code: d.code } }], [d, { devices: [{ id: OTHER, label: "Safari on iPhone" }] }]] as const) {
      live({ store: store(x) }, boardOf({ talk: await talkOf([], {}), ...over } as Partial<Board>));
      await flush();
      await open();
      expect(screen.queryByTestId("talk-device-id")).toBeNull();
      cleanup();
    }
  });

  test("a device not added: Send offers set-up, and Open Discord instead copies and opens as before", async () => {
    live({ store: store(null) }, boardOf({ talk: await talkOf([], {}) }));
    await flush();
    await open();
    expect(screen.queryByTestId("talk-thread")).toBeNull();
    type("Hello");
    fireEvent.click(screen.getByTestId("talk-send"));
    expect(text("talk-setup-line")).toBe("To send from here, set this device up once. Your messages then go straight to Cain.");
    expect(screen.getByTestId("talk-setup-go")).toBeTruthy();
    expect(posts().length).toBe(0);
    expect(mockCopy).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId("talk-discord"));
    });
    expect(mockCopy).toHaveBeenCalledWith(null, "Hello");
  });

  test("set up here but not added yet: Send shows where set-up stands, with Open Discord instead", async () => {
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ talk: await talkOf([], {}), enrolling: { id: d.id, code: d.code } }));
    await flush();
    await open();
    type("Hello");
    fireEvent.click(screen.getByTestId("talk-send"));
    expect(text("talk-code")).toBe("123 456");
    expect(screen.getByTestId("talk-discord")).toBeTruthy();
  });

  test("no talk in the snapshot (a Pi not updated yet): Send copies and opens Discord, as before, even on a device he added", async () => {
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ devices: added(d) }));
    await flush();
    await open();
    expect(text("talk-note")).toBe("Send copies your message and opens Cain's Discord, ready to paste.");
    type("Hello");
    await act(async () => {
      fireEvent.click(screen.getByTestId("talk-send"));
    });
    expect(mockCopy).toHaveBeenCalledWith(null, "Hello");
    expect(posts().length).toBe(0);
  });
});

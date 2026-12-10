import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { boxBytes, messageBytes, makeBoxPair, newContentKey, openMessage, rawOf, sealEntry, type Entry, type Message, type Talk } from "../../shared/talk";
import { deviceIdOf, verifyDeviceSig } from "../../shared/answer";
import { AnsweringProvider, type WebEnv } from "../src/answering";
import { SENT_KEY, type Sent } from "../src/conversation";
import type { BoardState } from "../src/data";
import { BOARD_KEY } from "../src/data";
import type { StoredDevice } from "../src/device";
import { makeFixture } from "../src/dev/fixture";
import { toBoard, type Board } from "../src/snapshot";

// Talking to Cain on the site, as he sees it in the Talk sheet: the conversation opened with this device's box
// key, then the box; Send seals and posts from a device he added, and each line says where it stands
// (Sending, Delivered, a refusal's why, Home hasn't picked this up yet, Send again); on a device not added yet
// Send offers set-up with Open Discord instead; with no talk in the snapshot (a Pi not updated yet), Send copies
// and opens Discord as before.
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn() }), useLocalSearchParams: () => ({}), usePathname: () => "/", Redirect: () => null }));
let mockState: BoardState;
jest.mock("../src/data", () => ({ ...jest.requireActual("../src/data"), useBoard: () => mockState }));
const mockCopy = jest.fn(async () => ({ copied: true, told: "Copied. Paste it to Cain." }));
jest.mock("../src/talk", () => ({ ...jest.requireActual("../src/talk"), send: (...a: unknown[]) => mockCopy(...(a as [])) }));

import { TalkBar } from "../src/components/TalkBar";
import { SheetProvider, useSheet } from "../src/sheet";
import { ToastProvider } from "../src/toast";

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
  return <button data-testid="open-about" onClick={() => openTalk({ ...makeFixture(new Date()).items[0], title: "Deer season" })} />;
}

function live(env: Partial<WebEnv> & { store: WebEnv["store"] }, board: Board, about = false) {
  mockState = { board, condition: "ready", reason: null, refreshing: false, now: new Date(), refresh: jest.fn(async () => {}) };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
            <SheetProvider now={new Date()}>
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
const flush = () =>
  act(async () => {
    for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0));
  });
const store = (d: StoredDevice | null, save: WebEnv["store"]["save"] = async () => {}) => ({ load: async () => d, save, clear: async () => {} });
const open = async () => {
  fireEvent.click(screen.getByTestId("talk-bar"));
  await flush();
};
const type = (v: string) => fireEvent.change(screen.getByTestId("talk-input"), { target: { value: v } });

const fetchMock = jest.fn();
const posts = () => (fetchMock.mock.calls as [string, RequestInit][]).filter(([u]) => u !== "/snapshot");
const bodies = () => posts().map(([, init]) => JSON.parse(init.body as string));
beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 202, type: "basic", redirected: false });
  (globalThis as { fetch?: unknown }).fetch = fetchMock;
});

describe("on a device he added, with the conversation in the snapshot", () => {
  test("the thread opens with this device's box key, his lines and Cain's named, another device's left out, one it can't open said plainly; then the box", async () => {
    const d = await storedDevice();
    const other = await makeBoxPair();
    const early = entry("you", "From the laptop");
    const stale = entry("cain", "Sealed to an old box key");
    const talk = await talkOf([early, stale, entry("you", "Is the dock booked?"), entry("cain", "Booked for Friday.")], { [d.id]: d.box });
    // Fix round 1: the first entry is sealed only for another device: this one doesn't draw it at all. The second is keyed
    // for this device under a box key it no longer holds: said plainly.
    talk.thread[0] = (await talkOf([early], { [OTHER]: other })).thread[0];
    talk.thread[1] = { ...(await talkOf([stale], { [d.id]: other })).thread[0] };
    live({ store: store(d) }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk }));
    await flush();
    await open();
    const thread = screen.getByTestId("talk-thread");
    expect(thread.getAttribute("role")).toBe("list");
    const items = thread.querySelectorAll('[role="listitem"]');
    expect(items.length).toBe(3);
    expect(items[0].textContent).toBe("This one can't be opened on this device");
    expect(items[1].textContent).toMatch(/^You · .*Is the dock booked\?$/);
    expect(items[2].textContent).toMatch(/^Cain · .*Booked for Friday\.$/);
    expect(items[2].querySelector("[aria-label]")!.getAttribute("aria-label")).toMatch(/^Cain, .*: Booked for Friday\.$/);
    // The thread comes before the box.
    expect(thread.compareDocumentPosition(screen.getByTestId("talk-input")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(text("talk-note")).toBe("Your message goes to Cain at home, sealed so only your devices and home can read it. A copy also shows in your Discord messages with Cain.");
    expect(text("talk-note")).not.toContain("—");
  });

  test("Send seals his words for home, signs them with this device's key, posts to /answers, and shows Sending; Delivered once his entry is in the thread; then Cain's answer", async () => {
    const d = await storedDevice();
    const talk = await talkOf([entry("cain", "Morning.")], { [d.id]: d.box });
    const ls = memoryStorage();
    const { swap } = live({ store: store(d), ls }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk }));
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
    expect(text(`talk-sent-${m.nonce}-status`)).toBe("Sending");
    expect(text(`talk-sent-${m.nonce}-text`)).toBe("Book the dentist");
    expect(JSON.parse(ls.getItem(SENT_KEY)!)[0]).toMatchObject({ nonce: m.nonce, text: "Book the dentist", state: "sent" });
    // Home took it: his entry, carrying this message's nonce, is in the thread.
    const mine = entry("you", "Book the dentist", m.nonce);
    const withMine = await talkOf([entry("cain", "Morning."), mine], { [d.id]: d.box });
    await swap(boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk: withMine }));
    expect(screen.queryByTestId(`talk-sent-${m.nonce}`)).toBeNull();
    expect(text(`talk-line-${mine.id}-status`)).toBe("Delivered");
    expect(JSON.parse(ls.getItem(SENT_KEY)!)[0].state).toBe("delivered");
    // Cain answers: his line shows, and Delivered steps back.
    const reply = entry("cain", "Booked for Tuesday at 9.");
    await swap(boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk: await talkOf([entry("cain", "Morning."), mine, reply], { [d.id]: d.box }) }));
    expect(text(`talk-line-${reply.id}-text`)).toBe("Booked for Tuesday at 9.");
    expect(screen.queryByTestId(`talk-line-${mine.id}-status`)).toBeNull();
  });

  test("a message about an item carries the item's title, sealed with it", async () => {
    const d = await storedDevice();
    const talk = await talkOf([], { [d.id]: d.box });
    live({ store: store(d) }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk }), true);
    await flush();
    fireEvent.click(screen.getByTestId("open-about"));
    await flush();
    expect(text("talk-pin")).toBe("About: Deer season");
    type("Find me a slot");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    expect(await openMessage(inbox.privateKey, bodies()[0].message)).toEqual({ about: "Deer season", text: "Find me a slot" });
  });

  test("a refusal on the signed answers list shows home's plain why, with Send again", async () => {
    const d = await storedDevice();
    const nonce = "9".repeat(32);
    const ls = memoryStorage({ [SENT_KEY]: JSON.stringify([{ nonce, about: null, text: "Ship it", sent: new Date().toISOString(), state: "sent" } satisfies Sent]) });
    const talk = await talkOf([entry("cain", "Morning.")], { [d.id]: d.box });
    live({ store: store(d), ls }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk, answers: [{ nonce, state: "refused", why: "Couldn't be read at home" }] }));
    await flush();
    await open();
    expect(text(`talk-sent-${nonce}-status`)).toBe("Couldn't be read at home");
    expect(screen.getByTestId(`talk-sent-${nonce}-again`)).toBeTruthy();
  });

  test("Cain 0.29.0 fix round 1: home's word that a delivered message never reached Cain shows under it; an answer in parts shows joined, or says it came incomplete", async () => {
    const d = await storedDevice();
    const nonce = "8".repeat(32);
    const ls = memoryStorage({ [SENT_KEY]: JSON.stringify([{ nonce, about: null, text: "Is the gate fixed?", sent: new Date().toISOString(), state: "delivered" } satisfies Sent]) });
    const his = entry("you", "Is the gate fixed?", nonce);
    const first = entry("cain", "Yes, the hinge ");
    const reply = { reply: first.id, n: 3 };
    const parts: Entry[] = [{ ...first, part: { ...reply, i: 0 } }, { ...entry("cain", "and the latch "), part: { ...reply, i: 1 } }];
    const talk = await talkOf([his, ...parts], { [d.id]: d.box });
    live({ store: store(d), ls }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk, answers: [{ nonce, state: "expired", why: "Home couldn't pass it on" }] }));
    await flush();
    await open();
    expect(text(`talk-line-${his.id}-status`)).toBe("Home couldn't pass it on");
    expect(text(`talk-line-${first.id}-text`)).toBe("Yes, the hinge and the latch ");
    expect(text(`talk-line-${first.id}-status`)).toBe("This answer came incomplete. The rest is in Discord.");
    expect(screen.queryByTestId(`talk-line-${parts[1].id}`)).toBeNull();
  });

  test("Cain 0.29.0 fix round 2: a signed failure shows on his entry with no local record, and Send again sends its words", async () => {
    const d = await storedDevice();
    const nonce = "6".repeat(32);
    const his = entry("you", "Is the gate fixed?", nonce);
    const talk = await talkOf([his], { [d.id]: d.box });
    live({ store: store(d), ls: memoryStorage({}) }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk, answers: [{ nonce, state: "expired", why: "Home couldn't pass it on" }] }));
    await flush();
    await open();
    expect(text(`talk-line-${his.id}-status`)).toBe("Home couldn't pass it on");
    fireEvent.click(screen.getByTestId(`talk-line-${his.id}-again`));
    await flush();
    const env = bodies()[0];
    expect(env.message.nonce).not.toBe(nonce);
    expect(await openMessage(inbox.privateKey, env.message)).toEqual({ about: null, text: "Is the gate fixed?" });
  });

  test("Cain 0.29.0 fix round 2: a failure whose entry rolled out shows, with its words when kept here, else plainly", async () => {
    const d = await storedDevice();
    const kept = "5".repeat(32), gone = "4".repeat(32);
    const ls = memoryStorage({ [SENT_KEY]: JSON.stringify([{ nonce: kept, about: null, text: "Book the dentist", sent: new Date(Date.now() - 30 * 3_600_000).toISOString(), state: "delivered" } satisfies Sent]) });
    const talk = await talkOf([entry("cain", "Morning.")], { [d.id]: d.box });
    live({ store: store(d), ls }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk, answers: [
      { nonce: kept, state: "expired", why: "Home couldn't pass it on" }, { nonce: gone, state: "expired", why: "Home couldn't pass it on" }] }));
    await flush();
    await open();
    expect(text(`talk-sent-${kept}-text`)).toBe("Book the dentist");
    expect(text(`talk-sent-${kept}-status`)).toBe("Home couldn't pass it on");
    expect(screen.getByTestId(`talk-sent-${kept}-again`)).toBeTruthy();
    expect(text(`talk-lost-${gone}-text`)).toBe("A message you sent couldn't be delivered.");
    expect(text(`talk-lost-${gone}-status`)).toBe("Home couldn't pass it on. Write it again below to send it.");
  });

  test("no word for three minutes: Home hasn't picked this up yet; past ten: not delivered, his words kept, and one tap sends them again", async () => {
    const d = await storedDevice();
    const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const slow = "7".repeat(32), lost = "8".repeat(32);
    const ls = memoryStorage({
      [SENT_KEY]: JSON.stringify([
        { nonce: slow, about: null, text: "Slow one", sent: at(4), state: "sent" },
        { nonce: lost, about: "Deer season", text: "Lost one", sent: at(11), state: "sent" },
      ] satisfies Sent[]),
    });
    const talk = await talkOf([entry("cain", "Morning.")], { [d.id]: d.box });
    live({ store: store(d), ls }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk }));
    await flush();
    await open();
    expect(text(`talk-sent-${slow}-status`)).toBe("Home hasn't picked this up yet");
    expect(screen.queryByTestId(`talk-sent-${slow}-again`)).toBeNull();
    expect(text(`talk-sent-${lost}-status`)).toBe("Not delivered. Your message is kept here.");
    expect(text(`talk-sent-${lost}`)).toContain("About Deer season");
    expect(getComputedStyle(screen.getByTestId(`talk-sent-${lost}-again`)).minHeight).toBe("44px");
    fireEvent.click(screen.getByTestId(`talk-sent-${lost}-again`));
    await flush();
    expect(screen.queryByTestId(`talk-sent-${lost}`)).toBeNull();
    const env = bodies()[0];
    expect(env.kind).toBe("message");
    expect(env.message.nonce).not.toBe(lost);
    expect(await openMessage(inbox.privateKey, env.message)).toEqual({ about: "Deer season", text: "Lost one" });
    expect(text(`talk-sent-${env.message.nonce}-status`)).toBe("Sending");
  });

  test("a failed post says why, and Send again is there", async () => {
    const d = await storedDevice();
    const talk = await talkOf([], { [d.id]: d.box });
    live({ store: store(d) }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk }));
    await flush();
    await open();
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429, type: "basic", redirected: false });
    type("Hello");
    fireEvent.click(screen.getByTestId("talk-send"));
    await flush();
    const nonce = bodies()[0].message.nonce;
    expect(text(`talk-sent-${nonce}-status`)).toBe("Too many at once. Wait a minute, then send again.");
    expect(screen.getByTestId(`talk-sent-${nonce}-again`)).toBeTruthy();
  });

  test("more than one message holds: said plainly, and Send waits", async () => {
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk: await talkOf([], { [d.id]: d.box }) }));
    await flush();
    await open();
    type("x".repeat(1801));
    expect(text("talk-long")).toBe("That's more than one message holds (1,800 characters). Shorten it, or send the rest next.");
    expect(screen.getByTestId("talk-send").getAttribute("aria-disabled")).toBe("true");
  });

  test("the box note: when the newest entry has no key for this device, its box key goes home once, signed, and not again within the hour", async () => {
    const d = await storedDevice();
    const other = await makeBoxPair();
    const talk = await talkOf([entry("cain", "For the other device")], { [OTHER]: other });
    const ls = memoryStorage();
    const { unmount } = live({ store: store(d), ls }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk }));
    await flush();
    expect(bodies().map((b) => b.kind)).toEqual(["box"]);
    const b = bodies()[0];
    expect([b.box.device, b.box.key]).toEqual([d.id, await rawOf(d.box.publicKey)]);
    expect(await verifyDeviceSig(d.raw, boxBytes(b.box), b.sig)).toBe(true);
    unmount();
    live({ store: store(d), ls }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk }));
    await flush();
    expect(bodies().length).toBe(1);
  });

  test("no box note when the newest entry already has this device's key", async () => {
    const d = await storedDevice();
    live({ store: store(d) }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk: await talkOf([entry("cain", "Hi")], { [d.id]: d.box }) }));
    await flush();
    expect(posts().length).toBe(0);
  });

  test("a device set up before the conversation gets its box key on load, kept non-extractable, with no new enrollment", async () => {
    const d = await storedDevice(false);
    const save = jest.fn(async (_: StoredDevice) => {});
    live({ store: store(d, save) }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }], talk: await talkOf([entry("cain", "Hi")], {}) }));
    // Making the box key and sealing take real WebCrypto time: wait for the note itself (on a slow runner it can come
    // after a fixed flush, and would then land in the next test).
    await waitFor(() => expect(posts().length).toBe(1), { timeout: 10_000 });
    expect(save).toHaveBeenCalledTimes(1);
    const saved = save.mock.calls[0][0];
    expect([saved.id, saved.box?.privateKey.extractable]).toEqual([d.id, false]);
    // Its first word home is the box note, never an enrollment.
    expect(posts().map(([u]) => u)).toEqual(["/answers"]);
    expect(bodies()[0].kind).toBe("box");
  });
});

describe("where the real path can't go yet", () => {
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
    live({ store: store(d) }, boardOf({ devices: [{ id: d.id, label: "Chrome on Windows" }] }));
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

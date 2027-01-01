import * as Clipboard from "expo-clipboard";
import { deviceIdOf, envelopeProblem, verifyDeviceSig } from "../../shared/answer";
import { fromBase64 } from "../../shared/canonical";
import { boxBytes, makeBoxPair, messageBytes, openMessage, rawOf, TEXT_MAX, type BoxNote, type Message, type Opened, type SealedEntry } from "../../shared/talk";
import { config } from "../src/config";
import {
  aboutOf,
  againNonce,
  BOX_NOTE_KEY,
  boxDue,
  draftAfter,
  hurryTalk,
  linesOf,
  NOT_KEPT,
  readSent,
  SENT_KEY,
  sentStatus,
  textProblem,
  writeSent,
  type Sent,
} from "../src/conversation";
import { clearDevice, dropEnroll, loadDevice, nextStore, saveDevice, setUp, SetUpError, withBox, type StoredDevice } from "../src/device";
import { boxEnvelope, messageEnvelope, send } from "../src/talk";

// The fallback: where the real path can't go, Send copies "About <title>: <message>" and opens his Discord link.
describe("the fallback: copy and open Discord", () => {
  test("Send copies the message with its item and opens the talk link", async () => {
    const open = jest.fn(async () => true);
    expect(await send("Bike tune-up", "Yes, book me a tune-up slot this week.", open)).toEqual({ copied: true, told: "Copied. Paste it to Cain." });
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith("About Bike tune-up: Yes, book me a tune-up slot this week.");
    expect(open).toHaveBeenCalledWith(config.talkUrl);
  });

  test("a copy that fails is said plainly, and the link still opens", async () => {
    (Clipboard.setStringAsync as jest.Mock).mockRejectedValueOnce(new Error("denied"));
    const open = jest.fn(async () => true);
    const r = await send(null, "Hi", open);
    expect(r.copied).toBe(false);
    expect(open).toHaveBeenCalled();
  });
});

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
// A stand-in browser object read as the type the code takes.
const like = <T,>(v: unknown): T => v as T;
async function sender() {
  const pair = (await crypto.subtle.generateKey(P256, false, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { pair, raw, id: await deviceIdOf(raw), box: await makeBoxPair() };
}

// The real send path: sealed for the Pi's inbox key with this device's box key, signed by the device key.
describe("the real send path", () => {
  test("a message envelope: the shape the Worker takes, signed by the device key, and only the Pi's inbox key opens it", async () => {
    const d = await sender();
    const inbox = await makeBoxPair();
    const at = new Date("2026-12-09T12:00:00.000Z");
    const nonce = "a".repeat(32);
    const e = await messageEnvelope(d, await rawOf(inbox.publicKey), { about: "Bike tune-up", text: "Book me a slot" }, at, nonce);
    expect(envelopeProblem(e)).toBeNull();
    if (e.kind !== "message") throw new Error("not a message");
    const m: Message = e.message;
    expect([m.device, m.at, m.nonce, m.box]).toEqual([d.id, at.toISOString(), nonce, await rawOf(d.box.publicKey)]);
    expect(await verifyDeviceSig(d.raw, messageBytes(m), e.sig)).toBe(true);
    // His words are nowhere in the clear.
    expect(JSON.stringify(e)).not.toContain("Book me");
    expect(await openMessage(inbox.privateKey, m)).toEqual({ about: "Bike tune-up", text: "Book me a slot" });
    expect(await openMessage((await makeBoxPair()).privateKey, m)).toBeNull();
  });

  test("a box note: this device's box key, signed by the device key", async () => {
    const d = await sender();
    const e = await boxEnvelope(d, new Date("2026-12-09T12:00:00.000Z"), "b".repeat(32));
    expect(envelopeProblem(e)).toBeNull();
    if (e.kind !== "box") throw new Error("not a box note");
    const b: BoxNote = e.box;
    expect([b.device, b.key]).toEqual([d.id, await rawOf(d.box.publicKey)]);
    expect(await verifyDeviceSig(d.raw, boxBytes(b), e.sig)).toBe(true);
  });
});

describe("this device's box key", () => {
  test("set-up makes it with the device key, its private half non-extractable", async () => {
    const pk = (await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair;
    const spki = await crypto.subtle.exportKey("spki", pk.publicKey);
    const credentials = { create: jest.fn(async () => like<Credential>({ rawId: new Uint8Array([1, 2]).buffer, response: { getPublicKey: () => spki } })) };
    const d = await setUp({ credentials, ua: "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 Safari/537.36", touchPoints: 0, standalone: false, post: async () => ({ ok: true }) });
    expect(d.box?.privateKey.extractable).toBe(false);
    expect(d.box?.privateKey.algorithm.name).toBe("ECDH");
    expect(fromBase64(await rawOf(d.box!.publicKey)).length).toBe(65);
  });

  test("set-up makes the box key before it posts: when it can't be made, set-up fails with nothing posted", async () => {
    const pk = (await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair;
    const spki = await crypto.subtle.exportKey("spki", pk.publicKey);
    const credentials = { create: jest.fn(async () => like<Credential>({ rawId: new Uint8Array([1, 2]).buffer, response: { getPublicKey: () => spki } })) };
    const real = crypto.subtle.generateKey.bind(crypto.subtle);
    const spy = jest.spyOn(crypto.subtle, "generateKey").mockImplementation(((alg: AlgorithmIdentifier, ...rest: unknown[]) =>
      (alg as Algorithm).name === "ECDH" ? Promise.reject(new Error("no ECDH")) : (real as (...a: unknown[]) => Promise<unknown>)(alg, ...rest)) as typeof crypto.subtle.generateKey);
    const post = jest.fn(async () => ({ ok: true as const }));
    try {
      await expect(setUp({ credentials, ua: "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0 Safari/537.36", touchPoints: 0, standalone: false, post })).rejects.toBeInstanceOf(SetUpError);
    } finally {
      spy.mockRestore();
    }
    expect(post).not.toHaveBeenCalled();
  });

  test("a device set up before gets one the first time it loads, added to the stored record; one it has is kept", async () => {
    const idb = fakeIdb();
    const old = await oldDevice();
    await saveDevice(idb.factory, old);
    const d = await withBox(idb.factory, old);
    expect(d?.box?.privateKey.extractable).toBe(false);
    expect(d).toMatchObject({ id: old.id, code: old.code, credential: old.credential });
    expect((await loadDevice(idb.factory))?.box).toBe(d?.box);
    expect(await withBox(idb.factory, d!)).toBe(d);
    expect(idb.puts()).toBe(2);
  });

  test("withBox: two at once end with one box key, the same one both return", async () => {
    const idb = fakeIdb();
    const old = await oldDevice();
    await saveDevice(idb.factory, old);
    const [a, b] = await Promise.all([withBox(idb.factory, old), withBox(idb.factory, old)]);
    expect(a?.box).toBeDefined();
    expect(b?.box).toBe(a?.box);
    expect((await loadDevice(idb.factory))?.box).toBe(a?.box);
    expect(idb.puts()).toBe(2);
  });

  test("a second set-up waits beside the device in use, and takes its place once, for every tab", async () => {
    const { factory } = fakeIdb();
    const [old, a, b] = await Promise.all([oldDevice(), oldDevice(), oldDevice()]);
    [a.id, b.id] = ["a".repeat(16), "b".repeat(16)];
    const next = nextStore(factory);
    await saveDevice(factory, old, null);
    const now = async () => [(await loadDevice(factory))?.id ?? null, (await next.load())?.id ?? null];
    expect((await Promise.all([next.add(a, old.id), next.add(b, old.id)])).map((d) => d?.id)).toEqual([a.id, a.id]); // the first stays
    expect(await now()).toEqual([old.id, a.id]);
    await next.drop(b.id);
    expect([await next.take(b.id), await now()]).toEqual([null, [old.id, a.id]]);
    expect((await Promise.all([next.take(a.id), next.take(a.id)])).map((d) => d?.id)).toEqual([a.id, a.id]);
    expect(await now()).toEqual([a.id, null]);
    expect([(await next.add(b, old.id))?.id, await now()]).toEqual([a.id, [a.id, null]]); // from a tab that doesn't know of a
    await next.add(b, a.id);
    await next.drop(b.id);
    expect(await now()).toEqual([a.id, null]);
    await next.add(b, a.id);
    await clearDevice(factory, a.id);
    expect(await now()).toEqual([null, null]);
  });

  test("once the site has an enrollment it is gone from this browser, wherever that set-up is kept, and only that one's", async () => {
    const { factory } = fakeIdb();
    const [a, b] = (await Promise.all([oldDevice(), oldDevice()])).map((d, i) => ({ ...d, id: String(i).repeat(16), enroll: { sig: String(i) } as never }));
    const next = nextStore(factory);
    await saveDevice(factory, a, null);
    await next.add(b, a.id);
    const now = async () => [(await loadDevice(factory))?.enroll, (await next.load())?.enroll];
    await dropEnroll(factory, b.id);
    expect(await now()).toEqual([a.enroll, undefined]);
    await dropEnroll(factory, a.id);
    expect(await now()).toEqual([undefined, undefined]);
    expect([(await loadDevice(factory))?.id, (await next.load())?.id]).toEqual([a.id, b.id]);
  });

  test("how long a set-up has waited is kept beside it: the board it was made under, then the first newer one, once", async () => {
    const { factory } = fakeIdb();
    const a = { ...(await oldDevice()), id: "a".repeat(16) };
    const next = nextStore(factory);
    await next.add(a, null);
    const at = (h: number) => new Date(Date.UTC(2026, 0, 1, h)).toISOString();
    for (const h of [3, 3, 2, 5, 6]) await next.saw(a.id, at(h));
    const { after, from } = (await next.load())!;
    expect([after, from, await next.saw("b".repeat(16), at(9))]).toEqual([at(3), at(5), null]);
  });

  test("one tab's save, undo and clearing leave what another tab has done", async () => {
    const { factory } = fakeIdb();
    const [old, mine, theirs] = (await Promise.all([oldDevice(), oldDevice(), oldDevice()])).map((d, i) => ({ ...d, id: String(i).repeat(16) }));
    const now = async () => (await loadDevice(factory))?.id ?? null;
    await saveDevice(factory, old, null);
    expect([(await saveDevice(factory, mine, old.id))?.id, await now()]).toEqual([mine.id, mine.id]);
    await clearDevice(factory, mine.id, old);
    expect(await now()).toBe(old.id); // undone: the one before is back
    await saveDevice(factory, mine, old.id);
    await clearDevice(factory, mine.id); // another tab's Start over
    await clearDevice(factory, mine.id, old);
    expect(await now()).toBeNull(); // nothing comes back
    await saveDevice(factory, theirs, null);
    await clearDevice(factory, mine.id, old);
    await clearDevice(factory, mine.id);
    expect([(await saveDevice(factory, mine, old.id))?.id, await now()]).toEqual([theirs.id, theirs.id]);
  });

  test("withBox writes nothing after clearDevice, or once the device was replaced", async () => {
    const idb = fakeIdb();
    const old = await oldDevice();
    await saveDevice(idb.factory, old);
    await clearDevice(idb.factory, old.id);
    expect(await withBox(idb.factory, old)).toBeNull();
    expect(await loadDevice(idb.factory)).toBeNull();
    expect(idb.puts()).toBe(1);
    const other = { ...(await oldDevice()), id: "fedcba9876543210" };
    await saveDevice(idb.factory, other);
    expect(await withBox(idb.factory, old)).toBeNull();
    expect(await loadDevice(idb.factory)).toEqual(other);
    expect(idb.puts()).toBe(2);
    // A box key that can't be made writes nothing either.
    const spy = jest.spyOn(crypto.subtle, "generateKey").mockRejectedValueOnce(new Error("no ECDH"));
    try {
      expect(await withBox(idb.factory, other)).toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect(idb.puts()).toBe(2);
  });
});

async function oldDevice(): Promise<StoredDevice> {
  const pair = (await crypto.subtle.generateKey(P256, false, ["sign", "verify"])) as CryptoKeyPair;
  return { pair, id: "0123456789abcdef", credential: "Y3JlZA", code: "123 456", made: "2026-12-01T00:00:00.000Z" };
}

// A small IndexedDB stand-in: one store; transactions run one at a time, in the order they were made, each
// request answered in a later task (so two withBox calls really interleave up to their transactions).
function fakeIdb() {
  const data = new Map<string, unknown>();
  let puts = 0;
  let chain: Promise<void> = Promise.resolve();
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  type Req = { result: unknown; onsuccess: null | (() => void) };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    close: () => undefined,
    transaction() {
      const t = { oncomplete: null as null | (() => void), onerror: null, onabort: null, error: null, objectStore: () => store };
      const queue: (() => void)[] = [];
      const op = (f: () => unknown): Req => {
        const q: Req = { result: undefined, onsuccess: null };
        queue.push(() => {
          q.result = f();
          q.onsuccess?.();
        });
        return q;
      };
      const store = {
        get: (k: string) => op(() => data.get(k)),
        put: (v: unknown, k: string) =>
          op(() => {
            puts++;
            data.set(k, v);
            return k;
          }),
        delete: (k: string) => op(() => void data.delete(k)),
      };
      const prev = chain;
      chain = (async () => {
        await prev;
        await tick();
        while (queue.length) {
          queue.shift()!();
          await tick();
        }
        t.oncomplete?.();
      })();
      return t;
    },
  };
  const factory = {
    open() {
      const r = { result: db, onupgradeneeded: null, onsuccess: null as null | (() => void), onerror: null };
      setTimeout(() => r.onsuccess?.(), 0);
      return r;
    },
  };
  return { factory: like<IDBFactory>(factory), puts: () => puts };
}

const now = new Date("2026-12-09T14:00:00.000Z");
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const sent = (over: Partial<Sent> = {}): Sent => ({ nonce: "c".repeat(32), about: null, text: "Hello", sent: ago(60_000), state: "sent", ...over });
const opened = (id: string, from: "you" | "cain", nonce: string | null, text = "x", got = false): { id: string; at: string; open: Opened } => ({
  id,
  at: "2026-12-09T13:59:00.000Z",
  open: { id, at: "2026-12-09T13:59:00.000Z", from, about: null, text, nonce, got: from === "you" ? got : null },
});

describe("each sent message's line", () => {
  test("Sending, Sent once the queue took it, No word back yet after three minutes, then not confirmed yet (never Not delivered) after ten", () => {
    expect(sentStatus(sent({ state: "sending", sent: ago(30_000) }), [], now)).toEqual({ text: "Sending", again: false, waiting: true });
    expect(sentStatus(sent({ state: "sending" }), [], now)).toMatchObject({ text: "Not confirmed yet", again: true });
    expect(sentStatus(sent(), [], now).text).toBe("Sent. On its way to Cain.");
    expect(sentStatus(sent({ sent: ago(4 * 60_000) }), [], now)).toEqual({ text: "Sent. No word back yet.", again: false, waiting: true });
    const late = sentStatus(sent({ sent: ago(11 * 60_000) }), [], now);
    expect(late).toEqual({ text: "Not confirmed yet", again: true, waiting: false, unknown: true });
    expect(late.text).not.toMatch(/Not delivered/);
    expect(sentStatus(sent({ sent: ago(23 * 3_600_000) }), undefined, now).unknown).toBe(true);
  });

  test("a signed applied result says home has it, even with its entry closed, unopenable or rotated out of the thread", () => {
    const s = sent({ sent: ago(11 * 60_000) });
    const applied = [{ nonce: s.nonce, state: "applied" as const, why: null }];
    expect(sentStatus(s, applied, now)).toEqual({ text: "Home has it", again: false, waiting: false });
    // Closed (this device can't open it) or not in the thread at all: still so, no Send again.
    for (const thread of [[{ id: "1", at: ago(0), open: null }], []]) {
      const lines = linesOf(thread, [s], applied, now);
      const line = lines.find((l) => l.kind === "sent");
      expect(line?.kind === "sent" && line.status).toEqual({ text: "Home has it", again: false, waiting: false });
    }
  });

  test("Send again reuses the message's id unless home refused it", () => {
    const fresh = () => "9".repeat(32);
    const s = sent({ sent: ago(11 * 60_000) });
    expect(againNonce(s, [], fresh)).toBe(s.nonce);
    expect(againNonce(sent({ state: "failed", failure: "offline" }), [], fresh)).toBe(s.nonce);
    expect(againNonce(s, [{ nonce: s.nonce, state: "refused", why: "No" }], fresh)).toBe("9".repeat(32));
  });

  test("a refusal on the signed answers list shows home's plain why; a failed post says why; one home took says so", () => {
    expect(sentStatus(sent(), [{ nonce: "c".repeat(32), state: "refused", why: "Couldn't be read at home" }], now)).toEqual({ text: "Couldn't be read at home", again: true, waiting: false });
    expect(sentStatus(sent({ state: "failed", failure: "offline" }), [], now)).toEqual({ text: "You're offline, so it didn't send.", again: true, waiting: false });
    expect(sentStatus(sent({ state: "delivered" }), [], now).text).toBe("Home has it");
  });

  test("the thread as drawn: his and Cain's lines, a line this device can't open, whether Cain has each of his, and what is still on its way", () => {
    const mine = "d".repeat(32);
    const list = [
      { id: "1", at: "2026-12-09T13:00:00.000Z", open: null },
      opened("2", "you", mine, "Book it"),
    ];
    const waiting = sent({ nonce: "e".repeat(32), text: "And the trailer?" });
    const lines = linesOf(list, [sent({ nonce: mine, state: "delivered" }), waiting], [], now);
    expect(lines.map((l) => (l.kind === "sent" ? ["sent", l.sent.text, l.status.text] : l.kind === "closed" ? ["closed", l.id] : [l.from, l.text, l.got]))).toEqual([
      ["closed", "1"],
      ["you", "Book it", false],
      ["sent", "And the trailer?", "Sent. On its way to Cain."],
    ]);
    // Home says where his message is, whichever device sent it: no record of this device's changes it.
    const from = (sends: Sent[]) => linesOf([opened("4", "you", "f".repeat(32), "Book it", true), opened("5", "cain", null, "Booked.")], sends, [], now);
    for (const sends of [[], [sent({ nonce: "f".repeat(32), state: "failed", failure: "offline" })]])
      expect(from(sends).map((l) => (l.kind === "entry" ? [l.from, l.got] : l.kind))).toEqual([["you", true], ["cain", null]]);
    // A message that never arrived shows for a day, then goes.
    expect(linesOf([], [sent({ sent: ago(25 * 3_600_000) })], [], now)).toEqual([]);
  });

  test("read fast for ten minutes after a send, ended by its own timer, not by an entry from Cain", () => {
    const s = sent();
    expect(hurryTalk([s], [], now)).toBe(true);
    // Accepted, and Cain wrote after it: still fast until the ten minutes run out.
    expect(hurryTalk([s], [{ nonce: s.nonce, state: "applied", why: null }], now)).toBe(true);
    expect(hurryTalk([sent({ sent: ago(9 * 60_000) })], [], now)).toBe(true);
    expect(hurryTalk([sent({ sent: ago(11 * 60_000) })], [], now)).toBe(false);
    expect(hurryTalk([sent({ state: "failed" })], [], now)).toBe(false);
    expect(hurryTalk([s], [{ nonce: s.nonce, state: "refused", why: "No" }], now)).toBe(false);
  });

  test("the box note is due when the newest entry has no key for this device, at most once an hour", () => {
    const entry = (keys: SealedEntry["keys"]): SealedEntry => ({ id: "300000000000000001", at: ago(0), iv: "AAAAAAAAAAAAAAAA", ct: "AAAA", keys });
    const k = { iv: "AAAAAAAAAAAAAAAA", wrapped: "AAAA" };
    expect(boxDue([], "a1", null, now)).toBe(false);
    expect(boxDue([entry({ a1: k })], "a1", null, now)).toBe(false);
    expect(boxDue([entry({ a1: k }), entry({})], "a1", null, now)).toBe(true);
    expect(boxDue([entry({})], "a1", ago(30 * 60_000), now)).toBe(false);
    expect(boxDue([entry({})], "a1", ago(61 * 60_000), now)).toBe(true);
    expect(BOX_NOTE_KEY).toBe("cain-talk-box-note");
  });

  test("what may go: the item as one line of at most 80 characters; text not empty and within one message", () => {
    expect(aboutOf(null)).toBeNull();
    expect(aboutOf("  ")).toBeNull();
    expect(aboutOf("Bike\ntune-up")).toBe("Bike tune-up");
    expect(Array.from(aboutOf("x".repeat(100))!).length).toBe(80);
    expect(textProblem(" ")).toBe("empty");
    expect(textProblem("x".repeat(TEXT_MAX))).toBeNull();
    expect(textProblem("x".repeat(TEXT_MAX + 1))).toBe("long");
  });

  test("kept in localStorage: a sending one read back as sent; old or malformed ones dropped", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    expect(writeSent(store, [sent({ state: "sending" }), sent({ nonce: "1".repeat(32), sent: ago(9 * 86_400_000) })])).toEqual({ kept: true });
    m.set(SENT_KEY, m.get(SENT_KEY)!.replace("]", ',{"nonce":5}]'));
    expect(readSent(store, now)).toEqual([sent({ state: "sent" })]);
  });

  test("a local copy that can't be written says so, and his words stay in the box", () => {
    const full = { setItem: () => { throw new Error("QuotaExceededError"); } };
    const k = writeSent(full, [sent()]);
    expect(k).toEqual({ kept: false, told: NOT_KEPT });
    expect(draftAfter(k, "Book it")).toBe("Book it");
    expect(writeSent(null, [sent()])).toEqual({ kept: false, told: NOT_KEPT });
    expect(draftAfter({ kept: true }, "Book it")).toBe("");
  });
});

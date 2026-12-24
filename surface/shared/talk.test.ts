// The shared talk protocol (talk.ts): sealing a message for the Pi, sealing the thread for his devices,
// and the shape checks.
import { describe, expect, test } from "bun:test";
import { canonical, toBase64 } from "./canonical";
import {
  boxProblem,
  type Entry,
  entryBody,
  lateOf,
  makeBoxPair,
  offerOf,
  offerProblem,
  messageBytes,
  messageProblem,
  newContentKey,
  openEntry,
  openMessage,
  rawOf,
  saidProblem,
  sealEntry,
  sealMessage,
  talkProblem,
  TEXT_MAX,
} from "./talk";

const DEV = "0123456789abcdef";
const DEV2 = "fedcba9876543210";
const AT = "2026-12-09T15:00:00.000Z";
const NONCE = "cd".repeat(16);
const ID = "1449000000000000001";

async function pi() {
  const pair = await makeBoxPair();
  return { pair, raw: await rawOf(pair.publicKey) };
}

describe("a message to the Pi", () => {
  test("seals for the Pi's inbox key and opens there to exactly what he typed", async () => {
    const home = await pi();
    const box = await makeBoxPair();
    const m = await sealMessage(box, DEV, home.raw, { about: "Fence quote", text: "Call them Friday? ünïcødé ok" }, AT, NONCE);
    expect(messageProblem(m)).toBeNull();
    expect(m.box).toBe(await rawOf(box.publicKey));
    expect(JSON.stringify(m)).not.toContain("Friday");
    expect(await openMessage(home.pair.privateKey, m)).toEqual({ about: "Fence quote", text: "Call them Friday? ünïcødé ok" });
  });

  test("doesn't open with another inbox key, or when any bound field changes", async () => {
    const home = await pi();
    const other = await pi();
    const box = await makeBoxPair();
    const m = await sealMessage(box, DEV, home.raw, { about: null, text: "hello" }, AT, NONCE);
    expect(await openMessage(other.pair.privateKey, m)).toBeNull();
    expect(await openMessage(home.pair.privateKey, { ...m, device: DEV2 })).toBeNull();
    expect(await openMessage(home.pair.privateKey, { ...m, at: "2026-12-09T15:00:01.000Z" })).toBeNull();
    expect(await openMessage(home.pair.privateKey, { ...m, nonce: "ce".repeat(16) })).toBeNull();
    const box2 = await makeBoxPair();
    expect(await openMessage(home.pair.privateKey, { ...m, box: await rawOf(box2.publicKey) })).toBeNull();
    const ct = Uint8Array.from(atob(m.ct), (c) => c.charCodeAt(0));
    ct[0] ^= 1;
    expect(await openMessage(home.pair.privateKey, { ...m, ct: toBase64(ct) })).toBeNull();
  });

  test("the signed bytes are the canonical message, so the signature covers the box key and the sealed text", async () => {
    const home = await pi();
    const m = await sealMessage(await makeBoxPair(), DEV, home.raw, { about: null, text: "x" }, AT, NONCE);
    expect(new TextDecoder().decode(messageBytes(m))).toBe(canonical(m));
  });

  test("shapes: a message's exact fields and sizes; a box note's", async () => {
    const home = await pi();
    const m = await sealMessage(await makeBoxPair(), DEV, home.raw, { about: null, text: "x".repeat(TEXT_MAX) }, AT, NONCE);
    expect(messageProblem(m)).toBeNull();
    expect(messageProblem({ ...m, extra: 1 })).toBe("not exactly a message's fields");
    expect(messageProblem({ ...m, box: toBase64(new Uint8Array(33)) })).toBe("box: not a raw P-256 key");
    expect(messageProblem({ ...m, iv: toBase64(new Uint8Array(16)) })).toBe("iv: not 12 bytes");
    expect(messageProblem({ ...m, ct: "A".repeat(40000) })).toBe("ct: not sealed text of a message's size");
    expect(messageProblem({ ...m, purpose: "heycain-answer" })).toBe("not a version 1 message");
    const key = m.box;
    expect(boxProblem({ v: 1, purpose: "heycain-box", device: DEV, key, at: AT, nonce: NONCE })).toBeNull();
    expect(boxProblem({ v: 1, purpose: "heycain-box", device: DEV, key: "AAAA", at: AT, nonce: NONCE })).toBe("key: not a raw P-256 key");
  });

  test("what he typed: some text, at most the cap, an optional one-line title", () => {
    expect(saidProblem({ about: null, text: "hi" })).toBeNull();
    expect(saidProblem({ about: null, text: "  " })).toBe("text: empty");
    expect(saidProblem({ about: null, text: "x".repeat(TEXT_MAX + 1) })).toBe(`text: over ${TEXT_MAX} characters`);
    expect(saidProblem({ about: "a\nb", text: "hi" })).toBe("about: not an item title");
    expect(saidProblem({ about: "", text: "hi" })).toBe("about: not an item title");
    expect(saidProblem({ text: "hi" })).toBe("not exactly about and text");
  });
});

describe("the thread", () => {
  const entry = (over: Partial<Entry> = {}): Entry => ({ id: ID, from: "cain", at: AT, about: null, text: "Done: I called them.", nonce: null, key: newContentKey(), ...over });

  test("an entry opens on each device it was sealed for, and only there", async () => {
    const home = await pi();
    const a = await makeBoxPair();
    const b = await makeBoxPair();
    const c = await makeBoxPair();
    const s = await sealEntry(home.pair.privateKey, entry(), { [DEV]: await rawOf(a.publicKey), [DEV2]: await rawOf(b.publicKey) });
    expect(Object.keys(s.keys).sort()).toEqual([DEV, DEV2].sort());
    expect(JSON.stringify(s)).not.toContain("called");
    const want = { id: ID, at: AT, from: "cain", about: null, text: "Done: I called them.", nonce: null, got: null };
    expect(await openEntry(a.privateKey, home.raw, DEV, s)).toEqual(want);
    expect(await openEntry(b.privateKey, home.raw, DEV2, s)).toEqual(want);
    expect(await openEntry(c.privateKey, home.raw, DEV, s)).toBeNull(); // another key under this device's id
    expect(await openEntry(a.privateKey, home.raw, "1111111111111111", s)).toBeNull(); // no key for that id
  });

  test("his own entry carries his message's nonce, sealed, so the device that sent it sees it arrived", async () => {
    const home = await pi();
    const a = await makeBoxPair();
    const s = await sealEntry(home.pair.privateKey, entry({ from: "you", about: "Fence", text: "hi", nonce: NONCE }), { [DEV]: await rawOf(a.publicKey) });
    expect(JSON.stringify(s)).not.toContain(NONCE);
    expect((await openEntry(a.privateKey, home.raw, DEV, s))?.nonce).toBe(NONCE);
  });

  test("his own entry says whether Cain has it, sealed, the same on every device; Cain's says nothing", async () => {
    const home = await pi();
    const a = await makeBoxPair();
    for (const [over, got] of [[{ from: "you" }, false], [{ from: "you", got: true }, true], [{ from: "cain", got: true }, null]] as [Partial<Entry>, boolean | null][]) {
      const s = await sealEntry(home.pair.privateKey, entry(over), { [DEV]: await rawOf(a.publicKey) });
      expect((await openEntry(a.privateKey, home.raw, DEV, s))?.got).toBe(got);
    }
  });

  test("his own entry, Cain's session having had it with no answer threaded to it, says so (late); only his, only once got", async () => {
    const home = await pi();
    const a = await makeBoxPair();
    const box = { [DEV]: await rawOf(a.publicKey) };
    const open = async (over: Partial<Entry>) => openEntry(a.privateKey, home.raw, DEV, await sealEntry(home.pair.privateKey, entry(over), box));
    expect(await open({ from: "you", nonce: NONCE, got: true, late: true })).toMatchObject({ got: true, late: true });
    for (const over of [{ from: "you", nonce: NONCE, got: true }, { from: "you", nonce: NONCE, got: true, late: false }, { from: "you", nonce: NONCE, late: true }, { from: "cain", got: true, late: true }] as Partial<Entry>[])
      expect((await open(over))?.late).toBeUndefined();
    // An entry that never was late seals its body exactly as before.
    expect(Object.keys(entryBody(entry({ from: "you", nonce: NONCE, got: true })))).toEqual(["from", "about", "text", "nonce", "got"]);
    expect(lateOf({ from: "you", got: true, late: true })).toBe(true);
    expect(lateOf({ from: "you", got: false, late: true })).toBe(false);
  });

  test("an offer is sealed with Cain's entry and opens whole; one that isn't an offer, or on his entry, is never shown", async () => {
    const home = await pi();
    const a = await makeBoxPair();
    const box = { [DEV]: await rawOf(a.publicKey) };
    const offer = { kind: "change", id: "n0nce_1-A", strings: ["Add Dentist, today", 'Exactly: add "Dentist" on Gmail', "Answers: Do it / Not now"], answers: { do: "Do it", not: "Not now" } };
    const open = async (over: Partial<Entry>) => openEntry(a.privateKey, home.raw, DEV, await sealEntry(home.pair.privateKey, entry(over), box));
    expect((await open({ offer }))?.offer).toEqual(offer);
    expect(offerProblem(offer)).toBeNull();
    // Read out part by part: what comes back is a copy with only the four parts, and nothing that isn't an offer.
    expect([offerOf({ ...offer }), offerOf({ ...offer }) === offer, offerOf({ ...offer, answers: { do: 1 } }), offerOf("x"), offerOf(null)]).toEqual([offer, false, null, null, null]);
    // His own entry never carries one, and an entry without one seals exactly as before.
    expect((await open({ from: "you", nonce: NONCE, offer }))?.offer).toBeUndefined();
    expect(Object.keys(entryBody(entry()))).toEqual(["from", "about", "text", "nonce", "got"]);
    for (const bad of [{ ...offer, strings: [] }, { ...offer, strings: [1] }, { ...offer, answers: {} }, { ...offer, answers: { Do: "Do it" } }, { ...offer, answers: { do: "" } },
      { ...offer, id: "a b" }, { ...offer, kind: "Change" }, { ...offer, more: 1 }, { kind: offer.kind, id: offer.id, strings: offer.strings }])
      expect([offerProblem(bad) !== null, await open({ offer: bad as never })]).toEqual([true, null]);
  });

  test("a key moved to another device, or another entry, or a changed id or time, doesn't open", async () => {
    const home = await pi();
    const a = await makeBoxPair();
    const b = await makeBoxPair();
    const boxes = { [DEV]: await rawOf(a.publicKey), [DEV2]: await rawOf(b.publicKey) };
    const s = await sealEntry(home.pair.privateKey, entry(), boxes);
    expect(await openEntry(b.privateKey, home.raw, DEV2, { ...s, keys: { [DEV2]: s.keys[DEV] } })).toBeNull();
    expect(await openEntry(a.privateKey, home.raw, DEV, { ...s, at: "2026-12-09T15:00:01.000Z" })).toBeNull();
    const t = await sealEntry(home.pair.privateKey, entry({ id: "1449000000000000002" }), boxes);
    expect(await openEntry(a.privateKey, home.raw, DEV, { ...s, keys: t.keys })).toBeNull();
    expect(await openEntry(a.privateKey, home.raw, DEV, { ...t, id: ID })).toBeNull();
    const other = await pi();
    expect(await openEntry(a.privateKey, other.raw, DEV, s)).toBeNull(); // another inbox key than the one that sealed it
  });

  test("talk's shape: inbox and thread, entries oldest first, no repeats, at most the caps", async () => {
    const home = await pi();
    const a = await makeBoxPair();
    const boxes = { [DEV]: await rawOf(a.publicKey) };
    const s1 = await sealEntry(home.pair.privateKey, entry({ from: "you" }), boxes);
    const s2 = await sealEntry(home.pair.privateKey, entry({ id: "1449000000000000002", at: "2026-12-09T15:01:00.000Z" }), boxes);
    expect(talkProblem({ inbox: home.raw, thread: [s1, s2] })).toBeNull();
    expect(talkProblem({ inbox: home.raw, thread: [] })).toBeNull();
    expect(talkProblem({ inbox: home.raw, thread: [s2, s1] })).toBe("talk.thread: not oldest first");
    expect(talkProblem({ inbox: home.raw, thread: [s1, s1] })).toBe("talk.thread: an entry twice");
    expect(talkProblem({ inbox: "AAAA", thread: [] })).toBe("talk.inbox: not a raw P-256 key");
    expect(talkProblem({ inbox: home.raw, thread: [{ ...s1, keys: { notadevice: s1.keys[DEV] } }] })).toBe("talk.thread: keys: not keyed by device id");
    expect(talkProblem({ inbox: home.raw, thread: [{ ...s1, id: "12" }] })).toBe("talk.thread: id: not a Discord message id");
    expect(talkProblem({ inbox: home.raw, thread: [], more: 1 })).toBe("talk: not exactly inbox and thread");
  });
});

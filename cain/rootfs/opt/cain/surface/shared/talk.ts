// Talking to Cain on the site (Cain 0.29.0, org/projects/surface/talk-on-site-spec.md): what a device seals and
// signs when he sends a message, what the Pi seals for the thread the site shows, and the shape checks both
// sides make. Plain TypeScript over WebCrypto, shared by the app (browser), the Worker and the Pi (Bun).
//
// Keys:
// - device box key: ECDH P-256, made in the browser with its private half non-extractable, kept beside the
//   device key. Its public half rides inside envelopes the device key signs, so the key his Add it tap pinned
//   vouches for it.
// - Pi inbox key: ECDH P-256, made once by the link; its public half is in the signed snapshot (talk.inbox).
// Sealing: ECDH gives 32 bytes, HKDF-SHA-256 (a per-use salt, a fixed info) gives an AES-256-GCM key, and the
// associated data binds the sealed bytes to the envelope or entry they sit in. Cloudflare holds only sealed bytes.
import { canonical, fromBase64, isIsoTime, isPlainObject, toBase64 } from "./canonical";
import { isDeviceId, isNonce } from "./v6";

export const TALK_V = 1;
export const PURPOSE_MESSAGE = "heycain-message";
export const PURPOSE_BOX = "heycain-box";
export const TEXT_MAX = 1800; // characters (code points) of one message: a Discord message holds 2000, the link adds a lead
export const ABOUT_MAX = 80;
export const ENTRY_TEXT_MAX = 3000; // one entry is one Discord message (at most 2000 characters), so nothing is ever cut
export const THREAD_MAX = 40;
export const THREAD_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const KEYS_MAX = 10; // one per device, as DEVICES_MAX
const INFO_MESSAGE = "heycain-message v1";
const INFO_TALK = "heycain-talk v1";
const IV_BYTES = 12;
const RAW_KEY_BYTES = 65;

export interface Message {
  v: typeof TALK_V;
  purpose: typeof PURPOSE_MESSAGE;
  device: string; // the device id (answer.ts deviceIdOf)
  box: string; // base64 of the device's raw box public key (65 bytes)
  iv: string; // base64, 12 bytes
  ct: string; // base64: AES-GCM of canonical {about, text}
  at: string; // the device clock, ISO
  nonce: string; // 16 random bytes, hex
  said?: string; // saidDigest of the words sealed in ct, so the signature covers them; a page from before sends none
}
export const MESSAGE_FIELDS = ["v", "purpose", "device", "box", "iv", "ct", "at", "nonce"] as const;
const MESSAGE_FIELDS_SAID = [...MESSAGE_FIELDS, "said"] as const;

export interface BoxNote {
  v: typeof TALK_V;
  purpose: typeof PURPOSE_BOX;
  device: string;
  key: string; // base64 of the raw box public key
  at: string;
  nonce: string;
}
export const BOX_FIELDS = ["v", "purpose", "device", "key", "at", "nonce"] as const;

export interface Said {
  about: string | null;
  text: string;
  salt?: string; // 32 random bytes, hex, sealed beside the words: what keeps their signed digest from being guessed
  // Only on his tap on an invitation's Yes, Maybe or No: the link hands it to the calendar App and never to Cain's session.
  // Sealed beside his words and only ever with a salt. It says where the message goes and nothing more: the App
  // takes it only when its one-time id is the tap's own (harness invites.py tap_id) and the words are the signed ones.
  tap?: "invitation";
}

// One thread entry as the Pi keeps it (/data/link/talk.json), never sent anywhere as is.
export interface Entry {
  id: string; // the Discord message id: his site message as the link posted it, or Cain's answer
  from: "you" | "cain";
  at: string;
  about: string | null;
  text: string;
  nonce: string | null; // his message's nonce (so the site that sent it sees it arrived); null for Cain's
  key: string; // base64 of 32 random bytes: this entry's content key
  got?: boolean; // his: Cain's session took it (the broker's receipt); until then it waits at home
  // his (Cain 0.30.0, review round 1): Cain's session has had it 10 minutes and no answer is threaded to it, so Cain was
  // reminded; cleared once an answer joins. Sealed only when true.
  late?: boolean;
}

// One thread entry as it goes into site.json and the signed snapshot.
export interface SealedEntry {
  id: string;
  at: string;
  iv: string;
  ct: string; // AES-GCM of canonical {from, about, text, nonce, got}, and late when it is true, under the content key; associated data canonical {at, id}
  keys: Record<string, { iv: string; wrapped: string }>; // device id -> the content key sealed for that device
}
export const SEALED_FIELDS = ["id", "at", "iv", "ct", "keys"] as const;
export const WRAP_FIELDS = ["iv", "wrapped"] as const;

export interface Talk {
  inbox: string; // base64 of the Pi's raw inbox public key
  thread: SealedEntry[]; // oldest first, at most THREAD_MAX
}
export const TALK_FIELDS = ["inbox", "thread"] as const;

// --- shapes ---------------------------------------------------------------------------------------

function exactly(o: Record<string, unknown>, fields: readonly string[]): boolean {
  const keys = Object.keys(o);
  return keys.length === fields.length && keys.every((k) => fields.includes(k));
}
const isB64 = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && /^[A-Za-z0-9+/]+={0,2}$/.test(v);
const b64Bytes = (v: unknown, n: number): boolean => {
  if (!isB64(v, Math.ceil(n / 3) * 4)) return false;
  try {
    return fromBase64(v).length === n;
  } catch {
    return false;
  }
};
const isRawKey = (v: unknown) => b64Bytes(v, RAW_KEY_BYTES);
const isIv = (v: unknown) => b64Bytes(v, IV_BYTES);
export const isMessageId = (v: unknown): v is string => typeof v === "string" && /^[1-9]\d{16,19}$/.test(v);
// Sealed text: AES-GCM adds 16 bytes; a code point is at most 4 UTF-8 bytes; canonical JSON escapes add a little.
const ctMax = (chars: number) => Math.ceil(((chars * 4 + 200) * 1.1 + 16) / 3) * 4;

const isDigest = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

export function messageProblem(m: unknown): string | null {
  if (!isPlainObject(m) || !(exactly(m, MESSAGE_FIELDS) || exactly(m, MESSAGE_FIELDS_SAID))) return "not exactly a message's fields";
  if ("said" in m && !isDigest(m.said)) return "said: not 64 hex digits";
  if (m.v !== TALK_V || m.purpose !== PURPOSE_MESSAGE) return "not a version 1 message";
  if (!isDeviceId(m.device)) return "device: not a device id";
  if (!isRawKey(m.box)) return "box: not a raw P-256 key";
  if (!isIv(m.iv)) return "iv: not 12 bytes";
  if (!isB64(m.ct, ctMax(TEXT_MAX + ABOUT_MAX))) return "ct: not sealed text of a message's size";
  if (!isIsoTime(m.at)) return "at: not a time";
  if (!isNonce(m.nonce)) return "nonce: not 32 hex digits";
  return null;
}

export function boxProblem(b: unknown): string | null {
  if (!isPlainObject(b) || !exactly(b, BOX_FIELDS)) return "not exactly a box note's fields";
  if (b.v !== TALK_V || b.purpose !== PURPOSE_BOX) return "not a version 1 box note";
  if (!isDeviceId(b.device)) return "device: not a device id";
  if (!isRawKey(b.key)) return "key: not a raw P-256 key";
  if (!isIsoTime(b.at)) return "at: not a time";
  if (!isNonce(b.nonce)) return "nonce: not 32 hex digits";
  return null;
}

export function sealedEntryProblem(e: unknown): string | null {
  if (!isPlainObject(e) || !exactly(e, SEALED_FIELDS)) return "not exactly a thread entry's fields";
  if (!isMessageId(e.id)) return "id: not a Discord message id";
  if (!isIsoTime(e.at)) return "at: not a time";
  if (!isIv(e.iv)) return "iv: not 12 bytes";
  if (!isB64(e.ct, ctMax(ENTRY_TEXT_MAX + ABOUT_MAX))) return "ct: not sealed text of an entry's size";
  const k = e.keys;
  if (!isPlainObject(k) || Object.keys(k).length > KEYS_MAX) return `keys: not at most ${KEYS_MAX} devices`;
  for (const [dev, w] of Object.entries(k)) {
    if (!isDeviceId(dev)) return "keys: not keyed by device id";
    if (!isPlainObject(w) || !exactly(w, WRAP_FIELDS) || !isIv(w.iv) || !b64Bytes(w.wrapped, 48)) return "keys: not a sealed content key";
  }
  return null;
}

export function talkProblem(t: unknown): string | null {
  if (!isPlainObject(t) || !exactly(t, TALK_FIELDS)) return "talk: not exactly inbox and thread";
  if (!isRawKey(t.inbox)) return "talk.inbox: not a raw P-256 key";
  if (!Array.isArray(t.thread) || t.thread.length > THREAD_MAX) return `talk.thread: not at most ${THREAD_MAX} entries`;
  const ids = new Set<string>();
  let last = "";
  for (const e of t.thread) {
    const p = sealedEntryProblem(e);
    if (p) return "talk.thread: " + p;
    const x = e as SealedEntry;
    if (ids.has(x.id)) return "talk.thread: an entry twice";
    if (x.at < last) return "talk.thread: not oldest first";
    ids.add(x.id);
    last = x.at;
  }
  return null;
}

// What he typed, checked before sealing (the app) and after opening (the Pi).
export function saidProblem(s: unknown, max = TEXT_MAX): string | null {
  if (!isPlainObject(s) || !(exactly(s, ["about", "text"]) || exactly(s, ["about", "text", "salt"]) || exactly(s, ["about", "text", "salt", "tap"]))) return "not exactly about and text";
  if ("salt" in s && !isDigest(s.salt)) return "salt: not 64 hex digits";
  if ("tap" in s && s.tap !== "invitation") return "tap: not one this knows";
  if (s.about !== null && (typeof s.about !== "string" || !s.about.trim() || Array.from(s.about).length > ABOUT_MAX || /[\r\n]/.test(s.about)))
    return "about: not an item title";
  if (typeof s.text !== "string" || !s.text.trim()) return "text: empty";
  if (Array.from(s.text).length > max) return `text: over ${max} characters`;
  return null;
}

// --- bytes ----------------------------------------------------------------------------------------

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });
const own = (bytes: Uint8Array) => new Uint8Array(bytes);
const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;

export const messageBytes = (m: Message): Uint8Array => enc.encode(canonical(m));
export const boxBytes = (b: BoxNote): Uint8Array => enc.encode(canonical(b));
const messageAad = (m: Pick<Message, "v" | "purpose" | "device" | "box" | "at" | "nonce">) =>
  enc.encode(canonical({ v: m.v, purpose: m.purpose, device: m.device, box: m.box, at: m.at, nonce: m.nonce }));
const hexBytes = (h: string) => new Uint8Array((h.match(/../g) ?? []).map((b) => parseInt(b, 16)));

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

// A new box key pair: the private half can derive but never be read out.
export async function makeBoxPair(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(ECDH, false, ["deriveBits"])) as CryptoKeyPair;
}
export async function rawOf(pub: CryptoKey): Promise<string> {
  return toBase64(new Uint8Array(await crypto.subtle.exportKey("raw", pub)));
}
async function publicOf(rawB64: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", own(fromBase64(rawB64)), ECDH, true, []);
}

// The AES-GCM key one side's private half and the other's public half agree on, for one salt and purpose.
async function agreed(priv: CryptoKey, otherRaw: string, salt: Uint8Array, info: string): Promise<CryptoKey> {
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: await publicOf(otherRaw) }, priv, 256);
  const hk = await crypto.subtle.importKey("raw", bits, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: own(salt), info: own(enc.encode(info)) },
    hk,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function sealWith(key: CryptoKey, plain: Uint8Array, aad: Uint8Array): Promise<{ iv: string; ct: string }> {
  const iv = randomBytes(IV_BYTES);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: own(iv), additionalData: own(aad) }, key, own(plain)));
  return { iv: toBase64(iv), ct: toBase64(ct) };
}
async function openWith(key: CryptoKey, iv: string, ct: string, aad: Uint8Array): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: own(fromBase64(iv)), additionalData: own(aad) }, key, own(fromBase64(ct))));
  } catch {
    return null;
  }
}
function jsonOf(bytes: Uint8Array | null): unknown {
  if (!bytes) return null;
  try {
    return JSON.parse(dec.decode(bytes));
  } catch {
    return null;
  }
}

// --- the message (device to Pi) -------------------------------------------------------------------

// What a device signs for its words, the one place its bytes are set (the calendar App's site_words.said_digest
// makes the same; both are tested against tests/fixtures/site-said-vectors.json): the SHA-256, in hex, of the
// lead, the salt's 32 bytes, one byte saying whether there is an about, then about and the text, each as UTF-8
// behind its length in 4 bytes, most significant first. The salt is sealed with the words, so whoever carries the
// message can't guess short words from the digest.
export async function saidDigest(salt: string, about: string | null, text: string): Promise<string> {
  const len = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const a = enc.encode(about ?? ""), t = enc.encode(text);
  const parts = [enc.encode("heycain-said v1\n"), hexBytes(salt), new Uint8Array([about === null ? 0 : 1]), len(a.length), a, len(t.length), t];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", all)), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Seals what he typed for the Pi. The caller signs messageBytes(m) with the device key. With `salt` (32 random
// bytes, hex) the words are signed too: the salt is sealed beside them and their digest goes in the message.
export async function sealMessage(
  box: CryptoKeyPair,
  device: string,
  inbox: string,
  said: Said,
  at: string,
  nonce: string,
  salt?: string,
): Promise<Message> {
  if (said.tap && !salt) throw new Error("a tap is sealed only with a salt, so its words are signed");
  const head = { v: TALK_V, purpose: PURPOSE_MESSAGE, device, box: await rawOf(box.publicKey), at, nonce } as const;
  const key = await agreed(box.privateKey, inbox, hexBytes(nonce), INFO_MESSAGE);
  const words = salt ? { about: said.about, text: said.text, salt, ...(said.tap ? { tap: said.tap } : {}) } : { about: said.about, text: said.text };
  const { iv, ct } = await sealWith(key, enc.encode(canonical(words)), messageAad(head));
  return salt ? { ...head, iv, ct, said: await saidDigest(salt, said.about, said.text) } : { ...head, iv, ct };
}

// Opens a message with the Pi's inbox private half: what he typed, or null when it doesn't open, isn't his
// words' shape, or carries a digest its words don't hash to (or a salt with no digest). Call only after its
// signature checked out.
export async function openMessage(inboxPriv: CryptoKey, m: Message): Promise<Said | null> {
  try {
    const key = await agreed(inboxPriv, m.box, hexBytes(m.nonce), INFO_MESSAGE);
    const said = jsonOf(await openWith(key, m.iv, m.ct, messageAad(m)));
    if (saidProblem(said)) return null;
    const s = said as Said;
    if ((m.said === undefined) !== (s.salt === undefined)) return null;
    if (s.salt !== undefined && (await saidDigest(s.salt, s.about, s.text)) !== m.said) return null;
    return s;
  } catch {
    return null;
  }
}

// --- the thread (Pi to devices) -------------------------------------------------------------------

const entryAad = (id: string, at: string) => enc.encode(canonical({ id, at }));
const wrapAad = (id: string, device: string) => enc.encode(canonical({ id, device }));

export const newContentKey = (): string => toBase64(randomBytes(32));
// What an entry says of its way to Cain: true or false for his, null for Cain's own.
export const gotOf = (e: Pick<Entry, "from" | "got">): boolean | null => (e.from === "you" ? e.got === true : null);
// Whether his entry says no answer is threaded to it yet (Cain reminded): only his, only once Cain's session has it.
export const lateOf = (e: Pick<Entry, "from" | "got" | "late">): boolean => e.from === "you" && e.got === true && e.late === true;
// The sealed body: late only when true, so an entry that never was late seals as before.
export const entryBody = (e: Entry) => ({ from: e.from, about: e.about, text: e.text, nonce: e.nonce, got: gotOf(e), ...(lateOf(e) ? { late: true } : {}) });

// Seals one entry once under its content key, and the content key for each device box key the Pi knows.
export async function sealEntry(inboxPriv: CryptoKey, e: Entry, boxes: Record<string, string>): Promise<SealedEntry> {
  const ck = await crypto.subtle.importKey("raw", own(fromBase64(e.key)), "AES-GCM", false, ["encrypt"]);
  const { iv, ct } = await sealWith(ck, enc.encode(canonical(entryBody(e))), entryAad(e.id, e.at));
  const keys: SealedEntry["keys"] = {};
  for (const device of Object.keys(boxes).sort().slice(0, KEYS_MAX)) {
    const wk = await agreed(inboxPriv, boxes[device], enc.encode(e.id), INFO_TALK);
    const w = await sealWith(wk, fromBase64(e.key), wrapAad(e.id, device));
    keys[device] = { iv: w.iv, wrapped: w.ct };
  }
  return { id: e.id, at: e.at, iv, ct, keys };
}

export interface Opened {
  id: string;
  at: string;
  from: "you" | "cain";
  about: string | null;
  text: string;
  nonce: string | null;
  got: boolean | null; // his: whether Cain's session has it; null for Cain's
  late?: true; // his: no answer threaded to it yet, Cain reminded (present only when so)
}

// Opens one entry on a device, or null when it has no key for this device or doesn't open.
export async function openEntry(boxPriv: CryptoKey, inbox: string, device: string, s: SealedEntry): Promise<Opened | null> {
  try {
    const w = s.keys[device];
    if (!w) return null;
    const wk = await agreed(boxPriv, inbox, enc.encode(s.id), INFO_TALK);
    const raw = await openWith(wk, w.iv, w.wrapped, wrapAad(s.id, device));
    if (!raw || raw.length !== 32) return null;
    const ck = await crypto.subtle.importKey("raw", own(raw), "AES-GCM", false, ["decrypt"]);
    const body = jsonOf(await openWith(ck, s.iv, s.ct, entryAad(s.id, s.at)));
    const late = isPlainObject(body) && Object.hasOwn(body, "late");
    if (!isPlainObject(body) || !exactly(body, late ? ["from", "about", "text", "nonce", "got", "late"] : ["from", "about", "text", "nonce", "got"]) || (body.from !== "you" && body.from !== "cain")) return null;
    if (late && (body.late !== true || body.from !== "you" || body.got !== true)) return null;
    if (saidProblem({ about: body.about, text: body.text }, ENTRY_TEXT_MAX)) return null;
    if (body.nonce !== null && !isNonce(body.nonce)) return null;
    if (body.from === "you" ? typeof body.got !== "boolean" : body.got !== null) return null;
    return { id: s.id, at: s.at, from: body.from, about: body.about as string | null, text: body.text as string, nonce: body.nonce as string | null, got: body.got as boolean | null, ...(late ? { late: true as const } : {}) };
  } catch {
    return null;
  }
}

// For the calendar parcel (calendar.ts), sealed the same way.
export { agreed, b64Bytes, enc, exactly, isB64, isIv, jsonOf, openWith, own, sealWith };

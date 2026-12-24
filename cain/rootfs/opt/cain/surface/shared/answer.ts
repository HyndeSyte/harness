// Answering a card from the site (org/projects/surface/answer-on-site-spec.md): the bytes a device signs,
// the envelopes the site posts and the Worker queues, and the checks the Pi makes. Plain TypeScript over
// WebCrypto and TextEncoder, so the app (browser), the Worker and the Pi (Bun) share one copy.
//
// Keys:
// - device key: ECDSA P-256, made in the browser non-extractable, kept in IndexedDB. Signs ordinary answers,
//   batches and the enrollment. Its id is the first 16 hex digits of the SHA-256 of its raw public key.
// - passkey: a WebAuthn platform credential on RP_ID with user verification, ES256. A strong answer carries both:
//   the passkey's assertion, its challenge the SHA-256 of the answer's bytes, and the device key's signature over
//   the answer and that assertion together under a purpose of their own (strongBytes), so a strong answer with its
//   passkey part taken off is never a signed ordinary one. A passkey may be synced, so alone it never says which device.
// The Worker only checks shapes (envelopeProblem). Only the Pi judges, and only a key he confirmed in Discord
// (the enrollment card, matched by enrollCode) may answer.
import { canonical, fromBase64, hex, isIsoTime, isLine, isPlainObject, toBase64 } from "./canonical";
import { isSnowflake } from "./v5";
import { boxProblem, type BoxNote, type Message, messageProblem } from "./talk";
import { CHOICES_MAX, isDeviceId, isNonce, isRev, LABEL_MAX } from "./v6";

export const ANSWER_V = 1;
export const PURPOSE_ANSWER = "heycain-answer";
export const PURPOSE_STRONG = "heycain-strong";
export const PURPOSE_ANSWERS = "heycain-answers";
export const PURPOSE_ENROLL = "heycain-enroll";
export const RP_ID = "heycain.com";
export const SITE_ORIGIN = "https://heycain.com";
export const BODY_MAX = 16 * 1024; // bytes of one POST body
export const BATCH_MAX = 20;
export const CLOCK_SKEW_MS = 10 * 60 * 1000; // an answer's `at` must be this close to the Pi's clock
export const NONCE_KEEP_MS = 8 * 24 * 60 * 60 * 1000;
export const DEVICE_LAPSE_MS = 120 * 24 * 60 * 60 * 1000;
export const COSE_ES256 = -7;

// The fixed words a device label is built from (the Pi builds "<browser> on <system>"; anything else is
// refused, so a label can carry nothing the site chose freely).
export const BROWSERS = ["Chrome", "Safari", "Edge", "Firefox", "a browser"] as const;
export const SYSTEMS = ["Windows", "Mac", "iPhone", "iPad", "Android", "Linux", "a device"] as const;
export const deviceLabel = (browser: string, system: string) => `${browser} on ${system}`;

export interface Answer {
  v: typeof ANSWER_V;
  purpose: typeof PURPOSE_ANSWER;
  card: string; // the Discord message id (offer.card)
  rev: string; // offer.rev as the site saw it
  choice: number; // the button's index in offer.choices
  label: string; // the button's text
  at: string; // the device clock, ISO
  nonce: string; // 16 random bytes, hex
  device: string; // the device id
}
export const ANSWER_FIELDS = ["v", "purpose", "card", "rev", "choice", "label", "at", "nonce", "device"] as const;

export interface Batch {
  v: typeof ANSWER_V;
  purpose: typeof PURPOSE_ANSWERS;
  device: string;
  answers: Answer[]; // each with its own nonce, each settled on its own; never a strong choice
}
export const BATCH_FIELDS = ["v", "purpose", "device", "answers"] as const;

export interface Enroll {
  v: typeof ANSWER_V;
  purpose: typeof PURPOSE_ENROLL;
  device_key: string; // base64 of the raw P-256 public key (65 bytes, uncompressed)
  passkey: { id: string; key: string; alg: typeof COSE_ES256 }; // credential id (base64url), SPKI public key (base64)
  browser: string; // one of BROWSERS
  system: string; // one of SYSTEMS
  at: string;
  nonce: string;
}
export const ENROLL_FIELDS = ["v", "purpose", "device_key", "passkey", "browser", "system", "at", "nonce"] as const;
export const PASSKEY_FIELDS = ["id", "key", "alg"] as const;

export interface Assertion {
  credential: string; // base64url credential id
  authenticator_data: string; // base64
  client_data: string; // base64 of clientDataJSON
  signature: string; // base64, ASN.1 DER ECDSA
}
export const ASSERTION_FIELDS = ["credential", "authenticator_data", "client_data", "signature"] as const;

// What the site posts (POST /answers or POST /devices) and the Worker queues as is.
export type Envelope =
  | { kind: "answer"; answer: Answer; sig: string } // ordinary: device key, base64 P1363 (r||s)
  | { kind: "strong"; answer: Answer; sig: string; assertion: Assertion } // strong: the passkey over the answer, the device key over both (strongBytes)
  | { kind: "batch"; batch: Batch; sig: string } // several ordinary answers, one device signature
  | { kind: "enroll"; enroll: Enroll; sig: string } // a new device, signed by its own device key
  | { kind: "message"; message: Message; sig: string } // what he typed, sealed for the Pi (talk.ts), signed by the device key
  | { kind: "box"; box: BoxNote; sig: string }; // a device's box key, so the Pi can seal the thread for it

// One entry of the Worker's queue as the Pi reads it (GET /answers?after=<seq>).
export interface QueueEntry {
  seq: number;
  received: string; // the Worker's clock, ISO
  body: Envelope;
}

// --- shapes ---------------------------------------------------------------------------------------

function exactly(o: Record<string, unknown>, fields: readonly string[]): boolean {
  const keys = Object.keys(o);
  return keys.length === fields.length && keys.every((k) => fields.includes(k));
}
const isB64 = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && /^[A-Za-z0-9+/]+={0,2}$/.test(v);
const isB64url = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max && /^[A-Za-z0-9_-]+$/.test(v);

export function answerProblem(a: unknown): string | null {
  if (!isPlainObject(a) || !exactly(a, ANSWER_FIELDS)) return "not exactly an answer's fields";
  if (a.v !== ANSWER_V || a.purpose !== PURPOSE_ANSWER) return "not a version 1 answer";
  if (!isSnowflake(a.card)) return "card: not a Discord message id";
  if (!isRev(a.rev)) return "rev: not 16 hex digits";
  if (typeof a.choice !== "number" || !Number.isSafeInteger(a.choice) || a.choice < 0 || a.choice >= CHOICES_MAX) return "choice: not a button index";
  if (!isLine(a.label, LABEL_MAX)) return "label: not a button's text";
  if (!isIsoTime(a.at)) return "at: not a time";
  if (!isNonce(a.nonce)) return "nonce: not 32 hex digits";
  if (!isDeviceId(a.device)) return "device: not a device id";
  return null;
}

export function assertionProblem(a: unknown): string | null {
  if (!isPlainObject(a) || !exactly(a, ASSERTION_FIELDS)) return "not exactly an assertion's fields";
  if (!isB64url(a.credential, 1400)) return "credential: not base64url";
  if (!isB64(a.authenticator_data, 2048) || !isB64(a.client_data, 4096) || !isB64(a.signature, 200)) return "not base64 parts";
  return null;
}

export function enrollProblem(e: unknown): string | null {
  if (!isPlainObject(e) || !exactly(e, ENROLL_FIELDS)) return "not exactly an enrollment's fields";
  if (e.v !== ANSWER_V || e.purpose !== PURPOSE_ENROLL) return "not a version 1 enrollment";
  if (!isB64(e.device_key, 100) || fromBase64(e.device_key).length !== 65) return "device_key: not a raw P-256 key";
  const p = e.passkey;
  if (!isPlainObject(p) || !exactly(p, PASSKEY_FIELDS)) return "passkey: not exactly a passkey's fields";
  if (!isB64url(p.id, 1400) || !isB64(p.key, 200) || p.alg !== COSE_ES256) return "passkey: not an ES256 credential";
  if (!(BROWSERS as readonly unknown[]).includes(e.browser) || !(SYSTEMS as readonly unknown[]).includes(e.system)) return "not a known browser and system";
  if (!isIsoTime(e.at)) return "at: not a time";
  if (!isNonce(e.nonce)) return "nonce: not 32 hex digits";
  return null;
}

// The whole posted body's shape, or the problem. The Worker refuses anything this refuses, and the Pi
// checks it again before anything else.
export function envelopeProblem(b: unknown): string | null {
  if (!isPlainObject(b)) return "not an object";
  switch (b.kind) {
    case "answer":
      if (!exactly(b, ["kind", "answer", "sig"])) return "not exactly an answer envelope";
      return answerProblem(b.answer) ?? (isB64(b.sig, 100) ? null : "sig: not base64");
    case "strong":
      if (!exactly(b, ["kind", "answer", "sig", "assertion"])) return "not exactly a strong envelope";
      return answerProblem(b.answer) ?? (isB64(b.sig, 100) ? assertionProblem(b.assertion) : "sig: not base64");
    case "batch": {
      if (!exactly(b, ["kind", "batch", "sig"])) return "not exactly a batch envelope";
      const t = b.batch;
      if (!isPlainObject(t) || !exactly(t, BATCH_FIELDS)) return "batch: not exactly a batch's fields";
      if (t.v !== ANSWER_V || t.purpose !== PURPOSE_ANSWERS || !isDeviceId(t.device)) return "batch: not a version 1 batch";
      if (!Array.isArray(t.answers) || t.answers.length < 2 || t.answers.length > BATCH_MAX) return `batch: not 2 to ${BATCH_MAX} answers`;
      const nonces = new Set<string>();
      for (const a of t.answers) {
        const p = answerProblem(a);
        if (p) return "batch: " + p;
        if ((a as Answer).device !== t.device) return "batch: an answer from another device";
        if (nonces.has((a as Answer).nonce)) return "batch: a nonce twice";
        nonces.add((a as Answer).nonce);
      }
      return isB64(b.sig, 100) ? null : "sig: not base64";
    }
    case "enroll":
      if (!exactly(b, ["kind", "enroll", "sig"])) return "not exactly an enrollment envelope";
      return enrollProblem(b.enroll) ?? (isB64(b.sig, 100) ? null : "sig: not base64");
    case "message":
      if (!exactly(b, ["kind", "message", "sig"])) return "not exactly a message envelope";
      return messageProblem(b.message) ?? (isB64(b.sig, 100) ? null : "sig: not base64");
    case "box":
      if (!exactly(b, ["kind", "box", "sig"])) return "not exactly a box envelope";
      return boxProblem(b.box) ?? (isB64(b.sig, 100) ? null : "sig: not base64");
    default:
      return "kind: not answer, strong, batch, enroll, message or box";
  }
}

// --- bytes ----------------------------------------------------------------------------------------

export const bytesOf = (v: Answer | Batch | Enroll): Uint8Array => new TextEncoder().encode(canonical(v));
// What the device key signs for a strong answer: the kind, the answer and the very assertion made for it.
export const strongBytes = (answer: Answer, assertion: Assertion): Uint8Array =>
  new TextEncoder().encode(canonical({ v: ANSWER_V, purpose: PURPOSE_STRONG, answer, assertion }));

// WebCrypto takes bytes over a plain ArrayBuffer (TypeScript 5.7 and later say so in the DOM types the app
// checks against); a copy is one, whatever the caller's bytes sit on. Nothing signed or checked changes.
const own = (bytes: Uint8Array) => new Uint8Array(bytes);

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", own(bytes)));
}

export async function deviceIdOf(rawDeviceKey: Uint8Array): Promise<string> {
  return hex((await sha256(rawDeviceKey)).slice(0, 8));
}

// The short code both the Discord enrollment card and the site's set-up screen show, so he can see the
// keys the Pi is about to pin are the ones this device made: six digits from the hash of both public keys.
export async function enrollCode(e: Pick<Enroll, "device_key" | "passkey">): Promise<string> {
  const d = await sha256(new TextEncoder().encode(canonical({ device_key: e.device_key, passkey: e.passkey })));
  const n = ((d[0] << 24) >>> 0) + (d[1] << 16) + (d[2] << 8) + d[3];
  const s = String(n % 1_000_000).padStart(6, "0");
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}

export function toBase64url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function fromBase64url(text: string): Uint8Array {
  const b = text.replace(/-/g, "+").replace(/_/g, "/");
  return fromBase64(b + "=".repeat((4 - (b.length % 4)) % 4));
}

// The WebAuthn challenge for a strong answer: the SHA-256 of its bytes.
export async function challengeOf(a: Answer): Promise<Uint8Array> {
  return sha256(bytesOf(a));
}

// --- device key -----------------------------------------------------------------------------------

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGN = { name: "ECDSA", hash: "SHA-256" } as const;

export async function signWithDevice(key: CryptoKey, bytes: Uint8Array): Promise<string> {
  return toBase64(new Uint8Array(await crypto.subtle.sign(SIGN, key, own(bytes))));
}

export async function verifyDeviceSig(rawDeviceKey: Uint8Array, bytes: Uint8Array, sigB64: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", own(rawDeviceKey), P256, false, ["verify"]);
    return await crypto.subtle.verify(SIGN, key, own(fromBase64(sigB64)), own(bytes));
  } catch {
    return false;
  }
}

// --- passkey --------------------------------------------------------------------------------------

// An ASN.1 DER ECDSA signature (what WebAuthn returns) as the 64-byte r||s WebCrypto verifies, or null.
export function derToP1363(der: Uint8Array): Uint8Array | null {
  let i = 0;
  if (der[i++] !== 0x30) return null;
  let len = der[i++];
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n !== 1) return null;
    len = der[i++];
  }
  if (i + len !== der.length) return null;
  const out = new Uint8Array(64);
  for (let part = 0; part < 2; part++) {
    if (der[i++] !== 0x02) return null;
    let n = der[i++];
    if (n < 1 || n > 33 || i + n > der.length) return null;
    let v = der.slice(i, i + n);
    i += n;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    if (v.length > 32) return null;
    out.set(v, part * 32 + (32 - v.length));
  }
  return i === der.length ? out : null;
}

export type AssertionVerdict = { ok: true; count: number } | { ok: false; why: string };

// A strong answer's assertion, checked the way the spec says: type webauthn.get, the challenge is this
// answer's, the origin is the site, the RP ID hash is RP_ID's, user present and verified, the signature
// verifies under the passkey's pinned public key (SPKI), and the sign count went up (a synced passkey reports 0
// every time, which passes while it has only ever reported 0; the passkey is never taken as device-bound).
export async function verifyAssertion(
  passkey: { id: string; key: string },
  answer: Answer,
  a: Assertion,
  lastCount: number,
): Promise<AssertionVerdict> {
  try {
    if (a.credential !== passkey.id) return { ok: false, why: "another passkey" };
    const clientBytes = fromBase64(a.client_data);
    const client = JSON.parse(new TextDecoder().decode(clientBytes)) as Record<string, unknown>;
    if (client.type !== "webauthn.get") return { ok: false, why: "not an assertion" };
    if (client.origin !== SITE_ORIGIN) return { ok: false, why: "another origin" };
    if (client.challenge !== toBase64url(await challengeOf(answer))) return { ok: false, why: "another answer's challenge" };
    const auth = fromBase64(a.authenticator_data);
    if (auth.length < 37) return { ok: false, why: "short authenticator data" };
    const rpHash = await sha256(new TextEncoder().encode(RP_ID));
    for (let i = 0; i < 32; i++) if (auth[i] !== rpHash[i]) return { ok: false, why: "another site's passkey" };
    const flags = auth[32];
    if (!(flags & 0x01) || !(flags & 0x04)) return { ok: false, why: "no Face ID or Windows Hello" };
    const count = ((auth[33] << 24) >>> 0) + (auth[34] << 16) + (auth[35] << 8) + auth[36];
    if (count === 0 ? lastCount !== 0 : count <= lastCount) return { ok: false, why: "a replayed passkey count" };
    const sig = derToP1363(fromBase64(a.signature));
    if (!sig) return { ok: false, why: "a malformed signature" };
    const signed = new Uint8Array(auth.length + 32);
    signed.set(auth, 0);
    signed.set(await sha256(clientBytes), auth.length);
    const key = await crypto.subtle.importKey("spki", own(fromBase64(passkey.key)), P256, false, ["verify"]);
    if (!(await crypto.subtle.verify(SIGN, key, own(sig), signed))) return { ok: false, why: "a signature that does not verify" };
    return { ok: true, count };
  } catch {
    return { ok: false, why: "a malformed assertion" };
  }
}

// The shared answer protocol (answer.ts) and snapshot version 6's shapes (v6.ts, canonical.ts).
import { describe, expect, test } from "bun:test";
import {
  type Answer,
  type Assertion,
  bytesOf,
  challengeOf,
  deviceIdOf,
  derToP1363,
  type Enroll,
  enrollCode,
  envelopeProblem,
  RP_ID,
  signWithDevice,
  SITE_ORIGIN,
  strongBytes,
  toBase64url,
  verifyAssertion,
  verifyDeviceSig,
} from "./answer";
import { answersProblem, devicesProblem, offerProblem, pendingProblem, READ_VERSIONS, toBase64, waitingProblem } from "./canonical";

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
const CARD = "1234567890123456789";
const LINK = `https://discord.com/channels/@me/111111111111111111/${CARD}`;

async function device() {
  const pair = (await crypto.subtle.generateKey(P256, false, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { pair, raw, id: await deviceIdOf(raw) };
}
const answer = (dev: string, over: Partial<Answer> = {}): Answer => ({
  v: 1, purpose: "heycain-answer", card: CARD, rev: "0123456789abcdef", choice: 0, label: "Yes",
  at: "2026-12-07T10:00:00.000Z", nonce: "ab".repeat(16), device: dev, ...over,
});

// WebCrypto signs r||s; a passkey returns DER. Encode one, as an authenticator would.
function toDer(p1363: Uint8Array): Uint8Array {
  const int = (v: Uint8Array) => {
    let i = 0;
    while (i < v.length - 1 && v[i] === 0) i++;
    let b = v.slice(i);
    if (b[0] & 0x80) b = new Uint8Array([0, ...b]);
    return [0x02, b.length, ...b];
  };
  const body = [...int(p1363.slice(0, 32)), ...int(p1363.slice(32))];
  return new Uint8Array([0x30, body.length, ...body]);
}

async function assertionFor(pair: CryptoKeyPair, a: Answer, o: { origin?: string; flags?: number; count?: number; type?: string; rp?: string } = {}) {
  const client = new TextEncoder().encode(JSON.stringify({ type: o.type ?? "webauthn.get", challenge: toBase64url(await challengeOf(a)), origin: o.origin ?? SITE_ORIGIN }));
  const rp = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(o.rp ?? RP_ID)));
  const n = o.count ?? 0;
  const auth = new Uint8Array([...rp, o.flags ?? 0x05, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
  const ch = new Uint8Array(await crypto.subtle.digest("SHA-256", client));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new Uint8Array([...auth, ...ch])));
  return { credential: "cred-1", authenticator_data: toBase64(auth), client_data: toBase64(client), signature: toBase64(toDer(sig)) } satisfies Assertion;
}

describe("answer envelopes", () => {
  test("an ordinary answer signed by the device verifies, and any change breaks it", async () => {
    const d = await device();
    const a = answer(d.id);
    const sig = await signWithDevice(d.pair.privateKey, bytesOf(a));
    expect(envelopeProblem({ kind: "answer", answer: a, sig })).toBeNull();
    expect(await verifyDeviceSig(d.raw, bytesOf(a), sig)).toBe(true);
    expect(await verifyDeviceSig(d.raw, bytesOf({ ...a, choice: 1 }), sig)).toBe(false);
    expect(await verifyDeviceSig((await device()).raw, bytesOf(a), sig)).toBe(false);
  });

  test("shapes the Worker refuses", async () => {
    const d = await device();
    const a = answer(d.id);
    expect(envelopeProblem({ kind: "answer", answer: { ...a, extra: 1 }, sig: "AA==" })).not.toBeNull();
    expect(envelopeProblem({ kind: "answer", answer: { ...a, card: "12" }, sig: "AA==" })).not.toBeNull();
    expect(envelopeProblem({ kind: "answer", answer: { ...a, rev: "XYZ" }, sig: "AA==" })).not.toBeNull();
    expect(envelopeProblem({ kind: "answer", answer: { ...a, choice: 9 }, sig: "AA==" })).not.toBeNull();
    expect(envelopeProblem({ kind: "answer", answer: { ...a, at: "yesterday" }, sig: "AA==" })).not.toBeNull();
    expect(envelopeProblem({ kind: "nope" })).not.toBeNull();
    expect(envelopeProblem({ kind: "answer", answer: a, sig: "AA==", more: 1 })).not.toBeNull();
  });

  test("a batch carries its own nonce per answer, one device, and at least two", async () => {
    const d = await device();
    const answers = [answer(d.id), answer(d.id, { nonce: "cd".repeat(16), card: "1234567890123456780" })];
    const batch = { v: 1, purpose: "heycain-answers", device: d.id, answers };
    expect(envelopeProblem({ kind: "batch", batch, sig: "AA==" })).toBeNull();
    expect(envelopeProblem({ kind: "batch", batch: { ...batch, answers: [answers[0], answers[0]] }, sig: "AA==" })).toContain("nonce twice");
    expect(envelopeProblem({ kind: "batch", batch: { ...batch, answers: [answers[0]] }, sig: "AA==" })).not.toBeNull();
    expect(envelopeProblem({ kind: "batch", batch: { ...batch, answers: [answers[0], answer("ffffffffffffffff", { nonce: "ee".repeat(16) })] }, sig: "AA==" })).toContain("another device");
  });

  test("an enrollment takes only the fixed words, and both sides get the same code", async () => {
    const d = await device();
    const e: Enroll = {
      v: 1, purpose: "heycain-enroll", device_key: toBase64(d.raw), passkey: { id: "cred-1", key: toBase64(new Uint8Array(91)), alg: -7 },
      browser: "Chrome", system: "Windows", at: "2026-12-07T10:00:00.000Z", nonce: "12".repeat(16),
    };
    expect(envelopeProblem({ kind: "enroll", enroll: e, sig: "AA==" })).toBeNull();
    expect(envelopeProblem({ kind: "enroll", enroll: { ...e, browser: "<b>Evil</b>" }, sig: "AA==" })).not.toBeNull();
    const code = await enrollCode(e);
    expect(code).toMatch(/^\d{3} \d{3}$/);
    expect(await enrollCode({ device_key: e.device_key, passkey: e.passkey })).toBe(code);
    expect(await enrollCode({ ...e, passkey: { ...e.passkey, id: "cred-2" } })).not.toBe(code);
  });
});

describe("a strong envelope", () => {
  test("carries the device's signature and the passkey's assertion over one answer; neither may be missing", async () => {
    const d = await device(), pass = await device();
    const a = answer(d.id);
    const assertion = await assertionFor(pass.pair, a);
    const env = { kind: "strong", answer: a, sig: await signWithDevice(d.pair.privateKey, strongBytes(a, assertion)), assertion };
    expect(envelopeProblem(env)).toBeNull();
    const { sig: _s, ...noSig } = env;
    const { assertion: _a, ...noAssertion } = env;
    expect(envelopeProblem(noSig)).toBe("not exactly a strong envelope"); // the passkey alone, as before
    expect(envelopeProblem(noAssertion)).toBe("not exactly a strong envelope");
    for (const sig of ["", "not base64!", null, 7, "A".repeat(101)]) expect(envelopeProblem({ ...env, sig })).toBe("sig: not base64");
    expect(envelopeProblem({ ...env, assertion: { ...env.assertion, signature: "" } })).toBe("not base64 parts");
    expect(envelopeProblem({ ...env, more: 1 })).toBe("not exactly a strong envelope");
  });

  test("the device signs the kind, the answer and its assertion; an ordinary answer's bytes stay the answer alone", async () => {
    const d = await device(), pass = await device();
    const a = answer(d.id), assertion = await assertionFor(pass.pair, a);
    const sig = await signWithDevice(d.pair.privateKey, strongBytes(a, assertion));
    expect(await verifyDeviceSig(d.raw, strongBytes(a, assertion), sig)).toBe(true);
    expect(await verifyDeviceSig(d.raw, bytesOf(a), sig)).toBe(false);
    expect(await verifyDeviceSig(d.raw, strongBytes({ ...a, choice: 1 }, assertion), sig)).toBe(false);
    expect(await verifyDeviceSig(d.raw, strongBytes(a, await assertionFor(pass.pair, a, { count: 1 })), sig)).toBe(false);
    expect(JSON.parse(new TextDecoder().decode(strongBytes(a, assertion)))).toEqual({ v: 1, purpose: "heycain-strong", answer: a, assertion });
    // What an installed App already checks for an ordinary answer, byte for byte.
    expect(new TextDecoder().decode(bytesOf(answer("0123456789abcdef")))).toBe(
      '{"at":"2026-12-07T10:00:00.000Z","card":"1234567890123456789","choice":0,"device":"0123456789abcdef","label":"Yes","nonce":"' + "ab".repeat(16) + '","purpose":"heycain-answer","rev":"0123456789abcdef","v":1}',
    );
  });
});

describe("passkey assertions", () => {
  test("a good assertion verifies, and each check refuses its own fault", async () => {
    const pair = (await crypto.subtle.generateKey(P256, true, ["sign", "verify"])) as CryptoKeyPair;
    const spki = toBase64(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey)));
    const pk = { id: "cred-1", key: spki };
    const a = answer("0123456789abcdef", { label: "Ship it" });
    expect(await verifyAssertion(pk, a, await assertionFor(pair, a), 0)).toEqual({ ok: true, count: 0 });
    expect(await verifyAssertion(pk, a, await assertionFor(pair, a, { count: 5 }), 4)).toEqual({ ok: true, count: 5 });
    expect((await verifyAssertion(pk, a, await assertionFor(pair, a, { count: 4 }), 4)).ok).toBe(false);
    expect((await verifyAssertion(pk, a, await assertionFor(pair, a, { count: 0 }), 4)).ok).toBe(false);
    expect((await verifyAssertion(pk, a, await assertionFor(pair, a, { flags: 0x01 }), 0)).ok).toBe(false); // no UV
    expect((await verifyAssertion(pk, a, await assertionFor(pair, a, { origin: "https://evil.example" }), 0)).ok).toBe(false);
    expect((await verifyAssertion(pk, a, await assertionFor(pair, a, { rp: "evil.example" }), 0)).ok).toBe(false);
    expect((await verifyAssertion(pk, a, await assertionFor(pair, a, { type: "webauthn.create" }), 0)).ok).toBe(false);
    expect((await verifyAssertion(pk, { ...a, choice: 1 }, await assertionFor(pair, a), 0)).ok).toBe(false); // another answer
    expect((await verifyAssertion({ ...pk, id: "cred-2" }, a, await assertionFor(pair, a), 0)).ok).toBe(false);
  });

  test("DER to r||s keeps short and padded integers", () => {
    const p = new Uint8Array(64);
    p[31] = 1;
    p[32] = 0x80;
    expect(derToP1363(toDer(p))).toEqual(p);
    expect(derToP1363(new Uint8Array([0x31, 0]))).toBeNull();
  });
});

describe("snapshot version 6 shapes", () => {
  test("readers take version 6", () => expect(READ_VERSIONS).toContain(6));

  test("an offer names the row's own message, 1 to 5 choices, no label twice", () => {
    const ok = { card: CARD, rev: "0123456789abcdef", choices: [{ label: "Yes", strong: false }, { label: "No", strong: false }] };
    expect(offerProblem(ok, LINK)).toBeNull();
    expect(offerProblem({ ...ok, card: "1234567890123456780" }, LINK)).not.toBeNull();
    expect(offerProblem({ ...ok, choices: [] }, LINK)).not.toBeNull();
    expect(offerProblem({ ...ok, choices: [ok.choices[0], ok.choices[0]] }, LINK)).not.toBeNull();
    const row = { text: "Move the dentist to Friday?", link: LINK, posted: "2026-12-07T10:00:00.000Z", item: null, offer: ok };
    expect(waitingProblem([row], [], 6)).toBeNull();
    expect(waitingProblem([{ ...row, offer: null }], [], 6)).toBeNull();
    expect(waitingProblem([row], [], 5)).not.toBeNull(); // version 5 rows have no offer
  });

  test("answers and devices", () => {
    expect(answersProblem([{ nonce: "ab".repeat(16), state: "applied", why: null }, { nonce: "cd".repeat(16), state: "refused", why: "The card changed" }])).toBeNull();
    expect(answersProblem([{ nonce: "ab".repeat(16), state: "applied", why: "x" }])).not.toBeNull();
    expect(answersProblem([{ nonce: "ab".repeat(16), state: "refused", why: null }])).not.toBeNull();
    expect(devicesProblem([{ id: "0123456789abcdef", label: "Chrome on Windows" }])).toBeNull();
    expect(devicesProblem([{ id: "0123456789abcdef", label: "Chrome on Windows", key: "x" }])).not.toBeNull();
    expect(pendingProblem(null)).toBeNull();
    expect(pendingProblem({ id: "0123456789abcdef", code: "123 456" })).toBeNull();
    expect(pendingProblem({ id: "0123456789abcdef", code: "123456" })).not.toBeNull();
    expect(pendingProblem({ id: "0123456789abcdef", code: "123 456", key: "x" })).not.toBeNull();
  });
});

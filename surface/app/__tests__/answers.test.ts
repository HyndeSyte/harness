import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  BATCH_MAX,
  BROWSERS,
  bytesOf,
  challengeOf,
  deviceIdOf,
  enrollCode,
  envelopeProblem,
  fromBase64url,
  RP_ID,
  SYSTEMS,
  verifyDeviceSig,
  type Envelope,
} from "../../shared/answer";
import { fromBase64, hex, toBase64 } from "../../shared/canonical";
import type { Offer } from "../../shared/v6";
import {
  ASK_MS,
  answerEnvelope,
  batchEnvelope,
  batchGroups,
  batchOf,
  browserOf,
  buildAnswer,
  challengeNow,
  ENROLL_OPEN_MS,
  ENROLL_TAKE_MS,
  enrollmentOf,
  gone,
  hurry,
  newNonce,
  PENDING_KEY,
  postEnvelope,
  readPending,
  rowStatus,
  statusOf,
  strongEnvelope,
  isComputer,
  systemOf,
  WRITE_HEADER,
  writePending,
  type Pending,
} from "../src/answers";
import { createOptions, getOptions, setUp, SetUpError, type StoredDevice } from "../src/device";
import { makeFixture } from "../src/dev/fixture";
import { check, signedBytesV4, toBoard, wellFormedV4, type Row } from "../src/snapshot";

// Answering from the site (org/projects/surface/answer-on-site-spec.md): the version 6 reader, the device's
// words, the answer and its signature, Clear these, the posts and each answer's line.

// A stand-in browser object (a passkey, a fetch call) read as the type the code takes.
const like = <T,>(v: unknown): T => v as T;
const DM = "100000000000000001";
const card = (n: number) => String(200000000000000000n + BigInt(n));
const link = (n: number) => `https://discord.com/channels/@me/${DM}/${card(n)}`;
const REV = "0123456789abcdef";
const offer = (n: number, choices: [string, boolean][]): Offer => ({ card: card(n), rev: REV, choices: choices.map(([label, strong]) => ({ label, strong })) });
const row = (n: number, o: Offer | null, posted = "2026-12-07T09:00:00.000Z"): Row => ({ text: `Question ${n}?`, link: link(n), posted, item: null, ...(o ? { offer: o } : {}) });

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;
async function device() {
  const pair = (await crypto.subtle.generateKey(P256, false, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  return { pair, raw, id: await deviceIdOf(raw) };
}

// --- the version 6 reader -----------------------------------------------------------------------

describe("version 6: the snapshot reader", () => {
  const key = ed.utils.randomSecretKey();
  const pubRaw = ed.getPublicKey(key);
  const keyId = hex(sha256(pubRaw)).slice(0, 16);
  const pub = `${keyId}:${toBase64(pubRaw)}`;
  const now = new Date("2026-12-07T10:00:00.000Z");
  const waiting = [
    { text: "Is the shed layout right?", link: link(2), posted: "2026-12-07T09:30:00.000Z", item: null, offer: offer(2, [["Yes", false], ["No", false]]) },
    { text: "A question waits in Discord", link: link(1), posted: "2026-12-07T09:00:00.000Z", item: null, offer: null },
  ];
  const answers = [
    { nonce: "a".repeat(32), state: "applied", why: null },
    { nonce: "b".repeat(32), state: "refused", why: "The card was already answered in Discord" },
  ];
  const devices = [{ id: "0123456789abcdef", label: "Safari on iPhone" }];
  function v6(over: Record<string, unknown> = {}) {
    const { sig: _s, mark: _m, ...base } = makeFixture(now);
    const s: Record<string, unknown> = { ...base, version: 6, key_id: keyId, waiting, waiting_more: 0, live: 3, answers, devices, pending: null, ...over };
    s.sig = toBase64(ed.sign(signedBytesV4(s), key));
    return s;
  }

  test("a signed version 6 verifies and loads: offers on their rows, the settled answers and the devices", () => {
    const r = check(v6(), pub);
    if (!r.ok) throw new Error(`did not load: ${r.reason}`);
    expect(r.board.waiting!.map((w) => w.offer?.choices.map((c) => c.label) ?? null)).toEqual([["Yes", "No"], null]);
    expect("offer" in r.board.waiting![1]).toBe(false);
    expect(r.board.answers).toEqual(answers);
    expect(r.board.devices).toEqual(devices);
    expect(r.board.enrolling).toBeNull();
    const w = check(v6({ pending: { id: "fedcba9876543210", code: "123 456" } }), pub);
    if (!w.ok) throw new Error(`did not load: ${w.reason}`);
    expect(w.board.enrolling).toEqual({ id: "fedcba9876543210", code: "123 456" });
  });

  test("a changed offer, answer or device no longer verifies", () => {
    const s = v6();
    const a = JSON.parse(JSON.stringify(s));
    a.waiting[0].offer.choices[0].label = "No way";
    const b = JSON.parse(JSON.stringify(s));
    b.answers[1].why = "Done";
    const c = JSON.parse(JSON.stringify(s));
    c.devices = [];
    // Review round 2: nor does another device's id in the pending enrollment, the swap a compromised Worker would try.
    const d = JSON.parse(JSON.stringify(v6({ pending: { id: "fedcba9876543210", code: "123 456" } })));
    d.pending.id = "0000000000000bad";
    for (const bad of [a, b, c, d]) expect(check(bad, pub)).toEqual({ ok: false, reason: "unverified" });
  });

  test("malformed version 6 shapes are refused even when signed: an offer for another card, an applied answer with a why, a device twice, a missing list", () => {
    const other = [{ ...waiting[0], offer: { ...waiting[0].offer!, card: card(9) } }, waiting[1]];
    const bads = [
      v6({ waiting: other }),
      v6({ answers: [{ nonce: "c".repeat(32), state: "applied", why: "x" }] }),
      v6({ devices: [devices[0], devices[0]] }),
      v6({ waiting: [{ ...waiting[0], offer: { ...waiting[0].offer!, choices: [] } }] }),
      v6({ answers: undefined }),
      v6({ pending: undefined }),
      v6({ pending: { id: "fedcba9876543210", code: "123456" } }),
      v6({ pending: { id: "fedcba9876543210", code: "123 456", key: "x" } }),
    ];
    for (const s of bads) {
      if (s.answers === undefined) delete s.answers;
      if (s.pending === undefined) delete s.pending;
      expect(wellFormedV4(s)).toBe(false);
      expect(check(s, pub).ok).toBe(false);
    }
  });

  test("a version 5 row has no offer and the board no answers or devices: rows stay links to Discord", () => {
    const b = toBoard({ made_at: now.toISOString(), items: [], themes: [], waiting: [{ text: "Q?", link: link(3), posted: now.toISOString(), item: null }] });
    expect(b.waiting).toEqual([{ text: "Q?", link: link(3), posted: now.toISOString(), item: null }]);
    expect(b.answers).toBeUndefined();
    expect(b.devices).toBeUndefined();
    expect(b.enrolling).toBeUndefined();
  });

  test("set-up waiting on his tap: the code only for this very device, another device's or another code says so, none yet or none any more", () => {
    const d = { id: "0123456789abcdef", code: "123 456", made: now.toISOString() };
    const soon = new Date(now.getTime() + 60_000);
    expect(enrollmentOf(d, { id: d.id, code: d.code }, false, soon)).toBe("yours");
    expect(enrollmentOf(d, { id: "fedcba9876543210", code: d.code }, false, soon)).toBe("another");
    expect(enrollmentOf(d, { id: d.id, code: "654 321" }, false, soon)).toBe("another");
    expect(enrollmentOf(d, { id: "fedcba9876543210", code: d.code }, true, soon)).toBe("another");
    expect(enrollmentOf(d, null, false, soon)).toBe("home");
    expect(enrollmentOf(d, undefined, false, soon)).toBe("home");
    // His No (it was shown as his, and is gone), or the card's time past: ended.
    expect(enrollmentOf(d, null, true, soon)).toBe("ended");
    expect(enrollmentOf(d, null, false, new Date(now.getTime() + ENROLL_OPEN_MS))).toBe("ended");
    // Sooner than that: home takes none over 10 minutes old, so past it none is coming. One with no answer says that instead.
    const at = (ms: number, seen = false) => [false, true].map((unsure) => enrollmentOf(d, null, seen, new Date(now.getTime() + ms), unsure));
    expect([at(ENROLL_TAKE_MS - 1), at(ENROLL_TAKE_MS), at(60_000, true)]).toEqual([["home", "unsure"], ["ended", "lost"], ["ended", "ended"]]);
    // An old snapshot still naming this device, served again past the Pi's longest hold: ended, never the code.
    expect(enrollmentOf(d, { id: d.id, code: d.code }, false, new Date(now.getTime() + ENROLL_OPEN_MS + 9 * 60_000))).toBe("yours");
    expect(enrollmentOf(d, { id: d.id, code: d.code }, false, new Date(now.getTime() + ENROLL_OPEN_MS + 10 * 60_000))).toBe("ended");
  });

  test("toBoard drops an offer that doesn't fit, never its row", () => {
    const b = toBoard({ made_at: now.toISOString(), items: [], themes: [], waiting: [{ text: "Q?", link: link(3), posted: now.toISOString(), item: null, offer: { card: card(4), rev: REV, choices: [{ label: "Yes", strong: false }] } }] });
    expect(b.waiting!.length).toBe(1);
    expect(b.waiting![0].offer).toBeUndefined();
  });
});

// --- the device's words -------------------------------------------------------------------------

describe("the device's label, in the fixed words only", () => {
  const cases: [string, number, boolean, string, string][] = [
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", 0, false, "Chrome", "Windows"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", 0, false, "Edge", "Windows"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0", 0, false, "Firefox", "Windows"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", 5, false, "Safari", "iPhone"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148", 5, true, "Safari", "iPhone"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148", 5, false, "a browser", "iPhone"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1", 5, false, "Chrome", "iPhone"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", 5, false, "Safari", "iPad"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15", 0, false, "Safari", "Mac"],
    ["Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) EdgiOS/131.0 Mobile/15E148 Safari/605.1.15", 5, false, "Edge", "iPad"],
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36", 5, false, "Chrome", "Android"],
    ["Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", 5, false, "a browser", "Android"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", 0, false, "Firefox", "Linux"],
    ["Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", 0, false, "Chrome", "a device"],
    ["", 0, false, "a browser", "a device"],
  ];
  test.each(cases)("%#: %s", (ua, touch, standalone, browser, system) => {
    expect(browserOf(ua, touch, standalone)).toBe(browser);
    expect(systemOf(ua, touch)).toBe(system);
    expect(BROWSERS as readonly string[]).toContain(browserOf(ua, touch, standalone));
    expect(SYSTEMS as readonly string[]).toContain(systemOf(ua, touch));
  });
  test("a computer is Windows, touch or not, or a Mac or Linux with none; anything else counts as a phone", () => {
    const [win, mac, linux] = ["(Windows NT 10.0; Win64; x64)", "(Macintosh; Intel Mac OS X 10_15_7)", "(X11; Linux x86_64)"].map((s) => `Mozilla/5.0 ${s} AppleWebKit/537.36`);
    expect([isComputer(win, 0), isComputer(win, 10), isComputer(mac, 0), isComputer(linux, 0)]).toEqual([true, true, true, true]);
    // An iPad says it is a Mac, and an Android tablet asked for the desktop site says it is Linux.
    for (const [ua, touch] of [[mac, 5], [mac, 1], [linux, 5], ["(iPhone; CPU iPhone OS 19_0 like Mac OS X)", 0], ["(iPad; CPU OS 12_0 like Mac OS X)", 0], ["(Linux; Android 15)", 0], ["(X11; CrOS x86_64)", 0], ["(Windows Phone 10.0; Android 6.0)", 0], ["", 0]] as const)
      expect([ua, touch, isComputer(ua, touch)]).toEqual([ua, touch, false]);
  });
});

// --- the answer and its signature ---------------------------------------------------------------

describe("an ordinary answer", () => {
  test("built from the offer, signed by the device key over bytesOf, verifies; any change breaks it", async () => {
    const d = await device();
    const o = offer(1, [["Yes", false], ["Not needed", false]]);
    const a = buildAnswer(o, 1, d.id, new Date("2026-12-07T10:00:00.000Z"));
    expect(a).toEqual({ v: 1, purpose: "heycain-answer", card: card(1), rev: REV, choice: 1, label: "Not needed", at: "2026-12-07T10:00:00.000Z", nonce: a.nonce, device: d.id });
    expect(a.nonce).toMatch(/^[0-9a-f]{32}$/);
    const env = await answerEnvelope(a, d.pair.privateKey);
    expect(envelopeProblem(env)).toBeNull();
    if (env.kind !== "answer") throw new Error("not an answer");
    expect(await verifyDeviceSig(d.raw, bytesOf(a), env.sig)).toBe(true);
    expect(await verifyDeviceSig(d.raw, bytesOf({ ...a, choice: 0, label: "Yes" }), env.sig)).toBe(false);
  });
  test("each answer has its own 16 random bytes", () => {
    const seen = new Set(Array.from({ length: 50 }, newNonce));
    expect(seen.size).toBe(50);
  });
  test("a choice the offer doesn't have is never built", () => {
    expect(() => buildAnswer(offer(1, [["Yes", false]]), 3, "0123456789abcdef")).toThrow();
  });
});

describe("a strong answer", () => {
  const a = buildAnswer(offer(1, [["Ship it", true]]), 0, "0123456789abcdef", new Date("2026-12-07T10:00:00.000Z"), "c".repeat(32));
  test("its challenge, worked out with no await, is the shared challengeOf", async () => {
    expect(Array.from(challengeNow(a))).toEqual(Array.from(await challengeOf(a)));
  });
  test("the passkey request: that challenge, only this device's passkey, Face ID or Windows Hello required, this site's RP ID", () => {
    const o = getOptions(a, "Y3JlZC0x").publicKey!;
    expect(Array.from(new Uint8Array(o.challenge as ArrayBuffer))).toEqual(Array.from(challengeNow(a)));
    expect(o.allowCredentials!.map((c) => [c.type, Array.from(new Uint8Array(c.id as ArrayBuffer))])).toEqual([["public-key", Array.from(fromBase64url("Y3JlZC0x"))]]);
    expect(o.userVerification).toBe("required");
    expect(o.rpId).toBe(RP_ID);
  });
  test("its envelope carries the assertion in the shapes the Worker checks", () => {
    const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    const env = strongEnvelope(a, { rawId: buf("cred-1?"), response: { authenticatorData: buf("auth"), clientDataJSON: buf('{"type":"webauthn.get"}'), signature: buf("sig") } });
    expect(envelopeProblem(env)).toBeNull();
    if (env?.kind !== "strong") throw new Error("not strong");
    expect(env.assertion.credential).toBe("Y3JlZC0xPw");
    expect(new TextDecoder().decode(fromBase64(env.assertion.client_data))).toBe('{"type":"webauthn.get"}');
    expect(strongEnvelope(a, null)).toBeNull();
    expect(strongEnvelope(a, like<Credential>({ rawId: buf("x"), response: {} }))).toBeNull();
  });
});

// --- Clear these --------------------------------------------------------------------------------

describe("Clear these", () => {
  test("only an ordinary label two or more rows offer; never a strong one", () => {
    const rows = [
      row(1, offer(1, [["Not needed", false], ["Ship it", true]])),
      row(2, offer(2, [["Not needed", false], ["Ship it", true]])),
      row(3, offer(3, [["Yes", false]])),
      row(4, null),
      row(5, offer(5, [["Not needed", true]])),
    ];
    const groups = batchGroups(rows);
    expect(groups.map((g) => [g.label, g.members.map((m) => [m.row.offer.card, m.choice])])).toEqual([["Not needed", [[card(1), 0], [card(2), 0]]]]);
  });
  test("one row alone is not a batch, and at most BATCH_MAX go in one", () => {
    expect(batchGroups([row(1, offer(1, [["Not needed", false]]))])).toEqual([]);
    const many = Array.from({ length: BATCH_MAX + 5 }, (_, i) => row(i + 1, offer(i + 1, [["Not needed", false]])));
    expect(batchGroups(many)[0].members.length).toBe(BATCH_MAX);
  });
  test("signed once, each answer its own nonce, the Worker's shape", async () => {
    const d = await device();
    const [g] = batchGroups([row(1, offer(1, [["Not needed", false]])), row(2, offer(2, [["Not needed", false]])), row(3, offer(3, [["Not needed", false]]))]);
    const at = new Date("2026-12-07T10:00:00.000Z");
    const answers = g.members.map((m) => buildAnswer(m.row.offer, m.choice, d.id, at));
    const batch = batchOf(d.id, answers);
    const env = await batchEnvelope(batch, d.pair.privateKey);
    expect(envelopeProblem(env)).toBeNull();
    if (env.kind !== "batch") throw new Error("not a batch");
    expect(new Set(env.batch.answers.map((a) => a.nonce)).size).toBe(3);
    expect(await verifyDeviceSig(d.raw, bytesOf(batch), env.sig)).toBe(true);
  });
});

// --- posting ------------------------------------------------------------------------------------

describe("posting an envelope", () => {
  const env = { kind: "answer", answer: buildAnswer(offer(1, [["Yes", false]]), 0, "0123456789abcdef"), sig: "AAAA" } as Envelope;
  const reply = (status: number, over: Record<string, unknown> = {}) => jest.fn(async () => ({ ok: status >= 200 && status < 300, status, type: "basic", redirected: false, json: async () => ({ error: "no" }), ...over }));
  test("same origin, a POST of JSON to the bare path with the Worker's header naming the route, no redirect followed", async () => {
    const f = reply(202);
    expect(await postEnvelope("/answers", env, f)).toEqual({ ok: true });
    const [url, init] = like<[string, RequestInit]>(f.mock.calls[0]);
    expect(url).toBe("/answers");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(init.redirect).toBe("manual");
    expect(WRITE_HEADER).toBe("x-surface-reset");
    expect((init.headers as Record<string, string>)[WRITE_HEADER]).toBe("answers");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual(env);
    const g = reply(202);
    await postEnvelope("/devices", env, g);
    const [durl, dinit] = like<[string, RequestInit]>(g.mock.calls[0]);
    expect(durl).toBe("/devices");
    expect((dinit.headers as Record<string, string>)[WRITE_HEADER]).toBe("devices");
  });
  test("only the Worker's 202 is sent: a 200 is some other page answering", async () => {
    expect(await postEnvelope("/answers", env, reply(200, { json: async () => JSON.parse("<") }))).toEqual({ ok: false, failure: "unconfirmed" });
  });
  test("507 is a full queue, 429 too many, 409 a device already waiting, a redirect or 401 a sign-in, no answer not confirmed, anything else didn't send", async () => {
    expect(await postEnvelope("/answers", env, reply(507))).toEqual({ ok: false, failure: "full" });
    expect(await postEnvelope("/answers", env, reply(429))).toEqual({ ok: false, failure: "busy" });
    expect(await postEnvelope("/devices", env, reply(409))).toEqual({ ok: false, failure: "waiting" });
    for (const s of [400, 413, 415]) expect(await postEnvelope("/answers", env, reply(s))).toEqual({ ok: false, failure: "other" });
    expect(await postEnvelope("/answers", env, reply(0, { type: "opaqueredirect" }))).toEqual({ ok: false, failure: "signin" });
    expect(await postEnvelope("/answers", env, reply(401))).toEqual({ ok: false, failure: "signin" });
    expect(await postEnvelope("/answers", env, reply(403))).toEqual({ ok: false, failure: "other" });
    // A gateway's answer, or a fault of the Worker's own, can come after the post was taken.
    for (const s of [500, 502, 503, 504]) expect(await postEnvelope("/answers", env, reply(s))).toEqual({ ok: false, failure: "unconfirmed" });
    for (const json of [undefined, async () => JSON.parse("<html>"), async () => ({ title: "Error 429" }), async () => null])
      for (const s of [403, 408, 429, 507]) expect(await postEnvelope("/answers", env, reply(s, { json }))).toEqual({ ok: false, failure: "unconfirmed" });
    expect(await postEnvelope("/answers", env, async () => { throw new TypeError("Failed to fetch"); })).toEqual({ ok: false, failure: "unconfirmed" });
  });
  test("while the browser says there is no signal: offline only when nothing was handed over; a post home took is never said not to have gone", async () => {
    const line = jest.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    // What the service worker keeps still opens with no signal, so only a path it never answers can tell.
    const site = (get: () => Promise<unknown>, post: () => Promise<unknown>) => {
      const took: string[] = [];
      return { took, fetch: like<Parameters<typeof postEnvelope>[2]>(jest.fn((u: string, i: RequestInit) => (i.method === "POST" ? (took.push(u), post()) : u === "/snapshot/digest" && i.cache === "no-store" ? get() : yes()))) };
    };
    const [yes, no] = [async () => ({ ok: true, status: 202, type: "basic" }), async () => { throw new TypeError("Failed to fetch"); }];
    const said = async (s: ReturnType<typeof site>) => [await postEnvelope("/answers", env, s.fetch), s.took.length];
    try {
      expect(await said(site(yes, no))).toEqual([{ ok: false, failure: "unconfirmed" }, 1]);
      expect(await said(site(no, yes))).toEqual([{ ok: false, failure: "offline" }, 0]);
      expect(await said(site(yes, yes))).toEqual([{ ok: true }, 1]);
      jest.useFakeTimers();
      const slow = said(site(() => new Promise(() => {}), yes));
      await jest.advanceTimersByTimeAsync(ASK_MS);
      expect(await slow).toEqual([{ ok: false, failure: "offline" }, 0]);
    } finally {
      jest.useRealTimers();
      line.mockRestore();
    }
  });
  test("a body over 16 KB is never sent", async () => {
    const f = reply(202);
    const big = { ...env, sig: "A".repeat(17 * 1024) } as Envelope;
    expect(await postEnvelope("/answers", big, f)).toEqual({ ok: false, failure: "other" });
    expect(f).not.toHaveBeenCalled();
  });
});

// --- each answer's line -------------------------------------------------------------------------

describe("each answer's line, from the signed snapshot only", () => {
  const sent = "2026-12-07T14:02:00.000Z";
  const p = (over: Partial<Pending> = {}): Pending => ({ nonce: "d".repeat(32), card: card(1), label: "Yes", text: "Question 1?", sent, state: "sent", ...over });
  const at = (minutes: number) => new Date(Date.parse(sent) + minutes * 60_000);
  test("Sent at once, then Sent, waiting for home with the time", () => {
    expect(statusOf(p({ state: "sending" }), [], at(0))).toMatchObject({ text: "Sent", open: false, waiting: true });
    expect(statusOf(p(), [], at(1)).text).toBe("Sent, waiting for home since 2:02 PM");
  });
  test("after three minutes with no result: Home hasn't picked this up", () => {
    expect(statusOf(p(), [], at(2.9)).text).toBe("Sent, waiting for home since 2:02 PM");
    expect(statusOf(p(), [], at(3)).text).toBe("Home hasn't picked this up. Sent at 2:02 PM.");
  });
  test("fifteen minutes with no result: the buttons come back, pointing to Discord", () => {
    expect(statusOf(p(), [], at(14.9))).toMatchObject({ open: false, waiting: true });
    expect(statusOf(p(), [], at(15))).toMatchObject({ text: "No word from home on it. Check Discord before you answer again.", open: true, waiting: false });
  });
  test("Done when applied; the Pi's own words when refused or expired, and the buttons come back", () => {
    expect(statusOf(p(), [{ nonce: "d".repeat(32), state: "applied", why: null }], at(1))).toMatchObject({ text: "Done", done: true, open: false });
    expect(statusOf(p(), [{ nonce: "d".repeat(32), state: "refused", why: "The card was already answered in Discord" }], at(9))).toMatchObject({ text: "The card was already answered in Discord", open: true });
    expect(statusOf(p(), [{ nonce: "d".repeat(32), state: "expired", why: "The card closed before home saw this" }], at(9)).text).toBe("The card closed before home saw this");
    expect(statusOf(p(), [{ nonce: "e".repeat(32), state: "applied", why: null }], at(1)).text).toBe("Sent, waiting for home since 2:02 PM");
  });
  test("a post that didn't go says why: a full queue, wait a minute, or it didn't send", () => {
    const lost = p({ unconfirmed: true });
    expect(statusOf(lost, [], at(1))).toEqual({ text: "Not confirmed yet. Checking with home.", done: false, open: false, waiting: true });
    expect(statusOf(lost, [], at(3))).toEqual({ text: "No word from home, so it may not have gone. You can answer again, but if it did go, home keeps that first answer.", done: false, open: true, waiting: false });
    expect(statusOf(p({ state: "failed", failure: "full" }), [], at(0)).text).toMatch(/queue is full/);
    expect(statusOf(p({ state: "failed", failure: "busy" }), [], at(0)).text).toBe("Too many at once. Wait a minute, then try again.");
    expect(statusOf(p({ state: "failed", failure: "fault" }), [], at(0))).toMatchObject({ text: "It didn't send. Try again.", open: true });
    expect(statusOf(p({ state: "failed", failure: "other" }), [], at(0))).toMatchObject({ text: "It didn't send. Try again, or answer in Discord.", open: true });
  });
  test("a row shows the newest answer this device sent for its card", () => {
    const r = row(1, offer(1, [["Yes", false], ["No", false]]));
    const older = p({ nonce: "1".repeat(32), sent: "2026-12-07T14:00:00.000Z", state: "failed", failure: "busy", label: "No" });
    expect(rowStatus(r, [older, p()], [], at(1))?.pending.label).toBe("Yes");
    expect(rowStatus(row(2, offer(2, [["Yes", false]])), [p()], [], at(1))).toBeNull();
  });
  test("an answer whose row has left keeps its line a while; the snapshot is read fast only while one waits", () => {
    expect(gone([], [p()], at(5)).map((x) => x.nonce)).toEqual(["d".repeat(32)]);
    expect(gone([], [p()], at(31))).toEqual([]);
    expect(gone([row(1, offer(1, [["Yes", false]]))], [p()], at(5))).toEqual([]);
    expect(hurry([p()], [], at(1))).toBe(true);
    expect(hurry([p()], [{ nonce: "d".repeat(32), state: "applied", why: null }], at(1))).toBe(false);
    expect(hurry([p({ state: "failed", failure: "busy" })], [], at(1))).toBe(false);
    expect(hurry([p()], [], at(11))).toBe(false);
  });
  test("kept in localStorage: read back, old ones pruned, a page closed mid-send read as sent, a broken store harmless", () => {
    const mem: Record<string, string> = {};
    const store = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => void (mem[k] = v) };
    const old = p({ nonce: "f".repeat(32), sent: "2026-11-20T00:00:00.000Z" });
    writePending(store, [p({ state: "sending" }), old]);
    expect(JSON.parse(mem[PENDING_KEY]).length).toBe(2);
    expect(readPending(store, at(1))).toEqual([p({ state: "sent" })]);
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    expect(readPending(broken, at(1))).toEqual([]);
    expect(() => writePending(broken, [p()])).not.toThrow();
    expect(readPending({ getItem: () => "{not json" }, at(1))).toEqual([]);
  });
});

// --- set-up -------------------------------------------------------------------------------------

describe("set-up", () => {
  test("the passkey: this site's RP ID, Face ID or Windows Hello required, a resident key preferred, no attestation, ES256 only", () => {
    const o = createOptions().publicKey!;
    expect(o.rp.id).toBe(RP_ID);
    expect(o.authenticatorSelection).toMatchObject({ userVerification: "required", residentKey: "preferred", authenticatorAttachment: "platform" });
    expect(o.attestation).toBe("none");
    expect(o.pubKeyCredParams).toEqual([{ type: "public-key", alg: -7 }]);
  });

  test("makes both keys, signs the enrollment with the device key, posts it to /devices, and shows the same code the card will", async () => {
    // A stand-in passkey: an ES256 key whose SPKI the credential returns.
    const pk = (await crypto.subtle.generateKey(P256, true, ["sign", "verify"])) as CryptoKeyPair;
    const spki = await crypto.subtle.exportKey("spki", pk.publicKey);
    const rawId = new Uint8Array([1, 2, 3, 250, 251]).buffer;
    const order: string[] = [];
    const create = jest.fn(async () => {
      order.push("create");
      return like<Credential>({ rawId, response: { getPublicKey: () => spki } });
    });
    const posted: [string, Envelope][] = [];
    const d = await setUp({
      credentials: { create },
      ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      touchPoints: 5,
      standalone: false,
      now: () => new Date("2026-12-07T10:00:00.000Z"),
      post: async (path, env) => {
        order.push("post");
        posted.push([path, env]);
        return { ok: true };
      },
    });
    expect(order).toEqual(["create", "post"]);
    const [path, env] = posted[0];
    expect(path).toBe("/devices");
    expect(envelopeProblem(env)).toBeNull();
    if (env.kind !== "enroll") throw new Error("not an enrollment");
    expect([env.enroll.browser, env.enroll.system]).toEqual(["Safari", "iPhone"]);
    expect(env.enroll.passkey).toEqual({ id: "AQID-vs", key: toBase64(new Uint8Array(spki)), alg: -7 });
    const raw = fromBase64(env.enroll.device_key);
    expect(await verifyDeviceSig(raw, bytesOf(env.enroll), env.sig)).toBe(true);
    expect(d.id).toBe(await deviceIdOf(raw));
    expect(d.code).toBe(await enrollCode(env.enroll));
    expect(d.code).toMatch(/^\d{3} \d{3}$/);
    expect(d.credential).toBe("AQID-vs");
    expect(d.pair.privateKey.extractable).toBe(false);
  });

  test("a cancelled prompt or no passkey key keeps nothing and says why; one kept stays, whatever the site says", async () => {
    const base = { ua: "", touchPoints: 0, standalone: false };
    await expect(setUp({ ...base, credentials: { create: async () => { throw new DOMException("no", "NotAllowedError"); } } })).rejects.toEqual(new SetUpError("cancelled"));
    await expect(setUp({ ...base, credentials: { create: async () => like<Credential>({ rawId: new ArrayBuffer(4), response: { getPublicKey: () => null } }) } })).rejects.toEqual(new SetUpError("nopasskey"));
    const pk = (await crypto.subtle.generateKey(P256, true, ["sign"])) as CryptoKeyPair;
    const spki = await crypto.subtle.exportKey("spki", pk.publicKey);
    const ok = { create: async () => like<Credential>({ rawId: new ArrayBuffer(4), response: { getPublicKey: () => spki } }) };
    // Not taken by the site, or no answer came back: its keys are kept and its card says where that stands. The signed enrollment stays with them, to be sent again as it is; one that was taken leaves none.
    for (const failure of ["unconfirmed", "offline", "full", "busy", "waiting", "signin", "other"] as const) {
      let sent: Envelope | undefined;
      const kept = await setUp({ ...base, credentials: ok, post: async (_, e) => ((sent = e), { ok: false, failure }) });
      expect([kept.code, kept.enroll]).toEqual([expect.stringMatching(/^\d{3} \d{3}$/), sent]);
    }
    expect((await setUp({ ...base, credentials: ok, post: async () => ({ ok: true }) })).enroll).toBeUndefined();
    // Kept before the post. Another tab's that waits already, or a save that fails: this one isn't posted, and only then is
    // its passkey given up.
    const [did, other] = [[] as string[], { id: "a".repeat(16) } as StoredDevice];
    Object.defineProperty(globalThis, "PublicKeyCredential", { configurable: true, value: { signalUnknownCredential: async () => void did.push("given up") } });
    const post = async () => (did.push("post"), { ok: false, failure: "full" } as const);
    await setUp({ ...base, credentials: ok, post, keep: async (d) => (did.push(`keep ${!!d.enroll}`), d) });
    await setUp({ ...base, credentials: ok, post: () => (did.push("post"), Promise.reject(new Error("x"))), keep: async (d) => d });
    expect(did.splice(0)).toEqual(["keep true", "post", "post"]);
    expect(await setUp({ ...base, credentials: ok, post, keep: async () => other })).toBe(other);
    await expect(setUp({ ...base, credentials: ok, post, keep: async () => Promise.reject(new Error("full")) })).rejects.toThrow("full");
    Reflect.deleteProperty(globalThis, "PublicKeyCredential");
    expect(did).toEqual(["given up", "given up"]);
  });
});

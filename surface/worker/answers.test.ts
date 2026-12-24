// Site answers in the Worker (org/projects/surface/answer-on-site-spec.md): the site's POST /answers and
// POST /devices on the app hostname, the Pi's GET /answers and POST /answers/ack on the ingest hostname, the
// queue in the SnapshotStore Durable Object, and snapshot versions 6 and 7 in the store's order. Cain 0.29.0
// (talking to Cain on the site): a message and a box note queue on POST /answers like an answer.
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sign } from "node:crypto";
import { buildSnapshot, makeKeyPair, makePolicy, privateKey, signSnapshot } from "../export/lib";
import { canonical, signedBytes, toBase64 } from "../shared/canonical";
import { SIGNED_FIELDS_V6 } from "../shared/v6";
import { BODY_MAX, type Envelope, type QueueEntry } from "../shared/answer";
import { DOWNGRADE } from "../shared/v5";
import { routesFor, wranglerProblems } from "./check-wrangler";
import {
  appendEntry,
  CACHE_CONTROL,
  createWorker,
  DOWNGRADE_V6,
  DOWNGRADE_V7,
  ENROLL_PENDING,
  QUEUE_FULL,
  QUEUE_KEEP_MS,
  QUEUE_MAX,
  RATE_LIMITED,
  RATE_LIMITS,
  RATE_WINDOW_MS,
  RESET_HEADER,
  SAME_REVISION,
  SnapshotStore,
  type DOState,
  type Env,
} from "./src/worker";

// Made-up values only. A team of its own, so the Access key cache never mixes with another test file's.
const TEAM = "https://answers-team.cloudflareaccess.com";
const AUD = "aud-tag-answers-0001";
const INGEST_AUD = "aud-tag-answers-ingest-0002";
const OWNER = "owner@example.com";
const CLIENT_ID = "client-id-answers.access";
const PUBLISHER = "publisher-value-answers";
const APP = "https://surface.example.com";
const INGEST = "https://ingest.example.com";
const START = Date.parse("2026-12-07T12:00:00Z");

// The clock every worker here reads; tests move it.
const clock = { now: START };

// The Durable Object, in memory: one SnapshotStore per name over a Map, blockConcurrencyWhile a real lock.
type Storage = { get: (k: string) => Promise<unknown>; put: (k: string, v: unknown) => Promise<void>; delete: (k: string) => Promise<boolean> };
const stateOver = (m: Map<string, unknown>, over: Partial<Storage> = {}): DOState => {
  let chain: Promise<unknown> = Promise.resolve();
  return {
    storage: {
      get: async (k) => m.get(k),
      put: async (k, v) => void m.set(k, structuredClone(v)),
      delete: async (k) => m.delete(k),
      ...over,
    },
    blockConcurrencyWhile<T>(f: () => Promise<T>): Promise<T> {
      const run = chain.then(f, f);
      chain = run.catch(() => {});
      return run;
    },
  };
};
function memoryStore(over: Partial<Storage> = {}) {
  const maps = new Map<string, Map<string, unknown>>();
  const objects = new Map<string, SnapshotStore>();
  const mapOf = (name: string) => (maps.has(name) ? maps.get(name)! : (maps.set(name, new Map()), maps.get(name)!));
  const objectOf = (name: string) => {
    if (!objects.has(name)) objects.set(name, new SnapshotStore(stateOver(mapOf(name), over)));
    return objects.get(name)!;
  };
  const ns = { idFromName: (n: string) => n, get: (id: unknown) => ({ fetch: (r: Request) => objectOf(String(id)).fetch(r) }) };
  return { ns, raw: (name = "latest") => mapOf(name) };
}

const keys = makeKeyPair();
const envBase = () => ({
  SNAPSHOT_PUBLIC_KEYS: keys.publicEntry,
  ACCESS_TEAM_DOMAIN: TEAM,
  APP_ACCESS_AUD: AUD,
  INGEST_ACCESS_AUD: INGEST_AUD,
  OWNER_EMAIL: OWNER,
  PUBLISHER_CLIENT_ID: CLIENT_ID,
  PUBLISHER_TOKEN: PUBLISHER,
  APP_ORIGIN: APP,
  INGEST_HOSTNAME: "ingest.example.com",
  EXPORTER_ROTATION: "none",
});
function env(over: Partial<Storage> = {}): Env & { store: ReturnType<typeof memoryStore> } {
  const store = memoryStore(over);
  return { ...envBase(), STORE: store.ns, store };
}

let rsa: CryptoKeyPair;
let jwk: JsonWebKey & { kid: string };
const worker = createWorker({
  now: () => clock.now,
  log: () => {},
  fetch: async (url: string) => (url === `${TEAM}/cdn-cgi/access/certs` ? new Response(JSON.stringify({ keys: [jwk] })) : new Response("no", { status: 404 })),
});
beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  jwk = { ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "kid-1" };
});
const b64u = (b: Uint8Array | string) => Buffer.from(typeof b === "string" ? new TextEncoder().encode(b) : b).toString("base64url");
async function jwt(claims: Record<string, unknown>) {
  const head = b64u(JSON.stringify({ alg: "RS256", kid: "kid-1", typ: "JWT" }));
  const body = b64u(JSON.stringify({ iss: TEAM, exp: clock.now / 1000 + 3600, iat: clock.now / 1000, ...claims }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(head + "." + body));
  return `${head}.${body}.${b64u(new Uint8Array(sig))}`;
}
const ownerJwt = () => jwt({ aud: [AUD], email: OWNER });
const serviceJwt = () => jwt({ aud: [INGEST_AUD], common_name: CLIENT_ID, sub: "" });

// The site's headers for one of its two posts: the owner's assertion, the exact Origin, the write header
// naming the route, JSON.
const siteHeaders = async (route: "answers" | "devices", over: Record<string, string> = {}) => ({
  "cf-access-jwt-assertion": await ownerJwt(),
  origin: APP,
  [RESET_HEADER]: route,
  "content-type": "application/json",
  ...over,
});
const piHeaders = async (over: Record<string, string> = {}) => ({ "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": PUBLISHER, ...over });

// Envelopes with the right shapes (the Worker checks shapes only: the signatures here are never verified).
let nonces = 0;
const nonce = () => (++nonces).toString(16).padStart(32, "0");
const DEVICE = "0123456789abcdef";
const answer = (choice = 0) => ({
  v: 1,
  purpose: "heycain-answer",
  card: "123456789012345678",
  rev: "fedcba9876543210",
  choice,
  label: "Yes",
  at: new Date(clock.now).toISOString(),
  nonce: nonce(),
  device: DEVICE,
});
const plain = (): Envelope => ({ kind: "answer", answer: answer(), sig: "AAAA" }) as Envelope;
const strong = (): Envelope =>
  ({ kind: "strong", answer: answer(1), sig: "AAAA", assertion: { credential: "cred-id_1", authenticator_data: "AAAA", client_data: "AAAA", signature: "AAAA" } }) as Envelope;
const batch = (): Envelope => ({ kind: "batch", batch: { v: 1, purpose: "heycain-answers", device: DEVICE, answers: [answer(), answer()] }, sig: "AAAA" }) as Envelope;
const enroll = (): Envelope =>
  ({
    kind: "enroll",
    enroll: {
      v: 1,
      purpose: "heycain-enroll",
      device_key: toBase64(new Uint8Array(65).fill(4)),
      passkey: { id: "cred-id_1", key: "AAAA", alg: -7 },
      browser: "Chrome",
      system: "Windows",
      at: new Date(clock.now).toISOString(),
      nonce: nonce(),
    },
    sig: "AAAA",
  }) as Envelope;

// Cain 0.29.0: a message (sealed for the Pi) and a box note, in their shapes (shared/talk.ts).
const raw65 = () => toBase64(new Uint8Array(65).fill(4));
const message = (): Envelope =>
  ({
    kind: "message",
    message: { v: 1, purpose: "heycain-message", device: DEVICE, box: raw65(), iv: toBase64(new Uint8Array(12).fill(1)), ct: "AAAAAAAAAAAAAAAAAAAAAAAA", at: new Date(clock.now).toISOString(), nonce: nonce() },
    sig: "AAAA",
  }) as Envelope;
const boxNote = (): Envelope =>
  ({ kind: "box", box: { v: 1, purpose: "heycain-box", device: DEVICE, key: raw65(), at: new Date(clock.now).toISOString(), nonce: nonce() }, sig: "AAAA" }) as Envelope;

const post = async (e: Env, route: "answers" | "devices", body: unknown, over: Record<string, string> = {}) =>
  worker.fetch(new Request(`${APP}/${route}`, { method: "POST", headers: await siteHeaders(route, over), body: typeof body === "string" ? body : JSON.stringify(body) }), e);
const list = async (e: Env, after: string | number = 0) => worker.fetch(new Request(`${INGEST}/answers?after=${after}`, { headers: await piHeaders() }), e);
const entriesOf = async (e: Env, after: number = 0) => (await (await list(e, after)).json()) as QueueEntry[];
const ack = async (e: Env, body: unknown, over: Record<string, string> = {}) =>
  worker.fetch(new Request(`${INGEST}/answers/ack`, { method: "POST", headers: await piHeaders(over), body: typeof body === "string" ? body : JSON.stringify(body) }), e);
const bodyOf = async (res: Response) => (await res.json()) as Record<string, unknown>;
const at = (ms: number) => {
  clock.now = START + ms;
};

describe("the site's posts queue for the Pi: POST /answers and POST /devices", () => {
  test("an answer, a strong answer and a batch are queued as posted, 202 with their seq; the Pi reads them in order", async () => {
    at(0);
    const e = env();
    const sent = [plain(), strong(), batch()];
    const seqs: number[] = [];
    for (const b of sent) {
      const res = await post(e, "answers", b);
      const got = await bodyOf(res);
      expect([res.status, got.queued, got.received]).toEqual([202, true, new Date(START).toISOString()]);
      expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
      seqs.push(got.seq as number);
    }
    expect(seqs[1]).toBeGreaterThan(seqs[0]);
    expect(seqs[2]).toBeGreaterThan(seqs[1]);
    const res = await list(e, 0);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
    expect(await res.json()).toEqual(sent.map((body, i) => ({ seq: seqs[i], received: new Date(START).toISOString(), body })));
    expect((await entriesOf(e, seqs[0])).map((x) => x.seq)).toEqual(seqs.slice(1));
    expect(await entriesOf(e, seqs[2])).toEqual([]);
  });

  test("a message and a box note are queued on /answers as posted, read back by the Pi in order; never on /devices", async () => {
    at(0);
    const e = env();
    const sent = [message(), boxNote()];
    const seqs: number[] = [];
    for (const b of sent) {
      const res = await post(e, "answers", b);
      const got = await bodyOf(res);
      expect([res.status, got.queued]).toEqual([202, true]);
      seqs.push(got.seq as number);
    }
    expect(await entriesOf(e)).toEqual(sent.map((body, i) => ({ seq: seqs[i], received: new Date(START).toISOString(), body })));
    // The index names their kinds, and a later read and write still find it readable.
    expect((await post(e, "answers", plain())).status).toBe(202);
    expect((await entriesOf(e)).map((x) => x.body.kind)).toEqual(["message", "box", "answer"]);
    for (const b of [message(), boxNote()]) {
      const res = await post(e, "devices", b);
      expect([res.status, (await bodyOf(res)).error]).toEqual([400, "POST /devices takes an enroll envelope"]);
    }
  });

  test("an enrollment is queued; a second is 409 while the first waits, and taken again once it is acked", async () => {
    at(0);
    const e = env();
    const first = await post(e, "devices", enroll());
    expect(first.status).toBe(202);
    const seq = (await bodyOf(first)).seq as number;
    const second = await post(e, "devices", enroll());
    expect([second.status, await bodyOf(second)]).toEqual([409, { error: ENROLL_PENDING }]);
    // Answers still queue meanwhile.
    expect((await post(e, "answers", plain())).status).toBe(202);
    expect((await ack(e, { through: seq })).status).toBe(200);
    expect((await post(e, "devices", enroll())).status).toBe(202);
    expect((await entriesOf(e)).map((x) => x.body.kind)).toEqual(["answer", "enroll"]);
  });

  test("the Worker never judges: a body with the right shape and a signature that verifies nowhere is queued as is", async () => {
    at(0);
    const e = env();
    const b = { kind: "answer", answer: answer(4), sig: "Zm9yZ2Vk" };
    expect((await post(e, "answers", b)).status).toBe(202);
    expect((await entriesOf(e))[0].body).toEqual(b as Envelope);
  });

  test("the wrong hostname or route: the answer routes are in their own hostname's table only", async () => {
    at(0);
    const e = env();
    const cases: [string, string, Record<string, string>, number][] = [
      [`${INGEST}/answers`, "POST", await siteHeaders("answers"), 405],
      [`${INGEST}/devices`, "POST", await siteHeaders("devices"), 404],
      [`${APP}/answers`, "GET", await piHeaders(), 405],
      [`${APP}/answers/ack`, "POST", await piHeaders(), 404],
      [`${APP}/devices`, "GET", await siteHeaders("devices"), 405],
      [`${INGEST}/answers/ack`, "GET", await piHeaders(), 405],
      [`${APP}/answers`, "OPTIONS", { origin: "https://evil.example.com", "access-control-request-method": "POST" }, 405],
      ["https://unknown.example.com/answers", "POST", await siteHeaders("answers"), 404],
      ["https://surface-snapshot.example.workers.dev/devices", "POST", await siteHeaders("devices"), 404],
    ];
    for (const [url, method, headers, want] of cases) {
      const res = await worker.fetch(new Request(url, { method, headers, ...(method === "POST" ? { body: JSON.stringify(plain()) } : {}) }), e);
      expect([url, method, res.status]).toEqual([url, method, want]);
      expect([...res.headers.keys()].filter((h) => h.startsWith("access-control-allow"))).toEqual([]);
    }
    expect(e.store.raw().size).toBe(0);
  });

  test("Access and the owner: no assertion, another's, the exporter's service token: 403, nothing queued", async () => {
    at(0);
    const e = env();
    for (const assertion of [
      null,
      "garbage",
      await jwt({ aud: [AUD], email: "someone@example.com" }),
      await jwt({ aud: [AUD], common_name: CLIENT_ID, email: OWNER }),
      await jwt({ aud: [INGEST_AUD], email: OWNER }),
      await serviceJwt(),
    ])
      for (const route of ["answers", "devices"] as const) {
        const headers: Record<string, string> = await siteHeaders(route);
        if (assertion === null) delete headers["cf-access-jwt-assertion"];
        else headers["cf-access-jwt-assertion"] = assertion;
        const res = await worker.fetch(new Request(`${APP}/${route}`, { method: "POST", headers: { ...headers, "x-surface-publisher": PUBLISHER }, body: JSON.stringify(route === "answers" ? plain() : enroll()) }), e);
        expect([route, res.status]).toEqual([route, 403]);
      }
    expect(e.store.raw().size).toBe(0);
  });

  test("the Origin and the write header, as the reset requires them; JSON only", async () => {
    at(0);
    const e = env();
    for (const origin of ["https://evil.example.com", "null", `${APP}/`, `${APP}.evil.example`, "http://surface.example.com"]) {
      const res = await post(e, "answers", plain(), { origin });
      expect([origin, res.status]).toEqual([origin, 403]);
    }
    const noOrigin = await siteHeaders("answers");
    delete (noOrigin as Record<string, string>).origin;
    expect((await worker.fetch(new Request(`${APP}/answers`, { method: "POST", headers: noOrigin, body: JSON.stringify(plain()) }), e)).status).toBe(403);
    // The write header: missing, another route's name, or a snapshot identity (the reset's value).
    for (const [route, value] of [["answers", ""], ["answers", "devices"], ["devices", "answers"], ["answers", "a".repeat(64)], ["answers", "ANSWERS"]] as const) {
      const res = await post(e, route, route === "answers" ? plain() : enroll(), { [RESET_HEADER]: value });
      expect([route, value, res.status]).toEqual([route, value, 403]);
    }
    // A cross-site form's types: refused before the body is read.
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", ""]) {
      const res = await post(e, "answers", plain(), { "content-type": type });
      expect([type, res.status]).toEqual([type, 415]);
    }
    expect((await post(e, "answers", plain(), { "content-type": "application/json; charset=utf-8" })).status).toBe(202);
    expect((await entriesOf(e)).length).toBe(1);
  });

  test("a body over BODY_MAX bytes is 413, by its declared length or as it streams; exactly BODY_MAX is taken", async () => {
    at(0);
    const e = env();
    const text = JSON.stringify(plain());
    const exact = text + " ".repeat(BODY_MAX - new TextEncoder().encode(text).length);
    expect(new TextEncoder().encode(exact).length).toBe(BODY_MAX);
    expect((await post(e, "answers", exact)).status).toBe(202);
    const over = exact + " ";
    const big = await post(e, "answers", over);
    expect([big.status, await bodyOf(big)]).toEqual([413, { error: "too large" }]);
    // Bytes, not characters: one multi-byte character past the limit.
    const wide = text + " ".repeat(BODY_MAX - new TextEncoder().encode(text).length - 1) + "é";
    expect((await post(e, "answers", wide)).status).toBe(413);
    // A declared length over the limit is refused before anything is read.
    expect((await post(e, "devices", JSON.stringify(enroll()), { "content-length": String(BODY_MAX + 1) })).status).toBe(413);
    // A stream with no declared length is cut off past the limit.
    const chunk = new TextEncoder().encode(" ".repeat(4096));
    let sentChunks = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sentChunks++ < 100) c.enqueue(chunk);
        else c.close();
      },
    });
    const res = await worker.fetch(new Request(`${APP}/answers`, { method: "POST", headers: await siteHeaders("answers"), body: stream }), e);
    expect(res.status).toBe(413);
    expect(sentChunks).toBeLessThan(100);
    expect((await entriesOf(e)).length).toBe(1);
  });

  test("a bad shape is 400 naming the problem, and nothing is queued", async () => {
    at(0);
    const e = env();
    const bad: [string, "answers" | "devices", unknown][] = [
      ["not JSON", "answers", "{"],
      ["not JSON", "answers", new Uint8Array([0x7b, 0xff, 0x7d])],
      ["not an object", "answers", "[]"],
      ["kind: not answer, strong, batch, enroll, message or box", "answers", { kind: "other" }],
      ["not exactly an answer envelope", "answers", { ...plain(), extra: 1 }],
      ["sig: not base64", "answers", { ...plain(), sig: "not base64!" }],
      ["not exactly a strong envelope", "answers", { ...strong(), sig: undefined }],
      ["sig: not base64", "answers", { ...strong(), sig: "" }],
      ["nonce: not 32 hex digits", "answers", { kind: "answer", answer: { ...answer(), nonce: "x" }, sig: "AAAA" }],
      ["batch: not 2 to 20 answers", "answers", { kind: "batch", batch: { v: 1, purpose: "heycain-answers", device: DEVICE, answers: [answer()] }, sig: "AAAA" }],
      ["POST /answers takes an answer, strong, batch, message or box envelope", "answers", enroll()],
      ["not exactly a message envelope", "answers", { ...message(), extra: 1 }],
      ["box: not a raw P-256 key", "answers", { ...message(), message: { ...(message() as { message: object }).message, box: "AAAA" } }],
      ["key: not a raw P-256 key", "answers", { ...boxNote(), box: { ...(boxNote() as { box: object }).box, key: "AAAA" } }],
      ["POST /devices takes an enroll envelope", "devices", plain()],
      ["POST /devices takes an enroll envelope", "devices", batch()],
      ["not a known browser and system", "devices", { ...enroll(), enroll: { ...(enroll() as { enroll: object }).enroll, browser: "Netscape" } }],
    ];
    for (const [why, route, body] of bad) {
      const raw = body instanceof Uint8Array ? body : typeof body === "string" ? body : JSON.stringify(body);
      const res = await worker.fetch(new Request(`${APP}/${route}`, { method: "POST", headers: await siteHeaders(route), body: raw }), e);
      const got = await bodyOf(res);
      expect([why, res.status, String(got.error).includes(why)]).toEqual([why, 400, true]);
    }
    expect(await entriesOf(e)).toEqual([]);
  });
});

describe("the Pi's side: GET /answers?after=<seq> and POST /answers/ack {through}", () => {
  test("ack drops every entry up to and including through; seqs never repeat after an ack", async () => {
    at(0);
    const e = env();
    const seqs: number[] = [];
    for (let i = 0; i < 4; i++) seqs.push((await bodyOf(await post(e, "answers", plain()))).seq as number);
    const r = await ack(e, { through: seqs[1] });
    expect([r.status, await bodyOf(r)]).toEqual([200, { acked: seqs[1], left: 2 }]);
    expect((await entriesOf(e)).map((x) => x.seq)).toEqual(seqs.slice(2));
    // Acking again, or below, changes nothing.
    expect(await bodyOf(await ack(e, { through: seqs[0] }))).toEqual({ acked: seqs[0], left: 2 });
    expect(await bodyOf(await ack(e, { through: seqs[3] }))).toEqual({ acked: seqs[3], left: 0 });
    expect(await entriesOf(e)).toEqual([]);
    // The acked entries' bodies are gone from storage, and the next seq is above every one issued.
    expect([...e.store.raw().keys()].filter((k) => k.startsWith("answers:entry:"))).toEqual([]);
    const next = (await bodyOf(await post(e, "answers", plain()))).seq as number;
    expect(next).toBeGreaterThan(seqs[3]);
  });

  test("a through past the last seq issued, or a malformed body, is 400 and drops nothing", async () => {
    at(0);
    const e = env();
    const seq = (await bodyOf(await post(e, "answers", plain()))).seq as number;
    const ahead = await ack(e, { through: seq + 1 });
    expect([ahead.status, await bodyOf(ahead)]).toEqual([400, { error: "through is past the last entry queued", last: seq }]);
    for (const body of ["{", "[]", "null", { through: "1" }, { through: -1 }, { through: 1.5 }, { through: 1, more: 2 }, {}, { after: 1 }])
      expect([body, (await ack(e, body)).status]).toEqual([body, 400]);
    expect((await ack(e, "x".repeat(BODY_MAX + 1))).status).toBe(413);
    expect((await entriesOf(e)).length).toBe(1);
  });

  test("the query is exactly after=<a whole number>", async () => {
    at(0);
    const e = env();
    for (const q of ["", "?", "?after=", "?after=-1", "?after=x", "?after=01", "?after=1.5", "?after=0&after=1", "?after=0&x=1", "?x=0", "?after=99999999999999999"]) {
      const res = await worker.fetch(new Request(`${INGEST}/answers${q}`, { headers: await piHeaders() }), e);
      expect([q, res.status]).toEqual([q, 400]);
    }
    expect((await list(e, 0)).status).toBe(200);
  });

  test("only the exporter's service token with the publisher header reads or acks", async () => {
    at(0);
    const e = env();
    const seq = (await bodyOf(await post(e, "answers", plain()))).seq as number;
    const refused: Record<string, string>[] = [
      {},
      { "cf-access-jwt-assertion": await serviceJwt() },
      { "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": "wrong" },
      { "cf-access-jwt-assertion": await jwt({ aud: [INGEST_AUD], common_name: "another-client" }), "x-surface-publisher": PUBLISHER },
      { "cf-access-jwt-assertion": await jwt({ aud: [INGEST_AUD], email: OWNER }), "x-surface-publisher": PUBLISHER },
      { "cf-access-jwt-assertion": await jwt({ aud: [AUD], common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER },
    ];
    for (const headers of refused) {
      const r = await worker.fetch(new Request(`${INGEST}/answers?after=0`, { headers }), e);
      expect([r.status, Array.isArray(await r.json())]).toEqual([403, false]);
      const a = await worker.fetch(new Request(`${INGEST}/answers/ack`, { method: "POST", headers, body: JSON.stringify({ through: seq }) }), e);
      expect(a.status).toBe(403);
    }
    expect((await entriesOf(e)).length).toBe(1);
  });

  test("the Pi's read says which snapshot versions this Worker reads, so the link sends version 7 only to a Worker that takes it; it doesn't name 8 before a page of his reads it", async () => {
    at(0);
    const e = env();
    const r = await list(e, 0);
    expect([r.status, r.headers.get("x-surface-reads")]).toEqual([200, "3,4,5,6,7"]);
  });
});

describe("the queue's limits", () => {
  test(`at most ${QUEUE_MAX} entries: then 507 for answers and enrollments alike, until the Pi acks`, async () => {
    at(0);
    const e = env();
    let last = 0;
    for (let i = 0; i < QUEUE_MAX; i++) {
      // Slower than the rate limit, so only the size counts.
      at(i * 3000);
      const res = await post(e, "answers", plain());
      expect([i, res.status]).toEqual([i, 202]);
      last = (await bodyOf(res)).seq as number;
    }
    at(QUEUE_MAX * 3000);
    const full = await post(e, "answers", plain());
    expect([full.status, await bodyOf(full)]).toEqual([507, { error: QUEUE_FULL }]);
    expect((await post(e, "devices", enroll())).status).toBe(507);
    expect((await entriesOf(e)).length).toBe(QUEUE_MAX);
    expect((await ack(e, { through: last })).status).toBe(200);
    expect((await post(e, "answers", plain())).status).toBe(202);
  });

  test(`a rate limit: ${RATE_LIMITS.answers} answers and ${RATE_LIMITS.devices} enrollment posts a minute, then 429 until the minute has passed`, async () => {
    at(0);
    const e = env();
    for (let i = 0; i < RATE_LIMITS.answers; i++) expect([i, (await post(e, "answers", plain())).status]).toEqual([i, 202]);
    const limited = await post(e, "answers", plain());
    expect([limited.status, await bodyOf(limited), limited.headers.get("retry-after")]).toEqual([429, { error: RATE_LIMITED }, "60"]);
    // Enrollments have their own count: the first is queued, the next four are 409 (one waits), the sixth 429.
    const statuses: number[] = [];
    for (let i = 0; i <= RATE_LIMITS.devices; i++) statuses.push((await post(e, "devices", enroll())).status);
    expect(statuses).toEqual([202, 409, 409, 409, 409, 429]);
    at(RATE_WINDOW_MS - 1);
    expect((await post(e, "answers", plain())).status).toBe(429);
    at(RATE_WINDOW_MS);
    expect((await post(e, "answers", plain())).status).toBe(202);
    expect((await entriesOf(e)).length).toBe(RATE_LIMITS.answers + 2);
  });

  test("entries older than 7 days are dropped on every read and write; a waiting enrollment lapses with them", async () => {
    at(0);
    const e = env();
    const oldSeq = (await bodyOf(await post(e, "devices", enroll()))).seq as number;
    await post(e, "answers", plain());
    at(QUEUE_KEEP_MS);
    expect((await entriesOf(e)).length).toBe(2);
    at(QUEUE_KEEP_MS + 1);
    expect(await entriesOf(e)).toEqual([]);
    expect([...e.store.raw().keys()].filter((k) => k.startsWith("answers:entry:"))).toEqual([]);
    // On a write too: a new queue fills while old entries go, and the lapsed enrollment no longer blocks.
    const f = env();
    at(0);
    await post(f, "devices", enroll());
    at(QUEUE_KEEP_MS + 1);
    const res = await post(f, "devices", enroll());
    expect(res.status).toBe(202);
    const listed = await entriesOf(f);
    expect(listed.map((x) => x.seq)).toEqual([(await bodyOf(res)).seq as number]);
    expect(listed[0].seq).toBeGreaterThan(oldSeq);
  });

  test("seq is kept with the queue: a new object over the same storage continues it, and a new queue starts from the clock", async () => {
    const m = new Map<string, unknown>();
    const first = await appendEntry(stateOver(m), "answers", plain(), START);
    const second = await appendEntry(stateOver(m), "answers", plain(), START);
    expect([first.result, second.result]).toEqual(["queued", "queued"]);
    const s1 = "seq" in first ? first.seq : -1, s2 = "seq" in second ? second.seq : -1;
    expect(s1).toBe(START);
    expect(s2).toBe(START + 1);
    // A clock that went back still gives a higher seq.
    const third = await appendEntry(stateOver(m), "answers", plain(), START - 5000);
    expect("seq" in third ? third.seq : -1).toBe(START + 2);
    // A new queue (a new STORE_NAME): its first seq is the clock, above any seq an earlier queue gave before.
    const fresh = await appendEntry(stateOver(new Map()), "answers", plain(), START + 60_000);
    expect("seq" in fresh ? fresh.seq : -1).toBe(START + 60_000);
  });

  test("an unreadable queue or a failing store is 503, never a lost post reported as queued", async () => {
    at(0);
    const e = env();
    e.store.raw().set("answers:index", { last: "x", entries: [] });
    const res = await post(e, "answers", plain());
    expect([res.status, String((await bodyOf(res)).error)]).toEqual([503, expect.stringContaining("STORE_NAME")]);
    expect((await list(e)).status).toBe(503);
    expect((await ack(e, { through: 0 })).status).toBe(503);
    const broken = env({
      put: async () => {
        throw new Error("disk");
      },
    });
    expect((await post(broken, "answers", plain())).status).toBe(503);
  });

  test("the store itself takes only a well-shaped envelope for its route, and only POST on its queue paths", async () => {
    const store = new SnapshotStore(stateOver(new Map()));
    const ask = async (path: string, body: unknown, method = "POST") =>
      (await (await store.fetch(new Request(`https://store${path}`, { method, body: JSON.stringify(body) }))).json()) as Record<string, unknown>;
    expect((await ask("/answers/append", { route: "answers", body: { kind: "answer" }, now: START })).result).toBe("failed");
    expect((await ask("/answers/append", { route: "devices", body: plain(), now: START })).result).toBe("failed");
    expect((await ask("/answers/append", { route: "other", body: plain(), now: START })).result).toBe("failed");
    expect((await ask("/answers/append", { route: "answers", body: plain(), now: -1 })).result).toBe("failed");
    expect((await ask("/answers/append", { route: "answers", body: plain(), now: START })).result).toBe("queued");
    expect((await ask("/answers/list", { after: "0", now: START })).result).toBe("failed");
    expect((await store.fetch(new Request("https://store/answers/list", { method: "PUT", body: "{}" }))).status).toBe(405);
  });
});

describe("the routes in wrangler.toml", () => {
  test("the app hostname binds /answers and /devices exactly; the check fails without them or with a wildcard", () => {
    const flags = "workers_dev = false\npreview_urls = false\n";
    const DO = '[[durable_objects.bindings]]\nname = "STORE"\nclass_name = "SnapshotStore"\n[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["SnapshotStore"]\n[vars]\nAPP_ORIGIN = "https://app-hostname.invalid"\nINGEST_HOSTNAME = "ingest-hostname.invalid"\n';
    const routes = (list: string[]) => `routes = ${JSON.stringify(list)}\n`;
    const want = routesFor("app-hostname.invalid", "ingest-hostname.invalid");
    expect(want).toContain("app-hostname.invalid/answers");
    expect(want).toContain("app-hostname.invalid/devices");
    expect(wranglerProblems(flags + routes(want) + DO)).toEqual([]);
    for (const list of [
      want.filter((r) => !r.endsWith("/answers")),
      want.filter((r) => !r.endsWith("/devices")),
      want.map((r) => (r.endsWith("/answers") ? r + "*" : r)),
      [...want, "app-hostname.invalid/answers/ack"],
    ])
      expect([list, wranglerProblems(flags + routes(list) + DO).length]).toEqual([list, 1]);
    expect(wranglerProblems(readFileSync(join(import.meta.dir, "wrangler.toml"), "utf8"))).toEqual([]);
  });
});

describe("snapshot version 6 in the store's order", () => {
  const FIX = join(import.meta.dir, "..", "export", "fixtures");
  const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));
  const POLICY = "7".repeat(64);
  const rev = (policyDigest = POLICY) => ({ seq: 7, commit: "c".repeat(40), policy: policyDigest });
  // Version 4 as the exporter signs it; versions 5 and 6 from it, signed as given (the Worker reads any
  // well-formed version it takes; which version a signer builds is the signer's business).
  const v4 = (policyDigest = POLICY): Record<string, unknown> => ({
    ...signSnapshot(buildSnapshot(join(FIX, "synthetic"), policy, new Date(clock.now), rev(policyDigest)).snapshot, privateKey(keys.privatePem), policy),
  });
  const signRaw = (v: Record<string, unknown>) => {
    const { sig: _s, ...rest } = v;
    return { ...rest, sig: toBase64(new Uint8Array(sign(null, signedBytes(rest), privateKey(keys.privatePem)))) };
  };
  const v5 = (live: number, policyDigest = POLICY) => signRaw({ ...v4(policyDigest), version: 5, waiting: [], waiting_more: 0, live });
  const v6 = (live: number, policyDigest = POLICY) => signRaw({ ...v4(policyDigest), version: 6, waiting: [], waiting_more: 0, live, answers: [], devices: [], pending: null });
  const put = async (e: Env, s: unknown) =>
    worker.fetch(new Request(`${INGEST}/snapshot`, { method: "PUT", headers: await piHeaders(), body: JSON.stringify(s) }), e);
  const held = (e: Env & { store: ReturnType<typeof memoryStore> }) => (e.store.raw().get("latest") as { snapshot: { version: number; live?: number } }).snapshot;

  test("a version 6 is taken on PUT and replaces a version 5 (and 3 or 4) at the same revision and policy", async () => {
    at(0);
    const e = env();
    expect((await put(e, v4())).status).toBe(200);
    expect((await put(e, v5(3))).status).toBe(200);
    expect((await put(e, v6(1))).status).toBe(200);
    expect(held(e)).toMatchObject({ version: 6, live: 1 });
    // Straight from version 4 too.
    const f = env();
    expect((await put(f, v4())).status).toBe(200);
    expect((await put(f, v6(0))).status).toBe(200);
    expect(held(f).version).toBe(6);
  });

  test("a version 5, 4 or 3 never replaces a version 6 there: 409 naming the downgrade", async () => {
    at(0);
    const e = env();
    expect((await put(e, v6(2))).status).toBe(200);
    for (const s of [v5(9), v4()]) {
      const res = await put(e, s);
      expect([res.status, (await bodyOf(res)).error]).toEqual([409, DOWNGRADE_V6]);
    }
    expect(held(e)).toMatchObject({ version: 6, live: 2 });
    // The version 5 refusal keeps its own words.
    const f = env();
    expect((await put(f, v5(2))).status).toBe(200);
    const down = await put(f, v4());
    expect([down.status, (await bodyOf(down)).error]).toEqual([409, DOWNGRADE]);
  });

  test("between two version 6 snapshots a higher live replaces and a lower one is older; another policy is a conflict", async () => {
    at(0);
    const e = env();
    expect((await put(e, v6(2))).status).toBe(200);
    expect((await put(e, v6(5))).status).toBe(200);
    expect(held(e).live).toBe(5);
    const older = await put(e, v6(4));
    expect([older.status, (await bodyOf(older)).error]).toEqual([409, "older live rows at the stored snapshot's record revision"]);
    const other = await put(e, v6(9, "8".repeat(64)));
    expect([other.status, (await bodyOf(other)).error]).toEqual([409, SAME_REVISION]);
    // Under another policy the upgrade is a conflict as for version 5, never a downgrade.
    const f = env();
    expect((await put(f, v5(1))).status).toBe(200);
    const up = await put(f, v6(1, "8".repeat(64)));
    expect([up.status, (await bodyOf(up)).error]).toEqual([409, SAME_REVISION]);
  });
});

describe("snapshot version 7 in the store's order", () => {
  const FIX = join(import.meta.dir, "..", "export", "fixtures");
  const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));
  const POLICY = "7".repeat(64);
  const rev = { seq: 7, commit: "c".repeat(40), policy: POLICY };
  const v4 = (): Record<string, unknown> => ({ ...signSnapshot(buildSnapshot(join(FIX, "synthetic"), policy, new Date(clock.now), rev).snapshot, privateKey(keys.privatePem), policy) });
  const signAs = (v: Record<string, unknown>, bytes: (o: object) => Uint8Array) => {
    const { sig: _s, ...rest } = v;
    return { ...rest, sig: toBase64(new Uint8Array(sign(null, bytes(rest), privateKey(keys.privatePem)))) };
  };
  const v6 = (live: number) => signAs({ ...v4(), version: 6, waiting: [], waiting_more: 0, live, answers: [], devices: [], pending: null }, signedBytes);
  const talk = (n = 1) => ({
    inbox: toBase64(new Uint8Array(65).fill(4)),
    thread: Array.from({ length: n }, (_, i) => ({
      id: String(300000000000000001n + BigInt(i)),
      at: new Date(START + i).toISOString(),
      iv: toBase64(new Uint8Array(12).fill(2)),
      ct: "AAAAAAAAAAAAAAAAAAAAAAAA",
      keys: { [DEVICE]: { iv: toBase64(new Uint8Array(12).fill(3)), wrapped: toBase64(new Uint8Array(48).fill(5)) } },
    })),
  });
  const v7 = (live: number, t: unknown = talk()) => signAs({ ...v6(live), version: 7, talk: t }, signedBytes);
  const put = async (e: Env, s: unknown) => worker.fetch(new Request(`${INGEST}/snapshot`, { method: "PUT", headers: await piHeaders(), body: JSON.stringify(s) }), e);
  const held = (e: Env & { store: ReturnType<typeof memoryStore> }) => (e.store.raw().get("latest") as { snapshot: { version: number; live?: number; talk?: unknown } }).snapshot;

  test("a version 7 is taken on PUT, stored with its talk as signed, and replaces a version 6 at the same revision and policy", async () => {
    at(0);
    const e = env();
    expect((await put(e, v6(1))).status).toBe(200);
    const seven = v7(1);
    expect((await put(e, seven)).status).toBe(200);
    expect(held(e)).toMatchObject({ version: 7, live: 1, talk: talk() });
    // Straight from version 4 too.
    const f = env();
    expect((await put(f, v4())).status).toBe(200);
    expect((await put(f, v7(0))).status).toBe(200);
    expect(held(f).version).toBe(7);
  });

  test("a version 6 (or older) at the same revision after a version 7 is refused as a downgrade", async () => {
    at(0);
    const e = env();
    expect((await put(e, v7(2))).status).toBe(200);
    for (const s of [v6(9), v4()]) {
      const res = await put(e, s);
      expect([res.status, (await bodyOf(res)).error]).toEqual([409, DOWNGRADE_V7]);
    }
    expect(held(e)).toMatchObject({ version: 7, live: 2 });
  });

  test("between two version 7 snapshots a higher live replaces and a lower one is older", async () => {
    at(0);
    const e = env();
    expect((await put(e, v7(2))).status).toBe(200);
    expect((await put(e, v7(5, talk(2)))).status).toBe(200);
    expect(held(e)).toMatchObject({ live: 5, talk: talk(2) });
    const older = await put(e, v7(4));
    expect([older.status, (await bodyOf(older)).error]).toEqual([409, "older live rows at the stored snapshot's record revision"]);
  });

  test("a version 7 whose talk is malformed, or signed over version 6's fields, is refused as a bad signature", async () => {
    at(0);
    const e = env();
    for (const bad of [
      v7(1, { inbox: "AAAA", thread: [] }),
      v7(1, { ...talk(), extra: 1 }),
      v7(1, null),
      // signed over version 6's fields only, so the talk isn't covered
      signAs({ ...v6(1), version: 7, talk: talk() }, (x: object) => new TextEncoder().encode(canonical(Object.fromEntries(SIGNED_FIELDS_V6.map((k) => [k, Reflect.get(x, k)]))))),
      (({ talk: _t, ...r }) => r)(v7(1)),
    ]) {
      const res = await put(e, bad);
      expect(res.status).toBe(403);
    }
    expect(e.store.raw().get("latest")).toBeUndefined();
  });

  const later = { unwritten: 1, excluded: 0, list: [{ area: "farm", title: "Paint the gate", asked: null, since: new Date(START).toISOString() }] };
  const v8 = (live: number, o: object = {}) => signAs({ ...v7(live), version: 8, overdue: null, later: null, ...o }, signedBytes);
  test("a version 8 is taken and stored as signed, both ways beside version 7: the higher live wins, and an older version is still a downgrade", async () => {
    at(0);
    const e = env();
    const overdue = { count: 2, list: [{ item: (v4().items as { id: string }[])[0].id, days: 3 }, { item: null, days: 1 }] };
    expect((await put(e, v7(1))).status).toBe(200);
    expect((await put(e, v8(2, { overdue, later }))).status).toBe(200);
    expect(held(e)).toMatchObject({ version: 8, live: 2, overdue, later });
    expect((await put(e, v7(1))).status).toBe(409);
    expect((await bodyOf(await put(e, v6(9)))).error).toBe(DOWNGRADE_V7);
    expect((await put(e, v7(3))).status).toBe(200);
    expect(held(e)).toMatchObject({ version: 7, live: 3 });
  });

  // Every pair of an app and this Worker, deployed in any order or put back: what goes up is always what the page reads.
  test("8 is named only after a page that reads it; a page that can't is sent a stored 8 once, which it says it can't read, and then 8 isn't named until one can", async () => {
    at(0);
    const e = env();
    const read = async (reads?: string) => {
      const headers = { "cf-access-jwt-assertion": await ownerJwt(), ...(reads === undefined ? {} : { "x-surface-reads": reads }) };
      const res = await worker.fetch(new Request(`${APP}/snapshot`, { headers }), e);
      const { version } = (await res.json()) as { version: number };
      return version > (Number(reads) || 7) ? `${res.status}, unreadable` : res.status;
    };
    const NOT = "200, unreadable"; // never a 401, which every build words as a sign-in that ran out
    let live = 0;
    // Cain's next upload, as his link and feed make it: version 8 only while the Worker names 8.
    const upload = async () => {
      const eight = (await list(e, 0)).headers.get("x-surface-reads")!.split(",").includes("8");
      expect((await put(e, eight ? v8(++live) : v7(++live))).status).toBe(200);
      return eight ? 8 : 7;
    };
    expect([await upload(), await read(), await read("7"), await upload()]).toEqual([7, 200, 200, 7]);   // an older app, or none yet
    expect([await read("8"), await upload(), await read("8")]).toEqual([200, 8, 200]);                    // the app that reads 8
    // An old tab that doesn't say what it reads can't read it, and changes nothing for the page beside it.
    for (const old of [undefined, "", "x", "0", "-7"]) expect([old, await read(old), await upload(), await read(old), await upload(), await read("8")]).toEqual([old, NOT, 8, NOT, 8, 200]);
    for (const old of ["7", "7.9"]) {
      expect([old, await read(old), await upload(), await read(old), await upload()]).toEqual([old, NOT, 7, 200, 7]);   // one that says it reads less
      expect([await read("8"), await upload(), await read("9"), await upload()]).toEqual([200, 8, 200, 8]);             // and forward again
    }
    // One that says 7 left open beside a new one, each reading in turn: 8, 7, 8 and so on, until the old one is reloaded.
    for (let turn = 0; turn < 3; turn++) expect([turn, await read("8"), await upload(), await read("7"), await upload()]).toEqual([turn, 200, 8, NOT, 7]);
    expect([await read("8"), await upload(), await read("8"), await upload()]).toEqual([200, 8, 200, 8]);
    // The exporter's own reads say nothing about a page.
    await worker.fetch(new Request(`${APP}/snapshot/digest`, { headers: { "cf-access-jwt-assertion": await ownerJwt() } }), e);
    expect(await upload()).toBe(8);
  });

  test("nobody but the owner learns what is stored: the same refusal with a version 8 held, a 7 or none, and it notes no page", async () => {
    at(0);
    const said = [];
    for (const held of [null, v7(1), v8(1)]) {
      const e = env();
      if (held) expect((await put(e, held)).status).toBe(200);
      for (const who of [null, "not.a.jwt", await jwt({ aud: [AUD], email: "someone@example.com" })]) {
        const res = await worker.fetch(new Request(`${APP}/snapshot`, { headers: { "x-surface-reads": "8", ...(who ? { "cf-access-jwt-assertion": who } : {}) } }), e);
        said.push([res.status, await res.text(), [...res.headers].filter(([k]) => k.startsWith("x-surface"))]);
      }
      expect(e.store.raw().get("page:reads")).toBeUndefined();
    }
    expect(said.map(([status]) => status)).toEqual(Array(9).fill(403));
    expect([said.slice(3, 6), said.slice(6)]).toEqual([said.slice(0, 3), said.slice(0, 3)]);
  });

  test("a note of what the page reads that can't be kept never keeps the page from its snapshot", async () => {
    at(0);
    let broken = false;
    const map = new Map<string, unknown>();
    const e = env({ get: async (k) => map.get(k), put: async (k, v) => { if (broken && k === "page:reads") throw new Error("full"); map.set(k, structuredClone(v)); } });
    await put(e, v7(1));
    broken = true;
    const r = await worker.fetch(new Request(`${APP}/snapshot`, { headers: { "cf-access-jwt-assertion": await ownerJwt(), "x-surface-reads": "8" } }), e);
    expect([r.status, (await list(e, 0)).headers.get("x-surface-reads")]).toEqual([200, "3,4,5,6,7"]);
  });

  test("a note that can't be read, or isn't a version, never keeps the link from its queue: it is told 7", async () => {
    at(0);
    let broken = false;
    const map = new Map<string, unknown>();
    const e = env({ get: async (k) => { if (broken && k === "page:reads") throw new Error("gone"); return map.get(k); }, put: async (k, v) => void map.set(k, structuredClone(v)) });
    await worker.fetch(new Request(`${APP}/snapshot`, { headers: { "cf-access-jwt-assertion": await ownerJwt(), "x-surface-reads": "12" } }), e);
    // No more than this Worker takes is kept, whatever a later build reads.
    expect(map.get("page:reads")).toBe(8);
    const said = async () => { const r = await list(e, 0); return [r.status, r.headers.get("x-surface-reads")]; };
    expect(await said()).toEqual([200, "3,4,5,6,7,8"]);
    for (const bad of [7.5, "x", {}, Infinity, -1]) { map.set("page:reads", bad); expect([bad, await said()]).toEqual([bad, [200, "3,4,5,6,7"]]); }
    broken = true;
    expect(await said()).toEqual([200, "3,4,5,6,7"]);
  });

  test("a version 8 whose overdue or put-off list isn't its shape is refused", async () => {
    at(0);
    const e = env();
    const row = later.list[0];
    for (const bad of [
      { overdue: { count: 1, list: [] } },
      { overdue: { count: 1, list: [{ item: "P999", days: 1 }] } },
      { overdue: { count: 1, list: [{ item: "Paint the gate", days: 1 }] } },
      { overdue: { count: 1, list: [{ item: null, days: 0 }] } },
      { overdue: { count: 1, list: [{ item: null, days: 1, words: "x" }] } },
      { later: [] },
      { later: { ...later, more: 1 } },
      { later: { ...later, list: [{ ...row, id: "L001" }] } },
      { later: { ...later, list: [{ ...row, area: "garden" }] } },
      { later: { ...later, list: [{ ...row, title: "x".repeat(61) }] } },
      { later: { ...later, list: [{ ...row, since: "2026-12-22" }] } },
    ]) expect([bad, (await put(e, v8(1, bad))).status]).toEqual([bad, 403]);
    for (const cut of ["overdue", "later"]) expect((await put(e, Object.fromEntries(Object.entries(v8(1)).filter(([k]) => k !== cut)))).status).toBe(403);
    expect(e.store.raw().get("latest")).toBeUndefined();
  });
});

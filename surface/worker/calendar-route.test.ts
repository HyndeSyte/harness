// PUT and GET /calendar in the Worker (src/calendar.ts): who may upload, what may take the held parcel's place, and who
// reads it. Made-up values only.
import { beforeAll, expect, test } from "bun:test";
import { sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildSnapshot, makeKeyPair, makePolicy, privateKey, signSnapshot } from "../export/lib";
import { DAYS_BYTES_MAX, type DaysAhead, DEVICE_HEADER, NOT_A_DEVICE, openCalendar, type Parcel, PARCEL_BYTES_MAX, parcelBytes, parcelProblem, sealCalendar } from "../shared/calendar";
import { canonical, signedBytes, toBase64 } from "../shared/canonical";
import { KEYS_MAX, makeBoxPair, rawOf } from "../shared/talk";
import { CACHE_CONTROL, createWorker, RESET_HEADER, type DOState, type Env, SnapshotStore } from "./src/worker";

const NOW = Date.parse("2027-01-05T14:00:00Z");
const TEAM = "https://calendar-team.cloudflareaccess.com";
const APP = "https://surface.example.com/calendar";
const INGEST = "https://ingest.example.com/calendar";
const DEV = "0123456789abcdef", DEV2 = "fedcba9876543210";
const keys = makeKeyPair(), old = makeKeyPair(), stranger = makeKeyPair();
const idOf = (k: typeof keys) => k.publicEntry.split(":")[0];
const days = (made = "2027-01-05T13:59:00Z"): DaysAhead => ({
  v: 1, made, tz: "America/New_York", from: "2027-01-05", to: "2027-02-08", read: { me: made, family: made, work: null },
  events: [{ k: "a", t: "Zebra haircut", s: "2027-01-05T19:30:00Z", e: "2027-01-05T20:15:00Z", c: "me" }], work: [],
});
let rsa: CryptoKeyPair, certs = "", pi: CryptoKeyPair, one: CryptoKeyPair, boxes: Record<string, string>;
beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  certs = JSON.stringify({ keys: [{ ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "k" }] });
  pi = await makeBoxPair(); one = await makeBoxPair();
  boxes = { [DEV]: await rawOf(one.publicKey), [DEV2]: await rawOf((await makeBoxPair()).publicKey) };
});
const b64 = (v: string | Uint8Array) => Buffer.from(v).toString("base64url");
async function as(who: Record<string, unknown>, aud: string, more: Record<string, string> = {}): Promise<Record<string, string>> {
  const body = `${b64(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64(JSON.stringify({ iss: TEAM, iat: NOW / 1000, exp: NOW / 1000 + 86_400, aud: [aud], ...who }))}`;
  return { "cf-access-jwt-assertion": `${body}.${b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(body))))}`, ...more };
}
const owner = (more: Record<string, string> = { [DEVICE_HEADER]: DEV }) => as({ email: "owner@example.com" }, "aud-app", more);
const link = (aud = "aud-ingest", token = "publisher") => as({ common_name: "client.access" }, aud, { "x-surface-publisher": token });

function setUp(break_ = false) {
  const m = new Map<string, unknown>();
  let chain: Promise<unknown> = Promise.resolve();
  const state: DOState = {
    storage: { get: async (k) => { if (break_) throw new Error("no"); return m.get(k); }, put: async (k, v) => void m.set(k, structuredClone(v)), delete: async (k) => m.delete(k) },
    blockConcurrencyWhile<T>(f: () => Promise<T>) { const run = chain.then(f, f); chain = run.catch(() => {}); return run; },
  };
  const store = new SnapshotStore(state);
  const env: Env = {
    SNAPSHOT_PUBLIC_KEYS: `${keys.publicEntry},${old.publicEntry}:retired`, ACCESS_TEAM_DOMAIN: TEAM, APP_ACCESS_AUD: "aud-app", INGEST_ACCESS_AUD: "aud-ingest",
    OWNER_EMAIL: "owner@example.com", PUBLISHER_CLIENT_ID: "client.access", PUBLISHER_TOKEN: "publisher", APP_ORIGIN: new URL(APP).origin, INGEST_HOSTNAME: "ingest.example.com",
    STORE: { idFromName: (n) => n, get: () => ({ fetch: (r) => store.fetch(r) }) },
  };
  const logged: string[] = [];
  const clock = { now: NOW };
  const w = createWorker({ now: () => clock.now, log: (l) => void logged.push(l), fetch: async () => new Response(certs) });
  const ask = async (url: string, method: string, headers: Record<string, string>, body?: unknown) => {
    const res = await w.fetch(new Request(url, { method, headers, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }), env);
    expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
    return { status: res.status, body: JSON.parse((await res.text()) || "null") };
  };
  const up = async (body: unknown) => (await ask(INGEST, "PUT", await link(), body)).status;
  return { m, ask, up, logged, clock, read: async (dev = DEV) => ask(APP, "GET", await owner({ [DEVICE_HEADER]: dev })) };
}
const signed = (parcel: Parcel, k = keys, key_id = idOf(k)) => ({ parcel, key_id, sig: toBase64(new Uint8Array(sign(null, parcelBytes(parcel, key_id), privateKey(k.privatePem)))) });
const seal = (n = NOW, d = days(), b = boxes) => sealCalendar(pi.privateKey, d, b, n);

test("the link's upload is served to the owner's added device, which opens it; the Worker holds and logs nothing of his", async () => {
  const s = setUp();
  expect((await s.read()).status).toBe(404);
  expect(await s.up(signed(await seal()))).toBe(200);
  const got = await s.read();
  expect(got.status).toBe(200);
  expect(await openCalendar(one.privateKey, await rawOf(pi.publicKey), DEV, got.body)).toEqual(days());
  expect(JSON.stringify([...s.m, s.logged])).not.toMatch(/Zebra|haircut|New_York|19:30/);
});

test("only the owner reads and only the exporter uploads, each on its own hostname", async () => {
  const s = setUp(), body = signed(await seal());
  for (const [url, method, headers, status] of [
    [APP, "GET", {}, 403], [APP, "GET", await as({ email: "other@example.com" }, "aud-app", { [DEVICE_HEADER]: DEV }), 403], [APP, "GET", await link("aud-app"), 403],
    [APP, "PUT", await owner(), 405], [INGEST, "GET", await link(), 405], [INGEST, "PUT", {}, 403], [INGEST, "PUT", await link("aud-app"), 403],
    [INGEST, "PUT", await link("aud-ingest", "wrong"), 403], [INGEST, "PUT", await as({ email: "owner@example.com" }, "aud-ingest", { "x-surface-publisher": "publisher" }), 403],
  ] as const)
    expect([url, method, (await s.ask(url, method, headers, method === "PUT" ? body : undefined)).status]).toEqual([url, method, status]);
  expect(s.m.size).toBe(0);
});

test("the push token alone uploads nothing: it takes the snapshot key's signature, over this very parcel", async () => {
  const s = setUp(), p = await seal(), good = signed(p);
  const bad: [unknown, number][] = [
    [p, 400], [{ parcel: p, key_id: idOf(keys) }, 400], [{ ...good, more: 1 }, 400], [{ ...good, parcel: { ...p, at: "soon" } }, 400], ["{", 400], ["x".repeat(PARCEL_BYTES_MAX + 1), 413],
    [{ ...good, sig: "" }, 403], [{ ...good, sig: "nope!" }, 403], [signed(p, stranger), 403], [signed(p, stranger, idOf(keys)), 403], [signed(p, old), 403],
    [{ ...good, parcel: { ...p, n: p.n + 1 } }, 403], [{ ...good, parcel: { ...p, keys: { [DEV]: p.keys[DEV] } } }, 403], [signed(p, keys, idOf(old)), 403],
  ];
  for (const [i, [body, status]] of bad.entries()) expect([i, await s.up(body)]).toEqual([i, status]);
  expect(s.m.size).toBe(0);
});

test("the snapshot's signature and the parcel's never pass for each other, though one key makes both", async () => {
  const s = setUp(), p = await seal(), key_id = idOf(keys), k = privateKey(keys.privatePem);
  const by = (bytes: Uint8Array) => toBase64(new Uint8Array(sign(null, bytes, k)));
  const fixtures = join(import.meta.dir, "..", "export", "fixtures"), text = (f: string) => readFileSync(join(fixtures, f), "utf8");
  const policy = makePolicy(text("private-terms.txt"), JSON.parse(text("exporter.json")));
  const shot = signSnapshot(buildSnapshot(join(fixtures, "synthetic"), policy, new Date(NOW), { seq: 7, commit: "c".repeat(40), policy: "7".repeat(64) }).snapshot, k, policy);
  const put = async (body: unknown) => (await s.ask(INGEST.replace("calendar", "snapshot"), "PUT", await link(), body)).status;
  const tag = "heycain-calendar-upload v1\n", plain = new TextEncoder().encode(canonical({ key_id, parcel: p }));
  expect(new TextDecoder().decode(parcelBytes(p, key_id))).toBe(tag + new TextDecoder().decode(plain));
  for (const sig of [shot.sig, by(signedBytes(shot)), by(plain)]) expect(await s.up({ parcel: p, key_id, sig })).toBe(403);
  for (const sig of [signed(p).sig, by(new TextEncoder().encode(tag + new TextDecoder().decode(signedBytes(shot))))]) expect(await put({ ...shot, sig })).toBe(403);
  expect([await s.up(signed(p)), await put(shot)]).toEqual([200, 200]);
  // The owner's reset empties the snapshot and leaves the calendar.
  const site = APP.replace("calendar", "snapshot"), id = (s.m.get("latest") as { id: string }).id;
  expect((await s.ask(site, "DELETE", await owner({ [RESET_HEADER]: id, origin: new URL(APP).origin }))).status).toBe(200);
  expect([(await s.ask(site, "GET", await owner())).status, (await s.read()).status]).toEqual([404, 200]);
});

test("an older parcel, or one sent again, never takes a newer one's place; nor does one from another time, even to an empty store", async () => {
  const s = setUp(), first = signed(await seal(NOW)), second = signed(await seal(NOW + 1000));
  expect([await s.up(first), await s.up(second), await s.up(second), await s.up(first)]).toEqual([200, 200, 409, 409]);
  expect(await s.up(signed(await seal(NOW + 2000, days("2027-01-05T13:58:59Z"))))).toBe(409);
  expect((await s.read()).body.n).toBe(NOW + 1000);
  // The refusal says what is held, so the link can step past it.
  expect((await s.ask(INGEST, "PUT", await link(), first)).body).toEqual({ error: expect.any(String), n: NOW + 1000, at: "2027-01-05T13:59:00Z" });
  const empty = setUp();
  expect(await empty.up(signed(await seal(NOW + 5 * 60_000 + 1)))).toBe(400);
  expect(await empty.up(signed({ ...(await seal()), at: "2027-01-05T14:05:01Z" }))).toBe(400);
  empty.clock.now += 5 * 60_000 + 1;
  expect(await empty.up(first)).toBe(400);
  // Two at once: whichever lands last, the higher number is held.
  const race = setUp();
  await Promise.all([race.up(second), race.up(first)]);
  expect((await race.read()).body.n).toBe(NOW + 1000);
});

test("the fullest days for the most devices, signed, are taken; one sealed for no device is too, and a device added before is told so", async () => {
  const s = setUp(), full = days();
  full.events = Array.from({ length: 300 }, (_, i) => ({ k: `k${String(i).padStart(4, "0")}`, t: "x".repeat(100), s: "2027-01-06", e: "2027-01-07", c: "me" as const }));
  for (let room = DAYS_BYTES_MAX - canonical(full).length, i = 0; room > 0; i++) { const add = Math.min(room, 100); full.events[i].t += "x".repeat(add); room -= add; }
  expect(canonical(full).length).toBe(DAYS_BYTES_MAX);
  const most = { ...Object.fromEntries(Array.from({ length: KEYS_MAX - 1 }, (_, i) => [i.toString(16).padStart(16, "0"), boxes[DEV2]])), [DEV]: boxes[DEV] };
  const body = signed(await seal(NOW, full, most));
  expect([Object.keys(body.parcel.keys).length, JSON.stringify(body).length <= PARCEL_BYTES_MAX, await s.up(body)]).toEqual([KEYS_MAX, true, 200]);
  expect(await openCalendar(one.privateKey, await rawOf(pi.publicKey), DEV, (await s.read()).body)).toEqual(full);
  const none = await seal(NOW + 1, days(), {});
  expect([none.keys, parcelProblem(none), await s.up(signed(none))]).toEqual([{}, null, 200]);
  expect(await s.read()).toEqual({ status: 410, body: { error: NOT_A_DEVICE } });
});

test("a device he removed is told so at once, and so is one that was never added; the others go on", async () => {
  const s = setUp();
  await s.up(signed(await seal()));
  expect((await s.read(DEV2)).status).toBe(200);
  expect(await s.up(signed(await seal(NOW + 1, days(), { [DEV]: boxes[DEV] })))).toBe(200);
  expect(await s.read(DEV2)).toEqual({ status: 410, body: { error: NOT_A_DEVICE } });
  expect((await s.read()).status).toBe(200);
  expect(await s.up(signed(await seal(NOW + 2, days(), {})))).toBe(200);
  expect((await s.read()).status).toBe(410);
  for (const h of [{}, { [DEVICE_HEADER]: "constructor" }]) expect((await s.ask(APP, "GET", await owner(h))).status).toBe(400);
});

test("a store that can't be read says so, never 'not a device'; a value it can't make sense of gives way to the next upload", async () => {
  expect([(await setUp(true).read()).status, await setUp(true).up(signed(await seal()))]).toEqual([503, 503]);
  const s = setUp();
  s.m.set("calendar", { v: 9 });
  expect((await s.read()).status).toBe(404);
  expect(await s.up(signed(await seal()))).toBe(200);
});

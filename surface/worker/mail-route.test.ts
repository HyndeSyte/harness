// PUT and GET /mail in the Worker: the calendar's route on the same table (src/calendar.ts ROADS), so the same rules
// hold, and the two pages never stand in for each other. calendar-route.test.ts holds every rule; this holds what a
// second page adds, a third (/life) and a fourth (/readings). Made-up values only.
import { beforeAll, expect, test } from "bun:test";
import { sign } from "node:crypto";
import { makeKeyPair, privateKey } from "../export/lib";
import { CALENDAR, type DaysAhead, sealCalendar } from "../shared/calendar";
import { toBase64 } from "../shared/canonical";
import { HOUSE, HOUSE_PARCEL_MAX, type House, openHouse, sealHouse } from "../shared/house";
import { LIFE, LIFE_PARCEL_MAX, type Life, openLife, sealLife } from "../shared/life";
import { MAIL, MAIL_PARCEL_MAX, type MailOwed, openMail, sealMail } from "../shared/mail";
import { DEVICE_HEADER, type Names, NOT_A_DEVICE, type Sealed, uploadBytes } from "../shared/sealed";
import { makeBoxPair, rawOf } from "../shared/talk";
import { ROADS } from "./src/calendar";
import { createWorker, type DOState, type Env, ROUTES, SnapshotStore } from "./src/worker";

const NOW = Date.parse("2027-01-07T14:00:00Z");
const TEAM = "https://mail-team.cloudflareaccess.com";
const APP = "https://surface.example.com", INGEST = "https://ingest.example.com";
const DEV = "0123456789abcdef", DEV2 = "fedcba9876543210";
const keys = makeKeyPair();
const key_id = keys.publicEntry.split(":")[0];
const list = (made = "2027-01-07T13:59:00Z"): MailOwed => ({
  v: 1, made, tz: "America/New_York", read: made, stop: null, more: 0,
  items: [{ k: "made-up-key-0000000001", what: "Send the signed zebra form back", who: "Maple School office", w: "office", n: "lapses", since: "2027-01-04", by: "2027-01-08", subj: "Trip form" }],
});
const days: DaysAhead = { v: 1, made: "2027-01-07T13:59:00Z", tz: "America/New_York", from: "2027-01-07", to: "2027-02-08", read: { me: null, family: null, work: null }, events: [], work: [] };
let rsa: CryptoKeyPair, certs = "", pi: CryptoKeyPair, one: CryptoKeyPair, boxes: Record<string, string>;
beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  certs = JSON.stringify({ keys: [{ ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "k" }] });
  pi = await makeBoxPair(); one = await makeBoxPair();
  boxes = { [DEV]: await rawOf(one.publicKey), [DEV2]: await rawOf((await makeBoxPair()).publicKey) };
});
const b64 = (v: string | Uint8Array) => Buffer.from(v).toString("base64url");
async function as(who: Record<string, unknown>, aud: string, more: Record<string, string>): Promise<Record<string, string>> {
  const body = `${b64(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64(JSON.stringify({ iss: TEAM, iat: NOW / 1000, exp: NOW / 1000 + 86_400, aud: [aud], ...who }))}`;
  return { "cf-access-jwt-assertion": `${body}.${b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(body))))}`, ...more };
}
function setUp() {
  const m = new Map<string, unknown>();
  let chain: Promise<unknown> = Promise.resolve();
  const state: DOState = {
    storage: { get: async (k) => m.get(k), put: async (k, v) => void m.set(k, structuredClone(v)), delete: async (k) => m.delete(k) },
    blockConcurrencyWhile<T>(f: () => Promise<T>) { const run = chain.then(f, f); chain = run.catch(() => {}); return run; },
  };
  const store = new SnapshotStore(state);
  const env: Env = {
    SNAPSHOT_PUBLIC_KEYS: keys.publicEntry, ACCESS_TEAM_DOMAIN: TEAM, APP_ACCESS_AUD: "aud-app", INGEST_ACCESS_AUD: "aud-ingest",
    OWNER_EMAIL: "owner@example.com", PUBLISHER_CLIENT_ID: "client.access", PUBLISHER_TOKEN: "publisher", APP_ORIGIN: APP, INGEST_HOSTNAME: "ingest.example.com",
    STORE: { idFromName: (n) => n, get: () => ({ fetch: (r) => store.fetch(r) }) },
  };
  const logged: string[] = [];
  const w = createWorker({ now: () => NOW, log: (l) => void logged.push(l), fetch: async () => new Response(certs) });
  const ask = async (url: string, method: string, headers: Record<string, string>, body?: unknown) => {
    const res = await w.fetch(new Request(url, { method, headers, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }), env);
    return { status: res.status, body: JSON.parse((await res.text()) || "null") };
  };
  return {
    m, logged, ask,
    up: async (path: string, body: unknown) => ask(INGEST + path, "PUT", await as({ common_name: "client.access" }, "aud-ingest", { "x-surface-publisher": "publisher" }), body),
    read: async (path: string, dev = DEV) => ask(APP + path, "GET", await as({ email: "owner@example.com" }, "aud-app", { [DEVICE_HEADER]: dev })),
  };
}
const signed = <P extends string>(road: Names<P>, parcel: Sealed<P>) => ({ parcel, key_id, sig: toBase64(new Uint8Array(sign(null, uploadBytes(road, parcel, key_id), privateKey(keys.privatePem)))) });
const mail = (n = NOW, l = list(), b = boxes) => sealMail(pi.privateKey, l, b, n);

test("the mail list goes up and comes back to an added device, which opens it; the Worker holds and logs nothing of his", async () => {
  const s = setUp();
  expect(await s.read("/mail")).toEqual({ status: 404, body: { error: "no mail list yet" } });
  expect((await s.up("/mail", signed(MAIL, await mail()))).status).toBe(200);
  const got = await s.read("/mail");
  expect(await openMail(one.privateKey, await rawOf(pi.publicKey), DEV, got.body)).toEqual(list());
  expect(JSON.stringify([...s.m, s.logged])).not.toMatch(/zebra|Maple|Trip|New_York/);
  expect((await s.up("/mail", "x".repeat(MAIL_PARCEL_MAX + 1))).status).toBe(413);
});

test("each page is held apart: neither's parcel, nor its signature, is taken at the other's address", async () => {
  const s = setUp(), m = await mail(), c = await sealCalendar(pi.privateKey, days, boxes, NOW);
  // The other page's parcel, rightly signed for its own page; then the same under this page's signature; then this
  // page's parcel under the other's signature.
  expect((await s.up("/mail", signed(CALENDAR, c))).status).toBe(400);
  expect((await s.up("/calendar", signed(MAIL, m))).status).toBe(400);
  expect((await s.up("/mail", { ...signed(MAIL, m), sig: signed(CALENDAR, { ...m, purpose: CALENDAR.purpose }).sig })).status).toBe(403);
  expect((await s.up("/calendar", { ...signed(CALENDAR, c), sig: signed(MAIL, { ...c, purpose: MAIL.purpose }).sig })).status).toBe(403);
  expect(s.m.size).toBe(0);
  expect([(await s.up("/mail", signed(MAIL, m))).status, (await s.up("/calendar", signed(CALENDAR, c))).status]).toEqual([200, 200]);
  expect([...s.m.keys()].sort()).toEqual(["calendar", "parcel:mail"]);
  expect([(await s.read("/mail")).body.purpose, (await s.read("/calendar")).body.purpose]).toEqual(["heycain-mail", "heycain-calendar"]);
});

test("an older list never takes a newer one's place, and a removed device is told so", async () => {
  const s = setUp(), first = signed(MAIL, await mail(NOW)), second = signed(MAIL, await mail(NOW + 1000));
  expect([(await s.up("/mail", first)).status, (await s.up("/mail", second)).status, (await s.up("/mail", second)).status]).toEqual([200, 200, 409]);
  expect((await s.up("/mail", first)).body).toEqual({ error: "not newer than the mail list held", n: NOW + 1000, at: "2027-01-07T13:59:00Z" });
  expect((await s.up("/mail", signed(MAIL, await mail(NOW + 2000, list(), { [DEV]: boxes[DEV] })))).status).toBe(200);
  expect(await s.read("/mail", DEV2)).toEqual({ status: 410, body: { error: NOT_A_DEVICE } });
  expect((await s.read("/mail")).status).toBe(200);
});

test("every sealed page has both its routes, reads for the owner's side and uploads for the publisher's, and no other", async () => {
  for (const path of Object.keys(ROADS)) expect([path, ROUTES.app[path], ROUTES.ingest[path]]).toEqual([path, ["GET"], ["PUT"]]);
  const s = setUp(), body = signed(MAIL, await mail());
  const owner = await as({ email: "owner@example.com" }, "aud-app", { [DEVICE_HEADER]: DEV, "x-surface-publisher": "publisher" });
  const link = await as({ common_name: "client.access" }, "aud-ingest", { "x-surface-publisher": "publisher" });
  for (const [url, method, headers, status] of [
    [APP, "PUT", owner, 405], [INGEST, "GET", link, 405], [INGEST, "PUT", {}, 403], [APP, "GET", {}, 403],
    [INGEST, "PUT", await as({ email: "owner@example.com" }, "aud-ingest", { "x-surface-publisher": "publisher" }), 403], [APP, "GET", await as({ common_name: "client.access" }, "aud-app", { [DEVICE_HEADER]: DEV }), 403],
  ] as const)
    expect([url, method, (await s.ask(`${url}/mail`, method, headers, method === "PUT" ? body : undefined)).status]).toEqual([url, method, status]);
  expect(s.m.size).toBe(0);
});

test("his open things go up and come back to an added device; the Worker holds and logs nothing of his; no other page's parcel or signature is taken there, nor theirs elsewhere", async () => {
  const s = setUp();
  const life: Life = { v: 1, made: "2027-01-07T13:59:00Z", tz: "America/New_York", things: [{ k: "made-up-key-0000000001", t: "Fix the zebra barn roof", a: "farm", who: "me", when: "week", cost: "about $1,900" }], duties: [], more: 7 };
  expect(await s.read("/life")).toEqual({ status: 404, body: { error: "no list of his things yet" } });
  const l = await sealLife(pi.privateKey, life, boxes, NOW), m = await mail();
  expect((await s.up("/life", signed(MAIL, m))).status).toBe(400);
  expect((await s.up("/mail", signed(LIFE, l))).status).toBe(413);
  expect((await s.up("/life", { ...signed(LIFE, l), sig: signed(MAIL, { ...l, purpose: MAIL.purpose }).sig })).status).toBe(403);
  expect(s.m.size).toBe(0);
  expect([(await s.up("/life", signed(LIFE, l))).status, (await s.up("/mail", signed(MAIL, m))).status]).toEqual([200, 200]);
  expect([...s.m.keys()].sort()).toEqual(["parcel:life", "parcel:mail"]);
  expect(await openLife(one.privateKey, await rawOf(pi.publicKey), DEV, (await s.read("/life")).body)).toEqual(life);
  expect(/zebra barn|1,900|New_York/.test(JSON.stringify([...s.m, s.logged]))).toBe(false);
  expect((await s.up("/life", "x".repeat(LIFE_PARCEL_MAX + 1))).status).toBe(413);
  expect((await s.up("/life", signed(LIFE, await sealLife(pi.privateKey, life, { [DEV]: boxes[DEV] }, NOW + 1000)))).status).toBe(200);
  expect(await s.read("/life", DEV2)).toEqual({ status: 410, body: { error: NOT_A_DEVICE } });
});

test("the readings of his home go up and come back to an added device; the Worker holds and logs none of them; another page's parcel or signature is not taken there", async () => {
  const s = setUp();
  const house: House = {
    v: 1, made: "2027-01-07T13:59:00Z", tz: "America/New_York", deg: "F", heard: "2027-01-07T13:58:00Z", q0: "2027-01-07T13:45:00Z", d0: "2027-01-07",
    reads: [{ k: "zebra_temp", name: "Zebra room", room: "Barn", kind: "temp", val: 68.5, at: "2027-01-07T13:58:00Z", qs: [68.5], days: [[61, 72, 67.5]] }],
  };
  expect(await s.read("/readings")).toEqual({ status: 404, body: { error: "no readings of his home yet" } });
  const h = await sealHouse(pi.privateKey, house, boxes, NOW), m = await mail();
  expect((await s.up("/readings", signed(MAIL, m))).status).toBe(400);
  expect((await s.up("/mail", signed(HOUSE, h))).status).toBe(413);
  expect((await s.up("/readings", { ...signed(HOUSE, h), sig: signed(LIFE, { ...h, purpose: LIFE.purpose }).sig })).status).toBe(403);
  expect(s.m.size).toBe(0);
  expect((await s.up("/readings", signed(HOUSE, h))).status).toBe(200);
  expect([...s.m.keys()]).toEqual(["parcel:readings"]);
  expect(await openHouse(one.privateKey, await rawOf(pi.publicKey), DEV, (await s.read("/readings")).body)).toEqual(house);
  expect(/zebra|68\.5|New_York/i.test(JSON.stringify([...s.m, s.logged]))).toBe(false);
  expect((await s.up("/readings", "x".repeat(HOUSE_PARCEL_MAX + 1))).status).toBe(413);
  expect((await s.up("/readings", signed(HOUSE, await sealHouse(pi.privateKey, house, { [DEV]: boxes[DEV] }, NOW + 1000)))).status).toBe(200);
  expect(await s.read("/readings", DEV2)).toEqual({ status: 410, body: { error: NOT_A_DEVICE } });
});

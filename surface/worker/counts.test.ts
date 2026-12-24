// Use counts: who may add and read them, what they can hold, and how long they are kept. Made-up values only.
import { beforeAll, beforeEach, expect, test } from "bun:test";
import { makeKeyPair } from "../export/lib";
import { DEVICES, systemOf } from "../shared/visit";
import { COUNTS, countVisit, DAY_MAX, dayOf } from "./src/counts";
import { createWorker, SnapshotStore, type Env } from "./src/worker";

const TEAM = "https://counts-team.cloudflareaccess.com";
const APP = "https://surface.example.com";
const NOON = Date.parse("2027-03-20T16:00:00Z");
const DAY = 86_400_000;
let rsa: CryptoKeyPair;
let certs = "";
beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  certs = JSON.stringify({ keys: [{ ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "k" }] });
});

let now = NOON;
let mem: Map<string, unknown>;
let env: Env;
const stateOf = () => {
  let chain: Promise<unknown> = Promise.resolve();
  const storage = {
    get: async (k: string) => structuredClone(mem.get(k)),
    put: async (k: string, v: unknown) => void mem.set(k, structuredClone(v)),
    delete: async (k: string) => mem.delete(k),
  };
  return { storage, blockConcurrencyWhile: <T>(f: () => Promise<T>) => { const run = chain.then(f, f); chain = run.catch(() => {}); return run; } };
};
beforeEach(() => {
  now = NOON;
  mem = new Map();
  const store = new SnapshotStore(stateOf(), {}, { fetch, now: () => now });
  env = {
    SNAPSHOT_PUBLIC_KEYS: makeKeyPair().publicEntry, ACCESS_TEAM_DOMAIN: TEAM, APP_ACCESS_AUD: "aud-app", INGEST_ACCESS_AUD: "aud-ingest", OWNER_EMAIL: "owner@example.com",
    PUBLISHER_CLIENT_ID: "client.access", PUBLISHER_TOKEN: "publisher", APP_ORIGIN: APP, INGEST_HOSTNAME: "ingest.example.com",
    STORE: { idFromName: (n) => n, get: () => store },
  };
});

const b64 = (v: string | Uint8Array) => Buffer.from(v).toString("base64url");
async function ask(method: string, body?: unknown, over: Record<string, string> = {}, who: Record<string, unknown> = { email: "owner@example.com" }) {
  const text = `${b64(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64(JSON.stringify({ iss: TEAM, exp: now / 1000 + 600, aud: ["aud-app"], ...who }))}`;
  const jwt = `${text}.${b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(text))))}`;
  const headers = { "cf-access-jwt-assertion": jwt, origin: APP, "x-surface-reset": "counts", "content-type": "application/json", ...over };
  const res = await createWorker({ now: () => now, fetch: async () => new Response(certs) }).fetch(new Request(`${APP}/counts`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env);
  return [res.status, await res.json()] as [number, Record<string, unknown>];
}
const HOME = { screen: "home", device: "iPhone" };

test("a screen opened is one more for its kind of device that day; the week's total has nothing else in it", async () => {
  expect(await ask("POST", HOME)).toEqual([202, { counted: true }]);
  await ask("POST", HOME);
  await ask("POST", { screen: "area", device: "a device" });
  now += 6 * DAY;
  await ask("POST", { screen: "roadmap", device: "Windows" });
  expect(await ask("GET")).toEqual([200, { v: 1, days: 7, total: 4, screens: { home: 2, area: 1, roadmap: 1 }, devices: { iPhone: 2, "a device": 1, Windows: 1 } }]);
  expect([...mem]).toEqual([[COUNTS, { "2027-03-20": { "home iPhone": 2, "area a device": 1 }, "2027-03-26": { "roadmap Windows": 1 } }]]);
  now += DAY;
  expect((await ask("GET"))[1].total).toBe(1);
});

test("openings with no signal are told by device beside the screens, never among them", async () => {
  await ask("POST", HOME);
  expect(await ask("POST", { screen: "no-signal", device: "iPhone" })).toEqual([202, { counted: true }]);
  await ask("POST", { screen: "no-signal", device: "iPhone" });
  expect((await ask("GET"))[1]).toEqual({ v: 1, days: 7, total: 1, screens: { home: 1 }, devices: { iPhone: 1 }, noSignal: { iPhone: 2 } });
});

test("Listen begun, openings from an alert and how Turn on ended are told by device, each apart, and dropped with the rest", async () => {
  await ask("POST", HOME);
  expect(await ask("POST", { screen: "listen", device: "iPhone" })).toEqual([202, { counted: true }]);
  // A tapped alert comes from the service worker with no device: the Worker tells it from the request, and only for that word.
  const phone = { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15" };
  for (const body of [{ screen: "from-alert" }, { screen: "from-alert", device: "iPhone" }]) expect(await ask("POST", body, phone)).toEqual([202, { counted: true }]);
  for (const body of [{ screen: "home" }, { screen: "listen" }, { device: "iPhone" }, {}]) expect((await ask("POST", body, phone))[0]).toBe(400);
  await ask("POST", { screen: "listen", device: "Windows" });
  const tries = { turnedOn: "on-worked", saidNo: "on-no", deviceRefused: "on-refused", pushFailed: "on-push", workerFailed: "on-worker" };
  for (const screen of Object.values(tries)) await ask("POST", { screen, device: "iPad" });
  expect((await ask("GET"))[1]).toEqual({ v: 1, days: 7, total: 1, screens: { home: 1 }, devices: { iPhone: 1 }, listen: { iPhone: 1, Windows: 1 }, fromAlert: { iPhone: 2 }, ...Object.fromEntries(Object.keys(tries).map((name) => [name, { iPad: 1 }])) });
  now += 91 * DAY;
  await ask("POST", HOME);
  expect(Object.keys(mem.get(COUNTS) as object)).toHaveLength(1);
});

test("no more than a day's most are written, and the rest of that day's are let go without a fault", async () => {
  mem.set(COUNTS, { [dayOf(now)]: { "home iPhone": DAY_MAX - 1 } });
  for (const total of [DAY_MAX, DAY_MAX, DAY_MAX]) expect([(await ask("POST", HOME))[0], (await ask("GET"))[1].total]).toEqual([202, total]);
  now += DAY;
  await ask("POST", HOME);
  expect((await ask("GET"))[1].total).toBe(DAY_MAX + 1);
});

test("only the owner, from the site, and only known names and nothing more", async () => {
  for (const [want, body, over, who] of [
    [403, HOME, {}, { email: "other@example.com" }],
    [403, HOME, {}, { common_name: "client.access" }],
    [403, HOME, { origin: "https://elsewhere.example" }, undefined],
    [403, HOME, { "x-surface-reset": "alerts" }, undefined],
    [415, HOME, { "content-type": "text/plain" }, undefined],
    [400, { ...HOME, screen: "area/farm" }, {}, undefined],
    [400, { ...HOME, screen: ["home"] }, {}, undefined],
    [400, { ...HOME, device: "His phone" }, {}, undefined],
    [400, { ...HOME, at: "2027-03-20T16:00:00Z" }, {}, undefined],
    [400, null, {}, undefined],
    [400, { ...HOME, screen: "x".repeat(3000) }, {}, undefined],
  ] as const)
    expect([body, (await ask("POST", body, over, who))[0]]).toEqual([body, want]);
  for (const who of [{ email: "other@example.com" }, { common_name: "client.access" }]) expect((await ask("GET", undefined, {}, who))[0]).toBe(403);
  expect(mem.size).toBe(0);
});

test("a day is home's day, and is gone after 90: a read leaves it out and writes nothing, the next visit drops it", async () => {
  expect([dayOf(Date.parse("2027-03-21T03:59:00Z")), dayOf(Date.parse("2027-03-21T04:00:00Z"))]).toEqual(["2027-03-20", "2027-03-21"]);
  const visit = { screen: "home", device: "iPad" };
  await countVisit(stateOf(), visit, NOON);
  await countVisit(stateOf(), visit, NOON + 89 * DAY);
  const days = () => Object.keys(mem.get(COUNTS) as object);
  expect(days()).toEqual(["2027-03-20", "2027-06-17"]);
  expect((await countVisit(stateOf(), null, NOON + 90 * DAY))?.total).toBe(1);
  expect(days()).toHaveLength(2);
  await countVisit(stateOf(), visit, NOON + 90 * DAY);
  expect(days()).toEqual(["2027-06-17", "2027-06-18"]);
});

test("a storage that refuses is 503, and its error never leaves the lock, which would restart the store", async () => {
  let left = 0;
  const { storage, blockConcurrencyWhile } = stateOf();
  const refuse = async () => { throw new Error("storage full"); };
  const broken = { storage: { ...storage, put: refuse }, blockConcurrencyWhile: <T>(f: () => Promise<T>) => blockConcurrencyWhile(() => f().catch((e) => { left++; throw e; })) };
  const store = new SnapshotStore(broken, {}, { fetch, now: () => now });
  env.STORE = { idFromName: (n) => n, get: () => store };
  expect([(await ask("POST", HOME))[0], (await ask("GET"))[0]]).toEqual([503, 200]);
  broken.storage.get = refuse;
  expect([(await ask("GET"))[0], left]).toEqual([503, 0]);
});

test("every kind of device the app can name is one the Worker takes", () => {
  for (const ua of ["iPhone", "iPad", "Macintosh", "Windows", "Android", "Linux", "CrOS", ""]) expect(DEVICES).toContain(systemOf(ua));
});

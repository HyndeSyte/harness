// Use counts: who may add and read them, what they can hold, and how long they are kept. Made-up values only.
import { beforeAll, beforeEach, expect, test } from "bun:test";
import { SCREENS as APP_SCREENS } from "../app/src/counts";
import { systemOf } from "../app/src/answers";
import { makeKeyPair } from "../export/lib";
import { COUNTS, countVisit, dayOf, DEVICES, SCREENS } from "./src/counts";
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

test("a day is home's day, and goes after 90, on a read too", async () => {
  expect([dayOf(Date.parse("2027-03-21T03:59:00Z")), dayOf(Date.parse("2027-03-21T04:00:00Z"))]).toEqual(["2027-03-20", "2027-03-21"]);
  const visit = { screen: "home", device: "iPad" };
  await countVisit(stateOf(), visit, NOON);
  await countVisit(stateOf(), null, NOON + 89 * DAY);
  expect(Object.keys(mem.get(COUNTS) as object)).toEqual(["2027-03-20"]);
  expect((await countVisit(stateOf(), null, NOON + 90 * DAY)).total).toBe(0);
  expect(mem.get(COUNTS)).toEqual({});
});

test("the app and the Worker name the same screens and kinds of device", () => {
  expect([...APP_SCREENS]).toEqual(SCREENS);
  for (const ua of ["iPhone", "iPad", "Macintosh", "Windows", "Android", "Linux", "CrOS", ""]) expect(DEVICES).toContain(systemOf(ua));
});

// GET /outages in the Worker: who may ask, what is asked of the outside service, and how long an answer is
// kept. The count itself is outages.test.ts. Made-up values only.
import "../../cain/tests/own-git.ts";
import { beforeAll, expect, test } from "bun:test";
import { makeKeyPair } from "../export/lib";
import type { Rules } from "./src/outages";
import { CACHE_CONTROL, createWorker, MAX_BYTES, OUTAGES_API as API, OUTAGES_KEEP_MS, OUTAGES_KEEP_UNKNOWN_MS, type Env } from "./src/worker";

const NOW = Date.parse("2027-03-20T12:00:00Z");
const EXAMPLE: Rules = { from: "2027-01-10T00:00:00Z", app: { name: "one", id: "aaaaaaaa", periodS: 300, graceS: 600 }, parts: { name: "two", id: "bbbbbbbb", periodS: 300, graceS: 1200 } };
const KEYS = ["a".repeat(40), "b".repeat(40)];
const CHECKS = [EXAMPLE.app, EXAMPLE.parts].map((c, i) => ({ name: c.name, timeout: c.periodS, grace: c.graceS, status: "up", last_ping: "2027-03-20T11:59:00+00:00", manual_resume: false, unique_key: KEYS[i] }));
const FLIPS = KEYS.map((k) => `${API}${k}/flips/`);

const TEAM = "https://outages-team.cloudflareaccess.com";
const APP = "https://surface.example.com";
const INGEST = "https://ingest.example.com";
// The store must never be asked: the count takes nothing from the snapshot.
const env = (over: Partial<Env> = {}): Env => ({
  SNAPSHOT_PUBLIC_KEYS: makeKeyPair().publicEntry, ACCESS_TEAM_DOMAIN: TEAM, APP_ACCESS_AUD: "aud-app", INGEST_ACCESS_AUD: "aud-ingest",
  OWNER_EMAIL: "owner@example.com", PUBLISHER_CLIENT_ID: "client.access", PUBLISHER_TOKEN: "publisher", APP_ORIGIN: APP, INGEST_HOSTNAME: "ingest.example.com",
  OUTAGES_READ_KEY: "read-only-key", STORE: { idFromName: () => { throw new Error("the store was asked"); }, get: () => { throw new Error("the store was asked"); } }, ...over,
});
let rsa: CryptoKeyPair;
let certs = "";
beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  certs = JSON.stringify({ keys: [{ ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "k" }] });
});
const b64 = (v: string | Uint8Array) => Buffer.from(v).toString("base64url");
async function signedIn(who: Record<string, unknown> = { email: "owner@example.com" }, aud = "aud-app"): Promise<Record<string, string>> {
  const body = `${b64(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64(JSON.stringify({ iss: TEAM, iat: NOW / 1000, exp: NOW / 1000 + 86_400, aud: [aud], ...who }))}`;
  return { "cf-access-jwt-assertion": `${body}.${b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(body))))}` };
}
type Over = (url: string, init?: RequestInit) => Promise<Response> | Response | undefined;
function setUp(over: Over = () => undefined, rules: Rules | undefined = EXAMPLE) {
  const clock = { now: NOW };
  const asked: { url: string; init?: RequestInit }[] = [];
  const logged: string[] = [];
  const w = createWorker({
    now: () => clock.now,
    log: (l) => void logged.push(l),
    outageRules: rules,
    fetch: async (url, init) => {
      if (url === `${TEAM}/cdn-cgi/access/certs`) return new Response(certs);
      asked.push({ url, init });
      return (await over(url, init)) ?? Response.json(url === API ? { checks: CHECKS } : [{ timestamp: "2027-01-01T00:00:00+00:00", up: 1 }]);
    },
  });
  const ask = async (e = env()): Promise<unknown> => (await w.fetch(new Request(`${APP}/outages`, { headers: await signedIn() }), e)).json();
  return { w, ask, clock, asked, logged };
}
const NONE = { v: 1, state: "counted", days: 30, count: 0, open: false };
const UNKNOWN = { v: 1, state: "unknown" };
const OFF = { v: 1, state: "off" };

test("the owner only, on the app hostname only; a refusal asks the service nothing", async () => {
  const { w, asked } = setUp();
  const exporter = async (aud: string) => ({ ...(await signedIn({ common_name: "client.access" }, aud)), "x-surface-publisher": "publisher" });
  for (const [url, method, headers, status] of [
    [`${APP}/outages`, "GET", {}, 403],
    [`${APP}/outages`, "GET", await exporter("aud-app"), 403],
    [`${APP}/outages`, "GET", await signedIn({ email: "other@example.com" }), 403],
    [`${APP}/outages`, "GET", await signedIn(undefined, "aud-ingest"), 403],
    [`${APP}/outages`, "POST", await signedIn(), 405],
    [`${INGEST}/outages`, "GET", await exporter("aud-ingest"), 404],
    [`${INGEST}/outages`, "GET", await signedIn(), 404],
  ] as const) {
    const res = await w.fetch(new Request(url, { method, headers }), env());
    expect([url, method, res.status, res.headers.get("cache-control")]).toEqual([url, method, status, CACHE_CONTROL]);
    expect(await res.text()).not.toContain("state");
  }
  expect(asked).toEqual([]);
});

test("off, asking nothing, with no start time or no key; a value missing is unknown, asking nothing", async () => {
  const blank = setUp(undefined, { ...EXAMPLE, from: "" });
  expect(await blank.ask()).toEqual(OFF);
  const on = setUp();
  for (const OUTAGES_READ_KEY of [undefined, " "]) expect(await on.ask(env({ OUTAGES_READ_KEY }))).toEqual(OFF);
  const half = setUp(undefined, { ...EXAMPLE, parts: { ...EXAMPLE.parts, graceS: null } });
  expect([await half.ask(), half.logged]).toEqual([UNKNOWN, ["outages: not counted: setup"]]);
  expect([...blank.asked, ...on.asked, ...half.asked]).toEqual([]);
});

test("three reads, the key in a header only, no redirect followed; kept 5 minutes, an unknown 1 minute", async () => {
  let broken = false;
  const { ask, asked, clock } = setUp(() => (broken ? new Response("", { status: 500 }) : undefined));
  expect(await ask()).toEqual(NONE);
  expect(asked.map((a) => a.url)).toEqual([API, ...FLIPS]);
  for (const { init } of asked) expect([init?.method ?? "GET", init?.redirect, new Headers(init?.headers).get("x-api-key")]).toEqual(["GET", "manual", "read-only-key"]);
  broken = true;
  for (const [ms, answer, asks] of [[OUTAGES_KEEP_MS - 1, NONE, 3], [1, UNKNOWN, 4], [OUTAGES_KEEP_UNKNOWN_MS - 1, UNKNOWN, 4]] as const) {
    clock.now += ms;
    expect([await ask(), asked.length]).toEqual([answer, asks]);
  }
  broken = false;
  clock.now += 1;
  expect([await ask(), asked.length]).toEqual([NONE, 7]);
});

test("a read that fails, redirects, is too big, isn't JSON or takes over 5 seconds: unknown, one fixed word logged", async () => {
  const hang: Over = (_url, init) => new Promise((_ok, no) => init?.signal?.addEventListener("abort", () => no(new Error("late"))));
  const cases: [string, Over][] = [
    ...[401, 403, 429, 500].map((status): [string, Over] => ["read", () => new Response("private words", { status })]),
    ["read", () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } })],
    ["read", () => { throw new Error("private words"); }],
    ["shape", () => new Response("<html>private words")],
    ["shape", () => new Response(`[]${" ".repeat(MAX_BYTES)}`)],
    ["read", hang],
  ];
  await Promise.all(cases.flatMap(([why, make]) => [API, ...FLIPS].map(async (at) => {
    const s = setUp((url, init) => (url === at ? make(url, init) : undefined));
    expect([at, why, await s.ask(), s.logged]).toEqual([at, why, UNKNOWN, [`outages: not counted: ${why}`]]);
  })));
}, 15_000);

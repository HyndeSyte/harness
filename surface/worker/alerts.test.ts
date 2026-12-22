// Alerts in the Worker and its store: which questions bring one, when, to which devices, and who may turn them on.
// Made-up values only; the push services are stood in for.
import { beforeAll, beforeEach, expect, test } from "bun:test";
import { makeKeyPair } from "../export/lib";
import { DEVICES, DEVICES_MAX, isPushAddress, sendAt, STATE, TRIES_MIN } from "./src/alerts";
import { CACHE_CONTROL, createWorker, SnapshotStore, type Env } from "./src/worker";

const DAY = Date.parse("2027-03-20T16:00:00Z"); // noon at home
const MIN = 60_000;
const TEAM = "https://alerts-team.cloudflareaccess.com";
const APP = "https://surface.example.com";
const PHONE = "https://web.push.apple.com/phone";
const PC = "https://fcm.googleapis.com/fcm/send/pc";
const q = (n: number) => `1${String(n).padStart(17, "0")}`;

let rsa: CryptoKeyPair;
let certs = "";
let PUSH_KEY = "";
beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  certs = JSON.stringify({ keys: [{ ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "k" }] });
  PUSH_KEY = await new Response(Bun.spawn([process.execPath, `${import.meta.dir}/push-key.ts`], { stdout: "pipe" }).stdout).text();
});

// One store object, its alarm, and the push services: what each address answers.
let now = DAY;
let mem: Map<string, unknown>;
let alarm: number | null;
let sent: { url: string; init: RequestInit }[];
let answers: Record<string, number>;
let logged: string[];
let store: SnapshotStore;
let during: (() => Promise<unknown>) | null;
let full: boolean; // the store refuses every write
let env: Env;
beforeEach(() => {
  now = DAY;
  mem = new Map();
  alarm = null;
  sent = [];
  answers = {};
  logged = [];
  during = null;
  full = false;
  env = {
    SNAPSHOT_PUBLIC_KEYS: makeKeyPair().publicEntry, ACCESS_TEAM_DOMAIN: TEAM, APP_ACCESS_AUD: "aud-app", INGEST_ACCESS_AUD: "aud-ingest", OWNER_EMAIL: "owner@example.com",
    PUBLISHER_CLIENT_ID: "client.access", PUBLISHER_TOKEN: "publisher", APP_ORIGIN: APP, INGEST_HOSTNAME: "ingest.example.com", PUSH_KEY,
    STORE: { idFromName: (n) => n, get: () => store },
  };
  restart();
});
function restart() {
  let chain: Promise<unknown> = Promise.resolve();
  const storage = {
    get: async (k: string) => structuredClone(mem.get(k)),
    put: async (k: string, v: unknown) => {
      if (full) throw new Error("no write");
      mem.set(k, structuredClone(v));
    },
    delete: async (k: string) => mem.delete(k),
    setAlarm: async (at: number) => void (alarm = at),
  };
  const fetch = async (url: string, init: RequestInit = {}) => {
    sent.push({ url, init });
    await during?.();
    if (answers[url] === 0) throw new Error("no answer");
    return new Response(null, { status: answers[url] ?? 201 });
  };
  store = new SnapshotStore({ storage, blockConcurrencyWhile: <T>(f: () => Promise<T>) => { const run = chain.then(f, f); chain = run.catch(() => {}); return run; } }, env, { fetch, now: () => now, log: (l) => void logged.push(l) });
}

// An upload showing these questions, newest first; `more` more are only counted.
let seq = 0;
async function upload(ids: number[], { more = 0, words = "Which day?", same = false } = {}) {
  if (!same) seq++;
  const at = new Date(now).toISOString();
  const waiting = ids.map((n) => ({ text: words, link: `https://discord.com/channels/@me/${q(0)}/${q(n)}`, posted: at, item: null }));
  const candidate = { id: seq.toString(16).padStart(64, "0"), made_at: at, received_at: at, key_id: "k", revision: { seq, commit: "c".repeat(40), policy: "7".repeat(64) }, snapshot: { version: 5, waiting, waiting_more: more } };
  const res = await store.fetch(new Request("https://store/latest", { method: "PUT", body: JSON.stringify({ candidate, active_keys: ["k"] }) }));
  return ((await res.json()) as { result: string }).result;
}
// Runs the alarm when its time has come, as the runtime does; the addresses it sent to.
async function ring(at = now) {
  now = at;
  sent = [];
  if (alarm !== null && alarm <= now) {
    alarm = null;
    await store.alarm();
  }
  return sent.map((s) => s.url);
}
const post = async (url: string, on?: boolean) => {
  const res = await store.fetch(new Request("https://store/alerts", { method: "POST", body: JSON.stringify({ url, on }) }));
  return (await res.json()) as { on: boolean | "full"; last: string[]; failed: unknown };
};
const last = async () => (await post(PHONE)).last;

test("a new question sends each device one empty push, signed for its service, and nothing of the question", async () => {
  await post(PHONE, true);
  await post(PC, true);
  await upload([1]);
  expect(await ring()).toEqual([]); // already waiting when alerts began
  await upload([2, 1], { words: "A private question?" });
  expect((await ring()).sort()).toEqual([PC, PHONE]);
  const { d: _, ...pub } = JSON.parse(PUSH_KEY);
  for (const { url, init } of sent) {
    const h = init.headers as Record<string, string>;
    expect([init.method, init.body, init.redirect, Object.keys(h).sort()]).toEqual(["POST", undefined, "manual", ["authorization", "topic", "ttl", "urgency"]]);
    const [, jwt, k] = /^vapid t=(\S+), k=(\S+)$/.exec(h.authorization)!;
    const [head, body, sig] = jwt.split(".");
    const key = await crypto.subtle.importKey("jwk", pub, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(sig, "base64url"), Buffer.from(`${head}.${body}`))).toBe(true);
    expect(Buffer.from(await crypto.subtle.exportKey("raw", key)).toString("base64url")).toBe(k);
    const claims = JSON.parse(Buffer.from(body, "base64url").toString());
    expect([claims.aud, claims.sub, claims.exp > now / 1000, claims.exp < now / 1000 + 86_400]).toEqual([new URL(url).origin, APP, true, true]);
    expect(JSON.stringify(init)).not.toContain("private");
  }
  expect(await last()).toEqual([q(2)]);
  // The same signature serves the next one within 12 hours.
  const signed = new Set(sent.map((s) => JSON.stringify(s.init.headers)));
  await upload([3, 2, 1]);
  await ring(now + 60 * MIN);
  expect(new Set(sent.map((s) => JSON.stringify(s.init.headers)))).toEqual(signed);
});

test("once per question: not on a repeat upload, a re-export, new words, or a row that drops out and comes back", async () => {
  await post(PHONE, true);
  await upload([]);
  await upload([1]);
  expect(await ring()).toEqual([PHONE]);
  expect(await upload([1], { same: true })).toBe("same");
  await upload([1]);
  await upload([1], { words: "Which day, again?" });
  await upload([]);
  await upload([1]);
  restart();
  await upload([1]);
  expect([alarm, await ring()]).toEqual([null, []]);
  // One posted earlier that only now has its buttons is still a new question.
  await upload([5, 1]);
  await ring();
  await upload([5, 3, 1]);
  expect(await ring()).toEqual([PHONE]);
});

test("several at once are one alert; an old one coming into view past the 50 shown is not new", async () => {
  await post(PHONE, true);
  await upload([]);
  await upload([4, 3, 2]);
  expect([await ring(), await last()]).toEqual([[PHONE], [q(4), q(3), q(2)]]);
  await upload([9, 8, 7], { more: 3 });
  await ring();
  await upload([9, 8, 6], { more: 2 });
  expect(await ring()).toEqual([]);
});

test("answered before it goes out: in the new snapshot, or on its way from the site, brings nothing", async () => {
  await post(PHONE, true);
  await upload([]);
  await upload([1]);
  await upload([]);
  expect(await ring()).toEqual([]);
  await upload([2]);
  const answer = { v: 1, purpose: "heycain-answer", card: q(2), rev: "fedcba9876543210", choice: 0, label: "Yes", at: new Date(now).toISOString(), nonce: "1".padStart(32, "0"), device: "0123456789abcdef" };
  const queued = await store.fetch(new Request("https://store/answers/append", { method: "POST", body: JSON.stringify({ route: "answers", now, body: { kind: "answer", answer, sig: "AAAA" } }) }));
  expect(await queued.json()).toMatchObject({ result: "queued" });
  expect(await ring()).toEqual([]);
});

test("from 10 PM to 7 AM home's time it waits, then goes once if anything is still open, both sides of a clock change", async () => {
  await post(PHONE, true);
  await upload([]);
  for (const [at, goes] of [
    ["2027-03-21T01:59:00Z", "2027-03-21T01:59:00Z"], // 9:59 PM
    ["2027-03-21T02:00:00Z", "2027-03-21T11:00:00Z"],
    ["2027-03-21T10:59:59Z", "2027-03-21T11:00:00Z"],
    ["2027-03-14T04:30:00Z", "2027-03-14T11:00:00Z"], // the clocks go forward that night
    ["2027-11-07T03:30:00Z", "2027-11-07T12:00:00Z"], // and back
  ])
    expect([at, new Date(sendAt(Date.parse(at))).toISOString()]).toEqual([at, new Date(goes).toISOString()]);
  now = Date.parse("2027-03-21T03:00:00Z");
  await upload([1]);
  now += 60 * MIN;
  await upload([2, 1]);
  await upload([2]);
  expect(await ring()).toEqual([]);
  expect([await ring(Date.parse("2027-03-21T11:00:00Z")), await last()]).toEqual([[PHONE], [q(2)]]);
  expect([alarm, await ring(now + 60 * MIN)]).toEqual([null, []]);
});

test("a dead address is forgotten, a removed device gets nothing, and a failed send is tried again for that device only", async () => {
  await post(PHONE, true);
  await post(PC, true);
  await upload([]);
  answers[PC] = 410;
  await upload([1]);
  await ring();
  expect([mem.get(DEVICES), alarm]).toEqual([[PHONE], null]);
  await post(PC, true);
  answers = { [PHONE]: 503 };
  await upload([2, 1]);
  expect((await ring()).length).toBe(2);
  expect(logged).toEqual(["alerts: 1 not sent: 503"]);
  answers = { [PHONE]: 0 };
  for (const m of TRIES_MIN) expect(await ring(now + m * MIN)).toEqual([PHONE]);
  expect(alarm).toBe(null);
  await upload([3, 2, 1]);
  await post(PHONE, false);
  expect(await ring()).toEqual([PC]);
  expect(logged.join()).not.toContain("https");
});

test("a question that comes while one is being sent gets its own alert, and an upload never fails over alerts", async () => {
  await post(PHONE, true);
  await upload([]);
  await upload([1]);
  during = async () => { during = null; await upload([2, 1]); };
  expect(await ring()).toEqual([PHONE]);
  expect([await ring(), await last(), alarm]).toEqual([[PHONE], [q(2)], null]);
  mem.set(STATE, "broken");
  expect(await upload([3])).toBe("stored");
});

test("a run cut off after some pushes went out is run again for the devices still owed, and no other", async () => {
  await post(PHONE, true);
  await post(PC, true);
  await upload([]);
  await upload([1]);
  // The phone's push is taken; the object ends while the other's is on its way, and the runtime runs the alarm again.
  let cut = () => {};
  const over = new Promise<void>((r) => (cut = r));
  let phoneDone = false;
  during = async () => {
    if (sent[sent.length - 1].url === PHONE && !phoneDone) return void (phoneDone = true);
    cut();
    await new Promise(() => {});
  };
  void ring();
  await over;
  await Bun.sleep(5);
  during = null;
  restart();
  alarm = now;
  expect(await ring()).toEqual([PC]);
  expect([(mem.get(STATE) as { due: string[] }).due, alarm, await ring()]).toEqual([[], null, []]);
});

test("a store that can't write once the pushes are out never fails the alarm, which would send them again", async () => {
  await post(PHONE, true);
  await upload([]);
  await upload([1]);
  during = async () => void (full = true);
  expect(await ring()).toEqual([PHONE]); // it ended without an error
  expect([alarm, new Set(logged)]).toEqual([null, new Set(["alerts: what was sent could not be written down"])]);
  // Before anything is sent an error does come out, so the runtime tries again.
  during = null;
  full = false;
  await upload([2, 1]);
  full = true;
  await expect(ring()).rejects.toThrow("no write");
  expect(sent).toEqual([]);
});

test("a device its push service refuses is said to be failing, with the status and the time, until a push goes through", async () => {
  await post(PHONE, true);
  await post(PC, true);
  await upload([]);
  answers = { [PHONE]: 403 };
  await upload([1]);
  await ring();
  for (const m of TRIES_MIN) await ring(now + m * MIN);
  const failed = { status: 403, at: new Date(now).toISOString() };
  expect([alarm, (await post(PHONE)).failed, (await post(PC)).failed]).toEqual([null, failed, null]);
  expect((await ask("GET"))[1].failed).toEqual(failed);
  answers = {};
  await upload([2, 1]);
  await ring();
  expect([(await post(PHONE)).failed, (await ask("GET"))[1].failed]).toEqual([null, null]);
  // Turned off and on again, it starts afresh; one that is off is not failing.
  answers = { [PHONE]: 0 };
  await upload([3, 2, 1]);
  await ring();
  expect((await post(PHONE)).failed).toMatchObject({ status: 0 });
  await post(PHONE, false);
  await post(PHONE, true);
  expect((await post(PHONE)).failed).toBe(null);
});

test("the sender is the site's plain origin, whatever is around it in the setting", async () => {
  env.APP_ORIGIN = ` ${APP}/ `;
  restart();
  await post(PHONE, true);
  await upload([]);
  await upload([1]);
  await ring();
  const jwt = /t=[^.]+\.([^.]+)/.exec((sent[0].init.headers as Record<string, string>).authorization)![1];
  expect(JSON.parse(Buffer.from(jwt, "base64url").toString()).sub).toBe(APP);
});

test("without the key nothing is noted or sent", async () => {
  delete env.PUSH_KEY;
  restart();
  await upload([1]);
  await upload([2, 1]);
  expect([alarm, [...mem.keys()]]).toEqual([null, ["latest"]]);
});

const b64 = (v: string | Uint8Array) => Buffer.from(v).toString("base64url");
async function ask(method: string, body?: unknown, over: Record<string, string> = {}, who: Record<string, unknown> = { email: "owner@example.com" }) {
  const text = `${b64(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64(JSON.stringify({ iss: TEAM, exp: now / 1000 + 600, aud: ["aud-app"], ...who }))}`;
  const jwt = `${text}.${b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(text))))}`;
  const headers = { "cf-access-jwt-assertion": jwt, origin: APP, "x-surface-reset": "alerts", "content-type": "application/json", ...over };
  const w = createWorker({ now: () => now, fetch: async () => new Response(certs) });
  const res = await w.fetch(new Request(`${APP}/alerts`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env);
  expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
  return [res.status, await res.json()] as [number, Record<string, unknown>];
}

test("the route: the owner alone turns a device on, asks and turns it off; no answer carries an address", async () => {
  const [status, got] = await ask("GET");
  expect([status, got]).toEqual([200, { v: 1, key: expect.stringMatching(/^[\w-]{87}$/), on: false, last: [], failed: null }]);
  expect(await ask("POST", { url: PHONE, on: true })).toEqual([200, { ...got, on: true }]);
  expect(await ask("POST", { url: PHONE })).toEqual([200, { ...got, on: true }]);
  expect(await ask("GET")).toEqual([200, got]);
  for (const [want, body, over, who] of [
    [403, { url: PC, on: true }, {}, { email: "other@example.com" }],
    [403, { url: PC, on: true }, {}, { common_name: "client.access" }],
    [403, { url: PC, on: true }, { origin: "https://elsewhere.example" }, undefined],
    [403, { url: PC, on: true }, { "x-surface-reset": "answers" }, undefined],
    [415, { url: PC, on: true }, { "content-type": "text/plain" }, undefined],
    [400, { url: "https://elsewhere.example/push", on: true }, {}, undefined],
    [400, { url: PC, on: "yes" }, {}, undefined],
    [400, { url: `${PC}${"x".repeat(3000)}`, on: true }, {}, undefined],
  ] as const)
    expect([want, (await ask("POST", body, over, who))[0]]).toEqual([want, want]);
  for (const who of [{ email: "other@example.com" }, { common_name: "client.access" }]) expect((await ask("GET", undefined, {}, who))[0]).toBe(403);
  expect(mem.get(DEVICES)).toEqual([PHONE]);
  expect(await ask("POST", { url: PHONE, on: false })).toEqual([200, got]);
  for (let n = 0; n < DEVICES_MAX; n++) await ask("POST", { url: PC + n, on: true });
  expect((await ask("POST", { url: PHONE, on: true }))[0]).toBe(507);
});

test("not set up, with no key or a broken one: said so, and nothing can be turned on", async () => {
  for (const key of [undefined, "", "{}", "not a key"]) {
    env.PUSH_KEY = key;
    expect(await ask("GET")).toEqual([200, { v: 1, key: null, on: false, last: [], failed: null }]);
    expect((await ask("POST", { url: PHONE, on: true }))[0]).toBe(503);
  }
  expect(mem.get(DEVICES)).toBe(undefined);
});

test("only a push service's own https address is taken", () => {
  for (const ok of [PHONE, PC, "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-ab1.notify.windows.com/w/?token=x"]) expect([ok, isPushAddress(ok)]).toEqual([ok, true]);
  for (const no of ["http://web.push.apple.com/x", "https://push.apple.com.example/x", "https://evilpush.apple.com.x/", "https://a@web.push.apple.com/x", "https://web.push.apple.com:8443/x", "https://localhost/x", 7]) expect([no, isPushAddress(no)]).toEqual([no, false]);
});

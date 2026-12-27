// Reminders in the Worker and its store (src/remind.ts): the list of minutes, when a pair brings a push and to whom,
// and the one alarm it shares with questions. Made-up values only.
import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sign } from "node:crypto";
import { makeKeyPair, privateKey } from "../export/lib";
import { canonical, toBase64 } from "../shared/canonical";
import { type Moment, type Moments, MOMENTS_BYTES_MAX, MOMENTS_PATH, momentsBytes, minuteOf } from "../shared/moments";
import { REMIND, RETRY_MIN } from "./src/remind";
import { createWorker, type Env, SnapshotStore } from "./src/worker";

const MIN = 60_000;
const NOON = Date.parse("2027-03-20T16:00:00Z"); // noon at home
const NIGHT = Date.parse("2027-03-21T07:00:00Z"); // 3 AM at home
const TEAM = "https://remind-team.cloudflareaccess.com";
const APP = "https://surface.example.com", INGEST = "https://ingest.example.com";
const PHONE = "https://web.push.apple.com/phone", PC = "https://fcm.googleapis.com/fcm/send/pc";
const keys = makeKeyPair(), stranger = makeKeyPair();
const idOf = (k: typeof keys) => k.publicEntry.split(":")[0];
const q = (n: number) => `1${String(n).padStart(17, "0")}`;

let rsa: CryptoKeyPair, certs = "", PUSH_KEY = "";
beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  certs = JSON.stringify({ keys: [{ ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "k" }] });
  PUSH_KEY = await new Response(Bun.spawn([process.execPath, `${import.meta.dir}/push-key.ts`], { stdout: "pipe" }).stdout).text();
});
const b64 = (v: string | Uint8Array) => Buffer.from(v).toString("base64url");
async function as(who: Record<string, unknown>, aud: string, more: Record<string, string> = {}): Promise<Record<string, string>> {
  const body = `${b64(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64(JSON.stringify({ iss: TEAM, iat: NOON / 1000 - 86_400, exp: NOON / 1000 + 30 * 86_400, aud: [aud], ...who }))}`;
  return { "cf-access-jwt-assertion": `${body}.${b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(body))))}`, ...more };
}
const link = (token = "publisher") => as({ common_name: "client.access" }, "aud-ingest", { "x-surface-publisher": token });
const owner = () => as({ email: "owner@example.com" }, "aud-app");

// One store object with its alarm and the push services, and the Worker in front of it.
let now = NOON;
let mem: Map<string, unknown>;
let alarm: number | null;
let sent: { url: string; init: RequestInit }[];
let answers: Record<string, number>;
let logged: string[];
let store: SnapshotStore;
let env: Env;
let worker: ReturnType<typeof createWorker>;
beforeEach(() => {
  now = NOON;
  last = 0;
  storeId = "";
  mem = new Map();
  alarm = null;
  sent = [];
  answers = {};
  logged = [];
  let chain: Promise<unknown> = Promise.resolve();
  const storage = {
    get: async (k: string) => structuredClone(mem.get(k)),
    put: async (k: string, v: unknown) => void mem.set(k, structuredClone(v)),
    delete: async (k: string) => mem.delete(k),
    setAlarm: async (at: number) => void (alarm = at),
  };
  env = {
    SNAPSHOT_PUBLIC_KEYS: keys.publicEntry, ACCESS_TEAM_DOMAIN: TEAM, APP_ACCESS_AUD: "aud-app", INGEST_ACCESS_AUD: "aud-ingest", OWNER_EMAIL: "owner@example.com",
    PUBLISHER_CLIENT_ID: "client.access", PUBLISHER_TOKEN: "publisher", APP_ORIGIN: APP, INGEST_HOSTNAME: "ingest.example.com", PUSH_KEY, REMIND_HOLD: "on",
    STORE: { idFromName: (n) => n, get: () => store },
  };
  const push = async (url: string, init: RequestInit = {}) => {
    sent.push({ url, init });
    if (answers[url] === 0) throw new Error("no answer");
    return new Response(null, { status: answers[url] ?? 201 });
  };
  store = new SnapshotStore({ storage, blockConcurrencyWhile: <T>(f: () => Promise<T>) => { const run = chain.then(f, f); chain = run.catch(() => {}); return run; } }, env, { fetch: push, now: () => now, log: (l) => void logged.push(l) });
  worker = createWorker({ now: () => now, log: (l) => void logged.push(l), fetch: async () => new Response(certs) });
});
const ask = async (url: string, method: string, headers: Record<string, string>, body?: unknown) => {
  const res = await worker.fetch(new Request(url, { method, headers, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }), env);
  return { status: res.status, body: JSON.parse((await res.text()) || "null") };
};
const M = () => minuteOf(now);
const list = (moments: Moment[], state: Moments["state"] = "on", n = now): Moments => ({ v: 1, store: storeId, n, state, moments });
const signed = (l: Moments, k = keys, key_id = idOf(k)) => ({ list: l, key_id, sig: toBase64(new Uint8Array(sign(null, momentsBytes(l, key_id), privateKey(k.privatePem)))) });
// Each numbered after the last, as the link's are.
let last = 0;
let storeId = "";                                                             // the store's, as its answers say it
const next = (moments: Moment[], state: Moments["state"] = "on", k = keys) => signed(list(moments, state, (last = Math.max(now, last + 1))), k);
const send = async (body: unknown) => ask(INGEST + MOMENTS_PATH, "PUT", await link(), body);
const put = async (moments: Moment[], state: Moments["state"] = "on") => {
  const r = await send(next(moments, state));
  if (r.status !== 409 || r.body.store === storeId) return r;
  storeId = r.body.store;                                                      // the first, or since the store was emptied
  return send(next(moments, state));
};
const device = async (url: string, on = true) => void (await store.fetch(new Request("https://store/alerts", { method: "POST", body: JSON.stringify({ url, on }) })));
// Runs the alarm when its time has come, as the runtime does; the addresses it pushed to.
async function ring(at = now) {
  now = at;
  sent = [];
  if (alarm !== null && alarm <= now) {
    alarm = null;
    await store.alarm();
  }
  return sent.map((s) => s.url).sort();
}
const head = (i = 0) => sent[i].init.headers as Record<string, string>;
// Everything kept and logged, as text: what a test says is not there.
const kept = () => JSON.stringify([[...mem], logged]);
async function question(ids: number[]) {
  const at = new Date(now).toISOString();
  const waiting = ids.map((n) => ({ text: "Which day?", link: `https://discord.com/channels/@me/${q(0)}/${q(n)}`, posted: at, item: null }));
  const candidate = { id: String(ids.length + now).padStart(64, "0"), made_at: at, received_at: at, key_id: "k", revision: { seq: ids.length + 1, commit: "c".repeat(40), policy: "7".repeat(64) }, snapshot: { version: 5, waiting, waiting_more: 0 } };
  await store.fetch(new Request("https://store/latest", { method: "PUT", body: JSON.stringify({ candidate, active_keys: ["k"] }) }));
}

test("held: at a pair's minute each device gets one empty push, kept by its service only until the event starts", async () => {
  await device(PHONE);
  await device(PC);
  const m = M();
  expect(await put([[m + 5, m + 35]])).toEqual({ status: 200, body: { store: storeId, n: last, state: "on", now, holds: true, fired: [] } });
  expect(alarm).toBe((m + 5) * MIN);
  expect(await ring(now + 4 * MIN)).toEqual([]);
  expect(await ring((m + 5) * MIN)).toEqual([PC, PHONE]);
  for (const s of sent) expect([s.init.method, s.init.body, Object.keys(s.init.headers as object).sort()]).toEqual(["POST", undefined, ["authorization", "topic", "ttl", "urgency"]]);
  expect([head().ttl, head().topic, head().urgency]).toEqual(["1800", "reminder", "high"]);
  // Once: the alarm run again, the next minute, the next list.
  expect(alarm).toBeNull();
  await store.alarm();
  expect(await ring(now + MIN)).toEqual([]);
  expect((await put([[m + 6, m + 6], [m + 40, m + 50]])).status).toBe(200);
  expect(await ring()).toEqual([PC, PHONE]);
  expect(await ring(now + MIN)).toEqual([]);
  expect(sent).toEqual([]);
});

test("the list at Cloudflare is minutes and nothing else, and the log holds counts only", async () => {
  await device(PHONE);
  const m = M();
  await put([]);
  const body = next([[m + 1, m + 31]]);
  for (const more of [{ title: "Zebra haircut" }, { k: "a" }, { tz: "America/New_York" }])
    expect((await send(signed({ ...body.list, ...more } as Moments))).body.error).toStartWith("not exactly a moments list's fields");
  expect((await ask(INGEST + MOMENTS_PATH, "PUT", await link(), body)).status).toBe(200);
  await ring(now + MIN);
  expect(sent.length).toBe(1);
  answers[PHONE] = 500;
  await put([[m + 2, m + 31]]);
  await ring(now + MIN);
  const text = kept();
  expect(text).not.toMatch(/Zebra|haircut|New_York/);
  expect(logged.length).toBeGreaterThan(0);
  for (const l of logged) {
    expect(l).toMatch(/^reminders: /);
    // No minute, moment or address: a number in a line is a small count or a status.
    expect(l).not.toMatch(/\d{5,}|https?:|T\d\d:/);
  }
});

test("no quiet hours for a reminder: one due at 3 AM is sent at 3 AM", async () => {
  now = NIGHT - MIN;
  await device(PHONE);
  await put([[minuteOf(NIGHT), minuteOf(NIGHT) + 20]]);
  expect(await ring(NIGHT)).toEqual([PHONE]);
});

test("each pair once, across lists that replace each other; a list brings one long past too, and none begun", async () => {
  await device(PHONE);
  const m = M(), A: Moment = [m + 1, m + 30], B: Moment = [m + 10, m + 40];
  await put([A, B]);
  expect(await ring(now + MIN)).toEqual([PHONE]);
  // Replaced twice in the minute it was sent: not again. A second event in that same minute is one of its own.
  for (const moments of [[A, B], [A, B]]) {
    await put(moments);
    expect(await ring()).toEqual([]);
  }
  await put([A, [m + 1, m + 35], B]);
  expect(await ring()).toEqual([PHONE]);
  // A list that comes after the minute and before the alarm has rung brings it all the same, once; so does an event moved close.
  now += 2 * MIN;
  await put([A, [m + 2, m + 20], B]);
  expect(await ring()).toEqual([PHONE]);
  expect(head().ttl).toBe(String(17 * 60));
  await put([A, [m + 2, m + 20], B]);
  expect(await ring()).toEqual([]);
  // One whose event has begun, and one moved away before its minute. Then one due over 20 minutes ago: at once, once.
  now = (m + 25) * MIN;
  await put([[m + 12, m + 24], [m + 28, m + 60]]);
  expect(await ring()).toEqual([]);
  await put([[m + 4, m + 60], [m + 28, m + 60]]);
  expect([await ring(), await ring()]).toEqual([[PHONE], []]);
  await put([[m + 32, m + 60]]);
  expect(await ring((m + 28) * MIN)).toEqual([]);
  expect(await ring((m + 32) * MIN)).toEqual([PHONE]);
  // Two due in one run are one push.
  await put([[m + 33, m + 40], [m + 34, m + 70]]);
  expect(await ring((m + 34) * MIN)).toEqual([PHONE]);
  expect(head().ttl).toBe(String(36 * 60));
});

test("a pair waits for its minute by this clock, however early or often the link sends it", async () => {
  await device(PHONE);
  const m = M(), pair: Moment = [m + 2, m + 30];
  for (const s of [0, 60, 90]) {
    now = m * MIN + s * 1000;
    await put([pair]);
    expect([s, alarm, await ring()]).toEqual([s, (m + 2) * MIN, []]);
  }
  expect(await ring((m + 2) * MIN)).toEqual([PHONE]);
});

test("one set for the start itself is tried like any other until 7 minutes after it, and held by the push service until then", async () => {
  await device(PHONE);
  const m = M();
  await put([[m + 3, m + 3]]);
  answers[PHONE] = 500;
  for (const [at, ttl] of [[3, 8], [4, 7], [9, 2]]) {
    expect([at, alarm, await ring((m + at) * MIN), head().ttl]).toEqual([at, (m + at) * MIN, [PHONE], String(ttl * 60)]);
  }
  expect(alarm).toBeNull();
  // An alarm that rang late: 7 minutes after the start is the last, and by then no further try has time.
  for (const [late, comes] of [[7, 1], [8, 0]]) {
    const s = M();
    await put([[s + 1, s + 1]]);
    expect([late, (await ring((s + 1 + late) * MIN)).length, alarm]).toEqual([late, comes, null]);
  }
});

test("a send that fails is tried again at 1 and 5 minutes, to the device that missed it only, and never once the event has begun", async () => {
  expect(RETRY_MIN).toEqual([1, 5]);
  await device(PHONE);
  await device(PC);
  const m = M();
  await put([[m + 1, m + 30]]);
  answers[PHONE] = 500;
  expect(await ring((m + 1) * MIN)).toEqual([PC, PHONE]);
  expect(alarm).toBe((m + 2) * MIN);
  expect(await ring((m + 2) * MIN)).toEqual([PHONE]);
  expect(alarm).toBe((m + 7) * MIN);
  expect(await ring((m + 7) * MIN)).toEqual([PHONE]);
  expect(head().ttl).toBe(String(23 * 60));
  expect(alarm).toBeNull();
  // The second try would fall after the start: it isn't made.
  await put([[m + 8, m + 10]]);
  expect(await ring((m + 8) * MIN)).toEqual([PC, PHONE]);
  expect(await ring((m + 9) * MIN)).toEqual([PHONE]);
  expect(alarm).toBeNull();
  expect(mem.get(REMIND)).toMatchObject({ owed: null });
});

test("a device whose push service says it is gone has its alerts stopped, as a question's push would", async () => {
  await device(PHONE);
  await device(PC);
  const m = M();
  answers[PC] = 410;
  await put([[m + 1, m + 30], [m + 3, m + 30]]);
  expect(await ring((m + 1) * MIN)).toEqual([PC, PHONE]);
  expect(await ring((m + 3) * MIN)).toEqual([PHONE]);
});

test("a dry list is counted, once, and sends nothing; on in that minute, it goes, once; off takes the list away", async () => {
  await device(PHONE);
  const d = M();
  await put([[d + 1, d + 9]], "dry");
  expect(await ring((d + 1) * MIN)).toEqual([]);
  await put([[d + 1, d + 9], [d + 2, d + 9]], "dry");
  expect(await ring((d + 2) * MIN)).toEqual([]);
  await put([[d + 1, d + 9], [d + 2, d + 9]], "dry");
  expect(logged).toEqual(["reminders: dry run, 1 would be sent", "reminders: dry run, 1 would be sent"]);
  for (const goes of [[PHONE], []]) {
    await put([[d + 1, d + 9]]);
    expect(await ring()).toEqual(goes);
  }
  await put([[d + 3, d + 9]]);
  expect((await put([], "off")).body).toMatchObject({ holds: true, n: last, state: "off" });
  expect(await ring((d + 3) * MIN)).toEqual([]);
  expect(kept()).not.toContain(String(d + 3));
});

test("a list from before he turned alerts off, sent again after it, is refused with the number held, and brings nothing back", async () => {
  for (const hold of ["on", ""]) {
    env.REMIND_HOLD = hold;
    await device(PHONE);
    now += 60 * MIN;
    const m = M();
    await put([]);
    const on = next([[m + 2, m + 30]]), late = next([[m + 2, m + 30]]);          // the second is first heard after the off
    expect((await send(on)).status).toBe(200);
    expect((await put([], "off")).status).toBe(200);
    // At once, by a clock that is hours off, and days later.
    for (const at of [now, now + 2 * MIN, now - 5 * 60 * MIN, now + 2 * 24 * 60 * MIN]) {
      now = at;
      for (const old of [on, late]) expect(await send(old)).toMatchObject({ status: 409, body: { error: "n: not after the last one taken", n: last, now } });
      expect(await ring()).toEqual([]);
    }
  }
});

test("a failed send's next try is its store's: emptied while the try waits, or while a push is out, only a list for the new store brings the pair again", async () => {
  await device(PHONE);
  for (const when of ["waits", "out"]) for (const again of [false, true]) {
    now += 60 * MIN;
    const m = M(), fails = () => { if (when === "out") mem.delete(REMIND); return 500; };
    await put([[m + 1, m + 30]]);
    Object.defineProperty(answers, PHONE, { configurable: true, get: fails });
    expect(await ring((m + 1) * MIN)).toEqual([PHONE]);
    Object.defineProperty(answers, PHONE, { configurable: true, value: 201 });
    if (when === "waits") mem.delete(REMIND);
    if (again) await put([[m + 1, m + 30]]);
    expect([when, again, await ring()]).toEqual([when, again, again ? [PHONE] : []]);
    for (const k of [1, 2, 5, 6, 12]) expect([when, again, await ring((m + 1 + k) * MIN)]).toEqual([when, again, []]);
  }
});

test("a store that was emptied has a new id: no list from before is taken there, whatever its number, and the answer says where to go on", async () => {
  await device(PHONE);
  const m = M();
  await put([[m + 2, m + 30]]);
  const old = next([[m + 2, m + 30]]), high = signed({ ...old.list, n: Number.MAX_SAFE_INTEGER }), was = storeId;
  mem.delete(REMIND);
  for (const l of [old, high]) expect(await send(l)).toEqual({ status: 409, body: { store: expect.stringMatching(/^[0-9a-f-]{36}$/), n: 0, state: "off", now, holds: true, fired: [], error: "store: not this one" } });
  const said = [(await send(old)).body.store, (await send(next([], "off"))).body.store];
  expect([said[0] === said[1], said[0] === was]).toEqual([true, false]);
  expect(await ring((m + 2) * MIN)).toEqual([]);
  await put([[m + 2, m + 30]]);
  expect([storeId, await ring()]).toEqual([said[0], [PHONE]]);
});

test("any key the site knows signs, and the number alone orders their lists; at the highest there is only off gets through", async () => {
  env.SNAPSHOT_PUBLIC_KEYS = `${keys.publicEntry},${stranger.publicEntry}`;
  await put([]);
  const old = next([]);
  expect((await send(next([], "on", stranger))).status).toBe(200);
  expect((await send(old)).status).toBe(409);
  env.SNAPSHOT_PUBLIC_KEYS = `${keys.publicEntry},${stranger.publicEntry}:retired`;                         // one that leaked
  expect((await send(next([], "on", stranger))).status).toBe(403);
  const top = (state: Moments["state"]) => signed(list([], state, Number.MAX_SAFE_INTEGER));
  for (const [state, status] of [["on", 200], ["on", 409], ["off", 200], ["off", 200], ["on", 409]] as const) expect([state, (await send(top(state))).status]).toEqual([state, status]);
});

test("alerts turned off, or the event moved, while a failed send waits for its next try: that try isn't made", async () => {
  await device(PHONE);
  const m = M();
  answers[PHONE] = 500;
  await put([[m + 1, m + 30]]);
  expect(await ring((m + 1) * MIN)).toEqual([PHONE]);
  await put([[m + 1, m + 30]], "dry");
  expect(await ring((m + 2) * MIN)).toEqual([]);
  // Off, and with the next try written down still (as a store from before this would have it): the switch is asked.
  await put([[m + 2, m + 30]]); const owed = structuredClone(mem.get(REMIND).owed); expect(owed.pairs).toEqual([[m + 2, m + 30]]);
  await put([], "off"); expect(mem.get(REMIND).owed).toBeNull();
  mem.set(REMIND, { ...mem.get(REMIND), owed: { ...owed, at: now } }); expect(await ring(now + 1)).toEqual([]);
  // A list that still has it changes nothing: its next try is when it was.
  await put([[m + 3, m + 30]]);
  expect(await ring((m + 3) * MIN)).toEqual([PHONE]);
  await put([[m + 3, m + 30], [m + 50, m + 60]]);
  expect(await ring()).toEqual([]);
  expect(await ring((m + 4) * MIN)).toEqual([PHONE]);
  await put([[m + 50, m + 60]]);
  expect(await ring((m + 9) * MIN)).toEqual([]);
  // The next try comes after the event began: the store's alarm was late.
  await put([[m + 10, m + 13]]);
  expect(await ring((m + 10) * MIN)).toEqual([PHONE]);
  expect(await ring((m + 13) * MIN)).toEqual([]);
});

test("the store back after an hour away: what hasn't begun goes, once, in one push", async () => {
  await device(PHONE);
  const m = M();
  await put([[m + 5, m + 200], [m + 50, m + 70]]);
  expect(await ring((m + 65) * MIN)).toEqual([PHONE]);
  expect(head().ttl).toBe(String(135 * 60));
  expect(await ring()).toEqual([]);
  await put([[m + 100, m + 110]]);
  expect(await ring((m + 99) * MIN)).toEqual([]);
  expect(await ring((m + 125) * MIN)).toEqual([]);
  expect(alarm).toBeNull();
});

test("one alarm for both: it rings at the sooner, a question and a reminder due together both go, and neither is brought forward by the other", async () => {
  await device(PHONE);
  await question([]);
  const m = M();
  // A question whose first send fails is tried again in a minute; a reminder is due in three.
  answers[PHONE] = 500;
  await question([1]);
  await put([[m + 3, m + 30]]);
  expect(alarm).toBe(now);
  expect(await ring()).toEqual([PHONE]);
  expect(head().topic).toBe("question");
  expect(alarm).toBe((m + 1) * MIN);
  expect(await ring((m + 1) * MIN)).toEqual([PHONE]);
  // Its next try is 5 minutes on, past the reminder's minute: the alarm is the reminder's.
  expect(alarm).toBe((m + 3) * MIN);
  answers = {};
  expect(await ring((m + 3) * MIN)).toEqual([PHONE]);
  expect(head().topic).toBe("reminder");
  expect(alarm).toBe((m + 6) * MIN);
  // Both due in one run.
  await put([[m + 6, m + 30]]);
  expect(await ring((m + 6) * MIN)).toEqual([PHONE, PHONE]);
  expect(sent.map((_, i) => head(i).topic).sort()).toEqual(["question", "reminder"]);
});

test("not held, the setting as it ships: nothing of a list is kept but what fired; one due goes as the list comes, once, with the store's own tries for a device that missed it", async () => {
  env.REMIND_HOLD = "";
  await device(PHONE);
  await device(PC);
  const m = M();
  expect((await put([[m + 1, m + 35], [m + 21, m + 60]])).body).toMatchObject({ holds: false, state: "on", fired: [] });
  for (const n of [m + 1, m + 21, m + 60]) expect(kept()).not.toContain(String(n));
  expect([alarm, await ring((m + 20) * MIN)]).toEqual([null, []]);
  // What the link sends in the minute it is due; the answer says it fired.
  now = (m + 21) * MIN;
  answers[PC] = 500;
  expect((await put([[m + 21, m + 60]])).body.fired).toEqual([[m + 21, m + 60]]);
  expect(await ring()).toEqual([PC, PHONE]);
  expect(head().ttl).toBe(String(39 * 60));
  // The link sends it again (its answer was lost): nothing more goes for it than the store's own next try.
  await put([[m + 21, m + 60]]);
  expect(await ring()).toEqual([]);
  expect(await ring((m + 22) * MIN)).toEqual([PC]);
  expect(await ring((m + 27) * MIN)).toEqual([PC]);
  // The pair that fired is gone with the first list two days after it.
  now = (m + 21 + 2 * 24 * 60 + 1) * MIN;
  await put([], "off");
  for (const n of [m + 21, m + 60]) expect(kept()).not.toContain(String(n));
});

test("only the link uploads, signed by the snapshot's key under the list's own words", async () => {
  const m = M();
  const good = signed(list([[m + 5, m + 9]]));
  const url = INGEST + MOMENTS_PATH;
  expect((await ask(url, "PUT", await owner(), good)).status).toBe(403);
  expect((await ask(url, "PUT", await link("someone"), good)).status).toBe(403);
  expect((await ask(APP + MOMENTS_PATH, "PUT", await link(), good)).status).toBe(404);
  expect((await ask(url, "GET", await link())).status).toBe(405);
  expect((await ask(url, "PUT", await link(), signed(good.list, stranger))).status).toBe(403);
  expect((await ask(url, "PUT", await link(), { ...good, list: { ...good.list, moments: [[m + 6, m + 9]] } })).status).toBe(403);
  // The same key's signature over the same list as a calendar parcel would be signed: not this.
  for (const words of ["heycain-calendar-upload v1\n", ""]) {
    const other = toBase64(new Uint8Array(sign(null, new TextEncoder().encode(words + canonical({ key_id: idOf(keys), list: good.list })), privateKey(keys.privatePem))));
    expect((await ask(url, "PUT", await link(), { ...good, sig: other })).status).toBe(403);
  }
  expect((await ask(url, "PUT", await link(), "{")).status).toBe(400);
  expect((await ask(url, "PUT", await link(), { ...good, more: 1 })).status).toBe(400);
  expect((await ask(url, "PUT", await link(), "x".repeat(MOMENTS_BYTES_MAX + 1))).status).toBe(413);
  expect(mem.size).toBe(0);
  storeId = (await ask(url, "PUT", await link(), good)).body.store;
  expect((await ask(url, "PUT", await link(), signed(list([[m + 5, m + 9]])))).status).toBe(200);
});

test("with no key for alerts, a reminder pushes nothing and nothing waits to be sent", async () => {
  await device(PHONE);
  env.PUSH_KEY = "";
  const m = M();
  await put([[m + 1, m + 30]]);
  expect(await ring((m + 1) * MIN)).toEqual([]);
  expect(alarm).toBeNull();
});

// Reminders in the Worker and its store (src/remind.ts): the list of minutes, when a pair brings a push and to whom,
// and the one alarm it shares with questions. Made-up values only.
import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sign } from "node:crypto";
import { makeKeyPair, privateKey } from "../export/lib";
import { canonical, toBase64 } from "../shared/canonical";
import { type Moment, type Moments, MOMENTS_BYTES_MAX, MOMENTS_PATH, momentsBytes, minuteOf } from "../shared/moments";
import { AGAIN_MS, REMIND } from "./src/remind";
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
let waits: number[];
let meanwhile: null | (() => unknown); // what happens in the seconds before a second try
let broken: string | null; // a key the storage fails on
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
  waits = [];
  meanwhile = broken = null;
  sent = [];
  answers = {};
  logged = [];
  let chain: Promise<unknown> = Promise.resolve();
  const storage = {
    get: async (k: string) => {
      if (k === broken) throw new Error("the storage failed");
      return structuredClone(mem.get(k));
    },
    put: async (k: string, v: unknown) => void mem.set(k, structuredClone(v)),
    delete: async (k: string) => mem.delete(k),
    setAlarm: async (at: number) => void (alarm = at),
    getAlarm: async () => alarm,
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
  store = new SnapshotStore({ storage, blockConcurrencyWhile: <T>(f: () => Promise<T>) => { const run = chain.then(f, f); chain = run.catch(() => {}); return run; } }, env, { fetch: push, now: () => now, log: (l) => void logged.push(l), wait: async (ms) => { waits.push(ms); now += ms; await meanwhile?.(); } });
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
// What the site's page is told of alerts.
const said = async () => { const { failed, unsent, devices } = (await ask(`${APP}/alerts`, "GET", await owner())).body; return { failed, unsent, devices }; };
const at = (ms = now) => new Date(ms).toISOString();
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

test("a push is held by its service until the event starts, also under a minute; one set for the start itself, until 7 minutes after it", async () => {
  await device(PHONE);
  for (const [late, start, ttl] of [[0, 30, 30 * 60], [59.5, 60, 30], [0, 0, 8 * 60], [7.5, 0, 30], [8, 0, null]] as const) {
    now += 60 * MIN;
    const m = M();
    await put([[m + 1, m + 1 + start]]);
    expect([late, start, (await ring((m + 1 + late) * MIN)).length, sent.length ? head().ttl : null, alarm]).toEqual([late, start, ttl === null ? 0 : 1, ttl === null ? null : String(ttl), null]);
  }
});

test("a send its service refused has one more try, 3 seconds on, to that device only; one with no answer has none; and that is all, whatever comes", async () => {
  expect(AGAIN_MS).toBe(3000);
  await device(PHONE);
  await device(PC);
  for (const [first, second, tries] of [[500, 201, 2], [429, 500, 2], [403, 0, 2], [0, 201, 1], [201, 500, 1], [410, 201, 1]] as const) {
    now += 60 * MIN;
    await device(PHONE);
    const m = M();
    await put([[m + 1, m + 30]]);
    answers[PHONE] = first; waits = []; meanwhile = () => { answers[PHONE] = second; };
    expect([first, await ring((m + 1) * MIN), waits]).toEqual([first, [PC, ...Array(tries).fill(PHONE)], tries > 1 ? [3000] : []]);
    if (tries > 1) expect(head(2).ttl).toBe(String(29 * 60 - 3));
    // The run is over: no alarm waits, and neither it, the link's list nor a later minute brings the pair again.
    expect(alarm).toBeNull();
    await store.alarm(); await put([[m + 1, m + 30]]);
    for (const k of [0, 1, 5, 28]) expect([first, k, await ring((m + 1 + k) * MIN)]).toEqual([first, k, []]);
    expect(kept()).not.toContain("tries");
  }
});

test("before the second try it is asked again: reminders off, that device off, the event begun or the store emptied meanwhile, and none goes", async () => {
  await device(PC);
  for (const [what, change] of [["same", () => {}], ["off", () => put([], "off")], ["dry", () => put([], "dry")], ["device", () => device(PHONE, false)], ["begun", () => { now += 30 * MIN; }], ["emptied", () => mem.delete(REMIND)], ["another store", () => { mem.delete(REMIND); return put([[M() + 5, M() + 20]]); }]] as const) {
    now += 60 * MIN; await device(PHONE);
    const m = M();
    await put([[m + 1, m + 30]]);
    answers[PHONE] = 500; meanwhile = change;
    expect([what, (await ring((m + 1) * MIN)).length]).toEqual([what, what === "same" ? 3 : 2]);
    if (what === "emptied") expect(mem.has(REMIND)).toBe(false);             // nothing of the old one is written back
  }
});

test("a failed send is the alerts' own failure on the site, until one goes through, a reminder's or a question's", async () => {
  await device(PHONE);
  await question([]);
  for (const status of [500, 0]) {
    const m = M();
    answers[PHONE] = status;
    await put([[m + 1, m + 30]]);
    await ring((m + 1) * MIN);
    expect(await said()).toEqual({ failed: { status, at: at() }, unsent: { n: 1, at: at((m + 1) * MIN) }, devices: 1 });
    expect(logged.at(-1)).toBe(`reminders: not sent to 1: ${status}`);
    answers = {};
    await put([[m + 2, m + 30]]);
    await ring((m + 2) * MIN);
    expect(await said()).toEqual({ failed: null, unsent: undefined, devices: 1 });
  }
});

test("one that nobody could be sent is counted, logged, and said by the site until one goes through: no device on, no key, another key, or an alarm so late that the event had begun", async () => {
  const other = await new Response(Bun.spawn([process.execPath, `${import.meta.dir}/push-key.ts`], { stdout: "pipe" }).stdout).text();
  let n = 0;
  for (const hold of ["on", ""]) for (const [why, line, late] of [["none", "no device has alerts on", 0], ["key", "alerts have no key", 0], ["other", "no device has alerts on", 0], ["late", "the event had begun", 29]] as const) {
    if (hold && late) continue;                                              // kept there it was never said fired, and home knows that
    now += 60 * MIN; env.REMIND_HOLD = hold; env.PUSH_KEY = PUSH_KEY;
    await device(PHONE, why !== "none");
    if (why === "key") env.PUSH_KEY = "";
    if (why === "other") env.PUSH_KEY = other;
    const m = M();
    // Kept there, or sent by the link in its minute: what it brings is then said fired, and still nobody has it.
    if (!hold) now = (m + 1) * MIN;
    const r = await put([[m + 1, m + 30]]); expect(r.body.fired).toEqual(hold ? [] : [[m + 1, m + 30]]);
    expect([hold, why, await ring((m + 1 + late) * MIN), alarm]).toEqual([hold, why, [], null]);
    expect(logged.at(-1)).toBe(`reminders: 1 not sent, ${line}`);
    expect((await said()).unsent).toEqual({ n: ++n, at: at() });
  }
  env.PUSH_KEY = PUSH_KEY; env.REMIND_HOLD = "on"; await device(PHONE);
  const m = M();
  await put([[m + 1, m + 30]]); expect(await ring((m + 1) * MIN)).toEqual([PHONE]);
  expect((await said()).unsent).toBeUndefined();
  // Off or a dry run is no failure.
  await device(PHONE, false); await put([[m + 2, m + 30]], "dry"); await ring((m + 2) * MIN); await put([], "off"); await ring((m + 3) * MIN);
  expect((await said()).unsent).toBeUndefined();
});

test("a run cut off once its sends began: none goes a second time, and what it had stays counted as unsent", async () => {
  await device(PHONE);
  const m = M();
  await put([[m + 1, m + 30]]);
  answers[PHONE] = 500; meanwhile = () => { throw new Error("cut off"); };
  now = (m + 1) * MIN; alarm = null; await expect(store.alarm()).rejects.toThrow("cut off");
  meanwhile = null; answers = {}; sent = [];
  await store.alarm(); expect(await ring(now + 5 * MIN)).toEqual([]);
  expect((await said()).unsent).toEqual({ n: 1, at: at((m + 1) * MIN) });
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

test("due as a list came, and left out by the next or turned off before the alarm rang: none goes, and none is a failure", async () => {
  await device(PHONE);
  const m = M(), due: Moment = [m, m + 30];
  for (const [then, state] of [[[[m + 50, m + 60]], "on"], [[], "off"], [[due], "dry"]] as [Moment[], Moments["state"]][]) {
    mem.delete(REMIND); await put([due]); await put(then, state);
    expect([state, await ring()]).toEqual([state, []]);
    expect((await said()).unsent).toBeUndefined();
  }
  mem.delete(REMIND); await put([due]); await put([due, [m + 50, m + 60]]); expect(await ring()).toEqual([PHONE]);
});

test("what another version of the Worker kept is an empty store's: a new id, no list from before, nothing sent", async () => {
  await device(PHONE);
  const m = M();
  for (const other of [{ v: 2 }, { v: undefined }, { v: undefined, owed: { pairs: [[m, m + 30]], left: null, tries: 0, at: now } }]) {
    await put([[m + 1, m + 30]]); const was = storeId;
    mem.set(REMIND, { ...(mem.get(REMIND) as object), ...other });
    alarm = now; expect(await ring()).toEqual([]);
    expect(await send(next([[m + 1, m + 30]]))).toMatchObject({ status: 409, body: { state: "off", n: 0, fired: [], error: "store: not this one" } });
    await put([[m + 1, m + 30]]); expect(storeId === was).toBe(false);
  }
});

test("an alarm that was set for sooner stays, whoever set it: a first list of reminders doesn't put off a question", async () => {
  await device(PHONE); await question([]); await question([1]);
  // As a Worker from before reminders left it: its alarm set, and no time of the questions' set down.
  mem.delete("alerts:at"); alarm = now + 2 * MIN;
  const m = M();
  await put([[m + 3000, m + 3030]]); expect(alarm).toBe((m + 2) * MIN);
  expect(await ring((m + 2) * MIN)).toEqual([PHONE]); expect(head().topic).toBe("question");
  // A later one gives way.
  mem.delete("alerts:at"); alarm = (m + 5000) * MIN; await put([[m + 3000, m + 3030]]); expect(alarm).toBe((m + 3000) * MIN);
});

test("one job of the alarm that throws stops neither the other nor the next alarm, a minute on; the runtime has the error", async () => {
  await device(PHONE); await question([]);
  for (const [key, topic] of [["alerts:state", "reminder"], [REMIND, "question"]] as const) {
    now += 60 * MIN; const m = M();
    await question(topic === "reminder" ? [2] : [2, 3]); await put([[m + 1, m + 30]]);
    now = (m + 1) * MIN; alarm = null; sent = []; broken = key;
    if (topic === "reminder") await expect(store.alarm()).rejects.toThrow("the storage failed");
    else { broken = null; mem.set(REMIND, { ...(mem.get(REMIND) as object), list: 7 }); await expect(store.alarm()).rejects.toThrow(); }
    expect([key, sent.map((_, i) => head(i).topic), alarm === null ? null : alarm - now]).toEqual([key, [topic], MIN]);
    broken = null; if (topic === "question") mem.delete(REMIND);
    await ring(now + MIN); if (topic === "reminder") expect(head().topic).toBe("question");
  }
  // One that is due and can't be sent is tried a minute later, never at once again.
  env.APP_ORIGIN = "no address"; await put([[M(), M() + 5]]); expect(alarm).toBe(now);
  for (let i = 0; i < 3; i++) { await expect(ring()).rejects.toThrow(); expect(alarm).toBe(now + MIN); now += MIN; }
  env.APP_ORIGIN = APP; expect(await ring()).toEqual([PHONE]);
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

test("not held, the setting as it ships: nothing of a list is kept but what fired; one due goes as the list comes, once, with one more try to a device that refused it", async () => {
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
  expect(await ring()).toEqual([PC, PC, PHONE]);
  expect(head().ttl).toBe(String(39 * 60));
  // The link sends it again (its answer was lost): nothing more goes for it.
  await put([[m + 21, m + 60]]);
  expect(await ring()).toEqual([]);
  expect(await ring((m + 22) * MIN)).toEqual([]);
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

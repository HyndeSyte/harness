// Reminders in the Worker and its store (src/remind.ts): the list of minutes, when a pair brings a push and to whom,
// the one alarm it shares with questions, and what no device has confirmed. Made-up values only.
import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sign } from "node:crypto";
import { makeKeyPair, privateKey } from "../export/lib";
import { canonical, toBase64 } from "../shared/canonical";
import { dueNow, type Moment, type Moments, MOMENTS_BYTES_MAX, MOMENTS_PATH, momentsBytes, minuteOf, SHOWN_PATH } from "../shared/moments";
import { REMIND } from "./src/remind";
import { createWorker, type Env, RESET_HEADER, SnapshotStore } from "./src/worker";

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
const owner = (more: Record<string, string> = {}) => as({ email: ["owner", "example.com"].join("@") }, "aud-app", { origin: APP, [RESET_HEADER]: "alerts/shown", "content-type": "application/json", ...more });

// One store object with its alarm and the push services, and the Worker in front of it.
let now = NOON;
let mem: Map<string, unknown>;
let alarm: number | null;
let meanwhile: null | (() => unknown); // what happens, once, as the store writes its reminders down
let hangs: boolean; // the push services take a push and never answer
let waits: Promise<void> | null; // or answer once this is over
let locked: boolean;
let broken: string | null; // a key the storage fails on
let fails: number; // how many writes of the reminders fail from here
let left: number; // how many writes the object has before it is cut off (none: -1)
let sent: { url: string; init: RequestInit; locked: boolean }[];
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
  meanwhile = broken = null;
  hangs = locked = false;
  waits = null;
  fails = 0;
  left = -1;
  sent = [];
  answers = {};
  logged = [];
  boot();
});
// The object as the runtime starts it: again, with what is kept, after one that was cut off or left its lock by a throw.
function boot() {
  let chain: Promise<unknown> = Promise.resolve(), dead = false;
  const cut = () => { if (left > 0) left--; else if (!left) dead = true; if (dead) throw new Error("cut off"); };
  const storage = {
    get: async (k: string) => {
      if (k === broken || dead) throw new Error("the storage failed");
      return structuredClone(mem.get(k));
    },
    put: async (k: string, v: unknown) => {
      cut();
      if (k === REMIND && fails > 0) { fails--; throw new Error("no write"); }
      mem.set(k, structuredClone(v));
      if (k === REMIND) { const f = meanwhile; meanwhile = null; f?.(); }
    },
    delete: async (k: string) => mem.delete(k),
    setAlarm: async (at: number) => {
      cut();
      if (broken === "set") throw new Error("the storage failed");
      alarm = at;
    },
    getAlarm: async () => {
      if (broken === "alarm") throw new Error("the storage failed");
      return alarm;
    },
  };
  env = {
    SNAPSHOT_PUBLIC_KEYS: keys.publicEntry, ACCESS_TEAM_DOMAIN: TEAM, APP_ACCESS_AUD: "aud-app", INGEST_ACCESS_AUD: "aud-ingest", OWNER_EMAIL: "owner@example.com",
    PUBLISHER_CLIENT_ID: "client.access", PUBLISHER_TOKEN: "publisher", APP_ORIGIN: APP, INGEST_HOSTNAME: "ingest.example.com", PUSH_KEY, REMIND_HOLD: "on",
    STORE: { idFromName: (n) => n, get: () => store },
  };
  const push = async (url: string, init: RequestInit = {}) => {
    if (dead) throw new Error("cut off");
    sent.push({ url, init, locked });
    if (hangs) await new Promise(() => {});
    await waits;
    if (answers[url] === 0) throw new Error("no answer");
    return new Response(null, { status: answers[url] ?? 201 });
  };
  store = new SnapshotStore({ storage, blockConcurrencyWhile: <T>(f: () => Promise<T>) => { const g = async () => { locked = true; try { return await f(); } catch (e) { dead = true; throw e; } finally { locked = false; } }, run = chain.then(g, g); chain = run.catch(() => {}); return run; } }, env, { fetch: push, now: () => now, log: (l) => void logged.push(l) });
  worker = createWorker({ now: () => now, log: (l) => void logged.push(l), fetch: async () => new Response(certs) });
}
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
const unsent = async () => (await said()).unsent;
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

test("one push a device and no second one, whatever its service answers", async () => {
  for (const status of [500, 429, 403, 0, 410]) {
    now += 60 * MIN; await device(PC); await device(PHONE);
    const m = M(); answers[PHONE] = status;
    await put([[m + 1, m + 30]]);
    expect([status, await ring((m + 1) * MIN), alarm, sent.every((s) => s.locked)]).toEqual([status, [PC, PHONE], null, true]);
    // Neither the alarm run again, nor the link's list, nor a later minute brings it once more.
    await store.alarm(); await put([[m + 1, m + 30]]);
    for (const k of [0, 1, 5, 28]) expect([status, k, await ring((m + 1 + k) * MIN)]).toEqual([status, k, []]);
  }
});

test("a new list, off, or a device turned off as the alarm rings: it is before the push and none goes, or after it; nothing comes between what was read and the push", async () => {
  const tell = (moments: Moment[], state: Moments["state"]) => store.fetch(new Request("https://store/remind", { method: "POST", body: JSON.stringify({ list: list(moments, state, ++last) }) }));
  for (const [what, change] of [["cancelled", () => tell([[M() + 50, M() + 60]], "on")], ["off", () => tell([], "off")], ["device", () => device(PHONE, false)]] as const) for (const before of [true, false]) {
    mem.delete(REMIND); now += 60 * MIN; await device(PHONE);
    const m = M(); let done: unknown;
    await put([[m + 1, m + 30]]); now = (m + 1) * MIN;
    if (before) await change(); else meanwhile = () => { done = change(); };
    expect([what, before, await ring()]).toEqual([what, before, before ? [] : [PHONE]]);
    expect(sent.every((s) => s.locked)).toBe(true);
    await done; expect([what, await ring()]).toEqual([what, []]);
  }
});

test("the clock is read once more right before the push: one whose event began meanwhile isn't sent, and none is sent to be held for no time", async () => {
  await device(PHONE);
  for (const [pairs, ms, ttl, n] of [[[[1, 30]], 29 * MIN, null, 1], [[[1, 2], [1, 30]], MIN, String(28 * 60), 1], [[[1, 2]], 59_600, "1", 0]] as [Moment[], number, string | null, number][]) {
    mem.delete(REMIND); now += 60 * MIN; const m = M();
    await put(pairs.map(([a, b]) => [m + a, m + b])); meanwhile = () => { now += ms; };
    await ring((m + 1) * MIN); expect([ms, sent.length ? head().ttl : null, await unsent()]).toEqual([ms, ttl, n ? { n, at: at((m + 1) * MIN), late: n } : undefined]);
  }
});

test("two with different ends are one push, held as long as either is of use; by the phone's own question one that comes late finds only what hasn't begun", async () => {
  await device(PHONE); const m = M(), two: Moment[] = [[m + 1, m + 5], [m + 1, m + 60]];
  await put(two); expect([await ring((m + 1) * MIN), head().ttl]).toEqual([[PHONE], String(59 * 60)]);
  for (const [k, open] of [[1, two], [4, two], [5, [two[1]]], [59, [two[1]]], [60, []]] as [number, Moment[]][]) expect([k, dueNow(two, (m + k) * MIN, [])]).toEqual([k, open]);
});

test("a failed send is the alerts' own failure on the site, until one goes through, a reminder's or a question's", async () => {
  await device(PHONE);
  await question([]);
  for (const status of [500, 0]) {
    const m = M();
    answers[PHONE] = status;
    await put([[m + 1, m + 30]]);
    await ring((m + 1) * MIN);
    expect(await said()).toEqual({ failed: { status, at: at() }, unsent: { n: 1, at: at(), late: 0 }, devices: 1 });
    expect(logged.at(-1)).toBe(`reminders: not sent to 1: ${status}`);
    answers = {};
    await put([[m + 2, m + 30]]);
    await ring((m + 2) * MIN);
    expect(await said()).toMatchObject({ failed: null, devices: 1 });
  }
});

test("one that nobody could be sent is counted, logged, and said by the site: no device on, no key, another key, or an alarm so late that the event had begun", async () => {
  const other = await new Response(Bun.spawn([process.execPath, `${import.meta.dir}/push-key.ts`], { stdout: "pipe" }).stdout).text();
  for (const hold of ["on", ""]) for (const [why, line, late] of [["none", "no device has alerts on", 0], ["key", "alerts have no key", 0], ["other", "no device has alerts on", 0], ["late", "the event had begun", 29]] as const) {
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
    expect(await unsent()).toEqual({ n: 1, at: at(), late: late ? 1 : 0 });
  }
  // Off or a dry run is no failure.
  env.PUSH_KEY = PUSH_KEY; env.REMIND_HOLD = "on"; mem.delete(REMIND); await device(PHONE, false); const m = M();
  await put([[m + 2, m + 30]], "dry"); await ring((m + 2) * MIN); await put([], "off"); await ring((m + 3) * MIN);
  expect(await unsent()).toBeUndefined();
});

test("the last run with one no push service took: a late one beside a good one, and no later success hides it; it goes by its age, two days", async () => {
  await device(PHONE); const m = M();
  await put([[m + 1, m + 5], [m + 3, m + 30], [m + 8, m + 40]]);
  expect(await ring((m + 6) * MIN)).toEqual([PHONE]);                         // the alarm came 5 minutes late
  const was = { n: 1, at: at(), late: 1 };
  expect([await unsent(), logged]).toEqual([was, ["reminders: 1 not sent, the event had begun"]]);
  expect(await ring((m + 8) * MIN)).toEqual([PHONE]); expect(await unsent()).toEqual(was);
  now = (m + 6 + 2 * 24 * 60) * MIN - 1; expect(await unsent()).toEqual(was);
  now++; expect(await unsent()).toBeUndefined();
});

test("one that went, and is in a later list still, isn't unsent once its event begins", async () => {
  await device(PHONE); const m = M(), two: Moment[] = [[m + 1, m + 5], [m + 9, m + 40]];
  for (const k of [1, 9]) { await put(two); expect([k, await ring((m + k) * MIN), await unsent()]).toEqual([k, [PHONE], undefined]); }
  await put(two); expect([await ring((m + 41) * MIN), await unsent()]).toEqual([[], undefined]);
});

test("a run cut off with its pushes out: none goes a second time, and it counts as unsent, by itself and past the next run", async () => {
  await device(PHONE); const m = M(), cut = { n: 1, at: at((m + 1) * MIN), late: 0 };
  await put([[m + 1, m + 30], [m + 9, m + 40]]);
  now = (m + 1) * MIN; alarm = null; hangs = true; void store.alarm(); await Bun.sleep(20);
  expect([sent.length, await unsent()]).toEqual([1, undefined]);               // still out
  hangs = false; boot(); sent = [];
  await store.alarm(); expect(sent).toEqual([]);
  now += MIN + 1; expect(await unsent()).toEqual(cut);
  expect(await ring((m + 9) * MIN)).toEqual([PHONE]); expect(await unsent()).toEqual(cut);
});

test("a store emptied while a push is out: nothing of the old one is written back", async () => {
  await device(PHONE); const m = M();
  await put([[m + 1, m + 30]]); answers[PHONE] = 500; meanwhile = () => mem.delete(REMIND);
  expect(await ring((m + 1) * MIN)).toEqual([PHONE]); expect(mem.has(REMIND)).toBe(false);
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

test("before any question's snapshot has come, an address that is no more is named as stopped, and what waits in the first one brings no alert", async () => {
  await named(PHONE, "Safari on iPhone"); await named(PC, "Edge on Windows"); const m = M(), stopped = async () => (await ask(`${APP}/alerts`, "GET", await owner())).body.stopped;
  answers = { [PHONE]: 410, [PC]: 503 }; await put([[m + 1, m + 30]]); await ring((m + 1) * MIN); const then = { "Safari on iPhone": at() };
  expect([await stopped(), (await said()).failed]).toEqual([then, { status: 503, at: at() }]);
  await question([2, 1]); now += MIN; expect([await ring(), await stopped(), (await said()).failed !== null]).toEqual([[], then, true]);
  answers = {}; await question([3, 2, 1]); expect([await ring(), await said()]).toMatchObject([[PC], { failed: null }]);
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
    expect(await unsent()).toBeUndefined();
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
  // A question's own time, when the store can't be asked about reminders, doesn't put it off either.
  now = NIGHT; mem.set(REMIND, { ...(mem.get(REMIND) as object), list: 7 }); alarm = now + MIN;
  await question([1, 2]); expect(alarm).toBe(NIGHT + MIN); now = NOON; mem.delete(REMIND);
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
    if (topic === "reminder") expect(mem.get("alerts:at")).toBeNumber();      // still theirs to do
    broken = null; if (topic === "question") mem.delete(REMIND);
    await ring(now + MIN); if (topic === "reminder") expect(head().topic).toBe("question");
  }
  // One that is due and can't be sent is tried a minute later, never at once again.
  env.APP_ORIGIN = "no address"; await put([[M(), M() + 5]]); expect(alarm).toBe(now);
  for (let i = 0; i < 3; i++) { await expect(ring()).rejects.toThrow(); expect(alarm).toBe(now + MIN); now += MIN; }
  env.APP_ORIGIN = APP; expect(await ring()).toEqual([PHONE]);
});

test("a job that threw waits its minute alone: the other rings at its own time", async () => {
  await device(PHONE); await question([]); const m = M();
  env.APP_ORIGIN = "no address"; await put([[m, m + 5]]); mem.set("alerts:at", now + 20_000);
  await expect(ring()).rejects.toThrow(); expect(alarm).toBe(now + 20_000);
  env.APP_ORIGIN = APP; await ring(now + MIN); await question([7]); await put([[m + 2, m + 30]]);
  now = (m + 2) * MIN - 20_000; alarm = now; broken = "alerts:state"; await expect(ring()).rejects.toThrow(); expect(alarm).toBe(now + 20_000);
  mem.delete("alerts:at"); mem.delete(REMIND); alarm = now; await expect(ring()).rejects.toThrow(); expect(alarm).toBe(now + MIN);
});

test("the alarm's own time can't be read: it is set all the same", async () => {
  await device(PHONE); await question([]); broken = "alarm";
  await question([1]); expect(alarm).toBe(now); expect(await ring()).toEqual([PHONE]);
  alarm = null; const m = M(); await put([[m + 1, m + 30]]); expect(alarm).toBe(now + MIN); expect(await ring((m + 1) * MIN)).toEqual([PHONE]);
});

test("a store that fails on a list says so and isn't started again", async () => {
  await put([]); broken = REMIND;
  expect((await send(next([]))).status).toBe(503);
  broken = null; expect((await put([])).status).toBe(200);
});

test("a pair that comes with its event begun isn't one missed; one held since before is, once", async () => {
  await device(PHONE); const m = M(), begun: Moment = [m - 30, m - 10];
  for (let i = 0; i < 3; i++) { await put([begun, [M() + 1, M() + 30]]); await ring(now + MIN); expect(await unsent()).toBeUndefined(); }
  const late: Moment = [M() + 5, M() + 10]; await put([late]); now += 20 * MIN; await put([late]); await ring(); const was = await unsent(); expect(was).toMatchObject({ n: 1, late: 1 });
  now += MIN; await put([late]); alarm = now; await ring(); expect(await unsent()).toEqual(was);
});

test("a run whose end can't be written down at first is noted by a second try", async () => {
  await device(PHONE); const m = M(); await put([[m, m + 30]]);
  meanwhile = () => { fails = 1; }; expect(await ring()).toEqual([PHONE]); now += 5 * MIN; expect([await unsent(), logged]).toEqual([undefined, []]);
  await put([[m + 5, m + 30]]); meanwhile = () => { fails = 2; }; await ring(); expect(logged).toEqual(["reminders: what was sent could not be written down"]);
});

test("a list that was taken is answered so when the alarm can't be set, and set to at once when only its time can't be read", async () => {
  await device(PHONE); await put([]);
  for (const [key, then, line] of [["alerts:at", now, []], ["alarm", now + MIN, []], ["set", null, ["reminders: the alarm could not be set"]]] as const) {
    broken = key; alarm = null;
    expect([key, (await put([[M() + 5, M() + 35]])).status, alarm, logged]).toEqual([key, 200, then, [...line]]);
  }
});

test("an alarm for a reminder alone changes nothing of the questions, waiting or not", async () => {
  await device(PHONE); await question([]);
  for (const ids of [[], [4]]) {
    await question(ids); await ring(); await store.alarm();
    const m = M(), was = [structuredClone(mem.get("alerts:state")), mem.get("alerts:at")];
    await put([[m + 1, m + 30]]); expect([await ring((m + 1) * MIN), sent.length && head().topic]).toEqual([[PHONE], "reminder"]);
    expect([mem.get("alerts:state"), mem.get("alerts:at")]).toEqual(was);
  }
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

test("not held, the setting as it ships: nothing of a list is kept but what fired; one due goes as the list comes, once", async () => {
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

// --- what no phone has confirmed (GET and POST /alerts/shown) ---
const TABLET = "https://web.push.apple.com/tablet";
const named = async (url: string, name: string) => void (await store.fetch(new Request("https://store/alerts", { method: "POST", body: JSON.stringify({ url, on: true, name }) })));
const shown = async (pairs: unknown, url = PHONE, more = {}) => (await ask(APP + SHOWN_PATH, "POST", await owner(), { url, pairs, ...more })).status;
const read = async () => (await ask(INGEST + SHOWN_PATH, "GET", await link())).body as { v: number; now: number; open: { at: number; end: number; from: number }[]; ended: number };
const words = () => (mem.get(REMIND) as { words: Moment[] }).words;
const open = async () => { const { open, ended } = await read(); return [...open.map((r) => [r.at, r.end, r.from]), ended]; };

test("a pair that went is open until a phone says it showed that very pair; who may say so, and who may read", async () => {
  await named(PHONE, "Safari on iPhone"); const m = M();
  expect(await read()).toEqual({ v: 1, now, open: [], ended: 0 });
  // Two in one minute, one more kept, and one that hasn't gone.
  await put([[m, m + 30], [m, m + 60], [m + 1, m + 40], [m + 9, m + 40]]); expect(await open()).toEqual([[m, m + 30, m], [m, m + 60, m], 0]);
  expect(await shown([[m, m + 30], [m + 2, m + 40]])).toBe(200);                       // the second has no row, and isn't the one that is kept
  expect(await open()).toEqual([[m, m + 60, m], 0]);
  await ring((m + 1) * MIN); now += 7_000; expect(await open()).toEqual([[m, m + 60, m], [m + 1, m + 40, m + 1], 0]);
  expect(await shown([[m, m + 45]])).toBe(200); expect((await open()).length).toBe(3);  // an old copy of his calendar has another start
  for (const _ of [1, 2]) expect(await shown([[m, m + 30], [m + 1, m + 40]])).toBe(200);
  expect([await open(), logged]).toEqual([[[m, m + 60, m], 0], []]);
  for (const bad of [null, [], [m], [[m]], [[m, m + 60, 1]], [[m, m - 1]], [[0, m]], [[String(m), m + 60]], [[m + 0.5, m + 60]], Array(41).fill([m, m + 60])]) expect(await shown(bad)).toBe(400);
  expect([await shown([[m, m + 60]], PHONE, { title: "Zebra" }), (await ask(APP + SHOWN_PATH, "POST", await owner(), { pairs: [[m, m + 60]] })).status]).toEqual([400, 400]);
  await device(PHONE, false); for (const url of [PHONE, "https://elsewhere.example/phone", "constructor"]) expect(await shown([[m, m + 60]], url)).toBe(400);
  await named(PHONE, "Safari on iPhone"); const word = { url: PHONE, pairs: [[m, m + 60]] };
  for (const h of [await owner({ origin: "https://elsewhere.example" }), await owner({ [RESET_HEADER]: "alerts" }), await link()]) expect((await ask(APP + SHOWN_PATH, "POST", h, word)).status).toBe(403);
  for (const h of [await owner(), await link("another")]) expect((await ask(INGEST + SHOWN_PATH, "GET", h)).status).toBe(403);
  expect(await open()).toEqual([[m, m + 60, m], 0]); expect(await shown(word.pairs)).toBe(200); expect(await open()).toEqual([0]);
});

test("any device's word confirms one, whatever it is: once one of his showed it, it isn't open", async () => {
  for (const name of ["Safari on iPad", "Edge on Windows", "Chrome on Android", "Safari on iPhone"]) { now += 60 * MIN; await named(TABLET, name); const m = M(); await put([[m, m + 60]]); expect((await open()).length).toBe(2); expect([name, await shown([[m, m + 60]], TABLET), await open()]).toEqual([name, 200, [0]]); }
});

test("it stays open to its event's start, or 8 minutes from its push if later, and then counts as ended, once", async () => {
  await named(PHONE, "Safari on iPhone");
  for (const [lead, stays] of [[0, 8], [1, 8], [2, 8], [5, 8], [8, 8], [9, 9], [30, 30]]) {
    now += 60 * MIN; const m = M(), { ended } = await read(), p: Moment = [m, m + lead]; await put([p]); await ring();
    const end = lead ? m + lead : m + 8; now = (m + stays) * MIN - 1; expect(await open()).toEqual([[m, end, m], ended]);
    // Once, read without a write and after some. A word that late takes nothing back.
    now += 1; expect(await open()).toEqual([ended + 1]); expect(await shown([p])).toBe(200); await put([]); await put([[M(), M() + 20]]); expect(await shown([[M(), M() + 20], p])).toBe(200); expect(await open()).toEqual([ended + 1]);
  }
});

test("one the alarm never comes for: open from its own minute, then ended, by reading alone; counted once and for good, whatever comes after, and the alarm still says it wasn't sent", async () => {
  await named(PHONE, "Safari on iPhone"); let was = 0;
  const more: Moment = [0, 0], after = { nothing: async () => {}, alarm: () => ring(), "a list with it": async (p: Moment) => { await put([more, p]); }, "a list without": async () => { await put([more]); }, off: async () => { await put([], "off"); }, dry: async () => { await put([more], "dry"); },
    "a word for another": async () => { expect(await shown([more])).toBe(200); }, "a word for it": async (p: Moment) => { expect(await shown([p])).toBe(200); }, "a list refused": async () => { expect((await send(signed(list([], "on", 1)))).status).toBe(409); } } satisfies Record<string, (p: Moment) => Promise<unknown>>;
  for (const first of Object.keys(after) as (keyof typeof after)[]) for (const then of Object.keys(after) as (keyof typeof after)[]) {
    now += 60 * MIN; const m = M(), p: Moment = [m + 1, m + 3]; more.splice(0, 2, m, m + 50); await put([more, p]); await ring(); alarm = null;   // the other one goes, and is open
    now += 4 * MIN; expect(await open()).toEqual([[...more, m], [...p, m + 1], was]); now += 5 * MIN;
    for (const _ of [1, 2]) expect((await open()).at(-1)).toBe(was + 1);
    await after[first](p); expect([first, (await open()).at(-1)]).toEqual([first, was + 1]); await after[then](p); expect([first, then, ...(await open()).slice(-1), JSON.stringify(await open()).includes(`${p}`)]).toEqual([first, then, was + 1, false]);
    await put([]); was = (await read()).ended;
  }
  // His list still has it when its event has begun, and his phone says so within the 8 minutes: confirmed, though none was sent.
  await ring(); now += 60 * MIN; const m = M(), p: Moment = [m + 1, m + 3]; await put([p]); now += 4 * MIN; await put([p]); expect(await open()).toEqual([[...p, m + 1], was]); expect(await shown([p])).toBe(200); now += 6 * MIN; expect(await shown([[m, m + 90]])).toBe(200); expect(await open()).toEqual([was]); await ring(); expect([await open(), logged.at(-1)]).toEqual([[was], "reminders: 1 not sent, the event had begun"]);
});

test("a phone that is ahead of home: said once, before the pair goes, it is confirmed when it does", async () => {
  await named(PHONE, "Safari on iPhone");
  // Its list is on the way, only counts, is off, or is kept with its minute a moment ahead; by a list, or by the alarm.
  for (const before of ["lacks it", "dry", "off", "kept"] as const) {
    now += 60 * MIN; const m = M(), p: Moment = [m + 1, m + 30], q: Moment = [m + 1, m + 31];
    await put(before === "lacks it" ? [] : [p, q], before === "dry" || before === "off" ? before : "on");
    expect([before, await shown([p]), await shown([p])]).toEqual([before, 200, 200]); expect(words()).toEqual([p]);
    if (before === "kept") await ring((m + 1) * MIN); else { now += MIN; await put([p, q]); }
    expect([before, await open()]).toEqual([before, [[...q, m + 1], 0]]); expect(await shown([q])).toBe(200);
  }
});

test("one said while the alarm is late is no open one, and never counts as ended: not by reading, by a list without it, nor when the alarm comes", async () => {
  await named(PHONE, "Safari on iPhone");
  for (const then of ["read", "list", "ring", "word"]) for (const lead of [0, 2, 20]) for (const wait of [4, 21]) {
    now += 60 * MIN; const m = M(), p: Moment = [m + 1, m + 1 + lead], q: Moment = [m + 1, m + 25]; await put([p, q]); alarm = null; now += MIN + 1;
    expect(await open()).toEqual([[p[0], lead ? p[1] : p[1] + 8, m + 1], [...q, m + 1], 0]); expect(await shown([p])).toBe(200); expect(await open()).toEqual([[...q, m + 1], 0]);
    now += wait * MIN; if (then === "word") expect(await shown([[m, m + 40]])).toBe(200); if (then === "list") await put([q]); if (then === "ring") { alarm = now; await ring(); } const from = then === "list" || then === "ring" ? m + 1 + wait : m + 1;
    for (const at of [now, (m + 22) * MIN + 1]) { now = at; expect([then, lead, wait, await open()]).toEqual([then, lead, wait, [[...q, from], 0]]); }
    expect(await shown([q])).toBe(200); await put([]); expect(await open()).toEqual([0]);
  }
});

test("the words kept are few and short-lived: 80 at once, then 409 until some are over; none for over a day ahead", async () => {
  await named(PHONE, "Safari on iPhone"); const m = M(), many = (from: number, n: number) => Array.from({ length: n }, (_, i): Moment => [m, m + from + i]);
  for (const bad of [[m + 1441, m + 1450], [m, m + 1441]]) expect(await shown([[m, m + 9], bad])).toBe(400); expect(mem.has(REMIND) && words()).toBeFalsy();
  expect([await shown([[m + 1440, m + 1450]]), await shown([[m, m + 1440]]), await shown(many(9, 40)), await shown(many(60, 38))]).toEqual([200, 200, 200, 200]); expect(words().length).toBe(80);
  // One more than there is room for: not kept, said again. What is kept already, or has a row, needs no room.
  expect([await shown([[m, m + 99]]), await shown(many(9, 40)), words().length]).toEqual([409, 200, 80]); await put([[m, m + 200]]); expect([await shown([[m, m + 200]]), await open()]).toEqual([200, [0]]);
  now = (m + 9) * MIN - 1; expect(await shown([[m, m + 99]])).toBe(409); now += 1; expect(await shown([[m, m + 99]])).toBe(200); expect([words().length, words().some((p) => p[1] === m + 9)]).toEqual([80, false]);
  // Over: gone with the next write, and not kept when it comes that late.
  now = (m + 1441) * MIN; expect(await shown([[m, m + 99], [m + 1441, m + 1500]])).toBe(200); expect(words()).toEqual([[m + 1440, m + 1450], [m + 1441, m + 1500]]);
});

test("one the alarm never came for is said not sent, once, though a list without it came first", async () => {
  await device(PHONE); const m = M(); await put([[m + 1, m + 3]]); alarm = null; now += 12 * MIN; await put([]); await ring(); await put([]); alarm = now; await ring();
  expect([logged, await open(), (await unsent())?.n, sent]).toEqual([["reminders: 1 not sent, the event had begun"], [1], 1, []]);
  // One that was only to be counted was never to be sent.
  now += 60 * MIN; const d = M(); await put([[d, d + 3]], "dry"); alarm = null; now += 12 * MIN; await put([]); await ring(); expect([logged.slice(1), await open()]).toEqual([["reminders: dry run, 1 would be sent"], [1]]);
});

test("the alarm's own write drops what is over", async () => {
  await device(PHONE); const m = M(); await put([[m, m + 2], [m + 9, m + 30]]); await ring(); await ring((m + 9) * MIN); expect([(mem.get(REMIND) as { open: unknown[] }).open.length, await open()]).toEqual([1, [[m + 9, m + 30, m + 9], 1]]);
});

test("a word that comes while the pushes are out stays, once they are answered", async () => {
  await named(PHONE, "Safari on iPhone"); await named(PC, "Chrome on Windows"); const m = M(), p: Moment = [m + 1, m + 30], q: Moment = [m + 1, m + 40]; await put([p, q]);
  now = (m + 1) * MIN; alarm = null; let answer = () => {}; waits = new Promise((r) => { answer = r; }); const run = store.alarm(); await Bun.sleep(20); expect([sent.length, await open()]).toEqual([2, [[...p, m + 1], [...q, m + 1], 0]]);
  expect(await shown([p])).toBe(200); answer(); await run; expect(await open()).toEqual([[...q, m + 1], 0]);
});

test("a second ring or list makes no row anew; a newer list, off or a dry run leaves out what it lacks, and brings it back as it was", async () => {
  await named(PHONE, "Safari on iPhone"); const m = M(), a: Moment = [m, m + 30], b: Moment = [m + 1, m + 31];
  await put([a, b]); await ring((m + 1) * MIN); expect(await shown([b])).toBe(200); alarm = now += MIN; await ring(); await put([a, b]); await ring(); expect(await open()).toEqual([[...a, m], 0]);
  for (const state of ["on", "off", "dry"] as const) { await put(state === "dry" ? [a, b] : [], state); expect(await open()).toEqual([0]); await put([a, b]); expect(await open()).toEqual([[...a, m], 0]); }
  expect((await send(signed(list([], "on", 1)))).status).toBe(409); expect(await open()).toEqual([[...a, m], 0]);
  // Said while no list has it: confirmed, and it stays so.
  await put([]); expect(await shown([a])).toBe(200); await put([a, b]); expect(await open()).toEqual([0]);
});

test("cut off between any two writes: a pair is open or yet to go, never neither, and has one push at most", async () => {
  for (const how of ["ring", "upload"]) for (let n = 0; n < 6; n++) {
    boot(); mem.clear(); storeId = ""; last = 0; now += 60 * MIN; await named(PHONE, "Safari on iPhone"); const m = M(), p: Moment = [m + 1, m + 30]; await put(how === "ring" ? [p] : []);
    now += MIN; sent = []; left = n; await (how === "ring" ? store.alarm() : put([p])).then(() => {}, () => {}); left = -1; boot();
    const { fired } = (mem.get(REMIND) as { held: { fired: Moment[] } }).held, pushed = sent.length; expect([how, n, (await open()).slice(0, -1)]).toEqual([how, n, how === "ring" || fired.length ? [[...p, m + 1]] : []]);
    alarm = now; await store.alarm(); await put([p]); await ring(); expect([how, n, (await open()).slice(0, -1), pushed <= fired.length, sent.length + pushed <= 1]).toEqual([how, n, [[...p, m + 1]], true, true]);
  }
});

test("a store emptied, or kept by another version, starts its count anew; what was kept before there were rows goes on", async () => {
  await named(PHONE, "Safari on iPhone"); const m = M(), p: Moment = [m, m + 30]; await put([[m, m + 9]]); now += 10 * MIN; expect(await open()).toEqual([1]);
  const { open: _o, ended: _e, words: _w, ...old } = mem.get(REMIND) as Record<string, unknown>; mem.set(REMIND, old); expect(await open()).toEqual([0]); await put([[M(), M() + 5]]); expect((await open()).length).toBe(2);
  mem.set(REMIND, { ...old, v: 2 }); expect(await open()).toEqual([0]); mem.delete(REMIND); await put([p]); expect(await open()).toEqual([[...p, M()], 0]);
});

test("whatever comes, in whatever order: each pair that went is confirmed, open, left out by a newer list, or counted as ended", async () => {
  let seed = 11, confirmed = 0, ends = 0; const rnd = (n: number) => (seed = (seed * 16807) % (2 ** 31 - 1)) % n, id = String;
  const end = (p: Moment) => (p[0] === p[1] ? p[1] + 8 : p[1]), begun = (p: Moment) => M() >= end(p);
  for (let run = 0; run < 25; run++) {
    boot(); mem.clear(); alarm = null; storeId = ""; last = 0; now += 60 * MIN; let before = 0; await named(PHONE, "Safari on iPhone"); await named(TABLET, "Safari on iPad"); await put([]);
    let pool: Moment[] = [], on = true, ended = 0; const went = new Map<string, { p: Moment; from: number; seen?: boolean; out?: boolean }>();
    const live = (r: { p: Moment; from: number }) => M() < Math.max(end(r.p), r.from + 8), kept = () => mem.get(REMIND) as { held: { fired: Moment[] }; list: Moment[] };
    // Kept, its minute come, and no alarm yet.
    const late = () => (on ? kept().list.filter((p) => p[0] <= M() && !went.has(id(p)) && !kept().held.fired.some((f) => id(f) === id(p))) : []);
    for (let i = 0; i < 120; i++) {
      now += rnd(12) ? rnd(3 * MIN) : 14 * MIN; const waits = late(), act = rnd(8);
      // Over with no alarm: it has ended, though nothing is written yet.
      for (const p of waits) if (!live({ p, from: p[0] })) went.set(id(p), { p, from: p[0] });
      if (act < 3) await ring();
      else if (act < 5) {
        while (rnd(3)) { const at = M() - 2 + rnd(12); pool.push([at, at + [0, 1, 2, 5, 9, 30][rnd(6)]]); } pool = pool.filter((p) => !begun(p) && rnd(12)); if (!rnd(6)) on = !on;
        const l = [...new Map(pool.map((p) => [id(p), p])).values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]), state = on ? "on" : rnd(2) ? "dry" : "off"; expect((await put(state === "off" ? [] : l, state)).status).toBe(200);
        for (const r of went.values()) if (live(r) && (!on || !begun(r.p))) r.out = !on || !l.some((p) => id(p) === id(r.p));
      } else if (act === 5) {
        const said = [...went.values()].filter(() => !rnd(3)).slice(-9), url = rnd(3) ? PHONE : TABLET; if (said.length) expect(await shown(said.map((r) => r.p), url)).toBe(200);
        for (const r of said) if (live(r)) { confirmed++; r.seen = true; }
      } else if (act === 6) boot();
      if (on) for (const p of kept().held.fired) if (!went.has(id(p))) went.set(id(p), { p, from: M() });
      if (on) for (const p of waits) if (begun(p) && !went.has(id(p)) && !kept().list.some((q) => id(q) === id(p))) went.set(id(p), { p, from: p[0] });
      const rows = [...went.values()].filter((r) => !r.seen && !r.out), open = [...rows, ...late().map((p) => ({ p, from: p[0] }))].filter(live), got = await read(); ended = rows.filter((r) => !live(r)).length; expect(got.ended).toBeGreaterThanOrEqual(before); before = got.ended;
      expect([run, i, got.open.map((r) => [r.at, r.end, r.from]).sort(), got.ended]).toEqual([run, i, open.map(({ p, from }) => [p[0], end(p), from]).sort(), ended]);
    }
    ends += ended;
  }
  expect([confirmed > 50, ends > 50]).toEqual([true, true]);
}, 60_000);

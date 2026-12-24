// Alerts in the Worker and its store: which questions bring one, when, to which devices, and who may turn them on.
// Made-up values only; the push services are stood in for.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, expect, test } from "bun:test";
import { makeKeyPair } from "../export/lib";
import { DEVICES, DEVICES_MAX, lifeOf, pushAddress, sendAt, STATE, TRIES_MIN } from "./src/alerts";
import { CACHE_CONTROL, createWorker, SnapshotStore, type Env } from "./src/worker";

const DAY = Date.parse("2027-03-20T16:00:00Z"); // noon at home
const MIN = 60_000;
const MORNING = Date.parse("2027-03-21T11:00:00Z"); // 7 AM the next day, when an alert he didn't open is sent again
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
  PUSH_KEY = (await makeKey("wrangler", "| cat")).out;
});

// The key maker as a shell runs it, with or without the name, and what its output and its words were.
async function makeKey(into: string | undefined, to: string) {
  const { PUSH_KEY_INTO: _, ...env } = process.env;
  const p = Bun.spawn(["sh", "-c", `"$0" "$1" ${to}`, process.execPath, `${import.meta.dir}/push-key.ts`],
    { env: into === undefined ? env : { ...env, PUSH_KEY_INTO: into }, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { out, err, code: await p.exited };
}

test("the sending key is made only into a pipe that says it leads to wrangler; a screen, a file or a pipe with no name gets none", async () => {
  const REFUSED = "push-key.ts: only with PUSH_KEY_INTO=wrangler, piped into wrangler secret put PUSH_KEY; nothing made";
  const made = await makeKey("wrangler", "| cat");
  expect([Object.keys(JSON.parse(made.out)), made.err]).toEqual([["kty", "crv", "x", "y", "d"], ""]);
  // The practice run: only how many characters it has.
  expect(Number((await makeKey("wrangler", "| wc -c")).out)).toBeGreaterThan(100);
  for (const into of [undefined, "", "yes", "WRANGLER"]) expect([into, await makeKey(into, "| cat")]).toEqual([into, { out: "", err: `${REFUSED}\n`, code: 0 }]); // cat's code
  const dir = mkdtempSync(join(tmpdir(), "push-key-"));
  try {
    const file = join(dir, "key").replaceAll("\\", "/");
    expect(await makeKey("wrangler", `> '${file}'`)).toEqual({ out: "", err: `${REFUSED}\n`, code: 1 });
    expect(readFileSync(file, "utf8")).toBe("");
  } finally { rmSync(dir, { recursive: true, force: true }); }
  expect(await makeKey("wrangler", "> /dev/null")).toEqual({ out: "", err: `${REFUSED}\n`, code: 1 });
  let screen = "";
  const p = Bun.spawn([process.execPath, `${import.meta.dir}/push-key.ts`], {
    env: { ...process.env, PUSH_KEY_INTO: "wrangler" },
    terminal: { cols: 200, rows: 24, data(_t, d) { screen += Buffer.from(d).toString(); } },
  });
  expect(await p.exited).toBe(1);
  for (let i = 0; i < 100 && !screen.includes("nothing made"); i++) await Bun.sleep(20);
  expect(screen).toContain("nothing made");
  expect(screen).not.toMatch(/"(kty|crv|x|y|d)"/);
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
let noAlarm = false; // the store can't set an alarm
let env: Env;
beforeEach(() => {
  now = DAY;
  mem = new Map();
  alarm = null;
  sent = [];
  answers = {};
  logged = [];
  during = null;
  full = noAlarm = false;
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
    setAlarm: async (at: number) => {
      if (noAlarm) throw new Error("no alarm");
      alarm = at;
    },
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
async function upload(ids: number[], { more = 0, words = "Which day?", same = false, view = {} as object } = {}) {
  if (!same) seq++;
  const at = new Date(now).toISOString();
  const waiting = ids.map((n) => ({ text: words, link: `https://discord.com/channels/@me/${q(0)}/${q(n)}`, posted: at, item: null }));
  const candidate = { id: seq.toString(16).padStart(64, "0"), made_at: at, received_at: at, key_id: "k", revision: { seq, commit: "c".repeat(40), policy: "7".repeat(64) }, snapshot: { version: 5, waiting, waiting_more: more, ...view } };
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
const post = async (url: string, on?: boolean, name?: string) => {
  const res = await store.fetch(new Request("https://store/alerts", { method: "POST", body: JSON.stringify({ url, on, name }) }));
  return (await res.json()) as { on: boolean | "full"; last: string[]; devices: number; had: number; failed: unknown; stopped: Record<string, string> };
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
  const signatures = () => new Set(sent.map((s) => (s.init.headers as Record<string, string>).authorization));
  const signed = signatures();
  await upload([3, 2, 1]);
  await ring(now + 60 * MIN);
  expect(signatures()).toEqual(signed);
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
  expect([alarm, await ring()]).toEqual([MORNING, []]);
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

test("a version 8 view brings alerts for its questions alone: what is overdue or put off, or that it can't be told, never does", async () => {
  await post(PHONE, true);
  const [none, late] = [{ count: 0, list: [] }, { count: 1, list: [{ item: null, days: 3 }] }];
  await upload([1], { view: { version: 8, overdue: null, later: null } });
  for (const overdue of [none, late, null]) {
    await upload([1], { view: { version: 8, overdue, later: overdue && { unwritten: 1, excluded: 0, list: [] } } });
    expect([overdue, alarm, await ring()]).toEqual([overdue, null, []]);
  }
  await upload([2, 1], { view: { version: 8, overdue: null, later: null } });
  expect([await ring(), await last()]).toEqual([[PHONE], [q(2)]]);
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
    ["2027-03-21T01:59:01Z", "2027-03-21T11:00:00Z"], // under a minute left for a phone to take it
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
  expect([alarm, await ring(now + 60 * MIN)]).toEqual([MORNING + 24 * 60 * MIN, []]);
});

test("an alert he didn't open, for a question still open at 7 AM, is sent again then, once", async () => {
  await post(PHONE, true);
  await upload([]);
  await upload([1]);
  expect(await ring()).toEqual([PHONE]);
  // One he opened, and one answered in the night, are not told again; one that came in the night is, with it.
  await upload([2, 1]);
  now += 60 * MIN;
  await ring();
  await store.fetch(new Request("https://store/alerts", { method: "POST", body: JSON.stringify({ opened: true }) }));
  await upload([3, 2, 1]);
  await ring();
  now = Date.parse("2027-03-21T04:00:00Z");
  await upload([4, 2, 1]);
  expect(await ring(MORNING - 1)).toEqual([]);
  expect([await ring(MORNING), (await last()).sort()]).toEqual([[PHONE], [q(1), q(4)]]);
  restart();
  // The next morning only the night's one is told again, and the one after that none.
  expect([await ring(MORNING + 24 * 60 * MIN), await last()]).toEqual([[PHONE], [q(4)]]);
  expect([alarm, await ring(MORNING + 48 * 60 * MIN)]).toEqual([null, []]);
});

const say = (path: string, body: unknown) => store.fetch(new Request(`https://store${path}`, { method: "POST", body: JSON.stringify(body) }));
const answered = async (n: number) => {
  const answer = { v: 1, purpose: "heycain-answer", card: q(n), rev: "fedcba9876543210", choice: 0, label: "Yes", at: new Date(now).toISOString(), nonce: String(n).padStart(32, "0"), device: "0123456789abcdef" };
  const { result, seq } = (await (await say("/answers/append", { route: "answers", now, body: { kind: "answer", answer, sig: "AAAA" } })).json()) as { result: string; seq: number };
  await say("/answers/ack", { through: seq, now }); // Cain has it, and no new snapshot has come yet
  return result;
};

test("a Ship tap settles its question's alert only with both proofs' parts, adds nothing to the counts, and one of the older shape still waiting blocks nothing", async () => {
  await post(PHONE, true);
  await upload([]);
  const strong = (n: number) => ({
    kind: "strong", sig: "AAAA", assertion: { credential: "cred-id_1", authenticator_data: "AAAA", client_data: "AAAA", signature: "AAAA" },
    answer: { v: 1, purpose: "heycain-answer", card: q(n), rev: "fedcba9876543210", choice: 0, label: "Ship it", at: new Date(now).toISOString(), nonce: String(n).padStart(32, "0"), device: "0123456789abcdef" },
  });
  const send = async (body: object) => ((await (await say("/answers/append", { route: "answers", now, body })).json()) as { result: string }).result;
  const { sig: _, ...older } = strong(1);
  const counts = async () => (await say("/counts", { visit: null })).json();
  const before = await counts();
  await upload([1]);
  expect([await send(older), await ring(), await last()]).toEqual(["failed", [PHONE], [q(1)]]);
  await upload([2, 1]);
  expect([await send(strong(2)), await send(strong(1)), await ring(), await ring(MORNING)]).toEqual(["queued", "queued", [], []]);
  expect(await counts()).toEqual(before);
  // Taken by the Worker before this one: Cain still gets it, and drops it, with the one after it.
  const [first] = [...mem.keys()].filter((k) => k.startsWith("answers:entry:"));
  mem.set(first, { ...(mem.get(first) as object), body: older });
  const list = (await (await say("/answers/list", { after: 0, now })).json()) as { result: string; entries: { body: object }[] };
  expect([list.result, list.entries.map((e) => "sig" in e.body)]).toEqual(["entries", [false, true]]);
});

test("one he saw on the site isn't told again at 7 AM, and one he answered there isn't told at all, before any new snapshot", async () => {
  await post(PHONE, true);
  await upload([]);
  await upload([4, 3, 2, 1]);
  await ring();
  // He saw one on Home, and answered another there. The two others are told again.
  await say("/alerts", { opened: [q(2), q(9)] });
  expect(await answered(3)).toBe("queued");
  now = Date.parse("2027-03-21T04:00:00Z");
  await upload([6, 5, 4, 3, 2, 1]); // two in the night, one of them answered before the morning
  expect(await answered(5)).toBe("queued");
  expect([await ring(MORNING), (await last()).sort()]).toEqual([[PHONE], [q(1), q(4), q(6)]]);
  // Seen before it was ever told about: told once all the same.
  await upload([7]);
  await say("/alerts", { opened: [q(7)] });
  expect([await ring(), await last(), await ring(MORNING + 24 * 60 * MIN)]).toEqual([[PHONE], [q(7)], []]);
});

test("an answer is taken whatever becomes of the alerts' own note", async () => {
  await post(PHONE, true);
  await upload([1]);
  mem.set(STATE, "broken");
  expect(await answered(1)).toBe("queued");
});

test("one whose push never got through all day is sent again at 7 AM; one opened from the alert is not", async () => {
  await post(PHONE, true);
  await upload([]);
  answers = { [PHONE]: 503 };
  await upload([1]);
  await ring();
  for (const m of TRIES_MIN) await ring(now + m * MIN);
  answers = {};
  expect([alarm, await ring(MORNING)]).toEqual([MORNING, [PHONE]]);
  await upload([2, 1]);
  await ring();
  expect((await ask("POST", { opened: true }))[1]).toMatchObject({ on: false, last: [q(2)] });
  expect([await ring(MORNING + 24 * 60 * MIN), alarm]).toEqual([[], null]);
});

test("a push lives until 10 PM at home, so a phone back in the night is brought nothing", async () => {
  for (const [at, ends] of [
    ["2027-03-20T11:00:00Z", "2027-03-21T02:00:00Z"], // 7 AM sharp
    ["2027-03-20T16:00:00Z", "2027-03-21T02:00:00Z"],
    ["2027-03-14T12:00:00Z", "2027-03-15T02:00:00Z"], // the clocks went forward that morning
    ["2027-11-07T13:00:00Z", "2027-11-08T03:00:00Z"], // and back
  ])
    expect([at, lifeOf(Date.parse(at))]).toEqual([at, (Date.parse(ends) - Date.parse(at)) / 1000]);
  await post(PHONE, true);
  await upload([]);
  now = Date.parse("2027-03-21T01:59:00Z"); // 9:59 PM
  await upload([1]);
  expect(await ring()).toEqual([PHONE]);
  expect((sent[0].init.headers as Record<string, string>).ttl).toBe("60");
  // In the last minute nothing goes, a try again included: it would be gone before a phone could take it.
  answers = { [PHONE]: 503 };
  now = Date.parse("2027-03-22T01:58:30Z");
  await upload([2, 1]);
  await ring();
  answers = {};
  expect([await ring(now + MIN), alarm]).toEqual([[], MORNING + 24 * 60 * MIN]);
});

test("a dead address is forgotten, a removed device gets nothing, and a failed send is tried again for that device only", async () => {
  await post(PHONE, true);
  await post(PC, true);
  await upload([]);
  answers[PC] = 410;
  await upload([1]);
  await ring();
  expect([Object.keys((mem.get(DEVICES) as { on: object }).on), alarm]).toEqual([[PHONE], MORNING]);
  await post(PC, true);
  answers = { [PHONE]: 503 };
  await upload([2, 1]);
  expect((await ring()).length).toBe(2);
  expect(logged).toEqual(["alerts: stopped on 1, its push service says", "alerts: 1 not sent: 503"]);
  answers = { [PHONE]: 0 };
  for (const m of TRIES_MIN) expect(await ring(now + m * MIN)).toEqual([PHONE]);
  expect(alarm).toBe(MORNING);
  await upload([3, 2, 1]);
  await post(PHONE, false);
  expect(await ring()).toEqual([PC]);
  expect(logged.join()).not.toContain("https");
});

test("a device whose push service says its address is no more is told of by name, until alerts go on or off there again or 30 days pass", async () => {
  const [IPHONE, CHROME] = ["Safari on iPhone", "Chrome on Windows"];
  await post(PHONE, true, IPHONE);
  await post(PC, true, CHROME);
  await upload([]);
  const stop = async (n: number) => {
    answers = { [PHONE]: 410 };
    await upload([n]);
    expect((await ring()).sort()).toEqual([PC, PHONE].sort());
    return { [IPHONE]: new Date(now).toISOString() };
  };
  // Told to every device that asks, and it outlasts the alert it came with.
  const at = await stop(1);
  expect([(await post(PC)).stopped, (await post(PHONE)).stopped, (await post(PHONE)).on]).toEqual([at, at, false]);
  await upload([]);
  expect((await post(PC, true, CHROME)).stopped).toEqual(at); // another device's own switch says nothing of it
  // On again there, at the new address its browser gives; then off, though that address was already dropped.
  expect((await post(`${PHONE}2`, true, IPHONE)).stopped).toEqual({});
  await post(`${PHONE}2`, false, IPHONE);
  await post(PHONE, true, IPHONE);
  await stop(2);
  expect((await post(PHONE, false, IPHONE)).stopped).toEqual({});
  await post(PHONE, true, IPHONE);
  expect(Object.keys(await stop(3))).toEqual(Object.keys((await post(PC)).stopped));
  now += 30 * 24 * 60 * MIN;
  expect((await post(PC)).stopped).toEqual({});
});

test("an address a device gave up for a new one is dropped with nothing said: that device's alerts didn't stop", async () => {
  const IPHONE = "Safari on iPhone";
  await post(PHONE, true, IPHONE);
  await post(`${PHONE}2`, true, IPHONE);
  await upload([]);
  answers = { [PHONE]: 410 };
  await upload([1]);
  await ring();
  expect(await post(`${PHONE}2`)).toMatchObject({ on: true, devices: 1, stopped: {} });
  // Its last address gone too, it has stopped.
  answers = { [`${PHONE}2`]: 410 };
  await upload([2, 1]);
  expect(await ring()).toEqual([`${PHONE}2`]);
  expect(await post(PHONE)).toMatchObject({ devices: 0, stopped: { [IPHONE]: new Date(now).toISOString() } });
});

test("another key in place of the first: the addresses made for that one count for nothing and are sent nothing", async () => {
  await post(PHONE, true);
  await post(PC, true);
  await upload([]);
  expect((await post(PHONE)).devices).toBe(2);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", ((await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair).privateKey);
  env.PUSH_KEY = JSON.stringify({ kty, crv, x, y, d });
  restart();
  await upload([1]);
  expect(await ring()).toEqual([]);
  expect((await ask("GET"))[1]).toMatchObject({ key: expect.any(String), devices: 0, had: 2 });
  // One opened again since is on at its new address, alone.
  await post(`${PHONE}2`, true);
  await upload([2, 1]);
  expect([await ring(), await post(PC)]).toMatchObject([[`${PHONE}2`], { devices: 1, had: 0 }]);
});

test("a key that is broken for a while drops no device, whatever is asked meanwhile", async () => {
  await post(PHONE, true);
  await post(PC, true);
  for (const broken of ["not a key", "{}"]) {
    env.PUSH_KEY = broken;
    restart();
    for (const on of [false, true, undefined]) expect((await post(PC, on)).on).toBe(false);
  }
  env.PUSH_KEY = PUSH_KEY;
  restart();
  expect([(await post(PHONE)).on, (await post(PC)).on]).toEqual([true, true]);
});

test("a signature is kept only for the push services a device is still on with", async () => {
  await post(PHONE, true);
  await post(PC, true);
  await upload([1]);
  await upload([2, 1]);
  await ring();
  const kept = () => Object.keys((mem.get(STATE) as { tokens: object }).tokens).sort();
  expect(kept()).toEqual([PC, PHONE].map((u) => new URL(u).origin).sort());
  await post(PC, false);
  await upload([3, 2, 1]);
  await ring();
  expect(kept()).toEqual([new URL(PHONE).origin]);
});

test("one he turned off while it was being sent didn't stop by itself", async () => {
  await post(PHONE, true, "Safari on iPhone");
  await upload([]);
  answers = { [PHONE]: 410 };
  await upload([1]);
  during = async () => { during = null; await post(PHONE, false, "Safari on iPhone"); };
  await ring();
  expect((await post(PC)).stopped).toEqual({});
});

test("a question that comes while one is being sent gets its own alert, and an upload never fails over alerts", async () => {
  await post(PHONE, true);
  await upload([]);
  await upload([1]);
  during = async () => { during = null; await upload([2, 1]); };
  expect(await ring()).toEqual([PHONE]);
  expect([await ring(), await last(), alarm]).toEqual([[PHONE], [q(2)], MORNING]);
  mem.set(STATE, "broken");
  expect(await upload([3])).toBe("stored");
});

test("an upload whose alarm can't be set marks nothing seen, and the log says so: the next one tries again", async () => {
  await post(PHONE, true);
  await upload([]);
  noAlarm = true;
  expect([await upload([1]), logged]).toEqual(["stored", ["alerts: what an upload brought could not be noted"]]);
  expect(await ring()).toEqual([]);
  noAlarm = false;
  await upload([1]);
  expect(await ring()).toEqual([PHONE]);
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
  expect([(mem.get(STATE) as { due: string[] }).due, alarm, await ring()]).toEqual([[], MORNING, []]);
});

test("a store that can't write once the pushes are out never fails the alarm, which would send them again", async () => {
  await post(PHONE, true);
  await upload([]);
  await upload([1]);
  during = async () => void (full = true);
  expect(await ring()).toEqual([PHONE]); // it ended without an error
  expect([alarm, new Set(logged)]).toEqual([MORNING, new Set(["alerts: what was sent could not be written down"])]);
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
  expect([alarm, (await post(PHONE)).failed, (await post(PC)).failed]).toEqual([MORNING, failed, null]);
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
  expect((await ask("GET"))[1].had).toBe(0);
  // Taken away again, the devices and what was kept of the questions go at the next upload; only how many there were stays.
  env.PUSH_KEY = PUSH_KEY;
  restart();
  await post(PHONE, true);
  await upload([3, 2, 1]);
  expect([mem.has(DEVICES), mem.has(STATE)]).toEqual([true, true]);
  delete env.PUSH_KEY;
  restart();
  expect((await ask("GET"))[1]).toMatchObject({ key: null, devices: 0, had: 1 });
  for (const n of [4, 5]) await upload([n, 3, 2, 1]);
  expect([[...mem.keys()].sort(), mem.get(DEVICES)]).toEqual([[DEVICES, "latest"], { on: {}, had: 1 }]);
  expect((await ask("GET"))[1]).toMatchObject({ key: null, had: 1 });
  // A key again: none is on for it, though one was before. Once one is, that is over.
  env.PUSH_KEY = PUSH_KEY;
  restart();
  await upload([6]);
  expect((await ask("GET"))[1]).toMatchObject({ key: expect.any(String), devices: 0, had: 1 });
  await post(PC, false); // a device first gives up the address it had
  expect((await ask("GET"))[1].had).toBe(1);
  await post(PHONE, true);
  await post(PHONE, false);
  expect((await ask("GET"))[1]).toMatchObject({ devices: 0, had: 0 });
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
  expect([status, got]).toEqual([200, { v: 1, key: expect.stringMatching(/^[\w-]{87}$/), on: false, last: [], devices: 0, had: 0, failed: null, stopped: {} }]);
  expect(await ask("POST", { url: PHONE, on: true, name: "Safari on iPhone" })).toEqual([200, { ...got, on: true, devices: 1 }]);
  expect(await ask("POST", { url: PHONE })).toEqual([200, { ...got, on: true, devices: 1 }]);
  expect(await ask("GET")).toEqual([200, { ...got, devices: 1 }]); // how many, never which
  for (const [want, body, over, who] of [
    [403, { url: PC, on: true }, {}, { email: "other@example.com" }],
    [403, { url: PC, on: true }, {}, { common_name: "client.access" }],
    [403, { url: PC, on: true }, { origin: "https://elsewhere.example" }, undefined],
    [403, { url: PC, on: true }, { "x-surface-reset": "answers" }, undefined],
    [415, { url: PC, on: true }, { "content-type": "text/plain" }, undefined],
    [400, { url: "https://elsewhere.example/push", on: true }, {}, undefined],
    [400, { url: PC, on: "yes" }, {}, undefined],
    [400, { opened: "yes" }, {}, undefined],
    [400, { opened: ["yes"] }, {}, undefined],
    [403, { opened: true }, {}, { email: "other@example.com" }],
    [400, { url: `${PC}${"x".repeat(3000)}`, on: true }, {}, undefined],
  ] as const)
    expect([want, (await ask("POST", body, over, who))[0]]).toEqual([want, want]);
  for (const who of [{ email: "other@example.com" }, { common_name: "client.access" }]) expect((await ask("GET", undefined, {}, who))[0]).toBe(403);
  expect(mem.get(DEVICES)).toEqual({ pub: got.key, on: { [PHONE]: "Safari on iPhone" } });
  expect(await ask("POST", { opened: [q(1)] })).toEqual([200, { ...got, devices: 1 }]);
  // Another spelling of the address is the same device, kept as the browser itself writes it.
  expect((await ask("POST", { url: PHONE.replace("https://web", " HTTPS://WEB"), on: true, name: "his own words" }))[0]).toBe(200);
  // And a name is only ever the site's own fixed words.
  expect(mem.get(DEVICES)).toEqual({ pub: got.key, on: { [PHONE]: "a browser on a device" } });
  expect(await ask("POST", { url: PHONE, on: false })).toEqual([200, got]);
  for (let n = 0; n < DEVICES_MAX; n++) await ask("POST", { url: PC + n, on: true });
  expect((await ask("POST", { url: PHONE, on: true }))[0]).toBe(507);
});

test("not set up, with no key or a broken one: said so, and nothing can be turned on", async () => {
  for (const key of [undefined, "", "{}", "not a key"]) {
    env.PUSH_KEY = key;
    expect(await ask("GET")).toEqual([200, { v: 1, key: null, on: false, last: [], devices: 0, had: 0, failed: null, stopped: {} }]);
    expect((await ask("POST", { url: PHONE, on: true }))[0]).toBe(503);
  }
  expect(mem.get(DEVICES)).toBe(undefined);
});

test("only a push service's own https address is taken", () => {
  for (const ok of [PHONE, PC, "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-ab1.notify.windows.com/w/?token=x"]) expect([ok, pushAddress(ok)]).toEqual([ok, ok]);
  for (const no of ["http://web.push.apple.com/x", "https://push.apple.com.example/x", "https://evilpush.apple.com.x/", "https://a@web.push.apple.com/x", "https://web.push.apple.com:8443/x", "https://localhost/x", 7]) expect([no, pushAddress(no)]).toEqual([no, null]);
  expect(pushAddress("\thttps://FCM.googleapis.com:443/fcm/../fcm/send/a b\n")).toBe("https://fcm.googleapis.com/fcm/send/a%20b");
});

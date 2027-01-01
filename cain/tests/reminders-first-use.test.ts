// Calendar reminders from empty, with the real code of each part together: his days go in at the link (link/calendar.ts,
// link/reminders.ts), the Worker and its store take what the link sends (surface/worker), and each push is worded by what
// the device runs (surface/app/src/remind.ts). One made-up clock, made-up events, and nothing leaves this process.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reminderState, TICK_MS, withCalendar } from "../rootfs/opt/cain/link/reminders";
import type { DayEvent, DaysAhead } from "../rootfs/opt/cain/surface/shared/calendar";
import { toBase64 } from "../rootfs/opt/cain/surface/shared/canonical";
import { makeBoxPair, rawOf } from "../rootfs/opt/cain/surface/shared/talk";
import { decide, type Deps, noted, say } from "../../surface/app/src/remind";
import { makeKeyPair, privateKey } from "../../surface/export/lib";
import { createWorker, type Env, SnapshotStore } from "../../surface/worker/src/worker";

const MIN = 60_000, TEAM = "https://first-use.cloudflareaccess.com", APP = "https://surface.example.com";
const PHONE = "https://web.push.apple.com/made-up-phone", PC = "https://fcm.googleapis.com/fcm/send/made-up-pc";
const T = (hhmm: string, day = 5) => Date.parse(`2027-01-0${day}T${hhmm}:00-05:00`), iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const clock = (ms: number) => iso(ms - 5 * 60 * MIN).slice(8, 16);
const ev = (k: string, start: string, a: number | undefined, day = 5): DayEvent => ({ k, t: `Zebra ${k}`, s: iso(T(start, day)), e: iso(T(start, day) + 30 * MIN), c: "me", a });
const dir = mkdtempSync(join(tmpdir(), "first-use-")); const realNow = Date.now; afterAll(() => { Date.now = realNow; rmSync(dir, { recursive: true, force: true }); });
const b64 = (v: string | Uint8Array) => Buffer.from(v).toString("base64url");
let rsa: CryptoKeyPair, certs = "", PUSH_KEY = "";
beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  certs = JSON.stringify({ keys: [{ ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "k" }] });
  PUSH_KEY = await new Response(Bun.spawn([process.execPath, join(import.meta.dir, "../../surface/worker/push-key.ts")], { stdout: "pipe" }).stdout).text();
});

test("from empty: each reminder names its event on each device, also while his settings can't be read, and none that a device showed is called missed", async () => {
  let now = T("08:00"); const began = now; Date.now = () => now;   // the device reads its own clock
  // The Worker and its store.
  const keys = makeKeyPair(), mem = new Map<string, unknown>(), status: Record<string, number> = {}; let alarm: number | null = null, chain: Promise<unknown> = Promise.resolve(), pushed: string[] = [];
  const as = async (who: object, aud: string) => { const body = `${b64(JSON.stringify({ alg: "RS256", kid: "k" }))}.${b64(JSON.stringify({ iss: TEAM, iat: began / 1000 - 60, exp: began / 1000 + 9 * 86_400, aud: [aud], ...who }))}`; return { "cf-access-jwt-assertion": `${body}.${b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(body))))}` }; };
  const owner = await as({ email: ["owner", "example.com"].join("@") }, "aud-app"), home = await as({ common_name: "client.access" }, "aud-ingest");
  const env = { SNAPSHOT_PUBLIC_KEYS: keys.publicEntry, ACCESS_TEAM_DOMAIN: TEAM, APP_ACCESS_AUD: "aud-app", INGEST_ACCESS_AUD: "aud-ingest", OWNER_EMAIL: ["owner", "example.com"].join("@"), PUBLISHER_CLIENT_ID: "client.access", PUBLISHER_TOKEN: "publisher",
    APP_ORIGIN: APP, INGEST_HOSTNAME: "ingest.example.com", PUSH_KEY, REMIND_HOLD: "on", STORE: { idFromName: (n: string) => n, get: () => store } } as unknown as Env;
  const storage = { get: async (k: string) => structuredClone(mem.get(k)), put: async (k: string, v: unknown) => void mem.set(k, structuredClone(v)), delete: async (k: string) => mem.delete(k), setAlarm: async (t: number) => void (alarm = t), getAlarm: async () => alarm };
  const store = new SnapshotStore({ storage, blockConcurrencyWhile: <R>(f: () => Promise<R>) => { const r = chain.then(f, f); chain = r.catch(() => {}); return r; } } as any, env, { now: () => now, log: () => {},
    fetch: async (url: any, init: any) => { expect(init.body ?? null).toBeNull(); pushed.push(String(url)); return new Response(null, { status: status[url] ?? 201 }); } } as any);
  const worker = createWorker({ now: () => now, log: () => {}, fetch: (async () => new Response(certs)) as any });
  const hit = (url: string, init: any) => worker.fetch(new Request(url, init), env);
  // His devices: each with its own keys and store, as public/sw.js uses them at a push.
  const pi = await makeBoxPair(), inbox = await rawOf(pi.publicKey), seen: string[] = [], dark = new Set<string>();
  const site = (path: string, init: any = {}) => hit(APP + path, { ...init, headers: { ...owner, ...(init.method === "POST" ? { origin: APP } : {}), ...init.headers } });
  const device = async (name: string, id: string, url: string) => {
    const box = await makeBoxPair(), its = new Map<string, unknown>([["this", { id, box }], ["calendar", { device: id, inbox, parcel: null }]]);
    const deps: Deps = { now: () => now, address: async () => url, get: async (k) => its.get(k), fetch: async (path, init) => (dark.has(id) ? new Response(null, { status: 503 }) : site(path, init)), change: async (k, next) => { const to = next(its.get(k)); if (to === null) its.delete(k); else if (to !== undefined) its.set(k, to); } };
    const push = async () => { const notes = await decide(deps); seen.push(...notes.map((n) => `${clock(now)} ${name.split(" ")[0]}: ${n.title}`)); await noted(deps, notes); await say(deps); };
    const on = async () => (await site("/alerts", { method: "POST", headers: { "content-type": "application/json", "x-surface-reset": "alerts" }, body: JSON.stringify({ url, on: true, name }) })).json() as Promise<{ on: unknown }>;
    return { id, url, raw: await rawOf(box.publicKey), push, on };
  };
  const phone = await device("Safari on iPhone", "ab01".repeat(4), PHONE), pc = await device("Edge on Windows", "cd02".repeat(4), PC), his = [phone];
  // The link, as link/main.ts puts it together.
  let kept: any = { for: [], n: 0, at: "" }, link!: ReturnType<typeof withCalendar>; const missed: string[] = [];
  const fetch = ((url: string, init: any) => hit(url, { method: init.method, body: init.body, headers: { ...home, "x-surface-publisher": init.headers["x-surface-publisher"], "content-type": "application/json" } })) as unknown as typeof globalThis.fetch;
  const base = { host: "ingest.example.com", now: () => now, fetch, log: () => {}, tokens: () => ({ id: "client.access", secret: "made-up", token: "publisher" }), signer: () => ({ key_id: keys.publicEntry.split(":")[0], sign: (b: Uint8Array) => toBase64(new Uint8Array(sign(null, b, privateKey(keys.privatePem)))) }) };
  const start = () => { link = withCalendar({ ...base, dir, old: false, steady: () => now - began, state: () => reminderState({ site_reminders: "on" }), alert: async () => true, missed: async (w) => { missed.push(`${clock(now)} ${w}`); return true; }, health: () => {} },
    { ...base, key: async () => ({ priv: pi.privateKey, inbox }) as any, store: { calendarFor: () => structuredClone(kept), saveCalendarFor: (k: any) => void (kept = structuredClone(k)) } as any, alarm: () => {}, clearAlarm: () => {}, later: () => () => {} }); boxes(); };
  const boxes = () => link.calendar.devices(Object.fromEntries(his.map((d) => [d.id, d.raw])));
  // His days each 15 minutes, with no reminder settings once those can't be read.
  let events: DayEvent[] = [], settings = true, fed = 0;
  const feed = () => { fed = now; const days: DaysAhead = { v: 1, made: iso(now), tz: "America/New_York", from: iso(now).slice(0, 10), to: "2027-02-05", read: { me: iso(now), family: iso(now), work: null, alerts: settings ? iso(now) : null }, events: events.filter((e) => e.s >= iso(now).slice(0, 10)).sort((x, y) => (x.s < y.s ? -1 : 1)).map(({ a, ...e }) => (settings ? { ...e, a } : e)), work: [] }; expect(link.calendar.take(JSON.stringify({ ...days, ...(settings ? { usual: 15 } : null) })).body).toBe('{"status":"ok"}'); };
  const until = async (to: number) => { while (now < to) { now += TICK_MS; if (alarm !== null && alarm <= now) { alarm = null; pushed = []; await store.alarm(); for (const d of his) if (pushed.includes(d.url) && !status[d.url]) await d.push(); } if (now - fed >= 15 * MIN) feed(); await link.reminders.tick(); await link.reminders.idle(); await link.calendar.send(); } };
  const from = async (to: number) => { seen.length = missed.length = 0; await until(to); return [[...seen], [...missed]]; };

  start(); expect((await phone.on()).on).toBe(true);
  // The first is due the moment the site first hears of it.
  events = [ev("call", "08:30", 35), ev("haircut", "09:00", 10), ev("class", "09:30", 10), ev("walk", "08:30", 10, 7)]; feed();
  const [first] = await from(T("09:10")); expect(first).toEqual([expect.stringMatching(/^05T08:0[01] Safari: Zebra call, 8:30 AM$/), "05T08:50 Safari: Zebra haircut, 9:00 AM"]);
  // A restart in the very minute it is due; then the PC alone shows one, and he isn't told it was missed.
  await until(T("09:19")); start(); feed(); expect(await from(T("09:28"))).toEqual([["05T09:20 Safari: Zebra class, 9:30 AM"], []]);
  his.push(pc); boxes(); await pc.on(); status[PHONE] = 503; events = [...events, ev("match", "10:00", 20)]; feed(); expect(await from(T("09:50"))).toEqual([["05T09:40 Edge: Zebra match, 10:00 AM"], []]);
  // None showed it: then he is told.
  status[PC] = 503; events = [...events, ev("lesson", "10:30", 20)]; feed(); const [none, told] = await from(T("10:20")); expect([none, told.length, told[0]?.includes("10:30 AM")]).toEqual([[], 1, true]);
  // His settings can't be read for two days: what was known still comes, by its name. The clock jumps, as a quiet day would.
  delete status[PHONE]; delete status[PC]; settings = false; feed(); await until(T("10:30")); now = T("08:10", 7); feed(); expect(await from(T("08:26", 7))).toEqual([["07T08:20 Safari: Zebra walk, 8:30 AM", "07T08:20 Edge: Zebra walk, 8:30 AM"], []]);
  // They still can't be, and the App restarts: the minutes read last are on disk, so each alert has its name and is confirmed.
  settings = true; events = [ev("club", "09:00", 20, 7)]; feed(); await until(T("08:28", 7)); settings = false; start(); feed(); expect(await from(T("08:46", 7))).toEqual([["07T08:40 Safari: Zebra club, 9:00 AM", "07T08:40 Edge: Zebra club, 9:00 AM"], []]);
  // Two new ones, their minutes not read yet: each goes by his usual 15, and by its own once those are.
  settings = true; events = [ev("swim", "09:10", undefined, 7), ev("paint", "09:20", undefined, 7)]; feed(); await until(T("08:50", 7)); events[1].a = 10; feed(); expect(await from(T("09:16", 7))).toEqual([["07T08:55 Safari: Zebra swim, 9:10 AM", "07T08:55 Edge: Zebra swim, 9:10 AM", "07T09:10 Safari: Zebra paint, 9:20 AM", "07T09:10 Edge: Zebra paint, 9:20 AM"], []]);
  // A device that remembers nothing and can't ask: words that are true of a reminder too, never a question's.
  const pad = await device("Safari on iPad", "ef03".repeat(4), "https://web.push.apple.com/made-up-pad"); his.push(pad); boxes(); await pad.on(); dark.add(pad.id); events = [ev("choir", "09:40", 20, 7)]; feed();
  expect(await from(T("09:26", 7))).toEqual([["07T09:20 Safari: Zebra choir, 9:40 AM", "07T09:20 Edge: Zebra choir, 9:40 AM", "07T09:20 Safari: Cain has something for you. Open to see."], []]); his.pop(); boxes(); status[pad.url] = 410;
  // The phone's address is no more: his page names it as stopped, with no question ever sent, and the PC goes on.
  settings = true; status[PHONE] = 410; events = [ev("visit", "10:00", 20, 7)]; feed(); expect(await from(T("09:50", 7))).toEqual([["07T09:40 Edge: Zebra visit, 10:00 AM"], []]);
  expect(await (await site("/alerts", { headers: { "x-alert-url": PHONE } })).json()).toMatchObject({ on: false, devices: 1, stopped: { "Safari on iPhone": expect.stringMatching(/^2027-01-07T14:40/) } });
}, 60_000);

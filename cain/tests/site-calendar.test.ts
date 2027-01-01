// His calendar for his site, the link's side (link/calendar.ts and its seams in link/site.ts and link/main.ts): sealed
// for the devices he has added, never on disk, never in the log, a removed device out at once. The site's end is the
// Worker's own code for an upload and for the store (surface/worker/src/calendar.ts); made-up values only.
import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAYS_BYTES_MAX, type DaysAhead, openCalendar, type Parcel } from "../rootfs/opt/cain/surface/shared/calendar";
import { canonical } from "../rootfs/opt/cain/surface/shared/canonical";
import { KEYS_MAX, makeBoxPair, rawOf } from "../rootfs/opt/cain/surface/shared/talk";
import { DEVICES_MAX } from "../rootfs/opt/cain/surface/shared/v6";
import { AHEAD_MS, bodyMax, CALENDAR_BODY, LATE, REMOVED, RETRY_MAX_MS, RETRY_MS, SiteCalendar, UNREAD, UNSURE } from "../rootfs/opt/cain/link/calendar";
import { ALARM_AFTER_MS, SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { boundedText, checkRequest, RequestLog, ROOT_ROUTES, CAIN_ROUTES, SIG_HEADER, SignedOps, SPECIALIST_ROUTES, signRequest } from "../rootfs/opt/cain/link/auth";
import { linkDecides } from "../rootfs/opt/cain/c1/contract";
import { linkRoutes } from "../rootfs/opt/cain/link/http";
import { keyIdOf } from "../rootfs/opt/cain/feed/side";
import { CALENDAR } from "../../surface/shared/calendar";
import { parcelFetch, readUpload } from "../../surface/worker/src/calendar";
import { rig } from "./link-rig";

const NOW = Date.parse("2027-01-05T14:00:00Z");
const days = (made = "2027-01-05T14:00:00Z", t = "Zebra haircut"): DaysAhead => ({
  v: 1, made, tz: "America/New_York", from: "2027-01-05", to: "2027-02-08", read: { me: made, family: made, work: null },
  events: [{ k: "a", t, s: "2027-01-05T19:30:00Z", e: "2027-01-05T20:15:00Z", c: "me", p: "12 Elm Street" }], work: [],
});
const PRIVATE = /Zebra|haircut|Elm Street|19:30|New_York/;
const idle = async (c: SiteCalendar) => { for (let i = 0; i < 3; i++) await c.send(); };

async function setup() {
  const r = rig();
  const dir = mkdtempSync(join(tmpdir(), "cain-calendar-"));
  const store = new SiteStore(dir);
  const t = { now: NOW };
  const logs: string[] = [];
  const pair = generateKeyPairSync("ed25519");
  const pem = pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const list = [{ id: keyIdOf(pem), raw: new Uint8Array(pair.publicKey.export({ type: "spki", format: "der" }).subarray(-32)), retired: false }];
  const kept = new Map<string, unknown>();
  const state = { storage: { get: async (k: string) => kept.get(k), put: async (k: string, v: unknown) => void kept.set(k, v), delete: async (k: string) => kept.delete(k) }, blockConcurrencyWhile: <T,>(f: () => Promise<T>) => f() };
  // `clock`: the site's own, when it isn't the link's. `mute`: it takes a parcel and its answer is lost. `gate`: before its
  // answer; `keyGate`: before the link has its key. `refuse`: the send never leaves, with this error code. `bare`: a failure
  // is answered as something in front of the site does, with a page and none of the Worker's own words.
  const w = { held: null as Parcel | null, puts: [] as Parcel[], down: 0 as number, gate: null as Promise<void> | null, keyGate: null as Promise<void> | null, signer: true, clock: null as number | null, mute: false, refuse: "", bare: false };
  const alarms = { raised: [] as string[], cleared: 0 };
  // The retry's timers, run by hand: nothing else happens then.
  let timers: { run: () => void; ms: number }[] = [];
  const waits: number[] = [];
  const later = (run: () => void, ms: number) => { const x = { run, ms }; timers.push(x); waits.push(ms); return () => { timers = timers.filter((y) => y !== x); }; };
  const fire = async (c: SiteCalendar) => { const due = timers; timers = []; for (const x of due) x.run(); await idle(c); };
  const fetch = async (url: any, init: any) => {
    if (new URL(String(url)).pathname !== "/calendar") return Response.json([], { headers: { "x-surface-reads": "3,4,5,6,7" } });
    expect([init.method, init.redirect, init.headers["x-surface-publisher"]]).toEqual(["PUT", "manual", "fake-publisher"]);
    if (w.refuse) throw Object.assign(new TypeError("Unable to connect"), { code: w.refuse });
    const parcel = await readUpload(CALENDAR, JSON.parse(init.body), list, w.clock ?? t.now, "signature");
    if ("error" in parcel) return Response.json(parcel, { status: parcel.status });
    w.puts.push(parcel);
    if (w.gate) await w.gate;
    if (w.down) return w.bare ? new Response("<html>an error page</html>", { status: w.down, headers: { "content-type": "text/html" } }) : Response.json({ error: "x" }, { status: w.down });
    const r = (await (await parcelFetch(CALENDAR, state, new Request("https://store/calendar", { method: "POST", body: JSON.stringify(parcel) }))).json()) as { result: string; n: number; at: string };
    if (r.result === "stored") w.held = parcel;
    if (w.mute) throw new Error("no answer");
    return r.result === "stored" ? Response.json({ stored: parcel.n }) : Response.json({ error: "not newer than the calendar held", n: r.n, at: r.at }, { status: 409 });
  };
  const tokens = () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" });
  const log = (l: string) => { logs.push(l); };
  const make = () => new SiteCalendar({ host: "ingest.example.com", now: () => t.now, fetch: fetch as any, tokens, log, key: async () => { await w.keyGate; return store.talk.key(store.talkLive()); }, store,
    alarm: (c) => void alarms.raised.push(c), clearAlarm: () => void alarms.cleared++, later,
    signer: () => (w.signer ? { key_id: keyIdOf(pem), sign: (b) => sign(null, b, createPrivateKey(pem)).toString("base64") } : null) });
  const calendar = make();
  const answers = (c: SiteCalendar) => new SiteAnswers({ link: r.link as any, load: () => r.state(), store, now: () => t.now, fetch: fetch as any, tokens, log, calendar: c });
  const site = answers(calendar);
  store.markLive(t.now); store.markTalkLive(t.now);
  const add = async (id: string) => {
    const box = await makeBoxPair();
    store.saveDevices([...store.devices(), { id, label: `Safari ${id[0]}`, device_key: "k", passkey: { id: "c", key: "k" }, count: 0, added: t.now, last_used: t.now, box: await rawOf(box.publicKey) }]);
    site.refresh();
    return { id, box };
  };
  const open = async (d: { id: string; box: CryptoKeyPair }) => openCalendar(d.box.privateKey, (await store.talk.key(false))!.inbox, d.id, w.held!);
  const files = (d = dir): string => readdirSync(d).map((n) => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : readFileSync(p, "latin1"); }).join("\n");
  return { t, w, logs, alarms, waits, fire, site, calendar, make, answers, store, add, open, files, take: (d: unknown, c = calendar) => c.take(typeof d === "string" ? d : JSON.stringify(d)) };
}
const A = "a".repeat(16), B = "b".repeat(16);
// The site answers once as only one that takes a calendar does (409: it holds a later one), and takes nothing.
const heard = async (s: Awaited<ReturnType<typeof setup>>, c = s.calendar) => { s.w.down = 409; s.take(days("2027-01-05T13:59:00Z"), c); await idle(c); s.w.down = 0; };

test("the specialist's days go up sealed for each added device, and nothing of them is on disk or in the log", async () => {
  const s = await setup();
  const one = await s.add(A), two = await s.add(B);
  expect(s.take(days())).toEqual({ status: 200, body: '{"status":"ok"}' });
  await idle(s.calendar); await s.site.talkTick();
  expect(s.w.puts).toHaveLength(1);
  expect([await s.open(one), await s.open(two)]).toEqual([days(), days()]);
  s.w.down = 500;
  s.take(days("2027-01-05T14:00:01Z", "Zebra")); s.take({ ...days(), events: [{ ...days().events[0], t: "Zebra\nhaircut" }] });
  await idle(s.calendar);
  expect(s.files()).toContain("Safari");
  expect(PRIVATE.test(s.files() + s.logs.join("\n") + JSON.stringify(s.w.puts))).toBe(false);
});

test("each set of days taken is handed on for the reminders, a refused one isn't; one they throw at is uploaded all the same", async () => {
  const s = await setup(), got: string[] = []; await s.add(A); Object.assign((s.calendar as unknown as { d: object }).d, { took: (d: DaysAhead) => { got.push(d.made); throw new Error("theirs"); } });
  expect(s.calendar.take(JSON.stringify(days())).status).toBe(200); expect(s.calendar.take("{}").status).toBe(400); await idle(s.calendar);
  expect([got, s.w.puts.length]).toEqual([[days().made], 1]);
});

test("his usual minutes, beside the days as Harness posts them, go to the reminders and no further; what is no such number counts as left out", async () => {
  const s = await setup(), one = await s.add(A), got: unknown[] = []; Object.assign((s.calendar as unknown as { d: object }).d, { took: (d: DaysAhead, usual: unknown) => void got.push(usual, "usual" in d) });
  const posts = [30, 0, null, undefined, "30", -1, 1.5, 40_321].map((usual) => ({ ...days(), usual }));
  for (const p of posts) { expect(s.calendar.take(JSON.stringify(p)).status).toBe(200); await idle(s.calendar); }
  expect(got.filter((_, i) => i % 2 === 0)).toEqual([30, 0, null, ...Array(5).fill(undefined)]); expect(got.includes(true)).toBe(false);
  expect("usual" in (await s.open(one))).toBe(false);
  expect(Number.isInteger(JSON.parse(readFileSync(join(import.meta.dir, "../../tests/fixtures/days-ahead.json"), "utf8")).usual)).toBe(true);
});

test("what goes up is as the reminders tell it once they have the days, again when that changes, and without the minutes when it would be too long, still said to be on", async () => {
  const s = await setup(), one = await s.add(A), w = { took: "", on: false, long: false }; Object.assign((s.calendar as unknown as { d: object }).d, { took: (d: DaysAhead) => void (w.took = d.made), told: (d: DaysAhead) => (w.took === d.made && w.on ? { ...d, remind: true, ...(w.long ? { events: Array(900).fill({ ...d.events[0], p: "x".repeat(90) }) } : null) } : d) });
  s.take(days()); await idle(s.calendar); expect(await s.open(one)).toEqual(days());
  w.on = true; await s.calendar.send(); expect(await s.open(one)).toEqual({ ...days(), remind: true }); await s.calendar.send(); expect(s.w.puts).toHaveLength(2);
  const next = days("2027-01-05T14:00:01Z"); s.take(next); await idle(s.calendar); expect([await s.open(one), s.w.puts.length]).toEqual([{ ...next, remind: true }, 3]);
  w.long = true; const last = days("2027-01-05T14:00:02Z"), logs = s.logs.length; s.take(last); for (let i = 0; i < 2; i++) await s.calendar.send(); expect(await s.open(one)).toEqual({ ...last, remind: true }); expect(s.logs.slice(logs)).toEqual([expect.stringContaining("too long with the reminders' minutes")]);
  // No room for that either: as it came.
  const full = { ...last, tz: "" }; full.tz = "x".repeat(DAYS_BYTES_MAX - canonical(full).length); const as = (s.calendar as any).asSealed.bind(s.calendar); w.took = full.made; expect([as(full) === full, as({ ...full, tz: full.tz.slice(14) }).remind]).toEqual([true, true]);
});

test("asked for now, it says whether the site has the newest; one that failed waits for its time, a newer one goes at once", async () => {
  const s = await setup(), one = await s.add(A), real = (s.calendar as any).d.fetch, w = { down: true }; (s.calendar as any).d.fetch = async (...a: unknown[]) => { if (w.down) throw new Error("no answer"); return real(...a); };
  expect(await s.calendar.now()).toBe("unknown"); s.take(days()); expect(await s.calendar.now()).toBe("failed");
  w.down = false; expect([await s.calendar.now(), s.w.puts.length]).toEqual(["failed", 0]);       // that one waits for its time
  await s.fire(s.calendar); expect([await s.calendar.now(), await s.open(one), await s.calendar.now(), s.w.puts.length]).toEqual(["up", days(), "up", 1]);
  // Newer days come while one is on its way, and that one fails: they are tried at once, in the same asking.
  let fail!: () => void; (s.calendar as any).d.fetch = () => new Promise((_, no) => { fail = () => no(new Error("no answer")); });
  s.take(days("2027-01-05T14:01:00Z")); while (!fail) await Bun.sleep(1); (s.calendar as any).d.fetch = real; s.take(days("2027-01-05T14:02:00Z")); const asked = s.calendar.now(); fail();
  expect([await asked, await s.open(one)]).toEqual(["up", days("2027-01-05T14:02:00Z")]);
  s.calendar.devices(null, []); expect(await s.calendar.now()).toBe("unknown");
});

test("a device he removes drops out at once, with no new post; the last one gone leaves a parcel for none", async () => {
  const s = await setup();
  const one = await s.add(A), two = await s.add(B);
  s.take(days()); await idle(s.calendar);
  expect(s.site.remove(B)).toBe(true);
  await idle(s.calendar);
  expect(s.w.puts).toHaveLength(2);
  expect([await s.open(one), await s.open(two)]).toEqual([days(), "not-for-this-device"]);
  s.site.remove(A); await idle(s.calendar);
  expect(s.w.held!.keys).toEqual({});
});

test("removed while a parcel is on its way, or while the site fails: the next one goes without it, not after a wait", async () => {
  const s = await setup();
  await s.add(A); const two = await s.add(B);
  let open!: () => void;
  s.w.gate = new Promise((ok) => { open = ok; });
  s.take(days());
  while (!s.w.puts.length) await Bun.sleep(1);
  s.site.remove(B); s.w.gate = null; open();
  await idle(s.calendar);
  expect(await s.open(two)).toBe("not-for-this-device");
  s.w.down = 503;
  s.take(days("2027-01-05T14:00:02Z")); await idle(s.calendar);
  const n = s.w.puts.length;
  s.site.refresh(); await idle(s.calendar);
  expect(s.w.puts).toHaveLength(n);               // the same again waits its time
  s.site.remove(A); await idle(s.calendar);
  expect(s.w.puts).toHaveLength(n + 1);           // a removal doesn't
  s.w.down = 0; await s.fire(s.calendar);
  expect(s.w.held!.keys).toEqual({});
  expect(s.logs.filter((l) => l.includes("not sent"))).toHaveLength(1);
});

test("an added device, and one unused past its time, each change the parcel with no new post", async () => {
  const s = await setup();
  await s.add(A); s.take(days()); await idle(s.calendar);
  const two = await s.add(B); await idle(s.calendar);
  expect(await s.open(two)).toEqual(days());
  s.store.saveDevices(s.store.devices().map((d) => (d.id === B ? { ...d, last_used: 0 } : d)));
  s.site.refresh(); await idle(s.calendar);
  expect(Object.keys(s.w.held!.keys)).toEqual([A]);
});

test("older days never replace newer, broken ones are refused by their field, and each parcel's number goes up", async () => {
  const s = await setup();
  await s.add(A);
  s.take(days("2027-01-05T14:00:05Z")); await idle(s.calendar);
  const said = (x: { status: number; body: string }) => [x.status, JSON.parse(x.body).said];
  expect(said(s.take(days()))).toEqual([409, "made: older than the days the site holds"]);
  s.w.down = 503; s.take(days("2027-01-05T14:00:07Z")); await idle(s.calendar); s.w.down = 0;
  expect(said(s.take(days("2027-01-05T14:00:06Z")))).toEqual([409, "made: older than the days held"]);
  expect(said(s.take(days("2027-01-05T14:05:01Z")))).toEqual([400, "made: ahead of the link's clock"]);
  expect(said(s.take("{"))).toEqual([400, "not JSON"]);
  expect(said(s.take({ ...days(), tz: 5 }))).toEqual([400, "tz: not a time zone"]);
  const many = Array.from({ length: 700 }, (_, i) => ({ k: `k${String(i).padStart(3, "0")}`, t: "x".repeat(60), s: "2027-01-06", e: "2027-01-07", c: "me" }));
  expect(s.take({ ...days(), events: many }).status).toBe(413);
  s.t.now -= 60_000;                              // the clock set back: the number still goes up
  s.take(days("2027-01-05T14:00:07Z", "Moved")); await idle(s.calendar);
  expect(s.w.puts.at(-1)!.n).toBeGreaterThan(s.w.puts[0].n);
  expect(s.w.held).toEqual(s.w.puts.at(-1)!);
});

test("after a restart nothing is sent until the next post; without the signing key, or before the site takes it, it waits and then goes", async () => {
  const s = await setup();
  const one = await s.add(A);
  s.take(days()); await idle(s.calendar);
  const again = s.make();
  again.devices({ [A]: s.store.devices()[0].box! }); await idle(again);
  expect(s.w.puts).toHaveLength(1);
  s.w.signer = false; s.t.now += 1000;
  expect(s.take(days("2027-01-05T14:00:01Z"), again).status).toBe(200);
  await idle(again);
  expect(s.w.puts).toHaveLength(1);
  s.w.signer = true; s.w.down = 404; await s.fire(again);
  s.w.down = 0; await s.fire(again);
  expect(await s.open(one)).toEqual(days("2027-01-05T14:00:01Z"));
});

test("removed after a restart, with no days held: a parcel for no device goes up at once, and the next post replaces it", async () => {
  const s = await setup();
  const one = await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  s.t.now += 60_000;
  const again = s.make(), site = s.answers(again);
  expect(site.remove(B)).toBe(true);              // before anything else told the new one which devices there are
  await idle(again);
  expect(s.w.puts).toHaveLength(2);
  expect([s.w.held!.keys, await s.open(one)]).toEqual([{}, "not-for-this-device"]);
  site.refresh(); await idle(again);
  expect(s.w.puts).toHaveLength(2);               // once
  s.t.now += 60_000;
  s.take(days("2027-01-05T14:02:00Z"), again); await idle(again);
  expect(Object.keys(s.w.held!.keys)).toEqual([A]);
  expect(await s.open(one)).toEqual(days("2027-01-05T14:02:00Z"));
});

test("a removal the site never took, then a restart: it goes up at the next start, and one that landed unanswered counts", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  s.w.down = 503; s.site.remove(B); await idle(s.calendar);
  expect(Object.keys(s.w.held!.keys)).toEqual([A, B]);
  s.w.down = 0; s.t.now += 1000;
  const again = s.make(); s.answers(again).refresh(); await idle(again);
  expect(s.w.held!.keys).toEqual({});
  const c = "c".repeat(16);
  await s.add(c); s.w.down = 503; s.t.now += 1000;
  s.take(days("2027-01-05T14:00:02Z")); await idle(s.calendar);
  expect(s.store.calendarFor()!.for).toContain(c);     // noted before it went, whatever the answer
});

test("one bad box key costs only its own device", async () => {
  const s = await setup();
  const one = await s.add(A); await s.add(B);
  const bad = Buffer.from([4, ...new Array(64).fill(7)]).toString("base64");
  s.store.saveDevices(s.store.devices().map((d) => (d.id === B ? { ...d, box: bad } : d)));
  s.take(days()); s.site.refresh(); await idle(s.calendar);
  expect(Object.keys(s.w.held!.keys)).toEqual([A]);
  expect(await s.open(one)).toEqual(days());
  expect(s.logs.filter((l) => l.includes("1 of 2 devices left out"))).toHaveLength(1);
});

test("a clock that was ahead and is right again stops nothing", async () => {
  const s = await setup();
  const one = await s.add(A);
  s.w.clock = NOW + 1000;                         // the site's own clock is right, so it refuses what comes from hours ahead
  s.t.now = NOW + 6 * 3_600_000;
  expect(s.take(days("2027-01-05T20:00:00Z")).status).toBe(200); await idle(s.calendar);
  expect(s.w.held).toBeNull();
  s.t.now = NOW + 1000;
  expect(s.take(days()).status).toBe(200); await idle(s.calendar);
  expect(await s.open(one)).toEqual(days());
  expect(Math.abs(s.w.held!.n - s.t.now)).toBeLessThan(AHEAD_MS);
  // Ahead by less than the site minds: it took one, and the next still goes past it once the clock is right.
  s.t.now = NOW + 4 * 60_000;
  s.take(days("2027-01-05T14:04:00Z")); await idle(s.calendar);
  const n = s.w.held!.n;
  s.t.now = NOW + 2000; s.w.clock = s.t.now;
  expect(s.take(days("2027-01-05T14:00:02Z")).status).toBe(409);     // the site would refuse them too
  s.site.remove(A); await idle(s.calendar);
  expect([s.w.held!.n, s.w.held!.keys]).toEqual([n + 1, {}]);
  expect(s.w.puts).toHaveLength(3);
});

test("the clock set back, before or after a restart: a removal still goes up at once, past the last one", async () => {
  for (const restart of [false, true]) {
    const s = await setup();
    await s.add(A); await s.add(B);
    s.take(days()); await idle(s.calendar);
    const was = s.w.held!;
    s.w.clock = NOW; s.t.now = NOW - 4 * 60_000;
    const c = restart ? s.make() : s.calendar;
    s.answers(c).remove(B); await idle(c);
    expect([s.w.held!.n, s.w.held!.at, Object.keys(s.w.held!.keys)]).toEqual([was.n + 1, was.at, restart ? [] : [A]]);
    expect(s.w.puts).toHaveLength(2);
  }
});

test("the site holds a later one than the link knows of: it says which, and the link steps past it at once", async () => {
  const s = await setup();
  const one = await s.add(A); await s.add(B);
  s.w.mute = true; s.take(days()); await idle(s.calendar);     // it landed, unanswered
  s.w.mute = false; s.w.clock = NOW; s.t.now = NOW - 60_000;
  const n = s.w.held!.n;
  s.site.remove(B); await idle(s.calendar);
  // Only the number stepped: the days and their time are as the specialist made them.
  expect([s.w.held!.n, s.w.held!.at, Object.keys(s.w.held!.keys)]).toEqual([n + 1, days().made, [A]]);
  expect(await s.open(one)).toEqual(days());
  // The link's own note lost and no days held: a parcel for no device, past the site's own number and time.
  writeFileSync(s.store.calendarForPath, "{");
  const again = s.make(); s.answers(again).refresh(); await idle(again);
  expect([s.w.held!.at, s.w.held!.keys]).toEqual([days().made, {}]);
  expect(s.store.calendarFor()).toEqual({ for: [], n: s.w.held!.n, at: s.w.held!.at });
  expect(s.logs.join()).not.toContain("not sent (status");
});

test("an upload that fails goes again by a timer of its own, with nothing else happening; the wait doubles to five minutes", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  s.w.down = 503; s.site.remove(B); await idle(s.calendar);
  expect(Object.keys(s.w.held!.keys)).toEqual([A, B]);
  for (let i = 0; i < 5; i++) await s.fire(s.calendar);
  s.w.down = 0; await s.fire(s.calendar);
  expect(Object.keys(s.w.held!.keys)).toEqual([A]);
  expect(s.waits).toEqual([1, 2, 4, 8, 10, 10].map((x) => x * RETRY_MS));
  expect(RETRY_MAX_MS).toBe(10 * RETRY_MS);
});

test("it hears his devices at the link's start and after every poll, though nothing else is written", async () => {
  const s = await setup();
  await s.add(A);
  let told = 0;
  const site = s.answers({ devices: () => void told++ } as any);
  await site.talkTick(); site.refresh(); told = 0;
  const before = readFileSync(s.store.sitePath, "utf8");
  site.start();
  expect(told).toBe(1);
  await Bun.sleep(1_500); site.stop();
  expect(told).toBeGreaterThan(1);
  expect(readFileSync(s.store.sitePath, "utf8")).toBe(before);
});

test("one that hangs before it is sent is cut off and tried again, and its late end sends nothing; a request under way never has a second beside it", async () => {
  const s = await setup(), one = await s.add(A); (s.calendar as any).most = 20; let open!: () => void; s.w.keyGate = new Promise((r) => { open = r; });
  s.take(days()); expect([await s.calendar.now(), s.w.puts.length, s.logs.filter((l) => l.includes("it took too long to seal")).length]).toEqual(["failed", 0, 1]);
  s.t.now += ALARM_AFTER_MS; await s.fire(s.calendar); await Bun.sleep(40); await s.calendar.now(); expect(s.alarms.raised).toEqual([LATE]);
  s.w.keyGate = null; (s.calendar as any).most = 30_000; await s.fire(s.calendar); expect([await s.calendar.now(), await s.open(one), s.w.puts.length]).toEqual(["up", days(), 1]);
  open(); await Bun.sleep(40); expect(s.w.puts).toHaveLength(1);
  let go!: () => void; s.w.gate = new Promise((r) => { go = r; }); s.take(days("2027-01-05T14:01:00Z")); while (s.w.puts.length < 2) await Bun.sleep(5); s.take(days("2027-01-05T14:02:00Z")); await Bun.sleep(60); expect(s.w.puts).toHaveLength(2);
  s.w.gate = null; go(); expect([await s.calendar.now(), await s.open(one), s.w.puts.length]).toEqual(["up", days("2027-01-05T14:02:00Z"), 3]);
});

test("an upload that stays unsent is told once after 10 minutes, each reason logged once, and cleared by the next that goes", async () => {
  const s = await setup();
  await s.add(A);
  s.take(days()); await idle(s.calendar);
  expect(s.alarms).toEqual({ raised: [], cleared: 1 });        // one may stand from before a restart
  s.w.down = 503; s.take(days("2027-01-05T14:00:01Z")); await idle(s.calendar);
  s.w.down = 403; await s.fire(s.calendar); await s.fire(s.calendar);
  s.t.now += ALARM_AFTER_MS - 1; s.site.refresh(); await idle(s.calendar);
  expect(s.alarms.raised).toEqual([]);
  s.t.now += 1; s.site.refresh(); await idle(s.calendar); s.site.refresh(); await s.fire(s.calendar);
  expect(s.alarms).toEqual({ raised: [LATE], cleared: 1 });
  expect(s.logs.filter((l) => l.includes("not sent")).map((l) => l.match(/\((.*)\)/)![1])).toEqual(["status 503", "status 403"]);
  s.w.down = 0; await s.fire(s.calendar);
  expect(s.alarms).toEqual({ raised: [LATE], cleared: 2 });
});

test("one that would shut out a device is told at once, though another alarm stands", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  s.w.down = 500; s.site.remove(B); await idle(s.calendar);
  expect(s.alarms.raised).toEqual([REMOVED]);
  s.t.now += ALARM_AFTER_MS; s.site.refresh(); await s.fire(s.calendar);
  expect(s.alarms.raised).toEqual([REMOVED]);
  s.w.down = 0; await s.fire(s.calendar);
  s.w.down = 500; s.take(days("2027-01-05T14:00:03Z")); await idle(s.calendar);
  s.t.now += ALARM_AFTER_MS; s.site.refresh(); await idle(s.calendar);
  s.site.remove(A); await idle(s.calendar);
  expect(s.alarms.raised).toEqual([REMOVED, LATE, REMOVED]);
});

test("a parcel that can't be sealed is told like any other that stays unsent, at once when it would shut out a device", async () => {
  const s = await setup();
  const one = await s.add(A), box = await rawOf(one.box.publicKey);
  s.take(days()); await idle(s.calendar);
  const many = Object.fromEntries(Array.from({ length: KEYS_MAX + 1 }, (_, i) => [i.toString(16).padStart(16, "0"), box]));
  s.calendar.devices({ ...many, [A]: box }); await idle(s.calendar);
  expect(s.alarms.raised).toEqual([]);
  s.t.now += ALARM_AFTER_MS; await s.fire(s.calendar);
  expect(s.alarms.raised).toEqual([LATE]);
  s.calendar.devices(many); await idle(s.calendar);            // A is removed, and the rest are still too many
  expect([s.alarms.raised, s.w.puts.length]).toEqual([[LATE, REMOVED], 1]);
  expect(s.logs.join("\n")).toContain("not sent (it couldn't be sealed or noted)");
  s.calendar.devices({}); await idle(s.calendar);
  expect([s.w.held!.keys, s.alarms.cleared]).toEqual([{}, 2]);
});

test("a device past what a parcel can hold is refused on its card, in plain words, and the calendar goes on", async () => {
  expect(DEVICES_MAX).toBe(KEYS_MAX);
  const s = await setup();
  for (let i = 0; i < DEVICES_MAX; i++) await s.add(i.toString(16).padStart(16, "0"));
  s.store.saveState({ ...s.store.state(), enroll: { id: A, label: "Safari a", device_key: "k", passkey: { id: "c", key: "k" }, nonce: "0".repeat(32), msg: "1", expires: s.t.now + 60_000, code: "123456" } });
  expect(s.site.enrollAnswer(A, true)).toEqual({ ok: false, why: "10 devices are already added" });
  s.take(days()); await idle(s.calendar);
  expect([Object.keys(s.w.held!.keys).length, s.store.devices().some((x) => x.id === A), s.alarms.raised]).toEqual([DEVICES_MAX, false, []]);
});

test("a site that has no calendar route yet raises nothing; once it took one, the same answer does", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.w.down = 404; s.take(days()); await idle(s.calendar);
  s.site.remove(B); s.t.now += 3 * ALARM_AFTER_MS; await s.fire(s.calendar); s.site.refresh(); await idle(s.calendar);
  expect(s.alarms.raised).toEqual([]);
  s.w.down = 0; await s.fire(s.calendar);
  expect(Object.keys(s.w.held!.keys)).toEqual([A]);
  s.w.down = 404; s.take(days("2027-01-05T14:30:00Z")); await idle(s.calendar);
  s.t.now += ALARM_AFTER_MS; s.site.refresh(); await idle(s.calendar);
  expect(s.alarms.raised).toEqual([LATE]);
});

test("an error of the calendar's stops neither site.json nor its own next try", async () => {
  const s = await setup();
  const site = s.answers({ devices: () => { throw new Error("Zebra"); } } as any);
  const before = s.store.site().seq;
  s.store.saveDevices([{ id: A, label: "Safari a", device_key: "k", passkey: { id: "c", key: "k" }, count: 0, added: NOW, last_used: NOW }]);
  site.refresh();
  expect(s.store.site().seq).toBe(before + 1);
  await s.add(B); s.take(days()); await idle(s.calendar);
  const real = s.store.saveCalendarFor.bind(s.store), read = s.store.calendarFor.bind(s.store);
  s.calendar.devices({});                         // under way; from here on its notes can't be read or written
  s.store.calendarFor = s.store.saveCalendarFor = () => { throw new Error("Zebra haircut"); };
  await idle(s.calendar);
  s.store.calendarFor = read; s.store.saveCalendarFor = real; await s.fire(s.calendar);
  expect(s.w.held!.keys).toEqual({});
  expect(s.logs.join("\n")).toContain("not sent (");
  expect(PRIVATE.test(s.logs.join("\n"))).toBe(false);
});

test("a device removed while the parcel is being sealed is not in the one that goes", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  let open!: () => void;
  s.w.keyGate = new Promise((ok) => { open = ok; });
  s.take(days()); await Bun.sleep(5);
  s.site.remove(B); s.w.keyGate = null; open();
  await idle(s.calendar);
  expect(s.w.puts.map((p) => Object.keys(p.keys))).toEqual([[A]]);
});

test("a note of who the parcel is for that can't be read counts as anyone, and stays as it is until the site took a new one", async () => {
  const s = await setup();
  const one = await s.add(A);
  s.take(days()); await idle(s.calendar);
  for (const bad of ["", "[]", '{"for":["x"],"n":1,"at":""}', '{"for":[],"n":-1,"at":""}']) {
    writeFileSync(s.store.calendarForPath, bad);
    s.t.now += 60_000; s.w.down = 503;
    const again = s.make(); s.answers(again).refresh(); await idle(again);
    s.take(days(new Date(s.t.now).toISOString().replace(".000Z", "Z")), again); await idle(again);
    expect(readFileSync(s.store.calendarForPath, "utf8")).toBe(bad);
    s.w.down = 0; await s.fire(again);
    expect(s.store.calendarFor()).toEqual({ for: [A], n: s.w.held!.n, at: s.w.held!.at });
  }
  writeFileSync(s.store.calendarForPath, "");
  const last = s.make(); s.answers(last).refresh(); await idle(last);
  expect(await s.open(one)).toBe("not-for-this-device");
});

test("an old signed post sent again after a restart is refused: the time of the last one the site took is kept", async () => {
  const s = await setup();
  await s.add(A);
  s.take(days()); s.take(days("2027-01-05T14:00:09Z")); await idle(s.calendar);
  const again = s.make(); s.answers(again).refresh();
  expect([s.take(days(), again).status, s.take(days("2027-01-05T14:00:09Z"), again).status]).toEqual([409, 200]);
  await idle(again);
  expect(s.w.held!.at).toBe("2027-01-05T14:00:09Z");
});

test("a device list that can't be read seals nothing new, so no device is shut out, and is told after 10 minutes; read again, it goes on", async () => {
  const s = await setup();
  const one = await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  const good = readFileSync(s.store.devicesPath, "utf8");
  for (const bad of ["", good.slice(0, 40), "{}", '[{"id":"x"}]']) {
    writeFileSync(s.store.devicesPath, bad);
    s.t.now += 1000; s.site.refresh();
    s.take(days(new Date(s.t.now).toISOString().replace(".000Z", "Z"))); await idle(s.calendar);
    const again = s.make(); s.answers(again).refresh(); await idle(again);
  }
  expect(s.w.puts).toHaveLength(1);
  expect(Object.keys(s.w.held!.keys)).toEqual([A, B]);
  expect(s.alarms.raised).toEqual([]);
  s.t.now += ALARM_AFTER_MS; s.site.refresh(); s.site.refresh(); await idle(s.calendar);
  expect([s.alarms.raised, s.w.puts.length]).toEqual([[UNREAD], 1]);
  writeFileSync(s.store.devicesPath, good);
  s.site.refresh(); await idle(s.calendar);
  expect(await s.open(one)).toEqual(days("2027-01-05T14:00:04Z"));
  expect(s.alarms.cleared).toBe(2);
  // With no device ever added there is no list, and nothing to tell.
  const none = await setup(); none.site.refresh(); none.t.now += 2 * ALARM_AFTER_MS; none.site.refresh(); await idle(none.calendar);
  expect(none.alarms.raised).toEqual([]);
});

test("one odd entry in the device list costs only that entry", async () => {
  const s = await setup();
  const one = await s.add(A);
  const list = JSON.parse(readFileSync(s.store.devicesPath, "utf8"));
  writeFileSync(s.store.devicesPath, JSON.stringify([null, { id: "x" }, 5, ...list]));
  s.take(days()); s.site.refresh(); await idle(s.calendar);
  expect(await s.open(one)).toEqual(days());
  expect(s.site.remove(A)).toBe(true); await idle(s.calendar);
  expect(s.w.held!.keys).toEqual({});
});

// From the second review of the link's half (Cain 0.35.22).
test("removed after a restart: days made just before the parcel for no device went up still replace it", async () => {
  const s = await setup();
  const one = await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  s.t.now += 60_000;
  const again = s.make(); s.answers(again).remove(B); await idle(again);
  expect([s.w.held!.keys, s.w.held!.at]).toEqual([{}, days().made]);
  s.t.now += 1000;
  expect(s.take(days("2027-01-05T14:00:59Z"), again).status).toBe(200); await idle(again);
  expect([await s.open(one), Object.keys(s.w.held!.keys)]).toEqual([days("2027-01-05T14:00:59Z"), [A]]);
});

test("a removal that fails is told at once when who the parcel is for can't be read, or its first landing went unanswered", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  writeFileSync(s.store.calendarForPath, "{");
  s.w.down = 503;
  const again = s.make(), site = s.answers(again); site.refresh(); await idle(again);
  expect(s.alarms.raised).toEqual([UNSURE]);      // one may have gone while Cain was down: said as not known
  site.remove(B); await idle(again);
  expect(s.alarms.raised).toEqual([UNSURE]);      // once
  // With days held, in the same run.
  const d = await setup();
  await d.add(A); await d.add(B); d.take(days()); await idle(d.calendar);
  writeFileSync(d.store.calendarForPath, "{"); d.w.down = 503;
  d.site.remove(B); await idle(d.calendar);
  expect(d.alarms.raised).toEqual([REMOVED]);
  // The very first parcel, maybe there.
  const f = await setup();
  await f.add(A); await f.add(B); f.w.mute = true; f.take(days()); await idle(f.calendar);
  expect([Object.keys(f.w.held!.keys), f.alarms.raised]).toEqual([[A, B], []]);
  f.w.down = 503; f.site.remove(B); await f.fire(f.calendar);
  expect(f.alarms.raised).toEqual([REMOVED]);
  // A site with no route has nothing to open: quiet, as before.
  const q = await setup();
  await q.add(A); writeFileSync(q.store.calendarForPath, "{"); q.w.down = 404;
  q.take(days()); await idle(q.calendar); q.t.now += 2 * ALARM_AFTER_MS; await q.fire(q.calendar);
  expect(q.alarms.raised).toEqual([]);
});

test("a list whose devices have no readable last use counts as unreadable: nothing is sealed, and it is told; a device gone from it is still shut out at once", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  const odd = (d: any) => { const { last_used, ...rest } = d; return rest; };
  s.store.saveDevices(s.store.devices().map(odd));
  s.site.refresh(); s.take(days("2027-01-05T14:00:01Z")); await idle(s.calendar);
  expect([s.w.puts.length, s.alarms.raised]).toEqual([1, []]);
  s.t.now += ALARM_AFTER_MS; s.site.refresh(); await idle(s.calendar);
  expect([s.w.puts.length, s.alarms.raised]).toEqual([1, [UNREAD]]);
  s.w.down = 503; expect(s.site.remove(B)).toBe(true); await idle(s.calendar);
  expect(s.alarms.raised).toEqual([UNREAD, REMOVED]);
  s.w.down = 0; await s.fire(s.calendar);
  expect(s.w.held!.keys).toEqual({});
  // It is shut out, so that part is over; the list still can't be read, which notice.sh keeps with no new message.
  expect(s.alarms).toEqual({ raised: [UNREAD, REMOVED, UNREAD], cleared: 1 });
  // After a restart too, though the site's parcel is for nobody by now.
  s.alarms.raised.length = 0;
  const again = s.make(), site = s.answers(again); site.refresh(); s.t.now += ALARM_AFTER_MS; site.refresh(); await idle(again);
  expect(s.alarms.raised).toEqual([UNREAD]);
});

test("neither the list nor the note of who the parcel is for can be read: it goes for no device, and is told at once if that fails", async () => {
  for (const down of [0, 503]) {
    const s = await setup();
    await s.add(A); await s.add(B);
    s.take(days()); await idle(s.calendar);
    writeFileSync(s.store.calendarForPath, "{");
    s.store.saveDevices(s.store.devices().map((d: any) => { const { last_used, ...rest } = d; return rest; }));
    s.w.down = down;
    const again = s.make(), site = s.answers(again); site.refresh(); await idle(again);
    expect(s.alarms.raised).toEqual(down ? [UNSURE] : []);
    expect(site.remove(B)).toBe(true); await idle(again);
    expect([Object.keys(s.w.held!.keys), s.alarms.raised]).toEqual(down ? [[A, B], [UNSURE]] : [[], []]);
  }
});

test("a note that can't be read: in the run that sent the calendar, a failed upload is told by day; after a restart at once, since a device may have gone while Cain was down", async () => {
  for (const why of ["503", "key"]) for (const restart of [false, true]) {
    const s = await setup();
    await s.add(A); await s.add(B);
    s.take(days()); await idle(s.calendar);
    if (restart) s.store.saveDevices(s.store.devices().filter((d) => d.id !== B));   // gone, and Cain stopped before the site heard
    writeFileSync(s.store.calendarForPath, "{");
    if (why === "503") s.w.down = 503; else s.store.talk.key = async () => null;
    const c = restart ? s.make() : s.calendar, site = s.answers(c); site.refresh(); await idle(c);
    expect(s.alarms.raised).toEqual(restart ? [UNSURE] : []);
    s.take(days("2027-01-05T14:00:01Z"), c); await idle(c);
    s.t.now += ALARM_AFTER_MS; await s.fire(c);
    expect(s.alarms.raised).toEqual(restart ? [UNSURE] : [LATE]);
    if (!restart) { site.remove(B); await idle(c); expect(s.alarms.raised).toEqual([LATE, REMOVED]); }
  }
  // It goes up: nothing to tell.
  const s = await setup();
  await s.add(A); s.take(days()); await idle(s.calendar);
  writeFileSync(s.store.calendarForPath, "{");
  const again = s.make(); s.answers(again).refresh(); await idle(again);
  expect([s.w.held!.keys, s.alarms.raised]).toEqual([{}, []]);
});

test("one device with no readable last use makes the list unreadable: nothing is sealed without it, and it is told; one that lapsed meanwhile is shut out", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  const [a, b] = s.store.devices(), { last_used, ...odd } = b;
  s.store.saveDevices([a, odd as any]); s.site.refresh(); s.take(days("2027-01-05T14:00:01Z")); await idle(s.calendar);
  expect(Object.keys(s.w.held!.keys)).toEqual([A, B]);
  s.t.now += ALARM_AFTER_MS; s.site.refresh(); await idle(s.calendar);
  expect([s.w.puts.length, s.alarms.raised]).toEqual([1, [UNREAD]]);
  s.store.saveDevices([{ ...a, last_used: s.t.now - 121 * 86_400_000 }, odd as any]); s.site.refresh(); await idle(s.calendar);
  expect(s.w.held!.keys).toEqual({});
});

test("after a restart, days older than the site's are refused and clear nothing, though the site is still failing", async () => {
  const s = await setup();
  await s.add(A);
  s.take(days()); await idle(s.calendar);
  s.w.down = 503; s.take(days("2027-01-05T14:00:05Z")); await idle(s.calendar);
  s.t.now += ALARM_AFTER_MS; await s.fire(s.calendar);
  expect(s.alarms.raised).toEqual([LATE]);
  s.alarms.cleared = 0;
  const again = s.make(), site = s.answers(again); site.refresh();
  expect(s.take(days("2027-01-05T13:59:59Z"), again).status).toBe(409); await idle(again);
  expect(s.take(days("2027-01-05T14:00:03Z"), again).status).toBe(200); await idle(again);   // newer than the site's, but not up
  expect(s.alarms.cleared).toBe(0);
});

test("an alarm from before a restart is cleared once the site is heard to hold later days than these, and not before that is known", async () => {
  const s = await setup();
  await s.add(A);
  s.take(days()); await idle(s.calendar);
  s.w.mute = true; s.t.now += 5000; s.take(days("2027-01-05T14:00:05Z")); await idle(s.calendar);   // landed, unanswered
  s.w.mute = false; s.alarms.cleared = 0;
  const again = s.make(); const site = s.answers(again); site.refresh(); await idle(again);
  expect(s.alarms.cleared).toBe(0);
  expect(s.take(days("2027-01-05T14:00:03Z"), again).status).toBe(200); await idle(again);
  expect([s.w.held!.at, s.alarms.cleared]).toEqual(["2027-01-05T14:00:05Z", 1]);
  site.refresh(); await idle(again);
  expect(s.alarms.cleared).toBe(1);
});

// From the second review of 0.35.22: Cain's step goes in hours or days before the site knows the calendar.
test("a site that never took a calendar raises nothing, whatever its answers and whoever is removed; then it takes the first one", async () => {
  const s = await setup();
  await s.add(A); await s.add(B); await s.add("c".repeat(16));
  // Cain 0.35.21 noted who a parcel was for before the old Worker's 404.
  s.store.saveCalendarFor({ for: [A, B, "c".repeat(16)], n: 0, at: "" });
  const c = s.make(), site = s.answers(c); site.refresh(); await idle(c);
  // Removed before the first post, while the site can't be reached.
  s.w.down = 522; s.w.bare = true; site.remove("c".repeat(16)); await idle(c);
  s.t.now += 2 * ALARM_AFTER_MS; await s.fire(c);
  expect(s.alarms.raised).toEqual([]);
  s.w.down = 404; s.w.bare = false; s.take(days(), c); await s.fire(c);
  // The network drops out for longer than an alarm waits, and comes back to the same 404.
  s.w.down = 522; s.w.bare = true; await s.fire(c); s.t.now += 2 * ALARM_AFTER_MS; await s.fire(c);
  s.w.down = 404; s.w.bare = false; await s.fire(c);
  expect(s.alarms.raised).toEqual([]);
  // (An error of its own once the whole of a parcel had gone is not among these answers: one may be there then.)
  expect([s.alarms.raised, s.w.held]).toEqual([[], null]);
  // One removed, then no key for sealed text, then a list that can't be read, then refusals.
  site.remove(B); await idle(c);
  const key = s.store.talk.key; s.store.talk.key = async () => null; await s.fire(c);
  s.t.now += 2 * ALARM_AFTER_MS; await s.fire(c); s.store.talk.key = key;
  const good = readFileSync(s.store.devicesPath, "utf8");
  s.w.down = 404; await s.fire(c);
  writeFileSync(s.store.devicesPath, ""); site.refresh(); s.t.now += 2 * ALARM_AFTER_MS; site.refresh(); await idle(c);
  writeFileSync(s.store.devicesPath, good); site.refresh(); await idle(c);
  expect([s.alarms, s.store.calendarFor()]).toEqual([{ raised: [], cleared: 0 }, { for: [], n: 0, at: "" }]);
  // Restarted meanwhile, and the site updated: the next post is its first calendar.
  const last = s.make(); s.answers(last).refresh(); await idle(last);
  s.w.down = 0; s.take(days("2027-01-05T15:10:00Z"), last); await idle(last);
  expect([Object.keys(s.w.held!.keys), s.alarms.raised]).toEqual([[A], []]);
});

test("the first calendar refused outright: no removal alarm, since none is there; told by day after 10 minutes", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.w.down = 403; s.take(days()); await idle(s.calendar);
  s.site.remove(B); await idle(s.calendar);
  expect([s.alarms.raised, s.store.calendarFor()]).toEqual([[], { for: [], n: 0, at: "" }]);
  s.t.now += ALARM_AFTER_MS; await s.fire(s.calendar);
  expect(s.alarms.raised).toEqual([LATE]);
  // Later too: one added whose parcel was refused can open nothing.
  const d = await setup();
  await d.add(A); d.take(days()); await idle(d.calendar);
  d.w.down = 403; await d.add(B); await idle(d.calendar); d.site.remove(B); await idle(d.calendar);
  expect([d.alarms.raised, d.store.calendarFor()!.for]).toEqual([[], [A]]);
});

test("the first calendar landed unanswered, then a restart: a device removed is still told at once", async () => {
  const s = await setup();
  await s.add(A); await s.add(B); s.w.mute = true; s.take(days()); await idle(s.calendar);
  expect(s.store.calendarFor()).toEqual({ for: [A, B], n: 0, at: "", maybe: true });
  s.w.mute = false; s.w.down = 503;
  const again = s.make(), site = s.answers(again); site.refresh(); await idle(again);
  expect(s.alarms.raised).toEqual([]);
  site.remove(B); await idle(again);
  expect(s.alarms.raised).toEqual([REMOVED]);
});

// The first review of 0.35.23: what may have got there counts, whatever the site was heard to say before.
test("a send that never left says nothing of a calendar, however long and whoever is removed, over a restart too", async () => {
  for (const code of ["ECONNREFUSED", "ENOTFOUND"]) {
    const s = await setup();
    await s.add(A); await s.add(B);
    s.w.refuse = code; s.take(days()); await idle(s.calendar);
    s.t.now += 2 * ALARM_AFTER_MS; await s.fire(s.calendar);
    s.site.remove(B); await idle(s.calendar);
    s.t.now += 2 * ALARM_AFTER_MS; await s.fire(s.calendar);
    const again = s.make(), site = s.answers(again); site.refresh(); await idle(again);
    s.take(days("2027-01-05T14:39:00Z"), again); await idle(again);
    s.t.now += 2 * ALARM_AFTER_MS; await s.fire(again);
    expect([code, s.alarms.raised, s.store.calendarFor()!.maybe, s.w.puts.length]).toEqual([code, [], undefined, 0]);
  }
});

test("a first send that may have got there (no answer after it went, or an error once it was whole) is noted as maybe there at once: a device removed in a later outage is told at once, over a restart too", async () => {
  for (const how of ["mute", "503", "bare 502", "500"]) for (const restart of [false, true]) {
    const s = await setup();
    await s.add(A); await s.add(B);
    if (how === "mute") s.w.mute = true; else { s.w.down = Number(how.replace("bare ", "")); s.w.bare = how.startsWith("bare"); }
    s.take(days()); await idle(s.calendar);
    expect([how, s.store.calendarFor(), s.alarms.raised]).toEqual([how, { for: [A, B], n: 0, at: "", maybe: true }, []]);
    s.w.mute = false; s.w.bare = false; s.w.down = 503;
    const c = restart ? s.make() : s.calendar, site = restart ? s.answers(c) : s.site;
    site.refresh(); await idle(c);
    expect(s.alarms.raised).toEqual([]);
    site.remove(B); await idle(c);
    expect([how, restart, s.alarms.raised]).toEqual([how, restart, [REMOVED]]);
  }
});

test("a site not heard to take a calendar that can't be reached is not told as late, though one may be there; an error of its own every time is, once, by day", async () => {
  // Nothing heard after the send, or what is in front of the site answering for it: the network, said to nobody.
  for (const how of ["mute", "bare 502", "bare 522"]) {
    const s = await setup();
    await s.add(A);
    if (how === "mute") s.w.mute = true; else { s.w.down = Number(how.slice(5)); s.w.bare = true; }
    s.take(days()); await idle(s.calendar);
    s.t.now += 2 * ALARM_AFTER_MS; await s.fire(s.calendar);
    expect([how, s.alarms.raised]).toEqual([how, []]);
  }
  // A site that is there and answers every calendar with an error of its own, before it ever took one.
  for (const how of ["500", "bare 500", "503"]) {
    const s = await setup();
    await s.add(A);
    s.w.down = Number(how.replace("bare ", "")); s.w.bare = how.startsWith("bare");
    s.take(days()); await idle(s.calendar);
    expect(s.alarms.raised).toEqual([]);
    s.t.now += ALARM_AFTER_MS; await s.fire(s.calendar);
    s.t.now += 2 * ALARM_AFTER_MS; await s.fire(s.calendar);
    expect([how, s.alarms.raised]).toEqual([how, [LATE]]);
  }
});

test("only the calendar's own answers make it a site that takes one: a 400, a 409 or a 200 from something in front of it does not", async () => {
  for (const down of [400, 409]) {
    const s = await setup();
    await s.add(A); await s.add(B);
    // As 0.35.21 left it, at a site that has no calendar: of nothing until the site is heard.
    s.store.saveCalendarFor({ for: [A, B], n: 0, at: "" });
    const c = s.make(), site = s.answers(c); site.refresh(); await idle(c);
    s.w.down = down; s.w.bare = true; s.take(days(), c); await idle(c);
    s.w.refuse = "ECONNREFUSED"; site.remove(B); await s.fire(c);
    s.t.now += 2 * ALARM_AFTER_MS; await s.fire(c);
    expect([down, s.alarms.raised.filter((x) => x !== LATE)]).toEqual([down, []]);
  }
  // A 200 that isn't the calendar's: nothing was taken, and it is tried again.
  const s = await setup();
  await s.add(A);
  const real = s.calendar["d"].fetch;
  s.calendar["d"].fetch = (async () => new Response("<html>ok</html>", { status: 200 })) as any;
  s.take(days()); await idle(s.calendar);
  expect([s.w.held, s.store.calendarFor()!.n, s.logs.some((l) => l.includes("not sent (status 200"))]).toEqual([null, 0, true]);
  s.calendar["d"].fetch = real; await s.fire(s.calendar);
  expect(Object.keys(s.w.held!.keys)).toEqual([A]);
});

test("one that may be there, at a site that then says it takes no calendar: nothing is late while that was its last answer; a removal is told all the same", async () => {
  // Heard to take one, then put back to an older version: the note stays, since the newer site holds it still.
  const s = await setup();
  await s.add(A); await s.add(B); await heard(s); s.w.mute = true; s.take(days()); await idle(s.calendar);
  s.w.mute = false; s.w.down = 404; await s.fire(s.calendar);
  // The network drops out and comes back, for longer than an alarm waits.
  s.w.down = 522; s.w.bare = true; await s.fire(s.calendar); s.t.now += 2 * ALARM_AFTER_MS; await s.fire(s.calendar);
  expect([s.alarms.raised, s.store.calendarFor()!.maybe]).toEqual([[], true]);
  s.site.remove(B); await s.fire(s.calendar);
  expect(s.alarms.raised).toEqual([REMOVED]);
  // Never heard to take one (the site as it is today): the same, since the send that was lost may have landed.
  const q = await setup();
  await q.add(A); await q.add(B); q.w.mute = true; q.take(days()); await idle(q.calendar);
  q.w.held = null; q.w.mute = false; q.w.down = 404; await q.fire(q.calendar);
  q.t.now += 2 * ALARM_AFTER_MS; await q.fire(q.calendar);
  expect([q.alarms.raised, q.store.calendarFor()]).toEqual([[], { for: [A, B], n: 0, at: "", maybe: true }]);
  q.w.down = 522; q.w.bare = true; q.site.remove(B); await q.fire(q.calendar);
  expect(q.alarms.raised).toEqual([REMOVED]);
});

test("the first calendar ever landed with its answer lost, then the site says it takes none: who it may be for is not forgotten, and a device removed then is shut out or told when the route is back, over a restart too", async () => {
  for (const back of ["stored", "lost", "503"]) for (const restart of [false, true]) {
    const s = await setup();
    const one = await s.add(A), two = await s.add(B);
    s.w.mute = true; s.take(days()); await idle(s.calendar);
    s.w.mute = false; s.w.down = 404; await s.fire(s.calendar);
    expect(s.store.calendarFor()).toEqual({ for: [A, B], n: 0, at: "", maybe: true });
    const c = restart ? s.make() : s.calendar, site = restart ? s.answers(c) : s.site;
    site.refresh(); await idle(c);
    // Removed while the site says it takes none: nothing opens there now, so nothing is told yet, and the parcel for
    // fewer devices keeps being tried.
    const puts = s.w.puts.length;
    site.remove(B); await idle(c); await s.fire(c);
    expect([back, restart, s.alarms.raised, s.store.calendarFor()!.maybe, s.w.puts.length > puts]).toEqual([back, restart, [], true, true]);
    // The route is back, and the parcel sent before it went is still there.
    expect(await s.open(two)).toEqual(days());
    s.w.down = back === "503" ? 503 : 0; s.w.mute = back === "lost";
    await s.fire(c);
    if (back === "stored") expect([restart, s.alarms.raised, await s.open(two), Object.keys(s.w.held!.keys), s.store.calendarFor()!.for]).toEqual([restart, [], "not-for-this-device", restart ? [] : [A], restart ? [] : [A]]);
    else expect([back, restart, s.alarms.raised]).toEqual([back, restart, [REMOVED]]);
    void one;
  }
});

test("after a restart with the device list still unreadable, a parcel that goes up is no all-clear", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.take(days()); await idle(s.calendar);
  s.store.saveDevices(s.store.devices().map((d: any) => { const { last_used, ...rest } = d; return rest; }));
  s.site.refresh(); s.t.now += ALARM_AFTER_MS; s.site.refresh(); await idle(s.calendar);
  expect(s.alarms).toEqual({ raised: [UNREAD], cleared: 1 });
  const again = s.make(), site = s.answers(again); site.remove(B); await idle(again);
  expect([s.w.held!.keys, s.alarms.cleared]).toEqual([{}, 1]);
  s.store.saveDevices(s.store.devices().map((d) => ({ ...d, last_used: s.t.now })));
  site.refresh(); s.take(days("2027-01-05T14:10:00Z"), again); await idle(again);
  expect([Object.keys(s.w.held!.keys), s.alarms.cleared]).toEqual([[A], 2]);
});

test("the device file is read once for each word to the calendar; what it names is capped and filtered as what it seals for, readable or not", async () => {
  const s = await setup();
  await s.add(A);
  const box = s.store.devices()[0].box, dev = (i: number, more = {}) => ({ id: i.toString(16).padStart(16, "0"), label: "x", device_key: "k", passkey: { id: "c", key: "k" }, count: 0, added: NOW, last_used: NOW, box, ...more });
  const list = [dev(1, { last_used: NOW - 121 * 86_400_000 }), dev(2, { box: undefined }), ...Array.from({ length: DEVICES_MAX + 2 }, (_, i) => dev(i + 3))];
  const told: [string[] | null, string[]][] = [];
  const site = s.answers({ devices: (b: any, ids: string[]) => void told.push([b && Object.keys(b), ids]) } as any);
  const path = s.store.devicesPath; let reads = 0;
  Object.defineProperty(s.store, "devicesPath", { get: () => { reads++; return path; } });
  for (const odd of [false, true]) {
    writeFileSync(path, JSON.stringify(odd ? [...list, dev(99, { last_used: undefined })] : list));
    reads = 0; (site as any).tellCalendar();
    expect(reads).toBe(1);
  }
  const want = list.slice(2, 2 + DEVICES_MAX - 1).map((d) => d.id);   // dev 2 holds a place, as in boxes()
  expect(told).toEqual([[want, want], [null, want]]);
});

test("the kept time and number move only when the site took a parcel, or said what it holds: not on a failure, not on no answer, and not over a restart", async () => {
  const s = await setup();
  await s.add(A);
  s.take(days()); await idle(s.calendar);
  const kept = () => { const { n, at } = s.store.calendarFor()!; return { n, at }; }, first = kept();
  expect(first).toEqual({ n: s.w.held!.n, at: days().made });
  for (const [down, made] of [[503, "05"], [403, "06"], [404, "07"], [0, "08"]] as const) {
    s.w.down = down; s.w.mute = !down; s.t.now += 1000;
    s.take(days(`2027-01-05T14:00:${made}Z`)); await idle(s.calendar);
    expect(kept()).toEqual(first);
  }
  expect(s.w.held!.at).toBe("2027-01-05T14:00:08Z");       // it landed, and its answer was lost
  s.w.mute = false; s.w.down = 503; s.alarms.cleared = 0;
  const again = s.make(); s.answers(again).refresh();
  expect(s.take(days(), again).status).toBe(200); await idle(again);   // made when the kept one was
  expect([kept(), s.alarms.cleared]).toEqual([first, 0]);
  s.w.down = 0; await s.fire(again);                       // its 409 names the later one: nothing older goes over it
  expect([s.w.held!.at, s.alarms.cleared, s.take(days(), again).status]).toEqual(["2027-01-05T14:00:08Z", 1, 409]);
  s.t.now += 1000; s.take(days("2027-01-05T14:00:09Z"), again); await idle(again);
  expect(kept()).toEqual({ n: s.w.held!.n, at: "2027-01-05T14:00:09Z" });
});

test("the line to Cain says when he is told: at once for a removed device, else by day", async () => {
  const { cainLine } = await import("../rootfs/opt/cain/link/calendar");
  for (const c of [REMOVED, UNSURE]) expect(cainLine(c)).toContain(`${c}. Your App tells him that itself, at once, at night too.`);
  for (const c of [LATE, UNREAD]) expect(cainLine(c)).toContain(`${c}. Your App tells him that itself, by day: from 9 PM it waits for 9 AM.`);
  expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8")).toContain("link.relayLine(cainLine(cause))");
});

test("days that are refused for their signature or their size reach no log and no disk, in the link's own handler", async () => {
  // main.ts's handler itself, as written there, over the real checks and the real record of operations on disk.
  const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
  const from = main.indexOf("  async fetch(req, server) {"), to = main.indexOf("\n  },\n});", from);
  expect(from).toBeGreaterThan(0);
  const js = new Bun.Transpiler({ loader: "ts" }).transformSync(`export const handler = { ${main.slice(from, to)}\n  } };`).replace("export const handler =", "return").replace(/export\s*\{[^}]*\};?/, "");
  const s = await setup(), r = rig(), lines: string[] = [];
  await s.add(A);
  const dir = mkdtempSync(join(tmpdir(), "cain-calendar-log-")), put = (p: string, b: string) => writeFileSync(p, b);
  const requests = new RequestLog(join(dir, "requests.json"), NOW, put);
  const say = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  const deps: Record<string, unknown> = { boundedText, bodyMax, MAX_BODY: 16_384, json, key: (c: string) => (c === "k-cain" ? c : "k-sign"), SIG_CONTEXT: "sign", SIG_HEADER, checkRequest,
    signedNow() {}, signResponse: () => "sig", CALENDAR_PATH: "/calendar", siteCalendar: s.calendar, ops: new SignedOps(requests), requests, saveSpecialist() {}, health: () => json({}),
    route: linkRoutes({ link: r.link, toHarness: async () => true } as any), loopback: () => true, sameKey: (a: string, b: string) => a === b, cainKey: () => "k-cain", oldKeySeen() {}, linkDecides, MODE: "own",
    console: { log: say, warn: say, error: say } };
  const handler = new Function(...Object.keys(deps), js)(...Object.values(deps)) as { fetch: (q: Request, sv: unknown) => Promise<Response> };
  const body = JSON.stringify(days()), big = JSON.stringify({ ...days(), pad: "Zebra haircut ".repeat(CALENDAR_BODY / 10) });
  const post = async (raw: string, headers: Record<string, string>) => (await handler.fetch(new Request("http://link/calendar", { method: "POST", body: raw, headers }), { requestIP: () => ({ address: "127.0.0.1" }) })).status;
  const good = (raw: string, k = "k-sign") => ({ [SIG_HEADER]: signRequest(k, "POST", "/calendar", raw) });
  expect([await post(body, good(body, "another")), await post(body, {}), await post(body, { [SIG_HEADER]: "x" }), await post(big, good(big)), await post(body, { "x-harness-key": "k-cain" }), await post(body, good(body))])
    .toEqual([403, 403, 403, 413, 403, 200]);
  await idle(s.calendar);
  expect(s.w.puts).toHaveLength(1);               // the good one only
  expect(PRIVATE.test(s.files() + s.files(dir) + [...lines, ...s.logs].join("\n") + JSON.stringify(r.relayed))).toBe(false);
});

test("a body over the usual size is read on the calendar's route alone, its length told or not", async () => {
  // The link's own server line (the last test holds main.ts to it), on a real socket.
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", maxRequestBodySize: CALENDAR_BODY,
    fetch: async (req) => new Response(null, { status: (await boundedText(req, bodyMax(new URL(req.url).pathname, 16_384))) === null ? 413 : 200 }) });
  const chunked = () => new ReadableStream({ start(c) { for (let i = 0; i < 20; i++) c.enqueue(new Uint8Array(1024)); c.close(); } });
  const post = async (path: string, body: BodyInit) => (await fetch(`http://127.0.0.1:${server.port}${path}`, { method: "POST", body })).status;
  try {
    for (const path of ["/card", "/health", "/calendar/", "/"]) expect([path, await post(path, "x".repeat(16_385)), await post(path, chunked())]).toEqual([path, 413, 413]);
    expect([await post("/calendar", "x".repeat(100_000)), await post("/calendar", chunked()), await post("/card", "x")]).toEqual([200, 200, 200]);
  } finally { server.stop(true); }
});

test("the alarm says what is wrong and what he sees meanwhile, and asks nothing of him", () => {
  const notice = join(import.meta.dir, "../rootfs/opt/cain/notice.sh");
  expect(REMOVED).toContain("is off your list");
  expect(UNSURE).not.toContain("is off your list");   // nobody is known to be
  for (const cause of [LATE, REMOVED, UNREAD, UNSURE])
    expect(Bun.spawnSync(["bash", notice, "text", "site-calendar", cause]).stdout.toString())
      .toBe(`Your site's calendar isn't updating\nIt still shows the days as of its last update (${cause}). The App keeps trying, and you hear once it works again.\n`);
});

test("only a signed post reaches it, before the record on disk, and only it may be larger than the rest", () => {
  const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
  const at = (x: string) => { expect(main.split(x)).toHaveLength(2); return main.indexOf(x); };
  const order = ["await boundedText(req, bodyMax(url.pathname, MAX_BODY))", "    if (id) {", "siteCalendar.take(raw)", "await ops.run(id,"].map(at);
  expect(order).toEqual([...order].sort((x, y) => x - y));
  for (const r of [SPECIALIST_ROUTES, CAIN_ROUTES, ROOT_ROUTES]) expect(r.has("/calendar")).toBe(false);
  expect([bodyMax("/calendar", 16_384), bodyMax("/card", 16_384), bodyMax("/calendar/", 16_384)]).toEqual([CALENDAR_BODY, 16_384, 16_384]);
});

// The follow-ups of the third review of the link's half.
test("a note of who a parcel went to, with no number (as 0.35.21 left): kept, and counted as maybe there once the site is heard to take a calendar", async () => {
  const s = await setup();
  await s.add(A); await s.add(B);
  s.store.saveCalendarFor({ for: [A, B], n: 0, at: "" });
  s.w.refuse = "ECONNREFUSED";
  const c = s.make(), site = s.answers(c); site.refresh(); await idle(c);
  site.remove(B); await idle(c);
  // Not heard yet: nothing is said, and who it names stays, a post that never left included.
  s.take(days(), c); await idle(c);
  expect([s.alarms.raised, s.store.calendarFor()]).toEqual([[], { for: [A, B], n: 0, at: "" }]);
  // Heard: the device that is gone may still open it.
  s.w.refuse = ""; s.w.down = 409; await s.fire(c);
  expect(s.alarms.raised).toEqual([REMOVED]);
  // It answers that it takes no calendar: nothing is there, and a removal says nothing.
  const q = await setup();
  await q.add(A); await q.add(B);
  q.store.saveCalendarFor({ for: [A, B], n: 0, at: "" });
  q.w.down = 404;
  const d = q.make(), qs = q.answers(d); qs.refresh(); await idle(d);
  qs.remove(B); await idle(d);
  expect([q.alarms.raised, q.store.calendarFor()]).toEqual([[], { for: [], n: 0, at: "" }]);
  q.w.down = 503; qs.remove(A); await q.fire(d);
  expect(q.alarms.raised).toEqual([]);
});

test("a calendar that landed unanswered at a site heard to take one: a 404 after it doesn't forget who it may be for", async () => {
  const s = await setup();
  await s.add(A); await s.add(B); await heard(s); s.w.mute = true; s.take(days()); await idle(s.calendar);
  s.w.mute = false; s.w.down = 404; await s.fire(s.calendar);
  expect(s.store.calendarFor()).toEqual({ for: [A, B], n: 0, at: "", maybe: true });
  s.t.now += 2 * ALARM_AFTER_MS; await s.fire(s.calendar);
  expect(s.alarms.raised).toEqual([]);            // it says it takes none: nothing is late
  s.w.down = 503; s.site.remove(B); await s.fire(s.calendar);
  expect(s.alarms.raised).toEqual([REMOVED]);
});

test("a site heard to take a calendar that may hold the first one and can't be reached is told by day after 10 minutes", async () => {
  for (const how of ["mute", "bare 502", "503"]) {
    const s = await setup();
    await s.add(A); await heard(s);
    if (how === "mute") s.w.mute = true; else { s.w.down = Number(how.replace("bare ", "")); s.w.bare = how.startsWith("bare"); }
    s.take(days()); await idle(s.calendar);
    s.t.now += ALARM_AFTER_MS; await s.fire(s.calendar);
    expect([how, s.alarms.raised]).toEqual([how, [LATE]]);
  }
});

test("a device file that can't be read at all is told too when the site holds a calendar for no device, and nothing ends that but the list", async () => {
  const s = await setup();
  await s.add(A); s.take(days()); await idle(s.calendar);
  s.site.remove(A); await idle(s.calendar);
  expect(s.w.held!.keys).toEqual({});
  const cleared = s.alarms.cleared;
  writeFileSync(s.store.devicesPath, "");
  s.site.refresh(); s.t.now += ALARM_AFTER_MS; s.site.refresh(); await idle(s.calendar);
  expect(s.alarms.raised).toEqual([UNREAD]);
  const again = s.make(); s.answers(again).refresh(); await idle(again);
  s.take(days("2027-01-05T14:20:00Z"), again); await idle(again);
  expect(s.alarms.cleared).toBe(cleared);
});

// The second review of 0.35.23: the site's 404 quiets "late" and nothing else.
test("the site answered 404, then its route went live and the first calendar landed with its answer lost: a device removed in that outage is told at once, over a restart too", async () => {
  for (const how of ["mute", "bare 502"]) for (const restart of [false, true]) {
    const s = await setup();
    await s.add(A); await s.add(B);
    s.w.down = 404; s.take(days()); await idle(s.calendar);
    s.t.now += 60_000; s.w.down = 0;
    if (how === "mute") s.w.mute = true; else { s.w.down = 502; s.w.bare = true; }
    s.take(days("2027-01-05T14:01:00Z")); await idle(s.calendar);
    expect([how, s.store.calendarFor(), s.alarms.raised]).toEqual([how, { for: [A, B], n: 0, at: "", maybe: true }, []]);
    s.w.mute = false; s.w.bare = true; s.w.down = 502;
    const c = restart ? s.make() : s.calendar, site = restart ? s.answers(c) : s.site;
    site.refresh(); await idle(c);
    site.remove(B); await idle(c);
    expect([how, restart, s.alarms.raised]).toEqual([how, restart, [REMOVED]]);
  }
});

test("a removal told of a calendar that may be there stands when the site says it takes none, however long, over a restart too, and whether or not the site was heard to take one", async () => {
  for (const restart of [false, true]) for (const known of [false, true]) {
    const s = await setup();
    await s.add(A); await s.add(B);
    if (known) await heard(s);
    s.w.mute = true; s.take(days()); await idle(s.calendar);
    s.site.remove(B); await idle(s.calendar);
    expect([s.alarms.raised, s.alarms.cleared]).toEqual([[REMOVED], 0]);
    // It says 404 every time from here, for two days.
    s.w.mute = false; s.w.down = 404; await s.fire(s.calendar);
    const c = restart ? s.make() : s.calendar;
    if (restart) { s.answers(c).refresh(); await idle(c); }
    for (let i = 0; i < 4; i++) { s.t.now += 12 * 3_600_000; await s.fire(c); }
    expect([restart, known, s.alarms.raised, s.alarms.cleared, s.store.calendarFor()]).toEqual([restart, known, [REMOVED], 0, { for: [A, B], n: 0, at: "", maybe: true }]);
    // The first parcel it takes ends it: the removed device is shut out.
    s.w.down = 0; await s.fire(c);
    expect([restart, known, s.alarms.raised, s.alarms.cleared > 0, Object.keys(s.w.held!.keys).includes(B)]).toEqual([restart, known, [REMOVED], true, false]);
  }
  // Not one of a site that took a calendar: its 404 leaves the removal standing.
  const q = await setup();
  await q.add(A); await q.add(B); q.take(days()); await idle(q.calendar);
  const before = q.alarms.cleared;
  q.w.down = 404; q.site.remove(B); await idle(q.calendar);
  expect(q.alarms.raised).toEqual([REMOVED]);
  await q.fire(q.calendar); await q.fire(q.calendar);
  expect(q.alarms.cleared).toBe(before);
});

test("what comes in front of the site and never reached it (522, 523, 530) is a send that never left", async () => {
  for (const down of [522, 523, 530]) {
    const s = await setup();
    await s.add(A); await s.add(B);
    s.w.down = down; s.w.bare = true; s.take(days()); await idle(s.calendar);
    s.site.remove(B); await idle(s.calendar);
    s.t.now += 2 * ALARM_AFTER_MS; await s.fire(s.calendar);
    expect([down, s.alarms.raised, s.store.calendarFor()!.maybe]).toEqual([down, [], undefined]);
  }
});

// Every pair of the site's last answer and what comes next, with what he is told 20 minutes on. "lost": the site has it
// and its answer never came. "never": the send never left. "removal", "restart": a device removed while sends are lost,
// in this run or after a restart.
test("the last answer and what comes next: what he is told, pair by pair", async () => {
  const T: Record<string, Record<string, string[]>> = {
    none: { "404": [], stored: [], lost: [], never: [], removal: [], restart: [] },
    "404": { "404": [], stored: [], lost: [], never: [], removal: [], restart: [] },
    stored: { "404": [LATE], stored: [], lost: [LATE], never: [LATE], removal: [REMOVED], restart: [REMOVED] },
    "5xx": { "404": [], stored: [], lost: [LATE], never: [LATE], removal: [REMOVED], restart: [REMOVED] },
    lost: { "404": [], stored: [], lost: [], never: [], removal: [REMOVED], restart: [REMOVED] },
  };
  const maybe: string[] = [], MAYBE = ["404 lost", "404 removal", "none lost", "5xx 404", "5xx lost", "5xx never", "5xx removal", "5xx restart", "lost 404", "lost lost", "lost never", "lost removal", "lost restart"];
  for (const last of Object.keys(T)) for (const next of Object.keys(T[last])) {
    const s = await setup();
    await s.add(A); await s.add(B);
    let c = s.calendar, site = s.site;
    const be = (how: string) => { s.w.mute = how === "lost"; s.w.refuse = how === "never" ? "ECONNREFUSED" : ""; s.w.down = how === "404" ? 404 : how === "5xx" ? 503 : 0; };
    const post = async () => { s.take(days(new Date(s.t.now).toISOString().replace(/\.\d+Z$/, "Z")), c); await idle(c); };
    if (last !== "none") { be(last); await post(); }
    s.t.now += 60_000;
    if (next === "removal" || next === "restart") {
      be("lost");
      if (next === "restart") { c = s.make(); site = s.answers(c); site.refresh(); await idle(c); }
      site.remove(B); await idle(c);
    } else { be(next); await post(); }
    s.t.now += 2 * ALARM_AFTER_MS; await s.fire(c);
    expect([last, next, s.alarms.raised]).toEqual([last, next, T[last][next]]);
    if (s.store.calendarFor()!.maybe) maybe.push(`${last} ${next}`);
  }
  // Where one may be there with no number known. "5xx 404" and "lost 404" are here since a 404 no longer forgets it.
  expect(maybe).toEqual(MAYBE);
}, 60_000);

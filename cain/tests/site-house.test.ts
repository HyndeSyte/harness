// His home's readings, from a post to his devices (link/house.ts and its seams in link/site.ts, link/main.ts and
// notice.sh). Every way the way in says no is house-in.test.ts's. The site's end is the Worker's own code, and a parcel is
// opened by the page's own; made-up values only.
import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAYS_SENT, HOUSE, type HouseParcel, houseProblem, openHouse as unseal, QUARTER_MS, QUARTERS_SENT } from "../rootfs/opt/cain/surface/shared/house";
import { makeBoxPair, rawOf } from "../rootfs/opt/cain/surface/shared/talk";
import { FIRST_MS, HOUSE_BLANK, HOUSE_BROKEN, HOUSE_LATE, HOUSE_REMOVED, HOUSE_UNSURE, houseTick, NONE, readHouse, REFUSED, SHUT, SiteHouse, startHouse } from "../rootfs/opt/cain/link/house";
import { CORE, FIVE_MS, HOUSE_HEADER, HouseIn, type Post, postOf } from "../rootfs/opt/cain/link/house-in";
import { LATE, SiteCalendar } from "../rootfs/opt/cain/link/calendar";
import { SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { keyIdOf } from "../rootfs/opt/cain/feed/side";
import { HOUSE as WORKER_HOUSE } from "../../surface/shared/house";
import { parcelFetch, readUpload } from "../../surface/worker/src/calendar";
import { rig } from "./link-rig";

const NOW = Date.parse("2027-01-05T14:00:00Z"), MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const A = "a".repeat(16), B = "b".repeat(16), KEY = "k".repeat(43);
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");
const LIST = { v: 1, tz: "America/New_York", deg: "F", read: [{ k: "den_t", name: "Zebra den", room: "Den", kind: "temp", low: 66, high: 74 }, { k: "attic_u", name: "Quagga unit", kind: "unit" }] };
// What Home Assistant says each comes from.
const FROM: Record<string, object> = { temp: { dom: "sensor", cls: "temperature", unit: "\u00b0F" }, humid: { dom: "sensor", cls: "humidity", unit: "%" }, power: { dom: "sensor", cls: "power", unit: "W" }, energy: { dom: "sensor", cls: "energy", unit: "kWh" }, unit: { dom: "climate", cls: null, unit: null } };
type Say = [k: string, kind: string, val: number | null, state?: string, at?: number];
type Past = Record<string, { m5?: (number | null)[]; day?: number[][] }>;
const pastFrom = (now: number) => Math.floor(now / QUARTER_MS) * QUARTER_MS - 2 * DAY + QUARTER_MS;
// A post as Home Assistant writes it, as of `now`; `past` null for one that brings no history.
const wire = (now: number, r: Say[], past: Past | null = {}) => JSON.stringify({ v: 2, at: iso(now), read: r.map(([k, kind, val, state, at]) => ({ k, kind, val, at: iso(at ?? now), ...FROM[kind], ...(state ? { state } : {}) })),
  ...(past ? { past: { from: iso(pastFrom(now)), of: Object.fromEntries(Object.entries(past).map(([k, b]) => [k, { m5: b.m5 ?? [], day: (b.day ?? []).map(([t, ...v]) => [t / 1000, ...v]) }])) } } : {}) });
const post = (...a: Parameters<typeof wire>): Post => { const p = postOf(wire(...a), a[0]); if (typeof p === "string") throw new Error(p); return p; };
const ONE = [...Array(300).fill(null), 60];
const DEN: Say = ["den_t", "temp", 70], BOTH: Say[] = [DEN, ["attic_u", "unit", 68, "heating"]];
async function setup(text: string | null = JSON.stringify(LIST)) {
  const r = rig(), dir = mkdtempSync(join(tmpdir(), "cain-house-")), store = new SiteStore(dir);
  const logs: string[] = [], told: string[] = [], alarms = { raised: [] as string[], cleared: 0 };
  const pair = generateKeyPairSync("ed25519"), pem = pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const list = [{ id: keyIdOf(pem), raw: new Uint8Array(pair.publicKey.export({ type: "spki", format: "der" }).subarray(-32)), retired: false }];
  const kept = new Map<string, unknown>();
  const state = { storage: { get: async (k: string) => kept.get(k), put: async (k: string, v: unknown) => void kept.set(k, v), delete: async (k: string) => kept.delete(k) }, blockConcurrencyWhile: <T,>(f: () => Promise<T>) => f() };
  const s = { now: NOW, text, no: NONE, keeps: true, broken: false, key: true, down: 0, back: 0, cal: 0, hush: false, held: null as HouseParcel | null, sizes: [] as number[], puts: 0 };
  let timers: (() => void)[] = [];
  const fetch = async (url: any, init: any) => {
    const path = new URL(String(url)).pathname;
    if (path === "/calendar") return s.cal ? Response.json({}, { status: s.cal }) : Response.json({ stored: JSON.parse(init.body).parcel.n });
    if (path !== "/readings") return Response.json([], { headers: { "x-surface-reads": "3,4,5,6,7" } });
    s.puts++;
    if (s.down) return Response.json({ error: "x" }, { status: s.down });
    const parcel = await readUpload(WORKER_HOUSE, JSON.parse(init.body), list, s.now, "signature");
    if ("error" in parcel) return Response.json(parcel, { status: parcel.status });
    const a = (await (await parcelFetch(WORKER_HOUSE, state, new Request("https://store/readings", { method: "POST", body: JSON.stringify(parcel) }))).json()) as { result: string; n: number; at: string };
    if (a.result !== "stored") return Response.json({ error: "not newer than the one held", n: a.n, at: a.at }, { status: 409 });
    s.held = parcel; s.sizes.push(parcel.ct.length);
    return Response.json({ stored: parcel.n });
  };
  const base = { now: () => s.now, fetch: fetch as any, tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), log: (l: string) => void logs.push(l) };
  const copy = join(dir, "house-list.json");
  const make = () => new SiteHouse({ ...base, host: "ingest.example.com", key: async () => store.talk.key(store.talkLive()),
    store: { calendarFor: () => store.houseFor(), saveCalendarFor: (k) => store.saveHouseFor(k) },
    signer: () => ({ key_id: keyIdOf(pem), sign: (b) => sign(null, b, createPrivateKey(pem)).toString("base64") }),
    read: () => { if (s.broken) throw new Error("zebra 70"); return s.text === null ? s.no : Buffer.from(s.text); }, copy: () => readHouse(copy), keep: (t) => { if (!s.keeps) throw new Error("zebra"); writeFileSync(copy, t); }, steady: () => s.now + s.back, tell: (l) => void told.push(l), hush: () => s.hush || calendar.down(),
    alarm: (c) => void alarms.raised.push(c), clearAlarm: () => void alarms.cleared++, later: (run) => { timers.push(run); return () => { timers = timers.filter((x) => x !== run); }; } });
  // His calendar, on the same site.
  const days = { raised: [] as string[], cleared: 0 }, calendar: SiteCalendar = new SiteCalendar({ ...base, host: "ingest.example.com", key: async () => store.talk.key(store.talkLive()), store,
    signer: () => ({ key_id: keyIdOf(pem), sign: (b) => sign(null, b, createPrivateKey(pem)).toString("base64") }), alarm: (c) => void days.raised.push(c), clearAlarm: () => void days.cleared++,
    later: (run) => { timers.push(run); return () => { timers = timers.filter((x) => x !== run); }; } });
  const page = make();
  const answers = (house: SiteHouse) => new SiteAnswers({ ...base, link: r.link as any, load: () => r.state(), store, house });
  const site = answers(page);
  store.markLive(s.now); store.markTalkLive(s.now);
  const add = async (id: string) => {
    const box = await makeBoxPair();
    store.saveDevices([...store.devices(), { id, label: `Safari ${id[0]}`, device_key: "k", passkey: { id: "c", key: "k" }, count: 0, added: s.now, last_used: s.now, box: await rawOf(box.publicKey) }]);
    site.refresh();
    return { id, box };
  };
  // What the house says now, taken by `l`: with a history, unless `past` is null.
  const say = (r: Say[] = [DEN], l = page, past: Past | null = Object.fromEntries(r.filter(([, kind]) => kind !== "unit").map(([k]) => [k, { m5: ONE }]))) => l.take(post(s.now, r, past));
  const idle = async (l = page) => { for (let i = 0; i < 3; i++) await l.send(); };
  const look = async (l = page, ms = 0) => { s.now += ms; l.look(); await idle(l); };
  const fire = async (l = page) => { const due = timers; timers = []; for (const run of due) run(); await calendar.send(); await idle(l); };
  const open = async (d: { id: string; box: CryptoKeyPair }) => { const o = await unseal(d.box.privateKey, (await store.talk.key(false))!.inbox, d.id, s.held!); if (typeof o === "string") throw new Error(o); return o; };
  page.look();                                                // as the link does before its port can take one
  return { calendar, days, s, dir, copy, say, logs, told, alarms, store, page, site, answers, make, add, idle, look, fire, open };
}
const DAMP = { k: "hall_h", name: "Zebra hall", kind: "humid" };
const minutes = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

test("a post like the real one, through the way in, sealed, taken by the site and opened by the page: means, gaps, days and a meter are what was sent", async () => {
  const KINDS = ["temp", "humid", "power", "energy"] as const, names = Array.from({ length: 24 }, (_, i) => ({ k: `r${i}`, name: `Zebra ${i}`, kind: KINDS[i % 4] }));
  const x = await setup(JSON.stringify({ v: 1, tz: "America/New_York", deg: "F", read: [...names, { k: "attic_u", name: "Quagga unit", kind: "unit" }] })), d = await x.add(A);
  x.s.now += 11 * MIN;
  const now = x.s.now, midnight = Date.parse("2027-01-05T05:00:00Z"), from = pastFrom(now);
  // Two days of five-minute values up to the last whole one, with an hour out of the middle, and 36 days, one of them not there.
  const m5 = (i: number) => Array.from({ length: Math.floor((now - from) / FIVE_MS) }, (_, j) => (j >= 300 && j < 312 ? null : 60 + i + (j % 3)));
  const day = (i: number) => Array.from({ length: 36 }, (_, j) => midnight - (35 - j) * DAY).filter((_, j) => j !== 20).map((t, j) => (KINDS[i % 4] === "energy" ? [t, 100 + 2 * j] : [t, 60 + i, 63 + i, 61.5 + i]));
  const door = new HouseIn({ key: () => KEY, now: () => x.s.now, steady: () => x.s.now, log: (l) => void x.logs.push(l), take: (p) => x.page.take(p) });
  const text = wire(now, [...names.map(({ k, kind }, i): Say => [k, kind, 60 + i]), ["attic_u", "unit", 68, "heating"]], Object.fromEntries(names.map(({ k }, i) => [k, { m5: m5(i), day: day(i) }])));
  await door.handle(new Request("http://app.example:8101/house", { method: "POST", headers: { [HOUSE_HEADER]: KEY }, body: text }), CORE);
  await x.look(x.page, 4 * MIN);
  const h = await x.open(d), t = h.reads[4], e = h.reads[3], u = h.reads[24];
  expect([houseProblem(h), h.reads.length, h.heard, h.q0, h.d0]).toEqual([null, 25, iso(now), iso(from + QUARTER_MS), "2026-12-02"]);
  expect([t.name, t.val, t.at, t.silent, e.val, u.val, u.state]).toEqual(["Zebra 4", 64, iso(now), undefined, 63, 68, "heating"]);
  // It goes in the quarter hour after the post's, which nothing is from yet. 575 values fill 191 and two thirds of one; the hour missing is four.
  expect([t.qs.length, t.qs.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0)]).toEqual([QUARTERS_SENT, [99, 100, 101, 102, 191]]);
  expect([t.qs[0], t.qs[190], e.qs[0]]).toEqual([65, 64.5, 65]);
  expect([t.days.length, t.days.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0), t.days[34]]).toEqual([DAYS_SENT, [19], [64, 67, 65.5]]);
  // The meter went from 100 by 2 a day: the first day has the one before it, and neither the missing day nor the one after it is made up.
  expect([e.days[0], e.days[19], e.days[20], e.days[34]]).toEqual([[100, 102, 102], null, null, [166, 168, 168]]);
  expect([u.qs, u.days].map((l) => l.every((v) => v === null))).toEqual([true, true]);
  expect(x.logs.join() + x.told.join()).not.toMatch(/zebra|quagga|r\d+|6\d/i);
});

test("a gap is null, first, last or between, however long, and a quarter hour is the mean of what it has", async () => {
  const x = await setup(), d = await x.add(A); x.s.now += 10 * MIN;
  const m5: (number | null)[] = Array(575).fill(null); m5[3] = 70; m5[5] = 71; m5[570] = 66;
  x.say(BOTH, x.page, { den_t: { m5 } }); await x.look(x.page, 5 * MIN);
  const [t] = (await x.open(d)).reads;
  // It goes in the quarter hour after the post's, so the second one sent is the page's first.
  expect(t.qs).toEqual([70.5, ...Array(188).fill(null), 66, null, null]);
  expect(t.days.every((v) => v === null)).toBe(true);
});

test("the days are the list's own, the short and the long one of the year too; days of another time zone are left out and that is said", async () => {
  for (const [at, starts, d0] of [["2027-03-15T14:00:00Z", ["2027-03-13T05:00:00Z", "2027-03-14T05:00:00Z", "2027-03-15T04:00:00Z"], "2027-02-09"], ["2027-11-08T14:00:00Z", ["2027-11-06T04:00:00Z", "2027-11-07T04:00:00Z", "2027-11-08T05:00:00Z"], "2027-10-05"]] as const) {
    const x = await setup(), d = await x.add(A); x.s.now = Date.parse(at);
    x.say(BOTH, x.page, { den_t: { day: starts.map((t, i) => [Date.parse(t), 60 + i, 70 + i, 65 + i]) } }); await x.look();
    const h = await x.open(d);
    expect([h.d0, h.reads[0].days.slice(-4)]).toEqual([d0, [null, [60, 70, 65], [61, 71, 66], [62, 72, 67]]]);
    expect(x.logs).toEqual([]);
    x.say(BOTH, x.page, { den_t: { day: [[Date.parse(starts[2]) + HOUR, 62, 72, 67]] } }); await x.look(x.page, 15 * MIN);
    // None of those can be shown, so the ones held stay.
    expect([(await x.open(d)).reads[0].days.slice(-4), x.logs.length, x.logs[0]]).toEqual([[null, [60, 70, 65], [61, 71, 66], [62, 72, 67]], 1, expect.stringContaining("1 of the past days sent start at no midnight")]);
  }
});

test("a meter that started over: neither its new total nor the drop is shown as what was used that day", async () => {
  const x = await setup(JSON.stringify({ v: 1, tz: "UTC", read: [{ k: "fan_e", name: "Zebra fan", kind: "energy" }] })), d = await x.add(A), t0 = Date.parse("2027-01-05T00:00:00Z");
  x.say([["fan_e", "energy", 5]], x.page, { fan_e: { day: [[t0 - 3 * DAY, 90], [t0 - 2 * DAY, 100], [t0 - DAY, 3], [t0, 5]] } }); await x.look(x.page, 15 * MIN);
  const { days } = (await x.open(d)).reads[0];
  expect(days.slice(-5)).toEqual([null, null, [90, 100, 100], null, [3, 5, 5]]);
});

test("a dead sensor with a full history is silent, and so is every one when nothing now comes: the past never makes a reading current", async () => {
  const x = await setup(), d = await x.add(A), full = { den_t: { m5: Array(573).fill(70) } }, old = NOW - 13 * HOUR;
  x.s.now += 14 * MIN; x.page.take(post(x.s.now, [["den_t", "temp", 70, undefined, old], BOTH[1]], full)); await x.look(x.page, MIN);
  let [t, u] = (await x.open(d)).reads;
  expect([t.val, t.at, t.silent, u.val, u.silent]).toEqual([null, iso(old), true, 68, undefined]);
  // Home Assistant carries its last value on: its graph ends where it last spoke, and with it its days.
  const q = Math.floor(old / QUARTER_MS) - Math.floor(x.s.now / QUARTER_MS) + 191; expect([t.qs[q], t.qs.slice(q + 1).every((v) => v === null)]).toEqual([70, true]);
  // Unavailable since before this start: its past says when it last did, and nothing says it does now.
  const y = await setup(), e = await y.add(A), m5 = Array(573).fill(null); m5[9] = 70;
  y.s.now += 14 * MIN; y.say([["den_t", "temp", null], BOTH[1]], y.page, { den_t: { m5 } }); await y.look(y.page, MIN);
  [t, u] = (await y.open(e)).reads;
  expect([t.val, t.at, t.silent, u.silent]).toEqual([null, iso(pastFrom(y.s.now - MIN) + 9 * FIVE_MS), true, undefined]);
  for (const _ of minutes(60)) { y.s.now += MIN; y.say([["den_t", "temp", null], ["attic_u", "unit", null, "zebra"]], y.page, full); await y.look(); }
  const h = await y.open(e);
  expect([h.heard, h.reads.map((r) => [r.val, r.state, r.silent])]).toEqual([iso(NOW + 14 * MIN), [[null, undefined, true], [null, undefined, true]]]);
  expect(y.alarms.raised).toEqual([]);
});

test("a sensor gone after a gap in posts keeps what its history holds from that gap; without one its graph ends when it last spoke, and that is its time in both", async () => {
  for (const gap of [true, false]) {
    const x = await setup(), d = await x.add(A), gone: Say[] = [["den_t", "temp", null], BOTH[1]];
    x.say(BOTH, x.page, { den_t: { m5: Array(573).fill(70) } }); const spoke = x.s.now;
    for (let m = 0; m < 180; m += 5) { x.s.now += 5 * MIN; if (!gap) x.say(gone, x.page, null); await x.look(x.page, 0); }
    // Its last value is from an hour before this post.
    const at = pastFrom(x.s.now), n = Math.floor((x.s.now - HOUR - at) / FIVE_MS); x.say(gone, x.page, { den_t: { m5: Array(n + 1).fill(71) } }); await x.look(x.page, QUARTER_MS);
    const h = await x.open(d), [t] = h.reads, last = Date.parse(h.q0) + t.qs.findLastIndex((v) => v !== null) * QUARTER_MS, end = gap ? at + n * FIVE_MS : spoke;
    expect([gap, t.silent, t.at, last]).toEqual([gap, true, iso(spoke), Math.floor(end / QUARTER_MS) * QUARTER_MS]);
  }
});

test("a dead sensor that speaks again keeps its silence as a gap; one that was only slow has none", async () => {
  for (const hours of [30, 11]) {
    const x = await setup(), d = await x.add(A), from = x.s.now, full = { m5: Array(573).fill(70) };
    for (let m = 0; m < hours * 60; m += 5) { x.say([["den_t", "temp", 70, undefined, from], BOTH[1]], x.page, null); x.s.now += 5 * MIN; await x.look(x.page, 0); }
    const to = x.s.now; x.say(BOTH, x.page, { den_t: full }); await x.look(x.page, QUARTER_MS);
    const h = await x.open(d), [t] = h.reads, q = (ms: number) => Math.floor((ms - Date.parse(h.q0)) / QUARTER_MS);
    expect([t.val, t.qs[q(from)], t.qs[q(to) - 1]]).toEqual([70, 70, hours === 30 ? null : 70]);
    expect(t.qs.slice(q(from) + 1, q(to)).every((v) => v === (hours === 30 ? null : 70))).toBe(true);
  }
  // Its days: one that is wholly in it goes, those it only reaches into stay.
  const x = await setup(JSON.stringify({ v: 1, tz: "UTC", read: [{ k: "attic_h", name: "Zebra attic", kind: "humid" }] })), d = await x.add(A), from = x.s.now, t0 = Math.floor(from / DAY) * DAY;
  for (let m = 0; m < 49 * 60; m += 5) { x.say([["attic_h", "humid", 40, undefined, from]], x.page, null); x.s.now += 5 * MIN; }
  x.say([["attic_h", "humid", 41]], x.page, { attic_h: { day: [0, 1, 2].map((i) => [t0 + i * DAY, 40, 41, 40]) } }); await x.look();
  expect((await x.open(d)).reads[0].days.slice(-3)).toEqual([[40, 41, 40], null, [40, 41, 40]]);
}, 60_000);

// One sensor over `steps`, a post every 5 minutes: [minutes, when it last spoke in minutes from the start, null for never again], or [minutes] with no posts.
async function silences(steps: (readonly [number, number] | readonly [number])[], at = 70) {
  const x = await setup(), d = await x.add(A), t0 = x.s.now, full = { den_t: { m5: Array(573).fill(at) } };
  for (const [n, said] of steps) for (let m = 0; m < n; m += 5) {
    x.s.now += 5 * MIN; if (said !== undefined) x.say([["den_t", "temp", 70, undefined, t0 + said * MIN], BOTH[1]], x.page, full);
  }
  await x.look(x.page, QUARTER_MS);
  const h = await x.open(d), [t] = h.reads, q = (hours: number) => Math.floor((t0 + hours * HOUR - Date.parse(h.q0)) / QUARTER_MS);
  return { t, shown: (from: number, to: number) => { const l = t.qs.slice(q(from), q(to)); return l.every((v) => v !== null) ? "all" : l.every((v) => v === null) ? "none" : "some"; }, at: (Date.parse(t.at ?? "") - t0) / MIN };
}
test("what is known of a silence stays over the next, over times with no posts, and until the sensor speaks again", async () => {
  const H = 60;
  // Two in a row, each its own gap.
  const two = await silences([[14 * H, 0], [5, 14 * H + 5], [14 * H, 14 * H + 5], [5, 28 * H + 10]]);
  expect([two.shown(1, 14), two.shown(15, 28), two.t.val]).toEqual(["none", "none", 70]);
  // Silent for 14 hours, then no posts for 3, and its time is still the same: one silence, all through.
  const gap = await silences([[14 * H, 0], [3 * H], [2 * H, 0]]);
  expect([gap.shown(1, 18.75), gap.at, gap.t.silent]).toEqual(["none", 0, true]);
  // The same when posts stopped before it was silent for long.
  const early = await silences([[1 * H, 0], [3 * H], [12 * H, 0], [5, 16 * H + 5]]);
  expect([early.shown(0.5, 15.75), early.t.val]).toEqual(["none", 70]);
  // Its time moved while none came: what its past holds from the stop on may be its own.
  const moved = await silences([[14 * H, 0], [3 * H], [13 * H, 16 * H], [5, 30 * H + 5]]);
  expect([moved.shown(1, 13.75), moved.shown(14.25, 16), moved.shown(16.5, 29.75)]).toEqual(["none", "all", "none"]);
  // A gap in posts after a silence that had ended.
  const after = await silences([[14 * H, 0], [5, 14 * H + 5], [2 * H], [5, 16 * H + 10]]);
  expect([after.shown(1, 14), after.shown(14.25, 16)]).toEqual(["none", "all"]);
}, 60_000);
test("times that go back add nothing, and a silence older than the page goes back leaves what is known", async () => {
  const x = await setup(), t0 = x.s.now, held = () => (x.page as unknown as { home: { spoke: Map<string, { at: number; holes: unknown[] }> } }).home.spoke.get("den_t")!;
  const say = (at: number) => { x.s.now += 5 * MIN; x.say([["den_t", "temp", 70, undefined, at], BOTH[1]], x.page, null); };
  for (let m = 0; m < 14 * 60; m += 5) say(t0);
  const now = x.s.now + 5 * MIN; for (let i = 0; i < 20; i++) say(i % 2 ? t0 : now);
  expect([held().holes.length, held().at]).toEqual([1, Math.floor(now / 1000) * 1000]);
  // Posts go on past the days the page holds: the next silence takes the place of the first.
  x.s.now += 40 * DAY; say(x.s.now + 5 * MIN); const from = x.s.now; for (let m = 0; m < 14 * 60; m += 5) say(from); say(x.s.now + 5 * MIN);
  expect(held().holes.length).toBe(1);
});

// The nightly stop of 25 minutes at 3, ten days on end. Home Assistant carries each one's value on, everywhere. Two are dead, one is
// dead and from the first night on unavailable too, one is live, four speak once in 13 to 50 hours, or twice in a row,
// two that speak each hour or each 20 are unavailable in the stop and a while after, and two are unavailable but for the one post they speak
// in, each 13 to 50 hours and in every other stop, which no post tells. The clock is set back now and then, by up to five
// hours, in the stop and just after a silence too. What is so is kept beside it: `told`, each time one spoke; `mute`, each silence between two posts that heard it.
test("ten days with a nightly stop, slow sensors and a clock set back at random: a silence is never drawn as heard, nor what was heard as a silence, over a restart of the App too", async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    let r = seed * 7919; const rnd = (n: number) => { r = (r * 48271) % 2147483647; return r % n; };
    const names = ["den_t", "hall_t", "live_t", "gone_t", "slow_a", "slow_b", "slow_c", "slow_d", "away_t", "away_p", "off_t", "off_p"], kinds = names.map((k) => (k.endsWith("_p") ? "power" : "temp")), x = await setup(JSON.stringify({ v: 1, tz: "UTC", deg: "F", read: names.map((k, i) => ({ k, name: `Zebra ${k}`, kind: kinds[i] })) })), d = await x.add(A);
    const t0 = Math.floor(x.s.now / DAY) * DAY + DAY, died = [t0 + 10 * HOUR, t0 + 20 * HOUR, Infinity, t0 + 6 * HOUR], first = t0 + DAY + 3 * HOUR; let page = x.page, again = false, top = 0, until = 0, backs = 0, posted = 0, checks = 0, lag = 0, away = false, soon = 0;
    const told = names.map((): number[] => []), heard = names.map(() => 0), since = names.map(() => 0), next = names.map((_, i) => (i < 4 ? 0 : t0 + (i - 3) * HOUR)), mute = names.map((): [number, number][] => []), cut = names.map(() => false), off = names.map(() => 0);
    x.s.now = t0;
    const check = async () => {
      await x.look(page, 0); const h = await x.open(d), d0 = Date.parse(`${h.d0}T00:00:00Z`), q0 = Date.parse(h.q0), where = `${seed} ${iso(x.s.now)}`;
      if (Date.parse(h.made) < x.s.now) return;             // right after the restart the page waits for each history
      checks++;
      h.reads.forEach((v, i) => {
        const day = (at: number) => v.days[Math.floor((at - d0) / DAY)], q = (at: number) => v.qs[Math.floor((at - q0) / QUARTER_MS)];
        const end = died[i] ?? Infinity, late = [...v.days.flatMap((w, n) => (w ? [d0 + n * DAY] : [])), ...v.qs.flatMap((w, n) => (w !== null ? [q0 + n * QUARTER_MS] : []))]
          .filter((at) => at > end && !(i === 3 && (at === t0 + DAY || (at > first - 30 * MIN && at < first + 30 * MIN)))).map(iso);   // gone since a stop: it may have spoken in that
        if (i === 3 && again) return;                       // its silence is known from the restart on alone
        if (i !== 2 && i < 4) expect([where, v.k, v.silent, v.at, late]).toEqual([where, v.k, true, iso(died[i]), []]);
        if (i === 2) expect([where, !!v.silent, v.qs.filter((w) => w === null).length < 3]).toEqual([where, false, true]);
        if (i !== 3 && !(i > 7 && away) && i < 10) expect([where, v.k, v.at]).toEqual([where, v.k, iso(told[i].at(-1)!)]);
        expect([where, v.k, told[i].filter((at) => at < x.s.now - HOUR && at >= d0 && (day(at) === null || (at >= q0 + QUARTER_MS && q(at) === null))).map(iso)]).toEqual([where, v.k, []]);
        // Never silent for long, and unavailable for up to 20 minutes after a stop: nothing of it is a gap an hour later, but what it is silent for now.
        if (i === 8 || i === 9) expect([where, v.k, v.qs.flatMap((w, n) => { const at = q0 + n * QUARTER_MS; return w === null && n && at > t0 + 7 * HOUR && at < x.s.now - HOUR && !(away && at > told[i].at(-1)!) ? [iso(at)] : []; }), v.days.flatMap((w, n) => (w === null && d0 + n * DAY > t0 && d0 + (n + 1) * DAY <= x.s.now ? [n] : []))]).toEqual([where, v.k, [], []]);
        for (const [from, to] of mute[i]) for (let n = Math.floor(from / DAY) * DAY + DAY; n + DAY <= to; n += DAY) expect([where, v.k, iso(n), day(n)]).toEqual([where, v.k, iso(n), null]);
        expect([where, v.k, v.qs.flatMap((w, n) => { const at = q0 + n * QUARTER_MS; return w !== null && mute[i].some(([from, to]) => to - from > (kinds[i] === "power" ? 24 : 12) * HOUR && at >= from + QUARTER_MS && at + 2 * QUARTER_MS <= to) ? [iso(at)] : []; })]).toEqual([where, v.k, []]);
      });
    };
    for (; x.s.now < t0 + 10 * DAY; x.s.now += 5 * MIN) {
      const now = x.s.now, m = (now - t0) % DAY / MIN, stop = now + x.s.back < until || (m >= 180 && m < 205), day = Math.floor((now - t0) / DAY); top = Math.max(top, now);
      if (day === 5 && m === 720 && !again) { again = true; page = restart({ ...x, page }); mute.forEach((l) => l.splice(0)); cut.fill(true); }
      if (m === 180) lag = 205 + rnd(5) * 5;
      const gone = away; away = m >= 180 && m < lag;
      names.forEach((_, i) => { if (i < 4 ? now <= died[i] : i < 8 ? now >= next[i] : i > 9 ? now >= next[i] || (m === 190 && rnd(2)) : !away && (gone || now >= next[i])) { told[i].push(now); if (i > 9) off[i] = now + 5 * MIN; if (i === 8 || i === 9) next[i] = now + (i === 8 ? 1 : 20) * HOUR; else if (i > 3) next[i] = now + (rnd(4) ? 13 * 12 + rnd(37 * 12) : 3 + rnd(9)) * 5 * MIN; } });
      if (!stop) {
        const asks = day > 1 && now === top && [205, 210, 725, 1430].includes(m), full = { m5: Array(Math.floor((now - pastFrom(now)) / FIVE_MS)).fill(70), day: Array.from({ length: 35 }, (_, i) => [t0 + (day - 34 + i) * DAY, 70, 70, 70]) };
        x.say(names.flatMap((k, i): Say[] => { const at = told[i].at(-1); return at === undefined ? [] : [i > 9 && at !== now ? [k, kinds[i], null, undefined, off[i]] : [k, kinds[i], (i === 3 && now > first) || (i > 7 && i < 10 && away) ? null : 70, undefined, at]]; }), page, asks ? Object.fromEntries(names.map((k) => [k, full])) : null);
        const last = posted - x.s.back, on = now - last <= 11 * MIN; let over = false; posted = now + x.s.back;
        names.forEach((_, i) => { const at = told[i].at(-1) ?? 0; if (i > 3 && i !== 8 && i !== 9 && at !== heard[i]) { if (heard[i] && !cut[i]) { mute[i].push([since[i], on ? at : Math.min(at, last)]); over ||= at - since[i] > 12 * HOUR; } heard[i] = at; since[i] = i > 9 ? now : at; cut[i] = false; } });
        // Its own time is later than the last post, set back in the stop: nothing tells that it wasn't heard in that.
        names.forEach((_, i) => { if (i > 9 && !on && off[i] > last && told[i].at(-1) !== now && since[i] < last) { if (!cut[i]) mute[i].push([since[i], last]); since[i] = now; } });
        soon = over ? 3 : Math.max(0, soon - 1);
        if (asks) await check();
      }
      // Set back: what was said later than it now is, is from no time yet.
      if (day > 1 && now === top && (rnd(stop || told.some((l, i) => i > 3 && now - l.at(-1)! < HOUR) ? 60 : 600) === 0 || (soon && rnd(8) === 0))) {
        const by = (2 + rnd(59)) * 5 * MIN; backs++; x.s.now -= by; x.s.back += by; if (stop) until = now + x.s.back - by + rnd(by);
        names.forEach((_, i) => { const late = x.s.now + 5 * MIN; if (told[i].some((at) => at > late) || since[i] > late) cut[i] = true; told[i] = told[i].filter((at) => at <= late); mute[i] = mute[i].map(([from, to]) => [from, Math.min(to, posted - x.s.back)]); if (i > 3) next[i] = (i === 8 || i === 9) && cut[i] ? 0 : next[i] - by; });   // those two speak again at once
        await x.look(page, 0);                              // the App looks each minute, so at this quarter hour too
      }
    }
    expect([seed, backs > 3, checks > 15]).toEqual([seed, true, true]);
  }
}, 300_000);
test("unavailable before and after a stop, and heard in it: the silence ends at the stop, the clock set back in it or not; its own time the same, it goes on", async () => {
  for (const back of [0, 1, 5]) for (const spoke of [true, false]) {
    const x = await setup(), t0 = x.s.now, held = () => (x.page as unknown as { home: { spoke: Map<string, { from: number; holes: number[][] }> } }).home.spoke.get("den_t")!;
    const say = (val: number | null, at: number) => x.say([["den_t", "temp", val, undefined, at], BOTH[1]], x.page, null), H = (ms: number) => Math.round((ms - t0) / (5 * MIN)) / 12;
    say(70, t0); for (let m = 0; m < 14 * 12; m++) { x.s.now += 5 * MIN; say(null, t0 + 5 * MIN); }
    // Three hours without a post. It speaks in the last of them.
    x.s.now += (3 - back) * HOUR; x.s.back = back * HOUR; const at = x.s.now - HOUR / 2, own = spoke ? at + MIN : t0 + 5 * MIN;
    say(null, own); x.s.now += HOUR / 6; say(null, own); x.s.now += HOUR / 6; say(70, x.s.now);
    const end = 17 - back, all = end + 1 / 3;
    expect([back, spoke, held().holes.map((l) => l.map(H))]).toEqual([back, spoke, (spoke && back === 5 ? [] : [[0, spoke ? 14 - back : all]]).map((l) => l.map((h) => Math.round(h * 12) / 12))]);   // nine hours is too short for one
  }
});
test("a clock set back just after a silence leaves its gap, up to where the clock then was", async () => {
  const x = await setup(), t0 = x.s.now, held = () => (x.page as unknown as { home: { spoke: Map<string, { holes: number[][] }> } }).home.spoke.get("den_t")!.holes.map((l) => l.map((ms) => (ms - t0) / HOUR));
  const say = (at: number) => x.say([["den_t", "temp", 70, undefined, at], BOTH[1]], x.page, null);
  for (let m = 0; m < 20 * 12; m++) { say(t0); x.s.now += 5 * MIN; } say(x.s.now); expect(held()).toEqual([[0, 20]]);
  x.s.now -= 2 * HOUR; x.s.back = 2 * HOUR; say(x.s.now); expect(held()).toEqual([[0, 18]]);
  x.s.now -= 30 * HOUR; x.s.back += 30 * HOUR; say(x.s.now); expect(held()).toEqual([]);
});
test("a reading off the list for days starts again, and a time from before the clock was set back is let go", async () => {
  const one = JSON.parse(JSON.stringify(LIST)) as typeof LIST, x = await setup(), held = () => (x.page as unknown as { home: { spoke: Map<string, { at: number; holes: unknown[] }> } }).home.spoke;
  x.say(BOTH, x.page, null); expect(held().has("den_t")).toBe(true);
  x.s.text = JSON.stringify({ ...one, read: one.read.filter((r) => r.k !== "den_t") }); await x.look(x.page, MIN); x.say(BOTH, x.page, null); expect(held().has("den_t")).toBe(false);
  const u = held().get("attic_u")!.at; x.s.now -= 2 * DAY; x.s.back += 2 * DAY; x.say(BOTH, x.page, null); expect(held().get("attic_u")!.at).toBeLessThan(u - DAY);
});

const restart = (x: Awaited<ReturnType<typeof setup>>) => { const next = x.make(); x.answers(next).refresh(); return next; };
const GOOD: Past = { den_t: { m5: Array(573).fill(70) } };
// What Home Assistant sends while its statistics fail, or for readings nobody listed.
const BLANK: [string, Past | null][] = [["none", null], ["empty", {}], ["all null", { den_t: { m5: Array(573).fill(null) } }], ["of others", { zebra: { m5: Array(573).fill(60) } }]];

test("after a restart a page with a history stays on the site, however long no history or a blank one comes; he is told when posts come without one, once, and one with anything in it ends both", async () => {
  for (const [what, past] of [["no post", undefined], ...BLANK] as const) {
    const x = await setup(), d = await x.add(A);
    x.say([DEN], x.page, GOOD); await x.look(x.page, 15 * MIN);
    const before = x.s.puts, good = await x.open(d), next = restart(x); await x.look(next);
    for (let m = 0; m < 2 * FIRST_MS / MIN; m += 5) { if (past !== undefined) next.take(post(x.s.now, [DEN, ["zebra", "temp", 60]], past)); await x.look(next, 5 * MIN); }
    // The page says itself how old it is: when it was made, and when anything was last heard.
    // When nothing comes that is all; when posts do and none can end it, he hears why.
    expect([what, x.s.puts, await x.open(d), x.alarms.raised, x.logs.filter((l) => l.includes("no history for any on the list")).length]).toEqual([what, before, good, ...(past === undefined ? [[], 0] : [[HOUSE_BLANK], 1])]);
    const { cleared } = x.alarms;
    expect(good.reads[0].qs.filter((v) => v === 70).length).toBeGreaterThan(180);
    next.take(post(x.s.now, [["den_t", "temp", 71]], { den_t: { day: [[Date.parse("2027-01-05T05:00:00Z"), 60, 70, 65]] } })); await x.look(next, MIN);
    const h = await x.open(d);
    expect([what, x.s.puts, h.reads[0].val, h.reads[0].days[34], x.alarms.cleared > cleared, x.alarms.raised.length]).toEqual([what, before + 1, 71, [60, 70, 65], true, past === undefined ? 0 : 1]);
  }
}, 60_000);

// A page with a history on the site, and the App started again.
const again = async (list: object = LIST, r: Say[] = [DEN], past: Past = GOOD) => {
  const x = await setup(JSON.stringify(list)), d = await x.add(A);
  x.say(r, x.page, past); await x.look(x.page, 15 * MIN);
  const next = restart(x); await x.look(next);
  const { puts } = x.s, run = async (minutes: number, r?: Say[], past: Past | null = null) => { for (let m = 0; m < minutes; m += 5) { if (r) next.take(post(x.s.now, r, past)); await x.look(next, 5 * MIN); } return x.s.puts - puts; };
  return { x, d, next, run };
};
test("the page held for want of a history: told after 50 minutes, not unsaid by a silence or a clock set back, and never told while nothing comes", async () => {
  const { x, next, run } = await again();
  expect([await run(45, [DEN]), x.alarms.raised]).toEqual([0, []]);
  await run(10, [DEN]); expect(x.alarms.raised).toEqual([HOUSE_BLANK]);
  const { cleared } = x.alarms;
  await run(120); x.s.now -= 175 * MIN; x.s.back = 175 * MIN;
  await run(20); expect([x.alarms.raised, x.alarms.cleared]).toEqual([[HOUSE_BLANK], cleared]);
  // What stops the posts counts as itself, and he isn't told again.
  for (let i = 0; i < 30; i++) { x.s.now += MIN; next.look(SHUT); await x.idle(next); }
  expect([x.alarms.raised, x.alarms.cleared, x.logs.filter((l) => l.includes("the port or the secret")).length]).toEqual([[HOUSE_BLANK], cleared, 1]);
  // His last device removed: the site takes the empty page for that at once, and the alarm stands in the words it was told in.
  x.store.saveDevices([]); x.answers(next).refresh(); await x.idle(next);
  expect([x.s.puts, x.alarms.raised, x.alarms.cleared]).toEqual([2, [HOUSE_BLANK, HOUSE_BLANK], cleared]);
  // Posts that came and stopped before the 30 minutes were over are a silence.
  const y = await again(); await y.run(20, [DEN]); await y.run(180); expect([y.x.alarms.raised, y.x.logs]).toEqual([[], []]);
  // Refused since the start, then taken without a history: the page still can't go, so its end isn't said until it can.
  const z = await again();
  for (let i = 0; i < 25; i++) { z.x.s.now += MIN; z.next.look("", z.x.s.now); await z.x.idle(z.next); }
  const was = z.x.alarms.cleared;
  expect([z.x.alarms.raised, await z.run(10, [DEN]), await z.run(120), z.x.alarms.raised, z.x.alarms.cleared]).toEqual([[HOUSE_BROKEN], 0, 0, [HOUSE_BROKEN], was]);
  await z.run(15, [DEN], GOOD); expect(z.x.alarms.cleared).toBeGreaterThan(was);
});

test("units alone have no history to wait for: after a restart the next quarter hour has them once a post came, and until then the page stays", async () => {
  const UNITS = { ...LIST, read: LIST.read.slice(1) }, { x, d, run } = await again(UNITS, [BOTH[1]], {});
  expect([await run(45), x.alarms.raised]).toEqual([0, []]);
  expect(await run(5, [["attic_u", "unit", null, "cooling"]])).toBe(1);
  expect((await x.open(d)).reads.map((r) => [r.state, r.silent])).toEqual([["cooling", undefined]]);
  await run(60, [BOTH[1]]); expect(x.alarms.raised).toEqual([]);
  // A list he emptied has nothing to wait for at all.
  const y = await again(); y.x.s.text = JSON.stringify({ ...LIST, read: [] });
  expect([await y.run(15), (await y.x.open(y.d)).reads]).toEqual([1, []]);
});

test("after a restart the page waits for the history of every reading, 30 minutes at most for one Home Assistant keeps none of", async () => {
  const TWO = { ...LIST, read: [...LIST.read, DAMP] }, ALL: Say[] = [...BOTH, ["hall_h", "humid", 41]], both = { ...GOOD, hall_h: { m5: ONE } };
  const x = await again(TWO, ALL, both);
  expect([await x.run(25, ALL, GOOD), await x.run(5, ALL, GOOD), x.x.alarms.raised]).toEqual([0, 1, []]);
  expect((await x.x.open(x.d)).reads.map((r) => [r.val, r.qs.some((v) => v !== null)])).toEqual([[70, true], [68, false], [41, false]]);
  // The second's comes before that, in a post of its own.
  const y = await again(TWO, ALL, both);
  expect([await y.run(15, ALL, GOOD), await y.run(5, ALL, { hall_h: { m5: ONE } })]).toEqual([0, 1]);
  expect((await y.x.open(y.d)).reads.map((r) => r.qs.some((v) => v !== null))).toEqual([true, false, true]);
});

test("each reading's history stands by itself: one number for one wipes no other, and it goes when the reading leaves the list or changes degrees, not by a post of another kind", async () => {
  const TWO = { ...LIST, read: [...LIST.read, DAMP] }, HALL: Say = ["hall_h", "humid", 41], day = (n: number) => [[Date.parse("2027-01-05T05:00:00Z"), n, n + 2, n + 1]];
  const x = await setup(JSON.stringify(TWO)), d = await x.add(A);
  const has = async (r: Say[] | string, past: Past | null = null) => {
    if (typeof r !== "string") x.say(r, x.page, past); else { const p = postOf(r, x.s.now); if (typeof p === "string") throw new Error(p); x.page.take(p); }
    await x.look(x.page, 15 * MIN); return (await x.open(d)).reads.filter((r) => r.kind !== "unit").map((r) => [r.qs.findLast((v) => v !== null) ?? null, r.days[34]?.[0] ?? null]);
  };
  const full = { den_t: { m5: GOOD!.den_t.m5, day: day(60) }, hall_h: { m5: [...ONE, null, null, 40], day: day(30) } };
  expect(await has([DEN, HALL], full)).toEqual([[70, 60], [40, 30]]);
  expect(await has([DEN, HALL], { hall_h: { m5: [...ONE, null, null, 44] } })).toEqual([[70, 60], [44, 30]]);
  // Each half too; and numbers from before the first quarter hour, or days at no midnight, are nothing to show.
  expect(await has([DEN, HALL], { den_t: { day: day(64) }, hall_h: { m5: [], day: [[Date.parse("2027-01-05T06:00:00Z"), 1, 3, 2]] } })).toEqual([[70, 64], [44, 30]]);
  const old = JSON.parse(wire(x.s.now, [DEN, HALL], { den_t: { m5: [1, 2, 3] } })); old.past.from = iso(pastFrom(x.s.now) - DAY);
  expect(await has(JSON.stringify(old))).toEqual([[70, 64], [44, 30]]);
  expect(await has([HALL])).toEqual([[70, 64], [44, 30]]);
  // A post with another kind under the same key, then the first again: nothing of it was shown, and its history is still there.
  await has([DEN, ["hall_h", "power", 9]]); expect(await has([DEN, HALL])).toEqual([[70, 64], [44, 30]]);
  // The same with degrees, and with the list.
  const cold = JSON.parse(wire(x.s.now, [DEN, HALL], null)); cold.read[0].unit = "\u00b0C"; await has(JSON.stringify(cold));
  expect(await has([DEN, HALL], { hall_h: full.hall_h })).toEqual([[null, null], [40, 30]]);
  x.s.text = JSON.stringify(LIST); await x.look(x.page, MIN); await has([DEN, HALL]);
  x.s.text = JSON.stringify(TWO); await x.look(x.page, MIN); expect(await has([DEN, HALL])).toEqual([[null, null], [null, null]]);
});

test("a unit's number shows only with a listed temperature in the same post to say its degrees; what it is doing shows either way", async () => {
  const x = await setup(JSON.stringify({ ...LIST, deg: "F" })), d = await x.add(A);
  const unit = async (r: Say[], change?: (read: Record<string, unknown>[]) => void): Promise<unknown[]> => {
    const p = JSON.parse(wire(x.s.now, r, GOOD)); change?.(p.read); const got = postOf(JSON.stringify(p), x.s.now); if (typeof got === "string") throw new Error(got);
    x.page.take(got); await x.look(x.page, 15 * MIN); const u = (await x.open(d)).reads[1]; return [u.val, u.state, u.silent];
  };
  const number = [68, "heating", undefined], none = [null, "heating", undefined];
  expect(await unit(BOTH)).toEqual(number);
  // No temperature with it, or only one that isn't on the list, whatever came before.
  expect(await unit([BOTH[1]])).toEqual(none);
  expect(await unit([BOTH[1], ["zebra", "temp", 70]])).toEqual(none);
  // One with no value now still says its degrees; one whose device isn't a thermometer says none.
  expect(await unit([["den_t", "temp", null], BOTH[1]])).toEqual(number);
  expect(await unit(BOTH, (r) => { r[0].cls = "voltage"; })).toEqual(none);
  // With no word for what it is doing there is nothing left to show.
  expect(await unit([["attic_u", "unit", 68]])).toEqual([null, undefined, true]);
});

test("a history that is held stays when a blank one follows it, and the readings of now go on", async () => {
  for (const [what, past] of BLANK) {
    const x = await setup(), d = await x.add(A);
    x.say([DEN], x.page, GOOD); await x.look(x.page, 15 * MIN);
    const was = (await x.open(d)).reads[0].qs;
    x.page.take(post(x.s.now, [["den_t", "temp", 71], ["zebra", "temp", 60]], past)); await x.look(x.page, 15 * MIN);
    const [t] = (await x.open(d)).reads;
    expect([what, t.val, t.qs]).toEqual([what, 71, [...was.slice(1), null]]);
  }
});

test("a site that holds no page, or only the one for no device, gets the readings of now without a history after 30 minutes, and each quarter hour from then on", async () => {
  const x = await setup(), d = await x.add(A);
  const run = async (l: SiteHouse, n: number) => { for (let i = 0; i < n; i++) { l.take(post(x.s.now, [DEN], {})); await x.look(l, 5 * MIN); } };
  await run(x.page, 5); expect(x.s.puts).toBe(0);
  await run(x.page, 1); expect([x.s.puts, (await x.open(d)).reads[0].val]).toEqual([1, 70]);
  await run(x.page, 6); expect(x.s.puts).toBe(3);
  // Everyone is taken off his list after a start: what the site holds then is for nobody, so there is nothing to keep.
  const next = restart(x); await x.look(next);
  x.store.saveDevices([]); x.answers(next).refresh(); await x.idle(next); expect(x.s.puts).toBe(4);
  const box = await makeBoxPair(), now = x.s.now;
  x.store.saveDevices([{ id: B, label: "Safari b", device_key: "k", passkey: { id: "c", key: "k" }, count: 0, added: now, last_used: now, box: await rawOf(box.publicKey) }]); x.answers(next).refresh();
  await run(next, 7); expect((await x.open({ id: B, box })).reads[0].val).toBe(70);
});

test("a clock set back keeps nothing current: 30 minutes without a post is that by a clock nobody sets", async () => {
  const x = await setup(), d = await x.add(A);
  x.s.now += 2 * MIN; x.say(BOTH); await x.look(x.page, 13 * MIN);
  expect((await x.open(d)).reads.map((r) => r.val)).toEqual([70, 68]);
  x.s.now -= 4 * MIN; x.s.back = 4 * MIN;
  await x.look(x.page, 19 * MIN);
  // By the clock on the wall it is 28 minutes since that post, by the other 32.
  const h = await x.open(d);
  expect([x.s.puts, h.reads.map((r) => [r.val, r.silent]), h.heard]).toEqual([2, [[null, true], [null, true]], iso(x.s.now - 32 * MIN)]);
});

test("what was heard goes up sealed for each added device, named by the record, one size whatever it holds, and no name or reading is in the log", async () => {
  const x = await setup(), one = await x.add(A), two = await x.add(B);
  x.s.now += 15 * MIN; x.say([["den_t", "temp", 70.6], ["zebra", "temp", 60]]);
  await x.look();
  for (const d of [one, two]) {
    const got = await x.open(d);
    expect([got.heard, got.reads.map((r) => [r.name, r.room, r.val, r.silent])]).toEqual([iso(x.s.now), [["Zebra den", "Den", 70.6, undefined], ["Quagga unit", undefined, null, true]]]);
  }
  x.s.now += 15 * MIN; x.say([["den_t", "temp", -3], BOTH[1]], x.page, { den_t: { m5: Array(573).fill(70.6) } }); await x.look();
  await x.look(x.page, 60 * MIN);
  expect([x.s.sizes.length, new Set(x.s.sizes).size]).toEqual([3, 1]);
  // What is sealed is random, and chance can spell a short word in its letters: that is looked at as the bytes it is, for
  // what no chance spells, and all the rest for any word of it.
  const sealed: string[] = [], open = JSON.stringify(x.s.held, (_, v) => (typeof v === "string" && /^[\w+/=-]{16,}$/.test(v) ? (sealed.push(v), "") : v));
  expect(sealed.length).toBeGreaterThan(2);
  expect(open).not.toMatch(/zebra|quagga|den_t|70\.6/i);
  expect(sealed.join("\n") + sealed.map((v) => Buffer.from(v, "base64").toString("latin1")).join("\n")).not.toMatch(/zebra den|quagga unit|"den_t"|"attic_u"|:70\.6/i);
  expect(x.logs.join("\n") + x.told.join("\n")).not.toMatch(/zebra|quagga|den_t|70\.6/i);
  expect(x.logs.join("\n")).toContain("1 of the readings sent aren't on the record's list");
});

test("it goes once in each quarter hour of the clock, whatever happens at home, over a list change, a silence and a restart", async () => {
  const x = await setup(); await x.add(A);
  const when: string[] = [], run = async (l: SiteHouse, minutes: number, each: (m: number) => void) => {
    for (let m = 1; m <= minutes; m++) { x.s.now += MIN; each(m); const n = x.s.puts; await x.look(l); if (x.s.puts > n) when.push(iso(x.s.now).slice(11, 16)); }
  };
  await run(x.page, 50, (m) => { if (m % 5 === 0) x.say([["den_t", "temp", 70 + (m % 7)]], x.page, m % 15 === 5 ? undefined : null); });
  x.s.text = JSON.stringify({ ...LIST, read: LIST.read.slice(0, 1) });
  await run(x.page, 80, (m) => { if (m < 20) x.say(); });
  const next = x.make();
  x.answers(next).refresh();
  await run(next, 25, () => x.say([DEN], next));
  expect(when).toEqual(["14:15", "14:30", "14:45", "15:00", "15:15", "15:30", "15:45", "16:00", "16:15", "16:30"]);
}, 60_000);

test("nothing for 30 minutes: every reading silent, since when is on the page, and no alarm; over with the next reading on the list", async () => {
  const x = await setup(), d = await x.add(A);
  await x.look(x.page, 45 * MIN);
  x.say(BOTH); await x.look(x.page, MIN);
  const last = iso(x.s.now - MIN);
  await x.look(x.page, 14 * MIN); await x.look(x.page, 14 * MIN);
  expect((await x.open(d)).reads.map((r) => r.silent)).toEqual([undefined, undefined]);
  for (let i = 0; i < 16; i++) await x.look(x.page, MIN);
  const got = await x.open(d);
  expect([got.heard, got.reads.map((r) => [r.val, r.state, r.at, r.silent])]).toEqual([last, [[null, undefined, last, true], [null, undefined, last, true]]]);
  x.say(); await x.look(x.page, 15 * MIN);
  expect((await x.open(d)).reads[0].val).toBe(70);
  expect(x.alarms.raised).toEqual([]);
});

test("the site's alarm from before a restart: a look alone never ends it, the next update the site takes does, once", async () => {
  // Nothing on the site yet, and it takes nothing: good looks prove nothing.
  const x = await setup(); await x.add(A); x.s.down = 500; x.say();
  for (let i = 0; i < 20; i++) await x.look(x.page, MIN);
  expect([x.alarms.cleared, x.s.puts > 0]).toEqual([0, true]);
  const y = await setup(); await y.add(A); y.say(); await y.look(y.page, 15 * MIN);
  const next = y.make(), before = y.alarms.cleared; y.answers(next).refresh();
  await y.look(next); await y.look(next, MIN); expect(y.alarms.cleared).toBe(before);
  y.say([DEN], next); await y.look(next, 15 * MIN); expect(y.alarms.cleared).toBe(before + 1);
  await y.look(next, 15 * MIN); expect(y.alarms.cleared).toBe(before + 1);
});

test("no port or no secret for 20 minutes is the page's own alarm, and ends when there is one; never set up stays quiet", async () => {
  const x = await setup(); await x.add(A); x.say(); await x.look();
  const shut = async (minutes: number) => { for (let i = 0; i < minutes; i++) { x.s.now += MIN; x.page.look(SHUT); await x.idle(); } };
  await shut(20); expect(x.alarms.raised).toEqual([]);
  await shut(60); expect([x.alarms.raised, x.logs.filter((l) => l.includes("the port or the secret")).length]).toEqual([[HOUSE_BROKEN], 1]);
  const cleared = x.alarms.cleared;
  await x.look(x.page, MIN); expect(x.alarms.cleared).toBe(cleared + 1);
  const y = await setup(null);
  for (let i = 0; i < 60; i++) { y.s.now += MIN; y.page.look(SHUT); await y.idle(); }
  expect([y.alarms.raised, y.told]).toEqual([[], []]);
});

test("20 minutes of posts that are all refused is the page's own alarm, over with the next one taken; no posts at all raises none", async () => {
  const x = await setup(); await x.add(A); x.say(); await x.look(x.page, 15 * MIN);
  const door = new HouseIn({ key: () => KEY, now: () => x.s.now, steady: () => x.s.now, log: (l) => void x.logs.push(l), take: (p) => x.page.take(p) });
  const tick = houseTick(x.page, () => door, () => 0, (l) => void x.logs.push(l));
  const run = async (n: number, key: string | null) => { for (let i = 0; i < n; i++) {
    x.s.now += MIN;
    if (key && i % 5 === 0) await door.handle(new Request("http://app.example:8101/house", { method: "POST", headers: { [HOUSE_HEADER]: key }, body: wire(x.s.now, [DEN], null) }), CORE);
    tick(); await x.idle();
  } };
  await run(120, null); await run(1, "x".repeat(43)); await run(120, null); expect(x.alarms.raised).toEqual([]);
  await run(20, "x".repeat(43)); expect(x.alarms.raised).toEqual([]);
  await run(1, "x".repeat(43)); expect([x.alarms.raised, x.logs.filter((l) => l.includes("for 20 minutes was refused")).length]).toEqual([[HOUSE_BROKEN], 1]);
  const later = () => x.logs.filter((l) => l.includes("nothing has come from his home since")).length;
  await run(60, "x".repeat(43)); expect(later()).toBe(0);
  // Nothing at all after that is said as that, once, and he isn't told again.
  await run(60, null); expect([x.alarms.raised, later()]).toEqual([[HOUSE_BROKEN], 1]);
  const { cleared } = x.alarms; await run(1, KEY); expect(x.alarms.cleared).toBe(cleared + 1);
});

test("a temperature in degrees other than the list's goes no further, now or before, and shows once they are right; an odd device is counted once", async () => {
  const x = await setup(JSON.stringify({ ...LIST, deg: "C", read: [...LIST.read, DAMP] })), d = await x.add(A), past = { den_t: { m5: Array(573).fill(70) }, hall_h: { m5: ONE } }, ALL: Say[] = [...BOTH, ["hall_h", "humid", 41]];
  for (const _ of minutes(3)) x.say(ALL, x.page, past);
  await x.look(x.page, 15 * MIN);
  const [t, u, w] = (await x.open(d)).reads;
  // The unit's number has no degrees of its own, so what a temperature beside it comes in is all there is to know it by.
  expect([t.val, t.silent, t.qs.every((v) => v === null), u.val, u.state, u.silent, w.val, x.logs]).toEqual([null, true, true, null, "heating", undefined, 41, [expect.stringMatching(/: 2 of the readings sent come from another sort of device/)]]);
  x.s.text = JSON.stringify({ ...LIST, deg: "F" }); await x.look(x.page, MIN);
  x.say(ALL, x.page, past); await x.look(x.page, 15 * MIN);
  expect((await x.open(d)).reads.map((r) => r.val)).toEqual([70, 68]);
  // The list changes after the post it goes by: what is held is in the other degrees now.
  x.s.now += MIN; x.say(ALL, x.page, past); x.s.text = JSON.stringify({ ...LIST, deg: "C" }); await x.look(x.page, 14 * MIN);
  const [n, m] = (await x.open(d)).reads;
  expect([n.val, n.silent, n.qs.every((v) => v === null), m.val, m.state]).toEqual([null, true, true, null, "heating"]);
});

test("one sensor in other degrees is silent alone, and with it a unit's number, which nothing then says the degrees of", async () => {
  const x = await setup(JSON.stringify({ ...LIST, read: [...LIST.read, { k: "loft_t", name: "Zebra loft", kind: "temp" }, DAMP] })), d = await x.add(A), past = { den_t: { m5: Array(573).fill(70) }, loft_t: { m5: Array(573).fill(21) }, hall_h: { m5: ONE } };
  for (let i = 0; i < 12; i++) {
    const p = JSON.parse(wire(x.s.now, [...BOTH, ["loft_t", "temp", 21], ["hall_h", "humid", 41]], past)); p.read[2].unit = "\u00b0C";
    const got = postOf(JSON.stringify(p), x.s.now); if (typeof got === "string") throw new Error(got);
    x.page.take(got); await x.look(x.page, 5 * MIN);
  }
  const { reads } = await x.open(d);
  expect([reads.map((r) => r.val), reads.map((r) => r.qs.some((v) => v !== null))]).toEqual([[70, null, null, 41], [true, false, false, true]]);
});

test("a list with a temperature or a unit and no degrees is not whole; one with neither needs none", async () => {
  const { deg: _, ...BARE } = LIST;
  for (const read of [LIST.read, LIST.read.slice(0, 1), LIST.read.slice(1)]) for (const deg of [undefined, null, "K"]) {
    const x = await setup(JSON.stringify({ ...BARE, deg, read })); await x.add(A);
    for (const _ of minutes(25)) { x.say(); await x.look(x.page, MIN); }
    expect([x.s.puts, x.alarms.raised, x.told.length, x.told[0].includes("no deg that is F or C")]).toEqual([0, [HOUSE_BROKEN], 1, true]);
  }
  const y = await setup(JSON.stringify({ ...BARE, read: [DAMP] })), d = await y.add(A);
  y.say([["hall_h", "humid", 41]]); await y.look(y.page, 15 * MIN); expect([(await y.open(d)).reads[0].val, y.told]).toEqual([41, []]);
  // The last whole list goes on while the record's names none.
  const z = await setup(), e = await z.add(A); z.s.text = JSON.stringify(BARE);
  for (const _ of minutes(25)) { z.say(); await z.look(z.page, MIN); }
  expect([(await z.open(e)).reads[0].val, z.told.length, z.alarms.raised]).toEqual([70, 1, []]);
});

test("his home itself in other degrees: no temperature shows, the rest goes on, and they are back when they are right", async () => {
  const x = await setup(JSON.stringify({ ...LIST, read: [...LIST.read, DAMP] })), d = await x.add(A), past = { den_t: { m5: ONE }, hall_h: { m5: ONE } };
  const run = async (n: number, unit: string) => { for (let i = 0; i < n; i++) {
    const p = JSON.parse(wire(x.s.now, [["den_t", "temp", 21], BOTH[1], ["hall_h", "humid", 41]], past)); p.read[0].unit = unit;
    const got = postOf(JSON.stringify(p), x.s.now); if (typeof got === "string") throw new Error(got);
    x.page.take(got); await x.look(x.page, 5 * MIN);
  } };
  await run(6, "\u00b0F"); await run(8, "\u00b0C"); expect((await x.open(d)).reads.map((r) => r.val)).toEqual([null, null, 41]);
  await run(4, "\u00b0F"); expect((await x.open(d)).reads.map((r) => r.val)).toEqual([21, 68, 41]);
});

test("what is wrong with the past is said once while it lasts, not again with each history", async () => {
  const x = await setup(); await x.add(A);
  const run = async (hot: number) => { for (let i = 0; i < 12; i++) { x.say([DEN], x.page, i % 3 ? null : { den_t: { m5: [...ONE, ...Array(hot ? hot + i : 0).fill(9e9)], day: hot ? [[NOW - DAY + i * MIN, 60, 70, 65]] : [] } }); await x.look(x.page, 5 * MIN); } };
  const said = () => ["of the past values sent can't be", "of the past days sent start at no midnight"].map((w) => x.logs.filter((l) => l.includes(w)).length);
  await run(2); expect(said()).toEqual([1, 1]);
  await run(0); await run(2); expect(said()).toEqual([2, 2]);
});

test("no list and nothing ever set up is quiet; once anything is, a list that can't be used is told", async () => {
  const x = await setup(null); await x.add(A);
  for (let i = 0; i < 60; i++) await x.look(x.page, MIN);
  expect([x.told, x.alarms.raised, x.logs.filter((l) => l.includes("no list of readings yet")).length, x.s.puts]).toEqual([[], [], 1, 0]);
  // It is there and can't be read: that isn't "none".
  for (const no of ["too large", "missing or a link", "not a regular file"]) {
    const y = await setup(null); y.s.no = no;
    for (let i = 0; i < 30; i++) await y.look(y.page, MIN);
    expect([no, y.told.length, y.told[0].includes(`can't be shown: state/house.json in the record can't be used (${no})`), y.alarms.raised]).toEqual([no, 1, true, [HOUSE_BROKEN]]);
    const cleared = y.alarms.cleared;
    y.s.text = JSON.stringify(LIST); await y.look(y.page, MIN);
    expect(y.alarms.cleared).toBe(cleared + 1);
  }
  // Home Assistant sends, and nobody listed anything.
  const z = await setup(null);
  for (let i = 0; i < 30; i++) { z.say(); await z.look(z.page, MIN); }
  expect([z.told.length, z.alarms.raised, z.s.puts]).toEqual([1, [HOUSE_BROKEN], 0]);
});

test("the last whole list stands through a missing, broken or all-wrong one, over a restart too, and Cain is told once", async () => {
  const bad = { ...LIST.read[0], kind: "door" };
  for (const [text, no, says] of [[null, NONE, "there is none"], [null, "too large", "too large"], ["{zebra", "", "not JSON"], ["[]", "", "not a list of readings"], [JSON.stringify({ ...LIST, read: [bad, { zebra: 1 }] }), "", "nothing in it can be used: read[0]: kind"]] as const) {
    const x = await setup(), d = await x.add(A);
    x.say(); await x.look();
    x.s.text = text; x.s.no = no;
    await x.look(x.page, MIN); expect(x.told).toEqual([]);
    await x.look(x.page, MIN); await x.look(x.page, MIN);
    expect([says, x.told.length, x.told[0].includes("go on by the last list that was whole"), x.told[0].includes(says)]).toEqual([says, 1, true, true]);
    const next = x.make();
    x.answers(next).refresh();
    x.say([["den_t", "temp", 72]], next); await x.look(next, 13 * MIN);
    expect([says, (await x.open(d)).reads.map((r) => [r.name, r.val])]).toEqual([says, [["Zebra den", 72], ["Quagga unit", null]]]);
    // The house's own alarm works on: this list is still what it waits for.
    for (let i = 0; i < 40; i++) await x.look(next, MIN);
    expect([says, x.alarms.raised, x.told.length]).toEqual([says, [], 2]);
    expect(x.told.join() + x.logs.join()).not.toMatch(/zebra|den_t/i);
  }
}, 60_000);

test("one bad line costs itself, and Cain is told its place, not its words", async () => {
  const x = await setup(JSON.stringify({ ...LIST, read: [...LIST.read, { k: "gate", name: "Zebra gate", kind: "door" }] })), d = await x.add(A);
  x.say(); await x.look(x.page, 15 * MIN);
  expect([(await x.open(d)).reads.length, x.told.length, x.told.join()]).toEqual([2, 1, expect.not.stringMatching(/zebra|gate/i)]);
});

test("the copy of the list: one that is broken is replaced, and one that can't be kept is said once and tried again", async () => {
  // What it keeps is what was checked: a line left out, and a field nothing reads, stay in the record alone.
  const x = await setup(null); x.s.keeps = false; x.s.text = JSON.stringify({ ...LIST, note: "zebra note", read: [{ ...LIST.read[0], why: "zebra why" }, { k: "gate", name: "Zebra gate", kind: "door" }, LIST.read[1]] }, null, 1);
  for (let i = 0; i < 5; i++) await x.look(x.page, MIN);
  expect([x.logs.filter((l) => l.includes("can't be kept for a restart")).length, readHouse(x.copy)]).toEqual([1, NONE]);
  x.s.keeps = true; await x.look(x.page, MIN);
  expect(readFileSync(x.copy, "utf8")).toBe(JSON.stringify(LIST));
  writeFileSync(x.copy, "{zebra");
  const next = x.make(); await x.look(next);
  expect(readFileSync(x.copy, "utf8")).toBe(JSON.stringify(LIST));
  // A copy that is there and broken still says it was set up once.
  writeFileSync(x.copy, "{zebra"); x.s.text = null;
  const last = x.make(); for (let i = 0; i < 25; i++) await x.look(last, MIN);
  expect(x.alarms.raised).toEqual([HOUSE_BROKEN]);
  mkdirSync(join(x.dir, "there"));
  expect([readHouse(join(x.dir, "gone")), readHouse(join(x.dir, "there")) !== NONE]).toEqual([NONE, true]);
});

test("a lasting error of its own is logged at the second look and told to him after 20 minutes, and ends when a look works", async () => {
  const x = await setup(); await x.add(A); x.say(); await x.look(x.page, 15 * MIN);
  x.s.broken = true;
  for (const _ of minutes(50)) await x.look(x.page, MIN);
  expect([x.alarms.raised, x.logs]).toEqual([[HOUSE_BROKEN], [expect.stringContaining("an error of its own")]]);
  const { cleared } = x.alarms;
  x.s.broken = false; await x.look(x.page, MIN);
  expect(x.alarms.cleared).toBe(cleared + 1);
  expect(x.logs.join() + x.told.join()).not.toMatch(/zebra/);
});

test("a removed device is out at once and said whatever else stands; an update that is late waits 30 minutes, and for an outage already told", async () => {
  const x = await setup(); await x.add(A); const gone = await x.add(B);
  x.say(); await x.look(x.page, 15 * MIN);
  x.store.saveDevices(x.store.devices().filter((d) => d.id !== B)); x.site.refresh(); await x.idle();
  await expect(x.open(gone)).rejects.toThrow();
  x.s.down = 500; x.say(); await x.look(x.page, 15 * MIN);
  await x.fire(x.page); expect(x.alarms.raised).toEqual([]);
  x.s.now += 31 * MIN; x.s.hush = true; await x.fire(x.page); expect(x.alarms.raised).toEqual([]);
  x.s.hush = false; await x.fire(x.page); expect([x.alarms.raised, x.page.stands(), x.page.down()]).toEqual([[HOUSE_LATE], true, false]);
  x.s.down = 0; x.s.now += MIN; await x.fire(x.page); await x.idle();
  expect(x.alarms.cleared).toBeGreaterThan(0);
  x.s.down = 500; x.s.hush = true;
  x.store.saveDevices([]); x.site.refresh(); await x.idle();
  expect(x.alarms.raised).toEqual([HOUSE_LATE, HOUSE_REMOVED]);
});

test("one outage of the site for his calendar and this page: this one waits while the calendar's alarm says it, in either order each is said once, and a removal never waits", async () => {
  const x = await setup(); await x.add(A); await x.add(B); x.say(); await x.look(x.page, 15 * MIN);
  const day = (now: number) => { const made = iso(now), date = made.slice(0, 10); expect(x.calendar.take(JSON.stringify({ v: 1, made, tz: "UTC", from: date, to: date, read: { me: null, family: null, work: null }, events: [], work: [] })).status).toBe(200); return x.calendar.send(); };
  const boxes = Object.fromEntries(x.store.devices().map((v) => [v.id, v.box as string])); x.calendar.devices(boxes); await day(x.s.now);
  const wait = async (n: number) => { for (let i = 0; i < n; i += 5) { x.s.now += 5 * MIN; x.say(); await x.look(); await x.fire(); } };
  const all = () => [x.days.raised.length, x.alarms.raised];
  // The calendar's first: this page's is held until the site answers for the calendar, then said if it is still so.
  x.s.cal = x.s.down = 530; await day(x.s.now + MIN);
  await wait(60); expect([all(), x.days.raised, x.calendar.down()]).toEqual([[1, []], [LATE], true]);
  x.s.cal = 0; await wait(5); expect([all(), x.calendar.down()]).toEqual([[1, [HOUSE_LATE]], false]);
  x.s.down = 0; await wait(20); expect([x.page.stands(), x.calendar.stands()]).toEqual([false, false]);
  // This page's first, with nothing of the calendar's to send; the calendar's comes when it has.
  x.s.cal = x.s.down = 530; await wait(50); expect(all()).toEqual([1, [HOUSE_LATE, HOUSE_LATE]]);
  await day(x.s.now); await wait(60); expect(all()).toEqual([2, [HOUSE_LATE, HOUSE_LATE]]);
  const cleared = [x.days.cleared, x.alarms.cleared];
  x.s.cal = x.s.down = 0; await wait(5); expect([x.days.cleared, x.alarms.cleared]).toEqual(cleared.map((n) => n + 1));
  // A device goes while the calendar's alarm says the site is down.
  x.s.cal = x.s.down = 530; await day(x.s.now); await wait(15); expect([x.calendar.down(), all()]).toEqual([true, [3, [HOUSE_LATE, HOUSE_LATE]]]);
  x.store.saveDevices(x.store.devices().filter((v) => v.id !== B)); x.site.refresh(); await x.idle();
  expect(x.alarms.raised).toEqual([HOUSE_LATE, HOUSE_LATE, HOUSE_REMOVED]);
}, 30_000);

test("a fault at the start takes neither the link nor the page down, and the port is tried again until it opens", () => {
  const failed: string[] = [], fails = (what: string) => () => { failed.push(what); throw new Error("zebra"); };
  expect(startHouse(() => { throw new Error("zebra"); }, fails("log"), fails("alarm"), fails("line"))).toBeUndefined();
  expect(failed).toEqual(["log", "alarm", "line"]);
  const logs: string[] = [], did: string[] = [], s = { door: false, open: false, key: false, no: false };
  const page = { look: (shut: string, refused: number | null) => void did.push(shut || (refused === null ? "look" : `refused ${refused}`)) } as unknown as SiteHouse, door = { report: () => void did.push("report"), keyed: () => s.key, refusedAt: () => (s.no ? 7 : null) } as unknown as HouseIn;
  const tick = houseTick(page, () => { if (!s.door) throw new Error("zebra"); return door; }, () => { if (!s.open) throw new Error("zebra"); did.push("open"); }, (l) => void logs.push(l));
  tick(); tick(); s.door = true; tick(); s.open = true; tick(); s.key = true; tick(); s.no = true; tick();
  expect(did).toEqual([SHUT, SHUT, SHUT, "open", "report", SHUT, "report", "look", "report", "refused 7"]);
  expect(logs).toEqual(["the port his home's readings come to can't be opened. It is tried again each minute"]);
  houseTick(undefined, () => { throw new Error("zebra"); }, () => 0, () => { throw new Error("zebra"); })();
});

test("the post the App's documentation shows is one it takes, each reading from the device its kind says", () => {
  const shown = read("DOCS.md").match(/`(\{"v": 2, "at": "[^`]*)`/)![1], p = postOf(shown, NOW) as Post;
  expect([p.at, p.odd, p.wild, p.past!.get("den_t")!.day.length, p.past!.get("den_t")!.m5, [...p.read].map(([k, r]) => [k, r.val, r.said, r.at < p.at])]).toEqual([NOW, 0, 0, 1, [70.2, null, 70.4], [["den_t", 70.9, true, true], ["attic_u", 68, true, true]]]);
});

test("the App: wired once, no way to the house, no port to the home network, and words that ask nothing of him", () => {
  const main = read("rootfs/opt/cain/link/main.ts"), config = read("config.yaml");
  for (const line of ["readHouse(`${RECORD}/${HOUSE_FILE}`)", "keep: (text) => writeSecret(`${DIR}/house-list.json`, text)", "= startHouse(() => new SiteHouse(", "house: siteHouse", "const tickHouse = houseTick(siteHouse, () => new HouseIn(", "take: (post) => { siteHouse?.take(post); houseQuiet.heard(); } }), openHouse, capLog, houseQuiet);", "steady: () => performance.now(), tell:", "readNoFollow(p, 256), capLog, (line) => link.relayLine(line))", "setInterval(tickHouse, LOOK_MS)", "hush: () => siteLife.down() || siteCalendar.down()",
    '() => raiseAlarm(HOUSE_BROKEN, capLog, "site-house"), () => link.relayLine(houseLine(HOUSE_BROKEN)));',
    'raiseAlarm(cause, capLog, "site-house")', 'clearAlarm(capLog, "sitehouse")'])
    expect([line, main.split(line).length]).toEqual([line, 2]);
  expect(config).toMatch(/^homeassistant_api: false$/m);
  expect(config).toMatch(/^hassio_api: false$/m);
  expect(config).not.toMatch(/^ports:|8101|house/m);
  // The new code calls nobody: what goes out goes by the calendar's own sender.
  for (const f of ["house-in", "house", "house-quiet"]) expect(read(`rootfs/opt/cain/link/${f}.ts`)).not.toMatch(/fetch\(|SUPERVISOR|http:|https:|spawn|exec\(/);
  const text = (...a: string[]) => Bun.spawnSync(["bash", join(import.meta.dir, "../rootfs/opt/cain/notice.sh"), "text", ...a]).stdout.toString();
  for (const cause of [HOUSE_LATE, HOUSE_REMOVED, HOUSE_UNSURE, HOUSE_BROKEN, HOUSE_BLANK])
    expect(text("site-house", cause)).toBe(`Your site's home readings aren't updating\nIt still shows them as of its last update (${cause}). The App keeps trying, and you hear once it works again.\n`);
  expect(HOUSE.path).toBe("/readings");
});

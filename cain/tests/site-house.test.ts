// His home's readings on his site, the link's side: what goes up and is said when it stops (link/house.ts and its seams in
// link/site.ts, link/main.ts and notice.sh). The way in and what is kept are house-in.test.ts's. The site's end is the
// Worker's own code; made-up values only.
import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOUSE, type HouseParcel, openHouse as unseal } from "../rootfs/opt/cain/surface/shared/house";
import { makeBoxPair, rawOf } from "../rootfs/opt/cain/surface/shared/talk";
import { HOUSE_BROKEN, HOUSE_LATE, HOUSE_REMOVED, HOUSE_UNSURE, houseTick, NO_MATCH, NO_WORD, NONE, NOT_KEPT, quietLine, readHouse, SiteHouse, startHouse } from "../rootfs/opt/cain/link/house";
import { type HouseIn, type Post, postOf } from "../rootfs/opt/cain/link/house-in";
import { HouseStore } from "../rootfs/opt/cain/link/house-store";
import { SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { keyIdOf } from "../rootfs/opt/cain/feed/side";
import { HOUSE as WORKER_HOUSE } from "../../surface/shared/house";
import { parcelFetch, readUpload } from "../../surface/worker/src/calendar";
import { rig } from "./link-rig";

const NOW = Date.parse("2027-01-05T14:00:00Z"), MIN = 60_000;
const A = "a".repeat(16), B = "b".repeat(16);
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");
const file = (p: string) => { try { return readFileSync(p); } catch { return "missing"; } };
const LIST = { v: 1, tz: "America/New_York", read: [{ k: "den_t", name: "Zebra den", room: "Den", kind: "temp", low: 66, high: 74 }, { k: "attic_u", name: "Quagga unit", kind: "unit" }] };
// What Home Assistant says each comes from.
const FROM: Record<string, object> = { temp: { dom: "sensor", cls: "temperature", unit: "\u00b0F" }, humid: { dom: "sensor", cls: "humidity", unit: "%" }, power: { dom: "sensor", cls: "power", unit: "W" }, energy: { dom: "sensor", cls: "energy", unit: "kWh" }, unit: { dom: "climate", cls: null, unit: null } };
const post = (...r: [string, string, number | null, string?][]): Post => {
  const p = postOf(JSON.stringify({ v: 1, at: iso(NOW), read: r.map(([k, kind, val, state]) => ({ k, kind, val, at: iso(NOW), ...FROM[kind], ...(state ? { state } : {}) })) }), NOW);
  if (typeof p === "string") throw new Error(p);
  return p;
};
async function setup(text: string | null = JSON.stringify(LIST)) {
  const r = rig(), dir = mkdtempSync(join(tmpdir(), "cain-house-")), store = new SiteStore(dir);
  const logs: string[] = [], told: string[] = [], alarms = { raised: [] as string[], cleared: 0, quiet: [] as string[], quietOver: 0 };
  const pair = generateKeyPairSync("ed25519"), pem = pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const list = [{ id: keyIdOf(pem), raw: new Uint8Array(pair.publicKey.export({ type: "spki", format: "der" }).subarray(-32)), retired: false }];
  const kept = new Map<string, unknown>();
  const state = { storage: { get: async (k: string) => kept.get(k), put: async (k: string, v: unknown) => void kept.set(k, v), delete: async (k: string) => kept.delete(k) }, blockConcurrencyWhile: <T,>(f: () => Promise<T>) => f() };
  const s = { now: NOW, text, no: NONE, keeps: true, fails: false, key: true, down: 0, hush: false, held: null as HouseParcel | null, sizes: [] as number[], puts: 0 };
  let timers: (() => void)[] = [];
  const fetch = async (url: any, init: any) => {
    const path = new URL(String(url)).pathname;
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
  const history = new HouseStore(join(dir, "house.json"), file, (l) => void logs.push(l));
  const copy = join(dir, "house-list.json");
  const make = () => new SiteHouse({ ...base, host: "ingest.example.com", key: async () => store.talk.key(store.talkLive()),
    store: { calendarFor: () => store.houseFor(), saveCalendarFor: (k) => store.saveHouseFor(k) },
    signer: () => ({ key_id: keyIdOf(pem), sign: (b) => sign(null, b, createPrivateKey(pem)).toString("base64") }),
    read: () => (s.text === null ? s.no : Buffer.from(s.text)), copy: () => readHouse(copy), keep: (t) => { if (!s.keeps) throw new Error("zebra"); writeFileSync(copy, t); }, history, tell: (l) => void told.push(l), hush: () => s.hush, quiet: (c) => void alarms.quiet.push(c), clearQuiet: () => void alarms.quietOver++,
    alarm: (c) => void alarms.raised.push(c), clearAlarm: () => void alarms.cleared++, later: (run) => { timers.push(run); return () => { timers = timers.filter((x) => x !== run); }; } });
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
  const from = page.take.bind(page);
  // Each post is as of the moment it is taken.
  const fresh = (take: (p: Post) => void) => (p: Post) => take({ ...p, at: s.now, read: new Map([...p.read].map(([k, h]) => [k, { ...h, at: s.now }])) });
  page.take = fresh(from);
  const idle = async (l = page) => { for (let i = 0; i < 3; i++) await l.send(); };
  const look = async (l = page, ms = 0) => { s.now += ms; l.look(); await idle(l); };
  const fire = async (l = page) => { const due = timers; timers = []; for (const run of due) run(); await idle(l); };
  const open = async (d: { id: string; box: CryptoKeyPair }) => { const o = await unseal(d.box.privateKey, (await store.talk.key(false))!.inbox, d.id, s.held!); if (typeof o === "string") throw new Error(o); return o; };
  page.look();                                                // as the link does before its port can take one
  return { s, dir, copy, fresh, logs, told, alarms, store, page, site, answers, make, history, add, idle, look, fire, open };
}
const show = (...r: Parameters<typeof post>) => post(...(r.length ? r : [["den_t", "temp", 70] as [string, string, number]]));

test("what was heard goes up sealed for each added device, named by the record, one size whatever it holds, and no name or reading is in the log", async () => {
  const x = await setup(), one = await x.add(A), two = await x.add(B);
  await x.look(x.page, 16 * MIN);
  x.s.now += 15 * MIN; x.page.take(show(["den_t", "temp", 70.6], ["zebra", "temp", 60]));
  await x.look();
  for (const d of [one, two]) {
    const got = await x.open(d);
    expect([got.heard, got.reads.map((r) => [r.name, r.room, r.val, r.silent])]).toEqual([iso(x.s.now), [["Zebra den", "Den", 70.6, undefined], ["Quagga unit", undefined, null, true]]]);
  }
  x.s.now += 15 * MIN; x.page.take(show(["den_t", "temp", -3], ["attic_u", "unit", 68, "heating"])); await x.look();
  await x.look(x.page, 60 * MIN);
  expect([x.s.sizes.length, new Set(x.s.sizes).size]).toEqual([4, 1]);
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
  await run(x.page, 50, (m) => { if (m % 5 === 0) x.page.take(show(["den_t", "temp", 70 + (m % 7)])); });
  x.s.text = JSON.stringify({ ...LIST, read: LIST.read.slice(0, 1) });
  await run(x.page, 80, (m) => { if (m < 20) x.page.take(show()); });
  const next = x.make(), take = x.fresh(next.take.bind(next));
  x.answers(next).refresh();
  await run(next, 25, () => take(show()));
  expect(when).toEqual(["14:15", "14:30", "14:45", "15:00", "15:15", "15:30", "15:45", "16:00", "16:15", "16:30"]);
}, 60_000);

test("nothing for 30 minutes: every reading silent, one alarm for the whole house, over with the next reading on the list", async () => {
  const x = await setup(), d = await x.add(A);
  await x.look(x.page, 45 * MIN);
  expect(x.alarms.quiet).toEqual([]);                          // never heard: nothing has stopped
  x.page.take(show(["den_t", "temp", 70], ["attic_u", "unit", 68, "heating"])); await x.look(x.page, MIN);
  const last = iso(x.s.now - MIN);
  await x.look(x.page, 14 * MIN); await x.look(x.page, 14 * MIN);
  expect([x.alarms.quiet, (await x.open(d)).reads.map((r) => r.silent)]).toEqual([[], [undefined, undefined]]);
  for (let i = 0; i < 16; i++) await x.look(x.page, MIN);
  expect(x.alarms.quiet).toEqual(["the last came Jan 5, 9:45 AM"]);
  const got = await x.open(d);
  expect([got.heard, got.reads.map((r) => [r.val, r.state, r.at, r.silent])]).toEqual([last, [[null, undefined, last, true], [null, undefined, last, true]]]);
  const over = x.alarms.quietOver;
  x.page.take(show()); x.page.take(show());
  expect(x.alarms.quietOver).toBe(over + 1);
  expect(x.alarms.raised).toEqual([]);
});

test("one sensor gone quiet in a house that is heard shows as silent, with no alarm", async () => {
  const x = await setup(), d = await x.add(A), old = NOW;
  for (let n = 0; n <= 13 * 4; n++) {
    const p = show(["den_t", "temp", 70], ["attic_u", "unit", 68, "heating"]);
    x.page.take = (y: Post) => SiteHouse.prototype.take.call(x.page, y);
    x.page.take({ ...p, at: x.s.now, read: new Map([["den_t", { ...p.read.get("den_t")!, at: old }], ["attic_u", { ...p.read.get("attic_u")!, at: x.s.now }]]) });
    if (n < 13 * 4) await x.look(x.page, 15 * MIN);
  }
  await x.look(x.page, 15 * MIN);
  expect((await x.open(d)).reads.map((r) => [r.val, r.at, r.silent])).toEqual([[null, iso(old), true], [68, iso(old + 13 * 60 * MIN), undefined]]);
  expect([x.alarms.quiet, x.alarms.raised]).toEqual([[], []]);
});

test("posts that hold nothing on the list aren't the house back: one alarm that says so, ended only by a reading that is", async () => {
  const x = await setup(); await x.add(A);
  const stray = () => x.page.take(show(["zebra", "temp", 60], ["den_t", "humid", 40]));
  const go = async (minutes: number, each: () => void) => { for (let m = 0; m < minutes; m += 5) { each(); await x.look(x.page, 5 * MIN); } };
  // From the start, with nothing on the list ever heard.
  await go(25, stray); expect(x.alarms.quiet).toEqual([]);
  await go(60, stray); expect([x.alarms.quiet, x.alarms.quietOver]).toEqual([[NO_MATCH], 0]);
  x.page.take(show()); expect(x.alarms.quietOver).toBe(1);
  // And once it was.
  await go(120, stray); expect([x.alarms.quiet, x.alarms.quietOver]).toEqual([[NO_MATCH, NO_MATCH], 1]);
  x.page.take(show()); expect(x.alarms.quietOver).toBe(2);
  // Strays that stop too: the last on the list is what counts.
  stray(); await x.look(x.page, 31 * MIN);
  expect(x.alarms.quiet.at(-1)).toMatch(/^the last came Jan 5, /);
  // A list with nothing on it waits for nothing.
  x.s.text = JSON.stringify({ ...LIST, read: [] }); await x.look(x.page, MIN);
  expect([x.alarms.quietOver, (await x.look(x.page, 90 * MIN), x.alarms.quiet.length)]).toEqual([3, 3]);
  expect([x.alarms.raised, x.told]).toEqual([[], []]);
});

test("after a restart it listens 30 minutes before the alarm says the house is silent, and no quarter hour is left out meanwhile", async () => {
  const x = await setup(); await x.add(A);
  x.page.take(show()); await x.look(x.page, 15 * MIN);
  x.s.now += 3 * 60 * MIN;
  const puts = x.s.puts, next = x.make();
  x.answers(next).refresh();
  await x.look(next); await x.look(next, 15 * MIN);
  expect([x.alarms.quiet, x.s.puts]).toEqual([[], puts + 1]);
  await x.look(next, 14 * MIN); expect(x.alarms.quiet).toEqual([]);
  await x.look(next, MIN);
  expect([x.alarms.quiet.length, x.s.puts]).toEqual([1, puts + 2]);
});

test("a house that sends only readings with nothing in them is silent: one alarm that says so, ended by the first with a value", async () => {
  const x = await setup(), d = await x.add(A), empty = () => x.page.take(show(["den_t", "temp", null], ["attic_u", "unit", null]));
  x.page.take(show(["den_t", "temp", 70], ["attic_u", "unit", 68, "heating"])); await x.look();
  const last = x.s.now, over = x.alarms.quietOver;
  for (let i = 0; i < 90; i++) { x.s.now += MIN; empty(); await x.look(); }
  expect([x.alarms.quiet, x.alarms.quietOver, x.history.heard(x.s.now)]).toEqual([[NO_WORD], over, last]);
  const got = await x.open(d);
  expect([got.heard, got.reads.map((r) => r.silent)]).toEqual([iso(last), [true, true]]);
  expect([quietLine(NO_WORD), x.logs.some((l) => l.includes("aren't on the record's list"))]).toEqual([expect.stringContaining("It does send"), false]);
  x.page.take(show()); expect(x.alarms.quietOver).toBe(over + 1);
});

test("a post that can't be taken in is still a house that sends, even one never heard; what came before there was a list isn't", async () => {
  const x = await setup(); x.history.take = () => { throw new Error("zebra"); };
  for (let i = 0; i < 40; i++) { x.s.now += MIN; expect(() => x.page.take(show())).toThrow(); await x.look(); }
  expect([x.alarms.quiet, quietLine(NOT_KEPT)]).toEqual([[NOT_KEPT], expect.stringContaining("It does send")]);
  const y = await setup(null);
  for (let i = 0; i < 40; i++) { y.page.take(show()); await y.look(y.page, MIN); }
  y.s.text = JSON.stringify(LIST); await y.look(y.page, MIN); await y.look(y.page, MIN);
  expect(y.alarms.quiet).toEqual([]);
});

test("the site's alarm from before a restart: a good look ends it once when the site holds nothing, else the next update does", async () => {
  // Never set up: nothing will ever go up to end it.
  const x = await setup(null); expect(x.alarms.cleared).toBe(1);
  for (let i = 0; i < 30; i++) await x.look(x.page, MIN);
  expect([x.alarms.cleared, x.s.puts]).toEqual([1, 0]);
  // Something is there, perhaps for a device since removed: a look proves nothing of that.
  const y = await setup(); await y.add(A); y.page.take(show()); await y.look(y.page, 15 * MIN);
  const next = y.make(), before = y.alarms.cleared; y.answers(next).refresh();
  await y.look(next); await y.look(next, MIN); expect(y.alarms.cleared).toBe(before);
  await y.look(next, 15 * MIN); expect(y.alarms.cleared).toBe(before + 1);
  await y.look(next, 15 * MIN); expect(y.alarms.cleared).toBe(before + 1);
});

test("no port or no secret for 20 minutes is the page's own alarm, not the house's, and ends when there is one; never set up stays quiet", async () => {
  const x = await setup(); await x.add(A); x.page.take(show()); await x.look();
  const shut = async (minutes: number) => { for (let i = 0; i < minutes; i++) { x.s.now += MIN; x.page.look(true); await x.idle(); } };
  await shut(20); expect(x.alarms.raised).toEqual([]);
  await shut(60); expect([x.alarms.raised, x.alarms.quiet, x.logs.filter((l) => l.includes("the port or the secret")).length]).toEqual([[HOUSE_BROKEN], [], 1]);
  const cleared = x.alarms.cleared;
  await x.look(x.page, MIN); expect([x.alarms.cleared, x.alarms.quiet]).toEqual([cleared + 1, []]);
  await x.look(x.page, 30 * MIN); expect(x.alarms.quiet).toHaveLength(1);
  const y = await setup(null);
  for (let i = 0; i < 60; i++) { y.s.now += MIN; y.page.look(true); await y.idle(); }
  expect([y.alarms.raised, y.told]).toEqual([[], []]);
});

test("odd devices are told to Cain at most once a day however the count moves, and degrees other than the list's are odd", async () => {
  const x = await setup(JSON.stringify({ ...LIST, deg: "C" })), odd = (n: number) => { const p = show(["attic_u", "unit", 68]); p.odd = n; x.page.take(p); };
  await x.look();
  for (let i = 0; i < 20; i++) { x.s.now += MIN; odd(i % 3); }
  expect(x.told).toHaveLength(1);
  x.s.now += 24 * 60 * MIN; odd(1); expect(x.told).toHaveLength(1);       // as told already
  odd(3); expect(x.told).toHaveLength(2);
  const d = await x.add(A); x.s.now += 24 * 60 * MIN;
  x.page.take(show(["den_t", "temp", 70], ["attic_u", "unit", 68])); await x.look();
  expect([(await x.open(d)).reads.map((r) => r.val), x.told.length, x.told.at(-1)!.startsWith("1 of the readings")]).toEqual([[null, 68], 3, true]);
  x.s.text = JSON.stringify({ ...LIST, deg: "F" }); await x.look(x.page, 15 * MIN);
  x.page.take(show()); await x.look(x.page, 15 * MIN);
  expect((await x.open(d)).reads[0].val).toBe(70);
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
  for (let i = 0; i < 30; i++) { z.page.take(show()); await z.look(z.page, MIN); }
  expect([z.told.length, z.alarms.raised, z.history.heard(z.s.now)]).toEqual([1, [HOUSE_BROKEN], null]);
});

test("the last whole list stands through a missing, broken or all-wrong one, over a restart too, and Cain is told once", async () => {
  const bad = { ...LIST.read[0], kind: "door" };
  for (const [text, no, says] of [[null, NONE, "there is none"], [null, "too large", "too large"], ["{zebra", "", "not JSON"], ["[]", "", "not a list of readings"], [JSON.stringify({ ...LIST, read: [bad, { zebra: 1 }] }), "", "nothing in it can be used: read[0]: kind"]] as const) {
    const x = await setup(), d = await x.add(A);
    x.page.take(show()); await x.look();
    x.s.text = text; x.s.no = no;
    await x.look(x.page, MIN); expect(x.told).toEqual([]);
    await x.look(x.page, MIN); await x.look(x.page, MIN);
    expect([says, x.told.length, x.told[0].includes("go on by the last list that was whole"), x.told[0].includes(says)]).toEqual([says, 1, true, true]);
    const next = x.make(), take = x.fresh(next.take.bind(next));
    x.answers(next).refresh();
    take(show(["den_t", "temp", 72])); await x.look(next, 13 * MIN);
    expect([says, (await x.open(d)).reads.map((r) => [r.name, r.val])]).toEqual([says, [["Zebra den", 72], ["Quagga unit", null]]]);
    // The house's own alarm works on: this list is still what it waits for.
    for (let i = 0; i < 40; i++) await x.look(next, MIN);
    expect([says, x.alarms.quiet.length, x.alarms.raised, x.told.length]).toEqual([says, 1, [], 2]);
    expect(x.told.join() + x.logs.join()).not.toMatch(/zebra|den_t/i);
  }
}, 60_000);

test("one bad line costs itself, and Cain is told its place, not its words", async () => {
  const x = await setup(JSON.stringify({ ...LIST, read: [...LIST.read, { k: "gate", name: "Zebra gate", kind: "door" }] })), d = await x.add(A);
  x.page.take(show()); await x.look(x.page, 15 * MIN);
  expect([(await x.open(d)).reads.length, x.told.length, x.told.join()]).toEqual([2, 1, expect.not.stringMatching(/zebra|gate/i)]);
});

test("the copy of the list: one that is broken is replaced, and one that can't be kept is said once and tried again", async () => {
  const x = await setup(null); x.s.keeps = false; x.s.text = JSON.stringify(LIST);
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

test("a lasting error of its own is told to Cain at the second look and to him after 20 minutes, and ends when a look works", async () => {
  for (const at of ["heard", "house"] as const) {
    const x = await setup(), d = await x.add(A), real = x.history[at].bind(x.history) as any;
    x.page.take(show()); await x.look();
    x.s.now += 14 * MIN;
    (x.history as any)[at] = () => { throw new Error("zebra 70"); };
    await x.look(x.page, MIN); expect(x.told).toEqual([]);
    await x.look(x.page, MIN); expect(x.told).toHaveLength(1);
    (x.history as any)[at] = real; x.s.text = `${JSON.stringify(LIST)} `; await x.look(x.page, MIN);
    expect((await x.open(d)).reads[0].val).toBe(70);
    (x.history as any)[at] = () => { throw new Error("zebra 70"); };
    for (let i = 0; i < 50; i++) await x.look(x.page, MIN);
    expect([at, x.alarms.raised, x.told.length]).toEqual([at, [HOUSE_BROKEN], 2]);
    const cleared = x.alarms.cleared;
    (x.history as any)[at] = real; await x.look(x.page, MIN);
    expect([at, x.alarms.cleared]).toEqual([at, cleared + 1]);
    expect(x.logs.join() + x.told.join()).not.toMatch(/zebra/);
  }
});

test("a removed device is out at once and said whatever else stands; an update that is late waits 30 minutes, and for an outage already told", async () => {
  const x = await setup(); await x.add(A); const gone = await x.add(B);
  x.page.take(show()); await x.look(x.page, 15 * MIN);
  x.store.saveDevices(x.store.devices().filter((d) => d.id !== B)); x.site.refresh(); await x.idle();
  await expect(x.open(gone)).rejects.toThrow();
  x.s.down = 500; x.page.take(show()); await x.look(x.page, 15 * MIN);
  await x.fire(x.page); expect(x.alarms.raised).toEqual([]);
  x.s.now += 31 * MIN; x.s.hush = true; await x.fire(x.page); expect(x.alarms.raised).toEqual([]);
  x.s.hush = false; await x.fire(x.page); expect([x.alarms.raised, x.page.stands(), x.page.down()]).toEqual([[HOUSE_LATE], true, false]);
  x.s.down = 0; x.s.now += MIN; await x.fire(x.page); await x.idle();
  expect(x.alarms.cleared).toBeGreaterThan(0);
  x.s.down = 500; x.s.hush = true;
  x.store.saveDevices([]); x.site.refresh(); await x.idle();
  expect(x.alarms.raised).toEqual([HOUSE_LATE, HOUSE_REMOVED]);
});

test("a fault at the start takes neither the link nor the page down, and the port is tried again until it opens", () => {
  const failed: string[] = [], fails = (what: string) => () => { failed.push(what); throw new Error("zebra"); };
  expect(startHouse(() => { throw new Error("zebra"); }, fails("log"), fails("alarm"), fails("line"))).toBeUndefined();
  expect(failed).toEqual(["log", "alarm", "line"]);
  const logs: string[] = [], did: string[] = [], s = { door: false, open: false, key: false };
  const page = { look: (shut: boolean) => void did.push(shut ? "shut" : "look") } as unknown as SiteHouse, door = { report: () => void did.push("report"), keyed: () => s.key } as unknown as HouseIn;
  const tick = houseTick(page, () => { if (!s.door) throw new Error("zebra"); return door; }, () => { if (!s.open) throw new Error("zebra"); did.push("open"); }, (l) => void logs.push(l));
  tick(); tick(); s.door = true; tick(); s.open = true; tick(); s.key = true; tick();
  expect(did).toEqual(["shut", "shut", "shut", "open", "report", "shut", "report", "look"]);
  expect(logs).toEqual(["the port his home's readings come to can't be opened. It is tried again each minute"]);
  houseTick(undefined, () => { throw new Error("zebra"); }, () => 0, () => { throw new Error("zebra"); })();
});

test("at a stop what came since the last save is kept", async () => {
  const x = await setup(); await x.look();
  x.page.take(show()); x.s.now += MIN; x.page.take(show(["den_t", "temp", 74]));
  x.page.flush();
  expect(readdirSync(x.dir)).toContain("house.json");
  expect(new HouseStore(join(x.dir, "house.json"), file, () => {}).house({ ...LIST } as any, x.s.now, iso(x.s.now), false).reads[0].val).toBe(74);
  // The next start goes on from there, so the last post isn't taken twice.
  expect(x.page.taken()).toBe(x.s.now);
});

test("the post the App's documentation shows is one it takes, each reading from the device its kind says", () => {
  const shown = read("DOCS.md").match(/`(\{"v": 1, "at": "[^`]*)`/)![1], p = postOf(shown, NOW) as Post;
  expect([p.at, p.odd, p.wild, [...p.read].map(([k, r]) => [k, r.val, r.said, r.at < p.at])]).toEqual([NOW, 0, 0, [["den_t", 70.9, true, true], ["attic_u", 68, true, true]]]);
});

test("the App: wired once, no way to the house, no port to the home network, and words that ask nothing of him", () => {
  const main = read("rootfs/opt/cain/link/main.ts"), config = read("config.yaml");
  for (const line of ["readHouse(`${RECORD}/${HOUSE_FILE}`)", "keep: (text) => writeSecret(`${DIR}/house-list.json`, text)", "= startHouse(() => new SiteHouse(", "house: siteHouse", "const tickHouse = houseTick(siteHouse, () => new HouseIn(", "since: siteHouse?.taken() ?? null }), openHouse, capLog);", "setInterval(tickHouse, LOOK_MS)", "try { siteHouse?.flush(); } catch", "hush: () => siteLife.down() || siteCalendar.down()",
    '() => raiseAlarm(HOUSE_BROKEN, capLog, "site-house"), () => link.relayLine(houseLine(HOUSE_BROKEN)));',
    'raiseAlarm(cause, capLog, "site-house")', 'clearAlarm(capLog, "sitehouse")', 'raiseAlarm(cause, capLog, "house-list")', 'clearAlarm(capLog, "houselist")'])
    expect([line, main.split(line).length]).toEqual([line, 2]);
  expect(config).toMatch(/^homeassistant_api: false$/m);
  expect(config).toMatch(/^hassio_api: false$/m);
  expect(config).not.toMatch(/^ports:|8101|house/m);
  // The new code calls nobody: what goes out goes by the calendar's own sender.
  for (const f of ["house-in", "house-store", "house"]) expect(read(`rootfs/opt/cain/link/${f}.ts`)).not.toMatch(/fetch\(|SUPERVISOR|http:|https:|spawn|exec\(/);
  const text = (...a: string[]) => Bun.spawnSync(["bash", join(import.meta.dir, "../rootfs/opt/cain/notice.sh"), "text", ...a]).stdout.toString();
  for (const cause of [HOUSE_LATE, HOUSE_REMOVED, HOUSE_UNSURE, HOUSE_BROKEN])
    expect(text("site-house", cause)).toBe(`Your site's home readings aren't updating\nIt still shows them as of its last update (${cause}). The App keeps trying, and you hear once it works again.\n`);
  expect(text("house-list", "the last came Jan 5, 9:40 AM")).toBe("Your home's readings have stopped\nNone on your site's list have come from Home Assistant for 30 minutes (the last came Jan 5, 9:40 AM). Your site shows each one's last time instead. The App only listens, so it can't tell why. You hear once they come again.\n");
  expect(text("house-list", NO_MATCH)).toContain("for 30 minutes (what it sends isn't on the list of readings). Your site");
  expect(HOUSE.path).toBe("/readings");
});

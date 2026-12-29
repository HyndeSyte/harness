// His home's readings on his site, the link's side: what goes up and is said when it stops (link/house.ts and its seams in
// link/site.ts, link/main.ts and notice.sh). The way in and what is kept are house-in.test.ts's. The site's end is the
// Worker's own code; made-up values only.
import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOUSE, type HouseParcel, openHouse as unseal } from "../rootfs/opt/cain/surface/shared/house";
import { makeBoxPair, rawOf } from "../rootfs/opt/cain/surface/shared/talk";
import { HOUSE_LATE, HOUSE_REMOVED, HOUSE_UNSURE, SiteHouse } from "../rootfs/opt/cain/link/house";
import { type Post, postOf } from "../rootfs/opt/cain/link/house-in";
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
const post = (...r: [string, string, number | null, string?][]): Post => {
  const p = postOf(JSON.stringify({ v: 1, at: iso(NOW), read: r.map(([k, kind, val, state]) => ({ k, kind, val, ...(state ? { state } : {}) })) }), NOW);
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
  const s = { now: NOW, text, key: true, down: 0, hush: false, held: null as HouseParcel | null, sizes: [] as number[], puts: 0 };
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
  const make = () => new SiteHouse({ ...base, host: "ingest.example.com", key: async () => store.talk.key(store.talkLive()),
    store: { calendarFor: () => store.houseFor(), saveCalendarFor: (k) => store.saveHouseFor(k) },
    signer: () => ({ key_id: keyIdOf(pem), sign: (b) => sign(null, b, createPrivateKey(pem)).toString("base64") }),
    read: () => s.text, history, tell: (l) => void told.push(l), hush: () => s.hush, quiet: (c) => void alarms.quiet.push(c), clearQuiet: () => void alarms.quietOver++,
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
  const idle = async (l = page) => { for (let i = 0; i < 3; i++) await l.send(); };
  const look = async (l = page, ms = 0) => { s.now += ms; l.look(); await idle(l); };
  const fire = async (l = page) => { const due = timers; timers = []; for (const run of due) run(); await idle(l); };
  const open = async (d: { id: string; box: CryptoKeyPair }) => { const o = await unseal(d.box.privateKey, (await store.talk.key(false))!.inbox, d.id, s.held!); if (typeof o === "string") throw new Error(o); return o; };
  return { s, logs, told, alarms, store, page, site, answers, make, history, add, idle, look, fire, open };
}
const show = (...r: Parameters<typeof post>) => post(...(r.length ? r : [["den_t", "temp", 70] as [string, string, number]]));

test("what was heard goes up sealed for each added device, named by the record, and no name or reading is in the log", async () => {
  const x = await setup(), one = await x.add(A), two = await x.add(B);
  await x.look(); x.s.now += 16 * MIN;
  x.page.take(show(["den_t", "temp", 70.6], ["zebra", "temp", 60]));
  await x.look();
  for (const d of [one, two]) {
    const got = await x.open(d);
    expect([got.heard, got.reads.map((r) => [r.name, r.room, r.val, r.silent])]).toEqual([iso(x.s.now), [["Zebra den", "Den", 70.6, undefined], ["Quagga unit", undefined, null, true]]]);
  }
  expect(JSON.stringify(x.s.held)).not.toMatch(/zebra|quagga|den_t|70\.6/i);
  expect(x.logs.join("\n") + x.told.join("\n")).not.toMatch(/zebra|quagga|den_t|70\.6/i);
  expect(x.logs.join("\n")).toContain("1 of the readings sent aren't on the record's list");
});

test("it goes at most each 15 minutes, only when something was heard since, and not at all while the house stays silent", async () => {
  const x = await setup(); await x.add(A);
  x.page.take(show()); await x.look();
  const first = x.s.puts;
  for (let m = 1; m <= 60; m++) { x.s.now += MIN; if (m % 5 === 0) x.page.take(show(["den_t", "temp", 70 + m / 10])); await x.look(); }
  expect(x.s.puts - first).toBe(4);
  for (let m = 1; m <= 45; m++) await x.look(x.page, MIN);
  const quiet = x.s.puts;
  for (let m = 1; m <= 120; m++) await x.look(x.page, MIN);
  expect(x.s.puts).toBe(quiet);
  // A restart doesn't start the 15 minutes over.
  x.page.take(show()); await x.look();
  const after = x.s.puts, next = x.make();
  x.answers(next).refresh();
  next.take(show()); await x.look(next, MIN);
  expect(x.s.puts).toBe(after);
}, 60_000);

test("nothing for 30 minutes: every reading silent, one alarm for the whole house, over with the next post", async () => {
  const x = await setup(), d = await x.add(A);
  await x.look(x.page, 40 * MIN);
  expect(x.alarms.quiet).toEqual([]);                          // never heard: nothing has stopped
  x.page.take(show(["den_t", "temp", 70], ["attic_u", "unit", 68, "heating"])); await x.look();
  const last = iso(x.s.now);
  await x.look(x.page, 29 * MIN);
  expect([x.alarms.quiet, (await x.open(d)).reads.map((r) => r.silent)]).toEqual([[], [undefined, undefined]]);
  for (let i = 0; i < 16; i++) await x.look(x.page, MIN);     // its 15 minutes hold here too
  expect(x.alarms.quiet).toEqual(["the last came Jan 5, 9:40 AM"]);
  const got = await x.open(d);
  expect([got.heard, got.reads.map((r) => [r.val, r.state, r.at, r.silent])]).toEqual([last, [[null, undefined, last, true], [null, undefined, last, true]]]);
  const over = x.alarms.quietOver;
  x.page.take(show()); x.page.take(show());
  expect(x.alarms.quietOver).toBe(over + 1);
  expect(x.alarms.raised).toEqual([]);
});

test("after a restart it listens 30 minutes before it says the house is silent, to him or to his site", async () => {
  const x = await setup(); await x.add(A);
  x.page.take(show()); await x.look();
  x.s.now += 3 * 60 * MIN;
  const puts = x.s.puts, next = x.make();
  x.answers(next).refresh();
  await x.look(next); await x.look(next, 29 * MIN);
  expect([x.alarms.quiet, x.s.puts]).toEqual([[], puts]);
  await x.look(next, MIN);
  expect([x.alarms.quiet.length, x.s.puts]).toEqual([1, puts + 1]);
});

test("a list that is missing or broken is said at the second look, once, and the last whole one stands", async () => {
  const x = await setup(null), d = await x.add(A);
  x.page.take(show()); await x.look(); await x.look();
  expect([x.told, x.logs.filter((l) => l.includes("none to read")).length, x.history.heard(x.s.now)]).toEqual([[], 1, null]);
  x.s.text = JSON.stringify(LIST); x.page.take(show()); await x.look(x.page, 16 * MIN);
  expect((await x.open(d)).reads[0].val).toBe(70);
  x.s.text = "{zebra";
  await x.look();
  expect(x.told).toEqual([]);
  await x.look(); await x.look();
  expect(x.told).toHaveLength(1);
  x.page.take(show(["den_t", "temp", 72])); await x.look(x.page, 16 * MIN);
  expect((await x.open(d)).reads[0].val).toBe(72);
  // One bad line costs itself, and Cain is told its place, not its words.
  x.s.text = JSON.stringify({ ...LIST, read: [...LIST.read, { k: "gate", name: "Zebra gate", kind: "door" }] });
  await x.look(x.page, 16 * MIN);
  expect([(await x.open(d)).reads.length, x.told.length, x.told.join()]).toEqual([2, 2, expect.not.stringMatching(/zebra|gate/i)]);
});

test("a removed device is out at once, and its own alarm waits for the calendar's and for 30 minutes", async () => {
  const x = await setup(); await x.add(A); const gone = await x.add(B);
  x.page.take(show()); await x.look();
  x.store.saveDevices(x.store.devices().filter((d) => d.id !== B)); x.site.refresh(); await x.idle();
  await expect(x.open(gone)).rejects.toThrow();
  x.s.down = 500; x.s.now += 16 * MIN; x.page.take(show()); await x.look();
  await x.fire(x.page); expect(x.alarms.raised).toEqual([]);
  x.s.now += 31 * MIN; x.s.hush = true; await x.fire(x.page); expect(x.alarms.raised).toEqual([]);
  x.s.hush = false; await x.fire(x.page); expect(x.alarms.raised).toEqual([HOUSE_LATE]);
  x.s.down = 0; x.s.now += MIN; await x.fire(x.page); await x.idle();
  expect(x.alarms.cleared).toBeGreaterThan(0);
});

test("the App: wired once, no way to the house, no port to the home network, and words that ask nothing of him", () => {
  const main = read("rootfs/opt/cain/link/main.ts"), config = read("config.yaml");
  for (const line of ["readNoFollow(`${RECORD}/${HOUSE_FILE}`, HOUSE_FILE_MAX)", "house: siteHouse", "openHouse(houseIn)", "siteHouse.look(); houseIn.report();", "hush: () => siteLife.stands() || siteCalendar.stands()",
    'raiseAlarm(cause, capLog, "site-house")', 'clearAlarm(capLog, "sitehouse")', 'raiseAlarm(cause, capLog, "house-list")', 'clearAlarm(capLog, "houselist")'])
    expect([line, main.split(line).length]).toEqual([line, 2]);
  expect(config).toMatch(/^homeassistant_api: false$/m);
  expect(config).toMatch(/^hassio_api: false$/m);
  expect(config).not.toMatch(/^ports:|8101|house/m);
  // The new code calls nobody: what goes out goes by the calendar's own sender.
  for (const f of ["house-in", "house-store", "house"]) expect(read(`rootfs/opt/cain/link/${f}.ts`)).not.toMatch(/fetch\(|SUPERVISOR|http:|https:|spawn|exec\(/);
  const text = (...a: string[]) => Bun.spawnSync(["bash", join(import.meta.dir, "../rootfs/opt/cain/notice.sh"), "text", ...a]).stdout.toString();
  for (const cause of [HOUSE_LATE, HOUSE_REMOVED, HOUSE_UNSURE])
    expect(text("site-house", cause)).toBe(`Your site's home readings aren't updating\nIt still shows them as of its last update (${cause}). The App keeps trying, and you hear once it works again.\n`);
  expect(text("house-list", "the last came Jan 5, 9:40 AM")).toBe("Your home's readings have stopped\nHome Assistant has sent none for 30 minutes (the last came Jan 5, 9:40 AM). Your site shows each one's last time instead. The App only listens, so it can't tell why. You hear once they come again.\n");
  expect(HOUSE.path).toBe("/readings");
});

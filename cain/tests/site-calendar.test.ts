// His calendar for his site, the link's side (link/calendar.ts and its seams in link/site.ts and link/main.ts): sealed
// for the devices he has added, never on disk, never in the log, a removed device out at once. The site's end is the
// Worker's own code for an upload and for the store (surface/worker/src/calendar.ts); made-up values only.
import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DaysAhead, openCalendar, type Parcel } from "../rootfs/opt/cain/surface/shared/calendar";
import { makeBoxPair, rawOf } from "../rootfs/opt/cain/surface/shared/talk";
import { AHEAD_MS, bodyMax, CALENDAR_BODY, RETRY_MS, SiteCalendar } from "../rootfs/opt/cain/link/calendar";
import { SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { ROOT_ROUTES, CAIN_ROUTES, SPECIALIST_ROUTES } from "../rootfs/opt/cain/link/auth";
import { keyIdOf } from "../rootfs/opt/cain/feed/side";
import { calendarFetch, readUpload } from "../../surface/worker/src/calendar";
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
  const w = { held: null as Parcel | null, puts: [] as Parcel[], down: 0 as number, gate: null as Promise<void> | null, signer: true };
  const fetch = async (url: any, init: any) => {
    if (new URL(String(url)).pathname !== "/calendar") return Response.json([], { headers: { "x-surface-reads": "3,4,5,6,7" } });
    expect([init.method, init.redirect, init.headers["x-surface-publisher"]]).toEqual(["PUT", "manual", "fake-publisher"]);
    const parcel = await readUpload(JSON.parse(init.body), list, t.now, "signature");
    if ("error" in parcel) return Response.json(parcel, { status: parcel.status });
    w.puts.push(parcel);
    if (w.gate) await w.gate;
    if (w.down) return Response.json({ error: "x" }, { status: w.down });
    const { result } = (await (await calendarFetch(state, new Request("https://store/calendar", { method: "POST", body: JSON.stringify(parcel) }))).json()) as { result: string };
    if (result === "stored") w.held = parcel;
    return Response.json({ result }, { status: result === "stored" ? 200 : 409 });
  };
  const tokens = () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" });
  const log = (l: string) => { logs.push(l); };
  const make = () => new SiteCalendar({ host: "ingest.example.com", now: () => t.now, fetch: fetch as any, tokens, log, key: () => store.talk.key(store.talkLive()),
    sealedFor: { load: () => store.calendarFor(), save: (ids) => store.saveCalendarFor(ids) },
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
  return { t, w, logs, site, calendar, make, answers, store, add, open, files, take: (d: unknown, c = calendar) => c.take(typeof d === "string" ? d : JSON.stringify(d)) };
}
const A = "a".repeat(16), B = "b".repeat(16);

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
  s.w.down = 0; s.t.now += RETRY_MS * 2; s.site.refresh(); await idle(s.calendar);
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
  expect(said(s.take(days()))).toEqual([409, "made: older than the days held"]);
  expect(said(s.take(days("2027-01-05T14:05:01Z")))).toEqual([400, "made: ahead of the link's clock"]);
  expect(said(s.take("{"))).toEqual([400, "not JSON"]);
  expect(said(s.take({ ...days(), tz: 5 }))).toEqual([400, "tz: not a time zone's name"]);
  const many = Array.from({ length: 700 }, (_, i) => ({ k: `k${String(i).padStart(3, "0")}`, t: "x".repeat(60), s: "2027-01-06", e: "2027-01-07", c: "me" }));
  expect(s.take({ ...days(), events: many }).status).toBe(413);
  s.t.now -= 60_000;                              // the clock set back: the number still goes up
  s.take(days("2027-01-05T14:00:05Z", "Moved")); await idle(s.calendar);
  expect(s.w.puts[1].n).toBeGreaterThan(s.w.puts[0].n);
  expect(s.w.held).toEqual(s.w.puts[1]);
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
  s.w.signer = true; s.w.down = 404; s.t.now += RETRY_MS; await idle(again);
  s.w.down = 0; s.t.now += RETRY_MS * 2; await idle(again);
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
  expect(s.store.calendarFor()).toContain(c);     // noted before it went, whatever the answer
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
  const ahead = NOW + 6 * 3_600_000;
  s.t.now = ahead; s.w.down = 409;                // the site's own clock is right, so it refuses these
  expect(s.take(days("2027-01-05T20:00:00Z")).status).toBe(200); await idle(s.calendar);
  s.t.now = NOW + 1000; s.w.down = 0;
  expect(s.take(days()).status).toBe(200); await idle(s.calendar);
  expect(await s.open(one)).toEqual(days());
  expect(Math.abs(s.w.held!.n - s.t.now)).toBeLessThan(AHEAD_MS);
});

test("a device list that can't be read seals nothing new, so no device is shut out; read again, it goes on", async () => {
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
  writeFileSync(s.store.devicesPath, good);
  s.site.refresh(); await idle(s.calendar);
  expect(await s.open(one)).toEqual(days("2027-01-05T14:00:04Z"));
});

test("only a signed post reaches it, before the record on disk, and only it may be larger than the rest", () => {
  const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
  const at = (x: string) => { expect(main.split(x)).toHaveLength(2); return main.indexOf(x); };
  const order = ["await boundedText(req, bodyMax(url.pathname, MAX_BODY))", "    if (id) {", "siteCalendar.take(raw)", "await ops.run(id,"].map(at);
  expect(order).toEqual([...order].sort((x, y) => x - y));
  for (const r of [SPECIALIST_ROUTES, CAIN_ROUTES, ROOT_ROUTES]) expect(r.has("/calendar")).toBe(false);
  expect([bodyMax("/calendar", 16_384), bodyMax("/card", 16_384), bodyMax("/calendar/", 16_384)]).toEqual([CALENDAR_BODY, 16_384, 16_384]);
});

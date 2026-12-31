// His home's readings, at home: the one way in and every way it says no (link/house-in.ts), and what is kept
// (link/house-store.ts). What goes to his site is site-house.test.ts's. Made-up values only.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAYS_SENT, type HouseList, houseList, houseProblem, QUARTER_MS, QUARTERS_SENT, STALE_MS } from "../rootfs/opt/cain/surface/shared/house";
import { BODY_MAX, CORE, COUNTS_MS, HOUSE_HEADER, HouseIn, houseKey, KEY_AGAIN_MS, openHouse, type Post, POST_EVERY_MS, POST_MAX, POST_SKEW_MS, postOf } from "../rootfs/opt/cain/link/house-in";
import { ASIDE_MAX, DAYS_KEPT, HouseStore, QUARTERS_KEPT, SAVE_MS, SERIES_MAX } from "../rootfs/opt/cain/link/house-store";

const NOW = Date.parse("2027-01-05T14:00:00Z"), MIN = 60_000, DAY = 86_400_000;
const KEY = "k".repeat(43);
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const file = (p: string) => { try { return readFileSync(p); } catch { return "missing"; } };
const den = { k: "den_t", kind: "temp", val: 71.24, at: iso(NOW - MIN) }, attic = { k: "attic_u", kind: "unit", val: 68, state: "heating", at: iso(NOW) };
// What Home Assistant says each comes from.
const FROM: Record<string, object> = { temp: { dom: "sensor", cls: "temperature", unit: "\u00b0F" }, humid: { dom: "sensor", cls: "humidity", unit: "%" }, power: { dom: "sensor", cls: "power", unit: "W" }, energy: { dom: "sensor", cls: "energy", unit: "kWh" }, unit: { dom: "climate", cls: null, unit: null } };
const sourced = (r: any) => (r && typeof r === "object" && !Array.isArray(r) ? { ...FROM[r.kind], ...r } : r);
const body = (reads: unknown[] = [den, attic], more: object = {}) => JSON.stringify({ v: 1, at: iso(NOW), read: reads.map(sourced), ...more });
const LIST = { v: 1, tz: "America/New_York", read: [{ k: "den_t", name: "Zebra den", room: "Den", kind: "temp", low: 66, high: 74 }, { k: "attic_u", name: "Quagga unit", kind: "unit" }] };
const list = (more: object = {}): HouseList => houseList({ ...LIST, ...more })!.list;

// ---- the way in ----
function door(key: string | null = KEY) {
  const s = { t: 1e6, now: NOW, posts: [] as Post[], logs: [] as string[], fails: false, key };
  const h = new HouseIn({ key: () => s.key, since: null, readMs: 400, now: () => s.now, steady: () => s.t, log: (l) => void s.logs.push(l), take: (p) => { if (s.fails) throw new Error("zebra"); s.posts.push(p); } });
  const ask = async (o: { ip?: string; method?: string; path?: string; head?: Record<string, string>; body?: BodyInit | null } = {}) => {
    const method = o.method ?? "POST";
    const req = new Request(`http://app.example:8101${o.path ?? "/house"}`, { method, headers: o.head ?? { [HOUSE_HEADER]: KEY }, ...(method === "GET" || method === "HEAD" ? {} : { body: o.body === undefined ? body() : o.body }) });
    const res = await h.handle(req, "ip" in o ? o.ip : CORE);
    expect([await res.text(), [...res.headers]]).toEqual(["", [["connection", "close"]]]);
    return { status: res.status, unread: !req.bodyUsed };
  };
  const counts = () => { s.t += COUNTS_MS; const n = s.logs.length; h.report(); return s.logs.slice(n).join(); };
  return { s, h, ask, counts };
}

test("a post from Home Assistant with the secret is taken, and answered with a number alone", async () => {
  const x = door();
  expect((await x.ask()).status).toBe(204);
  expect([...x.s.posts[0].read]).toEqual([["den_t", { kind: "temp", val: 71.2, said: true, at: NOW - MIN, deg: "F" }], ["attic_u", { kind: "unit", val: 68, state: "heating", said: true, at: NOW }]]);
  expect(x.counts()).toBe("");
});

// Home Assistant logs the whole text of a post that is refused, his keys and readings in it.
test("anyone else gets the same empty 404, before a byte of the body is read, and doesn't use the minute up", async () => {
  const x = door(), nobody: Parameters<typeof x.ask>[0][] = [
    ...["172.30.32.2", "172.30.33.4", "127.0.0.1", "::1", "::ffff:172.30.32.1", "192.0.2.7", "172.30.32.10", "", undefined].map((ip) => ({ ip })),
    ...["/", "/house/", "/HOUSE", "/house/x", "/health", "/readings", "//house", "/house?k=1", "/house?"].map((path) => ({ path })),
    ...["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"].map((method) => ({ method })),
    ...[{}, { [HOUSE_HEADER]: "" }, { [HOUSE_HEADER]: "k".repeat(42) }, { [HOUSE_HEADER]: "k".repeat(44) }, { [HOUSE_HEADER]: "K".repeat(43) }, { authorization: `Bearer ${KEY}` }, { "x-forwarded-for": CORE }].map((head) => ({ head })),
  ];
  for (const o of nobody) {
    const r = await x.ask(o);
    if (o.path === "/house?") continue;                    // an empty query is none: this one is Home Assistant's own path
    expect([o, r]).toEqual([o, { status: 404, unread: true }]);
  }
  expect(x.s.posts).toHaveLength(1);
  expect(x.counts()).toBe("readings from his home not taken: 9 from another address, 14 not a post to its path, 7 without the right secret");
});

test("with no secret of its own nothing is taken, an empty one sent least of all", async () => {
  const x = door(null);
  for (const head of [{ [HOUSE_HEADER]: "" }, { [HOUSE_HEADER]: "null" }, {}]) expect(await x.ask({ head })).toEqual({ status: 404, unread: true });
  expect(x.s.posts).toEqual([]);
});

test("about one a minute, by a clock nobody sets, and one that isn't taken doesn't use the minute up", async () => {
  const x = door(), next = body([den], { at: iso(NOW + MIN) });
  await x.ask({ body: "{" }); x.s.fails = true; await x.ask(); x.s.fails = false;
  expect(((await x.ask()), x.s.posts.length)).toBe(1);
  x.s.t += POST_EVERY_MS - 1; x.s.now += MIN;
  expect([(await x.ask({ body: next })).status, x.s.posts.length]).toEqual([204, 1]);
  x.s.t += 1;
  expect([(await x.ask({ body: next })).status, x.s.posts.length]).toEqual([204, 2]);
  expect(x.counts()).toBe("readings from his home not taken: 1 not in its shape, 1 stopped by an error, 1 under a minute after the last");
});

test("the same post again, or an older one, is not taken; a clock set back doesn't shut the next ones out", async () => {
  const x = door(), send = async (t: number) => { x.s.t += POST_EVERY_MS; const n = x.s.posts.length; await x.ask({ body: body([den], { at: iso(t) }) }); return x.s.posts.length - n; };
  expect([await send(NOW), await send(NOW), await send(NOW - MIN), await send(NOW + 1000)]).toEqual([1, 0, 0, 1]);
  x.s.now -= DAY;
  expect([await send(NOW - DAY), await send(NOW - DAY)]).toEqual([1, 0]);
  expect(x.counts()).toBe("readings from his home not taken: 3 no newer than the last");
});

test("a secret that can't be read just now is asked for again, and nothing is taken until it is there", async () => {
  const x = door(null);
  x.s.key = KEY; x.h.report();
  expect([(await x.ask()).status, x.h.keyed()]).toEqual([404, false]);
  x.s.t += KEY_AGAIN_MS; x.h.report(); expect(x.h.keyed()).toBe(true);
  expect((await x.ask()).status).toBe(204);
});

test("16 KB at most, said or not", async () => {
  const x = door(), pad = (n: number) => body() + " ".repeat(n - Buffer.byteLength(body()));
  const stream = (n: number) => new ReadableStream({ start(c) { for (let i = 0; i < n; i += 1024) c.enqueue(new Uint8Array(1024).fill(32)); c.close(); } });
  const ask = async (b: BodyInit, head: Record<string, string> = {}) => { x.s.t += POST_EVERY_MS; const n = x.s.posts.length; await x.ask({ body: b, head: { [HOUSE_HEADER]: KEY, ...head } }); return x.s.posts.length - n; };
  expect([await ask(pad(POST_MAX)), await ask(pad(POST_MAX + 1)), await ask(stream(POST_MAX * 4)), await ask(body(), { "content-length": String(POST_MAX + 1) })]).toEqual([1, 0, 0, 0]);
  expect(x.counts()).toBe("readings from his home not taken: 3 too long");
});

test("only the one shape: each other thing refuses the whole post, and nothing of it is logged", async () => {
  const x = door(), shape: string[] = [
    "", "null", "[]", "3", "{", '"zebra"', body([den], { v: 2 }), body([den], { v: "1" }), body([den], { at: undefined }), body([den], { at: "zebra" }), body([den], { at: NOW }), body([den], { zebra: 1 }),
    body([den], { read: undefined }), body([den], { read: {} }), body([null]), body(["zebra"]), body([[den]]), body([den, den]), body([{ ...den, name: "zebra" }]), body([{ ...den, k: "Zebra" }]), body([{ ...den, k: "__proto__" }]),
    body([{ ...den, k: "constructor.x" }]), body([{ ...den, k: "z".repeat(41) }]), body([{ ...den, k: 4 }]), body([{ kind: "temp", val: 1 }]), body([{ ...den, val: undefined }]), body([{ ...den, val: "71" }]), body([{ ...den, val: true }]), body([{ ...den, val: [71] }]),
    body([{ ...den, at: undefined }]), body([{ ...den, at: null }]), body([{ ...den, at: "noon" }]), body([{ ...den, at: NOW }]), body([{ ...den, state: "heating" }]), body([{ ...attic, state: 3 }]), body([{ ...attic, state: "Zebra is home!" }]), body([{ ...attic, state: {} }]), body(Array.from({ length: 101 }, (_, i) => ({ ...den, k: `z${i}` }))),
  ];
  for (const b of shape) { x.s.t += POST_EVERY_MS; expect([b, (await x.ask({ body: b })).status]).toEqual([b, 204]); }
  expect(x.s.posts).toEqual([]);
  const said = x.counts();
  expect(said).toBe(`readings from his home not taken: ${shape.length} not in its shape`);
  x.h.report();
  expect(x.s.logs).toEqual([said]);
});

test("a door, a lock, motion, who is home, a camera or a light refuses the whole post, whatever is beside it", () => {
  for (const kind of ["door", "lock", "motion", "occupancy", "presence", "person", "device_tracker", "camera", "light", "switch", "cover", "alarm", "Temp", "temperature", "", null, 1, undefined, ["temp"], "__proto__", "toString"]) {
    expect(postOf(body([den, { k: "zebra", kind, val: 1 }]), NOW)).toBe("kind");
    expect(postOf(body([{ ...den, val: "wrong" }, { k: "zebra", kind, val: 1 }]), NOW)).toBe("kind");
  }
});

test("a post from another time is refused, and any while the clock isn't set", () => {
  for (const off of [POST_SKEW_MS, -POST_SKEW_MS]) expect(postOf(body(), NOW + off)).toBeObject();
  for (const off of [POST_SKEW_MS + 1, -POST_SKEW_MS - 1, DAY]) expect(postOf(body(), NOW + off)).toBe("time");
  expect(postOf(body([den], { at: "2020-01-01T00:00:00Z" }), Date.parse("2020-01-01T00:00:00Z"))).toBe("time");
});

test("null, unknown and a number its kind can't have are silent; a unit's word this doesn't know is silent too", () => {
  const got = (r: object) => { const p = postOf(body([{ at: iso(NOW), ...r }]), NOW); if (typeof p === "string") return p; const { at: _, ...first } = [...p.read.values()][0]; return [first, p.wild]; };
  expect(got({ ...den, val: null })).toEqual([{ kind: "temp", val: null, said: false }, 0]);
  expect(got({ k: "x", kind: "humid", val: 140 })).toEqual([{ kind: "humid", val: null, said: false }, 1]);
  for (const state of ["unavailable", "unknown", null]) expect(got({ k: "u", kind: "unit", val: null, state })).toEqual([{ kind: "unit", val: null, said: false }, 0]);
  expect(got({ k: "u", kind: "unit", val: null, state: "off" })).toEqual([{ kind: "unit", val: null, state: "off", said: true }, 0]);
  expect(got({ k: "u", kind: "unit", val: null, state: "zebra" })).toEqual([{ kind: "unit", val: null, said: false }, 0]);
  expect(got({ k: "u", kind: "unit", val: 68, state: "zebra" })).toEqual([{ kind: "unit", val: 68, said: true }, 0]);
});

test("a fault of its own is the same empty answer, counted, its words unsaid", async () => {
  const x = door(); x.s.fails = true;
  expect((await x.ask()).status).toBe(204);
  expect(x.counts()).toBe("readings from his home not taken: 1 stopped by an error");
});

test("the real port: a call from this machine is a stranger's, and gets nothing but the 404", async () => {
  const x = door(), server = openHouse(x.h, 0);
  try {
    const r = await fetch(`http://127.0.0.1:${server.port}/house`, { method: "POST", headers: { [HOUSE_HEADER]: KEY }, body: body() });
    expect([r.status, await r.text()]).toEqual([404, ""]);
  } finally { await server.stop(true); }
  expect(x.counts()).toBe("readings from his home not taken: 1 from another address");
});

test("the real port: a huge, an endless, a slow and a missing body end at once or in READ_MS, secret or not, and hold nothing", async () => {
  for (const [ip, head] of [["192.0.2.7", KEY], [CORE, "wrong"], [CORE, KEY]]) {
    const x = door(), server = openHouse(x.h, 0, () => ip);
    const ends = (more: string, part: string) => new Promise<{ sent: number; ms: number; first: string }>((done) => {
      const t0 = Date.now(), c = connect(server.port!, "127.0.0.1", () => { c.write(`POST /house HTTP/1.1\r\nHost: a\r\n${HOUSE_HEADER}: ${head}\r\n${more}\r\n\r\n`); });
      let sent = 0, first = "";
      const pump = setInterval(() => { if (part && c.writableLength < BODY_MAX) { c.write(part); sent += part.length; } }, 2);
      c.on("data", (b) => { first ||= String(b).slice(0, 12); }).on("error", () => {}).on("close", () => { clearInterval(pump); done({ sent, ms: Date.now() - t0, first }); });
    });
    try {
      const chunked = "Transfer-Encoding: chunked", big = `4000\r\n${"z".repeat(0x4000)}\r\n`;
      const all = [await ends("Content-Length: 300000000", "z".repeat(0x4000)), await ends(chunked, big), await ends(chunked, "1\r\nz\r\n"), await ends("Content-Length: 100", "")];
      for (const r of all) { expect(r.ms).toBeLessThan(3000); expect(r.sent).toBeLessThan(40 * BODY_MAX); }
      expect(all[0].first).toMatch(/^(HTTP\/1.1 413)?$/);
      expect([x.s.posts, x.counts()]).toEqual([[], `readings from his home not taken: ${head === "wrong" ? "3 without the right secret" : ip === CORE ? "1 too long, 2 too slow" : "3 from another address"}`]);
      const r = await fetch(`http://127.0.0.1:${server.port}/house`, { method: "POST", headers: { [HOUSE_HEADER]: KEY }, body: body() });
      expect([r.status, x.s.posts.length]).toEqual(ip === CORE ? [204, 1] : [404, 0]);
    } finally { await server.stop(true); }
  }
}, 30_000);

test("the secret: made once, for root alone, never said; one that isn't whole is made again and that is said, one that can't be read never is", () => {
  const dir = mkdtempSync(join(tmpdir(), "cain-house-")), p = join(dir, "house-key"), logs: string[] = [], log = (l: string) => void logs.push(l);
  const one = houseKey(p, file, log)!;
  expect(one).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect([houseKey(p, file, log), logs, readFileSync(p, "utf8")]).toEqual([one, [], `${one}\n`]);
  if (process.platform !== "win32") expect(statSync(p).mode & 0o777).toBe(0o600);
  expect(houseKey(join(dir, "other"), file, log)).not.toBe(one);
  for (const bad of ["", "short\n", `${one}${one}`]) {
    writeFileSync(p, bad);
    const next = houseKey(p, file, log)!;
    expect(next).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(next).not.toBe(one);
  }
  expect([logs.length, logs[0]]).toEqual([3, expect.stringContaining("a new one was made")]);
  expect(houseKey(join(dir, "no", "such", "place"), file, log)).toBeNull();
  const held = readFileSync(p, "utf8");
  for (const read of [() => "missing or a link", () => { throw new Error("zebra"); }]) expect([houseKey(p, read, log), readFileSync(p, "utf8")]).toEqual([null, held]);
  expect(houseKey(p, file, log)).toBe(held.trim());
  expect(logs.join()).not.toContain(one);
});

// ---- what is kept ----
test("a reading from another sort of device than its kind says is silent, counted, and its value goes no further", () => {
  const one = (r: object) => { const p = postOf(body([{ ...den, ...r }, attic]), NOW); return typeof p === "string" ? p : [p.read.get("den_t"), p.odd, p.read.get("attic_u")!.said]; };
  const silent = (kind: string) => [{ kind, val: null, said: false, at: 0 }, 1, true];
  for (const r of [{ dom: "binary_sensor" }, { dom: "lock" }, { dom: "person" }, { dom: "device_tracker" }, { dom: undefined }, { dom: null }, { dom: ["sensor"] }, { dom: "climate" }, { cls: "humidity" }, { cls: "distance" }, { cls: null }, { cls: undefined }, { unit: "%" }, { unit: "K" }, { unit: null }, { unit: undefined }, { unit: ["\u00b0F"] }])
    expect([r, one(r)]).toEqual([r, silent("temp")]);
  expect(one({ unit: "\u00b0C", val: 21 })).toEqual([{ kind: "temp", val: 21, said: true, at: NOW - MIN, deg: "C" }, 0, true]);
  // A thousand times off is as wrong as another device.
  expect([one({ kind: "power", ...FROM.power, unit: "kW", val: 2 }), one({ kind: "energy", ...FROM.energy, unit: "Wh", val: 2 }), one({ kind: "humid", ...FROM.humid, cls: "battery", val: 50 })]).toEqual([silent("power"), silent("energy"), silent("humid")]);
  expect(one({ kind: "unit", dom: "lock", cls: null, unit: null, val: null, state: "off" })).toEqual(silent("unit"));
  // One that says nothing has nothing to be wrong about: Home Assistant drops what it knew of a device that is gone.
  expect(one({ val: null, at: null, dom: "sensor", cls: null, unit: null })).toEqual([{ kind: "temp", val: null, said: false, at: 0 }, 0, true]);
});

type Said = [k: string, kind: string, val: number | null, state?: string, at?: number];
const post = (now: number, r: Said[]): Post => {
  const p = postOf(body(r.map(([k, kind, val, state, at]) => ({ k, kind, val, at: iso(at ?? now), ...(state ? { state } : {}) })), { at: iso(now) }), now);
  if (typeof p === "string") throw new Error(p);
  return p;
};
const give = (h: HouseStore, now: number, r: Said[], l = list()) => h.take(post(now, r), l, now);
function shelf(path = join(mkdtempSync(join(tmpdir(), "cain-house-")), "house.json")) {
  const logs: string[] = [];
  return { path, logs, h: new HouseStore(path, file, (l) => void logs.push(l)) };
}
const at = (h: HouseStore, now: number, l = list(), quiet = false) => { const got = h.house(l, now, iso(now), quiet); expect(houseProblem(got)).toBeNull(); return got; };

test("a value each quarter hour, the last heard in it; a gap is null; a silent reading has no value now and keeps its time", () => {
  const { h } = shelf();
  give(h, NOW, [["den_t", "temp", 70]]);
  give(h, NOW + 5 * MIN, [["den_t", "temp", 71]]);
  give(h, NOW + 20 * MIN, [["den_t", "temp", null], ["attic_u", "unit", null, "idle"]]);
  give(h, NOW + 46 * MIN, [["den_t", "temp", 69]]);
  const now = at(h, NOW + 61 * MIN);
  expect([now.q0, now.reads[0].qs, now.reads[1].qs]).toEqual([iso(NOW), [71, null, null, 69, null], [null, null, null, null, null]]);
  expect([now.reads[0].val, now.reads[0].at, now.reads[0].silent]).toEqual([69, iso(NOW + 46 * MIN), undefined]);
  // The unit wasn't in the last post: silent since its last word.
  expect([now.reads[1].val, now.reads[1].state, now.reads[1].at, now.reads[1].silent]).toEqual([null, undefined, iso(NOW + 20 * MIN), true]);
  give(h, NOW + 65 * MIN, [["den_t", "temp", null]]);
  expect(at(h, NOW + 66 * MIN).reads[0]).toMatchObject({ val: null, silent: true, at: iso(NOW + 46 * MIN) });
  // Never heard: no time, and nothing made up.
  const y = shelf(); give(y.h, NOW, [["den_t", "temp", null]]);
  expect(at(y.h, NOW).reads[0]).toMatchObject({ val: null, at: null, silent: true, qs: [null], days: [null] });
});

test("a day's low, high and mean are of every post, by his clock's day, an unheard day a gap", () => {
  const { h } = shelf(), eve = Date.parse("2027-01-06T04:50:00Z");      // 11:50 PM on the 5th for him
  for (const [i, v] of [70, 60, 80, 71].entries()) give(h, eve - i * MIN, [["den_t", "temp", v]]);
  give(h, eve + 11 * MIN, [["den_t", "temp", 65]]);
  give(h, eve + 2 * DAY, [["den_t", "temp", 66]]);
  const got = at(h, eve + 2 * DAY);
  expect([got.d0, got.reads[0].days]).toEqual(["2027-01-05", [[60, 80, 70.3], [65, 65, 65], [66, 66, 66]]]);
  give(h, eve + 5 * DAY, [["den_t", "temp", 67]]);
  expect(at(h, eve + 5 * DAY).reads[0].days.slice(2)).toEqual([[66, 66, 66], null, null, [67, 67, 67]]);
});

test("8 days of quarter hours and 400 days are the most it keeps, and his devices get 2 days and 5 weeks", () => {
  const { h, path } = shelf();
  for (let d = 0; d < 420; d++) give(h, NOW + d * DAY, [["den_t", "temp", 60 + (d % 20)]]);
  const end = NOW + 420 * DAY;
  for (let q = 0; q < 900; q++) give(h, end + q * QUARTER_MS, [["den_t", "temp", 70]]);
  const kept = JSON.parse(readFileSync(path, "utf8")).reads.den_t;
  expect([kept.q.length, kept.d.length]).toEqual([QUARTERS_KEPT, DAYS_KEPT]);
  const got = at(h, end + 899 * QUARTER_MS);
  expect([got.reads[0].qs.length, got.reads[0].days.length]).toEqual([QUARTERS_SENT, DAYS_SENT]);
}, 60_000);

test("what isn't on the list, or has another kind there, is dropped and counted; one taken off goes after 8 days", () => {
  const { h, path } = shelf();
  expect(give(h, NOW, [["den_t", "humid", 40], ["zebra", "temp", 70], ["attic_u", "unit", 68]])).toEqual({ kept: 1, off: 2 });
  expect(readFileSync(path, "utf8")).not.toContain("zebra");
  expect(at(h, NOW).reads[0].at).toBeNull();
  const short = list({ read: [LIST.read[0]] }), saved = () => Object.keys(JSON.parse(readFileSync(path, "utf8")).reads);
  give(h, NOW + 7 * DAY, [["den_t", "temp", 70], ["attic_u", "unit", 60]], short);
  expect(saved()).toEqual(["attic_u", "den_t"]);
  give(h, NOW + 9 * DAY, [["den_t", "temp", 70]], short);
  expect(saved()).toEqual(["den_t"]);
});

test("lists that change don't pile readings up past the most it keeps", () => {
  const { h, path } = shelf();
  for (let i = 0; i < 4; i++) {
    const ks = Array.from({ length: 50 }, (_, n) => `r${i}_${n}`);
    give(h, NOW + i * SAVE_MS, ks.map((k): Said => [k, "temp", 70]), list({ read: ks.map((k) => ({ k, name: `Room ${k}`, kind: "temp" })) }));
  }
  const kept = Object.keys(JSON.parse(readFileSync(path, "utf8")).reads);
  expect([kept.length, kept.some((k) => k.startsWith("r0_")), kept.filter((k) => k.startsWith("r3_")).length]).toEqual([SERIES_MAX, false, 50]);
});

test("one dead sensor in a live house: silent by its own last word, however often the house posts, and it adds nothing", () => {
  const { h } = shelf(), old = NOW - STALE_MS.temp;
  give(h, NOW - MIN, [["den_t", "temp", 70, undefined, old], ["attic_u", "unit", 68]]);
  expect(at(h, NOW - MIN).reads[0]).toMatchObject({ val: 70, at: iso(old), qs: [70] });
  // The same number and time again, a minute later: too old now, and it says so without a new post too.
  expect(at(h, NOW).reads[0]).toMatchObject({ val: null, silent: true, at: iso(old) });
  for (let i = 0; i < 4; i++) give(h, NOW + i * QUARTER_MS, [["den_t", "temp", 70, undefined, old], ["attic_u", "unit", 68]]);
  const [dead, live] = at(h, NOW + 3 * QUARTER_MS).reads;
  expect([dead.silent, dead.at, dead.qs, live.silent, live.val]).toEqual([true, iso(old), [70, null, null, null, null], undefined, 68]);
  // Old at the first post it is ever in: when it last spoke is known, and nothing else.
  const y = shelf(); give(y.h, NOW, [["den_t", "temp", 70, undefined, old - DAY]]);
  expect(at(y.h, NOW).reads[0]).toMatchObject({ val: null, silent: true, at: iso(old - DAY), qs: [null], days: [null] });
});

test("a post with nothing on the list isn't the house heard from; a reading off the list doesn't come back as now", () => {
  const { h } = shelf(), short = list({ read: [LIST.read[0]] });
  give(h, NOW, [["den_t", "temp", 70], ["attic_u", "unit", 68]]);
  expect([give(h, NOW + MIN, [["zebra", "temp", 70]]), h.heard(NOW + MIN)]).toEqual([{ kept: 0, off: 1 }, NOW]);
  give(h, NOW + 2 * MIN, [["den_t", "temp", 70], ["attic_u", "unit", 68]], short);
  expect(at(h, NOW + 3 * MIN).reads[1]).toMatchObject({ val: null, silent: true, at: iso(NOW) });
});

test("only a listed reading that says something is the house heard from: not one that is unavailable, from another device, or long dead", () => {
  const { h, logs, path } = shelf(), old = NOW - STALE_MS.temp - DAY;
  give(h, NOW, [["den_t", "temp", 70], ["attic_u", "unit", 68]]);
  for (const r of [[["den_t", "temp", null], ["attic_u", "unit", null]], [["den_t", "temp", null]], [["den_t", "temp", 70, undefined, old]]] as Said[][])
    expect([give(h, NOW + MIN, r), h.heard(NOW + MIN)]).toEqual([{ kept: 0, off: 0 }, NOW]);
  expect([give(h, NOW + 2 * MIN, [["den_t", "temp", null], ["attic_u", "unit", null, "idle"]]), h.heard(NOW + 2 * MIN)]).toEqual([{ kept: 1, off: 0 }, NOW + 2 * MIN]);
  // Weeks of posts with nothing in them aren't the clock jumping: no copy is set aside for each.
  for (let d = 1; d <= 12; d++) give(h, NOW + d * DAY, [["den_t", "temp", null]]);
  expect([asides(path), logs]).toEqual([[], []]);
});

const asides = (path: string) => readdirSync(join(path, "..")).filter((f) => f.startsWith("house.json.bad-")).sort().map((f) => readFileSync(join(path, "..", f), "utf8"));
test("it is there after a restart; a file that can't be used is set aside, said without its words, and a new one starts", () => {
  const good = (() => { const x = shelf(); give(x.h, NOW, [["den_t", "temp", 70], ["attic_u", "unit", 66]]); return readFileSync(x.path, "utf8"); })();
  const put = (text: string) => { const x = shelf(); writeFileSync(x.path, text); return shelf(x.path); };
  const again = put(good);
  expect([at(again.h, NOW + MIN).reads[0].val, again.h.heard(NOW + MIN), again.logs]).toEqual([70, NOW, []]);
  const change = (f: (k: any) => void) => { const k = JSON.parse(good); f(k); return JSON.stringify(k); };
  for (const bad of ["", "{zebra", "null", "[]", good.slice(0, -3), change((k) => { k.v = 2; }), change((k) => { k.reads = []; })]) {
    const y = put(bad);
    expect([bad, y.logs]).toEqual([bad, ["the history of his home couldn't be used. It is set aside, and a new one starts"]]);
    expect(at(y.h, NOW).reads[0].at).toBeNull();
    give(y.h, NOW, [["den_t", "temp", 68]]);
    expect([JSON.parse(readFileSync(y.path, "utf8")).reads.den_t.now.val, asides(y.path)]).toEqual([68, [bad]]);
  }
  // One bad history costs only itself.
  for (const wrong of [{ kind: "door" }, { q: ["zebra"] }, { d: [[1, 2]] }, { d: [[60, 70, 71, 2]] }, { d: [[60, 70, 59, 2]] }, { q: Array(QUARTERS_KEPT + 1).fill(1) }, { at: null }, null]) {
    const bad = change((k) => { if (wrong) Object.assign(k.reads.den_t, wrong); else { k.reads["Zebra den"] = k.reads.den_t; delete k.reads.den_t; } }), y = put(bad);
    expect([bad, y.logs]).toEqual([bad, ["part of the history of his home couldn't be used (1 of 2 readings). The rest is kept, and the file as it was is set aside"]]);
    expect(at(y.h, NOW).reads.map((x) => [x.val, x.qs])).toEqual([[null, [null]], [66, [66]]]);
    y.h.flush(NOW);
    expect([Object.keys(JSON.parse(readFileSync(y.path, "utf8")).reads), asides(y.path)]).toEqual([["attic_u"], [bad]]);
  }
  const y = put(change((k) => { k.heard = "zebra"; }));
  expect([y.h.heard(NOW + MIN), at(y.h, NOW).reads[0].val, y.logs.length]).toEqual([NOW, 70, 1]);
});

test("a history that can't be read just now is not a damaged one: nothing is saved over it, and it is back when it can be", () => {
  const x = shelf(); give(x.h, NOW, [["den_t", "temp", 70]]);
  const good = readFileSync(x.path, "utf8"), logs: string[] = [];
  for (const fault of [() => "missing or a link", () => { throw new Error("zebra"); }]) {
    let read: (p: string) => Buffer | string = fault;
    const h = new HouseStore(x.path, (p) => read(p), (l) => void logs.push(l));
    for (let i = 1; i < 5; i++) give(h, NOW + i * QUARTER_MS, [["den_t", "temp", 60]]);
    h.flush(NOW + DAY);
    expect([at(h, NOW + 4 * QUARTER_MS).reads[0].val, readFileSync(x.path, "utf8"), asides(x.path)]).toEqual([60, good, []]);
    read = file;
    give(h, NOW + 5 * QUARTER_MS, [["den_t", "temp", 61]]);
    expect(at(h, NOW + 5 * QUARTER_MS).reads[0].qs).toEqual([70, null, null, null, null, 61]);
    writeFileSync(x.path, good);
  }
  expect(new Set(logs)).toEqual(new Set(["the history of his home can't be read just now. Nothing is saved over it, readings meanwhile are not kept, and it is tried again"]));
  expect(logs).toHaveLength(2);
});

test("a file that can't be set aside is never saved over, and files set aside never over each other; the first is always kept", () => {
  const x = shelf(), logs: string[] = [];
  let blocked = true;
  writeFileSync(x.path, "zebra 0");

  const h = new HouseStore(x.path, file, (l) => { logs.push(l); });
  const own = h as any, real = own.setAside.bind(h);
  own.setAside = (now: number) => { if (blocked) throw new Error("zebra"); real(now); };
  give(h, NOW, [["den_t", "temp", 70]]); h.flush(NOW);
  expect([readFileSync(x.path, "utf8"), logs.length]).toEqual(["zebra 0", 2]);
  blocked = false; h.flush(NOW);
  expect([asides(x.path), JSON.parse(readFileSync(x.path, "utf8")).reads.den_t.now.val]).toEqual([["zebra 0"], 70]);
  for (let i = 1; i < 8; i++) { writeFileSync(x.path, `zebra ${i}`); give(shelf(x.path).h, NOW + i * 1000, [["den_t", "temp", 70]]); }
  const all = asides(x.path);
  expect([all.length, all[0], all.at(-1)]).toEqual([ASIDE_MAX, "zebra 0", "zebra 7"]);
});

test("a stop saves what came since the last save, and nothing when nothing did", () => {
  const x = shelf(); give(x.h, NOW, [["den_t", "temp", 70]]); give(x.h, NOW + 5 * MIN, [["den_t", "temp", 71]]);
  expect(at(shelf(x.path).h, NOW + 5 * MIN).reads[0].val).toBe(70);
  x.h.flush(NOW + 6 * MIN);
  expect(at(shelf(x.path).h, NOW + 6 * MIN).reads[0].val).toBe(71);
  writeFileSync(x.path, "zebra"); x.h.flush(NOW + 7 * MIN);
  expect(readFileSync(x.path, "utf8")).toBe("zebra");
});

test("a clock far off never costs the history: a copy is set aside first, and what it wrote ahead goes when it is right again", () => {
  const x = shelf();
  give(x.h, NOW, [["den_t", "temp", 70]]);
  give(x.h, NOW + 3000 * DAY, [["den_t", "temp", 71]]);
  expect([asides(x.path).map((t) => JSON.parse(t).reads.den_t.q), x.logs.length]).toEqual([[[70]], 1]);
  give(x.h, NOW + QUARTER_MS, [["attic_u", "unit", 68]]);
  expect([x.logs.length, x.logs[0]]).toEqual([2, expect.stringContaining("a copy of their history is set aside first")]);
  // The den didn't speak since: nothing of the wrong time shows later.
  expect(at(x.h, NOW + 2 * QUARTER_MS).reads[0]).toMatchObject({ silent: true, qs: [null, null] });
  // So is a small step, once it is more than the way in lets pass: what goes is in the copy. Under that it says nothing.
  for (const [back, copies] of [[POST_SKEW_MS, 0], [POST_SKEW_MS + 1000, 1], [QUARTER_MS, 1]]) {
    const y = shelf(); give(y.h, NOW, [["den_t", "temp", 70]]); give(y.h, NOW + 2 * QUARTER_MS, [["den_t", "temp", 75]]); give(y.h, NOW + 2 * QUARTER_MS - back, [["den_t", "temp", null]]);
    expect([at(y.h, NOW + 3 * QUARTER_MS).reads[0].qs, y.logs.length, asides(y.path).map((t) => JSON.parse(t).reads.den_t.q)]).toEqual([[70, null, null, null], copies, copies ? [[70, null, 75]] : []]);
  }
});

test("a clock set back or far ahead never gives a time to come or a shape his site would refuse", () => {
  for (const [first, then] of [[NOW + 30 * DAY, NOW], [NOW, NOW - 5 * MIN], [NOW, NOW + 3000 * DAY], [NOW + 5 * MIN, NOW]]) {
    const { h } = shelf();
    give(h, first, [["den_t", "temp", 70]]);
    expect(Date.parse(at(h, then).heard!)).toBeLessThanOrEqual(then);
    give(h, then, [["den_t", "temp", 71]]);
    expect(at(h, then).reads[0]).toMatchObject({ val: 71, at: iso(then) });
  }
});

test("a look after the clock was set back doesn't hide it: one copy, one line, nothing left of the time ahead", () => {
  const x = shelf(), back = NOW - 10 * DAY;
  give(x.h, NOW, [["den_t", "temp", 70], ["attic_u", "unit", 68]]);
  expect([x.h.heard(back), at(x.h, back).heard, x.h.heard(NOW + MIN)]).toEqual([back, iso(back), NOW]);
  give(x.h, back, [["den_t", "temp", 71]]);
  expect([asides(x.path).map((t) => JSON.parse(t).reads.den_t.q), x.logs]).toEqual([[[70]], [expect.stringContaining("the time moved a long way")]]);
  const { reads } = JSON.parse(readFileSync(x.path, "utf8"));
  expect([reads.den_t.q, reads.attic_u.q]).toEqual([[71], []]);
});

test("a jump is handled once, though nothing on the list has come since, and after a restart too", () => {
  const x = shelf(), off: Said[] = [["zebra", "temp", 70]];
  give(x.h, NOW, [["den_t", "temp", 70]]);
  for (let i = 0; i < 4; i++) give(x.h, NOW + 30 * DAY + i * MIN, off);
  const y = shelf(x.path); give(y.h, NOW + 30 * DAY + 5 * MIN, off);
  expect([x.logs.length, y.logs, asides(x.path).length, y.h.heard(NOW + 31 * DAY)]).toEqual([1, [], 1, NOW]);
  // Weeks of posts with nothing on the list aren't the clock jumping.
  const z = shelf(); for (let d = 0; d < 20; d++) give(z.h, NOW + d * DAY, d ? off : [["den_t", "temp", 70]]);
  expect([z.logs, asides(z.path)]).toEqual([[], []]);
});

test("files set aside are numbered, so a wrong clock never makes the newest the one that goes", () => {
  const x = shelf();
  for (let i = 0; i < 13; i++) { writeFileSync(x.path, `zebra ${i}`); give(shelf(x.path).h, NOW - i * DAY, [["den_t", "temp", 70]]); }
  const names = readdirSync(join(x.path, "..")).filter((f) => f.includes(".bad-")).map((f) => Number(f.split("-").at(-1))).sort((a, b) => a - b);
  expect([names, readFileSync(`${x.path}.bad-13`, "utf8")]).toEqual([[1, 10, 11, 12, 13], "zebra 12"]);
});

test("a save that fails after the file was set aside leaves the history in its place; one that is gone with copies beside it is said", () => {
  const x = shelf();
  give(x.h, NOW, [["den_t", "temp", 70]]);
  mkdirSync(`${x.path}.tmp`);                        // nothing can be written
  give(x.h, NOW + 30 * DAY, [["den_t", "temp", 71]]); x.h.flush(NOW + 30 * DAY);
  expect(asides(x.path)).toEqual([readFileSync(x.path, "utf8")]);
  const y = shelf(x.path);
  expect([y.h.heard(NOW + DAY), at(y.h, NOW).reads[0].val, y.logs]).toEqual([NOW, 70, []]);
  rmSync(x.path);
  expect(shelf(x.path).logs).toEqual(["the history of his home is gone, though copies of it were set aside before. A new one starts"]);
  expect(shelf().logs).toEqual([]);
});

test("the last post played again after a restart is not taken: the way in starts from the time kept", async () => {
  const x = shelf(); give(x.h, NOW, [["zebra", "temp", 70]]); x.h.flush(NOW);
  const since = shelf(x.path).h.taken(), s: Post[] = [];
  const h = new HouseIn({ key: () => KEY, now: () => NOW + MIN, steady: () => 0, log: () => {}, take: (p) => void s.push(p), since });
  const send = (when: number) => h.handle(new Request("http://a/house", { method: "POST", headers: { [HOUSE_HEADER]: KEY }, body: body(undefined, { at: iso(when) }) }), CORE);
  await send(NOW); await send(NOW - MIN);
  expect([since, s.length]).toEqual([NOW, 0]);
  await send(NOW + MIN);
  expect(s.map((p) => p.at)).toEqual([NOW + MIN]);
});

test("what Home Assistant sends is taken as it writes it: whole numbers with a point, a unit's word, null for what is gone, and every time in it", () => {
  const t = iso(NOW - MIN), sent = [{ k: "den_t", kind: "temp", at: t, val: 70.9 }, { k: "den_h", kind: "humid", at: t, val: 41 }, { k: "attic_u", kind: "unit", at: t, val: 68, state: "heating" },
    { k: "hall_u", kind: "unit", at: t, val: null, state: null }, { k: "fan_w", kind: "power", at: t, val: 12.5 }, { k: "fan_e", kind: "energy", at: null, val: null }];
  const text = body(sent).replaceAll('"val":68', '"val":68.0'), p = postOf(text, NOW);
  expect(typeof p === "string" ? p : [p.at, p.wild, [...p.read].map(([k, r]) => [k, r.val, r.state, r.said, r.at])]).toEqual([NOW, 0, [["den_t", 70.9, undefined, true, NOW - MIN], ["den_h", 41, undefined, true, NOW - MIN],
    ["attic_u", 68, "heating", true, NOW - MIN], ["hall_u", null, undefined, false, NOW - MIN], ["fan_w", 12.5, undefined, true, NOW - MIN], ["fan_e", null, undefined, false, 0]]]);
  // Each reading says when its device last spoke, and the post when it was sent: without either it is refused.
  expect([postOf(body([{ ...sent[0], at: undefined }]), NOW), postOf(body(sent, { at: undefined }), NOW)]).toEqual(["shape", "shape"]);
});

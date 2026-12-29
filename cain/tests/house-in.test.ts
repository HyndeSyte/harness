// His home's readings, at home: the one way in and every way it says no (link/house-in.ts), and what is kept
// (link/house-store.ts). What goes to his site is site-house.test.ts's. Made-up values only.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAYS_SENT, type HouseList, houseList, houseProblem, QUARTER_MS, QUARTERS_SENT } from "../rootfs/opt/cain/surface/shared/house";
import { CORE, COUNTS_MS, HOUSE_HEADER, HouseIn, houseKey, openHouse, type Post, POST_EVERY_MS, POST_MAX, POST_SKEW_MS, postOf } from "../rootfs/opt/cain/link/house-in";
import { DAYS_KEPT, HouseStore, QUARTERS_KEPT, SAVE_MS, SERIES_MAX } from "../rootfs/opt/cain/link/house-store";

const NOW = Date.parse("2027-01-05T14:00:00Z"), MIN = 60_000, DAY = 86_400_000;
const KEY = "k".repeat(43);
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const file = (p: string) => { try { return readFileSync(p); } catch { return "missing"; } };
const den = { k: "den_t", kind: "temp", val: 71.24 }, attic = { k: "attic_u", kind: "unit", val: 68, state: "heating" };
const body = (reads: unknown[] = [den, attic], more: object = {}) => JSON.stringify({ v: 1, at: iso(NOW), read: reads, ...more });
const LIST = { v: 1, tz: "America/New_York", read: [{ k: "den_t", name: "Zebra den", room: "Den", kind: "temp", low: 66, high: 74 }, { k: "attic_u", name: "Quagga unit", kind: "unit" }] };
const list = (more: object = {}): HouseList => houseList({ ...LIST, ...more })!.list;

// ---- the way in ----
function door(key: string | null = KEY) {
  const s = { t: 1e6, now: NOW, posts: [] as Post[], logs: [] as string[], fails: false };
  const h = new HouseIn({ key, now: () => s.now, steady: () => s.t, log: (l) => void s.logs.push(l), take: (p) => { if (s.fails) throw new Error("zebra"); s.posts.push(p); } });
  const ask = async (o: { ip?: string; method?: string; path?: string; head?: Record<string, string>; body?: BodyInit | null } = {}) => {
    const method = o.method ?? "POST";
    const req = new Request(`http://app.example:8101${o.path ?? "/house"}`, { method, headers: o.head ?? { [HOUSE_HEADER]: KEY }, ...(method === "GET" || method === "HEAD" ? {} : { body: o.body === undefined ? body() : o.body }) });
    const res = await h.handle(req, "ip" in o ? o.ip : CORE);
    expect([await res.text(), [...res.headers.keys()]]).toEqual(["", []]);
    return { status: res.status, unread: !req.bodyUsed };
  };
  const counts = () => { s.t += COUNTS_MS; const n = s.logs.length; h.report(); return s.logs.slice(n).join(); };
  return { s, h, ask, counts };
}

test("a post from Home Assistant with the secret is taken, and answered with a number alone", async () => {
  const x = door();
  expect((await x.ask()).status).toBe(204);
  expect([...x.s.posts[0].read]).toEqual([["den_t", { kind: "temp", val: 71.2, said: true }], ["attic_u", { kind: "unit", val: 68, state: "heating", said: true }]]);
  expect(x.counts()).toBe("");
});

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
  x.s.t += POST_EVERY_MS;
  expect((await x.ask()).status).toBe(204);
  expect(x.counts()).toBe("readings from his home not taken: 9 from another address, 14 not a post to its path, 7 without the right secret");
});

test("with no secret of its own nothing is taken, an empty one sent least of all", async () => {
  const x = door(null);
  for (const head of [{ [HOUSE_HEADER]: "" }, { [HOUSE_HEADER]: "null" }, {}]) expect(await x.ask({ head })).toEqual({ status: 404, unread: true });
  expect(x.s.posts).toEqual([]);
});

test("one a minute, by a clock nobody sets, whether the last was good or not", async () => {
  const x = door();
  expect((await x.ask({ body: "{" })).status).toBe(404);
  x.s.t += POST_EVERY_MS - 1; x.s.now += DAY;
  expect(await x.ask()).toEqual({ status: 404, unread: true });
  x.s.t += 1; x.s.now = NOW;
  expect((await x.ask()).status).toBe(204);
});

test("16 KB at most, said or not", async () => {
  const x = door(), pad = (n: number) => body() + " ".repeat(n - body().length);
  const stream = (n: number) => new ReadableStream({ start(c) { for (let i = 0; i < n; i += 1024) c.enqueue(new Uint8Array(1024).fill(32)); c.close(); } });
  const ask = async (b: BodyInit, head: Record<string, string> = {}) => { x.s.t += POST_EVERY_MS; return (await x.ask({ body: b, head: { [HOUSE_HEADER]: KEY, ...head } })).status; };
  expect([await ask(pad(POST_MAX)), await ask(pad(POST_MAX + 1)), await ask(stream(POST_MAX * 4)), await ask(body(), { "content-length": String(POST_MAX + 1) })]).toEqual([204, 404, 404, 404]);
  expect(x.counts()).toBe("readings from his home not taken: 3 too long");
});

test("only the one shape: each other thing refuses the whole post, and nothing of it is logged", async () => {
  const x = door(), shape: string[] = [
    "", "null", "[]", "3", "{", '"zebra"', body([den], { v: 2 }), body([den], { v: "1" }), body([den], { at: undefined }), body([den], { at: "zebra" }), body([den], { at: NOW }), body([den], { zebra: 1 }),
    body([den], { read: undefined }), body([den], { read: {} }), body([null]), body(["zebra"]), body([[den]]), body([den, den]), body([{ ...den, name: "zebra" }]), body([{ ...den, k: "Zebra" }]), body([{ ...den, k: "__proto__" }]),
    body([{ ...den, k: "constructor.x" }]), body([{ ...den, k: "z".repeat(41) }]), body([{ ...den, k: 4 }]), body([{ kind: "temp", val: 1 }]), body([{ ...den, val: undefined }]), body([{ ...den, val: "71" }]), body([{ ...den, val: true }]), body([{ ...den, val: [71] }]),
    body([{ ...den, state: "heating" }]), body([{ ...attic, state: 3 }]), body([{ ...attic, state: "Zebra is home!" }]), body([{ ...attic, state: {} }]), body(Array.from({ length: 101 }, (_, i) => ({ ...den, k: `z${i}` }))),
  ];
  for (const b of shape) { x.s.t += POST_EVERY_MS; expect([b, (await x.ask({ body: b })).status]).toEqual([b, 404]); }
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

test("null, unknown and a number its kind can't have are silent; a unit's word this doesn't know is heard and not shown", () => {
  const got = (r: object) => { const p = postOf(body([r]), NOW); return typeof p === "string" ? p : [[...p.read.values()][0], p.wild]; };
  expect(got({ ...den, val: null })).toEqual([{ kind: "temp", val: null, said: false }, 0]);
  expect(got({ k: "x", kind: "humid", val: 140 })).toEqual([{ kind: "humid", val: null, said: false }, 1]);
  for (const state of ["unavailable", "unknown", null]) expect(got({ k: "u", kind: "unit", val: null, state })).toEqual([{ kind: "unit", val: null, said: false }, 0]);
  expect(got({ k: "u", kind: "unit", val: null, state: "off" })).toEqual([{ kind: "unit", val: null, state: "off", said: true }, 0]);
  expect(got({ k: "u", kind: "unit", val: null, state: "zebra" })).toEqual([{ kind: "unit", val: null, said: true }, 0]);
});

test("a fault of its own is the same empty 404, counted, its words unsaid", async () => {
  const x = door(); x.s.fails = true;
  expect((await x.ask()).status).toBe(404);
  expect(x.counts()).toBe("readings from his home not taken: 1 stopped by an error");
});

test("the real port: a call from this machine is a stranger's, a long one too, and gets nothing but the 404", async () => {
  const x = door(), server = openHouse(x.h, 0);
  try {
    for (const b of [body(), "z".repeat(300_000)]) {
      const r = await fetch(`http://127.0.0.1:${server.port}/house`, { method: "POST", headers: { [HOUSE_HEADER]: KEY }, body: b });
      expect([r.status, await r.text()]).toEqual([404, ""]);
    }
  } finally { await server.stop(true); }
  expect(x.counts()).toBe("readings from his home not taken: 2 from another address");
});

test("the secret: made once, for root alone, never said; one that can't be read is made again and that is said", () => {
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
  expect(logs.join()).not.toContain(one);
});

// ---- what is kept ----
const post = (...r: [string, string, number | null, string?][]): Post => {
  const p = postOf(body(r.map(([k, kind, val, state]) => ({ k, kind, val, ...(state ? { state } : {}) }))), NOW);
  if (typeof p === "string") throw new Error(p);
  return p;
};
function shelf(path = join(mkdtempSync(join(tmpdir(), "cain-house-")), "house.json")) {
  const logs: string[] = [];
  return { path, logs, h: new HouseStore(path, file, (l) => void logs.push(l)) };
}
const at = (h: HouseStore, now: number, l = list(), quiet = false) => { const got = h.house(l, now, iso(now), quiet); expect(houseProblem(got)).toBeNull(); return got; };

test("a value each quarter hour, the last heard in it; a gap is null; a silent reading has no value now and keeps its time", () => {
  const { h } = shelf();
  h.take(post(["den_t", "temp", 70]), list(), NOW);
  h.take(post(["den_t", "temp", 71]), list(), NOW + 5 * MIN);
  h.take(post(["den_t", "temp", null], ["attic_u", "unit", null, "idle"]), list(), NOW + 20 * MIN);
  h.take(post(["den_t", "temp", 69]), list(), NOW + 46 * MIN);
  const now = at(h, NOW + 61 * MIN);
  expect([now.q0, now.reads[0].qs, now.reads[1].qs]).toEqual([iso(NOW), [71, null, null, 69, null], [null, null, null, null, null]]);
  expect([now.reads[0].val, now.reads[0].at, now.reads[0].silent]).toEqual([69, iso(NOW + 46 * MIN), undefined]);
  // The unit wasn't in the last post: silent since its last word.
  expect([now.reads[1].val, now.reads[1].state, now.reads[1].at, now.reads[1].silent]).toEqual([null, undefined, iso(NOW + 20 * MIN), true]);
  h.take(post(["den_t", "temp", null]), list(), NOW + 65 * MIN);
  expect(at(h, NOW + 66 * MIN).reads[0]).toMatchObject({ val: null, silent: true, at: iso(NOW + 46 * MIN) });
  // Never heard: no time, and nothing made up.
  const y = shelf(); y.h.take(post(["den_t", "temp", null]), list(), NOW);
  expect(at(y.h, NOW).reads[0]).toMatchObject({ val: null, at: null, silent: true, qs: [null], days: [null] });
});

test("a day's low, high and mean are of every post, by his clock's day, an unheard day a gap", () => {
  const { h } = shelf(), eve = Date.parse("2027-01-06T04:50:00Z");      // 11:50 PM on the 5th for him
  for (const [i, v] of [70, 60, 80, 71].entries()) h.take(post(["den_t", "temp", v]), list(), eve - i * MIN);
  h.take(post(["den_t", "temp", 65]), list(), eve + 11 * MIN);
  h.take(post(["den_t", "temp", 66]), list(), eve + 2 * DAY);
  const got = at(h, eve + 2 * DAY);
  expect([got.d0, got.reads[0].days]).toEqual(["2027-01-05", [[60, 80, 70.3], [65, 65, 65], [66, 66, 66]]]);
  h.take(post(["den_t", "temp", 67]), list(), eve + 5 * DAY);
  expect(at(h, eve + 5 * DAY).reads[0].days.slice(2)).toEqual([[66, 66, 66], null, null, [67, 67, 67]]);
});

test("8 days of quarter hours and 400 days are the most it keeps, and his devices get 2 days and 5 weeks", () => {
  const { h, path } = shelf();
  for (let d = 0; d < 420; d++) h.take(post(["den_t", "temp", 60 + (d % 20)]), list(), NOW + d * DAY);
  const end = NOW + 420 * DAY;
  for (let q = 0; q < 900; q++) h.take(post(["den_t", "temp", 70]), list(), end + q * QUARTER_MS);
  const kept = JSON.parse(readFileSync(path, "utf8")).reads.den_t;
  expect([kept.q.length, kept.d.length]).toEqual([QUARTERS_KEPT, DAYS_KEPT]);
  const got = at(h, end + 899 * QUARTER_MS);
  expect([got.reads[0].qs.length, got.reads[0].days.length]).toEqual([QUARTERS_SENT, DAYS_SENT]);
}, 60_000);

test("what isn't on the list, or has another kind there, is dropped and counted; one taken off goes after 8 days", () => {
  const { h, path } = shelf();
  expect(h.take(post(["den_t", "humid", 40], ["zebra", "temp", 70], ["attic_u", "unit", 68]), list(), NOW)).toBe(2);
  expect(readFileSync(path, "utf8")).not.toContain("zebra");
  expect(at(h, NOW).reads[0].at).toBeNull();
  const short = list({ read: [LIST.read[0]] }), saved = () => Object.keys(JSON.parse(readFileSync(path, "utf8")).reads);
  h.take(post(["den_t", "temp", 70], ["attic_u", "unit", 60]), short, NOW + 7 * DAY);
  expect(saved()).toEqual(["attic_u", "den_t"]);
  h.take(post(["den_t", "temp", 70]), short, NOW + 9 * DAY);
  expect(saved()).toEqual(["den_t"]);
});

test("lists that change don't pile readings up past the most it keeps", () => {
  const { h, path } = shelf();
  for (let i = 0; i < 4; i++) {
    const ks = Array.from({ length: 50 }, (_, n) => `r${i}_${n}`);
    h.take(post(...ks.map((k): [string, string, number] => [k, "temp", 70])), list({ read: ks.map((k) => ({ k, name: `Room ${k}`, kind: "temp" })) }), NOW + i * SAVE_MS);
  }
  const kept = Object.keys(JSON.parse(readFileSync(path, "utf8")).reads);
  expect([kept.length, kept.some((k) => k.startsWith("r0_")), kept.filter((k) => k.startsWith("r3_")).length]).toEqual([SERIES_MAX, false, 50]);
});

test("it is there after a restart; a file that can't be used is set aside, said without its words, and a new one starts", () => {
  const x = shelf();
  x.h.take(post(["den_t", "temp", 70]), list(), NOW);
  const good = readFileSync(x.path, "utf8"), again = shelf(x.path);
  expect([at(again.h, NOW + MIN).reads[0].val, again.h.heard(NOW + MIN), again.logs]).toEqual([70, NOW, []]);
  const change = (f: (k: any) => void) => { const k = JSON.parse(good); f(k); return JSON.stringify(k); };
  for (const bad of ["", "{zebra", "null", "[]", good.slice(0, -3), change((k) => { k.v = 2; }), change((k) => { k.reads.den_t.kind = "door"; }), change((k) => { k.reads.den_t.q = ["zebra"]; }), change((k) => { k.reads.den_t.d = [[1, 2]]; }),
    change((k) => { k.reads.den_t.q = Array(QUARTERS_KEPT + 1).fill(1); }), change((k) => { k.reads["Zebra den"] = k.reads.den_t; }), change((k) => { k.heard = "zebra"; })]) {
    writeFileSync(x.path, bad);
    const y = shelf(x.path);
    expect([bad, y.logs, existsSync(x.path), readFileSync(`${x.path}.bad`, "utf8")]).toEqual([bad, ["the history of his home couldn't be used. It is set aside, and a new one starts"], false, bad]);
    expect(at(y.h, NOW).reads[0].at).toBeNull();
    y.h.take(post(["den_t", "temp", 68]), list(), NOW);
    expect(JSON.parse(readFileSync(x.path, "utf8")).reads.den_t.now.val).toBe(68);
  }
});

test("a clock set back or far ahead never gives a time to come or a shape his site would refuse", () => {
  for (const [first, then] of [[NOW + 30 * DAY, NOW], [NOW, NOW - 5 * MIN], [NOW, NOW + 3000 * DAY], [NOW + 5 * MIN, NOW]]) {
    const { h } = shelf();
    h.take(post(["den_t", "temp", 70]), list(), first);
    expect(Date.parse(at(h, then).heard!)).toBeLessThanOrEqual(then);
    h.take(post(["den_t", "temp", 71]), list(), then);
    expect(at(h, then).reads[0]).toMatchObject({ val: 71, at: iso(then) });
  }
});

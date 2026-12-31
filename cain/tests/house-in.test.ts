// His home's readings, the one way in and every way it says no (link/house-in.ts). What becomes of them is
// site-house.test.ts's. Made-up values only.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BODY_MAX, CORE, COUNTS_MS, FIVE_MS, FIVES_MAX, HOUSE_HEADER, HouseIn, houseKey, KEY_AGAIN_MS, openHouse, PAST_DAYS_MAX, type Post, POST_EVERY_MS, POST_MAX, POST_SKEW_MS, postOf, REFUSED_GAP_MS } from "../rootfs/opt/cain/link/house-in";
import { READS_MAX } from "../rootfs/opt/cain/surface/shared/house";

const NOW = Date.parse("2027-01-05T14:00:00Z"), MIN = 60_000, DAY = 86_400_000;
const KEY = "k".repeat(43);
const iso = (t: number) => new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
const file = (p: string) => { try { return readFileSync(p); } catch { return "missing"; } };
const den = { k: "den_t", kind: "temp", val: 71.24, at: iso(NOW - MIN) }, attic = { k: "attic_u", kind: "unit", val: 68, state: "heating", at: iso(NOW) };
// What Home Assistant says each comes from.
const FROM: Record<string, object> = { temp: { dom: "sensor", cls: "temperature", unit: "\u00b0F" }, humid: { dom: "sensor", cls: "humidity", unit: "%" }, power: { dom: "sensor", cls: "power", unit: "W" }, energy: { dom: "sensor", cls: "energy", unit: "kWh" }, unit: { dom: "climate", cls: null, unit: null } };
const sourced = (r: any) => (r && typeof r === "object" && !Array.isArray(r) ? { ...FROM[r.kind], ...r } : r);
const body = (reads: unknown[] = [den, attic], more: object = {}) => JSON.stringify({ v: 2, at: iso(NOW), read: reads.map(sourced), ...more });

function door(key: string | null = KEY) {
  const s = { t: 1e6, now: NOW, posts: [] as Post[], logs: [] as string[], fails: false, key };
  const h = new HouseIn({ key: () => s.key, readMs: 400, now: () => s.now, steady: () => s.t, log: (l) => void s.logs.push(l), take: (p) => { if (s.fails) throw new Error("zebra"); s.posts.push(p); } });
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
test("anyone else gets an empty 404, or 204 for a post from its own address to its path whatever the secret, before a byte of the body is read, and doesn't use the minute up", async () => {
  const x = door(), nobody: Parameters<typeof x.ask>[0][] = [
    ...["172.30.32.2", "172.30.33.4", "127.0.0.1", "::1", "::ffff:172.30.32.1", "192.0.2.7", "172.30.32.10", "", undefined].map((ip) => ({ ip })),
    ...["/", "/house/", "/HOUSE", "/house/x", "/health", "/readings", "//house", "/house?k=1", "/house?"].map((path) => ({ path })),
    ...["GET", "HEAD", "PUT", "PATCH", "DELETE", "OPTIONS"].map((method) => ({ method })),
    ...[{}, { [HOUSE_HEADER]: "" }, { [HOUSE_HEADER]: "k".repeat(42) }, { [HOUSE_HEADER]: "k".repeat(44) }, { [HOUSE_HEADER]: "K".repeat(43) }, { authorization: `Bearer ${KEY}` }, { "x-forwarded-for": CORE }].map((head) => ({ head })),
  ];
  for (const o of nobody) {
    const r = await x.ask(o);
    if (o.path === "/house?") continue;                    // an empty query is none: this one is Home Assistant's own path
    expect([o, r]).toEqual([o, { status: o.head ? 204 : 404, unread: true }]);
  }
  expect(x.s.posts).toHaveLength(1);
  expect(x.counts()).toBe("readings from his home not taken: 9 from another address, 14 not a post to its path, 7 without the right secret");
});

test("with no secret of its own nothing is taken, an empty one sent least of all", async () => {
  const x = door(null);
  for (const head of [{ [HOUSE_HEADER]: "" }, { [HOUSE_HEADER]: "null" }, {}]) expect(await x.ask({ head })).toEqual({ status: 204, unread: true });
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
  expect([(await x.ask()).unread, x.h.keyed(), x.s.posts.length]).toEqual([true, false, 0]);
  x.s.t += KEY_AGAIN_MS; x.h.report(); expect(x.h.keyed()).toBe(true);
  await x.ask(); expect(x.s.posts.length).toBe(1);
});

test("posts that come and are all refused for 20 minutes, by a clock nobody sets, are told apart from silence; the next one taken ends it", async () => {
  const x = door(), wrong = { head: { [HOUSE_HEADER]: "x".repeat(43) } }, five = 5 * MIN;
  // One refused, or others with silences between, is no stream of them; nor is what comes from elsewhere or to another path.
  for (const gap of [0, 3 * 3600_000, 20 * MIN, ...Array(9).fill(12 * MIN)]) { x.s.t += gap; await x.ask(wrong); expect(x.h.refusedAt()).toBe(null); }
  x.s.t += DAY; for (let i = 0; i < 6; i++) { await x.ask({ ip: "192.0.2.7" }); await x.ask({ path: "/" }); x.s.t += five; }
  expect(x.h.refusedAt()).toBe(null);
  // Whatever each is refused for, and whatever the wall clock does.
  const bad = [wrong, { body: "{" }, { body: body([{ k: "gate", kind: "door", val: 1, at: iso(NOW) }]) }, { body: "x".repeat(POST_MAX + 1) }], is: boolean[] = [];
  for (const o of [...bad, wrong]) { expect((await x.ask(o)).status).toBe(204); is.push(x.h.refusedAt() === x.s.t); x.s.t += five; x.s.now -= 3600_000; }
  expect(is).toEqual([false, false, false, false, true]);
  // Silence after that leaves it at the time of the latest, and so does a stray one after it: only a new run of them moves it.
  const last = x.s.t - five; x.s.t += DAY; expect(x.h.refusedAt()).toBe(last);
  for (let i = 0; i < 5; i++) { await x.ask(wrong); expect(x.h.refusedAt()).toBe(i < 4 ? last : x.s.t); x.s.t += five; }
  x.s.now = NOW; await x.ask(); expect([x.s.posts.length, x.h.refusedAt()]).toEqual([1, null]);
  x.s.t += five; await x.ask(wrong); expect(x.h.refusedAt()).toBe(null);
});

test("five refused over 20 minutes is the least that counts: not four, not five in less, not a burst and then silence", async () => {
  const five = 5 * MIN, on = async (...gaps: number[]) => { const x = door(); for (const g of [0, ...gaps]) { x.s.t += g; await x.ask({ body: "{" }); } return x.h.refusedAt() !== null; };
  expect([await on(five, five, five, five), await on(five, five, five, five - 1), await on(five, 10 * MIN, five), await on(five, 10 * MIN, five, five)]).toEqual([true, false, false, true]);
  // The gap that one lost post leaves, and one longer.
  expect([await on(REFUSED_GAP_MS, five, five, five), await on(REFUSED_GAP_MS + 1, five, five, five)]).toEqual([true, false]);
  const burst = Array(30).fill(1000);
  expect([await on(...burst), await on(...burst, 20 * MIN), await on(...Array(20).fill(MIN)), await on(...Array(19).fill(MIN))]).toEqual([false, false, true, false]);
});

test("a reading stamped well ahead of its own post is silent and counted, one a little ahead is as of the post", () => {
  const p = postOf(body([{ ...den, at: iso(NOW + POST_SKEW_MS) }, { ...attic, at: iso(NOW + POST_SKEW_MS + 1000) }]), NOW) as Post;
  expect([p.wild, ...p.read.values()]).toEqual([1, { kind: "temp", val: 71.2, said: true, at: NOW, deg: "F" }, { kind: "unit", val: null, said: false, at: 0 }]);
});

test("257 KB at most, said or not: the 256 K characters Home Assistant ends at, with a ° for each reading", async () => {
  const x = door(), pad = (n: number) => body() + " ".repeat(n - Buffer.byteLength(body()));
  const stream = (n: number) => new ReadableStream({ start(c) { for (let i = 0; i < n; i += 8192) c.enqueue(new Uint8Array(8192).fill(32)); c.close(); } });
  const ask = async (b: BodyInit, head: Record<string, string> = {}) => { x.s.t += POST_EVERY_MS; const n = x.s.posts.length; await x.ask({ body: b, head: { [HOUSE_HEADER]: KEY, ...head } }); return x.s.posts.length - n; };
  expect([await ask(pad(POST_MAX)), await ask(pad(POST_MAX + 1)), await ask(stream(POST_MAX * 4)), await ask(body(), { "content-length": String(POST_MAX + 1) })]).toEqual([1, 0, 0, 0]);
  expect(x.counts()).toBe("readings from his home not taken: 3 too long");
  expect([256 * 1024 + READS_MAX <= POST_MAX, POST_MAX < BODY_MAX]).toEqual([true, true]);
});

test("only the one shape: each other thing refuses the whole post, and nothing of it is logged", async () => {
  const x = door(), shape: string[] = [
    "", "null", "[]", "3", "{", '"zebra"', body([den], { v: 1 }), body([den], { v: "2" }), body([den], { at: undefined }), body([den], { at: "zebra" }), body([den], { at: NOW }), body([den], { zebra: 1 }),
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
  expect(got({ ...den, val: null })).toEqual([{ kind: "temp", val: null, said: false, deg: "F" }, 0]);
  expect(got({ k: "x", kind: "humid", val: 140 })).toEqual([{ kind: "humid", val: null, said: false }, 1]);
  for (const state of ["unavailable", "unknown", null]) expect(got({ k: "u", kind: "unit", val: null, state })).toEqual([{ kind: "unit", val: null, said: false }, 0]);
  expect(got({ k: "u", kind: "unit", val: null, state: "off" })).toEqual([{ kind: "unit", val: null, state: "off", said: true }, 0]);
  expect(got({ k: "u", kind: "unit", val: null, state: "zebra" })).toEqual([{ kind: "unit", val: null, said: false }, 0]);
  expect(got({ k: "u", kind: "unit", val: 68, state: "zebra" })).toEqual([{ kind: "unit", val: 68, said: true }, 0]);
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
  // Cain is told each time one is replaced, never for the first, nor when no new one could be kept.
  const told: string[] = [], tell = (l: string) => void told.push(l), spare = join(dir, "spare");
  houseKey(spare, file, log, tell); houseKey(spare, file, log, tell); expect(told).toEqual([]);
  writeFileSync(spare, "short"); const made = houseKey(spare, file, log, tell)!;
  expect([houseKey(spare, file, log, tell), told]).toEqual([made, [expect.stringMatching(/^The secret Home Assistant sends .* a new one was made\. Home Assistant needs it again/)]]);
  expect(told.join()).not.toContain(made);
  expect(houseKey(join(dir, "no", "such", "place"), file, log)).toBeNull();
  const held = readFileSync(p, "utf8");
  for (const read of [() => "missing or a link", () => { throw new Error("zebra"); }]) expect([houseKey(p, read, log), readFileSync(p, "utf8")]).toEqual([null, held]);
  expect(houseKey(p, file, log)).toBe(held.trim());
  expect(logs.join()).not.toContain(one);
});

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

test("what Home Assistant sends is taken as it writes it: whole numbers with a point, a unit's word, null for what is gone, and every time in it", () => {
  const t = iso(NOW - MIN), sent = [{ k: "den_t", kind: "temp", at: t, val: 70.9 }, { k: "den_h", kind: "humid", at: t, val: 41 }, { k: "attic_u", kind: "unit", at: t, val: 68, state: "heating" },
    { k: "hall_u", kind: "unit", at: t, val: null, state: null }, { k: "fan_w", kind: "power", at: t, val: 12.5 }, { k: "fan_e", kind: "energy", at: null, val: null }];
  const text = body(sent).replaceAll('"val":68', '"val":68.0'), p = postOf(text, NOW);
  expect(typeof p === "string" ? p : [p.at, p.wild, [...p.read].map(([k, r]) => [k, r.val, r.state, r.said, r.at])]).toEqual([NOW, 0, [["den_t", 70.9, undefined, true, NOW - MIN], ["den_h", 41, undefined, true, NOW - MIN],
    ["attic_u", 68, "heating", true, NOW - MIN], ["hall_u", null, undefined, false, NOW - MIN], ["fan_w", 12.5, undefined, true, NOW - MIN], ["fan_e", null, undefined, false, 0]]]);
  // Each reading says when its device last spoke, and the post when it was sent: without either it is refused.
  expect([postOf(body([{ ...sent[0], at: undefined }]), NOW), postOf(body(sent, { at: undefined }), NOW)]).toEqual(["shape", "shape"]);
});

// ---- what came before ----
const from = NOW - 2 * DAY, sec = (t: number) => t / 1000, denP = { ...den, val: 71 }, meter = { k: "fan_e", kind: "energy", val: 50, at: iso(NOW) };
const before = (of: unknown, reads: unknown[] = [denP, attic, meter], more: object = {}) => postOf(body(reads, { past: { from: iso(from), of, ...more } }), NOW);

test("the past comes with its gaps as gaps; a value its kind can't have is null and counted, a day with one is left out", () => {
  const p = before({ den_t: { m5: [70.04, null, 900, 71], day: [[sec(from), 60, 72, 66.66], [sec(from) + 60, 60, 900, 66], [sec(from) + 120, 72, 60, 66]] }, fan_e: { m5: [40, null], day: [[sec(from), 40.44]] } }) as Post;
  expect([p.wild, p.wildPast, p.odd, [...p.past!]]).toEqual([0, 3, 0, [["den_t", { kind: "temp", from, m5: [70.04, null, null, 71], day: [[from, 60, 72, 66.7]], deg: "F" }], ["fan_e", { kind: "energy", from, m5: [40, null], day: [[from, 40.4]], deg: undefined }]]]);
  expect((postOf(body(), NOW) as Post).past).toBeNull();
});

test("a past without its reading, of a unit, or from another sort of device goes no further, and costs the rest nothing", () => {
  const one = { m5: [70], day: [] }, p = before({ den_t: one, attic_u: one, zebra: one, ["__proto__"]: one }) as Post;
  expect([...p.past!.keys()]).toEqual(["den_t"]);
  for (const r of [{ dom: "binary_sensor" }, { cls: "distance" }, { unit: "K" }]) expect([...(before({ den_t: one }, [{ ...denP, ...r }]) as Post).past!]).toEqual([]);
});

test("a past in any other shape refuses the whole post", () => {
  const day = [sec(from), 60, 72, 66], ok = { m5: [70], day: [day] };
  expect(before({ den_t: ok })).toBeObject();
  for (const b of [null, [], { m5: [70] }, { ...ok, zebra: 1 }, { ...ok, m5: ["70"] }, { ...ok, m5: [true] }, { ...ok, m5: Array(FIVES_MAX + 1).fill(70) }, { ...ok, m5: Array((2 * DAY) / FIVE_MS + 2).fill(70) }, { ...ok, day: Array(PAST_DAYS_MAX + 1).fill(day) },
    { ...ok, day: [[...day, 1]] }, { ...ok, day: [[sec(from), 60]] }, { ...ok, day: [[iso(from), 60, 72, 66]] }, { ...ok, day: [[sec(NOW) + 1, 60, 72, 66]] }, { ...ok, day: [[-5, 60, 72, 66]] }, { ...ok, day: [[sec(from), "60", 72, 66]] }])
    expect([JSON.stringify(b).slice(0, 80), before({ den_t: b })]).toEqual([JSON.stringify(b).slice(0, 80), "shape"]);
  for (const more of [{ from: iso(from + 60_000) }, { from: "zebra" }, { from: undefined }, { of: [] }, { of: null }, { zebra: 1 }]) expect([more, before({ den_t: ok }, undefined, more)]).toEqual([more, "shape"]);
  expect(postOf(body([den], { past: null }), NOW)).toBe("shape");
});

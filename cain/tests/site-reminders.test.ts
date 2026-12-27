// Reminders on his phone, the link's part that counts (link/reminders.ts). The site's end is a stand-in that takes a list by
// the shared rules (moments.ts) and checks each signature. A clock of its own; made-up values only.
import { afterAll, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DayEvent, DaysAhead } from "../rootfs/opt/cain/surface/shared/calendar";
import { DRIVE_BACK, DRIVE_THERE } from "../rootfs/opt/cain/surface/shared/due";
import { minuteOf, type Moments, momentsBytes, newStore, type State, take as takes } from "../rootfs/opt/cain/surface/shared/moments";
import { CLOCK_LINE, lateLine, MINUTES_LINE, NO_OPTIONS, NONE_LINE, OWN_LINE, Reminders, reminderState, STEP_LINE, STUCK, TICK_MS } from "../rootfs/opt/cain/link/reminders";

const T = (s: string) => Date.parse(`2027-01-05T${s}:00Z`), MIN = 60_000;
const min = (s: string) => minuteOf(T(s));
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const ev = (k: string, s: string, e: string, more: Partial<DayEvent> = {}): DayEvent => ({ k, t: "Zebra haircut", s: `2027-01-05T${s}:00Z`, e: `2027-01-05T${e}:00Z`, c: "me", a: 30, p: "12 Elm Street", ...more });

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function setup(state: State | null = "dry") {
  const dir = mkdtempSync(join(tmpdir(), "reminders-")), told = join(dir, "reminders-told"); dirs.push(dir);
  const pair = generateKeyPairSync("ed25519"), pub = createPublicKey(pair.privateKey);
  const t = { now: T("14:00"), ahead: 0, tried: 0 };       // `ahead`: home's clock past the site's
  const w = { state, file: (): State | null => null, tries: [] as Moments[], puts: [] as Moments[], asked: 0, gate: null as null | [number, unknown], again: false, silent: false, lost: false, tokens: true, key: true as boolean | null, deaf: false, last: newStore("store1"), during: null as null | (() => void), took: 0, good: true };
  const logs: string[] = [], health: string[] = [];
  const fetch = async (url: string, init: { method: string; redirect: string; headers: Record<string, string>; body: string }) => {
    const h = init.headers; await null; w.asked++;
    expect([init.method, url, init.redirect, h["x-surface-publisher"], h["CF-Access-Client-Id"], h["CF-Access-Client-Secret"]]).toEqual(["PUT", "https://ingest.example.com/calendar/moments", "manual", "fake-publisher", "fake-id", "fake-secret"]);
    const b = JSON.parse(init.body);
    expect(verify(null, momentsBytes(b.list, b.key_id), pub, Buffer.from(b.sig, "base64"))).toBe(true);
    if (b.list.store) w.tries.push(b.list); else expect(b.list.moments).toEqual([]);  // the first only asks
    const then = w.during; w.during = null; then?.();
    if (w.silent) throw new Error("no answer");
    if (w.gate) { const [status, b] = w.gate as [number, any]; return Response.json(b?.now ? { ...b, now: t.now } : b, { status }); }
    if (w.again) w.last = { ...w.last, n: w.last.n + 10 * 24 * 60 * MIN };
    const a = takes(b.list, t.now, true, w.last);
    if (a.status === 200) w.puts.push(b.list); w.last = a.held;
    if (w.lost) throw new Error("the answer is lost");
    if (a.status === 200) w.took++;
    return Response.json(a.answer, { status: a.status });
  };
  const make = () => new Reminders({ host: "ingest.example.com", dir, now: () => t.now + t.ahead, steady: () => t.now - T("14:00") + 777.25, fetch: fetch as unknown as typeof globalThis.fetch, state: () => w.state ?? (w.state = w.file()), log: (l) => void logs.push(l), health: (x) => { if (w.deaf) throw new Error("deaf"); health.push(x); },
    tokens: () => (w.tokens ? { id: "fake-id", secret: "fake-secret", token: "fake-publisher" } : null), signer: () => { t.tried = t.now; if (w.key === null) throw new Error("key"); return w.key ? { key_id: "k1", sign: (b) => sign(null, b, pair.privateKey).toString("base64") } : null; } });
  let r = make();
  const give = async (events: DayEvent[], alerts: string | null = iso(t.now)) => {
    r.take({ v: 1, made: iso(t.now + t.ahead), tz: "America/New_York", from: "2027-01-05", to: "2027-02-15", read: { me: iso(t.now), family: null, work: null, alerts }, events, work: [] } satisfies DaysAhead);
    await r.idle(); await r.tick();
  };
  const run = async (to: string, step = TICK_MS) => { while (t.now < T(to)) { t.now = Math.min(t.now + step, T(to)); await r.tick(); } };
  const restart = (to: State | null = w.state) => { w.state = to; r = make(); };
  const word = () => readFileSync(told, "utf8"), lists = () => w.puts.map((p) => [p.state, p.moments] as const);
  return { dir, told, word, t, w, logs, health, give, run, restart, lists, tick: () => r.tick(), take: (d: DaysAhead) => r.take(d) };
}
const drive = (s: string, e: string, o: string, t = DRIVE_THERE) => ev(`drive-${s.replace(":", "")}`, s, e, { c: "drive", o, t, a: undefined });
const NO_ANSWER = lateLine("no answer"), logged = (l: string) => `[cain] link: reminders: ${l.replace(/ The Cain App's log has.*/, "")}`;
const NOT_FOUND: [number, unknown] = [404, { error: "not found" }];  // of a Worker from before reminders

test("each calendar brings its minutes: one an event, back from the drive, nothing else of it", async () => {
  const s = setup(); await s.give([drive("19:05", "19:30", "a"), ev("a", "19:30", "20:15"), drive("20:15", "20:40", "a", DRIVE_BACK), ev("b", "21:00", "22:00", { a: null }), ev("c", "22:00", "23:00", { a: undefined }), ev("d", "23:00", "23:30", { a: 0 })]);
  expect(s.w.tries).toEqual([{ v: 1, store: "store1", n: T("14:00"), state: "dry", moments: [[min("18:35"), min("19:30")], [min("23:00"), min("23:00")]] }]);
  expect(/Zebra|Elm|drive|me|"a"/.test(JSON.stringify(s.lists()) + s.logs.join())).toBe(false);
});

test("off is said at once and each hour, with no minute, whatever the calendar holds", async () => {
  const s = setup("off"); await s.tick(); await s.give([ev("a", "14:35", "15:00")]); await s.run("16:30", MIN);
  expect(s.w.tries.map((l) => [l.state, l.moments])).toEqual([1, 2, 3].map(() => ["off", []]));
  expect([s.word(), s.logs, s.health, readdirSync(s.dir)]).toEqual(["off", [], [], ["reminders-told"]]);
  expect(["dry", "off", "", undefined, true, "on"].map((site_reminders) => reminderState({ site_reminders }))).toEqual(["dry", "off", "off", "off", "off", "off"]);
  expect([{}, null, [], "off", 1].map(reminderState)).toEqual(["off", null, null, null, null]);
});

test("off, and a site from before reminders: asked once an hour, nobody hears of it", async () => {
  for (const word of [null, "dry", "off"]) {
    const s = setup("off"); if (word) writeFileSync(s.told, word); s.w.gate = NOT_FOUND; await s.run("16:30", MIN); expect([word, s.w.asked, s.logs, s.health]).toEqual([word, 3, [], []]);
    s.w.gate = null; await s.run("17:05", MIN); expect([s.w.last.state, s.word(), s.health]).toEqual(["off", "off", []]);
  }
  // Something says it may be on there, or that isn't exactly the Worker's own "not found", or it is a dry run: Cain hears.
  for (const [state, word, b] of [["off", "on", NOT_FOUND[1]], ["off", "?", NOT_FOUND[1]], ["off", "off", null], ["off", "off", { error: "not found", v: 1 }], ["dry", "off", NOT_FOUND[1]]] as const) {
    const s = setup(state); writeFileSync(s.told, word); s.w.gate = [404, b]; await s.give([]); await s.run("14:11"); expect([state, word, b, s.health]).toEqual([state, word, b, [lateLine("status 404")]]);
  }
});

test("the word settled, then 10 minutes in which nothing is taken: one line for Cain with the reason, and one when it goes again", async () => {
  const body = { store: "store1", n: T("14:00"), state: "dry", now: T("14:00"), holds: true, fired: [] };
  type S = ReturnType<typeof setup>; const gate = (...g: [number, unknown]) => (s: S) => { s.w.gate = g; };
  for (const [why, f] of [["no answer", (s) => { s.w.silent = true; }], ["the signing key can't be read", (s) => { s.w.key = false; }], ["an error of its own", (s) => { s.w.key = null; }], ["the site's tokens aren't set up", (s) => { s.w.tokens = false; }],
    ["status 503", gate(503, null)], ["status 400", gate(400, { ...body, error: "moments: x" })], ["status 200", gate(200, { ok: true })],
    ["status 200", gate(200, { ...body, v: 2 })], ["status 200", gate(200, { ...body, state: "off" })],
    ["it said 4 times that one isn't newer, or is for another store", (s) => { s.w.again = true; }], [STUCK, (s) => { s.w.last.n = Number.MAX_SAFE_INTEGER; }]] as [string, (s: S) => void][]) {
    const s = setup(); await s.give([ev("a", "14:35", "15:00")]); expect(s.word()).toBe("dry"); s.t.now += 5000; f(s); await s.give([]);
    await s.run("14:10"); expect([why, s.health]).toEqual([why, []]); await s.run("14:59"); expect([s.health, s.logs]).toEqual([[lateLine(why)], [logged(`the list wasn't taken (${why}); trying again`), logged(lateLine(why))]]);
    Object.assign(s.w, { silent: false, key: true, tokens: true, gate: null, again: false }); if (why === STUCK) s.w.last = newStore("store2"); await s.run("15:06");
    expect([why, s.health.slice(1), s.logs.slice(2), s.lists().at(-1)]).toEqual([why, [STEP_LINE], [logged("it goes again")], ["dry", []]]);
  }
});

test("under 10 minutes nobody hears; past them once in each run; a line that fails to go is said again", async () => {
  const s = setup(); await s.give([]); s.w.silent = true; await s.give([]); await s.run("14:07"); s.w.silent = false; await s.run("14:13"); expect([s.health, s.logs.length]).toEqual([[], 2]);
  const o = setup("off"); o.w.silent = true; await o.run("15:00"); expect(o.health).toEqual([NO_ANSWER]); o.restart(); o.w.deaf = true; await o.run("15:15"); expect(o.health).toHaveLength(1); o.w.deaf = false; await o.tick(); expect(o.health).toEqual([NO_ANSWER, NO_ANSWER]);
  o.w.silent = false; o.w.deaf = true; await o.run("15:21"); expect(o.word()).toBe("off"); o.w.deaf = false; await o.tick(); expect(o.health.slice(2)).toEqual([STEP_LINE]);
  o.restart(); o.w.silent = o.w.deaf = true; await o.run("15:34"); o.w.silent = false; await o.run("15:41"); o.w.deaf = false; await o.tick(); expect(o.health).toHaveLength(3);
});

test("options that can't be read at the start: nothing goes and Cain hears; read later, his choice holds and no off ever went", async () => {
  const s = setup(null); await s.give([ev("a", "14:35", "15:00")]); await s.run("14:12"); expect([s.w.asked, existsSync(s.told), s.health]).toEqual([0, false, [lateLine(NO_OPTIONS)]]);
  s.w.file = () => "dry"; await s.tick(); expect([s.lists(), s.w.tries.length, s.health.slice(1)]).toEqual([[["dry", [[min("14:05"), min("14:35")]]]], 1, [STEP_LINE]]);
  const o = setup(null); await o.run("14:12"); o.w.file = () => "dry"; await o.run("14:20"); expect([o.w.asked, o.health]).toEqual([0, [lateLine(NO_OPTIONS)]]); await o.give([]); expect(o.health.slice(1)).toEqual([STEP_LINE]);
});

test("a restart against a site with a list: it keeps it until his reminder settings have come, however long", async () => {
  const s = setup(), a = ev("a", "19:30", "20:00"), bare = [ev("a", "19:30", "20:00", { a: undefined })]; await s.give([a]); const { asked } = s.w, held = s.lists().at(-1);
  s.restart(); await s.tick(); await s.give(bare, null); await s.run("14:29"); expect(s.health).toEqual([]); await s.run("14:31"); expect([s.w.asked, s.lists().at(-1), s.health]).toEqual([asked, held!, [NONE_LINE]]);
  await s.give([a, ev("b", "20:30", "21:00")]); expect([s.lists().at(-1)![1].length, s.health]).toEqual([2, [NONE_LINE]]);
  s.restart(); const n = s.w.asked; s.take({ v: 1, tz: "UTC", read: { alerts: "x" }, events: [{ ...a, s: { toString() { throw new Error("no time"); } } }] } as unknown as DaysAhead); await s.tick(); expect([s.w.asked, s.health.at(-1)]).toEqual([n, OWN_LINE("the days")]);
});

test("whatever fails, in whatever order: nothing taken for 10 minutes that should have been, and Cain has heard exactly once; again, and once of that", async () => {
  let seed = 7, lines = 0; const rnd = (n: number) => (seed = (seed * 16807) % (2 ** 31 - 1)) % n;
  for (let run = 0; run < 60; run++) {
    const s = setup(), { w, t } = s, gate = (status: number, b: unknown) => () => { w.gate = [status, b]; }; let since: number | null = null, told = false, days = false, seen = 0;
    const faults = [() => { w.silent = true; }, gate(503, null), gate(403, null), gate(404, { error: "gone" }), () => gate(400, { ...w.last, now: 1, holds: true, fired: [], error: "x" })(), () => { w.again = true; }, () => { w.lost = true; }, () => { w.tokens = false; }, () => { w.key = false; }, () => { w.last = newStore(`s${t.now}`); }];
    for (let i = 0; i < 700; i++) {
      t.now += 20_000; if (!rnd(60)) Object.assign(w, { silent: false, gate: null, again: false, lost: false, tokens: true, key: true }); if (!rnd(60)) faults[rnd(faults.length)]();
      if (!rnd(150)) rmSync(s.told, { recursive: true, force: true });
      if (!i || !rnd(250)) {    // a start: options read or not, the word's file good or not
        const then: State = rnd(3) ? "dry" : "off"; s.restart(rnd(4) ? then : null); w.file = () => (rnd(150) ? null : then);
        rmSync(s.told, { recursive: true, force: true }); if (!rnd(3)) mkdirSync(s.told); since = null; told = days = false; w.good = true;
      }
      const before = w.took; t.tried = 0; if (!rnd(20) && w.state) { days = true; await s.give([ev("a", "23:30", "23:59")]); } else await s.tick();
      if (t.tried) w.good = w.took > before; const bad = !w.state || !w.good || (existsSync(s.told) && statSync(s.told).isDirectory());
      since = bad ? since ?? t.now : null; const late = since !== null && t.now - since >= 10 * MIN, want: string = late && !told ? "late" : !bad && told && (w.state === "off" || days) ? "end" : "";
      if (want) { told = want === "late"; lines++; }
      expect([run, i, s.health.slice(seen).filter((l) => l !== NONE_LINE).map((l) => (l === STEP_LINE ? "end" : /in step for 10/.test(l) ? "late" : l))]).toEqual([run, i, want ? [want] : []]); seen = s.health.length;
    }
  }
  expect(lines).toBeGreaterThan(200);
}, 60_000);

test("dry sends its list and counts what would have gone, a line a day; after a restart, only what came due since", async () => {
  const s = setup(), next = async (x: typeof s) => { x.t.now = T("23:00") + 12 * 60 * MIN; await x.tick(); };
  await s.give([ev("a", "14:35", "15:00")]); await s.run("15:30", MIN); await next(s); expect([s.w.tries.length, s.logs]).toEqual([3, [logged("Jan 5, dry run: 1 would have gone")]]);
  // Two in one minute are two; one at midnight, where he is, is the next day's.
  const m = setup(), night = { s: "2027-01-06T05:00:00Z", e: "2027-01-06T06:00:00Z", a: 0 }; m.t.now = T("23:00") + 5 * 60 * MIN; await m.give([ev("a", "", "", night), ev("b", "", "", { ...night, s: "2027-01-06T05:20:00Z", a: 20 }), ev("c", "", "", { ...night, s: "2027-01-06T04:30:00Z" })]);
  for (let i = 0; i < 30 * 60; i++) { m.t.now += MIN; await m.tick(); } expect(m.logs).toEqual(["Jan 5, dry run: 1 would have gone", "Jan 6, dry run: 2 would have gone"].map(logged));
  const b = setup(), a = ev("a", "14:35", "17:00"); await b.give([a]); await b.run("14:20"); b.restart(); await b.give([a, ev("b", "14:50", "17:00")]); await b.run("14:30"); await next(b); expect(b.logs).toEqual(s.logs);
});

test("days that come while a list is on its way go in the next one", async () => {
  const s = setup(); await s.give([]); s.w.during = () => { void s.give([ev("b", "15:35", "16:00")]); };
  await s.give([ev("a", "14:35", "15:00")]); expect(s.lists().slice(1).map(([, m]) => m[0][0])).toEqual([min("14:05"), min("15:05")]);
});

test("home's clock an hour or 90 seconds off: the same minutes go, and Cain hears past 2 minutes, each time it begins", async () => {
  for (const ahead of [-60, 1.5, 60]) {
    const s = setup(), said = Math.abs(ahead) > 2 ? [CLOCK_LINE] : []; s.t.ahead = ahead * MIN; await s.give([ev("a", "14:25", "15:00", { a: 0 })]); await s.run("15:01", MIN);
    expect([ahead, s.lists()[0][1], s.health]).toEqual([ahead, [[min("14:25"), min("14:25")]], said]); s.t.ahead = 0; await s.run("16:02", MIN); s.t.ahead = 5 * MIN; await s.run("17:03", MIN); expect(s.health).toEqual([...said, CLOCK_LINE]);
  }
});

test("days with no reminder settings: each event keeps the minutes last read in this run, at its new time", async () => {
  const s = setup(), un = (k: string, from: string) => ev(k, from, "17:00", { a: undefined }); await s.give([un("a", "14:35")], null); expect([s.lists(), s.health]).toEqual([[], []]);
  await s.give([ev("a", "14:45", "17:00"), ev("b", "14:50", "17:00"), ev("none", "14:55", "17:00", { a: null })]); expect(s.lists().at(-1)![1]).toHaveLength(2);
  for (const n of [1, 2]) { await s.give([un("a", "15:00"), un("none", "14:55"), un("new", "15:10")], null); expect([n, s.lists().at(-1)![1], s.health]).toEqual([n, [[min("14:30"), min("15:00")]], [MINUTES_LINE]]); }
  s.restart("off"); await s.give([ev("a", "15:00", "17:00")]); await s.give([un("a", "15:00")], null); expect(s.health).toHaveLength(1);
});

test("days it can't work out: Cain hears once, the list before stands, and the next that can be are taken", async () => {
  const s = setup(); await s.give([ev("a", "14:35", "15:00")]); const n = s.lists().length; for (const _ of [1, 2]) { s.take({ v: 1, tz: "America/New_York", read: { alerts: "x" }, events: null } as unknown as DaysAhead); await s.tick(); }
  expect([s.health, s.logs, s.lists().length]).toEqual([[OWN_LINE("the days")], [logged(OWN_LINE("the days"))], n]);
  await s.give([]); expect(s.lists().at(-1)![1]).toEqual([]); s.take({} as DaysAhead); await s.tick(); expect(s.health).toHaveLength(2);  // each time it begins
});

test("one part that throws stops no other, and Cain hears of it once", async () => {
  const s = setup(), F = Intl.DateTimeFormat; Object.assign(Intl, { DateTimeFormat: class { constructor() { throw new Error("no such zone"); } } });
  try {
    await s.give([ev("a", "14:35", "15:00")]); await s.run("14:20"); expect([s.w.last.state, s.lists().at(-1)![1].length, s.health]).toEqual(["dry", 1, [OWN_LINE("the day's count")]]);
    s.w.last = null as never; await s.give([]); await s.run("14:31"); expect(s.health.slice(1)).toEqual([NO_ANSWER]);
  } finally { Object.assign(Intl, { DateTimeFormat: F }); }
});

test("a list that didn't go: how often it is tried; new days wait", async () => {
  const s = setup(); await s.give([]); s.w.silent = true; const { asked } = s.w, at: number[] = []; await s.give([ev("a", "19:30", "20:00")]);
  for (let n = s.w.asked; s.t.now < T("14:30"); ) { s.t.now += TICK_MS; await s.tick(); if (s.w.asked > n) { n = s.w.asked; at.push((s.t.now - T("14:00")) / 1000); } }
  expect([s.w.asked - asked - at.length, at]).toEqual([2, [15, 45, 105, 225, 465, 765, 1065, 1365, 1665]]);
  const n = s.w.asked; for (let i = 0; i < 5; i++) await s.give([ev("a", "19:35", "20:00")]); expect(s.w.asked).toBe(n);
  s.w.silent = false; await s.run("14:36"); expect(s.lists().at(-1)![1]).toEqual([[min("19:05"), min("19:35")]]); const m = s.w.asked; await s.run("15:30"); expect(s.w.asked).toBe(m);
});

test("a list that isn't newer, or is for another store: the next goes at once, past the one held; no line, unless it says so every time", async () => {
  const s = setup(); await s.give([]); const n = (s.w.last.n = T("14:36") + 24 * 60 * MIN); await s.give([ev("a", "19:30", "20:00")]);
  expect([s.w.tries.at(-1)!.n, s.lists().at(-1)![1].length]).toEqual([n + 1, 1]);
  s.w.last = newStore("store2"); await s.run("15:01"); expect([s.w.last.store, s.lists().at(-1)![1].length, s.logs, s.health]).toEqual(["store2", 1, [], []]);
  // One that says so every time: four in one turn, then it waits as for any that fails.
  s.w.again = true; const { asked } = s.w; await s.give([]); expect(s.w.asked - asked).toBe(4); await s.run("16:00"); expect(s.w.asked - asked).toBeLessThanOrEqual(4 * 16);
});

test("a list refused for what it is: no other until the hour, or new days; at the highest number off still goes", async () => {
  const s = setup(); await s.give([]); const { asked } = s.w; s.w.gate = [400, { store: "store1", n: 5, state: "dry", now: 1, holds: false, fired: [], error: "x" }];
  await s.give([]); await s.run("14:30"); expect(s.w.asked - asked).toBe(1); await s.give([]); await s.run("15:29", MIN); expect(s.w.asked - asked).toBe(2); await s.run("15:31", MIN); expect(s.w.asked - asked).toBe(3);
  s.w.gate = null; s.w.last.n = Number.MAX_SAFE_INTEGER; s.restart("off"); await s.tick(); expect(s.w.last.state).toBe("off");
});

test("the App hands it the days as they are taken and ticks it; the option offers off and dry", () => {
  const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8"), main = read("rootfs/opt/cain/link/main.ts");
  for (const x of ["dir: DIR, now: Date.now, steady: () => performance.now()", "took: (days) => reminders.take(days)", "health: (line) => link.relayLine(line) });", "setInterval(() => { void reminders.tick(); }, TICK_MS)", "state: () => (remindersAre ??= reminderState(options()))"]) expect([x, main.split(x).length]).toEqual([x, 2]);
  expect(read("config.yaml").match(/^  site_reminders: .*$/gm)).toEqual(['  site_reminders: "off"', "  site_reminders: list(off|dry)?"]);
});

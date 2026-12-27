// Reminders on his phone, the link's part that counts (link/reminders.ts): the minutes sent beside each calendar, and the
// switch, off or dry. The site's end is a stand-in that takes a list by the shared rules (moments.ts) and checks each
// signature. A clock of its own; made-up values only.
import { afterAll, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DayEvent, DaysAhead } from "../rootfs/opt/cain/surface/shared/calendar";
import { DRIVE_BACK, DRIVE_THERE } from "../rootfs/opt/cain/surface/shared/due";
import { minuteOf, type Moments, momentsBytes, newStore, type State, take as takes } from "../rootfs/opt/cain/surface/shared/moments";
import { CLOCK_LINE, HEARD_LINE, MINUTES_LINE, NONE_LINE, OWN_LINE, refusedLine, Reminders, reminderState, STUCK, TICK_MS, unheardLine, UNKEPT_LINE } from "../rootfs/opt/cain/link/reminders";

const T = (s: string) => Date.parse(`2027-01-05T${s}:00Z`), MIN = 60_000;
const min = (s: string) => minuteOf(T(s));
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const ev = (k: string, s: string, e: string, more: Partial<DayEvent> = {}): DayEvent => ({ k, t: "Zebra haircut", s: `2027-01-05T${s}:00Z`, e: `2027-01-05T${e}:00Z`, c: "me", a: 30, p: "12 Elm Street", ...more });

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function setup(state: State = "dry") {
  const dir = mkdtempSync(join(tmpdir(), "reminders-")), told = join(dir, "reminders-told"); dirs.push(dir);
  const pair = generateKeyPairSync("ed25519"), pub = createPublicKey(pair.privateKey);
  const t = { now: T("14:00"), ahead: 0 };                                   // `ahead`: home's clock past the site's
  // gate: a status and body in place of its own; again: it says "not newer" to each.
  const w = { state, tries: [] as Moments[], puts: [] as Moments[], asked: 0, gate: null as null | [number, unknown], again: false, silent: false, lost: false, tokens: true, last: newStore("store1"), during: null as null | (() => void) };
  const logs: string[] = [], health: string[] = [];
  const fetch = async (url: string, init: { method: string; redirect: string; headers: Record<string, string>; body: string }) => {
    const u = new URL(url), h = init.headers; await null; w.asked++;
    expect([init.method, u.host + u.pathname, init.redirect]).toEqual(["PUT", "ingest.example.com/calendar/moments", "manual"]);
    expect([h["x-surface-publisher"], h["CF-Access-Client-Id"], h["CF-Access-Client-Secret"]]).toEqual(["fake-publisher", "fake-id", "fake-secret"]);
    const b = JSON.parse(init.body);
    expect(Object.keys(b).sort()).toEqual(["key_id", "list", "sig"]);
    expect(verify(null, momentsBytes(b.list, b.key_id), pub, Buffer.from(b.sig, "base64"))).toBe(true);
    if (b.list.store) w.tries.push(b.list); else expect(b.list.moments).toEqual([]);        // the first only asks
    const then = w.during; w.during = null; then?.();
    if (w.silent) throw new Error("no answer");
    if (w.gate) return Response.json(w.gate[1], { status: w.gate[0] });
    if (w.again) w.last = { ...w.last, n: w.last.n + 10 * 24 * 60 * MIN };
    const a = takes(b.list, t.now, true, w.last);
    if (a.status === 200) w.puts.push(b.list);
    w.last = a.held;
    if (w.lost) throw new Error("the answer is lost");
    return Response.json(a.answer, { status: a.status });
  };
  const make = () => new Reminders({ host: "ingest.example.com", dir, now: () => t.now + t.ahead, steady: () => t.now - T("14:00") + 777.25, fetch: fetch as unknown as typeof globalThis.fetch, state: () => w.state, log: (l) => void logs.push(l), health: (x) => void health.push(x),
    tokens: () => (w.tokens ? { id: "fake-id", secret: "fake-secret", token: "fake-publisher" } : null), signer: () => ({ key_id: "k1", sign: (b) => sign(null, b, pair.privateKey).toString("base64") }) });
  let r = make();
  const give = async (events: DayEvent[], alerts: string | null = iso(t.now), to = "2027-02-15") => {
    r.take({ v: 1, made: iso(t.now + t.ahead), tz: "America/New_York", from: "2027-01-05", to, read: { me: iso(t.now), family: null, work: null, alerts }, events, work: [] } satisfies DaysAhead);
    await r.idle(); await r.tick();
  };
  const run = async (to: string, step = TICK_MS) => { while (t.now < T(to)) { t.now = Math.min(t.now + step, T(to)); await r.tick(); } };
  const restart = (to: State = w.state) => { w.state = to; r = make(); };
  const word = () => readFileSync(told, "utf8"), lists = () => w.puts.map((p) => [p.state, p.moments] as const);
  return { dir, told, word, t, w, logs, health, give, run, restart, lists, tick: () => r.tick(), take: (d: DaysAhead) => r.take(d) };
}
const drive = (s: string, e: string, o: string, t = DRIVE_THERE) => ev(`drive-${s.replace(":", "")}`, s, e, { c: "drive", o, t, a: undefined });
const NEVER = unheardLine("Your site hasn't said off yet"), NOT_OFF = unheardLine("Not off yet on your phone"), CHANGED = unheardLine("Not changed yet on your phone");
const NOT_FOUND: [number, unknown] = [404, { error: "not found" }];          // what a Worker from before reminders says of an address it doesn't have

test("each calendar brings its minutes: one an event, back from the drive, seven days ahead, nothing else of it", async () => {
  const s = setup();
  const far = { ...ev("far", "19:30", "20:00", { a: 2880 }), s: "2027-01-14T14:00:00Z", e: "2027-01-14T15:00:00Z" }, past = { ...far, k: "farther", s: "2027-01-14T14:01:00Z" };
  const week = minuteOf(Date.parse("2027-01-12T14:00:00Z"));                 // a start over a day after its alert is given as a day after
  await s.give([drive("19:05", "19:30", "a"), ev("a", "19:30", "20:15"), drive("20:15", "20:40", "a", DRIVE_BACK), ev("b", "21:00", "22:00", { a: null }), ev("c", "22:00", "23:00", { a: undefined }), ev("d", "23:00", "23:30", { a: 0 }), far, past]);
  expect(s.w.tries).toEqual([{ v: 1, store: "store1", n: T("14:00"), state: "dry", moments: [[min("18:35"), min("19:30")], [min("23:00"), min("23:00")], [week, week + 1440]] }]);
  expect(/Zebra|Elm|drive|me|"a"/.test(JSON.stringify(s.lists()) + s.logs.join())).toBe(false);
});

test("a move, a cancellation, a drive added or taken off: the next list has it", async () => {
  const s = setup();
  const sent = async (...e: DayEvent[]) => { s.t.now += MIN; await s.give(e); return s.lists().at(-1)![1]; };
  expect(await sent(ev("a", "19:30", "20:00"))).toEqual([[min("19:00"), min("19:30")]]);
  expect(await sent(ev("a", "21:30", "22:00"))).toEqual([[min("21:00"), min("21:30")]]);
  expect(await sent(drive("21:00", "21:30", "a"), ev("a", "21:30", "22:00"))).toEqual([[min("20:30"), min("21:30")]]);
  // One that is over well before it, as for a flight: one more, of use until that drive begins.
  expect(await sent(drive("18:00", "18:30", "a"), ev("a", "21:30", "22:00"))).toEqual([[min("17:30"), min("18:00")], [min("20:30"), min("21:30")]]);
  expect(await sent()).toEqual([]);
});

test("off is said at once and each hour, with no minute, whatever the calendar holds", async () => {
  const s = setup("off"); await s.tick(); await s.give([ev("a", "14:35", "15:00")]); await s.run("16:30", MIN);
  expect(s.w.tries.map((l) => [l.state, l.moments])).toEqual([1, 2, 3].map(() => ["off", []]));
  expect([s.word(), s.logs, s.health]).toEqual(["off", [], []]);
  expect(readdirSync(s.dir)).toEqual(["reminders-told"]); 
  // `on` isn't one of the option's yet, whatever the file says.
  expect(["dry", "off", "", undefined, true, "on"].map(reminderState)).toEqual(["dry", "off", "off", "off", "off", "off"]);
});

test("off, and a site from before reminders: asked once an hour, nobody hears of it, and it's off there once that site can say so", async () => {
  for (const word of [null, "-", "dry"]) {
    const s = setup("off"); if (word) writeFileSync(s.told, word);
    s.w.gate = NOT_FOUND; await s.run("16:30", MIN); expect([word, s.w.asked, s.logs, s.health]).toEqual([word, 3, [], []]);
    s.w.gate = null; await s.run("17:05", MIN); expect([s.w.last.state, s.word(), s.health]).toEqual(["off", "off", []]);
  }
  // Something says it may be on there, or that isn't the Worker's own "not found": Cain hears.
  for (const [word, gate, line] of [["on", NOT_FOUND, NOT_OFF], ["?", NOT_FOUND, NOT_OFF], [null, [404, null], NEVER]] as const) {
    const s = setup("off"); if (word) writeFileSync(s.told, word);
    s.w.gate = [...gate]; await s.run("14:05"); expect([word, s.health]).toEqual([word, [line]]);
  }
});

test("one 'not found' doesn't quiet the line for good: any other answer of the site ends that, and 2 minutes on Cain hears; silence is no answer", async () => {
  const s = setup("off"); s.w.gate = NOT_FOUND; await s.run("14:59"); s.w.gate = null; s.w.silent = true; await s.run("15:30"); expect(s.health).toEqual([]);
  s.w.silent = false; s.w.gate = [503, null]; const { asked } = s.w; while (s.w.asked === asked) { s.t.now += TICK_MS; await s.tick(); } const from = s.t.now;
  while (!s.health.length && s.t.now < from + 10 * MIN) { s.t.now += TICK_MS; await s.tick(); } expect([s.health, s.t.now - from]).toEqual([[NEVER], 2 * MIN]);
  s.w.gate = NOT_FOUND; await s.run("15:50"); expect(s.health.slice(1)).toEqual([HEARD_LINE]);     // that site again: none to end
});

test("a switch the site hasn't said: a line for Cain after 2 minutes, once a run, and its end", async () => {
  for (const [state, was, line] of [["dry", null, CHANGED], ["off", null, NEVER], ["off", "dry", NOT_OFF], ["off", "?", NOT_OFF], ["off", "zebra", NEVER]] as const) {
    const s = setup(state); if (was) writeFileSync(s.told, was);
    s.w.silent = true; await s.give([]); await s.run("14:01"); expect(s.health).toEqual([]);
    await s.run("16:00", MIN); expect([state, was, s.health]).toEqual([state, was, [line]]);
    s.restart(); await s.run("16:05"); expect(s.health).toEqual([line, line]);
    s.w.silent = false; await s.run("16:11"); expect([s.w.last.state, s.word(), s.health.slice(2)]).toEqual([state, state, [HEARD_LINE]]);
  }
});

test("the word is on disk before a list that could change it leaves; the App killed there wakes to it", async () => {
  const s = setup("off"); await s.give([]); expect(s.word()).toBe("off");
  let there = ""; s.restart("dry"); s.w.during = () => { s.w.during = () => { there = s.word(); }; };
  await s.give([ev("a", "15:35", "16:00")]); expect([there, s.word(), s.w.last.state]).toEqual(["-", "dry", "dry"]);
});

test("a word file that can't be read or written: Cain hears at once and no dry run goes, off does; once it can be, both are as they should", async () => {
  const s = setup(); mkdirSync(s.told); await s.give([ev("a", "15:35", "16:00")]); await s.run("14:01");      // a folder in its place
  expect([s.w.tries, s.health, s.logs]).toEqual([[], [UNKEPT_LINE], ["[cain] link: reminders: the list didn't go (the word in the App's folder can't be read or written); trying again"]]);
  rmSync(s.told, { recursive: true }); await s.run("14:10"); expect([s.w.last.state, s.word()]).toEqual(["dry", "dry"]);
  const o = setup("off"); mkdirSync(o.told); await o.run("14:01"); expect([o.w.last.state, o.health]).toEqual(["off", [UNKEPT_LINE]]);
  const { asked } = o.w; rmSync(o.told, { recursive: true }); await o.tick(); expect([o.word(), o.w.asked]).toEqual(["off", asked]);
});

test("dry sends its list and counts what would have gone, a line a day; after a restart, only what came due since", async () => {
  const s = setup(), next = async (x: typeof s) => { x.t.now = T("23:00") + 12 * 60 * MIN; await x.tick(); };
  await s.tick(); await s.give([ev("a", "14:35", "15:00")]); await s.run("15:30", MIN); await next(s);
  expect(s.lists().slice(0, 2)).toEqual([["dry", []], ["dry", [[min("14:05"), min("14:35")]]]]);
  expect([s.w.tries.length, s.logs]).toEqual([4, ["[cain] link: reminders: Jan 5, dry run: 1 would have gone"]]);
  const b = setup(), a = ev("a", "14:35", "17:00"); await b.give([a]); await b.run("14:20");
  b.restart(); await b.give([a, ev("b", "14:50", "17:00")]); await b.run("14:30"); await next(b);
  expect(b.logs).toEqual(["[cain] link: reminders: Jan 5, dry run: 1 would have gone"]);
});

test("days that come while a list is on its way go in the next one", async () => {
  const s = setup(); await s.give([]); s.w.during = () => { void s.give([ev("b", "15:35", "16:00")]); };
  await s.give([ev("a", "14:35", "15:00")]); expect(s.lists().slice(1).map(([, m]) => m[0][0])).toEqual([min("14:05"), min("15:05")]);
});

test("home's clock an hour or 90 seconds off: the same minutes go, and Cain hears once past 2 minutes, and again when it is off again", async () => {
  for (const ahead of [-60, -1.5, 1.5, 60]) {
    const s = setup(), off = Math.abs(ahead) > 2; s.t.ahead = ahead * MIN;
    await s.give([ev("a", "14:25", "15:00", { a: 0 }), ev("b", "14:55", "15:20")]); await s.run("15:01", MIN);
    expect([ahead, s.lists()[0][1], s.health]).toEqual([ahead, [[min("14:25"), min("14:25")], [min("14:25"), min("14:55")]], off ? [CLOCK_LINE] : []]);
    s.t.ahead = 0; await s.run("16:02", MIN); s.t.ahead = 5 * MIN; await s.run("17:03", MIN); expect(s.health.length).toBe(off ? 2 : 1);
  }
});

test("days with no reminder settings: each event keeps the minutes last read in this run, at its new time", async () => {
  const s = setup(), un = (k: string, from: string) => ev(k, from, "17:00", { a: undefined }); await s.give([un("a", "14:35")], null); expect([s.lists(), s.health]).toEqual([[["dry", []]], []]);
  await s.give([ev("a", "14:45", "17:00"), ev("b", "14:50", "17:00"), ev("none", "14:55", "17:00", { a: null })]); expect(s.lists().at(-1)![1]).toHaveLength(2);
  for (const n of [1, 2]) { await s.give([un("a", "15:00"), un("none", "14:55"), un("new", "15:10")], null); expect([n, s.lists().at(-1)![1], s.health]).toEqual([n, [[min("14:30"), min("15:00")]], [MINUTES_LINE]]); }
  s.restart("off"); await s.give([ev("a", "15:00", "17:00")]); await s.give([un("a", "15:00")], null); expect(s.health).toHaveLength(1);
});

test("dry, and no reminder settings in the half hour since the App started: a line for Cain, once, and after a restart too; never while off", async () => {
  for (const state of ["dry", "off"] as const) for (const days of [true, false]) {
    const s = setup(state), said = () => s.health.filter((l) => l === NONE_LINE).length, one = state === "off" ? 0 : 1, bare = async () => { if (days) await s.give([ev("a", "19:30", "20:00", { a: undefined })], null); };
    await bare(); await s.run("14:29"); expect([state, days, said()]).toEqual([state, days, 0]);
    await s.run("14:31"); await bare(); await s.run("15:30", MIN); expect([state, days, said()]).toEqual([state, days, one]);
    s.restart(); await bare(); await s.run("16:01", MIN); await s.run("17:00", MIN); expect([state, days, said()]).toEqual([state, days, 2 * one]);
    s.restart(); await s.give([]); await bare(); await s.run("18:00", MIN); expect([state, days, said()]).toEqual([state, days, 2 * one]);
  }
});

test("days it can't work out: Cain hears once, the list before stands, the calendar's upload goes on, and the next days that can be are taken", async () => {
  const s = setup(); await s.give([ev("a", "14:35", "15:00")]); const n = s.lists().length;
  for (let i = 0; i < 2; i++) { s.take({ v: 1, tz: "America/New_York", read: { alerts: "x" }, events: null } as unknown as DaysAhead); await s.tick(); }
  expect([s.health, s.logs, s.lists().length]).toEqual([[OWN_LINE("the days")], ["[cain] link: reminders: an error of its own (the days)"], n]);
  await s.give([ev("a", "14:45", "15:00")]); expect(s.lists().at(-1)![1]).toEqual([[min("14:15"), min("14:45")]]);
});

test("one part that throws stops no other, and Cain hears of it once", async () => {
  const s = setup(), F = Intl.DateTimeFormat; Object.assign(Intl, { DateTimeFormat: class { constructor() { throw new Error("no such zone"); } } });
  try {
    await s.give([ev("a", "14:35", "15:00")]); await s.run("14:20"); expect([s.w.last.state, s.lists().at(-1)![1].length, s.health]).toEqual(["dry", 1, [OWN_LINE("the day's count")]]);
  } finally { Object.assign(Intl, { DateTimeFormat: F }); }
});

test("a list that didn't go: how often it is tried, one line in the log, new days wait their turn", async () => {
  const s = setup(); await s.give([]); s.w.silent = true; const { asked } = s.w, at: number[] = []; await s.give([ev("a", "19:30", "20:00")]);
  for (let n = s.w.asked; s.t.now < T("14:30"); ) { s.t.now += TICK_MS; await s.tick(); if (s.w.asked > n) { n = s.w.asked; at.push((s.t.now - T("14:00")) / 1000); } }
  expect([s.w.asked - asked - at.length, at]).toEqual([2, [15, 45, 105, 225, 465, 765, 1065, 1365, 1665]]);
  const n = s.w.asked; for (let i = 0; i < 5; i++) await s.give([ev("a", "19:35", "20:00")]); expect(s.w.asked).toBe(n);
  s.w.silent = false; await s.run("14:36"); expect(s.lists().at(-1)).toEqual(["dry", [[min("19:05"), min("19:35")]]]);
  expect([s.logs, s.health]).toEqual([["[cain] link: reminders: the list didn't go (no answer); trying again", "[cain] link: reminders: it goes again"], []]);
  s.w.silent = true; await s.give([]); await s.run("14:38"); s.w.silent = false; await s.run("14:40"); await s.give([]); expect(s.logs).toEqual([...s.logs.slice(0, 2), ...s.logs.slice(0, 2)]);      // each time it begins
  // Taken, but its answer was lost.
  s.w.lost = true; await s.give([]); s.w.lost = false; await s.run("14:42"); const ns = s.w.puts.map((l) => l.n); expect([new Set(ns).size, s.w.last.n]).toEqual([ns.length, Math.max(...ns)]);
});

test("a list that isn't newer, or is for another store: the next goes at once, past the one held; no line", async () => {
  const s = setup(); await s.give([]); const n = (s.w.last.n = T("14:36") + 24 * 60 * MIN); await s.give([ev("a", "19:30", "20:00")]);
  expect([s.w.tries.at(-1)!.n, s.lists().at(-1)![1].length]).toEqual([n + 1, 1]);
  s.w.last = newStore("store2"); await s.run("15:01"); expect([s.w.last.store, s.lists().at(-1)![1].length, s.logs, s.health]).toEqual(["store2", 1, [], []]);
});

test("a site that says so every time: four in one turn, then it waits as for any that fails; one line in the log, one for Cain, and its end", async () => {
  for (const state of ["dry", "off"] as const) {
    const s = setup(state); await s.give([]); s.restart(); s.w.again = true; const { asked } = s.w; await s.tick(); expect([state, s.w.asked - asked]).toEqual([state, 4]);
    s.t.now += 10_000; await s.tick(); expect(s.w.asked - asked).toBe(4);
    await s.run("14:59"); const why = "it said 4 times that one isn't newer, or is for another store";
    expect([state, s.w.asked - asked <= 4 * 16, s.logs, s.health.filter((l) => l === refusedLine(why)).length]).toEqual([state, true, [`[cain] link: reminders: the site refused the list (${why})`, ...s.logs.slice(1)], 1]);
    s.w.again = false; await s.run("15:05"); expect([s.w.last.state, s.logs.at(-1)]).toEqual([state, "[cain] link: reminders: it goes again"]);
  }
});

test("a list refused for what it is: a line for Cain, once, and no other until the hour, or new days; at the highest number the same, and off still goes", async () => {
  const s = setup(); await s.give([]); const { asked } = s.w;
  const no = () => { s.w.gate = [400, { store: "store1", n: 5, state: "dry", now: s.t.now, holds: false, fired: [], error: "moments: not at most 400" }]; }; no();
  await s.give([ev("a", "14:35", "15:00")]); await s.run("14:30"); expect([s.w.asked - asked, s.health]).toEqual([1, [refusedLine("status 400")]]);
  no(); await s.give([]); expect(s.w.asked - asked).toBe(2); await s.run("15:29", MIN); no(); await s.run("15:31", MIN); expect([s.w.asked - asked, s.logs]).toEqual([3, ["[cain] link: reminders: the site refused the list (status 400)"]]);
  const h = setup(); await h.give([]); h.w.last.n = Number.MAX_SAFE_INTEGER; h.w.tries.length = 0; await h.give([]); await h.run("14:30");
  expect([h.w.tries.length, h.health]).toEqual([1, [refusedLine(STUCK)]]); h.restart("off"); await h.run("14:31"); expect(h.w.last.state).toBe("off");
  // An answer that isn't the list's own is tried again like any other.
  for (const gate of [[403, { error: "x" }], [400, { error: "not JSON" }], [200, { ok: true }], [409, null]] as [number, unknown][]) {
    const g = setup(); g.w.gate = gate; await g.give([]); await g.run("14:10"); expect([gate[0], g.health]).toEqual([gate[0], [CHANGED]]);
    g.w.gate = null; await g.run("14:16"); expect(g.lists()).toHaveLength(1);
  }
});

test("with no tokens nothing is tried", async () => {
  const s = setup(); s.w.tokens = false; await s.give([]);
  expect([s.w.asked, s.logs]).toEqual([0, ["[cain] link: reminders: the list didn't go (the site's tokens aren't set up); trying again"]]);
});

test("the App hands it the days as they are taken and ticks it; the option offers off, as it ships, and dry", () => {
  const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8"), main = read("rootfs/opt/cain/link/main.ts");
  for (const x of ["dir: DIR, now: Date.now, steady: () => performance.now()", "took: (days) => reminders.take(days)", "health: (line) => link.relayLine(line) });", "setInterval(() => { void reminders.tick(); }, TICK_MS)", "const remindersAre = reminderState(options()?.site_reminders);"]) expect([x, main.split(x).length]).toEqual([x, 2]);
  expect(read("config.yaml").match(/^  site_reminders: .*$/gm)).toEqual(['  site_reminders: "off"', "  site_reminders: list(off|dry)?"]);
});

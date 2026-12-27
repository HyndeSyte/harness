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
import { CLOCK_LINE, lateLine, LINES_MAX, MINUTES_LINE, NO_OPTIONS, NO_WORD, NONE_LINE, NONE_MS, OWN_LINE, Reminders, reminderState, STEP_LINE, STUCK, TICK_MS } from "../rootfs/opt/cain/link/reminders";

const T = (s: string) => Date.parse(`2027-01-05T${s}:00Z`), MIN = 60_000;
const min = (s: string) => minuteOf(T(s));
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const ev = (k: string, s: string, e: string, more: Partial<DayEvent> = {}): DayEvent => ({ k, t: "Zebra haircut", s: `2027-01-05T${s}:00Z`, e: `2027-01-05T${e}:00Z`, c: "me", a: 30, p: "12 Elm Street", ...more });

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function setup(state: string | null = "dry") {
  const dir = mkdtempSync(join(tmpdir(), "reminders-")), told = join(dir, "reminders-told"); dirs.push(dir);
  const pair = generateKeyPairSync("ed25519"), pub = createPublicKey(pair.privateKey);
  const t = { now: T("14:00"), ahead: 0, tried: 0 };       // `ahead`: home's clock past the site's
  const w = { state, tries: [] as Moments[], puts: [] as Moments[], asked: 0, gate: null as null | [number, unknown], again: false, silent: false, lost: false, tokens: true, key: true as boolean | null, deaf: false, last: newStore("store1"), during: null as null | (() => void), took: 0, good: true };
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
  const make = () => new Reminders({ host: "ingest.example.com", dir, now: () => t.now + t.ahead, steady: () => t.now - T("14:00") + 777.25, fetch: fetch as unknown as typeof globalThis.fetch, state: () => reminderState(w.state === null ? null : { site_reminders: w.state }), log: (l) => void logs.push(l), health: (x) => { if (w.deaf) throw new Error("deaf"); health.push(x); },
    tokens: () => (w.tokens ? { id: "fake-id", secret: "fake-secret", token: "fake-publisher" } : null), signer: () => { t.tried = t.now; if (w.key === null) throw new Error("key"); return w.key ? { key_id: "k1", sign: (b) => sign(null, b, pair.privateKey).toString("base64") } : null; } });
  let r = make();
  const give = async (events: DayEvent[], alerts: string | null = iso(t.now)) => {
    r.take({ v: 1, made: iso(t.now + t.ahead), tz: "America/New_York", from: "2027-01-05", to: "2027-02-15", read: { me: iso(t.now), family: null, work: null, alerts }, events, work: [] } satisfies DaysAhead);
    await r.idle(); await r.tick();
  };
  const run = async (to: string, step = TICK_MS) => { while (t.now < T(to)) { t.now = Math.min(t.now + step, T(to)); await r.tick(); } };
  const restart = (to: string | null = w.state) => { w.state = to; r = make(); };
  const word = () => readFileSync(told, "utf8"), lists = () => w.puts.map((p) => [p.state, p.moments] as const);
  return { dir, told, word, t, w, logs, health, give, run, restart, lists, tick: () => r.tick(), take: (d: DaysAhead) => r.take(d) };
}
const drive = (s: string, e: string, o: string, t = DRIVE_THERE) => ev(`drive-${s.replace(":", "")}`, s, e, { c: "drive", o, t, a: undefined });
const NO_ANSWER = lateLine("no answer"), logged = (l: string) => `[cain] link: reminders: ${l.replace(/ The Cain App's log has.*/, "")}`;

test("each calendar brings its minutes: one an event, back from the drive, nothing else of it", async () => {
  const s = setup(); await s.give([drive("19:05", "19:30", "a"), ev("a", "19:30", "20:15"), drive("20:15", "20:40", "a", DRIVE_BACK), ev("b", "21:00", "22:00", { a: null }), ev("c", "22:00", "23:00", { a: undefined }), ev("d", "23:00", "23:30", { a: 0 })]);
  expect(s.w.tries).toEqual([{ v: 1, store: "store1", n: T("14:00"), state: "dry", moments: [[min("18:35"), min("19:30")], [min("23:00"), min("23:00")]] }]);
  expect(/Zebra|Elm|drive|me|"a"/.test(JSON.stringify(s.lists()) + s.logs.join())).toBe(false);
});

test("off: nothing goes or is asked with no word on disk, or off; with any other, or one that can't be read, one off with no minute, then nothing", async () => {
  for (const [word, asked] of [[null, 0], ["off", 0], ["dry", 2], ["-", 2], ["?", 2], ["on", 2], ["zebra", 2], ["", 2]] as const) {
    const s = setup("off"); if (word !== null) writeFileSync(s.told, word); if (!asked) s.w.gate = [404, { error: "not found" }]; await s.tick(); await s.give([ev("a", "14:35", "15:00")]); await s.run("17:30", MIN);
    expect([word, s.w.asked, s.lists(), s.logs, s.health, readdirSync(s.dir)]).toEqual([word, asked, asked ? [["off", []]] : [], [], [], word === null ? [] : ["reminders-told"]]); if (asked) expect(s.word()).toBe("off");
  }
  const u = setup("off"); mkdirSync(u.told); await u.tick(); expect(u.lists()).toEqual([["off", []]]); rmSync(u.told, { recursive: true }); await u.run("14:40"); expect([u.word(), u.health]).toEqual(["off", []]);
  const v = setup("off"); mkdirSync(v.told); v.w.silent = true; await v.run("14:05"); rmSync(v.told, { recursive: true }); await v.run("14:20"); expect(v.health).toEqual([]);
  // No first dry list goes before its word is written, so a later off knows there is one to end.
  const n = setup(); mkdirSync(`${n.told}.tmp`); await n.give([]); await n.run("14:11"); expect([n.w.asked, n.health]).toEqual([0, [lateLine(NO_WORD)]]); rmSync(`${n.told}.tmp`, { recursive: true }); await n.run("14:16"); expect([n.word(), n.health.slice(1)]).toEqual(["dry", [STEP_LINE]]);
  const l = setup(); l.w.lost = true; await l.give([]); l.w.lost = false; l.restart("off"); await l.tick(); expect([l.lists().at(-1), l.word()]).toEqual([["off", []], "off"]);
  expect(["dry", "off", undefined, "", null, "on"].map((site_reminders) => reminderState({ site_reminders }))).toEqual(["dry", "off", "off", null, null, null]);
  expect([{}, null, [], "off", 1].map(reminderState)).toEqual(["off", null, null, null, null]);
});

test("a 404, in a dry run or for the off after one, is a failure like any other", async () => {
  for (const state of ["off", "dry"]) {
    const s = setup(state); writeFileSync(s.told, "dry"); s.w.gate = [404, { error: "not found" }]; await s.give([]); await s.run("14:11"); expect([state, s.health]).toEqual([state, [lateLine("status 404")]]);
    s.w.gate = null; await s.run("14:16"); expect([s.w.last.state, s.word(), s.health.slice(1)]).toEqual([state, state, [STEP_LINE]]);
  }
});

test("the word settled, then 10 minutes with nothing taken: one line for Cain with the reason, one when it goes again", async () => {
  const body = { store: "store1", n: T("14:00"), state: "dry", now: T("14:00"), holds: true, fired: [] };
  for (const [why, wrong] of [["the signing key can't be read", { key: false }], ["an error of its own", { key: null }], ["the site's tokens aren't set up", { tokens: false }], ["status 503", { gate: [503, null] }],
    ["status 400", { gate: [400, { ...body, error: "x" }] }], ["its answer is of another version", { gate: [200, { ...body, v: 2 }] }], ["it says the switch is off", { gate: [200, { ...body, state: "off" }] }],
    ["it said 4 times that one isn't newer, or is for another store", { again: true }], [STUCK, { last: { ...newStore("store1"), n: Number.MAX_SAFE_INTEGER } }]] as const) {
    const s = setup(); await s.give([ev("a", "14:35", "15:00")]); expect(s.word()).toBe("dry"); s.t.now += 5000; Object.assign(s.w, wrong); await s.give([]);
    await s.run("14:10"); expect([why, s.health]).toEqual([why, []]); await s.run("14:59"); expect([s.health, s.logs]).toEqual([[lateLine(why)], [logged(`the list wasn't taken (${why}); trying again`), logged(lateLine(why))]]);
    Object.assign(s.w, { key: true, tokens: true, gate: null, again: false }); if (why === STUCK) s.w.last = newStore("store2"); await s.run("15:06");
    expect([why, s.health.slice(1), s.logs.slice(2), s.lists().at(-1)]).toEqual([why, [STEP_LINE], [logged("it goes again"), logged(STEP_LINE)], ["dry", []]]);
  }
});

test("Cain hears once in each run; while nothing reaches him the lines wait, and go in order", async () => {
  const s = setup(); await s.give([]); s.w.silent = s.w.deaf = true; await s.give([]); await s.run("14:20"); s.w.silent = false; await s.run("14:30"); expect([s.word(), s.health]).toEqual(["dry", []]);
  s.w.silent = true; await s.give([]); await s.run("14:50"); s.w.deaf = false; await s.tick(); expect(s.health).toEqual([NO_ANSWER, STEP_LINE, NO_ANSWER]); await s.run("15:10"); expect(s.health).toHaveLength(3);
  s.restart(); await s.give([]); await s.run("15:30"); expect(s.health.slice(3)).toEqual([NO_ANSWER]);
  s.w.silent = false; await s.run("15:36"); s.w.deaf = true; s.health.length = 0; for (let i = 0; i < LINES_MAX; i++) { await s.give([], null); await s.give([]); } s.t.ahead = 60 * MIN; await s.give([]); s.w.deaf = false; await s.tick();
  expect([s.health.length, s.health[0], s.health.at(-1)]).toEqual([LINES_MAX, MINUTES_LINE, CLOCK_LINE]);
});

test("his choice not known, at the start or later, unreadable or a word it doesn't have: nothing goes, though the tokens can be read; Cain hears after 10 minutes, and when it is known", async () => {
  for (const [was, bad] of [["", null], ["dry", null], ["dry", "zebra"], ["dry", ""], ["off", null], ["off", "on"]] as const) {
    const s = setup(was ? "dry" : null); await s.give([]); if (was === "off") { s.w.state = "off"; await s.tick(); } const { asked } = s.w, n = s.w.puts.length; s.w.state = bad;
    await s.give([ev("a", "19:35", "20:00")]); await s.run("14:09"); expect(s.health).toEqual([]); await s.run("15:10", MIN); expect([was, bad, s.w.asked, existsSync(s.told), s.health]).toEqual([was, bad, asked, !!was, [lateLine(NO_OPTIONS)]]);
    s.w.state = was || "dry"; await s.tick(); expect([was, s.lists().slice(n).map(([st, m]) => [st, m.length]), s.health.slice(1)]).toEqual([was, was === "off" ? [] : [["dry", 1]], [STEP_LINE]]);
  }
});

test("a choice that changes in a run: off goes at once, no dry one after it; dry, none until his settings are read", async () => {
  const s = setup(); await s.give([]); s.w.silent = true; await s.give([]); await s.run("14:04"); s.w.silent = false; s.w.state = "off"; s.w.tries.length = 0; await s.tick(); expect(s.w.last.state).toBe("off"); await s.give([]); await s.run("16:00", MIN); expect(s.w.tries.map((l) => l.state)).toEqual(["off"]);
  const o = setup(null); await o.run("14:11"); o.w.state = "dry"; await o.run("14:20"); expect([o.w.asked, o.health]).toEqual([0, [lateLine(NO_OPTIONS)]]); await o.give([]); expect([o.w.last.state, o.health[1]]).toEqual(["dry", STEP_LINE]);
});

test("a restart against a site with a list: it keeps it until his reminder settings have come, however long; of none of those Cain hears after 30 minutes, not 10", async () => {
  const s = setup(), a = ev("a", "19:30", "20:00"), bare = [ev("a", "19:30", "20:00", { a: undefined })]; await s.give([a]); const { asked } = s.w, held = s.lists().at(-1);
  s.restart(); await s.tick(); await s.give(bare, null); await s.run("14:29"); expect([NONE_MS, s.health]).toEqual([30 * MIN, []]); await s.run("14:31"); expect([s.w.asked, s.lists().at(-1), s.health]).toEqual([asked, held!, [NONE_LINE]]);
  await s.give([a, ev("b", "20:30", "21:00")]); expect([s.lists().at(-1)![1].length, s.health]).toEqual([2, [NONE_LINE]]);
});

test("whatever fails, in whatever order: nothing goes while his choice isn't known, and Cain hears once of each outage over 10 minutes, then once of its end, however late", async () => {
  let seed = 7, lines = 0; const rnd = (n: number) => (seed = (seed * 16807) % (2 ** 31 - 1)) % n;
  for (let run = 0; run < 60; run++) {
    const s = setup(), { w, t } = s, gate = (status: number, b: unknown) => () => { w.gate = [status, b]; }, dir = () => existsSync(s.told) && statSync(s.told).isDirectory(); let since: number | null = null, said = false, days = false, then: State = "dry", last: State | null = null, want: string[] = [];
    const heard = () => s.health.filter((l) => l !== NONE_LINE).map((l) => (/in step for 10/.test(l) ? "late" : l));
    const faults = [() => { w.silent = true; }, gate(503, null), gate(404, { error: "not found" }), () => gate(400, { ...w.last, now: 1, holds: true, fired: [], error: "x" })(), () => { w.again = true; }, () => { w.lost = true; }, () => { w.tokens = false; }, () => { w.key = false; }, () => { w.last = newStore(`s${t.now}`); }];
    for (let i = 0; i < 700; i++) {
      t.now += 20_000; if (!rnd(60)) Object.assign(w, { silent: false, gate: null, again: false, lost: false, tokens: true, key: true }); if (!rnd(60)) faults[rnd(faults.length)]();
      if (!rnd(150) && dir()) rmSync(s.told, { recursive: true }); if (!rnd(50)) w.deaf = !rnd(2);
      if (!i || !rnd(250)) {    // a start: what waited to be said is gone, the word's file good or not
        s.restart(rnd(4) ? then : null); if (!rnd(3)) { rmSync(s.told, { recursive: true, force: true }); mkdirSync(s.told); } since = last = null; days = said = w.deaf = false; w.good = true; want = heard();
      }
      if (!rnd(200)) then = then === "dry" ? "off" : "dry"; if (!rnd(40)) w.state = [then, then, null, "zebra"][rnd(4)];      // the file changes in a run, can't be read, or has a word it shouldn't
      const is = reminderState(w.state === null ? null : { site_reminders: w.state }); if (is && is !== last) { last = is; w.good = true; }
      const { took, asked } = w; t.tried = 0; if (!rnd(20)) { days = true; await s.give([ev("a", "23:30", "23:59")]); } else await s.tick();
      if (!is) expect([run, i, t.tried, w.asked]).toEqual([run, i, 0, asked]); if (t.tried) w.good = w.took > took;
      const done = is === "off" && !dir() && (!existsSync(s.told) || s.word() === "off"), bad = !is || dir() || (!done && !w.good);
      if (bad) { since ??= t.now; if (!said && t.now - since >= 10 * MIN) { said = true; want.push("late"); lines++; } } else if (is === "off" || days) { since = null; if (said) { said = false; want.push(STEP_LINE); } }
      const got = heard(); expect([run, i, got]).toEqual([run, i, w.deaf ? want.slice(0, got.length) : want]);
    }
  }
  expect(lines).toBeGreaterThan(200);
}, 60_000);

test("dry counts what would have gone, a line a day that turns at his midnight, two in a minute as two; after a restart, only what came due since", async () => {
  const m = setup(), night = { s: "2027-01-06T05:00:00Z", e: "2027-01-06T06:00:00Z", a: 0 }; m.t.now = T("23:00") + 5 * 60 * MIN; await m.give([ev("a", "", "", night), ev("b", "", "", { ...night, s: "2027-01-06T05:20:00Z", a: 20 }), ev("c", "", "", { ...night, s: "2027-01-06T04:30:00Z" })]);
  for (let i = 0; i < 1800; i++) { m.t.now += MIN; await m.tick(); } expect(m.logs).toEqual(["Jan 5, dry run: 1 would have gone", "Jan 6, dry run: 2 would have gone"].map(logged));
  const b = setup(), a = ev("a", "14:35", "17:00"); await b.give([a]); await b.run("14:20"); b.restart(); await b.give([a, ev("b", "14:50", "17:00")]); await b.run("14:30"); b.t.now += 1440 * MIN; await b.tick(); expect(b.logs).toEqual([logged("Jan 5, dry run: 1 would have gone")]);
});

test("days that come while a list is out go in the next", async () => {
  const s = setup(); await s.give([]); s.w.during = () => { void s.give([ev("b", "15:35", "16:00")]); };
  await s.give([ev("a", "14:35", "15:00")]); expect(s.lists().slice(1).map(([, m]) => m[0][0])).toEqual([min("14:05"), min("15:05")]);
});

test("home's clock an hour or 90 seconds off: the same minutes go, and Cain hears past 2 minutes", async () => {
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

test("days it can't work out: Cain hears once, and the list before stands", async () => {
  const s = setup(); await s.give([ev("a", "14:35", "15:00")]); const n = s.lists().length; for (const _ of [1, 2]) { s.take({ v: 1, tz: "America/New_York", read: { alerts: "x" }, events: null } as unknown as DaysAhead); await s.tick(); }
  expect([s.health, s.logs, s.lists().length]).toEqual([[OWN_LINE("the days")], [logged(OWN_LINE("the days"))], n]);
  await s.give([]); expect(s.lists().at(-1)![1]).toEqual([]); s.take({} as DaysAhead); await s.tick(); expect(s.health).toHaveLength(2);  // each time it begins
  s.take({ v: 1, tz: "No/Zone", read: { alerts: "x" }, events: [ev("a", "14:35", "15:00")] } as unknown as DaysAhead); await s.tick(); expect([s.lists().at(-1)![1].length, s.health.slice(2)]).toEqual([1, [OWN_LINE("the day's count")]]);
});

test("a list that didn't go: how often it is tried; new days wait", async () => {
  const s = setup(); await s.give([]); s.w.silent = true; const { asked } = s.w, at: number[] = []; await s.give([ev("a", "19:30", "20:00")]);
  for (let n = s.w.asked; s.t.now < T("14:30"); ) { s.t.now += TICK_MS; await s.tick(); if (s.w.asked > n) { n = s.w.asked; at.push((s.t.now - T("14:00")) / 1000); } }
  expect([s.w.asked - asked - at.length, at]).toEqual([2, [15, 45, 105, 225, 465, 765, 1065, 1365, 1665]]);
  const n = s.w.asked; for (let i = 0; i < 5; i++) await s.give([ev("a", "19:35", "20:00")]); expect(s.w.asked).toBe(n);
  s.w.silent = false; await s.run("14:36"); expect(s.lists().at(-1)![1]).toEqual([[min("19:05"), min("19:35")]]); const m = s.w.asked; await s.run("15:30"); expect(s.w.asked).toBe(m);
});

test("the App hands it the days as they are taken and ticks it; the option offers off and dry", () => {
  const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8"), main = read("rootfs/opt/cain/link/main.ts");
  for (const x of ["dir: DIR, now: Date.now, steady: () => performance.now()", "took: (days) => reminders.take(days)", "health: (line) => link.relayLine(line) });", "setInterval(() => { void reminders.tick(); }, TICK_MS)", "state: () => reminderState(options()),"]) expect([x, main.split(x).length]).toEqual([x, 2]);
  expect(read("config.yaml").match(/^  site_reminders: .*$/gm)).toEqual(['  site_reminders: "off"', "  site_reminders: list(off|dry)?"]);
});

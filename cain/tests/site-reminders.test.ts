// Reminders on his phone, the link's part that counts (link/reminders.ts). The site's end is a stand-in that takes a list by
// the shared rules (moments.ts) and checks each signature. A clock of its own; made-up values only.
import { afterAll, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DayEvent, DaysAhead } from "../rootfs/opt/cain/surface/shared/calendar";
import { DRIVE_BACK, DRIVE_THERE, dueOf } from "../rootfs/opt/cain/surface/shared/due";
import { appendSynced } from "../rootfs/opt/cain/link/auth";
import { fire, type Moment, minuteOf, type Moments, momentsBytes, newStore, type State, take as takes } from "../rootfs/opt/cain/surface/shared/moments";
import { CLOCK_LINE, lateLine, LINES_MAX, MINUTES_LINE, NO_CALENDAR, NO_DAYS, NO_KEEP, NO_MINUTES, NO_OPTIONS, NO_WORD, NONE_LINE, NONE_MS, UP_LINE, OWN_LINE, Reminders, reminderState, STEP_LINE, STUCK, TICK_MS } from "../rootfs/opt/cain/link/reminders";
import { handTo, MUTE_LINE, OFF_LINE, READ_MS } from "../rootfs/opt/cain/link/reminders";

// Times here are UTC; what he hears has New York's, 5 hours earlier.
const T = (s: string) => Date.parse(`2027-01-05T${s.length > 5 ? s : `${s}:00`}Z`), MIN = 60_000;
const min = (s: string) => minuteOf(T(s));
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const ev = (k: string, s: string, e: string, more: Partial<DayEvent> = {}): DayEvent => ({ k, t: "Zebra haircut", s: `2027-01-05T${s}:00Z`, e: `2027-01-05T${e}:00Z`, c: "me", a: 30, p: "12 Elm Street", ...more });

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function setup(state: string | null = "dry", holds = true) {
  const dir = mkdtempSync(join(tmpdir(), "reminders-")), told = join(dir, "reminders-told"); dirs.push(dir);
  const pair = generateKeyPairSync("ed25519"), pub = createPublicKey(pair.privateKey);
  const t = { now: T("14:00"), ahead: 0, tried: 0 };       // `ahead`: home's clock past the site's
  const w = { state, holds, open: [] as { at: number; end: number; from: number }[], ended: 0, old: false, list: [] as Moment[], fires: [] as string[], tries: [] as Moments[], puts: [] as Moments[], asked: 0, gate: null as null | [number, unknown], again: false, silent: false, lost: false, tokens: true, key: true as boolean | null, deaf: false, torn: false, usual: undefined as number | null | undefined, last: newStore("store1"), fed: true, mute: false, during: null as null | (() => void), took: 0, good: true };
  const push = (due: Moment[]) => { if (w.last.state === "on") for (const p of due) w.fires.push(`${iso(p[0] * MIN).slice(11, 16)} at ${iso(t.now).slice(11, 16)}`); };
  const alarm = () => { if (!w.last) return; const f = fire(w.list, t.now, w.last); w.last = f.held; push(f.due); };
  const arrive = (list: Moments) => { const a = takes(list, t.now, w.holds, w.last); if (a.status === 200) w.puts.push(list); w.last = a.held; w.list = a.keep ?? w.list; push(a.due); return a; };
  // What reaches him, by notice.sh's own rules: one that isn't of the switch ends as changed, one that stands is said once, an
  // end only of one that stands; one that stands says other troubles at once, by their key. lose: how many it doesn't take from here; stall: it never answers; gate: not before; unsure: how many it takes and says no.
  const x = { him: [] as string[], said: [] as string[], lost: [] as string[], up: "", key: "", gate: null as null | Promise<void>, unsure: 0, lose: 0, calls: 0, stall: false, broken: false };
  const alert = async (what: string | null, state: State | null, where = "", key = "") => {
    x.calls++; if (x.broken) throw new Error("broken"); if (x.stall) await new Promise(() => {}); if (x.gate) await x.gate; if (x.lose > 0) { x.lose--; return false; }
    if (!state && x.up) return true;
    if (x.up && state && state !== "on") { x.up = ""; x.him.push("changed"); }
    if (what ? !x.up || key !== x.key : what === "" && x.up) { if (what !== x.up) x.him.push(what || "end"); x.up = what!; x.key = key; if (what) x.said.push(`${what} ${where}`); }
    return !(what && x.unsure-- > 0);
  };
  const logs: string[] = [], health: string[] = [], cain: string[] = [];   // cain: with what he is to be told
  const fetch = async (url: string, init: { method: string; redirect: string; headers: Record<string, string>; body: string }) => {
    // What his phone showed (reminders-shown.test.ts).
    if (init.method === "GET") return Response.json({ v: 1, now: t.now, open: w.open, ended: w.ended }, { status: w.mute ? 500 : 200 });
    const h = init.headers; await null; w.asked++;
    expect([init.method, url, init.redirect, h["x-surface-publisher"], h["CF-Access-Client-Id"], h["CF-Access-Client-Secret"]]).toEqual(["PUT", "https://ingest.example.com/calendar/moments", "manual", "fake-publisher", "fake-id", "fake-secret"]);
    const b = JSON.parse(init.body);
    expect(verify(null, momentsBytes(b.list, b.key_id), pub, Buffer.from(b.sig, "base64"))).toBe(true);
    if (b.list.store) w.tries.push(b.list); else expect(b.list.moments).toEqual([]);  // the first only asks
    const then = w.during; w.during = null; then?.();
    if (w.silent) throw new Error("no answer");
    if (w.gate) { const [status, b] = w.gate as [number, any]; return Response.json(b?.now ? { ...b, now: t.now } : b, { status }); }
    if (w.again) w.last = { ...w.last, n: w.last.n + 10 * 24 * 60 * MIN };
    const a = arrive(b.list);
    if (w.lost) throw new Error("the answer is lost");
    if (a.status === 200) w.took++;
    return Response.json(a.answer, { status: a.status });
  };
  const make = () => new Reminders({ host: "ingest.example.com", dir, old: w.old, now: () => t.now + t.ahead, steady: () => t.now - T("14:00") + 777.25, fetch: fetch as unknown as typeof globalThis.fetch, state: () => reminderState(w.state === null ? null : { site_reminders: w.state }), log: (l) => void logs.push(l), health: (x) => { if (w.deaf) throw new Error("deaf"); cain.push(x); health.push(x.replace(/(with what they say\.) .*/, "$1")); if (w.torn) throw new Error("torn"); },
    alert, up: async () => "up",
    missed: async (words: string) => { x.lost.push(words); return true; },
    tokens: () => (w.tokens ? { id: "fake-id", secret: "fake-secret", token: "fake-publisher" } : null), signer: () => { t.tried = t.now; if (w.key === null) throw new Error("key"); return w.key ? { key_id: "k1", sign: (b) => sign(null, b, pair.privateKey).toString("base64") } : null; } });
  let r = make();
  // His days come again each 15 minutes, read anew, as the calendar App sends them; fed: false: none do.
  let held = null as null | [number, () => DaysAhead]; const post = (days: () => DaysAhead) => { held = [t.now, days]; r.take(days(), w.usual); };
  const settle = async () => { if (w.fed && held && t.now - held[0] >= 15 * MIN) post(held[1]); await r.tick(); if (!x.stall && !x.gate) await r.idle(); };
  const days = (events: DayEvent[], alerts: string | null = iso(t.now), read = {}) => ({ v: 1, made: iso(t.now + t.ahead), tz: "America/New_York", from: "2027-01-05", to: "2027-02-15", read: { me: iso(t.now + t.ahead), family: iso(t.now + t.ahead), work: null, alerts, ...read }, events, work: [[iso(t.now), iso(t.now + MIN)]] } satisfies DaysAhead);  // read.work null: its busy times are in no list, so none waits for it
  const give = async (events: DayEvent[], alerts: string | null = iso(t.now), read = {}) => {
    post(() => days(events, alerts, read));
    await settle(); await settle();
  };
  const run = async (to: string, step = TICK_MS) => { while (t.now < T(to)) { t.now = Math.min(t.now + step, T(to)); alarm(); await settle(); } };
  const restart = (to: string | null = w.state) => { w.state = to; r = make(); held = null; };
  const word = () => readFileSync(told, "utf8"), lists = () => w.puts.map((p) => [p.state, p.moments] as const);
  return { get r() { return r; }, x, arrive, dir, told, word, t, w, logs, health, cain, days, give, run, restart, lists, tick: settle, alarm, take: (d: DaysAhead) => r.take(d) };
}
const drive = (s: string, e: string, o: string, t = DRIVE_THERE) => ev(`drive-${s.replace(":", "")}`, s, e, { c: "drive", o, t, a: undefined });
// What is in its folder, but the file that every start makes.
const files = (s: { dir: string }) => readdirSync(s.dir).filter((f) => f !== "reminders-ever");
const NO_ANSWER = lateLine("no answer"), logged = (l: string) => `[cain] link: reminders: ${l.replace(/ The Cain App's log has.*/, "")}`;

test("each calendar brings its minutes: one an event, back from the drive, nothing else of it", async () => {
  const s = setup(); await s.give([drive("19:05", "19:30", "a"), ev("a", "19:30", "20:15"), drive("20:15", "20:40", "a", DRIVE_BACK), ev("b", "21:00", "22:00", { a: null }), ev("c", "22:00", "23:00", { a: undefined }), ev("d", "23:00", "23:30", { a: 0 })]);
  expect(s.w.tries).toEqual([{ v: 1, store: "store1", n: T("14:00"), state: "dry", moments: [[min("18:35"), min("19:30")], [min("23:00"), min("23:00")]] }]);
  expect(/Zebra|Elm|drive|me|"a"/.test(JSON.stringify(s.lists()) + s.logs.join())).toBe(false);
});

test("off: one off with no minute, then nothing; with no word on disk, or off, the site is asked all the same; one that answers 404 for ever, each hour, and Cain hears once", async () => {
  for (const [word, asked] of [[null, 4], ["off", 4], ["dry", 2], ["-", 2], ["?", 2], ["on", 2], ["zebra", 2], ["", 2]] as const) {
    const s = setup("off"); if (word !== null) writeFileSync(s.told, word); const old = asked === 4; if (old) s.w.gate = [404, { error: "not found" }]; await s.tick(); await s.give([ev("a", "14:35", "15:00")]); await s.run("17:30", MIN);
    expect([word, s.w.asked, s.lists(), s.logs.length, s.health, files(s)]).toEqual([word, asked, old ? [] : [["off", []]], old ? 2 : 0, old ? [OFF_LINE] : [], word === null ? [] : ["reminders-told"]]); if (!old) expect(s.word()).toBe("off");
  }
  const u = setup("off"); mkdirSync(u.told); await u.tick(); expect(u.lists()).toEqual([["off", []]]); rmSync(u.told, { recursive: true }); await u.run("14:40"); expect([u.word(), u.health]).toEqual(["off", []]);
  const v = setup("off"); mkdirSync(v.told); v.w.silent = true; await v.run("14:05"); rmSync(v.told, { recursive: true }); await v.run("14:20"); expect(v.health).toEqual([]);
  // No first dry list goes before its word is written, so a later off knows there is one to end.
  const n = setup(); mkdirSync(`${n.told}.tmp`); await n.give([]); await n.run("14:11"); expect([n.w.asked, n.health]).toEqual([0, [lateLine(NO_WORD)]]); rmSync(`${n.told}.tmp`, { recursive: true }); await n.run("14:16"); expect([n.word(), n.health.slice(1)]).toEqual(["dry", [STEP_LINE]]);
  const l = setup(); l.w.lost = true; await l.give([]); l.w.lost = false; l.restart("off"); await l.tick(); expect([l.lists().at(-1), l.word()]).toEqual([["off", []], "off"]);
  // No tokens: no site to ask.
  const k = setup(); k.w.tokens = false; await k.give([]); await k.run("14:11"); expect([k.health, existsSync(k.told)]).toEqual([[lateLine("the site's tokens aren't set up")], false]); k.restart("off"); await k.run("16:30", MIN); expect([k.w.asked, k.health.length]).toEqual([0, 1]);
  expect(["dry", "off", undefined, "", null, "on", "On", true].map((site_reminders) => reminderState({ site_reminders }))).toEqual(["dry", "off", "off", null, null, "on", null, null]);
  expect([{}, null, [], "off", 1].map(reminderState)).toEqual(["off", null, null, null, null]);
});

test("an off that only makes sure, and the signing key can't be read: Cain hears after an hour like of any other; with no tokens there is no site", async () => {
  for (const [wrong, why, lines] of [[{ key: false }, "the signing key can't be read", 1], [{ key: null }, "an error of its own", 1], [{ silent: true }, "no answer", 1], [{ tokens: false }, "", 0]] as const) {
    const s = setup("off"); Object.assign(s.w, wrong); await s.run("14:59"); expect([why, s.health]).toEqual([why, []]); await s.run("17:30", MIN);
    expect([why, s.health, s.logs]).toEqual([why, lines ? [OFF_LINE] : [], lines ? [logged(`the site hasn't said off (${why}); it is asked again each hour`), logged(OFF_LINE)] : []]);
    Object.assign(s.w, { key: true, silent: false, tokens: true }); await s.run("18:31", MIN); expect([s.word(), s.x.him]).toEqual(["off", []]);
  }
});

test("a site with no part for reminders: quiet while the folder proves that none was ever on; without that proof, or at any other answer, Cain hears", async () => {
  const none = [404, { error: "not found" }] as [number, unknown], ever = (s: ReturnType<typeof setup>) => readFileSync(join(s.dir, "reminders-ever"), "utf8");
  const start = (old: boolean, gate: [number, unknown] | null = none, state = "off") => { const s = setup(state); s.w.old = old; s.w.gate = gate; rmSync(join(s.dir, "reminders-ever")); s.restart(); return s; };
  // As his App and site are now: asked each hour and at each start, and quiet. Once the site has the part, it says off.
  const s = start(true); await s.give([]); await s.run("17:59", MIN); expect([s.w.asked, s.health, s.logs.length, ever(s)]).toEqual([4, [], 1, "never"]);
  s.w.old = false; s.restart(); await s.tick(); expect(s.w.asked).toBe(5); s.t.now += 59 * MIN; await s.tick(); expect(s.w.asked).toBe(5); s.t.now += MIN; s.w.gate = null; await s.tick(); expect([s.w.asked, s.word(), s.health]).toEqual([7, "off", []]);
  // Anything else that comes instead of its off is no such site.
  for (const gate of [[404, null], [404, { error: "x" }], [503, { error: "not found" }]] as [number, unknown][]) { const o = start(true, gate); await o.run("15:30", MIN); expect([gate, o.health]).toEqual([gate, [OFF_LINE]]); }
  // A folder that is new or was lost has no such proof: the same site is asked each hour, and Cain hears.
  const l = start(false); await l.run("15:30", MIN); expect([l.w.asked, l.health, ever(l)]).toEqual([2, [OFF_LINE], "maybe"]);
  // Turned on at such a site, none goes as on: he hears, and off is quiet again.
  const n = start(true, none, "on"); await n.give([ev("a", "14:35", "15:00")]); await n.run("14:20"); expect([n.x.him, n.w.puts, ever(n)]).toEqual([["stuck"], [], "never"]); n.restart("off"); const lines = n.health.length; await n.run("17:00", MIN); expect(n.health.slice(lines)).toEqual([]);
  // One went as on: the proof is gone before it goes, and then all of the folder is. The off still reaches the site, or Cain hears that it can't.
  for (const gate of [null, none]) {
    const o = start(true, null, "on"); await o.give([ev("a", "15:30", "16:00")]); expect([o.w.last.state, ever(o)]).toEqual(["on", "maybe"]); rmSync(o.told); if (gate) { rmSync(join(o.dir, "reminders-ever")); o.w.old = false; }
    o.w.gate = gate; o.restart("off"); await o.run("15:30", MIN); expect([o.w.last.state, o.health]).toEqual(gate ? ["on", [OFF_LINE]] : ["off", []]);
  }
});

// Its proof can't be read or written at the start, and `never` stays on disk or comes back at the next: whatever the start found, "maybe" is there first.
test("no list goes as on before the file says that one may have; while it can't be written none does, and he hears", async () => {
  for (const [how, old, name] of [["not read", true, ""], ["not written", false, ".tmp"], ["read, not written", true, ".tmp"]] as const) {
    const s = setup("on"), file = join(s.dir, "reminders-ever"), at: string[] = []; s.w.old = old; rmSync(file); if (how === "read, not written") writeFileSync(file, "never");
    const watch = () => { s.w.during = () => { watch(); if (s.w.tries.at(-1)?.state === "on") at.push(readFileSync(file, "utf8")); } }; watch();
    mkdirSync(file + name); s.restart(); await s.give([ev("a", "15:30", "16:00")]); await s.run("14:12"); expect([how, at, s.x.him]).toEqual([how, [], ["stuck"]]);
    // It works again. All that go as on from here find it there.
    rmSync(file + name, { recursive: true }); await s.run("15:20"); expect([how, s.w.last.state, at.length > 0, new Set(at), s.x.him]).toEqual([how, "on", true, new Set(["maybe"]), ["stuck", "end"]]);
    // Written once in a run: a folder that fails later holds nothing back.
    mkdirSync(file + ".tmp"); const n = s.w.tries.length; await s.run("16:25"); expect([how, s.w.tries.length > n, s.w.last.state, s.x.him]).toEqual([how, true, "on", ["stuck", "end"]]); rmSync(file + ".tmp", { recursive: true });
    // Then what the site last said is lost and the site has no such part: that is told, and asked each hour.
    rmSync(s.told); Object.assign(s.w, { old: true, gate: [404, { error: "not found" }] }); s.restart("off"); const asked = s.w.asked; await s.run("18:35", MIN); expect([how, s.w.asked - asked, s.health.slice(-1)]).toEqual([how, 3, [OFF_LINE]]);
  }
});

test("the last good time counts only from a run cut off just now", async () => {
  const a = ev("a", "14:42", "15:00"), at = (s: ReturnType<typeof setup>, good: number, alive: number, fine = 0) => `${s.t.now + good * MIN} ${s.t.now + alive * MIN} ${fine} 0`;
  for (const [what, text, his] of [["cut off in an outage", (s) => at(s, -30, -1), ["stuck"]], ["an hour off", (s) => at(s, -90, -60), []], ["a backup's", (s) => at(s, -5000, -4990), []], ["ahead", (s) => at(s, -30, 1), []], ["good when cut off", (s) => at(s, -8, -8, 1), []], ["bad all of its time", (s) => at(s, -8, -8), ["stuck"]], ["good after its end", (s) => at(s, -9, -9.5), []],
    ["weeks of outage", (s) => at(s, -500 * 60, -1), []],
    ["one time, as from before", (s) => `${s.t.now - 30 * MIN}`, []], ["1970", () => "1 2", []], ["no number", () => "Infinity Infinity", []], ["none", () => "", []]] as [string, (s: ReturnType<typeof setup>) => string, string[]][]) {
    const s = setup("on"); await s.give([a]); await s.run("14:10"); writeFileSync(join(s.dir, "reminders-well"), text(s)); s.w.silent = true; s.restart(); await s.give([a]); await s.run("14:14"); expect([what, s.x.him]).toEqual([what, his]);
  }
});

test("one that came due while the App was cut off counts; a run cut off in a turn that hung was not good to its end", async () => {
  const s = setup("on"), a = ev("a", "14:53", "15:00"); await s.give([a]); await s.run("14:22"); s.t.now += 2 * MIN; s.w.silent = true; s.restart(); await s.give([a]); await s.run("14:32"); expect(s.x.him).toEqual([]); await s.run("14:40"); expect(s.x.him).toEqual(["stuck"]);
  const h = setup("on"), b = ev("b", "14:38", "15:00"); await h.give([b]); await h.run("14:05"); (h.r as any).list = () => new Promise(() => {}); while (h.t.now < T("14:12")) { h.t.now += TICK_MS; void h.r.tick(); await new Promise((ok) => setTimeout(ok, 0)); }
  h.w.silent = true; h.restart(); await h.give([b]); await h.run("14:18"); expect(h.x.him).toEqual(["stuck"]);
  // Good again after a restart, one came due then, and no list is taken later with none due: nothing to tell.
  const g = setup("on"), c = ev("c", "14:50", "15:00"); await g.give([c]); await g.run("14:10"); g.restart(); await g.give([c]); await g.run("14:30"); g.w.silent = true; await g.give([c, ev("d", "18:00", "19:00")]); await g.run("14:49"); expect([g.w.fires, g.x.him]).toEqual([["14:20 at 14:20"], []]);
});

test("a line about an alert that can't be written ends nothing else of it", async () => {
  const s = setup("on"); await s.give([]); s.x.broken = true; const r = s.r as any, { is } = r; let threw = 0; r.is = (what: string, ...a: unknown[]) => { if (what === "his alerts" && a[0]) { threw++; throw new Error("x"); } return is.call(r, what, ...a); };
  s.w.silent = true; await s.give([ev("a", "14:38", "15:00")]); await s.run("14:14"); await r.idle(); expect([threw > 0, s.x.him]).toEqual([true, []]);
  s.x.broken = false; await s.run("15:20"); await r.idle(); expect(s.x.him).toEqual(["stuck"]); s.w.silent = false; await s.run("16:30"); await r.idle(); expect(s.x.him).toEqual(["stuck", "end"]);
});

test("a 404, in a dry run or for the off after one, is a failure like any other", async () => {
  for (const state of ["off", "dry"]) {
    const s = setup(state); writeFileSync(s.told, "dry"); s.w.gate = [404, { error: "not found" }]; await s.give([]); await s.run("14:11"); expect([state, s.health]).toEqual([state, [lateLine("status 404")]]);
    s.w.gate = null; await s.run("14:16"); expect([s.w.last.state, s.word(), s.health.slice(1)]).toEqual([state, state, [STEP_LINE]]);
  }
});

test("a yes counts only with status 200, and a no only without it", async () => {
  for (const [status, error] of [[400, undefined], [409, undefined], [200, "n: x"]] as const) {
    const s = setup(); await s.give([]); s.w.gate = [status, { store: "store1", n: T("15:00"), state: "off", get now() { return s.t.now; }, holds: true, fired: [], error }];
    await s.give([]); await s.run("14:11"); expect([status, s.word(), s.health]).toEqual([status, "dry", [lateLine(`status ${status}`)]]);
  }
});

test("10 minutes with nothing taken: one line for Cain with the reason, one when it goes again", async () => {
  const body = { store: "store1", n: T("14:00"), state: "dry", now: T("14:00"), holds: true, fired: [] };
  for (const [why, wrong] of [["the signing key can't be read", { key: false }], ["an error of its own", { key: null }], ["status 503", { gate: [503, null] }],
    ["status 400", { gate: [400, { ...body, error: "x" }] }], ["its answer is of another version", { gate: [200, { ...body, v: 2 }] }], ["it says the switch is off", { gate: [200, { ...body, state: "off" }] }],
    ["it said 4 times that one isn't newer, or is for another store", { again: true }], [STUCK, { last: { ...newStore("store1"), n: Number.MAX_SAFE_INTEGER } }]] as const) {
    const s = setup(); await s.give([ev("a", "14:35", "15:00")]); expect(s.word()).toBe("dry"); s.t.now += 5000; Object.assign(s.w, wrong); await s.give([]);
    await s.run("14:10"); expect([why, s.health]).toEqual([why, []]); await s.run("14:59"); expect([s.health, s.logs]).toEqual([[lateLine(why)], [logged(`the list wasn't taken (${why}); trying again`), logged(lateLine(why))]]);
    Object.assign(s.w, { key: true, gate: null, again: false }); if (why === STUCK) s.w.last = newStore("store2"); await s.run("15:06");
    expect([why, s.health.slice(1), s.logs.slice(2), s.lists().at(-1)]).toEqual([why, [STEP_LINE], [logged("it goes again"), logged(STEP_LINE)], ["dry", []]]);
  }
});

test("a line that didn't go, or threw after it did, goes again after a minute, then slower, to each half hour; 50 wait at most, in order", async () => {
  const s = setup(null); s.w.torn = true; const at: number[] = []; for (let n = 0; s.t.now < T("15:45"); ) { await s.run(iso(s.t.now + TICK_MS).slice(11, 19)); if (s.health.length > n) { n = s.health.length; at.push(Math.floor((s.t.now - T("14:10")) / MIN)); } }
  expect(at).toEqual([0, 1, 3, 7, 15, 31, 61, 91]);
  const o = setup(); await o.give([]); o.w.deaf = true; for (let i = 0; i < LINES_MAX; i++) { await o.give([], null); await o.give([]); } o.t.ahead = 60 * MIN; await o.give([]); o.w.deaf = false; await o.run("14:02");
  expect([o.health.length, o.health[0], o.health.at(-1)]).toEqual([LINES_MAX, MINUTES_LINE, CLOCK_LINE]);
  // Full, with outages among them: never an end without its beginning, nor the other way round.
  const f = setup(); await f.give([]); f.w.deaf = true;
  for (let i = 0; i < LINES_MAX; i++) { if (i % 9 === 0) { f.w.gate = [503, null]; await f.give([]); await f.run(iso(f.t.now + 12 * MIN).slice(11, 16)); if (i < 45) { f.w.gate = null; await f.run(iso(f.t.now + 6 * MIN).slice(11, 16)); } } await f.give([], null); await f.give([]); }
  f.w.deaf = false; await f.run("16:30"); const late = f.health.filter((l) => l !== MINUTES_LINE); expect([f.health.length, late.length % 2, late.every((l, i) => l === (i % 2 ? STEP_LINE : lateLine("status 503")))]).toEqual([LINES_MAX, 1, true]);
  // A beginning that may have reached him stays, and so does its end.
  const p = setup(); await p.give([]); p.w.gate = [503, null]; p.w.torn = true; await p.give([]); await p.run("14:10:30"); p.w.deaf = true; p.w.gate = null; await p.run("14:18");
  for (let i = 0; i < LINES_MAX; i++) { await p.give([], null); await p.give([]); } p.w.deaf = p.w.torn = false; await p.run("15:01"); expect([p.health.length, p.health.slice(0, 3)]).toEqual([LINES_MAX + 1, [lateLine("status 503"), lateLine("status 503"), STEP_LINE]]);
  // An end whose beginning he has, and a beginning with no end yet, both stay.
  const q = setup(); await q.give([]); for (const to of ["14:12", "14:18", "14:30"]) { q.w.gate = to === "14:18" ? null : [503, null]; await q.give([]); await q.run(to); q.w.deaf = true; }
  for (let i = 0; i < LINES_MAX; i++) { await q.give([], null); await q.give([]); } q.w.deaf = false; await q.run("15:01"); expect([q.health.length, q.health.slice(0, 3), q.health.at(-1)]).toEqual([LINES_MAX + 1, [lateLine("status 503"), STEP_LINE, lateLine("status 503")], MINUTES_LINE]);
  o.w.deaf = true; await o.give([], null); o.w.deaf = false; await o.run("14:03:10"); expect(o.health).toHaveLength(LINES_MAX + 1);  // from a minute again
});

test("ten minutes are ten minutes with a reason; a choice that changes leaves the last one's failure behind", async () => {
  const s = setup(null); await s.run("14:03"); s.w.state = "dry"; await s.run("14:23"); s.w.gate = [503, null]; await s.give([]); await s.run("14:32"); expect(s.health).toEqual([]); await s.run("14:34"); expect(s.health).toEqual([lateLine("status 503")]);
  const o = setup("off"); writeFileSync(o.told, "dry"); o.w.gate = [404, null]; await o.run("14:05"); o.w.state = "dry"; await o.run("14:29"); expect(o.health).toEqual([]);
});

test("a choice that changes in a run: off goes at once, no dry one after it; dry, none until his settings are read", async () => {
  const s = setup(); await s.give([]); s.w.silent = true; await s.give([]); await s.run("14:04"); s.w.silent = false; s.w.state = "off"; s.w.tries.length = 0; await s.tick(); expect(s.w.last.state).toBe("off"); await s.give([]); await s.run("16:00", MIN); expect(s.w.tries.map((l) => l.state)).toEqual(["off"]);
  const o = setup(null); await o.run("14:11"); o.w.state = "dry"; await o.run("14:20"); expect([o.w.asked, o.health]).toEqual([0, [lateLine(NO_OPTIONS)]]); await o.give([]); expect([o.w.last.state, o.health[1]]).toEqual(["dry", STEP_LINE]);
});

test("a restart against a site with a list: it keeps it until his reminder settings have come; of none Cain hears after 30 minutes, not 10", async () => {
  const s = setup(), a = ev("a", "19:30", "20:00"), bare = [ev("a", "19:30", "20:00", { a: undefined })]; await s.give([a]); const { asked } = s.w, held = s.lists().at(-1);
  s.restart(); await s.tick(); await s.give(bare, null); await s.run("14:29"); expect([NONE_MS, s.health]).toEqual([30 * MIN, []]); await s.run("14:31"); expect([s.w.asked, s.lists().at(-1), s.health]).toEqual([asked, held!, [NONE_LINE]]);
});

test("whatever fails, in whatever order: nothing goes while his choice isn't known, and Cain hears once of each outage over 10 minutes, and once of its end", async () => {
  let seed = 7, lines = 0; const rnd = (n: number) => (seed = (seed * 16807) % (2 ** 31 - 1)) % n;
  for (let run = 0; run < 60; run++) {
    const s = setup(), { w, t } = s, gate = (status: number, b: unknown) => () => { w.gate = [status, b]; }, dir = () => existsSync(s.told) && statSync(s.told).isDirectory(); let since: number | null = null, said = false, days = false, then: State = "dry", last: State | null = null, want: string[] = [], open = 0, off = false;
    const heard = () => s.health.filter((l) => l !== NONE_LINE && l !== OFF_LINE).map((l) => (/aren't in step/.test(l) ? "late" : l));
    const faults = [() => { w.silent = true; }, gate(503, null), gate(404, { error: "not found" }), () => gate(400, { ...w.last, now: 1, holds: true, fired: [], error: "x" })(), () => { w.again = true; }, () => { w.lost = true; }, () => { w.tokens = false; }, () => { w.key = false; }, () => { w.last = newStore(`s${t.now}`); }];
    for (let i = 0; i < 700; i++) {
      t.now += 20_000; if (!rnd(60)) Object.assign(w, { silent: false, gate: null, again: false, lost: false, tokens: true, key: true }); if (!rnd(60)) faults[rnd(faults.length)]();
      if (!rnd(150) && dir()) rmSync(s.told, { recursive: true }); if (!rnd(80)) w.deaf = !rnd(3); if (w.deaf) open = t.now + 31 * MIN;
      if (!i || !rnd(250)) {    // a start: what waited to be said is gone, the word's file good or not
        s.restart(rnd(4) ? then : null); if (!rnd(3)) { rmSync(s.told, { recursive: true, force: true }); mkdirSync(s.told); } since = last = null; days = said = off = w.deaf = false; open = 0; w.good = true; want = heard();
      }
      if (!rnd(200)) then = then === "dry" ? "off" : "dry"; if (!rnd(40)) w.state = [then, then, null, "zebra"][rnd(4)];      // the file changes in a run, can't be read, or has a word it shouldn't
      const is = reminderState(w.state === null ? null : { site_reminders: w.state }); if (is && is !== last) { last = is; w.good = true; }
      const { took, asked } = w, tries = w.tries.length; t.tried = 0; if (!rnd(20)) { days = true; await s.give([ev("a", "23:30", "23:59")]); } else await s.tick();
      if (!is) expect([run, i, t.tried, w.asked]).toEqual([run, i, 0, asked]); if (t.tried) w.good = w.took > took; if (w.tries.length > tries) off = is === "off" && (off || w.took > took);
      const done = is === "off" && !dir() && (!existsSync(s.told) || s.word() === "off"), bad = !is || dir() || (!done && !w.good);
      if (bad) { since ??= t.now; if (!said && t.now - since >= 10 * MIN) { said = true; want.push("late"); lines++; } } else { since = null; if (said && (is === "off" ? off : days)) { said = false; want.push(STEP_LINE); } }
      const got = heard(); expect([run, i, got]).toEqual([run, i, t.now < open ? want.slice(0, got.length) : want]);
    }
  }
  expect(lines).toBeGreaterThan(200);
}, 60_000);

test("dry counts what would have gone, a line a day from his midnight; after a restart, only what came due since", async () => {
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

test("what his phone is told: reminders are on while the site may send one, and the minutes the list goes by, also when they weren't read; off or dry, his days as they came", async () => {
  const s = setup("on"), un = (k: string, from: string) => ev(k, from, "17:00", { a: undefined }), last = () => s.lists().at(-1)![1], ups: number[] = []; Object.assign((s.r as any).d, { up: async () => (ups.push(s.w.puts.filter((p) => p.state === "on").length), true) });
  const days = (events: DayEvent[], alerts: string | null = null) => ({ v: 1, made: iso(s.t.now), tz: "America/New_York", from: "2027-01-05", to: "2027-02-15", read: { me: null, family: null, work: null, alerts }, events, work: [] }) as DaysAhead;
  await s.give([ev("a", "14:45", "17:00"), ev("none", "14:55", "17:00", { a: null })]); const read = iso(s.t.now);
  expect([last().length, ups[0]]).toEqual([1, 0]);                       // his calendar was tried before the first list as on
  await s.give([un("a", "15:00"), un("none", "14:55")], null); expect(last()).toEqual([[min("14:30"), min("15:00")]]);
  const bare = days([un("a", "15:00"), un("none", "14:55"), un("new", "15:10")]), told = s.r.told(bare);
  expect([told.remind, told.read.alerts, told.events.map((e) => e.a)]).toEqual([true, read, [30, undefined, undefined]]); expect(bare.remind).toBeUndefined();
  // One with a new key goes by his usual minutes in both.
  s.w.usual = 20; await s.give([un("a", "15:00")], read); await s.give([un("n1", "14:45")], null); expect([last(), s.r.told(days([un("n1", "14:45")])).events[0].a]).toEqual([[[min("14:25"), min("14:45")]], 20]);
  s.restart(); expect(s.r.told(bare).remind).toBe(true);                 // by the word on disk, before the site's answer
  for (const to of ["off", "dry"]) { s.restart(to); await s.give([ev("a", "15:00", "17:00")]); await s.tick(); expect([to, s.r.told(bare) === bare]).toEqual([to, true]); }
});

test("days that come while his phone's copy goes up: the list is of those, so one he moved or removed is never there as it was; a copy that can't go holds no list up", async () => {
  const s = setup("on"), d = (s.r as any).d, last = () => s.lists().at(-1)![1]; let go!: (went: string) => void, ups = 0; d.up = () => { ups++; return ups > 1 ? Promise.resolve("up") : new Promise((r) => { go = r; }); };
  const on = () => s.w.tries.filter((l) => l.state === "on").map((l) => l.moments);
  s.r.take(s.days([ev("moved", "15:30", "17:00"), ev("gone", "16:00", "17:00"), ev("same", "16:30", "17:00")])); while (!go) await new Promise((r) => setTimeout(r, 1)); expect(on()).toEqual([]);
  s.r.take(s.days([ev("moved", "15:10", "17:00"), ev("same", "16:30", "17:00")])); go("up"); await s.r.idle(); await s.tick();
  const now = [[min("14:40"), min("15:10")], [min("16:00"), min("16:30")]]; expect([on(), last()]).toEqual([[now], now] as any);
  // The copy can't go: he removes one, and the list without it goes all the same. The log says it once, until it went.
  d.up = async () => "failed"; const lines = () => s.logs.filter((l) => l.includes("an upload of his calendar failed")).length;
  for (const left of [[ev("moved", "15:10", "17:00")], [ev("same", "16:30", "17:00")]]) { await s.give(left); expect(last()).toHaveLength(1); } expect(lines()).toBe(1);
  d.up = async () => "up"; await s.give([]); d.up = async () => "failed"; await s.give([ev("same", "16:30", "17:00")]); expect(lines()).toBe(2);
  // Another result is another line.
  d.up = async () => "unknown"; await s.give([]); await s.give([ev("same", "16:30", "17:00")]); d.up = async () => { throw new Error("broken"); }; await s.give([]);
  expect([lines(), s.logs.filter((l) => l.includes("nobody can tell if his calendar went up")).length, last()]).toEqual([3, 1, []]);
});

test("his calendar never holds the list up: one that hangs has 8 seconds in a turn, whatever comes meanwhile, and days that come each time are waited for three times", async () => {
  const s = setup("on"), d = (s.r as any).d, last = () => s.lists().at(-1)![1], left: [() => void, number][] = []; let ups = 0, end!: (went: string) => void;
  await s.give([ev("gone", "15:30", "17:00"), ev("same", "16:30", "17:00")]); expect(last()).toHaveLength(2);
  d.later = (run: () => void, ms: number) => void left.push([run, ms]); d.up = () => { ups++; return new Promise((r) => { end = r; }); };
  s.r.take(s.days([ev("same", "16:30", "17:00")])); const turn = s.r.tick(); while (!left.length) await new Promise((r) => setTimeout(r, 1));
  await new Promise((r) => setTimeout(r, 20)); expect([last().length, left[0][1]]).toEqual([2, 8_000]);
  s.r.take(s.days([ev("new", "16:00", "17:00")])); left[0][0](); s.r.take(s.days([])); await turn; await s.r.idle();
  expect([last(), ups, left.length]).toEqual([[], 1, 1]);                // removed while it hung, too: no second wait, and no second upload
  expect(s.logs.filter((l) => l.includes("was still going up when the list went"))).toHaveLength(1);
  end("up"); await s.tick(); d.up = async () => "up"; await s.give([ev("same", "16:30", "17:00")]);
  // It goes up at once, but new days come each time.
  let n = 0; ups = 0; d.up = async () => { ups++; await null; s.r.take(s.days([ev(`n${++n}`, "16:30", "17:00")])); return "up"; }; const before = s.lists().length;
  s.r.take(s.days([ev("n0", "15:30", "17:00")])); await s.r.tick(); await s.r.idle(); expect([ups, s.lists().length, last()]).toEqual([4, before + 1, [[min("16:00"), min("16:30")]]]);
  expect(s.logs.filter((l) => l.includes("was still going up when the list went"))).toHaveLength(2);   // that list went past its days' copy: said, and the copy goes up behind it
});

test("an upload of his calendar that hangs is one, however many turns wait for it; once it ends, well or not, the next turn asks anew", async () => {
  for (const ends of ["up", "broken"]) {
    const s = setup("on"), d = (s.r as any).d, left: (() => void)[] = [], one = (k: string) => [ev(k, "16:30", "17:00")]; let ups = 0, end!: () => void; await s.give([]); const before = s.lists().length;
    d.later = (run: () => void) => void left.push(run); d.up = () => { ups++; return new Promise((yes, no) => { end = () => (ends === "up" ? yes("up") : no(new Error(ends))); }); };
    for (let n = 1; n <= 4; n++) { s.r.take(s.days(one(`n${n}`))); while (left.length < n) await new Promise((r) => setTimeout(r, 1)); left[n - 1](); await s.r.idle(); }
    expect([ends, ups, s.lists().length - before]).toEqual([ends, 1, 4]);
    expect([(s.r as any).waiter, s.health]).toEqual([null, []]);             // no turn that is over is left at it
    s.w.fed = false; await s.run("14:09", MIN); expect(s.health).toEqual([]); await s.run("14:11", MIN); await s.run("14:13", MIN); expect(s.health).toEqual([UP_LINE]);
    end(); await new Promise((r) => setTimeout(r, 1)); expect(s.logs.filter((l) => l.includes("an upload of his calendar failed"))).toHaveLength(ends === "up" ? 0 : 1); d.up = async () => { ups++; return "up"; }; await s.give(one("n5")); expect([ends, ups]).toEqual([ends, 2]);
  }
});

test("an upload that fails while newer days come is noted once, though the next one goes up", async () => {
  const s = setup("on"), d = (s.r as any).d, one = (k: string) => [ev(k, "16:30", "17:00")]; let ups = 0; await s.give([]); const before = s.lists().length;
  d.up = async () => { await null; if (++ups > 1) return "up"; s.r.take(s.days(one("n2"))); return "failed"; };
  await s.give(one("n1")); expect([ups >= 2, s.lists().length > before, s.logs.filter((l) => l.includes("upload of his calendar failed")).length]).toEqual([true, true, 1]);
});

test("uploads that fail, then go up while newer days come, then fail again: each of the two is noted", async () => {
  const s = setup("on"), d = (s.r as any).d, one = (k: string) => [ev(k, "16:30", "17:00")]; let ups = 0; await s.give([]);
  d.up = async () => { await null; if (++ups < 3) s.r.take(s.days(one(`n${ups + 1}`))); return ups === 2 ? "up" : "failed"; };
  await s.give(one("n1")); expect([ups, s.logs.filter((l) => l.includes("upload of his calendar failed")).length]).toEqual([3, 2]);
});

test("one that began before the newest days may not have them: a list that waited for it asks once more", async () => {
  const s = setup("on"), d = (s.r as any).d, one = (k: string) => [ev(k, "16:30", "17:00")]; let ups = 0, end!: () => void; const left: (() => void)[] = []; await s.give([]);
  d.later = (run: () => void) => void left.push(run); d.up = () => { ups++; return new Promise((yes) => { end = () => yes("up"); }); };
  s.r.take(s.days(one("n1"))); while (!left.length) await new Promise((r) => setTimeout(r, 1)); left[0](); await s.r.idle(); const before = s.lists().length;
  s.r.take(s.days(one("n2"))); while (left.length < 2) await new Promise((r) => setTimeout(r, 1)); end(); await new Promise((r) => setTimeout(r, 5)); expect([ups, s.lists().length]).toEqual([2, before]);
  left[0](); await new Promise((r) => setTimeout(r, 5)); expect(s.lists()).toHaveLength(before);   // the time of a turn that is over ends no other's wait
  end(); await s.r.idle(); expect([ups, s.lists().length]).toEqual([2, before + 1]);
});

test("the minutes in his phone's copy are the list's, for each event, known, new or not read", async () => {
  const un = (k: string, from: string) => ev(k, from, "17:00", { a: undefined });
  for (const usual of [20, 45, null, undefined]) for (const read of [iso(T("14:00")), null]) {
    const s = setup("on"); s.w.usual = usual; await s.give([ev("a", "15:30", "17:00", { a: 10 }), ev("b", "15:30", "17:00", { a: 40 }), ev("none", "15:30", "17:00", { a: null })]);
    const events = [un("a", "15:30"), un("x", "15:30"), un("y", "15:30"), un("none", "15:30"), un("z", "16:10")]; await s.give(events, read);
    const pairs = dueOf(s.r.told(s.days(events, read)).events).map((p) => [p.at, p.start]); expect([usual, read, [...new Set(pairs.map(String))].sort()]).toEqual([usual, read, s.lists().at(-1)![1].map(String).sort()]);
  }
});

test("a restart while his settings can't be read loses none: the minutes read last are on disk, by key alone, while on is chosen", async () => {
  const s = setup("on"), file = join(s.dir, "reminders-minutes"), un = (k: string, from: string) => ev(k, from, "17:00", { a: undefined }), last = () => s.lists().at(-1)![1]; s.w.usual = 20;
  await s.give([ev("a", "15:30", "17:00"), ev("none", "15:40", "17:00", { a: null }), un("new", "15:50")]); const read = iso(s.t.now), due = [[min("15:00"), min("15:30")], [min("15:30"), min("15:50")]];
  expect([last(), JSON.parse(readFileSync(file, "utf8"))]).toEqual([due, { read, usual: 20, a: { a: 30, none: null } }]);   // a guess isn't kept as read
  s.w.usual = undefined; s.restart(); await s.run("14:02"); await s.give([un("a", "15:30"), un("none", "15:40"), un("new", "15:50")], null);
  const told = s.r.told({ v: 1, made: iso(s.t.now), tz: "America/New_York", from: "2027-01-05", to: "2027-02-15", read: { me: null, family: null, work: null, alerts: null }, events: [un("a", "15:30"), un("none", "15:40"), un("new", "15:50")], work: [] });
  expect([last(), told.read.alerts, told.events.map((e) => e.a)]).toEqual([due, read, [30, undefined, 20]]);
  await s.run("14:20"); expect([s.x.him, s.health]).toEqual([[], [MINUTES_LINE, lateLine(NO_MINUTES)]]);
  // Started again, its days a while later: the same guess says nothing new, and it ends once all are read.
  s.restart(); await s.run("14:22"); await s.give([un("a", "15:30"), un("none", "15:40"), un("new", "15:50")], null); await s.run("14:45"); expect([last(), s.x.him]).toEqual([due, []]);
  await s.give([ev("a", "15:30", "17:00"), ev("none", "15:40", "17:00", { a: null }), ev("new", "15:50", "17:00", { a: 20 })]); await s.tick(); expect(s.x.him).toEqual([]);
  // One that can't be read is none, and the next days put it right. A file that can't be written holds nothing up.
  for (const text of ["", "{", "null", `{"read":"${read}","usual":1,"a":{"a":-1}}`, '{"read":"x","usual":1,"a":{}}']) { writeFileSync(file, text); s.restart(); const n = s.w.puts.length; await s.give([un("a", "15:30")], null); expect([text, s.w.puts.length]).toEqual([text, n]); }
  await s.give([ev("a", "15:30", "17:00")]); expect(JSON.parse(readFileSync(file, "utf8")).a).toEqual({ a: 30 });
  rmSync(file); mkdirSync(file); await s.give([ev("a", "15:30", "17:00", { a: 10 })]); expect(last()).toEqual([[min("15:20"), min("15:30")]]); rmSync(file, { recursive: true });
  for (const to of ["off", "dry"]) { s.restart("on"); await s.give([ev("a", "15:30", "17:00")]); expect(existsSync(file)).toBe(true); s.restart(to); await s.give([ev("a", "15:30", "17:00")]); expect([to, existsSync(file)]).toEqual([to, false]); }
});

test("one whose minutes aren't read goes by his usual ones, and by its own once they are; with none usual it has none; he hears nothing of it hours before", async () => {
  const at = (from: string, a?: number | null, k = "b") => ev(k, from, "17:00", { a }), pair = (from: string, to: string) => [min(from), min(to)];
  for (const [usual, got] of [[20, [pair("15:10", "15:30")]], [0, [pair("15:30", "15:30")]], [null, []]] as [number | null, number[][]][]) for (const read of [iso(T("14:00")), null]) {
    const s = setup("on"), list = () => s.lists().at(-1)![1]; s.w.usual = usual; await s.give([at("16:00", 30, "a")]);
    await s.give([at("15:30"), at("16:00", undefined, "a"), { ...at("15:40", undefined, "day"), s: "2027-01-06", e: "2027-01-07" }, drive("15:50", "16:00", "zzz")], read); expect([usual, read, list()]).toEqual([usual, read, [...got, pair("15:30", "16:00")] as Moment[]]);
    await s.run("14:15"); expect(s.x.him).toEqual([]);
    await s.give([at("15:30", 45), at("16:00", 30, "a")]); expect(list()).toEqual([pair("14:45", "15:30"), pair("15:30", "16:00")] as Moment[]);
  }
});

test("no usual ones known: an event whose minutes aren't read has none, and he hears in the hour before it, though his settings are read", async () => {
  const s = setup("on"), a = ev("a", "19:30", "20:00"), b = ev("b", "21:00", "22:00", { a: undefined });
  for (const t of ["14:00", "14:01", "14:05"]) { await s.run(t); await s.give([a, b]); } await s.run("14:09"); expect(s.x.him).toEqual([]);
  await s.run("14:12"); expect([s.x.him, s.health]).toEqual([[], [lateLine(NO_MINUTES)]]);
  for (const [t, his] of [["19:58", []], ["20:02", ["stuck from 4:00 PM on"]]] as [string, string[]][]) { await s.run(t, MIN); await s.give([a, b]); await s.run(t.replace(/\d$/, (d) => `${+d + 1}`), MIN); expect([t, s.x.said]).toEqual([t, his]); }
  await s.give([a, { ...b, a: null }]); await s.tick(); expect([s.lists().at(-1)![1].length, s.x.him]).toEqual([0, ["stuck", "end"]]);
});

test("no usual ones are known, his settings read or not: a new event that starts within the hour is said at once; any other once it does", async () => {
  const a = ev("a", "19:30", "20:00"), b = (from: string) => ev("b", from, "17:00", { a: undefined });
  for (const [what, state, from, usual, read, him] of [["within the hour", "on", "14:50", undefined, false, ["stuck"]], ["later", "on", "15:20", undefined, false, []], ["a usual one", "on", "14:50", 20, false, []],
    ["his settings read", "on", "14:50", undefined, true, ["stuck"]], ["his settings read, later", "on", "15:20", undefined, true, []], ["a dry run", "dry", "14:50", undefined, false, []]] as [string, string, string, number | undefined, boolean, string[]][]) {
    const s = setup(state); s.w.usual = usual; await s.give([a]); await s.give([a, b(from)], read ? iso(s.t.now) : null); await s.tick();
    const lines = [...(read ? [] : [MINUTES_LINE]), ...(him.length ? [lateLine(NO_MINUTES)] : [])]; expect([what, s.x.him, [...s.health].sort()]).toEqual([what, him, lines.sort()]);
    if (him.length) { await s.give([a, { ...b(from), a: 10 }]); await s.tick(); expect([s.x.him, s.health.at(-1)]).toEqual([["stuck", "end"], STEP_LINE]); }
  }
  const s = setup("on"); s.w.usual = undefined; await s.give([a]); await s.give([a, b("15:20")], null); await s.run("14:11"); expect(s.x.him).toEqual([]); await s.run("14:21"); expect(s.x.said).toEqual(["stuck from 10:20 AM on"]);
});

test("his settings are read but a new event's own aren't for 20 minutes: Cain hears 10 minutes later, he doesn't: it goes by his usual ones", async () => {
  const s = setup("on"), a = ev("a", "19:30", "20:00"), b = ev("b", "21:00", "22:00", { a: undefined }), c = { ...b, k: "c" }; s.w.usual = 20;
  await s.give([a, b]); await s.run("14:15"); await s.give([a, { ...b, a: 30 }, c]); await s.run("14:44"); expect([s.x.him, s.health]).toEqual([[], []]);   // the new one has its own 20 minutes
  await s.run("14:46"); expect([s.x.him, s.health]).toEqual([[], [lateLine(NO_MINUTES)]]);
  await s.give([a, b, { ...c, a: 5 }]); await s.tick(); expect([s.x.him, s.health.at(-1)]).toEqual([[], STEP_LINE]);
});

test("a new event alerts at his usual minutes, and again at its own if they are read later; its own minute gone by then, at once", async () => {
  const fires = async (own: number | null, read: string) => {
    const s = setup("on"), b = ev("b", "15:30", "17:00", { a: undefined }); s.w.usual = 30; await s.give([b]); await s.run(read, MIN);
    await s.give([{ ...b, a: own }]); await s.run("15:45", MIN); return s.w.fires;
  };
  expect(await fires(10, "15:05")).toEqual(["15:00 at 15:00", "15:20 at 15:20"]);
  expect(await fires(10, "14:20")).toEqual(["15:20 at 15:20"]);
  expect(await fires(60, "14:45")).toEqual(["14:30 at 14:45"]);
  expect(await fires(60, "15:05")).toEqual(["15:00 at 15:00", "14:30 at 15:05"]);
  expect(await fires(null, "15:05")).toEqual(["15:00 at 15:00"]);
});

test("his settings from disk grow a day old in a run that reads none: Cain hears then, he doesn't; read again, it ends", async () => {
  const s = setup("on"), file = join(s.dir, "reminders-minutes"), a = ev("a", "19:30", "20:00"); await s.give([a]);
  writeFileSync(file, JSON.stringify({ read: iso(s.t.now - 23 * 60 * MIN), usual: 20, a: { a: 30 } })); s.restart(); await s.give([{ ...a, a: undefined }], null);
  await s.run("14:59"); expect([s.x.him, s.health]).toEqual([[], [MINUTES_LINE]]); await s.run("15:02"); expect([s.x.him, s.health.at(-1)]).toEqual([[], lateLine(NO_DAYS)]);
  await s.give([a]); await s.tick(); expect([s.x.him, s.health.at(-1)]).toEqual([[], STEP_LINE]);
});

test("off and on again after a restart, his settings not read since: they are on disk again", async () => {
  const s = setup("on"), file = join(s.dir, "reminders-minutes"), a = ev("a", "19:30", "20:00"); await s.give([a]); const text = readFileSync(file, "utf8");
  s.restart(); await s.give([{ ...a, a: undefined }], null); s.w.state = "off"; await s.tick(); await s.tick(); expect(existsSync(file)).toBe(false);
  s.w.state = "on"; await s.tick(); await s.tick(); expect(readFileSync(file, "utf8")).toBe(text);
});

test("his settings on disk are over a day old: each event still goes by them, and he hears nothing of it", async () => {
  for (const [hours, told] of [[23, []], [25, []], [-25, []]] as [number, string[]][]) {
    const s = setup("on"), file = join(s.dir, "reminders-minutes"), a = ev("a", "19:30", "20:00"); await s.give([a]);
    writeFileSync(file, JSON.stringify({ read: iso(s.t.now - hours * 60 * MIN), usual: 20, a: { a: 30 } })); s.restart(); await s.give([{ ...a, a: undefined }], null); await s.run("14:13"); expect([hours, s.x.him]).toEqual([hours, []]);
    await s.run("14:17"); expect([hours, s.lists().at(-1)![1], s.x.him]).toEqual([hours, [[min("19:00"), min("19:30")]], told]);
    s.restart(); await s.give([{ ...a, a: undefined }], null); await s.run("14:40"); expect([hours, s.x.him]).toEqual([hours, told]);   // and a start more says nothing new
    await s.give([a]); await s.tick(); expect(s.x.him).toEqual([]);
  }
});

test("his settings grow over a day old in one run, with days without them or with none at all: he hears, over a restart and whatever the clock does, until they are read", async () => {
  for (const none of [false, true]) for (const full of [false, true]) {
    const s = setup("on"), file = join(s.dir, "reminders-minutes"), a = { ...ev("a", "19:30", "20:00"), s: "2027-01-08T19:30:00Z", e: "2027-01-08T20:00:00Z" }, bare = { ...a, a: undefined }, read = iso(s.t.now), kept = () => JSON.parse(readFileSync(file, "utf8"));
    await s.give([a]); if (!none) await s.give([bare], null); await s.run("14:20"); expect(s.x.him).toEqual([]);
    if (full) { rmSync(file); mkdirSync(file); }        // the mark can't be written at first
    s.w.fed = false; s.t.now += 25 * 60 * MIN; await s.tick(); await s.tick(); if (!none) await s.give([bare], null);
    if (full) { rmSync(file, { recursive: true }); await s.tick(); }
    expect([none, full, kept().aged, kept().read, s.x.him]).toEqual([none, full, true, read, ["stuck"]]);
    // By a clock put right since, they look new: the mark stands.
    writeFileSync(file, JSON.stringify({ ...kept(), read: iso(s.t.now - MIN) })); s.restart(); await s.give([bare], null); for (let n = 0; n < 20; n++) { s.t.now += MIN; await s.tick(); }
    expect([none, full, s.x.him, kept().aged]).toEqual([none, full, ["stuck"], true]);
    await s.give([a]); await s.tick(); expect([s.x.him, kept().aged]).toEqual([["stuck", "end"], undefined]);
  }
});

test("home's clock a day or more off, at a start or in a run, makes no settings old, neither those from before nor those read then", async () => {
  for (const off of [-3, 3]) {
    const s = setup("on"), a = ev("a", "19:30", "20:00"), bare = { ...a, a: undefined }; await s.give([a]); s.t.ahead = off * 24 * 60 * MIN; s.restart(); await s.tick(); await s.give([bare], null); await s.run("14:20");
    expect([off, s.x.him, s.health.includes(lateLine(NO_DAYS))]).toEqual([off, [], false]); s.t.ahead = 0; await s.run("14:40"); expect([off, s.x.him]).toEqual([off, []]);
    const r = setup("on"); r.t.ahead = off * 24 * 60 * MIN; for (const t of ["14:00", "14:10", "14:20"]) { await r.run(t); await r.give([a]); await r.tick(); } expect([off, r.x.him]).toEqual([off, []]);
    r.t.ahead = 0; await r.give([bare], null); await r.run("14:40"); expect([off, r.x.him]).toEqual([off, []]);
  }
});

const FAR = { ...ev("a", "19:30", "20:00"), s: "2027-02-10T19:30:00Z", e: "2027-02-10T20:00:00Z" }, FAR_BARE = { ...FAR, a: undefined }, DAY = 24 * 60 * MIN;
const keptIn = (s: ReturnType<typeof setup>) => JSON.parse(readFileSync(join(s.dir, "reminders-minutes"), "utf8"));

test("a restart, over a day with no site and home's clock set back: his settings are old all the same, and that is no alert", async () => {
  for (const again of [false, true]) {                 // without his settings, or with the same read sent again
    const s = setup("on"), at = iso(s.t.now), come = () => (again ? s.give([FAR], at) : s.give([FAR_BARE], null)); await s.give([FAR]); s.w.silent = true; s.restart(); await come();
    for (let h = 0; h < 25; h++) { s.t.now += 60 * MIN; await come(); }
    expect([again, keptIn(s).aged]).toEqual([again, true]); s.t.ahead = -25 * 60 * MIN; s.restart(); await come(); expect([again, keptIn(s).aged]).toEqual([again, true]);
    s.w.silent = false; for (let n = 0; n < 30; n++) { s.t.now += MIN; await come(); } expect([again, keptIn(s).aged, s.x.him]).toEqual([again, true, []]);
  }
});

test("his settings on disk are three days old and home's clock three days behind: old as soon as that can be told", async () => {
  const s = setup("on"); await s.give([FAR]); writeFileSync(join(s.dir, "reminders-minutes"), JSON.stringify({ ...keptIn(s), read: iso(s.t.now - 3 * DAY) }));
  s.t.ahead = -3 * DAY; s.restart(); await s.give([FAR_BARE], null); await s.run("14:20"); expect([keptIn(s).aged, s.x.him]).toEqual([true, []]);
  s.t.ahead = 0; await s.run("15:00"); expect(s.x.him).toEqual([]);
});

test("twenty hours of a run with no site, then its time makes his settings new: the hours counted stand", async () => {
  const s = setup("on"), H = 60 * MIN; await s.give([FAR]); writeFileSync(join(s.dir, "reminders-minutes"), JSON.stringify({ ...keptIn(s), read: iso(s.t.now + 20 * H) }));
  s.w.silent = true; s.restart(); await s.give([FAR_BARE], null); s.t.now += 20 * H; await s.tick(); s.w.silent = false; s.t.now += 30 * MIN; await s.tick(); await s.tick();
  expect([!!(s.r as any).run?.heard, !!keptIn(s).aged]).toEqual([true, false]); s.t.now += 4 * H; await s.tick(); expect(keptIn(s).aged).toBe(true);
});

// Before the site is heard nothing else can tell how old a read is, so only a later one is new.
test("an older read passed on before the site is heard makes his settings no newer: not once they are old, nor in the count to it", async () => {
  for (const after of [20, 25]) {                      // hours of the run when it comes
    const s = setup("on"), H = 60 * MIN, at = s.t.now; await s.give([FAR]); s.w.silent = true; s.restart();
    for (let h = 0; h < 25; h++) { s.t.now += H; await s.give([FAR_BARE], null); if (h + 1 === after) { await s.give([FAR], iso(at - 2 * H)); await s.give([FAR], iso(at)); } }
    expect([after, keptIn(s).aged, keptIn(s).read]).toEqual([after, true, iso(at)]); await s.give([FAR], iso(s.t.now)); expect([after, !!keptIn(s).aged]).toEqual([after, false]);
  }
});

test("the last read was taken before the site was heard, and its stamp is days ahead: a true read counts once the site says the time", async () => {
  const s = setup("on"), old = () => !!keptIn(s).aged, bad = iso(s.t.now + 9 * DAY); s.w.silent = true; await s.give([FAR], bad); s.t.now += 25 * 60 * MIN; await s.tick(); expect(old()).toBe(true);
  const at = iso(s.t.now); await s.give([FAR], at); expect(old()).toBe(true);                              // not yet told from an older one
  s.w.silent = false; s.t.now += 30 * MIN; await s.tick(); await s.tick(); await s.give([FAR], bad); expect(old()).toBe(true);
  await s.give([FAR], at); expect([old(), keptIn(s).read]).toEqual([false, at]);
});

test("an older read sent again changes his calendar and none of his minutes, in the list, on his phone and over a restart", async () => {
  const s = setup("on"), last = () => s.lists().at(-1)![1], a = (from: string, m?: number | null, k = "a") => ev(k, from, "17:00", { a: m }), old = iso(s.t.now);
  s.w.usual = 5; await s.give([a("15:30", 45), a("15:30", 45, "none")], old); s.t.now += MIN; const read = iso(s.t.now); s.w.usual = 20; await s.give([a("15:30", 10), a("15:30", null, "none")], read);
  // It comes again with one moved and one that is new: the new one goes by his usual, and none is as that read had it.
  const again = [a("15:00", 45), a("15:30", 45, "none"), a("16:00", 45, "new")], due = [[min("14:50"), min("15:00")], [min("15:40"), min("16:00")]];
  s.w.usual = 5; for (const n of [1, 2]) {
    await s.give(again, old); const told = s.r.told(s.days(again, old)); expect([last(), told.read.alerts, told.events.map((e) => e.a)]).toEqual([due, read, [10, null, 20]] as any);
    expect(keptIn(s)).toEqual({ read, usual: 20, a: { a: 10, none: null } }); expect(s.health).toEqual(Array(n).fill(MINUTES_LINE)); s.restart();
  }
  await s.give([a("15:00"), a("16:00", undefined, "new")], null); await s.run("15:45", MIN); expect(s.w.fires).toEqual(["14:50 at 14:50", "15:40 at 15:40"]);
});

test("a first read with no time, or one that is no time, gives no minutes: none are kept, as if none came", async () => {
  for (const bad of [null, "x"]) {
    const s = setup("on"), events = [ev("a", "15:30", "17:00", { a: 30 })]; s.w.usual = 20; await s.tick(); await s.tick(); await s.give(events, bad);
    expect([bad, s.lists().some(([, due]) => due.length), existsSync(join(s.dir, "reminders-minutes")), (s.r as any).last]).toEqual([bad, false, false, null]);
    await s.run("14:16", MIN); expect([bad, s.x.him, s.health.at(-1)]).toEqual([bad, [], lateLine(NO_DAYS)]); await s.give(events); await s.run("14:20", MIN); expect([bad, s.lists().at(-1)![1], s.health.at(-1)]).toEqual([bad, [[min("15:00"), min("15:30")]], STEP_LINE]);
    // The same while the site is on by the word on disk: nor does his phone's copy count them as read.
    rmSync(join(s.dir, "reminders-minutes")); s.restart(); await s.tick(); await s.tick(); await s.give(events, bad); const told = s.r.told(s.days(events, bad)); expect([bad, told.remind, told.read.alerts]).toEqual([bad, true, null]);
  }
});

test("with the site heard, a read over five minutes ahead of its time is refused, and an older true one after it is no newer", async () => {
  const s = setup("on"), H = 60 * MIN, at = s.t.now, by = (a: number) => [{ ...FAR, a }], has = () => { const { read, a } = keptIn(s); return [read, a.a]; }; await s.tick(); await s.tick(); await s.give(by(10), iso(at));
  s.t.now += 20 * H; await s.give(by(20), iso(s.t.now + 6 * MIN)); expect(has()).toEqual([iso(at), 10]);
  await s.give(by(30), iso(at - H)); expect(has()).toEqual([iso(at), 10]); s.t.now += 5 * H; await s.give(by(30), iso(at - H)); expect([...has(), keptIn(s).aged]).toEqual([iso(at), 10, true]);
  const near = iso(s.t.now + 4 * MIN); await s.give(by(40), near); expect([...has(), !!keptIn(s).aged]).toEqual([near, 40, false]);   // two clocks are never quite one
  // Not heard in this run: nothing says it is ahead.
  s.w.silent = true; s.restart(); const far = iso(s.t.now + 9 * DAY); await s.give(by(50), far); expect(has()).toEqual([far, 50]);
});

// Against the true age. His script stamps the read by a right clock, and home's is off, set and put right at random. Old is
// found within the tick once the site was heard in the run, or the run is a day old; "again" is the same read sent again,
// "older" one from before it.
test("his settings' age in any order of things: never old within a day, old once it can be told, and he hears nothing of it", async () => {
  for (let seed = 1; seed <= 8; seed++) {
    let x = seed * 7919; const roll = (n: number) => { x = (x * 48271) % 2147483647; return x % n; };
    const s = setup("on"), past: string[] = []; await s.give([FAR]); let read = s.t.now, began = s.t.now;
    for (let step = 0; step < 40; step++) {
      const op = ["wait", "wait", "wait", "restart", "site", "clock", "again", "read", "older"][roll(9)], ends = s.x.him.filter((h) => h === "end").length;
      if (op === "restart") { s.restart(); began = s.t.now; }
      if (op === "site") s.w.silent = !s.w.silent;
      if (op === "clock") s.t.ahead = [0, 3, -3, 60, 1500, -1500, 4320, -4320][roll(8)] * MIN;
      if (op === "wait") s.t.now += [5, 20, 120, 420, 1200][roll(5)] * MIN;
      if (op === "read") read = s.t.now;
      if (op === "read" || op === "again") await s.give([FAR], iso(read)); else if (op === "older") await s.give([FAR], iso(read - 180 * MIN)); else await s.give([FAR_BARE], null);
      s.t.now += MIN; await s.tick(); await s.tick(); past.push(`${op} ${s.t.ahead / MIN} ${s.w.silent ? "-" : "+"}`);
      const age = s.t.now - read, { run } = s.r as any, aged = (s.r as any).last.aged, told = s.t.now - began > DAY || !!run?.heard;
      if (age <= DAY || told) expect([seed, past, aged]).toEqual([seed, past, age > DAY]);
      expect([seed, past, s.x.him]).toEqual([seed, past, []]);
    }
  }
}, 60_000);

test("one he moved comes without its minutes until they are read again: it keeps the last known, and comes in time; null is none", async () => {
  const at = (from: string, a?: number | null, k = "a") => ev(k, from, "17:00", { a }), list = (s: ReturnType<typeof setup>) => s.lists().at(-1)![1];
  const s = setup("on"); await s.give([at("15:30", 20)]); await s.give([at("14:35"), at("14:40", undefined, "new")]); expect(list(s)).toEqual([[min("14:15"), min("14:35")]]);
  await s.run("14:20"); expect(s.w.fires).toEqual(["14:15 at 14:15"]);
  // Then without his settings too, by its key; with a new one it goes by his usual.
  for (const [k, from] of [["a", "14:15"], ["x", "14:25"]]) { const o = setup(); o.w.usual = 10; await o.give([at("15:30", 20)]); await o.give([at("14:35")]); await o.give([at("14:35", undefined, k)], null); expect([k, list(o)]).toEqual([k, [[min(from), min("14:35")]]]); }
  const n = setup(); await n.give([at("15:30", 20)]); await n.give([at("14:35")]); expect(list(n)).toHaveLength(1); for (const a of [null, undefined]) { await n.give([at("14:35", a)]); expect([a, list(n)]).toEqual([a, []]); }
});

test("days it can't work out: Cain hears once, and the list before stands", async () => {
  const s = setup(); await s.give([ev("a", "14:35", "15:00")]); const n = s.lists().length; for (const _ of [1, 2]) { s.take({ v: 1, tz: "America/New_York", read: { me: "x", family: "x", alerts: "x" }, events: null } as unknown as DaysAhead); await s.tick(); }
  expect([s.health, s.logs, s.lists().length]).toEqual([[OWN_LINE("the days")], [logged(OWN_LINE("the days"))], n]);
  await s.give([]); expect(s.lists().at(-1)![1]).toEqual([]); s.take({} as DaysAhead); await s.tick(); expect(s.health).toHaveLength(2);  // each time it begins
  s.take({ v: 1, tz: "No/Zone", read: { me: "x", family: "x", alerts: iso(s.t.now) }, events: [ev("a", "14:35", "15:00")] } as unknown as DaysAhead); await s.tick(); expect([s.lists().at(-1)![1].length, s.health.slice(2)]).toEqual([1, [OWN_LINE("the day's count")]]);
});

test("a list that didn't go: how often it is tried; new days wait", async () => {
  const s = setup(); s.w.fed = false; await s.give([]); s.w.silent = true; const { asked } = s.w, at: number[] = []; await s.give([ev("a", "19:30", "20:00")]);
  for (let n = s.w.asked; s.t.now < T("14:30"); ) { s.t.now += TICK_MS; await s.tick(); if (s.w.asked > n) { n = s.w.asked; at.push((s.t.now - T("14:00")) / 1000); } }
  expect([s.w.asked - asked - at.length, at]).toEqual([2, [15, 45, 105, 225, 465, 765, 1065, 1365, 1665]]);
  const n = s.w.asked; for (let i = 0; i < 5; i++) await s.give([ev("a", "19:35", "20:00")]); expect(s.w.asked).toBe(n);
  s.w.silent = false; await s.run("14:36"); expect(s.lists().at(-1)![1]).toEqual([[min("19:05"), min("19:35")]]); const m = s.w.asked; await s.run("15:30"); expect(s.w.asked).toBe(m);
});

// --- on -----------------------------------------------------------------------------------------------------------------

test("on: each reminder in its own minute, once; the site is asked half a minute after each, and that finds out one that lost it", async () => {
  for (const how of ["fine", "lost", "empty"]) {
    const k = setup("on"); k.w.fed = false; await k.give([ev("a", "14:35", "15:00"), ev("b", "15:35", "16:00")]); await k.run("14:59"); expect([k.w.tries.map((l) => l.n), k.w.fires]).toEqual([[T("14:00"), T("14:05") + 30_000], ["14:05 at 14:05"]]);
    if (how !== "fine") k.w.list = []; if (how === "empty") k.w.last = newStore("store2");
    await k.run("15:20"); expect([how, k.w.fires]).toEqual([how, ["14:05 at 14:05", "15:05 at 15:05"]]);
  }
  const d = setup(); await d.give([ev("a", "14:35", "15:00")]); await d.run("14:14"); expect(d.w.asked).toBe(2);  // not in a dry run
});

test("on, and a site that never says one fired, or refuses each list: asked once a minute at most, or as after any failure while one waits", async () => {
  for (const [status, error, most] of [[200, undefined, 6], [400, "moments: x", 25]] as const) {
    const s = setup("on"); await s.give([ev("a", "14:35", "15:00")]); await s.run("14:04"); const { asked } = s.w;
    s.w.gate = [status, { store: "store1", n: T("14:00") + MIN, state: "on", get now() { return s.t.now; }, holds: status === 200, fired: [], error }];
    if (status === 400) await s.give([ev("a", "14:35", "15:01")]); await s.run("14:10"); expect([status, s.w.asked - asked]).toEqual([status, most]);
  }
});

test("on, and the site away: a reminder's minute is tried closely, one still of use goes once it is back, none begun does", async () => {
  const s = setup("on"); await s.give([]); s.w.silent = true; await s.give([ev("a", "14:33", "15:00", { a: 0 })]); await s.run("14:32"); s.w.tries.length = 0;
  await s.run("14:34"); expect(s.w.tries.length).toBeGreaterThanOrEqual(4); s.w.silent = false; await s.run("14:35"); expect(s.w.fires).toEqual(["14:33 at 14:34"]);
  const h = setup("on"); h.w.gate = [503, null]; await h.give([ev("a", "14:55", "15:20", { a: 25 }), ev("long", "16:30", "17:00", { a: 115 }), ev("near", "15:20", "16:00"), ev("next", "15:45", "16:00")]);
  await h.run("15:01", MIN); h.w.gate = null; await h.run("15:30"); expect(h.w.fires).toEqual(["14:35 at 15:01", "14:50 at 15:01", "15:15 at 15:15"]);
});

test("on: replaced twice in the minute one is due, turned off and on in it, a restart at it, or on after a dry run or an off in it: it fires once", async () => {
  const s = setup("on"), a = ev("a", "14:35", "15:00"); await s.give([a]); await s.run("14:05");
  for (const more of [[ev("b", "16:00", "16:30")], []]) { s.t.now += 5000; await s.give([a, ...more]); }
  s.t.now += 5000; s.restart("off"); await s.tick(); s.t.now += 5000; s.restart("on"); await s.give([a]); await s.run("14:25"); expect(s.w.fires).toEqual(["14:05 at 14:05"]);
  for (const was of ["dry", "off"] as const) {
    const o = setup(was); await o.give([a, ev("b", "14:45", "15:00")]); await o.run("14:07"); o.restart("on"); await o.give([a, ev("b", "14:45", "15:00")]); await o.run("14:30");
    expect([was, o.w.fires]).toEqual([was, ["14:05 at 14:07", "14:15 at 14:15"]]);
  }
});

test("on, home's clock an hour off, either way, or a day from one moment to the next: each in its minute", async () => {
  for (const ahead of [-60, 60, -1440, 1440]) {
    const s = setup("on"); s.w.fed = false; if (Math.abs(ahead) === 60) s.t.ahead = ahead * MIN; await s.give([ev("a", "14:35", "15:00")]);
    await s.run("14:03"); s.t.ahead = ahead * MIN; await s.run("14:30"); expect([ahead, s.w.fires, s.w.tries.length]).toEqual([ahead, ["14:05 at 14:05"], 2]);
  }
});

test("on, and no reminder settings read in this run, and none kept on disk: no list goes, so the site keeps the one it has; an off goes all the same", async () => {
  const s = setup("on"), bare = [ev("a", "15:35", "17:00", { a: undefined })]; await s.give([ev("a", "15:35", "17:00")]); const n = s.w.asked;
  rmSync(join(s.dir, "reminders-minutes")); s.restart(); await s.give(bare, null); await s.run("14:14"); expect([s.w.asked, s.health]).toEqual([n, []]); await s.run("15:06"); expect(s.w.fires).toEqual(["15:05 at 15:05"]);
  s.restart("off"); await s.give(bare, null); expect(s.w.last.state).toBe("off");
  const o = setup("on"); await o.give(bare, null); await o.run("14:14"); expect([o.w.asked, o.health]).toEqual([0, []]);      // on for the first time: not that the site hasn't said it
  await o.run("14:15"); expect(o.health).toEqual([lateLine(NO_DAYS)]); await o.give([]); expect([o.w.last.state, o.health.slice(1)]).toEqual(["on", [STEP_LINE]]);
  await o.tick(); expect(o.x.him).toEqual([]);
  const c = setup(null); await c.run("14:11"); c.w.state = "on"; await c.run("14:14"); expect(c.health).toEqual([lateLine(NO_OPTIONS)]);  // no list yet, so no end
});

test("no answer for 90 minutes: an on is no longer sent, only asked after; back, it goes at once, and what is due with it", async () => {
  const s = setup("on"); await s.give([ev("a", "20:35", "21:00")]); s.w.silent = true; s.w.tries.length = 0; await s.run("17:01", 15_000); expect(s.w.tries.at(-1)!.n).toBeLessThan(T("16:31"));
  s.w.silent = false; s.w.last = newStore("store2"); s.w.list = []; await s.run("20:06", 15_000); expect(s.w.fires).toEqual(["20:05 at 20:05"]);
});

test("turned off, reminders stay off: a list from before, replayed, brings nothing back", async () => {
  const s = setup("on"); await s.give([ev("a", "14:35", "15:00"), ev("b", "14:36", "15:00")]); await s.run("14:05"); const before = structuredClone(s.w.puts), fired = [...s.w.fires];
  s.restart("off"); await s.tick(); expect(before.map((l) => s.arrive(l).status)).toEqual(before.map(() => 409)); await s.run("14:30"); expect([s.w.fires, s.w.last.state]).toEqual([fired, "off"]);
});


test("Cain hears that off isn't off yet when reminders may be on there; he has nothing to do, and hears nothing", async () => {
  for (const [word, his, cain] of [["?", 0, 1], ["on", 0, 1], ["", 0, 1], ["zebra", 0, 1], ["-", 0, 1], ["dry", 0, 1], [null, 0, 0], ["off", 0, 0]] as const) {
    const s = setup("off"); if (word !== null) writeFileSync(s.told, word); s.w.silent = true; await s.run("14:11"); expect([word, s.x.him.length, s.health]).toEqual([word, his, cain ? [NO_ANSWER] : []]);
  }
  // An on whose answer was lost. And this house's word damaged, then the site says on to the first question and is away again.
  const s = setup("on"); s.w.during = () => { s.w.during = () => { s.w.lost = true; }; }; await s.give([]); expect([s.w.last.state, s.word()]).toEqual(["on", "?"]);
  const o = setup("on"); await o.give([]); writeFileSync(o.told, "zebra"); o.w.silent = true; o.restart("off"); await o.run("14:11"); expect([o.x.him, o.health]).toEqual([[], [NO_ANSWER]]);
  o.w.silent = false; o.w.during = () => { o.w.during = () => { o.w.silent = true; }; }; await o.run("14:16"); expect([o.word(), o.x.him, o.health]).toEqual(["?", [], [NO_ANSWER]]);
  // His choice can't be read from the start: he hears if the site may be on, by the word here. One that stood isn't called changed.
  for (const [word, up, to, his] of [["on", "", "on", []], ["?", "stuck", "off", ["changed"]], ["on", "stuck", "on", ["end"]], ["on", "stuck", "dry", ["changed"]], ["off", "", "off", []], ["dry", "", "dry", []], ["-", "", "off", []], [null, "", "dry", []]] as const) {
    const u = setup(null); if (word) writeFileSync(u.told, word); u.x.up = up; await u.give([]); await u.run("14:09"); expect([word, u.x.calls]).toEqual([word, 0]); await u.run("14:12"); expect([u.w.asked, u.health]).toEqual([0, [lateLine(NO_OPTIONS)]]);
    u.w.state = to; await u.run("14:20"); expect([word, to, u.x.him]).toEqual([word, to, his as unknown as string[]]);
  }
  // The word lost with its folder: the site is asked, and what stood ends once it said off.
  const l = setup("on", false); await l.give([ev("a", "15:35", "16:00")]); rmSync(l.told); l.x.up = "stuck"; const n = l.w.asked; l.restart("off"); l.w.silent = true; await l.give([ev("a", "15:35", "16:00")]); expect(l.x.him).toEqual(["changed"]); l.w.silent = false; await l.run("15:30"); expect([l.w.asked - 3, l.w.fires, l.x.him, l.health]).toEqual([n, [], ["changed"], []]);
  const m = setup("off"); writeFileSync(m.told, "off"); m.x.up = "stuck"; await m.tick(); expect(m.x.him).toEqual(["changed"]);
  const h = setup("on"); h.w.silent = true; await h.run("14:09"); expect(h.x.him).toEqual([]);
  // Refused for a minute, then taken: he hears nothing. For 3 minutes, and he hears both.
  for (const [to, his] of [["14:02:30", []], ["14:04:30", []]] as const) {
    const r = setup("on"); await r.give([ev("a", "14:36", "15:00")]); await r.run("14:01:30"); r.w.gate = [403, { error: "x" }]; r.w.state = "off"; await r.run(to); r.w.gate = null; await r.run("14:40"); expect([to, r.x.him, r.w.fires]).toEqual([to, his as unknown as string[], []]);
  }
  // Off, and then his choice can't be read: still off. A word that can't be written holds up no end.
  const c = setup("on"); await c.give([]); c.w.silent = true; c.w.state = "off"; await c.run("14:01"); c.w.state = null; await c.run("14:30"); expect(c.x.him).toEqual([]);
  mkdirSync(`${c.told}.tmp`); c.w.silent = false; c.w.state = "off"; await c.run("14:36"); expect([c.w.last.state, c.word(), c.x.him]).toEqual(["off", "?", []]);
});

test("off or dry, and no word that on was sent: he gets neither alert, whatever the word; Cain gets his line", async () => {
  for (const state of ["off", "dry"]) for (const word of ["dir", "lost", "-", "zebra"]) {
    const s = setup("dry"); if (word === "lost") { s.w.lost = true; await s.give([]); s.w.lost = false; expect(s.word()).toBe("-"); } else if (word === "dir") mkdirSync(s.told); else writeFileSync(s.told, word);
    s.w.silent = true; s.restart(state); await s.give([ev("a", "14:35", "15:00")]); await s.run("14:30"); s.w.state = null; await s.run("14:50");
    expect([state, word, s.x.him, s.health.length]).toEqual([state, word, [], 1]);
  }
  // The same asked at another switch is asked again: what stands is of on, and ends.
  const s = setup("on"); s.x.up = "stuck"; s.w.silent = true; await s.give([]); await s.run("14:01"); expect([s.x.calls, s.x.him]).toEqual([1, []]); s.w.state = "off"; writeFileSync(s.told, "dry"); await s.tick(); expect([s.x.calls, s.x.him]).toEqual([2, ["changed"]]);
});

test("off, and the word here is lost, or an old off from a backup, while the site is on: the first question tells, and no reminder comes", async () => {
  for (const word of [null, "off"]) {
    const s = setup("on"), a = [ev("a", "14:35", "15:00")]; await s.give(a); if (word) writeFileSync(s.told, word); else rmSync(s.told); s.restart("off"); const { asked } = s.w; await s.tick(); expect([s.w.last.state, s.word()]).toEqual(["off", "off"]);
    for (let i = 0; i < 9; i++) { await s.give(a); await s.run(iso(s.t.now + 15 * MIN).slice(11, 16)); } expect([word, s.w.asked - asked, s.w.fires, s.x.him, s.health]).toEqual([word, 2, [], [], []]);
    // Each start asks; away, once an hour, whatever days come; Cain hears once, after an hour, he doesn't.
    s.restart(); s.w.silent = true; const n = s.w.asked; for (let i = 0; i < 10; i++) { await s.give(a); await s.run(iso(s.t.now + 5 * MIN).slice(11, 16)); } expect([s.w.asked - n, s.health]).toEqual([1, []]);
    await s.run("19:05"); expect([s.w.asked - n, s.x.him, s.health]).toEqual([3, [], [OFF_LINE]]); s.w.silent = false; await s.run("22:00", MIN); expect([s.w.asked - n, s.x.him, s.health]).toEqual([5, [], [OFF_LINE]]);
    // Back within the hour, or changed meanwhile: nobody hears.
    const d = setup("off"); d.w.silent = true; await d.run("14:30"); d.w.silent = false; d.w.state = "dry"; await d.give([]); await d.run("16:00"); expect(d.health).toEqual([]);
    s.restart(); s.w.gate = [503, null]; await s.run("22:30"); s.w.gate = null; await s.run("23:30"); expect(s.health).toHaveLength(1);
  }
  // It says on, and then nothing.
  const o = setup("on"); await o.give([]); rmSync(o.told); o.restart("off"); o.w.during = () => { o.w.during = () => { o.w.silent = true; }; }; await o.run("14:03"); expect([o.word(), o.x.him]).toEqual(["?", []]);
  // No line once the switch is changed, or it says on.
  const s = setup("off"); s.w.silent = true; await s.run("14:40"); s.w.state = "dry"; await s.run("15:30", MIN); expect(s.health.includes(OFF_LINE)).toBe(false);
  const u = setup("on"); await u.give([]); rmSync(u.told); u.restart("off"); u.w.silent = true; await u.run("14:50"); u.w.silent = false; u.w.during = () => { u.w.during = () => { u.w.silent = true; }; }; await u.run("15:20"); expect([u.x.him, u.health.includes(OFF_LINE)]).toEqual([[], false]);
});

test("on, and his calendar read too long ago, or no days for 45 minutes: the last list stands, and he hears after 3 hours, by day, of what is new", async () => {
  const a = ev("a", "15:20", "16:00"), b = ev("b", "16:35", "17:00"), at = (min: number) => iso(T("14:00") - min * MIN);
  const s = setup("on"); s.w.fed = false; await s.give([a, b]); await s.run("14:55"); expect([READ_MS, s.x.him]).toEqual([45 * MIN, []]); await s.run("15:00"); expect([s.x.him, s.health]).toEqual([[], [lateLine(NO_CALENDAR)]]);
  await s.run("16:06"); expect(s.w.fires).toEqual(["14:50 at 14:50", "16:05 at 16:05"]); await s.give([]); await s.tick(); expect([s.lists().at(-1), s.x.him]).toEqual([["on", []], []]);
  for (const cal of ["me", "family"]) for (const [age, lists] of [[45, 0], [46, 2]] as const) { const o = setup("on"); await o.give([a, b]); await o.give([], undefined, { [cal]: at(age) }); expect([cal, age, o.lists().at(-1)![1].length]).toEqual([cal, age, lists]); }
  // It goes by the read's own time at each turn, and the same days sent again are no newer; days made anew from the same read neither.
  for (const anew of [false, true]) {
    const o = setup("on"); o.w.fed = false; await o.give([a, b], undefined, { family: at(40) }); const days = (): DaysAhead => ({ v: 1, made: anew ? iso(o.t.now) : at(0), tz: "UTC", from: "2027-01-05", to: "2027-02-15", read: { me: anew ? iso(o.t.now) : at(0), family: at(40), work: null, alerts: at(0) }, events: [a, b], work: [] });
    for (const to of ["14:04", "14:08", "14:12"]) { await o.run(to); o.take(days()); } await o.run("14:14:50"); expect([anew, o.x.him]).toEqual([anew, []]); await o.run("14:15:10"); expect([anew, o.x.him, o.health]).toEqual([anew, [], [lateLine(NO_CALENDAR)]]);
    await o.give([a, b]); await o.tick(); expect([anew, o.x.him]).toEqual([anew, []]);
  }
  // Home's clock that jumps after they came changes nothing of how old they are.
  const j = setup("on"); await j.give([a, b]); j.t.ahead = 300 * MIN; await j.run("14:14"); expect(j.x.him).toEqual([]);
  // Read times ahead of a clock that was put back are as new as now, no newer.
  const k = setup("on"); k.w.fed = false; await k.give([a, b], undefined, { me: at(-60), family: at(-60) }); await k.run("15:00"); expect(k.x.him).toEqual([]); await k.run("16:58"); expect(k.x.him).toEqual([]); await k.run("17:02"); expect(k.x.said).toEqual(["stuck from 12:00 PM on"]);
  const off = setup("off"); off.w.fed = false; await off.give([]); await off.run("16:00"); expect(off.health).toEqual([]);
});

test("on, his settings can't be read and each event has a new key: it goes by his usual minutes, whatever one gone from its start had, and Cain hears once, after 10 minutes", async () => {
  const a = ev("a", "19:30", "20:00"), b = ev("b", "21:00", "22:00"), bare = (e: DayEvent, k = e.k) => ({ ...e, k, a: undefined });
  const A = [min("19:00"), min("19:30")], B = [min("20:30"), min("21:00")], U = [min("19:10"), min("19:30")], V = [min("20:40"), min("21:00")], day = ev("d", "", "", { s: "2027-01-06", e: "2027-01-07" }), far = ev("f", "", "", { s: "2027-01-14T19:30:00Z", e: "2027-01-14T20:00:00Z" }), way = drive("18:50", "19:10", "x"), a2 = ev("a2", "19:30", "20:15", { a: 60 }), none = ev("n", "19:30", "20:00", { a: null });
  for (const [what, before, now, left, his] of [
    ["one renamed, one known", [a, b], [bare(a), bare(b, "z")], [A, V], 1], ["one renamed, one gone", [a, b], [bare(a, "x")], [U], 1], ["both renamed", [a, b], [bare(a, "x"), bare(b, "y")], [U, V], 1], ["no event at all", [a, b], [], [], 0], ["one gone, all others known", [a, b], [bare(b)], [B], 0],
    ["gone, all day new", [a, b], [bare(day)], [], 0], ["gone, over a week off new", [a, b], [bare(far)], [], 0], ["gone, a drive new", [a, b], [bare(way)], [], 0], ["gone, a drive new at its start", [a], [{ ...bare(way), s: a.s, e: a.e }], [], 0], ["none gone, all day new", [a], [bare(a), bare(day)], [A], 0],
    ["a drive known, its event renamed", [a, way], [bare(a, "x"), way], [[min("18:30"), min("18:50")], [min("18:50"), min("19:30")]], 1], ["two at one start, renamed", [a, a2], [bare(a, "x"), bare(a2, "y")], [U], 1], ["one with no reminder gone, another at its start", [none], [bare(a)], [U], 1], ["one moved, another at its old start", [a2], [bare({ ...a2, s: b.s, e: b.e }), bare(a)], [U, [min("20:00"), min("21:00")]], 1],
    ["new where a known one is", [a, b], [bare(a), bare(b), bare(ev("c", "19:30", "20:00"))], [A, U, B], 1], ["one with no reminder gone, all day new", [none, b], [bare(b), bare(day)], [B], 0], ["moved, with a new key", [a, b], [bare(ev("x", "22:00", "23:00")), bare(b)], [B, [min("21:40"), min("22:00")]], 1],
    ["known, its drive new", [a, { ...way, o: "a" }], [bare(a), { ...way, k: "z", o: "a" }], [[min("18:20"), min("18:50")], [min("18:40"), min("19:30")]], 0], ["all day gone, all day new", [b, day], [bare(b), bare({ ...day, s: "2027-01-07", e: "2027-01-08" }, "z")], [B], 0],
  ] as [string, DayEvent[], DayEvent[], number[][], number][]) for (const state of ["on", "dry"]) {
    const o = setup(state); o.w.usual = 20; await o.give(before); await o.give(now, null); await o.run("14:15"); const on = his && state === "on"; expect([what, o.lists().at(-1)![1], o.x.him, o.health]).toEqual([what, left as Moment[], [], on ? [MINUTES_LINE, lateLine(NO_MINUTES)] : [MINUTES_LINE]]);
    await o.give(before); await o.tick(); expect([what, o.x.him]).toEqual([what, []]);
  }
});

test("on, and a word that can't be read: nothing goes, Cain hears in 10 minutes, he of one that came due; the first list ends it, a change of the switch says only that", async () => {
  for (const was of ["off", "on", "?"]) {
    const s = setup("on"); mkdirSync(s.told); await s.give([ev("a", "15:35", "16:00")]); await s.run("14:01"); expect(s.x.him).toEqual([]);
    await s.run("14:30"); expect([s.w.tries, s.x.him, s.health]).toEqual([[], [], [lateLine(NO_WORD)]]); await s.run("15:06"); expect(s.x.said).toEqual(["stuck from 10:35 AM on"]);
    rmSync(s.told, { recursive: true }); writeFileSync(s.told, was); await s.run("15:12"); expect([was, s.w.last.state, s.word(), s.x.him, s.health.at(-1)]).toEqual([was, "on", "on", ["stuck", "end"], STEP_LINE]);
  }
  for (const [to, silent, his] of [["off", false, []], ["off", true, []], ["dry", false, []]] as const) {
    const t = setup("on"); mkdirSync(t.told); await t.give([ev("a", "14:20", "14:40")]); t.x.up = "stuck"; if (to === "dry") rmSync(t.told, { recursive: true });
    t.w.silent = silent; t.restart(to); await t.run("14:10"); expect([to, silent, t.x.him]).toEqual([to, silent, ["changed", ...his]]);
  }
  // One that stood when the App stopped ends once a list went in this run, not by the word on disk.
  const p = setup("on"); await p.give([]); p.x.up = "stuck"; p.w.silent = true; p.restart(); await p.tick(); expect(p.x.him).toEqual([]); await p.give([]); await p.run("14:05"); expect(p.x.him).toEqual([]);
  p.w.silent = false; await p.run("14:11"); expect(p.x.him).toEqual(["end"]);
});

test("on, and his list isn't taken for 10 minutes: Cain hears; he does only of one the site doesn't have; the first one taken ends it", async () => {
  const s = setup("on"), a = ev("a", "14:35", "15:00"), later = ev("b", "15:05", "16:00"); await s.give([a, later]); await s.run("14:06"); s.w.silent = true; await s.give([a, later]);
  await s.run("14:34"); expect([s.x.him, s.health]).toEqual([[], [NO_ANSWER]]);           // the last came due before that
  await s.run("14:36"); expect(s.x.him).toEqual([]); await s.give([ev("c", "15:45", "16:00")]); await s.tick(); await s.tick(); expect(s.x.said).toEqual(["stuck from 10:45 AM on"]); await s.give([]); await s.run("15:30"); expect(s.x.him).toEqual(["stuck"]);
  s.w.silent = false; await s.run("15:36"); expect([s.x.him, s.health]).toEqual([["stuck", "end"], [NO_ANSWER, STEP_LINE]]);
  // His choice can't be read any more: no list goes, so a new event has no reminder.
  const o = setup("on"); await o.give([]); o.w.state = null; await o.give([RISK]); await o.run("14:09"); expect(o.x.him).toEqual([]); await o.run("14:11"); expect(o.x.him).toEqual(["stuck"]); o.w.state = "on"; await o.tick(); expect(o.x.him).toEqual(["stuck", "end"]);
  // One reason after another: one alert.
  const c = setup("on"); await c.give([]); await c.give([ev("c", "15:30", "16:00")], undefined, { me: null }); await c.run("14:12"); expect(c.x.said).toEqual(["stuck from 10:30 AM on"]); expect(c.x.him).toEqual(["stuck"]); c.w.silent = true; await c.give([]); await c.run("14:20"); expect(c.x.him).toEqual(["stuck"]); c.w.silent = false; await c.run("14:26"); expect(c.x.him).toEqual(["stuck", "end"]);
  const f = setup("dry"); f.w.silent = true; await f.give([a]); await f.run("14:30"); expect(f.x.him).toEqual([]);
  // Again in the next outage; and not of one that the site had and that is over by then.
  const w = setup("on"); await w.give([a]); for (const to of ["14:20", "14:40"]) { w.w.silent = true; await w.give([a]); await w.give([a, ev(`n${to.slice(3)}`, to.replace("14:", "15:").replace("0", "5"), "16:00")]); await w.run(to); w.w.silent = false; await w.run(iso(w.t.now + 6 * MIN).slice(11, 16)); expect(w.x.him.splice(0)).toEqual(to === "14:20" ? ["stuck", "end"] : ["stuck"]); }
  await w.run("17:30"); expect(w.x.him).toEqual([]); await w.run("18:00"); expect(w.x.him).toEqual(["end"]);  // the day's second end waits for 3 good hours
  const e = setup("on"); await e.give([ev("a", "14:06", "14:07", { a: 4 })]); e.w.silent = true; await e.give([ev("a", "14:06", "14:07", { a: 4 })]); await e.run("14:08"); await e.give([]); await e.run("14:12"); expect(e.x.him).toEqual([]);
});

// One that the site doesn't have while it takes no list, due in the hour after.
const RISK = ev("risk", "15:25", "16:00");
test("an alert that notice.sh didn't take is tried again within minutes, then each hour until it does, an end too; taken, it isn't said again; at a start with none standing, one call and one more when the site has answered", async () => {
  const s = setup("on"); await s.give([]); await s.run("14:30"); expect(s.x.calls).toBe(2);
  s.w.silent = true; await s.give([RISK]); s.x.lose = 4; await s.run("14:46"); expect(s.x.him).toEqual([]); await s.run("14:56"); expect(s.x.him).toEqual(["stuck"]);
  const { calls } = s.x; await s.run("16:00", MIN); expect(s.x.calls).toBe(calls);
  const lines = s.health.length; s.w.silent = false; s.x.lose = 9; await s.run("19:00", MIN); expect([s.x.him, s.x.calls - calls, s.health.slice(lines)]).toEqual([["stuck"], 8, [STEP_LINE, MUTE_LINE]]); await s.run("22:00", MIN); expect(s.x.him).toEqual(["stuck", "end"]);
  for (const [lose, told] of [[2, false], [3, true]] as const) { const v = setup("on"); await v.give([]); await v.tick(); v.w.silent = true; await v.give([RISK]); v.x.lose = lose; await v.run("14:30"); expect([lose, v.x.him, v.health.includes(MUTE_LINE)]).toEqual([lose, ["stuck"], told]); }
});

test("the switch is changed while notice.sh is at work: it is asked anew", async () => {
  const s = setup("on"), asked: string[] = []; let done = (_: boolean) => {}; s.x.stall = true; (s.r as any).d.alert = (what: string, state: State) => { asked.push(`${what} ${state}`); return new Promise<boolean>((ok) => { done = ok; }); };
  await s.give([]); s.w.state = "dry"; await s.tick(); done(true); await s.run("14:01"); expect(asked).toEqual(["null on", " dry"]);
});

test("notice.sh gets one call; none when nothing stands and nothing should", async () => {
  const ran: string[] = [], by = (ok: boolean, up: boolean) => handTo(async (...a) => { ran.push(a.slice(1).join(" ")); return ok; }, () => up);
  expect([await by(false, false)("", "off"), await by(false, false)(null, "dry"), await by(false, true)("", "off"), await by(true, true)(null, "dry"), await by(true, false)("stuck", null, "for 4:20 PM", "k")]).toEqual([true, true, false, true, true]);
  expect(String(handTo)).toContain('"/data/c1/notice.d/remindersoff"'); expect(ran).toEqual(["reminders none off", "reminders keep dry", "reminders stuck unknown for 4:20 PM k"]);
});

test("on: a turn that fails, or doesn't come back, for 10 minutes: Cain hears, and he only of one the site doesn't have; once it does again", async () => {
  for (const state of ["on", "dry", "off"]) for (const how of ["throws", "hangs"]) {
    const s = setup(state); s.w.usual = 20; await s.give([]); await s.run("14:05"); const r = s.r as unknown as { list: () => unknown; daily: () => unknown; unset: (now: number) => number[] }, { unset } = r; let back = () => {};
    if (how === "throws") r.unset = () => { throw new Error("x"); }; else { delete (r as any).list; const { list } = r; r.list = () => new Promise<void>((ok) => { back = () => { r.list = list; ok(); }; }); s.x.stall = false; }
    const go = async (to: string) => { while (s.t.now < T(to)) { s.t.now += TICK_MS; const t = s.r.tick(); if (how === "throws") await t; else await new Promise((ok) => setTimeout(ok, 0)); } };
    await go("14:14:50"); expect([state, how, s.x.him]).toEqual([state, how, []]); await go("14:20"); expect([state, how, s.x.him]).toEqual([state, how, []]);
    const line = OWN_LINE(how === "hangs" ? "a turn that hangs" : "turn"); expect([state, how, s.health]).toEqual([state, how, [line]]);
    // What else he should hear doesn't wait for its end.
    if (how === "hangs") { (s.r as any).is("x", true, "another line"); await go("14:20:10"); expect(s.health).toEqual([line, "another line"]); }
    if (how === "hangs") { s.take(s.days([RISK])); await go("14:20:20"); expect([state, s.x.said]).toEqual([state, state === "on" ? ["stuck from 10:25 AM on"] : []]); }
    r.unset = unset; back(); await go("14:21"); await s.r.idle(); expect([state, how, s.x.him]).toEqual([state, how, state === "on" && how === "hangs" ? ["stuck", "end"] : []]);
  }
  // Failing at its very end.
  const f = setup("on"); await f.give([]); Object.assign(f.r, { list: () => new Promise((ok) => setTimeout(ok)) }); Object.defineProperty(f.r, "skew", { get() { throw 1; } }); await f.give([RISK]); await f.run("14:20"); expect(f.x.said).toEqual(["stuck from 10:25 AM on"]);
  // Days it can't work out leave the last list standing.
  const d = setup("on"); await d.give([ev("a", "19:35", "20:00")]); d.take({ read: { me: iso(d.t.now), family: iso(d.t.now) }, made: iso(d.t.now), events: null } as any); await d.run("14:11"); expect(d.x.him).toEqual([]); await d.give([]); await d.tick(); expect(d.x.him).toEqual([]);
});

test("on: restarts inside an outage don't start his ten minutes again; a plain one tells him nothing", async () => {
  const a = ev("a", "14:45", "15:00"), often = async (s: ReturnType<typeof setup>, to: string, f = async () => {}) => { while (s.t.now < T(to)) { s.restart(); await f(); await s.run(iso(Math.min(s.t.now + 9 * MIN, T(to))).slice(11, 19)); } };
  // The site away, and each run has his days.
  const s = setup("on"); await s.give([a]); await s.run("14:06"); s.w.silent = true; await often(s, "14:14", () => s.give([a])); expect(s.x.him).toEqual([]); await often(s, "14:26", () => s.give([a])); expect(s.x.him).toEqual(["stuck"]);
  s.w.silent = false; s.restart(); await s.give([a]); await s.run("14:36"); expect(s.x.him).toEqual(["stuck", "end"]);
  // No run lives until his days come.
  const n = setup("on"); await n.give([]); await n.tick(); await often(n, "14:24"); expect(n.x.him).toEqual([]); await often(n, "14:40"); expect(n.x.him).toEqual([]);
  // A calendar read in part, from before the restart: the site still has all, and that was no good time.
  const h = setup("on"), part = () => h.give([a], undefined, { me: null }); await h.give([a]); await h.tick(); const at = h.t.now, to = (m: number) => h.run(iso(at + m * MIN).slice(11, 19));
  await part(); await to(9); h.restart(); await part(); await to(9.5); expect(h.x.him).toEqual([]); await to(12.5); expect(h.x.him).toEqual([]);
  // One came due before the restart, in the outage, and none since.
  const m = setup("on"), b = [ev("a", "14:38", "15:00")]; await m.give([]); await m.run("14:03"); m.w.silent = true; await m.give(b); await m.run("14:11"); expect(m.x.him).toEqual([]); m.restart(); await m.give(b); await m.run("14:15"); expect(m.x.him).toEqual(["stuck"]);
  // After a good time in this run, the run before counts no more.
  const g = setup("on"); await g.give(b); await g.run("14:05"); g.restart(); await g.give(b); await g.run("14:07"); g.w.silent = true; g.w.fires = []; await g.give([...b, ev("c", "15:30", "16:00")]); await g.run("14:16"); expect(g.x.him).toEqual([]); await g.run("14:18"); expect(g.x.him).toEqual(["stuck"]);
  // Its own error in each run.
  const e = setup("on"); await e.give([]); await e.tick(); for (const [to, his] of [["14:09", []], ["14:18", []]] as const) { e.restart(); (e.r as any).list = () => new Promise(() => {}); while (e.t.now < T(to)) { e.t.now += TICK_MS; void e.r.tick(); await new Promise((ok) => setTimeout(ok, 0)); } expect(e.x.him).toEqual(his as unknown as string[]); }
  // A plain restart, with his days after 14 minutes; one after an hour off; a clock that went back; a file that is no time.
  for (const [off, set, his] of [[2, 0, []], [60, 0, []], [60, -90, []], [2, "zebra", []]] as const) {
    const p = setup("on"); await p.give([a]); await p.run("14:10"); p.t.now += off * MIN; if (typeof set === "number") p.t.ahead = set * MIN; else writeFileSync(join(p.dir, "reminders-well"), set);
    p.restart(); const at = p.t.now; await p.run(iso(at + 14 * MIN).slice(11, 19)); await p.give([]); await p.run(iso(at + 16 * MIN).slice(11, 19)); expect([off, set, p.x.him]).toEqual([off, set, his as unknown as string[]]);
  }
  // Written each 5 minutes, not each turn. Turned off, it goes: on again days later starts anew. As it ships nothing is written.
  const o = setup("on"), file = join(o.dir, "reminders-well"); const kept = () => (parseInt(readFileSync(file, "utf8")) - T("14:00")) / MIN; await o.give([]); await o.tick(); await o.run("14:04"); expect(kept()).toBeLessThan(1); await o.run("14:06"); expect(kept()).toBeGreaterThanOrEqual(5); o.restart("off"); await o.tick(); await o.tick(); expect(existsSync(file)).toBe(false);
  for (const state of ["off", "dry"]) { const q = setup(state); await q.give([]); await q.run("14:20"); expect(files(q)).toEqual(["reminders-told"]); }
});

test("an alert that takes long, or throws, holds up nothing else", async () => {
  const s = setup("on"); s.x.stall = true; await s.give([ev("a", "14:35", "15:00")]); await s.run("14:10"); expect([s.w.fires, s.x.calls]).toEqual([["14:05 at 14:05"], 1]);
  const b = setup("on"); b.x.broken = true; await b.give([ev("a", "14:35", "15:00")]); await b.run("14:10"); expect([b.w.fires, b.health]).toEqual([["14:05 at 14:05"], [OWN_LINE("his alerts"), MUTE_LINE]]);
  b.x.broken = false; await b.run("14:30"); b.x.broken = b.w.silent = true; b.w.state = "off"; await b.run("14:36"); expect(b.health.slice(2)).toEqual([OWN_LINE("his alerts"), MUTE_LINE]);
  // A throw and a no are failures alike, in a row, and neither ends the other's; one that went does.
  for (const [plan, lines] of [["x-x", 2], ["-x-", 2], ["x-", 1], ["x+x", 2], ["--+--", 0], ["-x+-x", 2]] as const) {
    const m = setup("on"); let i = 0; (m.r as any).d.alert = async () => { const p = plan[i++] ?? "+"; if (p === "x") throw new Error("x"); if (p === "+" && i < plan.length) (m.r as any).asked = ""; return p === "+"; };
    await m.give([]); await m.run("15:30"); expect([plan, i >= plan.length, m.health.length]).toEqual([plan, true, lines]);
  }
  // One that throws at once.
  const c = setup("on"); (c.r as any).d.alert = () => { throw new Error("x"); }; await c.give([ev("a", "14:35", "15:00")]); await c.run("14:06"); expect([c.w.fires, c.health]).toEqual([["14:05 at 14:05"], [OWN_LINE("his alerts"), MUTE_LINE]]);
});

test("on, refused by a site that keeps no list: it goes as dry, and Cain hears after 10 minutes; on again once the site keeps one", async () => {
  const s = setup("on", false), a = [ev("a", "14:45", "15:00")]; await s.give(a); await s.run("14:09"); expect([s.w.last.state, s.health]).toEqual(["dry", []]); s.restart(); await s.give(a);
  await s.run("14:30"); expect([s.w.fires, s.health]).toEqual([[], [lateLine(NO_KEEP)]]);
  expect(s.x.him).toEqual(["stuck"]);
  expect(s.w.tries.map((l) => l.state)).not.toContain("on");      // after a restart neither
  // One that doesn't answer the question gets none with on either, and that is an outage like any other.
  const q = setup("on"); q.w.silent = true; await q.give(a); await q.run("14:20"); expect([q.w.asked > 9, q.w.tries, q.health]).toEqual([true, [], [NO_ANSWER]]); q.w.silent = false; await q.run("14:26"); expect([q.w.fires, q.health.slice(1)]).toEqual([["14:15 at 14:20"], [STEP_LINE]]);
  expect(q.x.him).toEqual(["stuck", "end"]);
  // It keeps one now, and the first list with on fails: not over yet.
  s.w.holds = true; s.w.during = () => { s.w.during = () => { s.w.gate = [503, null]; }; }; await s.give([...a, ev("b", "15:05", "16:00")]); await s.run("14:31"); expect([s.w.last.state, s.health.length]).toEqual(["dry", 1]);
  expect(s.x.him).toEqual(["stuck"]);
  s.w.gate = null; await s.run("14:40"); expect([s.w.last.state, s.w.fires, s.health.at(-1)]).toEqual(["on", ["14:15 at 14:31", "14:35 at 14:35"], STEP_LINE]);
  expect(s.x.him).toEqual(["stuck", "end"]);
  const d = setup("dry", false); d.w.gate = [503, null]; await d.give(a); await d.run("14:11"); d.w.gate = null; await d.run("14:16"); expect(d.health).toEqual([lateLine("status 503"), STEP_LINE]);      // a dry run needs none
  // One that says now this, now that isn't sent a list each turn.
  const f = setup("on"); let n = 0; Object.defineProperty(f.w, "holds", { get: () => ++n % 2 === 1 }); await f.give(a); await f.run("14:50"); expect(f.w.asked).toBeLessThan(8);
});

test("on, and a new event while his settings can't be read: Cain hears after 10 minutes; not of an old one, a drive, all day, begun or over a week off", async () => {
  const known = ev("a", "19:30", "20:00"), bare = (e: DayEvent) => ({ ...e, a: undefined }), fresh = ev("b", "21:00", "22:00"), later = (at: string) => ({ ...fresh, s: fresh.s.replace(/05T.*/, at), e: fresh.e.replace(/05T.*/, at) });
  for (const [e, new_] of [[fresh, 1], [{ ...known, s: fresh.s, e: fresh.e }, 0], [{ ...fresh, c: "drive" as const, o: "a" }, 0], [later("06"), 0], [ev("b", "13:00", "22:00"), 0], [later("12T14:20:00Z"), 0]] as [DayEvent, number][]) {
    const s = setup("on"); await s.give([known]); await s.give([bare(known), bare(e)], null); await s.run("14:09"); expect(s.health).toEqual([MINUTES_LINE]); await s.run("14:15"); expect([e.s, s.health.slice(1)]).toEqual([e.s, new_ ? [lateLine(NO_MINUTES)] : []]);
    await s.give([known, e]); await s.tick(); expect(s.health.slice(2)).toEqual(new_ ? [STEP_LINE] : []);
    expect(s.x.him).toEqual([]);
  }
  const d = setup(); await d.give([known]); await d.give([bare(known), bare(fresh)], null); await d.run("14:15"); expect(d.health).toEqual([MINUTES_LINE]);
});

test("an off that may still be on there is tried each 15 seconds; Cain alone hears, and the site goes on by its list", async () => {
  for (const gate of [null, [404, null], [403, { error: "x" }], [200, { ok: true }]] as (null | [number, unknown])[]) {
    const s = setup("on"); await s.give([ev("a", "15:35", "16:00")]); expect(s.word()).toBe("on");
    s.w.gate = gate; s.w.silent = !gate; gate ? (s.w.state = "off") : s.restart("off"); const { asked } = s.w; await s.run("14:01"); expect(s.w.asked - asked).toBe(5);
    await s.run("15:06"); expect([s.health, s.w.fires]).toEqual([[lateLine(gate ? `status ${gate[0]}` : "no answer")], ["15:05 at 15:05"]]);
    const n = s.w.asked; await s.run("17:06"); expect([gate, s.w.asked - n]).toEqual([gate, 24]);      // each 5 minutes by then
    expect(s.x.him).toEqual([]); s.restart(); s.w.silent = false; s.w.gate = null; await s.run("17:07"); expect([s.word(), s.x.him, s.health.length]).toEqual(["off", [], 1]);
  }
  // Refused for a minute, with a reminder due soon after: it is off in time. After a success the hour begins anew.
  const p = setup("on"); await p.give([ev("a", "14:33", "15:00")]); await p.run("14:01:30"); p.w.gate = [403, { error: "x" }]; p.w.state = "off"; await p.run("14:02:40"); p.w.gate = null; await p.run("14:40"); expect([p.w.fires, p.word(), p.health]).toEqual([[], "off", []]);
  p.w.state = "on"; await p.run("14:41"); p.w.gate = [404, null]; p.w.state = "off"; await p.run("16:00"); p.w.gate = null; await p.run("16:10"); p.w.state = "on"; await p.run("16:11"); expect(p.word()).toBe("on");
  p.w.gate = [401, null]; p.w.state = "off"; const { asked } = p.w; await p.run("16:21"); expect(p.w.asked - asked).toBe(41);
});

test("on, and a list that is refused, or whose answer is lost: only after a refusal does a due reminder hurry it at once", async () => {
  for (const [gate, hurry] of [[[400, { store: "store1", n: T("14:00"), state: "on", now: 1, holds: true, fired: [], error: "x" }], true], [[503, null], true], [null, false]] as const) {
    const s = setup("on"); await s.give([]); await s.run("14:04"); s.w.gate = gate as never; s.w.silent = !gate; await s.give([ev("a", "14:35", "15:00")]);
    await s.run("14:04:59"); const { asked } = s.w; await s.run("14:05:29"); expect([gate?.[0], s.w.asked - asked]).toEqual([gate?.[0], hurry ? 2 : 0]); await s.run("14:06:29"); expect(s.w.asked - asked).toBeGreaterThanOrEqual(4);
  }
});

test("on, and a site that says now that it keeps lists, now that it doesn't: on is tried again after an hour, no sooner, whatever a dry list hears", async () => {
  const s = setup("on"), on: number[] = []; let n = 0; Object.defineProperty(s.w, "holds", { get: () => s.w.tries.at(-1)?.state !== "on" && ++n % 2 === 1 });
  for (let i = 0; s.t.now < T("17:40"); i++) { await s.give([ev("a", "19:30", `20:0${i % 10}`), ev("b", "21:00", `22:0${i % 10}`)]); await s.run(iso(s.t.now + 7 * MIN).slice(11, 19), 15_000); }
  let last = 0; for (const l of s.w.tries) if (l.state === "on") { on.push(Math.round((l.n - last) / MIN)); last = l.n; }
  expect([on.length, on.slice(1).every((m) => m >= 60 && m <= 80)]).toEqual([4, true]);
});

test("a full queue with nothing but outages in it loses the oldest whole one; one that isn't in order, the oldest after the first", async () => {
  const s = setup(); await s.give([]); s.w.deaf = true; const step = async (ms: number) => { s.t.now += ms; await s.tick(); };
  for (let i = 0; i < 27; i++) { s.w.gate = [503, null]; await s.give([]); await step(11 * MIN); s.w.gate = null; await step(5 * MIN); }
  s.w.deaf = false; await step(30 * MIN); expect([s.health.length, s.health.every((l, i) => l === (i % 2 ? STEP_LINE : lateLine("status 503")))]).toEqual([LINES_MAX, true]);
  const q = setup(); await q.give([]); q.w.deaf = true; (q.r as unknown as { lines: [string, string][] }).lines = Array.from({ length: LINES_MAX }, (_, i) => ["late", `x${i}`]);
  q.w.gate = [503, null]; await q.give([]); await q.run("14:11"); q.w.deaf = false; await q.run("15:00"); expect([q.health.length, ...q.health.slice(0, 3), q.health.at(-1)]).toEqual([LINES_MAX, "x0", "x1", "x3", lateLine("status 503")]);
  // The first's end stays with it, and the last outage's end finds its beginning.
  const e = setup(); await e.give([]); e.w.deaf = true; (e.r as unknown as { lines: [string, string][] }).lines = Array.from({ length: LINES_MAX }, (_, i) => ["late", i === 1 ? STEP_LINE : `x${i}`]);
  e.w.gate = [503, null]; await e.give([]); await e.run("14:11"); expect((e.r as unknown as { lines: [string, string][] }).lines.slice(0, 3).map(([, l]) => l)).toEqual(["x0", STEP_LINE, "x3"]);
  e.w.deaf = false; await e.run("15:00"); e.w.gate = null; await e.run("15:10"); expect(e.health.slice(-2)).toEqual([lateLine("status 503"), STEP_LINE]);
});

test("days without all of a calendar change nothing, and Cain hears after 10 minutes; a reminder that came due stays listed until its event begins", async () => {
  const a = ev("a", "14:35", "15:00"), b = ev("b", "15:35", "16:00"), both = [[min("14:05"), min("14:35")], [min("15:05"), min("15:35")]];
  for (const cal of ["me", "family"]) for (const state of ["on", "dry"]) {
    const s = setup(state); await s.give([a, b]); await s.run("14:06"); await s.give([], undefined, { [cal]: null }); await s.give([b], null, { [cal]: null }); await s.run("14:15"); expect(s.health).toEqual([]); await s.run("14:17"); expect(s.health).toEqual([lateLine(NO_CALENDAR)]);
    expect(s.x.him).toEqual([]);
    await s.run("15:01"); expect(s.lists().every(([, l]) => l.some((p) => `${p}` === `${both[1]}`))).toBe(true); await s.give([b]); await s.tick(); expect([s.lists().at(-1), s.health.slice(1)]).toEqual([[state, [both[1]]], [STEP_LINE]]);
    const o = setup(state); await o.give([a, b]); await o.run("14:34"); await o.give([a, b]); expect(o.lists().at(-1)).toEqual([state, both]); await o.run("14:35"); await o.give([a, b]); expect(o.lists().at(-1)).toEqual([state, [both[1]]]);
    // From the start: none goes, whether the days say null or leave it out.
    for (const not of [null, undefined]) { const n = setup(state); await n.give([a], undefined, { [cal]: not }); await n.run("14:11"); expect([n.w.asked, n.health]).toEqual([0, [lateLine(NO_CALENDAR)]]); n.restart("off"); await n.give([a], undefined, { [cal]: not }); await n.run("14:25"); expect(n.health).toHaveLength(1); }
  }
});

test("while his choice isn't known, what was wrong with his settings stands: said again only after it was right", async () => {
  const s = setup(); await s.give([]); await s.give([], null); s.w.state = null; await s.give([]); await s.run("14:05"); await s.give([], null); s.w.state = "dry"; await s.tick(); expect(s.health).toEqual([MINUTES_LINE]);
  await s.give([]); await s.give([], null); expect(s.health).toEqual([MINUTES_LINE, MINUTES_LINE]);
});

test("the App hands it the days as they are taken and ticks it; the option offers off, dry and on", () => {
  const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8"), main = read("rootfs/opt/cain/link/main.ts");
  for (const x of ["const OLD_DIR = existsSync(STATE);", "dir: DIR, old: OLD_DIR, now: Date.now, steady: () => performance.now()", "const { reminders, calendar: siteCalendar } = withCalendar({ host: SITE_HOST, dir: DIR,", "health: (line) => link.relayLine(line) },", "setInterval(() => { void reminders.tick(); }, TICK_MS)", "state: () => reminderState(options()),"]) expect([x, main.split(x).length]).toEqual([x, 2]);
  expect(read("translations/en.yaml").replace(/\s+/g, " ")).toContain("shows your event's name and place on each of those devices, on a locked screen too");   // what he reads before he says on
  expect(main.indexOf("const OLD_DIR = ")).toBeLessThan(main.indexOf("stateFile(STATE")); expect(main.split("alert: handTo(notice),")).toHaveLength(2); expect(main).toContain('"90", NOTICE');
  // A line that can't be written down throws at once, so it is tried again.
  expect(main).toContain("relay: (text) => appendSynced(QUEUE,"); expect(read("rootfs/opt/cain/link/core.ts")).toContain("relayLine(text: string): void { this.d.relay(text); }"); expect(() => appendSynced(join(tmpdir(), "no-such-folder", "q"), "x")).toThrow();
  expect(read("config.yaml").match(/^  site_reminders: .*$/gm)).toEqual(['  site_reminders: "off"', "  site_reminders: list(off|dry|on)?"]);
});

test("a second event at risk is covered by the first alert; after the end all is new again", async () => {
  const s = setup("on"), list = [ev("a", "15:25", "16:00"), ev("b", "17:30", "18:00")]; await s.give([]); s.w.silent = true; await s.give(list); await s.run("14:40", MIN);
  expect(s.x.said).toEqual(["stuck from 10:25 AM on"]); await s.run("17:20", MIN); expect(s.x.said).toEqual(["stuck from 10:25 AM on"]);
  s.w.silent = false; await s.run("17:40", MIN); expect([s.x.him, s.x.lost]).toEqual([["stuck", "end"], []]);
  s.w.silent = true; await s.give([...list, ev("c", "19:00", "19:30")]); await s.run("18:20", MIN); expect([s.x.said.slice(1), s.x.him.length]).toEqual([["stuck from 12:50 PM on"], 3]);
  // So is another cause.
  const o = setup("on"); await o.give([]); o.w.silent = true; await o.give([RISK]); await o.run("14:30", MIN); o.w.fed = false; await o.run("17:20", MIN); expect(o.x.said).toEqual(["stuck from 10:25 AM on"]);
  await o.run("17:40", MIN); expect([o.x.said.slice(1), o.health.includes(MUTE_LINE)]).toEqual([[], false]);
});

test("nothing took the alert and its time went by: once it works again he hears that one may not have reached him, and no end", async () => {
  const s = setup("on"); await s.give([]); s.w.silent = true; s.x.lose = 1e9; await s.give([RISK]); await s.run("16:30", MIN); expect([s.x.him, s.x.lost]).toEqual([[], []]);
  s.w.silent = false; s.x.lose = 0; await s.run("17:30", MIN); expect([s.x.said, s.x.lost]).toEqual([[], ["for 10:25 AM"]]);
});

test("his calendar unread: after 3 hours from 7 AM on, after one in the hour before 10 PM, and never at night", async () => {
  const at = (h: number, m = 0, day = 5) => Date.UTC(2027, 0, day, h + 5, m), to = async (s: ReturnType<typeof setup>, ms: number) => { while (s.t.now < ms) { s.t.now += MIN; await s.tick(); } };
  for (const [read, quiet, said] of [[at(20, 40), at(21, 38), at(21, 42)], [at(17, 30), at(20, 28), at(20, 32)], [at(21, 20), at(6, 58, 6), at(7, 2, 6)], [at(3), at(6, 58), at(7, 2)]]) {
    const s = setup("on"); s.w.fed = false; s.t.now = read; await s.give([]); await to(s, quiet); expect([iso(read), s.x.said]).toEqual([iso(read), []]); await to(s, said); expect([iso(read), s.x.said.length]).toEqual([iso(read), 1]);
  }
  // Just restarted, with one calendar missing: the hours are his calendar's own.
  const r = setup("on"); await r.give([]); r.t.now = at(20, 10); r.restart(); r.w.fed = false; r.take(r.days([], undefined, { me: null })); await to(r, at(21, 8)); expect(r.x.said).toEqual([]); await to(r, at(21, 14)); expect(r.x.said).toEqual(["stuck from 9:10 PM on"]);
});

test("just restarted, with one calendar missing: what the site has isn't known, so its list isn't said to lack one", async () => {
  const s = setup("on"); await s.give([RISK]); await s.run("14:20"); s.restart(); s.w.fed = false; s.take(s.days([RISK], undefined, { family: null })); await s.run("15:30"); expect([s.w.fires, s.x.said]).toEqual([["14:55 at 14:55"], []]);
});

test("an event with no minutes that begins ends nothing: only minutes that are read do", async () => {
  const s = setup("on"), a = ev("a", "19:30", "20:00"); s.w.usual = undefined; await s.give([a]); await s.give([a, ev("b", "15:20", "15:40", { a: undefined })], null); await s.run("14:30"); expect(s.x.said).toEqual(["stuck from 10:20 AM on"]);
  await s.run("16:10", MIN); expect(s.x.him).toEqual(["stuck"]); s.w.usual = 20; await s.give([a]); await s.run("16:15"); expect(s.x.him).toEqual(["stuck", "end"]);
});

// Each kind of trouble: the fact that begins it so that it is his to hear at minute X, what he reads of it, and the fact that
// ends it. An event the site hasn't got; his calendar unread; one that came due while the site didn't say what his phone showed;
// one with no minutes.
const NY = (h: number, m = 0) => Date.UTC(2027, 0, 5, h + 5, m), KINDS = ["event", "calendar", "phone", "bare"] as const; type Kind = (typeof KINDS)[number];
// The minute an alert names, as of 2027.
const fromOf = (l: string) => { const m = /from (\d+):(\d\d) ([AP])M(?: on \w+, January (\d+))? on$/.exec(l); return m ? NY(+m[1] % 12 + (m[3] === "P" ? 12 : 0) + (m[4] ? (+m[4] - 5) * 24 : 0), +m[2]) : l === "stuck " ? 0 : Infinity; };
async function ledger(kinds: readonly Kind[], first: number, gap: number, when: "before" | "during" | "after", end: "taken" | "refused" | "unknown", again = false) {
  const row = [kinds.join("+"), iso(first), when, end, again].join(" "), s = setup("on"), X = new Map(kinds.map((k, i) => [k, first + (i ? gap : 0) * MIN])), night = first > NY(20);
  const starts = Math.min(first, X.get("calendar") ?? Infinity) - (night ? 60 : 180) * MIN, from = X.has("calendar") ? X.get("calendar")! - (night ? 60 : 180) * MIN : starts, x = (k: Kind) => X.get(k) ?? 0;
  const at = { event: x("event") + 95 * MIN, phone: x("phone") + 25 * MIN, bare: x("bare") + 60 * MIN, calendar: 0 };
  const event = (k: "event" | "phone" | "bare", a: number | undefined) => (X.has(k) ? [{ ...ev(k, "15:00", "15:30"), s: iso(at[k]), e: iso(at[k] + 30 * MIN), a } as DayEvent] : []), all = () => [...event("phone", 30), ...event("event", 35), ...event("bare", s.w.usual)];
  const second = Math.max(...X.values()), open = new Set(kinds), read = (k: Kind) => s.x.said.some((l) => fromOf(l) <= (at[k] || s.t.now)); let lines = 0;
  // His to hear by then, give or take a minute: after a restart the site's list isn't known, and at night his calendar waits for 7 AM.
  const due = (k: Kind) => (k === "calendar" && night && x(k) >= NY(22) ? NY(31) : again && k === "event" ? x(k) + 60 * MIN : x(k)) + 2 * MIN;
  const go = async (to: number) => { while (s.t.now < to) {
    const far = [first, second, ...kinds.map(due)].every((m) => m <= s.t.now || m > s.t.now + 20 * MIN) && !s.x.gate && open.size === kinds.length; s.t.now += far ? 5 * MIN : MIN; if (X.has("phone") && s.t.now >= x("phone") - 6 * MIN && open.has("phone")) s.w.mute = true;
    await s.tick(); await new Promise((ok) => setImmediate(ok));
    if (s.x.him.at(-1) === "end") expect([row, iso(s.t.now), ...open]).toEqual([row, iso(s.t.now)]);   // never while one is open
    for (const l of s.cain.slice(lines)) { const owed = kinds.filter((k) => open.has(k) && s.t.now > due(k) && !read(k)); if (owed.length) expect([row, l]).toEqual([row, expect.stringMatching(/He hasn't been told of a reminder that may not reach him\. Tell him to look at his calendar |^His reminders and/)]); }
    lines = s.cain.length;
  } };
  s.t.now = from; s.restart(); if (X.has("calendar")) s.w.fed = false;
  await s.give(event("phone", 30)); s.w.silent = X.has("event"); await s.give([...event("phone", 30), ...event("event", 35)]); await s.give(all(), X.has("bare") ? null : undefined);
  const fate = () => { s.x.lose = end === "refused" ? 1 : 0; s.x.unsure = end === "unknown" ? 1 : 0; };
  let free = () => {}, calls = 0;
  await go(first - MIN); if (when === "before") s.x.lose = 1e9; else { fate(); calls = s.x.calls; if (when === "during") s.x.gate = new Promise((ok) => { free = ok; }); }
  await go(first + 2 * MIN);
  if (when === "before") { await go(second + 2 * MIN); fate(); }
  if (when === "during") { await go(second + MIN); expect([row, s.x.calls > calls, s.x.said]).toEqual([row, true, []]); s.x.gate = null; free(); }
  if (again) { s.restart(); if (X.has("calendar")) s.take(s.days(all(), X.has("bare") ? null : undefined, { me: null })); else await s.give(all(), X.has("bare") ? null : undefined); }
  await go(Math.max(...kinds.map(due)) + 20 * MIN);
  // Nothing that is open is untold, and one whose send was taken, or wasn't known to be, is said once.
  expect([row, kinds.filter((k) => !read(k)), s.x.lost]).toEqual([row, [], []]); expect([row, s.x.said.length]).toEqual([row, 1]);
  for (const k of [...kinds].sort((a, b) => +(a === "bare") - +(b === "bare"))) {
    if (k === "event") s.w.silent = false; if (k === "phone") s.w.mute = false; if (k === "calendar") { s.w.fed = true; await s.give(all(), X.has("bare") ? null : undefined); } if (k === "bare") { s.w.usual = 20; await s.give(all()); }
    open.delete(k); await go(s.t.now + 12 * MIN); if (open.size) expect([row, k, s.x.him]).toEqual([row, k, ["stuck"]]);
  }
  expect([row, s.x.him]).toEqual([row, ["stuck", "end"]]);
}
for (const one of KINDS) test(`the ledger: ${one}, alone and with each other, by when the other opens and what came of the send`, async () => {
  for (const other of [null, ...KINDS.filter((k) => k !== one)]) {
    const kinds = other ? [one, other] : [one];
    for (const end of ["taken", "refused", "unknown"] as const) { await ledger(kinds, NY(12), 3, "during", end); if (other) await ledger(kinds, NY(12), 10, "after", end); }
    await ledger(kinds, NY(12), 0, "before", "taken"); await ledger(kinds, NY(21, 50), 20, "after", "taken"); if (other) await ledger(kinds, NY(21, 50), 20, "during", "refused");
    // Restarted while his calendar can't be read, it knows no event until it can: he was told to look at all that is new.
    if (one !== "calendar" || !other) await ledger(kinds, NY(12), 10, "after", "taken", true);
  }
}, 120_000);

// One outage is one message and one end, however many events it takes in; a new day adds one at its first event by day.
test("one outage: how many messages he and Cain get, by its events, its days and what came of the first send", async () => {
  for (const [count, days] of [[1, 1], [8, 1], [20, 1], [8, 3], [20, 3]]) for (const lose of [0, 1, 1e9]) {
    const s = setup("on"), row = `${count} over ${days}, ${lose}`, each = count / days, day = (i: number) => Math.floor(i / each);
    // From 9 AM to 11 PM of each day, by turns with an alert an hour and ten minutes before.
    const list = Array.from({ length: count }, (_, i) => { const at = NY(9 + day(i) * 24, Math.round(((i - Math.ceil(day(i) * each)) * 14 * 60) / Math.ceil(each))); return { ...ev(`e${i}`, "15:00", "15:30"), s: iso(at), e: iso(at + 20 * MIN), a: i % 2 ? 60 : 10 } as DayEvent; });
    s.t.now = NY(7); s.restart(); await s.give([]); s.w.silent = true; await s.give(list); s.x.lose = lose;
    // The calendar App sends its days again each hour.
    const to = async (ms: number) => { for (let i = 1; s.t.now < ms; i++) { s.t.now += 2 * MIN; if (i % 30 === 0) await s.give(list); else await s.tick(); } };
    await to(NY(23, 30) + (days - 1) * 24 * 60 * MIN);
    if (lose > 1) { expect([row, s.x.him, s.health.filter((l) => l === MUTE_LINE).length]).toEqual([row, [], 1]); continue; }
    expect([row, s.x.said.map((l, d) => fromOf(l) + d * 24 * 60 * MIN)]).toEqual([row, Array.from({ length: days }, (_, d) => Date.parse(list.find((_, i) => day(i) === d)!.s))]);
    s.w.silent = false; await to(s.t.now + 70 * MIN); expect([row, s.x.him, s.x.lost]).toEqual([row, ["stuck", "end"], []]);
    expect([row, s.health.length <= 2, s.health.filter((l) => l === MUTE_LINE)]).toEqual([row, true, []]);
  }
}, 240_000);

// A site that comes and goes: never more than two alerts and two ends in a day, whatever the pattern, and each alert that the
// site didn't give is one he was told of. Each event is put in 40 minutes before its alert, so the site lacks some.
for (const days of [1, 3]) test(`a site that comes and goes, over ${days} day${days > 1 ? "s" : ""}: at most two alerts and two ends a day, and each alert missed is told`, async () => {
  let seed = 7 * days, missed = 0; const roll = (n: number) => (seed = (seed * 48271) % 2147483647) % n, D = 24 * 60 * MIN, day = (at: number) => Math.floor((at - NY(24)) / D);
  const name = (m: number) => new Date(m).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ");
  for (const every of [10, 30, 60, 120, 200]) for (const count of [1, 8, 20]) for (const shut of days === 1 ? [false, true] : [false]) {   // shut: from noon to 5 PM no alert gets through
    const s = setup("on"), from = NY(24 + 7), again = from + roll(days * 16 * 60) * MIN, row = `each ${every}, ${count} a day, restart at ${iso(again)}${shut ? ", shut" : ""}`;
    const all = Array.from({ length: count * days }, (_, i) => { const at = NY(24 + 9) + Math.floor(i / count) * D + Math.round(((i % count) * 14 * 60) / count) * MIN, a = i % 2 ? 60 : 10; return { at, due: at - a * MIN, e: { ...ev(`e${i}`, "15:00", "15:30"), s: iso(at), e: iso(at + 20 * MIN), a } as DayEvent }; });
    const seen = () => all.filter((x) => x.due - 40 * MIN <= s.t.now).map((x) => x.e), alerts: { at: number; from: number; end: number }[] = [], ends: number[] = [], fired = new Set<number>(); let had = -1, was = false;
    s.t.now = from; s.restart(); await s.give([]);
    while (s.t.now < NY(48, 30) + (days - 1) * D) {
      s.t.now += (days > 1 ? 5 : 2) * MIN; s.w.silent = s.w.mute = Math.floor((s.t.now - from) / (every * MIN / 2)) % 2 === 1; const back = !was && s.t.now >= again, fires = s.w.fires.length; if (back) { was = true; s.restart(); }
      s.x.lose = shut && s.t.now >= NY(36) && s.t.now < NY(41) ? 1e9 : 0; s.alarm(); if (back || had !== seen().length || (s.t.now - from) % (60 * MIN) === 0) { had = seen().length; await s.give(seen()); } else await s.tick();
      for (const f of s.w.fires.slice(fires)) for (const x of all) if (iso(x.due).slice(11, 16) === f.slice(0, 5) && Math.abs(x.due - s.t.now) < 2 * 60 * MIN) fired.add(x.due);
      for (const l of s.x.said.slice(alerts.length)) alerts.push({ at: s.t.now, from: fromOf(l) + day(s.t.now) * D + D, end: Infinity });
      if (s.x.him.filter((h) => h === "end").length > ends.length) { ends.push(s.t.now); for (const a of alerts) a.end = Math.min(a.end, s.t.now); }
    }
    const by = (of: number[]) => Array.from({ length: days + 1 }, (_, d) => of.filter((at) => day(at) === d).length), [a, e] = [by(alerts.map((x) => x.at)), by(ends)], gone = all.filter((x) => !fired.has(x.due)); missed += gone.length;
    if (process.env.SHOW) console.log(row, "alerts", a.join(), "ends", e.join(), "missed", gone.length, "named after", s.x.lost.length);
    expect([row, a, e]).toEqual([row, a.map((c) => Math.min(c, 2)), e.map((c) => Math.min(c, 2))]);
    // Told while an alert stood that covers it, or by its time once all was well.
    const told = (x: { at: number; due: number }) => alerts.some((l) => l.from <= x.at && l.at < x.at + D && l.end > x.due) || s.x.lost.some((l) => l.replaceAll("for ", "").split(/ and |, /).includes(name(x.at)) || (/^from/.test(l) && fromOf(`stuck ${l}`) + D <= x.at));
    expect([row, gone.filter((x) => !told(x)).map((x) => iso(x.at))]).toEqual([row, []]); expect([row, s.x.up]).toEqual([row, ""]);
  }
  expect(missed).toBeGreaterThan(0);                    // or it proves nothing
}, 480_000);

test("added while the site is away, no notice gets through, its time goes by and the App restarts: he hears of it once all works", async () => {
  for (const how of ["silent", "refuses"]) for (const back of ["15:10", "15:24", "15:40"]) for (const restart of ["before", "with", "after"]) for (const late of [false, true]) {
    const s = setup("on"), row = [how, back, restart, late].join(), away = (v: boolean) => { if (how === "silent") s.w.silent = v; else s.w.gate = v ? [503, { error: "no" }] : null; }, wait = async (n: number) => { for (let i = 0; i < n; i++) { s.t.now += MIN; s.alarm(); await s.tick(); } };
    const again = async () => { s.restart(); await s.give([RISK]); }, works = () => { away(false); if (!late) s.x.lose = 0; };
    await s.give([]); away(true); s.x.lose = 1e9; await s.give([RISK]); await s.run(back, MIN);
    if (restart === "before") { await again(); await wait(3); works(); } else { works(); if (restart === "after") await wait(3); await again(); }
    await wait(9); s.x.lose = 0; await s.run("16:50", MIN);
    // Back before the event, the site can still give it late.
    const fired = s.w.fires.some((f) => f.startsWith("14:55")), told = [...s.x.said, ...s.x.lost].filter((l) => l.includes("10:25 AM")).length; expect([row, fired || told > 0, told <= 1]).toEqual([row, true, true]);
  }
}, 120_000);

test("two that his phone didn't confirm are told in one message, and neither again", async () => {
  const s = setup("on"), two = [RISK, { ...ev("b", "15:45", "16:10"), a: 50 } as DayEvent]; await s.give(two); await s.run("14:45"); s.x.lose = 1e9; s.w.mute = true; await s.run("15:20", MIN);
  const row = (at: string, end: string) => ({ at: min(at), end: min(end), from: min("14:55") }); s.w.open = [row("14:55", "15:25"), row("14:55", "15:45")]; s.w.mute = false; await s.run("15:24", MIN);
  s.w.open = []; s.w.ended = 2; s.x.lose = 0; await s.run("16:30", MIN); expect([s.x.said, s.x.lost]).toEqual([[], [expect.stringMatching(/10:25 AM and for 10:45 AM/)]]);
});

test("his calendar was unread before the power went: back, it has 15 minutes to be read before he hears of it", async () => {
  const s = setup("on"); await s.give([]); s.w.fed = false; s.x.lose = 1e9; await s.run("17:40", MIN); expect(s.x.him).toEqual([]);
  s.x.lose = 0; s.restart(); await s.tick(); s.t.now += MIN; await s.tick(); s.w.fed = true; await s.give([]); await s.run("18:10", MIN); expect([s.x.him, s.x.lost]).toEqual([[], []]);
});

test("while an alert stands only an event before its time, or the first by day of a new day, is said", async () => {
  const s = setup("on"), to = async (ms: number) => { while (s.t.now < ms) { s.t.now += MIN; await s.tick(); } }, at = (k: string, h: number, m = 0) => ({ ...ev(k, "15:00", "15:30"), s: iso(NY(h, m)), e: iso(NY(h, m) + 20 * MIN) } as DayEvent);
  const a = at("a", 15), list = [a, at("night", 24 + 3), at("c", 24 + 9), at("d", 24 + 11)]; await s.give([]); s.w.silent = true; await s.give([a]); await to(NY(14, 50)); expect(s.x.said).toEqual(["stuck from 3:00 PM on"]);
  // Just put in, and sooner than that one. The second of a day is from now on, so that there is no third.
  s.t.now = NY(14, 50); const soon = at("soon", 14, 59); await s.give([...list, { ...soon, a: 5 }]); await to(NY(15)); expect(s.x.said.slice(1)).toEqual(["stuck from 2:50 PM on"]);
  await to(NY(24 + 7, 20)); expect(s.x.said.length).toBe(2); s.restart(); await s.give(list); await to(NY(24 + 12)); expect(s.x.said.slice(2)).toEqual(["stuck from 9:00 AM on"]);
}, 60_000);

test("turned off: he hears of no trouble after it", async () => {
  const s = setup("on"); await s.give([]); s.w.silent = true; await s.give([RISK]); await s.run("14:09", MIN); expect(s.x.him).toEqual([]);
  s.w.state = "off"; s.t.now += 60 * MIN; await s.tick(); await s.run("15:40", MIN); expect([s.x.said, s.x.lost]).toEqual([[], []]);
});

test("untold, and by now gone, moved or put right: nothing is said of it", async () => {
  for (const [what, then] of [["gone", []], ["moved", [{ ...RISK, s: "2027-01-05T22:00:00Z", e: "2027-01-05T22:30:00Z" }]], ["its alert moved", [{ ...RISK, a: 0 }]], ["as it was, and the site gives it late", [RISK]]] as [string, DayEvent[]][]) {
    const s = setup("on"); await s.give([]); s.w.silent = true; s.x.lose = 1e9; await s.give([RISK]); await s.run("15:05", MIN); await s.give(then); s.w.silent = false; await s.run("15:12", MIN); s.x.lose = 0; await s.run("16:30", MIN);
    expect([what, s.x.said, s.x.lost, s.w.fires.some((f) => f.startsWith("14:55"))]).toEqual([what, [], [], then[0] === RISK]);
  }
});

test("one that his phone didn't confirm and that the ledger has too is said once", async () => {
  const s = setup("on"); await s.give([RISK]); await s.run("14:45"); s.x.lose = 1e9; s.w.mute = true; await s.run("15:20", MIN); expect(s.x.said).toEqual([]);
  s.w.open = [{ at: min("14:55"), end: min("15:25"), from: min("14:55") }]; s.w.mute = false; await s.run("15:24", MIN); s.w.open = []; s.w.ended = 1; s.x.lose = 0; await s.run("16:30", MIN); expect([s.x.said, s.x.lost]).toEqual([[], ["for 10:25 AM"]]);
});

test("told of one with no minutes, and it is cancelled: he hears that they are set again", async () => {
  const s = setup("on"), b = ev("b", "15:20", "15:40", { a: undefined }), a = ev("a", "19:30", "20:00"); s.w.usual = undefined; await s.give([a]); await s.give([a, b], null); await s.run("14:30", MIN); expect(s.x.him).toEqual(["stuck"]);
  await s.give([]); await s.run("15:00", MIN); expect(s.x.him).toEqual(["stuck", "end"]);
});

test("after a start the calendar App has 15 minutes, and a wrong clock drops nothing", async () => {
  const s = setup("on"); await s.give([]); s.w.fed = false; s.t.now += 7.9 * 60 * MIN; s.restart(); await s.tick(); s.t.now += 2 * MIN; await s.tick(); await s.give([]); await s.run("22:20", MIN); expect(s.x.him).toEqual([]);
  const c = setup("on"); await c.give([]); c.w.silent = true; await c.give([RISK]); await c.run("14:30", MIN); expect(c.x.him).toEqual(["stuck"]);
  c.t.ahead = -30 * 24 * 60 * MIN; c.restart(); await c.tick(); c.t.now += MIN; await c.tick(); c.t.ahead = 0; await c.give([RISK]); await c.run("14:50", MIN); expect(c.x.said.length).toBe(1);
  c.w.silent = false; await c.run("15:10", MIN); expect(c.x.him).toEqual(["stuck", "end"]);
});

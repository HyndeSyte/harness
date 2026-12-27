// Reminders on his phone, the link's side (link/reminders.ts): the minutes sent beside each calendar and at a reminder's
// own minute, and the one alert when none reached him. The site's end is a stand-in that takes, keeps and fires by the
// shared rules (moments.ts) and checks each signature. A clock of its own; made-up values only.
import { afterAll, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DayEvent, DaysAhead } from "../rootfs/opt/cain/surface/shared/calendar";
import { DRIVE_BACK, DRIVE_THERE } from "../rootfs/opt/cain/surface/shared/due";
import { fire, type Moment, minuteOf, type Moments, momentsBytes, newStore, type ShownRow, take as takes } from "../rootfs/opt/cain/surface/shared/moments";
import { clearAlarm, raiseAlarm } from "../rootfs/opt/cain/capfiles";
import { BLIND_LINE, CLOCK_LINE, HEARD_LINE, UNKEPT_LINE, MISS_MS, refusedLine, Reminders, reminderState, STUCK, TICK_MS, unheardLine } from "../rootfs/opt/cain/link/reminders";

const T = (s: string) => Date.parse(`2027-01-05T${s}:00Z`), MIN = 60_000;
const min = (s: string) => minuteOf(T(s));
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const ev = (k: string, s: string, e: string, more: Partial<DayEvent> = {}): DayEvent => ({ k, t: "Zebra haircut", s: `2027-01-05T${s}:00Z`, e: `2027-01-05T${e}:00Z`, c: "me", a: 30, p: "12 Elm Street", ...more });

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
function setup(state = "on", held = false) {
  const dir = mkdtempSync(join(tmpdir(), "reminders-")), told = join(dir, "reminders-told"); dirs.push(dir);
  const pair = generateKeyPairSync("ed25519"), pub = createPublicKey(pair.privateKey);
  const t = { now: T("14:00"), ahead: 0 };                                   // `ahead`: home's clock past the site's
  const w = { held, state, tries: [] as Moments[], puts: [] as Moments[], shown: [] as ShownRow[], down: 0, silent: false, lost: false, gate: null as any, asks: 0, tokens: true, last: newStore("store1"), list: [] as Moment[], refused: [] as string[], fires: [] as string[], during: null as null | (() => void) };
  const push = (due: Moment[]) => { if (w.last.state === "on") for (const p of due) w.fires.push(`${iso(p[0] * MIN).slice(11, 16)} at ${iso(t.now).slice(11, 16)}`); };
  const alarm = () => { const f = fire(w.list, t.now, w.last); w.last = f.held; push(f.due); };
  const turned: boolean[] = [], notOff: boolean[] = [], stuck: boolean[] = [], ends: boolean[] = [], missed: string[] = [], logs: string[] = [], health: string[] = [];
  const take = (list: Moments) => {
    const a = takes(list, t.now, w.held, w.last);
    if (a.status === 200) w.puts.push(list); else w.refused.push(a.answer.error!);
    w.last = a.held; w.list = a.keep ?? w.list; push(a.due);
    if (w.lost) throw new Error("the answer is lost");
    return Response.json(a.answer, { status: a.status });
  };
  const fetch = async (url: any, init: any) => {
    const u = new URL(String(url)); await null;
    expect([u.host, init.redirect, init.headers["x-surface-publisher"]]).toEqual(["ingest.example.com", "manual", "fake-publisher"]);
    if (init.method === "PUT") {
      expect(u.pathname).toBe("/calendar/moments");
      const b = JSON.parse(init.body);
      expect(Object.keys(b).sort()).toEqual(["key_id", "list", "sig"]);
      expect(verify(null, momentsBytes(b.list, b.key_id), pub, Buffer.from(b.sig, "base64"))).toBe(true);
      if (b.list.store) w.tries.push(b.list); else expect(b.list.moments).toEqual([]);      // the first only asks
      const then = w.during; w.during = null; then?.();
      if (w.silent) throw new Error("no answer");
      return w.gate ? Response.json(w.gate[1], { status: w.gate[0] }) : w.down ? new Response("<html>", { status: w.down }) : take(b.list);
    }
    if (w.silent) throw new Error("no answer");
    if (x.check) { w.asks++; return Response.json(x.check[1], { status: x.check[0] }); }
    if (w.down) return Response.json({ error: "x" }, { status: w.down });
    w.asks++; expect(u.pathname).toBe("/alerts/shown");
    return Response.json({ v: 1, shown: w.shown.filter((r) => r.at > Number(u.searchParams.get("since"))) });
  };
  const make = () => new Reminders({ host: "ingest.example.com", dir, alert, turned: () => void turned.push(r.on), now: () => t.now + t.ahead, steady: () => t.now - T("14:00") + 777.25, fetch: fetch as any, state: () => reminderState(w.state), log: (l) => void logs.push(l), miss, health: (x) => void health.push(x),
    tokens: () => (w.tokens ? { id: "fake-id", secret: "fake-secret", token: "fake-publisher" } : null), signer: () => ({ key_id: "k1", sign: (b) => sign(null, b, pair.privateKey).toString("base64") }) });
  const x = { check: null as [number, unknown] | null, mute: false as boolean | string, tries: 0, told: [] as number[], said: [] as string[], switched: [] as string[],
    up: "", same: false, asked: [] as string[], heard: [] as string[], log: [] as string[], texts: [] as [number, string][] };
  // What reaches him by notice.sh's own rules, and the minute past 14:00: an end only of one that stands, and the same one once.
  const note = (what: string) => { x.heard.push(what); x.log.push(`${minuteOf(t.now) - min("14:00")} ${what}`); };
  const miss = (text: string) => { x.told.push(minuteOf(t.now) - min("14:00")); if (x.mute === true) return false; note("miss"); x.texts.push([minuteOf(t.now) - min("14:00"), text]); return missed.push(text) > 0; };
  const alert = (what: string, state: string) => {
    x.tries++; x.asked.push(what || "end"); if (x.mute === true || x.mute === (what || "end")) return false;
    if (what === "switch") { if (x.up && state !== { off: "off", stuck: "on", blind: "on" }[x.up] && `${state} ${x.up}` !== "dry off") { x.up = ""; note("changed"); } return x.switched.push(state) > 0; }
    if (what && what === x.up && x.same) note("said twice"); if (what !== x.up) note(what || "end");
    x.up = what; x.same = true;
    x.said.push(what || "end"); if (what === "blind") return true;
    notOff.push(what !== ""); return (what ? stuck.push(what === "stuck") : ends.push(state === "on")) > 0;
  };
  let r = make();
  const give = async (events: DayEvent[], alerts: string | null = iso(t.now), to = "2027-02-15", tz = "America/New_York") => {
    r.take({ v: 1, made: iso(t.now + t.ahead), tz, from: "2027-01-05", to, read: { me: iso(t.now), family: null, work: null, alerts }, events, work: [] } satisfies DaysAhead);
    await r.idle(); await r.tick();
  };
  const run = async (to: string, step = TICK_MS) => { while (t.now < T(to)) { t.now = Math.min(t.now + step, T(to)); alarm(); await r.tick(); } };
  const restart = () => { x.same = false; r = make(); };
  // Each list the site took: what it said, and when.
  const lists = () => w.puts.map((p) => [p.state, p.moments] as const);
  return { x, dir, told, turned, on: () => r.on, notOff, stuck, ends, t, w, missed, logs, health, give, run, restart, lists, take, tick: () => r.tick() };
}
const word = (m: number, at: number, late = false): ShownRow => ({ m, late, at: minuteOf(at) });
const drive = (s: string, e: string, o: string, t = DRIVE_THERE) => ev(`drive-${s.replace(":", "")}`, s, e, { c: "drive", o, t, a: undefined });

test("each calendar brings its minutes: one an event, back from the drive, seven days ahead, nothing else of it", async () => {
  const s = setup("on", true);
  const far = { ...ev("far", "19:30", "20:00", { a: 2880 }), s: "2027-01-14T14:00:00Z", e: "2027-01-14T15:00:00Z" }, past = { ...far, k: "farther", s: "2027-01-14T14:01:00Z" };
  const week = minuteOf(Date.parse("2027-01-12T14:00:00Z"));                 // a start over a day after its alert is given as a day after
  await s.give([drive("19:05", "19:30", "a"), ev("a", "19:30", "20:15"), drive("20:15", "20:40", "a", DRIVE_BACK), ev("b", "21:00", "22:00", { a: null }), ev("c", "22:00", "23:00", { a: undefined }), ev("d", "23:00", "23:30", { a: 0 }), far, past]);
  expect(s.w.tries).toEqual([{ v: 1, store: "store1", n: T("14:00"), state: "on", moments: [[min("18:35"), min("19:30")], [min("23:00"), min("23:00")], [week, week + 1440]] }]);
  expect(/Zebra|Elm|drive|me|"a"/.test(JSON.stringify(s.lists()) + s.logs.join())).toBe(false);
});

test("a move, a cancellation, a drive added or taken off: the next list has it", async () => {
  const s = setup("on", true);
  const sent = async (...e: DayEvent[]) => { s.t.now += MIN; await s.give(e); return s.lists().at(-1)![1]; };
  expect(await sent(ev("a", "19:30", "20:00"))).toEqual([[min("19:00"), min("19:30")]]);
  expect(await sent(ev("a", "21:30", "22:00"))).toEqual([[min("21:00"), min("21:30")]]);
  expect(await sent(drive("21:00", "21:30", "a"), ev("a", "21:30", "22:00"))).toEqual([[min("20:30"), min("21:30")]]);
  // One that is over well before it, as for a flight: one more, of use until that drive begins.
  expect(await sent(drive("18:00", "18:30", "a"), ev("a", "21:30", "22:00"))).toEqual([[min("17:30"), min("18:00")], [min("20:30"), min("21:30")]]);
  expect(await sent(ev("a", "21:30", "22:00"))).toEqual([[min("21:00"), min("21:30")]]);
  expect(await sent()).toEqual([]);
  // Two due in one minute are two pairs, and two events that start and alert together are one.
  expect(await sent(ev("a", "19:30", "20:00"), ev("b", "19:45", "20:00", { a: 45 }), ev("c", "19:30", "20:00"))).toEqual([[min("19:00"), min("19:30")], [min("19:00"), min("19:45")]]);
});

test("over a change of clocks the minutes count real time", async () => {
  const s = setup("on", true);
  s.t.now = Date.parse("2027-02-14T05:00:00Z"); await s.give([]);
  s.t.now = Date.parse("2027-03-14T05:00:00Z");
  s.w.puts.length = 0;
  const days = { ...ev("a", "00:00", "00:00"), s: "2027-03-14T07:15:00Z", e: "2027-03-14T08:00:00Z", a: 60 };   // 3:15 AM, an hour after 1:15 AM
  await s.give([days], undefined, "2027-04-15");
  expect(s.lists()[0][1]).toEqual([[minuteOf(Date.parse("2027-03-14T06:15:00Z")), minuteOf(Date.parse("2027-03-14T07:15:00Z"))]]);
});

test("off is said at once and each hour, with no minute, whatever the calendar holds; a site that takes no list is left alone for the hour", async () => {
  for (const status of [0, 404]) {
    const s = setup("off", true); writeFileSync(s.told, "off");
    s.w.down = status;
    await s.tick(); await s.give([ev("a", "14:35", "15:00")]);
    await s.run("16:30", MIN);
    expect(s.w.tries.map((l) => [l.state, l.moments, iso(l.n).slice(11, 16)])).toEqual((status ? [] : ["14:00", "15:00", "16:00"]).map((at) => ["off", [], at]));
    expect([s.missed, s.w.asks, s.logs, s.health]).toEqual([[], 0, [], []]);
  }
  expect(["on", "dry", "off", "", undefined, true, "ON"].map(reminderState)).toEqual(["on", "dry", "off", "off", "off", "off", "off"]);
});

test("off, and a site from before reminders: asked once an hour, nobody hears of it, and it's off there once that site can say so", async () => {
  const before = [404, { error: "not found" }];                             // what its Worker says of an address it doesn't have
  for (const word of [null, "-", "dry"]) {
    const s = setup("off", true); if (word) writeFileSync(s.told, word);
    let asked = 0; const gate = () => { asked++; return before; };                   // read three times a request
    Object.defineProperty(s.w, "gate", { configurable: true, get: gate }); await s.run("16:30", MIN);
    expect([word, asked / 3, s.logs, s.health, s.notOff]).toEqual([word, 3, [], [], []]);
    Object.defineProperty(s.w, "gate", { configurable: true, value: null }); await s.run("17:05", MIN);
    expect([s.w.last.state, readFileSync(s.told, "utf8"), s.health, s.notOff]).toEqual(["off", "off", [], [false]]);
  }
  // Something says it may be on there: that answer ends nothing.
  for (const word of ["on", "?"]) {
    const s = setup("off", true); writeFileSync(s.told, word); s.w.gate = before; await s.run("14:05");
    expect([word, s.notOff, s.health]).toEqual([word, [true], [unheardLine(NOT_OFF)]]);
  }
  // Nor does a 404 that isn't that Worker's own: Cain hears.
  const s = setup("off", true); s.w.gate = [404, null]; await s.run("14:05");
  expect([s.notOff, s.health]).toEqual([[], [unheardLine(NEVER)]]);
});

test("off that isn't answered goes again at once, then each 15 seconds until it is", async () => {
  const s = setup("on", true);
  await s.give([ev("a", "15:35", "16:00")]);
  s.w.state = "off"; s.w.silent = true; s.w.tries.length = 0;
  await s.run("14:02");
  expect(s.w.tries.length).toBeGreaterThanOrEqual(8);
  expect(s.w.tries.slice(0, 2).map((l) => l.state)).toEqual(["off", "off"]);
  s.w.silent = false; await s.run("15:20");
  expect([s.w.last.state, s.w.fires, s.logs.length]).toEqual(["off", [], 2]);
});

const NEVER = "Your site hasn't said off yet", NOT_OFF = "Not off yet on your phone", CHANGED = "Not changed yet on your phone";
test("off that the site hasn't said: he is told after 2 minutes, Cain too, once; both end with the site's answer", async () => {
  for (const again of [false, true]) {                                       // the switch is an option of the App: a change of it restarts it
    const s = setup("on", true);
    await s.give([ev("a", "15:35", "16:00")]); await s.run("14:01"); expect([readFileSync(s.told, "utf8"), s.notOff]).toEqual(["on", [false]]);
    s.w.state = "off"; s.w.silent = true; if (again) s.restart(); s.notOff.length = 0;
    await s.run("14:02"); expect([s.notOff, s.health]).toEqual([[], []]);
    await s.run("15:06"); expect([s.notOff, s.health, s.w.fires]).toEqual([[true], [unheardLine(NOT_OFF)], ["15:05 at 15:05"]]);   // the site goes on by its list
    s.w.silent = false; await s.run("15:07");
    expect([s.w.last.state, s.notOff, s.health, readFileSync(s.told, "utf8")]).toEqual(["off", [true, false], [unheardLine(NOT_OFF), HEARD_LINE], "off"]);
  }
});

test("an alert of his that stood when the App stopped is ended by the next one, once the site has said it", async () => {
  const s = setup("on", true); await s.give([]); s.w.state = "off"; s.w.silent = true; await s.run("14:03"); expect(s.notOff).toEqual([true]);
  s.restart(); s.w.silent = false; await s.run("14:04"); expect(s.notOff).toEqual([true, false]);
  // What is on disk of all this is that one word, and nothing of a reminder.
  expect([readdirSync(s.dir), readFileSync(s.told, "utf8")]).toEqual([["reminders-told"], "off"]);
});

test("what answers isn't the site, or the site has no such route any more: off isn't off for it", async () => {
  for (const gate of [[404, null], [403, { error: "x" }], [200, { ok: true }]]) {
    const s = setup("on", true); await s.give([]); s.w.state = "off"; s.w.gate = gate; await s.run("14:05");
    expect([gate[0], s.notOff, s.health]).toEqual([gate[0], [true], [unheardLine(NOT_OFF)]]);
    s.w.gate = null; await s.run("14:06"); expect([gate[0], s.w.last.state, s.notOff]).toEqual([gate[0], "off", [true, false]]);
  }
});

test("on whose answer was lost, or a word that can't be read, or isn't there: he hears that off is not off yet when something says it was on there; else only Cain does", async () => {
  const s = setup("on", true); s.w.lost = true; await s.give([]); await s.give([]);
  expect(s.w.puts).toHaveLength(0); expect(existsSync(s.told)).toBe(false);   // only asked: nothing here says on
  s.w.lost = false; s.w.during = () => { s.w.during = () => { s.w.lost = true; }; }; await s.give([ev("a", "15:35", "16:00")]);
  expect([s.w.last.state, readFileSync(s.told, "utf8")]).toEqual(["on", "?"]);
  for (const [word, his, says] of [["?", 1, 1], ["on", 1, 1], ["", 0, 1], ["zebra", 0, 1], ["-", 0, 1], [null, 0, 1], ["off", 0, 0]] as const) {
    const h = setup("off", true); if (word !== null) writeFileSync(h.told, word);
    h.w.silent = true; await h.run("14:10"); expect([word, h.notOff.filter(Boolean).length, h.health.length]).toEqual([word, his, says]);
  }
});

test("never on, and the site away for a day: no message to him; a line for Cain, once a run, and its end", async () => {
  const s = setup("off", true); s.w.silent = true; await s.give([ev("a", "15:35", "16:00")]); await s.run("20:00", MIN); s.restart(); s.t.now += 18 * 60 * MIN; for (let i = 0; i < 10; i++) { s.t.now += MIN; await s.tick(); }
  expect([s.notOff, s.health, existsSync(s.told)]).toEqual([[], [unheardLine(NEVER), unheardLine(NEVER)], false]);
  s.w.silent = false; for (let i = 0; i < 6; i++) { s.t.now += MIN; await s.tick(); } expect([s.notOff, s.health.slice(2), readFileSync(s.told, "utf8")]).toEqual([[false], [HEARD_LINE], "off"]);
});

test("a real on, then this house's word is lost and the switch is off: a line for Cain and none for him while the site is away, and off as soon as it is back; the site saying on is a record again", async () => {
  const lost = async () => { const s = setup("on", true); await s.give([ev("a", "15:35", "16:00")]); rmSync(s.told); s.w.state = "off"; s.w.silent = true; s.notOff.length = 0; s.restart(); await s.run("15:06"); return s; };
  const s = await lost(); expect([s.notOff, s.health, s.w.fires]).toEqual([[], [unheardLine(NEVER)], ["15:05 at 15:05"]]);     // the site goes on by its list
  s.w.silent = false; await s.run("15:07"); expect([s.w.last.state, s.notOff, s.health.at(-1)]).toEqual(["off", [false], HEARD_LINE]);
  // The site says on to the first question, and is away again before the off: now he is told, once.
  const o = await lost(); o.w.silent = false; o.w.during = () => { o.w.during = () => { o.w.silent = true; }; }; await o.run("15:12");
  expect([o.w.last.state, readFileSync(o.told, "utf8"), o.notOff, o.health]).toEqual(["on", "?", [true], [unheardLine(NEVER)]]);
  o.w.silent = false; await o.run("15:13"); expect([o.w.last.state, o.notOff, o.health.at(-1)]).toEqual(["off", [true, false], HEARD_LINE]);
});

test("off after a dry run, and the site away: none can come, so it is a line for Cain and no alert of his", async () => {
  const s = setup("dry", true); await s.give([]); s.notOff.length = 0; s.w.state = "off"; s.w.silent = true; s.restart(); await s.run("14:10"); expect([s.notOff, s.health.length]).toEqual([[], 1]);
  // Another house's on is there after all, and the site is away again: now he is told, and Cain isn't told twice.
  s.w.last = { ...s.w.last, state: "on", n: s.w.last.n + 9 }; s.w.silent = false; s.w.during = () => { s.w.during = () => { s.w.silent = true; }; }; await s.run("14:15"); expect([s.notOff, s.health.length]).toEqual([[true], 1]);
  // Turned on in the same run, and not heard either: that is news of its own.
  s.w.state = "on"; await s.run("14:18"); expect([s.notOff, s.health.length, s.health.at(-1)]).toEqual([[true], 2, unheardLine(CHANGED)]);
});

test("a word file that can't be read may say on: he is told off isn't off yet, and what it says is still there once it can be read; a word that can't be kept is a line for Cain, once, until it can", async () => {
  const away = (s: ReturnType<typeof setup>) => { renameSync(s.told, join(s.dir, "aside")); mkdirSync(s.told); }, back = (s: ReturnType<typeof setup>) => { rmSync(s.told, { recursive: true }); renameSync(join(s.dir, "aside"), s.told); };     // a folder in its place
  const s = setup("on", true); await s.give([]); expect(readFileSync(s.told, "utf8")).toBe("on");
  away(s); s.w.state = "off"; s.w.silent = true; s.restart(); s.notOff.length = 0; await s.run("14:05"); expect([s.notOff, s.health]).toEqual([[true], [UNKEPT_LINE, unheardLine(NOT_OFF)]]);
  back(s); await s.run("14:06"); expect([readFileSync(s.told, "utf8"), s.notOff]).toEqual(["on", [true]]);
  s.w.silent = false; await s.run("14:08"); expect([s.w.last.state, readFileSync(s.told, "utf8"), s.notOff]).toEqual(["off", "off", [true, false]]);
  // Off that the site took while the file couldn't be read is written down once it can be, with no list for it.
  s.w.state = "on"; s.restart(); await s.give([]); away(s); s.w.state = "off"; s.restart(); await s.run("14:12"); const sent = s.w.tries.length;
  back(s); await s.tick(); expect([s.w.last.state, readFileSync(s.told, "utf8"), s.w.tries.length]).toEqual(["off", "off", sent]);
  // One that was read and is damaged is no record that reminders were on.
  const d = setup("off", true); writeFileSync(d.told, "\0"); d.w.silent = true; await d.run("14:05"); expect([d.notOff, d.health]).toEqual([[], [unheardLine(NEVER)]]);
  const o = setup("on", true); mkdirSync(o.told); await o.give([ev("a", "15:35", "16:00")]); await o.run("14:10"); expect([o.w.last.state, o.health.filter((l) => l === UNKEPT_LINE).length]).toEqual(["off", 1]);
  rmSync(o.told, { recursive: true }); await o.run("14:20"); expect([o.w.last.state, readFileSync(o.told, "utf8")]).toEqual(["on", "on"]);
  rmSync(o.told); mkdirSync(o.told); o.w.last = newStore("store2"); o.w.state = "dry"; await o.run("14:40"); expect(o.health.filter((l) => l === UNKEPT_LINE).length).toBe(2);
});

test("on, and a word file that can't be read: nothing goes, Cain hears at once, he in 2 minutes that they aren't working, once; its end, the first list, brings the second and last", async () => {
  for (const was of ["off", "on", "?"]) {
    const s = setup("on", true); mkdirSync(s.told); await s.give([ev("a", "15:35", "16:00")]); await s.run("14:01"); expect([was, s.notOff, s.health]).toEqual([was, [], [UNKEPT_LINE]]);
    await s.run("14:30"); expect([was, s.w.tries, s.notOff, s.stuck, s.health]).toEqual([was, [], [true], [true], [UNKEPT_LINE, unheardLine(CHANGED)]]);
    // Read again, it goes by itself: the word first, then the list.
    rmSync(s.told, { recursive: true }); writeFileSync(s.told, was); await s.run("14:36");
    expect([was, s.w.last.state, readFileSync(s.told, "utf8"), s.notOff, s.ends, s.health.at(-1)]).toEqual([was, "on", "on", [true, false], [true], HEARD_LINE]);
  }
  // It has the word, and the site is what doesn't answer: that is Cain's alone. So is a dry run that can't start.
  const o = setup("on", true); o.w.silent = true; await o.give([]); await o.run("14:10"); expect([o.notOff, o.health]).toEqual([[], [unheardLine(CHANGED)]]);
  const d = setup("dry", true); mkdirSync(d.told); await d.give([]); await d.run("14:10"); expect([d.notOff, d.health]).toEqual([[], [UNKEPT_LINE, unheardLine(CHANGED)]]);
  // That one turned off, or to a dry run: the end isn't that they work. With the site out of reach, off isn't off yet comes in its place.
  for (const [to, silent, stuck] of [["off", false, [true]], ["off", true, [true, false]]] as const) {
    const t = setup("on", true); mkdirSync(t.told); await t.give([]); await t.run("14:05"); t.w.state = to; t.w.silent = silent; t.restart(); await t.run("14:10");
    if (silent) { expect(t.ends).toEqual([]); t.w.silent = false; await t.run("14:12"); } expect([to, silent, t.stuck, t.ends]).toEqual([to, silent, [...stuck], [false]]);
  }
  const y = setup("on", true); mkdirSync(y.told); await y.give([]); await y.run("14:05"); rmSync(y.told, { recursive: true }); y.w.state = "dry"; y.restart(); await y.give([]); await y.run("14:06"); expect([y.stuck, y.ends]).toEqual([[true], [false]]);
  // Off is told in its own words, though the file can't be read.
  const f = setup("off", true); mkdirSync(f.told); f.w.silent = true; await f.run("14:10"); expect([f.notOff, f.stuck]).toEqual([[true], [false]]);
});

test("the log has how many drives don't end where their events start, once for each change; no name or time; the way home isn't one", async () => {
  const s = setup("on", true), there = drive("14:35", "15:00", "a"), home = drive("16:00", "16:25", "a", DRIVE_BACK);
  const at = (x: string, y: string) => [there, ev("a", x, y), home]; await s.give(at("15:00", "16:00")); const said = () => s.logs.filter((l) => /drives? do/.test(l)); expect(said()).toEqual([]);
  await s.give(at("19:00", "20:00")); await s.give(at("19:00", "20:00")); expect(said()).toEqual(["[cain] link: reminders: 1 drive doesn't end where its event starts: left behind by a move, or he is early"]);
  const o = setup("on", true); await o.give(at("14:00", "15:00")); expect(o.logs.filter((l) => l.includes("1 drive doesn't"))).toHaveLength(1);   // moved earlier than its drive
});

test("the word is on disk before the list leaves; the App killed there, or before the answer is written, wakes to it", async () => {
  const s = setup("off", true); await s.give([]); expect(readFileSync(s.told, "utf8")).toBe("off");
  s.w.state = "on"; s.restart(); let there = ""; s.w.during = () => { s.w.during = () => { there = readFileSync(s.told, "utf8"); }; };
  await s.give([ev("a", "15:35", "16:00")]); expect([there, readFileSync(s.told, "utf8"), s.w.last.state]).toEqual(["?", "on", "on"]);
  // Killed with the on taken and its answer not written: off, and the site out of reach.
  writeFileSync(s.told, there); s.w.state = "off"; s.w.silent = true; s.restart(); await s.run("14:03"); expect(s.notOff.at(-1)).toBe(true);
});

test("a slow on from before the restart: the answer to the first question doesn't make it off; the answer to an off does", async () => {
  const s = setup("on", true); await s.give([]); s.w.lost = true; await s.give([ev("a", "15:35", "16:00")]); const slow = s.w.tries.at(-1)!;
  s.w.last = { ...newStore("store1") }; s.w.lost = false; s.w.state = "off"; s.restart(); s.notOff.length = 0;      // as if it were still on its way
  let word = ""; s.w.during = () => { s.w.during = () => { word = readFileSync(s.told, "utf8"); s.take(slow); }; };
  s.t.now += 1000; await s.tick(); await s.run("14:01");
  expect([word, s.w.last.state, readFileSync(s.told, "utf8"), s.notOff]).toEqual(["?", "off", "off", [false]]);
});

test("the first list of a run goes well past the number it heard, an off furthest; the ones after it, one more each", async () => {
  for (const [state, past] of [["on", 1000], ["dry", 2000], ["off", 3000]] as const) {
    const s = setup(state, true), n = (s.w.last.n = T("14:00") + 24 * 60 * MIN);
    await s.give([]); await s.give([ev("a", "15:35", "16:00")]); await s.run("15:01"); s.restart(); await s.give([]);
    const ns = s.w.tries.map((l) => l.n - n), last = ns.at(-2)!;
    expect([state, ns[0], ns[1] - ns[0], ns.at(-1)]).toEqual([state, past, 1, last + past]);
  }
});

test("reminders are on when the site has said so, not when the switch is: said at each change of that, and at the start", async () => {
  const s = setup("on", true); s.w.silent = true; await s.give([ev("a", "15:35", "16:00")]); await s.run("14:05"); expect([s.on(), s.turned]).toEqual([false, [false]]);
  s.w.silent = false; await s.run("14:11"); expect([s.on(), s.turned]).toEqual([true, [false, true]]); await s.run("15:30"); expect(s.turned).toHaveLength(2);
  // The App again, the site out of reach: its word on disk is the site's. Not said in this run: not on.
  s.w.silent = true; s.turned.length = 0; s.restart(); await s.run("15:32"); expect([s.on(), s.turned]).toEqual([false, [false]]);
  s.w.state = "off"; s.restart(); await s.run("15:34"); expect(s.on()).toBe(false); s.w.silent = false; await s.run("15:35"); expect([s.on(), s.turned.at(-1), s.w.last.state]).toEqual([false, false, "off"]);
  const dry = setup("dry", true); await dry.give([]); expect([dry.w.last.state, dry.on()]).toEqual(["dry", false]);
});

test("no answer for 90 minutes: an on is no longer sent, only asked after; back, it goes at once, and what is due with it. An off goes all along", async () => {
  for (const state of ["on", "off"]) {
    const s = setup(state, true); await s.give([ev("a", "20:35", "21:00")]); s.w.silent = true; s.w.tries.length = 0; await s.run("17:01");
    const last = s.w.tries.at(-1)!; expect([state, s.w.tries.length > 3, last.n < T("16:31")]).toEqual([state, true, state === "on"]);
    s.w.silent = false; s.w.last = newStore("store2"); await s.run("20:06"); expect([s.w.last.state, s.w.fires]).toEqual([state, state === "on" ? ["20:05 at 20:05"] : []]);
  }
});

test("on and dry that the site hasn't said: a line for Cain and its end, no alert of his", async () => {
  for (const state of ["on", "dry"]) {
    const s = setup(state, true); s.w.silent = true; await s.give([]); await s.run("14:10");
    expect([s.notOff, s.health]).toEqual([[], [unheardLine(CHANGED)]]);
    s.w.silent = false; await s.run("14:16"); expect([s.notOff, s.health.slice(1)]).toEqual([[false], [HEARD_LINE]]);
  }
});

test("the word can't be kept: no list goes that could turn reminders on; off goes all the same", async () => {
  const s = setup("on", true); rmSync(s.dir, { recursive: true, force: true }); writeFileSync(s.dir, "a file in the folder's place");
  await s.give([ev("a", "14:35", "15:00")]); await s.run("14:10");
  expect([s.w.tries, s.w.last.state, s.logs.length, s.logs[0].includes("the word in the App's folder can't be read or written")]).toEqual([[], "off", 2, true]);
  const o = setup("on", true); await o.give([ev("a", "14:35", "15:00")]);
  rmSync(o.dir, { recursive: true, force: true }); writeFileSync(o.dir, "a file in the folder's place");
  o.w.state = "off"; await o.run("14:10"); expect([o.w.last.state, o.w.fires, o.notOff, o.health]).toEqual(["off", [], [false], [UNKEPT_LINE]]);     // the site has said it
});

test("the folder can't be written later on: an on it has the word for still goes; one it hasn't doesn't, at any try", async () => {
  const breaks = (s: ReturnType<typeof setup>) => { rmSync(s.dir, { recursive: true, force: true }); writeFileSync(s.dir, "a file in the folder's place"); };
  const s = setup("on", true); await s.give([]); breaks(s); await s.give([ev("a", "14:35", "15:00")]); await s.run("14:10");
  expect([s.w.fires, s.w.last.state]).toEqual([["14:05 at 14:05"], "on"]);
  const o = setup("off", true); await o.give([]); o.w.state = "on"; o.restart(); o.w.during = () => breaks(o); const sent = o.w.tries.length;
  await o.give([ev("a", "14:35", "15:00")]); await o.run("14:10"); expect([o.w.tries.length, o.w.last.state]).toEqual([sent, "off"]);
});

test("an on that got no answer, then one refused by a site that is off: the first may still land, so the word stays not known", async () => {
  const s = setup("off", true); await s.give([]); expect(readFileSync(s.told, "utf8")).toBe("off");
  s.w.state = "on"; s.restart(); s.w.during = () => { s.w.during = () => { s.w.silent = true; }; }; await s.give([ev("a", "15:35", "16:00")]);
  const { n, state } = s.w.last; s.w.silent = false; s.w.gate = [409, { store: "store1", n, state, now: s.t.now, holds: true, fired: [], error: "n: not after the last one taken" }];
  await s.run("14:01"); expect([state, readFileSync(s.told, "utf8")]).toEqual(["off", "?"]);
  s.w.state = "off"; s.w.silent = true; s.notOff.length = 0; s.restart(); await s.run("14:05"); expect(s.notOff).toEqual([true]);
});

test("a site that keeps the list is asked half a minute after each reminder, until it has said it: one its alarm missed, or an emptied store, still brings it", async () => {
  for (const how of ["fine", "empty"]) {
    const s = setup("on", true); await s.give([ev("a", "14:35", "15:00")]); await s.run("14:04");
    if (how === "empty") { s.w.last = newStore("store2"); s.w.list = []; }
    s.w.shown.push(word(min("14:05"), T("14:06"))); await s.run("14:59");
    expect([how, s.w.fires, s.w.tries.length]).toEqual(how === "fine" ? [how, ["14:05 at 14:05"], 2] : [how, ["14:05 at 14:05"], 3]);
  }
});

test("dry sends its list, at once with no days yet too; it never says a miss, and counts what would have gone", async () => {
  const s = setup("dry");
  await s.tick(); await s.give([ev("a", "14:35", "15:00")]);
  await s.run("15:30", MIN);
  s.t.now = T("23:00") + 12 * 60 * MIN; await s.tick();
  expect(s.lists().slice(0, 2)).toEqual([["dry", []], ["dry", [[min("14:05"), min("14:35")]]]]);
  expect([s.lists().every(([state]) => state === "dry"), s.w.tries.length < 6, s.missed, s.w.asks]).toEqual([true, true, [], 0]);
  expect(s.logs).toEqual(["[cain] link: reminders: Jan 5, dry run: 1 would have gone"]);
});

test("to a site that keeps no list it goes again in the reminder's own minute, once", async () => {
  const s = setup(), events = [ev("a", "14:35", "15:00"), ev("b", "14:50", "15:20", { a: 0 })];
  await s.give(events);
  await s.run("14:04"); expect(s.w.tries).toHaveLength(1);
  await s.run("14:06");
  expect(s.w.tries.slice(1).map((l) => l.n)).toEqual([T("14:05")]);
  s.w.shown.push(word(min("14:05"), s.t.now));
  await s.give(events);                                                      // the same days again
  await s.run("14:51"); s.w.shown.push(word(min("14:50"), s.t.now)); await s.run("14:58");
  expect(s.w.tries.slice(2).map((l) => l.n)).toEqual([T("14:06"), T("14:50")]);
  expect([s.w.fires, s.missed]).toEqual([["14:05 at 14:05", "14:50 at 14:50"], []]);
});

test("a site that keeps the list gets it with a new calendar and each hour; one that stops keeping it is found out half a minute after the next reminder, which still comes", async () => {
  const s = setup("on", true);
  await s.give([ev("a", "14:35", "15:00"), ev("b", "15:35", "16:00")]);
  s.w.shown.push(word(min("14:05"), T("14:05")));
  await s.run("14:59"); expect([s.w.tries.length, s.w.fires]).toEqual([2, ["14:05 at 14:05"]]);
  s.w.held = false; s.w.list = []; await s.run("15:06");
  expect(s.w.tries.slice(1).map((l) => l.n)).toEqual([T("14:05") + 30_000, T("15:05") + 30_000]);
  expect(s.w.fires).toEqual(["14:05 at 14:05", "15:05 at 15:05"]);
});

test("a list with no answer is followed by another, of what is true by then: fired once if it was taken all the same", async () => {
  const q = setup();
  await q.give([ev("a", "14:55", "15:20")]);
  await q.run("14:24"); q.w.silent = true; await q.run("14:26"); q.w.silent = false; await q.run("14:27");
  expect([q.w.fires, q.logs]).toEqual([["14:25 at 14:26"], ["[cain] link: reminders: the list didn't go (no answer); trying again", "[cain] link: reminders: it goes again"]]);
  const s = setup("on", true);
  await s.give([ev("a", "14:35", "15:00")]);
  s.w.lost = true; await s.give([ev("a", "14:35", "15:00"), ev("b", "14:36", "15:00")]);
  s.w.during = () => { s.w.state = "off"; }; await s.run("14:03"); s.w.lost = false; await s.run("14:30");
  // The site has taken each; the one sent once the switch was off says off, though the try before it said on.
  const ns = s.w.tries.map((l) => l.n);
  expect([s.w.last.state, s.w.fires, new Set(ns).size, [...ns].sort((x, y) => x - y)]).toEqual(["off", [], ns.length, ns]);
});

test("a site that kept the last list, and doesn't answer the next: each reminder's minute is tried closely all the same", async () => {
  const s = setup("on", true);
  await s.give([]); s.w.silent = true; await s.give([ev("a", "14:33", "15:00", { a: 0 })]);
  await s.run("14:32"); s.w.tries.length = 0;
  await s.run("14:34"); expect(s.w.tries.length).toBeGreaterThanOrEqual(4);
  s.w.silent = false; await s.run("14:35"); expect(s.w.fires).toEqual(["14:33 at 14:34"]);
});

test("days that come while a list is on its way go in the next one", async () => {
  const s = setup("on", true);
  await s.give([]); s.w.puts.length = 0;
  s.w.during = () => { void s.give([ev("b", "15:35", "16:00")]); };
  await s.give([ev("a", "14:35", "15:00")]); await s.run("14:01");
  expect(s.lists().map(([, m]) => m)).toEqual([[[min("14:05"), min("14:35")]], [[min("15:05"), min("15:35")]]]);
});

test("an event moved close, learned late: still said, while it hasn't started", async () => {
  const s = setup("on", true); await s.tick();
  s.t.now = T("14:30");
  await s.give([ev("late", "14:45", "15:00"), ev("begun", "14:29", "15:00", { a: 15 }), ev("long", "15:00", "16:00", { a: 55 })]);
  await s.run("14:31");
  expect([s.w.tries.length, s.w.fires]).toEqual([1, ["14:05 at 14:30", "14:15 at 14:30"]]);     // not the one begun
});

test("home's clock 25 minutes or an hour off, either way, or 90 seconds: each in its minute, and Cain hears once past 2 minutes", async () => {
  for (const held of [true, false]) for (const ahead of [-60, -25, -1.5, 1.5, 25, 60]) {
    const s = setup("on", held); s.t.ahead = ahead * MIN;
    await s.give([ev("a", "14:25", "15:00", { a: 0 }), ev("b", "14:55", "15:20")]);
    s.w.shown.push(word(min("14:25"), T("14:26"))); await s.run("14:45"); s.t.ahead = 0; await s.run("15:30");
    const off = Math.abs(ahead) > 2;
    expect([ahead, held, s.w.fires, s.missed]).toEqual([ahead, held, ["14:25 at 14:25", "14:25 at 14:25"], []]);
    expect(s.health).toEqual(off ? [CLOCK_LINE] : []);
    s.t.ahead = 5 * MIN; await s.run("16:31"); expect(s.health.length).toBe(off ? 2 : 1);      // off again: said again
  }
}, 60_000);

test("home's clock a day off from one moment to the next changes nothing", async () => {
  for (const held of [true, false]) for (const day of [-1440, 1440]) {
    const s = setup("on", held); await s.give([ev("a", "14:35", "15:00")]);
    await s.run("14:03"); s.t.ahead = day * MIN; s.w.shown.push(word(min("14:05"), T("14:06"))); await s.run("14:30");
    expect([held, day, s.w.fires, s.missed]).toEqual([held, day, ["14:05 at 14:05"], []]);
  }
});

test("no device showed it in 3 minutes: one alert at home, with when to leave and no name; shown, none", async () => {
  const s = setup("on", true);
  await s.give([drive("14:35", "15:00", "a"), ev("a", "15:00", "15:30"), ev("b", "15:40", "16:00"), ev("c", "16:00", "16:30", { a: 0 }), ev("d", "17:00", "17:30", { a: 10 })]);
  await s.run("14:08", MISS_MS / 4); expect(s.missed).toEqual([]);
  await s.run("14:09", MISS_MS / 4);
  expect(s.missed).toEqual(["Leave at 9:35 AM for your 10:00 AM."]);
  await s.run("15:00", MIN); expect(s.missed).toHaveLength(1);
  s.w.shown.push(word(min("15:10"), T("15:12"), true)); await s.run("15:20", MIN); expect(s.missed).toHaveLength(1);
  await s.run("16:04", MIN); expect(s.missed.slice(1)).toEqual(["Your 11:00 AM has started."]);
  await s.run("16:55", MIN); expect(s.missed.slice(2)).toEqual(["Your 12:00 PM is coming up."]);
  s.t.now = T("23:00") + 12 * 60 * MIN; await s.tick();
  expect(s.logs).toContain("[cain] link: reminders: Jan 5: 4 due, 1 shown (1 after its start), 3 missed");
  expect(/Zebra|Elm/.test(s.missed.join() + s.logs.join())).toBe(false);
});

test("no miss is said for one moved or cancelled since, after the switch goes off, or twice over a clock set back", async () => {
  const s = setup("on", true);
  await s.give([ev("a", "14:35", "15:00")]);
  await s.run("14:06"); await s.give([]); await s.run("14:20", MIN);
  expect(s.missed).toEqual([]);
  const off = setup("on", true);
  await off.give([ev("a", "14:35", "15:00")]);
  await off.run("14:06"); off.w.state = "off"; await off.run("14:20", MIN);
  expect([off.missed, off.lists().at(-1)![0]]).toEqual([[], "off"]);
  // Home's clock set back after it, and between the reminder and its three minutes.
  for (const at of ["14:09", "14:07"]) {
    const back = setup("on", true);
    await back.give([ev("a", "14:35", "15:00")]);
    await back.run(at, MIN); back.t.ahead = -9 * MIN; await back.run("14:30", MIN);
    expect(back.missed).toHaveLength(1);
  }
});

test("a restart asks nothing again of a reminder whose minute came before it, however long it is still of use; one that came since, or moved since, it does", async () => {
  const s = setup("on", true), long = ev("long", "20:00", "21:00", { a: 350 });                                             // due at 14:10
  await s.give([long]); await s.run("14:20", MIN); expect(s.missed).toHaveLength(1);
  s.restart(); await s.give([long]); await s.run("15:00", MIN); expect(s.missed).toHaveLength(1); const asks = s.w.asks;
  await s.give([{ ...long, s: "2027-01-05T19:30:00Z" }]); await s.run("15:10", MIN); expect([s.missed.length, s.w.asks]).toEqual([2, asks + 1]);   // now due at 13:40
  s.restart(); await s.run("15:14", MIN); await s.give([ev("next", "15:42", "16:00")]); await s.run("15:20", MIN); expect(s.missed).toHaveLength(3);   // its days came late
});

const night = async (s: ReturnType<typeof setup>) => { s.t.now = T("23:00") + 12 * 60 * MIN; await s.tick(); return s.logs.filter((l) => / due/.test(l)).map((l) => l.split("5: ")[1]); };
test("one failed check of what was shown says nothing of the phone: asked again each minute, and settled by the site's answer", async () => {
  for (const how of [[503, { error: "x" }], [404, { error: "not found" }], [200, { v: 1 }], [200, null], "no answer", "no tokens"] as const) for (const shown of [true, false]) {
    const s = setup("on", true); await s.give([ev("a", "14:35", "15:00")]); await s.run("14:07");
    if (how === "no answer") s.w.silent = true; else if (how === "no tokens") s.w.tokens = false; else s.x.check = [how[0], how[1]];
    await s.run("14:08"); expect([how, s.missed, s.x.said]).toEqual([how, [], ["end"]]); const asks = s.w.asks; expect(asks).toBeLessThanOrEqual(3);
    Object.assign(s.w, { silent: false, tokens: true }); s.x.check = null; if (shown) s.w.shown.push(word(min("14:05"), T("14:05")));
    await s.run("14:30"); expect([how, shown, s.missed, s.x.said, s.w.asks - asks, s.health]).toEqual([how, shown, shown ? [] : ["Your 9:35 AM is coming up."], ["end"], 2, []]);
    expect(await night(s)).toEqual([shown ? "1 due, 1 shown (0 after its start), 0 missed" : "1 due, 0 shown (0 after its start), 1 missed"]);
  }
});

test("the site can't be asked for 5 minutes: one alert, not one a reminder; once it answers, its end, and a miss only while it is of use", async () => {
  const s = setup("on", true); await s.give([ev("begun", "14:20", "15:00", { a: 15 }), ev("seen", "14:36", "15:00"), ev("lost", "15:30", "16:00", { a: 80 })]);     // 14:05, 14:06, 14:10
  await s.run("14:02"); s.x.check = [503, null]; await s.run("14:12"); expect([s.x.said, s.missed]).toEqual([["end"], []]);
  await s.run("14:13"); expect([s.x.said, s.health]).toEqual([["end", "blind"], [BLIND_LINE]]);
  const asks = s.w.asks; await s.run("14:23"); expect([s.x.said, s.missed, s.health.length, s.w.asks - asks]).toEqual([["end", "blind"], [], 1, 10]);
  s.x.check = null; s.w.shown.push(word(min("14:06"), T("14:06"))); await s.run("14:24"); expect([s.x.said, s.missed]).toEqual([["end", "blind"], []]); await s.run("14:25");
  expect([s.x.said, s.missed]).toEqual([["end", "blind", "end"], ["Your 10:30 AM is coming up."]]);
  await s.run("15:20"); expect(s.missed).toHaveLength(1); expect(await night(s)).toEqual(["3 due, 1 shown (0 after its start), 1 missed, 1 not known"]);
  // One with nothing to check isn't told; nor one whose event is cancelled in it.
  const o = setup("on", true); await o.give([ev("a", "14:35", "15:00")]); o.w.shown.push(word(min("14:05"), T("14:05"))); await o.run("14:10"); o.w.silent = true; await o.run("14:40"); expect([o.x.said, o.health]).toEqual([["end"], []]);
  const c = setup("on", true); await c.give([ev("a", "14:35", "15:00")]); await c.run("14:06"); c.x.check = [503, null]; await c.run("14:10"); await c.give([]); await c.run("14:40"); expect([c.x.said, c.missed]).toEqual([["end"], []]);
  const e = setup("on", true); await e.give([ev("a", "14:35", "15:00")]); await e.run("14:02"); e.x.check = [503, null]; await e.run("14:14"); await e.give([]); await e.run("14:40"); expect(e.x.said).toEqual(["end", "blind"]);     // no end while it is away
});

test("the App restarted in the outage: one due since is watched, and the alert ends once the site answers; with on never confirmed, none is", async () => {
  const s = setup("on", true); await s.give([ev("a", "14:35", "15:00")]); await s.run("14:02"); s.w.silent = true; await s.run("14:14"); expect(s.x.said).toEqual(["end", "blind"]);
  s.restart(); await s.give([ev("a", "14:35", "15:00"), ev("b", "15:00", "15:30")]); await s.run("14:32"); expect([s.x.said, s.missed]).toEqual([["end", "blind"], []]);     // no end while the site is away
  await s.run("14:39"); expect(s.x.said).toEqual(["end", "blind", "blind"]);     // notice.sh says the same one once
  s.w.silent = false; await s.run("14:45"); expect([s.x.said, s.missed]).toEqual([["end", "blind", "blind", "end"], ["Your 10:00 AM is coming up."]]);
  // Back before anything is due: its end comes with the site's word.
  const b = setup("on", true); await b.give([ev("a", "14:35", "15:00")]); await b.run("14:02"); b.w.silent = true; await b.run("14:14"); b.restart(); await b.give([]); await b.run("14:16"); expect(b.x.said).toEqual(["end", "blind"]); b.w.silent = false; await b.run("14:22"); expect(b.x.said).toEqual(["end", "blind", "end"]);
  // Turned on, and never heard: that is the line on the switch, not a miss each. Confirmed while it is of use, it goes, and is watched from there.
  const n = setup("off", true); await n.give([]); n.w.state = "on"; n.w.silent = true; n.restart(); await n.give([ev("a", "14:35", "15:00"), ev("b", "14:32", "15:00")]); await n.run("14:33"); expect([n.x.said, n.missed, n.health]).toEqual([["end"], [], [unheardLine(CHANGED)]]);
  n.w.silent = false; await n.run("14:34"); expect(n.w.fires).toEqual(["14:05 at 14:33"]); await n.run("14:50"); expect([n.missed, await night(n)]).toEqual([["Your 9:35 AM has started."], ["1 due, 0 shown (0 after its start), 1 missed"]]);
  // With a word that can't be kept he has that alert, and none on top.
  const k = setup("on", true); mkdirSync(k.told); k.w.silent = true; await k.give([ev("a", "14:35", "15:00")]); await k.run("14:30"); expect([k.x.said, k.missed]).toEqual([["stuck"], []]);
  rmSync(k.told, { recursive: true }); await k.run("14:35"); expect(k.x.said).toEqual(["stuck"]);     // nor its end before the site has it
});

test("off pressed in the outage: that alert goes at once, off isn't off yet comes, and no miss is said", async () => {
  for (const again of [true, false]) {
    const s = setup("on", true); await s.give([ev("a", "14:35", "15:00")]); await s.run("14:02"); s.w.silent = true; await s.run("14:14"); s.w.state = "off"; if (again) s.restart();
    await s.tick(); expect([again, s.x.said, s.x.switched]).toEqual([again, ["end", "blind"], ["on", "off"]]);
    await s.run("14:17"); expect(s.x.said).toEqual(["end", "blind", "off"]); s.w.silent = false; await s.run("14:30"); expect([s.x.said, s.missed]).toEqual([["end", "blind", "off", "end"], []]);
  }
});

test("an alert that isn't handed off is tried again each minute: a miss for 10 minutes while it is of use, the others until taken", async () => {
  const s = setup("on", true); await s.give([ev("a", "14:35", "15:00")]); await s.run("14:07"); s.x.mute = true; await s.run("14:11"); expect(s.missed).toEqual([]);
  s.x.mute = false; await s.run("14:30"); expect([s.missed, s.x.told]).toEqual([["Your 9:35 AM is coming up."], [8, 9, 10, 11, 12]]);
  const g = setup("on", true); await g.give([ev("a", "15:35", "16:00", { a: 90 }), ev("b", "14:15", "15:00", { a: 10 })]); await g.run("14:07"); g.x.mute = true; await g.run("15:00");
  expect([g.missed, g.x.told.filter((m) => m > 18).length]).toEqual([[], 0]); g.x.mute = false; await g.run("15:30"); expect([g.missed, await night(g)]).toEqual([[], ["1 due, 0 shown (0 after its start), 1 missed"]]);
  // The switch's own alert and its end, and what a start takes down.
  const o = setup("on", true); await o.give([]); await o.run("14:02"); o.w.state = "off"; o.w.silent = true; o.x.mute = true; o.restart(); await o.run("14:10"); expect([o.x.said, o.x.switched, o.x.tries]).toEqual([["end"], ["on"], 12]);
  o.x.mute = false; await o.run("14:18"); expect([o.x.said, o.x.switched]).toEqual([["end", "off"], ["on"]]);     // the new one takes the old one's place
  o.x.mute = true; o.w.silent = false; await o.run("14:20"); expect(o.x.said).toEqual(["end", "off"]); o.x.mute = false; await o.run("14:24"); expect(o.x.said).toEqual(["end", "off", "end"]);
});

// One reminder due at 14:05, its event `lead` minutes on. What each check from 14:08 is answered, a letter a minute, the last
// one going on: "+" a list with it, "-" one without, "x" no answer, "?" an answer that can't say. What he hears, and when.
async function play(answers: string, lead: number, mid?: (s: ReturnType<typeof setup>, m: number) => Promise<void> | void, end = 60, step = MIN) {
  const s = setup("on", true), clock = (m: number) => iso(T("14:00") + m * MIN).slice(11, 16); await s.give([{ ...ev("a", clock(5 + lead), "16:30", { a: lead }) }]);
  for (let m = 1; m <= end; m++) {
    const c = m < 8 ? "-" : answers[Math.min(m - 8, answers.length - 1)];
    s.x.check = c === "x" ? [503, null] : c === "?" ? [200, { v: 1, shown: [{ m: 1 }] }] : null; if (c === "+" && !s.w.shown.length) s.w.shown.push(word(min("14:05"), s.t.now));
    await mid?.(s, m); await s.run(clock(m), step);
  }
  return s;
}
test("the check of what was shown, by its table: each state against each answer", async () => {
  for (const [state, answers, lead, heard, count] of [
    ["good", "+", 30, [], "1 shown"], ["good", "-", 30, ["8 miss"], "1 missed"],
    ["failed", "x+", 30, [], "1 shown"], ["failed: one minute more", "x-", 30, ["10 miss"], "1 missed"], ["failed: shown in that minute", "x-+", 30, [], "1 shown"],
    ["failed: the minute is given once", "x-x-", 30, ["11 miss"], "1 missed"], ["failed: and ends though the next fails", "x-xx-", 30, ["12 miss"], "1 missed"],
    ["fails and answers by turns", "x-x-x-x-x-x-x-", 30, ["11 miss"], "1 missed"],
    ["can't say", "?+", 30, [], "1 shown"], ["can't say", "?-", 30, ["10 miss"], "1 missed"], ["can't say, on and on", "?", 30, ["13 blind"], "1 not known"],
    ["told", "x", 30, ["13 blind"], "1 not known"], ["told, then with it", "xxxxxx+", 30, ["13 blind", "15 end"], "1 shown"], ["told, then without", "xxxxxx-", 30, ["13 blind", "15 miss", "15 end"], "1 missed"],
    ["recovering, fails again: no end", "xxxxxx-xxx-", 30, ["13 blind", "18 miss", "19 end"], "1 missed"], ["recovering, before he was told: the clock goes on", "xx+x", 30, [], "1 shown"],
    ["last check: fails", "x", 6, ["10 blind"], "1 not known"], ["last check: without it, no minute more", "xx-", 6, ["10 miss"], "1 missed"], ["last check: in its minute", "x-x", 6, ["10 blind"], "1 not known"],
    ["last check: told before", "x", 10, ["13 blind"], "1 not known"], ["past the start: told, then without", "xxxxxx-", 9, ["13 blind", "15 end"], "1 missed"],
    ["the first check comes after the start", "-", 2, ["8 miss"], "1 missed"], ["the same, failed once", "x-", 2, ["10 miss"], "1 missed"], ["the same, on and on", "x", 0, ["12 blind"], "1 not known"],
  ] as const) {
    const s = await play(answers, lead), day = (await night(s))[0]; expect([state, answers, s.x.log, day.includes(count)]).toEqual([state, answers, [...heard], true]);
    expect(s.health).toEqual(s.x.heard.includes("blind") ? [BLIND_LINE] : []);
  }
});

test("the table's other events: the switch changed, the App restarted, the event cancelled, no tokens, nothing to check", async () => {
  const at = (n: number, f: (s: ReturnType<typeof setup>) => unknown) => async (s: ReturnType<typeof setup>, m: number) => { if (m === n) await f(s); };
  const heard = async (answers: string, n: number, f: (s: ReturnType<typeof setup>) => unknown, lead = 30, end = 40) => (await play(answers, lead, at(n, f), end)).x.log;
  // Off, or a dry run: nothing is watched any more, and an outage alert is ended as changed at once. The site takes it at the same turn.
  for (const to of ["off", "dry"]) for (const again of [true, false]) {
    const f = (s: ReturnType<typeof setup>) => { s.w.state = to; if (again) s.restart(); };
    expect([await heard("x", 9, f), await heard("x", 15, f), await heard("x-", 9, f)]).toEqual([[], ["13 blind", "15 changed"], []]);
  }
  // A restart: what came due before it isn't watched. A standing alert is ended once two checks in a row went well, and said again to nobody.
  const back = async (s: ReturnType<typeof setup>) => { s.restart(); await s.give([ev("b", "14:55", "15:30")]); };                              // due at 14:25
  expect([await heard("x", 9, back), await heard("xxxxxx-", 9, back), await heard("xxxxxxxxxxxx-", 15, back), await heard("x-", 9, back)]).toEqual([["28 blind"], ["28 miss"], ["13 blind", "21 end", "28 miss"], ["28 miss"]]);
  expect(await heard("x", 15, back)).toEqual(["13 blind"]);
  // Cancelled: nothing is said of it; an outage he was told of ends only when the site answers.
  const none = (s: ReturnType<typeof setup>) => s.give([]);
  expect([await heard("x", 10, none), await heard("x-", 9, none), await heard("x", 15, none), await heard("xxxxxxxxxxxx-", 15, none)]).toEqual([[], [], ["13 blind"], ["13 blind", "21 end"]]);
  expect(await heard("x", 8, (s) => { s.w.tokens = false; })).toEqual(["13 blind"]);
  expect(await heard("+xxx", 9, (s) => { s.w.silent = true; })).toEqual([]);                                                                      // settled: the site isn't asked
  // Not off yet, then a dry run the site hasn't taken: some can still come, so it stands until the site has.
  const d = setup("on", true); await d.give([]); d.w.state = "off"; d.w.silent = true; await d.run("14:05"); d.w.state = "dry"; d.restart(); await d.run("14:15"); expect(d.x.heard).toEqual(["off"]); d.w.silent = false; await d.run("14:22"); expect(d.x.heard).toEqual(["off", "end"]);
});

test("thousands of made-up runs of answers: none missed in silence, none said that was shown, no alert twice, and each has its end", async () => {
  let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % (2 ** 31 - 1)) % n;
  for (let link = 0; link < 3; link++) {
    const s = setup("on", true);
    for (let hour = 0; hour < 700; hour++) {
      // Two reminders an hour, `lead` minutes before their events; what the checks are answered, by the minute; well from minute 60 on.
      const from = s.t.now, first = s.x.log.length, texts = s.x.texts.length, bad = rnd(10), stop = rnd(4) ? 99 : 1 + rnd(40), step = MIN / (1 + rnd(3)), answers: string[] = [];
      const two = ["a", "b"].map((k, n) => { const due = 5 + n * rnd(25), lead = rnd(30); return { k, due, lead, start: due + lead, shown: rnd(3) ? 99 : due + rnd(30), until: due + (lead > 3 ? lead : 8) }; });
      const give = () => s.give(two.map((e) => ({ ...ev(e.k, "14:00", "14:00", { a: e.lead }), s: iso(from + e.start * MIN), e: iso(from + 65 * MIN) }))); await give();
      for (let m = 1; m <= 75; m++) {
        const c = m < 60 && rnd(10) < bad ? "x?"[rnd(2)] : "-"; answers.push(c); s.x.check = c === "x" ? [503, null] : c === "?" ? [200, { v: 1, shown: [{ m: 1 }] }] : null;
        for (const e of two) if (m === e.shown) s.w.shown.push(word(minuteOf(from) + e.due, s.t.now)); if (m === stop) { s.restart(); await give(); }
        while (s.t.now < from + m * MIN) { s.t.now += step; await s.tick(); }
      }
      const past = (from - T("14:00")) / MIN, log = s.x.log.slice(first).map((l) => l.split(" ")).map(([m, w]) => [Number(m) - past, w] as const);
      for (const e of two) {
        const name = new Date(from + e.start * MIN).toISOString().slice(13, 16), said = s.x.texts.slice(texts).filter(([, x]) => x.includes(name)).map(([m]) => m - past), same = two.some((o) => o !== e && (o.start === e.start || o.due === e.due));
        const covered = log.some(([m, w], n) => w === "blind" && m <= e.until && (log.slice(n).find(([, x]) => x === "end")?.[0] ?? 99) >= e.due + 3);
        const wrong = e.shown === 99 && (stop === 99 || stop < e.due) && !(said[0]! <= e.until) && !covered && !same ? "in silence" : !same && answers.some((c, n) => c === "-" && n + 1 >= Math.max(e.shown, e.due + 3) && n + 1 < said[0]!) ? "shown, and said"
          : s.x.heard.includes("said twice") || (said.length > 1 && !same) ? "twice" : s.x.up ? "no end" : "";
        if (wrong) throw new Error(`${wrong}: ${JSON.stringify({ link, hour, e, stop, step, answers: answers.join(""), log, said })}`);
      }
    }
  }
}, 300_000);

test("an old alert that can't be ended is tried after longer each time, and holds back no other", async () => {
  const mute = (from: number, to: number) => (s: ReturnType<typeof setup>, m: number) => { s.x.mute = m >= from && m < to; };
  expect((await play("-x", 30, mute(8, 12))).x.log).toEqual(["12 miss"]);     // tried whatever the check says meanwhile
  expect((await play("x", 30, mute(13, 16))).x.log).toEqual(["16 blind"]); expect((await play("xxxxxx-", 30, mute(15, 17))).x.log.at(-1)).toBe("18 end");
  const o = await play("x", 30, undefined, 14); o.w.silent = true; o.w.state = "off"; o.x.mute = "switch"; o.restart(); await o.run("14:20"); expect(o.x.heard).toEqual(["blind", "off"]);
  o.x.mute = "end"; o.x.asked.length = 0; o.w.silent = false; await o.run("15:00"); expect([o.x.asked, o.health.filter((l) => /old alert/.test(l)).length]).toEqual([Array(6).fill("end"), 1]);
  o.x.mute = ""; await o.run("15:30"); expect(o.x.heard).toEqual(["blind", "off", "end"]);
});

test("days with a time zone that can't be read: the list, the off, the alerts and a miss go all the same, that one with no time", async () => {
  const s = setup("on", true); await s.give([ev("a", "14:35", "15:00"), ev("b", "14:45", "15:00", { a: 40 })], iso(T("14:00")), "2027-02-15", "Not/AZone"); await s.run("14:20");
  expect([s.w.last.state, s.missed]).toEqual(["on", ["An event of yours is coming up. An event of yours is coming up."]]);
  s.w.state = "off"; s.w.silent = true; await s.run("14:25"); expect(s.x.heard).toEqual(["miss", "off"]); s.w.silent = false; await s.run("14:26"); expect([s.w.last.state, s.x.heard.at(-1)]).toEqual(["off", "end"]);
});

test("one the day before says which day", async () => {
  const s = setup("on", true);
  await s.give([{ ...ev("a", "00:00", "00:00"), s: "2027-01-06T14:05:00Z", e: "2027-01-06T15:00:00Z", a: 1440 }]);
  await s.run("14:09", MIN);
  expect(s.missed).toEqual(["Your 9:05 AM on Wednesday, Jan 6 is coming up."]);
});

test("no reminder settings: a list with none; on, with no calendar yet: nothing goes, and the site keeps its own", async () => {
  const s = setup();
  await s.tick(); expect([s.w.tries, s.w.refused]).toEqual([[], []]);
  await s.give([ev("a", "14:35", "15:00", { a: undefined })], null);
  expect(s.lists()).toEqual([["on", []]]);
});

test("a list that didn't go is tried again within minutes; after one refused as not newer, another goes at once, past the one held", async () => {
  const s = setup("on", true);
  s.w.down = 503; await s.give([ev("a", "19:30", "20:00")]);
  await s.run("14:31");
  s.w.down = 0; await s.run("14:36");
  expect(s.lists()).toHaveLength(1);
  expect(s.logs).toEqual(["[cain] link: reminders: the list didn't go (status 503); trying again", "[cain] link: reminders: the switch is on, and the site hasn't said so in 2 minutes", "[cain] link: reminders: it goes again", "[cain] link: reminders: the site has the switch as it is now"]);
  // Another list went up since (a house put back from a backup): its answer says where to go on from.
  s.w.last.n = T("14:36") + 24 * 60 * MIN; s.w.tries.length = 0;
  await s.give([]);
  expect([s.w.tries.map((l) => l.n), s.lists().at(-1)]).toEqual([[T("14:36"), T("14:36") + 24 * 60 * MIN + 1], ["on", []]]);
  expect(s.logs).toHaveLength(4);
});

test("how often: at once after one that wasn't answered, then slower, to each 5 minutes", async () => {
  const s = setup("on", true); await s.give([]); s.w.silent = true; s.w.tries.length = 0;
  const at: number[] = []; await s.give([ev("a", "19:30", "20:00")]);
  for (let n = s.w.tries.length; s.t.now < T("14:40"); ) { s.t.now += 5000; await s.tick(); if (s.w.tries.length > n) { n = s.w.tries.length; at.push((s.t.now - T("14:00")) / 1000); } }
  expect([s.w.tries.length - at.length, at]).toEqual([2, [15, 45, 105, 225, 465, 765, 1065, 1365, 1665, 1965, 2265]]);
});

test("a list refused for what it is: a line for Cain, once, and no other until the hour, or until something changes", async () => {
  const s = setup("on"); await s.give([]); const a = { store: "store1", n: 5, state: "on", now: T("14:00"), holds: false, fired: [] }; s.w.tries.length = 0;
  s.w.gate = [400, { ...a, error: "moments: not at most 400" }];
  await s.give([ev("a", "14:35", "15:00")]); await s.run("14:59");
  expect([s.w.tries.length, s.health]).toEqual([1, [refusedLine("status 400")]]);
  s.w.gate[1].now = T("15:00"); await s.run("15:01"); expect([s.w.tries.length, s.health.length]).toEqual([2, 1]);
  s.w.state = "off"; s.w.gate = null; await s.run("15:02");
  expect([s.w.last.state, s.logs]).toEqual(["off", ["[cain] link: reminders: the site refused the list (status 400); the next goes in an hour", "[cain] link: reminders: it goes again"]]);
  // An answer that isn't the list's own (a token, a gate in front of the site) is tried again like any other.
  for (const gate of [[403, { error: "only the exporter's service token may upload" }], [400, { error: "not JSON" }], [200, { ok: true }], [409, null]]) {
    const g = setup("on"); g.w.gate = gate; await g.give([]); await g.run("14:10");
    expect([g.logs.length, g.health]).toEqual([2, [unheardLine(CHANGED)]]);
    g.w.gate = null; await g.run("14:16"); expect(g.lists()).toHaveLength(1);
  }
}, 60_000);

test("at the highest number there is: on waits for the hour and Cain hears it once, off still goes", async () => {
  const s = setup("on", true); await s.give([]); s.w.last.n = Number.MAX_SAFE_INTEGER; s.w.tries.length = 0;
  await s.give([ev("a", "14:35", "15:00")]); await s.run("14:30");
  expect([s.w.tries.length, s.health]).toEqual([1, [refusedLine(STUCK)]]);
  s.w.state = "off"; await s.run("14:31"); expect(s.w.last.state).toBe("off");
  s.w.state = "on"; s.w.last = newStore("store2"); await s.run("14:32"); expect([s.w.last.state, s.health.length]).toEqual(["on", 1]);
});

test("a restart at a reminder's minute: the next days, within 15 minutes, still bring it", async () => {
  const s = setup();
  await s.give([ev("a", "14:35", "15:00")]);
  await s.run("14:03"); s.restart(); s.t.now = T("14:19");
  await s.tick(); expect(s.w.tries).toHaveLength(1);
  await s.give([ev("a", "14:35", "15:00")]);
  expect(s.w.fires).toEqual(["14:05 at 14:19"]);
});

test("alerts turned off stay off: a list from before, replayed, brings nothing back", async () => {
  for (const held of [true, false]) {
    const s = setup("on", held);
    await s.give([ev("a", "14:35", "15:00"), ev("b", "14:36", "15:00")]);
    await s.run("14:05");
    const before = structuredClone(s.w.puts), fired = [...s.w.fires];
    s.w.state = "off"; await s.run("14:06", 1000);
    expect(s.lists().at(-1)).toEqual(["off", []]);
    for (const list of before) s.take(list);
    await s.run("14:30");
    expect([s.w.fires, s.w.last.state, s.missed]).toEqual([fired, "off", []]);
    expect(s.w.refused).toHaveLength(before.length + 1);
  }
});

test("a list replaced twice in the minute one is due: it fires once; also with the switch off and on again in that minute", async () => {
  for (const held of [true, false]) {
    const s = setup("on", held), a = ev("a", "14:35", "15:00");
    await s.give([a]); await s.run("14:05");
    for (const more of [[ev("b", "16:00", "16:30")], []]) { s.t.now += 5000; await s.give([a, ...more]); }
    s.w.state = "off"; s.t.now += 5000; await s.tick(); s.w.state = "on"; s.t.now += 5000; await s.tick();
    await s.run("14:25");
    expect(s.w.fires).toEqual(["14:05 at 14:05"]);
  }
});

test("the site back after an hour away: what still has time goes once, nothing begun", async () => {
  const s = setup();
  await s.give([ev("a", "14:55", "15:20", { a: 25 }), ev("long", "16:30", "17:00", { a: 115 }), ev("near", "15:20", "16:00"), ev("next", "15:45", "16:00")]);
  s.w.down = 503; await s.run("15:01", MIN);
  const told = [...s.x.heard]; s.w.down = 0;
  await s.run("15:30");
  // No device shows any here, so each still of use is said once the site has had a minute to send it.
  expect([told, s.x.heard.filter((w) => w !== "miss"), s.missed]).toEqual([["blind"], ["blind", "end"], ["Your 11:30 AM is coming up.", "Your 10:20 AM is coming up.", "Your 10:45 AM is coming up."]]);
  expect(s.w.fires).toEqual(["14:35 at 15:01", "14:50 at 15:01", "15:15 at 15:15"]);
});

test("a site whose store was emptied gets the list again within the hour, and in a reminder's minute if it keeps none; no list from before is taken there", async () => {
  for (const held of [true, false]) {
    const s = setup("on", held);
    await s.give([ev("a", "15:35", "16:00")]); const before = s.w.tries[0];
    s.w.last = newStore("store2"); s.w.list = []; s.take({ ...before, n: Number.MAX_SAFE_INTEGER }); await s.run("15:06");
    expect([held, s.w.fires, s.w.last.store, s.w.refused.at(-1)]).toEqual([held, ["15:05 at 15:05"], "store2", "store: not this one"]);
  }
});

test("on, inside the window of one that came due in a dry run or while off: it goes, once", async () => {
  for (const state of ["dry", "off"]) for (const held of [true, false]) {
    const s = setup(state, held), events = [ev("a", "14:35", "15:00"), ev("b", "14:45", "15:00")];
    await s.give(events); await s.run("14:07"); s.w.state = "on"; s.restart(); await s.give(events); await s.run("14:30");
    expect([state, held, s.w.fires]).toEqual([state, held, ["14:05 at 14:07", "14:15 at 14:15"]]);
  }
});

test("with no tokens nothing is tried", async () => {
  const s = setup(); s.w.tokens = false;
  await s.give([ev("a", "14:35", "15:00")]);
  expect([s.w.tries, s.logs]).toEqual([[], ["[cain] link: reminders: the list didn't go (the site's tokens aren't set up); trying again"]]);
});

test("the App hands it the days as they are taken, ticks it, and says a miss through its own alert", () => {
  const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
  for (const x of ['alert: (what, state) => (what === "switch" ? clearAlarm(capLog, `remindersset${state}`) : what ? raiseAlarm("", capLog, `reminders-${what}`) : clearAlarm(capLog, "remindersoff"))', "dir: DIR, now: Date.now, steady", "took: (days) => reminders.take(days)", 'raiseAlarm(text, capLog, "site-reminder"), health: (line) => link.relayLine(line)', "steady: () => performance.now()", "setInterval(() => { void reminders.tick(); }, TICK_MS)"]) expect(main.split(x)).toHaveLength(2);
  expect([raiseAlarm("", () => {}, "reminders-off"), clearAlarm(() => {}, "remindersoff")]).toEqual([false, false]);     // no notice.sh here: not taken
  expect(raiseAlarm("", () => {}, "site-reminder")).toBe(true);     // only its 5 says nobody took a miss
});

test("where he presses it, the option says when off is off; the rule and its word are in the App's documentation too", () => {
  const cain = join(import.meta.dir, ".."), flat = (f: string) => readFileSync(join(cain, f), "utf8").replace(/\s+/g, " ");
  expect(flat("translations/en.yaml")).toMatch(/^configuration: site_reminders: name: .* description: .*Off counts once your site has said so.*"Not off yet on your phone"/);
  expect(flat("DOCS.md")).toContain('"Not off yet on your phone"');
});

// The note is on his Gmail calendar, where a search of Cain's can find it. The calendar App leaves it out by its id.
test("Cain's rules say the reminder script's own entry is no event of his", () => {
  for (const f of ["CLAUDE.md", "legacy/CLAUDE.md"]) {
    const rules = readFileSync(join(import.meta.dir, "../rootfs/opt/cain", f), "utf8").replace(/\s+/g, " ");
    const at = rules.indexOf(`"Cain's note of your reminder times"`);
    expect(at).toBeGreaterThan(rules.indexOf("## Calendars"));
    expect(rules.slice(at - 200, at + 300)).toMatch(/January 1, 2001.*never list, count, change or mention it/);
  }
});

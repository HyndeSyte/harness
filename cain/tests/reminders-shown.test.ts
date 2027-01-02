// Did his phone show each reminder (link/shown.ts), with both real halves: the link's Reminders, and the Worker's own list,
// alarm and count (remind.ts), from an empty store. The network, the store under the Worker, his phone and notice.sh are
// stand-ins. Made-up values only.
import { afterAll, expect, test } from "bun:test";
import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWN_LINE, Reminders, TICK_MS, reminderState } from "../rootfs/opt/cain/link/reminders";
import { ANEW_LINE, HUSH, lostLine } from "../rootfs/opt/cain/link/shown";
import type { DayEvent } from "../rootfs/opt/cain/surface/shared/calendar";
import type { State } from "../rootfs/opt/cain/surface/shared/moments";
import { setDevice } from "../../surface/worker/src/alerts";
import { noteShown, readMoments, remindAt, sendReminders, takeList, unconfirmed } from "../../surface/worker/src/remind";

const MIN = 60_000, PUB = "made-up-key", PHONE = "https://push.example.com/phone";
// Afternoon in New York, 5 hours behind: T("15:50") is 3:50 PM there.
const T = (s: string) => Date.parse(`2027-01-05T${s.length > 5 ? s : `${s}:00`}-05:00`), min = (s: string) => T(s) / MIN;
const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
const ev = (k: string, start: string, a: number, days = 0): DayEvent => ({ k, t: "Zebra haircut", s: iso(T(start) + days * 24 * 60 * MIN), e: iso(T(start) + days * 24 * 60 * MIN + 30 * MIN), c: "me", a, p: null });
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

async function setup(state: State | null = "on", at = "15:30") {
  const dir = mkdtempSync(join(tmpdir(), "shown-")), pair = generateKeyPairSync("ed25519"); dirs.push(dir);
  const raw = new Uint8Array(createPublicKey(pair.privateKey).export({ format: "der", type: "spki" }).subarray(-32));
  const t = { now: T(at) }, now = () => t.now, w = { state, asked: [] as string[], mute: false, hang: false, waits: false, asleep: false, lost: false, free: () => {}, broken: null as null | ((b: any) => Response), events: [] as DayEvent[] };
  let kept = new Map<string, unknown>();
  const store = { storage: { get: async (k: string) => structuredClone(kept.get(k)), put: async (k: string, v: unknown) => void kept.set(k, structuredClone(v)), delete: async (k: string) => kept.delete(k) }, blockConcurrencyWhile: <R>(f: () => Promise<R>) => f() };
  const add = (name = "Safari on iPhone") => setDevice(store, PUB, PHONE, true, name as any);
  await add();
  // What reached him: his one alert, and each reminder told by itself. took: whether anything took that.
  const x = { him: [] as string[], up: "", told: [] as string[], lose: false, took: true as boolean | "throws" | "waits", go: () => {} };
  const health: string[] = [], logs: string[] = [];
  const fetch = async (url: string, init: { method: string; redirect: string; headers: Record<string, string>; body?: string }) => {
    const h = init.headers; expect([init.redirect, h["x-surface-publisher"], h["CF-Access-Client-Id"], h["CF-Access-Client-Secret"]]).toEqual(["manual", "fake-publisher", "fake-id", "fake-secret"]);
    if (init.method === "GET") {
      expect(url).toBe("https://ingest.example.com/alerts/shown"); w.asked.push(iso(t.now)); if (w.mute) throw new Error("no answer");       const body = { v: 1, now: t.now, ...(await unconfirmed(store.storage, t.now)) }; if (w.hang) return new Promise<Response>((ok) => { w.free = () => ok(Response.json(body)); }); return w.broken ? w.broken(body) : Response.json(body);
    }
    if (w.asleep) throw new Error("no answer"); expect([init.method, url]).toEqual(["PUT", "https://ingest.example.com/calendar/moments"]);
    const read = await readMoments(JSON.parse(init.body!), [{ id: "k1", raw, retired: false } as any], "refused"); if (!("list" in read)) throw new Error(read.error);
    const a = await takeList(store, read.list, true, now); if (w.lost) throw new Error("no answer"); return Response.json({ v: 1, ...a.answer }, { status: a.status });
  };
  const make = () => new Reminders({ host: "ingest.example.com", dir, old: false, now, steady: () => t.now - T("00:00"), fetch: fetch as unknown as typeof globalThis.fetch, state: () => reminderState({ site_reminders: w.state }), log: (l) => void logs.push(l), health: (l) => void health.push(l.replace(` ${HUSH}`, "")),
    up: async () => "up", alert: async (what) => { if (x.lose) return false; if (what !== null && what !== x.up) { x.up = what; x.him.push(`${what || "end"} ${clock()}`); } return true; },
    missed: async (words) => { x.told.push(`${clock()} ${words}`); if (x.took === "throws") throw new Error("x"); if (x.took === "waits") await new Promise<void>((ok) => { x.go = ok; }); return !!x.took; },
    tokens: () => ({ id: "fake-id", secret: "fake-secret", token: "fake-publisher" }), signer: () => ({ key_id: "k1", sign: (b) => sign(null, b, pair.privateKey).toString("base64") }) });
  const clock = () => new Date(t.now - 5 * 60 * MIN).toISOString().slice(11, 16);
  let r = make(), fed = 0;
  const turn = async () => { const p = r.tick(); if (x.took === "waits" || w.waits) { await p; await new Promise((ok) => setTimeout(ok, 5)); } else { await p; await r.idle(); } };
  // His days, as the calendar App sends them: at a change, and each 15 minutes.
  const give = async (events = w.events) => { w.events = events; fed = t.now; r.take({ v: 1, made: iso(t.now), tz: "America/New_York", from: "2027-01-05", to: "2027-02-15", read: { me: iso(t.now), family: iso(t.now), work: null, alerts: iso(t.now) }, events, work: [] } as any); await turn(); await turn(); };
  const run = async (to: string) => { while (t.now < T(to)) { t.now += TICK_MS; const next = await remindAt(store.storage, t.now); if (!w.asleep && next !== null && next <= t.now) await sendReminders(store, null, "https://example.com", { fetch: async () => new Response(), now, log: () => {} }); if (t.now - fed >= 15 * MIN) await give(); await turn(); } };
  const word = (at: string, start: string) => noteShown(store, PUB, { url: PHONE, pairs: [[min(at), min(start)]] }, { now });
  return { w, x, t, store: store.storage, dir, health, logs, add, give, run, word, turn, restart: () => { r = make(); }, empty: async () => { kept = new Map(); await add(); }, get r() { return r; } };
}

test("from an empty store: one his phone showed is never told; one it didn't is told once, 4 minutes after, and nothing is taken back", async () => {
  const s = await setup(); await s.give([ev("a", "16:20", 30), ev("b", "16:40", 30)]); await s.run("15:50:20");
  expect(await s.word("15:50", "16:20")).toEqual({ result: "noted" });
  await s.run("16:13:55"); expect(s.x.told).toEqual([]); await s.run("16:39"); expect(s.x.told).toEqual(["16:14 for 4:40 PM"]);
  await s.run("17:30"); expect([s.x.told.length, s.x.him, s.health]).toEqual([1, [], [lostLine(1)]]);
  expect([readFileSync(join(s.dir, "reminders-ended"), "utf8"), /Zebra/.test(s.logs.join() + s.health.join())]).toEqual(["1", false]);
  // The site's alarm was 3 minutes late, with no list taken meanwhile: his phone has its 4 minutes from then.
  const z = await setup(); await z.give([ev("b", "16:20", 30), ev("c", "16:20", 29)]); z.w.asleep = true; await z.run("15:53"); z.w.asleep = false; await z.run("15:56:50"); expect(z.x.told).toEqual([]); await z.run("15:59"); expect(z.x.told).toEqual([expect.stringMatching(/^\S+ for 4:20 PM$/)]);
  // A word that comes late, but before he was told; any device's counts, so he isn't told of one he saw on another.
  for (const name of ["Safari on iPhone", "Safari on iPad", "Edge on Windows"]) {
    const l = await setup(); await l.add(name); await l.give([ev("b", "16:40", 30)]); await l.run("16:12"); await l.word("16:10", "16:40"); await l.run("16:30"); expect([name, l.x.told]).toEqual([name, []]);
  }
});

test("where he looks is his calendar's own time: at the start itself, days ahead, two at once, a drive; and with days that lack it", async () => {
  const s = await setup(); await s.give([ev("a", "15:40", 0), ev("b", "09:00", 2 * 24 * 60 - 7 * 60, 2), ev("c", "16:05", 20), ev("d", "16:25", 40)]); await s.run("16:10");
  expect(s.x.told).toEqual(["15:44 for 3:40 PM", "15:49 for 4:05 PM and for 4:25 PM", "16:04 for 9:00 AM on Thursday, January 7"]);
  // One for a drive that was left where it is, long before: his event is what he looks for.
  const v = await setup(); await v.give([ev("w", "18:00", 30), { ...ev("x", "16:30", 0), a: null, c: "drive", o: "w" } as DayEvent]); await v.run("16:06"); expect(v.x.told).toEqual(["16:04 for 6:00 PM"]);
  // Restarted, and no days have come: no time zone, so no time. Then days without that event: from the reminder's own minute.
  const n = await setup(); await n.give([ev("a", "16:20", 30)]); await n.run("15:51"); n.restart(); expect((n.r as any).words(min("15:50"), min("16:20"))).toBe(null); n.t.now += 2 * MIN; expect((n.r as any).words(min("15:50"), min("16:20"))).toEqual([0, ""]);
  await n.give([ev("z", "18:00", 30)]);
  expect((n.r as any).words(min("15:50"), min("16:20"))).toEqual([min("15:50"), "from 3:50 PM on"]);
});

test("one called off or moved is not told; nor any with off or in a dry run, where the site isn't even asked", async () => {
  const s = await setup(); await s.give([ev("a", "16:20", 30), ev("b", "16:25", 35)]); await s.run("15:52"); await s.give([ev("b", "17:25", 35)]); await s.run("16:30"); expect([s.x.told, s.health]).toEqual([[], []]);
  for (const state of ["off", "dry"] as const) { const q = await setup(state); await q.give([ev("a", "16:20", 30)]); await q.run("16:30"); expect([state, q.w.asked, q.x.told, readdirSync(q.dir).sort()]).toEqual([state, [], [], ["reminders-ever", "reminders-told"]]); }
  // Turned off: asked until the site has said so, then no more.
  const o = await setup(); await o.give([ev("a", "16:20", 30)]); await o.run("15:51"); o.w.state = "off"; await o.run("15:52"); const n = o.w.asked.length; await o.run("16:30"); expect([o.w.asked.length - n, o.x.told]).toEqual([0, []]);
  // On again: the time it wasn't asked is no silence.
  await o.give([ev("c", "16:48", 15)]); o.w.mute = true; o.w.state = "on"; await o.run("16:34"); expect(o.x.him).toEqual([]); await o.run("16:39"); expect(o.x.him.length).toBe(1);
  // An answer that comes back once the site has said off: nothing of it is told.
  const g = await setup(); g.x.took = false; await g.give([ev("a", "16:20", 30)]); await g.run("15:56"); const { length } = g.x.told; expect(length > 0).toBe(true); g.w.hang = g.w.waits = true; await g.run("15:57:10"); g.w.state = "off"; await g.run("15:58"); g.w.free(); await g.run("15:59"); expect(g.x.told.length).toBe(length);
  // His choice can't be read: it goes on asking.
  const u = await setup(); await u.give([ev("a", "16:20", 30)]); u.w.state = null; await u.run("15:55"); expect(u.x.told).toEqual(["15:54 for 4:20 PM"]);
  // The site took his on and each answer was lost: it may be on, so it is asked.
  const q = await setup("off"); await q.give([ev("a", "16:20", 30)]); q.w.lost = true; q.w.state = "on"; await q.run("15:55"); expect([q.x.told, q.x.him.map((h) => h.slice(0, 5))]).toEqual([["15:54 for 4:20 PM"], ["stuck"]]);   // the message before its time takes nothing from the one after
  const k = await setup(); await k.give([]); await k.run("15:40"); const { asked } = k.w; expect([asked.length >= 9, asked.length <= 11]).toEqual([true, true]);
  // A question that never comes back: no second one beside it, and his list goes on.
  const h = await setup(); await h.give([]); h.w.hang = true; h.w.waits = true; await h.run("15:33"); const n2 = h.w.asked.length; await h.give([ev("a", "16:20", 30)]); await h.run("15:40"); expect([h.w.asked.length - n2, (await remindAt(h.store, h.t.now)) !== null]).toEqual([0, true]);
});

test("neither took it: tried each minute while it is open; one that throws is an error of its own; one that comes back late counts for nothing", async () => {
  const s = await setup(); s.x.took = false; await s.give([ev("a", "16:20", 30)]); await s.run("15:58"); const n = s.x.told.length; expect([n >= 3, n <= 5]).toEqual([true, true]);
  s.x.took = true; await s.run("16:30"); expect([s.x.told.length, s.health]).toEqual([n + 1, [lostLine(1)]]);
  const f = await setup(); f.x.took = false; await f.give([ev("a", "16:20", 30)]); await f.run("16:30"); expect(f.health).toEqual([lostLine(1)]);   // neither took it, so he wasn't told
  const e = await setup(); e.x.took = "throws"; await e.give([ev("a", "16:20", 30)]); await e.run("15:58"); expect(e.health).toEqual([`${OWN_LINE("telling him of one")} He hasn't been told of a reminder that may not reach him. Tell him to look at his calendar for 4:20 PM.`]);
  // While notice.sh is at work no second one starts, and the list goes on.
  const w = await setup(); w.x.took = "waits"; await w.give([ev("a", "15:58", 18), ev("b", "16:20", 30)]); await w.run("16:01"); expect(w.x.told).toEqual(["15:44 for 3:58 PM"]);   // that one is over
  w.x.took = true; w.x.go(); await w.run("16:03"); expect([w.x.told.slice(1), w.health]).toEqual([[expect.stringContaining("for 4:20 PM")], [lostLine(1)]]);
});

test("one whose time can't be said is told with no time, beside the others; just after a start it waits 2 minutes for his days; many fit in one line", async () => {
  const s = await setup(), r = s.r as any, { words } = r; r.words = (at: number, end: number) => { if (end === min("16:20")) throw new Error("x"); return words.call(r, at, end); };
  await s.give([ev("a", "16:20", 30), ev("b", "16:25", 35)]); await s.run("16:00"); expect([s.x.told, s.health]).toEqual([["15:54 for 4:25 PM, and for another whose time isn't known"], [OWN_LINE("a reminder's time")]]);
  const q = await setup(), k = q.r as any; k.words = () => { throw new Error("x"); }; await q.give([ev("a", "16:20", 30)]); await q.run("16:00"); expect(q.x.told).toEqual(["15:54 "]);
  // Restarted while one is open: with his days a minute later it has its time; with none it is told without, or at once if it closes first.
  for (const [days, told] of [[true, "15:55 for 4:20 PM"], [false, "15:55 "]] as const) {
    const p = await setup(); await p.give([ev("a", "16:20", 30)]); await p.run("15:53"); p.restart(); await p.run("15:54:30"); expect(p.x.told).toEqual([]); if (days) await p.give(); await p.run("15:58"); expect([days, p.x.told]).toEqual([days, [told]]);
  }
  const c = await setup(); await c.give([ev("a", "15:41", 10)]); await c.run("15:39:30"); c.restart(); c.x.told = []; await c.run("15:42"); expect(c.x.told).toEqual(["15:39 "]);
  const m = await setup(); await m.give(["16:20", "16:21", "16:22", "16:23", "16:24", "16:25", "16:26", "16:27", "16:28", "16:29"].map((at, i) => ev(`e${i}`, at, 30 + i))); await m.run("15:55"); expect(m.x.told).toEqual(["15:54 for 4:20 PM, and what comes after it"]);
});

test("what is told covers each one that counts as told: the first by its event's start, and those with no time are named", async () => {
  // The first to remind of begins last. Neither took it, so the next are told with it.
  const s = await setup(); s.x.took = false; await s.give([ev("long", "17:10", 80), ...["16:21", "16:22", "16:23", "16:24", "16:25", "16:26", "16:27", "16:28", "16:29"].map((at, i) => ev(at, at, 30 + i))]);
  await s.run("15:55"); expect(s.x.told).toEqual(["15:54 for 5:10 PM", "15:55 for 4:21 PM, and what comes after it"]);
  // Two of them, beside the shortened text: all of it fits in what notice.sh keeps.
  const m = await setup(), r = m.r as any, { words } = r; r.words = (at: number, end: number) => { if (end >= min("16:28")) throw new Error("x"); return words.call(r, at, end); };
  await m.give(["16:20", "16:21", "16:22", "16:23", "16:24", "16:25", "16:26", "16:27", "16:28", "16:29"].map((at, i) => ev(`e${i}`, at, 30 + i))); await m.run("15:55"); expect(m.x.told).toEqual(["15:54 for 4:20 PM, and what comes after it, and for others whose time isn't known"]);
});

test("one the site called overdue is told though it then says nothing more: held back after a restart, or taken by neither", async () => {
  const s = await setup(); await s.give([ev("a", "16:20", 30)]); await s.run("15:53"); s.restart(); await s.run("15:54:20"); expect(s.x.told).toEqual([]); s.w.mute = true; await s.run("15:59"); expect([s.x.told, s.x.him]).toEqual([["15:56 "], []]);
  const n = await setup(); n.x.took = false; await n.give([ev("a", "16:20", 30)]); await n.run("15:54:30"); expect(n.x.told).toEqual(["15:54 for 4:20 PM"]); n.w.mute = true; await n.run("15:58:30"); expect(n.x.told.length).toBe(3); n.x.took = true; await n.run("16:10"); expect([n.x.told.length, n.x.him]).toEqual([4, []]);
  // Not late yet by the last answer: that alone doesn't say it is unconfirmed. His one alert, once, though his days come just then.
  const y = await setup(); await y.give([ev("a", "16:20", 30)]); await y.run("15:53"); y.restart(); await y.run("15:53:40"); y.w.mute = true; await y.run("16:10"); expect([y.x.told, y.x.him]).toEqual([[], ["stuck 16:00"]]);
});

test("how many ended unconfirmed: each said once to Cain, over a restart, with a disk that fails, and at a store begun again", async () => {
  const s = await setup(); await s.give([ev("a", "15:45", 10), ev("b", "15:46", 10), ev("c", "16:20", 20)]); await s.run("15:50"); expect(s.health).toEqual([lostLine(1), lostLine(1)]);
  // Restarted while one is open: it can be told twice, and what was counted isn't said again.
  await s.run("16:05"); s.restart(); await s.give(); await s.run("16:21"); expect([s.x.told.slice(-2), s.health.length]).toEqual([["16:04 for 4:20 PM", "16:05 for 4:20 PM"], 3]);
  await s.empty(); s.restart(); await s.give([]); await s.run("16:30"); expect(s.health.slice(3)).toEqual([ANEW_LINE]);
  const d = await setup(); mkdirSync(join(d.dir, "reminders-ended")); await d.give([ev("a", "15:45", 10)]); await d.run("16:00"); expect(d.health).toEqual([lostLine(1), OWN_LINE("what his phone showed")]);
});

test("7 minutes with no answer that counts, and one of his came due: his one alert, over restarts too, until the site says it again", async () => {
  const bad: [string, (s: Awaited<ReturnType<typeof setup>>) => void][] = [["no answer", (s) => { s.w.mute = true; }], ["status", (s) => { s.w.broken = (b) => Response.json(b, { status: 500 }); }], ["version", (s) => { s.w.broken = (b) => Response.json({ ...b, v: 2 }); }], ["no body", (s) => { s.w.broken = () => new Response("x"); }]];
  for (const [how, breaks] of bad) {
    const s = await setup(); await s.give([ev("a", "16:20", 35)]); await s.run("15:40"); breaks(s); await s.run("15:46"); expect([how, s.x.him]).toEqual([how, []]); await s.run("15:50"); expect([how, s.x.him.length, s.x.him[0]?.slice(0, 5)]).toEqual([how, 1, "stuck"]);
    await s.give([]); await s.run("16:10"); expect([how, s.x.him.length]).toEqual([how, 1]);
    s.w.mute = false; s.w.broken = null; await s.run("16:12"); expect([how, s.x.him.length, s.x.him[1]?.slice(0, 3)]).toEqual([how, 2, "end"]);
  }
  // The event is gone before the 7 minutes are over: his phone may have shown nothing of it all the same.
  const e = await setup(); await e.give([ev("a", "16:20", 35)]); await e.run("15:44"); e.w.mute = true; await e.run("15:47"); await e.give([]); await e.run("15:50"); expect(e.x.him).toEqual([]); await e.run("15:52"); expect(e.x.him).toEqual(["stuck 15:51"]);
  // Silent for 7 minutes and more with none due, and then restarted: one that comes due waits only 2 minutes more.
  const o = await setup(); await o.give([ev("a", "16:20", 26)]); await o.run("15:40"); o.w.mute = true; await o.run("15:53"); expect(o.x.him).toEqual([]); o.restart(); await o.give(); await o.run("15:58"); expect(o.x.him).toEqual(["stuck 15:55"]);
  // It turned bad just before the App was cut off: the 7 minutes count from then, not from the start after it.
  const b = await setup(); await b.give([ev("a", "16:20", 30)]); await b.run("15:40"); b.w.mute = true; await b.run("15:49:30"); b.restart(); await b.give(); await b.run("15:55"); expect(b.x.him).toEqual(["stuck 15:53"]);
  // One came due just before the App was cut off, at a time when all was last known to be well; or while the site was silent, its event there since or not.
  const d = await setup(); await d.give([ev("a", "16:17", 30)]); await d.run("15:46"); d.w.mute = true; await d.run("15:49"); d.restart(); await d.give(); await d.run("16:15"); expect(d.x.him).toEqual([expect.stringMatching(/^stuck 15:5[1-7]$/)]);
  for (const cut of ["15:47", "15:50:30"]) for (const gone of [false, true]) { const c = await setup(); await c.give([ev("a", "16:20", 34)]); await c.run("15:44"); c.w.mute = true; await c.run(cut); c.restart(); await c.give(gone ? [] : c.w.events); await c.run("16:15"); expect([cut, gone, c.x.him]).toEqual([cut, gone, [expect.stringMatching(/^stuck 15:5\d$/)]]); }
  // Or in the two minutes that the restart took.
  const w = await setup(); await w.give([ev("a", "16:20", 33)]); await w.run("15:46"); w.w.mute = true; w.t.now += 2 * MIN; w.restart(); await w.give(); await w.run("16:15"); expect(w.x.him).toEqual([expect.stringMatching(/^stuck 15:5\d$/)]);
  // The site said once after it that his phone showed that one: it isn't counted again.
  const v = await setup(), well = join(v.dir, "reminders-well"); await v.give([ev("a", "16:20", 33)]); await v.run("15:46"); const then = readFileSync(well, "utf8"); await v.run("15:47:20"); await v.word("15:47", "16:20"); writeFileSync(well, then);
  v.restart(); await v.give(); await v.run("15:47:30"); v.w.mute = true; await v.run("16:15"); expect([v.x.told, v.x.him]).toEqual([[], []]);
  // Restarted each 4 minutes, which is less than the time between two saves.
  const f = await setup(); await f.give([ev("a", "16:20", 35)]); await f.run("15:44"); f.w.mute = true; for (const to of ["15:46", "15:50", "15:54", "15:58", "16:02"]) { f.restart(); await f.give(); await f.run(to); } expect(f.x.him.length).toBe(1);
  // It was open and not late yet when the site last spoke: nobody can say that his phone showed it. Confirmed by then, it is over.
  for (const cut of [false, true]) for (const shown of [false, true]) { const o = await setup(); await o.give([ev("a", "16:20", 35)]); await o.run("15:45:30"); if (shown) await o.word("15:45", "16:20"); await o.run("15:47"); o.w.mute = true; if (cut) { await o.run("15:51"); o.restart(); await o.give([]); } await o.run("16:15"); expect([cut, shown, o.x.him.length, o.x.told]).toEqual([cut, shown, shown ? 0 : 1, []]); }
  // Heard again, and then silent with none due: that one isn't counted a second time.
  const u = await setup(); await u.give([ev("a", "15:50", 5)]); await u.run("15:44"); u.w.mute = true; await u.run("15:47"); u.w.mute = false; await u.word("15:45", "15:50"); await u.run("15:49"); u.w.mute = true; await u.run("15:57:30"); expect(u.x.him).toEqual([]);
  // Nobody took that alert at first, and the event is gone since: it is still said.
  const l = await setup(); await l.give([ev("a", "16:20", 35)]); await l.run("15:40"); l.w.mute = l.x.lose = true; await l.run("15:48"); await l.give([]); l.x.lose = false; await l.run("15:52"); expect(l.x.him).toEqual([expect.stringContaining("stuck 15:5")]);
  // None came due: nothing to tell. It comes due later: at once.
  const n = await setup(); await n.give([ev("a", "16:20", 20)]); n.w.mute = true; await n.run("15:59:50"); expect(n.x.him).toEqual([]); await n.run("16:00:30"); expect(n.x.him).toEqual(["stuck 16:00"]);
  // A restart meanwhile isn't its end: that is the site's word alone.
  const r = await setup(); await r.give([ev("a", "16:20", 35)]); await r.run("15:40"); r.w.mute = true; await r.run("15:48"); r.restart(); await r.give(); await r.run("15:53"); expect(r.x.him.length).toBe(1); r.w.mute = false; await r.run("15:56"); expect(r.x.him.map((h) => h.slice(0, 3))).toEqual(["stu", "end"]);
  // Restarted each 5 minutes, with the list well all the while.
  const q = await setup(); await q.give([ev("a", "16:20", 35)]); await q.run("15:40"); q.w.mute = true; for (const to of ["15:45", "15:50", "15:55", "16:00"]) { q.restart(); await q.give(); await q.run(to); } expect([q.x.him.length, q.x.him[0]?.slice(0, 5)]).toEqual([1, "stuck"]);
  // Nothing came due in the silence before a restart: it was no good time either, so the one that comes due after it is told at once.
  const g = await setup(); await g.give([ev("a", "16:20", 20)]); await g.run("15:40"); g.w.mute = true; await g.run("15:57"); g.restart(); await g.give(); await g.run("16:01"); expect(g.x.him).toEqual([expect.stringContaining("stuck 16:00")]);
  const p = await setup(); await p.give([ev("a", "16:20", 35)]); for (const to of ["15:44", "15:46", "16:10"]) { p.restart(); await p.give(); await p.run(to); } expect(p.x.him).toEqual([]);
});

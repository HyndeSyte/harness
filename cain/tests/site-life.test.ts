// His open things for his site, the link's side (link/life.ts and its seams in link/site.ts, link/main.ts and notice.sh):
// read from the record's copy, sealed for the devices he has added, its private ids and proofs kept home, a file that is
// missing or broken sending nothing. How a parcel goes and is tried again is the calendar's code and its tests'
// (site-calendar.test.ts). The site's end is the Worker's own code; made-up values only.
import { expect, test } from "bun:test";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fitLife, LIFE, type LifeParcel, lifeProblem, openLife } from "../rootfs/opt/cain/surface/shared/life";
import { makeBoxPair, rawOf } from "../rootfs/opt/cain/surface/shared/talk";
import { UNREAD } from "../rootfs/opt/cain/link/calendar";
import { AGAIN_MS, asSent, keyOf, LIFE_BROKEN, LIFE_FILE_MAX, LIFE_LATE, LIFE_REMOVED, LIFE_UNSURE, type LifeDeps, listOf, NONE, readLife, SiteLife } from "../rootfs/opt/cain/link/life";
import { readMoves } from "../rootfs/opt/cain/link/moves";
import { ALARM_AFTER_MS, SiteAnswers, SiteStore } from "../rootfs/opt/cain/link/site";
import { stamped } from "../rootfs/opt/cain/record/marks";
import { keyIdOf } from "../rootfs/opt/cain/feed/side";
import { LIFE as WORKER_LIFE } from "../../surface/shared/life";
import { parcelFetch, readUpload } from "../../surface/worker/src/calendar";
import { rig } from "./link-rig";

const NOW = Date.parse("2027-01-05T14:00:00Z");
const MIN = 60_000;
const thing = (id: string | number, t = "Zebra stripes, a paint", more: object = {}) => ({ id, proof: `quagga note ${id}`, t, a: "home", who: "me", when: "week", ...more });
const file = (things: unknown[] = [thing(7), thing(8, "Zebra rope for $90")], more: object = {}) => JSON.stringify({ v: 1, tz: "America/New_York", things, duties: [{ a: "farm", t: "Feeds the zebra", how: "Daily" }], more: 0, ...more });
const PRIVATE = /zebra|stripes|quagga|rope|\$90|New_York/i;
const A = "a".repeat(16), B = "b".repeat(16);

async function setup(text: string | null = file()) {
  const r = rig(), dir = mkdtempSync(join(tmpdir(), "cain-life-")), store = new SiteStore(dir);
  const logs: string[] = [], told: string[] = [], alarms = { raised: [] as string[], cleared: 0 };
  const pair = generateKeyPairSync("ed25519"), pem = pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  const list = [{ id: keyIdOf(pem), raw: new Uint8Array(pair.publicKey.export({ type: "spki", format: "der" }).subarray(-32)), retired: false }];
  const kept = new Map<string, unknown>();
  const state = { storage: { get: async (k: string) => kept.get(k), put: async (k: string, v: unknown) => void kept.set(k, v), delete: async (k: string) => kept.delete(k) }, blockConcurrencyWhile: <T,>(f: () => Promise<T>) => f() };
  const s = { now: NOW, text, no: NONE, key: true, down: 0, hush: false, mute: false, noNote: false, noDrop: false, noMark: false, moves: undefined as string | undefined, held: null as LifeParcel | null, sizes: [] as number[], puts: 0 };
  let timers: (() => void)[] = [];
  const fetch = async (url: any, init: any) => {
    const path = new URL(String(url)).pathname;
    if (path !== "/life") return Response.json([], { headers: { "x-surface-reads": "3,4,5,6,7" } });
    s.puts++;
    if (s.down) return Response.json({ error: "x" }, { status: s.down });
    const parcel = await readUpload(WORKER_LIFE, JSON.parse(init.body), list, s.now, "signature");
    if ("error" in parcel) return Response.json(parcel, { status: parcel.status });
    const a = (await (await parcelFetch(WORKER_LIFE, state, new Request("https://store/life", { method: "POST", body: JSON.stringify(parcel) }))).json()) as { result: string; n: number; at: string };
    if (a.result !== "stored") return Response.json({ error: "not newer than the one held", n: a.n, at: a.at }, { status: 409 });
    s.held = parcel; s.sizes.push(parcel.ct.length);
    return Response.json({ stored: parcel.n });
  };
  const base = { now: () => s.now, fetch: fetch as any, tokens: () => ({ id: "fake-client-id", secret: "fake-client-secret", token: "fake-publisher" }), log: (l: string) => void logs.push(l) };
  const make = (more: Pick<LifeDeps, "acts"> = {}) => new SiteLife({ ...base, ...more, host: "ingest.example.com", key: async () => store.talk.key(store.talkLive()),
    store: { calendarFor: () => store.lifeFor(), saveCalendarFor: (k) => store.saveLifeFor(k) },
    signer: () => ({ key_id: keyIdOf(pem), sign: (b) => sign(null, b, createPrivateKey(pem)).toString("base64") }),
    read: () => (s.text === null ? s.no : Buffer.from(s.text)), keep: () => (s.key ? store.key() : null), moves: (tz, odd) => (s.moves === undefined ? null : readMoves(s.moves, tz, odd)), had: () => store.movesSent(), mark: () => { if (s.noMark) throw new Error("full"); store.markMovesSent(s.now); }, said: () => store.movesSaid(), saveSaid: (m) => { if (s.noNote) throw new Error("full"); store.saveMovesSaid(m); }, dropSaid: () => { if (s.noDrop) throw new Error("full"); store.dropMovesSaid(); }, tell: (l) => { if (s.mute) throw new Error("full"); told.push(l); }, hush: () => s.hush,
    alarm: (c) => void alarms.raised.push(c), clearAlarm: () => void alarms.cleared++, later: (run) => { timers.push(run); return () => { timers = timers.filter((x) => x !== run); }; } });
  const life = make();
  const answers = (page: SiteLife, calendar?: any, house?: any, act?: any) => new SiteAnswers({ ...base, act, link: r.link as any, load: () => r.state(), store, life: page, calendar, house });
  const site = answers(life, { devices: () => { throw new Error("the other page's own fault"); } });
  store.markLive(s.now); store.markTalkLive(s.now);
  const add = async (id: string) => {
    const box = await makeBoxPair();
    store.saveDevices([...store.devices(), { id, label: `Safari ${id[0]}`, device_key: "k", passkey: { id: "c", key: "k" }, count: 0, added: s.now, last_used: s.now, box: await rawOf(box.publicKey) }]);
    site.refresh();
    return { id, box };
  };
  const idle = async (l = life) => { for (let i = 0; i < 3; i++) await l.send(); };
  const look = async (l = life, ms = 0) => { s.now += ms; l.look(); await idle(l); };
  const fire = async (l = life) => { const due = timers; timers = []; for (const run of due) run(); await idle(l); };
  const open = async (d: { id: string; box: CryptoKeyPair }) => { const o = await openLife(d.box.privateKey, (await store.talk.key(false))!.inbox, d.id, s.held!); if (typeof o === "string") throw new Error(o); return o; };
  const files = (d = dir): string => readdirSync(d).map((n) => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : readFileSync(p, "latin1"); }).join("\n");
  return { s, r, logs, told, alarms, store, life, site, make, answers, add, idle, look, fire, open, files };
}

test("the record's list goes up sealed for each added device, without its ids and proofs, and no word of it is on disk or in the log", async () => {
  const x = await setup();
  const one = await x.add(A), two = await x.add(B);
  await x.look();
  const got = await x.open(one);
  expect(await x.open(two)).toEqual(got);
  expect(got).toEqual({ v: 1, made: "2027-01-05T14:00:00Z", tz: "America/New_York", duties: [{ a: "farm", t: "Feeds the zebra", how: "Daily" }], more: 0,
    things: [{ k: keyOf(x.store.key()!, "7"), t: "Zebra stripes, a paint", a: "home", who: "me", when: "week" }, { k: keyOf(x.store.key()!, "8"), t: "Zebra rope for $90", a: "home", who: "me", when: "week" }] } as any);
  // One size whatever it holds.
  x.s.text = file(Array.from({ length: 90 }, (_, i) => thing(`n${i}`)));
  await x.look(x.life, MIN);
  expect((await x.open(one)).things).toHaveLength(90);
  expect(new Set(x.s.sizes).size).toBe(1);
  expect([x.logs.join("\n"), x.told.join("\n"), x.files()].filter((t) => PRIVATE.test(t))).toEqual([]);
});

test("his home's readings failing on his devices leaves the calendar and the open things with the whole list", async () => {
  const x = await setup(), told: string[][] = [];
  const one = await x.add(A), two = await x.add(B);
  let threw = 0;
  x.answers(x.life, { devices: (b: Record<string, string>) => void told.push(Object.keys(b)) }, { devices: () => { threw++; throw new Error("Zebra"); } }).refresh();
  expect([threw > 0, told.at(-1)]).toEqual([true, [A, B]]);
  await x.look();
  expect(await x.open(one)).toEqual(await x.open(two));
  expect([x.logs.filter((l) => l.includes("his home's readings couldn't be told his devices")).length, x.logs.join().includes("Zebra")]).toEqual([1, false]);
  // One that fails only later does too: left alone, a rejection nobody catches would end the link.
  const lost: unknown[] = [], hear = (e: unknown) => void lost.push(e); process.on("unhandledRejection", hear);
  x.answers(x.life, undefined, { devices: async () => { throw new Error("Zebra"); } }).refresh();
  await new Promise((r) => setTimeout(r, 20)); process.off("unhandledRejection", hear);
  expect([lost, x.logs.filter((l) => l.includes("his home's readings couldn't be told his devices")).length, x.logs.join().includes("Zebra")]).toEqual([[], 2, false]);
});

test("his open things failing on his devices leaves the calendar and his home's readings with the whole list", async () => {
  const x = await setup(), told: Record<string, string[]> = {}, page = (name: string) => ({ devices: (b: Record<string, string>) => void (told[name] = Object.keys(b)) });
  await x.add(A); await x.add(B);
  for (const devices of [() => { throw new Error("Zebra"); }, async () => { throw new Error("Zebra"); }]) {
    told.calendar = told.house = [];
    x.answers({ devices } as unknown as SiteLife, page("calendar"), page("house")).refresh();
    await new Promise((r) => setTimeout(r, 5));
    expect(told).toEqual({ calendar: [A, B], house: [A, B] });
  }
  expect([x.logs.filter((l) => l.includes("his open things couldn't be told his devices")).length, x.logs.join().includes("Zebra")]).toEqual([2, false]);
});

// The log as the record keeps it, made up.
const session = (n: number, kind: string, date: string, more: object = {}) => ({ name: `${date}-00000000-0000-4000-8000-${String(n).padStart(12, "0")}.md`,
  text: `# ${date} · zebra\n\nNot deleted.\n\n## Properties\n\n\`\`\`json\n${JSON.stringify({ "Core Complete": "__YES__", Deleted: "__NO__", "Duration (min)": 41, "Session Note": "zebra stripes", "Session Type": kind, Status: "Completed", "date:Date:start": date, ...more }, null, 2)}\n\`\`\`\n\n## Body\n\nzebra rope\n` });
const logAt = (day: string, all: ReturnType<typeof session>[], dir = mkdtempSync(join(tmpdir(), "cain-moves-"))) => {
  for (const f of all) writeFileSync(join(dir, f.name), f.text);
  writeFileSync(join(dir, "log.md"), `# Training session log, copied ${day}\n\n${all.map((f) => `| x | [x](${f.name}) | zebra |`).join("\n")}\n`);
  return dir;
};
const TZ = "America/New_York";

test("the training log: what each session is, its day at home, and only what the site may know", () => {
  const dir = logAt("2027-01-05", [
    session(1, "Stripe", "2026-10-01", { "Core Complete": "__NO__", "Duration (min)": 301, Status: "Partial" }), // of no kind it names, before the round: an earlier one
    session(2, "Zebra", "2026-12-29"), session(13, "Zebra", "2026-12-31", { "Core Complete": "__NO__" }), // since the round began, its first day too: another one
    session(3, "Engine", "2026-12-02", { "Core Complete": "__NO__" }), session(12, "Engine", "2026-12-03", { "Core Complete": "__NO__", Status: "Stopped", "Duration (min)": 5 }),
    session(4, "C", "2026-12-29"),
    session(5, "A", "2027-01-03", { "date:Completed At:start": "2027-01-03T01:30:00.000Z" }), // the evening before, here
    session(6, "B", "2027-01-04", { "Core Complete": "__NO__", "Duration (min)": 9, Status: "Stopped" }),
    session(9, "B", "2027-01-03", { "Core Complete": "__NO__", Status: "Partial", "Duration (min)": 12 }),
    session(10, "C", "2026-12-30", { Status: "Partial" }), // its main part done
    session(11, "Zebra", "2026-12-28", { "Core Complete": "__NO__" }),
    session(7, "MVS", "2027-01-05", { "Duration (min)": 14 }),
    session(8, "B", "2027-01-05", { Deleted: "__YES__" }),
  ]);
  expect(readMoves(dir, TZ)).toEqual({ whole: "2027-01-05", did: [
    { d: "2027-01-05", n: "MVS", m: 14 }, { d: "2027-01-04", n: "B", m: 9, part: true }, { d: "2027-01-03", n: "B", m: 12, part: true }, { d: "2027-01-02", n: "A", m: 41 },
    { d: "2026-12-31", n: "other", m: 41 }, { d: "2026-12-30", n: "C", m: 41 }, { d: "2026-12-29", n: "other", m: 41 }, { d: "2026-12-29", n: "C", m: 41 }, { d: "2026-12-28", n: "old", m: 41 }, { d: "2026-12-03", n: "aerobic", m: 5, part: true }, { d: "2026-12-02", n: "aerobic", m: 41 }, { d: "2026-10-01", n: "old", part: true },
  ] });
  expect(readMoves(logAt("2027-01-05", [session(1, "A", "2027-01-03"), session(2, "Engine", "2027-01-05")]), TZ)).toEqual({ whole: "2027-01-05", next: "B", did: [{ d: "2027-01-05", n: "aerobic", m: 41 }, { d: "2027-01-03", n: "A", m: 41 }] });
  for (const kind of ["Zebra", "old", "aerobic", "other"]) expect(readMoves(logAt("2027-01-05", [session(1, "A", "2027-01-03"), session(2, kind, "2027-01-05")]), TZ)).toMatchObject({ next: "B", did: [{ n: "other" }, { n: "A" }] });
  expect(readMoves(logAt("2027-01-05", [session(1, "Zebra", "2027-01-03"), session(2, "MVS", "2027-01-05")]), TZ)).toMatchObject({ did: [{ n: "MVS" }, { n: "other" }] }); // no round yet
  expect(readMoves(logAt("2027-01-05", []), TZ)).toEqual({ whole: "2027-01-05", next: "A", did: [] });
  expect(readMoves(join(dir, "none"), TZ)).toBeNull();
});
test("the training log is all there or not used: a gap, a bad file, or no day", () => {
  const good = session(1, "A", "2027-01-03");
  const gone = logAt("2027-01-05", [good, session(2, "B", "2027-01-04")]);
  rmSync(join(gone, good.name));
  expect(readMoves(gone, TZ)).toBe("1 of its sessions are only in log.md or only a file");
  const extra = logAt("2027-01-05", [good]);
  writeFileSync(join(extra, session(2, "B", "2027-01-04").name), "x");
  expect(readMoves(extra, TZ)).toBe("1 of its sessions are only in log.md or only a file");
  for (const bad of [{ ...good, text: "zebra" }, session(1, "A", "2027-01-03", { Deleted: "zebra" }), session(1, "A", "2027-01-03", { Status: "zebra" }),
    // No kind, and a main part neither done nor not where that is always said: what it was can't be told.
    session(1, "", "2027-01-03"), session(1, " ", "2027-01-03"), session(1, "A", "2027-01-03", { "Session Type": undefined }), session(1, "A", "2027-01-03", { "Session Type": ["A"] }),
    session(1, "A", "2027-01-03", { "Core Complete": undefined }), session(1, "B", "2027-01-03", { "Core Complete": "zebra" }), session(1, "MVS", "2027-01-03", { "Core Complete": true })]) expect(readMoves(logAt("2027-01-05", [bad]), TZ)).toBe("1 of its session files can't be used");
  expect(readMoves(logAt("once", [good]), TZ)).toBe("log.md: its first line doesn't end in the day it was copied");
});
// What his papers tell of his money is a part of the same file, and this home's old reading is the file without it.
const MONEY = { at: "2027-01-05", in: [], bills: [{ t: "Quagga rent", amount: 90.5, per: "month", kind: "home", sure: "seen", seen: "2027-01-04", from: "zebra mail" }], owed: [], coming: [], missing: ["Zebra hay"] };
test("from empty: the list goes alone, then with his money, and a wrong one costs only itself and is told by place", async () => {
  const x = await setup(), one = await x.add(A);
  await x.look();
  expect("money" in (await x.open(one))).toBe(false);
  x.s.text = file(undefined, { money: MONEY });
  await x.look(x.life, MIN);
  const { from: _, ...bill } = MONEY.bills[0]!;
  expect((await x.open(one)).money).toEqual({ ...MONEY, bills: [bill] } as never);
  expect(x.told).toEqual([]);
  x.s.text = file(undefined, { money: { ...MONEY, bills: [{ ...bill, amount: "90 zebras" }] } });
  for (let i = 0; i < 3; i++) await x.look(x.life, MIN);
  const got = await x.open(one);
  expect([got.things.length, "money" in got, got.moneyOff]).toEqual([2, false, true]);
  expect(x.told).toHaveLength(1);
  expect(x.told[0]).toContain("money: bills[0]: amount");
  // Money that is there and nothing is wrong money, never none; only null is none.
  const before = x.told.length;
  for (const [i, money] of ["", false, 0].entries()) {
    x.s.text = file([thing(7), thing(8, `Zebra off ${i}`)], { money });
    for (let n = 0; n < 2; n++) await x.look(x.life, MIN);
    const now = await x.open(one);
    expect([now.things.length, "money" in now, now.moneyOff]).toEqual([2, false, true]);
  }
  expect(x.told).toHaveLength(before + 1);
  expect(x.told.at(-1)).toContain("money: not what his papers tell");
  // A line that is nothing, in any of its lists: his list still goes, with what changed in it.
  for (const k of ["in", "bills", "owed", "coming", "missing"]) {
    x.s.text = file([thing(7), thing(8), thing(9, `Zebra ${k}`)], { money: { ...MONEY, [k]: [null, ...(MONEY as unknown as Record<string, unknown[]>)[k]!, null] } });
    for (let i = 0; i < 2; i++) await x.look(x.life, MIN);
    expect((await x.open(one)).things.map((t) => t.t)).toContain(`Zebra ${k}`);
    expect(x.told.at(-1)).toMatch(new RegExp(`money: ${k}.*not (one|right)`));
  }
  expect([...x.told, ...x.logs, x.files()].join("\n")).not.toMatch(PRIVATE);
});
test("which is next: after the last of the round whose main part was done, and nothing where the log can't settle it", () => {
  const next = (...all: ReturnType<typeof session>[]) => (readMoves(logAt("2027-01-05", all), TZ) as any).next;
  const ended = (h: number) => ({ "date:Completed At:start": `2027-01-04T${h}:00:00Z` }), part = { "Core Complete": "__NO__", Status: "Partial" }, gone = { Deleted: "__YES__" };
  expect(["A", "B", "C"].map((k) => next(session(1, k, "2027-01-04")))).toEqual(["B", "C", "A"]);
  // One begun and left, the short one and any other leave the round where it was. One stopped after its main part turns it.
  expect(next(session(1, "A", "2027-01-01"), session(2, "B", "2027-01-04", part), session(3, "MVS", "2027-01-05"), session(4, "Engine", "2027-01-05"))).toBe("B");
  expect(next(session(1, "A", "2027-01-01"), session(2, "B", "2027-01-04", { Status: "Stopped" }))).toBe("C");
  // Two on a day: by the later, when both say when they ended.
  expect(next(session(1, "B", "2027-01-04", ended(20)), session(2, "A", "2027-01-04", ended(14)))).toBe("C");
  expect(next(session(1, "B", "2027-01-04", ended(20)), session(2, "A", "2027-01-04"))).toBeUndefined();
  expect(next(session(1, "B", "2027-01-04", ended(20)), session(2, "A", "2027-01-04", ended(14)), session(3, "C", "2027-01-04"))).toBeUndefined();
  // Deleting one doesn't turn the app's round back.
  expect(next(session(1, "A", "2027-01-01"), session(2, "B", "2027-01-04", gone))).toBeUndefined();
  expect(next(session(1, "A", "2027-01-01"), session(2, "B", "2027-01-04", { ...gone, "date:Date:start": null }))).toBeUndefined();
  expect(next(session(1, "A", "2027-01-04"), session(2, "B", "2027-01-01", gone))).toBe("B");
  expect(next(session(1, "A", "2027-01-01"), session(2, "B", "2027-01-04", { ...gone, "Core Complete": "__NO__" }), session(3, "MVS", "2027-01-04", gone))).toBe("B");
  // Two that ended at one moment, in either order of their files.
  for (const [a, b] of [["A", "B"], ["B", "A"]]) expect(next(session(1, a, "2027-01-04", ended(20)), session(2, b, "2027-01-04", ended(20)))).toBeUndefined();
  // With no moment it may have been the day before, where another is, or have run past midnight into the day after.
  for (const [i, j] of [[1, 2], [2, 1]]) expect(next(session(i, "A", "2027-01-04", ended(20)), session(j, "B", "2027-01-05"))).toBeUndefined();
  expect(next(session(1, "B", "2027-01-03"), session(2, "A", "2027-01-04", { "date:Completed At:start": "2027-01-04T05:10:00Z" }))).toBeUndefined();
  expect(next(session(1, "A", "2027-01-03"), session(2, "B", "2027-01-05"))).toBeUndefined();
  expect(next(session(1, "A", "2027-01-02"), session(2, "B", "2027-01-05"))).toBe("C");
  // A moment more than a day from its date: one of them is wrong, so it may be any day between, before or after the others.
  const at = (d: string) => ({ "date:Completed At:start": `${d}T20:00:00Z` });
  for (const [i, j] of [[1, 2], [2, 1]]) for (const [d, e] of [["2027-01-01", "2027-01-10"], ["2027-01-10", "2027-01-01"]]) {
    expect(next(session(i, "A", d, at(e)), session(j, "B", "2027-01-05", at("2027-01-05")))).toBeUndefined();
    expect(next(session(i, "A", d, { ...gone, ...at(e) }), session(j, "B", "2027-01-05", at("2027-01-05")))).toBeUndefined();
  }
  expect(next(session(1, "A", "2027-01-01", at("2027-01-03")), session(2, "B", "2027-01-05", at("2027-01-05")))).toBe("C");
  expect(next(session(1, "A", "2027-01-04", at("2027-01-05")), session(2, "B", "2027-01-04", at("2027-01-04")))).toBe("B");
  // With no date to hold it against, a moment settles nothing.
  expect(next(session(1, "A", "2027-01-04", at("2027-01-04")), session(2, "B", "2027-01-01", { ...gone, ...at("2027-01-01"), "date:Date:start": null }))).toBeUndefined();
  // A deleted one of no kind that can be read may have turned it, unless its main part wasn't done or it was surely before.
  for (const kind of ["", " ", 7, null]) for (const mark of ["__YES__", null]) expect(next(session(1, "A", "2027-01-01"), session(2, "B", "2027-01-04", { ...gone, "Session Type": kind, "Core Complete": mark }))).toBeUndefined();
  expect(next(session(1, "A", "2027-01-01"), session(2, "", "2027-01-04", { ...gone, "Core Complete": "__NO__" }))).toBe("B");
  expect(next(session(1, "A", "2027-01-04"), session(2, "", "2027-01-01", gone))).toBe("B");
  // None of the round yet: its first, as the app does. One deleted may have turned it.
  expect([next(), next(session(1, "MVS", "2027-01-04")), next(session(1, "A", "2027-01-04", part))]).toEqual(["A", "A", "A"]);
  expect(next(session(1, "A", "2027-01-04", gone))).toBeUndefined();
});
test("workouts that tie are in the order of their files, whatever order the disk lists them in", () => {
  const kinds = ["C", "A", "MVS", "B", "C", "MVS", "A"], all = kinds.map((k, i) => session(i + 1, k, "2027-01-04"));
  expect((readMoves(logAt("2027-01-05", [...all].reverse()), TZ) as any).did.map((x: any) => x.n)).toEqual(kinds);
});
test("the day moves only on a moment with its own offset, and minutes are rounded, or left out and counted", () => {
  const day = (end: unknown) => (readMoves(logAt("2027-01-05", [session(1, "A", "2027-01-04", { "date:Completed At:start": end })]), TZ) as any).did[0].d;
  expect(["2027-01-04T01:30:00Z", "2027-01-04T03:30:00.000+02:00", "2027-01-04", "2027-01-03T20:30", "2027-01-03", "zebra", 7].map(day)).toEqual(["2027-01-03", "2027-01-03", ...Array(5).fill("2027-01-04")]);
  let odd: string[] = [];
  const all = [41.5, 0.2, 0, 300, 300.4, 301, -5, "41", null].map((m, i) => session(i + 1, "A", `2027-01-0${i + 1}`, { "Duration (min)": m }));
  expect((readMoves(logAt("2027-01-10", all), TZ, (files) => (odd = files)) as any).did.map((x: any) => x.m).reverse()).toEqual([42, undefined, undefined, 300, ...Array(5).fill(undefined)]);
  expect(odd).toEqual([4, 5, 6, 7].map((i) => all[i].name));
});
test("minutes left out: Cain is told once for each session, over a restart too, and one put right is forgotten", async () => {
  const x = await setup(), one = await x.add(A), bad = { "Duration (min)": 999 }, ok = session(1, "A", "2027-01-04"), dir = logAt("2027-01-05", [ok, session(2, "B", "2027-01-05", bad)]);
  x.s.moves = dir;
  for (let i = 0; i < 3; i++) await x.look(x.life, MIN);
  expect((await x.open(one)).moves!.did).toEqual([{ d: "2027-01-05", n: "B" }, { d: "2027-01-04", n: "A", m: 41 }]);
  expect(x.told).toEqual([expect.stringContaining("1 of his workouts has no minutes")]);
  const again = x.make(); x.answers(again).refresh();
  await x.look(again, MIN);
  expect(x.told).toHaveLength(1);
  logAt("2027-01-06", [ok, session(2, "B", "2027-01-05", bad), session(3, "C", "2027-01-06", bad)], dir);
  await x.look(again, MIN); await x.look(again, MIN);
  expect([x.told.length, x.told[1]]).toEqual([2, expect.stringContaining("2 of his workouts have no minutes")]);
  // One put right, silently. Then as many as before, but another one: told, at the first look where telling works.
  logAt("2027-01-06", [ok, session(2, "B", "2027-01-05"), session(3, "C", "2027-01-06", bad)], dir);
  await x.look(again, MIN);
  expect([x.told.length, x.store.movesSaid().odd.length]).toEqual([2, 1]);
  x.s.mute = true;
  logAt("2027-01-06", [session(1, "A", "2027-01-04", bad), session(2, "B", "2027-01-05"), session(3, "C", "2027-01-06")], dir);
  await x.look(again, MIN); await x.look(again, MIN);
  expect([x.told.length, (await x.open(one)).moves!.did.map((m) => m.m)]).toEqual([2, [41, 41, undefined]]);
  x.s.mute = false;
  await x.look(again, MIN); await x.look(again, MIN);
  expect(x.told).toHaveLength(3);
});
test("a log wrong in a new way at each look is one fault: gone from the site at the second, told once, and a new one only after a good read", async () => {
  const x = await setup(), one = await x.add(A), good = [session(1, "A", "2027-01-05")], dir = logAt("2027-01-05", good);
  const shown = async () => "moves" in (await x.open(one));
  const wrong = async (i: number, n = 1) => { writeFileSync(join(dir, "log.md"), i % 2 ? "zebra" : `# Zebra 2027-01-05\n${"[x](gone.md)\n[x](also.md)"}\n`); for (; n--; ) await x.look(x.life, MIN); };
  x.s.moves = dir; await x.look();
  await wrong(0); expect([await shown(), x.told.length]).toEqual([true, 0]);
  await wrong(1); expect([await shown(), x.told.length]).toEqual([false, 1]);
  for (let i = 2; i < 8; i++) await wrong(i);
  expect(x.told).toHaveLength(1);
  logAt("2027-01-05", good, dir); await x.look(x.life, MIN);
  expect(await shown()).toBe(true);
  await wrong(1, 3);
  expect([await shown(), x.told.length, (await x.open(one)).things.length]).toEqual([false, 2, 2]);
});
test("a notice that can't go never keeps the old history up, and is owed until it goes; one that can't be noted is said once a run", async () => {
  const x = await setup(), one = await x.add(A), good = [session(1, "A", "2027-01-05")], dir = logAt("2027-01-05", good), log = join(dir, "log.md");
  const shown = async () => "moves" in (await x.open(one)), noted = () => x.logs.filter((l) => l.includes("couldn't be noted")).length;
  x.s.moves = dir; await x.look();
  x.s.mute = true; writeFileSync(log, "zebra");
  for (let i = 0; i < 3; i++) await x.look(x.life, MIN);
  expect([await shown(), x.told.length]).toEqual([false, 0]);
  x.s.mute = false; x.s.noNote = true;
  for (let i = 0; i < 3; i++) await x.look(x.life, MIN);
  expect([x.told.length, noted(), x.store.movesSaid().fault]).toEqual([1, 1, false]);
  x.s.noNote = false; await x.look(x.life, MIN);
  expect([x.told.length, x.store.movesSaid().fault]).toEqual([1, true]);
  // Started again with it still wrong: not told again. Read whole, then wrong: a new one.
  const again = x.make(); x.answers(again).refresh();
  for (let i = 0; i < 3; i++) await x.look(again, MIN);
  expect([await shown(), x.told.length]).toEqual([false, 1]);
  logAt("2027-01-05", good, dir); await x.look(again, MIN);
  expect([await shown(), x.store.movesSaid().fault]).toEqual([true, false]);
  writeFileSync(log, "zebra"); await x.look(again, MIN); await x.look(again, MIN);
  expect([await shown(), x.told.length]).toEqual([false, 2]);
});
test("a session put right is forgotten though the notice of another can't go: wrong again, it is told", async () => {
  const x = await setup(), bad = { "Duration (min)": 999 }; await x.add(A);
  const wrong = (n: number, dir?: string) => logAt("2027-01-05", [1, 2].map((i) => session(i, "A", `2027-01-0${i}`, i === n ? bad : {})), dir), dir = wrong(1);
  x.s.moves = dir; await x.look(); await x.look(x.life, MIN);
  expect(x.told).toHaveLength(1);
  x.s.mute = true; wrong(2, dir); await x.look(x.life, MIN);
  wrong(1, dir); await x.look(x.life, MIN);
  x.s.mute = false; await x.look(x.life, MIN); await x.look(x.life, MIN);
  expect(x.told).toHaveLength(2);
});
test("what no longer holds and can't be noted never keeps a later notice back after a restart, or the log says it may", async () => {
  const good = (m = 41) => [session(1, "A", "2027-01-05", { "Duration (min)": m })];
  for (const noDrop of [false, true]) for (const what of ["fault", "odd"]) {
    const x = await setup(), dir = logAt("2027-01-05", good()); await x.add(A);
    const wrong = () => (what === "odd" ? void logAt("2027-01-05", good(999), dir) : writeFileSync(join(dir, "log.md"), "zebra"));
    x.s.moves = dir; await x.look();
    wrong(); await x.look(x.life, MIN); await x.look(x.life, MIN);
    expect(x.told).toHaveLength(1);
    x.s.noNote = true; x.s.noDrop = noDrop;
    logAt("2027-01-05", good(), dir); await x.look(x.life, MIN); await x.look(x.life, MIN);
    expect(x.logs.filter((l) => l.includes("couldn't be noted"))).toEqual([expect.stringContaining(noDrop ? "a new fault may go untold" : "he may be told again")]);
    wrong();
    const again = x.make(); x.answers(again).refresh();
    for (let i = 0; i < 3; i++) await x.look(again, MIN);
    expect(x.told).toHaveLength(noDrop ? 1 : 2);
  }
});
test("its folder gone is told though it was never noted that his workouts went, and stays owed", async () => {
  const x = await setup(), one = await x.add(A);
  x.s.noMark = x.s.mute = true; x.s.moves = logAt("2027-01-05", [session(1, "A", "2027-01-05")]); await x.look();
  x.s.moves = undefined;
  for (let i = 0; i < 4; i++) await x.look(x.life, MIN);
  expect("moves" in (await x.open(one))).toBe(false);
  x.s.mute = false; await x.look(x.life, MIN); await x.look(x.life, MIN);
  expect(x.told).toEqual([expect.stringContaining("its folder is missing")]);
});
test("started again beside a log being changed: the site keeps his workouts for one look, and the note that they went is written as they go", async () => {
  const x = await setup(), one = await x.add(A), good = [session(1, "A", "2027-01-05")], dir = logAt("2027-01-05", good);
  x.s.moves = dir; await x.look();
  expect([x.s.puts, x.store.movesSent()]).toEqual([1, true]); // at that same look
  writeFileSync(join(dir, "log.md"), "zebra");
  const again = x.make(); x.answers(again).refresh();
  await x.look(again, MIN);
  expect([x.s.puts, "moves" in (await x.open(one))]).toEqual([1, true]);
  logAt("2027-01-05", good, dir); await x.look(again, MIN);
  expect([x.s.puts, "moves" in (await x.open(one)), x.told]).toEqual([2, true, []]);
  // Still wrong at the next look: the list goes without them.
  writeFileSync(join(dir, "log.md"), "zebra");
  const third = x.make(); x.answers(third).refresh();
  await x.look(third, MIN); await x.look(third, MIN);
  const got = await x.open(one);
  expect([x.s.puts, "moves" in got, got.things.length, x.told.length]).toEqual([3, false, 2, 1]);
});
test("from empty: the list goes alone, then with his workouts at the next hand-over, and a broken log costs only them", async () => {
  const x = await setup();
  const one = await x.add(A);
  await x.look();
  expect("moves" in (await x.open(one))).toBe(false);
  x.s.moves = logAt("2027-01-05", [session(1, "A", "2027-01-05")]);
  await x.look(x.life, MIN);
  expect((await x.open(one)).moves).toEqual({ whole: "2027-01-05", next: "B", did: [{ d: "2027-01-05", n: "A", m: 41 }] });
  const puts = x.s.puts;
  await x.look(x.life, MIN);
  expect(x.s.puts).toBe(puts);                     // nothing changed, nothing sent
  writeFileSync(join(x.s.moves, "log.md"), "zebra");
  await x.look(x.life, MIN);
  expect(x.s.puts).toBe(puts);                     // seen once: the copy may be changing under us
  await x.look(x.life, MIN);
  const got = await x.open(one);
  expect([got.things.length, "moves" in got]).toEqual([2, false]);
  await x.look(x.life, MIN);
  expect(x.told).toHaveLength(1);
  expect(x.alarms.raised).toEqual([]);
  logAt("2027-01-06", [session(1, "A", "2027-01-05"), session(2, "B", "2027-01-06")], x.s.moves);
  await x.look(x.life, MIN);
  expect((await x.open(one)).moves).toMatchObject({ whole: "2027-01-06", did: [{ n: "B" }, { n: "A" }] });
  expect(new Set(x.s.sizes).size).toBe(1);
  expect([x.logs.join("\n"), x.told.join("\n"), x.files()].filter((t) => PRIVATE.test(t))).toEqual([]);
});

test("the log's folder gone: quiet before any workouts went, kept for one look after, then the site has none and Cain is told once, after a restart too", async () => {
  const x = await setup(), one = await x.add(A), dir = logAt("2027-01-05", [session(1, "A", "2027-01-05")]), none = join(dir, "none");
  const shown = async () => "moves" in (await x.open(one));
  x.s.moves = none;
  for (let i = 0; i < 4; i++) await x.look(x.life, MIN);
  expect([await shown(), x.told, x.store.movesSent()]).toEqual([false, [], false]);
  // Read while nothing gets there: not sent yet.
  x.s.moves = dir; x.s.down = 503;
  await x.look(x.life, MIN); await x.look(x.life, MIN);
  expect(x.store.movesSent()).toBe(false);
  x.s.down = 0;
  await x.fire(); await x.look(x.life, MIN);
  expect([await shown(), x.store.movesSent()]).toEqual([true, true]);
  // One look while the copy is swapped: nothing sent, nothing said, even with the list due.
  const puts = x.s.puts;
  x.s.moves = none; await x.look(x.life, MIN);
  expect([x.s.puts, await shown()]).toEqual([puts, true]);
  x.s.moves = dir; await x.look(x.life, MIN);
  x.s.moves = none; await x.look(x.life, 60 * MIN);
  expect([x.s.puts, await shown(), x.told]).toEqual([puts + 1, true, []]);
  for (let i = 0; i < 3; i++) await x.look(x.life, MIN);
  expect([await shown(), x.told.length, x.alarms.raised]).toEqual([false, 1, []]);
  expect(x.told[0]).toContain("its folder is missing");
  x.s.moves = dir; await x.look(x.life, MIN);
  expect(await shown()).toBe(true);
  // The App started again with it gone.
  x.s.moves = none;
  const again = x.make(); x.answers(again).refresh();
  for (let i = 0; i < 3; i++) await x.look(again, MIN);
  expect([await shown(), x.told.length]).toEqual([false, 2]);
});
test("a session file past its own limit can't be used, and no look sets more aside for one", () => {
  const big = session(1, "A", "2027-01-03"), pad = (n: number) => logAt("2027-01-05", [{ ...big, text: big.text + "x".repeat(n - Buffer.byteLength(big.text)) }]);
  expect(readMoves(pad(64 * 1024), TZ)).toMatchObject({ did: [{ n: "A" }] });
  expect(readMoves(pad(64 * 1024 + 1), TZ)).toBe("1 of its session files can't be used");
});

test("a session of a kind not named here goes as another one, its word nowhere, and a change beside a broken list goes once that is mended", async () => {
  const x = await setup(), one = await x.add(A), good = x.s.text;
  x.s.moves = logAt("2027-01-05", [session(1, "A", "2027-01-04"), session(2, "Zebra", "2027-01-05", { "Core Complete": "__NO__", Status: "Stopped" })]);
  await x.look();
  expect((await x.open(one)).moves).toEqual({ whole: "2027-01-05", next: "B", did: [{ d: "2027-01-05", n: "other", m: 41, part: true }, { d: "2027-01-04", n: "A", m: 41 }] });
  logAt("2027-01-06", [session(1, "A", "2027-01-04"), session(2, "Zebra", "2027-01-05"), session(3, "B", "2027-01-06")], x.s.moves);
  x.s.text = JSON.stringify({ v: 2, tz: TZ });      // read, but no list can be made of it
  const puts = x.s.puts;
  await x.look(x.life, MIN);
  expect(x.s.puts).toBe(puts);
  x.s.text = good;
  await x.look(x.life, MIN);
  expect(x.s.puts).toBe(puts + 1);
  expect((await x.open(one)).moves).toMatchObject({ whole: "2027-01-06", did: [{ n: "B" }, { n: "other" }, { n: "A" }] });
  await x.look(x.life, MIN);
  expect(x.s.puts).toBe(puts + 1);
  expect([x.logs.join("\n"), x.told.join("\n"), x.files()].filter((t) => PRIVATE.test(t))).toEqual([]);
});

test("k is the same for the same id, after a restart too, another for another id, and nothing without the key at home", async () => {
  const x = await setup(), key = x.store.key()!;
  expect(keyOf(key, "7")).toMatch(/^[\w-]{22}$/);
  expect(keyOf(new SiteStore(x.store.dir).key()!, "7")).toBe(keyOf(key, "7"));
  expect(new Set(["7", "8", "07", "7 "].map((id) => keyOf(key, id))).size).toBe(4);
  expect(keyOf(new Uint8Array(32), "7")).not.toBe(keyOf(key, "7"));
  // One written in the file is never used, and a number is the word for it.
  const l = listOf(file([thing(7, "a", { k: "mine" }), thing("7")]), key, "2027-01-05T14:00:00Z") as any;
  expect(l.things.map((t: any) => t.k)).toEqual([keyOf(key, "7"), keyOf(key, "7")]);
});

test("a change goes at the next look, the same list again before it is an hour old, and nothing in between", async () => {
  const x = await setup(), d = await x.add(A);
  await x.look(); expect(x.s.puts).toBe(1);
  for (let i = 0; i < 54; i++) await x.look(x.life, MIN);
  expect(x.s.puts).toBe(1);
  await x.look(x.life, MIN);
  expect([x.s.puts, (await x.open(d)).made]).toEqual([2, "2027-01-05T14:55:00Z"]);
  expect(AGAIN_MS).toBeLessThan(60 * MIN);
  x.s.text = file([thing(9)]); await x.look(x.life, MIN);
  expect([x.s.puts, (await x.open(d)).things.length]).toEqual([3, 1]);
  // After a restart it goes once, and with a clock set back it still does, never behind the time the site holds.
  const again = x.make(); x.answers(again).refresh();
  x.s.now -= 3 * MIN; again.look(); await x.idle(again);
  expect([x.s.puts, (await x.open(d)).made]).toEqual([4, "2027-01-05T14:56:00Z"]);
});

test("a missing or broken file sends nothing, keeps the time of the last one, and is said once", async () => {
  const key = new Uint8Array(32);
  const wrong = (o: object | string) => listOf(typeof o === "string" ? o : JSON.stringify({ v: 1, tz: "America/New_York", things: [], ...o }), key, "2027-01-05T14:00:00Z");
  expect(["{", "[]", "null", { v: 2 }, { tz: "Zebra/Town" }, { tz: 5 }, { things: {} }, { duties: "x" }, { more: -1 }].map(wrong))
    .toEqual(["not JSON", "not an object", "not an object", "v: not 1", "tz: not a time zone", "tz: not a time zone", "things: not a list", "duties: not a list", "more: not a count"]);
  expect(wrong({ v: undefined })).toEqual(wrong({}));
  expect(wrong({})).toEqual({ v: 1, made: "2027-01-05T14:00:00Z", tz: "America/New_York", things: [], duties: [], more: 0 });

  const x = await setup(null), d = await x.add(A);
  for (let i = 0; i < 5; i++) await x.look(x.life, MIN);
  expect([x.s.puts, x.logs.filter((l) => l.includes("isn't sent")).length, x.told.length]).toEqual([0, 1, 0]);   // none yet is no fault of Cain's
  x.s.text = file(); await x.look(x.life, MIN);
  const made = (await x.open(d)).made;
  // Seen broken once, as while the record's copy is being changed: nothing is said, and nothing sent.
  x.s.text = "{ zebra"; await x.look(x.life, MIN); x.s.text = file(); await x.look(x.life, MIN);
  expect([x.told.length, x.s.puts]).toEqual([0, 1]);
  x.s.text = "{ zebra"; for (let i = 0; i < 90; i++) await x.look(x.life, MIN);
  expect([x.told.length, x.s.puts, (await x.open(d)).made]).toEqual([1, 1, made]);
  expect(x.told[0]).toContain("not JSON");
  // The last whole one is still what a device added meanwhile gets, with its own time.
  const e = await x.add(B); await x.idle();
  expect((await x.open(e)).made).toBe(made);
  x.s.text = file(); await x.look(x.life, MIN);
  expect([x.s.puts, x.logs.filter((l) => l.includes("can be read again")).length]).toEqual([3, 2]);
  x.s.text = "{"; await x.look(x.life, MIN); await x.look(x.life, MIN);
  expect(x.told).toHaveLength(2);
  expect([...x.logs, ...x.told].filter((l) => PRIVATE.test(l))).toEqual([]);
  // With no key at home there is no k, so nothing goes.
  x.s.key = false; x.s.text = file([thing(1)]); await x.look(x.life, MIN); await x.look(x.life, MIN);
  expect([x.s.puts, x.logs.at(-1)]).toEqual([3, expect.stringContaining("the key at home can't be read")]);
});

test("a file it can't read is no missing one: it is told, and in the end he is; a missing one is quiet only before the first list", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cain-life-file-")), f = join(dir, "life.json"), size = (n: number) => { writeFileSync(f, "x".repeat(n)); return readLife(f); };
  expect([readLife(f), size(LIFE_FILE_MAX + 1), size(3).length]).toEqual([NONE, "too large", 3]);
  mkdirSync(join(dir, "d")); expect(readLife(join(dir, "d"))).toMatch(/^(not a regular file|it can't be opened, or is a link)$/);

  const x = await setup(null); await x.add(A);
  const looks = async (text: string | null, n: number) => { x.s.text = text; for (let i = 0; i < n; i++) await x.look(x.life, MIN); return [x.told.length, x.alarms.raised.length]; };
  expect(await looks(null, 60)).toEqual([0, 0]);
  // Gone after a list went: Cain at the second look, he after 20 minutes, whatever the calendar's alarm says.
  await looks(file(), 1); x.alarms.cleared = 0; x.s.hush = true;
  expect([await looks(null, 1), await looks(null, 1), await looks(null, 18), await looks(null, 15)]).toEqual([[0, 0], [1, 0], [1, 0], [1, 1]]);
  expect([x.told[0], x.alarms.raised[0], x.alarms.cleared]).toEqual([expect.stringContaining(NONE), LIFE_BROKEN, 0]);
  // The same list back, with nothing new to send, ends it; the same fault after that is a new one.
  const puts = x.s.puts;
  expect([await looks(file(), 1), x.alarms.cleared, x.s.puts - puts]).toEqual([[1, 1], 1, 0]);
  x.s.no = "too large";
  expect([await looks(null, 2), await looks(file(), 1), await looks(null, 2), x.s.puts - puts]).toEqual([[2, 1], [2, 1], [3, 1], 0]);
  // Every thing in it wrong is no empty list.
  expect([await looks(file([thing(1, "")]), 2), x.s.puts - puts, x.told[3]]).toEqual([[4, 1], 0, expect.stringContaining("nothing in it can be used: things[0]: t: ")]);
});

test("a removal over while the file can't be used: the alarm goes back to the file, and ends only when it is mended", async () => {
  const x = await setup(); await x.add(A); await x.add(B); await x.look();
  const looks = async (text: string | null, n: number) => { x.s.text = text; for (let i = 0; i < n; i++) await x.look(x.life, MIN); return [x.alarms.raised.length, x.alarms.cleared]; };
  x.alarms.cleared = 0;
  expect(await looks("{", 25)).toEqual([1, 0]);
  x.s.down = 500; x.site.remove(B); await x.idle();
  x.s.down = 0; await x.fire();
  expect([x.alarms.raised, x.alarms.cleared, Object.keys(x.s.held!.keys)]).toEqual([[LIFE_BROKEN, LIFE_REMOVED, LIFE_BROKEN], 0, [A]]);
  expect([await looks("{", 25), await looks(file(), 1), await looks(file(), 30)]).toEqual([[3, 0], [3, 1], [3, 1]]);
  // A removal told before the file's 20 minutes are up, and over within them, ends with the file.
  x.s.down = 500; x.s.text = "{"; await x.look(x.life, MIN); x.site.remove(A); await x.idle(); x.s.down = 0; await x.fire();
  expect([x.alarms.raised.at(-1), x.alarms.cleared, await looks(file(), 1)]).toEqual([LIFE_REMOVED, 1, [4, 2]]);
  // Broken with no list on the site yet is told all the same; taken away again, nothing is wrong.
  const y = await setup("{"); await y.add(A);
  for (let i = 0; i < 25; i++) await y.look(y.life, MIN);
  expect([y.told.length, y.alarms.raised, y.alarms.cleared]).toEqual([1, [LIFE_BROKEN], 0]);
  y.s.text = null; await y.look(y.life, MIN); await y.look(y.life, 60 * MIN);
  expect([y.told.length, y.alarms.raised.length, y.alarms.cleared]).toEqual([1, 1, 1]);
});

test("a list suddenly empty, or less than half of what it was, goes only when two looks running find the same", async () => {
  const x = await setup(file([1, 2, 3, 4, 5].map((n) => thing(n)))), d = await x.add(A), shown = async () => (await x.open(d)).things.length;
  await x.look();
  const read = async (things: unknown[]) => { x.s.text = file(things); await x.look(x.life, MIN); return shown(); };
  expect([await read([]), await read([1, 2, 3, 4, 5].map((n) => thing(n))), await read([]), await read([thing(1)]), await read([])]).toEqual([5, 5, 5, 5, 5]);
  // A file that can't be used between the two starts the count again.
  x.s.text = "{"; await x.look(x.life, MIN);
  expect([await read([]), await read([])]).toEqual([5, 0]);
  expect([await read([1, 2, 3, 4, 5].map((n) => thing(n))), await read([1, 2, 3].map((n) => thing(n))), await read([thing(1)]), await read([thing(1)])]).toEqual([5, 3, 3, 1]);
  // After a start what the site holds isn't known, only that it holds a list: an empty one waits all the same.
  const c = x.make(); x.answers(c).refresh(); await x.idle(c);
  x.s.text = file([]); await x.look(c, MIN); expect(await shown()).toBe(1);
  await x.look(c, MIN); expect(await shown()).toBe(0);
  // Cain hears of each that went, and only then: how many, and no word of it.
  expect([x.told.map((l) => /: (\d+) things and \d+ duties, from (\d+)/.exec(l)?.slice(1)), x.alarms.raised]).toEqual([[["0", "5"], ["1", "3"], ["0", "1"]], []]);
  // With none there yet, an empty one is the first.
  const y = await setup(file([])), e = await y.add(A); await y.look();
  expect((await y.open(e)).things).toEqual([]);
});

test("a much shorter list goes when the same things are there twice, their words changed or not; with others at every look he is told, and the good one stays", async () => {
  const x = await setup(file([1, 2, 3, 4, 5, 6].map((n) => thing(n)))), d = await x.add(A), ids = async () => (await x.open(d)).things.length;
  await x.look();
  const read = async (things: unknown[], more = {}) => { x.s.text = file(things, more); await x.look(x.life, MIN); return ids(); };
  expect([await read([thing(1, "Zebra one"), thing(2)]), await read([thing(2), thing(1, "Zebra two")])]).toEqual([6, 2]);
  expect(await read([1, 2, 3, 4, 5, 6].map((n) => thing(n)))).toBe(6);
  x.told.length = x.alarms.cleared = 0;
  // What it leaves out is said at the first look, not after the wait.
  await read([thing(9), thing(10, "ok", { a: "zebra" })]);
  expect(x.told).toEqual([expect.stringContaining("1 left out: things[1]: a: ")]);
  for (let i = 0; i < 21; i++) expect(await read([thing(20 + i)])).toBe(6);
  expect(x.alarms).toEqual({ raised: [LIFE_BROKEN], cleared: 0 });
  expect(x.logs.filter((l) => l.includes("much shorter"))).toHaveLength(2);
  expect([await read([1, 2, 3, 4, 5].map((n) => thing(n))), x.alarms.cleared]).toEqual([5, 1]);
  // Duties gone, with every thing there, wait too.
  const seen = async () => (await x.open(d)).duties.length;
  await read([1, 2, 3, 4, 5].map((n) => thing(n)), { duties: [] }); expect(await seen()).toBe(1);
  await read([1, 2, 3, 4, 5].map((n) => thing(n)), { duties: [] }); expect(await seen()).toBe(0);
});

test("after a restart one short read doesn't take the place of the whole list, for things and for duties", async () => {
  const all = [1, 2, 3, 4, 5].map((n) => thing(n)), x = await setup(file(all)), d = await x.add(A);
  await x.look();
  expect(x.store.lifeFor()?.had).toEqual([5, 1]);
  const again = async (text: string) => { const c = x.make(); x.answers(c).refresh(); await x.idle(c); x.s.text = text; await x.look(c, MIN); const o = await x.open(d); return [c, o.things.length, o.duties.length] as const; };
  expect((await again(file([thing(1)]))).slice(1)).toEqual([5, 1]);
  const [c, ...held] = await again(file(all, { duties: [] }));
  expect([held, x.told]).toEqual([[5, 1], []]);
  await x.look(c, MIN);
  expect([(await x.open(d)).duties.length, x.store.lifeFor()?.had]).toEqual([0, [5, 0]]);
  expect(x.told).toEqual([expect.stringContaining("5 things and 0 duties, from 5 and 1.")]);
  // A note from before it was kept, or a wrong one, only knows that there is a list.
  x.store.saveLifeFor({ ...x.store.lifeFor()!, had: [1] });
  expect(x.store.lifeFor()?.had).toBeUndefined();
  expect((await again(file([thing(1)]))).slice(1)).toEqual([1, 1]);
});

test("the file's alarm from before a restart ends at the first look that finds things in order, but a removal's waits for the site", async () => {
  const x = await setup("{"); await x.add(A);
  for (let i = 0; i < 25; i++) await x.look(x.life, MIN);
  expect(x.alarms).toEqual({ raised: [LIFE_BROKEN], cleared: 0 });
  // Taken away while the App was down, with nothing on the site: no list ever goes to end it.
  const c = x.make(); x.answers(c).refresh(); x.s.text = null;
  await x.look(c, MIN); await x.look(c, MIN);
  expect(x.alarms.cleared).toBe(1);
  // With a list on the site, one that may be a removal's stands until the site has taken the next.
  const y = await setup(); await y.add(A); await y.add(B); await y.look();
  y.s.down = 500; y.site.remove(B); await y.idle(); y.alarms.cleared = 0;
  const e = y.make(); y.answers(e).refresh(); await y.look(e, MIN); await y.look(e, MIN);
  expect(y.alarms.cleared).toBe(0);
  y.s.down = 0; await y.fire(e);
  expect([y.alarms.cleared > 0, Object.keys(y.s.held!.keys)]).toEqual([true, [A]]);   // the first run's own timer ends its own
});

test("the file's alarm never takes the place of a removed device's, and follows it", async () => {
  const x = await setup(); await x.add(A); await x.add(B); await x.look();
  x.s.down = 500; x.site.remove(B); await x.idle(); x.alarms.cleared = 0;
  x.s.text = "{"; for (let i = 0; i < 25; i++) await x.look(x.life, MIN);
  expect(x.alarms).toEqual({ raised: [LIFE_REMOVED], cleared: 0 });
  x.s.down = 0; await x.fire();
  expect(x.alarms).toEqual({ raised: [LIFE_REMOVED, LIFE_BROKEN], cleared: 0 });
  x.s.text = file(); await x.look(x.life, MIN);
  expect(x.alarms.cleared).toBe(1);
  // One that is over without a word of its end: he is told of the file at the next look, not never.
  x.s.text = "{"; for (let i = 0; i < 19; i++) await x.look(x.life, MIN);
  let stood = true; x.life.stands = () => stood; await x.look(x.life, 5 * MIN); await x.look(x.life, MIN);
  expect(x.alarms.raised).toHaveLength(2);
  stood = false; await x.look(x.life, MIN); await x.look(x.life, MIN);
  expect(x.alarms.raised.slice(2)).toEqual([LIFE_BROKEN]);
});

test("a bad thing stays home, counted, and its place and field are said once to the log and to Cain", async () => {
  const x = await setup(file([thing(1), { ...thing(2), id: undefined }, thing(3, "see https://zebra.example.com"), thing(1), thing(4, "ok", { a: "zebra" }), "zebra"])), d = await x.add(A);
  for (let i = 0; i < 3; i++) await x.look(x.life, 60 * MIN);
  const got = await x.open(d);
  expect([got.things.length, got.more, x.s.puts]).toEqual([1, 5, 3]);
  expect(x.told).toHaveLength(1);
  expect(x.told[0]).toMatch(/5 left out: things\[1\]: k: .*things\[2\]: t: .*things\[3\]: k: .*things\[4\]: a: .*things\[5\]: /);
  expect([...x.logs, ...x.told].filter((l) => PRIVATE.test(l))).toEqual([]);
});

test("a thing whose step says another has the move goes up with the step's word, and Cain hears which", async () => {
  const steps = [{ t: "Ask the maker", s: "done" }, { t: "Await zebra paint", s: "now", who: "wait" }, { t: "Hang it", s: "later" }];
  const x = await setup(file([thing(1), thing(2, "Zebra gate", { steps, next: "Await zebra paint" }), thing(3, "Zebra barn", { steps, next: "Ring them" }), thing(4, "Zebra shed", { steps, next: "Ask the maker" })])), d = await x.add(A);
  for (let i = 0; i < 3; i++) await x.look(x.life, 60 * MIN);
  const got = await x.open(d);
  expect([got.things.map((t) => t.who), got.more]).toEqual([["me", "wait", "me", "wait"], 0]);
  // A next that only repeats a step that is done gives way to the step that is on, and is named; whose move it is goes by that step.
  expect(got.things[3]!.next).toBe("Await zebra paint");
  expect(x.told).toEqual([expect.stringMatching(/^Whose move it is goes by .*2 at odds with its own step: things\[1\]: who: me, and its next step says wait; things\[3\]: who: me, and its next step says wait, next: a step already done\)\. Put that right/)]);
  expect([...x.logs, ...x.told].filter((l) => PRIVATE.test(l))).toEqual([]);
});

test("two things on one row of the board go up with one of them on it, and Cain hears which", async () => {
  const x = await setup(file([thing(1, "Zebra gate", { row: "P7", end: "done", ended: "2026-09-01" }), thing(2, "Zebra barn", { row: "P7" }), thing(3, "Zebra pen", { row: "P7" })])), d = await x.add(A);
  for (let i = 0; i < 3; i++) await x.look(x.life, 60 * MIN);
  expect((await x.open(d)).things.map((t) => t.row)).toEqual([undefined, "P7", undefined]);
  expect(x.told).toEqual([expect.stringMatching(/^Two things in .*2 on a row another has: things\[0\]: row: the one things\[1\] has; things\[2\]: row: the one things\[1\] has\)\. Put that right/)]);
  expect([...x.logs, ...x.told].filter((l) => PRIVATE.test(l))).toEqual([]);
});

test("tracks that don't fit: their things say so, and the log and Cain hear how many, once for each number", async () => {
  const steps = ["done", "now", "later"].map((s) => ({ t: "Zebra ".repeat(6).trim(), s, note: "Zebra paint ".repeat(4).trim() })), long = "\u{1F993}".repeat(80), o = { about: long, can: long };
  const list = (n: number) => file([...Array.from({ length: 4 }, (_, i) => thing(i, "Zebra gate", { steps, when: "month" })), ...Array.from({ length: n }, (_, i) => thing(100 + i, "Zebra", { ...o, when: "now" }))]);
  const full = (n: number) => fitLife(asSent(listOf(list(n), new Uint8Array(32), "2027-01-05T14:00:00Z") as any).list);
  let n = 1; while (n < 290 && !full(n).things.some((t) => t.slim)) n++;
  const x = await setup(list(n)), d = await x.add(A);
  for (let i = 0; i < 3; i++) await x.look(x.life, 60 * MIN);
  const got = await x.open(d), cut = got.things.filter((t) => t.slim);
  expect([cut.length > 0, n < 290]).toEqual([true, true]);
  expect([cut.length, cut.every((t) => !t.steps), got.things.length, got.more]).toEqual([full(n).things.filter((t) => t.slim).length, true, n + 4, 0]);
  const said = `${cut.length} sent without their steps: the list is too long`;
  expect([x.told, x.logs.filter((l) => l.includes("without their steps"))]).toEqual([[`His site has no room for all of his open things (${said}). Shorten some, or end those that are over. Put that right; the App reads it again every minute.`], [expect.stringContaining(said)]]);
  x.s.text = list(n - 20); await x.look(x.life, MIN);
  expect([(await x.open(d)).things.some((t) => t.slim), x.told.length]).toEqual([false, 1]);
  x.s.text = list(n); await x.look(x.life, MIN); await x.look(x.life, MIN);
  expect([x.told.length, [...x.logs, ...x.told].filter((l) => PRIVATE.test(l))]).toEqual([2, []]);
  // One whose steps aren't sound has none there either, and says so; but it is named as that, and never laid on the list's length.
  const z = await setup(file([thing(1, "Zebra gate", { steps: steps.slice(1) }), thing(2)])), e = await z.add(A);
  await z.look();
  expect([(await z.open(e)).things.map((t) => t.slim), z.told]).toEqual([[true, undefined], [expect.stringContaining("1 left out: things[0]: steps: ")]]);
  expect([...z.logs, ...z.told].filter((l) => l.includes("too long") || PRIVATE.test(l))).toEqual([]);
  // A much shorter list isn't sent at its first look, so nothing is said to have gone without its steps until it is.
  const y = await setup(file([thing(1)])), short = JSON.parse(list(n)) as { things: unknown[] };
  await y.add(A); await y.look();
  y.s.text = JSON.stringify({ ...short, duties: [], things: [thing(999, "ok", { a: "zebra" }), ...short.things] });
  await y.look(y.life, MIN);
  expect([y.logs.some((l) => l.includes("much shorter")), y.told]).toEqual([true, [expect.not.stringContaining("without their steps")]]);
  await y.look(y.life, MIN);
  expect(y.told.at(-1)).toContain("without their steps");
  // One short read between two whole ones, with the same part wrong: nothing changed on his site, so nothing is said again.
  const all = y.s.text, { length } = y.told;
  y.s.text = JSON.stringify({ ...JSON.parse(all), things: JSON.parse(all).things.slice(0, 3) }); await y.look(y.life, MIN);
  y.s.text = all; await y.look(y.life, MIN);
  expect(y.told.length).toBe(length);
}, 60_000);

test("a mark goes up only over the words it was set over, a duty's too; any other is off, said once, and its hash stays home", async () => {
  const good = stamped(thing(1, "Zebra", { shows: "all" })), duty = stamped({ a: "farm", t: "Feeds the zebra", how: "daily", shows: "all" });
  const stale = [{ ...good, id: 2, about: "Forty a week" }, thing(3, "Quagga", { shows: "name" }), { ...good, id: 4, when: "now" }];
  const x = await setup(file([good, ...stale], { duties: [duty, { ...duty, how: "Forty a week" }] })), d = await x.add(A);
  for (let i = 0; i < 3; i++) await x.look(x.life, 60 * MIN);
  const got = await x.open(d);
  expect([got.things.map((t) => t.shows), got.duties.map((t) => t.shows), got.more]).toEqual([["all", undefined, undefined, "all"], ["all", undefined], 0]);
  expect(JSON.stringify(got)).not.toContain("shows_of");
  expect(x.told).toHaveLength(1);
  expect(x.told[0]).toMatch(/things\[1\]: shows: .*things\[2\]: shows: .*duty:1: shows: /);
  expect([...x.logs, ...x.told].filter((l) => PRIVATE.test(l) || /forty/i.test(l))).toEqual([]);
});

test("the list says taps are taken only while home takes them, the word alone sends it again, and it is only under the seal", async () => {
  const x = await setup();
  let on = false;
  const page = x.make({ acts: () => on }), one = await x.add(A), had = async () => { await x.look(page, MIN); return [(await x.open(one)).acts, x.s.puts]; };
  page.devices({ [A]: x.store.devices()[0]!.box! });
  const [none, puts] = await had() as [unknown, number];
  expect(none).toBeUndefined();
  expect(await had()).toEqual([undefined, puts]);
  on = true;
  expect(await had()).toEqual([true, puts + 1]);
  expect(await had()).toEqual([true, puts + 1]);
  expect(JSON.stringify({ ...x.s.held, ct: "" })).not.toContain("acts");   // all but the sealed part, where chance can spell it
  on = false;
  expect(await had()).toEqual([undefined, puts + 2]);
});
test("home takes them only while the site's answers have somewhere to hand one on", async () => {
  for (const act of [undefined, async () => ({ state: "applied" })]) {
    const x = await setup(), page: SiteLife = x.make({ acts: () => site.takesActs }), site: SiteAnswers = x.answers(page, undefined, undefined, act), one = await x.add(A);
    page.devices({ [A]: x.store.devices()[0]!.box! });
    await x.look(page, MIN);
    expect((await x.open(one)).acts).toBe(act && true);
  }
});
test("a list that fills the room is trimmed with that word in it, and is still one the site opens", async () => {
  const x = await setup(file(Array.from({ length: 200 }, (_, i) => thing(`n${i}`, "\u00e9".repeat(28), { about: "\u00e9".repeat(160), can: "\u00e9".repeat(160), next: "\u00e9".repeat(90), mine: "\u00e9".repeat(90), cost: "\u00e9".repeat(120), time: "\u00e9".repeat(120) }))));
  const page = x.make({ acts: () => true }), one = await x.add(A);
  page.devices({ [A]: x.store.devices()[0]!.box! });
  await x.look(page, MIN);
  const got = await x.open(one);
  expect([got.acts, got.things.length + got.more, lifeProblem(got)]).toEqual([true, 200, null]);
  expect(got.more).toBeGreaterThan(0);
});
test("a removed device is out at once, with a broken file and after a restart too, whatever the calendar's page does", async () => {
  const x = await setup(), a = await x.add(A), b = await x.add(B);
  await x.look();
  x.site.remove(B); await x.idle();
  expect([Object.keys(x.s.held!.keys), (await x.open(a)).things.length]).toEqual([[A], 2]);
  await expect(x.open(b)).rejects.toThrow("not-for-this-device");
  // No list held after a restart: one with nothing in it, for no device.
  x.s.text = null;
  const c = x.make(), site = x.answers(c); site.refresh(); await x.look(c);
  expect(x.s.puts).toBe(2);
  site.remove(A); await x.idle(c);
  expect([Object.keys(x.s.held!.keys), x.store.lifeFor()!.for]).toEqual([[], []]);
  expect(x.store.calendarFor()).toEqual({ for: [], n: 0, at: "" });   // the calendar's own note is another file
});

test("its alarm: after 20 minutes, not while the calendar's already says it, a removal at once all the same, over when it goes", async () => {
  const x = await setup(); await x.add(A); await x.add(B);
  await x.look();
  x.alarms.cleared = 0;   // the first one it takes ends what may stand from before a restart
  x.s.down = 500; x.s.hush = true; x.s.text = file([thing(3)]); await x.look();
  x.s.now += 2 * ALARM_AFTER_MS - 1; await x.fire(); expect(x.alarms.raised).toEqual([]);
  x.s.now += 1; await x.fire(); expect(x.alarms.raised).toEqual([]);
  x.s.hush = false; await x.fire(); await x.fire();
  expect([x.alarms.raised, x.life.stands()]).toEqual([[LIFE_LATE], true]);
  x.s.hush = true; x.site.remove(B); await x.idle();
  expect(x.alarms.raised).toEqual([LIFE_LATE, LIFE_REMOVED]);
  x.s.down = 0; await x.fire();
  expect([x.alarms.cleared, x.life.stands()]).toEqual([1, false]);
  // A site without the page yet: said once in the log, no alarm.
  const y = await setup(); await y.add(A); y.s.down = 404; await y.look();
  y.s.now += 60 * MIN; await y.fire(); await y.fire();
  expect([y.alarms.raised, y.logs.filter((l) => l.includes("doesn't take his open things yet")).length]).toEqual([[], 1]);
});

test("the App: the record's own file, its own alarm, and words that ask nothing of him", () => {
  const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
  for (const line of ["acts: () => site.takesActs", "act: (t, first, still, on) => siteActs.take(t, first, still, on)", "acts: (say) => siteActs.round(say)", "readLife(`${RECORD}/${LIFE_FILE}`)", "life: siteLife", "setInterval(() => siteLife.look(), LOOK_MS)", 'raiseAlarm(cause, capLog, "site-list")', 'clearAlarm(capLog, "sitelist")', "hush: () => siteCalendar.stands()"])
    expect(main.split(line)).toHaveLength(2);
  const notice = join(import.meta.dir, "../rootfs/opt/cain/notice.sh");
  for (const cause of [LIFE_LATE, LIFE_BROKEN, LIFE_REMOVED, LIFE_UNSURE, UNREAD])
    expect(Bun.spawnSync(["bash", notice, "text", "site-list", cause]).stdout.toString())
      .toBe(`Your site's list of open things isn't updating\nIt still shows them as of its last update (${cause}). The App keeps trying, and you hear once it works again.\n`);
  expect(LIFE.path).toBe("/life");
});

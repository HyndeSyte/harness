// Cain 0.20.6: planned installs don't count toward the restart alarms, and one burst of restarts is at most two
// messages, never none. On Dec 1 three installs of Cain (each with Home Assistant's cold backup of the App: a stop
// and a start, then the update's stop and the new version's start) made four false alarms at once.
// Every scenario runs on a simulated clock, each start in a new container (a new /run) with /data kept, the
// probe's 5-minute pass as the timer, and asserts each message's kind and the time it went. Round 2 of its review
// (items A to H) is tested below by item.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sign as edSign } from "node:crypto";
import {
  BACKUP_LEAD_S, BURST_GAP_S, BURST_WAIT_S, crossingAt, excuseInstalls, INSTALL_SETTLE_S, installTimes, isMillis, isSeconds, OPEN_PASS_S, parseAsked,
  rearmAt, sendBackoff, shipPassTimes, stopTimes, tooManyAll, tooManyAsked, allStarts,
} from "../rootfs/opt/cain/probe/core";
import { checkBoots, checkBurst, checkStarts, countedBoots, paths, readBurst, recordBoot, recordInstall, sessionStart, stopAsked, stopFinish } from "../rootfs/opt/cain/probe/main";
import { shipPass as linkShipPass, keyFingerprint, type PassDeps as LinkDeps } from "../rootfs/opt/cain/link/ship-pass";
import { claimFor, makeToken } from "../rootfs/opt/cain/ship-token";
import { SHIP_KEYS, SHIP_PUB } from "./link-rig";

const ROOT = join(import.meta.dir, "..");
const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
const T = 1_796_000_100;                                    // a fixed time, seconds, on the probe's 5-minute beat (T % 300 = 0)
const H = 3600, M = 60;
const msg = (k: string, c = "") => Bun.spawnSync(["bash", NOTICE, "text", k, c]).stdout.toString().split("\n");
const CAIN = "0fcc2575_cain", HARNESS = "0fcc2575_harness";

type Told = { t: number; a: string[] };
// A simulated Pi. Each start is a new container (its own /run), /data/probe is kept. shipPass(t, apps): the link
// lets a Ship run through at t for those Apps (its record keeps milliseconds and the accepted installs, as
// link/ship-pass.ts does).
function world(o: { notice?: (clock: number, a: string[]) => number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cain-installs-"));
  const notices: Told[] = [];
  let clock = 0;
  const n = (...a: string[]) => { notices.push({ t: clock, a }); return o.notice ? o.notice(clock, a) : 0; };
  const passes = join(dir, "trust", "ship-passes.json");
  const at = (r = "run") => paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, r), PROBE_SHIP_PASSES: passes });
  const passAt: { t: number; apps: string[] }[] = [];
  const shipPass = (t: number, apps: string[] = [CAIN]) => {
    passAt.push({ t, apps });
    mkdirSync(join(dir, "trust"), { recursive: true });
    writeFileSync(passes, JSON.stringify({ format: 2, spent: passAt.map((x, i) => ({ id: `p${i}`, exp: x.t + 7200, state: "passed", at: x.t * 1000,
      accepted: x.apps.map((app) => ({ app, attempt: `a${i}`, backup: `b${i}` })) })) }));
  };
  const tells = () => notices.filter((x) => x.a[0] === "tell" && x.a[1].startsWith("burst")).map((x) => ({ t: x.t, kind: x.a[1], cause: x.a[2] }));
  const told = () => tells().map((x) => [x.t, x.kind]);
  return { dir, notices, n, at, shipPass, tells, told, setClock: (t: number) => { clock = t; } };
}
type W = ReturnType<typeof world>;
// A start: asked (the Supervisor stopped the container before it), or crash (the container ended with no stop:
// a plain boot). version: the start runs a new version (an install's own start).
type Start = { t: number; crash?: boolean; version?: string };
// Runs starts, Ship passes and the probe's 5-minute passes (from `from` to `until`) in time order. dead: spans
// with no probe pass (the App killed). A notice that throws (a kill mid-send) ends that call, as a kill would.
function sim(w: W, starts: Start[], o: { from: number; until: number; passes?: (number | { t: number; apps: string[] })[]; dead?: [number, number][] }) {
  const ev: { t: number; o: number; f: () => void }[] = [];
  let cur = -1, runId = "", sid = "";
  const ss = [...starts].sort((a, b) => a.t - b.t);
  ss.forEach((s, i) => ev.push({ t: s.t, o: 1, f: () => {
    if (cur >= 0 && !s.crash) {
      const p = w.at(`c${cur}`);
      w.setClock(s.t - 20); stopAsked(p, s.t - 20, runId, sid);
      w.setClock(s.t - 19); expect(stopFinish(p, s.t - 19, 256, 15)).toBe(true);
    }
    cur = i;
    const p = w.at(`c${i}`);
    sid = `${i}`.padStart(16, "a");
    w.setClock(s.t);
    if (s.version) recordInstall(p, s.version, s.t);
    recordBoot(p, s.t, w.n, sid);
    w.setClock(s.t + 5);
    runId = sessionStart(p, s.t + 5, null, w.n, "").id;
  } }));
  for (const x of o.passes ?? []) { const q = typeof x === "number" ? { t: x, apps: [CAIN] } : x; ev.push({ t: q.t, o: 0, f: () => w.shipPass(q.t, q.apps) }); }
  for (let t = o.from; t <= o.until; t += 300) {
    if ((o.dead ?? []).some(([a, b]) => t >= a && t < b)) continue;
    ev.push({ t, o: 2, f: () => { if (cur < 0) return; const p = w.at(`c${cur}`); w.setClock(t); checkStarts(p, t, w.n); checkBoots(p, t, w.n); } });
  }
  ev.sort((a, b) => a.t - b.t || a.o - b.o);
  for (const e of ev) { try { e.f(); } catch (err) { if ((err as Error).message !== "killed") throw err; } }
  return { last: () => w.at(`c${cur}`) };
}
// notice.sh itself, with his bot a script that keeps each line it is given (ok: whether it takes it).
function realNotice() {
  const dir = mkdtempSync(join(tmpdir(), "cain-notice-"));
  mkdirSync(join(dir, "opt"), { recursive: true });
  const alert = (ok: boolean) => writeFileSync(join(dir, "opt", "alert.sh"), ok ? `#!/bin/bash\necho "$1" >> "${dir}/sent"\n` : "#!/bin/bash\nexit 1\n", { mode: 0o755 });
  alert(true);
  const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json") };
  const run = (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env }).exitCode ?? 1;
  const sent = () => existsSync(join(dir, "sent")) ? readFileSync(join(dir, "sent"), "utf8").trim().split("\n") : [];
  return { run, sent, alert };
}
// One install the Ship way: the link lets the run through (its pass), Home Assistant's cold backup stops and
// starts the App, then the update stops it and starts the new version.
const install = (t: number, version: string): Start[] => [{ t: t + 2 * M }, { t: t + 10 * M, version }];
const OLD = T - 2 * 86400;                                  // a first boot long before, so no plain boot is in the windows
const every = (from: number, n: number, step: number, crash = false): Start[] => Array.from({ length: n }, (_, i) => ({ t: from + i * step, crash }));
// Item G: every burst message's counts: the restarts, their kinds and the minutes since the last.
const COUNTS = /^\d+ restarts in (an hour|24 hours): \d+ [a-z]/;
const LAST = /; the last (under a minute|1 minute|\d+ minutes) ago/;

describe("starts of an install and its backup are not counted", () => {
  test("Dec 1: three planned installs in a day, each with a cold backup, among ordinary restarts, raise no alarm", () => {
    const w = world();
    const ordinary: Start[] = [0, 2, 4, 6, 8, 12, 16, 19].map((h) => ({ t: T + h * H }));
    const starts = [{ t: OLD }, ...ordinary, ...install(T + 3 * H, "0.20.3"), ...install(T + 10 * H, "0.20.4"), ...install(T + 14 * H, "0.20.5")];
    const s = sim(w, starts, { from: T, until: T + 22 * H, passes: [T + 3 * H, T + 10 * H, T + 14 * H] });
    const boots = readFileSync(w.at().boots, "utf8");
    // Counted as before, this is 13 asked starts in a day: the Dec 1 alarm.
    expect(parseAsked(boots).filter((x) => x >= T).length).toBe(14);
    expect(tooManyAsked(parseAsked(boots), T + 19 * H)).toBe(true);
    expect(countedBoots(s.last(), T + 19 * H).planned).toBe(6);
    expect(w.tells()).toEqual([]);
  });
  test("the same day installed from Home Assistant's own page (no Ship pass): the backup just before each install isn't counted either", () => {
    const w = world();
    const ordinary: Start[] = [0, 2, 4, 6, 8, 12, 16, 19].map((h) => ({ t: T + h * H }));
    const starts = [{ t: OLD }, ...ordinary, ...install(T + 3 * H, "0.20.3"), ...install(T + 10 * H, "0.20.4"), ...install(T + 14 * H, "0.20.5")];
    sim(w, starts, { from: T, until: T + 22 * H });
    expect(w.tells()).toEqual([]);
  });
});

describe("item A: one message at the trip, never silent", () => {
  test("a clean requested burst: one short factual message the moment it trips; it stops, so nothing more, and its end says nothing", () => {
    const w = world();
    sim(w, [{ t: OLD }, ...every(T, 7, 8 * M)], { from: T, until: T + 4 * H });
    const told = w.tells();
    expect(told).toEqual([{ t: T + 48 * M, kind: "burst-clean", cause: "7 restarts in an hour: 7 requested; the last under a minute ago" }]);
    // Settled at the first pass an hour after the trip (no start after it), down at the next.
    expect(w.notices.filter((x) => x.a[0] === "clear" && x.a[1] === "burst")).toEqual([{ t: T + 115 * M, a: ["clear", "burst"] }]);
  });
  test("the App dies for good one minute after the trip (no next start, no pass): he still got the first message", () => {
    const w = world();
    const s = sim(w, [{ t: OLD }, ...every(T, 7, 8 * M)], { from: T, until: T + 6 * H, dead: [[T + 49 * M, T + 7 * H]] });
    expect(w.told()).toEqual([[T + 48 * M, "burst-clean"]]);
    expect(readBurst(s.last()).cur).toMatchObject({ trippedAt: T + 48 * M, first: { kind: "burst-clean", at: T + 48 * M } });
  });
  for (const period of [20, 45]) {
    test(`a requested restart every ${period} minutes for 24 hours: the clean message at the trip, then "This needs you" an hour on, and nothing more`, () => {
      const w = world();
      sim(w, [{ t: OLD }, ...every(T, Math.floor(24 * 60 / period) + 1, period * M)], { from: T, until: T + 24 * H });
      // The 13th requested start in a day trips the day window; it goes on after the trip, so it didn't settle.
      const trip = T + 12 * period * M;
      expect(w.told()).toEqual([[trip, "burst-clean"], [trip + BURST_WAIT_S, "burst-needs"]]);
      expect(w.tells()[0].cause).toBe("13 restarts in 24 hours: 13 requested; the last under a minute ago");
      // The counts as they stand at the second message, the last restart just now (20) or 15 minutes before (45).
      expect(w.tells()[1].cause).toBe(period === 20 ? "16 restarts in 24 hours: 16 requested; the last under a minute ago" : "14 restarts in 24 hours: 14 requested; the last 15 minutes ago");
    });
  }
  test("a crash loop (plain boots, no stop requested) is \"This needs you\" at the trip, and only that", () => {
    const w = world();
    sim(w, [{ t: OLD }, ...every(T, 9, 6 * M, true)], { from: T, until: T + 3 * H });
    expect(w.tells()).toEqual([{ t: T + 48 * M, kind: "burst-needs", cause: "9 restarts in an hour: 9 plain (no stop requested); the last under a minute ago" }]);
  });
  test("a fast requested loop (4 or more counted starts within 10 minutes of the trip) is \"This needs you\" at the trip, and only that", () => {
    const w = world();
    sim(w, [{ t: OLD }, ...every(T, 7, 2 * M)], { from: T, until: T + 2 * H });
    expect(w.told()).toEqual([[T + 12 * M, "burst-needs"]]);
  });
  test("a clean burst that crashes 20 minutes after its trip: the second message, \"This needs you\", at that start", () => {
    const w = world();
    sim(w, [{ t: OLD }, ...every(T, 7, 8 * M), { t: T + 68 * M, crash: true }], { from: T, until: T + 4 * H });
    expect(w.told()).toEqual([[T + 48 * M, "burst-clean"], [T + 68 * M, "burst-needs"]]);
  });
});

describe("item B: a new burst opens at once after one was told", () => {
  test("an over-daily requested burst is told; 6 hours later a crash loop starts: \"This needs you\" at its first crash, a burst of its own", () => {
    const w = world();
    const s = sim(w, [{ t: OLD }, ...every(T, 13, H), ...every(T + 18 * H, 9, 6 * M, true)], { from: T, until: T + 21 * H });
    expect(w.told()).toEqual([[T + 12 * H, "burst-clean"], [T + 18 * H, "burst-needs"]]);
    const ids = w.notices.filter((x) => x.a[0] === "tell" && x.a[1].startsWith("burst")).map((x) => x.a[3]);
    expect(ids[0]).toStartWith(`${T + 12 * H}-`);
    expect(ids[1]).toStartWith(`${T + 18 * H}-`);
    expect(ids[0].slice(0, -2)).not.toBe(ids[1].slice(0, -2));
    // Its own crossing of the hourly limit (the ninth crash) is within the hour after "This needs you": not told again.
    expect(readBurst(s.last()).cur!.trippedAt).toBe(T + 18 * H);
  });
  test("after a clean burst settles, a new crossing of an hourly limit opens a new burst at once, though the day count never came back under", () => {
    const w = world();
    // 13 requested in 12 hours (the day window), settled; 3 hours on, a requested loop crosses the hourly limit.
    sim(w, [{ t: OLD }, ...every(T, 13, H), ...every(T + 15 * H, 7, 8 * M)], { from: T, until: T + 17 * H });
    expect(w.told()).toEqual([[T + 12 * H, "burst-clean"], [T + 15 * H + 48 * M, "burst-clean"]]);
  });
  test("rearmAt: an unclean start with another in the hour before it is the same loop", () => {
    const all = allStarts([`${T} boot`, `${T + 600} boot`, `${T + 5000} boot`].join("\n"), "");
    expect(rearmAt([], all, T - 1, T + 6000)).toBe(T);
    expect(rearmAt([], all, T, T + 6000)).toBe(T + 5000);
  });
});

describe("item C: the 3-hour gap never holds back what needs him", () => {
  test("a clean message, then a crash loop 30 minutes on: \"This needs you\" at the first crash", () => {
    const w = world();
    sim(w, [{ t: OLD }, ...every(T, 7, 8 * M), ...every(T + 78 * M, 9, 6 * M, true)], { from: T, until: T + 4 * H });
    expect(w.told()).toEqual([[T + 48 * M, "burst-clean"], [T + 78 * M, "burst-needs"]]);
    // The counts dip under at T + 80 and the crash loop takes them over again (13 in the day) at T + 108: within the
    // hour after "This needs you", the same burst, not a third message.
  });
  test("a clean burst settles and ends; a crash loop trips a new burst within 3 hours of its message: told at the crash trip", () => {
    const w = world();
    sim(w, [{ t: OLD }, ...every(T, 7, 8 * M), ...every(T + 130 * M, 9, 6 * M, true)], { from: T, until: T + 5 * H });
    // The sixth crash takes every start together over 12 in the day: the trip.
    expect(w.told()).toEqual([[T + 48 * M, "burst-clean"], [T + 160 * M, "burst-needs"]]);
  });
  test("a clean message held by the gap is kept in the burst record with its due time, and survives a restart", () => {
    const starts = [{ t: OLD }, ...every(T, 7, 8 * M), ...every(T + 120 * M, 6, 8 * M)];
    const w1 = world();
    const s1 = sim(w1, starts, { from: T, until: T + 165 * M });
    expect(w1.told()).toEqual([[T + 48 * M, "burst-clean"]]);
    expect(readBurst(s1.last()).cur).toMatchObject({ trippedAt: T + 160 * M, pending: { kind: "burst-clean", due: T + 48 * M + BURST_GAP_S } });
    // The App is down from just after the trip; a new container starts at T + 230 minutes, after the due time.
    const w2 = world();
    sim(w2, [...starts, { t: T + 230 * M }], { from: T, until: T + 6 * H, dead: [[T + 161 * M, T + 231 * M]] });
    expect(w2.told()).toEqual([[T + 48 * M, "burst-clean"], [T + 230 * M, "burst-clean"]]);
    expect(BURST_GAP_S).toBe(3 * H);
  });
});

describe("item D: delivery, at least once to the notifier and one message per id", () => {
  test("killed inside the notifier before the transport call: sent at the next pass, once", () => {
    const nt = realNotice();
    let killed = 0;
    const w = world({ notice: (_c, a) => {
      if (a[0] === "tell" && a[1].startsWith("burst") && killed++ === 0) throw new Error("killed");
      return nt.run(...a);
    } });
    const s = sim(w, [{ t: OLD }, ...every(T, 7, 2 * M)], { from: T, until: T + 30 * M });
    expect(w.told()).toEqual([[T + 12 * M, "burst-needs"], [T + 15 * M, "burst-needs"]]);
    expect(nt.sent().length).toBe(1);
    expect(nt.sent()[0]).toStartWith("This needs you: ");
    expect(readBurst(s.last()).cur).toMatchObject({ first: { kind: "burst-needs", at: T + 15 * M } });
  });
  test("killed after the transport took it, before the record: told again with the same id, and his bot has it once", () => {
    const nt = realNotice();
    let killed = 0;
    const w = world({ notice: (_c, a) => {
      const r = nt.run(...a);
      if (a[0] === "tell" && a[1].startsWith("burst") && killed++ === 0) throw new Error("killed");
      return r;
    } });
    sim(w, [{ t: OLD }, ...every(T, 7, 2 * M)], { from: T, until: T + 30 * M });
    const ids = w.notices.filter((x) => x.a[0] === "tell").map((x) => x.a[3]);
    expect(ids.length).toBe(2);
    expect(ids[0]).toBe(ids[1]);
    expect(nt.sent().length).toBe(1);
  });
  test("a notifier that keeps failing: tried again at 5, 10, 20, 40 minutes, then hourly, logged as ATTENTION from the fifth failure", () => {
    let fails = 7;
    const w = world({ notice: (_c, a) => (a[0] === "tell" && a[1].startsWith("burst") && fails-- > 0 ? 3 : 0) });
    const logs: string[] = [];
    const orig = console.log;
    console.log = (m: string) => { logs.push(String(m)); };
    let s;
    try { s = sim(w, [{ t: OLD }, ...every(T, 7, 2 * M)], { from: T, until: T + 6 * H }); } finally { console.log = orig; }
    // The first try at the trip (T + 12), each next at the first pass after its wait.
    expect(w.told().map(([t]) => ((t as number) - T) / M)).toEqual([12, 20, 30, 50, 90, 150, 210, 270]);
    expect(w.told().every(([, k]) => k === "burst-needs")).toBe(true);
    expect(logs.filter((l) => l.includes("ATTENTION") && l.includes("wasn't taken by the notifier")).length).toBe(3);
    expect(readBurst(s!.last()).lastToldAt).toBe(T + 270 * M);
    expect([1, 2, 3, 4, 5, 6].map(sendBackoff)).toEqual([300, 600, 1200, 2400, 3600, 3600]);
  });
  test("notice.sh: an id is told as sent (exit 0) only once a channel took it; 3 while none has; never sent twice", () => {
    const nt = realNotice();
    nt.alert(false);
    expect(nt.run("tell", "burst-needs", "x", "100-aaaaaaaa-b")).toBe(3);
    expect(nt.run("tell", "burst-needs", "x", "100-aaaaaaaa-b")).toBe(3);
    expect(nt.sent()).toEqual([]);
    nt.alert(true);
    expect(nt.run("tell", "burst-needs", "x", "100-aaaaaaaa-b")).toBe(0);
    expect(nt.run("tell", "burst-needs", "x", "100-aaaaaaaa-b")).toBe(0);
    // The second message of the same burst has its own id: it goes.
    expect(nt.run("tell", "burst-clean", "y", "100-aaaaaaaa-a")).toBe(0);
    expect(nt.run("tell", "burst-needs", "x", "200-bbbbbbbb-b")).toBe(0);
    expect(nt.sent().length).toBe(3);
    // A burst's end is no message to his bot.
    expect(nt.run("clear", "burst")).toBe(0);
    expect(nt.sent().length).toBe(3);
  });
});

describe("item E: only a Ship pass that names Cain excuses a start, within the cap", () => {
  const P = T;
  const loop = every(P + M, 20, 7 * M);
  test("a pass for the other App during a requested-restart loop of Cain's excuses nothing", () => {
    const w = world();
    const s = sim(w, [{ t: OLD }, ...loop.filter((x) => x.t <= P + 44 * M)], { from: T, until: P + 44 * M, passes: [{ t: P, apps: [HARNESS] }] });
    expect(countedBoots(s.last(), P + 44 * M).planned).toBe(0);
    // The seventh requested start (P + 43) trips it, told at once.
    expect(w.told()).toEqual([[P + 43 * M, "burst-clean"]]);
    const w2 = world();
    const s2 = sim(w2, [{ t: OLD }, ...loop.filter((x) => x.t <= P + 44 * M)], { from: T, until: P + 44 * M, passes: [P] });
    expect(countedBoots(s2.last(), P + 44 * M).planned).toBe(1);
    expect(w2.told()).toEqual([]);
    // One naming none excuses nothing either.
    expect(shipPassTimes(JSON.stringify({ format: 2, spent: [{ state: "passed", at: P * 1000 }, { state: "passed", at: P * 1000, accepted: [{ app: HARNESS }] }] })))
      .toEqual({ times: [], odd: [], others: 2 });
  });
  test("5 abandoned Ship passes during a loop: no more than 3 excuses in the day", () => {
    const w = world();
    const passes = [0, 50, 100, 150, 200].map((m) => P + m * M);
    const s = sim(w, [{ t: OLD }, ...every(P + M, 40, 7 * M)], { from: T, until: P + 5 * H, passes });
    // While each of the first three is open it excuses one start; the fourth and fifth, none.
    expect([10, 60, 110, 160, 210].map((m) => countedBoots(s.last(), P + m * M).planned)).toEqual([1, 1, 1, 0, 0]);
    expect(countedBoots(s.last(), P + 210 * M).passOnly).toBe(3);
    // An install the same day past those three places is counted.
    const I = P + 300 * M;
    const boots = [...every(P + M, 40, 7 * M).map((x) => `${x.t} asked`), `${I - 300} asked`, `${I} asked`].join("\n");
    expect(excuseInstalls(boots, [I], passes, I + M, [I - 20]).planned).toBe(0);
    expect(excuseInstalls(boots, [I], passes.slice(0, 2), I + M, [I - 20]).planned).toBe(2);
  });
});

describe("item F: the backup's start is the requested start within 10 minutes before the update's stop", () => {
  test("an unrelated requested restart 20 minutes before an install, after its Ship pass, is counted", () => {
    const w = world();
    const I = T + H;
    const s = sim(w, [{ t: OLD }, { t: I - 20 * M }, { t: I, version: "0.21.0" }], { from: T, until: I + 10 * M, passes: [I - 25 * M] });
    const c = countedBoots(s.last(), I + M);
    expect(c.planned).toBe(1);
    expect(c.text.split("\n").filter((l) => l.includes("asked"))).toEqual([`${I - 20 * M} asked`]);
    // The real backup, 8 minutes before: excused.
    const w2 = world();
    const s2 = sim(w2, [{ t: OLD }, { t: I - 20 * M }, { t: I - 8 * M }, { t: I, version: "0.21.0" }], { from: T, until: I + 10 * M, passes: [I - 25 * M] });
    expect(countedBoots(s2.last(), I + M).planned).toBe(2);
    expect(BACKUP_LEAD_S).toBe(10 * M);
  });
  test("by role, from the stop times: an asked restart right after an install is not excused; a plain boot never is", () => {
    const I = T + H;
    const out = excuseInstalls([`${I - 300} asked`, `${I} asked`, `${I + 60} asked`].join("\n"), [I], [], I + 100, [I - 20]);
    expect(out.text).toBe(`${I + 60} asked`);
    expect(out.planned).toBe(2);
    expect(INSTALL_SETTLE_S).toBe(120);
    expect(excuseInstalls([`${I - 300} boot`, `${I} boot`].join("\n"), [I], [], I + 10, [I - 20]).planned).toBe(0);
    // A backup more than 10 minutes before the update's stop, though the update's start came later still: counted.
    expect(excuseInstalls([`${I - 700} asked`, `${I} asked`].join("\n"), [I], [], I + 10, [I - 60]).planned).toBe(1);
    expect(stopTimes(`${I - 20} trap 30ms\n${I - 19} finish promoted 40ms\n`)).toEqual([I - 20]);
  });
  test("overlapping installs never excuse one start twice", () => {
    const I = T + H;
    const out = excuseInstalls([`${I - 120} asked`, `${I} asked`, `${I + 600} asked`].join("\n"), [I, I + 600], [], I + 700);
    expect(out.planned).toBe(3);
    expect(excuseInstalls([`${I - 120} asked`, `${I} asked`, `${I + 480} asked`, `${I + 600} asked`].join("\n"), [I, I + 600], [], I + 700).planned).toBe(4);
  });
  test("a real loop among several installs is still told, at the start that crossed it", () => {
    const w = world();
    const ins = [T, T + 20 * M, T + 40 * M];
    const real: Start[] = [13, 16, 33, 36, 53, 56, 59].map((m) => ({ t: T + m * M }));
    const s = sim(w, [{ t: OLD }, ...ins.flatMap((t, i) => [{ t: t + 2 * M }, { t: t + 10 * M, version: `0.21.${i}` }]), ...real], { from: T, until: T + 3 * H, passes: ins });
    expect(countedBoots(s.last(), T + 59 * M).planned).toBe(6);
    expect(w.tells()).toEqual([{ t: T + 59 * M, kind: "burst-clean", cause: "7 restarts in an hour: 7 requested; the last under a minute ago; since the update to Cain 0.21.2, installed 9 minutes ago" }]);
  });
});

describe("the bound: 3 installs (6 starts) a day", () => {
  test("4 installs in an hour: 6 starts excused, 2 counted, no burst", () => {
    const w = world();
    const ins = [0, 15, 30, 45].map((m) => T + m * M);
    const s = sim(w, [{ t: OLD }, ...ins.flatMap((t, i) => [{ t: t + M }, { t: t + 4 * M, version: `0.21.${i}` }])], { from: T, until: T + 2 * H, passes: ins });
    const c = countedBoots(s.last(), T + 50 * M);
    expect([c.planned, c.installs, c.unexcused]).toEqual([6, 4, 1]);
    expect(w.tells()).toEqual([]);
  });
  test("7 installs in an hour: past the bound the starts count, and the message names the installs", () => {
    const w = world();
    const ins = Array.from({ length: 7 }, (_, i) => T + i * 8 * M);
    sim(w, [{ t: OLD }, ...ins.flatMap((t, i) => [{ t: t + M }, { t: t + 4 * M, version: `0.21.${i}` }])], { from: T, until: T + 3 * H, passes: ins });
    // The 4th to 7th installs' 8 starts are counted. The seventh of them (the 7th install's backup, T + 49) trips it;
    // the 7th install's own start (T + 52) is the fourth counted start within 10 minutes of that: fast, so at once.
    expect(w.told()).toEqual([[T + 49 * M, "burst-clean"], [T + 52 * M, "burst-needs"]]);
    expect(w.tells()[1].cause).toBe("8 restarts in an hour: 8 requested; the last under a minute ago; 7 installs of Cain in 24 hours, the starts of 4 counted; since the update to Cain 0.21.6, installed a minute ago");
  });
});

describe("item G: the words report facts", () => {
  test("every burst message gives the restart count, the kinds and the minutes since the last restart", () => {
    const w = world();
    sim(w, [{ t: OLD }, ...every(T, 13, H), ...every(T + 18 * H, 9, 6 * M, true)], { from: T, until: T + 21 * H });
    const w2 = world();
    sim(w2, [{ t: OLD }, ...every(T, 25, 45 * M)], { from: T, until: T + 20 * H });
    const causes = [...w.tells(), ...w2.tells()].map((x) => x.cause);
    expect(causes.length).toBe(4);
    for (const c of causes) { expect(c).toMatch(COUNTS); expect(c).toMatch(LAST); }
  });
  test("\"Nothing for you to do\" only in the clean message, and it says \"unless they continue\"", () => {
    const [ct, cm] = msg("burst-clean", "7 restarts in an hour: 7 requested; the last under a minute ago");
    expect(ct).toBe("Cain's App was restarted many times");
    expect(cm).toStartWith("Nothing for you to do unless they continue: ");
    expect(cm).toContain("(7 restarts in an hour: 7 requested; the last under a minute ago)");
    expect(cm).toContain("a follow-up comes within the hour");
    const [nt, nm] = msg("burst-needs", "9 restarts in an hour: 9 plain (no stop requested); the last 2 minutes ago");
    expect(nt).toBe("Cain's App keeps being restarted");
    expect(nm).toStartWith("This needs you: ");
    expect(nm.toLowerCase()).not.toContain("nothing for you to do");
    const nsh = readFileSync(NOTICE, "utf8");
    expect(nsh).toContain(`burst) CT="Cain's App is steady again"; CM="Cain's App is steady again: its restarts are back under their limits." ;;`);
    for (const k of ["burst-needs", "burst-clean", "probe-units"]) expect(msg(k, "x").join("\n")).not.toContain("—");
    // A long cause isn't cut short.
    const long = `${"9 restarts in an hour: 9 plain (no stop requested); the last 2 minutes ago; "}7 installs of Cain in 24 hours, the starts of 4 counted; since the update to Cain 0.21.6, installed 3 minutes ago`;
    expect(msg("burst-needs", long)[1]).toContain(`(${long})`);
  });
});

describe("item H: a boots file mostly out of range is an alarm he sees", () => {
  test("more than a tenth of its lines out of range: told; back to a tenth or less: down", () => {
    const w = world();
    const p = w.at();
    mkdirSync(p.dir, { recursive: true, mode: 0o700 });
    const good = Array.from({ length: 8 }, (_, i) => `${T - 20 * H + i * H} asked`);
    writeFileSync(p.boots, [...good, `${T * 1000} asked`, `${(T + 1) * 1000} asked`].join("\n") + "\n");
    checkBurst(p, T, w.n);
    expect(w.notices.map((x) => x.a)).toEqual([["tell", "probe-units", "2 of 10 lines"]]);
    checkBurst(p, T + 300, w.n);
    expect(w.notices.length).toBe(1);
    writeFileSync(p.boots, [...good, `${T * 1000} asked`, `${T} asked`].join("\n") + "\n");
    checkBurst(p, T + 600, w.n);
    expect(w.notices.map((x) => x.a)).toEqual([["tell", "probe-units", "2 of 10 lines"], ["clear", "units"]]);
    const [t, m] = msg("probe-units", "2 of 10 lines");
    expect(t).toBe("Cain's restart records can't be read");
    expect(m).toStartWith("This needs you: ");
  });
});

describe("units, from the writers themselves", () => {
  test("the probe writes its boots and installs files in seconds; the link writes the Ship pass's \"at\" in milliseconds, with the Apps it installs", async () => {
    const w = world();
    const p = w.at("c0");
    recordInstall(p, "0.21.0", T);
    recordBoot(p, T, w.n, "a".repeat(16));
    expect(readFileSync(p.installs, "utf8")).toBe(`${T} 0.21.0\n`);
    expect(readFileSync(p.boots, "utf8")).toMatch(new RegExp(`^${T} (boot|update|asked)\\n$`));
    // The link's own writer (link/ship-pass.ts), its clock in milliseconds as in link/main.ts (Date.now).
    const NOW = T * 1000;
    const PR = "https://github.com/HyndeSyte/harness/pull/46", SHA = "0123456789abcdef0123456789abcdef01234567";
    const token = makeToken(claimFor(PR, SHA, NOW)!, (d) => edSign(null, d, SHIP_KEYS.privateKey));
    const run = async (app: string) => {
      const ACC = { app, attempt: "ship-46-x-01234567", backup: "kb1", from: "0.24.0", to: "0.24.1" };
      let file: string | null = null;
      const d: LinkDeps = {
        pub: () => SHIP_PUB, now: () => NOW, load: () => file, store: (t) => { file = t; },
        register: (_tok, _c, done, note) => { note({ apps: 1 }); note({ attempt: ACC.attempt }); done({ ok: true, accepted: [ACC], said: [], fp: keyFingerprint(SHIP_PUB) }); },
        claim: async () => ({ status: 200, body: { status: "claimed", id: ACC.attempt, app: ACC.app, from_version: ACC.from, to_version: ACC.to, backup: ACC.backup,
          claim: "claim-0123456789abcdef", until: new Date(NOW + 1_800_000).toISOString(), key_fp: keyFingerprint(SHIP_PUB), key_confirmed_at: new Date(NOW - 3_600_000).toISOString(),
          state_created: new Date(NOW - 7_200_000).toISOString(), enroll_id: "0123456789abcdef", counter: 10 } }),
        cancel: () => {}, enrollment: { load: () => null, store: () => {} }, log: () => {},
      };
      expect((await linkShipPass(d, { token })).status).toBe("ok");
      return file!;
    };
    const cain = await run(CAIN);
    const rec = JSON.parse(cain);
    expect(rec.spent[0]).toMatchObject({ state: "passed", at: NOW, accepted: [{ app: CAIN }] });
    expect(isMillis(rec.spent[0].at)).toBe(true);
    expect(shipPassTimes(cain)).toEqual({ times: [T], odd: [], others: 0 });
    expect(shipPassTimes(await run(HARNESS))).toEqual({ times: [], odd: [], others: 1 });
  });
  test("a value off by 1000x is set aside and logged once, never used to place a window", () => {
    expect(isSeconds(T)).toBe(true); expect(isSeconds(T * 1000)).toBe(false);
    expect(isMillis(T * 1000)).toBe(true); expect(isMillis(T)).toBe(false);
    const acc = [{ app: CAIN }];
    expect(shipPassTimes(JSON.stringify({ format: 2, spent: [{ state: "passed", at: T, accepted: acc }, { state: "passed", at: T * 1000, accepted: acc }, { state: "refused", at: T * 1000, accepted: acc }, { state: "passed", at: 0 }] })))
      .toEqual({ times: [T], odd: [T], others: 0 });
    expect(installTimes(`${T * 1000} 0.21.0\n${T} 0.21.1\n`, [0])).toEqual({ times: [T], odd: [T * 1000] });
    const out = excuseInstalls(`${T * 1000} asked\n${T} asked`, [T], [], T + 10);
    expect(out.odd).toEqual([String(T * 1000)]);
    expect(out.text).toBe("");
    expect(shipPassTimes("not json")).toEqual({ times: [], odd: [], others: 0 });
    expect(shipPassTimes(null)).toEqual({ times: [], odd: [], others: 0 });
    const w = world();
    const p = w.at();
    mkdirSync(p.dir, { recursive: true, mode: 0o700 });
    writeFileSync(p.installs, `${T * 1000} 0.21.0\n`);
    const logs: string[] = [];
    const orig = console.log;
    console.log = (m: string) => { logs.push(m); };
    try { countedBoots(p, T); countedBoots(p, T + 300); } finally { console.log = orig; }
    expect(logs.filter((l) => l.includes("isn't in the unit it should be")).length).toBe(1);
  });
});

describe("the crossing, and the groups before 0.20.6", () => {
  test("the crossing is the latest start where the counts went from under to over", () => {
    const asked = [0, 1, 2, 3, 4, 5, 6].map((i) => T + i * 300);
    const all = allStarts(asked.map((t) => `${t} asked`).join("\n"), "");
    expect(crossingAt(asked, all, T + 1900)).toBe(T + 1800);
    expect(crossingAt(asked, all, T + 1900, T + 1800)).toBeNull();
    expect(crossingAt(asked.slice(0, 6), allStarts(asked.slice(0, 6).map((t) => `${t} asked`).join("\n"), ""), T + 1900)).toBeNull();
    expect(tooManyAll(allStarts(Array.from({ length: 9 }, (_, i) => `${T - i * 60} asked`).join("\n"), ""), T)).toBe(true);
    expect(OPEN_PASS_S).toBe(45 * M);
  });
  test("a burst raised before 0.20.6 (its asked and all groups) comes down once and is never raised again", () => {
    const w = world();
    const p = w.at();
    mkdirSync(p.dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${p.alarmed}-asked`, `${T}\n`);
    writeFileSync(`${p.alarmed}-all`, `${T}\n`);
    checkBoots(p, T + 60, w.n);
    expect(w.notices.map((x) => x.a)).toEqual([["clear", "asked"], ["clear", "all"]]);
    checkBoots(p, T + 120, w.n);
    expect(w.notices.length).toBe(2);
    expect(existsSync(`${p.alarmed}-asked`)).toBe(false);
  });
  test("notice.sh: both burst kinds are one group, cleared as one, sent once to Home Assistant, and their end is no message", () => {
    const nsh = readFileSync(NOTICE, "utf8");
    expect(nsh).toContain("burst-clean|burst-needs) echo burst ;;");
    expect(nsh).toContain('burst) groups="burst" ;;');
    expect(nsh).toMatch(/GROUPS_ALL="[^"]* burst units [^"]*"/);
    expect(nsh).toContain('if [ "$discord" = 1 ] && [ "$G" != burst ]; then discord_send "$CM"');
    expect(nsh).toContain('[ "$kind" != self-off ] && [ "${kind#burst-}" = "$kind" ]');
  });
});

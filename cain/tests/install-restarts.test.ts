// Cain 0.20.6: planned installs don't count toward the restart alarms, and one burst is one message that
// says whether he needs to do anything. On Dec 1 three installs of Cain (each with Home Assistant's cold
// backup of the App: a stop and a start, then the update's stop and the new version's start) made four
// false alarms at once.
// Round 1 of its review: every scenario runs on a simulated clock, each start in a new container (a new /run)
// with /data kept, the probe's 5-minute pass as the timer, and asserts the message's kind and the time it went.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sign as edSign } from "node:crypto";
import {
  BURST_GAP_S, BURST_WAIT_S, burstVerdict, crossingAt, excuseInstalls, INSTALL_SETTLE_S, installTimes, isMillis, isSeconds, OPEN_PASS_S, parseAsked,
  QUIET_S, shipPassTimes, tooManyAll, tooManyAsked, allStarts,
} from "../rootfs/opt/cain/probe/core";
import { checkBoots, checkStarts, countedBoots, paths, readBurst, recordBoot, recordInstall, sessionStart, stopAsked, stopFinish } from "../rootfs/opt/cain/probe/main";
import { shipPass as linkShipPass, keyFingerprint, type PassDeps as LinkDeps } from "../rootfs/opt/cain/link/ship-pass";
import { claimFor, makeToken } from "../rootfs/opt/cain/ship-token";
import { SHIP_KEYS, SHIP_PUB } from "./link-rig";

const ROOT = join(import.meta.dir, "..");
const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
const T = 1_796_000_100;                                    // a fixed time, seconds, on the probe's 5-minute beat (T % 300 = 0)
const H = 3600, M = 60;
const msg = (k: string, c = "") => Bun.spawnSync(["bash", NOTICE, "text", k, c]).stdout.toString().split("\n");

type Told = { t: number; a: string[] };
// A simulated Pi. Each start is a new container (its own /run), /data/probe is kept. pass(t): the link lets a Ship
// run through at t (its record keeps milliseconds, as link/ship-pass.ts does).
function world(o: { notice?: (clock: number, a: string[]) => number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cain-installs-"));
  const notices: Told[] = [];
  let clock = 0;
  const n = (...a: string[]) => { notices.push({ t: clock, a }); return o.notice ? o.notice(clock, a) : 0; };
  const passes = join(dir, "trust", "ship-passes.json");
  const at = (r = "run") => paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, r), PROBE_SHIP_PASSES: passes });
  const passAt: number[] = [];
  const shipPass = (t: number) => {
    passAt.push(t);
    mkdirSync(join(dir, "trust"), { recursive: true });
    writeFileSync(passes, JSON.stringify({ format: 2, spent: passAt.map((x, i) => ({ id: `p${i}`, exp: x + 7200, state: "passed", at: x * 1000 })) }));
  };
  const tells = () => notices.filter((x) => x.a[0] === "tell").map((x) => ({ t: x.t, kind: x.a[1], cause: x.a[2] }));
  return { dir, notices, n, at, shipPass, tells, setClock: (t: number) => { clock = t; } };
}
type W = ReturnType<typeof world>;
// A start: asked (the Supervisor stopped the container before it), or crash (the container ended with no stop:
// a plain boot). version: the start runs a new version (an install's own start).
type Start = { t: number; crash?: boolean; version?: string };
// Runs starts, Ship passes and the probe's 5-minute passes (from `from` to `until`) in time order. dead: spans
// with no probe pass (the App killed). A notice that throws (a kill mid-send) ends that call, as a kill would.
function sim(w: W, starts: Start[], o: { from: number; until: number; passes?: number[]; dead?: [number, number][] }) {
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
  for (const t of o.passes ?? []) ev.push({ t, o: 0, f: () => w.shipPass(t) });
  for (let t = o.from; t <= o.until; t += 300) {
    if ((o.dead ?? []).some(([a, b]) => t >= a && t < b)) continue;
    ev.push({ t, o: 2, f: () => { if (cur < 0) return; const p = w.at(`c${cur}`); w.setClock(t); checkStarts(p, t, w.n); checkBoots(p, t, w.n); } });
  }
  ev.sort((a, b) => a.t - b.t || a.o - b.o);
  for (const e of ev) { try { e.f(); } catch (err) { if ((err as Error).message !== "killed") throw err; } }
  return { last: () => w.at(`c${cur}`) };
}
// One install the Ship way: the link lets the run through (its pass), Home Assistant's cold backup stops and
// starts the App, then the update stops it and starts the new version.
const install = (t: number, version: string): Start[] => [{ t: t + 2 * M }, { t: t + 10 * M, version }];
const OLD = T - 2 * 86400;                                  // a first boot long before, so no plain boot is in the windows

describe("starts of an install and its backup are not counted (0.20.6)", () => {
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

describe("item 1: never \"Nothing for you to do\" for a loop that hasn't stopped", () => {
  for (const period of [20, 45]) {
    test(`an asked restart every ${period} minutes for 24 hours: one "This needs you", an hour after it trips, never "Nothing for you to do"`, () => {
      const w = world();
      const loop: Start[] = Array.from({ length: Math.floor(24 * 60 / period) + 1 }, (_, i) => ({ t: T + i * period * M }));
      sim(w, [{ t: OLD }, ...loop], { from: T, until: T + 24 * H });
      // The 13th asked start in a day trips the day window; the App stays up longer than 15 minutes between
      // restarts, but its counts never come back under, so it never settles.
      const trip = T + 12 * period * M;
      expect(w.tells()).toEqual([{ t: trip + BURST_WAIT_S, kind: "burst-needs", cause: expect.stringMatching(/^asked to restart \d+ in 24 hours; \d+ starts in 24 hours: \d+ asked$/) }]);
    });
  }
  test("a crash loop (plain boots, no stop asked) is \"This needs you\" at once, whatever the quiet time after it", () => {
    const w = world();
    const loop: Start[] = Array.from({ length: 9 }, (_, i) => ({ t: T + i * 6 * M, crash: true }));
    sim(w, [{ t: OLD }, ...loop], { from: T, until: T + 3 * H });
    expect(w.tells().filter((x) => x.kind.startsWith("burst"))).toEqual([{ t: T + 48 * M, kind: "burst-needs", cause: "9 starts in an hour: 9 plain" }]);
  });
  test("asked restarts that stop and settle: \"Nothing for you to do\" once the counts are back under and the App was up 15 minutes", () => {
    const w = world();
    const loop: Start[] = Array.from({ length: 7 }, (_, i) => ({ t: T + i * 8 * M }));
    sim(w, [{ t: OLD }, ...loop], { from: T, until: T + 4 * H });
    // Back under when the first leaves the hour (T + 1 hour), up 15 minutes since T + 48 minutes: the pass at T + 65.
    expect(w.tells()).toEqual([{ t: T + 65 * M, kind: "burst-settled", cause: "asked to restart 7 in 60 minutes" }]);
    expect(msg("burst-settled", "asked to restart 7 in 60 minutes")[1]).toMatch(/^Nothing for you to do: /);
    expect(msg("burst-needs", "x")[1]).toMatch(/^This needs you: /);
    // Down once, at the next pass; a settled burst says nothing more to his bot (notice.sh).
    expect(w.notices.filter((x) => x.a[0] === "clear")).toEqual([{ t: T + 70 * M, a: ["clear", "burst"] }]);
  });
});

describe("item 2: the message doesn't depend on the App staying alive", () => {
  test("the burst is kept in /data the moment it trips, before anything is sent", () => {
    const w = world();
    const loop: Start[] = Array.from({ length: 7 }, (_, i) => ({ t: T + i * 8 * M }));
    const s = sim(w, [{ t: OLD }, ...loop], { from: T, until: T + 48 * M });
    const b = readBurst(s.last());
    expect(b.cur).toMatchObject({ trippedAt: T + 48 * M, kinds: ["asked"], unclean: false });
    expect(b.cur!.id).toMatch(/^\d+-[0-9a-f]{8}$/);
    expect(b.cur!.told).toBeUndefined();
    expect(w.tells()).toEqual([]);
  });
  test("killed between the trip and the verdict: an untold burst goes at the very next start, as \"This needs you\"", () => {
    const w = world();
    const loop: Start[] = Array.from({ length: 7 }, (_, i) => ({ t: T + i * 8 * M }));
    // The App dies right after the seventh start (no probe passes), and next starts 2 hours later.
    const back = T + 48 * M + 2 * H + 7;
    sim(w, [{ t: OLD }, ...loop, { t: back, crash: true }], { from: T, until: back + H, dead: [[T + 48 * M + 1, back]] });
    // The counts as they stood at the trip (the hour has long passed).
    expect(w.tells()).toEqual([{ t: back, kind: "burst-needs", cause: "asked to restart 7 in 60 minutes" }]);
  });
  test("a fast loop (4 or more counted starts within 10 minutes of the trip) is \"This needs you\" at once", () => {
    const w = world();
    const loop: Start[] = Array.from({ length: 7 }, (_, i) => ({ t: T + i * 2 * M }));
    sim(w, [{ t: OLD }, ...loop], { from: T, until: T + 2 * H });
    expect(w.tells()).toEqual([{ t: T + 12 * M, kind: "burst-needs", cause: "asked to restart 7 in 60 minutes" }]);
  });
  test("killed between the send and recording it: told again with the same id, and his bot gets it once", () => {
    const dir = mkdtempSync(join(tmpdir(), "cain-notice-"));
    mkdirSync(join(dir, "opt"), { recursive: true });
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\necho "$1" >> "${dir}/sent"\n`, { mode: 0o755 });
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json") };
    let killed = 0;
    const ids: string[] = [];
    const w = world({ notice: (_c, a) => {
      const r = Bun.spawnSync(["bash", NOTICE, ...a], { env }).exitCode ?? 1;
      if (a[0] === "tell" && a[1].startsWith("burst")) { ids.push(a[3]); if (killed++ === 0) throw new Error("killed"); }
      return r;
    } });
    const loop: Start[] = Array.from({ length: 7 }, (_, i) => ({ t: T + i * 2 * M }));
    const s = sim(w, [{ t: OLD }, ...loop], { from: T, until: T + 30 * M });
    // Sent at the trip, the kill before it was kept; the next pass tells it again, with the same id.
    expect(w.tells().map((x) => [x.t, x.kind])).toEqual([[T + 12 * M, "burst-needs"], [T + 15 * M, "burst-needs"]]);
    expect(ids[0]).toBe(ids[1]);
    expect(readFileSync(join(dir, "sent"), "utf8").trim().split("\n").length).toBe(1);
    expect(readFileSync(join(dir, "sent"), "utf8")).toStartWith("This needs you: ");
    expect(readBurst(s.last()).cur).toMatchObject({ told: "burst-needs", toldAt: T + 15 * M });
  });
  test("notice.sh: a new id is a new message even with the same words; the same id never is", () => {
    const dir = mkdtempSync(join(tmpdir(), "cain-notice-"));
    mkdirSync(join(dir, "opt"), { recursive: true });
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\necho "$1" >> "${dir}/sent"\n`, { mode: 0o755 });
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json") };
    const run = (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env }).exitCode;
    expect(run("tell", "burst-needs", "x", "100-aaaaaaaa")).toBe(0);
    expect(run("tell", "burst-needs", "x", "100-aaaaaaaa")).toBe(0);
    expect(run("tell", "burst-settled", "y", "100-aaaaaaaa")).toBe(0);   // the same burst, judged again after a crash
    expect(run("tell", "burst-needs", "x", "200-bbbbbbbb")).toBe(0);
    expect(readFileSync(join(dir, "sent"), "utf8").trim().split("\n").length).toBe(2);
  });
});

describe("item 3: a Ship pass with no install yet", () => {
  test("during an asked-restart loop: it excuses one start for 45 minutes; then the starts count and the burst trips when they crossed", () => {
    const P = T;
    const loop: Start[] = Array.from({ length: 20 }, (_, i) => ({ t: P + M + i * 7 * M }));
    const w = world();
    const s = sim(w, [{ t: OLD }, ...loop.filter((x) => x.t <= P + 44 * M)], { from: T, until: P + 44 * M, passes: [P] });
    // Seven asked starts by P + 43 minutes, one excused while the pass is open (the first after it): six counted.
    expect(countedBoots(s.last(), P + 44 * M).planned).toBe(1);
    expect(readBurst(s.last()).cur).toBeNull();
    const w2 = world();
    const s2 = sim(w2, [{ t: OLD }, ...loop], { from: T, until: P + 2 * H, passes: [P] });
    // The pass closes at P + 45 minutes (not the token's 2 hours) with no install: its start counts again, and the
    // burst's trip is the seventh start (P + 43), where the recount went over, not the pass that noticed it.
    expect(countedBoots(s2.last(), P + 45 * M).planned).toBe(0);
    expect(readBurst(s2.last()).cur!.trippedAt).toBe(P + 43 * M);
    // Not fast (three counted starts within 10 minutes of it): an hour after the trip, at the next pass.
    expect(w2.tells()).toEqual([{ t: P + 105 * M, kind: "burst-needs", cause: "asked to restart 8 in 60 minutes; 15 starts in 24 hours: 15 asked" }]);
    expect(OPEN_PASS_S).toBe(45 * M);
  });
});

describe("item 4: the excuse is bounded, 3 installs (6 starts) a day", () => {
  test("4 installs in an hour: 6 starts excused, 2 counted, no burst", () => {
    const w = world();
    const ins = [0, 15, 30, 45].map((m) => T + m * M);
    const s = sim(w, [{ t: OLD }, ...ins.flatMap((t, i) => [{ t: t + M }, { t: t + 4 * M, version: `0.21.${i}` }])], { from: T, until: T + 2 * H, passes: ins });
    const c = countedBoots(s.last(), T + 50 * M);
    expect([c.planned, c.installs, c.unexcused]).toEqual([6, 4, 1]);
    expect(w.tells()).toEqual([]);
  });
  test("7 installs in an hour: past the bound the starts count, and the one message names the installs", () => {
    const w = world();
    const ins = Array.from({ length: 7 }, (_, i) => T + i * 8 * M);
    sim(w, [{ t: OLD }, ...ins.flatMap((t, i) => [{ t: t + M }, { t: t + 4 * M, version: `0.21.${i}` }])], { from: T, until: T + 3 * H, passes: ins });
    const told = w.tells();
    expect(told.length).toBe(1);
    // The 4th to 7th installs' 8 starts are counted. The seventh of them (the 7th install's backup, T + 49) trips it;
    // the 7th install's own start (T + 52) is the fourth counted start within 10 minutes of that: fast, so at once.
    expect(told[0]).toEqual({ t: T + 52 * M, kind: "burst-needs", cause: "asked to restart 8 in 60 minutes; 7 installs of Cain in 24 hours, the starts of 4 counted; since the update to Cain 0.21.6, installed a minute ago" });
    expect(w.notices.find((x) => x.a[0] === "tell")!.a[3]).toStartWith(`${T + 49 * M}-`);
  });
});

describe("item 5: excused by role, not by position", () => {
  test("an asked restart right after an install (inside its 120 seconds) is not excused; the backup's and the update's are", () => {
    const I = T + H;
    const boots = [`${I - 300} asked`, `${I} asked`, `${I + 60} asked`].join("\n");
    const out = excuseInstalls(boots, [I], [], I + 100);
    expect(out.text).toBe(`${I + 60} asked`);
    expect(out.planned).toBe(2);
    expect(INSTALL_SETTLE_S).toBe(120);
  });
  test("a plain boot is never excused, in either role", () => {
    const I = T + H;
    expect(excuseInstalls([`${I - 300} boot`, `${I} boot`].join("\n"), [I], [], I + 10).planned).toBe(0);
  });
  test("overlapping windows never excuse one start twice, nor more than their roles", () => {
    const I = T + H;
    // Two installs from Home Assistant's page 10 minutes apart; the second has no backup of its own: the start just
    // before its update is the first install's update, already excused.
    const boots = [`${I - 120} asked`, `${I} asked`, `${I + 600} asked`].join("\n");
    const out = excuseInstalls(boots, [I, I + 600], [], I + 700);
    expect(out.planned).toBe(3);
    // Each with its own backup: four.
    expect(excuseInstalls([`${I - 120} asked`, `${I} asked`, `${I + 480} asked`, `${I + 600} asked`].join("\n"), [I, I + 600], [], I + 700).planned).toBe(4);
  });
  test("a real loop crossing its limit among several installs is still told, at the start that crossed it", () => {
    const w = world();
    const ins = [T, T + 20 * M, T + 40 * M];
    // Seven real asked restarts in the same hour, none in an install's backup-to-update span.
    const real: Start[] = [13, 16, 33, 36, 53, 56, 59].map((m) => ({ t: T + m * M }));
    const s = sim(w, [{ t: OLD }, ...ins.flatMap((t, i) => [{ t: t + 2 * M }, { t: t + 10 * M, version: `0.21.${i}` }]), ...real], { from: T, until: T + 3 * H, passes: ins });
    expect(countedBoots(s.last(), T + 59 * M).planned).toBe(6);
    // Tripped at the seventh real restart (T + 59), none of the installs' starts among the counted; it stops there,
    // so it is told once the hour is back under and the App was up 15 minutes.
    expect(w.tells()).toEqual([{ t: T + 75 * M, kind: "burst-settled", cause: "asked to restart 7 in 60 minutes; since the update to Cain 0.21.2, installed 25 minutes ago" }]);
    expect(w.notices.find((x) => x.a[0] === "tell")!.a[3]).toStartWith(`${T + 59 * M}-`);
  });
  test("an extra asked restart right after an install, in a loop: counted", () => {
    const w = world();
    const s = sim(w, [{ t: OLD }, ...install(T, "0.21.0"), { t: T + 11 * M }], { from: T, until: T + 20 * M, passes: [T] });
    const c = countedBoots(s.last(), T + 12 * M);
    expect(c.planned).toBe(2);
    expect(c.text.split("\n").filter((l) => l.endsWith("asked"))).toEqual([`${T + 11 * M} asked`]);
  });
});

describe("item 6: one burst, its end, and the next", () => {
  const first: Start[] = Array.from({ length: 7 }, (_, i) => ({ t: T + i * 8 * M }));
  test("settled, then one stray restart: no message", () => {
    const w = world();
    const s = sim(w, [{ t: OLD }, ...first, { t: T + 2 * H }], { from: T, until: T + 5 * H });
    expect(w.tells().map((x) => [x.t, x.kind])).toEqual([[T + 65 * M, "burst-settled"]]);
    expect(readBurst(s.last())).toMatchObject({ cur: null, lastToldAt: T + 65 * M, lastEnd: T + 70 * M });
  });
  test("settled, then the loop resumes: a new burst with its own id and trip time, told no sooner than 3 hours after the last message", () => {
    const w = world();
    const again: Start[] = Array.from({ length: 30 }, (_, i) => ({ t: T + 2 * H + i * 8 * M }));
    const s1 = sim(w, [{ t: OLD }, ...first], { from: T, until: T + 75 * M });
    const firstId = JSON.parse(readFileSync(`${s1.last().alarmed}-burst`, "utf8"));
    expect(firstId.cur).toBeNull();
    const w2 = world();
    const s2 = sim(w2, [{ t: OLD }, ...first, ...again], { from: T, until: T + 6 * H });
    const told = w2.tells();
    // The second burst trips at its sixth start (T + 2:40: 13 starts in the day); an hour on it would say it needs
    // him, but the last message was at T + 1:05, so it waits for T + 4:05.
    expect(told.map((x) => [x.t, x.kind])).toEqual([[T + 65 * M, "burst-settled"], [T + 65 * M + BURST_GAP_S, "burst-needs"]]);
    const b = readBurst(s2.last());
    expect(b.cur).toMatchObject({ trippedAt: T + 2 * H + 40 * M, told: "burst-needs", toldAt: T + 65 * M + BURST_GAP_S });
    expect(b.cur!.id.startsWith(`${T + 2 * H + 40 * M}-`)).toBe(true);
    expect(b.cur!.id).not.toBe(w2.notices.find((x) => x.a[0] === "tell")!.a[3]);
  });
});

describe("item 7: units, from the writers themselves", () => {
  test("the probe writes its boots and installs files in seconds; the link writes the Ship pass's \"at\" in milliseconds", async () => {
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
    const ACC = { app: "0fcc2575_harness", attempt: "ship-46-harness-01234567", backup: "kb1", from: "0.24.0", to: "0.24.1" };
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
    const rec = JSON.parse(file!);
    expect(rec.spent[0]).toMatchObject({ state: "passed", at: NOW });
    expect(isMillis(rec.spent[0].at)).toBe(true);
    expect(shipPassTimes(file)).toEqual({ times: [T], odd: [] });
  });
  test("a value off by 1000x is set aside and logged, never used to place a window", () => {
    expect(isSeconds(T)).toBe(true); expect(isSeconds(T * 1000)).toBe(false);
    expect(isMillis(T * 1000)).toBe(true); expect(isMillis(T)).toBe(false);
    // A Ship pass kept in seconds: ignored (it would otherwise open a window in 1970).
    expect(shipPassTimes(JSON.stringify({ format: 2, spent: [{ state: "passed", at: T }, { state: "passed", at: T * 1000 }, { state: "refused", at: T * 1000 }, { state: "passed", at: 0 }] })))
      .toEqual({ times: [T], odd: [T] });
    // An install or a boot kept in milliseconds: ignored.
    expect(installTimes(`${T * 1000} 0.21.0\n${T} 0.21.1\n`, [0])).toEqual({ times: [T], odd: [T * 1000] });
    const out = excuseInstalls(`${T * 1000} asked\n${T} asked`, [T], [], T + 10);
    expect(out.odd).toEqual([String(T * 1000)]);
    expect(out.text).toBe("");
    expect(shipPassTimes("not json")).toEqual({ times: [], odd: [] });
    expect(shipPassTimes(null)).toEqual({ times: [], odd: [] });
  });
  test("the probe logs an odd unit once and goes on", () => {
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

describe("the verdict and the crossing, by themselves", () => {
  test("settled only when back under, quiet 15 minutes and clean; needing him at once when unclean or fast, else an hour on", () => {
    const b = { trippedAt: T, lastStart: T, over: false, unclean: false, fast: false };
    expect(burstVerdict({ ...b, now: T + QUIET_S - 1 })).toBeNull();
    expect(burstVerdict({ ...b, now: T + QUIET_S })).toBe("burst-settled");
    expect(burstVerdict({ ...b, over: true, now: T + QUIET_S })).toBeNull();
    expect(burstVerdict({ ...b, over: true, now: T + BURST_WAIT_S })).toBe("burst-needs");
    expect(burstVerdict({ ...b, unclean: true, now: T + 2 * H })).toBe("burst-needs");
    expect(burstVerdict({ ...b, fast: true, now: T })).toBe("burst-needs");
  });
  test("the crossing is the latest start where the counts went from under to over", () => {
    const asked = [0, 1, 2, 3, 4, 5, 6].map((i) => T + i * 300);
    const all = allStarts(asked.map((t) => `${t} asked`).join("\n"), "");
    expect(crossingAt(asked, all, T + 1900)).toBe(T + 1800);
    expect(crossingAt(asked, all, T + 1900, T + 1800)).toBeNull();
    expect(crossingAt(asked.slice(0, 6), allStarts(asked.slice(0, 6).map((t) => `${t} asked`).join("\n"), ""), T + 1900)).toBeNull();
    expect(tooManyAll(allStarts(Array.from({ length: 9 }, (_, i) => `${T - i * 60} asked`).join("\n"), ""), T)).toBe(true);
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
});

describe("notice.sh: the burst group", () => {
  const nsh = readFileSync(NOTICE, "utf8");
  test("both kinds are one group, cleared as one, and their first words say whether he needs to do anything", () => {
    expect(nsh).toContain("burst-settled|burst-needs) echo burst ;;");
    expect(nsh).toContain('burst) groups="burst" ;;');
    expect(nsh).toMatch(/GROUPS_ALL="[^"]* burst [^"]*"/);
    const [t, m] = msg("burst-needs", "asked to restart 15 in 60 minutes");
    expect(t).toBe("Cain's App keeps being restarted");
    expect(m).toMatch(/^This needs you: /);
    expect(m).toContain("up to 3 installs a day");
    for (const k of ["burst-needs", "burst-settled"]) expect(msg(k, "x").join("\n")).not.toContain("—");
  });
  test("a settled burst's end sends his bot nothing more, and its push isn't repeated daily", () => {
    expect(nsh).toContain('if [ "$discord" = 1 ] && [ "$kind" != burst-settled ]; then discord_send "$CM"');
    expect(nsh).toContain('[ "$kind" != self-off ] && [ "$kind" != burst-settled ]');
  });
});

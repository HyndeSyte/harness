// Cain 0.20.6: planned installs don't count toward the restart alarms, and one burst is one message that
// says whether he needs to do anything. On Dec 1 three installs of Cain (each with Home Assistant's cold
// backup of the App: a stop and a start, then the update's stop and the new version's start) made four
// false alarms at once.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BACKUP_LEAD_S, BURST_WAIT_S, burstVerdict, INSTALL_SPAN_S, installWindows, parseAsked, plannedOut, PLANNED_MAX, QUIET_S, shipPassTimes, tooManyAll,
  tooManyAsked, allStarts,
} from "../rootfs/opt/cain/probe/core";
import { checkBoots, paths, recordBoot, recordInstall, sessionStart, stopAsked, stopFinish } from "../rootfs/opt/cain/probe/main";

const ROOT = join(import.meta.dir, "..");
const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
const T = 1_796_000_000;                                    // a fixed time, seconds
const H = 3600;
const msg = (k: string, c = "") => Bun.spawnSync(["bash", NOTICE, "text", k, c]).stdout.toString().split("\n");

function world() {
  const dir = mkdtempSync(join(tmpdir(), "cain-installs-"));
  const notices: string[][] = [];
  const n = (...a: string[]) => { notices.push(a); return 0; };
  const passes = join(dir, "trust", "ship-passes.json");
  const at = (r = "run") => paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, r), PROBE_SHIP_PASSES: passes });
  const passAt: number[] = [];
  const shipPass = (t: number) => {
    passAt.push(t);
    mkdirSync(join(dir, "trust"), { recursive: true });
    writeFileSync(passes, JSON.stringify({ format: 2, spent: passAt.map((x, i) => ({ id: `p${i}`, exp: x + 7200, state: "passed", at: x * 1000 })) }));
  };
  const tells = () => notices.filter((x) => x[0] === "tell");
  return { dir, notices, n, at, shipPass, tells };
}
// A run of container starts, each stopped by the Supervisor 20 seconds before the next one starts (so the next
// is an asked start). `version` names a start that runs a new version of Cain (an install's own start).
type Start = { t: number; version?: string };
function run(w: ReturnType<typeof world>, starts: Start[]) {
  starts.forEach((s, i) => {
    const p = w.at(`c${i}`);
    if (s.version) recordInstall(p, s.version, s.t);
    const sid = `${i}`.padStart(16, "a");
    recordBoot(p, s.t, w.n, sid);
    const r = sessionStart(p, s.t + 5, null, w.n, "");
    const next = starts[i + 1];
    if (next) {
      stopAsked(p, next.t - 20, r.id, sid);
      expect(stopFinish(p, next.t - 19, 256, 15)).toBe(true);
    }
  });
}
// One install the Ship way: the link lets the run through (its pass), Home Assistant's cold backup stops and
// starts the App, then the update stops it and starts the new version.
const install = (w: ReturnType<typeof world>, t: number, version: string, pass = true): Start[] => {
  if (pass) w.shipPass(t);
  return [{ t: t + 120 }, { t: t + 600, version }];
};

describe("starts of an install and its backup are not counted (0.20.6)", () => {
  test("Dec 1: three planned installs in a day, each with a cold backup, among ordinary restarts, raise no alarm", () => {
    const w = world();
    recordInstall(w.at(), "0.20.2", T - 3 * 86400);
    const ordinary: Start[] = [0, 2, 4, 6, 8, 12, 16, 19].map((h) => ({ t: T + h * H }));
    const starts = [...ordinary, ...install(w, T + 3 * H, "0.20.3"), ...install(w, T + 10 * H, "0.20.4"), ...install(w, T + 14 * H, "0.20.5")]
      .sort((a, b) => a.t - b.t);
    run(w, starts);
    const end = T + 19 * H;
    const boots = readFileSync(w.at().boots, "utf8");
    // Counted as before, this is 13 asked starts in a day: the Dec 1 alarm.
    expect(parseAsked(boots).length).toBe(13);
    expect(tooManyAsked(parseAsked(boots), end)).toBe(true);
    for (const t of [end + 60, end + QUIET_S, end + BURST_WAIT_S, end + 2 * H]) checkBoots(w.at(`c${starts.length - 1}`), t, w.n);
    expect(w.tells()).toEqual([]);
  });
  test("the same day installed from Home Assistant's own page (no Ship pass): the backup just before each install isn't counted either", () => {
    const w = world();
    recordInstall(w.at(), "0.20.2", T - 3 * 86400);
    const ordinary: Start[] = [0, 2, 4, 6, 8, 12, 16, 19].map((h) => ({ t: T + h * H }));
    const starts = [...ordinary, ...install(w, T + 3 * H, "0.20.3", false), ...install(w, T + 10 * H, "0.20.4", false),
      ...install(w, T + 14 * H, "0.20.5", false)].sort((a, b) => a.t - b.t);
    run(w, starts);
    for (const t of [T + 19 * H + QUIET_S, T + 21 * H]) checkBoots(w.at(`c${starts.length - 1}`), t, w.n);
    expect(w.tells()).toEqual([]);
  });
  test("real unplanned restarts above the limit still raise exactly one message, saying nothing is needed once it settled", () => {
    const w = world();
    recordInstall(w.at(), "0.20.2", T - 3 * 86400);
    // An install early in the day, then seven asked restarts in an hour (no install near them).
    const starts = [{ t: T }, ...install(w, T + H, "0.20.5"), ...Array.from({ length: 7 }, (_, i) => ({ t: T + 6 * H + i * 300 }))];
    run(w, starts);
    const last = T + 6 * H + 6 * 300;
    const c = w.at(`c${starts.length - 1}`);
    checkBoots(c, last + QUIET_S - 1, w.n);
    expect(w.tells()).toEqual([]);                                        // not yet settled: no message yet
    checkBoots(c, last + QUIET_S, w.n);
    checkBoots(c, last + QUIET_S + 300, w.n);
    // The install's own two starts aren't among them: 7 asked in the hour, and the update named.
    expect(w.tells()).toEqual([["tell", "burst-settled", "asked to restart 7 in 60 minutes; since the update to Cain 0.20.5, installed 5 hours ago"]]);
    expect(msg("burst-settled", "asked to restart 7 in 60 minutes")[1]).toMatch(/^Nothing for you to do: /);
    // Down once, when the hour is back under; a settled burst says nothing more to his bot (notice.sh).
    checkBoots(c, last + H, w.n);
    expect(w.notices.filter((x) => x[0] === "clear")).toEqual([["clear", "burst"]]);
  });
  test("restarts that don't stop: one message, an hour after the burst, saying it needs him", () => {
    const w = world();
    const starts = Array.from({ length: 26 }, (_, i) => ({ t: T + i * 240 }));
    run(w, starts);
    // The eighth asked start (i = 7) is the burst; restarts every 4 minutes never leave 15 minutes up.
    expect(w.tells()).toEqual([["tell", "burst-needs", expect.stringMatching(/^asked to restart \d+ in 60 minutes; \d+ starts in an hour: /)]]);
    expect(w.tells().length).toBe(1);
    const [t, m] = msg("burst-needs", "asked to restart 15 in 60 minutes");
    expect(t).toBe("Cain's App keeps being restarted");
    expect(m).toMatch(/^This needs you: /);
    expect(m).toContain("Stops and starts for an install of Cain and its backup aren't counted.");
    expect(m).not.toContain("—");
  });
  test("a burst that trips several kinds at once (asked, every start together, and within a day of an install) is one message", () => {
    const w = world();
    recordInstall(w.at(), "0.20.2", T - 3 * 86400);
    const starts = [...install(w, T - 2 * H, "0.20.5"), ...Array.from({ length: 10 }, (_, i) => ({ t: T + i * 300 }))];
    run(w, starts);
    const last = T + 9 * 300;
    const c = w.at(`c${starts.length - 1}`);
    for (let t = last; t <= last + 2 * H; t += 300) checkBoots(c, t, w.n);
    const told = w.tells();
    expect(told.length).toBe(1);
    expect(told[0][1]).toBe("burst-settled");
    expect(told[0][2]).toMatch(/^asked to restart \d+ in 60 minutes; \d+ starts in an hour: /);
    expect(told[0][2]).toContain("starts in an hour");
    expect(told[0][2]).toContain("since the update to Cain 0.20.5");
    // None of the four old kinds is raised any more.
    expect(w.notices.some((x) => ["asked-loop", "start-loop", "update-asked", "update-starts"].includes(x[1]))).toBe(false);
  });
  test("a burst whose window slides back under before it settles is still told, once", () => {
    const w = world();
    // Seven asked starts in 50 minutes trip the asked window; ten minutes on, the first leaves the hour.
    const starts = [{ t: T - 2 * H }, ...Array.from({ length: 7 }, (_, i) => ({ t: T + i * 500 }))];
    run(w, starts);
    const last = T + 6 * 500;
    const c = w.at(`c${starts.length - 1}`);
    checkBoots(c, last, w.n);
    checkBoots(c, last + 700, w.n);                                       // back under, not yet settled
    expect(w.tells()).toEqual([]);
    checkBoots(c, last + QUIET_S, w.n);
    expect(w.tells().map((x) => x[1])).toEqual(["burst-settled"]);
    checkBoots(c, last + QUIET_S + 300, w.n);
    expect(w.tells().length).toBe(1);
    expect(w.notices.at(-1)).toEqual(["clear", "burst"]);
  });
  test("a burst raised before 0.20.6 (its asked and all groups) comes down once and is never raised again", () => {
    const w = world();
    const p = w.at();
    mkdirSync(p.dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${p.alarmed}-asked`, `${T}\n`);
    writeFileSync(`${p.alarmed}-all`, `${T}\n`);
    checkBoots(p, T + 60, w.n);
    expect(w.notices).toEqual([["clear", "asked"], ["clear", "all"]]);
    checkBoots(p, T + 120, w.n);
    expect(w.notices.length).toBe(2);
  });
});

describe("install windows, by themselves", () => {
  test("a Ship pass opens the window; with none it opens 30 minutes before the install", () => {
    expect(installWindows([T], [T - 900], T + 10)).toEqual([{ from: T - 900, to: T + 120 }]);
    expect(installWindows([T], [], T + 10)).toEqual([{ from: T - BACKUP_LEAD_S, to: T + 120 }]);
    // A pass older than its span belongs to no install.
    expect(installWindows([T], [T - INSTALL_SPAN_S - 1], T + 10)).toEqual([{ from: T - BACKUP_LEAD_S, to: T + 120 }]);
    // A pass with no install yet: open up to now, while its span lasts.
    expect(installWindows([], [T], T + 600)).toEqual([{ from: T, to: T + 600 }]);
    expect(installWindows([], [T], T + INSTALL_SPAN_S)).toEqual([]);
    // A pass used by one install isn't another's.
    expect(installWindows([T, T + 3 * H], [T - 600], T + 3 * H)).toEqual([{ from: T - 600, to: T + 120 }, { from: T + 3 * H - BACKUP_LEAD_S, to: T + 3 * H + 120 }]);
  });
  test("only asked and update starts are excused, at most two an install; a crash (a plain boot) never is", () => {
    const boots = [`${T - 800} asked`, `${T - 700} boot`, `${T - 600} asked`, `${T - 300} asked`, `${T} asked`, `${T + 5000} asked`].join("\n");
    const out = plannedOut(boots, [{ from: T - 900, to: T + 120 }]);
    expect(out.planned).toBe(PLANNED_MAX);
    expect(out.text.split("\n")).toEqual([`${T - 800} asked`, `${T - 700} boot`, `${T - 600} asked`, `${T + 5000} asked`]);
    expect(plannedOut(boots, []).text).toBe(boots);
  });
  test("the link's pass record: only passes that let a run through, in seconds; anything unreadable is none", () => {
    expect(shipPassTimes(JSON.stringify({ format: 2, spent: [{ state: "passed", at: T * 1000 }, { state: "refused", at: (T + 5) * 1000 }, { state: "passed" }] }))).toEqual([T]);
    expect(shipPassTimes("not json")).toEqual([]);
    expect(shipPassTimes(null)).toEqual([]);
  });
  test("the verdict: settled after 15 quiet minutes, needing him an hour on without them", () => {
    expect(burstVerdict({ trippedAt: T, lastStart: T, now: T + QUIET_S - 1 })).toBeNull();
    expect(burstVerdict({ trippedAt: T, lastStart: T, now: T + QUIET_S })).toBe("burst-settled");
    expect(burstVerdict({ trippedAt: T, lastStart: T + BURST_WAIT_S - 60, now: T + BURST_WAIT_S })).toBe("burst-needs");
  });
  test("the thresholds are the same: 7 asked in an hour, 13 in a day, 9 starts in an hour", () => {
    expect(tooManyAsked([0, 1, 2, 3, 4, 5].map((i) => T - i * 60), T)).toBe(false);
    expect(tooManyAsked([0, 1, 2, 3, 4, 5, 6].map((i) => T - i * 60), T)).toBe(true);
    expect(tooManyAll(allStarts(Array.from({ length: 9 }, (_, i) => `${T - i * 60} asked`).join("\n"), ""), T)).toBe(true);
  });
});

describe("notice.sh: the burst group", () => {
  const nsh = readFileSync(NOTICE, "utf8");
  test("both kinds are one group, cleared as one, and their first words say whether he needs to do anything", () => {
    expect(nsh).toContain("burst-settled|burst-needs) echo burst ;;");
    expect(nsh).toContain('burst) groups="burst" ;;');
    expect(nsh).toMatch(/GROUPS_ALL="[^"]* burst [^"]*"/);
    expect(msg("burst-settled", "x")[1]).toMatch(/^Nothing for you to do: /);
    expect(msg("burst-needs", "x")[1]).toMatch(/^This needs you: /);
  });
  test("a settled burst's end sends his bot nothing more, and its push isn't repeated daily", () => {
    expect(nsh).toContain('if [ "$discord" = 1 ] && [ "$kind" != burst-settled ]; then discord_send "$CM"');
    expect(nsh).toContain('[ "$kind" != self-off ] && [ "$kind" != burst-settled ]');
  });
});

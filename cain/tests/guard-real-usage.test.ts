// Cain 0.20.0: the usage guard reads the week's real usage, from Claude Code's own figure that Cain's
// status line keeps (statusline.ts, plan-usage.ts), and the link decides every "other" Build run
// (guard.ts LINK_DECIDES_BUILDS, hooks/remote-trigger.ts decideWithGuard).
// Round 1 of its review: the figure is in Cain's own home, so it is advisory. Root's ordinary-work cap
// (other-cap.ts), kept by the link and the review runner where he can't reach, is the protection: at most
// 4 "other" starts in 24 hours, Builds and reviews together, whatever the figure says. The tests below
// forge the figure the ways Cain's own user could.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide as guardDecide, fetchCounts, guard, guardLines, LINK_DECIDES_BUILDS, postHold, type Verdict } from "../rootfs/opt/cain/guard.ts";
import { MAX_PLAN_BYTES, planFraction, planRecord, readPlanFile, readPlanUsage } from "../rootfs/opt/cain/plan-usage.ts";
import { OTHER_PER_DAY, capCounts, capUsed, recordUrgent, takeStart } from "../rootfs/opt/cain/other-cap.ts";
import { keep } from "../rootfs/opt/cain/statusline.ts";
import { BUILD, decideWithGuard } from "../rootfs/opt/cain/hooks/remote-trigger.ts";
import { DEFAULTS, Runner, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { Brief } from "../rootfs/opt/cain/review/core.ts";
import { linkRoutes } from "../rootfs/opt/cain/link/http.ts";
import { keeperHolds, rig } from "./link-rig";

const NOW = new Date("2026-11-29T14:00:00Z");
const RESETS = Math.floor(new Date("2026-12-02T09:00:00Z").getTime() / 1000);
const ME = process.getuid!();
const STATUSLINE = join(import.meta.dir, "../rootfs/opt/cain/statusline.ts");
const input = (used: unknown, resets: unknown = RESETS) => ({ model: { id: "x" }, rate_limits: { seven_day: { used_percentage: used, resets_at: resets } } });
const sec = (d: Date) => Math.floor(d.getTime() / 1000);

describe("the status line keeps Claude Code's weekly figure", () => {
  test("a figure in range is kept whole and shown", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const file = join(dir, "plan-usage.json");
    expect(keep(input(41.6), NOW, file)).toBe("Cain, week 42% used");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ used_percentage: 41.6, resets_at: RESETS, at: NOW.toISOString() });
  });
  test("no window, or one out of range, keeps nothing and leaves the file as it was", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const file = join(dir, "plan-usage.json");
    writeFileSync(file, "before");
    const past = sec(new Date(NOW.getTime() - 60_000)), far = sec(new Date(NOW.getTime() + 7 * 86_400_000 + 2 * 3_600_000));
    for (const bad of [{}, { rate_limits: {} }, input(null), input("40"), input(-1), input(101), input(40, 0), input(40, "soon"), input(Number.NaN),
      input(40, past), input(40, far)])
      expect(keep(bad, NOW, file)).toBe("Cain");
    expect(readFileSync(file, "utf8")).toBe("before");
    expect(planRecord(input(0), NOW)).not.toBeNull();
    expect(planRecord(input(100), NOW)).not.toBeNull();
    expect(planRecord(input(40, sec(new Date(NOW.getTime() + 7 * 86_400_000 + 3_000_000))), NOW)).not.toBeNull();   // a week and 50 minutes: in
  });
});

describe("the reader turns the kept figure into the guard's fraction, and holds whatever it can't trust", () => {
  const rec = (o: object) => JSON.stringify({ used_percentage: 30, resets_at: RESETS, at: NOW.toISOString(), ...o });
  test("a fresh figure is the fraction, dated by the older of the file's time and its own", () => {
    expect(planFraction(rec({ at: "2026-11-29T13:00:00Z" }), NOW)).toMatchObject({ fraction: 0.3, at: "2026-11-29T13:00:00.000Z" });
    expect(planFraction(rec({}), NOW, NOW.getTime() - 30 * 60_000)).toMatchObject({ fraction: 0.3, at: "2026-11-29T13:30:00.000Z" });
  });
  test("missing, unparsable, out of range or dated ahead: unknown", () => {
    expect(planFraction(null, NOW).fraction).toBeNull();
    expect(planFraction("{", NOW).fraction).toBeNull();
    expect(planFraction("", NOW).fraction).toBeNull();
    expect(planFraction(rec({ used_percentage: 140 }), NOW).fraction).toBeNull();
    expect(planFraction(rec({ at: "not a time" }), NOW).fraction).toBeNull();
    expect(planFraction(rec({ at: "2026-11-29T15:00:00Z" }), NOW).fraction).toBeNull();
  });
  test("a reset in the past, at 0 or 1, at or before the reading, or over a week and an hour after it: unknown", () => {
    const past = sec(new Date("2026-11-29T09:00:00Z"));
    const r = planFraction(rec({ used_percentage: 97, resets_at: past, at: "2026-11-29T08:00:00Z" }), NOW);
    expect(r.fraction).toBeNull();
    expect(r.reason).toContain("no reading of the new week has arrived");
    for (const resets_at of [0, 1, sec(NOW) - 1, sec(NOW), sec(NOW) + 7 * 86_400 + 3_601, sec(NOW) + 30 * 86_400])
      expect(planFraction(rec({ used_percentage: 0, resets_at }), NOW).fraction).toBeNull();
  });
  test("older than 2 hours, by its own time or by the file's: unknown", () => {
    expect(planFraction(rec({ at: "2026-11-29T11:59:00Z" }), NOW).fraction).toBeNull();
    expect(planFraction(rec({ used_percentage: 0 }), NOW, NOW.getTime() - 3 * 3_600_000).fraction).toBeNull();
  });
  test("the file is read without following a symlink, only as a regular file of Cain's user, at most 4 KB", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const real = join(dir, "real.json"), link = join(dir, "plan-usage.json");
    writeFileSync(real, rec({ used_percentage: 0 }));
    symlinkSync(real, link);
    expect(readPlanFile(link, ME)).toContain("symlink");
    expect(readPlanFile(real, ME + 1)).toContain("isn't owned by Cain's user");
    expect(readPlanFile("/dev/null", 0)).toContain("isn't a regular file");
    expect(readPlanFile(join(dir, "none"), ME)).toBeNull();
    const big = join(dir, "big.json");
    writeFileSync(big, " ".repeat(MAX_PLAN_BYTES + 1));
    expect(readPlanFile(big, ME)).toContain("larger");
    expect(readPlanFile(real, ME)).toMatchObject({ text: rec({ used_percentage: 0 }) });
  });
  test("a FIFO in place of the file holds at once, without hanging the reader", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const fifo = join(dir, "plan-usage.json");
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0);
    const t = Date.now();
    expect(readPlanFile(fifo, ME)).toContain("isn't a regular file");
    const p = readPlanUsage({ dir, file: fifo, uid: ME, now: NOW });
    expect(p.fraction).toBeNull();
    expect(Date.now() - t).toBeLessThan(2000);
  });
  test("readPlanUsage reads the file it's given, and the guard decides on it", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const file = join(dir, "plan-usage.json");
    const at = (f: string) => { utimesSync(f, NOW, NOW); return f; };
    expect(readPlanUsage({ dir, file, uid: ME, now: NOW }).fraction).toBeNull();
    writeFileSync(file, rec({ used_percentage: 50 }));
    const p = readPlanUsage({ dir, file: at(file), uid: ME, now: NOW });
    expect(p.fraction).toBe(0.5);
    const r = { plan: p, seats: [], floor: 25 };
    expect(guardDecide("other", r, NOW).ok).toBe(true);
    writeFileSync(file, rec({ used_percentage: 80 }));
    expect(guardDecide("other", { ...r, plan: readPlanUsage({ dir, file: at(file), uid: ME, now: NOW }) }, NOW)).toMatchObject({ ok: false, floor: "plan" });
    writeFileSync(file, rec({ used_percentage: 10, at: "2026-11-29T10:00:00Z" }));
    expect(guardDecide("other", { ...r, plan: readPlanUsage({ dir, file: at(file), uid: ME, now: NOW }) }, NOW)).toMatchObject({ ok: false, floor: "plan" });   // over 2 hours old
    expect(readPlanUsage({ dir, file: at(file), uid: ME + 1, now: NOW }).fraction).toBeNull();                                                         // not Cain's
  });
});

describe("root's ordinary-work cap", () => {
  test("4 starts in 24 hours, then refused; a start leaves the window after a day", () => {
    const file = join(mkdtempSync(join(tmpdir(), "cap-")), "other-starts.json");
    let t = NOW.getTime();
    const now = () => t;
    for (let i = 1; i <= OTHER_PER_DAY; i++) expect(takeStart(file, "build", `b${i}`, { now })).toEqual({ ok: true, used: i });
    const no = takeStart(file, "review", "r", { now });
    expect(no.ok).toBe(false);
    expect((no as any).why).toContain("4 ordinary runs already started in the last 24 hours");
    expect(capUsed(file, t)).toBe(4);
    t += 24 * 3_600_000 + 1000;
    expect(takeStart(file, "build", "next day", { now })).toEqual({ ok: true, used: 1 });
  });
  test("a file that can't be read or doesn't parse refuses (fails closed), naming it", () => {
    const file = join(mkdtempSync(join(tmpdir(), "cap-")), "other-starts.json");
    writeFileSync(file, "{ not json");
    expect(takeStart(file, "build", "x")).toMatchObject({ ok: false });
    expect((takeStart(file, "build", "x") as any).why).toContain("doesn't parse");
    mkdirSync(join(file + "-dir"));
    expect(takeStart(join(file + "-dir"), "build", "x").ok).toBe(false);
  });
});

// The whole path, as Cain's own user would try it: the plan file forged, the Build hook asking the link
// over its port (the link's guard reads the forged file; its cap is in a folder of the test's own), and
// the review runner taking an "other" review against the same cap.
describe("a forged figure meets the cap (Builds and reviews together)", () => {
  function world() {
    const dir = mkdtempSync(join(tmpdir(), "forged-"));
    const home = join(dir, "cain"), linkDir = join(dir, "link");
    mkdirSync(home); mkdirSync(linkDir, { mode: 0o700 });
    const plan = join(home, "plan-usage.json"), capFile = join(linkDir, "other-starts.json");
    const settings = join(dir, "settings.json"), spend = join(dir, "spend.json"), log = join(dir, "guard.log");
    writeFileSync(settings, JSON.stringify({ format: 1, written_at: new Date().toISOString(), round_cap: 3, reserve_percent: 25,
      caps: { gemini: 10, perplexity: 4, claude: 30, openaiRuns: 200 }, review_limit: 1.5 }));
    writeFileSync(spend, "{}");
    writeFileSync(log, "");
    const reader = () => readPlanUsage({ dir: join(home, ".claude", "projects"), file: plan, uid: ME, now: new Date() });
    const o = { settingsFile: settings, spendFile: spend, tz: "America/New_York", now: new Date(), plan: reader };
    const r = rig({ holds: keeperHolds({}) });
    Object.assign((r.link as any).d, {
      guardHold: (label: any, what: string) => guard(label, what, { ...o, now: new Date() }),
      otherStart: (what: string) => takeStart(capFile, "build", what),
      urgentStart: (label: string, what: string) => recordUrgent(capFile, "build", label, what),
      startCounts: () => capCounts(capFile),
      holdLog: (l: string) => { writeFileSync(log, readFileSync(log, "utf8") + l); },
    });
    const routes = linkRoutes({ link: r.link, toHarness: async () => true });
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
      if (req.headers.get("x-harness-key") !== "cain-key") return new Response("{}", { status: 403 });
      return routes(req, new URL(req.url), "cain", await req.text());
    } });
    const post = (l: any, w: string) => postHold(l, w, { url: `http://127.0.0.1:${server.port}`, key: "cain-key", kind: "build" });
    const holds = keeperHolds({ P9: { holder: "cain", branches: ["claude/x"] } });
    const env = { stop: { stopped: false, at: null } };
    const call = (label: string, n: number) => ({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD,
      body: { text: `Branch: claude/x\nLabel: ${label}\nTitle: job ${n}\nDo it.` } } });
    // The hook's own reading (it reads the forged file too, and passes it): never what starts an ordinary run.
    const own = (label: any) => guardDecide(label, { plan: reader(), seats: [], floor: 25 }, new Date());
    const build = (label: string, n: number) => decideWithGuard(call(label, n), holds, env, own, post);
    const runner = () => {
      const q = join(dir, "q");
      const cfg: RunnerConfig = { ...DEFAULTS, queueDir: q, spendFile: spend, healthFile: join(dir, "health.json"), termsFile: join(dir, "terms.txt"),
        recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"), roundsFile: join(dir, "rounds.json"), roundCap: 3,
        settingsFile: settings, guardLog: log, otherStartsFile: capFile };
      writeFileSync(cfg.termsFile, "# terms\nAcme Corp\n");
      return new Runner(cfg, { seats: {}, now: () => new Date(), log: () => {}, plan: reader });
    };
    const brief = (id: string, label: Brief["label"], pr: number): Brief => ({ id, topic: "A change", question: "Is this sound?", body: "Keep it small.",
      needs_facts: false, consequential: false, seats: ["gemini"], pr: `https://github.com/HyndeSyte/harness/pull/${pr}`, label });
    return { dir, home, plan, capFile, log, build, runner, brief, server, reader, url: `http://127.0.0.1:${server.port}` };
  }
  const forge = (file: string) => {
    const now = new Date();
    writeFileSync(file, JSON.stringify({ used_percentage: 0, resets_at: sec(new Date(now.getTime() + 3 * 86_400_000)), at: now.toISOString() }));
  };

  test("a forged file with 0% and a future reset reads as 0% used, and a fifth ordinary Build in 24 hours is still refused", async () => {
    const w = world();
    try {
      forge(w.plan);
      expect(w.reader().fraction).toBe(0);
      for (let n = 1; n <= 4; n++) expect(await w.build("other", n)).toBe("");
      const fifth = await w.build("other", 5);
      expect(fifth).toContain("Held by the usage guard");
      expect(fifth).toContain("4 ordinary runs already started in the last 24 hours");
      expect(capUsed(w.capFile)).toBe(4);
      expect(readFileSync(w.log, "utf8")).toContain("cap: 4 ordinary runs already started");
    } finally { w.server.stop(true); }
  });

  test("made-up JSON piped into statusline.ts, as Cain's user could, meets the same cap", async () => {
    const w = world();
    try {
      const forged = JSON.stringify(input(0, sec(new Date(Date.now() + 3 * 86_400_000))));
      const out = spawnSync("bun", [STATUSLINE], { input: forged, env: { ...process.env, CAIN_TEST_MODE: "1", CAIN_HOME: w.home }, encoding: "utf8" });
      expect(out.stdout).toBe("Cain, week 0% used");
      expect(w.reader().fraction).toBe(0);
      for (let n = 1; n <= 4; n++) expect(await w.build("other", n)).toBe("");
      expect(await w.build("other", 5)).toContain("4 ordinary runs already started");
    } finally { w.server.stop(true); }
  });

  test("an ordinary review counts against the same cap, both ways", async () => {
    const w = world();
    try {
      forge(w.plan);
      const r = w.runner();
      expect(r.admitAndQueue(w.brief("rv-1", "other", 61))).toBeNull();
      for (let n = 1; n <= 3; n++) expect(await w.build("other", n)).toBe("");
      expect(capUsed(w.capFile)).toBe(4);
      expect(await w.build("other", 4)).toContain("4 ordinary runs already started");
      const held = r.admitAndQueue(w.brief("rv-2", "other", 62))!;
      expect(held).toContain("held by the usage guard");
      expect(held).toContain("4 ordinary runs already started");
      expect(readFileSync(w.log, "utf8")).toContain("review rv-2");
      const starts = JSON.parse(readFileSync(w.capFile, "utf8")).starts.map((s: any) => s.by);
      expect(starts).toEqual(["review", "build", "build", "build"]);
      // core and necessary-fix reviews still go, and leave the cap as it was.
      expect(r.admitAndQueue(w.brief("rv-3", "core", 63))).toBeNull();
      expect(r.admitAndQueue(w.brief("rv-4", "necessary-fix", 64))).toBeNull();
      expect(capUsed(w.capFile)).toBe(4);
    } finally { w.server.stop(true); }
  });

  test("core and necessary-fix Builds never take from the cap, full or empty; round 2: each is recorded beside it", async () => {
    const w = world();
    try {
      forge(w.plan);
      for (const label of ["core", "commitment", "necessary-fix"]) expect(await w.build(label, 1)).toBe("");
      expect(capCounts(w.capFile)).toMatchObject({ other: 0, urgent: 3 });
      for (let n = 1; n <= 4; n++) expect(await w.build("other", n)).toBe("");
      for (const label of ["core", "necessary-fix"]) expect(await w.build(label, 9)).toBe("");
      expect(capCounts(w.capFile)).toMatchObject({ other: 4, urgent: 5 });
      expect(await w.build("other", 5)).toContain("4 ordinary runs already started");
      const kept = JSON.parse(readFileSync(w.capFile, "utf8"));
      expect(kept.urgent.map((u: any) => `${u.by} ${u.label}`)).toEqual(["build core", "build commitment", "build necessary-fix", "build core", "build necessary-fix"]);
      // A cap file that can't be read still lets urgent work start (nothing is recorded, nothing held).
      writeFileSync(w.capFile, "{ broken");
      expect(await w.build("core", 10)).toBe("");
    } finally { w.server.stop(true); }
  });

  test("a stale, symlinked, FIFO or past-reset file holds every ordinary Build, and takes nothing from the cap", async () => {
    const w = world();
    try {
      const now = new Date();
      const old = new Date(now.getTime() - 3 * 3_600_000);
      writeFileSync(w.plan, JSON.stringify({ used_percentage: 0, resets_at: sec(new Date(now.getTime() + 86_400_000)), at: old.toISOString() }));
      expect(await w.build("other", 1)).toContain("Held by the usage guard");
      writeFileSync(w.plan, JSON.stringify({ used_percentage: 0, resets_at: sec(new Date(now.getTime() + 86_400_000)), at: now.toISOString() }));
      utimesSync(w.plan, old, old);
      expect(await w.build("other", 2)).toContain("Held by the usage guard");
      writeFileSync(w.plan, JSON.stringify({ used_percentage: 0, resets_at: 1, at: now.toISOString() }));
      expect(await w.build("other", 3)).toContain("Held by the usage guard");
      writeFileSync(w.plan, JSON.stringify({ used_percentage: 0, resets_at: sec(new Date(now.getTime() + 9 * 86_400_000)), at: now.toISOString() }));
      expect(await w.build("other", 4)).toContain("Held by the usage guard");
      const real = join(w.dir, "elsewhere.json");
      forge(real);
      spawnSync("rm", ["-f", w.plan]);
      symlinkSync(real, w.plan);
      expect(await w.build("other", 5)).toContain("Held by the usage guard");
      spawnSync("rm", ["-f", w.plan]);
      expect(spawnSync("mkfifo", [w.plan]).status).toBe(0);
      const t = Date.now();
      expect(await w.build("other", 6)).toContain("Held by the usage guard");
      expect(Date.now() - t).toBeLessThan(3000);
      expect(existsSync(w.capFile)).toBe(false);
    } finally { w.server.stop(true); }
  });

  test("a hold from review.sh (no kind) that the link's reading passes is only reported, never counted", () => {
    const w = world();
    try {
      forge(w.plan);
      const r = rig({ holds: keeperHolds({}) });
      let taken = 0;
      Object.assign((r.link as any).d, { guardHold: () => ({ ok: true }), otherStart: () => { taken++; return { ok: true }; } });
      expect((r.link as any).guardHoldFor({ label: "other", what: "review x" })).toEqual({ status: "passes" });
      expect(taken).toBe(0);
      expect((r.link as any).guardHoldFor({ label: "other", what: "Build on claude/x", kind: "build" })).toEqual({ status: "passes" });
      expect(taken).toBe(1);
      // A link with no cap to count with refuses an ordinary Build (fails closed).
      delete (r.link as any).d.otherStart;
      Object.assign((r.link as any).d, { holdLog: () => {} });
      expect((r.link as any).guardHoldFor({ label: "other", what: "Build on claude/y", kind: "build" })).toMatchObject({ status: "held" });
    } finally { w.server.stop(true); }
  });
});

describe("the link decides every ordinary Build run", () => {
  const holds = keeperHolds({ P9: { holder: "cain", branches: ["claude/x"] } });
  const call = (label: string) => ({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: `Branch: claude/x\nLabel: ${label}\nDo it.` } } });
  const env = { stop: { stopped: false, at: null } };
  const passes: Verdict = { ok: true };
  test("the switch is on", () => expect(LINK_DECIDES_BUILDS).toBe(true));
  test("the hook's own pass never starts an ordinary run: the link is asked first", async () => {
    let asked = 0;
    const why = await decideWithGuard(call("other"), holds, env, () => passes, async () => { asked++; return { logged: true, why: "the plan has 10% of the week's allowance left, below the 25% reserve floor" }; });
    expect(asked).toBe(1);
    expect(why).toContain("Held by the usage guard");
    expect(why).toContain("10% of the week's allowance left");
  });
  test("the link's pass starts it", async () => {
    expect(await decideWithGuard(call("other"), holds, env, () => ({ ok: false, floor: "plan", why: "stale" }), async () => ({ logged: false, passes: true }))).toBe("");
  });
  test("the link unreachable: held, saying the hold isn't logged", async () => {
    const why = await decideWithGuard(call("other"), holds, env, () => passes, async () => ({ logged: false }));
    expect(why).toContain("Held by the usage guard");
    expect(why).toContain("The hold could not be logged");
  });
  test("core work is only reported to the link (round 2: to be recorded); its answer never holds it", async () => {
    let asked = 0;
    expect(await decideWithGuard(call("core"), holds, env, () => passes, async () => { asked++; return { logged: true }; })).toBe("");
    expect(asked).toBe(1);
    expect(await decideWithGuard(call("necessary-fix"), holds, env, () => passes, async () => { asked++; return { logged: false }; })).toBe("");
    expect(await decideWithGuard(call("commitment"), holds, env, () => passes, async () => { asked++; throw new Error("down"); })).toBe("");
    expect(asked).toBe(3);
    // A core run refused for another reason (no branch of its own) is never reported as a start.
    const noBranch = { tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: "Branch: claude/other\nLabel: core" } } };
    expect(await decideWithGuard(noBranch, holds, env, () => passes, async () => { asked++; return { logged: true }; })).not.toBe("");
    expect(asked).toBe(3);
  });
});

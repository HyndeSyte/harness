// Cain 0.25.1: hot backups (config.yaml backup_pre/backup_post, rootfs/opt/cain/backup.ts) and one message per
// moment (probe/main.ts moment, notice.sh tells). The restart counts, their windows, their limits and which
// starts count are untouched: these tests replay the days that matter against them.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BUSY_WAIT_S, busy, candidates, type Deps, parseStat, post, pre, type Proc, RESUME_AFTER_S, type State, strays,
  timeoutSeconds, watch,
} from "../rootfs/opt/cain/backup.ts";
import { ASKED_DAY_MAX, ALL_DAY_MAX, allStarts, parseAsked } from "../rootfs/opt/cain/probe/core.ts";
import { checkBoots, checkStarts, moment, paths, recordBoot, recordInstall, sessionStart, stopAsked, stopFinish } from "../rootfs/opt/cain/probe/main.ts";

const ROOT = join(import.meta.dir, "..");
const OPT = join(ROOT, "rootfs", "opt", "cain");
const src = (f: string) => readFileSync(join(ROOT, f), "utf8");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "hot-backup-")); dirs.push(d); return d; };

// -- the config ---------------------------------------------------------------------------------------------
describe("config.yaml: a hot backup with the App's own pre and post commands", () => {
  const cfg = src("config.yaml");
  test("backup is hot, and backup_pre and backup_post run backup.ts, each with its own time limit", () => {
    expect(cfg).toMatch(/^backup: hot$/m);
    expect(cfg).not.toMatch(/^backup: cold$/m);
    expect(cfg).toMatch(/^backup_pre: \/usr\/bin\/timeout -k 5 90 \/usr\/local\/bin\/bun \/opt\/cain\/backup\.ts pre$/m);
    expect(cfg).toMatch(/^backup_post: \/usr\/bin\/timeout -k 5 60 \/usr\/local\/bin\/bun \/opt\/cain\/backup\.ts post$/m);
  });
  test("backup_exclude is as it was", () => {
    const block = /^backup_exclude:\n((?:\s+- .+\n)+)/m.exec(cfg.replace(/\r\n/g, "\n"))?.[1] ?? "";
    expect(block.trim().split("\n").map((l) => l.trim())).toEqual([
      '- "link/deploy_key*"', '- "link/ship.key*"', '- "link/keeper-drill-spent*"', '- "trust/keeper-drill.json*"', '- "trust/keeper-drill-mark*"',
    ]);
  });
  test("the pre command's own budget sits inside its outer time limit", async () => {
    const { PRE_BUDGET_S } = await import("../rootfs/opt/cain/backup.ts");
    expect(PRE_BUDGET_S + 10).toBeLessThan(90);
    expect(BUSY_WAIT_S).toBeLessThan(PRE_BUDGET_S);
  });
});

// -- backup.ts, against a world of processes -------------------------------------------------------------
const SELF = 51;
function procWorld(extra: Proc[] = []) {
  const p = (pid: number, ppid: number, comm: string, uid: number | null = 0, state = "S"): Proc => ({ pid, ppid, comm, state, start: String(1000 + pid), uid });
  const procs: Proc[] = [
    p(1, 0, "s6-svscan"), p(2, 1, "s6-supervise"),
    p(3, 2, "bash"),                       // the start script
    p(4, 1, "tmux", 1000), p(5, 4, "claude", 1000), p(6, 5, "bun", 1000),   // his session and its Discord plugin
    p(7, 3, "bun"), p(8, 3, "bun"), p(9, 3, "sleep"),                       // the link, the probe's loop, a nap
    p(10, 2, "nginx"), p(11, 10, "nginx", 65534), p(12, 2, "ttyd"),
    p(13, 5, "nginx", 1000),               // his own process under a kept name: paused all the same
    p(14, 3, "bash", 0, "Z"),
    p(50, 0, "timeout"), p(SELF, 50, "bun"),                                 // config.yaml's wrapper and this command
    ...extra,
  ];
  const sent: [number, string][] = [];
  const logs: string[] = [];
  const cmd = new Map<number, string[]>();
  let clock = 1_800_000_000_000;
  let stored: string | null = null;
  let failSaveAfter = Infinity;
  const d: Deps = {
    procs: () => procs.map((q) => ({ ...q })),
    cmdline: (pid) => cmd.get(pid) ?? null,
    signal: (pid, sig) => {
      const q = procs.find((x) => x.pid === pid);
      if (!q) return false;
      sent.push([pid, sig]);
      if (sig === "SIGSTOP" && q.state !== "Z") q.state = "T";
      if (sig === "SIGCONT" && q.state === "T") q.state = "S";
      if (sig === "SIGTERM") procs.splice(procs.indexOf(q), 1);
      return true;
    },
    self: SELF, only: null,
    now: () => clock,
    sleep: async (ms) => { clock += ms; },
    load: () => (stored === null ? null : JSON.parse(stored) as State),
    save: (s) => { if (failSaveAfter-- <= 0) throw new Error("disk"); stored = JSON.stringify(s); },
    drop: () => { stored = null; },
    watch: () => { procs.push(p(52, SELF, "bun")); return 52; },
    log: (l) => logs.push(l),
  };
  return {
    d, procs, sent, logs, cmd,
    stopped: () => procs.filter((q) => q.state === "T").map((q) => q.pid).sort((a, b) => a - b),
    signalled: (sig: string) => sent.filter(([, s]) => s === sig).map(([pid]) => pid).sort((a, b) => a - b),
    state: () => (stored === null ? null : JSON.parse(stored) as State),
    failSave: (after: number) => { failSaveAfter = after; },
    advance: (ms: number) => { clock += ms; },
  };
}
const WRITERS = [3, 4, 5, 6, 7, 8, 9, 13];

describe("backup.ts pre and post: pause what writes /data, resume exactly that", () => {
  test("pre pauses the start script and all it started, his session included; s6, nginx, ttyd and itself run on", async () => {
    const w = procWorld();
    expect(await pre(w.d)).toBe(0);
    expect(w.stopped()).toEqual(WRITERS);
    expect(w.signalled("SIGSTOP")).toEqual(WRITERS);
    for (const kept of [1, 2, 10, 11, 12, 14, 50, SELF, 52]) expect(w.signalled("SIGSTOP")).not.toContain(kept);
    expect(w.state()?.phase).toBe("paused");
    expect(w.state()?.watcher?.pid).toBe(52);
    expect(w.logs.at(-1)).toBe("backup: paused 8 processes so /data stays still while the Supervisor writes the archive");
  });
  test("post resumes exactly what pre paused, ends its watcher, and leaves no list", async () => {
    const w = procWorld();
    await pre(w.d);
    expect(post(w.d)).toBe(0);
    expect(w.stopped()).toEqual([]);
    expect(w.signalled("SIGCONT")).toEqual(WRITERS);
    expect(w.signalled("SIGTERM")).toEqual([52]);                       // only its own watcher
    expect(w.state()).toBeNull();
    expect(w.logs.at(-1)).toBe("backup: resumed 8 processes (the backup is written)");
  });
  test("nothing is ever ended: no SIGTERM or SIGKILL to any process of the App, only STOP and CONT", async () => {
    const w = procWorld();
    await pre(w.d); post(w.d);
    expect(w.sent.filter(([pid, s]) => s !== "SIGSTOP" && s !== "SIGCONT" && pid !== 52)).toEqual([]);
    const code = readFileSync(join(OPT, "backup.ts"), "utf8");
    expect(code).not.toMatch(/SIGKILL|"SIGINT"|kill -9/);
    expect(code.match(/"SIGTERM"/g)!.length).toBe(2);                     // its type, and its own watcher's stop
    const lines = code.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");   // its code, not its comments
    expect(lines).not.toMatch(/probe\/main|session-start|stop-asked|stop-finish|notice\.sh|recordBoot|sessionStart/);
  });
  test("a process that ended, or whose pid was reused, is never signalled on resume", async () => {
    const w = procWorld();
    await pre(w.d);
    w.procs.splice(w.procs.findIndex((q) => q.pid === 9), 1);            // the nap ended
    const link = w.procs.find((q) => q.pid === 7)!; link.start = "99999";  // a new process under the link's pid
    w.sent.length = 0;
    post(w.d);
    expect(w.signalled("SIGCONT")).toEqual([3, 4, 5, 6, 8, 13]);
    expect(w.logs.at(-1)).toContain("2 had ended meanwhile");
  });
  test("a process started while the others were being paused is paused too", async () => {
    const w = procWorld();
    const sig = w.d.signal;
    let forked = false;
    w.d.signal = (pid, s) => { const r = sig(pid, s); if (pid === 3 && s === "SIGSTOP" && !forked) { forked = true; w.procs.push({ pid: 60, ppid: 3, comm: "sleep", state: "S", start: "1060", uid: 0 }); } return r; };
    await pre(w.d);
    expect(w.stopped()).toContain(60);
  });
  test("parseStat reads a name with spaces and brackets; timeoutSeconds reads timeout's own options", () => {
    expect(parseStat("123 (tmux: server (x)) S 1 123 123 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 98765 1 2")).toEqual({ pid: 123, ppid: 1, comm: "tmux: server (x)", state: "S", start: "98765" });
    expect(parseStat("garbage")).toBeNull();
    expect(timeoutSeconds(["timeout", "10", "tmux", "has-session"])).toBe(10);
    expect(timeoutSeconds(["timeout", "-k", "5", "900", "bun"])).toBe(900);
    expect(timeoutSeconds(["/usr/bin/timeout", "-k", "2", "60", "x"])).toBe(60);
    expect(timeoutSeconds(["timeout", "--kill-after", "5", "-s", "TERM", "2m", "x"])).toBe(120);
    expect(timeoutSeconds(["timeout", "--foreground", "1.5", "x"])).toBe(1.5);
    expect(timeoutSeconds(["timeout"])).toBeNull();
    expect(timeoutSeconds(["sleep", "10"])).toBeNull();
  });
});

describe("backup.ts waits for a quiet moment: no git command or short time limit caught in flight", () => {
  test("a git command in flight: everything resumes, and the pause is taken again once it ended", async () => {
    const w = procWorld([{ pid: 70, ppid: 7, comm: "git", state: "S", start: "1070", uid: 0 }]);
    let tries = 0;
    const sleep = w.d.sleep;
    w.d.sleep = async (ms) => { await sleep(ms); if (++tries === 2) w.procs.splice(w.procs.findIndex((q) => q.pid === 70), 1); };
    expect(await pre(w.d)).toBe(0);
    expect(w.signalled("SIGCONT").length).toBeGreaterThan(0);           // thawed in between
    expect(w.stopped()).toEqual(WRITERS);
    expect(w.logs.at(-1)).toBe("backup: paused 8 processes so /data stays still while the Supervisor writes the archive");
  });
  test("a `timeout 10 tmux has-session` in flight is waited out; a 15-minute one is not", () => {
    const short: Proc = { pid: 71, ppid: 3, comm: "timeout", state: "T", start: "1", uid: 0 };
    expect(busy([short], () => ["timeout", "10", "tmux", "-u", "has-session", "-t", "cain"])).toContain("10 second");
    expect(busy([short], () => ["timeout", "-k", "5", "900", "bun", "keeper.ts"])).toBeNull();
    expect(busy([short], () => null)).toContain("short");              // unreadable: waited out too
    expect(busy([{ ...short, comm: "git-remote-https" }], () => null)).toContain("git");
  });
  test("still busy after 30 seconds: paused as it is, and the log says why", async () => {
    const w = procWorld([{ pid: 70, ppid: 7, comm: "git", state: "S", start: "1070", uid: 0 }]);
    expect(await pre(w.d)).toBe(0);
    expect(w.stopped()).toContain(70);
    expect(w.logs.at(-1)).toContain(`a git command (git) was running after ${BUSY_WAIT_S} seconds of waiting`);
  });
});

describe("backup.ts always resumes", () => {
  test("pre that fails part way resumes what it paused and fails, so the Supervisor runs no post on a paused App", async () => {
    const w = procWorld();
    w.failSave(5);                                                        // the list can't be kept after a few
    expect(await pre(w.d)).toBe(1);
    expect(w.stopped()).toEqual([]);
    expect(w.logs.at(-1)).toMatch(/^backup: resumed \d+ processes \(the pause didn't finish: disk\)/);
  });
  test("pre that can't keep its list at all pauses nothing", async () => {
    const w = procWorld();
    w.failSave(0);
    expect(await pre(w.d)).toBe(1);
    expect(w.sent).toEqual([]);
  });
  test("pre past its own budget resumes and fails", async () => {
    const w = procWorld([{ pid: 70, ppid: 7, comm: "git", state: "S", start: "1070", uid: 0 }]);
    w.d.sleep = async () => { w.advance(61_000); };
    expect(await pre(w.d)).toBe(1);
    expect(w.stopped()).toEqual([]);
    expect(w.logs.at(-1)).toContain("it ran past its 60 seconds");
  });
  test("the watcher resumes when pre stopped part way (killed by its time limit)", async () => {
    const w = procWorld();
    await pre(w.d);
    const st = w.state()!; st.phase = "pausing"; w.d.save(st);           // as if pre was cut off before it finished
    w.procs.splice(w.procs.findIndex((q) => q.pid === SELF), 1);
    const watcher = { ...w.d, self: 52 };
    expect(await watch(watcher, st.token)).toBe(0);
    expect(w.stopped()).toEqual([]);
    expect(w.logs.at(-1)).toContain("backup_pre stopped part way");
  });
  test("the watcher resumes when no post came within 10 minutes, and not before", async () => {
    const w = procWorld();
    await pre(w.d);
    const token = w.state()!.token;
    let slept = 0;
    const watcher = { ...w.d, self: 52, sleep: async (ms: number) => { slept += ms; w.advance(ms); } };
    expect(await watch(watcher, token)).toBe(0);
    expect(slept).toBeGreaterThanOrEqual(RESUME_AFTER_S * 1000);
    expect(slept).toBeLessThan((RESUME_AFTER_S + 10) * 1000);
    expect(w.stopped()).toEqual([]);
    expect(w.logs.at(-1)).toContain("no backup_post came within 10 minutes");
  });
  test("the watcher of a pause already resumed, or of an older pause, does nothing", async () => {
    const w = procWorld();
    await pre(w.d);
    const token = w.state()!.token;
    post(w.d);
    await pre(w.d);                                                       // the next backup's pause
    w.sent.length = 0;
    expect(await watch({ ...w.d, self: 52 }, token)).toBe(0);
    expect(w.sent).toEqual([]);
    expect(w.stopped()).toEqual(WRITERS);
  });
  test("a pause left in place (its post never came) is resumed before the next one", async () => {
    const w = procWorld();
    await pre(w.d);
    w.sent.length = 0;
    expect(await pre(w.d)).toBe(0);
    expect(w.logs.some((l) => l.includes("an earlier pause was still in place"))).toBe(true);
    expect(w.signalled("SIGCONT")).toEqual(WRITERS);
    expect(w.stopped()).toEqual(WRITERS);
  });
  test("with its list lost, post resumes every process a pause would take that shows stopped", async () => {
    const w = procWorld();
    await pre(w.d);
    w.d.drop();
    expect(post(w.d)).toBe(0);
    expect(w.stopped()).toEqual([]);
    expect(w.logs.at(-1)).toBe("backup: no pause list could be read, so the 8 stopped processes were resumed");
    expect(strays(w.d)).toBe(0);
  });
  test("post with nothing paused does nothing and succeeds (the Supervisor fails a backup whose post fails)", () => {
    const w = procWorld();
    expect(post(w.d)).toBe(0);
    expect(w.sent).toEqual([]);
    expect(w.logs).toEqual(["backup: nothing was paused"]);
  });
  test("candidates never include its own ancestors or descendants, PID 1, or a zombie", () => {
    const w = procWorld();
    w.procs.push({ pid: 52, ppid: SELF, comm: "bun", state: "S", start: "1052", uid: 0 });
    const c = candidates(w.d.procs(), SELF, null).map((q) => q.pid);
    for (const k of [1, 2, 10, 11, 12, 14, 50, SELF, 52]) expect(c).not.toContain(k);
    expect(candidates(w.d.procs(), SELF, 4).map((q) => q.pid)).toEqual([4, 5, 6, 13]);   // a test's own subtree only
  });
});

// -- the probe's view of a pre/post cycle ---------------------------------------------------------------------
const T = 1_796_000_000;                                                    // Dec 3, 2026, in the afternoon (New York)
const id = (n: number) => n.toString(16).padStart(16, "0");
function startsWorld() {
  const dir = tmp();
  const notices: string[][] = [];
  const n = (...a: string[]) => { notices.push(a); return 0; };
  const at = (r: string) => paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, r) });
  return { dir, notices, n, at, p: at("c0") };
}
// One container's life as the run script records it: the install (when its version is new), the container start,
// his first session start, and later the Supervisor's stop (TERM trap, then s6's finish with 256/15).
function app(w: ReturnType<typeof startsWorld>, notice = w.n) {
  let c = 0, start = "";
  return {
    start(t: number, version: string, n: typeof notice = notice) {
      c++; start = id(c);
      const p = w.at(`c${c}`);
      recordInstall(p, version, t);
      const kind = recordBoot(p, t, n, start);
      sessionStart(p, t + 5, null, n, "");
      return kind;
    },
    stop(t: number) {
      const p = w.at(`c${c}`);
      stopAsked(p, t, "", start);
      stopFinish(p, t + 1, 256, 15);
    },
    pass(t: number, n: typeof notice = notice) { checkStarts(w.at(`c${c}`), t, n); checkBoots(w.at(`c${c}`), t, n); },
  };
}

describe("a backup_pre and backup_post cycle adds no counted start", () => {
  test("the probe's records are the same after a pause and resume as before it", async () => {
    const w = startsWorld();
    const a = app(w);
    a.start(T, "0.25.1");
    const before = [readFileSync(w.p.boots, "utf8"), readFileSync(w.p.starts, "utf8")];
    const pw = procWorld();
    expect(await pre(pw.d)).toBe(0);
    expect(post(pw.d)).toBe(0);
    a.pass(T + 600);
    expect([readFileSync(w.p.boots, "utf8"), readFileSync(w.p.starts, "utf8")]).toEqual(before);
    expect(allStarts(before[0], before[1]).length).toBe(1);               // the container's own start, nothing more
    expect(w.notices.filter((x) => x[0] !== "clear")).toEqual([]);
  });
  test("a backup no longer reaches the probe at all: the run script and his session never stop", () => {
    // The run script records a start only from its own start (boot) and his session's start (session-start);
    // a pause ends neither, and backup.ts calls neither.
    const run = src("rootfs/etc/services.d/cain/run");
    expect(run.match(/probe\/main\.ts" boot /g)?.length).toBe(1);
    expect(run.match(/probe\/main\.ts" session-start /g)?.length).toBe(1);
  });
});

// -- Dec 3's day, replayed ------------------------------------------------------------------------------------
// The 24 hours before 4:04 PM Dec 3: six installs of Cain (two the evening before, four that day) and the nightly
// backup at 5:44 AM. Cold, each install was two asked starts (its backup's, then its update's) and the nightly
// backup one more: 13 asked starts by the last update, past the asked and every-start day limits (12), so that
// update set off four alarms at once. Hot, each install is one asked start (its update) and the backup none.
const H = 3600;
const INSTALLS = [-22 * H, -19 * H, -7 * H, -5 * H, -2.5 * H, -180].map((s) => T + s);   // the last: 4:01 PM's backup start
const NIGHTLY = T - 10.3 * H;
const VERSIONS = ["0.22.0", "0.23.0", "0.24.0", "0.24.1", "0.24.2", "0.24.3"];
function replay(hot: boolean, useMoment: boolean) {
  const w = startsWorld();
  const tellsAt: { at: number; calls: string[][] }[] = [];
  const a = app(w);
  let version = "0.21.0";
  const call = (at: number, f: (n: (...x: string[]) => number) => void) => {
    const before = w.notices.length;
    if (useMoment) { const m = moment(w.n); f(m); m.flush(); } else f(w.n);
    const calls = w.notices.slice(before).filter((x) => x[0] === "tell" || x[0] === "tells");
    if (calls.length) tellsAt.push({ at, calls });
  };
  // Everything in time order: the starts, and the probe's pass every 5 minutes between them.
  type Step = [number, () => void];
  const steps: Step[] = [[T - 30 * H, () => call(T - 30 * H, (n) => a.start(T - 30 * H, version, n))]];
  for (const t of [NIGHTLY]) {
    if (!hot) steps.push([t, () => { a.stop(t); call(t + 20, (n) => a.start(t + 20, version, n)); }]);   // cold: stopped and started
  }                                                                     // hot: nothing reaches the probe
  INSTALLS.forEach((t, i) => {
    if (!hot) steps.push([t, () => { a.stop(t); call(t + 20, (n) => a.start(t + 20, version, n)); }]);   // its backup, cold
    const u = t + 160;                                                  // the update: stopped, then the new version starts
    steps.push([u, () => { a.stop(u); version = VERSIONS[i]; call(u + 30, (n) => a.start(u + 30, version, n)); }]);
  });
  for (let t = T - 30 * H + 300; t <= T + 2 * H; t += 300) steps.push([t + 45, () => call(t + 45, (n) => a.pass(t + 45, n))]);
  steps.sort((x, y) => x[0] - y[0]);
  for (const [, f] of steps) f();
  return { w, tellsAt };
}

describe("Dec 3's day replayed", () => {
  test("cold, as it was: the last install's update set off four alarms at once, one message each", () => {
    const { w, tellsAt } = replay(false, false);
    expect(parseAsked(readFileSync(w.p.boots, "utf8")).filter((t) => t > T - 24 * H).length).toBe(ASKED_DAY_MAX + 1);
    expect(tellsAt.length).toBe(1);
    expect(tellsAt[0].calls.map((c) => c[1])).toEqual(["asked-loop", "update-asked", "start-loop", "update-starts"]);
  }, 60_000);
  test("cold, with this release's moments: the same four alarms, as one message", () => {
    const { tellsAt } = replay(false, true);
    expect(tellsAt.length).toBe(1);
    expect(tellsAt[0].calls.length).toBe(1);
    const [cmd, ...pairs] = tellsAt[0].calls[0];
    expect(cmd).toBe("tells");
    expect(pairs.filter((_, i) => i % 2 === 0)).toEqual(["asked-loop", "update-asked", "start-loop", "update-starts"]);
  }, 60_000);
  test("hot: several installs, each one update stop and one start, plus the nightly backup: no restart alarm", () => {
    for (const m of [false, true]) {
      const { w, tellsAt } = replay(true, m);
      expect(tellsAt).toEqual([]);
      const boots = readFileSync(w.p.boots, "utf8");
      expect(parseAsked(boots).filter((t) => t > T - 24 * H).length).toBe(INSTALLS.length);   // one per install, none per backup
      expect(allStarts(boots, readFileSync(w.p.starts, "utf8")).filter((s) => s.at > T - 24 * H).length).toBeLessThanOrEqual(ALL_DAY_MAX);
    }
  }, 60_000);
});

// -- a real loop still alarms exactly as today -----------------------------------------------------------------
describe("a requested restart every 11 minutes all day still alarms exactly as today", () => {
  function loop(useMoment: boolean) {
    const w = startsWorld();
    const a = app(w);
    const out: { i: number; calls: string[][] }[] = [];
    a.start(T, "0.25.1");
    for (let i = 1; i <= 140; i++) {
      const t = T + i * 660;
      a.stop(t - 30);
      const before = w.notices.length;
      // As on the Pi: the start is one moment, the pass a minute later another.
      if (useMoment) { const m = moment(w.n); a.start(t, "0.25.1", m); m.flush(); const m2 = moment(w.n); a.pass(t + 60, m2); m2.flush(); }
      else { a.start(t, "0.25.1"); a.pass(t + 60); }
      const calls = w.notices.slice(before).filter((x) => x[0] === "tell" || x[0] === "tells");
      if (calls.length) out.push({ i, calls });
    }
    return out;
  }
  test("the same start trips it, with the same alarms and the same words; with moments they come as one message", () => {
    const today = loop(false), now = loop(true);
    expect(today.length).toBeGreaterThan(0);
    expect(now.map((x) => x.i)).toEqual(today.map((x) => x.i));
    for (let k = 0; k < today.length; k++) {
      expect(now[k].calls.every((c) => c[0] === "tells")).toBe(true);
      expect(now[k].calls.length).toBe(1);                              // each trips at its start: one message
      expect(now[k].calls.flatMap((c) => c.slice(1))).toEqual(today[k].calls.flatMap((c) => c.slice(1, 3)));
    }
    // At most 6 an hour stays under the hour's limits; the day's (more than 12) catch it: every start
    // together at the 12th asked one (13 with the first start, an update's), the asked ones at the 13th.
    expect(today.slice(0, 2).map((x) => [x.i, x.calls.map((c) => c[1])])).toEqual([
      [ALL_DAY_MAX, ["start-loop", "update-starts"]], [ASKED_DAY_MAX + 1, ["asked-loop", "update-asked"]],
    ]);
    expect(today[1].calls[0][2]).toBe("13 in 24 hours");
  }, 300_000);
});

// -- one message per moment ---------------------------------------------------------------------------------
describe("one message per moment: the probe's side", () => {
  test("a moment's alarms are told once, together, and their flags are kept only once notice.sh took them", () => {
    for (const rc of [0, 1, 75]) {
      const w = startsWorld();
      const calls: string[][] = [];
      const n = (...a: string[]) => { calls.push(a); return a[0] === "tells" ? rc : 0; };
      const lines = Array.from({ length: 7 }, (_, i) => `${T + i * 300} asked`).join("\n") + "\n";
      mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
      writeFileSync(w.p.boots, lines);
      const m = moment(n);
      checkStarts(w.p, T + 2100, m); checkBoots(w.p, T + 2100, m);           // checkAll runs twice in a pass: told once
      expect(calls).toEqual([]);                                              // nothing goes before the flush
      m.flush();
      expect(calls.length).toBe(1);
      expect(calls[0][0]).toBe("tells");
      expect(calls[0].filter((_, i) => i % 2 === 1)).toEqual(["asked-loop"]);
      expect(existsSync(`${w.p.alarmed}-asked`)).toBe(rc <= 1);
      // The next pass: told already (rc 0 or 1), or raised again (75: notice.sh couldn't have its lock).
      const again = moment(n);
      checkBoots(w.p, T + 2400, again); again.flush();
      expect(calls.length).toBe(rc <= 1 ? 1 : 2);
    }
  });
  test("without a moment each alarm is told alone, as before", () => {
    const w = startsWorld();
    const lines = Array.from({ length: 7 }, (_, i) => `${T + i * 300} asked`).join("\n") + "\n";
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    writeFileSync(w.p.boots, lines);
    checkBoots(w.p, T + 2100, w.n);
    expect(w.notices).toEqual([["tell", "asked-loop", "7 in 60 minutes"]]);
  });
  test("the probe's start, session start and pass each use one moment", () => {
    const main = readFileSync(join(OPT, "probe", "main.ts"), "utf8");
    expect(main).toMatch(/const m = moment\(noticeCall\(p\)\); try \{ checkStarts\(p, now\(\), m\); checkBoots\(p, now\(\), m\); \} finally \{ m\.flush\(\); \}/);
    expect(main).toMatch(/try \{ k = recordBoot\(p, now\(\), m, idArg\(arg\)\); \} finally \{ m\.flush\(\); \}/);
    expect(main).toMatch(/try \{ r = sessionStart\(p, now\(\), raw === "" \? null : Number\(raw\), m, idArg\(process\.argv\[4\]\)\); \} finally \{ m\.flush\(\); \}/);
  });
});

describe("one message per moment: notice.sh tells", () => {
  const NOTICE = join(OPT, "notice.sh");
  function rig(fail = false) {
    const dir = tmp();
    mkdirSync(join(dir, "opt"));
    writeFileSync(join(dir, "opt", "alert.sh"), fail ? "#!/bin/bash\nexit 1\n" : `#!/bin/bash\nprintf '%s\\n\\x1e\\n' "$1" >> "${dir}/bot"\n`, { mode: 0o755 });
    const path = [process.env.PATH ?? ""];
    if (!Bun.which("flock")) {                                             // Windows test runs only: no flock there
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(dir, "bin", "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
      path.unshift(join(dir, "bin"));
    }
    const env = { ...process.env, PATH: path.join(process.platform === "win32" ? ";" : ":"), NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir,
      NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
    const run = (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env });
    const bot = () => (existsSync(join(dir, "bot")) ? readFileSync(join(dir, "bot"), "utf8").split("\n\x1e\n").filter(Boolean) : []);
    const text = (kind: string, cause: string) => Bun.spawnSync(["bash", NOTICE, "text", kind, cause]).stdout.toString().split("\n")[1];
    const state = (g: string) => readFileSync(join(dir, "c1", "notice.d", g), "utf8");
    const swap = (ok: boolean) => writeFileSync(join(dir, "opt", "alert.sh"), ok ? `#!/bin/bash\nprintf '%s\\n\\x1e\\n' "$1" >> "${dir}/bot"\n` : "#!/bin/bash\nexit 1\n", { mode: 0o755 });
    return { dir, run, bot, text, state, swap };
  }
  const FOUR = ["asked-loop", "13 in 24 hours", "update-asked", "Cain 0.24.3, installed 3 minutes ago",
    "start-loop", "13 starts in 24 hours: 13 asked", "update-starts", "Cain 0.24.3, installed 3 minutes ago"];
  test("four alarms at one moment make one message, each alarm's own text in it, in order, plainly joined", () => {
    const r = rig();
    expect(r.run("tells", ...FOUR).exitCode).toBe(0);
    const bot = r.bot();
    expect(bot.length).toBe(1);
    const want = [0, 2, 4, 6].map((i) => r.text(FOUR[i], FOUR[i + 1]));
    expect(bot[0]).toBe(want.join("\n\n"));
    for (const g of ["asked", "all", "update"]) expect(r.state(g)).toMatch(/^discord 1$/m);
    expect(r.state("asked")).toMatch(/^kind asked-loop$/m);
    // Told again while they stand, each the group's standing alarm: nothing more to his bot.
    expect(r.run("tells", ...FOUR.slice(0, 2), ...FOUR.slice(4))).toMatchObject({ exitCode: 0 });
    expect(r.bot().length).toBe(1);
  });
  test("a moment longer than Discord takes goes in as few messages as fit, never splitting an alarm", () => {
    const r = rig();
    const all = ["restarts", "4 in 30 minutes", "self-loop", "5 in 60 minutes", "unseen-loop", "4 in 30 minutes", "boots", "4 in 30 minutes",
      "asked-loop", "7 in 60 minutes", "start-loop", "9 starts in an hour: 7 asked, 2 plain", "update-exits", "Cain 0.25.1, installed 1 hour ago",
      "update-unseen", "Cain 0.25.1, installed 1 hour ago", "update-boots", "Cain 0.25.1, installed 1 hour ago", "update-asked", "Cain 0.25.1, installed 1 hour ago",
      "update-starts", "Cain 0.25.1, installed 1 hour ago"];
    expect(r.run("tells", ...all).exitCode).toBe(0);
    const bot = r.bot();
    const texts = all.filter((_, i) => i % 2 === 0).map((k, j) => r.text(k, all[2 * j + 1]));
    expect(bot.length).toBeGreaterThan(1);
    expect(bot.length).toBeLessThan(texts.length);
    for (const m of bot) expect(m.length).toBeLessThanOrEqual(2000);
    expect(bot.join("\n\n")).toBe(texts.join("\n\n"));                      // every text, whole, once, in order
  });
  test("a message his bot didn't take is sent again alone, alarm by alarm, by the next tick", () => {
    const r = rig(true);
    expect(r.run("tells", ...FOUR).exitCode).toBe(0);
    expect(r.state("asked")).toMatch(/^discord 0$/m);
    r.swap(true);
    r.run("tick");
    // The groups each send their own standing alarm: asked, all, and the update group's latest.
    expect(r.bot().sort()).toEqual([r.text("asked-loop", FOUR[1]), r.text("start-loop", FOUR[5]), r.text("update-starts", FOUR[7])].sort());
  });
  test("tells takes the restart alarms only, in pairs; anything else changes nothing", () => {
    const r = rig();
    expect(r.run("tells", "probe", "x").exitCode).toBe(2);
    expect(r.run("tells", "asked-loop").exitCode).toBe(2);
    expect(r.run("tells", "asked-loop", "7 in 60 minutes", "frozen", "x").exitCode).toBe(2);
    expect(r.bot()).toEqual([]);
    expect(existsSync(join(r.dir, "c1", "notice.d", "asked"))).toBe(false);
  });
});

// -- on Linux: real processes ------------------------------------------------------------------------------
describe.skipIf(process.platform === "win32")("backup.ts on real processes (Linux)", () => {
  test("pre pauses a writer and returns at once (its watcher holds none of its output); post resumes it", async () => {
    const dir = tmp();
    const out = join(dir, "ticks");
    const writer = Bun.spawn(["bash", "-c", `while :; do date +%s%N >> ${out}; sleep 0.05; done`], { stdio: ["ignore", "ignore", "ignore"] });
    try {
      await Bun.sleep(300);
      const env = { ...process.env, BACKUP_ONLY: String(writer.pid), BACKUP_DIR: join(dir, "state"), BACKUP_LOG: join(dir, "log") };
      const t0 = Date.now();
      const p = Bun.spawnSync([process.execPath, join(OPT, "backup.ts"), "pre"], { env, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
      expect(p.exitCode).toBe(0);
      expect(Date.now() - t0).toBeLessThan(20_000);                     // not held open by the watcher
      const stat = readFileSync(`/proc/${writer.pid}/stat`, "utf8");
      expect(stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3)).toBe("T");
      const size = statSync(out).size;
      await Bun.sleep(400);
      expect(statSync(out).size).toBe(size);                            // still while paused
      expect(Bun.spawnSync([process.execPath, join(OPT, "backup.ts"), "post"], { env, timeout: 30_000 }).exitCode).toBe(0);
      await Bun.sleep(400);
      expect(statSync(out).size).toBeGreaterThan(size);                 // writing again
      const log = readFileSync(join(dir, "log"), "utf8");
      expect(log).toMatch(/\[cain\] backup: paused \d+ processes/);
      expect(log).toMatch(/\[cain\] backup: resumed \d+ processes \(the backup is written\)/);
      expect(existsSync(join(dir, "state", "paused.json"))).toBe(false);
    } finally { writer.kill(9); }
  });
});

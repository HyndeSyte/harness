// Late jobs (Cain 0.35.13, due.ts, probe/due.ts, the run script's job()): real mark files, a clock moved by hand.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markOf } from "../rootfs/opt/cain/due";
import { dueJobs } from "../rootfs/opt/cain/probe/due";
import { restartJob } from "../rootfs/opt/cain/probe/main";

setDefaultTimeout(30_000);
const TZ = "America/New_York", MIN = 60_000, H = 60 * MIN;
const T = Date.UTC(2025, 2, 4, 14, 0);   // 9 AM, a made-up day
const OPT = join(import.meta.dir, "../rootfs/opt/cain");
const RUN = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/cain/run"), "utf8").replaceAll("\r\n", "\n");
const code = (s: string) => s.split("\n").filter((l) => !/^\s*(#|\/\/)/.test(l)).join("\n");

function rig() {
  const dir = mkdtempSync(join(tmpdir(), "due-")), marks = join(dir, "marks"), kept = join(dir, "kept"), file = join(dir, "due.json");
  mkdirSync(marks); mkdirSync(kept);
  const cain: string[] = [], owner: string[] = [], started: string[] = [];
  const how = { rc: 0, there: true, full: false, stopped: false, skew: 0 };
  let clock = {};
  const touch = (n: string, t: number) => { const f = join(kept, `${n}.ran`); writeFileSync(f, ""); utimesSync(f, t / 1000, t / 1000); };
  const r = {
    dir, marks, kept, file, cain, owner, started, how, touch,
    // As the run script writes one at `t`: an hour allowed, unless said.
    mark: (n: string, t: number, o: { allow?: number; pid?: number; words?: string } = {}) =>
      writeFileSync(join(marks, n), `${(o.allow ?? H) / 1000} ${(t + (o.allow ?? H)) / 1000} ${o.pid ?? 50} 7 ${o.words ?? ""}\n`),
    restart: () => { clock = {}; },
    look: (now: number) => dueJobs({ now, upMs: now - T + H - how.skew, tz: TZ, marks, kept, file, clock, stopped: how.stopped,
      write: (p, t) => { if (how.full) throw new Error("full"); writeFileSync(p, t); },
      restart: (m, hard) => { started.push(`${m.pid}${hard ? " hard" : ""}`); return how.there; },
      relay: (t) => cain.push(t), say: (l) => { owner.push(l); return how.rc; }, log: () => {} }),
    // Every 5 minutes, as the probe does: how many lines Cain and the owner got.
    run: (from: number, to = from) => { const a = [cain.length, owner.length]; for (let t = from; t <= to; t += 5 * MIN) r.look(t); return [cain.length - a[0], owner.length - a[1]]; },
  };
  return r;
}
const WORDS = "saving changes to your list";

test("a job that finishes in time is never told, for a day and a night", () => {
  const r = rig();
  r.mark("a-job", T, { words: WORDS });
  for (let t = T; t <= T + 24 * H; t += 30 * MIN) { r.touch("a-job", t); expect(r.run(t, t + 25 * MIN)).toEqual([0, 0]); }
  expect([r.started, existsSync(r.file)]).toEqual([[], false]);
});

test("a hung job is started again; when that helps, Cain hears once and the owner never", () => {
  const r = rig();
  r.mark("a-job", T, { words: WORDS }); r.touch("a-job", T + 5 * MIN);
  expect(r.run(T + 5 * MIN, T + 60 * MIN)).toEqual([0, 0]);
  expect(r.run(T + 65 * MIN)).toEqual([0, 0]);
  expect(r.started).toEqual(["50"]);
  r.touch("a-job", T + 67 * MIN);
  expect(r.run(T + 70 * MIN, T + 2 * H)).toEqual([1, 0]);
  expect(r.cain[0]).toStartWith("a-job in your App was late and runs again: the App started it again.");
  expect(r.started.length).toBe(1);
});

test("one that stays late is told to Cain once, 2 hours later to the owner once, and once to each when it runs again; no more for days", () => {
  const r = rig();
  r.mark("a-job", T, { words: WORDS }); r.touch("a-job", T + 5 * MIN);
  expect(r.run(T + 65 * MIN, T + 70 * MIN)).toEqual([0, 0]);
  expect(r.started).toEqual(["50", "50 hard"]);
  expect(r.run(T + 75 * MIN)).toEqual([1, 0]);
  expect(r.cain[0]).toStartWith("Late in your App: a-job (last finished Mar 4 at 9:05 AM; the App started it again, which didn't help). Log it as a Build item");
  expect(r.cain[0]).toEndWith("Not a message from Dane.");
  expect(r.run(T + 80 * MIN, T + 190 * MIN)).toEqual([0, 0]);
  expect(r.run(T + 195 * MIN)).toEqual([1, 1]);
  expect(r.owner[0]).toBe("Cain's App stopped saving changes to your list, and starting that again didn't help. Cain has it on his list to fix. Restarting the Cain App in Home Assistant (Settings > Apps > Cain) may bring it back sooner.");
  r.restart();
  expect(r.run(T + 200 * MIN, T + 72 * H)).toEqual([0, 0]);
  expect(r.started.length).toBe(2);
  r.touch("a-job", T + 72 * H + MIN);
  expect(r.run(T + 72 * H + 5 * MIN, T + 73 * H)).toEqual([1, 1]);
  expect([r.owner[1], r.cain[2].split(".")[0]]).toEqual(["Cain's App is saving changes to your list again.", "a-job in your App runs again"]);
  // Late anew is a new one.
  expect(r.run(T + 73 * H + 5 * MIN, T + 74 * H)[0]).toBe(1);
});

test("a job with nothing of his in its mark never reaches the owner", () => {
  const r = rig();
  r.mark("a-job", T);
  expect(r.run(T, T + 30 * H)).toEqual([1, 0]);
  expect(r.cain[0]).toContain("(never finished yet;");
  expect(r.cain[0]).toContain("Nothing to tell Dane.");
});

test("several late at once are one line each to Cain and the owner", () => {
  const r = rig();
  r.mark("a-job", T, { words: WORDS }); r.mark("b-job", T, { words: "sending jobs to your PC" }); r.mark("c-job", T);
  expect(r.run(T, T + 5 * H)).toEqual([2, 1]);
  expect(r.owner[0]).toContain("stopped saving changes to your list, and sending jobs to your PC, and");
});

test("nothing to the owner from 10 PM to 7 AM, the end neither", () => {
  const r = rig();
  r.mark("a-job", T + 11 * H, { words: WORDS });   // 8 PM
  expect(r.run(T + 11 * H, T + 21 * H + 55 * MIN)).toEqual([1, 0]);
  expect(r.run(T + 22 * H)).toEqual([1, 1]);
  r.touch("a-job", T + 37 * H + MIN);              // 10:01 PM
  expect(r.run(T + 37 * H + 5 * MIN, T + 37 * H + 30 * MIN)).toEqual([1, 0]);
  for (let t = T + 38 * H; t < T + 46 * H; t += 30 * MIN) { r.touch("a-job", t); expect(r.run(t, t + 25 * MIN)).toEqual([0, 0]); }
  r.touch("a-job", T + 46 * H);
  expect(r.run(T + 46 * H, T + 46 * H + 30 * MIN)).toEqual([0, 1]);
});

test("a send that didn't go is tried again; one that may have gone, once more an hour later", () => {
  const r = rig();
  r.mark("a-job", T, { words: WORDS });
  r.run(T, T + 3 * H + 5 * MIN);
  r.how.rc = 1;
  expect(r.run(T + 190 * MIN, T + 200 * MIN)[1]).toBe(3);
  r.how.rc = 28;
  expect(r.run(T + 205 * MIN, T + 260 * MIN)).toEqual([1, 1]);
  expect(r.cain.at(-1)).toContain("may just have been told");
  expect(r.run(T + 265 * MIN, T + 12 * H)).toEqual([1, 1]);
});

test("a job switched off, or not run by this version, has no mark: nothing, also when it was late before", () => {
  const r = rig();
  r.touch("gone", T - 900 * H);
  expect(r.run(T, T + 2 * H)).toEqual([0, 0]);
  r.mark("a-job", T, { words: WORDS });
  expect(r.run(T + 2 * H, T + 2 * H + 10 * MIN)[0]).toBe(1);
  rmSync(join(r.marks, "a-job"));
  expect(r.run(T + 3 * H, T + 30 * H)).toEqual([0, 0]);
  expect(readFileSync(r.file, "utf8")).toBe("{}");
});

test("a clock set forward or back raises nothing, and a job dead since is still found after its whole time", () => {
  for (const by of [500 * H, -500 * H]) {
    const r = rig();
    r.mark("daily", T, { allow: 30 * H }); r.mark("a-job", T); r.touch("a-job", T + 5 * MIN); r.touch("daily", T);
    expect(r.run(T, T + 10 * MIN)).toEqual([0, 0]);
    r.how.skew = by;
    expect(r.run(T + by + 15 * MIN, T + by + 70 * MIN)).toEqual([0, 0]);
    expect(r.started).toEqual([]);
    if (by > 0) { expect(r.run(T + by + 75 * MIN, T + by + 2 * H)[0]).toBe(1); expect(r.cain[0]).not.toContain("daily"); }
  }
});

test("the App started anew while a job is late: no word that it runs again, and no second line", () => {
  const r = rig();
  r.mark("a-job", T, { words: WORDS }); r.touch("a-job", T + 5 * MIN);
  expect(r.run(T, T + 4 * H)).toEqual([2, 1]);
  r.restart(); r.mark("a-job", T + 4 * H, { words: WORDS });
  expect(r.run(T + 4 * H, T + 9 * H)).toEqual([0, 0]);
});

test("a step inside another job (no loop of its own) isn't started again; Cain hears at once", () => {
  const r = rig();
  r.mark("a-step", T, { pid: 0 });
  expect(r.run(T + H)).toEqual([1, 0]);
  expect([r.started, r.cain[0].includes("a-step (never finished yet).")]).toEqual([[], true]);
});

test("nothing to stop: Cain is told so", () => {
  const r = rig();
  r.how.there = false; r.mark("a-job", T);
  r.run(T, T + 2 * H);
  expect(r.cain[0]).toContain("the App couldn't start it again");
});

test("with no place to keep what was told, nothing is stopped or said; a kept file that can't be read is started anew", () => {
  const r = rig();
  r.mark("a-job", T); r.how.full = true;
  for (let i = 0; i < 3; i++) expect(() => r.look(T + 2 * H)).toThrow("full");
  expect([r.started, r.cain]).toEqual([[], []]);
  r.how.full = false;
  for (const junk of [null, "", "[]", '{"a-job":5}']) {
    rmSync(r.file, { recursive: true, force: true });
    if (junk === null) mkdirSync(r.file); else writeFileSync(r.file, junk);
    expect(r.run(T + 3 * H, T + 4 * H)[0]).toBe(1);
  }
});

test("a mark that isn't as the run script writes it silences no other", () => {
  const r = rig();
  writeFileSync(join(r.marks, "bad"), "x\n"); mkdirSync(join(r.marks, "dir")); writeFileSync(join(r.marks, "a-job.tmp"), ""); r.mark("a-job", T);
  expect(r.run(T + H, T + 2 * H)).toEqual([1, 0]);
  expect(markOf("bad", T, r.marks, r.kept)).toBe(null);
});

test("only what a loop of the run script's own runs now is stopped", () => {
  const proc = mkdtempSync(join(tmpdir(), "proc-")), killed: string[] = [];
  const p = (pid: number, ppid: number, name = "bash") => { mkdirSync(join(proc, `${pid}`)); writeFileSync(join(proc, `${pid}`, "stat"), `${pid} (${name}) S ${ppid} 1 1`); };
  p(7, 1); p(50, 7); p(51, 50, "a ) S 9 b"); p(52, 51); p(60, 1); p(61, 60);
  const go = (pid: number, hard = false) => restartJob({ pid, parent: 7 }, hard, proc, (k, s) => killed.push(`${k} ${s}`));
  expect([go(50), go(50, true), go(60), go(99), go(0)]).toEqual([true, true, false, false, false]);
  expect(killed).toEqual(["51 SIGTERM", "51 SIGKILL"]);
});

// The probe itself, as the run script starts it (Windows has no Linux folder modes).
test.skipIf(process.platform === "win32")("the probe's loop looks at the marks, says it finished itself, and a new start repeats nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "due-loop-")), marks = join(root, "marks"), kept = join(root, "kept"), queue = join(root, "queue"), passes = join(root, "probe", "passes.jsonl");
  mkdirSync(marks); mkdirSync(kept); writeFileSync(join(marks, "a-step"), "60 1000 0 7 \n");
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").length : 0);
  for (const n of [1, 2]) {
    const p = Bun.spawn([process.execPath, join(OPT, "probe/main.ts"), "loop"], { stdout: "ignore", stderr: "ignore", env: { ...process.env, CAIN_JOB: "probe", PROBE_DIR: join(root, "probe"), PROBE_RUN: join(root, "run"),
      PROBE_NOTICE: "/bin/true", PROBE_FIRST_S: "0", JOBS_DIR: join(root, "none"), DUE_DIR: marks, DUE_KEPT: kept, RELAY_QUEUE: queue, CHECKIN_TZ: TZ } });
    for (let i = 0; i < 150 && lines(passes) < n; i++) await Bun.sleep(100);
    await Bun.sleep(500); p.kill(); await p.exited;
    expect([lines(passes), lines(queue), existsSync(join(kept, "probe.ran"))]).toEqual([n, 1, true]);
  }
  expect(JSON.parse(readFileSync(queue, "utf8")).text).toStartWith("Late in your App: a-step (never finished yet).");
}, 60_000);

// -- the run script's own part, in real bash
const HELPERS = /\nmark\(\) \{[^]+?\nturn\(\) .+\n/.exec(RUN)![0];
function bash(script: string, dir = mkdtempSync(join(tmpdir(), "job-"))) {
  const p = Bun.spawnSync(["bash", "-euo", "pipefail", "-c", `bashio::log.warning() { echo "warning: $*"; }\nDUE=. DUE_KEPT=.\n${HELPERS}\n${script}`], { cwd: dir });
  return { dir, code: p.exitCode, out: p.stdout.toString() };
}
const STOP = (n: number) => `n=0; sleep() { [ $((n+=1)) -lt ${n} ] || exit 0; }\n`;

test("job(): marks its start, goes on after a crash, and only an end with 0 counts as finished", () => {
  const bad = bash(`${STOP(4)}work() { echo ran; return 1; }\n( job a-job 3600 5 "some words" work )`);
  expect([bad.code, bad.out.split("ran").length - 1, existsSync(join(bad.dir, "a-job.ran"))]).toEqual([0, 4, false]);
  const m = markOf("a-job", Date.now(), bad.dir, bad.dir)!;
  expect([m.allow, m.words, m.ran, m.pid > 1, m.parent > 0]).toEqual([H, "some words", 0, true, true]);
  expect(Math.abs(m.due - Date.now() - H)).toBeLessThan(MIN);
  const ok = bash(`${STOP(2)}( job a-job 3600 5 "" true )`);
  expect(Math.abs(statSync(join(ok.dir, "a-job.ran")).mtimeMs - Date.now())).toBeLessThan(MIN);
});

test("turn(): a script's own answer is a turn done; one that can't run, or was stopped, isn't", () => {
  expect(bash(`for c in 0 1 5 126 127 143; do turn bash -c "exit $c" && echo $c; done; true`).out.trim().split("\n")).toEqual(["0", "1", "5"]);
});

test("a mark that can't be written stops no job", () => {
  const r = bash(`DUE=./none DUE_KEPT=./none\n${STOP(3)}work() { echo ran; }\n( job a-job 3600 5 "" work )`);
  expect([r.code, r.out.split("ran\n").length - 1, r.out.includes("warning: The job a-job has no mark")]).toEqual([0, 3, true]);
  const p = Bun.spawnSync([process.execPath, "-e", `const d = await import(${JSON.stringify(join(OPT, "due.ts"))}); d.ran(); d.ran("x"); d.off("y"); console.log("on")`],
    { env: { ...process.env, CAIN_JOB: "a-job", DUE_DIR: join(r.dir, "none"), DUE_KEPT: join(r.dir, "none") } });
  expect(p.stdout.toString().trim()).toBe("on");
});

test("a start gives a daily job that ran before 4 hours at most, never a whole day anew", () => {
  const start = (agoH: number) => {
    const dir = mkdtempSync(join(tmpdir(), "job-")), f = join(dir, "a-job.ran"), t = Date.now() / 1000 - agoH * 3600;
    writeFileSync(f, ""); utimesSync(f, t, t);
    bash('mark a-job 108000 0 ""', dir);
    return Math.round((Number(readFileSync(join(dir, "a-job"), "utf8").split(" ")[1]) - Date.now() / 1000) / 360) / 10;
  };
  expect([start(1), start(20), start(29), start(700), start(-50)]).toEqual([29, 10, 4, 4, 30]);
});

test("ran() and off() in a job's own program", () => {
  const dir = mkdtempSync(join(tmpdir(), "job-"));
  writeFileSync(join(dir, "a-job"), ""); writeFileSync(join(dir, "inside"), "");
  const go = (js: string) => Bun.spawnSync([process.execPath, "-e", `const d = await import(${JSON.stringify(join(OPT, "due.ts"))}); ${js}`], { env: { ...process.env, CAIN_JOB: "a-job", DUE_DIR: dir, DUE_KEPT: dir } });
  go("d.ran(); d.ran('inside')");
  expect(readdirSync(dir).sort()).toEqual(["a-job", "a-job.ran", "inside", "inside.ran"]);
  go("d.off('inside')");
  expect(readdirSync(dir).sort()).toEqual(["a-job.ran", "inside.ran"]);
});

// -- the gates: a job added later is covered, or one of these fails
test("every loop of the run script is started by job(), but for the ones named here", () => {
  // The link: the probe looks at its Discord connection each pass. The others are the main loop, in front.
  const own = [/\njob\(\) \{[^]+?\n\}/, /\n  link_pid=""[^]+?\n\) &\nlink_loop=\$!/, /\nstopped\(\) \{[^]+?\n\}/, /\nhold\(\) \{[^]+?\n\}/, /\nwhile true; do\nif \[ -n "\$held" \]; then hold; fi/];
  let rest = code(RUN);
  for (const re of own) { expect(rest).toMatch(re); rest = rest.replace(re, "\n"); }
  // Any other while or until: one that reads its input, or waits in front for something of his session's.
  const loops = rest.match(/^.*(\b(while|until)\b|for \(\( *;).*$/gm)!.filter((l) => !/\bread\b/.test(l) && !/"[^"]*\b(while|until)\b/.test(l));
  expect(loops.map((l) => l.trim())).toEqual(["while session_up; do"]);
  expect(rest.match(/\bjob [a-z][a-z-]* \d+ \d+ "/g)!.length).toBe(rest.match(/(^|[;&|(]) *job /gm)!.length);
});

test("each program a job keeps running says when it finished; each daily step has a mark of its own, and one that names it", () => {
  const all = code(RUN), programs = [...all.matchAll(/\bjob [a-z-]+ .*\bbun "?(?:\$OPT|\/opt\/cain)\/([\w/-]+\.ts)/g)].map((m) => m[1]);
  expect(programs.length).toBeGreaterThan(7);
  for (const f of programs) expect([f, /\bran\(\)/.test(code(readFileSync(join(OPT, f), "utf8")))]).toEqual([f, true]);
  const marked = [...all.matchAll(/^\s*mark ([a-z-]+) \d+ 0 /gm)].map((m) => m[1]).sort();
  const named: string[] = [];
  for (const f of readdirSync(OPT, { recursive: true, encoding: "utf8" }).filter((n) => n.endsWith(".ts") && !/node_modules|^surface/.test(n))) {
    const s = code(readFileSync(join(OPT, f), "utf8")), here = [...new Set([...s.matchAll(/\bran\("([a-z-]+)"\)/g)].map((m) => m[1]))];
    named.push(...here);
    // A step run at a time of day (hm >= …) says so by name, once for each.
    expect([f, here.length]).toEqual([f, (s.match(/\bhm >= /g) ?? []).length]);
  }
  expect(named.sort()).toEqual(marked);
  // His Stop holds the seat check back: on purpose, so that counts as done. A Stop that can't be read doesn't.
  expect(code(readFileSync(join(OPT, "review/main.ts"), "utf8"))).toContain('if (stop.stopped && stop.at !== null) ran("seat-check");');
});

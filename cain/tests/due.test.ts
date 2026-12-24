// The App's own repeating jobs (Cain 0.35.13): the run script's job(), and the marks its jobs leave (due.ts).
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kindOf, markOf } from "../rootfs/opt/cain/due";

setDefaultTimeout(30_000);
const MIN = 60_000, H = 60 * MIN;
const OPT = join(import.meta.dir, "../rootfs/opt/cain");
const RUN = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/cain/run"), "utf8").replaceAll("\r\n", "\n");
const code = (s: string) => s.split("\n").filter((l) => !/^\s*(#|\/\/)/.test(l)).join("\n");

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
  // Written once a minute at most, whatever names the work itself uses (the sign-in page's turn sets `at`).
  expect(bash(`${STOP(5)}touch() { echo wrote; }\nwork() { at=x; }\n( job a-job 3600 2 "" work )`).out.match(/wrote/g)!.length).toBeLessThan(3);
  expect(Math.abs(statSync(join(ok.dir, "a-job.ran")).mtimeMs - Date.now())).toBeLessThan(MIN);
});

test("turn(): a script's own answer is a turn done; one that can't run, was stopped or got no lock isn't", () => {
  expect(bash(`for c in 0 1 5 75 126 127 143; do turn bash -c "exit $c" && echo $c; done; true`).out.trim().split("\n")).toEqual(["0", "1", "5"]);
});

test("alarms that never get their lock count as late, and stopping their loop's work spares the daily upkeep", () => {
  const part = /\nmark\(\) \{[^]+?\ntick\(\) .+\n/.exec(RUN)![0], dir = mkdtempSync(join(tmpdir(), "job-"));
  // As a loop sees it: is the upkeep still a child of the shell that ran the tick?
  const go = (rc: number) => bash(`OPT=.; ${part}\nprintf '#!/bin/sh\\nexit ${rc}\\n' > notice.sh; chmod +x notice.sh; timeout() { command sleep 2; }\n${STOP(3)}( job alarms 3600 600 "" tick )\ntick || true; echo "children: $(jobs -p | wc -l)"`, dir);
  expect([go(75).out.includes("children: 0"), existsSync(join(dir, "alarms.ran"))]).toEqual([true, false]);
  go(1);
  expect(existsSync(join(dir, "alarms.ran"))).toBe(true);
});

test("the start keeps when the machine started, by the clock its marks are written with", () => {
  const line = /\n\{ read -r up _ < \/proc\/uptime .+\n/.exec(RUN)![0], dir = mkdtempSync(join(tmpdir(), "job-"));
  expect(bash(`${line}\ncut -d. -f1 /proc/uptime`, dir).out.trim()).toMatch(/^\d+$/);
  const up = Number(bash("cut -d. -f1 /proc/uptime").out);
  expect(Math.abs(Number(readFileSync(join(dir, ".clock"), "utf8")) - (Date.now() / 1000 - up))).toBeLessThan(10);
  expect(bash(`DUE=./none\n${line}\necho on`).out).toBe("on\n");
  expect(RUN.indexOf(line)).toBeLessThan(RUN.indexOf("; job alarms 3600"));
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

test("job(): after quick failures in a row a longer pause each time, a minute at most; its own again after a good end", () => {
  const go = (pause: number, work: string, n: number) => bash(`n=0; sleep() { echo "s $1"; [ $((n+=1)) -lt ${n} ] || exit 0; }\nwork() { ${work}; }\n( job a-job 3600 ${pause} "" work )`).out.match(/(?<=s )\d+/g)!.map(Number);
  expect(go(2, "return 1", 7)).toEqual([4, 8, 16, 32, 60, 60, 60]);
  expect(go(2, '[ "$n" = 2 ]', 5)).toEqual([4, 8, 2, 4, 8]);
  expect(go(2, "SECONDS=$((SECONDS + 100)); return 1", 3)).toEqual([2, 2, 2]);   // it ran a while first
  expect(go(600, "return 1", 2)).toEqual([600, 600]);
});

test("job(): the log names each failed end, by the job's name and exit only; one that dies at once every time, once an hour", () => {
  const go = (work: string, n: number, by = 0) => bash(`n=0; sleep() { SECONDS=$((SECONDS + ${by})); [ $((n+=1)) -lt ${n} ] || exit 0; }\nwork() { ${work}; }\n( job a-job 3600 2 "some words" work a-secret )`).out.match(/\[cain\].*/g) ?? [];
  expect(go("return 7", 2)[0]).toMatch(/^\[cain\] the job a-job ended \(exit 7\) after \d s; started again in 4 s$/);
  expect(go("true", 5)).toEqual([]);
  expect(go("return 1", 60).length).toBe(4);        // before 4, 8, 16 and 32 seconds, then none within the hour
  expect(go("return 1", 130, 60).length).toBe(6);   // two hours of it
  expect(go("SECONDS=$((SECONDS + 100)); return 1", 4).length).toBe(4);
});

test("a mark whose times lie ahead of a clock set back gives the job its whole time, no more", () => {
  const dir = mkdtempSync(join(tmpdir(), "job-")), now = Date.UTC(2025, 2, 4), f = join(dir, "a-job.ran"), ahead = (now + 500 * H) / 1000;
  writeFileSync(join(dir, "a-job"), `3600 ${ahead} 5 7 \n`);
  expect(markOf("a-job", now, dir, dir)!.due).toBe(now + H);
  writeFileSync(join(dir, "a-job"), `3600 ${now / 1000} 5 7 \n`); writeFileSync(f, ""); utimesSync(f, ahead, ahead);
  expect(markOf("a-job", now, dir, dir)!.due).toBe(now + H);
});

// A keeper's own loop, in its own process, its minutes made short.
function keeper(js: string) {
  const dir = mkdtempSync(join(tmpdir(), "job-")), queue = join(dir, "queue");
  const p = Bun.spawnSync([process.execPath, "-e", `const dir = ${JSON.stringify(dir)}, OPT = ${JSON.stringify(OPT)}; let t = 0; performance.now = () => t; Date.now = () => 1741096800000 + t;   // 9 AM, a made-up day\n\n${js}`],
    { env: { ...process.env, CAIN_JOB: "a-job", DUE_DIR: dir, DUE_KEPT: dir, RELAY_QUEUE: queue } });
  return { out: p.stdout.toString() + p.stderr.toString(), ran: existsSync(join(dir, "a-job.ran")), failing: existsSync(join(dir, "a-job.failing")) ? readFileSync(join(dir, "a-job.failing"), "utf8") : "",
    cain: existsSync(queue) ? readFileSync(queue, "utf8").trim().split("\n").map((l) => JSON.parse(l).text as string) : [] };
}
const RECORD = (plan: string, rounds: number) => keeper(`const { keep } = await import(OPT + "/record/main.ts"); let n = 0;
  await keep({ queue: dir + "/none" }, { nightly: false, stop: () => n >= ${rounds}, clock: () => t, sleep: async () => { t += 60_000; }, run: () => { n++; return ${plan}; } });`);

test("the record keeper: rounds that fail are rounds done, so it is never late; Cain hears once after 2 hours, and once when it works", () => {
  const bad = '{ ok: false, why: "git fetch: fatal: Authentication failed for a made-up address" }';
  const short = RECORD(bad, 119);
  expect([short.ran, short.cain, short.failing]).toEqual([true, [], "119 0"]);
  const long = RECORD(`n <= 300 ? ${bad} : { ok: true }`, 320);
  expect(long.cain.map((l) => l.split(":")[0].slice(0, 40))).toEqual(["The job a-job in your App runs, but has ", "The job a-job in your App works again, a"]);
  expect(long.cain[0]).toContain("GitHub refuses its key. It keeps trying by itself");
  expect([long.cain[0].includes("made-up"), long.failing]).toEqual([false, ""]);
  // One good round between: the 2 hours start anew.
  expect(RECORD(`n % 100 ? ${bad} : { ok: true }`, 330).cain).toEqual([]);
});

test("a failing job's count outlives a new start; told again each day while it lasts, never at night", () => {
  const r = keeper(`const { round } = await import(OPT + "/due.ts"); const { writeFileSync } = await import("node:fs"); writeFileSync(dir + "/a-job.failing", "119 0");
    for (let i = 0; i < 5; i++) { t += 60_000; round("x"); round("x"); }`);
  expect([r.cain.length, r.failing]).toEqual([1, "120 1741096860000"]);
  const again = keeper(`const { round } = await import(OPT + "/due.ts"); const { writeFileSync } = await import("node:fs"); writeFileSync(dir + "/a-job.failing", "120 1741096800000");
    const { existsSync, readFileSync } = await import("node:fs"); let n = 0;
    const lines = () => existsSync(dir + "/queue") ? readFileSync(dir + "/queue", "utf8").trim().split("\\n").length : 0;
    for (let i = 0; i < 4 * 1440; i++) { t += 60_000; round("x"); if (lines() > n) { n = lines(); console.log(t / 3_600_000); } }`);
  // Told at 9 AM on the first day, and 24 hours on each time.
  expect(again.out.trim().split("\n").map(Number)).toEqual([24, 48, 72, 96]);
  const night = keeper(`const { round } = await import(OPT + "/due.ts"); const { writeFileSync, existsSync } = await import("node:fs"); writeFileSync(dir + "/a-job.failing", "118 0"); t = 13 * 3_600_000;
    for (let i = 0; i < 1000; i++) { t += 60_000; round("x"); if (existsSync(dir + "/queue")) { console.log(t / 3_600_000); break; } }`);
  expect(night.out.trim()).toBe("22");   // counted full at 10:02 PM, told at 7 AM
});

test("the PC job keeper: a queue out of reach is told by its own notice, so only the round counts; another error is told as the record's is", () => {
  const go = (cfg: string, count = "") => keeper(`const { keep, ReuseUnsettled } = await import(OPT + "/pcjobs/main.ts"); const { mkdirSync, writeFileSync } = await import("node:fs"); mkdirSync(dir + "/q");
    if (${JSON.stringify(count)}) writeFileSync(dir + "/a-job.failing", ${JSON.stringify(count)});
    Bun.spawnSync(["git", "init", "-q", "--bare", dir + "/r.git"]);
    const cfg = { remote: dir + "/r.git", dir: dir + "/copy", queue: dir + "/q", outcomes: dir + "/o", used: dir + "/used", branch: "main", ...${cfg} };
    setTimeout(() => process.exit(0), 4_000); setInterval(() => { t += 60_000; }, 20); void keep(cfg, 20, 0);`);
  const away = go('{ remote: dir + "/none" }');
  expect([away.ran, away.failing, away.cain]).toEqual([true, "0 0", []]);   // kept as not working, counted as nothing to tell
  const back = go("{}", "0 0");
  expect([back.ran, back.failing, back.cain]).toEqual([true, "", []]);
  const bad = go('{ now: () => { throw new Error("ENOSPC: no space left"); } }');
  expect([bad.ran, parseInt(bad.failing) > 0]).toEqual([true, true]);
  // One he hears of from its own notice is neither a failure to tell nor a round that worked: the count stands.
  const own = go('{ now: () => { throw new ReuseUnsettled("a made-up reason"); } }', "77 0");
  expect([own.ran, own.failing, own.cain]).toEqual([true, "77 0", []]);
});

test("an error's kind is named, never its words", () => {
  const of = (w: string) => kindOf(w);
  expect(["git fetch: remote: Repository not found.", "git fetch: fatal: unable to access 'https://x/': The requested URL returned error: 403", "fatal: could not read Username"].map(of)).toEqual(Array(3).fill("GitHub refuses its key"));
  expect(["fatal: unable to access 'https://x/': Could not resolve host: x", "The requested URL returned error: 503", "fatal: the remote end hung up"].map(of)).toEqual(Array(3).fill("GitHub doesn't answer"));
  expect([of("ENOSPC: no space left on device"), of("EACCES: permission denied, open"), of("")]).toEqual(["the disk is full", ...Array(2).fill("an error only the App's log names")]);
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
  for (const f of programs) expect([f, /\b(ran|round|told)\(/.test(code(readFileSync(join(OPT, f), "utf8")))]).toEqual([f, true]);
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

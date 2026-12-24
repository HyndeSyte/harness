// Late cloud jobs (probe/late.ts): real files in a folder of the test's own, a clock moved by hand, and what was
// said to Cain and to the owner. What was told is kept only on disk, so every pass here is also a fresh start.
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localTime } from "../rootfs/opt/cain/probe/core";
import { lateJobs } from "../rootfs/opt/cain/probe/late";
import { checkLate, eachCheck, paths } from "../rootfs/opt/cain/probe/main";

const TZ = "America/New_York", MIN = 60_000, H = 60 * MIN;
const at = (d: number, h: number, m = 0) => localTime(2026, 12, d, h, m, TZ) * 1000;
const T = at(1, 9, 5);
setDefaultTimeout(30_000);   // hundreds of passes over real files, on a busy machine
function rig() {
  const root = mkdtempSync(join(tmpdir(), "late-")), dir = join(root, "jobs"), kept = join(root, "late.json");
  mkdirSync(dir);
  const cain: string[] = [], owner: string[] = [], how: { rc?: number; relay?: boolean; keep?: boolean; stopped?: boolean; away?: boolean; vanish?: string } = {};
  let mended: { at?: number } = {};
  const stamp = (name: string, t: number) => utimesSync(join(dir, name), t / 1000, t / 1000);
  return { dir, kept, cain, owner, how, stamp, restart: () => { mended = {}; },
    job: (name: string, t: number, line = "build | a title") => { writeFileSync(join(dir, name), line); stamp(name, t); },
    end: (name: string) => rmSync(join(dir, name)),
    // Passes every 5 minutes from one moment to another, both included; how many lines each heard in them.
    run: (from: number, to = from) => {
      const was = [cain.length, owner.length];
      for (let now = from; now <= to; now += 5 * MIN) lateJobs({ now, tz: TZ, dir, log: () => {}, stopped: !!how.stopped, away: !!how.away,
        get file() { if (how.vanish) rmSync(join(dir, how.vanish), { force: true }); return kept; }, mended,
        write: (f, j) => { if (how.keep === false) throw new Error("full"); writeFileSync(f, j); },
        relay: (t) => { cain.push(t); if (how.relay === false) throw new Error("full"); },
        say: (l) => { owner.push(l); return how.rc ?? 0; } });
      return [cain.length - was[0], owner.length - was[1]];
    } };
}

test("a build is late at 4 hours and an install at 90 minutes: each said to Cain once, a finished one never", () => {
  const r = rig();
  r.job("cse_b", T); r.job("cse_done", T); r.job("cse_i", T, "ship | a title");
  expect(r.run(T, T + 85 * MIN)).toEqual([0, 0]);
  expect(r.run(T + 90 * MIN)).toEqual([1, 0]);
  expect(r.run(T + 95 * MIN, T + 3 * H)).toEqual([0, 0]);
  expect(r.cain[0]).toContain("cse_i (install, started at 9:05 AM). Not a message from Dane.");
  r.end("cse_i");
  expect(r.run(T + 3 * H, T + 235 * MIN)).toEqual([0, 0]);
  r.end("cse_done");
  expect(r.run(T + 4 * H, T + 355 * MIN)).toEqual([1, 0]);
  expect(r.cain[1]).toContain("cse_b (build, started at 9:05 AM)");
  expect(r.cain[1]).not.toContain("cse_done");
  expect(r.cain[1].length).toBeLessThan(370);   // typed as it is, with the App's words before it (typing.sh)
});

test("the owner hears 2 hours after Cain, once, in words with no title or id; a job that ends in between never", () => {
  const r = rig();
  r.job("cse_b", T, "build | door code 4829"); r.job("cse_gone", T);
  expect(r.run(T + 4 * H, T + 355 * MIN)).toEqual([1, 0]);
  r.end("cse_gone");
  expect(r.run(T + 6 * H, T + 12 * H)).toEqual([1, 1]);   // Cain hears that he was told, so an OK makes sense
  expect(r.owner).toEqual(["A build that started at 9:05 AM hasn't been closed out, and Cain hasn't sorted it out. Reply OK to have him try again."]);
  // His OK is never his go to install: a build is retried on a new branch, an install only gets a new Ship card.
  expect(r.cain.at(-1)).toStartWith("Dane was just told this hasn't been closed out: ");
  expect(r.cain.at(-1)).toEndWith(". This is not a message from him. If he answers OK, retry as Past its time says: a build on a new branch; an install only a new Ship card.");
});

test("each job has its own time, and several owed at once are one line", () => {
  const r = rig();
  r.job("cse_a", T); r.job("cse_b", T + 10 * MIN);
  expect(r.run(T + 4 * H)).toEqual([1, 0]);
  r.end("cse_a");
  expect(r.run(T + 245 * MIN)).toEqual([0, 0]);
  expect(r.run(T + 250 * MIN)).toEqual([1, 0]);
  r.job("cse_c", T, "ship | x"); r.job("cse_d", T + 5 * MIN, "ship | y");
  r.run(T + 250 * MIN);
  expect(r.run(T + 370 * MIN, T + 10 * H)).toEqual([1, 1]);
  expect(r.owner[0]).toBe("1 build and 2 installs haven't been closed out, the oldest started at 9:05 AM, and Cain hasn't sorted them out. Reply OK to have him try again.");
});

test("jobs are named oldest first, then by name, whatever order the folder lists them in", () => {
  const r = rig();
  for (const [n, t] of [["cse_c", 5], ["cse_a", 5], ["cse_z", 0], ["cse_b", 5]] as const) r.job(n, T + t * MIN);
  expect(r.run(T + 5 * H)).toEqual([1, 0]);
  expect(r.cain[0].match(/cse_\w*/g)).toEqual(["cse_z", "cse_a", "cse_b", "cse_c"]);
});

test("nothing to the owner from 10 PM to 7 AM, then once in the morning if it is still there", () => {
  const r = rig();
  r.job("cse_b", at(1, 16, 5)); r.job("cse_gone", at(1, 16, 5));
  expect(r.run(at(1, 20, 5))).toEqual([1, 0]);
  expect(r.run(at(1, 22, 0), at(2, 6, 55))).toEqual([0, 0]);
  r.end("cse_gone");
  expect(r.run(at(2, 7, 0))).toEqual([1, 1]);
  expect(r.run(at(2, 7, 5), at(2, 21, 0))).toEqual([0, 0]);
  expect(r.owner[0]).toStartWith("A build that started Dec 1 at 4:05 PM hasn't been closed out");
  r.job("cse_c", at(2, 15, 55));
  expect(r.run(at(2, 19, 55), at(2, 21, 55))).toEqual([2, 1]);   // 9:55 PM is still day
});

test("writing the file again, in place or by a new one moved over it, doesn't make the job young", () => {
  const r = rig();
  r.job("cse_b", T); r.run(T + 5 * MIN);
  r.job("cse_b", T + 2 * H); r.run(T + 2 * H);
  writeFileSync(join(r.dir, "tmp"), "build | again"); r.stamp("tmp", T + 3 * H);
  renameSync(join(r.dir, "tmp"), join(r.dir, "cse_b"));
  expect(r.run(T + 3 * H, T + 5 * H)).toEqual([1, 0]);
});

test("nothing goes out while what was told can't be kept, and a line to Cain that fails isn't said again", () => {
  const r = rig();
  r.job("cse_b", T);
  r.how.keep = false;
  expect(() => r.run(T + 4 * H)).toThrow();
  expect(r.cain).toEqual([]);
  r.how.keep = true; r.how.relay = false;
  expect(r.run(T + 4 * H, T + 7 * H)).toEqual([2, 1]);
});

test("a line that didn't reach the owner is tried until it does; one that may have goes once more at most", () => {
  const r = rig();
  r.job("cse_b", T); r.run(T + 4 * H);
  let t = T + 6 * H;
  for (r.how.rc of [1, 126, 127]) { expect(r.run(t, t + 5 * MIN)).toEqual([0, 2]); t += 10 * MIN; }   // not run at all: it didn't go
  r.how.rc = 28;
  expect(r.run(T + 7 * H, T + 9 * H)).toEqual([2, 2]);
  expect(r.cain.at(-1)).toStartWith("Dane may just have been told (the send ran out of time) this hasn't been closed out: ");
  expect(r.cain.at(-1)).toEndWith("If he answers OK, retry as Past its time says: a build on a new branch; an install only a new Ship card.");
});

test("the owner gets one line an hour at most: what is owed meanwhile joins the next", () => {
  const r = rig();
  r.job("cse_a", T); r.job("cse_b", T + 10 * MIN); r.job("cse_c", T + 20 * MIN);
  r.run(T + 20 * MIN, T + 355 * MIN);
  expect(r.run(T + 6 * H)).toEqual([1, 1]);
  expect(r.run(T + 365 * MIN, T + 415 * MIN)).toEqual([0, 0]);
  expect(r.run(T + 7 * H, T + 12 * H)).toEqual([1, 1]);
  expect(r.owner[1]).toStartWith("2 builds haven't been closed out");
});

test("while the App has Cain stopped, the owner's line says that and asks nothing", () => {
  const r = rig();
  r.job("cse_b", T); r.run(T + 4 * H);
  r.how.stopped = true; r.run(T + 6 * H);
  expect(r.owner).toEqual(["A build that started at 9:05 AM hasn't been closed out, and Cain is stopped right now. He gets to it once he is back."]);
});

test("a pass with the clock behind, or with no jobs folder, forgets nothing and tells nobody", () => {
  const r = rig();
  r.job("cse_b", T); r.run(T, T + 4 * H);
  const kept = readFileSync(r.kept, "utf8");
  expect(r.run(T - 700 * H)).toEqual([0, 0]);
  renameSync(r.dir, `${r.dir}2`);
  expect(r.run(T + 5 * H)).toEqual([0, 0]);
  renameSync(`${r.dir}2`, r.dir);
  expect(readFileSync(r.kept, "utf8")).toBe(kept);
  expect(r.run(T + 5 * H, T + 355 * MIN)).toEqual([0, 0]);
  writeFileSync(r.kept, kept.replace(/}$/, `,"said":${T + 900 * H}}`));   // kept while the clock was ahead
  expect(r.run(T + 6 * H)).toEqual([1, 1]);
});

test("a job first seen while the clock was behind takes its file's own time once the clock is right", () => {
  const r = rig();
  r.job("cse_b", T); r.run(T - 700 * H);
  expect(r.run(T + 15 * MIN, T + 235 * MIN)).toEqual([0, 0]);
  r.job("cse_b", T + 235 * MIN);   // from here on it is kept, whatever is written
  expect(r.run(T + 4 * H)).toEqual([1, 0]);
  expect(r.cain[0]).toContain("cse_b (build, started at 9:05 AM)");
});

const SET_ASIDE = "The App couldn't read its note", STUCK = "The App can't read or replace its note";
const job = (j: string) => `{"jobs":{"cse_b":${j}}}`;
for (const junk of [null, "", "{", "null", "[]", '{"cse_b":{"start":5}}', '{"jobs":[]}', '{"jobs":{},"said":"x"}', job("null"), job('{"start":"x"}'), job('{"start":5,"cain":true}'), job('{"start":5,"owner":7}')]) {
  test(`what was kept is ${junk === null ? "a folder" : JSON.stringify(junk)}: set aside and started anew, Cain told in one line, the owner one line 2 hours on`, () => {
    const r = rig();
    r.job("cse_b", T); r.job("cse_c", T); r.job("cse_new", T + 8 * H);
    if (junk === null) mkdirSync(r.kept); else writeFileSync(r.kept, junk);
    expect(r.run(T + 9 * H, T + 655 * MIN)).toEqual([1, 0]);
    expect(r.cain[0]).toStartWith(SET_ASIDE);
    expect(r.cain[0].match(/cse_\w*/g)).toEqual(["cse_b", "cse_c"]);
    if (junk !== null) expect(readFileSync(`${r.kept}.bad`, "utf8")).toBe(junk);
    r.restart();
    expect(r.run(T + 11 * H, T + 715 * MIN)).toEqual([1, 1]);
    expect(r.owner[0]).toStartWith("2 builds haven't been closed out");
  });
}

test("with no job late, Cain still hears that what was kept was set aside", () => {
  const r = rig();
  writeFileSync(r.kept, "{");
  expect(r.run(T, T + H)).toEqual([1, 0]);
  expect(r.cain[0]).toStartWith(SET_ASIDE);
});

test("a second bad file within a day is left as it is and nobody is told; after a day it is set aside and told again", () => {
  const r = rig();
  r.job("cse_b", T); writeFileSync(r.kept, "{");
  expect(r.run(T)).toEqual([1, 0]);
  writeFileSync(r.kept, "[");
  for (let i = 0; i < 3; i++) expect(() => r.run(T + 9 * H)).toThrow();
  expect([r.cain.length, r.owner.length, readFileSync(r.kept, "utf8"), readFileSync(`${r.kept}.bad`, "utf8")]).toEqual([1, 0, "[", "{"]);
  expect(() => r.run(T + 24 * H - 1)).toThrow();
  expect(r.run(T + 24 * H, T + 25 * H)).toEqual([1, 0]);
  expect(r.cain[1]).toStartWith(SET_ASIDE);
  expect(r.cain[1]).toContain("cse_b");
  expect(readFileSync(`${r.kept}.bad`, "utf8")).toBe("[");
  expect(r.run(T + 26 * H, T + 30 * H)).toEqual([1, 1]);   // Cain's second is that the owner was told
  writeFileSync(r.kept, "{");
  expect(() => r.run(T + 47 * H)).toThrow();   // a day from the last one, not the first
});

test("a clock set far back after a bad file was set aside doesn't leave the next one lying", () => {
  const r = rig();
  writeFileSync(r.kept, "{");
  expect(r.run(T + 700 * H)).toEqual([1, 0]);
  writeFileSync(r.kept, "[");
  expect(r.run(T)).toEqual([1, 0]);
});

test("when it can't be set aside, or a new one can't be written, Cain hears that once", () => {
  for (const rename of [true, false]) {
    const r = rig();
    r.job("cse_b", T); writeFileSync(r.kept, "{");
    if (rename) mkdirSync(join(`${r.kept}.bad`, "x"), { recursive: true }); else r.how.keep = false;
    for (let i = 0; i < 3; i++) expect(() => r.run(T + 9 * H)).toThrow();
    expect([r.cain.length, r.owner.length]).toEqual([1, 0]);
    expect(r.cain[0]).toStartWith(STUCK);
    if (rename) continue;
    r.how.keep = true;   // the file is away already: the next pass that can write goes on by itself
    expect(r.run(T + 9 * H)).toEqual([1, 0]);
  }
});

test("odd files neither throw nor hide the others, and one that goes as it is looked at is over", () => {
  const r = rig();
  mkdirSync(join(r.dir, "cse_folder")); r.stamp("cse_folder", T);
  for (const n of ["connector-P1", "cse_a b", "cse_", "x"]) r.job(n, T);
  r.job("cse_bad", T); chmodSync(join(r.dir, "cse_bad"), 0);   // can't be read, on Linux: a build
  r.job("cse_empty", T, ""); r.job("cse_ok", T); r.job("cse_future", T + 900 * H);
  expect(r.run(T + 5 * MIN, T + 4 * H)).toEqual([1, 0]);
  expect(r.cain[0].match(/cse_\w*/g)).toEqual(["cse_bad", "cse_empty", "cse_ok"]);
  r.job("cse_late", T + 10 * MIN);
  expect(r.run(T + 245 * MIN)).toEqual([1, 0]);   // counted from when it was first seen
  expect(r.cain[1]).toContain("cse_future");
  r.how.vanish = "cse_late";
  expect(r.run(T + 250 * MIN)).toEqual([0, 0]);
});

test("a check that throws is logged once until it works again, and the next one still runs", () => {
  let ran = 0, bad = true;
  const said: string[] = [];
  const round = () => eachCheck(() => 0, [["one", () => { if (bad) throw new Error("x"); }], ["two", () => { ran++; }]], (m) => said.push(m));
  round(); round(); bad = false; round(); round();
  expect(ran).toBe(4);
  expect(said).toEqual(["one failed: Error: x", "one works again"]);
});

test("the loop runs both checks after each pass, in one round", () => {
  const src = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/probe/main.ts"), "utf8"), loop = src.slice(src.indexOf("for (;;) {", src.indexOf('cmd === "loop"')));
  const at = ["await look(false);", "eachCheck(noticeCall(p), [", '["the start count", ', '["the late jobs check", () => checkLate(p, Date.now(), tz, mode(), noticeCall(p))]', "await restOf(p, "].map((x) => loop.indexOf(x));
  expect(at.every((x, i) => x > (at[i - 1] ?? 0))).toBe(true);
});

test("while he is at a limit, frozen or signed out nothing is said to either; once back Cain hears first, and has his 2 hours", () => {
  const r = rig();
  r.job("cse_a", T); r.how.away = true;
  expect(r.run(T, T + 9 * H)).toEqual([0, 0]);
  r.how.away = false;
  expect(r.run(T + 9 * H + 5 * MIN, T + 11 * H)).toEqual([1, 0]);
  // Told, and then away: his 2 hours start when he is back.
  r.how.away = true;
  expect(r.run(T + 11 * H + 5 * MIN, T + 23 * H)).toEqual([0, 0]);
  r.how.away = false;
  expect(r.run(T + 23 * H + 5 * MIN, T + 24 * H + 55 * MIN)).toEqual([0, 0]);
  expect(r.run(T + 25 * H)[1]).toBe(1);
});

test.skipIf(process.platform === "win32")("a limit, a freeze and a sign-out, as the probe keeps each, hold both lines back", () => {
  const root = mkdtempSync(join(tmpdir(), "late-away-")), p = paths({ PROBE_DIR: join(root, "probe"), PROBE_RUN: join(root, "run"), JOBS_DIR: join(root, "jobs"), RELAY_QUEUE: join(root, "queue") });
  mkdirSync(p.jobs); mkdirSync(p.dir, { mode: 0o700 }); mkdirSync(p.run, { mode: 0o700 }); writeFileSync(join(p.jobs, "cse_x"), "build | x");
  for (const [file, text] of [[p.stuck, '{"raised":"usage-limit","at":5,"told":true}'], [p.stuck, '{"raised":"frozen","at":5}'], [p.signinTold, `${(T + 5 * H) / 1000}\n`]]) {
    const said: string[] = [], look = () => { writeFileSync(p.late, JSON.stringify({ jobs: { cse_x: { start: T, cain: T } } })); checkLate(p, T + 6 * H, TZ, "own", (...a) => { said.push(a.join(" ")); return 0; }); };
    writeFileSync(file, text); look();
    expect([said.length, existsSync(p.relay)]).toEqual([0, false]);
    rmSync(file); look();
    expect(said.length).toBe(1);
    rmSync(p.relay, { force: true });
    if (file !== p.signinTold) continue;
    writeFileSync(file, `${(T - 19 * H) / 1000}\n`); look();   // told over a day ago and never taken back: it hides nothing more
    expect(said.length).toBe(2);
  }
});

test.skipIf(process.platform === "win32")("the probe's own check: when Cain counts as stopped, and one bad file set aside a day", () => {
  const root = mkdtempSync(join(tmpdir(), "late-held-")), p = paths({ PROBE_DIR: join(root, "probe"), PROBE_RUN: join(root, "run"), JOBS_DIR: join(root, "jobs"), RELAY_QUEUE: join(root, "queue") });
  mkdirSync(p.jobs); mkdirSync(p.dir, { mode: 0o700 }); writeFileSync(join(p.jobs, "cse_x"), "build | x");
  const line = (mode: string, hourly: object) => {
    const said: string[] = [];
    writeFileSync(p.hourly, JSON.stringify(hourly)); writeFileSync(p.late, JSON.stringify({ jobs: { cse_x: { start: T, cain: T } } }));
    checkLate(p, T + 6 * H, TZ, mode, (...a) => { said.push(a.join(" ")); return 0; });
    return [said.length, said[0].includes("Cain is stopped right now")];
  };
  expect([line("own", {}), line("own", { heldAt: 5 }), line("none", {})]).toEqual([[1, false], [1, true], [1, true]]);
  const bad = () => { writeFileSync(p.late, "{"); checkLate(p, T, TZ, "own", () => 0); };
  bad();   // set aside
  expect(bad).toThrow();   // the same day again
});

// The probe itself, as the run script starts it, twice over the same folders (Windows has no Linux folder modes).
test.skipIf(process.platform === "win32")("the probe's loop tells Cain once, its other checks run, and a new start repeats nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "late-loop-")), jobs = join(root, "jobs"), queue = join(root, "queue"), passes = join(root, "probe", "passes.jsonl");
  mkdirSync(jobs); writeFileSync(join(jobs, "cse_x"), "build | x"); utimesSync(join(jobs, "cse_x"), 1e9, 1e9);
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").length : 0);
  const loop = async (done: () => boolean) => {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "../rootfs/opt/cain/probe/main.ts"), "loop"], { stdout: "ignore", stderr: "ignore",
      env: { ...process.env, PROBE_DIR: join(root, "probe"), PROBE_RUN: join(root, "run"), PROBE_NOTICE: "/bin/true", PROBE_FIRST_S: "0", JOBS_DIR: jobs, RELAY_QUEUE: queue, CHECKIN_TZ: TZ } });
    for (let i = 0; i < 150 && !done(); i++) await Bun.sleep(100);
    await Bun.sleep(500); p.kill(); await p.exited;
  };
  await loop(() => existsSync(queue));
  expect([lines(queue), lines(passes)]).toEqual([1, 1]);
  await loop(() => lines(passes) > 1);
  expect([lines(queue), lines(passes)]).toEqual([1, 2]);
  writeFileSync(join(root, "probe", "late.json"), "{");   // set aside, and Cain told; the pass is kept as ever
  await loop(() => lines(queue) > 1);
  expect([lines(queue), lines(passes), readFileSync(join(root, "probe", "late.json.bad"), "utf8")]).toEqual([2, 3, "{"]);
}, 60_000);

test("both copies of Cain's rules retry a stuck build on a new branch, and his OK never installs", () => {
  const flat = (p: string) => readFileSync(join(import.meta.dir, "../rootfs/opt/cain", p), "utf8").replace(/\s+/g, " ");
  for (const rules of [flat("CLAUDE.md"), flat("legacy/CLAUDE.md")]) {
    const part = rules.slice(rules.indexOf("- Past its time"), rules.indexOf("Then delete its /data/jobs file"));
    expect(part).toContain("a build restarts on a new branch, claude/<slug>-retry-<stuck run id's last 6> (his OK's retry too); keep its file as stuck-<cse_X> till it ends or the retry lands.");
    expect(part).toContain("Ends after all: no Ship card but the retry's; delete stuck-<cse_X>; its branch and pull request stay as a record.");
    expect(part).toContain("his OK retries a build; an install only gets a new Ship card, for his Ship tap.");
    expect(part).not.toContain("claude/<slug>-retry;");
    expect(part).not.toContain("try once more");
  }
});

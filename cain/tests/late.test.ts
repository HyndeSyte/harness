// Late cloud jobs (probe/late.ts): real files in a folder of the test's own, a clock moved by hand, and what was
// said to Cain and to the owner. What was told is kept only on disk, so every pass here is also a fresh start.
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localTime } from "../rootfs/opt/cain/probe/core";
import { lateJobs } from "../rootfs/opt/cain/probe/late";
import { eachCheck } from "../rootfs/opt/cain/probe/main";

const TZ = "America/New_York", MIN = 60_000, H = 60 * MIN;
const at = (d: number, h: number, m = 0) => localTime(2026, 12, d, h, m, TZ) * 1000;
const T = at(1, 9, 5);
function rig() {
  const root = mkdtempSync(join(tmpdir(), "late-")), dir = join(root, "jobs"), kept = join(root, "late.json");
  mkdirSync(dir);
  const cain: string[] = [], owner: string[] = [], how: { rc?: number; relay?: boolean; keep?: boolean } = {};
  const stamp = (name: string, t: number) => utimesSync(join(dir, name), t / 1000, t / 1000);
  return { dir, kept, cain, owner, how, stamp,
    job: (name: string, t: number, line = "build | a title") => { writeFileSync(join(dir, name), line); stamp(name, t); },
    end: (name: string) => rmSync(join(dir, name)),
    // Passes every 5 minutes from one moment to another, both included; how many lines each heard in them.
    run: (from: number, to = from) => {
      const was = [cain.length, owner.length];
      for (let now = from; now <= to; now += 5 * MIN) lateJobs({ now, tz: TZ, dir, log: () => {},
        kept: existsSync(kept) ? JSON.parse(readFileSync(kept, "utf8")) : null,
        keep: (j) => { if (how.keep === false) throw new Error("full"); writeFileSync(kept, JSON.stringify(j)); },
        relay: (t) => { cain.push(t); if (how.relay === false) throw new Error("full"); },
        say: (l) => { owner.push(l); return how.rc ?? 0; } });
      return [cain.length - was[0], owner.length - was[1]];
    } };
}

test("a build is late at 4 hours and an install at 90 minutes: each said to Cain once, a finished one never", () => {
  const r = rig();
  r.job("cse_b", T); r.job("cse_done", T); r.job("cse_i", T, "ship | a title");
  expect(r.run(T, T + 85 * MIN)).toEqual([0, 0]);
  expect(r.run(T + 90 * MIN, T + 3 * H)).toEqual([1, 0]);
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
  expect(r.run(T + 6 * H, T + 12 * H)).toEqual([0, 1]);
  expect(r.owner).toEqual(["A build that started at 9:05 AM still isn't done, and Cain hasn't sorted it out. Reply OK to have him try again."]);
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
  expect(r.run(T + 370 * MIN, T + 10 * H)).toEqual([0, 1]);
  expect(r.owner[0]).toBe("1 build and 2 installs still aren't done, the oldest started at 9:05 AM, and Cain hasn't sorted them out. Reply OK to have him try again.");
});

test("nothing to the owner from 10 PM to 7 AM, then once in the morning if it is still there", () => {
  const r = rig();
  r.job("cse_b", at(1, 16, 5)); r.job("cse_gone", at(1, 16, 5));
  expect(r.run(at(1, 20, 5))).toEqual([1, 0]);
  expect(r.run(at(1, 22, 0), at(2, 6, 55))).toEqual([0, 0]);
  r.end("cse_gone");
  expect(r.run(at(2, 7, 0))).toEqual([0, 1]);
  expect(r.run(at(2, 7, 5), at(2, 21, 0))).toEqual([0, 0]);
  expect(r.owner[0]).toStartWith("A build that started Dec 1 at 4:05 PM still");
  r.job("cse_c", at(2, 15, 55));
  expect(r.run(at(2, 19, 55), at(2, 21, 55))).toEqual([1, 1]);   // 9:55 PM is still day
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
  expect(r.run(T + 4 * H, T + 7 * H)).toEqual([1, 1]);
});

test("a line that didn't reach the owner is tried until it does; one that may have goes once more at most", () => {
  const r = rig();
  r.job("cse_b", T); r.run(T + 4 * H);
  r.how.rc = 1;
  expect(r.run(T + 6 * H, T + 6 * H + 20 * MIN)).toEqual([0, 5]);
  r.how.rc = 28;
  expect(r.run(T + 7 * H, T + 9 * H)).toEqual([0, 2]);
});

test("odd files and junk in what was kept neither throw nor hide the others", () => {
  const r = rig();
  mkdirSync(join(r.dir, "cse_folder")); r.stamp("cse_folder", T);
  for (const n of ["connector-P1", "cse_a b", "cse_", "x"]) r.job(n, T);
  r.job("cse_bad", T); chmodSync(join(r.dir, "cse_bad"), 0);   // can't be read, on Linux: a build
  r.job("cse_empty", T, ""); r.job("cse_ok", T); r.job("cse_future", T + 900 * H);
  writeFileSync(r.kept, JSON.stringify({ cse_ok: { start: "x", cain: true, owner: {} }, cse_empty: null, cse_future: { start: T + 900 * H } }));
  expect(r.run(T + 5 * MIN, T + 4 * H)).toEqual([1, 0]);
  expect(r.cain[0].match(/cse_\w*/g)!.sort()).toEqual(["cse_bad", "cse_empty", "cse_ok"]);
  expect(r.run(T + 245 * MIN)).toEqual([1, 0]);   // counted from when it was first seen
  expect(r.cain[1]).toContain("cse_future");
  rmSync(r.dir, { recursive: true });
  expect(r.run(T + 7 * H)).toEqual([0, 0]);       // no folder: no jobs
});

test("a check that throws is logged, and the next one still runs", async () => {
  let ran = 0;
  await eachCheck(() => 0, [["one", () => { throw new Error("x"); }], ["two", async () => { throw new Error("y"); }], ["three", () => { ran++; }]]);
  expect(ran).toBe(1);
});

// The probe itself, as the run script starts it, twice over the same folders (Windows has no Linux folder modes).
test.skipIf(process.platform === "win32")("the probe's loop tells Cain once, its other checks run, and a new start repeats nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "late-loop-")), jobs = join(root, "jobs"), queue = join(root, "queue"), passes = join(root, "probe", "passes.jsonl");
  mkdirSync(jobs); writeFileSync(join(jobs, "cse_x"), "build | x"); utimesSync(join(jobs, "cse_x"), 1e9, 1e9);
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").length : 0);
  const loop = async (dir: string, done: () => boolean) => {
    const p = Bun.spawn([process.execPath, join(import.meta.dir, "../rootfs/opt/cain/probe/main.ts"), "loop"], { stdout: "ignore", stderr: "ignore",
      env: { ...process.env, PROBE_DIR: join(root, "probe"), PROBE_RUN: join(root, "run"), PROBE_NOTICE: "/bin/true", PROBE_FIRST_S: "0", JOBS_DIR: dir, RELAY_QUEUE: queue, CHECKIN_TZ: TZ } });
    for (let i = 0; i < 150 && !done(); i++) await Bun.sleep(100);
    await Bun.sleep(500); p.kill(); await p.exited;
  };
  await loop(jobs, () => existsSync(queue));
  expect([lines(queue), lines(passes)]).toEqual([1, 1]);
  await loop(jobs, () => lines(passes) > 1);
  expect([lines(queue), lines(passes)]).toEqual([1, 2]);
  await loop(queue, () => lines(passes) > 2);   // not a folder: that check fails, the pass is still kept
  expect(lines(passes)).toBe(3);
}, 60_000);

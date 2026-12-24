// Late jobs of the App itself (Cain 0.35.14, probe/due.ts): real mark files, a clock moved by hand.
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markOf } from "../rootfs/opt/cain/due";
import { dueJobs } from "../rootfs/opt/cain/probe/due";
import { cainOut, checkDue, paths, restartJob } from "../rootfs/opt/cain/probe/main";

setDefaultTimeout(30_000);
const TZ = "America/New_York", MIN = 60_000, H = 60 * MIN;
const T = Date.UTC(2025, 2, 4, 14, 0);   // 9 AM, a made-up day
const OPT = join(import.meta.dir, "../rootfs/opt/cain");

function rig() {
  const dir = mkdtempSync(join(tmpdir(), "due-")), marks = join(dir, "marks"), kept = join(dir, "kept"), file = join(dir, "due.json");
  mkdirSync(marks); mkdirSync(kept);
  const cain: string[] = [], owner: string[] = [], started: string[] = [];
  const how = { rc: 0, there: true, full: false, out: false, skew: 0, self: "" };
  let clock = {};
  const touch = (n: string, t: number) => { const f = join(kept, `${n}.ran`); writeFileSync(f, ""); utimesSync(f, t / 1000, t / 1000); };
  const r = {
    dir, marks, kept, file, cain, owner, started, how, touch,
    // As the run script writes one at `t`: an hour allowed, unless said.
    mark: (n: string, t: number, o: { allow?: number; pid?: number; words?: string } = {}) =>
      writeFileSync(join(marks, n), `${(o.allow ?? H) / 1000} ${(t + (o.allow ?? H)) / 1000} ${o.pid ?? 50} 7 ${o.words ?? ""}\n`),
    restart: () => { clock = {}; },
    look: (now: number) => dueJobs({ now, upMs: now - T + H - how.skew, tz: TZ, marks, kept, file, clock, out: how.out, self: how.self,
      write: (p, t) => { if (how.full) throw new Error("full"); writeFileSync(p, t); },
      restart: (m, left) => { started.push(`${m.pid}${left ? ` left of ${left}` : ""}`); return how.there ? ["51:900"] : []; },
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
  expect(r.started).toEqual(["50", "50 left of 51:900"]);
  expect(r.run(T + 75 * MIN)).toEqual([1, 0]);
  expect(r.cain[0]).toStartWith("Late in your App: a-job (last finished Mar 4 at 9:05 AM; the App started it again, and it hasn't finished since). Log it as a Build item");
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

test("a clock set between the marks and the first look, as after a power cut, makes nothing late; a probe started again knows it too", () => {
  for (const by of [5 * H, -5 * H]) {
    const r = rig(), up = Math.floor((T - H) / 1000);   // the machine started an hour before T, by the clock then
    writeFileSync(join(r.marks, ".clock"), `${up}\n`);
    r.mark("a-job", T, { words: WORDS }); r.mark("a-step", T, { pid: 0, allow: 4 * H });
    r.how.skew = by;
    expect(r.run(T + by + 3 * MIN, T + by + 20 * MIN)).toEqual([0, 0]);
    r.restart();
    expect(r.run(T + by + 25 * MIN, T + by + 60 * MIN)).toEqual([0, 0]);
    expect(r.started).toEqual([]);
    if (by < 0) continue;   // set back: late once the clock is past the mark's own time again
    // A probe started again and again hides no job that is late since.
    for (let t = T + by + 65 * MIN; t <= T + by + 2 * H; t += 5 * MIN) { r.restart(); r.look(t); }
    expect([r.started.length, r.cain.length]).toEqual([2, 1]);
  }
});

test("the probe never judges or stops itself", () => {
  const r = rig();
  r.mark("probe", T); r.how.self = "probe";
  expect([r.run(T, T + 9 * H), r.started]).toEqual([[0, 0], []]);
});

test("Dane hears that it works again only once a round has worked; Cain, that its rounds still fail", () => {
  const r = rig(), failing = join(r.kept, "a-job.failing");
  r.mark("a-job", T, { words: WORDS });
  expect(r.run(T, T + 4 * H)).toEqual([2, 1]);
  writeFileSync(failing, "1 0"); r.touch("a-job", T + 4 * H + MIN);
  expect(r.run(T + 4 * H + 5 * MIN, T + 4 * H + 55 * MIN)).toEqual([1, 0]);
  expect(r.cain[2]).toStartWith("a-job (its rounds still fail) in your App runs again.");
  rmSync(failing); r.touch("a-job", T + 4 * H + 58 * MIN);
  expect(r.run(T + 5 * H, T + 5 * H + 30 * MIN)).toEqual([0, 1]);
  expect(r.owner[1]).toBe("Cain's App is saving changes to your list again.");
});

test("a job that hangs again after each good round is started each time, and Cain hears of two a day", () => {
  const r = rig();
  r.mark("a-job", T);
  const day = (from: number) => { const n = [r.cain.length, r.started.length]; for (let t = from; t < from + 24 * H; t += 65 * MIN) { r.run(t, t + 60 * MIN); r.touch("a-job", t + 62 * MIN); } return [r.cain.length - n[0], r.started.length - n[1]]; };
  expect(day(T)).toEqual([2, 23]);
  expect(day(T + 23 * 65 * MIN)[0]).toBe(2);
  expect(r.owner).toEqual([]);
  // All well for a day: nothing is kept.
  for (let t = T + 51 * H; t < T + 76 * H; t += 30 * MIN) { r.touch("a-job", t); r.look(t); }
  expect(readFileSync(r.file, "utf8")).toBe("{}");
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

test("a line to him is for all that are late by then, and an hour lies between any two", () => {
  const r = rig();
  r.mark("a-job", T, { words: WORDS }); r.mark("b-job", T + MIN * 30, { words: "sending jobs to your PC" }); r.mark("c-job", T + 100 * MIN, { words: "a third thing" });
  expect(r.run(T, T + 3 * H + 15 * MIN)[1]).toBe(1);
  expect(r.owner[0]).toContain("saving changes to your list, and sending jobs to your PC, and a third thing");
  r.mark("d-job", T + 100 * MIN, { words: "a fourth thing", allow: 80 * MIN });   // late 5 minutes after that line
  r.mark("a-late", T - 40 * MIN, { words: "a fifth thing", allow: 4 * H });
  expect(r.run(T + 3 * H + 20 * MIN, T + 4 * H + 10 * MIN)[1]).toBe(0);
  expect(r.run(T + 4 * H + 15 * MIN, T + 5 * H + 10 * MIN)[1]).toBe(0);   // the first of these isn't 2 hours late yet
  expect(r.run(T + 5 * H + 15 * MIN, T + 9 * H)[1]).toBe(1);
  expect(r.owner[1]).toContain("a fifth thing, and a fourth thing");
});

test("while Cain can't answer his line waits and Dane's doesn't: once he is back he hears one line that says so", () => {
  const r = rig();
  r.mark("a-job", T, { words: WORDS }); r.how.out = true;
  expect(r.run(T, T + 9 * H)).toEqual([0, 1]);
  expect(r.started.length).toBe(2);
  expect(r.owner[0]).toContain("Cain can't work right now and gets to it once he is back.");
  r.how.out = false;
  expect(r.run(T + 9 * H + 5 * MIN, T + 12 * H)).toEqual([1, 0]);
  expect(r.cain[0]).toContain("Dane was told.");
  // Healed meanwhile: nothing left to say to him.
  const q = rig();
  q.mark("a-job", T); q.how.out = true; q.run(T, T + 2 * H); q.touch("a-job", T + 2 * H + MIN);
  expect(q.run(T + 2 * H + 5 * MIN, T + 150 * MIN)).toEqual([0, 0]);
  q.how.out = false; q.touch("a-job", T + 150 * MIN);
  expect(q.run(T + 155 * MIN, T + 3 * H)).toEqual([0, 0]);
});

test("nothing to stop: Cain is told so", () => {
  const r = rig();
  r.how.there = false; r.mark("a-job", T);
  r.mark("b-job", T, { words: WORDS });
  r.run(T, T + 4 * H);
  expect(r.cain[0]).toContain("the App couldn't start it again");
  expect(r.owner).toEqual(["Cain's App stopped saving changes to your list. Cain has it on his list to fix. Restarting the Cain App in Home Assistant (Settings > Apps > Cain) may bring it back sooner."]);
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
  writeFileSync(join(r.marks, "bad"), "x\n"); mkdirSync(join(r.marks, "dir")); r.mark("a-job", T); r.mark("a-job.tmp", T); r.mark("..x", T);   // written, not yet moved into place
  expect(r.run(T + H, T + 2 * H)).toEqual([1, 0]);
  expect(r.cain[0].match(/\(never finished yet/g)!.length).toBe(1);
  expect(markOf("bad", T, r.marks, r.kept)).toBe(null);
});

test("all that a loop of the run script's own runs is stopped, the deepest first; by force, only what is left of it", () => {
  const proc = mkdtempSync(join(tmpdir(), "proc-")), killed: string[] = [];
  const p = (pid: number, ppid: number, start = pid * 10, name = "bash") => { mkdirSync(join(proc, `${pid}`), { recursive: true }); writeFileSync(join(proc, `${pid}`, "stat"), `${pid} (${name}) S ${ppid} ${Array(17).fill(1).join(" ")} ${start} 1\n`); };
  p(7, 1); p(50, 7); p(51, 50, 510, "a ) S 9 b"); p(52, 51); p(53, 52); p(60, 1); p(61, 60); mkdirSync(join(proc, "99"));
  const go = (pid: number, left?: string[]) => { killed.length = 0; return [restartJob({ pid, parent: 7 }, left, proc, (k, s) => killed.push(`${k} ${s}`)), [...killed]]; };
  for (const pid of [60, 99, 0]) expect(go(pid)).toEqual([[], []]);
  const [first, sent] = go(50) as [string[], string[]];
  expect([first, sent]).toEqual([["53:530", "52:520", "51:510"], ["53 SIGTERM", "52 SIGTERM", "51 SIGTERM"]]);
  // 5 minutes on: 51 ended and 54 runs in its place, with a git of its own; 52 hangs on under process 1; another got 53's number.
  rmSync(join(proc, "51"), { recursive: true }); p(52, 1, 520); p(53, 54, 9_000); p(54, 50);
  expect(go(50, first)).toEqual([["52:520"], ["52 SIGKILL"]]);
  rmSync(join(proc, "52"), { recursive: true });
  expect(go(50, first)).toEqual([[], []]);
});

test.skipIf(process.platform === "win32")("a real loop: what its command started ends with it, and the loop runs on", async () => {
  const p = Bun.spawn(["bash", "-c", "( while true; do bash -c 'sleep 300 & wait; true'; sleep 0.1; done ) & echo $!; wait"], { stdout: "pipe" });
  const loop = Number(new TextDecoder().decode((await p.stdout.getReader().read()).value)), m = { pid: loop, parent: p.pid };
  await Bun.sleep(500);
  const first = restartJob(m), alive = (id: string) => { try { return readFileSync(`/proc/${id.split(":")[0]}/stat`, "utf8").split(") ")[1][0] !== "Z"; } catch { return false; } };
  await Bun.sleep(700);
  expect([first.length, first.some(alive), restartJob(m, first)]).toEqual([2, false, []]);
  process.kill(loop, "SIGSTOP");   // so nothing of this test is left running
  const next = restartJob(m);
  expect([next.length, next.some((id) => first.includes(id))]).toEqual([2, false]);
  process.kill(loop, "SIGKILL"); p.kill();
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

test.skipIf(process.platform === "win32")("a limit, a freeze and a sign-out, as the probe keeps each: Cain's line waits, and Dane's says he can't work now", () => {
  const root = mkdtempSync(join(tmpdir(), "due-out-")), marks = join(root, "marks"), p = paths({ PROBE_DIR: join(root, "probe"), PROBE_RUN: join(root, "run"), RELAY_QUEUE: join(root, "queue") });
  mkdirSync(marks); mkdirSync(p.dir, { mode: 0o700 }); mkdirSync(p.run, { mode: 0o700 });
  writeFileSync(join(marks, "a-job"), `60 1000 0 7 ${WORDS}\n`);
  // The real clock, which the check compares with the time since the start; in a zone where it is about noon.
  const now = Date.now(), east = 12 - new Date(now).getUTCHours(), noon = `Etc/GMT${east > 0 ? "-" : "+"}${Math.abs(east)}`, at = (h: number) => `${Math.floor(now / 1000 - h * 3600)}\n`;
  const states: [string, string, string][] = [["limit", p.stuck, '{"raised":"usage-limit","at":5,"told":true}'], ["freeze", p.stuck, '{"raised":"frozen","at":5}'], ["sign-out", p.signinTold, at(23)]];
  expect([cainOut(p, "own", now), cainOut(p, "none", now)]).toEqual(["", "stopped"]);
  // A sign-out counts for a day, so an alarm that was never taken back hides nothing for good.
  for (const old of [at(25), "x\n"]) { writeFileSync(p.signinTold, old); expect(cainOut(p, "own", now)).toBe(""); }
  rmSync(p.signinTold);
  for (const [, file, text] of states) {
    const said: string[] = [], look = () => checkDue(p, now, noon, "own", (...a) => { said.push(a.join(" ")); return 0; }, marks);
    rmSync(p.relay, { force: true }); writeFileSync(p.due, JSON.stringify({ "a-job": { at: now - 3 * H, tries: 0, cain: now - 3 * H } }));
    writeFileSync(file, text);
    expect(cainOut(p, "own", now)).toBe("away");
    look();
    expect([existsSync(p.relay), said.length, said[0].includes("Cain can't work right now")]).toEqual([false, 1, true]);
    rmSync(file); look();
    expect([readFileSync(p.relay, "utf8").trim().split("\n").length, said.length]).toEqual([1, 1]);
  }
});

// Cain 0.20.0, round 2 of its review.
//   1. The cap's lock is the kernel's (flock): a stalled live holder is never taken over, however old its
//      lock looks; a dead holder's lock is let go by the kernel; two takers at 3 starts give one success.
//   2. Core, commitment and necessary-fix starts are recorded beside the cap (never capped), and
//      review.sh guard's line shows the urgent count beside the ordinary one.
//   4. A plan file modified, or a record dated, more than 5 minutes ahead is unknown.
//   5. The defensive read judges the opened descriptor (fstat) and reads at most 4 KB and one byte.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OTHER_PER_DAY, URGENT_KEPT, capCounts, capUsed, recordUrgent, takeStart } from "../rootfs/opt/cain/other-cap.ts";
import { countsLine, fetchCounts, guardLines } from "../rootfs/opt/cain/guard.ts";
import { MAX_PLAN_BYTES, planFraction, readPlanFile } from "../rootfs/opt/cain/plan-usage.ts";
import { DEFAULTS, Runner, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { Brief } from "../rootfs/opt/cain/review/core.ts";
import { linkRoutes } from "../rootfs/opt/cain/link/http.ts";
import { keeperHolds, rig } from "./link-rig";

const CAP = join(import.meta.dir, "../rootfs/opt/cain/other-cap.ts");
const SRC = join(import.meta.dir, "../rootfs/opt/cain");
const ME = process.getuid!();

function capDir() {
  const dir = mkdtempSync(join(tmpdir(), "cap2-"));
  return { dir, file: join(dir, "other-starts.json") };
}
function seed(file: string, n: number, at = Date.now() - 60_000) {
  const starts = Array.from({ length: n }, (_, i) => ({ at: new Date(at - i * 1000).toISOString(), by: "build", what: `seed ${i}` }));
  writeFileSync(file, JSON.stringify({ format: 1, starts }) + "\n");
}
// A taker in its own process: takes one start, holding the lock `hold` ms after it read the file, and
// marks `mark` once it holds it.
function taker(dir: string, file: string, hold: number, mark: string) {
  const script = join(dir, "taker.ts");
  writeFileSync(script, `import { takeStart } from ${JSON.stringify(CAP)};
import { writeFileSync } from "node:fs";
const [file, hold, mark] = process.argv.slice(2);
const r = takeStart(file, "build", "taker " + process.pid, { inside: () => { writeFileSync(mark, "in"); Bun.sleepSync(Number(hold)); } });
process.stdout.write(JSON.stringify(r));
`);
  return Bun.spawn(["bun", script, file, String(hold), mark], { stdout: "pipe", stderr: "pipe" });
}
async function until(f: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!f()) { if (Date.now() > end) throw new Error("timed out"); await Bun.sleep(20); }
}

describe("the cap's lock never lets two writers in", () => {
  test("a stalled live holder, its lock made to look over 30 seconds old, is never taken over", async () => {
    const { dir, file } = capDir();
    seed(file, 1);
    const mark = join(dir, "in");
    const p = taker(dir, file, 8_000, mark);
    try {
      await until(() => existsSync(mark));
      const old = new Date(Date.now() - 120_000);
      utimesSync(`${file}.lock`, old, old);
      const t = Date.now();
      const r = takeStart(file, "review", "waiter", { now: () => Date.now() + 60_000 });
      expect(r).toMatchObject({ ok: false });
      expect((r as any).why).toContain("lock couldn't be taken");
      expect(Date.now() - t).toBeLessThan(3_000);
      expect(capUsed(file)).toBe(1);
      expect(recordUrgent(file, "review", "core", "waiter").ok).toBe(false);   // not recorded, never written past the holder
    } finally { p.kill(9); await p.exited; }
  }, 20_000);

  test("a dead holder's lock is let go: the next taker goes ahead, and the dead one's start was never written", async () => {
    const { dir, file } = capDir();
    seed(file, 1);
    const mark = join(dir, "in");
    const p = taker(dir, file, 60_000, mark);
    await until(() => existsSync(mark));
    p.kill(9);
    await p.exited;
    expect(takeStart(file, "review", "after")).toEqual({ ok: true, used: 2 });
    expect(JSON.parse(readFileSync(file, "utf8")).starts.map((s: any) => s.what)).toEqual(["seed 0", "after"]);
  }, 20_000);

  test("two takers at 3 starts: exactly one succeeds, and the file holds 4", async () => {
    const { dir, file } = capDir();
    seed(file, 3);
    const a = taker(dir, file, 300, join(dir, "a")), b = taker(dir, file, 300, join(dir, "b"));
    const out = await Promise.all([a, b].map(async (p) => { await p.exited; return JSON.parse(await new Response(p.stdout).text()); }));
    expect(out.filter((r) => r.ok).length).toBe(1);
    expect(out.find((r) => !r.ok).why).toMatch(/4 ordinary runs already started|lock couldn't be taken/);
    expect(capUsed(file)).toBe(OTHER_PER_DAY);
  }, 20_000);

  test("the lock is flock, never judged by age: no stale takeover is left in the code", () => {
    const src = readFileSync(join(SRC, "other-cap.ts"), "utf8");
    expect(src).toContain("LOCK_EX | LOCK_NB");
    expect(src).not.toContain("LOCK_STALE");
    expect(src).not.toMatch(/mtimeMs|rmdirSync/);
  });
});

describe("urgent starts are recorded beside the cap, counted apart, never capped", () => {
  test("recorded with a full cap, and the cap still refuses ordinary work", () => {
    const { file } = capDir();
    seed(file, 4);
    expect(recordUrgent(file, "build", "necessary-fix", "fix")).toEqual({ ok: true, urgent: 1 });
    expect(recordUrgent(file, "review", "core", "r")).toEqual({ ok: true, urgent: 2 });
    expect(recordUrgent(file, "build", "other", "x").ok).toBe(false);
    expect(capCounts(file)).toEqual({ other: 4, urgent: 2, urgentFull: false });
    expect(takeStart(file, "build", "fifth").ok).toBe(false);
    // An ordinary start keeps the urgent records, and an urgent one keeps the ordinary starts.
    const { file: f2 } = capDir();
    recordUrgent(f2, "build", "core", "c");
    expect(takeStart(f2, "build", "o").ok).toBe(true);
    recordUrgent(f2, "build", "commitment", "m");
    expect(capCounts(f2)).toEqual({ other: 1, urgent: 2, urgentFull: false });
  });
  test("they leave the count after a day, and the kept list is bounded", () => {
    const { file } = capDir();
    let t = Date.now();
    recordUrgent(file, "build", "core", "old", { now: () => t });
    t += 24 * 3_600_000 + 1000;
    expect(capCounts(file, t)).toMatchObject({ urgent: 0 });
    for (let i = 0; i < URGENT_KEPT + 3; i++) recordUrgent(file, "build", "core", `n${i}`, { now: () => t });
    expect(capCounts(file, t)).toEqual({ other: 0, urgent: URGENT_KEPT, urgentFull: true });
    expect(countsLine({ other: 0, urgent: URGENT_KEPT, urgentFull: true }, 4)).toContain(`${URGENT_KEPT} or more urgent`);
  });

  test("the review runner records every core, commitment and necessary-fix review, and counts other ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "run2-"));
    const capFile = join(dir, "other-starts.json"), settings = join(dir, "settings.json"), spend = join(dir, "spend.json");
    writeFileSync(settings, JSON.stringify({ format: 1, written_at: new Date().toISOString(), round_cap: 3, reserve_percent: 25,
      caps: { gemini: 10, perplexity: 4, claude: 30, openaiRuns: 200 }, review_limit: 1.5 }));
    writeFileSync(spend, "{}");
    const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: spend, healthFile: join(dir, "health.json"), termsFile: join(dir, "terms.txt"),
      recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"), roundsFile: join(dir, "rounds.json"), roundCap: 3,
      settingsFile: settings, guardLog: join(dir, "guard.log"), otherStartsFile: capFile };
    writeFileSync(cfg.termsFile, "# terms\nAcme Corp\n");
    const plan = () => ({ fraction: 0, at: new Date().toISOString(), reason: "test", tokens_week: null, files: 0 });
    const r = new Runner(cfg, { seats: {}, now: () => new Date(), log: () => {}, plan });
    const brief = (id: string, label: Brief["label"], pr: number): Brief => ({ id, topic: "A change", question: "Is this sound?", body: "Keep it small.",
      needs_facts: false, consequential: false, seats: ["gemini"], pr: `https://github.com/HyndeSyte/harness/pull/${pr}`, label });
    expect(r.admitAndQueue(brief("u-1", "core", 71))).toBeNull();
    expect(r.admitAndQueue(brief("u-2", "commitment", 72))).toBeNull();
    expect(r.admitAndQueue(brief("u-3", "necessary-fix", 73))).toBeNull();
    expect(r.admitAndQueue(brief("o-1", "other", 74))).toBeNull();
    expect(capCounts(capFile)).toEqual({ other: 1, urgent: 3, urgentFull: false });
    const kept = JSON.parse(readFileSync(capFile, "utf8"));
    expect(kept.urgent.map((u: any) => `${u.by} ${u.label}`)).toEqual(["review core", "review commitment", "review necessary-fix"]);
    // A cap file that can't be read holds no urgent review.
    writeFileSync(capFile, "{ broken");
    expect(r.admitAndQueue(brief("u-4", "core", 75))).toBeNull();
  });

  test("review.sh guard's line shows the urgent count beside the ordinary one, asked of the link", async () => {
    const { file } = capDir();
    seed(file, 2);
    recordUrgent(file, "build", "core", "c"); recordUrgent(file, "review", "necessary-fix", "f"); recordUrgent(file, "build", "commitment", "m");
    const r = rig({ holds: keeperHolds({}) });
    Object.assign((r.link as any).d, { startCounts: () => capCounts(file) });
    const routes = linkRoutes({ link: r.link, toHarness: async () => true });
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
      if (req.headers.get("x-harness-key") !== "cain-key") return new Response("{}", { status: 403 });
      return routes(req, new URL(req.url), "cain", await req.text());
    } });
    try {
      const url = `http://127.0.0.1:${server.port}`;
      const c = await fetchCounts({ url, key: "cain-key" });
      expect(c).toEqual({ other: 2, urgent: 3, urgentFull: false });
      const readings = { plan: { fraction: 0.5, at: new Date().toISOString(), reason: "x", tokens_week: null, files: 0 }, seats: [], floor: 25 };
      const [, line] = guardLines(readings, new Date(), c, OTHER_PER_DAY);
      expect(line).toContain("Starts in the last 24 hours: 2 of 4 ordinary; 3 urgent (core, commitment, necessary-fix; never capped).");
      // A file that can't be read, or a link that can't be asked, says unknown, never a count.
      writeFileSync(file, "{ broken");
      const bad = await fetchCounts({ url, key: "cain-key" });
      expect(guardLines(readings, new Date(), bad)[1]).toContain("Starts in the last 24 hours: unknown (the ordinary-work cap's file");
      expect("why" in (await fetchCounts({ url, key: "wrong" }))).toBe(true);
    } finally { server.stop(true); }
  });
});

describe("the shared reader: times ahead are unknown", () => {
  const now = new Date("2026-11-29T14:00:00Z");
  const rec = (at: string) => JSON.stringify({ used_percentage: 30, resets_at: Math.floor(Date.parse("2026-12-02T09:00:00Z") / 1000), at });
  test("a modification time more than 5 minutes ahead is unknown; within 5 minutes it reads", () => {
    const r = planFraction(rec(now.toISOString()), now, now.getTime() + 6 * 60_000);
    expect(r.fraction).toBeNull();
    expect(r.reason).toContain("modified in the future");
    expect(planFraction(rec(now.toISOString()), now, now.getTime() + 4 * 60_000).fraction).toBe(0.3);
  });
  test("a record `at` more than 5 minutes ahead is unknown; within 5 minutes it reads", () => {
    expect(planFraction(rec("2026-11-29T14:06:00Z"), now, now.getTime()).reason).toContain("dated in the future");
    expect(planFraction(rec("2026-11-29T14:04:00Z"), now, now.getTime()).fraction).toBe(0.3);
  });
  test("a file touched forward on disk reads as unknown through the whole reader", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan2-"));
    const file = join(dir, "plan-usage.json");
    const real = new Date();
    writeFileSync(file, JSON.stringify({ used_percentage: 0, resets_at: Math.floor(real.getTime() / 1000) + 86_400, at: real.toISOString() }));
    const ahead = new Date(real.getTime() + 3_600_000);
    utimesSync(file, ahead, ahead);
    const f = readPlanFile(file, ME) as { text: string; mtimeMs: number };
    expect(planFraction(f.text, real, f.mtimeMs).fraction).toBeNull();
  });
});

describe("the defensive read judges the opened descriptor and reads a bounded amount", () => {
  test("checks are on fstat(fd), never the path, and the read is bounded to 4 KB plus one byte", () => {
    const src = readFileSync(join(SRC, "plan-usage.ts"), "utf8");
    const body = src.slice(src.indexOf("export function readPlanFile"), src.indexOf("export function planUid"));
    expect(body).toContain("const st = fstatSync(fd);");
    expect(body).not.toMatch(/\b(l?stat|statSync|lstatSync|readFileSync)\(/);
    expect(body).toContain("Buffer.alloc(MAX_PLAN_BYTES + 1)");
    expect(body).toContain("O_NOFOLLOW");
    expect(MAX_PLAN_BYTES).toBe(4096);
  });
  test("exactly 4 KB is read; 4 KB and one byte is refused", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan3-"));
    const four = join(dir, "four.json"), over = join(dir, "over.json");
    writeFileSync(four, " ".repeat(MAX_PLAN_BYTES));
    writeFileSync(over, " ".repeat(MAX_PLAN_BYTES + 1));
    expect((readPlanFile(four, ME) as any).text.length).toBe(MAX_PLAN_BYTES);
    expect(readPlanFile(over, ME)).toContain("larger");
  });
});

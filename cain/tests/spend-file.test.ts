// The file that counts what the paid review seats spent this month. What must always hold:
//   1. A spend file that is there and can't be counted from (half written, empty, wrong shape, unreadable) is never a zero:
//      no paid seat is called, in a review, beside one (the trial reviewer) or in the nightly check.
//   2. It is written over only by the month's known spend: from the day-by-day record, a good copy with this month, or both.
//   3. What takes its place is never lower, for any seat, than that copy or the day-by-day record.
//   4. The day-by-day record always adds up to the whole month: one that was damaged or gone never starts again at zero.
//   5. Only a file that isn't there, with nothing beside it that knows of spend, is a real zero.
//   6. It is said once, in plain words, with what to do; and it clears by itself once the file reads again.
// Made-up briefs and spend; nothing is sent anywhere.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIP_REPO } from "../rootfs/opt/cain/link/shipgate.ts";
import { SEATS, newReview, type Brief } from "../rootfs/opt/cain/review/core.ts";
import { DEFAULTS, Runner, daysFileOf, loadReview, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { SeatFn } from "../rootfs/opt/cain/review/seats/common.ts";
import { spendLines } from "../rootfs/opt/cain/security/core.ts";

setDefaultTimeout(30_000);   // real files, forced to the disk
const NOW = new Date("2026-11-21T15:00:00Z"), M = "2026-11", CLI = join(import.meta.dir, "../rootfs/opt/cain/review/cli.ts");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const row = (usd: number, runs = 1) => ({ usd, runs, findings: 0, searches: 0 });
const brief = (over: Partial<Brief> = {}): Brief => ({ id: "s-1", topic: "Plan", question: "Sound?", body: "A made-up plan.",
  needs_facts: false, consequential: true, pr: `https://github.com/${SHIP_REPO}/pull/40`, head: "a".repeat(40), label: "core", ...over });

function rig(answer?: SeatFn) {
  const dir = mkdtempSync(join(tmpdir(), "spend-file-")); dirs.push(dir);
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "rq"), relayFile: join(dir, "relay"), roundsFile: join(dir, "rounds.json") };
  writeFileSync(cfg.termsFile, "Acme Corp\n");
  const calls: string[] = [], logs: string[] = [];
  let clock = NOW;
  const seat = (s: string): SeatFn => async (i) => { calls.push(s); return answer ? answer(i) : { verdict: "approve", findings: [], model: "m", cost_usd: 0.01 }; };
  const start = () => new Runner(cfg, { seats: Object.fromEntries(SEATS.map((s) => [s, seat(s)])), now: () => clock, rand: () => 0.5, log: (m) => logs.push(m),
    trial: async () => { calls.push("router"); throw new Error("not in these tests"); } });
  return { dir, cfg, calls, logs, start, runner: start(), good: `${cfg.spendFile}.good`, days: daysFileOf(cfg),
    at: (iso: string) => { clock = new Date(iso); }, later: (ms: number) => { clock = new Date(clock.getTime() + ms); },
    put: (over: Partial<Brief> = {}) => saveReview(cfg.queueDir, newReview(brief(over), clock)), get: (id = "s-1") => loadReview(cfg.queueDir, id)!,
    json: (f: string) => JSON.parse(readFileSync(f, "utf8")),
    said: () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8").trim().split("\n").map((l) => JSON.parse(l).text as string).filter((x) => x.includes("spen")) : [] };
}
const whole = JSON.stringify({ [M]: { gemini: row(7.99), claude: row(29) } });
const BAD: [string, string | null][] = [["half written", whole.slice(0, 40)], ["empty", ""], ["null", "null"], ["a list", "[]"], ["a month that is a list", `{"${M}": []}`],
  ["a seat that is null", `{"${M}": {"gemini": null}}`], ["text for an amount", `{"${M}": {"gemini": {"usd": "7", "runs": 1}}}`],
  ["no amount", `{"${M}": {"gemini": {"runs": 1}}}`], ["an amount below zero", `{"${M}": {"gemini": {"usd": -5, "runs": 1}}}`], ["unreadable", null]];
const BACK = "The count of this month's review spend was damaged and is back from the daily record.";
const damage = (f: string, text: string | null) => { rmSync(f, { force: true, recursive: true }); if (text === null) mkdirSync(f); else writeFileSync(f, text); };
const as = (f: string, text: string | null) => (text === null ? readdirSync(f).length === 0 : readFileSync(f, "utf8") === text);

describe("a spend file that can't be read refuses, and is left as it is", () => {
  for (const [name, text] of BAD) test(name, async () => {
    const t = rig(); damage(t.cfg.spendFile, text); t.put();
    await t.runner.tick(); t.later(3_700_000); await t.runner.tick();
    await t.runner.selftest().catch(() => {});
    expect(t.calls).toEqual([]);
    expect(as(t.cfg.spendFile, text)).toBe(true);
    expect(t.get().seats[0].error).toMatchObject({ kind: "cap", detail: expect.stringContaining("can't be read"), fix: expect.not.stringContaining("raise") });
    expect(t.said()).toHaveLength(1);
    expect(t.said()[0]).toContain(`remove ${t.cfg.spendFile} and restart Cain`);
    damage(t.cfg.spendFile, JSON.stringify({ [M]: { gemini: row(1) } }));   // put right by hand
    t.later(3_700_000); await t.runner.tick();
    expect(t.calls).toContain("gemini");
    expect(t.get().status).toBe("done");
  });

  test("a cost that comes in then never starts a day-by-day record at zero: that would pass for the whole month", () => {
    for (const days of [undefined, "{"]) {
      const t = rig(); damage(t.cfg.spendFile, "{"); if (days) damage(t.days, days);
      t.runner.addSpend("gemini", 0.25, 0);
      expect(readFileSync(t.cfg.spendFile, "utf8")).toBe("{");
      expect(existsSync(t.days) ? readFileSync(t.days, "utf8") : undefined).toBe(days as string);
      expect(() => t.start().ledger()).toThrow("can't be read");
    }
  });
});

describe("the way back", () => {
  test("a fresh install is a real zero: nothing said, nothing made until something is spent", async () => {
    const t = rig();
    expect(t.runner.ledger()).toEqual({});
    expect(existsSync(t.cfg.spendFile)).toBe(false);
    t.put(); await t.runner.tick();
    expect(t.get().status).toBe("done");
    expect(t.said()).toEqual([]);
    expect(t.json(t.cfg.spendFile)[M].gemini.usd).toBe(0.01);
    expect(readFileSync(t.good, "utf8")).toBe(readFileSync(t.cfg.spendFile, "utf8"));
  });

  for (const [name, text] of BAD.filter((b) => b[1] !== null)) test(`this month's good copy takes its place: ${name}`, async () => {
    const t = rig(); t.runner.addSpend("gemini", 7.99, 2); t.runner.addSpend("openai", 0, 0);
    const before = t.json(t.cfg.spendFile);
    damage(t.cfg.spendFile, text); t.put();
    await t.start().tick();                                                      // also after a restart
    expect(t.calls).toContain("openai");
    expect(t.calls).not.toContain("gemini");                                      // its cap still counts what was spent
    expect(t.json(t.cfg.spendFile)[M].gemini).toMatchObject(before[M].gemini);
    expect(t.said()).toEqual([BACK]);
  });

  for (const [name, text] of BAD.filter((b) => b[1] !== null)) test(`the day-by-day record is enough, with no copy or a damaged one: ${name}`, async () => {
    for (const copy of [undefined, "{"]) {
      const t = rig(); t.runner.addSpend("gemini", 3.99, 0); t.at("2026-11-22T15:00:00Z"); t.runner.addSpend("gemini", 4, 0);
      damage(t.cfg.spendFile, text); rmSync(t.good); if (copy) damage(t.good, copy); t.put();
      await t.start().tick();
      expect(t.calls).toContain("openai");
      expect(t.calls).not.toContain("gemini");
      for (const f of [t.cfg.spendFile, t.good]) expect(t.json(f)[M].gemini).toMatchObject({ usd: 7.99, runs: 2 });
      expect(t.said()).toEqual([BACK]);
    }
  });

  test("damaged on the first of a month: nothing is spent yet, and it goes on by itself", async () => {
    const t = rig(); t.at("2026-12-31T15:00:00Z"); t.runner.addSpend("gemini", 7.99, 0);
    t.at("2027-01-01T15:00:00Z"); damage(t.cfg.spendFile, "{"); t.put();
    await t.start().tick();
    expect(t.calls).toContain("gemini");
    expect(t.json(t.cfg.spendFile)).toMatchObject({ "2026-12": { gemini: { usd: 7.99 } }, "2027-01": { gemini: { usd: 0.01, runs: 1 } } });
    expect(t.said()).toEqual([BACK]);
  });

  test("it breaks while calls are out, and its copy is gone: nothing spent is lost", async () => {
    let t: ReturnType<typeof rig>;
    t = rig(async () => { await Bun.sleep(50); damage(t.cfg.spendFile, "{"); rmSync(t.good, { force: true }); return { verdict: "approve", findings: [], model: "m", cost_usd: 0.25 }; });
    t.runner.addSpend("gemini", 1, 0); t.put();
    await t.runner.tick();
    expect(t.get().status).toBe("done");
    expect(t.runner.ledger()[M]!.gemini).toMatchObject({ usd: 1.25, runs: 2 });
  });

  test("a day-by-day record that is damaged or gone starts again from the month so far, so it can still bring the file back", () => {
    for (const lost of ["{", undefined]) {
      const t = rig(); t.runner.addSpend("gemini", 3, 0); t.runner.addSpend("claude", 2, 0);
      if (lost) damage(t.days, lost); else rmSync(t.days);
      t.at("2026-11-22T15:00:00Z"); t.runner.addSpend("gemini", 1, 0);
      expect(t.json(t.days)).toEqual({ "2026-11-01": { gemini: { usd: 3, runs: 1 }, claude: { usd: 2, runs: 1 } }, "2026-11-22": { gemini: { usd: 1, runs: 1 } } });
      damage(t.cfg.spendFile, "{"); rmSync(t.good);
      expect(t.start().ledger()[M]).toMatchObject({ gemini: { usd: 4, runs: 2 }, claude: { usd: 2, runs: 1 } });
    }
  });

  test("a file that is gone, though something was spent, is not a zero", () => {
    for (const lost of ["none", "copy"]) {
      const t = rig(); t.runner.addSpend("gemini", 3, 0); t.at("2026-11-22T15:00:00Z"); t.runner.addSpend("gemini", 4, 0);
      rmSync(t.cfg.spendFile); if (lost === "copy") rmSync(t.good);
      expect(t.start().ledger()[M]!.gemini).toMatchObject({ usd: 7, runs: 2 });
    }
  });

  test("a copy lower than the day-by-day record is raised to it; one that is higher stays", () => {
    const t = rig(); t.runner.addSpend("gemini", 5, 0); t.runner.addSpend("claude", 2, 0);
    writeFileSync(t.good, JSON.stringify({ [M]: { gemini: row(1), claude: row(9, 4) } })); damage(t.cfg.spendFile, "");
    expect(t.runner.ledger()[M]).toMatchObject({ gemini: { usd: 5, runs: 1 }, claude: { usd: 9, runs: 4 } });
  });

  test("with no day-by-day record, a copy from another month or a damaged one isn't used", async () => {
    for (const copy of [JSON.stringify({ "2026-10": { gemini: row(1) } }), "{"]) {
      const t = rig(); writeFileSync(t.good, copy); damage(t.cfg.spendFile, "{"); t.put();
      await t.runner.tick();
      expect(t.calls).toEqual([]);
      expect(readFileSync(t.cfg.spendFile, "utf8")).toBe("{");
      expect(t.said()).toEqual([expect.stringContaining(`remove ${t.cfg.spendFile} and ${t.good} and restart`)]);
    }
    const u = rig(); writeFileSync(u.days, "{");                                  // gone, and what knows of it can't be read
    expect(() => u.runner.ledger()).toThrow("can't be read");
  });

  test("a good copy that can't be put in its place refuses too", async () => {
    const t = rig(); t.runner.addSpend("gemini", 1, 0); damage(t.cfg.spendFile, null); t.put();
    await t.runner.tick();
    expect(t.calls).toEqual([]);
    expect(t.said()).toHaveLength(1);
  });

  test("a copy that can't be written is never left behind the file, and the spend still counts", () => {
    const t = rig(); writeFileSync(t.cfg.spendFile, "{}"); mkdirSync(t.good); t.runner.addSpend("gemini", 1, 0);
    expect(t.json(t.cfg.spendFile)[M].gemini.usd).toBe(1);
    expect(t.logs.join("\n")).toContain("good copy");
  });
});

test("two reviews that finish at once both count, in the file, its copy and the day's record; no half file is left beside them", async () => {
  let go = () => {}; const gate = new Promise<void>((ok) => { go = ok; });
  const t = rig(async () => { await gate; return { verdict: "approve", findings: [], model: "m", cost_usd: 0.1 }; });
  t.cfg.caps = { ...DEFAULTS.caps, gemini: 100 }; t.cfg.reviewLimit = 100;      // room for both at once
  const [a, b] = ["s-1", "s-2"].map((id) => newReview(brief({ id }), NOW));
  const both = [a, b].flatMap((r) => r.seats.filter((s) => s.seat !== "openai").map((s) => t.runner.runSeat(r, s)));
  go(); await Promise.all(both);
  for (const f of [t.cfg.spendFile, t.good]) expect(t.json(f)[M].gemini).toMatchObject({ usd: 0.2, runs: 2 });
  expect(t.json(t.days)["2026-11-21"].gemini).toEqual({ usd: 0.2, runs: 2 });
  expect(readdirSync(t.dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
});

test("what he is shown says it can't be read, never a zero", () => {
  const t = rig(); writeFileSync(t.cfg.spendFile, "{");
  const r = spawnSync(process.execPath, [CLI, "spend"], { encoding: "utf8", env: { ...process.env, REVIEW_SPEND: t.cfg.spendFile, REVIEW_ROUNDS: t.cfg.roundsFile } });
  expect(r.stdout).toContain("can't be read");
  expect(r.stdout).not.toContain("$0.00");
  const caps = DEFAULTS.caps, lines = (ledger: any) => spendLines({ ledger, days: {}, caps, today: "2026-11-21", morning: true }).join("\n");
  expect(lines(null)).toContain("can't be read");
  expect(lines(null)).not.toContain("$0 of");
  expect(lines({})).not.toContain("can't be read");
});

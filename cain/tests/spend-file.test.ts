// The file that counts what the paid review seats spent this month. What must always hold:
//   1. A spend file that is there and can't be counted from (half written, empty, wrong shape, unreadable) is never a zero:
//      no paid seat is called, in a review, beside one (the trial reviewer) or in the nightly check.
//   2. It is written over only by the month's known spend: from the day-by-day record, a good copy with this month, or both.
//   3. What takes its place is never lower, for any seat, than that copy or the day-by-day record.
//      A file that reads gives way to them too, at the first read after a start: each seat gets the highest.
//      While that can't be saved nothing paid is sent, and a cost still out is added to the highest.
//   4. The day-by-day record always adds up to the whole month: one that was damaged, gone or has nothing of it never starts
//      again at zero.
//   5. A record that reads and has nothing of this month says nothing of it. Only a file that isn't there, with nothing
//      beside it, is a real zero; or a month that began after the damage, when the copy has every month up to then; or one
//      in which the file went missing, when its copy and the day-by-day record both read and both are from before it. A
//      file that is gone with something beside it is shown as unknown.
//   6. Each thing is said to him once it can be passed on, and then not again, over restarts too, in plain words with no file name and nothing to do; a refusal
//      clears by itself once the file reads again.
//   7. A refusal ends at the latest with its month: a later one, in which nothing paid was sent, starts from zero (and what
//      calls still out then cost). Within its month nothing lifts it, and a clock that jumps ahead and back doesn't either:
//      that month stays refused, in the file itself.
//   8. Nothing is deleted: damaged files are kept beside the new ones (beside a good file one that can't be kept is logged,
//      and never stops a cost), and a good copy that reads is only ever replaced by
//      one that isn't lower, or removed right after new spend it couldn't take in.
// Made-up briefs and spend; nothing is sent anywhere.
import { afterAll, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SHIP_REPO } from "../rootfs/opt/cain/link/shipgate.ts";
import { SEATS, newReview, type Brief } from "../rootfs/opt/cain/review/core.ts";
import { DEFAULTS, Runner, daysFileOf, loadReview, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { SeatFn } from "../rootfs/opt/cain/review/seats/common.ts";
import { spendLines } from "../rootfs/opt/cain/security/core.ts";
import { lines as morningLines } from "../rootfs/opt/cain/security/main.ts";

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
    said: () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8").trim().split("\n").map((l) => JSON.parse(l).text as string).filter((x) => x.includes("spen") && !x.startsWith("Review s-")) : [] };
}
const whole = JSON.stringify({ [M]: { gemini: row(7.99), claude: row(29) } });
const BAD: [string, string | null][] = [["half written", whole.slice(0, 40)], ["empty", ""], ["null", "null"], ["a list", "[]"], ["a month that is a list", `{"${M}": []}`],
  ["a seat that is null", `{"${M}": {"gemini": null}}`], ["text for an amount", `{"${M}": {"gemini": {"usd": "7", "runs": 1}}}`],
  ["no amount", `{"${M}": {"gemini": {"runs": 1}}}`], ["an amount below zero", `{"${M}": {"gemini": {"usd": -5, "runs": 1}}}`], ["unreadable", null]];
const BACK = "The count of this month's review spend was damaged and has been put right.";
const lostTo = (day: string) => `The count of this month's review spend is damaged and can't be put back, so paid checks wait. They start again by themselves on ${day}.`, LOST = lostTo("December 1");
const UNSAVED = "The count of this month's review spend can't be saved right now, so paid checks wait. They start again by themselves once it can.";
const AGAIN = "Paid checks are running again. A new month has begun, with a new count of its review spend.";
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
    expect(t.said()).toEqual([LOST]);
    expect(t.logs.join("\n")).toContain(`can't be read: ${t.cfg.spendFile}`);     // the name is for the one who repairs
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

  test("damaged on the last of a month, seen on the first: nothing is spent yet, and it goes on by itself", async () => {
    const t = rig(); t.at("2026-12-31T15:00:00Z"); t.runner.addSpend("gemini", 7.99, 0);
    t.at("2027-01-01T15:00:00Z"); damage(t.cfg.spendFile, "{"); t.put(); const dec = new Date("2026-12-31T16:00:00Z"); utimesSync(t.cfg.spendFile, dec, dec);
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
      expect(t.said()).toEqual([LOST]);
    }
    const u = rig(); writeFileSync(u.days, "{");                                  // gone, and what knows of it can't be read
    expect(() => u.runner.ledger()).toThrow("can't be read");
  });

  test("a good copy that can't be put in its place refuses too", async () => {
    const t = rig(); t.runner.addSpend("gemini", 1, 0); damage(t.cfg.spendFile, "{"); t.put();
    const rename = fs.renameSync;
    const s = spyOn(fs, "renameSync").mockImplementation(((from: any, to: any) => { if (to === t.cfg.spendFile) throw new Error("EROFS"); return rename(from, to); }) as any);
    try { await t.runner.tick(); await t.start().tick(); } finally { s.mockRestore(); }
    expect(t.calls).toEqual([]);
    expect(t.said()).toEqual([UNSAVED]);
  });

  test("a copy that can't be written is never left behind the file, and the spend still counts", () => {
    const t = rig(); t.runner.addSpend("gemini", 1, 0);
    failing("renameSync", (_, to) => to === t.good, () => t.runner.addSpend("gemini", 2, 0));
    expect(t.json(t.cfg.spendFile)[M].gemini.usd).toBe(3);
    expect(existsSync(t.good)).toBe(false);
    expect(t.logs.join("\n")).toContain("good copy");
  });
  test("a copy that can't take in new spend goes only once the file has it", () => {
    const t = rig(); t.runner.addSpend("gemini", 1, 0); const copy = readFileSync(t.good, "utf8");
    fullDisk(() => expect(() => t.runner.addSpend("gemini", 2, 0)).toThrow("ENOSPC"));
    expect(readFileSync(t.good, "utf8")).toBe(copy);
  });
});

// One call that fails for the files named.
function failing(name: "renameSync" | "linkSync", which: (from: string, to: string) => boolean, run: () => void): void {
  const real = fs[name] as any, s = spyOn(fs, name).mockImplementation(((from: any, to: any) => { if (which(from, to)) throw new Error("EIO"); return real(from, to); }) as any);
  try { run(); } finally { s.mockRestore(); }
}
// A full disk: the new file is made, and nothing fits in it.
function fullDisk<T>(run: () => T): T {
  const write = fs.writeFileSync, s = spyOn(fs, "writeFileSync").mockImplementation(((p: any, x: any, o: any) => {
    if (!String(p).endsWith(".tmp")) return write(p, x, o);
    write(p, "", o); throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
  }) as any);
  try { return run(); } finally { s.mockRestore(); }
}
describe("a full disk during the repair", () => {
  test("the good copy stays, no half files pile up, and the count is back once there is room", () => {
    const t = rig(); t.runner.addSpend("gemini", 5, 0); const copy = readFileSync(t.good, "utf8");
    for (const f of [t.cfg.spendFile, t.days]) damage(f, "{");
    fullDisk(() => { for (let i = 0; i < 3; i++) expect(() => t.runner.ledger()).toThrow("can't be read"); });
    expect(readFileSync(t.good, "utf8")).toBe(copy);
    expect(readdirSync(t.dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(t.runner.ledger()[M]!.gemini).toMatchObject({ usd: 5, runs: 1 });
    expect(t.said()).toEqual([UNSAVED, BACK]);
  });
  test("a copy lower than the day-by-day record stays too, and the file waits for it", () => {
    const t = rig(); t.runner.addSpend("gemini", 5, 0); const low = JSON.stringify({ [M]: { gemini: row(1) } });
    writeFileSync(t.good, low); damage(t.cfg.spendFile, "{");
    fullDisk(() => expect(() => t.runner.ledger()).toThrow("can't be read"));
    expect(readFileSync(t.good, "utf8")).toBe(low);
    expect(t.runner.ledger()[M]!.gemini!.usd).toBe(5);
    expect(t.json(t.good)[M].gemini.usd).toBe(5);
  });
});

describe("a refusal ends with its month", () => {
  // The file and the day-by-day record both damaged on Dec 31, with no copy.
  const lost = (wrote = "2026-12-31T14:00:00Z") => {
    const t = rig(); t.at("2026-12-31T15:00:00Z");
    for (const f of [t.cfg.spendFile, t.days]) { damage(f, "{"); utimesSync(f, new Date(wrote), new Date(wrote)); }
    return { ...t, refused: () => expect(() => t.start().ledger()).toThrow("can't be read"), aside: () => readdirSync(t.dir).filter((n) => n.includes(".damaged-")).sort() };
  };
  const DEC = ["review-spend-days.json.damaged-2026-12", "spend.json.damaged-2026-12"];

  const LOST = lostTo("January 1");

  test("the next month starts from zero an hour in, by itself; the damaged files are kept; each thing is said once", async () => {
    const t = lost(); t.put();
    await t.start().tick(); await t.start().tick();                                // a restart doesn't say it again
    t.at("2027-01-01T05:00:30Z"); await t.start().tick();
    t.at("2027-01-01T05:50:00Z"); await t.start().tick();
    expect(t.calls).toEqual([]);
    expect(t.said()).toEqual([LOST]);
    t.at("2027-01-01T06:01:00Z"); await t.start().tick(); t.later(3_700_000); await t.start().tick();
    expect(t.calls).toContain("gemini");
    expect(t.json(t.cfg.spendFile)).toMatchObject({ "2026-12": null, "2027-01": { gemini: { usd: 0.01, runs: 1 } } });
    expect(t.aside()).toEqual(DEC);
    for (const n of DEC) expect(readFileSync(join(t.dir, n), "utf8")).toBe("{");
    expect(t.said()).toEqual([LOST, AGAIN]);
    expect(t.json(t.days)["2027-01-01"].gemini.runs).toBe(1);
  });

  test("weeks switched off over the turn end the same way", () => {
    const t = lost(); t.refused(); t.at("2027-03-02T15:00:00Z"); t.refused(); t.later(3_700_000);
    expect(t.start().ledger()).toEqual({ "2026-12": null as any, "2027-03": {} });
  });

  test("within its month nothing lifts it: not a restart, nor the files being gone", () => {
    const t = lost(); t.at("2026-12-02T15:00:00Z"); t.refused();
    for (const f of [t.cfg.spendFile, t.days]) rmSync(f);
    for (const day of ["02", "15", "31"]) { t.at(`2026-12-${day}T20:00:00Z`); t.refused(); }
    expect(t.said()).toEqual([LOST]);
  });

  test("a clock that jumps ahead and comes back within the hour opens nothing, and the hour starts over", () => {
    const t = lost(); t.refused();
    t.at("2027-01-05T15:00:00Z"); t.refused();
    t.at("2026-12-31T15:30:00Z"); t.refused();
    t.at("2027-01-05T16:30:00Z"); t.refused();                                    // over an hour from the first look
    expect(t.aside()).toEqual([]);
    t.at("2027-01-05T16:00:00Z"); t.refused(); t.at("2027-01-05T16:59:00Z"); t.refused();   // back within the month
    t.at("2027-01-05T17:00:00Z"); expect(t.start().ledger()["2027-01"]).toEqual({});
  });

  test("a clock that stays ahead for longer and then comes back: its month is still refused, and shown as unread", () => {
    const t = lost(); t.refused();
    t.at("2027-01-05T15:00:00Z"); t.refused(); t.later(3_700_000); t.runner.addSpend("gemini", 0.5, 0);
    t.at("2026-12-31T16:00:00Z"); t.refused();
    t.runner.addSpend("router", -0.1, 0, 0, 0, { month: "2026-12", day: "2026-12-31" });      // settles late
    expect(t.json(t.cfg.spendFile)["2026-12"]).toBeNull();
    expect(t.said()).toEqual([LOST, AGAIN]);
    rmSync(t.cfg.spendFile); t.refused();                                          // the copy knows it too
    const lines = spendLines({ ledger: { "2026-12": null as any }, days: {}, caps: DEFAULTS.caps, today: "2026-12-31", morning: true }).join("\n");
    expect(lines).toContain("can't be read");
    t.at("2027-01-02T15:00:00Z"); expect(t.start().ledger()["2027-01"]!.gemini!.usd).toBe(0.5);
  });

  test("a clock that goes back further doesn't clear it through an older month the copy has", () => {
    const t = lost(); writeFileSync(t.good, JSON.stringify({ "2026-11": { gemini: row(2) } })); t.refused();
    t.at("2026-11-30T15:00:00Z"); t.refused(); t.at("2026-12-31T16:00:00Z"); t.refused();
    t.at("2027-01-01T15:00:00Z"); t.refused(); t.later(3_700_000);
    expect(t.start().ledger()).toMatchObject({ "2026-11": { gemini: { usd: 2 } }, "2026-12": null, "2027-01": {} });
  });

  test("a clock that was behind when it broke: a file last written in the month it then shows holds that month too", () => {
    const t = lost("2026-12-30T15:00:00Z"); t.at("2026-08-01T15:00:00Z"); t.refused();
    t.at("2026-12-31T15:00:00Z"); t.refused(); t.later(3_700_000); t.refused();
    t.at("2027-01-01T15:00:00Z"); t.refused(); t.later(3_700_000);
    expect(t.start().ledger()).toEqual({ "2026-12": null as any, "2027-01": {} });
  });

  test("a day-by-day record put right later, without the lost month: that month is still not a zero", () => {
    const t = lost(); t.refused(); t.at("2027-01-01T05:10:00Z");
    writeFileSync(t.days, JSON.stringify({ "2027-01-01": { gemini: { usd: 0.25, runs: 1 } } }));
    expect(t.start().ledger()).toMatchObject({ "2026-12": null, "2027-01": { gemini: { usd: 0.25 } } });
    t.at("2026-12-31T16:00:00Z"); t.refused();
    expect(t.said()).toEqual([LOST, AGAIN]);
  });

  test("a call that was still out when the month turned is counted in the new one", () => {
    const t = lost(); t.refused(); t.at("2027-01-01T05:01:00Z"); t.start().addSpend("gemini", 0.25, 1); t.later(3_700_000);
    expect(t.start().ledger()["2027-01"]!.gemini).toMatchObject({ usd: 0.25, runs: 1 });
  });

  test("a disk that is full at the turn: it opens when there is room, still from zero, and December stays refused", () => {
    const t = lost(); t.refused(); t.at("2027-01-01T15:00:00Z"); t.refused(); t.later(3_700_000);
    fullDisk(() => { t.refused(); t.refused(); });
    expect(t.start().ledger()).toEqual({ "2026-12": null as any, "2027-01": {} });
    expect(t.aside()).toEqual(DEC);
    expect(t.said().at(-1)).toBe(AGAIN);
  });

  test("a second damage in a later month begins its own refusal, and its files don't replace the first ones", () => {
    const t = lost(); t.refused(); t.at("2027-01-01T15:00:00Z"); t.refused(); t.later(3_700_000); t.start().ledger();
    for (const f of [t.cfg.spendFile, t.good, t.days]) { damage(f, "["); utimesSync(f, new Date("2027-01-01T17:00:00Z"), new Date("2027-01-01T17:00:00Z")); }
    t.later(7_400_000); t.refused(); t.later(7_400_000); t.refused();
    t.at("2027-02-01T15:00:00Z"); t.refused(); t.later(3_700_000); t.start().ledger();
    expect(t.aside()).toEqual([DEC[0], "review-spend-days.json.damaged-2027-01", DEC[1], "spend.json.damaged-2027-01", "spend.json.good.damaged-2027-01"]);
    expect(t.said()).toEqual([LOST, AGAIN, lostTo("February 1"), AGAIN]);
  });
});

// Only the copy reads, and it has nothing of this month. What must hold: that is a zero only when each damaged file was last
// written in an earlier month that the copy has too; a time that can't be known, or is still to come, is never an earlier one.
describe("only a copy from before this month", () => {
  const JAN = "2027-01-01T15:00:00Z", DEC_ROW = { "2026-12": { gemini: row(7) } };
  const only = (wrote: string, over: { days?: string; copy?: object } = {}) => {
    const t = rig(); t.at(JAN); writeFileSync(t.good, JSON.stringify(over.copy ?? DEC_ROW));
    for (const [f, at] of [[t.cfg.spendFile, wrote], [t.days, over.days]] as const) if (at) { damage(f, "{"); utimesSync(f, new Date(at), new Date(at)); }
    return { ...t, refused: () => expect(() => t.start().ledger()).toThrow("can't be read") };
  };
  const ZERO = { ...DEC_ROW, "2027-01": {} };

  test("damaged on Dec 31, with a copy of December: January opens at zero, at once, and he is told once", async () => {
    for (const days of [undefined, "2026-12-31T14:00:00Z"]) {
      const t = only("2026-12-31T14:00:00Z", { days }); t.put();
      await t.start().tick(); await t.start().tick();
      expect(t.calls).toContain("gemini");
      expect(t.json(t.cfg.spendFile)).toMatchObject({ "2026-12": { gemini: { usd: 7 } }, "2027-01": { gemini: { usd: 0.01, runs: 1 } } });
      expect(t.json(t.days)["2027-01-01"].gemini.runs).toBe(1);
      expect(t.said()).toEqual([BACK]);
    }
  });
  test("the month of a file's time is the one where he lives, not UTC's", () => {
    expect(only("2027-01-01T04:59:00Z").start().ledger()).toEqual(ZERO);           // 11:59 PM on Dec 31
    only("2027-01-01T05:01:00Z").refused();
  });
  test("damaged on Jan 1 after a spend: refused for all of January, and the message names February 1", () => {
    const t = only("2027-01-01T14:00:00Z"); t.refused();
    for (const f of [t.cfg.spendFile, t.days]) { t.at("2027-01-20T15:00:00Z"); t.refused(); rmSync(f, { force: true }); }
    t.refused();
    expect(t.said()).toEqual([lostTo("February 1")]);
    expect(t.json(t.good)).toEqual(DEC_ROW);
  });
  test("one damaged file of this month is enough to refuse, whichever it is", () => {
    only("2026-12-31T14:00:00Z", { days: "2027-01-01T14:00:00Z" }).refused();
    only("2027-01-01T14:00:00Z", { days: "2026-12-31T14:00:00Z" }).refused();
    const gone = only("2026-12-31T14:00:00Z"); rmSync(gone.cfg.spendFile); gone.refused();   // no file, so no time to go by
  });
  test("a file time still to come refuses, and older times set afterwards don't lift it", () => {
    for (const at of ["2027-01-01T15:00:01Z", "2027-02-03T15:00:00Z", "2031-01-01T00:00:00Z"]) {
      const t = only(at); t.refused();
      utimesSync(t.cfg.spendFile, new Date("2026-12-31T14:00:00Z"), new Date("2026-12-31T14:00:00Z")); t.refused();
      expect(t.said()).toEqual([lostTo("February 1")]);
    }
  });
  test("a file time that can't be read refuses", () => {
    const t = only("2026-12-31T14:00:00Z"), stat = fs.statSync;
    const s = spyOn(fs, "statSync").mockImplementation(((p: any, o: any) => { if (p === t.cfg.spendFile) throw new Error("EIO"); return stat(p, o); }) as any);
    try { t.refused(); } finally { s.mockRestore(); }
  });
  test("a restored backup with old file times opens no month that a readable record has spending in", () => {
    const old = "2026-12-20T14:00:00Z", days = only(old);
    writeFileSync(days.days, JSON.stringify({ "2027-01-01": { gemini: { usd: 4, runs: 2 } } })); utimesSync(days.days, new Date(old), new Date(old));
    expect(days.start().ledger()["2027-01"]!.gemini).toMatchObject({ usd: 4, runs: 2 });
    expect(only(old, { copy: { ...DEC_ROW, "2027-01": { gemini: row(3) } } }).start().ledger()["2027-01"]!.gemini!.usd).toBe(3);
    const note = only(old);                                                        // a call that was out while it couldn't be saved
    writeFileSync(`${note.cfg.spendFile}.refused`, JSON.stringify({ month: "2027-01", told: [UNSAVED], late: { "2027-01": { gemini: row(2) } } }));
    note.refused();
    only(old, { copy: { "2026-11": { gemini: row(2) } } }).refused();              // the copy is behind the file: it proves nothing
  });
  test("a full disk on the 1st only waits for room", () => {
    const t = only("2026-12-31T14:00:00Z");
    fullDisk(() => { t.refused(); expect(() => t.runner.ledger()).toThrow("can't be read"); });
    expect(t.runner.ledger()).toEqual(ZERO);
    expect(t.said().at(-1)).toBe(BACK);
  });
});

// What must hold: a record that reads and has nothing of this month says nothing of it, whichever record it is.
// Every way the three can stand on January 1. this: has 5 of January. older: December only, last written then. hurt-old and
// hurt-new: damaged, last written in December or in January. What comes of it: 5, 0, or "-" (nothing paid is sent in January).
describe("the file, its copy and the day-by-day record, each way they can stand", () => {
  const STATES = ["this", "older", "hurt-old", "hurt-new", "gone"] as const, OLD = new Date("2026-12-31T14:00:00Z"), NEW = new Date("2027-01-01T14:00:00Z");
  const stand = (...states: (typeof STATES)[number][]) => {
    const t = rig(); t.at("2027-01-01T15:00:00Z");
    [t.cfg.spendFile, t.good, t.days].forEach((f, i) => {
      const s = states[i], dec = i < 2 ? "2026-12" : "2026-12-31", jan = i < 2 ? "2027-01" : "2027-01-01";
      if (s === "gone") return;
      writeFileSync(f, s.startsWith("hurt") ? "{" : JSON.stringify({ [dec]: { gemini: row(7) }, ...(s === "this" ? { [jan]: { gemini: row(5) } } : {}) }));
      const at = s === "older" || s === "hurt-old" ? OLD : NEW; utimesSync(f, at, at);
    });
    return t;
  };
  // Rows: the copy; in a row: the day-by-day record; both in the order of STATES.
  const WAYS: Record<(typeof STATES)[number], string[]> = {
    this:       ["5 5 5 5 5", "5 5 5 5 5", "5 5 5 5 5", "5 5 5 5 5", "5 5 5 5 5"],
    older:      ["5 5 5 5 5", "5 0 0 0 0", "5 0 0 0 0", "5 0 0 0 0", "5 0 0 0 0"],
    "hurt-old": ["5 5 5 5 5", "5 0 0 - 0", "5 - - - -", "5 - - - -", "5 - - - -"],
    "hurt-new": ["5 5 5 5 5", "5 - - - -", "5 - - - -", "5 - - - -", "5 - - - -"],
    gone:       ["5 5 5 5 5", "5 0 - - -", "5 - - - -", "5 - - - -", "5 - - - 0"],
  };
  for (const file of STATES) test(`the file: ${file}`, () => {
    const got = STATES.map((copy) => STATES.map((days) => {
      const t = stand(file, copy, days);
      try { return String(t.runner.ledger()["2027-01"]?.gemini?.usd ?? 0); } catch { return "-"; }
    }).join(" "));
    expect(got).toEqual(WAYS[file]);
  });
  test("gone just after midnight on the 1st: January opens at once, December's count stays, and he is told once", async () => {
    const t = stand("gone", "older", "older"); t.at("2027-01-01T00:05:00-05:00"); t.put();
    await t.start().tick(); await t.start().tick();
    expect(t.calls).toContain("gemini");
    expect(t.json(t.cfg.spendFile)).toMatchObject({ "2026-12": { gemini: { usd: 7 } }, "2027-01": { gemini: { usd: 0.01, runs: 1 } } });
    expect(t.said()).toEqual([BACK]);
  });
  test("gone, and a record of December only that was written again in January, later than now, or at a time that can't be read: not opened", () => {
    for (const which of ["good", "days"] as const) for (const at of [NEW, new Date("2027-02-03T14:00:00Z"), null]) {
      const t = stand("gone", "older", "older"), stat = fs.statSync; if (at) utimesSync(t[which], at, at);
      const s = spyOn(fs, "statSync").mockImplementation(((p: any, o: any) => { if (!at && p === t[which]) throw new Error("EIO"); return stat(p, o); }) as any);
      try { expect(() => t.runner.ledger()).toThrow("can't be read"); } finally { s.mockRestore(); }
    }
  });
});

describe("a record that reads and has nothing of this month", () => {
  const EMPTY: [string, object][] = [["empty", {}], ["of last month", { "2026-10-30": { gemini: { usd: 4, runs: 1 } } }], ["with a day and no row", { "2026-11-20": {} }]];
  for (const [name, days] of EMPTY) test(`a day-by-day record, ${name}: no proof that nothing is spent, and a late cost doesn't make it one`, async () => {
    for (const copy of [undefined, { "2026-10": { gemini: row(4) } }]) {
      const t = rig(); damage(t.cfg.spendFile, "{"); writeFileSync(t.days, JSON.stringify(days)); t.put();
      utimesSync(t.cfg.spendFile, NOW, NOW); if (copy) writeFileSync(t.good, JSON.stringify(copy));
      await t.start().tick(); await t.start().tick();
      expect(t.calls).toEqual([]);
      const late = t.start(); late.addSpend("gemini", 0.25, 0);
      for (const again of [late, t.start()]) expect(() => again.ledger()).toThrow("can't be read");
      expect(t.json(t.days)).toEqual(days);
      expect(t.said()).toEqual([LOST]);
    }
  });
  for (const [name, days] of EMPTY) test(`a day-by-day record, ${name}, beside a file with spend: it adds up to the month again at the next cost`, () => {
    const t = rig(); t.runner.addSpend("gemini", 5, 0); writeFileSync(t.days, JSON.stringify(days)); t.runner.addSpend("gemini", 1, 0);
    expect(t.json(t.days)).toMatchObject(name === "of last month" ? days : {});
    damage(t.cfg.spendFile, "{"); rmSync(t.good);
    expect(t.start().ledger()[M]!.gemini).toMatchObject({ usd: 6, runs: 2 });
  });
  test("the spend file itself: this month's spend in the copy or the day-by-day record counts from the start", () => {
    for (const file of [{}, { "2026-10": { gemini: row(4) } }]) for (const gone of ["good", "days"] as const) {
      const t = rig(); t.runner.addSpend("gemini", 5, 0); rmSync(t[gone]); writeFileSync(t.cfg.spendFile, JSON.stringify(file));
      expect(t.start().ledger()).toMatchObject({ ...file, [M]: { gemini: { usd: 5, runs: 1 } } });
    }
  });
});

describe("the file and its copy apart", () => {
  const MIXED = { gemini: { usd: 7, runs: 3, findings: 2, searches: 9 }, claude: row(9, 4) };
  const apart = () => {
    const t = rig(); writeFileSync(t.good, JSON.stringify({ [M]: { gemini: { usd: 7, runs: 3, findings: 2, searches: 9 }, claude: row(1) } }));
    writeFileSync(t.cfg.spendFile, JSON.stringify({ [M]: { gemini: row(5, 2), claude: row(9, 4) } })); return t;
  };
  test("a stop between the two writes: each seat gets the higher at the start, in both", () => {
    const t = apart();
    expect(t.start().ledger()[M] as any).toEqual(MIXED);
    for (const f of [t.cfg.spendFile, t.good]) expect(t.json(f)[M]).toEqual(MIXED);
    expect(t.said()).toEqual([]);
  });
  test("while it can't be saved nothing paid is sent, said once over restarts; once it can, it goes on by itself", async () => {
    const t = apart(); t.put();
    for (const run of [t.runner, t.start(), t.start()]) failing("renameSync", (_, to) => to === t.cfg.spendFile, () => expect(() => run.ledger()).toThrow("can't be read"));
    expect(t.said()).toEqual([UNSAVED]);
    expect(t.json(t.cfg.spendFile)[M].gemini.usd).toBe(5);
    expect(t.json(t.good)[M].gemini.usd).toBe(7);
    await t.start().tick();
    expect(t.calls).toContain("gemini");
    expect(t.json(t.cfg.spendFile)[M].gemini.usd).toBe(7.01);
    expect(existsSync(`${t.cfg.spendFile}.refused`)).toBe(false);
    expect(t.said()).toEqual([UNSAVED]);
  });
  test("a cost that comes in while it can't be saved is added to the higher count, not to the lower", () => {
    const t = apart();
    failing("renameSync", (_, to) => to === t.cfg.spendFile, () => {
      expect(() => t.runner.ledger()).toThrow("can't be read");
      expect(() => t.runner.addSpend("gemini", 1, 0)).toThrow("EIO");
    });
    expect(t.start().ledger()[M]!.gemini).toMatchObject({ usd: 8, runs: 4 });
  });
  test("a file that couldn't be written after its copy was is raised without a restart", () => {
    const t = rig(); t.runner.addSpend("gemini", 5, 0); const rename = fs.renameSync;
    const s = spyOn(fs, "renameSync").mockImplementation(((from: any, to: any) => { if (to === t.cfg.spendFile) throw new Error("EIO"); return rename(from, to); }) as any);
    try { expect(() => t.runner.addSpend("gemini", 2, 0)).toThrow("EIO"); } finally { s.mockRestore(); }
    expect(t.runner.ledger()[M]!.gemini).toMatchObject({ usd: 7, runs: 2 });
  });
  test("a month the copy knows is lost isn't a zero in a file without it", () => {
    const t = rig(); writeFileSync(t.good, JSON.stringify({ [M]: null })); writeFileSync(t.cfg.spendFile, "{}");
    expect(() => t.start().ledger()).toThrow("can't be read");
    expect(t.json(t.cfg.spendFile)[M]).toBeNull();
  });
});

describe("a message that couldn't be passed on", () => {
  test("is said once it can be, and then not again, over restarts", () => {
    const t = rig(), refused = () => expect(() => t.start().ledger()).toThrow("can't be read"); damage(t.cfg.spendFile, "{"); mkdirSync(t.cfg.relayFile);
    refused(); refused();
    expect(t.json(`${t.cfg.spendFile}.refused`).told).toEqual([]);
    rmSync(t.cfg.relayFile, { recursive: true }); refused(); refused();
    expect(t.said()).toEqual([LOST]);
  });
  test("a full disk that can't take the message either still only waits for room", () => {
    const t = rig(); t.at("2027-01-01T15:00:00Z"); writeFileSync(t.good, JSON.stringify({ "2026-12": { gemini: row(7) } }));
    damage(t.cfg.spendFile, "{"); utimesSync(t.cfg.spendFile, NOW, new Date("2026-12-31T14:00:00Z")); mkdirSync(t.cfg.relayFile);
    fullDisk(() => { for (let i = 0; i < 2; i++) expect(() => t.runner.ledger()).toThrow("can't be read"); });
    rmSync(t.cfg.relayFile, { recursive: true });
    expect(t.runner.ledger()["2027-01"]).toEqual({});
  });
  test("a cost that comes in just then isn't lost: the month it belongs to doesn't open at zero", () => {
    const t = rig(); t.at("2027-01-01T15:00:00Z"); writeFileSync(t.good, JSON.stringify({ "2026-12": { gemini: row(7) } }));
    damage(t.cfg.spendFile, "{"); utimesSync(t.cfg.spendFile, NOW, new Date("2026-12-31T14:00:00Z")); mkdirSync(t.cfg.relayFile);
    fullDisk(() => t.runner.addSpend("gemini", 2, 0));
    rmSync(t.cfg.relayFile, { recursive: true });
    expect(() => t.runner.ledger()).toThrow("can't be read");
    t.runner.addSpend("gemini", 1, 0);
    expect(t.json(`${t.cfg.spendFile}.refused`).late["2027-01"].gemini).toMatchObject({ usd: 3, runs: 2 });
  });
});

test("the damaged files are kept whenever the count is put back, under their own names", () => {
  const t = rig(); t.runner.addSpend("gemini", 5, 0); damage(t.cfg.spendFile, "{ first"); damage(t.good, "{ copy"); t.start().ledger();
  damage(t.cfg.spendFile, "{ second"); t.start().ledger();
  const kept = Object.fromEntries(readdirSync(t.dir).filter((n) => n.includes(".damaged-")).map((n) => [n, readFileSync(join(t.dir, n), "utf8")]));
  expect(kept).toEqual({ "spend.json.damaged-2026-11": "{ first", "spend.json.damaged-2026-11-2": "{ second", "spend.json.good.damaged-2026-11": "{ copy" });
});

test("a damaged copy or day-by-day record beside a good file is kept before it is replaced; one that can't be kept never stops a cost", () => {
  for (const kept of [true, false]) {
    const t = rig(); t.runner.addSpend("gemini", 5, 0); damage(t.good, "{ copy"); damage(t.days, "{ days");
    failing("linkSync", () => !kept, () => { t.runner.addSpend("gemini", 1, 0); t.runner.addSpend("gemini", 1, 0); });
    for (const f of [t.cfg.spendFile, t.good]) expect(t.json(f)[M].gemini).toMatchObject({ usd: 7, runs: 3 });
    expect(Object.values(t.json(t.days)).reduce((n: number, d: any) => n + d.gemini.usd, 0)).toBe(7);
    const names = readdirSync(t.dir).filter((n) => n.includes(".damaged-"));
    expect(names.map((n) => readFileSync(join(t.dir, n), "utf8")).sort()).toEqual(kept ? ["{ copy", "{ days"] : []);
    expect(t.logs.filter((l) => l.includes("wasn't kept")).length).toBe(kept ? 0 : 2);
  }
  const t = rig(); t.runner.addSpend("gemini", 5, 0); writeFileSync(t.cfg.spendFile, "{}"); damage(t.good, "{ copy");   // the start raises the file
  expect(t.start().ledger()[M]!.gemini!.usd).toBe(5);
  expect(readFileSync(`${t.good}.damaged-${M}`, "utf8")).toBe("{ copy");
});

test("nothing he is told names a file, the Pi or a step", () => {
  for (const s of [BACK, LOST, UNSAVED, AGAIN]) expect(s).not.toMatch(/\.json|\/data|\bPi\b|remove|restart/i);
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

test("a file that is gone is shown as unknown while anything beside it knows of spend, and as zero on a fresh install", () => {
  for (const beside of ["refused", "good", "days", ""] as const) {
    const t = rig(), env = { ...process.env, REVIEW_SPEND: t.cfg.spendFile, REVIEW_ROUNDS: t.cfg.roundsFile };
    if (beside) writeFileSync(beside === "refused" ? `${t.cfg.spendFile}.refused` : t[beside], "{}");
    const shown = [spawnSync(process.execPath, [CLI, "spend"], { encoding: "utf8", env }).stdout, JSON.stringify(morningLines("morning", env, NOW))];
    for (const s of shown) { expect(s.includes("can't be read")).toBe(!!beside); expect(/\$0(\.00)? (of|\/)/.test(s)).toBe(!beside); }
  }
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

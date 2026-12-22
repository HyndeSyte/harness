// Jobs that didn't finish: one push a job, in plain words (probe/late.ts). Every name and value is made up.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { latePass, plainName } from "../rootfs/opt/cain/probe/late";
import { lateJobs, paths } from "../rootfs/opt/cain/probe/main";
import { BUILD, decide } from "../rootfs/opt/cain/hooks/remote-trigger";

const H = 3_600_000, T0 = Date.parse("2026-12-15T15:00:00Z");       // 10:00 AM in New York
const iso = (ms: number) => new Date(ms).toISOString();
const SURFACE = "| Id | Area | Theme | Title |\n|---|---|---|---|\n| P7 | dock | x | Clearer lamp cards |\n| P8 | dock | x | Porch light timer |\n";
const PENDING = "## Open\n| ID | Item | Who |\n|---|---|---|\n| P9 | Build: a tidier shed list (pull request 12, P7): the rest of it | Laptop |\n";

function world() {
  const w = { now: T0, holds: {} as Record<string, any>, downtime: [] as any[], alive: null as number | null, raw: null as string | null, bot: true, disk: true,
    kept: null as string | null, night: T0 as number | null, pc: [] as any[], sent: [] as string[] };
  const hold = (id: string, holder: string, at: number, job?: string) => { w.holds[id] = { holder, for: "x", branches: ["claude/x"], ...(job ? { job } : {}), taken: iso(at), renewed: iso(at) }; };
  const pass = (at = w.now) => {
    w.now = at;
    latePass({ now: at, tz: "America/New_York", log: () => {}, jobs: () => w.pc.map((j) => typeof j === "string" ? j : JSON.stringify(j)),
      kept: () => w.kept, keep: (t) => { if (!w.disk) throw new Error("ENOSPC"); w.kept = t; },
      say: (t) => { if (w.bot) w.sent.push(t); return w.bot; },
      read: (f) => f === "holds" ? w.raw ?? JSON.stringify({ holds: w.holds, downtime: w.downtime, alive: iso(w.alive ?? at) })
        : f === "state/surface.md" ? SURFACE : f === "state/PENDING.md" ? PENDING
        : f === "state/stall-check.md" && w.night !== null ? `# Stall check\n\nLast run: ${iso(w.night)} (x)\n` : null });
    return w.sent;
  };
  return { w, hold, pass };
}

describe("a Build or an install", () => {
  test("on time says nothing; past its time it is said once, by its name, with no codes; a restart repeats nothing", () => {
    const { w, hold, pass } = world();
    hold("P7", "cain", T0, "fix 281 round 2");
    expect(pass(T0 + 4 * H - 1)).toEqual([]);
    for (let i = 0; i < 40; i++) pass(T0 + 4 * H + i * 300_000);       // each pass starts from what is on disk alone
    expect(w.sent).toEqual(["**A job didn't finish on time**\nA build: Clearer lamp cards. No word since 10:00 AM; due by 2:00 PM."]);
    expect(w.sent[0]).not.toMatch(/P7|281|cse_/);
  });
  test("a word from him on it moves its time; once told, more words don't tell the same job again, but its next job counts", () => {
    const { w, hold, pass } = world();
    hold("P7", "cain", T0, "first");
    w.holds.P7.renewed = iso(T0 + 3 * H);
    expect(pass(T0 + 6 * H)).toEqual([]);
    expect(pass(T0 + 7 * H)).toHaveLength(1);
    w.holds.P7.renewed = iso(T0 + 8 * H);
    expect(pass(T0 + 14 * H)).toHaveLength(1);
    w.holds.P7.job = "second";
    expect(pass(T0 + 14 * H)).toHaveLength(2);
  });
  test("finished or removed before its time: nothing. Finished after it was told: nothing more", () => {
    const { w, hold, pass } = world();
    hold("P7", "cain", T0, "a");
    pass(T0 + H); delete w.holds.P7;
    expect(pass(T0 + 5 * H)).toEqual([]);
    hold("P8", "cain", T0 + 5 * H, "ship b");
    expect(pass(T0 + 7 * H)).toEqual(["**A job didn't finish on time**\nAn install: Porch light timer. No word since 3:00 PM; due by 5:00 PM."]);
    delete w.holds.P8;
    expect(pass(T0 + 8 * H)).toHaveLength(1);
  });
  test("an item he only holds, with no job on it, is no job", () => {
    const { hold, pass } = world();
    hold("P7", "cain", T0);
    expect(pass(T0 + 23 * H)).toEqual([]);
  });
  test("two late at once are one message", () => {
    const { hold, pass } = world();
    hold("P7", "cain", T0, "a"); hold("P9", "cain", T0, "b");
    expect(pass(T0 + 5 * H)).toEqual(["**2 jobs didn't finish on time**\n- A build: Clearer lamp cards. No word since 10:00 AM; due by 2:00 PM.\n- A build: a tidier shed list. No word since 10:00 AM; due by 2:00 PM."]);
  });
  test("more than fit in one message: none cut off, the rest at the next pass", () => {
    const { w, hold, pass } = world();
    for (let i = 100; i < 140; i++) hold(`P${i}`, "cain", T0, "a");
    for (let i = 0; i < 6; i++) pass(T0 + 5 * H + i * 300_000);
    expect(w.sent.every((s) => s.length < 1900)).toBe(true);
    expect(w.sent.join("\n").match(/with no plain name on your list/g)).toHaveLength(40);
  });
  test("a Build can't start on a hold not marked job, so none runs unseen", () => {
    const holds = (job?: string) => JSON.stringify({ holds: { P7: { holder: "cain", branches: ["claude/x"], ...(job ? { job } : {}) } } });
    const run = { tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: "Branch: claude/x\nLabel: core\nDo it." } } };
    const env = { stop: { stopped: false, at: null } };
    expect(decide(run, holds(), env)).toContain('with "job" and that branch');
    expect(decide(run, holds("lamp cards"), env)).toBe("");
  });
});

describe("work on the laptop", () => {
  test("a closed laptop is no alarm for most of a day; then its quiet work is one message, before the keeper ends the holds", () => {
    const { hold, pass } = world();
    hold("P7", "laptop:a", T0 - H); hold("P8", "laptop:a", T0);
    expect(pass(T0 + 22.5 * H)).toEqual([]);                          // one item past its time, but the session spoke since on the other
    const s = pass(T0 + 23 * H);
    expect(s).toHaveLength(1);
    expect(s[0]).toStartWith("**2 jobs didn't finish on time**\n- Work on your laptop: Clearer lamp cards. No word since Dec 15 at 9:00 AM; due by 8:00 AM.\n");
  });
  test("time the record keeper itself was down isn't counted", () => {
    const { w, hold, pass } = world();
    hold("P7", "laptop:a", T0);
    w.night = T0 + 20 * H;
    w.downtime = [[iso(T0 + H), iso(T0 + 11 * H)]];
    expect(pass(T0 + 32 * H)).toEqual([]);
    expect(pass(T0 + 33 * H)).toHaveLength(1);
  });
});

describe("the nightly check", () => {
  test("a day and its slack: nothing; a missed night once; then again only for a new missed stretch", () => {
    const { w, pass } = world();
    expect(pass(T0 + 30 * H)).toEqual([]);
    for (let i = 1; i < 60; i++) pass(T0 + (30 + i) * H);
    expect(w.sent).toEqual(["**A job didn't finish on time**\nThe nightly check of your open list. It last finished 10:00 AM; due by 4:00 PM.".replace("10:00", "Dec 15 at 10:00")]);
    w.night = T0 + 90 * H;
    expect(pass(T0 + 91 * H)).toHaveLength(1);
    expect(pass(T0 + 121 * H)).toHaveLength(2);
  });
  test("never run at all: counted from the first look, not forgotten", () => {
    const { w, pass } = world();
    w.night = null;
    expect(pass(T0)).toEqual([]);
    expect(pass(T0 + 31 * H)[0]).toContain("It hasn't finished once yet; due by 4:00 PM.");
  });
  test("a clock change moves no due time: only hours that passed count, and the words follow the clock", () => {
    const { w, hold, pass } = world();
    const sat = Date.parse("2027-03-14T05:00:00Z");                   // midnight; clocks jump at 2 AM
    w.night = sat;
    hold("P7", "cain", sat, "a");
    expect(pass(sat + 4 * H - 1)).toEqual([]);
    expect(pass(sat + 4 * H)[0]).toContain("No word since 12:00 AM; due by 5:00 AM.");
  });
});

describe("a PC job", () => {
  const job = (o: any) => ({ id: "j-1", site: "shop.example.com", action: "read_orders", expires: iso(T0 + 20 * H), attempt: "a1", state: "failed", lease_until: null, ...o });
  test("one that began and failed, or whose PC went away, is said once; done, waiting, never begun or old ones aren't", () => {
    const { w, pass } = world();
    w.night = T0 + 9 * H;
    w.pc = [job({ state: "done" }), job({ id: "j-2", state: "pending", attempt: null }), job({ id: "j-3", attempt: null }), job({ id: "j-4", expires: iso(T0 - 25 * H) }),
      job({ id: "j-5", state: "claimed", lease_until: iso(T0 + H) }), "{broken"];
    expect(pass(T0 + H)).toEqual([]);
    expect(pass(T0 + 2 * H)).toEqual(["**A job didn't finish on time**\nA PC job, to read orders on shop.example.com. It started and didn't finish."]);
    w.pc[4] = job({ id: "j-5" });                                     // the keeper closes it: the same job, not a second alarm
    expect(pass(T0 + 3 * H)).toHaveLength(1);
    w.pc.push(job({ id: "j-6" }));
    expect(pass(T0 + 4 * H)).toHaveLength(2);
  });
});

describe("what it can't see, and what it can't send", () => {
  const BLIND = "**Cain can't tell if a job is late**\nHis App hasn't been able to read your record since 3:00 PM. A job that doesn't finish won't be named here until it can.";
  for (const [name, set, back] of [
    ["unreadable", (w: any) => { w.raw = "{half"; }, (w: any) => { w.raw = null; }],
    ["with no holds in it", (w: any) => { w.raw = JSON.stringify({ alive: iso(T0 + 5 * H) }); }, (w: any) => { w.raw = null; }],
    ["no longer moving", (w: any) => { w.alive = T0; }, (w: any) => { w.alive = null; }],
  ] as const) test(`a record ${name}: said once, nothing judged from it meanwhile, and judged again once it's back`, () => {
    const { w, hold, pass } = world();
    hold("P7", "cain", T0, "a");
    set(w);
    expect(pass(T0 + 5 * H)).toEqual([]);
    for (let i = 0; i < 30; i++) pass(T0 + 6 * H + i * 300_000);
    expect(w.sent).toEqual([BLIND]);
    back(w);
    expect(pass(T0 + 9 * H)).toHaveLength(2);
    expect(w.sent[1]).toContain("Clearer lamp cards");
  });
  test("a message his bot didn't take is tried again; with nowhere to keep the mark, nothing goes out", () => {
    const { w, hold, pass } = world();
    hold("P7", "cain", T0, "a");
    hold("P8", "laptop:a", T0 - 18.5 * H);
    w.bot = false; pass(T0 + 5 * H);
    delete w.holds.P8;                                                // the keeper ended it before his bot was back
    w.bot = true; w.disk = false;
    expect(() => pass(T0 + 5 * H + 1)).toThrow("ENOSPC");
    expect(w.sent).toEqual([]);
    w.disk = true;
    pass(T0 + 5 * H + 2);
    expect(pass(T0 + 5 * H + 3)).toHaveLength(1);
    expect(w.sent[0]).toMatch(/Clearer lamp cards[^]*Porch light timer/);
  });
});

test("names lose what is not for him", () => {
  expect(plainName("P12 Build (service): the gate check, pull request 99, branch claude/gate-2")).toBe("the gate check");
  expect(plainName("Lamp follow-ups from the last review of pull request 9: more")).toBe("Lamp follow-ups from the last review");
  expect(plainName("(P1)")).toBe("");
  expect(plainName("word ".repeat(40)).length).toBeLessThan(84);
});

test("the probe reads the keeper's real files, says it through notice.sh say, and keeps the mark in its own folder", () => {
  const d = mkdtempSync(join(tmpdir(), "late-"));
  mkdirSync(join(d, "probe"), { mode: 0o700 }); mkdirSync(join(d, "record/state"), { recursive: true }); mkdirSync(join(d, "pc/jobs"), { recursive: true });
  writeFileSync(join(d, "holds.json"), JSON.stringify({ alive: iso(T0 + 5 * H), downtime: [], holds: { P7: { holder: "cain", for: "x", branches: [], job: "a", taken: iso(T0), renewed: iso(T0) } } }));
  writeFileSync(join(d, "record/state/surface.md"), SURFACE);
  const was = { ...process.env }, said: string[][] = [];
  Object.assign(process.env, { RECORD_HOLDS: join(d, "holds.json"), RECORD_DIR: join(d, "record"), PC_JOBS_DIR: join(d, "pc") });
  try {
    const p = { ...paths({}), dir: join(d, "probe") };                // not a guarded folder: its own check is probe.test.ts's
    for (let i = 0; i < 2; i++) lateJobs(p, "America/New_York", T0 + 5 * H, (...a) => { said.push(a); return 0; });
  } finally { for (const k of ["RECORD_HOLDS", "RECORD_DIR", "PC_JOBS_DIR"]) if (was[k] === undefined) delete process.env[k]; else process.env[k] = was[k]; }
  expect(said).toEqual([["say", "**A job didn't finish on time**\nA build: Clearer lamp cards. No word since 10:00 AM; due by 2:00 PM."]]);
  expect(Object.keys(JSON.parse(readFileSync(join(d, "probe/late-jobs.json"), "utf8")).told)).toHaveLength(1);
  expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/probe/main.ts"), "utf8")).toMatch(/for \(;;\) \{[\s\S]*?try \{ lateJobs\(p, tz\); \}[\s\S]*?await Bun\.sleep\(PASS_EVERY_S/);
});

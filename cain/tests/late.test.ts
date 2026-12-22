// Jobs that didn't finish: one push a job, in plain words (probe/late.ts). Every name and value is made up.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dueAt, latePass, plainName } from "../rootfs/opt/cain/probe/late";
import { lateJobs, paths } from "../rootfs/opt/cain/probe/main";
import { BUILD, decide, decideWithGuard } from "../rootfs/opt/cain/hooks/remote-trigger";
import { logLine } from "../rootfs/opt/cain/guard";
import { idleMs } from "../rootfs/opt/cain/record/core";
import { cycle } from "../rootfs/opt/cain/record/main";
import { A, T0 as R0, hrs, rig as recordRig } from "./rig";
import { rig as linkRig } from "./link-rig";

const H = 3_600_000, T0 = Date.parse("2026-12-15T15:00:00Z");       // 10:00 AM in New York
const iso = (ms: number) => new Date(ms).toISOString();
const SURFACE = "| Id | Area | Theme | Title |\n|---|---|---|---|\n| P7 | dock | x | Clearer lamp cards |\n| P8 | dock | x | Porch light timer |\n";
const PENDING = "## Open\n| ID | Item | Who |\n|---|---|---|\n| P9 | Build: a tidier shed list (pull request 12, P7): the rest of it | Laptop |\n";

function world() {
  const w = { now: T0, holds: {} as Record<string, any>, downtime: [] as any[], alive: null as number | null, raw: null as string | null, bot: true, disk: true,
    kept: null as string | null, night: T0 as number | null, pc: [] as any[] | "missing", guard: "", starts: [] as any[], sent: [] as string[] };
  const hold = (id: string, holder: string, at: number, job?: string) => { w.holds[id] = { holder, for: "x", branches: ["claude/x"], ...(job ? { job } : {}), taken: iso(at), renewed: iso(at) }; };
  const pass = (at = w.now) => {
    w.now = at;
    latePass({ now: at, tz: "America/New_York", log: () => {}, jobs: () => w.pc === "missing" ? "missing" : w.pc.map((j) => typeof j === "object" && j ? JSON.stringify(j) : j),
      kept: () => w.kept, keep: (t) => { if (!w.disk) throw new Error("ENOSPC"); w.kept = t; },
      say: (t) => { if (w.bot) w.sent.push(t); return w.bot; },
      read: (f) => f === "holds" ? w.raw ?? JSON.stringify({ holds: w.holds, downtime: w.downtime, alive: iso(w.alive ?? at) })
        : f === "guard" ? w.guard : f === "starts" ? JSON.stringify({ format: 1, starts: w.starts, urgent: [] })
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
    expect(w.sent).toEqual(["**A job didn't finish on time**\nA build: Clearer lamp cards. It may not have started. No word since 10:00 AM; due by 2:00 PM."]);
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
    expect(pass(T0 + 5 * H)).toEqual(["**2 jobs didn't finish on time**\n- A build: Clearer lamp cards. It may not have started. No word since 10:00 AM; due by 2:00 PM.\n- A build: a tidier shed list. It may not have started. No word since 10:00 AM; due by 2:00 PM."]);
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
  test("one the usage guard refused isn't late: the real hook, link and log line. Once it starts, its time runs from the start", async () => {
    const { w, hold, pass } = world(), r = linkRig(), v = { ok: false as const, floor: "plan", why: "low" };
    Object.assign((r.link as any).d, { now: () => T0 + H, guardHold: () => v, holdLog: (l: string) => { w.guard += l; } });
    hold("P7", "cain", T0, "a"); hold("P8", "cain", T0, "b"); w.holds.P8.branches = ["claude/x-2"];
    const run = { tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: "Branch: claude/x\nTitle: lamp cards\nDo it." } } };
    const post = async (label: any, what: string) => { const a = (r.link as any).guardHoldFor({ label, what, kind: "build" }); return { logged: a.status === "held", why: a.why }; };
    expect(await decideWithGuard(run, JSON.stringify({ holds: w.holds }), { stop: { stopped: false, at: null } }, () => v, post)).toContain("Held by the usage guard");
    expect(w.guard).toBe(logLine(new Date(T0 + H), "other", "Build on claude/x: lamp cards", v));
    w.night = T0 + 9 * H;
    expect(pass(T0 + 5 * H)).toEqual([expect.stringMatching(/^\*\*A job didn't finish on time\*\*\nA build: Porch light timer/)]);
    w.starts = [{ at: iso(T0 + 6 * H), by: "build", what: "Build on claude/x: lamp cards" }];
    expect(pass(T0 + 10 * H - 1)).toHaveLength(1);
    expect(pass(T0 + 10 * H)[1]).toContain("A build: Clearer lamp cards. No word since 4:00 PM; due by 8:00 PM.");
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
    expect(pass(T0 + 33 * H)[0]).toEndWith("No word since Dec 15 at 10:00 AM; due by 7:00 PM.");      // the time the rule used
    // Never later or sooner than the keeper's own count.
    const down = [[5, 7], [1, 2], [22, 30]].map(([a, b]) => [iso(T0 + a * H), iso(T0 + b * H)] as [string, string]);
    for (const n of [1, 4, 19.5, 23, 24]) expect(idleMs({ renewed: iso(T0) } as any, new Date(dueAt(T0, n * H, down)), down)).toBe(n * H);
  });
  test("the App off across the 23rd and 24th hour: the real keeper keeps the hold, and it's told once he's back", () => {
    const r = recordRig(), sent: string[] = [];
    let kept: string | null = null;
    const pass = (h: number) => latePass({ now: hrs(h).getTime(), tz: "America/New_York", log: () => {}, jobs: () => "missing", kept: () => kept, keep: (t) => { kept = t; },
      say: (t) => { sent.push(t); return true; }, read: (f) => f === "holds" ? readFileSync(r.cfg.holds!, "utf8") : f.endsWith("stall-check.md") ? `Last run: ${hrs(20).toISOString()}` : null });
    r.inbox(["1.json", { id: "lap-take-1", from: A, ops: [{ op: "take", item: "P33", for: "x" }] }]);
    cycle(r.cfg);
    r.running(hrs(22.9)); cycle(r.cfg); pass(22.9);
    r.at(hrs(30)); cycle(r.cfg);                                      // off for 7 hours, past the day
    expect(r.kept().holds.P33.renewed).toBe(R0.toISOString());
    pass(30); expect(sent).toEqual([]);
    pass(30.2); expect(sent).toHaveLength(1);
  }, 60_000);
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
      job({ id: "j-5", state: "claimed", lease_until: iso(T0 + H) })];
    expect(pass(T0 + H)).toEqual([]);
    expect(pass(T0 + 2 * H)).toEqual(["**A job didn't finish on time**\nA PC job, to read orders on shop.example.com. It started, and nothing says it finished."]);
    (w.pc as any[])[4] = job({ id: "j-5" });                                     // the keeper closes it: the same job, not a second alarm
    expect(pass(T0 + 3 * H)).toHaveLength(1);
    (w.pc as any[]).push(job({ id: "j-6" }));
    expect(pass(T0 + 4 * H)[1]).toContain("It started and didn't finish.");
  });
  test("a queue that can't be read is said once after an hour, never read as empty, and what failed meanwhile is still told", () => {
    const { w, pass } = world();
    const at = (h: number) => { w.night = T0 + h * H; return pass(T0 + h * H); };
    w.pc = "missing";
    at(0); expect(at(5)).toEqual([]);                                 // no queue was ever set up
    w.pc = [job({ state: "claimed", lease_until: iso(T0 + 99 * H) })]; at(6);
    w.pc = [null]; at(7); expect(at(7.9)).toEqual([]);
    for (const x of [[null], "missing", ["{half"]] as any[]) { w.pc = x; at(8); }
    expect(w.sent).toEqual(["**Cain can't tell if a job is late**\nHis App hasn't been able to read the list of jobs for your PC since 5:00 PM. A job that doesn't finish won't be named here until it can."]);
    w.pc = [job({})];
    expect(at(20 + 24 + 30)[1]).toContain("A PC job, to read orders");    // its day passed while it couldn't be read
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
    set(w); w.alive ??= T0;
    for (let i = 1; i < 5; i++) pass(T0 + 9 * H + i * 24 * H);          // days blind: what was told isn't forgotten
    back(w); w.alive = null; w.night = T0 + 105 * H;
    expect(pass(T0 + 106 * H).filter((s: string) => s.includes("lamp cards"))).toHaveLength(1);
  });
  test("a message his bot didn't take is tried again; with nowhere to keep the mark, nothing goes out", () => {
    const { w, hold, pass } = world();
    hold("P7", "cain", T0, "a");
    hold("P8", "laptop:a", T0 - 18.5 * H);
    w.bot = false; pass(T0 + 5 * H);
    delete w.holds.P8;                                                // the keeper ended it before his bot was back
    w.bot = true; w.disk = false;
    expect(() => pass(T0 + 5.6 * H)).toThrow("ENOSPC");
    expect(w.sent).toEqual([]);
    w.disk = true;
    pass(T0 + 5.6 * H + 2);
    expect(pass(T0 + 5.6 * H + 3)).toHaveLength(1);
    expect(w.sent[0]).toMatch(/Clearer lamp cards[^]*Porch light timer/);
  });
});

test("owed and then done before his bot was back: dropped; ended by the keeper instead: still said", () => {
  const { w, hold, pass } = world();
  w.bot = false; w.night = T0 + 9 * H;
  hold("P7", "cain", T0, "a"); hold("P8", "cain", T0, "b"); hold("P9", "cain", T0, "c");
  pass(T0 + 5 * H);
  delete w.holds.P7; w.holds.P9.renewed = iso(T0 + 5.1 * H); pass(T0 + 6 * H);
  expect(Object.keys(JSON.parse(w.kept!).owed)).toEqual([expect.stringContaining("P8")]);
  delete w.holds.P8; delete w.holds.P9; w.bot = true;
  expect(pass(T0 + 24.1 * H)).toEqual([expect.stringContaining("Porch light timer")]);
});

test("names lose what is not for him", () => {
  for (const s of ["Repair branch claude/lamp", "Fix claude/lamp-2", "P12, Q3 and R-013", "PR 45: abcdef1234", "lamp_cards.ts"]) expect(plainName(s)).toBe("");
  expect(plainName("Repair the lamp cards on claude/lamp, PR #45 and 46, p64, from 266 round 3")).toBe("Repair the lamp cards");
  expect(plainName("The lamp-cards change is late", ["claude/lamp-cards"])).toBe("The change is late");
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
  expect(said).toEqual([["say", "**A job didn't finish on time**\nA build: Clearer lamp cards. It may not have started. No word since 10:00 AM; due by 2:00 PM."]]);
  expect(Object.keys(JSON.parse(readFileSync(join(d, "probe/late-jobs.json"), "utf8")).told)).toHaveLength(1);
  expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/probe/main.ts"), "utf8")).toMatch(/for \(;;\) \{[\s\S]*?try \{ lateJobs\(p, tz\); \}[\s\S]*?await Bun\.sleep\(PASS_EVERY_S/);
});

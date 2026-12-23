// Jobs that didn't finish: one push a job, in plain words (probe/late.ts). Every name and value is made up.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BAD_KEPT, BUILD_H, dueAt, latePass, SHIP_H, siteTitles, UNREADABLE } from "../rootfs/opt/cain/probe/late";
import { lateJobs, paths } from "../rootfs/opt/cain/probe/main";
import { BUILD, decide, decideWithGuard } from "../rootfs/opt/cain/hooks/remote-trigger";
import { logLine } from "../rootfs/opt/cain/guard";
import { TEST_MODE_VAR } from "../rootfs/opt/cain/capfiles";
import { idleMs } from "../rootfs/opt/cain/record/core";
import { cycle } from "../rootfs/opt/cain/record/main";
import { A, hrs, rig as recordRig } from "./rig";
import { rig as linkRig } from "./link-rig";

const H = 3_600_000, T0 = Date.parse("2026-12-15T15:00:00Z"), MIN5 = 1 / 12;   // 10:00 AM in New York; times below are hours after it
const ms = (h: number) => T0 + h * H, iso = (h: number) => new Date(ms(h)).toISOString();
const line = (id: string, title: string, more = "") => `| ${id} | dock | app | ${title} | Being built. |  | It shows on his site. | cain |  |  |${more}\n`;
const SURFACE = `| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|---|---|---|---|---|---|---|---|---|---|\n${line("P7", "Clearer lamp cards")}${line("P8", "Porch light timer")}${line("P9", "a tidier shed list")}`;
const pending = (ids: string[]) => `## Open\n\n| ID | Item | Who |\n|---|---|---|\n${ids.map((id) => `| ${id} | ${id === "P9" ? "Build: a tidier shed list (pull request 12, P7): the rest of it" : id} | Laptop |\n`).join("")}`;
const ONE = "**A job didn't finish on time**\n", LAMP = "A build: Clearer lamp cards. It may not have started. No word since 10:00 AM; due by 2:00 PM.";
const RUNNING = { stop: { stopped: false, at: null } };
const run = (text: string) => ({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: `Branch: claude/x\n${text}` } } });

// night: the nightly check's last run (undefined: just now; null: never). Any source set to UNREADABLE is there and can't be read.
function world() {
  const w = { holds: {} as Record<string, any>, downtime: [] as any[], alive: null as number | null, raw: null as string | null, bot: true, disk: true,
    kept: null as any, bad: false, night: undefined as any, pc: [] as any, guard: "" as any, starts: [] as any, ended: [] as any, sent: [] as string[],
    open: ["P7", "P8", "P9", ...Array.from({ length: 40 }, (_, i) => `P${100 + i}`)], spoke: 0 as any, runs: [] as (number | [number, string, string?])[] | null, rc: 0,
    surface: SURFACE as any, pending: null as any, installed: 0 as any };
  const hold = (id: string, holder: string, at: number, job?: string) => { w.holds[id] = { holder, for: "x", branches: ["claude/x"], ...(job ? { job } : {}), taken: iso(at), renewed: iso(at) }; };
  const pass = (at: number) => {
    latePass({ now: ms(at), tz: "America/New_York", jobs: () => w.pc === "missing" ? "missing" : w.pc.map((j: any) => typeof j === "object" && j ? JSON.stringify(j) : j),
      ended: () => w.ended, spoke: () => w.spoke === UNREADABLE ? UNREADABLE : w.spoke && ms(w.spoke), installed: () => typeof w.installed === "number" && w.installed ? ms(w.installed) : w.installed,
      runs: () => w.runs && w.runs.map((r, i) => (typeof r === "number" ? [`cse_${i}`, ms(r), ""] : [r[2] ?? `cse_${i}`, ms(r[0]), r[1]])), kept: () => w.kept, keep: (t) => { if (!w.disk) throw new Error("ENOSPC"); w.kept = t; },
      badTold: () => w.bad, tellBad: (on) => { w.bad = on; },
      say: (t) => { if (w.bot) w.sent.push(t); return w.bot ? w.rc : 1; },
      read: (f) => ({ holds: w.raw ?? JSON.stringify({ holds: w.holds, downtime: w.downtime, alive: iso(w.alive ?? at) }), guard: w.guard,
        starts: Array.isArray(w.starts) ? JSON.stringify({ starts: w.starts }) : w.starts,
        "state/surface.md": w.surface, "state/PENDING.md": w.pending ?? pending(w.open),
        "state/stall-check.md": w.night === null ? null : w.night === UNREADABLE ? UNREADABLE : `# x\n\nLast run: ${iso(w.night ?? at)} (x)\n` } as Record<string, any>)[f] ?? null });
    return w.sent;
  };
  return { w, hold, pass };
}
// The probe's own call, on real files, twice over, keeping its note in `dir`.
function real(set: Record<string, string>, now: number, dir = mkdtempSync(join(tmpdir(), "late-"))): string[][] {
  const said: string[][] = [], p = { ...paths({}), dir, install: join(dir, "install.json") };   // not guarded: probe.test.ts has that
  Object.assign(process.env, set, { [TEST_MODE_VAR]: "1" });
  try { for (let i = 0; i < 2; i++) lateJobs(p, "America/New_York", now, (...a) => { said.push(a); return 0; }); }
  finally { for (const k of [...Object.keys(set), TEST_MODE_VAR]) delete process.env[k]; }
  return said;
}

test("on time: nothing; past its time: said once, by its name; a restart repeats nothing; its next job counts", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "fix 281 round 2");
  expect(pass(3.99)).toEqual([]);
  for (let i = 0; i < 40; i++) pass(4 + i * MIN5);
  expect(w.sent).toEqual([ONE + LAMP]);
  w.holds.P7.renewed = iso(8);
  expect(pass(14)).toHaveLength(1);
  w.holds.P7.job = "second";
  expect(pass(14)).toHaveLength(2);
});
test("a word from him moves its time; finished before it: nothing; finished after it was told: nothing more", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "a"); w.holds.P7.renewed = iso(3);
  expect(pass(6)).toEqual([]);
  delete w.holds.P7; hold("P8", "cain", 5, "ship b");
  expect(pass(7.99)).toEqual([]);
  expect(pass(8)).toEqual([`${ONE}An install: Porch light timer. No word since 3:00 PM; due by 6:00 PM.`]);
  delete w.holds.P8;
  expect(pass(9)).toHaveLength(1);
});
test("fix 2: a Build whose file was never seen stays open, on its start's clock; seen and gone, it is over", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "a"); hold("P8", "cain", 0, "b"); w.holds.P8.branches = ["claude/y"];
  w.starts = [{ at: iso(1), what: "Build on claude/x" }, { at: iso(1), what: "Build on claude/y" }];
  w.runs = [[1.01, "build | b", "cse_b"]]; pass(1.1);              // P8's file, seen
  w.runs = []; pass(2);                                            // and gone: P8 is over
  expect(pass(4.99)).toEqual([]);
  expect(pass(5)).toEqual([`${ONE}A build: Clearer lamp cards. No word since 11:00 AM; due by 3:00 PM.`]);   // P7 started, no file ever: told
});
test("fix 2: an install is over once its item is closed, or once a newer Cain started after it, its file never seen", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "ship lamp cards"); hold("P8", "cain", 0, "ship porch"); hold("P9", "cain", 0, "ship shed");
  w.open = ["P8", "P9"];                                           // P7's item is done
  w.installed = -0.5;                                              // a newer Cain, but from before they were taken
  expect(pass(3)).toEqual([`**2 jobs didn't finish on time**\n- An install: Porch light timer. No word since 10:00 AM; due by 1:00 PM.\n- An install: a tidier shed list. No word since 10:00 AM; due by 1:00 PM.`]);
  const n = world();
  n.hold("P8", "cain", 0, "ship porch"); n.w.installed = 0.7;      // Cain's new version started after the take
  expect(n.pass(3)).toEqual([]);
  n.w.installed = -1; n.w.sent.length = 0;
  expect(n.pass(3)).toHaveLength(1);
  const m = world();
  m.hold("P8", "cain", 0, "ship porch"); m.w.installed = UNREADABLE;
  for (let i = 0; i < 20; i++) m.pass(3 + i * MIN5);
  expect(m.w.sent).toEqual([expect.stringContaining("his list of jobs still running since 1:00 PM")]);
});
const NAMES = { P7: "Clearer lamp cards", P8: "Porch light timer", P9: "a tidier shed list" };
// Builds by item, each with its branch and title, started at these hours; its files seen at their own hours, then all gone.
// Who is told at hour 12: the ones whose own file wasn't seen.
const told = (starts: Record<string, number>, files: (number | [number, string])[], ships: string[] = []) => {
  const { w, hold, pass } = world();
  for (const [id, at] of Object.entries(starts)) {
    hold(id, "cain", at - 0.01, ships.includes(id) ? `ship ${id} cards` : `${id} cards`); w.holds[id].branches = [`claude/${id}`];
    if (!ships.includes(id)) w.starts.push({ at: iso(at), what: `Build on claude/${id}` });
  }
  w.runs = files.map((f, i) => typeof f === "number" ? [f, "", `cse_${i}`] : [...f, `cse_${i}`]);
  pass(Math.max(...files.map((f) => typeof f === "number" ? f : f[0])) + 0.01);
  w.runs = []; pass(12);
  return Object.entries(NAMES).filter(([, n]) => w.sent.join("").includes(n)).map(([id]) => id);
};
test("fix 4: a job file is its own Build's by the title in it, however late it was written again", () => {
  expect(told({ P7: 0, P8: 0.1 }, [[0.11, "build | P8 cards"]])).toEqual(["P7"]);
  expect(told({ P7: 0, P8: 0.1 }, [[3, "build | P7 cards"]])).toEqual(["P8"]);                          // written again after P8 started: still P7's
  expect(told({ P7: 0, P8: 0.1 }, [[3.5, "Build | p7 Cards."], [3, "build | P8 cards"]])).toEqual([]);
  expect(told({ P7: 0, P8: 0.1 }, [[3, "ship | P7 cards"], [3, "ship | other"]])).toEqual(["P7", "P8"]);  // an install's is no Build's
});
test("fix 4: a file with no job's title goes only to the newest start at or before its first write; can't be told, neither is over", () => {
  expect(told({ P7: 0, P8: 3 }, [3.01])).toEqual(["P7"]);
  expect(told({ P7: 0, P8: 3 }, [0.01])).toEqual(["P8"]);
  expect(told({ P7: 0, P8: 3 }, [2.99])).toEqual(["P8"]);                                               // before P8's start: P7's, never P8's
  expect(told({ P7: 0, P8: 3 }, [[3.01, "build | something else"], 0.01])).toEqual([]);
  expect(told({ P7: 0, P8: 0.05 }, [0.06, 0.061])).toEqual([]);                                         // the first written is the newest's, the next the older's
  expect(told({ P7: 1, P8: 1 }, [1.5])).toEqual(["P7", "P8"]);                                          // two started at once: whose it is can't be told
  expect(told({ P7: 0, P8: 3 }, [[0.01, "build | P8 cards"]])).toEqual(["P7", "P8"]);                   // named, but before its take: not its, nor P7's
});
test("fix 5: one run covering two items is one line, late from the newest word on either", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "lamps"); hold("P8", "cain", 0, "lamps"); w.holds.P8.branches = ["claude/y"]; w.holds.P8.renewed = iso(3);
  w.starts = [{ at: iso(0.01), what: "Build on claude/x claude/y: lamps" }];
  expect(pass(6.99)).toEqual([]);
  expect(pass(7)).toEqual([`${ONE}A build: Clearer lamp cards. No word since 1:00 PM; due by 5:00 PM.`]);
  hold("P9", "cain", 0, "ship lamps"); w.holds.P9.branches = []; hold("P100", "cain", 0.1, "ship lamps"); w.holds.P100.branches = [];
  expect(pass(7)).toEqual([expect.anything(), `${ONE}An install: a tidier shed list. No word since 10:06 AM; due by 1:06 PM.`]);
  const hook = decide({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: "Branch: claude/x\nBranch: claude/y\nLabel: other\nTitle: lamps" } } },
    JSON.stringify({ holds: w.holds }), { ...RUNNING, guard: (_l, what) => ({ ok: false, floor: "plan", why: what }) });
  expect(hook).toContain("Build on claude/x claude/y: lamps");
});
test("an install is over once its own file was seen and is gone; one whose file stays, or never was, is told", () => {
  const { w, hold, pass } = world(), at = (h: number, ...files: any[]) => { w.runs = files; return pass(h).length; };
  hold("P7", "cain", 0, "ship lamp cards"); hold("P8", "cain", 0, "ship porch"); hold("P9", "cain", 0, "ship lamp cards");   // one install, two items
  at(0.1, [0.05, "ship | lamp cards", "cse_l"], [0.06, "ship | porch", "cse_p"], [0.07, "build | porch", "cse_b"]);
  at(1, [0.06, "ship | porch", "cse_p"]);
  expect(at(5, [0.06, "ship | porch", "cse_p"])).toBe(1);
  expect(w.sent[0]).toStartWith(`${ONE}An install: Porch light timer.`);
  hold("P7", "cain", 6, "ship lamp cards");                          // taken again: the first one's file says nothing of it
  expect(at(10)).toBe(2);
});
test("a send that ran out of time may have gone: once more, then it counts as told", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "a"); w.rc = 28;
  for (let i = 0; i < 20; i++) pass(5 + i * MIN5);
  expect(w.sent).toEqual([ONE + LAMP, ONE + LAMP]);
  hold("P8", "cain", 3, "b"); pass(8);
  w.bot = false; pass(8.1); pass(8.2);                               // it surely didn't go: tried until it does
  w.bot = true;
  for (let i = 0; i < 20; i++) pass(9 + i * MIN5);
  expect(w.sent.filter((s) => s.includes("Porch"))).toHaveLength(2);
  w.raw = "{half";
  for (let i = 0; i < 40; i++) pass(11 + i * MIN5);
  expect(w.sent.filter((s) => s.includes("can't tell"))).toHaveLength(2);
});
test("two late at once are one message; more than fit: none cut off, the rest at the next pass", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "a"); hold("P9", "cain", 0, "b"); hold("P8", "cain", 0);   // the last, only held, is no job
  w.ended = [["P7", w.holds.P7]];   // ended in the log, but it still stands
  expect(pass(5)).toEqual([`**2 jobs didn't finish on time**\n- ${LAMP}\n- ${LAMP.replace("Clearer lamp cards", "a tidier shed list")}`]);
  for (let i = 100; i < 140; i++) hold(`P${i}`, "cain", 0, "a");
  for (let i = 0; i < 6; i++) pass(5 + i * MIN5);
  expect(w.sent.every((s) => s.length < 1900)).toBe(true);
  expect(w.sent.join("\n").match(/A Build job\. It may not have started/g)).toHaveLength(40);
});
test("a Build can't start on a hold not marked job, so none runs unseen", () => {
  const { w, hold } = world(), why = () => decide(run("Label: core"), JSON.stringify({ holds: w.holds }), RUNNING);
  hold("P7", "cain", 0); expect(why()).toContain('with "job" and that branch');
  hold("P7", "cain", 0, "a"); expect(why()).toBe("");
});
test("one the usage guard refused isn't late: the real hook, link and log line. Once it starts, its time runs from the start", async () => {
  const { w, hold, pass } = world(), link = linkRig().link as any, v = { ok: false as const, floor: "plan", why: "low" };
  Object.assign(link.d, { now: () => ms(1), guardHold: () => v, holdLog: (l: string) => { w.guard += l; } });
  hold("P7", "cain", 0, "a"); hold("P8", "cain", 0, "b"); w.holds.P8.branches = ["claude/x-2"];
  const post = async (label: any, what: string) => { const a = link.guardHoldFor({ label, what, kind: "build" }); return { logged: a.status === "held", why: a.why }; };
  expect(await decideWithGuard(run("Title: lamp cards"), JSON.stringify({ holds: w.holds }), RUNNING, () => v, post)).toContain("Held by the usage guard");
  expect(w.guard).toBe(logLine(new Date(ms(1)), "other", "Build on claude/x: lamp cards", v));
  expect(pass(5)).toEqual([expect.stringMatching(/^\*\*A job didn't finish on time\*\*\nA build: Porch light timer/)]);
  w.starts = [{ at: iso(6), by: "build", what: "Build on claude/x: lamp cards" }];
  w.guard += w.guard.replace(iso(1), iso(7));   // a retry refused later hides nothing
  w.runs = [6.01];
  expect(pass(9.99)).toHaveLength(1);
  expect(pass(10)[1]).toContain("A build: Clearer lamp cards. No word since 4:00 PM; due by 8:00 PM.");
});
test("one refused, then started, with words for longer than the starts are kept: told once it goes quiet", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "a"); w.holds.P7.renewed = iso(27);
  w.guard = `${iso(1)}\tother\tBuild on claude/x\tplan: low\n`; w.runs = [2];   // its start, at 2, is off the file by now
  expect(pass(30.99)).toEqual([]);
  expect(pass(31)).toEqual([expect.stringContaining("Clearer lamp cards")]);
});
test("one refused isn't late when the link won't log its title, or when it was let go and taken again within the link's ten minutes", async () => {
  const { w, hold, pass } = world(), link = linkRig().link as any, v = { ok: false as const, floor: "plan", why: "low" };
  let at = 0;
  Object.assign(link.d, { now: () => ms(at), guardHold: () => v, holdLog: (l: string) => { w.guard += l; } });
  const refuse = (h: number) => { at = h; return decideWithGuard(run("Title: lamps \u2014 and 3 more"), JSON.stringify({ holds: w.holds }), RUNNING, () => v,
    async (label: any, what: string) => { const a = link.guardHoldFor({ label, what, kind: "build" }); return { logged: a.status === "held", why: a.why }; }); };
  hold("P7", "cain", 0, "a"); await refuse(MIN5);
  expect(w.guard).toBe(logLine(new Date(ms(MIN5)), "other", "Build on claude/x", v));
  expect(pass(5)).toEqual([]);
  hold("P7", "cain", 2 * MIN5, "a"); await refuse(2.5 * MIN5);
  expect(w.guard.trim().split("\n")).toHaveLength(1);
  expect(pass(5)).toEqual([]);
  hold("P7", "cain", 3.1 * MIN5, "a");                          // past the ten minutes: it says nothing of this take
  expect(pass(5)).toHaveLength(1);
});

test("a laptop session is one line, once nothing it holds or sent had a word for most of a day", () => {
  const { w, hold, pass } = world();
  hold("P7", "laptop:a", -9); hold("P8", "laptop:a", 0); hold("P50", "laptop:a", -9); hold("P9", "laptop:b", 9);   // P50 is done
  expect(pass(22.99)).toEqual([]);
  w.spoke = 1;                                                       // a release, or a note: no hold shows it
  expect(pass(23.99)).toEqual([]);
  w.ended = [["P7", w.holds.P7]]; delete w.holds.P7;                 // the keeper ends its oldest: no news
  for (let h = 24; h < 32; h++) pass(h);
  expect(w.sent).toEqual([`${ONE}Work on your laptop: Clearer lamp cards, and 1 other thing on your list. No word since Dec 15 at 11:00 AM; due by 10:00 AM.`]);
  w.holds = {}; w.spoke = 31;
  hold("P8", "laptop:a", 31);
  expect(pass(53.99)).toHaveLength(1);
  expect(pass(54)).toHaveLength(2);     // back, then gone again
  const n = world();
  n.hold("P50", "laptop:a", 0);
  expect(n.pass(30)).toEqual([]);       // all it holds is done
});
test("time the record keeper itself was down isn't counted, as the keeper counts it, and the time shown says so", () => {
  const { w, hold, pass } = world();
  hold("P7", "laptop:a", 0); w.downtime = [[iso(1), iso(11)]];
  expect(pass(32.99)).toEqual([]);
  expect(pass(33)[0]).toEndWith("No word since Dec 15 at 10:00 AM; due by 7:00 PM.");
  const down = [[5, 7], [1, 2], [22, 30]].map(([a, b]) => [iso(a), iso(b)] as [string, string]);
  for (const n of [4, 19.5, 24]) expect(idleMs({ renewed: iso(0) } as any, new Date(dueAt(T0, n * H, down)), down)).toBe(n * H);
});
test("the App off across the 23rd and 24th hour: the real keeper keeps the hold. Ended by him later, it is read back from his log", () => {
  const r = recordRig(), at = (h: number) => real({ RECORD_HOLDS: r.cfg.holds!, RECORD_DIR: r.cfg.dir }, hrs(h).getTime());
  r.inbox(["1.json", { id: "lap-take-1", from: A, ops: [{ op: "take", item: "P33", for: "x" }] }]);
  cycle(r.cfg);
  const git = (...a: string[]) => { const x = Bun.spawnSync(["git", "-C", r.cfg.dir, "-c", "user.name=x", "-c", "user.email=x@example.com", ...a], { env: { ...process.env, GIT_COMMITTER_DATE: hrs(1.7).toISOString() } }); return x.stdout.toString(); };
  const subject = git("log", "-1", `--grep=, from ${A})`, "--fixed-strings", "--format=%s").trim();
  r.running(hrs(22.9)); cycle(r.cfg);
  r.at(hrs(30)); cycle(r.cfg);
  expect(Object.keys(r.kept().holds)).toEqual(["P33"]);
  expect(at(30)).toEqual([]);
  const said = [["say", expect.stringContaining("Work on your laptop")]];
  expect(at(30.2)).toEqual(said);
  r.running(hrs(31.5)); cycle(r.cfg);
  expect(r.kept().holds).toEqual({});
  expect(at(31.6)).toEqual(said);
  git("commit", "--allow-empty", "-q", "-m", subject);              // the keeper's own words for a request of its, at hour 1.7
  expect(at(31.6)).toEqual([]);
  expect(at(31.9)).toEqual(said);   // 23 hours, and the 7.1 the App was off
}, 60_000);

test("the nightly check: a missed night once, then only for a new missed stretch; never run: counted from the first look", () => {
  const { w, pass } = world();
  w.night = 0;
  expect(pass(30)).toEqual([]);
  for (let i = 31; i < 90; i++) pass(i);
  expect(w.sent).toEqual([`${ONE}The nightly check of your open list. No run since Dec 15 at 10:00 AM; due by 4:00 PM.`]);
  w.night = 90;
  expect(pass(91)).toHaveLength(1);
  expect(pass(121)).toHaveLength(2);
  const n = world();
  n.w.night = null; n.pass(0);
  expect(n.pass(31)).toEqual([`${ONE}The nightly check of your open list. No run on record yet; due by 4:00 PM.`]);
});
test("a clock change moves no due time, and the words follow the clock", () => {
  const { hold, pass } = world(), sat = (Date.parse("2027-03-14T05:00:00Z") - T0) / H;   // midnight; clocks jump at 2 AM
  hold("P7", "cain", sat, "a");
  expect(pass(sat + 3.99)).toEqual([]);
  expect(pass(sat + 4)[0]).toContain("No word since 12:00 AM; due by 5:00 AM.");
});

const job = (id: string, o: any = {}) => ({ id, site: "shop.example.com", action: "read_orders", created: iso(1), expires: iso(20), attempt: "a1", state: "failed", lease_until: null, ...o });
test("a PC job that began and failed, or whose PC went away, is said once; done, waiting, never begun or old ones aren't", () => {
  const { w, pass } = world();
  w.pc = [job("j-5", { state: "claimed", lease_until: iso(1) }), job("j-1", { state: "done" }), job("j-2", { state: "pending", attempt: null }), job("j-3", { attempt: null }), job("j-4", { created: iso(-80), expires: iso(-72) })];
  expect(pass(1)).toEqual([]);
  expect(pass(2)).toEqual([`${ONE}A PC job, to read orders on shop.example.com. It started, and nothing says it finished.`]);
  w.pc[0] = job("j-5");   // closed by the keeper: the same job
  expect(pass(3)).toHaveLength(1);
  w.pc.push(job("j-6"));
  expect(pass(4)[1]).toContain("It started, then failed.");
});
test("a queue that can't be read is said once after an hour, never read as empty, and what failed meanwhile is still told", () => {
  const { w, pass } = world();
  w.pc = "missing"; pass(0); expect(pass(5)).toEqual([]);   // no queue was ever set up
  w.pc = [job("j-1", { state: "claimed", lease_until: iso(99) })]; pass(6);
  w.pc = "missing"; pass(7); expect(pass(7.9)).toEqual([]);
  for (const x of ["{}", null, "{half"]) { w.pc = [x]; pass(8); }
  expect(w.sent).toEqual(["**Cain can't tell if a job is late**\nCain hasn't been able to read the list of jobs for your PC since 5:00 PM. A job that doesn't finish won't be named here until it can."]);
  w.pc = [job("j-1")];
  expect(pass(64)[1]).toContain("A PC job, to read orders");   // its day passed while it couldn't be read
});

for (const [name, set] of [["unreadable", { raw: "{half" }], ["no longer moving", { alive: 0 }], ["without its open list", { pending: "## Open\n\nNothing open.\n" }]] as const)
  test(`a record ${name}: said once, nothing judged from it or forgotten meanwhile, and judged again once it's back`, () => {
    const { w, hold, pass } = world(), back = { raw: null, alive: null, pending: null };
    hold("P7", "cain", 0, "a"); Object.assign(w, set);
    expect(pass(5)).toEqual([]);
    for (let i = 0; i < 30; i++) pass(6 + i * MIN5);
    expect(w.sent).toEqual(["**Cain can't tell if a job is late**\nCain hasn't been able to read your list since 3:00 PM. A job that doesn't finish won't be named here until it can."]);
    Object.assign(w, back);
    expect(pass(9)[1]).toContain("Clearer lamp cards");
    Object.assign(w, set);
    for (let i = 1; i < 10; i++) pass(9 + i * 24);
    Object.assign(w, back);
    expect(pass(250).filter((s) => s.includes("lamp cards"))).toHaveLength(1);
  });
test("his files of running jobs can't be read: said once, no Build or install judged meanwhile, the laptop still is", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "a"); hold("P8", "cain", 0, "ship b"); hold("P9", "laptop:a", -20); w.runs = null;
  for (let i = 0; i < 40; i++) pass(5 + i * MIN5);
  expect(w.sent).toEqual([expect.stringContaining("Work on your laptop"), "**Cain can't tell if a job is late**\nCain hasn't been able to read his list of jobs still running since 3:00 PM. A job that doesn't finish won't be named here until it can."]);
  w.runs = [0.1, [0.1, "ship | b"]];
  expect(pass(9)[2]).toStartWith("**2 jobs");
});
test("a message his bot didn't take: worked out again, without what finished, with what the keeper ended; no place for the mark: nothing goes out", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "a"); hold("P8", "cain", 0, "a");
  w.runs = [0.1, 0.2]; w.pc = [job("j-1", { state: "claimed", lease_until: iso(0) })];
  w.bot = false; pass(5);
  w.pc = [job("j-1", { state: "done" })]; w.ended = [["P8", w.holds.P8]]; w.holds = {};
  w.bot = true; w.disk = false;
  expect(() => pass(24.1)).toThrow("ENOSPC");
  expect(w.sent).toEqual([]);
  w.disk = true; pass(24.2);
  expect(pass(24.3)).toEqual([expect.stringMatching(/job didn't.*\nA build: Porch light timer/)]);
});

test("Cain's own instructions give the same hours", () => {
  expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/CLAUDE.md"), "utf8").replace(/\s+/g, " ")).toContain(`told of a Build with no word for ${BUILD_H} hours and an install for ${SHIP_H}: when one ends, delete its /data/jobs file`);
});
test("fix 1: a job is named only by its line on his site, never by the open list's text; without one, in general words", () => {
  const { w, hold, pass } = world();
  hold("P9", "cain", 0, "a"); hold("P100", "cain", 0, "ship b"); w.holds.P100.branches = [];
  w.surface = SURFACE.replace("a tidier shed list", "x".repeat(61));   // too long for his site: the exporter skips it
  const said = pass(5).join("");
  expect(said).toContain("- A Build job. It may not have started.");
  expect(said).toContain("- An install. No word");
  expect(said).not.toMatch(/shed|pull request|rest of it|xxx/);
  const titles = (t: string) => [...siteTitles(t, ms(0))];
  expect(titles(SURFACE + line("P9", "again"))).toEqual([["P7", "Clearer lamp cards"], ["P8", "Porch light timer"]]);   // two lines: which one can't be told
  expect(titles(SURFACE.replace("| Porch light timer |", "| Porch light timer #private |"))).toEqual([["P7", "Clearer lamp cards"], ["P9", "a tidier shed list"]]);
  expect(titles("| Id | Title |\n|---|---|\n| P7 | Lamps |\n")).toEqual([]);
});
test("fix 3: a refusal counts with no start counts yet, by any branch of the hold; with counts that can't be read, no Build is judged", () => {
  const { w, hold, pass } = world();
  hold("P7", "cain", 0, "a"); w.holds.P7.branches = ["claude/x-2"]; hold("P8", "cain", 0, "b"); w.holds.P8.branches = ["claude/y"];
  w.starts = null; w.guard = `${iso(1)}\tother\tBuild on claude/x claude/x-2: lamps\tplan: low\n`;
  expect(pass(5)).toEqual([`${ONE}A build: Porch light timer. It may not have started. No word since 10:00 AM; due by 2:00 PM.`]);   // P7 refused, P8 not
  for (const bad of [UNREADABLE, "{half", JSON.stringify({ starts: "none" })]) {
    const n = world();
    n.hold("P7", "cain", 0, "a"); n.w.starts = bad;
    for (let i = 0; i < 20; i++) n.pass(5 + i * MIN5);
    expect(n.w.sent).toEqual([expect.stringContaining("Cain hasn't been able to read his list of jobs still running since 3:00 PM.")]);
  }
  const g = world();
  g.hold("P7", "cain", 0, "a"); g.w.guard = UNREADABLE;
  expect(g.pass(5)).toEqual([]);
});
test("fix 6: the record's history unreadable: no laptop session or ended hold judged, nothing forgotten, said once", () => {
  const { w, hold, pass } = world();
  hold("P7", "laptop:a", 0); w.spoke = UNREADABLE;
  for (let i = 0; i < 20; i++) pass(30 + i * MIN5);
  expect(w.sent).toEqual([expect.stringContaining("Cain hasn't been able to read your list's history since 4:00 PM.")]);
  const n = world();
  n.hold("P8", "cain", 0, "b"); const was = n.w.holds.P8; n.w.holds = {}; n.w.ended = UNREADABLE;   // ended by the keeper, his log unread
  expect(n.pass(5)).toEqual([]);
  n.w.ended = [["P8", was]];
  expect(n.pass(5.1)).toEqual([expect.stringContaining("A build: Porch light timer")]);
  const c = world();
  c.w.night = UNREADABLE;
  for (let i = 0; i < 40; i++) c.pass(31 + i);
  expect(c.w.sent).toEqual([expect.stringContaining("the nightly check's last run")]);
});
test("fix 6: a PC queue with any file it can't read tells nothing from the rest", () => {
  const { w, pass } = world();
  pass(0);
  w.pc = [job("j-1"), "{half"];
  expect(pass(2)).toEqual([]);
  w.pc = [job("j-1")];
  expect(pass(2.1)).toEqual([expect.stringContaining("It started, then failed")]);
});
test("fix 7: a note of what was told that can't be read is never written over; nothing goes out, said once", () => {
  for (const bad of [UNREADABLE, "{half", "{}"]) {
    const { w, hold, pass } = world();
    hold("P7", "cain", 0, "a"); w.kept = bad;
    for (let i = 0; i < 5; i++) pass(5 + i);
    expect([w.sent, w.kept, w.bad]).toEqual([[BAD_KEPT], bad, true]);
    w.kept = null;                                                   // gone: a fresh start
    expect(pass(10)).toEqual([BAD_KEPT, ONE + LAMP]);
    expect(w.bad).toBe(false);
  }
  const { w, pass } = world();
  w.kept = "{half"; w.bot = false; pass(1); w.bot = true;
  expect(pass(2)).toEqual([BAD_KEPT]);                               // not said yet: said once it goes
});
test("fix 8: a failed PC job no one was told of stays to be told however old; jobs from before this first ran never are", () => {
  const { w, pass } = world();
  w.pc = [job("j-1", { state: "pending", attempt: null, created: iso(0.5) })];
  pass(0);
  w.pc = [job("j-1", { created: iso(0.5), expires: iso(1) }), job("j-0", { created: iso(-1), expires: iso(1) })];
  w.pc[0].state = "failed";
  w.bot = false; pass(100); w.bot = true;
  expect(pass(200)).toEqual([`${ONE}A PC job, to read orders on shop.example.com. It started, then failed.`]);
  expect(w.sent).toHaveLength(1);
});
test("fix 9: an open list with nothing open is read, and the nightly check judged", () => {
  const { w, pass } = world();
  w.open = []; w.night = 0;
  for (let i = 0; i < 6; i++) pass(29 + i * 0.5);
  expect(w.sent).toEqual([`${ONE}The nightly check of your open list. No run since Dec 15 at 10:00 AM; due by 4:00 PM.`]);
});
test("the probe reads the real files, says it through notice.sh say, and keeps the mark", () => {
  const d = mkdtempSync(join(tmpdir(), "late-")), file = (n: string, t: string) => { writeFileSync(join(d, n), t); return join(d, n); };
  for (const n of ["state", "jobs", "cloud"]) mkdirSync(join(d, n));
  for (const a of [["init", "-q"], ["-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-q", "--allow-empty", "-m", "x"]]) Bun.spawnSync(["git", "-C", d, ...a]);   // the record's history
  const { w, hold } = world();
  hold("P7", "cain", 0, "a"); hold("P8", "cain", 0, "a"); w.holds.P8.branches = ["claude/b"];
  hold("P9", "cain", 0, "a"); w.holds.P9.branches = ["claude/c"];
  file("state/surface.md", SURFACE); file("state/PENDING.md", pending(["P7", "P8", "P9"]));
  file("guard.1", `${iso(1)}\tother\tBuild on claude/b\tplan: low\n`);   // refused, in the log's older half
  const env = (starts: any[]) => ({ RECORD_HOLDS: file("holds", JSON.stringify({ alive: iso(5), holds: w.holds })), RECORD_DIR: d, PC_JOBS_DIR: d, REVIEW_GUARD_LOG: join(d, "guard"), JOBS_DIR: join(d, "cloud"),
    OTHER_STARTS: file("st", JSON.stringify({ starts })) });
  const said = real(env([{ at: iso(0), what: "Build on claude/c" }]), ms(5));   // P9 started, its file never seen
  expect(said).toEqual([["say", `**2 jobs didn't finish on time**\n- ${LAMP}\n- A build: a tidier shed list. No word since 10:00 AM; due by 2:00 PM.`]]);
  // P9's file stays, P8's is seen and then gone: P9 is told, P8 never.
  delete w.holds.P7; w.holds.P8.branches = ["claude/d"]; w.holds.P8.job = "porch"; w.holds.P9.job = "shed list";
  const starts = [{ at: iso(0), what: "Build on claude/c" }, { at: iso(1), what: "Build on claude/d" }], note = mkdtempSync(join(tmpdir(), "late-"));
  mkdirSync(join(d, "cloud/cse_dir"));
  file("cloud/cse_x", "build | shed list\nmore\n"); utimesSync(join(d, "cloud/cse_x"), ms(0.1) / 1000, ms(0.1) / 1000);
  file("cloud/cse_y", "build | porch\n"); utimesSync(join(d, "cloud/cse_y"), ms(1.1) / 1000, ms(1.1) / 1000);
  expect(real(env(starts), ms(4.5), note)).toEqual([["say", expect.stringContaining("A build: a tidier shed list. No word since 10:00 AM")]]);
  rmSync(join(d, "cloud/cse_y"));
  expect(real(env(starts), ms(5.5), note)).toEqual([]);
  // A note of what was told that doesn't parse: said once, and left as it is.
  const bad = mkdtempSync(join(tmpdir(), "late-"));
  writeFileSync(join(bad, "late-jobs.json"), "{half");
  expect(real(env(starts), ms(6), bad)).toEqual([["say", BAD_KEPT]]);
  expect([readFileSync(join(bad, "late-jobs.json"), "utf8"), existsSync(join(bad, "late-jobs.bad-told"))]).toEqual(["{half", true]);
  expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/probe/main.ts"), "utf8")).toMatch(/for \(;;\) \{[^]*?try \{ lateJobs\(p, tz\); \}[^]*?await Bun\.sleep\(PASS_EVERY_S/);
});
test("fix 6: a file of a running job that can't be read, or a record with no history: nothing judged from them", () => {
  const d = mkdtempSync(join(tmpdir(), "late-"));
  for (const n of ["state", "cloud"]) mkdirSync(join(d, n));
  writeFileSync(join(d, "state/PENDING.md"), pending(["P7"]));
  writeFileSync(join(d, "state/surface.md"), SURFACE);
  const { w, hold } = world();
  hold("P7", "cain", 0, "a");
  const server = Bun.listen({ unix: join(d, "cloud/cse_s"), socket: { data() {} } });   // opening it fails: not a file that is gone
  try {
    const env = { RECORD_HOLDS: join(d, "holds"), RECORD_DIR: d, JOBS_DIR: join(d, "cloud"), OTHER_STARTS: join(d, "none"), REVIEW_GUARD_LOG: join(d, "guard") };
    writeFileSync(env.RECORD_HOLDS, JSON.stringify({ alive: iso(5), holds: w.holds }));
    expect(real(env, ms(5))).toEqual([]);
    server.stop(true); rmSync(join(d, "cloud/cse_s"), { force: true });
    expect(real(env, ms(5))).toEqual([["say", ONE + LAMP]]);
  } finally { server.stop(true); }
});

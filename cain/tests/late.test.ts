// Jobs that didn't finish: one push a job, in plain words (probe/late.ts). Every name and value is made up.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BAD_KEPT, dueAt, latePass, siteTitles, UNREADABLE } from "../rootfs/opt/cain/probe/late";
import { lateJobs, paths } from "../rootfs/opt/cain/probe/main";
import { TEST_MODE_VAR } from "../rootfs/opt/cain/capfiles";
import { idleMs } from "../rootfs/opt/cain/record/core";
import { cycle } from "../rootfs/opt/cain/record/main";
import { A, hrs, rig as recordRig } from "./rig";

const H = 3_600_000, T0 = Date.parse("2026-12-15T15:00:00Z"), MIN5 = 1 / 12;   // 10:00 AM in New York; times below are hours after it
const ms = (h: number) => T0 + h * H, iso = (h: number) => new Date(ms(h)).toISOString();
const line = (id: string, title: string, more = "") => `| ${id} | dock | app | ${title} | Being built. |  | It shows on his site. | cain |  |  |${more}\n`;
const SURFACE = `| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|---|---|---|---|---|---|---|---|---|---|\n${line("P7", "Clearer lamp cards")}${line("P8", "Porch light timer")}${line("P9", "a tidier shed list")}`;
const pending = (ids: string[]) => `## Open\n\n| ID | Item | Who |\n|---|---|---|\n${ids.map((id) => `| ${id} | ${id === "P9" ? "Build: a tidier shed list (pull request 12, P7): the rest of it" : id} | Laptop |\n`).join("")}`;
const ONE = "**A job didn't finish on time**\n", LAMP = "Work on your laptop: Clearer lamp cards. No word since Dec 14 at 2:00 PM; due by 1:00 PM.";

// night: the nightly check's last run (undefined: just now; null: never). Any source set to UNREADABLE is there and can't be read.
function world() {
  const w = { holds: {} as Record<string, any>, downtime: [] as any[], alive: null as number | null, raw: null as string | null, bot: true, disk: true,
    kept: null as any, bad: false, night: undefined as any, ended: [] as any, sent: [] as string[],
    open: ["P7", "P8", "P9", ...Array.from({ length: 40 }, (_, i) => `P${100 + i}`)], spoke: 0 as any, rc: 0,
    surface: SURFACE as any, pending: null as any };
  const hold = (id: string, holder: string, at: number) => { w.holds[id] = { holder, for: "x", branches: [`claude/${id.toLowerCase()}`], taken: iso(at), renewed: iso(at) }; };
  const pass = (at: number) => {
    latePass({ now: ms(at), tz: "America/New_York",
      ended: () => w.ended, spoke: () => w.spoke === UNREADABLE ? UNREADABLE : w.spoke && ms(w.spoke),
      kept: () => w.kept, keep: (t) => { if (!w.disk) throw new Error("ENOSPC"); w.kept = t; },
      badTold: () => w.bad, tellBad: (on) => { w.bad = on; },
      say: (t) => { if (w.bot) w.sent.push(t); return w.bot ? w.rc : 1; },
      read: (f) => ({ holds: w.raw ?? JSON.stringify({ holds: w.holds, downtime: w.downtime, alive: iso(w.alive ?? at) }),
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

test("a send that ran out of time may have gone: once more, then it counts as told", () => {
  const { w, hold, pass } = world();
  hold("P7", "laptop:a", -20); w.rc = 28;
  for (let i = 0; i < 20; i++) pass(5 + i * MIN5);
  expect(w.sent).toEqual([ONE + LAMP, ONE + LAMP]);
  hold("P8", "laptop:b", -17); pass(8);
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
  hold("P7", "laptop:a", -20); hold("P9", "laptop:b", -20);
  w.ended = [["P7", w.holds.P7]];   // ended in the log, but it still stands
  expect(pass(5)).toEqual([`**2 jobs didn't finish on time**\n- ${LAMP}\n- ${LAMP.replace("Clearer lamp cards", "a tidier shed list")}`]);
  for (let i = 100; i < 140; i++) hold(`P${i}`, `laptop:${i}`, -20);
  for (let i = 0; i < 6; i++) pass(5 + i * MIN5);
  expect(w.sent.every((s) => s.length < 1900)).toBe(true);
  expect(w.sent.join("\n").match(/Work on your laptop\. No word/g)).toHaveLength(40);
});
test("round 2, 9: the record unreadable with a told job kept: no throw, the warning said, the job not told again", () => {
  const { w, hold, pass } = world();
  hold("P7", "laptop:a", -20); pass(5);
  w.raw = "{half";
  for (let i = 0; i < 20; i++) expect(() => pass(200 + i * MIN5)).not.toThrow();
  expect(w.sent[1]).toContain("Cain hasn't been able to read your list since");
  w.raw = null;
  expect(pass(202)).toHaveLength(2);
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
  hold("P7", "laptop:a", sat);
  expect(pass(sat + 22.99)).toEqual([]);
  expect(pass(sat + 23)[0]).toContain("No word since Mar 14 at 12:00 AM; due by 12:00 AM.");
});

for (const [name, set] of [["unreadable", { raw: "{half" }], ["no longer moving", { alive: 0 }], ["without its open list", { pending: "## Open\n\nNothing open.\n" }]] as const)
  test(`a record ${name}: said once, nothing judged from it or forgotten meanwhile, and judged again once it's back`, () => {
    const { w, hold, pass } = world(), back = { raw: null, alive: null, pending: null };
    hold("P7", "laptop:a", -20); Object.assign(w, set);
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
test("a message his bot didn't take: worked out again, without what finished, with what the keeper ended; no place for the mark: nothing goes out", () => {
  const { w, hold, pass } = world();
  hold("P7", "laptop:a", -20); hold("P8", "laptop:b", -20);
  w.bot = false; pass(5);
  w.ended = [["P8", w.holds.P8]]; w.holds = {};
  w.bot = true; w.disk = false;
  expect(() => pass(24.1)).toThrow("ENOSPC");
  expect(w.sent).toEqual([]);
  w.disk = true; pass(24.2);
  expect(pass(24.3)).toEqual([expect.stringMatching(/job didn't.*\nWork on your laptop: Porch light timer/)]);
});

test("fix 1: a job is named only by its line on his site, never by the open list's text; without one, in general words", () => {
  const { w, hold, pass } = world();
  hold("P9", "laptop:a", -20); hold("P100", "laptop:b", -20);
  w.surface = SURFACE.replace("a tidier shed list", "x".repeat(61));   // too long for his site: the exporter skips it
  const said = pass(5).join("");
  expect(said.match(/- Work on your laptop\. No word/g)).toHaveLength(2);
  expect(said).not.toMatch(/shed|pull request|rest of it|xxx/);
  const titles = (t: string) => [...siteTitles(t, ms(0))];
  expect(titles(SURFACE + line("P9", "again"))).toEqual([["P7", "Clearer lamp cards"], ["P8", "Porch light timer"]]);   // two lines: which one can't be told
  expect(titles(SURFACE.replace("| Porch light timer |", "| Porch light timer #private |"))).toEqual([["P7", "Clearer lamp cards"], ["P9", "a tidier shed list"]]);
  expect(titles("| Id | Title |\n|---|---|\n| P7 | Lamps |\n")).toEqual([]);
});
test("fix 6: the record's history unreadable: no laptop session or ended hold judged, nothing forgotten, said once", () => {
  const { w, hold, pass } = world();
  hold("P7", "laptop:a", 0); w.spoke = UNREADABLE;
  for (let i = 0; i < 20; i++) pass(30 + i * MIN5);
  expect(w.sent).toEqual([expect.stringContaining("Cain hasn't been able to read your list's history since 4:00 PM.")]);
  const c = world();
  c.w.night = UNREADABLE;
  for (let i = 0; i < 40; i++) c.pass(31 + i);
  expect(c.w.sent).toEqual([expect.stringContaining("the nightly check's last run")]);
});
test("fix 7: a note of what was told that can't be read is never written over; nothing goes out, said once", () => {
  for (const bad of [UNREADABLE, "{half", "{}", '{"told":{},"files":[]}', '{"told":{"a":"1"}}', '{"told":{},"pcFrom":1}', '{"told":{},"files":{"c":{"first":1,"owners":[2]}}}',
    '{"told":{},"files":{"c":{"owners":["k"]}}}', '{"told":{},"record":{"since":1,"told":false}}', '{"told":{},"__proto__":{}}', '{"told":{"a":1e999}}']) {
    const { w, hold, pass } = world();
    hold("P7", "laptop:a", -20); w.kept = bad;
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
test("fix 9: an open list with nothing open is read, and the nightly check judged", () => {
  const { w, pass } = world();
  w.open = []; w.night = 0;
  for (let i = 0; i < 6; i++) pass(29 + i * 0.5);
  expect(w.sent).toEqual([`${ONE}The nightly check of your open list. No run since Dec 15 at 10:00 AM; due by 4:00 PM.`]);
});
test("the probe reads the real files, says it through notice.sh say, and keeps the mark", () => {
  const d = mkdtempSync(join(tmpdir(), "late-")), file = (n: string, t: string) => { writeFileSync(join(d, n), t); return join(d, n); };
  for (const n of ["state", "jobs"]) mkdirSync(join(d, n));
  for (const a of [["init", "-q"], ["-c", "user.name=x", "-c", "user.email=x@example.com", "commit", "-q", "--allow-empty", "-m", "x"]]) Bun.spawnSync(["git", "-C", d, ...a]);   // the record's history
  const { w, hold } = world();
  hold("P7", "laptop:a", -20); hold("P9", "laptop:b", -20);
  file("state/surface.md", SURFACE); file("state/PENDING.md", pending(["P7", "P8", "P9"]));
  // A PC job that failed is left to the PC job keeper's own notices (round 2, 8, narrowed).
  file("jobs/j-1.json", JSON.stringify({ id: "j-1", site: "shop.example.com", action: "read_orders", created: iso(1), expires: iso(20), attempt: "a1", state: "failed", lease_until: null }));
  const env = { RECORD_HOLDS: file("holds", JSON.stringify({ alive: iso(5), holds: w.holds })), RECORD_DIR: d, PC_JOBS_DIR: d, REVIEW_GUARD_LOG: join(d, "guard") };
  expect(real(env, ms(5))).toEqual([["say", `**2 jobs didn't finish on time**\n- ${LAMP}\n- ${LAMP.replace("Clearer lamp cards", "a tidier shed list")}`]]);
  // A note of what was told that doesn't parse: said once, and left as it is.
  const bad = mkdtempSync(join(tmpdir(), "late-"));
  writeFileSync(join(bad, "late-jobs.json"), "{half");
  expect(real(env, ms(6), bad)).toEqual([["say", BAD_KEPT]]);
  expect([readFileSync(join(bad, "late-jobs.json"), "utf8"), existsSync(join(bad, "late-jobs.bad-told"))]).toEqual(["{half", true]);
  expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/probe/main.ts"), "utf8")).toMatch(/for \(;;\) \{[^]*?try \{ lateJobs\(p, tz\); \}[^]*?await Bun\.sleep\(PASS_EVERY_S/);
});
test("round 2, 4: a hold the keeper ended that his history can't give back makes the history unreadable, never empty", () => {
  for (const before of ["{half", JSON.stringify({ P8: { holder: "cain" } }), JSON.stringify({ P8: { holder: "cain", for: "x", branches: [], job: "b", taken: iso(0), renewed: iso(0) } })]) {
    const d = mkdtempSync(join(tmpdir(), "late-")), git = (...a: string[]) => Bun.spawnSync(["git", "-C", d, "-c", "user.name=x", "-c", "user.email=x@example.com", ...a], { env: { ...process.env, GIT_COMMITTER_DATE: iso(1) } });
    mkdirSync(join(d, "state"));
    writeFileSync(join(d, "state/PENDING.md"), pending(["P7"])); writeFileSync(join(d, "state/surface.md"), SURFACE); writeFileSync(join(d, "state/holds.json"), before);
    git("init", "-q"); git("add", "-A"); git("commit", "-q", "-m", "x");
    git("commit", "-q", "--allow-empty", "-m", "Holds: P8 (cain) ended after a day without a word from the holder");
    const { w, hold } = world();
    hold("P7", "laptop:a", -20);
    writeFileSync(join(d, "holds"), JSON.stringify({ alive: iso(5), holds: w.holds }));
    const said = real({ RECORD_HOLDS: join(d, "holds"), RECORD_DIR: d }, ms(5));
    expect(said).toEqual(before.includes("renewed") ? [["say", ONE + LAMP]] : []);
  }
});

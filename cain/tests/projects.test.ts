// The project picker (projects.ts, Cain 0.35.7): which project is due, worked out from files. All names are invented.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { askedToday, line, openItems, parse, read, siteLines, type World } from "../rootfs/opt/cain/projects.ts";

const OPT = join(import.meta.dir, "../rootfs/opt/cain");
const DAY = "2026-03-10";
const file = (o: Record<string, string> = {}) => {
  const f: Record<string, string> = { id: "x", row: "P70", goal: '"build a kite: a big one"', next_step: "Compare three kite kits",
    next_by: DAY, waits_on: "nothing", sources: "\n  - a page, 2026-03-01", last_turn: "2026-03-08", ...o };
  return `---\n${Object.entries(f).filter(([, v]) => v !== "-").map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n## Turns\n`;
};
const world = (files: Record<string, string | null>, o: Partial<World> = {}): World => ({ day: DAY,
  files: Object.entries(files).map(([name, text]) => ({ name, text })), open: ["P70", "P71", "P72", "P73"], site: new Map(),
  held: new Set(), offers: [], low: null, asked: false, ...o });
const site = (id: string, status: string, area = "home", move = "cain") => new Map([[id, { id, area, move, status }]]);

describe("what is due", () => {
  test("one due: named with its file, its date and the one question allowed", () => {
    const r = line(world({ kite: file() }));
    expect(r.offer).toBe("kite");
    expect(r.words).toStartWith(`Project turn: one step on kite (projects/kite/project.md, due ${DAY}). Read /opt/cain/project-turn.md`);
    expect(r.words).toContain("one question to him from it at most");
    expect(r.words).not.toContain("kits");                       // never the file's own words
  });
  test("none due: no project named; an open goal with no file is offered a start instead", () => {
    const w = world({ kite: file({ next_by: "2026-03-12" }) });
    const r = line(w);
    expect(r.offer).toBe("-");
    expect(r.words).toContain("none is due");
    expect(r.words).toMatch(/P7[123]/); expect(r.words).not.toContain("P70");
    expect(line({ ...w, open: ["P70"] })).toEqual({ words: "", offer: "-" });
  });
  test("many due: the oldest date first, one at a time, two a day", () => {
    const f = { a: file({ row: "P71" }), b: file({ row: "P72", next_by: "2026-03-05" }), c: file({ next_by: "2026-03-07" }) };
    expect(line(world(f)).offer).toBe("b");
    expect(line(world({ ...f, b: file({ row: "P72", last_turn: DAY, next_by: "2026-03-11" }) })).offer).toBe("c");
    const two = line(world({ ...f, b: file({ row: "P72", last_turn: DAY }), c: file({ last_turn: DAY }) }));
    expect(two).toEqual({ words: "", offer: "-" });
  });
  test("already moved today: not again, even with its next date today", () => {
    expect(line(world({ kite: file({ last_turn: DAY }) }))).toEqual({ words: "", offer: "-" });
  });
  test("a broken file and one with no date are named with why and still come up", () => {
    for (const bad of [null, "", "just words", "---\nrow: P70\n", file({ goal: "-" })]) {
      const r = line(world({ kite: bad }));
      expect(r.words).toContain("Project files to fix first: kite ("); expect(r.offer).toBe("kite");
    }
    for (const d of ["-", "soon", "2026-02-31", "2026-3-9"]) {
      const r = line(world({ kite: file({ next_by: d }) }));
      expect(r.words).toContain("kite (next_by is no date)"); expect(r.offer).toBe("kite");
    }
    expect(line(world({ kite: file({ last_turn: "2026-03-11" }) })).words).toContain("last_turn is in the future");
    expect(line(world({ kite: file({ row: "P99" }) })).words).toContain("P99 is not in the open list");
    // One broken file never hides a good one that is older.
    expect(line(world({ bad: "x", kite: file({ next_by: "2026-03-09" }) })).offer).toBe("kite");
  });
  test("waits on him: left alone until its date, then his answer is looked for first", () => {
    const f = (d: string) => ({ kite: file({ waits_on: "him, since 2026-03-08", next_by: d }) });
    expect(line(world(f("2026-04-20"), { open: ["P70"] })).words).toBe("");
    const r = line(world(f(DAY)));
    expect(r.offer).toBe("kite"); expect(r.words).toContain("look for the answer first");
  });
  test("a far date with nothing waited on comes up within the week", () => {
    expect(line(world({ kite: file({ next_by: "2026-09-01", last_turn: "2026-03-03" }) })).offer).toBe("kite");
    expect(line(world({ kite: file({ next_by: "2026-09-01", last_turn: "2026-03-04" }) })).offer).toBe("-");
  });
  test("a turn cut short comes up again, and one never done goes behind the others", () => {
    const f = { a: file({ row: "P71", next_by: "2026-03-08" }), b: file({ row: "P72", next_by: "2026-03-09" }) };
    const one = line(world(f, { offers: [{ day: DAY, name: "a" }] }));
    expect(one.offer).toBe("a"); expect(one.words).toContain("offered 1 time with no turn written");
    const offers = [{ day: "2026-03-09", name: "a" }, { day: DAY, name: "a" }];
    expect(line(world(f, { offers })).offer).toBe("b");
    // Offers from before its last turn don't count.
    expect(line(world(f, { offers: offers.map((o) => ({ ...o, day: "2026-03-07" })) })).offer).toBe("a");
  });
  test("held by another session or done: not picked", () => {
    expect(line(world({ kite: file() }, { held: new Set(["P70"]), open: ["P70"] })).offer).toBe("-");
    expect(line(world({ kite: file({ done: "2026-03-09" }) }, { open: [] }))).toEqual({ words: "", offer: "-" });
  });
});

describe("overdue, questions, usage", () => {
  test("a project past its date is told until his site says so, also while usage is low", () => {
    const f = { kite: file({ next_by: "2026-03-07" }) };
    const r = line(world(f, { low: "the plan has 6% of the week's allowance left" }));
    expect(r.offer).toBe("-");
    expect(r.words).toContain("not shown so on his site: kite (P70, since 2026-03-07)");
    expect(r.words).toContain("Project turn: none now, the plan has 6%");
    expect(line(world(f, { site: site("P70", "Overdue since Mar 7: kits not compared yet.") })).words).not.toContain("on his site");
    expect(line(world({ kite: file({ next_by: "2026-03-12" }) }, { site: site("P70", "Overdue since Mar 7: x") })).words)
      .toContain("No longer overdue, though his site says so: kite.");
  });
  test("no question when he has one today, or when that can't be told", () => {
    expect(line(world({ kite: file() }, { asked: true })).words).toContain("no question to him from it today (he has one already)");
    expect(line(world({ kite: file() }, { asked: null })).words).toContain("can't be told");
    const now = Date.parse("2026-03-10T17:00:00Z"), tz = "America/New_York";
    const at = (cards: object[], written_at = now) => askedToday(JSON.stringify({ written_at, cards }), DAY, tz, now);
    expect(at([{ kind: "ask", posted: now - 3_600_000 }])).toBe(true);
    expect(at([{ kind: "ask", posted: now - 86_400_000 }, { kind: "ship", posted: now }])).toBe(false);
    expect(at([{ kind: "ask", posted: now - 86_400_000, live: true }])).toBe(true);
    expect(at([], now - 600_000)).toBe(null);
    expect(askedToday(null, DAY, tz, now)).toBe(null); expect(askedToday("{", DAY, tz, now)).toBe(null);
  });
});

describe("from real files", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));
  const PENDING = "# Pending\n\n| P00 | an example |\n\n## Open\n\n| ID | Item | Who |\n|---|---|---|\n| P70 | Kite | Cain |\n| P71 | Tidy the App | Cain |\n\n## Done\n\n| P60 | Old | x |\n";
  const SITE = "| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|---|---|---|---|---|---|---|---|---|---|\n| P70 | home |  | Kite | Not started. |  | x | cain |  |  |\n| P71 | dock |  | App | y |  | x | cain |  |  |\n";
  const disk = () => {
    const dir = mkdtempSync(join(tmpdir(), "projects-")); dirs.push(dir);
    const put = (p: string, t: string) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), t); };
    put("projects/notes/README.md", "x"); put("state/PENDING.md", PENDING); put("state/surface.md", SITE);
    return { dir, put, env: { RECORD_DIR: dir, HOLDS_FILE: join(dir, "holds.json"), PROJECT_OFFERS: join(dir, "offers"), CAIN_CARDS: join(dir, "cards.json") } };
  };
  test("the tables: open items only, and each site line's area", () => {
    expect(openItems(PENDING)).toEqual(["P70", "P71"]);
    expect(openItems("no table")).toBe(null);
    expect(siteLines(SITE).get("P71")!.area).toBe("dock");
  });
  test("first use from empty: a first file is started, checked, not picked again that day, and due the next", () => {
    const d = disk(), at = (day: string) => ({ ...read(day, d.env)!, low: null });
    const first = line(at(DAY));
    expect(first.words).toContain("no project has a file yet");
    expect(first.words).toContain("open items, if one is a goal with more than one step left: P70. ");   // never Dry dock's
    d.put("projects/kite/project.md", file({ next_by: "2026-03-11", last_turn: DAY }));
    expect(line(at(DAY))).toEqual({ words: "", offer: "-" });
    expect(line(at("2026-03-11")).offer).toBe("kite");
    expect(line(at("2026-03-13")).words).toContain("2 days over");
    d.put("offers", "2026-03-11 kite\n2026-03-12 kite\n"); d.put("holds.json", '{"holds":{"P70":{"holder":"laptop:1"}}}');
    expect(at(DAY).offers.length).toBe(2); expect(at(DAY).held.has("P70")).toBe(true);
  });
  test("with no plan reading the guard holds the turn; with no projects folder that is said", () => {
    const d = disk(); d.put("projects/kite/project.md", file());
    const run = (env: object) => Bun.spawnSync([process.execPath, join(OPT, "projects.ts"), "line", DAY], { env: { ...process.env, ...d.env, ...env } }).stdout.toString().split("\n");
    expect(run({})[0]).toContain("Project turn: none now, the plan's usage"); expect(run({})[1]).toBe("-");
    expect(run({ RECORD_DIR: join(d.dir, "none") })[0]).toContain("can't be read");
  });
  test("the check Cain runs before he submits a file", () => {
    const d = disk(); d.put("good.md", file()); d.put("bad.md", file({ next_by: "-" }));
    const run = (f: string) => Bun.spawnSync([process.execPath, join(OPT, "projects.ts"), "check", join(d.dir, f), "kite"]);
    expect(run("good.md").exitCode).toBe(0);
    expect(run("bad.md").exitCode).toBe(1); expect(run("bad.md").stdout.toString()).toContain("next_by is no date");
  });
  test("the instructions' own example file is a good one, and the check-in and Cain's rules name what exists", () => {
    const text = readFileSync(join(OPT, "project-turn.md"), "utf8").replaceAll("\r\n", "\n");
    expect(parse("name", /```\n([\s\S]*?)```/.exec(text)![1], "2026-01-07").faults).toEqual([]);
    expect(readFileSync(join(OPT, "checkin.sh"), "utf8")).toContain('picker="${PROJECTS_MAIN:-$OPT/projects.ts}"');
    expect(existsSync(join(OPT, "projects.ts"))).toBe(true);
    expect(readFileSync(join(OPT, "CLAUDE.md"), "utf8")).toContain("/opt/cain/project-turn.md");
    expect(text).not.toContain("\u2014");
  });
});

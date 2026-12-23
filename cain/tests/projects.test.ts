// The project picker (projects.ts). All names are invented.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { askedToday, line, parse, read, type World } from "../rootfs/opt/cain/projects.ts";

const OPT = join(import.meta.dir, "../rootfs/opt/cain"), DAY = "2026-03-10";
const file = (o: Record<string, string> = {}) => `---\n${Object.entries({ row: "P70", goal: '"build a kite: a big one"',
  next_step: "Compare three kite kits", next_by: DAY, waits_on: "nothing", sources: "\n  - a page, 2026-03-01", last_turn: "2026-03-08", ...o })
  .filter(([, v]) => v !== "-").map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n## Turns\n`;
const life = { area: "home", move: "cain", status: "x" };
const world = (files: Record<string, string | null>, o: Partial<World> = {}): World => ({ day: DAY, site: new Map([["P71", life]]), held: new Set(),
  files: Object.entries(files).map(([name, text]) => ({ name, text })), open: ["P70", "P71", "P72"], offers: [], low: null, asked: false, ...o });
const NONE = { words: "", offer: "-" };

test("one due: by file and date only", () => {
  expect(line(world({ kite: file() })).words).toBe(`Project turn: one step on kite (projects/kite/project.md, due ${DAY}). Read /opt/cain/project-turn.md and follow it; one question to him from it at most. Not his go on anything.`);
});
test("none due: an open goal with no file is offered a start", () => {
  const f = { kite: file({ next_by: "2026-03-12" }) }, r = line(world(f));
  expect(r.offer).toBe("-"); expect(r.words).toMatch(/none is due.*: P71\./);   // P72: no site line
  expect(line(world(f, { open: ["P70"] }))).toEqual(NONE);
});
test("many due: oldest first, two a day, never one that moved today", () => {
  const f = { a: file({ row: "P71" }), b: file({ row: "P72", next_by: "2026-03-05" }), c: file({ next_by: "2026-03-07" }) };
  expect(line(world(f)).offer).toBe("b");
  const b = file({ row: "P72", last_turn: DAY, next_by: "2026-03-07" });
  expect(line(world({ b }))).toEqual(NONE);
  expect(line(world({ ...f, b })).offer).toBe("c");
  expect(line(world({ ...f, b, c: file({ last_turn: DAY }) }))).toEqual(NONE);
});
test("a broken file, or one with no date, says why and still comes up", () => {
  for (const bad of [null, "", "words", "---\nrow: P70\n", file({ goal: "-" }), file({ next_by: "-" }), file({ next_by: "2026-02-31" }),
    file({ next_by: "soon" }), file({ last_turn: "2026-03-11" }), file({ row: "P99" })]) {
    const r = line(world({ kite: bad }));
    expect(r.words).toContain("Project files to fix first: kite ("); expect(r.offer).toBe("kite");
    expect(line(world({ bad, kite: file({ next_by: "2026-03-09" }) })).offer).toBe("kite");
  }
});
test("waits on him: left alone until its date; a far date with nothing waited on: within the week", () => {
  const f = (o: object) => line(world({ kite: file({ waits_on: "him, since 2026-03-02", last_turn: "2026-03-03", ...o }) }, { open: ["P70"] }));
  expect(f({ next_by: "2026-04-20" })).toEqual(NONE);
  expect(f({}).words).toContain("look for the answer first");
  expect(f({ next_by: "2026-04-20", waits_on: "nothing" }).offer).toBe("kite");
});
test("a turn cut short comes up again, twice", () => {
  const f = { a: file({ row: "P71", next_by: "2026-03-08" }), b: file({ row: "P72", next_by: "2026-03-09" }) };
  expect(line(world(f, { offers: [`${DAY} a`] })).words).toMatch(/one step on a .*offers since its last turn: 1/);
  for (const [d, first] of [["2026-03-09", "b"], ["2026-03-08", "a"]]) expect(line(world(f, { offers: [`${d} a`, `${DAY} a`] })).offer).toBe(first);
});
test("held or done: not picked", () => {
  expect(line(world({ kite: file() }, { held: new Set(["P70"]), open: ["P70"] }))).toEqual(NONE);
  expect(line(world({ kite: file({ done: DAY }) }, { open: [] }))).toEqual(NONE);
});
test("past its date: told until his site says so, turn or no turn", () => {
  const f = { kite: file({ next_by: "2026-03-07" }) }, low = "the plan has 6% left";
  const r = line(world(f, { low }));
  expect(r.offer).toBe("-"); expect(r.words).toContain("Project turn: none now, the plan has 6% left.");
  expect(r.words).toContain("not shown so on his site: kite (P70, since 2026-03-07)");
  const site = new Map([["P70", { ...life, status: "Overdue since Mar 7: no kit picked." }]]);
  expect(line(world(f, { site })).words).toStartWith("Project turn: one step on kite");
});
test("no question on a day he has one", () => {
  expect(line(world({ kite: file() }, { asked: true })).words).toContain("no question to him from it today (he has one already)");
  expect(line(world({ kite: file() }, { asked: null })).words).toContain("can't be told");
  const now = Date.parse(`${DAY}T17:00:00Z`), old = now - 86_400_000;
  const at = (cards: object[], written_at = now) => askedToday(JSON.stringify({ written_at, cards }), DAY, "America/New_York", now);
  expect(at([{ kind: "ask", posted: now - 3_600_000 }])).toBe(true);
  expect(at([{ kind: "ask", posted: old, live: true }])).toBe(true);
  expect(at([{ kind: "ask", posted: old }, { kind: "ship", posted: now }])).toBe(false);
  expect(at([], now - 600_000)).toBe(null); expect(askedToday(null, DAY, "America/New_York", now)).toBe(null);
});
test("first use from empty, on real files", () => {
  const dir = mkdtempSync(join(tmpdir(), "projects-"));
  const put = (p: string, t: string) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), t); };
  const env = { RECORD_DIR: dir, HOLDS_FILE: join(dir, "holds.json"), PROJECT_OFFERS: join(dir, "offers"), CAIN_CARDS: join(dir, "cards.json") };
  const run = (day: string) => Bun.spawnSync([process.execPath, join(OPT, "projects.ts"), "line", day], { env: { ...process.env, ...env } });
  const at = (day: string) => line({ ...read(day, env), low: null });
  try {
    expect(run(DAY).exitCode).not.toBe(0);   // no record: the check-in says it failed
    put("projects/notes/README.md", "x");
    put("state/PENDING.md", "| P00 | an example |\n\n## Open\n\n| ID | Item |\n|---|---|\n| P70 | Kite |\n| P71 | The App |\n\n## Done\n\n| P60 | Old |\n");
    put("state/surface.md", "| Id | Area | Status | Move |\n|---|---|---|---|\n| P70 | home | x | cain |\n| P71 | dock | y | cain |\n");
    expect(at(DAY).words).toContain("no project has a file yet. Start the file of one goal of his among these open items: P70. ");
    put("projects/kite/project.md", file({ next_by: "2026-03-11", last_turn: DAY }));
    expect(at(DAY)).toEqual(NONE); expect(at("2026-03-11").offer).toBe("kite");
    expect(run("2026-03-11").stdout.toString()).toMatch(/^Project turn: none now, the plan's usage.*\n-\n$/);
    put("holds.json", '{"holds":{"P70":{"holder":"laptop:1"}}}');
    expect(at("2026-03-11")).toEqual(NONE);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("the example in Cain's instructions is a good file", () => {
  const text = readFileSync(join(OPT, "project-turn.md"), "utf8").replaceAll("\r\n", "\n");
  expect(parse("name", /```\n([\s\S]*?)```/.exec(text)![1], "2026-01-07").faults).toEqual([]);
});

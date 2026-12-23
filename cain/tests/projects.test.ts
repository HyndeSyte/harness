// The project picker. All names are invented.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ask, askedToday, check, line, marked, parse, read, type World } from "../rootfs/opt/cain/projects.ts";

const OPT = join(import.meta.dir, "../rootfs/opt/cain"), DAY = "2026-03-10";
const file = (o: Record<string, string> = {}) => `---\n${Object.entries({ row: "P70", goal: '"build a kite: a big one"',
  next_step: "Compare three kite kits", next_by: DAY, waits_on: "nothing", sources: "\n  - a page, 2026-03-01", last_turn: "2026-03-08", ...o })
  .filter(([, v]) => v !== "-").map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n## Turns\n`;
const life = { area: "home", move: "cain", status: "x" };
const sites = (...ids: string[]) => new Map(ids.map((id) => [id, { ...life }]));
const world = (files: Record<string, string | null>, o: Partial<World> = {}): World => ({ day: DAY, site: sites("P70", "P71"), held: new Set(),
  files: Object.entries(files).map(([name, text]) => ({ name, text })), bad: [], stop: [], open: ["P70", "P71", "P72"], offers: [], low: null,
  asked: false, ...o });
const NONE = { words: "", offer: "-" };
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test("one due: by file and date only", () => {
  expect(line(world({ kite: file() })).words).toBe(`Project turn: one step on kite (projects/kite/project.md, due ${DAY}). Read /opt/cain/project-turn.md and follow it; one question to him from it at most, through projects.ts ask. Not his go on anything.`);
});
test("none due: an open goal with no file is offered a start", () => {
  const f = { kite: file({ next_by: "2026-03-12" }) }, r = line(world(f));
  expect(r.offer).toBe("+start"); expect(r.words).toMatch(/a start.*: P71\./);   // P72: no site line
  expect(line(world(f, { open: ["P70"] }))).toEqual(NONE);
});
test("many due: oldest first, two a day, never one that moved today", () => {
  const site = sites("P70", "P71", "P72"), w = (f: Record<string, string>) => world(f, { site, offers: [`${DAY} +start`] });
  const f = { a: file({ row: "P71" }), b: file({ row: "P72", next_by: "2026-03-05" }), c: file({ next_by: "2026-03-07" }) };
  expect(line(w(f)).offer).toBe("b");
  const b = file({ row: "P72", last_turn: DAY, next_by: "2026-03-07" });
  expect(line(w({ b }))).toEqual(NONE);
  expect(line(w({ ...f, b })).offer).toBe("c");
  expect(line(w({ ...f, b, c: file({ last_turn: DAY }) }))).toEqual(NONE);
});
test("a broken file with its row comes up to be fixed; one with no usable row is a fault, never a pick", () => {
  for (const bad of [file({ goal: "-" }), file({ next_by: "-" }), file({ next_by: "2026-02-31" }), file({ next_by: "soon" }), file({ last_turn: "2026-03-11" })]) {
    const r = line(world({ kite: bad }, { open: ["P70"] }));
    expect(r.words).toContain("Project files to fix first: kite ("); expect(r.offer).toBe("kite");
  }
  for (const bad of [null, "", "words", "---\nrow: P70\n", file({ row: "-" }), file({ row: "p70" })]) {
    const r = line(world({ kite: bad }, { open: ["P70"] }));
    expect(r.words).toContain("Project files to fix first: kite ("); expect(r.offer).not.toBe("kite");
  }
});
test("waits on him: left alone until its date; a far date with nothing waited on: within the week", () => {
  const f = (o: object) => line(world({ kite: file({ waits_on: "him, since 2026-03-02", last_turn: "2026-03-03", ...o }) }, { open: ["P70"] }));
  expect(f({ next_by: "2026-04-20" })).toEqual(NONE);
  expect(f({}).words).toContain("look for the answer first");
  expect(f({ next_by: "2026-04-20", waits_on: "nothing" }).offer).toBe("kite");
});
test("a turn cut short comes up again, twice", () => {
  const f = { a: file({ row: "P71", next_by: "2026-03-08" }), b: file({ row: "P72", next_by: "2026-03-09" }) }, site = sites("P70", "P71", "P72");
  expect(line(world(f, { site, offers: [`${DAY} a`] })).words).toMatch(/one step on a .*offers since its last turn: 1/);
  for (const [d, first] of [["2026-03-09", "b"], ["2026-03-08", "a"]]) expect(line(world(f, { site, offers: [`${d} a`, "2026-03-09 +start", `${DAY} a`] })).offer).toBe(first);
});
test("held or done: not picked", () => {
  expect(line(world({ kite: file() }, { held: new Set(["P70"]), open: ["P70"] }))).toEqual(NONE);
  expect(line(world({ kite: file({ done: DAY }) }, { open: [] }))).toEqual(NONE);
});

// 2. Paused or capped: nothing actionable, before any instruction is built.
test("paused or capped: no repairs, no status edits, no turn", () => {
  const f = { kite: file({ next_by: "2026-03-01" }), bad: file({ goal: "-", row: "P71" }) };
  const low = line(world(f, { low: "the plan has 6% left" }));
  expect(low).toEqual({ words: "Projects paused: the plan has 6% left.", offer: "-" });
  const two = { ...f, a: file({ row: "P71", last_turn: DAY }), b: file({ row: "P72", last_turn: DAY }) };
  expect(line(world(two, { site: sites("P70", "P71", "P72") }))).toEqual(NONE);
});

// 3. Only an open, unheld item gets a step or a status edit.
test("what can't be read, or doesn't check out, authorises nothing", () => {
  const f = { kite: file({ next_by: "2026-03-01" }) };
  for (const [o, why] of [[{ open: null }, "open list"], [{ site: null }, "site's table"], [{ held: null }, "holds"], [{ offers: null }, "past offers"],
    [{ stop: ["projects/ can't be read, or is a link"] }, "projects/"]] as const) {
    const r = line(world(f, o as Partial<World>));
    expect(r.offer).toBe("-"); expect(r.words).toStartWith("Projects: no step now, "); expect(r.words).toContain(why);
    expect(r.words).not.toMatch(/Project turn|Overdue|fix first/);
  }
  const not = line(world({ kite: file({ row: "P99" }) }));
  expect(not.offer).toBe("+start"); expect(not.words).toContain("kite (P99 is not in the open list, P99 has no line on his site)");
  const parked = line(world(f, { site: new Map([["P70", { ...life, move: "parked" }]]) }));
  expect(parked.offer).toBe("-"); expect(parked.words).toContain("kite (P70 is parked)"); expect(parked.words).not.toContain("Overdue");
  const noLine = line(world(f, { site: sites("P71") }));
  expect(noLine.words).toContain("kite (P70 has no line on his site)"); expect(noLine.offer).toBe("+start");
  const held = line(world(f, { held: new Set(["P70"]) }));
  expect(held.words).not.toContain("not shown so on his site"); expect(held.offer).toBe("+start");
});
test("check: just before the write, the row must still be open, on his site, unparked and unheld", () => {
  const w = world({ kite: file() }, { offers: null });
  expect(check(w, "kite")).toBe("ok P70");
  expect(check({ ...w, held: new Set(["P70"]) }, "kite")).toStartWith("no: P70 is held");
  expect(check({ ...w, held: null }, "kite")).toStartWith("no: the record keeper's holds");
  expect(check({ ...w, open: ["P71"] }, "kite")).toStartWith("no: P70 is not in the open list");
  expect(check({ ...w, site: new Map([["P70", { ...life, move: "parked" }]]) }, "kite")).toContain("parked");
  expect(check(w, "kit")).toStartWith("no: there is no readable project file");
  expect(check(world({ kite: "words" }), "kite")).toBe("no: its file has no usable row");
});

// 4. No starvation.
test("a goal with no file starts in an unused second slot, and at least every three days", () => {
  const site = sites("P70", "P71");
  for (const moves of [true, false]) {
    let last = "2026-03-08", next = DAY;
    const offers: string[] = [], starts: string[] = [];
    for (let i = 0; i < 9; i++) {
      const day = plus(DAY, i);
      for (const slot of [0, 1]) {
        const r = line(world({ kite: file({ last_turn: last, next_by: next }) }, { day, site, offers: [...offers] }));
        if (r.offer === "-") continue;
        offers.push(`${day} ${r.offer}`);
        if (r.offer === "+start") { starts.push(day); expect(r.words).toContain("Start the file of one goal of his among these open items: P71."); }
        else if (moves) { last = day; next = plus(day, 1); }
        if (moves && slot === 1) expect(r.offer).toBe("+start");      // the second slot, once kite moved
      }
    }
    for (let i = 0; i + 2 < 9; i++) expect(starts.some((d) => d >= plus(DAY, i) && d <= plus(DAY, i + 2))).toBe(true);
    expect(offers.filter((o) => o.endsWith(" kite")).length).toBeGreaterThanOrEqual(moves ? 8 : 6);
  }
});

// 8. Overdue.
test("overdue: its own next_by, and only after three days due and unpicked", () => {
  const f = (o: Record<string, string>, w: Partial<World> = {}) => line(world({ kite: file(o) }, { open: ["P70"], ...w })).words;
  // next_by far out: due within the week for a step, but not overdue
  expect(f({ last_turn: "2026-02-20", next_by: "2026-03-20" })).not.toContain("not shown so");
  expect(f({ last_turn: "2026-02-20", next_by: "2026-03-05" })).toContain("kite (P70, since 2026-03-05)");   // not the week's cap, 02-27
  expect(f({ last_turn: "2026-03-01", next_by: "2026-03-08" })).not.toContain("not shown so");              // due two days
  expect(f({ last_turn: "2026-03-01", next_by: "2026-03-07" })).toContain("since 2026-03-07");              // due three
  expect(f({ last_turn: "2026-03-01", next_by: "2026-03-07" }, { offers: ["2026-03-09 kite"] })).not.toContain("not shown so");
  const site = new Map([["P70", { ...life, status: "Overdue since Mar 7: no kit picked." }]]);
  expect(f({ last_turn: "2026-03-01", next_by: "2026-03-07" }, { site })).toStartWith("Project turn: one step on kite");
});

// 1. One question a day.
test("no question on a day he has one, by the mark or any ask card of today", () => {
  expect(line(world({ kite: file() }, { asked: true })).words).toContain("no question to him from it today (he has one already)");
  expect(line(world({ kite: file() }, { asked: null })).words).toContain("can't be told");
  const now = Date.parse(`${DAY}T17:00:00Z`), old = now - 86_400_000;
  const at = (cards: object[], written_at = now) => askedToday(JSON.stringify({ written_at, cards }), DAY, "America/New_York", now);
  expect(at([{ kind: "ask", posted: now - 3_600_000, live: false, answered: true }])).toBe(true);
  expect(at([{ kind: "ask", posted: old, live: true }])).toBe(true);
  expect(at([{ kind: "ask", posted: old }, { kind: "ship", posted: now }])).toBe(false);
  expect(at([], now - 600_000)).toBe(null); expect(askedToday(null, DAY, "America/New_York", now)).toBe(null);
  for (const t of ["", "null", "[]", '{"written_at":1}', `{"written_at":${now},"cards":{}}`]) expect(askedToday(t, DAY, "UTC", now)).toBe(null);
  expect(marked("none", DAY)).toBe(false); expect(marked(`${DAY}\n`, DAY)).toBe(true); expect(marked("2026-03-09\n", DAY)).toBe(false);
  expect(marked(null, DAY)).toBe(null); expect(marked("garbage", DAY)).toBe(null);
});

// 5, 6, 7: real files.
function rig() {
  const dir = mkdtempSync(join(tmpdir(), "projects-")), rec = join(dir, "record");
  const put = (p: string, t: string) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), t); };
  const now = new Date(`${DAY}T17:00:00Z`);
  const env: Record<string, string> = { RECORD_DIR: rec, HOLDS_FILE: join(dir, "holds.json"), PROJECT_OFFERS: join(dir, "offers"),
    CAIN_CARDS: join(dir, "cards.json"), PROJECT_ASKS: join(dir, "asks"), CHECKIN_TZ: "America/New_York" };
  put("record/state/PENDING.md", "| P00 | an example |\n\n## Open\n\n| ID | Item |\n|---|---|\n| P70 | Kite |\n| P71 | The App |\n| P72 | Boat |\n\n## Done\n\n| P60 | Old |\n");
  put("record/state/surface.md", "| Id | Area | Status | Move |\n|---|---|---|---|\n| P70 | home | x | cain |\n| P71 | dock | y | cain |\n| P72 | home | z | cain |\n");
  put("holds.json", '{"holds":{}}');
  put("cards.json", JSON.stringify({ written_at: now.getTime(), cards: [] }));
  const at = (day = DAY) => line({ ...read(day, env, now, false), low: null });
  return { dir, rec, put, env, now, at, done: () => rmSync(dir, { recursive: true, force: true }) };
}
test("first use: no projects folder, no offers file, no mark: a start, and a question allowed", () => {
  const r = rig();
  try {
    expect(r.at().words).toContain("no project has a file yet. Start the file of one goal of his among these open items: P70, P72.");
    expect(r.at().words).toContain("one question to him from it at most");
    r.put("record/projects/notes/README.md", "x");
    r.put("record/projects/kite/project.md", file({ next_by: "2026-03-11", last_turn: DAY }));
    expect(r.at().offer).toBe("+start");
    expect(r.at("2026-03-11").offer).toBe("kite");
    r.put("holds.json", '{"holds":{"P70":{"holder":"laptop:1"}}}');
    expect(r.at("2026-03-11").offer).toBe("+start");
    const run = Bun.spawnSync([process.execPath, join(OPT, "projects.ts"), "line", "2026-03-11"], { env: { ...process.env, ...r.env } });
    expect(run.stdout.toString()).toMatch(/^Projects paused: the plan's usage.*\n-\n$/);
  } finally { r.done(); }
});
test("nothing dropped silently: bad names, unreadable files and missing lists are said", () => {
  const r = rig();
  try {
    r.put("record/projects/Bad Name/project.md", file());
    r.put("record/projects/odd/project.md/x", "a folder in place of the file");
    r.put("record/projects/kite/project.md", file());
    const w = r.at();
    expect(w.words).toContain("In projects/, to fix first: a folder whose name doesn't fit");
    expect(w.words).toContain("a project.md that can't be read, or is a link");
    expect(w.words).not.toContain("Bad Name"); expect(w.offer).toBe("kite");
    for (const [path, text, why] of [["holds.json", '{"holds":{"P70":true}}', "holds"], ["holds.json", "{", "holds"], ["holds.json", '{"holds":[]}', "holds"],
      ["record/state/PENDING.md", "no list here", "open list"], ["record/state/surface.md", "| Id | Status |\n| P70 | x |\n", "site's table"]]) {
      const keep = readFileSync(join(r.dir, path), "utf8");
      r.put(path, text);
      expect(r.at().words).toStartWith("Projects: no step now, "); expect(r.at().words).toContain(why); expect(r.at().offer).toBe("-");
      r.put(path, keep);
    }
    rmSync(join(r.dir, "holds.json"));
    expect(r.at().words).toContain("the record keeper's holds can't be read");
  } finally { r.done(); }
});
test("offers: none is first use, one that can't be read stops the turn", () => {
  const r = rig();
  try {
    r.put("record/projects/kite/project.md", file());
    expect(r.at().offer).toBe("kite");
    mkdirSync(join(r.dir, "offers"));
    expect(r.at().words).toBe("Projects: no step now, the list of past offers can't be read.");
  } finally { r.done(); }
});
test("links: a linked project folder, project.md, projects/ or record root is never read", () => {
  const r = rig();
  try {
    r.put("outside/kite/project.md", file());
    symlinkSync(join(r.dir, "outside/kite"), join(r.rec, "projects-x"));          // projects/ doesn't exist yet
    mkdirSync(join(r.rec, "projects"));
    symlinkSync(join(r.dir, "outside/kite"), join(r.rec, "projects/kite"));
    mkdirSync(join(r.rec, "projects/boat"));
    symlinkSync(join(r.dir, "outside/kite/project.md"), join(r.rec, "projects/boat/project.md"));
    const w = r.at();
    expect(w.words).toContain("a project folder that is a link, or can't be read"); expect(w.words).toContain("a project.md that can't be read, or is a link");
    expect(w.offer).toBe("+start");
    rmSync(join(r.rec, "projects"), { recursive: true });
    symlinkSync(join(r.dir, "outside"), join(r.rec, "projects"));
    expect(r.at().words).toBe("Projects: no step now, projects/ can't be read, or is a link.");
    const linked = join(r.dir, "linked-record");
    symlinkSync(r.rec, linked);
    expect(line({ ...read(DAY, { ...r.env, RECORD_DIR: linked }, r.now, false), low: null }).words).toContain("the record folder can't be read, or is a link");
    rmSync(join(r.rec, "projects")); mkdirSync(join(r.rec, "projects"));
    rmSync(join(r.rec, "state"), { recursive: true }); r.put("outside/state/PENDING.md", "## Open\n| P70 | x |\n");
    symlinkSync(join(r.dir, "outside/state"), join(r.rec, "state"));
    expect(r.at().words).toContain("the open list (state/PENDING.md) can't be read");
  } finally { r.done(); }
});
test("ask: keeps today's mark before the question, once a day; a mark or cards it can't read say no", () => {
  const r = rig();
  try {
    expect(ask(r.env, r.now)).toBe("ok");
    expect(readFileSync(r.env.PROJECT_ASKS, "utf8")).toBe(`${DAY}\n`);
    expect(ask(r.env, r.now)).toBe("no: he has a question today already");
    expect(r.at().words).toContain("no question to him from it today (he has one already)");
    expect(ask(r.env, new Date(`2026-03-11T17:00:00Z`))).toBe("no: whether he has one today can't be told");   // cards are stale then
    r.put("cards.json", JSON.stringify({ written_at: Date.parse("2026-03-11T17:00:00Z"), cards: [] }));
    expect(ask(r.env, new Date(`2026-03-11T17:00:00Z`))).toBe("ok");
    r.put("asks", "not a day");
    expect(ask(r.env, new Date(`2026-03-11T17:00:00Z`))).toStartWith("no: whether");
    rmSync(join(r.dir, "asks")); mkdirSync(join(r.dir, "asks"));
    expect(r.at("2026-03-11").words).toContain("can't be told");
  } finally { r.done(); }
});
test("the example in Cain's instructions is a good file", () => {
  const text = readFileSync(join(OPT, "project-turn.md"), "utf8").replaceAll("\r\n", "\n");
  expect(parse("name", /```\n([\s\S]*?)```/.exec(text)![1], "2026-01-07").faults).toEqual([]);
});

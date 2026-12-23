// The project picker. All names are invented.
import { expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { check, fault, keep, line, parse, read, replace, wired, type World } from "../rootfs/opt/cain/projects.ts";

const OPT = join(import.meta.dir, "../rootfs/opt/cain"), DAY = "2026-03-10";
const file = (o: Record<string, string> = {}) => `---\n${Object.entries({ row: "P70", goal: '"build a kite: a big one"',
  next_step: "Compare three kite kits", next_by: DAY, waits_on: "nothing", sources: "\n  - a page, 2026-03-01", last_turn: "2026-03-08", ...o })
  .filter(([, v]) => v !== "-").map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n## Turns\n`;
const life = { area: "home", move: "cain", status: "x" };
const sites = (...ids: string[]) => new Map(ids.map((id) => [id, { ...life }]));
const world = (files: Record<string, string | null>, o: Partial<World> = {}): World => ({ day: DAY, site: sites("P70", "P71"), held: new Set(),
  files: Object.entries(files).map(([name, text]) => ({ name, text })), bad: [], stop: [], open: ["P70", "P71", "P72"], offers: [], low: null, ...o });
const NONE = { words: "", offer: "-" };
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const TURN = "Read /opt/cain/project-turn.md and follow it. No question to him from it. Not his go on anything.";

test("one due: by file and date only, and never a question", () => {
  expect(line(world({ kite: file() })).words).toBe(`Project turn: one step on kite (projects/kite/project.md, due ${DAY}). ${TURN}`);
});
test("none due: no turn at all, and never a start for an open item with no file", () => {
  const f = { kite: file({ next_by: "2026-03-12" }) };
  expect(line(world(f))).toEqual(NONE);
  expect(line(world({}))).toEqual(NONE);
  for (const r of [line(world(f)), line(world({}))]) expect(r.words).not.toMatch(/start/i);
});
test("many due: oldest first, two a day, never one that moved today", () => {
  const site = sites("P70", "P71", "P72"), w = (f: Record<string, string>) => world(f, { site });
  const f = { a: file({ row: "P71" }), b: file({ row: "P72", next_by: "2026-03-05" }), c: file({ next_by: "2026-03-07" }) };
  expect(line(w(f)).offer).toBe("b");
  const b = file({ row: "P72", last_turn: DAY, next_by: "2026-03-07" });
  expect(line(w({ b }))).toEqual(NONE);
  expect(line(w({ ...f, b })).offer).toBe("c");
  expect(line(w({ ...f, b, c: file({ last_turn: DAY }) }))).toEqual(NONE);
});
test("waits on him: left alone until its date; a far date with nothing waited on: left alone too", () => {
  const f = (o: object) => line(world({ kite: file({ waits_on: "him, since 2026-03-02", last_turn: "2026-03-03", ...o }) }, { open: ["P70"] }));
  expect(f({ next_by: "2026-04-20" })).toEqual(NONE);
  expect(f({}).words).toContain("look for the answer first");
  expect(f({ next_by: "2026-04-20", waits_on: "nothing" })).toEqual(NONE);
});
// Round 1 fix 1: next_by is a hard boundary in line and check; the week's rule only orders the projects already due.
test("next_by: never offered before its date, and the week's rule only orders the due", () => {
  const later = world({ kite: file({ next_by: "2026-03-20", last_turn: "2026-02-20" }) });
  expect(line(later)).toEqual(NONE);
  expect(check(later, "kite")).toBe("no: kite is not due for a step now");
  const f = { a: file({ row: "P71", next_by: "2026-03-09", last_turn: "2026-03-08" }), b: file({ next_by: DAY, last_turn: "2026-02-20" }) };
  const r = line(world(f));
  expect(r.offer).toBe("b"); expect(r.words).toContain(`due ${DAY}`);
});
test("a turn cut short comes up again, twice", () => {
  const f = { a: file({ row: "P71", next_by: "2026-03-08" }), b: file({ row: "P72", next_by: "2026-03-09" }) }, site = sites("P70", "P71", "P72");
  expect(line(world(f, { site, offers: [`${DAY} a`] })).words).toMatch(/one step on a .*offers since its last turn: 1/);
  for (const [d, first] of [["2026-03-09", "b"], ["2026-03-08", "a"]]) expect(line(world(f, { site, offers: [`${d} a`, "2026-03-09 b", `${DAY} a`] })).offer).toBe(first);
});
test("held, parked, closed or done: not picked, said as a fact, never as a repair", () => {
  const f = { kite: file({ next_by: "2026-03-01" }) };
  for (const [o, why] of [[{ held: new Set(["P70"]) }, "kite (P70 is held by another session)"], [{ open: ["P71"] }, "kite (P70 is not in the open list)"],
    [{ site: new Map([["P70", { ...life, move: "parked" }]]) }, "kite (P70 is parked)"], [{ site: sites("P71") }, "kite (P70 has no line on his site)"]] as const) {
    const r = line(world(f, o as Partial<World>));
    expect(r).toEqual({ words: `Projects, for your notes only (nothing to change now): ${why}.`, offer: "-" });
  }
  expect(line(world({ kite: file({ done: DAY }) }, { open: [] }))).toEqual(NONE);
});

// 2. Paused or capped: nothing actionable, before any instruction is built.
test("paused or capped: no repairs, no status edits, no turn", () => {
  const f = { kite: file({ next_by: "2026-03-01" }) };
  expect(line(world(f, { low: "the plan has 6% left" }))).toEqual({ words: "Projects paused: the plan has 6% left.", offer: "-" });
  const two = { ...f, a: file({ row: "P71", last_turn: DAY }), b: file({ row: "P72", last_turn: DAY }) };
  expect(line(world(two, { site: sites("P70", "P71", "P72") }))).toEqual(NONE);
});

// 3 and 4. Faults are one plain line, and any one stops every turn.
test("a file that can't be used, or has no row, stops every turn and is said in one line that asks nothing", () => {
  const good = file({ row: "P71", next_by: "2026-03-01" });
  for (const [bad, fault] of [[file({ goal: "-" }), "no goal"], [file({ next_by: "-" }), "next_by is no date"], [file({ next_by: "2026-02-31" }), "next_by"],
    [file({ last_turn: "2026-03-11" }), "last_turn"], [null, "no header"], ["", "no header"], ["words", "no header"], ["---\nrow: P70\n", "no header"],
    [file({ row: "-" }), "row is missing"], [file({ row: "p70" }), "row is missing"]] as const) {
    const r = line(world({ kite: bad, good }));
    expect(r.offer).toBe("-"); expect(r.words).toStartWith("Projects: no step now, a project file can't be used: kite (");
    expect(r.words).toContain(fault); expect(r.words.split("\n").length).toBe(1);
    expect(r.words).not.toMatch(/fix|Start each|Status|Project turn/);
  }
  const r = line(world({ good }, { bad: ["a project folder with no project.md"] }));
  expect(r).toEqual({ words: "Projects: no step now, a project file can't be used: a project folder with no project.md.", offer: "-" });
});
test("a file with no row is never left out of the day's count", () => {
  // Two moved today, one of them with its row gone: no third step, and the reason is said.
  const f = { a: file({ row: "P71", last_turn: DAY }), b: file({ row: "-", last_turn: DAY }), c: file({ next_by: "2026-03-01" }) };
  const r = line(world(f));
  expect(r.offer).toBe("-"); expect(r.words).toContain("b (row is missing)");
});
test("what can't be read, or doesn't check out, authorises nothing", () => {
  const f = { kite: file({ next_by: "2026-03-01" }) };
  for (const [o, why] of [[{ open: null }, "open list"], [{ site: null }, "site's table"], [{ held: null }, "holds"], [{ offers: null }, "past offers"],
    [{ stop: ["projects/ can't be read, or is a link"] }, "projects/"]] as const) {
    const r = line(world(f, o as Partial<World>));
    expect(r.offer).toBe("-"); expect(r.words).toStartWith("Projects: no step now, "); expect(r.words).toContain(why);
    expect(r.words).not.toMatch(/Project turn|Overdue|fix/);
  }
});
test("check: just before the write, the project must still be one the check-in could offer", () => {
  const w = world({ kite: file() }, { offers: null });
  expect(check(w, "kite")).toBe("ok P70");
  expect(check({ ...w, held: new Set(["P70"]) }, "kite")).toBe("no: kite is not due for a step now, kite (P70 is held by another session)");
  expect(check({ ...w, held: null }, "kite")).toStartWith("no: the record keeper's holds");
  expect(check({ ...w, open: ["P71"] }, "kite")).toContain("P70 is not in the open list");
  expect(check({ ...w, site: new Map([["P70", { ...life, move: "parked" }]]) }, "kite")).toContain("parked");
  expect(check(w, "kit")).toStartWith("no: there is no readable project file");
  expect(check(world({ kite: "words" }), "kite")).toStartWith("no: a project file can't be used: kite (no header");
  expect(check(world({ kite: file(), boat: file({ row: "-" }) }), "kite")).toContain("boat (row is missing)");
  expect(check(world({ kite: file({ next_by: "2026-03-12" }) }), "kite")).toBe("no: kite is not due for a step now");
  const two = { kite: file(), a: file({ row: "P71", last_turn: DAY }), b: file({ row: "P72", last_turn: DAY }) };
  expect(check(world(two, { site: sites("P70", "P71", "P72") }), "kite")).toBe("no: 2 projects moved today already");
});

// 8. Overdue: said as a fact, and a Status edit only for the project the turn names.
test("overdue: its own next_by, and only after three days due and unpicked", () => {
  const f = (o: Record<string, string>, w: Partial<World> = {}) => line(world({ kite: file(o) }, { open: ["P70"], ...w })).words;
  const LATE_WORDS = "past its date since";
  expect(f({ last_turn: "2026-02-20", next_by: "2026-03-20" })).not.toContain(LATE_WORDS);
  expect(f({ last_turn: "2026-02-20", next_by: "2026-03-05" })).toContain(`${LATE_WORDS} 2026-03-05`);   // not the week's cap, 02-27
  expect(f({ last_turn: "2026-03-01", next_by: "2026-03-08" })).not.toContain(LATE_WORDS);                // due two days
  expect(f({ last_turn: "2026-03-01", next_by: "2026-03-07" })).toContain(`${LATE_WORDS} 2026-03-07`);    // due three
  expect(f({ last_turn: "2026-03-01", next_by: "2026-03-07" }, { offers: ["2026-03-09 kite"] })).not.toContain(LATE_WORDS);
  const site = new Map([["P70", { ...life, status: "Overdue since Mar 7: no kit picked." }]]);
  expect(f({ last_turn: "2026-03-01", next_by: "2026-03-07" }, { site })).toStartWith("Project turn: one step on kite");
  expect(f({ last_turn: "2026-03-01", next_by: "2026-03-07" }, { site })).not.toContain(LATE_WORDS);
});
test("overdue projects other than the one offered are listed as facts, with no Status edit asked", () => {
  const site = sites("P70", "P71");
  const r = line(world({ kite: file({ next_by: "2026-03-01" }), boat: file({ row: "P71", next_by: "2026-03-02" }) }, { site }));
  expect(r.offer).toBe("kite");
  expect(r.words).toStartWith("Projects, for your notes only (nothing to change now): past their date: boat (P71, since 2026-03-02). Project turn: one step on kite");
  expect(r.words).not.toMatch(/Start each|Overdue since/);
  const held = line(world({ kite: file({ next_by: "2026-03-01" }) }, { held: new Set(["P70"]) }));
  expect(held.words).not.toContain("past their date");
});

// 5, 6, 7: real files.
function rig() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "projects-"))), rec = join(dir, "record");
  const put = (p: string, t: string) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), t); };
  const now = new Date(`${DAY}T17:00:00Z`);
  const env: Record<string, string> = { RECORD_DIR: rec, HOLDS_FILE: join(dir, "holds.json"), PROJECT_OFFERS: join(dir, "kept/offers"),
    CHECKIN_TZ: "America/New_York", CAIN_DATA: dir };
  put("record/state/PENDING.md", "| P00 | an example |\n\n## Open\n\n| ID | Item |\n|---|---|\n| P70 | Kite |\n| P71 | The App |\n| P72 | Boat |\n\n## Done\n\n| P60 | Old |\n");
  put("record/state/surface.md", "| Id | Area | Status | Move |\n|---|---|---|---|\n| P70 | home | x | cain |\n| P71 | dock | y | cain |\n| P72 | home | z | cain |\n");
  put("holds.json", '{"holds":{}}');
  const at = (day = DAY) => line({ ...read(day, env, now, false), low: null });
  return { dir, rec, put, env, now, at, done: () => rmSync(dir, { recursive: true, force: true }) };
}
test("first use: no projects folder, no offers file: no turn and nothing said", () => {
  const r = rig();
  try {
    expect(r.at()).toEqual(NONE);
    r.put("record/projects/notes.md", "a loose file is not a project");
    r.put("record/projects/kite/project.md", file({ next_by: "2026-03-11", last_turn: DAY }));
    expect(r.at()).toEqual(NONE);
    expect(r.at("2026-03-11").offer).toBe("kite");
    r.put("holds.json", '{"holds":{"P70":{"holder":"laptop:1"}}}');
    expect(r.at("2026-03-11").offer).toBe("-");
    const run = Bun.spawnSync([process.execPath, join(OPT, "projects.ts"), "line", "2026-03-11"], { env: { ...process.env, ...r.env } });
    expect(run.stdout.toString()).toMatch(/^Projects paused: the plan's usage.*\n-\n$/);
  } finally { r.done(); }
});
test("fail closed: a folder with no project.md, a bad name or an unreadable file stops every turn", () => {
  const r = rig();
  try {
    r.put("record/projects/kite/project.md", file());
    expect(r.at().offer).toBe("kite");
    for (const [make, why] of [["record/projects/Bad Name/project.md", "a folder whose name doesn't fit"],
      ["record/projects/odd/project.md/x", "a project.md that can't be read, or is a link"], ["record/projects/empty/notes.md", "a project folder with no project.md"]]) {
      r.put(make, file());
      const w = r.at();
      expect(w.offer).toBe("-"); expect(w.words).toBe(`Projects: no step now, a project file can't be used: ${why}${why.endsWith("fit") ? " (letters, digits, dot, dash, underscore)" : ""}.`);
      rmSync(join(r.dir, dirname(make).split("/").slice(0, 3).join("/")), { recursive: true });
    }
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
    mkdirSync(r.env.PROJECT_OFFERS, { recursive: true });
    expect(r.at().words).toBe("Projects: no step now, the list of past offers can't be read.");
  } finally { r.done(); }
});
test("links: a linked project folder, project.md, projects/ or record root is never read, and stops every turn", () => {
  const r = rig();
  try {
    r.put("outside/kite/project.md", file());
    mkdirSync(join(r.rec, "projects"));
    symlinkSync(join(r.dir, "outside/kite"), join(r.rec, "projects/kite"));
    expect(r.at()).toEqual({ words: "Projects: no step now, a project file can't be used: a project folder that is a link, or can't be read.", offer: "-" });
    rmSync(join(r.rec, "projects/kite"));
    mkdirSync(join(r.rec, "projects/boat"));
    symlinkSync(join(r.dir, "outside/kite/project.md"), join(r.rec, "projects/boat/project.md"));
    expect(r.at()).toEqual({ words: "Projects: no step now, a project file can't be used: a project.md that can't be read, or is a link.", offer: "-" });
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

// 5. The offers file: a fresh, exclusive, randomly named file in a real folder, then renamed.
test("keep: makes its folder, adds the offer, keeps the newest 200 and leaves no temporary file", () => {
  const r = rig();
  try {
    const kept = r.env.PROJECT_OFFERS, dir = dirname(kept);
    expect(keep(DAY, "kite", r.env)).toBe("ok");
    expect(lstatSync(dir).isDirectory()).toBe(true);
    expect(readFileSync(kept, "utf8")).toBe(`${DAY} kite\n`);
    writeFileSync(kept, Array.from({ length: 250 }, (_, i) => `2026-01-01 p${i}`).join("\n") + "\n");
    expect(keep(DAY, "boat", r.env)).toBe("ok");
    const lines = readFileSync(kept, "utf8").trimEnd().split("\n");
    expect(lines.length).toBe(200); expect(lines[0]).toBe("2026-01-01 p51"); expect(lines.at(-1)).toBe(`${DAY} boat`);
    expect(readdirSync(dir)).toEqual(["offers"]);
    expect(r.at().words).toBe("");    // read back by line: nothing filed, nothing said
    for (const [d, n] of [["2026-02-31", "kite"], [DAY, "../kite"], [DAY, ""], [`${DAY} `, "kite"]]) expect(keep(d, n, r.env)).toStartWith("no: that is no day");
  } finally { r.done(); }
});
test("keep: never a predictable name, never through a link, and never over a file it can't read", () => {
  const r = rig();
  try {
    const kept = r.env.PROJECT_OFFERS, dir = dirname(kept);
    mkdirSync(dir);
    // A planted link at the old predictable name is never written through.
    r.put("target", "untouched\n");
    symlinkSync(join(r.dir, "target"), `${kept}.tmp`);
    expect(keep(DAY, "kite", r.env)).toBe("ok");
    expect(readFileSync(join(r.dir, "target"), "utf8")).toBe("untouched\n");
    expect(readFileSync(kept, "utf8")).toBe(`${DAY} kite\n`);
    // The offers file itself a link: left alone.
    rmSync(kept); symlinkSync(join(r.dir, "target"), kept);
    expect(keep(DAY, "kite", r.env)).toBe("no: the offers file can't be read");
    expect(readFileSync(join(r.dir, "target"), "utf8")).toBe("untouched\n");
    // Its folder a link, or reached through one: refused.
    const real = join(r.dir, "real"); mkdirSync(real);
    symlinkSync(real, join(r.dir, "via"));
    expect(keep(DAY, "kite", { ...r.env, PROJECT_OFFERS: join(r.dir, "via/offers") })).toBe("no: its folder is a link or can't be used");
    mkdirSync(join(real, "sub"));
    expect(keep(DAY, "kite", { ...r.env, PROJECT_OFFERS: join(r.dir, "via/sub/offers") })).toBe("no: its folder is a link or can't be used");
    expect(readdirSync(real)).toEqual(["sub"]); expect(readdirSync(join(real, "sub"))).toEqual([]);
    // An old file it can't read (too big to be its own) is left untouched.
    rmSync(kept); writeFileSync(kept, "y".repeat(200_001));
    expect(keep(DAY, "kite", r.env)).toBe("no: the offers file can't be read");
    expect(readFileSync(kept, "utf8")).toBe("y".repeat(200_001));
    // A folder in place of the file: refused, and nothing is left behind.
    rmSync(kept); mkdirSync(kept);
    expect(keep(DAY, "kite", r.env)).toBe("no: the offers file can't be read");
    expect(readdirSync(dir).sort()).toEqual(["offers", "offers.tmp"]);
    // Its source opens with O_EXCL and O_NOFOLLOW, and the name carries random bytes.
    const src = readFileSync(join(OPT, "projects.ts"), "utf8");
    expect(src).toContain("constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW"); expect(src).toContain("randomBytes(12)");
  } finally { r.done(); }
});

// 0.35.8: every byte is written before the sync and rename; a write that falls short is followed by the rest.
test("keep: short writes are finished, and an incomplete replacement never succeeds", () => {
  const r = rig();
  try {
    const kept = r.env.PROJECT_OFFERS, dir = dirname(kept), calls: number[] = [];
    const short = (fd: number, buf: Uint8Array, off: number, len: number) => { calls.push(len); return writeSync(fd, buf, off, Math.min(len, 3)); };
    expect(keep(DAY, "kite", r.env, short)).toBe("ok");
    expect(readFileSync(kept, "utf8")).toBe(`${DAY} kite\n`); expect(calls.length).toBe(Math.ceil(`${DAY} kite\n`.length / 3));
    for (const stuck of [() => 0, () => -1, () => 1.5, () => 999]) {
      let first = true;
      const bad = (fd: number, buf: Uint8Array, off: number, len: number) => (first ? ((first = false), writeSync(fd, buf, off, 4)) : stuck());
      expect(keep(DAY, "boat", r.env, bad)).toBe("no: the offers file couldn't be written");
      expect(readFileSync(kept, "utf8")).toBe(`${DAY} kite\n`); expect(readdirSync(dir)).toEqual(["offers"]);
    }
    const thrown = () => { throw new Error("disk full"); };
    expect(keep(DAY, "boat", r.env, thrown)).toBe("no: the offers file couldn't be written");
    expect(readFileSync(kept, "utf8")).toBe(`${DAY} kite\n`); expect(readdirSync(dir)).toEqual(["offers"]);
  } finally { r.done(); }
});

// 0.35.8: the same no-step fault for a day or more is named in the morning, once in one line; a new fault starts again.
// Round 1 fix 8: counted in his calendar days, so a fault first seen at 12:30 is named the next morning.
test("fault: a no-step fault still there on a later day is named that morning, in one line", () => {
  const r = rig();
  try {
    const env = { ...r.env, PROJECT_FAULT: join(r.dir, "kept/fault") }, t0 = Date.parse("2026-03-10T16:30:00Z");   // 12:30 in New York
    const day = (h: number) => new Date(t0 + h * 3_600_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const at = (h: number, o: Partial<World> = {}) => fault({ ...read(day(h), env, new Date(t0), false), ...o }, env, new Date(t0 + h * 3_600_000));
    r.put("record/projects/kite/project.md", file({ goal: "-" }));
    expect(at(0)).toBe("");
    expect(readFileSync(env.PROJECT_FAULT, "utf8")).toBe(`${t0} a project file can't be used: kite (no goal)\n`);
    expect(at(5)).toBe("");                                             // 5:30 the same day
    const said = at(18.7, { low: "the plan has 6% left" });   // 7:10 next morning; a pause hides no fault
    expect(said).toBe("Projects stuck since 2026-03-10: no project step since then, a project file can't be used: kite (no goal).");
    expect(said.split("\n").length).toBe(1); expect(at(40)).toBe(said);
    r.put("record/projects/kite/project.md", file({ next_by: "-" }));   // changed: counted from now (03-12, 13:30)
    expect(at(45)).toBe(""); expect(at(53)).toBe(""); expect(at(62.7)).toStartWith("Projects stuck since 2026-03-12:");
    r.put("record/projects/kite/project.md", file());                  // cleared: forgotten
    expect(at(66)).toBe(""); expect(readFileSync(env.PROJECT_FAULT, "utf8")).toBe("");
    r.put("record/projects/kite/project.md", file({ goal: "-" }));
    expect(at(67)).toBe(""); expect(at(70)).toBe(""); expect(at(90)).not.toBe("");
    // An old note it can't read is left untouched, and said, never a silent pass.
    rmSync(env.PROJECT_FAULT); writeFileSync(env.PROJECT_FAULT, "x".repeat(200_001));
    expect(at(92)).toBe("Projects: tell Dane in one line: the App can't keep its note of project faults.");
    expect(readFileSync(env.PROJECT_FAULT, "utf8")).toBe("x".repeat(200_001));
    rmSync(env.PROJECT_FAULT); mkdirSync(env.PROJECT_FAULT);
    expect(at(93)).toBe("Projects: tell Dane in one line: the App can't keep its note of project faults.");
    // Fix 2: line says it too, beside its own words, and still ends with the offer.
    const run = Bun.spawnSync([process.execPath, join(OPT, "projects.ts"), "line", DAY], { env: { ...process.env, ...env } });
    expect(run.stdout.toString()).toMatch(/^Projects paused: .*\. Projects: tell Dane in one line: the App can't keep its note of project faults\.\n-\n$/);
  } finally { r.done(); }
});

// Round 1 fix 6: the diagnostic words are bounded; the turn and its offer always come whole.
test("a large project list: the notes are cut short, the turn is whole", () => {
  const site = sites("P70", "P71"), f: Record<string, string> = { kite: file() };
  for (let i = 0; i < 200; i++) f[`held-project-${i}`] = file({ row: "P71", next_by: "2026-03-01" });
  const r = line(world(f, { site, held: new Set(["P71"]) }));
  expect(r.offer).toBe("kite"); expect(r.words.length).toBeLessThan(1_000);
  expect(r.words).toContain("(cut short). Project turn: one step on kite"); expect(r.words).toEndWith(TURN);
  for (let i = 0; i < 200; i++) f[`held-project-${i}`] = file({ row: "-" });
  const bad = line(world(f));
  expect(bad.offer).toBe("-"); expect(bad.words.length).toBeLessThanOrEqual(600); expect(bad.words).toEndWith("(cut short).");
});

test("the example in Cain's instructions is a good file, and the turn has no start or question path", () => {
  const text = readFileSync(join(OPT, "project-turn.md"), "utf8").replaceAll("\r\n", "\n");
  expect(parse("name", /```\n([\s\S]*?)```/.exec(text)![1], "2026-01-07").faults).toEqual([]);
  expect(text).not.toMatch(/projects\.ts ask|keeper\.sh ask|## Starting a file|\+start/);
  expect(text).toContain("Never ask him yourself from a turn.");
  const src = readFileSync(join(OPT, "projects.ts"), "utf8");
  expect(src).not.toMatch(/\+start|START_EVERY|PROJECT_ASKS|export function ask/);
});

// Round 2 fix 4: a due project with nothing waited on and a far-past last turn is ok; eligibility is its next_by alone.
test("check: due, nothing waited on, last turn long ago: ok; the week's rule never makes one due early", () => {
  expect(check(world({ kite: file({ waits_on: "nothing", last_turn: "2025-01-01", next_by: DAY }) }), "kite")).toBe("ok P70");
  const early = world({ kite: file({ waits_on: "nothing", last_turn: "2025-01-01", next_by: "2026-03-11" }) });
  expect(parse("kite", early.files[0].text, DAY).order).toBe("2025-01-08");   // ordered as if due, yet not due
  expect(check(early, "kite")).toBe("no: kite is not due for a step now");
});

// Round 2 fix 6: two turns land the same day after the check-in offered a third: the last check refuses it.
test("check: two turns in a day, then a third is refused by the files it reads", () => {
  const r = rig();
  try {
    r.put("record/projects/kite/project.md", file({ next_by: "2026-03-01" }));
    r.put("record/projects/a/project.md", file({ row: "P71", next_by: "2026-03-01" }));
    r.put("record/projects/b/project.md", file({ row: "P72", next_by: "2026-03-01" }));
    const now = () => check(read(DAY, r.env, r.now, false), "kite");
    expect(now()).toBe("ok P70");
    r.put("record/projects/a/project.md", file({ row: "P71", last_turn: DAY, next_by: "2026-03-15" }));
    expect(now()).toBe("ok P70");
    r.put("record/projects/b/project.md", file({ row: "P72", last_turn: DAY, next_by: "2026-03-15" }));
    expect(now()).toBe("no: 2 projects moved today already");
  } finally { r.done(); }
});
test("replace: a path whose real folder is outside the App's data is never written", () => {
  const r = rig();
  try {
    const data = join(r.dir, "data"), out = join(r.dir, "out");
    mkdirSync(data); mkdirSync(out);
    expect(replace(join(out, "offers"), () => "x\n", undefined, data)).toBe("no: its folder is outside the App's data");
    expect(replace(join(data, "../out/offers"), () => "x\n", undefined, data)).toBe("no: its folder is outside the App's data");
    symlinkSync(out, join(data, "away"));
    expect(replace(join(data, "away/offers"), () => "x\n", undefined, data)).toBe("no: its folder is a link or can't be used");
    expect(readdirSync(out)).toEqual([]);
    expect(keep(DAY, "kite", { ...r.env, CAIN_DATA: data })).toBe("no: its folder is outside the App's data");
    expect(replace(join(data, "offers"), () => "x\n", undefined, data)).toBe("ok");
    expect(readFileSync(join(data, "offers"), "utf8")).toBe("x\n");
  } finally { r.done(); }
});

// Round 2 fix 2: the hook counts only when the settings Claude loads run it, by its path, before every tool, blocking.
test("wired: a hook file that isn't registered guards nothing", () => {
  const HOOK = "/opt/cain/hooks/project-turn.ts";
  const set = (matcher: unknown, command: string, more: object = {}) =>
    JSON.stringify({ hooks: { PreToolUse: [{ matcher, hooks: [{ type: "command", command, timeout: 15, ...more }] }] } });
  expect(wired(HOOK, set("*", `bun ${HOOK} || exit 2`))).toBe(true);
  expect(wired(HOOK, set(undefined, `bun ${HOOK}`, { onFailure: "block" }))).toBe(true);
  for (const s of [null, "", "{", "{}", '{"hooks":{}}', set("RemoteTrigger", `bun ${HOOK} || exit 2`), set("*", `bun ${HOOK} || true`),
    set("*", `bun ${HOOK}.bak || exit 2`), set("*", "bun /opt/cain/hooks/remote-trigger.ts || exit 2"),
    JSON.stringify({ hooks: { PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `bun ${HOOK} || exit 2` }] }] } })]) {
    expect(wired(HOOK, s)).toBe(false);
  }
  expect(wired(HOOK, readFileSync(join(OPT, "settings.json"), "utf8"))).toBe(false);   // not registered today
  const run = (settings: string) => Bun.spawnSync([process.execPath, join(OPT, "projects.ts"), "wired", HOOK, settings]).exitCode;
  const r = rig();
  try {
    r.put("s.json", set("*", `bun ${HOOK} || exit 2`));
    expect(run(join(r.dir, "s.json"))).toBe(0);
    expect(run(join(OPT, "settings.json"))).toBe(1); expect(run(join(r.dir, "none.json"))).toBe(1);
  } finally { r.done(); }
});

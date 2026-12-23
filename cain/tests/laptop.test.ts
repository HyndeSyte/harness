// Laptop work that went quiet: said once, by name (probe/laptop.ts). Every name and value is made up.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { laptopPass } from "../rootfs/opt/cain/probe/laptop";
import { laptopQuiet, paths } from "../rootfs/opt/cain/probe/main";
import { TEST_MODE_VAR } from "../rootfs/opt/cain/capfiles";
import { cycle } from "../rootfs/opt/cain/record/main";
import { A, hrs, rig as recordRig } from "./rig";

const H = 3_600_000, T0 = Date.parse("2026-12-15T15:00:00Z");   // 10:00 AM in New York; every time below is hours after it
const ms = (h: number) => T0 + h * H, iso = (h: number) => new Date(ms(h)).toISOString();
const line = (id: string, title: string) => `| ${id} | dock | app | ${title} | Being built. |  | It shows on his site. | cain |  |  |\n`;
const SITE = `| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|---|---|---|---|---|---|---|---|---|---|\n${line("P7", "Clearer lamp cards")}${line("P8", "Porch light timer")}${line("P9", "A hidden thing #private")}`;
const LAMP = "**Work on your laptop went quiet:** Clearer lamp cards (no word since Dec 15, 10:00 AM). If it stopped partway, ask Cain to take it over.";
const LAMP_BACK = "**Laptop work is moving again, or done:** Clearer lamp cards.|quiet";

function world() {
  const w = { holds: {} as Record<string, any>, downtime: [] as string[][], alive: null as number | null, open: ["P7", "P8", "P9"], done: [] as string[],
    kept: null as string | null, disk: true, rc: 0, sent: [] as string[], raw: null as string | null, list: undefined as string | null | undefined };
  const hold = (id: string, at: number, holder = "laptop:a") => { w.holds[id] = { holder, for: "x", branches: [], taken: iso(at), renewed: iso(at) }; };
  // One pass, as after a restart: only what was kept goes from one to the next.
  const pass = (at: number) => {
    laptopPass({ now: ms(at), tz: "America/New_York", kept: () => w.kept, keep: (t) => { if (!w.disk) throw new Error("ENOSPC"); w.kept = t; },
      holds: () => w.raw ?? JSON.stringify({ holds: w.holds, downtime: w.downtime, alive: iso(w.alive ?? at) }), site: () => SITE,
      list: () => w.list !== undefined ? w.list : `## Open\n\n| ID | Item |\n|---|---|\n${w.open.map((i) => `| ${i} | secret text |\n`).join("")}\n## Done\n\n| Item | Date |\n|---|---|\n${w.done.map((i) => `| ${i} x | Dec 16 |\n`).join("")}`,
      say: (t, q) => { w.sent.push(q ? `${t}|${q}` : t); return w.rc; } });
    return w.sent;
  };
  const passes = (from: number, to: number) => { for (let h = from; h < to; h += 1 / 12) pass(h); return w.sent; };
  return { w, hold, pass, passes };
}

test("told once, an hour before the keeper gives it back; over with one quiet line when there is a new word", () => {
  const { w, hold, pass, passes } = world();
  hold("P7", 0);
  expect(passes(0, 22.9)).toEqual([]);
  expect(pass(23)).toEqual([LAMP]);
  delete w.holds.P7;                                     // the keeper gave it back at 24
  expect(passes(24.1, 47)).toHaveLength(1);
  hold("P7", 47.5, "cain");
  expect(pass(47.6)).toEqual([LAMP, LAMP_BACK]);
  expect(passes(47.7, 80)).toHaveLength(2);
});
test("quiet at night: kept, and told at 7, also once the keeper has given it back", () => {
  const { w, hold, pass, passes } = world();
  hold("P7", 13.5);                                      // a word at 11:30 PM: quiet at 10:30 PM the next day
  passes(36.5, 37.5);
  delete w.holds.P7;
  expect(passes(37.6, 45)).toEqual([]);
  expect(pass(45)).toHaveLength(1);                      // 7:00 AM
  expect(passes(45.1, 60)).toHaveLength(1);
});
test("over before it was told: nothing is said, not even an all clear", () => {
  for (const over of ["renewed", "taken", "done", "released", "row gone"]) {
    const { w, hold, passes } = world();
    hold("P7", 13.5); passes(36.5, 37);
    if (over === "renewed") hold("P7", 37); else if (over === "taken") hold("P7", 37, "cain"); else if (over === "released") delete w.holds.P7;
    if (over === "done" || over === "row gone") w.open = ["P8"];
    if (over === "done") w.done = ["P7"];
    expect(passes(37, 46)).toEqual([]);
    if (over !== "row gone") expect(w.kept).toBe("{}");
  }
});
test("told, then let go in the night: the quiet line waits for 7", () => {
  const { w, hold, passes } = world();
  hold("P7", 11.5 - 23); passes(11.5, 11.7);             // told at 9:30 PM
  expect(w.sent).toHaveLength(1);
  delete w.holds.P7;                                     // let go at 10 PM
  expect(passes(12, 20.95)).toHaveLength(1);
  expect(passes(21, 30).slice(1)).toEqual([LAMP_BACK]);
});
test("no false alarm: nothing held, only done items, Cain's own holds, or the keeper down", () => {
  const { w, hold, passes } = world();
  expect(passes(0, 100)).toEqual([]);
  hold("P50", 0); hold("P7", 0, "cain");
  expect(passes(23, 30)).toEqual([]);
  expect(w.kept).toBeNull();
  hold("P7", 0); w.downtime = [[iso(1), iso(11)]];
  expect(passes(23, 32.9)).toEqual([]);
  expect(passes(33, 35)).toHaveLength(1);
});
test("what can't be read is never taken for empty: nothing told, cleared or forgotten", () => {
  const { w, hold, pass, passes } = world();
  hold("P7", 0); pass(23);
  const kept = w.kept;
  hold("P8", 0); w.alive = 22; passes(23.1, 25);
  w.alive = null; w.raw = "{half"; passes(25, 26);
  w.raw = null; w.list = null; passes(26, 27);
  w.list = "## Open\n"; passes(27, 28);
  expect(w.sent).toHaveLength(1);
  expect(w.kept).toBe(kept);
  w.list = undefined;
  expect(pass(28)[1]).toContain("Porch light timer");
});
test("a send that failed goes again; one that may have gone goes once more; with no place to keep it nothing goes", () => {
  const { w, hold, pass, passes } = world();
  hold("P7", 0); w.disk = false;
  expect(() => pass(23)).toThrow();
  expect(w.sent).toEqual([]);
  w.disk = true; w.rc = 1; pass(23.1); w.disk = false;
  expect(() => pass(23.2)).toThrow();
  w.disk = true; pass(23.2);
  expect(w.sent).toHaveLength(2);
  w.rc = 28;
  expect(passes(23.3, 30)).toHaveLength(4);
});
test("several at once are one line that fits, the rest at the next pass; an unnamed one never shows the list's text", () => {
  const { w, hold, pass } = world();
  w.open = ["P7", "P8", "P9", ...Array.from({ length: 12 }, (_, i) => `P${20 + i}`)];
  for (const id of w.open) hold(id, 0);
  for (let i = 0; i < 8; i++) pass(23 + i / 12);
  expect(w.sent.every((s) => Buffer.byteLength(s) <= 400 && s.endsWith("take it over."))).toBe(true);
  expect(w.sent.join().match(/no word since/g)).toHaveLength(15);
  expect(w.sent.join()).toContain("something on your open list (");
  expect(w.sent.join()).not.toMatch(/secret|private|P\d/);
});
test("a week after it was told it is forgotten, and a bad note tells it at most once more", () => {
  const { w, hold, pass, passes } = world();
  hold("P7", 0); pass(23); delete w.holds.P7;
  pass(23 + 24 * 7 + 1);
  expect(w.kept).toBe("{}");
  hold("P7", 240); pass(263); w.downtime = [[iso(263.1), iso(463)]]; passes(463, 463.4);   // the App off for over a week
  w.kept = '{"P7":[],"P8":{"since":"x"}}';
  expect(w.sent).toHaveLength(2);
  expect(passes(463.4, 463.9)).toHaveLength(3);
});
test("with the real keeper and real files, over a restart: one push, then the keeper ends the hold", () => {
  const r = recordRig(), dir = mkdtempSync(join(tmpdir(), "laptop-")), said: string[][] = [];
  const at = (h: number) => {
    Object.assign(process.env, { RECORD_HOLDS: r.cfg.holds!, RECORD_DIR: r.cfg.dir, [TEST_MODE_VAR]: "1" });
    try { laptopQuiet({ ...paths({}), dir }, "America/New_York", hrs(h).getTime(), (...a) => { said.push(a); return 0; }); }
    finally { for (const k of ["RECORD_HOLDS", "RECORD_DIR", TEST_MODE_VAR]) delete process.env[k]; }
  };
  r.inbox(["1.json", { id: "lap-take-1", from: A, ops: [{ op: "take", item: "P33", for: "x" }] }]);
  cycle(r.cfg); at(0);
  expect(said).toEqual([]);
  r.running(hrs(23.5)); cycle(r.cfg);
  expect(Object.keys(r.kept().holds)).toEqual(["P33"]);
  at(23.5); at(23.6);
  r.running(hrs(24.5)); cycle(r.cfg);
  expect(r.kept().holds).toEqual({});
  at(24.5);
  expect(said).toEqual([["say", expect.stringContaining("went quiet")]]);
  expect(readFileSync(join(dir, "laptop-quiet.json"), "utf8")).toContain("told");
}, 60_000);
test("notice.sh say passes on that a send may have gone, and 1 for any other failure", () => {
  const say = (rc: number) => {
    const d = mkdtempSync(join(tmpdir(), "say-"));
    writeFileSync(join(d, "alert.sh"), `#!/bin/bash\nexit ${rc}\n`, { mode: 0o755 });
    return Bun.spawnSync(["bash", join(import.meta.dir, "..", "rootfs", "opt", "cain", "notice.sh"), "say", "one"], { env: { ...process.env, NOTICE_OPT: d, NOTICE_DATA: d } }).exitCode;
  };
  expect([0, 28, 7].map(say)).toEqual([0, 28, 1]);
}, 30_000);

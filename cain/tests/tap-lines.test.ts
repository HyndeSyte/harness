// Cain's instructions have one rule for the lines he gets about a tap: do what the line says. So every such line has to say
// what to do. They are read out of the code here, so that a new one that says nothing to do fails.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "../rootfs/opt/cain");
// The code with what a template fills in taken out, the innermost first. Two ends have names, and are in the list themselves.
const code = (path: string) => { let s = readFileSync(join(APP, path), "utf8").replace(/\$\{(?:START|shut)\}/g, "(its end: below)"), was = ""; while (s !== was) { was = s; s = s.replace(/\$\{[^{}]*\}/g, "*"); } return s; };
const texts = (s: string) => [...s.matchAll(/`([^`]*)`|"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1] ?? m[2]).filter((x) => x.split(" ").length > 3);
const all = (s: string, on: RegExp) => [...s.matchAll(on)].flatMap((m) => texts(m[0]));

const site = code("record/site.ts"), act = code("link/act.ts");
const LINES = [
  ...all(site, /\btell(?:: | = )`[^`]*`/g),
  ...all(site, /const (?:START|fix|todo) = [^;]*;|(?:shut|now) = [^;]*;/g),     // what a composed line ends with
  ...all(site, /holder\(`[^`]*`, "[^"]*"/g).filter((_, i) => i % 2),
  ...all(site, /holder\(said, "[^"]*"/g),
  ...all(code("record/core.ts"), /const tell = \[.*\]/g),
  ...all(act, /this\.(?:finish|heard)\([^;]*;/g),
  ...all(code("record/main.ts"), /relay\(cfg, `His taps[^`]*`/g),
];
const DO = /read it|start (on )?it|find him|ask him|tell him|look at|settle|write the next step|close it|open it again|put it (back|right)|get it put right|take it out|stop|needs a row|still needs|they have a note|its end: below/i;

test("every line Cain gets about a tap says what to do", () => {
  expect(LINES.length).toBeGreaterThan(20);
  expect(LINES.filter((x) => !DO.test(x))).toEqual([]);
});
test("his instructions: that rule, asking only when a line says to, and the three lines that need more", () => {
  const md = readFileSync(join(APP, "CLAUDE.md"), "utf8").replace(/\s+/g, " "), from = md.indexOf("His own taps on his site change"), part = md.slice(from, md.indexOf("An open row nobody holds", from));
  for (const x of ["do what the line says", "Ask him only if it says to", "They have a note", "still needs", "the next step"]) expect(part).toContain(x);
  expect(LINES.filter((x) => /ask him/i.test(x)).length).toBe(2);
});

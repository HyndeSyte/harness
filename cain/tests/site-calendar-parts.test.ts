// Cain 0.35.20 carries two parts for his calendar on his site and uses neither: a copy of the shared shape, and an alarm in
// notice.sh. This says nothing in the App reaches either, so installing it alone changes nothing. The change that
// wires them takes this file away.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dir, "../rootfs");
const files = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? files(p) : [p]; });
const naming = (what: RegExp) => files(ROOT).filter((p) => what.test(readFileSync(p, "latin1"))).map((p) => relative(ROOT, p).replaceAll("\\", "/")).sort();

test("nothing in the App imports the calendar's shape, posts to it or raises its alarm", () => {
  expect(naming(/shared\/calendar|["']\.\/calendar(\.ts)?["']/)).toEqual([]);
  expect(naming(/site-?calendar/i)).toEqual(["opt/cain/notice.sh"]);
  // instant.ts comes with it: only the calendar's own copy reads it.
  expect(naming(/["']\.\/instant(\.ts)?["']/)).toEqual(["opt/cain/surface/shared/calendar.ts"]);
  // By file name, only the alarm's own comment says who will raise it.
  expect(naming(/\b(calendar|instant)\.ts\b/).filter((p) => !p.startsWith("opt/cain/surface/shared/"))).toEqual(["opt/cain/notice.sh"]);
});

test("the copy is the repository's own, byte for byte", () => {
  for (const f of ["calendar.ts", "instant.ts"])
    expect(readFileSync(join(ROOT, "opt/cain/surface/shared", f), "utf8")).toBe(readFileSync(join(import.meta.dir, "../../surface/shared", f), "utf8"));
});

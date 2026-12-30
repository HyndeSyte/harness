// Sets the marks for what may be seen while his page is locked (`shows` in surface/shared/life.ts) in a copy of
// state/life.json, and prints what would be seen then. Whoever runs it has read the whole of each thing it names.
//   bun cain/tools/life-marks.ts <life.json> [P33=all L004=name duty:0=all N7=none ...]
// duty:0 is the first of `duties`. With no marks named it only prints. One that can't be set, and nothing is written.
import { readFileSync, writeFileSync } from "node:fs";
import { stamped, unstale, wordsOf } from "../rootfs/opt/cain/record/marks.ts";
import { layOut, readLife } from "../rootfs/opt/cain/record/things.ts";

type Fields = Record<string, unknown>;
const stop = (why: string): never => { console.error(`${why}; nothing written`); process.exit(1); };
const [path, ...pairs] = process.argv.slice(2);
if (!path) stop("usage: life-marks.ts <life.json> [id=all|name|none ...]");
const was = readFileSync(path!, "utf8"), read = readLife(was, new Date());
if (!read.list) stop(`the file can't be read: ${read.fault}`);
const list = read.list!, rows = { things: list.things as Fields[], duties: (list.duties ?? []) as Fields[] };
const nameOf = (kind: keyof typeof rows, o: Fields, i: number) => (kind === "duties" ? `duty:${i}` : String(o.id));
for (const p of pairs) {
  const [, id, mark] = /^(.+)=(all|name|none)$/.exec(p) ?? stop(`${p}: not id=all, id=name or id=none`);
  const kind = /^duty:/i.test(id!) ? "duties" : "things", i = rows[kind].findIndex((o, n) => nameOf(kind, o, n).toUpperCase() === id!.toUpperCase());
  if (i < 0) stop(`${id}: not in the file`);
  rows[kind][i] = stamped({ ...rows[kind][i], shows: mark === "none" ? undefined : mark });
}
const text = layOut({ ...list, things: rows.things as typeof list.things, ...(list.duties ? { duties: rows.duties } : {}) }, was);
const fault = pairs.length ? readLife(text, new Date()).fault : undefined;
if (fault) stop(fault);
if (pairs.length) writeFileSync(path!, text);
for (const kind of ["things", "duties"] as const) for (const [i, raw] of rows[kind].entries()) {
  const o = unstale(raw), seen = o.shows === "all" ? JSON.stringify(wordsOf(o)) : o.shows === "name" ? String(o.t) : `(${String(o.a)}, no words)`;
  console.log(`${nameOf(kind, o, i)}  ${o.shows ?? "none"}${o !== raw ? " (its mark was over other words)" : ""}  ${seen}`);
}

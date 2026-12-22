// Which tools Cain's sessions called, and how often, read from the transcripts Claude Code keeps: the facts
// his list of allowed tools is set from. It counts and changes nothing. Nothing in the image runs it, so no
// call of his ever waits on it: he runs it himself from a clone of this repo, as his own user, whose
// transcripts they are.
//   bun cain/tools/tool-count.ts [folder]      (default: his, /data/cain/.claude/projects)
//
// It prints tool names, counts and days, and writes no file. What a call was given, what it answered, and the
// names of transcripts never show. A name that isn't in the form a tool's name takes is counted, not shown.
//   calls    every call the model made of it, a subagent's included, each once
//   failed   how many of those came back as an error, a refusal included: a name whose calls all failed
//            never worked
// It says how far back the calls go, since Claude Code deletes old transcripts: a job that runs less often
// than that isn't in the count. Exit 1 when the count isn't whole: no calls found, or something not read.
import { readdirSync } from "node:fs";
import { constants, setPriority } from "node:os";
import { join } from "node:path";

const NAME = /^[A-Za-z0-9_-]{1,128}$/;
const MOST = 500;   // names shown; the rest are counted

export interface Count {
  calls: Map<string, { name: string; day: string }>;   // by the call's id: a resumed session copies earlier lines
  failed: Set<string>;                                 // ids
  files: number;
  unread: number;                                      // files and folders
  badLines: number;
}
export const empty = (): Count => ({ calls: new Map(), failed: new Set(), files: 0, unread: 0, badLines: 0 });

// One transcript line. Only the model's own turns and the results that answer them count: other lines (the
// requests sent, say) quote the same calls again.
export function readLine(c: Count, line: string): boolean {
  if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) return true;
  let d: any;
  try { d = JSON.parse(line); } catch { return false; }
  const parts = d?.message?.content;
  if (!Array.isArray(parts)) return true;
  for (const p of parts) {
    if (d.type === "assistant" && p?.type === "tool_use") {
      const day = /^\d{4}-\d\d-\d\d(?=T)/.exec(String(d.timestamp))?.[0] ?? "";
      c.calls.set(typeof p.id === "string" ? p.id : `no id ${c.calls.size}`, { name: typeof p.name === "string" ? p.name : "", day });
    } else if (d.type === "user" && p?.type === "tool_result" && p.is_error === true) c.failed.add(String(p.tool_use_id));
  }
  return true;
}

// Line by line, however long a line is. Lines end at a newline byte only: JSON leaves some other characters
// that readers take for line ends as they are.
async function readFile(c: Count, file: string): Promise<void> {
  let held: Uint8Array[] = [];
  const line = () => { const s = Buffer.concat(held).toString("utf8"); held = []; return s; };
  for await (const chunk of Bun.file(file).stream()) {
    let from = 0;
    for (let at; (at = chunk.indexOf(10, from)) >= 0; from = at + 1) {
      held.push(chunk.subarray(from, at));
      if (!readLine(c, line())) c.badLines++;
    }
    held.push(chunk.slice(from));
  }
  readLine(c, line());   // a last line with no end is still being written: it counts if it's whole
}

export async function count(folder: string, c = empty()): Promise<Count> {
  let entries;
  try { entries = readdirSync(folder, { withFileTypes: true }); } catch { c.unread++; return c; }
  for (const e of entries) {
    const path = join(folder, e.name);
    if (e.isDirectory()) await count(path, c);
    else if (e.isFile() && e.name.endsWith(".jsonl")) {
      try { await readFile(c, path); c.files++; } catch { c.unread++; }
    }
  }
  return c;
}

export const whole = (c: Count) => c.calls.size > 0 && c.unread === 0 && c.badLines === 0;

export function report(c: Count): string {
  const names = new Map<string, { calls: number; failed: number; last: string }>();
  const days = new Set<string>();
  let odd = 0;
  for (const [id, { name, day }] of c.calls) {
    if (day) days.add(day);
    if (!NAME.test(name)) { odd++; continue; }
    const n = names.get(name) ?? { calls: 0, failed: 0, last: "" };
    n.calls++;
    if (c.failed.has(id)) n.failed++;
    if (day > n.last) n.last = day;
    names.set(name, n);
  }
  const rows = [...names].sort(([a, x], [b, y]) => y.calls - x.calls || (a < b ? -1 : 1));
  const sorted = [...days].sort();
  return [
    `${c.calls.size} calls of ${names.size} tools, in ${c.files} transcripts`,
    sorted.length ? `from ${sorted[0]} to ${sorted.at(-1)} (UTC), with calls on ${sorted.length} of those days` : "no day on any call",
    ...(odd ? [`${odd} calls not shown: the name isn't in the form a tool's name takes`] : []),
    ...(rows.length > MOST ? [`${rows.length - MOST} more tools not shown, the least called`] : []),
    ...(whole(c) ? [] : [`NOT WHOLE: ${c.unread} files or folders and ${c.badLines} lines couldn't be read${c.calls.size ? "" : ", and no calls were found"}`]),
    "calls\tfailed\tlast\ttool",
    ...rows.slice(0, MOST).map(([name, n]) => `${n.calls}\t${n.failed}\t${n.last || "?"}\t${name}`),
  ].join("\n");
}

if (import.meta.main) {
  try { setPriority(constants.priority.PRIORITY_LOW); } catch { /* it only runs at the usual priority */ }
  const c = await count(process.argv[2] ?? "/data/cain/.claude/projects");
  console.log(report(c));
  process.exit(whole(c) ? 0 : 1);
}

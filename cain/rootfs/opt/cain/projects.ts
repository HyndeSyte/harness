// Which of the owner's projects is due for a step (Cain 0.35.7), from projects/<name>/project.md in his record.
// checkin.sh ends the 12:30 and 5:30 check-ins with its line; Cain follows project-turn.md. Only names, item ids and
// dates go into the line, never a file's words. It fails closed: when anything it needs can't be read or doesn't
// check out, it authorises no step and says why in one line.
//   projects.ts line <YYYY-MM-DD>   the check-in's words (may be empty), then the project offered, +start, or -
//   projects.ts check <name>        just before a turn's record write: "ok <row>" only while its row is open and unheld
//   projects.ts ask                 before a turn's one question: "ok" and today's mark kept, or "no: <why>"
import { lstatSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { decide, paths, readings } from "./guard.ts";

const PER_DAY = 2;       // project turns a day, at most
const WEEK = 7;          // with nothing waited on, a project comes up at most this many days after its last turn
const LATE = 3;          // days due and unpicked before it is called overdue
const START_EVERY = 3;   // while a goal with no file waits, a start is offered at least this often (days)
const DAY = 86_400_000, START = "+start";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/, ITEM = /^[A-Z][A-Z0-9._-]*\d[A-Z0-9._-]*$/;

type Row = { area: string; move: string; status: string };
export type World = {
  day: string; files: { name: string; text: string | null }[];
  bad: string[];             // what in projects/ can't be used, said without its name
  stop: string[];            // what keeps every step back (a link, a folder that can't be read)
  open: string[] | null;     // null: the open list can't be read
  site: Map<string, Row> | null; held: Set<string> | null;
  offers: string[] | null;   // "<day> <name or +start>" for each check-in that went in; null: can't be read
  low: string | null;        // why the usage guard holds this work, if it does
  asked: boolean | null;     // he has a question today already; null: can't tell
};

const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const dateOf = (v = "") => { const d = /^\d{4}-\d{2}-\d{2}(?!\S)/.exec(v)?.[0] ?? ""; return ms(d) && iso(ms(d)) === d ? d : ""; };

// A field that is missing or can't be read is a fault, never a reason to drop the project.
export function parse(name: string, text: string | null, day: string) {
  const p = { name, row: "", due: "", next: "", last: "", waits: false, done: false, faults: [] as string[] };
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---\s/.exec(`${text ?? ""}\n`);
  if (!head) { p.faults.push("no header that can be read"); return p; }
  const f: Record<string, string> = {}, lines = head[1].split(/\r?\n/);
  lines.forEach((l, i) => {
    const m = /^([a-z_]+):\s*(.*?)\s*$/.exec(l);             // or on the indented line under its name
    if (m) f[m[1]] = m[2] || (/^\s+\S/.test(lines[i + 1] ?? "") ? lines[i + 1].trim() : "");
  });
  if (dateOf(f.done)) { p.done = true; return p; }
  p.row = ITEM.test(f.row ?? "") ? f.row : "";
  for (const k of ["goal", "next_step", "waits_on", "sources"]) if (!f[k]) p.faults.push(`no ${k}`);
  if (!p.row) p.faults.push("no row");
  p.waits = !/^(nothing|none|no one)\b\W*$/i.test(f.waits_on ?? "nothing");
  p.last = dateOf(f.last_turn);
  if (!p.last || p.last > day) { p.faults.push("last_turn is no date up to today"); p.last = ""; }
  p.next = p.due = dateOf(f.next_by);                       // next: as written; due: within the week
  if (!p.due) p.faults.push("next_by is no date");
  else if (!p.waits && p.last && ms(p.due) > ms(p.last) + WEEK * DAY) p.due = iso(ms(p.last) + WEEK * DAY);
  return p;
}

// What keeps every step back, in plain words; empty when the record's lists and the files around it read well.
function stops(w: World): string[] {
  return [...w.stop, ...(w.open ? [] : ["the open list (state/PENDING.md) can't be read"]),
    ...(w.site ? [] : ["his site's table (state/surface.md) can't be read"]),
    ...(w.held ? [] : ["the record keeper's holds can't be read"]), ...(w.offers ? [] : ["the list of past offers can't be read"])];
}

export function line(w: World): { words: string; offer: string } {
  const none = (words = "") => ({ words, offer: "-" });
  if (w.low) return none(`Projects paused: ${w.low}.`);
  const all = w.files.map((f) => parse(f.name, f.text, w.day)).filter((p) => !p.done);
  const moved = all.filter((p) => p.last === w.day).length;
  if (moved >= PER_DAY) return none();
  const stop = stops(w);
  if (stop.length) return none(`Projects: no step now, ${stop.join("; ")}.`);
  const open = w.open!, site = w.site!, held = w.held!, offers = w.offers!, out: string[] = [];

  for (const p of all) if (p.row) {
    if (!open.includes(p.row)) p.faults.push(`${p.row} is not in the open list`);
    if (!site.has(p.row)) p.faults.push(`${p.row} has no line on his site`);
    else if (site.get(p.row)!.move === "parked") p.faults.push(`${p.row} is parked`);
  }
  // A step, or a Status edit, only on a verified open row that no one else holds.
  const ok = (p: (typeof all)[0]) => !!p.row && open.includes(p.row) && site.has(p.row) && site.get(p.row)!.move !== "parked" && !held.has(p.row);
  const broken = all.filter((p) => p.faults.length).map((p) => `${p.name} (${p.faults.join(", ")})`);
  if (broken.length) out.push(`Project files to fix first: ${broken.join("; ")}.`);
  if (w.bad.length) out.push(`In projects/, to fix first: ${w.bad.join("; ")}.`);

  const offered = (name: string, since: string) => offers.filter((o) => o.slice(11) === name && o.slice(0, 10) > since).length;
  // Overdue: due by its own next_by for LATE days, and not offered in them. Said until his site shows it.
  const lateBy = iso(ms(w.day) - LATE * DAY);
  const unsaid = all.filter((p) => ok(p) && p.next && p.next <= lateBy && p.last < w.day && !offered(p.name, lateBy)
    && !/^overdue since/i.test(site.get(p.row)!.status));
  if (unsaid.length) out.push(`Projects past their date and not shown so on his site: ${unsaid.map((p) => `${p.name} (${p.row}, since ${p.next})`).join("; ")}. Start each one's Status there with "Overdue since <that day>:".`);

  // Offered twice since it last moved, it goes behind the others, so one never done holds none up.
  const tries = (p: { name: string; last: string }) => offered(p.name, p.last);
  const rank = (p: (typeof all)[0]) => `${1000 + Math.floor(tries(p) / 2)} ${p.due || w.day} ${p.name}`;
  const due = all.filter((p) => ok(p) && (p.due || w.day) <= w.day && p.last !== w.day).sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
  const fresh = open.filter((id) => !held.has(id) && !all.some((p) => p.row === id)
    && ![undefined, "", "dock"].includes(site.get(id)?.area) && site.get(id)?.move !== "parked");
  // A goal with no file gets a start when nothing is due, in a second slot the first left unused by a start, and in
  // every START_EVERY days of offers kept, so the filed projects never starve it.
  const since = iso(ms(w.day) - (START_EVERY - 1) * DAY), days = offers.map((o) => o.slice(0, 10)).filter(dateOf).sort();
  const started = (from: string) => offers.some((o) => o.slice(11) === START && o.slice(0, 10) >= from && o.slice(0, 10) <= w.day);
  const start = fresh.length > 0 && !started(w.day)
    && ((!due.length && !moved) || moved === 1 || (!!days.length && days[0] <= since && !started(since)));
  const p = start ? undefined : due[0];
  if (p) out.push(`Project turn: one step on ${p.name} (projects/${p.name}/project.md, due ${p.due || "now"}${p.waits ? ", waits on someone: look for the answer first" : ""}${tries(p) ? `, offers since its last turn: ${tries(p)}` : ""}).`);
  else if (start) {
    // Eight a day, so all come round.
    const at = ((ms(w.day) / DAY) * 8) % fresh.length;
    out.push(`Project turn: ${all.length ? "a start" : "no project has a file yet"}. Start the file of one goal of his among these open items: ${[...fresh.slice(at), ...fresh.slice(0, at)].slice(0, 8).join(", ")}.`);
  } else return none(out.join(" "));
  out.push(`Read /opt/cain/project-turn.md and follow it; ${w.asked === false ? "one question to him from it at most, through projects.ts ask"
    : `no question to him from it today (${w.asked ? "he has one already" : "whether he has one already can't be told"})`}. Not his go on anything.`);
  return { words: out.join(" "), offer: p?.name ?? START };
}

// Reads: a regular file of a sane size, never through a link, and (inside) within the record. ENOENT is "none".
type Got = string | null | "none";
const kind = (path: string) => { try { return lstatSync(path); } catch (e: any) { return e?.code === "ENOENT" ? "none" : null; } };
function inRecord(record: string) {
  const s = kind(record);
  if (s === "none" || s === null || s.isSymbolicLink() || !s.isDirectory()) return null;
  const root = realpathSync(record);
  return (path: string) => { try { const r = realpathSync(path); return r === root || r.startsWith(root + sep); } catch { return false; } };
}
function plain(path: string, inside?: (p: string) => boolean): Got {
  const s = kind(path);
  if (s === "none") return "none";
  if (!s || !s.isFile() || s.size > 200_000 || (inside && !inside(path))) return null;
  try { return readFileSync(path, "utf8"); } catch { return null; }
}
const known = (g: Got) => (g === "none" ? null : g);
const cells = (l: string) => l.split("|").slice(1).map((c) => c.trim());
function openItems(text: string | null): string[] | null {
  const part = /^## +open[ \t\r]*\n([\s\S]*?)(?=^## |(?![\s\S]))/im.exec(text ?? "")?.[1];
  return part === undefined ? null : part.split("\n").map((l) => cells(l)[0] ?? "").filter((id) => ITEM.test(id));
}
function siteLines(text: string | null): Map<string, Row> | null {
  const rows = (text ?? "").split("\n").map(cells), cols = rows.find((c) => c[0] === "Id");
  if (!cols || !["Area", "Move", "Status"].every((k) => cols.includes(k))) return null;
  const at = (c: string[], k: string) => c[cols.indexOf(k)] ?? "";
  return new Map(rows.filter((c) => ITEM.test(c[0] ?? "")).map((c) => [c[0], { area: at(c, "Area"), move: at(c, "Move"), status: at(c, "Status") }]));
}
function heldBy(text: string | null): Set<string> | null {
  if (text === null) return null;
  try {
    const h = JSON.parse(text)?.holds;
    if (!h || typeof h !== "object" || Array.isArray(h)) return null;
    const ids = Object.keys(h);
    if (!ids.every((k) => h[k] && typeof h[k] === "object" && typeof h[k].holder === "string")) return null;
    return new Set(ids.filter((k) => h[k].holder !== "cain"));
  } catch { return null; }
}
// A question of Cain's posted today (answered or not) or still up, by the link's list of cards (rewritten every minute).
export function askedToday(text: string | null, day: string, tz: string, now: number): boolean | null {
  if (text === null) return null;
  try {
    const v = JSON.parse(text);
    if (!v || typeof v.written_at !== "number" || !Array.isArray(v.cards) || !(Math.abs(now - v.written_at) <= 180_000)) return null;
    return v.cards.some((c: any) => c?.kind === "ask" && (c.live || new Date(c.posted ?? 0).toLocaleDateString("en-CA", { timeZone: tz }) === day));
  } catch { return null; }
}
// Today's mark, kept when a turn's question went out (projects.ts ask): a day, outside any sweep. "none" is first use.
export function marked(g: Got, day: string): boolean | null {
  if (g === "none") return false;
  if (g === null || !/^(\d{4}-\d{2}-\d{2})?\s*$/.test(g)) return null;
  return g.trim() === day;
}
const askFile = (env: Record<string, string | undefined>) => env.PROJECT_ASKS ?? "/data/work/project-asks";
const ownDay = (tz: string, now: Date) => now.toLocaleDateString("en-CA", { timeZone: tz });

export function read(day: string, env: Record<string, string | undefined> = process.env, now = new Date(), usage = true): World {
  const record = env.RECORD_DIR ?? "/data/record", root = join(record, "projects"), p = paths(env), inside = inRecord(record);
  const w: World = { day, files: [], bad: [], stop: [], open: null, site: null, held: null, offers: null, low: null, asked: null };
  if (!inside) { w.stop.push("the record folder can't be read, or is a link"); return w; }
  const top = kind(root);
  if (top !== "none") {
    let names: string[] | null = null;
    try { if (top && top.isDirectory() && !top.isSymbolicLink() && inside(root)) names = readdirSync(root).sort(); } catch { /* said below */ }
    if (!names) w.stop.push("projects/ can't be read, or is a link");
    for (const n of names ?? []) {
      const s = kind(join(root, n));
      if (s && s !== "none" && !s.isSymbolicLink() && !s.isDirectory()) continue;      // a loose file: not a project
      if (!s || s === "none" || s.isSymbolicLink()) { w.bad.push("a project folder that is a link, or can't be read"); continue; }
      if (!NAME.test(n)) { w.bad.push("a folder whose name doesn't fit (letters, digits, dot, dash, underscore)"); continue; }
      const t = plain(join(root, n, "project.md"), inside);
      if (t === "none") continue;                                                         // not a project yet
      if (t === null) w.bad.push("a project.md that can't be read, or is a link");
      else w.files.push({ name: n, text: t });
    }
  }
  w.open = openItems(known(plain(join(record, "state/PENDING.md"), inside)));
  w.site = siteLines(known(plain(join(record, "state/surface.md"), inside)));
  w.held = heldBy(known(plain(env.HOLDS_FILE ?? "/data/record-holds.json")));
  const o = plain(env.PROJECT_OFFERS ?? "/data/project-offers");
  w.offers = o === "none" ? [] : o === null ? null : o.split("\n");
  const mark = marked(plain(askFile(env)), day), cards = askedToday(known(plain(env.CAIN_CARDS ?? "/data/trust/cards.json")), day, p.tz, now.getTime());
  w.asked = mark === true || cards === true ? true : mark === null || cards === null ? null : false;
  if (usage) {
    try {   // The plan's floor only: a turn runs no paid review seat.
      const v = decide("other", { ...readings({ settingsFile: p.settings, spendFile: p.spend, tz: p.tz, now }), seats: [] }, now);
      w.low = v.ok === false ? v.why : null;
    } catch { w.low = "the usage guard can't be read"; }
  }
  return w;
}

// Just before a turn's record write: is the project still a verified open row that no one else holds?
export function check(w: World, name: string): string {
  const stop = stops({ ...w, offers: [] }), f = w.files.find((x) => x.name === name);   // offers are the check-in's, not his
  if (stop.length) return `no: ${stop.join("; ")}`;
  if (!f) return "no: there is no readable project file of that name";
  const p = parse(name, f.text, w.day);
  if (!p.row) return "no: its file has no usable row";
  if (!w.open!.includes(p.row)) return `no: ${p.row} is not in the open list`;
  if (!w.site!.has(p.row) || w.site!.get(p.row)!.move === "parked") return `no: ${p.row} has no line on his site, or is parked`;
  if (w.held!.has(p.row)) return `no: ${p.row} is held by another session`;
  return `ok ${p.row}`;
}

// Before a turn's one question: keeps today's mark first, so a second can't follow, and says no when it can't.
export function ask(env: Record<string, string | undefined> = process.env, now = new Date()): string {
  const day = ownDay(paths(env).tz, now), w = read(day, env, now, false);
  if (w.asked !== false) return `no: ${w.asked ? "he has a question today already" : "whether he has one today can't be told"}`;
  const f = askFile(env);
  try { writeFileSync(`${f}.tmp`, `${day}\n`); renameSync(`${f}.tmp`, f); } catch { return "no: today's mark couldn't be kept"; }
  return marked(plain(f), day) === true ? "ok" : "no: today's mark couldn't be read back";
}

if (import.meta.main) {
  const [cmd, arg] = process.argv.slice(2), env = process.env;
  if (cmd === "line") { const r = line(read(arg)); console.log(`${r.words}\n${r.offer}`); }
  else if (cmd === "check" || cmd === "ask") {
    const r = cmd === "ask" ? ask() : NAME.test(arg ?? "") ? check(read(ownDay(paths(env).tz, new Date()), env, new Date(), false), arg) : "no: that is no project name";
    console.log(r); process.exit(r.startsWith("ok") ? 0 : 1);
  } else { console.error("projects.ts line <day> | check <name> | ask"); process.exit(2); }
}

// Which of the owner's projects is due for a step (Cain 0.35.8), from projects/<name>/project.md in his record.
// checkin.sh ends the 12:30 and 5:30 check-ins with its line; Cain follows project-turn.md. Only names, item ids and
// dates go into the line, never a file's words. It offers only a project whose file already exists: a file is opened
// outside a turn. It fails closed: when anything it needs can't be read or doesn't check out, it offers no turn and
// says why in one plain line, which asks for nothing.
//   projects.ts line <YYYY-MM-DD>   the check-in's words (may be empty), then the project offered, or -
//   projects.ts check <name>        just before a turn's record write: "ok <row>" only while it is open, eligible,
//                                   unheld and readable
//   projects.ts keep <day> <name>   once the check-in is in: adds "<day> <name>" to the offers file
//   projects.ts morning <day>       the morning's line when the same no-step fault was first seen on an earlier day
//   projects.ts wired <hook> <settings>  exit 0 only when the settings Claude loads run that hook before every tool
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync,
  unlinkSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, dirname, join, resolve, sep } from "node:path";
import { decide, paths, readings } from "./guard.ts";

const PER_DAY = 2;       // project turns a day, at most
const WEEK = 7;          // among the due, one with nothing waited on and no turn for this many days goes first
const ROOM = 600;        // the most a diagnostic line holds, so the turn and its offer always fit
const LATE = 3;          // days due and unpicked before it is called overdue
const DAY = 86_400_000;
export const TELL = "Projects: tell Dane in one line: ";   // a fault of the App's own that he must hear (CLAUDE.md, Check-ins 5)
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/, ITEM = /^[A-Z][A-Z0-9._-]*\d[A-Z0-9._-]*$/;

type Row = { area: string; move: string; status: string };
export type World = {
  day: string; files: { name: string; text: string | null }[];
  bad: string[];             // what in projects/ can't be used, said without its name
  stop: string[];            // what keeps every step back (a link, a folder that can't be read)
  open: string[] | null;     // null: the open list can't be read
  site: Map<string, Row> | null; held: Set<string> | null;
  offers: string[] | null;   // "<day> <name>" for each check-in that went in; null: can't be read
  low: string | null;        // why the usage guard holds this work, if it does
};

const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const dateOf = (v = "") => { const d = /^\d{4}-\d{2}-\d{2}(?!\S)/.exec(v)?.[0] ?? ""; return ms(d) && iso(ms(d)) === d ? d : ""; };

// A field that is missing or can't be read is a fault, never a reason to drop the project.
export function parse(name: string, text: string | null, day: string) {
  const p = { name, row: "", order: "", next: "", last: "", waits: false, done: false, faults: [] as string[] };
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
  if (!p.row) p.faults.push("row is missing");
  p.waits = !/^(nothing|none|no one)\b\W*$/i.test(f.waits_on ?? "nothing");
  p.last = dateOf(f.last_turn);
  if (!p.last || p.last > day) { p.faults.push("last_turn is no date up to today"); p.last = ""; }
  p.next = p.order = dateOf(f.next_by);                     // next: as written, never before it; order: the week's rule
  if (!p.next) p.faults.push("next_by is no date");
  else if (!p.waits && p.last && ms(p.next) > ms(p.last) + WEEK * DAY) p.order = iso(ms(p.last) + WEEK * DAY);
  return p;
}
type Project = ReturnType<typeof parse>;
const clip = (s: string) => (s.length > ROOM ? `${s.slice(0, ROOM - 13).trimEnd()} (cut short).` : s);

// What keeps every step back, in plain words; empty when the record's lists and the files around it read well.
function stops(w: World): string[] {
  return [...w.stop, ...(w.open ? [] : ["the open list (state/PENDING.md) can't be read"]),
    ...(w.site ? [] : ["his site's table (state/surface.md) can't be read"]),
    ...(w.held ? [] : ["the record keeper's holds can't be read"]), ...(w.offers ? [] : ["the list of past offers can't be read"])];
}

// The check-in's judgement, shared by line and check. no: why no turn can be offered ("" says nothing). Otherwise the
// projects due for a step, best first, and what keeps the others out, said as facts.
function assess(w: World): { no: string } | { due: Project[]; notes: string[]; late: (p: Project) => boolean } {
  if (w.low) return { no: `Projects paused: ${w.low}.` };
  const stop = stops(w);
  if (stop.length) return { no: clip(`Projects: no step now, ${stop.join("; ")}.`) };
  const all = w.files.map((f) => parse(f.name, f.text, w.day)).filter((p) => !p.done);
  // Any project that can't be read in full stops every turn: its last turn and its row are unknown.
  const faults = [...w.bad, ...all.filter((p) => p.faults.length).map((p) => `${p.name} (${p.faults.join(", ")})`)];
  if (faults.length) return { no: clip(`Projects: no step now, a project file can't be used: ${faults.join("; ")}.`) };
  if (all.filter((p) => p.last === w.day).length >= PER_DAY) return { no: "" };
  const open = w.open!, site = w.site!, held = w.held!, offers = w.offers!, notes: string[] = [];
  const why = (p: Project) => !open.includes(p.row) ? `${p.row} is not in the open list` : !site.has(p.row) ? `${p.row} has no line on his site`
    : site.get(p.row)!.move === "parked" ? `${p.row} is parked` : held.has(p.row) ? `${p.row} is held by another session` : "";
  for (const p of all) if (why(p)) notes.push(`${p.name} (${why(p)})`);
  const ok = all.filter((p) => !why(p));

  const offered = (name: string, since: string) => offers.filter((o) => o.slice(11) === name && o.slice(0, 10) > since).length;
  // Overdue: due by its own next_by for LATE days, and not offered in them.
  const lateBy = iso(ms(w.day) - LATE * DAY);
  const late = (p: Project) => !!p.next && p.next <= lateBy && p.last < w.day && !offered(p.name, lateBy);
  const unsaid = ok.filter((p) => late(p) && !/^overdue since/i.test(site.get(p.row)!.status));
  // Offered twice since it last moved, it goes behind the others, so one never done holds none up.
  const rank = (p: Project) => `${1000 + Math.floor(offered(p.name, p.last) / 2)} ${p.order} ${p.name}`;
  const due = ok.filter((p) => p.next <= w.day && p.last !== w.day).sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
  const others = unsaid.filter((p) => p !== due[0]);
  if (others.length) notes.push(`past their date: ${others.map((p) => `${p.name} (${p.row}, since ${p.next})`).join(", ")}`);
  return { due, notes, late: (p) => unsaid.includes(p) };
}

export function line(w: World): { words: string; offer: string } {
  const a = assess(w), none = (words = "") => ({ words, offer: "-" });
  if ("no" in a) return none(a.no);
  const notes = a.notes.length ? clip(`Projects, for your notes only (nothing to change now): ${a.notes.join("; ")}.`) : "";
  const p = a.due[0], offers = w.offers!;
  if (!p) return none(notes);
  const tries = offers.filter((o) => o.slice(11) === p.name && o.slice(0, 10) > p.last).length;
  const turn = `Project turn: one step on ${p.name} (projects/${p.name}/project.md, due ${p.next}`
    + `${a.late(p) ? `, past its date since ${p.next} and not shown so on his site` : ""}`
    + `${p.waits ? ", waits on someone: look for the answer first" : ""}${tries ? `, offers since its last turn: ${tries}` : ""}).`
    + " Read /opt/cain/project-turn.md and follow it. No question to him from it. Not his go on anything.";
  return { words: [notes, turn].filter(Boolean).join(" "), offer: p.name };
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

export function read(day: string, env: Record<string, string | undefined> = process.env, now = new Date(), usage = true): World {
  const record = env.RECORD_DIR ?? "/data/record", root = join(record, "projects"), p = paths(env), inside = inRecord(record);
  const w: World = { day, files: [], bad: [], stop: [], open: null, site: null, held: null, offers: null, low: null };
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
      if (t === "none") w.bad.push("a project folder with no project.md");                // a file is opened outside a turn
      else if (t === null) w.bad.push("a project.md that can't be read, or is a link");
      else w.files.push({ name: n, text: t });
    }
  }
  w.open = openItems(known(plain(join(record, "state/PENDING.md"), inside)));
  w.site = siteLines(known(plain(join(record, "state/surface.md"), inside)));
  w.held = heldBy(known(plain(env.HOLDS_FILE ?? "/data/record-holds.json")));
  const o = plain(env.PROJECT_OFFERS ?? "/data/project-offers");
  w.offers = o === "none" ? [] : o === null ? null : o.split("\n");
  if (usage) {
    try {   // The plan's floor only: a turn runs no paid review seat.
      const v = decide("other", { ...readings({ settingsFile: p.settings, spendFile: p.spend, tz: p.tz, now }), seats: [] }, now);
      w.low = v.ok === false ? v.why : null;
    } catch { w.low = "the usage guard can't be read"; }
  }
  return w;
}

// Just before a turn's record write: is the project still one the check-in could offer (every file readable, under the
// day's cap, its row open, on his site, unparked and unheld, and due)? The offers are the check-in's, not the turn's.
export function check(w: World, name: string): string {
  const a = assess({ ...w, offers: w.offers ?? [] });
  if ("no" in a) return `no: ${a.no.replace(/^Projects: no step now, /, "") || `${PER_DAY} projects moved today already`}`;
  const f = w.files.find((x) => x.name === name), p = a.due.find((x) => x.name === name);
  if (!f) return "no: there is no readable project file of that name";
  if (!p) return `no: ${name} is not due for a step now${a.notes.some((n) => n.startsWith(`${name} (`)) ? `, ${a.notes.find((n) => n.startsWith(`${name} (`))}` : ""}`;
  return `ok ${p.row}`;
}

// A small state file of this picker's, replaced whole: the new text goes into a new file of a random name, made
// exclusively (never through a link) in its own folder, which is made if missing and must be a real folder reached
// through no link; every byte is written (a short write is followed by the rest, and a write that makes no progress
// fails), synced, then renamed over the old one. One that can't be read is left as it is.
type Write = (fd: number, buf: Uint8Array, off: number, len: number) => number;
const writeAll: Write = (fd, buf, off, len) => writeSync(fd, buf, off, len);
export function replace(file: string, next: (old: string) => string, write: Write = writeAll, root = "/data"): string {
  const dir = dirname(file);
  if (dir !== root && !dir.startsWith(root + sep)) return "no: its folder is outside the App's data";
  if (kind(dir) === "none") try { mkdirSync(dir, { mode: 0o700 }); } catch { return "no: its folder couldn't be made"; }
  const d = kind(dir);
  let real = "";
  try { real = realpathSync(dir); } catch { /* said below */ }
  if (!d || d === "none" || d.isSymbolicLink() || !d.isDirectory() || real !== dir || !(real === root || real.startsWith(root + sep))) return "no: its folder is a link or can't be used";
  const old = plain(file);
  if (old === null) return `no: the ${basename(file)} file can't be read`;
  const buf = Buffer.from(next(old === "none" ? "" : old));
  const tmp = join(dir, `.${basename(file)}.${randomBytes(12).toString("hex")}`);
  let fd = -1, made = false;
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    made = true;
    for (let at = 0; at < buf.length;) {
      const n = write(fd, buf, at, buf.length - at);
      if (!Number.isInteger(n) || n <= 0 || n > buf.length - at) throw new Error("short write");
      at += n;
    }
    fsyncSync(fd); closeSync(fd); fd = -1;
    renameSync(tmp, file);
  } catch {
    if (fd >= 0) try { closeSync(fd); } catch { /* gone */ }
    if (made) try { unlinkSync(tmp); } catch { /* nothing to take back */ }   // never a file this didn't make
    return `no: the ${basename(file)} file couldn't be written`;
  }
  return "ok";
}

const dataRoot = (env: Record<string, string | undefined>) => resolve(env.CAIN_DATA ?? "/data");   // the tests' own folder

// Once a check-in is in: the offers file (the picker's record of what it offered) gets "<day> <name>", the newest 200 kept.
export function keep(day: string, name: string, env: Record<string, string | undefined> = process.env, write?: Write): string {
  if (!dateOf(day) || day !== day.trim() || !NAME.test(name)) return "no: that is no day and project name";
  return replace(resolve(env.PROJECT_OFFERS ?? "/data/project-offers"),
    (old) => [...old.split("\n").filter(Boolean).slice(-199), `${day} ${name}`].join("\n") + "\n", write, dataRoot(env));
}

// The no-step fault (0.35.8): what stops every step, kept with when it was first seen ("<ms> <why>"), so that one still
// there on a later day (the check-in's own day) is named that morning. The usage guard's pause hides no fault. Returns
// the morning's line, a line when its note can't be kept, or "".
const NOSTEP = "Projects: no step now, ", NOSTUCK = "Projects stuck";
export function fault(w: World, env: Record<string, string | undefined> = process.env, now = new Date(), write?: Write): string {
  const a = assess({ ...w, low: null }), t = now.getTime();
  const why = "no" in a && a.no.startsWith(NOSTEP) ? a.no.slice(NOSTEP.length).replace(/\.$/, "") : "";
  const file = resolve(env.PROJECT_FAULT ?? "/data/project-fault"), old = plain(file);
  const m = typeof old === "string" ? /^(\d+) (.*)\n?$/.exec(old) : null, since = m && m[2] === why ? Number(m[1]) : t;
  if (since === t && (why || (old !== "none" && old !== ""))
    && replace(file, () => (why ? `${t} ${why}\n` : ""), write, dataRoot(env)) !== "ok") return `${TELL}the App can't keep its note of project faults.`;
  const seen = new Date(since).toLocaleDateString("en-CA", { timeZone: paths(env).tz });
  return why && seen < w.day ? `Projects stuck since ${seen}: no project step since then, ${why}.` : "";
}

// The safeguard is wired only when the settings Claude loads (/etc/claude-code/managed-settings.json) run its hook, by
// that exact path, before every tool (a PreToolUse entry matching all of them) and block when it fails. A file that is
// there but not registered runs nothing.
export function wired(hook: string, settings: string | null): boolean {
  try {
    const pre = JSON.parse(settings ?? "")?.hooks?.PreToolUse;
    return Array.isArray(pre) && pre.some((e: any) => [undefined, "", "*"].includes(e?.matcher) && Array.isArray(e?.hooks)
      && e.hooks.some((h: any) => h?.type === "command" && typeof h.command === "string" && h.command.split(/\s+/).includes(hook)
        && (h.onFailure === "block" || /\|\|\s*exit 2\s*$/.test(h.command))));
  } catch { return false; }
}

if (import.meta.main) {
  const [cmd, arg, more] = process.argv.slice(2), env = process.env;
  const ownDay = () => new Date().toLocaleDateString("en-CA", { timeZone: paths(env).tz });
  if (cmd === "line") {   // a fault note that can't be kept is said too; a lasting fault waits for the morning
    const w = read(arg), r = line(w), f = fault(w, env);
    console.log(`${[r.words, f.startsWith(NOSTUCK) ? "" : f].filter(Boolean).join(" ")}\n${r.offer}`);
  }
  else if (cmd === "wired") process.exit(!!arg && wired(arg, known(plain(more ?? ""))) ? 0 : 1);
  else if (cmd === "morning") console.log(fault(read(arg, env, new Date(), false), env));
  else if (cmd === "check" || cmd === "keep") {
    const r = cmd === "keep" ? keep(arg ?? "", more ?? "", env)
      : NAME.test(arg ?? "") ? check(read(ownDay(), env, new Date(), false), arg) : "no: that is no project name";
    console.log(r); process.exit(r.startsWith("ok") ? 0 : 1);
  } else { console.error("projects.ts line <day> | morning <day> | check <name> | keep <day> <name> | wired <hook> <settings>"); process.exit(2); }
}

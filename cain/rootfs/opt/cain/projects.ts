// The project manager's picking (Cain 0.35.7). Each live project of the owner's is one small file in his private
// record, projects/<name>/project.md. This works out which one is due for its next step, so no model has to
// remember. checkin.sh runs it as root for the 12:30 and 5:30 check-ins and ends the check-in with its line; Cain
// then takes one step by /opt/cain/project-turn.md, which is read only for that job. It reads files and writes none.
//   projects.ts line <YYYY-MM-DD> <1230|1730>   the check-in's words (may be empty), then the project offered, or -
//   projects.ts check <file> <name>             whether a project file can be used (record.sh project-check)
// Only names, item ids and dates go into the line, cleaned: never the file's own words.
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { decide, paths, readings } from "./guard.ts";

export const PER_DAY = 2;              // project turns a day, at most
export const QUIET_DAYS = 7;           // with nothing waited on, a project comes up this long after its last turn at the latest
export const CARDS_FRESH_MS = 3 * 60_000;
const MAX_BYTES = 200_000, DAY = 86_400_000;
const NAME = /^[a-z0-9][a-z0-9-]{0,59}$/, ITEM = /^[A-Z][A-Z0-9._-]{0,19}$/;

export type Project = { name: string; row: string; due: string; last: string; waits: boolean; done: boolean; faults: string[] };
export type Row = { id: string; area: string; move: string; status: string };
export type World = {
  day: string; files: { name: string; text: string | null }[];
  open: string[] | null;               // the open items, oldest first; null: the list can't be read
  site: Map<string, Row>; held: Set<string>;
  offers: { day: string; name: string }[];
  low: string | null;                  // why the usage guard holds this work, if it does
  asked: boolean | null;               // whether he has a question today already; null: can't tell
};

const real = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const dateOf = (v: string) => { const d = v.slice(0, 10); try { return /^\S{10}(\s|$)/.test(v) && real(d) ? d : ""; } catch { return ""; } };
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const between = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

// One file. A field that is missing or can't be read is a fault, said by name; the project is never dropped for it.
export function parse(name: string, text: string | null, day: string): Project {
  const p: Project = { name, row: "", due: "", last: "", waits: false, done: false, faults: [] };
  const head = text === null ? null : /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (!head) { p.faults.push(text === null ? "it can't be read" : "no header between --- lines"); return p; }
  const f: Record<string, string> = {}, lines = head[1].split(/\r?\n/);
  lines.forEach((l, i) => {
    const m = /^([a-z_]+):[ \t]*(.*?)[ \t]*$/.exec(l);
    // A value may also stand on the indented lines under its name.
    if (m) f[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2") || (/^\s+\S/.test(lines[i + 1] ?? "") ? lines[i + 1].trim() : "");
  });
  if (dateOf(f.done ?? "")) { p.done = true; return p; }
  p.row = (f.row ?? "").toUpperCase();
  if (!ITEM.test(p.row)) p.faults.push("no row (its item in the open list)");
  for (const k of ["goal", "next_step", "waits_on", "sources"]) if (!f[k]) p.faults.push(`no ${k}`);
  p.waits = !!f.waits_on && !/^(nothing|no one|none)\b/i.test(f.waits_on);
  p.last = dateOf(f.last_turn ?? "");
  if (!p.last) p.faults.push("last_turn is no date");
  else if (p.last > day) { p.faults.push("last_turn is in the future"); p.last = ""; }
  p.due = dateOf(f.next_by ?? "");
  if (!p.due) p.faults.push("next_by is no date");
  // Nothing in its way and a far date: it comes up within the week all the same.
  else if (!p.waits && p.last && p.due > plus(p.last, QUIET_DAYS)) p.due = plus(p.last, QUIET_DAYS);
  return p;
}

export function line(w: World): { words: string; offer: string } {
  const all = w.files.map((f) => parse(f.name, f.text, w.day)).filter((p) => !p.done);
  for (const p of all) if (w.open && p.row && !w.open.includes(p.row)) p.faults.push(`${ITEM.test(p.row) ? p.row : "its row"} is not in the open list`);
  const out: string[] = [];
  let offer = "-";
  const broken = all.filter((p) => p.faults.length);
  if (broken.length) out.push(`Project files to fix first: ${broken.map((p) => `${p.name} (${p.faults.join(", ")})`).join("; ")}.`);

  // Past its date shows on his site until it has moved; checked against the site's own line, not remembered.
  const late = all.filter((p) => p.due && p.due < w.day && p.last < w.day);
  const shows = (p: Project) => /^overdue since/i.test(w.site.get(p.row)?.status ?? "");
  const unsaid = late.filter((p) => !shows(p)), stale = all.filter((p) => !late.includes(p) && p.due && shows(p));
  if (unsaid.length) out.push(`Projects past their date and not shown so on his site: ${unsaid.map((p) => `${p.name} (${p.row || "no row"}, since ${p.due})`).join("; ")}. Start each one's Status there with "Overdue since <that day>:".`);
  if (stale.length) out.push(`No longer overdue, though his site says so: ${stale.map((p) => p.name).join(", ")}.`);

  const moved = all.filter((p) => p.last === w.day).length;
  // Offered twice since it last moved, a project goes behind the others, so one that never gets done holds none up.
  const tries = (p: Project) => w.offers.filter((o) => o.name === p.name && o.day > p.last).length;
  const rank = (p: Project): [number, string, string] => [Math.floor(tries(p) / 2), p.due || w.day, p.name];
  const due = all.filter((p) => (!p.due || p.due <= w.day) && p.last !== w.day && !w.held.has(p.row))
    .sort((a, b) => { const x = rank(a), y = rank(b); return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : x[2] < y[2] ? -1 : 1); });
  const covered = new Set(all.map((p) => p.row));
  const fresh = (w.open ?? []).filter((id) => {
    const s = w.site.get(id);
    return !covered.has(id) && !w.held.has(id) && s?.area !== "dock" && s?.move !== "parked";
  });
  const ask = w.asked === null ? "no question to him from it today (whether he has one already can't be told)"
    : w.asked ? "no question to him from it today (he has one already)" : "one question to him from it at most";
  const how = `Read /opt/cain/project-turn.md and follow it; ${ask}. Not his go on anything.`;
  if (moved < PER_DAY && (due.length || (!moved && fresh.length))) {
    if (w.low) out.push(`Project turn: none now, ${w.low}.`);
    else if (due.length) {
      const p = due[0], n = tries(p);
      offer = p.name;
      out.push(`Project turn: one step on ${p.name} (projects/${p.name}/project.md, ${p.due ? `due ${p.due}${p.due < w.day ? `, ${between(p.due, w.day)} days over` : ""}` : "no date"}`
        + `${p.waits ? ", it waits on someone: look for the answer first" : ""}${n ? `, offered ${n} time${n === 1 ? "" : "s"} with no turn written` : ""}). ${how}`);
    } else {
      // Nothing due: one more project of his gets its file. Eight at a time, moving on each day, so all come round.
      const at = (Math.floor(Date.parse(w.day) / DAY) * 8) % fresh.length;
      const some = [...fresh.slice(at), ...fresh.slice(0, at)].slice(0, 8);
      out.push(`Project turn: ${all.length ? "none is due" : "no project has a file yet"}. Start the file of one goal of his among these open items, if one is a goal with more than one step left: ${some.join(", ")}. ${how}`);
    }
  }
  return { words: out.join(" "), offer };
}

// -- reading the files --------------------------------------------------------------------------------------------
const plain = (path: string): string | null => {      // a regular file of a sane size, never through a link
  try { const s = lstatSync(path); return s.isFile() && s.size <= MAX_BYTES ? readFileSync(path, "utf8") : null; } catch { return null; }
};
const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function openItems(text: string | null): string[] | null {
  if (text === null) return null;
  const ids: string[] = [];
  let open = false, seen = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^## /.test(l)) { open = /^##\s+open\s*$/i.test(l); seen ||= open; }
    else if (open && l.startsWith("|")) { const id = cells(l)[0]; if (ITEM.test(id) && /\d/.test(id)) ids.push(id); }
  }
  return seen ? ids : null;
}
export function siteLines(text: string | null): Map<string, Row> {
  const out = new Map<string, Row>();
  let cols: string[] = [];
  for (const l of (text ?? "").split(/\r?\n/)) {
    if (!l.startsWith("|")) continue;
    const c = cells(l);
    if (c[0] === "Id") { cols = c; continue; }
    const at = (k: string) => c[cols.indexOf(k)] ?? "";
    if (cols.length && ITEM.test(c[0])) out.set(c[0], { id: c[0], area: at("Area"), move: at("Move"), status: at("Status") });
  }
  return out;
}
// A question of Cain's posted today, by the link's own list of cards; null when that list is missing or old.
export function askedToday(text: string | null, day: string, tz: string, now: number): boolean | null {
  try {
    const v = JSON.parse(text!);
    if (!Array.isArray(v.cards) || !(Math.abs(now - v.written_at) <= CARDS_FRESH_MS)) return null;
    return v.cards.some((c: any) => c.kind === "ask" && (c.live || new Date(c.posted ?? 0).toLocaleDateString("en-CA", { timeZone: tz }) === day));
  } catch { return null; }
}

export function read(day: string, env: Record<string, string | undefined> = process.env, now = new Date()): World | null {
  const record = env.RECORD_DIR ?? "/data/record", root = join(record, "projects");
  let names: string[];
  try { names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && NAME.test(d.name)).map((d) => d.name).sort(); }
  catch { return null; }
  const files = names.flatMap((name) => {
    try { lstatSync(join(root, name, "project.md")); } catch (e: any) { if (e?.code === "ENOENT") return []; }
    return [{ name, text: plain(join(root, name, "project.md")) }];
  });
  let held = new Set<string>();
  try {
    const h = JSON.parse(plain(env.HOLDS_FILE ?? "/data/record-holds.json")!).holds ?? {};
    held = new Set(Object.keys(h).filter((k) => h[k]?.holder && h[k].holder !== "cain"));
  } catch { /* the check-in itself says when the holds can't be read */ }
  const p = paths(env);
  // The plan's floor only: a turn runs no paid review seat, so their caps don't hold it.
  const v = decide("other", { ...readings({ settingsFile: p.settings, spendFile: p.spend, tz: p.tz, now }), seats: [] }, now);
  return { day, files, held, open: openItems(plain(join(record, "state/PENDING.md"))), site: siteLines(plain(join(record, "state/surface.md"))),
    offers: (plain(env.PROJECT_OFFERS ?? "/data/checkins/offers") ?? "").split("\n").map((l) => l.split(" ")).filter((c) => c.length === 2).map(([d, name]) => ({ day: d, name })),
    low: v.ok ? null : v.why, asked: askedToday(plain(env.CAIN_CARDS ?? "/data/trust/cards.json"), day, p.tz, now.getTime()) };
}

if (import.meta.main) {
  const [cmd, a, b] = process.argv.slice(2);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: process.env.CHECKIN_TZ ?? "America/New_York" });
  if (cmd === "line" && real(a ?? "")) {
    const w = read(a);
    const r = w ? line(w) : { words: "Project turn: none, the record's projects folder can't be read.", offer: "-" };
    console.log(`${r.words}\n${r.offer}`);
  } else if (cmd === "check" && a && NAME.test(b ?? "")) {
    const p = parse(b, plain(a), today);
    console.log(p.faults.length ? `can't be used: ${p.faults.join(", ")}` : p.done ? "good: done, it won't come up again" : `good: comes up ${p.due}`);
    process.exit(p.faults.length ? 1 : 0);
  } else { console.error("usage: projects.ts line <YYYY-MM-DD> <1230|1730> | check <file> <name>"); process.exit(2); }
}

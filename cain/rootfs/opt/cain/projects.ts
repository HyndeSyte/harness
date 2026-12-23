// Which of the owner's projects is due for a step (Cain 0.35.7), from one file each in his record,
// projects/<name>/project.md. checkin.sh ends the 12:30 and 5:30 check-ins with its line; Cain then follows
// project-turn.md. It writes nothing, and only names, item ids and dates go into the line, never a file's words.
//   projects.ts line <YYYY-MM-DD>     the check-in's words (may be empty), then the project offered, or -
//   projects.ts check <file> <name>   whether a project file can be used (record.sh project-check)
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { decide, paths, readings } from "./guard.ts";

const PER_DAY = 2;               // project turns a day, at most
const WEEK = 7;                  // with nothing waited on, a project comes up this many days after its last turn at the latest
const MAX_BYTES = 200_000, DAY = 86_400_000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/, ITEM = /^[A-Z][A-Z0-9._-]*\d[A-Z0-9._-]*$/;

type Site = Map<string, { area: string; move: string; status: string }>;
export type World = {
  day: string; files: { name: string; text: string | null }[];
  open: string[] | null; site: Site; held: Set<string>;     // open: null when the list can't be read
  offers: string[];                                         // "<day> <name>" for each check-in that went in
  low: string | null;                                       // why the usage guard holds this work, if it does
  asked: boolean | null;                                    // he has a question today already; null: can't tell
};

const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const dateOf = (v = "") => { const d = /^\d{4}-\d{2}-\d{2}(?!\S)/.exec(v)?.[0] ?? ""; return ms(d) && iso(ms(d)) === d ? d : ""; };

// A field that is missing or can't be read is a fault, said by name; the project is never dropped for it.
export function parse(name: string, text: string | null, day: string) {
  const p = { name, row: "", due: "", last: "", waits: false, done: false, faults: [] as string[] };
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
  p.due = dateOf(f.next_by);
  if (!p.due) p.faults.push("next_by is no date");
  else if (!p.waits && p.last && ms(p.due) > ms(p.last) + WEEK * DAY) p.due = iso(ms(p.last) + WEEK * DAY);
  return p;
}

export function line(w: World): { words: string; offer: string } {
  const all = w.files.map((f) => parse(f.name, f.text, w.day)).filter((p) => !p.done), out: string[] = [];
  for (const p of all) if (p.row && w.open && !w.open.includes(p.row)) p.faults.push(`${p.row} is not in the open list`);
  const broken = all.filter((p) => p.faults.length);
  if (broken.length) out.push(`Project files to fix first: ${broken.map((p) => `${p.name} (${p.faults.join(", ")})`).join("; ")}.`);

  // Past its date shows on his site until it moves: checked against the site's own line.
  const unsaid = all.filter((p) => p.due && p.due < w.day && p.last < w.day && !/^overdue since/i.test(w.site.get(p.row)?.status ?? ""));
  if (unsaid.length) out.push(`Projects past their date and not shown so on his site: ${unsaid.map((p) => `${p.name} (${p.row}, since ${p.due})`).join("; ")}. Start each one's Status there with "Overdue since <that day>:".`);

  const moved = all.filter((p) => p.last === w.day).length;
  // Offered twice since it last moved, it goes behind the others, so one never done holds none up.
  const tries = (p: { name: string; last: string }) => w.offers.filter((o) => o.slice(11) === p.name && o.slice(0, 10) > p.last).length;
  const rank = (p: (typeof all)[0]) => `${1000 + Math.floor(tries(p) / 2)} ${p.due || w.day} ${p.name}`;
  const due = all.filter((p) => (p.due || w.day) <= w.day && p.last !== w.day && !w.held.has(p.row)).sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
  const fresh = (w.open ?? []).filter((id) => !w.held.has(id) && !all.some((p) => p.row === id)
    && w.site.get(id)?.area !== "dock" && w.site.get(id)?.move !== "parked");
  if (moved >= PER_DAY || !(due.length || (!moved && fresh.length))) return { words: out.join(" "), offer: "-" };
  if (w.low) return { words: [...out, `Project turn: none now, ${w.low}.`].join(" "), offer: "-" };
  const p = due[0];
  if (p) out.push(`Project turn: one step on ${p.name} (projects/${p.name}/project.md, due ${p.due || "now"}${p.waits ? ", waits on someone: look for the answer first" : ""}${tries(p) ? `, offers since its last turn: ${tries(p)}` : ""}).`);
  else {
    // Nothing due: one more goal of his gets its file. Eight are named, moving on each day, so all come round.
    const at = ((ms(w.day) / DAY) * 8) % fresh.length;
    out.push(`Project turn: ${all.length ? "none is due" : "no project has a file yet"}. Start the file of one goal of his among these open items: ${[...fresh.slice(at), ...fresh.slice(0, at)].slice(0, 8).join(", ")}.`);
  }
  out.push(`Read /opt/cain/project-turn.md and follow it; ${w.asked === false ? "one question to him from it at most"
    : `no question to him from it today (${w.asked ? "he has one already" : "whether he has one already can't be told"})`}. Not his go on anything.`);
  return { words: out.join(" "), offer: p?.name ?? "-" };
}

const plain = (path: string): string | null => {      // a regular file of a sane size, never through a link
  try { const s = lstatSync(path); return s.isFile() && s.size <= MAX_BYTES ? readFileSync(path, "utf8") : null; } catch { return null; }
};
const cells = (l: string) => l.split("|").slice(1).map((c) => c.trim());
export function openItems(text: string | null): string[] | null {
  const part = /^## +open[ \t\r]*\n([\s\S]*?)(?=^## |(?![\s\S]))/im.exec(text ?? "")?.[1];
  return part === undefined ? null : part.split("\n").map((l) => cells(l)[0] ?? "").filter((id) => ITEM.test(id));
}
export function siteLines(text: string | null): Site {
  const rows = (text ?? "").split("\n").map(cells), cols = rows.find((c) => c[0] === "Id") ?? [];
  const at = (c: string[], k: string) => c[cols.indexOf(k)] ?? "";
  return new Map(rows.filter((c) => ITEM.test(c[0] ?? "")).map((c) => [c[0], { area: at(c, "Area"), move: at(c, "Move"), status: at(c, "Status") }]));
}
// A question of Cain's posted today or still up, by the link's own list of cards, rewritten every minute.
export function askedToday(text: string | null, day: string, tz: string, now: number): boolean | null {
  try {
    const v = JSON.parse(text!);
    if (!(Math.abs(now - v.written_at) <= 180_000)) return null;
    return v.cards.some((c: any) => c.kind === "ask" && (c.live || new Date(c.posted ?? 0).toLocaleDateString("en-CA", { timeZone: tz }) === day));
  } catch { return null; }
}

export function read(day: string, env: Record<string, string | undefined> = process.env, now = new Date()): World {
  const record = env.RECORD_DIR ?? "/data/record", root = join(record, "projects"), p = paths(env);
  const files = readdirSync(root).filter((n) => NAME.test(n) && readdirSafe(join(root, n)).includes("project.md"))
    .map((name) => ({ name, text: plain(join(root, name, "project.md")) }));
  let holds: Record<string, { holder?: string }> = {};
  try { holds = JSON.parse(plain(env.HOLDS_FILE ?? "/data/record-holds.json")!).holds ?? {}; } catch { /* the check-in says so itself */ }
  // The plan's floor only: a turn runs no paid review seat, so their caps don't hold it.
  const v = decide("other", { ...readings({ settingsFile: p.settings, spendFile: p.spend, tz: p.tz, now }), seats: [] }, now);
  return { day, files, held: new Set(Object.keys(holds).filter((k) => holds[k]?.holder !== "cain")),
    open: openItems(plain(join(record, "state/PENDING.md"))), site: siteLines(plain(join(record, "state/surface.md"))),
    offers: (plain(env.PROJECT_OFFERS ?? "/data/checkins/offers") ?? "").split("\n"), low: v.ok === false ? v.why : null,
    asked: askedToday(plain(env.CAIN_CARDS ?? "/data/trust/cards.json"), day, p.tz, now.getTime()) };
}
function readdirSafe(d: string): string[] { try { return readdirSync(d); } catch { return []; } }

if (import.meta.main) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "line") { const r = line(read(a)); console.log(`${r.words}\n${r.offer}`); }
  else {
    const p = parse(b, plain(a), new Date().toLocaleDateString("en-CA", { timeZone: paths().tz }));
    console.log(p.faults.length ? `can't be used: ${p.faults.join(", ")}` : `good: ${p.done ? "done" : `comes up ${p.due}`}`);
    process.exit(p.faults.length ? 1 : 0);
  }
}

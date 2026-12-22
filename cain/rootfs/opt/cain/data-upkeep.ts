// What /data holds, once a day, run by services.d/cain/run as root. The nightly Home Assistant backup takes all of
// /data but config.yaml's backup_exclude, so what grows here makes every backup bigger.
//   1. The leftovers nothing else clears are pruned (PRUNES): each one is made again when it's needed, or is a status
//      whose full text is in the record's own request log. What lies in Cain's folders is deleted as him, never as root.
//   2. One log line says how much /data holds, its biggest folders and which grew most: folder names and sizes only.
//      The sizes are kept in /data/data-sizes.json (root's, 0600), one entry a day, the last KEEP_DAYS.
// It never fails the App: a step that can't run is said in the log and the rest goes on.
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const KEEP_DAYS = 30;
const DAY = 86_400_000;

export interface Prune { what: string; as: "root" | "cain"; dir: string; find: string[] }
// find's own -mtime +N: older than N whole days. No -L, so a link is never followed.
export const PRUNES: Prune[] = [
  // Bun keeps a compiled copy of each source over 50 KB it runs, one more for every version of it, and never clears them.
  { what: "Bun's compiled copies", as: "root", dir: ".bun/install/cache/@t@", find: ["-maxdepth", "1", "-type", "f", "-name", "*.pile", "-mtime", "+30", "-delete"] },
  { what: "Bun's compiled copies of Cain's", as: "cain", dir: "cain/.bun/install/cache/@t@", find: ["-maxdepth", "1", "-type", "f", "-name", "*.pile", "-mtime", "+30", "-delete"] },
  // Codex's plugin downloads: a run killed at its deadline leaves its half-made copy (openai/codex issue 39332).
  { what: "Codex's left download copies", as: "root", dir: "codex/.tmp", find: ["-mindepth", "1", "-maxdepth", "1", "-type", "d", "(", "-name", "plugins-clone-*", "-o", "-name", "plugins-backup-*", ")", "-mtime", "+1", "-exec", "rm", "-rf", "{}", "+"] },
  { what: "Codex's left download copies", as: "root", dir: "codex/.tmp/marketplaces/.staging", find: ["-mindepth", "1", "-maxdepth", "1", "-type", "d", "-mtime", "+1", "-exec", "rm", "-rf", "{}", "+"] },
  // One small file per record request, read only by `record.sh status`; the record keeps each one in log/requests.
  { what: "old record request statuses", as: "root", dir: "record-outcomes", find: ["-maxdepth", "1", "-type", "f", "-name", "*.json", "-mtime", "+30", "-delete"] },
];

export type Run = (cmd: string[]) => { code: number; out: string; err: string };
const run: Run = (cmd) => {
  const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe", timeout: 600_000 });
  return { code: p.exitCode ?? 99, out: p.stdout.toString(), err: p.stderr.toString() };
};

// asCain: the as-cain launcher, or "" the old way (he is root there, and his folder isn't made yet).
export function prune(data: string, asCain: string, exec: Run, say: (m: string) => void): void {
  let skipped = false;
  for (const p of PRUNES) {
    if (p.as === "cain" && !asCain) {
      if (!skipped) say("Cain's own folder isn't cleared: CAIN_AS is empty");
      skipped = true;
      continue;
    }
    const dir = join(data, p.dir), as = p.as === "cain" ? [asCain] : [];
    // Looked at as the same user, so a missing folder is no error and root never looks into his.
    if (exec([...as, "test", "-d", dir]).code !== 0) continue;
    const r = exec([...as, "find", dir, ...p.find]);
    if (r.code !== 0) say(`couldn't clear ${p.what}: ${r.err.split("\n")[0].slice(0, 160)}`);
  }
}

// The folders shown one level further in, each one the App or a tool lays out; every other folder of /data is one
// figure, so no name from inside Cain's work or the record gets into the log.
const OPEN = new Set(["", "cain", "cain/.claude", "codex", "surface-feed", "link", "c1", "c1/before"]);
export const DU_DEPTH = 3;      // the deepest folder a row can name, cain/.claude/projects
// His home names only the tools' folders; the rest is one row, "cain other".
const CAIN_TOOLS = new Set([".claude", ".bun", ".cache", ".config"]);

// du's lines (kilobytes, a tab, the path) as the smallest set of rows that don't overlap. A folder that is opened
// keeps a row of its own ("codex itself") for what lies directly in it.
export function rowsOf(du: string, data: string): { total: number; rows: Record<string, number> } {
  const all = new Map<string, number>();
  for (const l of du.split("\n")) {
    const m = /^(\d+)\t(.+)$/.exec(l);
    if (!m || !(m[2] === data || m[2].startsWith(`${data}/`))) continue;
    all.set(m[2].slice(data.length + 1), Number(m[1]));
  }
  const parent = (k: string) => (k.includes("/") ? k.slice(0, k.lastIndexOf("/")) : "");
  const rows: Record<string, number> = {}, inside = new Map<string, number>();
  for (const [k, kb] of all) {
    if (k === "" || !OPEN.has(parent(k)) || (parent(k) === "cain" && !CAIN_TOOLS.has(k.slice(5)))) continue;
    inside.set(parent(k), (inside.get(parent(k)) ?? 0) + kb);
    if (!OPEN.has(k)) rows[k] = kb;
  }
  for (const k of OPEN) if (all.has(k)) rows[k === "" ? "loose files" : k === "cain" ? "cain other" : `${k} itself`] = Math.max(0, all.get(k)! - (inside.get(k) ?? 0));
  return { total: all.get("") ?? 0, rows };
}

export interface Day { at: number; total: number; files: number; rows: Record<string, number> }
const mb = (kb: number) => `${Math.round(kb / 1024)} MB`;
const name = (k: string) => k.replace(/[^A-Za-z0-9 ._/@-]/g, "?").slice(0, 80);

// The log line: today against the newest entry at least a week old, or the oldest there is.
export function line(now: Day, past: Day[]): string {
  const top = Object.entries(now.rows).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([k, v]) => `${name(k)} ${mb(v)}`);
  let s = `/data holds ${mb(now.total)} in ${now.files} files and folders. Biggest: ${top.join(", ")}.`;
  const old = past.filter((d) => now.at - d.at >= 7 * DAY).at(-1) ?? past[0];
  const days = old ? (now.at - old.at) / DAY : 0;
  if (!old || days < 0.8) return `${s} No earlier day to compare with yet.`;
  const grew = Object.keys({ ...old.rows, ...now.rows }).map((k) => [k, (now.rows[k] ?? 0) - (old.rows[k] ?? 0)] as const)
    .filter(([, d]) => d >= 1024).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, d]) => `${name(k)} +${mb(d)}`);
  const all = now.total - old.total;
  s += ` In ${days.toFixed(1)} days: ${all < 0 ? "-" : "+"}${mb(Math.abs(all))}${grew.length ? `, most in ${grew.join(", ")}` : ""}.`;
  return s;
}

const isDay = (d: any): d is Day => !!d && [d.at, d.total, d.files].every(Number.isFinite) && !!d.rows && typeof d.rows === "object"
  && Object.values(d.rows).every(Number.isFinite);
export function readDays(file: string): Day[] {
  try { const x = JSON.parse(readFileSync(file, "utf8")); return Array.isArray(x) ? x.filter(isDay) : []; } catch { return []; }
}

export function report(data: string, exec: Run, now: number, say: (m: string) => void): void {
  // -x: this disk only. du leaves with 1 when a file went away meanwhile, so its lines are what counts.
  const du = rowsOf(exec(["du", "-xk", `--max-depth=${DU_DEPTH}`, data]).out, data);
  if (!du.total) return say("couldn't measure /data");
  const files = Number(/^(\d+)\t/.exec(exec(["du", "-xs", "--inodes", data]).out)?.[1] ?? 0);
  const file = join(data, "data-sizes.json");
  const past = readDays(file).filter((d) => d.at <= now), today: Day = { at: now, total: du.total, files, rows: du.rows };
  say(line(today, past));
  if (past.length && now - past.at(-1)!.at < 0.8 * DAY) return;      // a restart: the day has its entry
  // Rows under 1 MB aren't kept, so the file stays small.
  const kept = { ...today, rows: Object.fromEntries(Object.entries(du.rows).filter(([, kb]) => kb >= 1024)) };
  writeFileSync(`${file}.tmp`, JSON.stringify([...past, kept].slice(-KEEP_DAYS)), { mode: 0o600 });
  chmodSync(`${file}.tmp`, 0o600);
  renameSync(`${file}.tmp`, file);
}

if (import.meta.main) {
  const say = (m: string) => console.log(`[data] ${m}`);
  const data = process.env.CAIN_DATA_DIR ?? "/data";
  for (const step of [() => prune(data, process.env.CAIN_AS ?? "", run, say), () => report(data, run, Date.now(), say)])
    try { step(); } catch (e) { say(`a step didn't finish: ${String((e as Error).message).slice(0, 160)}`); }
}

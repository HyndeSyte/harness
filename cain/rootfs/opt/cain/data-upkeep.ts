// Once a day, as root: old leftovers in /data are cleared (LEFTOVERS, all this may ever delete), and one log line says how
// much /data holds and its biggest folders. The nightly backup takes all of /data but config.yaml's backup_exclude.
//
// services.d/cain/run starts it beside notice.sh's tick, a minute after each start and every 10 minutes, and most of those
// find nothing due: the mark in /data says when the last run began, so a restart neither repeats a run nor puts one off.
// A run counts as failed from its beginning until it ends well, so one that is cut off counts too. Cain hears, through
// the App's relay queue, when TOLD_AFTER in a row failed, and again after each AGAIN more; a run that ends well starts the
// count over, and he hears only once the day's mark is kept. With no place to keep the mark nothing runs, and Cain hears
// that once, then again after each AGAIN days while it lasts (noMark).
import { appendFileSync, existsSync, lstatSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DAY = 86_400_000;
export const TOLD_AFTER = 3, AGAIN = 30;
export const SETTLE = 30 * 60_000;
const MARK = "data-upkeep.json", STAMP = "data-upkeep-told.json";

// Each lies directly in one named folder, is a leftover by its own tool's naming, and is old by find's -mtime (+30: over 30
// days). What lies in Cain's folder is deleted as him, never as root.
//   *.pile              Bun's compiled copy of a source file, one more for every version of it. Made again at the next run.
//   plugins-clone-*, plugins-backup-*, marketplace-upgrade-*   Codex's half-made plugin downloads, which it never clears
//                       (openai/codex issues 16004 and 39332). A live one lasts minutes. Codex downloads its plugins again.
const PILES = ["-type", "f", "-name", "*.pile", "-mtime", "+30", "-delete"];
const HALF = (...names: string[]) => ["-type", "d", "(", ...names.flatMap((n, i) => [...(i ? ["-o"] : []), "-name", n]), ")", "-mtime", "+7", "-exec", "rm", "-rf", "--", "{}", "+"];
export const LEFTOVERS: { what: string; his?: boolean; dir: string; find: string[] }[] = [
  { what: "Bun's compiled copies", dir: ".bun/install/cache/@t@", find: PILES },
  { what: "Bun's compiled copies in Cain's folder", his: true, dir: "cain/.bun/install/cache/@t@", find: PILES },
  { what: "Codex's half-made downloads", dir: "codex/.tmp", find: HALF("plugins-clone-*", "plugins-backup-*") },
  { what: "Codex's half-made upgrades", dir: "codex/.tmp/marketplaces/.staging", find: HALF("marketplace-upgrade-*") },
];

export type Run = (cmd: string[]) => { code: number; out: string; err: string };
export interface Env { data: string; run: string; queue: string; asCain: string; exec: Run; now: number; log: (m: string) => void }
interface Mark { at: number; failed: number; told: number }   // told: the count Cain last heard, 0 when he hasn't

// A folder reached through real folders only: false when it isn't there, an error when a link or a file is in its place.
function real(data: string, dir: string): boolean {
  let at = data;
  for (const part of dir.split("/")) {
    const s = lstatSync((at = join(at, part)), { throwIfNoEntry: false });
    if (!s) return false;
    if (!s.isDirectory()) throw new Error("a link or a file is in the folder's place");
  }
  return true;
}

// A name on the disk may be one Cain made, so only plain characters of it reach the log.
const plain = (s: string) => s.replace(/[^\w.\/@ -]/g, "?");

function clear(e: Env): string[] {
  const failed: string[] = [];
  for (const l of LEFTOVERS) try {
    if (!real(e.data, l.dir)) continue;
    if (l.his && !e.asCain) { e.log(`${l.what} aren't cleared: Cain doesn't run as his own user`); continue; }
    const r = e.exec([...(l.his ? [e.asCain] : []), "find", `${e.data}/${l.dir}`, "-ignore_readdir_race", "-mindepth", "1", "-maxdepth", "1", ...l.find]);
    if (r.code !== 0) { e.log(`${l.what}: ${plain(r.err.split("\n")[0].slice(0, 200))}`); throw new Error(`find ended with ${r.code}`); }
  } catch (x) { failed.push(`${l.what}: ${(x as Error).message.slice(0, 100)}`); }
  return failed;
}

// /data's own folders, and these further in; no other name from inside Cain's folders or the record gets into the log.
const SHOWN = new Set(["cain/.claude", "cain/.claude/projects", "cain/.cache", "cain/.bun", "codex/.tmp", "link/repo.git", "surface-feed/mirror", "surface-feed/run"]);
export function sizeLine(du: string, data: string): string | null {
  const rows = du.split("\0").map((r) => /^(\d+)\t([^]+)$/.exec(r)).flatMap((m) => (m ? [{ kb: Number(m[1]), name: m[2].slice(data.length + 1) }] : []));
  const mb = (kb: number) => `${Math.round(kb / 1024)} MB`, all = rows.find((r) => !r.name);
  if (!all) return null;
  const big = rows.filter((r) => r.name && (!r.name.includes("/") || SHOWN.has(r.name))).sort((a, b) => b.kb - a.kb).slice(0, 6);
  return `/data holds ${mb(all.kb)}. Biggest: ${big.map((r) => `${plain(r.name)} ${mb(r.kb)}`).join(", ")}`;
}

// The App is stopped while its own (cold) backup or an install is made, so nothing runs then. What it can know is that one is
// near: a Ship run asked for its pass, or this version first started, within SETTLE, or the App is restarting itself.
const installing = (e: Env) => existsSync(join(e.run, "self-restart")) || ["trust/ship-passes.json", "probe/install.json"].some((f) => {
  const s = statSync(join(e.data, f), { throwIfNoEntry: false });
  return !!s && Math.abs(e.now - s.mtimeMs) < SETTLE;
});

// The way notice.sh appends to the queue (umask 077, >>): a new queue is root's and 0600, and one already there keeps its
// owner and mode.
export const relay = (queue: string, text: string) => appendFileSync(queue, JSON.stringify({ text }) + "\n", { mode: 0o600 });

const say = (e: Env, text: string, next: string) => {
  try { relay(e.queue, `${text} File it as a note on P384 for the laptop session. Nothing to tell him.`); return true; }
  catch { e.log(`Cain couldn't be told of it: tried again at the next ${next}`); return false; }
};

// With no mark every tick comes this far, so the notice keeps its own stamp: the UTC day Cain last heard it, in memory and,
// where it takes one, in /run. It is tried on each tick until it is queued, then again after each AGAIN days.
let toldDay: number | null = null;
export const restart = () => { toldDay = null; };    // for tests: what a new process starts from
function noMark(e: Env, text: string) {
  const stamp = join(e.run, STAMP), today = Math.floor(e.now / DAY);
  const last = toldDay ?? (() => { try { return Number(JSON.parse(readFileSync(stamp, "utf8")).day); } catch { return NaN; } })();
  if (Math.abs(today - last) < AGAIN || !say(e, text, "tick")) return;   // either way round, as for the mark
  toldDay = today;
  try { writeFileSync(stamp, JSON.stringify({ day: today }), { mode: 0o600 }); }
  catch { e.log("/run takes no stamp of the notice, so a restart may tell Cain again"); }
}

export function upkeep(e: Env): "not due" | "waits" | "done" | "failed" {
  // The mark is kept in /run only while /data can't take it (a full disk), so such a day has one run too.
  const [spare, kept] = [join(e.run, MARK), join(e.data, MARK)];
  const read = (f: string): Mark | null => {
    try { const m = JSON.parse(readFileSync(f, "utf8")); return Number.isFinite(m.at) && Number.isFinite(m.failed) ? m : null; } catch { return null; }
  };
  const save = (m: Mark) => {
    const put = (f: string) => { writeFileSync(`${f}.tmp`, JSON.stringify(m), { mode: 0o600 }); renameSync(`${f}.tmp`, f); };
    try { put(kept); } catch { return put(spare); }
    try { rmSync(spare, { force: true }); } catch { /* a spare left behind is older than the kept mark, which is read */ }
  };
  // Nothing before the first save can throw: read takes any mark it can't read as none, and the newer mark is the one read.
  const old = [read(spare), read(kept)].reduce<Mark | null>((a, b) => (a && (!b || a.at >= b.at) ? a : b), null);
  // Either way round: a clock set back by a day or more must not put the next run off until it has caught up.
  if (old && Math.abs(e.now - old.at) < DAY) return "not due";
  let before = "";               // what went wrong before the run could begin: a failure like any other
  try { if (installing(e)) return "waits"; } catch (x) { before = `before the run: ${(x as Error).message.slice(0, 100)}`; }
  const m: Mark = { at: e.now, failed: old?.failed ?? 0, told: Number(old?.told) || 0 };
  const tell = (why: string, n = m.failed) => {
    if (n < TOLD_AFTER || (m.told && n - m.told < AGAIN)) return;
    if (say(e, `The Cain App's daily upkeep of /data failed ${n} days in a row (${why}), so old leftovers stay and backups may grow.`, "run")) { m.told = n; save(m); }
  };
  const cut = m.failed;
  m.failed++;
  if (before) e.log(`failed (${m.failed} days in a row): ${before}`);
  try { save(m); }               // before anything is deleted: with no mark there is no run
  catch (x) {
    const why = `neither /data nor /run takes its mark: ${(x as Error).message.slice(0, 100)}`;
    e.log(`didn't run: ${why}`);
    noMark(e, `The Cain App's daily upkeep of /data can't run (${before ? `${before}; ` : ""}${why}), so old leftovers stay and backups may grow.`);
    return "failed";
  }
  toldDay = null;
  try { rmSync(join(e.run, STAMP), { force: true }); } catch { /* the stamp only holds the notice back AGAIN days */ }
  tell("the last run was cut off, or this couldn't be told then", cut);
  if (before) { tell(before); return "failed"; }
  const failed = clear(e);
  const du = e.exec(["du", "-0xk", "--max-depth=3", e.data]);
  let line = sizeLine(du.out, e.data);
  // du ends with 1 when a file went away meanwhile, which is no failure; any other error leaves its total short.
  if (du.code !== 0 && !du.err.trim().split("\n").every((l) => /: No such file or directory$/.test(l))) {
    e.log(`du: ${plain(du.err.split("\n")[0].slice(0, 200))}`);
    failed.push(line ? `du ended with ${du.code}, so the size is partial` : `du ended with ${du.code}`);
    if (line) line += `. Partial: du ended with ${du.code}`;
  }
  if (!line) failed.push("/data couldn't be measured");
  if (failed.length) tell(failed.join("; "));
  else { m.failed = 0; m.told = 0; }
  if (line) e.log(`${line}. Failed days in a row: ${m.failed}`);
  if (failed.length) e.log(`failed (${m.failed} days in a row): ${failed.join("; ")}`);
  save(m);
  return failed.length ? "failed" : "done";
}

if (import.meta.main) {
  const log = (m: string) => console.log(`[data] ${m}`);
  const exec: Run = (cmd) => {
    const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe", timeout: 600_000 });
    return { code: p.exitCode ?? 99, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  try { upkeep({ data: "/data", run: "/run/cain", queue: process.env.RELAY_QUEUE ?? "/data/relay.queue", asCain: process.env.CAIN_AS ?? "", exec, now: Date.now(), log }); }
  catch (x) { log(`didn't run: ${String((x as Error).message).slice(0, 200)}`); }
}

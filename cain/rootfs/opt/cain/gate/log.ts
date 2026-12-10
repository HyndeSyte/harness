// The gate's report log (piece D): one JSON line per send point where a rule would have
// done something, in Cain's own folder, written by the link and by the reply hook. Only
// up to 60 characters around each hit are kept, never the whole message. Kept under
// about a megabyte: a full log moves aside to .1, replacing the one before.
//
// Written without blocking (fs.promises), and it never throws: nothing on a send or a tap
// waits on it, and a log that can't be written is itself only logged. Within a process the
// appends go one at a time, in order, so two in the same tick can't both move a full log
// aside (the second would move the new log over .1, and the full one would be lost).
import { appendFile, mkdir, rename, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";

export const GATE_LOG = process.env.CAIN_GATE_LOG ?? "/data/work/gate-report.jsonl";
export const GATE_LOG_MAX = 1_000_000;

let queue: Promise<void> = Promise.resolve();   // the last append in line; it never rejects

// Settles once this entry is written, or its failure logged: the hook awaits it before it exits.
export function appendGate(entry: object, path = GATE_LOG, max = GATE_LOG_MAX,
                           log: (line: string) => void = () => {}): Promise<void> {
  const run = queue.then(() => write(entry, path, max, log)).catch(() => {});
  queue = run;
  return run;
}

async function write(entry: object, path: string, max: number, log: (line: string) => void): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    try { if ((await stat(path)).size > max) await rename(path, `${path}.1`); } catch { /* no log yet */ }
    await appendFile(path, JSON.stringify(entry) + "\n");
  } catch (e) {
    try { log(`couldn't log the gate's report: ${String(e).slice(0, 80)}`); } catch { /* nowhere left to say it */ }
  }
}

// How long the gate's report keeps a hit (Cain 0.28.11): its excerpts are pieces of messages, so
// none stays past GATE_KEEP_DAYS. The link sweeps it hourly (pruneGate): the current log moves aside
// to .1 once its first entry is older than half that, and .1 is deleted once its last write is older
// than half that. So with an hourly sweep no hit is kept more than GATE_KEEP_DAYS. Only renames and a
// delete, so an append from the reply hook in another process at the same moment is never lost.
// The replay's report (link/publish.ts REPLAY_FILE) is deleted at the same age.
export const GATE_KEEP_DAYS = 30;
const HALF_MS = (GATE_KEEP_DAYS / 2 - 1) * 86_400_000;   // 14 days: two halves and the sweeps stay under 30

function atMs(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
}

async function firstAt(path: string): Promise<number | null> {
  const f = Bun.file(path);
  if (!(await f.exists())) return null;
  const head = await f.slice(0, 64 * 1024).text();
  const line = head.split("\n", 1)[0];
  try { return atMs(JSON.parse(line)?.at); } catch { return null; }
}

// Returns what it removed or moved, as counts only (never a line of the log).
export function pruneGate(now: number, path = GATE_LOG, extra: string[] = [],
                          log: (line: string) => void = () => {}): Promise<{ moved: number; removed: number }> {
  const done = { moved: 0, removed: 0 };
  const run = queue.then(async () => {
    try {
      const old = `${path}.1`;
      try { if (now - (await stat(old)).mtimeMs > HALF_MS) { await unlink(old); done.removed++; } } catch { /* none */ }
      const first = await firstAt(path).catch(() => null);
      // A log whose first line can't be read as a dated entry is moved aside too: it can't be dated.
      const there = await stat(path).then(() => true, () => false);
      if (there && (first === null || now - first > HALF_MS)) {
        try { await rename(path, old); done.moved++; } catch { /* gone meanwhile */ }
      }
      for (const p of extra) {
        try { if (now - (await stat(p)).mtimeMs > GATE_KEEP_DAYS * 86_400_000 - 2 * 3_600_000) { await unlink(p); done.removed++; } } catch { /* none */ }
      }
    } catch (e) {
      try { log(`couldn't prune the gate's report: ${String(e).slice(0, 80)}`); } catch { /* nowhere left */ }
    }
  }).catch(() => {});
  queue = run;
  return run.then(() => done);
}

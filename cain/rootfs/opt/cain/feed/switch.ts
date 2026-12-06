// The site filter's switch (Cain 0.27.5; review round 1 of 0.27.5, points 1, 2 and 5): the files in root's feed folder
// (/data/surface-feed, 0711) that say which filter run waits on the owner and what he decided, shared by the three writers:
// the feed's tick (main.ts), the link's tap on the filter card (link/feed-switch.ts, core.ts feedDryTap) and the owner's shell
// command at the Pi (main.ts `enable <generation>`). Every write of the link's or the command's runs under the feed folder's own
// lock (lock.ts, `.lock`), the one the tick holds for its whole run, taken without waiting: a busy lock answers "busy, tap again",
// so a tap and a tick never wait on each other.
//
// - `pending` (root's 0600, JSON): the one approval request that waits: its generation (16 hex, random, never reused), the run's
//   id (a content fingerprint, which can recur across runs), the filter digest it was made under (`owner`) and the exporter's
//   code (`exporter`). Only the feed writes it; a tap or the command consumes it.
// - `enabled` and `declined` (root's 0600): `<run id> <generation> <filter digest> <exporter>`, the whole binding of the request
//   answered. Written only by commit() below, after it re-read `pending` under the lock and found exactly that generation. Review
//   round 2 of 0.27.5, point 1: one decision per generation, exclusive: commit reads both files first and refuses an answer when
//   the other one already names that generation ("decided"), so a generation is never both turned on and kept off. An `enabled`
//   holding a run id alone was written before 0.27.5 (by hand at the Pi): the feed still reads it, for a run made before
//   generations only (a later run with the same id is a new request with its own generation, so it never matches; point 3).
// Each is written whole: a temp file, synced, renamed, the folder synced. Nothing is truncated before its source is read.
import { closeSync, constants, fstatSync, fsyncSync, openSync, readSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { takeLock } from "./lock.ts";

export const RUN_ID = /^[0-9a-f]{16}$/;
export const GEN = /^[0-9a-f]{16}$/;
const HEX16 = /^[0-9a-f]{16}$/;
// A new generation: 64 random bits, so one is never made twice.
export const newGen = () => randomBytes(8).toString("hex");

// counts (review round 2 of 0.27.5, point 6): the run's counts, so the shell command can show what it would turn on.
export const COUNT_KEYS = ["rowsIn", "term", "word", "other", "up", "vocab", "allow"] as const;
export type Counts = Record<(typeof COUNT_KEYS)[number], number>;
export interface Pending { gen: string; id: string; owner: string; exporter: string; at: number; counts: Counts }
export type PendingRead = { state: "none" } | { state: "bad"; why: string } | { state: "ok"; rec: Pending };
// A decision file: the run, the generation he answered and the filter digest and exporter it was made under (gen, owner and
// exporter null: a run id alone, written before 0.27.5).
export interface Decision { id: string; gen: string | null; owner: string | null; exporter: string | null }

// A small file read through one descriptor with no link followed: missing, unusable (with why), or its text.
function readSmall(path: string, max: number): { missing: true } | { bad: string } | { text: string } {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (e) { return (e as NodeJS.ErrnoException)?.code === "ENOENT" ? { missing: true } : { bad: `it can't be opened (${(e as NodeJS.ErrnoException)?.code ?? "error"})` }; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { bad: "it isn't a plain file" };
    if (st.size > max) return { bad: "it is too large" };
    const b = Buffer.alloc(max);
    const n = readSync(fd, b, 0, max, 0);
    return { text: b.subarray(0, n).toString("utf8") };
  } catch (e) { return { bad: `it can't be read (${String((e as Error)?.message ?? e).slice(0, 40)})` }; }
  finally { closeSync(fd); }
}

export function pendingOf(v: unknown): Pending | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const s = (k: string, re: RegExp) => typeof o[k] === "string" && re.test(o[k] as string);
  if (!s("gen", GEN) || !s("id", RUN_ID) || !s("owner", HEX16) || !s("exporter", HEX16)) return null;
  if (typeof o.at !== "number" || !Number.isSafeInteger(o.at) || o.at < 0) return null;
  const c = o.counts as Record<string, unknown> | null;
  if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).length !== COUNT_KEYS.length) return null;
  if (!COUNT_KEYS.every((k) => typeof c[k] === "number" && Number.isSafeInteger(c[k]) && (c[k] as number) >= 0)) return null;
  const counts = Object.fromEntries(COUNT_KEYS.map((k) => [k, c[k] as number])) as Counts;
  return { gen: o.gen as string, id: o.id as string, owner: o.owner as string, exporter: o.exporter as string, at: o.at, counts };
}
export function readPending(dir: string): PendingRead {
  const r = readSmall(join(dir, "pending"), 1024);
  if ("missing" in r) return { state: "none" };
  if ("bad" in r) return { state: "bad", why: r.bad };
  let v: unknown;
  try { v = JSON.parse(r.text); } catch { return { state: "bad", why: "it isn't JSON" }; }
  const rec = pendingOf(v);
  return rec ? { state: "ok", rec } : { state: "bad", why: "it isn't one filter run's request" };
}
export const pendingText = (p: Pending) => `${JSON.stringify({ gen: p.gen, id: p.id, owner: p.owner, exporter: p.exporter, at: p.at, counts: p.counts })}\n`;

// A run id alone (before 0.27.5), or the whole binding; anything else (a run id and generation alone included) is no decision.
export function decisionOf(text: string): Decision | null {
  const m = /^([0-9a-f]{16})(?: ([0-9a-f]{16}) ([0-9a-f]{16}) ([0-9a-f]{16}))?$/.exec(text.trim());
  return m ? { id: m[1], gen: m[2] ?? null, owner: m[3] ?? null, exporter: m[4] ?? null } : null;
}
// enabled or declined; null when missing or not one decision.
export function readDecision(dir: string, name: "enabled" | "declined"): Decision | null {
  const r = readSmall(join(dir, name), 128);
  return "text" in r ? decisionOf(r.text) : null;
}
export const decisionText = (p: Pending) => `${p.id} ${p.gen} ${p.owner} ${p.exporter}\n`;
// Which answer names this generation, if either does (enabled read first; commit never lets both name it).
export function decidedFor(dir: string, gen: string): "enabled" | "declined" | null {
  if (readDecision(dir, "enabled")?.gen === gen) return "enabled";
  return readDecision(dir, "declined")?.gen === gen ? "declined" : null;
}

export function syncFolder(dir: string): void {
  const fd = openSync(dir, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
// Written whole: a temp file (0600), synced, renamed over the file, the folder synced. An error after the rename (the folder's
// sync) is thrown as Renamed: the new file may well be in place, so the caller reads it back rather than say nothing changed.
export class Renamed extends Error {}
export function writeSynced(path: string, body: string): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeSync(fd, body); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
  try { syncFolder(dirname(path)); } catch (e) { throw new Renamed(String((e as Error)?.message ?? e)); }
}
// Removed, the folder synced; a file already gone is fine.
export function removeSynced(path: string): void {
  try { unlinkSync(path); } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e; return; }
  syncFolder(dirname(path));
}

export type Commit =
  | { status: "done" | "already"; id: string }
  | { status: "decided"; id: string; was: "enabled" | "declined" }
  | { status: "busy" | "unreadable" | "none" | "other" | "failed" | "uncertain"; why: string };
// The non-blocking lock tried this many times, this far apart, before an answer is busy (review round 2 of 0.27.5, point 5): about
// 1.5 seconds, well inside the time his tap waits once it is acknowledged.
export const LOCK_TRIES = 7, LOCK_GAP_MS = 250;
// The owner's answer to one request, compare-and-commit under the feed folder's lock (never blocked on: tried again a few times,
// then busy): both decision files read first, then `pending` read again; it must name exactly this generation, then the decision
// is written (the whole binding, from pending) and `pending` consumed.
// already: this answer was written for this generation before (a tap told twice, an answer lost), nothing new written;
// decided: the other answer was, so this one is refused and the kept one reported (point 1: one decision per generation);
// busy: the feed (or another tap) held the lock throughout; unreadable: pending can't be read (try again); none: nothing waits and
// no answer names it; other: pending names another generation; failed: the lock or the write failed before the rename, so nothing
// changed; uncertain: the write was renamed into place but its folder's sync failed, and reading it back didn't show it (point 1:
// never "nothing changed" then; asking again reports what was kept).
export async function commit(dir: string, which: "enabled" | "declined", gen: string, o: { tries?: number; gapMs?: number; write?: typeof writeSynced } = {}): Promise<Commit> {
  if (!GEN.test(gen)) return { status: "failed", why: "that isn't a filter run's generation" };
  let fd: number | null = null;
  for (let i = 0, n = Math.max(1, o.tries ?? LOCK_TRIES); i < n; i++) {
    if (i) await Bun.sleep(o.gapMs ?? LOCK_GAP_MS);
    try { fd = takeLock(join(dir, ".lock")); }
    catch (e) { return { status: "failed", why: `the site's lock couldn't be taken (${String((e as Error)?.message ?? e).slice(0, 60)})` }; }
    if (fd !== null) break;
  }
  if (fd === null) return { status: "busy", why: "the site's feed is running" };
  try {
    const p = readPending(dir);
    const consume = () => {
      if (p.state === "ok" && p.rec.gen === gen) try { removeSynced(join(dir, "pending")); } catch { /* the feed consumes it */ }
    };
    const kept = decidedFor(dir, gen);
    if (kept) {
      consume();
      const id = readDecision(dir, kept)!.id;
      return kept === which ? { status: "already", id } : { status: "decided", id, was: kept };
    }
    if (p.state === "none") return { status: "none", why: "no filter run waits" };
    if (p.state === "bad") return { status: "unreadable", why: `the waiting run can't be read: ${p.why}` };
    if (p.rec.gen !== gen) return { status: "other", why: "another filter run waits" };
    try { (o.write ?? writeSynced)(join(dir, which), decisionText(p.rec)); }
    catch (e) {
      const why = String((e as Error)?.message ?? e).slice(0, 60);
      if (!(e instanceof Renamed)) return { status: "failed", why: `the site's ${which} file couldn't be written (${why})` };
      // Renamed, its folder's sync failed: what is on disk now is the outcome, read back under the lock.
      if (readDecision(dir, which)?.gen !== gen) return { status: "uncertain", why: `the site's ${which} file may not be kept (${why})` };
      try { syncFolder(dir); } catch { /* the file reads back; the next write syncs the folder again */ }
    }
    // Consumed: the decision stands whatever happens here (the feed removes a pending its decision already answers).
    consume();
    return { status: "done", id: p.rec.id };
  } finally { closeSync(fd); }
}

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
// - `enabled` and `declined` (root's 0600): `<run id> <generation>`. Written only by commit() below, after it re-read `pending`
//   under the lock and found exactly that generation. An `enabled` holding a run id alone was written before 0.27.5 (by hand at
//   the Pi): the feed still reads it, for a run made before generations only.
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

export interface Pending { gen: string; id: string; owner: string; exporter: string; at: number }
export type PendingRead = { state: "none" } | { state: "bad"; why: string } | { state: "ok"; rec: Pending };
// A decision file: the run and the generation he answered (gen null: a run id alone, written before 0.27.5).
export interface Decision { id: string; gen: string | null }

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
  return { gen: o.gen as string, id: o.id as string, owner: o.owner as string, exporter: o.exporter as string, at: o.at };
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
export const pendingText = (p: Pending) => `${JSON.stringify({ gen: p.gen, id: p.id, owner: p.owner, exporter: p.exporter, at: p.at })}\n`;

export function decisionOf(text: string): Decision | null {
  const m = /^([0-9a-f]{16})(?: ([0-9a-f]{16}))?$/.exec(text.trim());
  return m ? { id: m[1], gen: m[2] ?? null } : null;
}
// enabled or declined; null when missing or not one decision.
export function readDecision(dir: string, name: "enabled" | "declined"): Decision | null {
  const r = readSmall(join(dir, name), 64);
  return "text" in r ? decisionOf(r.text) : null;
}
export const decisionText = (id: string, gen: string) => `${id} ${gen}\n`;

export function syncFolder(dir: string): void {
  const fd = openSync(dir, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
// Written whole: a temp file (0600), synced, renamed over the file, the folder synced.
export function writeSynced(path: string, body: string): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeSync(fd, body); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
  syncFolder(dirname(path));
}
// Removed, the folder synced; a file already gone is fine.
export function removeSynced(path: string): void {
  try { unlinkSync(path); } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e; return; }
  syncFolder(dirname(path));
}

export type Commit =
  | { status: "done" | "already"; id: string }
  | { status: "busy" | "unreadable" | "none" | "other" | "failed"; why: string };
// The owner's answer to one request, compare-and-commit under the feed folder's lock (never waited on): `pending` read again,
// it must name exactly this generation, then the decision is written (`<id> <gen>`, whole) and `pending` consumed. A decision
// already written for this generation (a tap told twice, an answer lost) is "already", and writes nothing new.
// busy: the feed (or another tap) holds the lock; unreadable: pending can't be read (try again); none: nothing waits; other:
// pending names another generation; failed: the lock or the write failed.
export function commit(dir: string, which: "enabled" | "declined", gen: string): Commit {
  if (!GEN.test(gen)) return { status: "failed", why: "that isn't a filter run's generation" };
  let fd: number | null;
  try { fd = takeLock(join(dir, ".lock")); }
  catch (e) { return { status: "failed", why: `the site's lock couldn't be taken (${String((e as Error)?.message ?? e).slice(0, 60)})` }; }
  if (fd === null) return { status: "busy", why: "the site's feed is running" };
  try {
    const p = readPending(dir);
    const had = readDecision(dir, which);
    if (had?.gen === gen) {
      if (p.state === "ok" && p.rec.gen === gen) try { removeSynced(join(dir, "pending")); } catch { /* the feed consumes it */ }
      return { status: "already", id: had.id };
    }
    if (p.state === "none") return { status: "none", why: "no filter run waits" };
    if (p.state === "bad") return { status: "unreadable", why: `the waiting run can't be read: ${p.why}` };
    if (p.rec.gen !== gen) return { status: "other", why: "another filter run waits" };
    try { writeSynced(join(dir, which), decisionText(p.rec.id, gen)); }
    catch (e) { return { status: "failed", why: `the site's ${which} file couldn't be written (${String((e as Error)?.message ?? e).slice(0, 60)})` }; }
    // Consumed: the decision stands whatever happens here (the feed removes a pending its decision already answers).
    try { removeSynced(join(dir, "pending")); } catch { /* the feed's next tick consumes it */ }
    return { status: "done", id: p.rec.id };
  } finally { closeSync(fd); }
}

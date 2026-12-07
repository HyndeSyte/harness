// The site filter's switch (Cain 0.27.6; DOCS, The filter card): `pending`, `enabled` and `declined` in root's feed folder, read
// and written only under `.answers.lock`, held briefly for local work (commit, and the feed's own writes; the tick holds `.lock`).
import { closeSync, constants, fsyncSync, lstatSync, openSync, renameSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { takeLock } from "./lock.ts";
import { readNoFollow } from "./side.ts";

// The one feed folder, for the feed and the link.
export const FEED_DIR = "/data/surface-feed";
export const HEX16 = /^[0-9a-f]{16}$/;
export const newGen = () => randomBytes(8).toString("hex");
export const COUNT_KEYS = ["rowsIn", "term", "word", "other", "up", "vocab", "allow"] as const;
export type Counts = Record<(typeof COUNT_KEYS)[number], number>;
export interface Binding { id: string; gen: string; owner: string; exporter: string }
export interface Pending extends Binding { at: number; counts: Counts }
export interface Decision { id: string; gen: string | null; owner: string | null; exporter: string | null }
export type Read<T> = { state: "none" } | { state: "bad"; why: string } | { state: "ok"; rec: T };

function readSmall(path: string, max: number): Read<string> {
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) return { state: "none" };
    const b = readNoFollow(path, max);
    return typeof b === "string" ? { state: "bad", why: `it is ${b}` } : { state: "ok", rec: b.toString("utf8") };
  } catch (e) { return { state: "bad", why: `it can't be read (${String((e as Error)?.message ?? e).slice(0, 40)})` }; }
}

export function readPending(dir: string): Read<Pending> {
  const r = readSmall(join(dir, "pending"), 1024);
  if (r.state !== "ok") return r.state === "bad" ? { state: "bad", why: `pending: ${r.why}` } : r;
  let o: any;
  try { o = JSON.parse(r.rec); } catch { return { state: "bad", why: "pending isn't JSON" }; }
  const c = o?.counts, n = (x: unknown) => Number.isSafeInteger(x) && (x as number) >= 0;
  const ok = ["gen", "id", "owner", "exporter"].every((k) => HEX16.test(String(o?.[k]))) && n(o.at) && c && typeof c === "object"
    && Object.keys(c).length === COUNT_KEYS.length && COUNT_KEYS.every((k) => n(c[k]));
  return ok ? { state: "ok", rec: { gen: o.gen, id: o.id, owner: o.owner, exporter: o.exporter, at: o.at, counts: c } } : { state: "bad", why: "pending isn't one filter run's request" };
}
export const pendingText = (p: Pending) => `${JSON.stringify(p)}\n`;

export function readDecision(dir: string, name: "enabled" | "declined"): Read<Decision> {
  const r = readSmall(join(dir, name), 128);
  if (r.state !== "ok") return r.state === "bad" ? { state: "bad", why: `${name}: ${r.why}` } : r;
  const m = /^([0-9a-f]{16})(?: ([0-9a-f]{16}) ([0-9a-f]{16}) ([0-9a-f]{16}))?$/.exec(r.rec.trim());
  return m ? { state: "ok", rec: { id: m[1], gen: m[2] ?? null, owner: m[3] ?? null, exporter: m[4] ?? null } } : { state: "bad", why: `${name} isn't one decision` };
}
export const decisionText = (p: Binding) => `${p.id} ${p.gen} ${p.owner} ${p.exporter}\n`;
// An answer or a pending bound to exactly this request: run id, generation, filter digest and exporter.
export const bound = (d: Partial<Decision>, k: Partial<Binding>) =>
  d.id === k.id && d.gen === k.gen && d.owner === k.owner && d.exporter === k.exporter;
export const isBinding = (b: any): b is Binding => !!b && ["id", "gen", "owner", "exporter"].every((k) => HEX16.test(String(b[k])));
// Which answer is bound to this request; throws when either can't be read, or the folder can't be synced before one is confirmed.
export function decidedFor(dir: string, b: Binding, sync: typeof syncFolder = syncFolder): "enabled" | "declined" | null {
  for (const n of ["enabled", "declined"] as const) {
    const r = readDecision(dir, n);
    if (r.state === "bad") throw new Error(r.why);
    if (r.state === "ok" && bound(r.rec, b)) { sync(dir); return n; }   // review round 2, item 5: confirmed only once synced
  }
  return null;
}

export function syncFolder(dir: string, tries = 3): void {
  for (let i = 1; ; i++)
    try { const fd = openSync(dir, constants.O_RDONLY); try { fsyncSync(fd); } finally { closeSync(fd); } return; }
    catch (e) { if (i >= tries) throw e; }
}
// Written whole; an error after the rename is Renamed: the file may be in place.
export class Renamed extends Error {}
export function writeSynced(path: string, body: string): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeSync(fd, body); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(tmp, path);
  try { syncFolder(dirname(path)); } catch (e) { throw new Renamed(String((e as Error)?.message ?? e)); }
}
export function removeSynced(path: string): void {
  try { unlinkSync(path); } catch (e) { if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") throw e; return; }
  syncFolder(dirname(path));
}

// The answers lock, tried for about 1.5 s; null when another holder kept it.
export async function answersLock(dir: string, tries = 7): Promise<number | null> {
  for (let i = 0; i < tries; i++) {
    if (i) await Bun.sleep(250);
    const fd = takeLock(join(dir, ".answers.lock"));
    if (fd !== null) return fd;
  }
  return null;
}

export type Commit =
  | { status: "done" | "already"; id: string }
  | { status: "decided"; id: string; was: "enabled" | "declined" }
  | { status: "busy" | "unreadable" | "blocked" | "none" | "other" | "failed" | "uncertain"; why: string };
// His answer, under the answers lock: both answers read first (either unreadable: refused; the opposite one naming this
// generation: decided), then pending must name exactly it; the whole binding is written and pending consumed.
export async function commit(dir: string, which: "enabled" | "declined", b: Binding, o: { tries?: number; write?: typeof writeSynced; sync?: typeof syncFolder } = {}): Promise<Commit> {
  if (!isBinding(b)) return { status: "failed", why: "that isn't a filter run's request" };
  let fd: number | null;
  try { fd = await answersLock(dir, o.tries); }
  catch (e) { return { status: "failed", why: `the site's lock couldn't be taken (${String((e as Error)?.message ?? e).slice(0, 60)})` }; }
  if (fd === null) return { status: "busy", why: "the site's answers are being written" };
  try {
    const en = readDecision(dir, "enabled"), de = readDecision(dir, "declined");
    for (const r of [en, de]) if (r.state === "bad") return { status: "blocked", why: `an answer can't be read: ${r.why}` };
    const p = readPending(dir), mine = p.state === "ok" && bound(p.rec, b);
    const consume = () => { if (mine) try { removeSynced(join(dir, "pending")); } catch { /* the feed's step removes it */ } };
    const kept = en.state === "ok" && bound(en.rec, b) ? en : de.state === "ok" && bound(de.rec, b) ? de : null;
    if (kept?.state === "ok") {
      const was = kept === en ? "enabled" : "declined";
      // Review round 2, item 5: an answer already there is confirmed only once the folder is synced.
      try { (o.sync ?? syncFolder)(dir); } catch (e) { return { status: "uncertain", why: `the site's folder couldn't be synced (${String((e as Error)?.message ?? e).slice(0, 60)})` }; }
      consume();
      return was === which ? { status: "already", id: kept.rec.id } : { status: "decided", id: kept.rec.id, was };
    }
    if (p.state === "none") return { status: "none", why: "no filter run waits" };
    if (p.state === "bad") return { status: "unreadable", why: `the waiting run can't be read: ${p.why}` };
    if (!mine) return { status: "other", why: "another filter run waits" };
    try { (o.write ?? writeSynced)(join(dir, which), decisionText(p.rec)); }
    catch (e) {
      const why = String((e as Error)?.message ?? e).slice(0, 60);
      if (!(e instanceof Renamed)) return { status: "failed", why: `the site's ${which} file couldn't be written (${why})` };
      const back = readDecision(dir, which);
      if (back.state !== "ok" || !bound(back.rec, b)) return { status: "uncertain", why: `the site's ${which} file may not be kept (${why})` };
      try { (o.sync ?? syncFolder)(dir); } catch { return { status: "uncertain", why: `the site's folder couldn't be synced (${why})` }; }
    }
    consume();
    return { status: "done", id: p.rec.id };
  } finally { closeSync(fd); }
}

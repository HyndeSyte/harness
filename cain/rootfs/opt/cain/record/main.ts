// Cain's record keeper: the one writer of the record (the private org repo).
// Keeps a copy of the record on the Pi (/data/record, so Home Assistant's
// backups carry it off the box), applies requests one at a time, commits each,
// pushes, and runs the nightly check. Requests come from:
//   - Cain, through /opt/cain/record.sh (a local queue folder), and
//   - the record's own inbox/ folder (Dane's page and laptop sessions).
// Safety rules: a request leaves its queue only after the commit carrying it is
// confirmed on GitHub; any git failure ends the round with nothing let go; a
// request id is applied at most once; nothing is written through a link.
// Holds (who holds which item) are the keeper's own: its copy in /data is the one
// that counts, and the record's state/holds.json is put back to it if it drifts.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync, appendFileSync, statSync, chownSync, chmodSync,
  openSync, fstatSync, closeSync, writeSync, fsyncSync, constants as fsc } from "node:fs";
import { dirname, join } from "node:path";
import { parseRequest, plan, stallMark, STALL, STALL_ID, MARK_WINDOW_MS, hygiene, hygieneReport, clean, expired, idleMs, holdsText, parseHolds, HOLDS_PATH, HOLD_IDLE_MS,
  COMMITMENTS_PATH, PENDING_PATH, openRows, rowHash, parseCommitments, overdue, areasOf, migrationDryRun, storeWhy,
  type Downtime, type Holds, type LinkRecords, type Outcome, type Overdue, type Plan, type Request, type StoreSeen, type Tree } from "./core.ts";
import { linkRead } from "../feed/core.ts";
import { SURFACE_FILE } from "../surface/export/lib.ts";
import { noteRanOut, ranOutPass, reviveRanOut, UNKNOWN, type Entry, type RanOut, type Unsaved } from "./ran-out.ts";
// Lines told about laptop holds that ran out whose save failed, by state file: kept in memory so none repeats (ran-out.ts).
const ranOutUnsaved = new Map<string, Unsaved>();

export type Config = {
  remote: string; dir: string; queue: string; outcomes: string; relay: string;
  branch: string; token?: string; hygieneAt: string; tz: string; now?: () => Date;
  holds?: string;   // the keeper's own copy of the holds; default /data/record-holds.json (next to the queue)
  link?: string;    // the link's records, for his answers and taps (commitments); default /data/link/state.json
  stallKey?: string;   // the stall check's key (core.ts stallMark); default /data/record-stall.key, root's 0600
};

const MAX_RAW = 1_000_000;
const MAX_NOTE = 2_000;
const DOWN_AFTER_MS = 5 * 60_000;   // this long between good rounds counts as keeper downtime
const KEEPER = "Cain's record keeper";   // the name on the keeper's own commits
const log = (m: string) => console.log(`[record] ${m}`);

export function blobSha(content: string): string {
  const buf = Buffer.from(content, "utf8");
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

class GitError extends Error {}

function git(cfg: Config, args: string[], cwd = cfg.dir): string {
  const env: Record<string, string> = { ...process.env as any, GIT_TERMINAL_PROMPT: "0" };
  if (cfg.token) {
    // Rewritten every time, so nothing planted there is ever used, and kept in root's own
    // folder (C1): in a shared /tmp, Cain's user could make that name first. Removed and
    // made new (wx), so a file of anyone else's is never written through.
    const dir = process.env.CAIN_ROOT_TMP ?? "/run/cain/root-tmp";
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const ask = join(dir, "record-askpass.sh");
    rmSync(ask, { force: true });
    writeFileSync(ask, '#!/bin/sh\ncase "$1" in Username*) echo x-access-token;; *) echo "$RECORD_TOKEN";; esac\n', { mode: 0o700, flag: "wx" });
    env.GIT_ASKPASS = ask; env.RECORD_TOKEN = cfg.token;
  }
  // Byte-exact files (the shas writers send are of the bytes as committed), links
  // checked out as plain files, and no hooks from the copy's own config.
  const p = Bun.spawnSync(["git", "-c", "core.autocrlf=false", "-c", "core.symlinks=false", "-c", "core.hooksPath=/dev/null",
    "-c", `user.name=${KEEPER}`, "-c", "user.email=HyndeSyte@users.noreply.github.com", ...args],
    { cwd, env, stdout: "pipe", stderr: "pipe" });
  let out = (p.stdout.toString() + p.stderr.toString()).trim();
  if (cfg.token) out = out.split(cfg.token).join("<token>");
  if (p.exitCode !== 0) throw new GitError(`git ${args[0]}: ${out.split("\n")[0]}`);
  return out;
}

function sync(cfg: Config) {
  if (!existsSync(join(cfg.dir, ".git"))) {
    mkdirSync(dirname(cfg.dir), { recursive: true });
    git(cfg, ["clone", "--quiet", "-c", "core.symlinks=false", "-c", "core.autocrlf=false", cfg.remote, cfg.dir], dirname(cfg.dir));
  }
  rmSync(join(cfg.dir, ".git", "index.lock"), { force: true });   // left by a restart mid-commit
  git(cfg, ["fetch", "--quiet", "origin", cfg.branch]);
  git(cfg, ["reset", "--quiet", "--hard", `origin/${cfg.branch}`]);
  git(cfg, ["clean", "-qfd"]);
}

// No part of the path may be a link, so a write can't land outside the record.
function linkFree(cfg: Config, path: string): boolean {
  let at = cfg.dir;
  for (const part of path.split("/")) {
    at = join(at, part);
    if (!existsSync(at)) return true;
    if (lstatSync(at).isSymbolicLink()) return false;
  }
  return true;
}

function tree(cfg: Config): Tree {
  const read = (p: string) => {
    const f = join(cfg.dir, p);
    if (!existsSync(f) || !linkFree(cfg, p)) return null;
    return lstatSync(f).isFile() ? readFileSync(f, "utf8") : null;
  };
  // An earlier version of a file, by the blob sha a writer read it at.
  const blob = (sha: string) => {
    if (!/^[0-9a-f]{40}$/.test(sha)) return null;
    const p = Bun.spawnSync(["git", "cat-file", "blob", sha], { cwd: cfg.dir, stdout: "pipe", stderr: "pipe" });
    return p.exitCode === 0 ? p.stdout.toString() : null;
  };
  return { read, sha: (p) => { const t = read(p); return t === null ? null : blobSha(t); }, blob,
    isDir: (p) => { const f = join(cfg.dir, p); return existsSync(f) && lstatSync(f).isDirectory(); } };
}

// logId: the id its outcome is logged under, when that isn't its own (a request that may not spend its id).
type Pending = { req?: Request; error?: string; local?: string; repoPath?: string; name: string; keyed?: boolean; logId?: string; markBad?: boolean };

function readRequest(file: string): { req?: Request; error?: string; body?: string; utf8?: boolean } {
  const st = lstatSync(file);
  if (!st.isFile()) return { error: "not a file" };
  if (st.size > MAX_RAW) return { error: "over 1 MB" };
  const bytes = readFileSync(file);
  // Whether the bytes are UTF-8 as written: a mark is checked only over text that decoded without a change.
  let utf8 = true;
  try { new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { utf8 = false; }
  const body = bytes.toString("utf8");
  return { ...parseRequest(body), body, utf8 };
}

const stallKeyFile = (cfg: Config) => cfg.stallKey ?? "/data/record-stall.key";
// The stall check's key file, read once through one descriptor: opened without following a link
// (O_NOFOLLOW) and without waiting (O_NONBLOCK, so a FIFO or device there answers at once, never hangs), then that descriptor's own stat must show a regular file of at most 65 bytes, no group or
// other bits, owned by this process's user (where there are uids; Windows keeps no such bits), and its
// text 64 hex characters. absent: no file; invalid: a file that is no key; fault: it couldn't be read
// (a link, a folder, an I/O error), which never counts as no key when deciding whether to make one.
const KEY_TEXT = /^[0-9a-f]{64}\n?$/;
export type KeyRead = { state: "key"; key: string } | { state: "absent" } | { state: "invalid"; why: string } | { state: "fault"; why: string };
export function readKeyFile(cfg: Config): KeyRead {
  let fd: number;
  try { fd = openSync(stallKeyFile(cfg), (fsc.O_RDONLY ?? 0) | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0)); }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" ? { state: "absent" } : { state: "fault", why: `can't open it (${code ?? (e as Error).message})` };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { state: "fault", why: "it isn't a plain file" };
    if (st.size > 65) return { state: "invalid", why: "over 65 bytes" };
    if (process.platform !== "win32" && (st.mode & 0o077) !== 0) return { state: "invalid", why: "others could read it" };
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) return { state: "invalid", why: "another user owns it" };
    const t = readFileSync(fd, "utf8");
    return KEY_TEXT.test(t) ? { state: "key", key: t.trim() } : { state: "invalid", why: "its text isn't a key" };
  } catch (e) {
    return { state: "fault", why: `can't read it (${(e as NodeJS.ErrnoException).code ?? (e as Error).message})` };
  } finally { closeSync(fd); }
}
// The key, read each round (a new one needs no restart), or "" when there is none or the file is anything
// but a good key file.
export function readStallKey(cfg: Config): string {
  const r = readKeyFile(cfg);
  return r.state === "key" ? r.key : "";
}
// Made on the keeper's first start with this build: 32 random bytes as hex, root's alone, written whole
// to a temporary file and moved into place, so a start cut short never leaves half a key. Made only when
// the file is absent, or is a file that reads as no key (empty, cut off, others could read it, another
// user's); no request could have been marked with that. A file that read as no key is read again just
// before it is replaced, and a good key found there then (another start's) is kept. One that can't be read (an I/O fault, a link, a
// folder) is left as it is and logged: a passing fault never rotates the key ("unreadable"). Two starts
// never swap keys: an absent one is put in place only if none appeared meanwhile, and when another start
// made it first, that key is kept. Nothing is lent until the same key is set as the record repository's
// STALL_CHECK_KEY secret and the check marks with it. read: for tests, the reader to use.
export function ensureStallKey(cfg: Config, read: (cfg: Config) => KeyRead = readKeyFile): "kept" | "made" | "remade" | "unreadable" {
  let r: KeyRead;
  try { r = read(cfg); } catch (e) { r = { state: "fault", why: (e as Error).message }; }
  if (r.state === "key") return "kept";
  if (r.state === "fault") { log(`the stall check's key file can't be read (${r.why}); left as it is, not made again`); return "unreadable"; }
  const f = stallKeyFile(cfg), tmp = `${f}.${process.pid}.new`;
  mkdirSync(dirname(f), { recursive: true });
  rmSync(tmp, { force: true });
  writeFileSync(tmp, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
  try {
    if (r.state === "invalid") {
      // Another start may have put a good key in place since: kept, and only a file still no key is replaced.
      const now = readKeyFile(cfg);
      if (now.state === "key") return "kept";
      if (now.state !== "invalid") throw new Error(`the key file changed meanwhile (${now.state === "absent" ? "gone" : now.why}); left as it is`);
      renameSync(tmp, f);
      return "remade";
    }
    try { linkSync(tmp, f); return "made"; }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      // Another start made it first: its key stands.
      const again = readKeyFile(cfg);
      if (again.state === "key") return "kept";
      throw new Error(`a key file appeared meanwhile that isn't a key (${again.state === "absent" ? "gone again" : again.why}); left as it is`);
    }
  } finally { rmSync(tmp, { force: true }); }
}
// Whether the stall check has sent a request before (its name or its ids in the request log, or its ids
// the keeper keeps itself): a key made now then breaks a secret already set.
function stallSeenBefore(cfg: Config): boolean {
  for (const o of logbook(cfg).values()) if (o.from === STALL || /^stall-/.test(o.id)) return true;
  try { return Object.keys(revive(JSON.parse(readFileSync(stateFile(cfg), "utf8")))?.stallIds ?? {}).length > 0; } catch { return false; }
}
export const KEY_AGAIN_LINE = "The record keeper made the stall check's key again, so the nightly check's STALL_CHECK_KEY secret may need setting again. Nothing of the key is in this line.";
export const MARK_FAILED_LINE = "A request in the stall check's name was rejected because its mark didn't hold, so the nightly check's STALL_CHECK_KEY secret may need setting again (or someone else used its name).";
// The start's key step: made or kept, logged, and Cain told once when a made key may break the secret.
export function startStallKey(cfg: Config): string {
  try {
    const k = ensureStallKey(cfg);
    if (k === "remade") log("the stall check's key file wasn't a key, so a new one was made: set it as STALL_CHECK_KEY again");
    if ((k === "made" || k === "remade") && stallSeenBefore(cfg)) relay(cfg, KEY_AGAIN_LINE);
    return k;
  } catch (e) { log(`couldn't make the stall check's key: ${(e as Error).message}`); return "failed"; }
}

const jsonNames = (d: string) => readdirSync(d).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort();

function pending(cfg: Config): Pending[] {
  const out: Pending[] = [];
  mkdirSync(cfg.queue, { recursive: true });
  // Names starting with "." are still being written (record.sh copies, then renames).
  for (const name of jsonNames(cfg.queue)) {
    const local = join(cfg.queue, name);
    const r = readRequest(local);
    // The local queue is Cain's alone: what's in it is from Cain, never a note from Dane.
    if (r.req && r.req.from !== "cain") r.error = "the local queue only takes requests from cain";
    else if (r.req?.kind === "note") r.error = "notes come only from Dane's page";
    out.push({ ...(r.error ? { error: r.error, req: r.req } : r), local, name });
  }
  const inbox = join(cfg.dir, "inbox");
  const key = existsSync(inbox) ? readStallKey(cfg) : "", now = cfg.now?.() ?? new Date();
  if (existsSync(inbox) && linkFree(cfg, "inbox")) for (const name of jsonNames(inbox)) {
    const { body, utf8, ...r } = readRequest(join(inbox, name));
    let keyed = false, logId: string | undefined, markBad = false;
    if (r.req && (r.req.from === "cain" || r.req.id.startsWith("cain-"))) r.error = "requests in inbox/ can't speak for Cain";
    else if (r.req?.kind === "note" && r.req.from !== "page") r.error = "notes come only from Dane's page";
    if (r.req && (r.req.from === STALL || STALL_ID.test(r.req.id))) {
      // The stall check's name and its ids are its alone: without its good mark, rejected whole, and
      // logged under another id so the check's own request with that id still goes through.
      const m = body === undefined || !utf8 ? "bad" : stallMark(body, key, r.req.id, now);
      if (m === "good" && r.req.from === STALL && !r.error) keyed = true;
      else {
        markBad = m === "bad";
        r.error ??= m === "none" ? "the stall check's name or ids, with no mark: its requests carry one"
          : "its stall check mark doesn't hold: another key, changed bytes, or an id not its own from the last 36 hours";
        logId = `${r.req.id}~${name}`.slice(0, 120);
      }
    }
    out.push({ ...(r.error ? { error: r.error, req: r.req } : r), repoPath: `inbox/${name}`, name, ...(keyed ? { keyed } : {}), ...(logId ? { logId } : {}), ...(markBad ? { markBad } : {}) });
  }
  return out;
}

// Cain's queue has something in it (cheap: no git).
export function queued(cfg: Config): boolean {
  return existsSync(cfg.queue) && jsonNames(cfg.queue).length > 0;
}

// Every request id in log/requests, with the last outcome logged for it.
function logbook(cfg: Config): Map<string, Outcome> {
  const last = new Map<string, Outcome>();
  const d = join(cfg.dir, "log", "requests");
  if (!existsSync(d)) return last;
  for (const f of readdirSync(d).filter((n) => n.endsWith(".jsonl")).sort())
    for (const line of readFileSync(join(d, f), "utf8").split("\n")) {
      try { const o = JSON.parse(line); if (o?.id) last.set(o.id, o); } catch { /* skip */ }
    }
  return last;
}

// A line for Cain, appended to the relay queue. True only when the whole line is in the queue file and on the disk:
// a queue that isn't a plain file (/dev/null, say) or a short write is false, not success. Throws as before when the
// file can't be opened or written; callers that only tell don't read the answer.
function relay(cfg: Config, text: string): boolean {
  const line = Buffer.from(JSON.stringify({ text: clean(text, 2400) }) + "\n");
  const fd = openSync(cfg.relay, "a");
  try {
    const before = fstatSync(fd);
    let off = 0;
    while (off < line.length) { const n = writeSync(fd, line, off, line.length - off); if (n <= 0) return false; off += n; }
    if (!before.isFile()) return false;
    fsyncSync(fd);
    const after = fstatSync(fd);
    return after.isFile() && after.size >= before.size + line.length;
  } finally { closeSync(fd); }
}

function logOutcome(cfg: Config, o: Outcome) {
  const p = join(cfg.dir, "log", "requests", `${o.at.slice(0, 7)}.jsonl`);
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify(o) + "\n");
}

// The link's own records, read only and the way the surface feed reads them (feed/core.ts linkRead: the
// state file and its second copy, the newer usable one). null when neither can be read: an answer or tap
// that needs them is then a conflict, sent again later, never taken on Cain's word.
export function linkRecords(cfg: Config): LinkRecords {
  const p = cfg.link ?? "/data/link/state.json";
  const text = (f: string) => { try { return lstatSync(f).isFile() ? readFileSync(f, "utf8") : null; } catch { return null; } };
  const r = linkRead(text(p), text(`${p}.2`));
  return r.state ? { messages: r.state.messages as Record<string, any> } : null;
}

// One file at one revision, read by git: its text; null only when the revision's tree confirms the path
// is absent; an error when the revision, its tree or the file's blob can't be read. A read failure is
// never taken for an absent (empty) store.
export type GitFile = { text: string | null } | { error: string };
export function gitFileAt(dir: string, rev: string, path: string): GitFile {
  const run = (args: string[]) => {
    try { const r = Bun.spawnSync(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "pipe" }); return { code: r.exitCode, out: r.stdout.toString() }; }
    catch (e) { return { code: -1, out: "" }; }
  };
  const c = run(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]);
  const sha = c.out.trim();
  if (c.code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) return { error: `the record's revision ${clean(rev, 60)} can't be read` };
  const t = run(["ls-tree", "-z", "--full-tree", sha, "--", path]);
  if (t.code !== 0) return { error: `the record's tree at ${sha} can't be read` };
  if (t.out === "") return { text: null };
  const m = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t([^\0]*)\0?$/.exec(t.out);
  if (!m || m[4] !== path) return { error: `${path} at ${sha} can't be read: unexpected tree entry` };
  if (m[2] !== "blob") return { error: `${path} at ${sha} isn't a file` };
  const b = run(["cat-file", "blob", m[3]]);
  if (b.code !== 0) return { error: `${path} at ${sha} can't be read (its blob is missing or unreadable)` };
  return { text: b.out };
}

// The store's text in the keeper's copy: null when there is none.
function storeText(dir: string): string | null {
  const f = join(dir, COMMITMENTS_PATH);
  try { return existsSync(f) ? (lstatSync(f).isFile() ? readFileSync(f, "utf8") : "") : null; } catch { return ""; }
}

// The overdue count, from the record's commitments as they stand in the keeper's copy. Once the store
// has existed (seen), a missing or shrunken one is an error, never a count of zero.
export type OverdueStatus = (Overdue | { error: string; at: string }) & { stale?: { since: string; why: string } };
export function overdueNow(dir: string, now: Date, tz: string, seen?: StoreSeen | null): OverdueStatus {
  const text = storeText(dir);
  const s = parseCommitments(text, seen);
  return s ? overdue(s, now, tz, areasOf(surfaceText(dir))) : { error: storeWhy(text, seen), at: now.toISOString() };
}
// state/surface.md in the keeper's copy, for each item's area (Dry dock or his life): null when there is none.
function surfaceText(dir: string): string | null {
  const f = join(dir, SURFACE_FILE);
  try { return existsSync(f) && lstatSync(f).isFile() ? readFileSync(f, "utf8") : null; } catch { return null; }
}
// What the keeper saw of the store, never less than before.
function seenOf(text: string | null, was?: StoreSeen): StoreSeen | undefined {
  const s = parseCommitments(text, was);
  if (!s || text === null) return was;
  return { next: Math.max(s.next, was?.next ?? 0), count: Math.max(s.list.length, was?.count ?? 0) };
}

const outcomeFile = (cfg: Config, id: string) => join(cfg.outcomes, `${id.replace(/[^A-Za-z0-9._:-]/g, "_")}.json`);

// ---- The keeper's own state, in /data: the holds, takes waiting behind Cain's
// jobs, when the keeper last finished a round (for its downtime), and the last
// commit it pushed. ----

type Waiting = { req: Request; since: string; local: boolean };
// overdue: the overdue count, worked out from the record's commitments at the end of each round that
// finished (docs/design/nothing-stalls.md section 4), for the check-in to read; recomputed every round.
// commitments: that the store exists, with its last next id and count (StoreSeen), so a store that goes
// missing or shrinks after it existed refuses closes and commitment ops instead of starting empty.
// stallIds: the stall check's request ids the keeper applied under their own id, with when, kept for
// STALL_KEEP_MS whatever happens to the request log in the record (anyone who can push may trim it), so a
// marked file sent again with its own id inside its mark's window is still an id already used.
type State = { holds: Holds; waiting: Waiting[]; alive?: string; downtime: Downtime; pushed?: string; overdue?: OverdueStatus;
  commitments?: StoreSeen; stallIds?: Record<string, string>; ranOut?: RanOut };   // ranOut: laptop holds that ran out (ran-out.ts)
// A mark is good up to 10 minutes before its id's time and MARK_WINDOW_MS after it: an hour more is plenty.
export const STALL_KEEP_MS = MARK_WINDOW_MS + 60 * 60_000;

const stateFile = (cfg: Config) => cfg.holds ?? join(dirname(cfg.queue), "record-holds.json");

// A rewrite keeps the file's owner, group and mode. C1's lock.sh sets the holds copy root:cain
// 0640 so his RemoteTrigger hook can read it; a fresh file under the run script's umask 027
// came out root:root and refused every Build and Ship run of his (Nov 19, Cain 0.13.5).
export function writeAtomic(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  let keep: { uid: number; gid: number; mode: number } | null = null;
  try { const s = statSync(file); keep = { uid: s.uid, gid: s.gid, mode: s.mode & 0o777 }; } catch { /* a new file */ }
  writeFileSync(tmp, text);
  if (keep) { try { chownSync(tmp, keep.uid, keep.gid); } catch { /* not ours to give */ } chmodSync(tmp, keep.mode); }
  renameSync(tmp, file);
}

// onDropped: a laptop hold that ran out was left out as malformed (ran-out.ts), so the state is to be saved once.
function revive(j: any, onDropped: () => void = () => {}): State | null {
  if (!j || typeof j !== "object") return null;
  const holds = parseHolds(JSON.stringify(j.holds ?? {}));
  if (!holds) return null;
  const waiting: Waiting[] = [];
  for (const w of Array.isArray(j.waiting) ? j.waiting : []) {
    const r = parseRequest(JSON.stringify(w?.req ?? null));
    if (r.req && !r.error && typeof w.since === "string") waiting.push({ req: r.req, since: w.since, local: w.local === true });
  }
  const downtime = (Array.isArray(j.downtime) ? j.downtime : [])
    .filter((d: any) => Array.isArray(d) && d.length === 2 && d.every((x: any) => typeof x === "string" && !Number.isNaN(Date.parse(x))));
  const seen = j.commitments;
  const stallIds: Record<string, string> = {};
  if (j.stallIds && typeof j.stallIds === "object" && !Array.isArray(j.stallIds))
    for (const [id, at] of Object.entries(j.stallIds)) if (STALL_ID.test(id) && typeof at === "string" && !Number.isNaN(Date.parse(at))) stallIds[id] = at;
  return { holds, waiting, alive: typeof j.alive === "string" ? j.alive : undefined, downtime,
    ...(Object.keys(stallIds).length ? { stallIds } : {}), ...(j.ranOut ? { ranOut: ranOutOf(j.ranOut, onDropped) } : {}),
    ...(typeof j.pushed === "string" && /^[0-9a-f]{40}$/.test(j.pushed) ? { pushed: j.pushed } : {}),
    ...(seen && Number.isSafeInteger(seen.next) && Number.isSafeInteger(seen.count) && seen.next >= 1 && seen.count >= 0
      ? { commitments: { next: seen.next, count: seen.count } } : {}) };
}

function ranOutOf(j: any, onDropped: () => void): RanOut {
  const r = reviveRanOut(j);
  if (r.dropped) onDropped();
  return r.entries;
}

function publishedHolds(cfg: Config): string | null {
  const f = join(cfg.dir, HOLDS_PATH);
  if (!existsSync(f) || !linkFree(cfg, HOLDS_PATH) || !lstatSync(f).isFile()) return null;
  return readFileSync(f, "utf8");
}

function publish(cfg: Config, holds: Holds) {
  if (!linkFree(cfg, HOLDS_PATH)) throw new Error(`${HOLDS_PATH} is behind a link`);
  const f = join(cfg.dir, HOLDS_PATH);
  // A folder can only be there by mistake (nothing may write under it): the file replaces it.
  if (existsSync(f) && lstatSync(f).isDirectory()) rmSync(f, { recursive: true, force: true });
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, holdsText(holds));
}

function loadState(cfg: Config): State {
  const file = stateFile(cfg);
  let st: State | null = null;
  if (existsSync(file)) {
    let dropped = false;
    try { st = revive(JSON.parse(readFileSync(file, "utf8")), () => { dropped = true; }); } catch { st = null; }
    // A malformed laptop hold that ran out was left out: saved once now, so it leaves the disk whatever the round does.
    if (st && dropped) {
      try { writeAtomic(file, JSON.stringify(st)); log("saved the keeper's state without the laptop holds that ran out it couldn't read"); }
      catch (e) { log(`couldn't save the keeper's state without the bad laptop holds that ran out (${(e as Error).message}); trying again next round`); }
    }
    if (!st) {
      // Set aside, and the copy the keeper last published stands in.
      renameSync(file, `${file}.bad-${Date.now()}`);
      log("the keeper's copy of the holds couldn't be read; set aside, starting from the record's copy");
      st = { holds: parseHolds(publishedHolds(cfg)) ?? {}, waiting: [], downtime: [] };
    }
  }
  // First start (a new install, or /data lost): what the keeper last published.
  st ??= { holds: parseHolds(publishedHolds(cfg)) ?? {}, waiting: [], downtime: [] };
  // A round that stopped between its push and saving this: its journal says what it
  // pushed. Kept only if that push is on GitHub; otherwise its requests are still
  // queued and run again.
  const next = `${file}.next`;
  if (existsSync(next)) {
    try {
      const j = JSON.parse(readFileSync(next, "utf8"));
      if (typeof j.commit !== "string" || !/^[0-9a-f]{40}$/.test(j.commit)) throw new Error("no commit");
      git(cfg, ["merge-base", "--is-ancestor", j.commit, `origin/${cfg.branch}`]);
      const landed = revive(j.state);
      if (landed) { st = { ...landed, pushed: j.commit }; writeAtomic(file, JSON.stringify(st)); }
    } catch { /* never landed */ }
    rmSync(next, { force: true });
  }
  // A /data restored from an older backup must not win: when the keeper itself has
  // published holds since this state's last push, its latest published copy stands.
  if (st.pushed) {
    let mine = "";
    try { mine = git(cfg, ["log", "-1", "--format=%H", `--author=${KEEPER}`, `origin/${cfg.branch}`, "--", HOLDS_PATH]); } catch { /* none */ }
    if (/^[0-9a-f]{40}$/.test(mine) && mine !== st.pushed) {
      let older = false;
      try { git(cfg, ["merge-base", "--is-ancestor", mine, st.pushed]); older = true; } catch { /* published after this state */ }
      let text: string | null = null;
      if (!older) try { text = git(cfg, ["show", `${mine}:${HOLDS_PATH}`]); } catch { text = null; }
      const theirs = parseHolds(text);
      if (theirs) {
        log("the keeper's copy of the holds is older than what it last published (restored from a backup?); starting from the published copy");
        st = { ...st, holds: theirs };
      }
    }
  }
  return st;
}

// The round that is starting. A long gap since the last round that finished is
// downtime: holds don't age through it, since nobody could renew them. Kept in
// memory; saved only when this round finishes, so a round that can't push (an
// outage) doesn't count as the keeper working.
function beat(st: State, now: Date) {
  if (st.alive && now.getTime() - Date.parse(st.alive) > DOWN_AFTER_MS) st.downtime.push([st.alive, now.toISOString()]);
  st.alive = now.toISOString();
  st.downtime = st.downtime.filter(([, b]) => now.getTime() - Date.parse(b) < 30 * 86_400_000).slice(-200);
}

// An item passed to Cain is his from now on, and he hears it at once, with the notes
// the same request left on it: a laptop's pull request goes to Dane's Ship card that
// way, without waiting for a check-in.
export function passLines(req: Request, o: Outcome): string[] {
  if (o.from === "cain") return [];
  const ops: any[] = Array.isArray(req.ops) ? req.ops : [];
  return ops.filter((p) => p?.op === "pass" && p.to === "cain").map((p) => {
    const notes = ops.filter((n) => n?.op === "note" && n.item === p.item && typeof n.text === "string").map((n) => clean(n.text, MAX_NOTE));
    const said = notes.length ? ` Its note: «${notes.join(" ")}»` : "";
    return `${o.from} passed ${clean(p.item, 20)} to you (request ${o.id}): it's yours now.${said} Read its notes with /opt/cain/record.sh notes ${clean(p.item, 20)} before you act on it.`;
  });
}

// A row Cain holds that the nightly stall check changed (core.ts lendProblem; only with its good mark): he hears it at once,
// one line a row, the way a pass is told.
export function lentLines(o: Outcome, lent: { item: string; holder: string }[] = []): string[] {
  return lent.filter((l) => l.holder === "cain").map((l) =>
    `The nightly stall check changed ${clean(l.item, 20)}, which you hold (request ${o.id}): it set Waits for or Next step, nothing else. Read the row again before your next step on it.`);
}

const message = (o: Outcome) => o.state === "done"
  ? `${o.summary} (request ${o.id}, from ${o.from})`
  : `Request ${o.id} ${o.state}: ${o.reason ?? "relayed to Cain"}`;

// Once GitHub has it: the status file for Cain's own requests, and what Cain must hear.
function report(cfg: Config, o: Outcome, local: boolean, req: Request | undefined, unreadable: boolean, more: string[] = []) {
  // Status files are for Cain's own requests, so an inbox file can't overwrite one.
  if (local) writeFileSync(outcomeFile(cfg, o.id), JSON.stringify(o));
  log(`${o.id} from ${o.from}: ${o.state}${o.reason ? ` (${o.reason})` : ""}`);
  if (o.state === "done" && req) {
    for (const line of [...passLines(req, o), ...more]) relay(cfg, line);
  } else if (o.state === "relayed" && req?.note) {
    const about = req.note.about ? ` about ${clean(req.note.about, 120)}` : "";
    const text = clean(req.note.text, MAX_NOTE);
    relay(cfg, `Dane's page sent a note${about} (request ${o.id}). His words, as typed: «${text}»`);
  } else if (o.state === "conflict" || o.state === "rejected") {
    if (local) relay(cfg, `Your record change ${o.id} ("${o.summary}") was not applied: ${o.state}, ${o.reason}. Re-read the files and send it again if it's still needed.`);
    else if (o.from === "page" && !unreadable) relay(cfg, `A change Dane made on his page (${o.id}, "${o.summary}") couldn't be saved: ${o.reason}. Apply what he meant yourself and tell him it's done.`);
    else log(`inbox request ${o.id} from ${o.from} was ${o.state}; recorded in log/requests`);
  } else if (o.state === "refused") {
    if (local) relay(cfg, `Your record change ${o.id} ("${o.summary}") was refused: ${o.reason}. That item has another holder; don't send it again.`);
    else if (o.from === "page") relay(cfg, `A change Dane made on his page (${o.id}, "${o.summary}") wasn't saved: ${o.reason}. If the item is yours, apply what he meant yourself; if someone else holds it, file his words as a note on it.`);
    else log(`inbox request ${o.id} from ${o.from} was refused; recorded in log/requests`);
  }
}

// One pass: apply everything waiting, one commit per request, then push once.
// If the push loses a race (a laptop pushed meanwhile), start over from the
// record as it now stands. Nothing leaves a queue until GitHub has the commit.
export function cycle(cfg: Config): { applied: number; ok: boolean } {
  const clock = () => cfg.now?.() ?? new Date();
  for (let attempt = 0; attempt < 3; attempt++) {
    let items: Pending[] = [];
    const outcomes: (Outcome | null)[] = [];
    const settled: { o: Outcome; req: Request; local: boolean }[] = [];   // takes that stopped waiting
    let st: State;
    let book = new Map<string, Outcome>();
    const told = new Map<string, string[]>();   // by request id: what Cain hears once GitHub has it
    try {
      sync(cfg);
      st = loadState(cfg);
      beat(st, clock());
      items = pending(cfg);
      if (items.length || st.waiting.length) book = logbook(cfg);
      // A take that has its final outcome in the log already (a /data restored from
      // a backup) isn't waiting any more.
      st.waiting = st.waiting.filter((w) => (book.get(w.req.id)?.state ?? "waiting") === "waiting");
      const seen = new Set(book.keys());
      // The stall check's ids kept by the keeper itself, for as long as a mark on them could be good.
      const nowMs = clock().getTime();
      st.stallIds = Object.fromEntries(Object.entries(st.stallIds ?? {}).filter(([, at]) => nowMs - Date.parse(at) <= STALL_KEEP_MS));
      for (const id of Object.keys(st.stallIds)) seen.add(id);
      const t = tree(cfg);
      let commits = 0;
      // One commit, when there is something to commit.
      const commit = (msg: string): string | undefined => {
        git(cfg, ["add", "-A"]);
        try { git(cfg, ["diff", "--cached", "--quiet"]); return undefined; } catch { /* staged changes */ }
        git(cfg, ["commit", "--quiet", "-m", msg]);
        commits++;
        return git(cfg, ["rev-parse", "--short", "HEAD"]);
      };
      const undo = () => { git(cfg, ["checkout", "--quiet", "--", "."]); git(cfg, ["clean", "-qfd", "--", "areas", "state", "archive", "rules", "projects", "reviews"]); };
      // His answers and taps, as the link recorded them, read once a round that has requests, and again
      // (relink) when one isn't there yet: a tap logged after this round's read.
      let link: LinkRecords | undefined;
      const ctx = (at: Date, keyed = false) => ({ at, ...(keyed ? { keyed } : {}), holds: st.holds, downtime: st.downtime, tz: cfg.tz, storeSeen: st.commitments ?? null,
        get link() { return link === undefined ? (link = linkRecords(cfg)) : link; }, relink: () => (link = linkRecords(cfg)) });
      const outcomeOf = (req: Request, at: Date) => ({ id: req.id, from: clean(req.from, 80), kind: req.kind, summary: clean(req.summary, 200), at: at.toISOString() });
      // A planned change: its files, then its holds. A failed write, the holds' included,
      // undoes this request only; the others stand.
      const apply = (p: Extract<Plan, { state: "ok" }>, base: Omit<Outcome, "state">): Outcome => {
        if ([...p.writes.keys()].some((path) => !linkFree(cfg, path))) return { ...base, state: "rejected", reason: "writes through a link" };
        try {
          for (const [path, content] of p.writes) {
            const f = join(cfg.dir, path);
            if (content === null) rmSync(f, { force: true });
            else { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, content); }
          }
          if (p.holdsChanged) publish(cfg, p.holds);
        } catch (e) {
          undo();
          return { ...base, state: "rejected", reason: clean(`couldn't write: ${(e as Error).message}`) };
        }
        if (p.holdsChanged) st.holds = p.holds;
        told.set(base.id, lentLines({ ...base, state: "done" }, p.lent));
        // The store's seen marker is not raised here: only once this round's commit is on GitHub (finish,
        // or the .next record a later start honours only when its commit landed), so a round undone after
        // planning never makes the real store look shrunken.
        return { ...base, state: "done" };
      };
      // keyed: an inbox request with the stall check's good mark. A take that waits is planned again unkeyed.
      const decide = (req: Request, local: boolean, base: Omit<Outcome, "state">, keyed = false): Outcome => {
        const p = plan(req, t, ctx(new Date(base.at), keyed));
        if (p.state === "ok") return apply(p, base);
        if (p.state === "waiting") st.waiting.push({ req, since: base.at, local });
        return { ...base, state: p.state, reason: clean(p.reason) };
      };
      // Takes waiting behind one of Cain's jobs, planned again now; in the order they came.
      const settle = () => {
        for (let i = 0; i < st.waiting.length;) {
          const w = st.waiting[i], at = clock();
          const p = plan(w.req, t, ctx(at));
          const waited = idleMs({ renewed: w.since } as any, at, st.downtime);
          if (p.state === "waiting" && waited <= HOLD_IDLE_MS) { i++; continue; }
          st.waiting.splice(i, 1);
          const base = outcomeOf(w.req, at);
          const o: Outcome = p.state === "ok" ? apply(p, base)
            : p.state === "waiting" ? { ...base, state: "refused", reason: clean(`waited a day: ${p.reason}`) }
            : { ...base, state: p.state, reason: clean(p.reason) };
          logOutcome(cfg, o);
          o.commit = commit(message(o));
          settled.push({ o, req: w.req, local: w.local });
        }
      };
      // The keeper's own copy of the holds into the record. If that can't be written
      // the round goes on: the next round tries again.
      const republish = (msg: string) => {
        try { publish(cfg, st.holds); commit(msg); }
        catch (e) { undo(); log(`couldn't publish the holds (${(e as Error).message}); trying again next round`); }
      };

      // Holds that went a day without a word from their holder end.
      const now = clock();
      const ended = Object.keys(st.holds).filter((k) => expired(st.holds[k], now, st.downtime));
      if (ended.length) {
        const who = ended.map((k) => `${k} (${st.holds[k].holder})`).join(", ");
        let seen: string | null = null;
        try { seen = git(cfg, ["rev-parse", "HEAD"]); } catch { /* none: an unknown row settles without its history */ }
        st.ranOut = noteRanOut(st.ranOut, ended.map((k) => [k, st!.holds[k]]), t.read(PENDING_PATH), now, seen);
        for (const k of ended) delete st.holds[k];
        republish(`Holds: ${who} ended after a day without a word from the holder`);
      }
      if (st.waiting.length) settle();
      // The record's copy is the keeper's: put back if anyone else changed it.
      const published = publishedHolds(cfg);
      if (published === null ? Object.keys(st.holds).length > 0 : published !== holdsText(st.holds))
        republish(`Holds: ${HOLDS_PATH} put back to the keeper's copy`);

      for (const it of items) {
        const at = clock();
        const id = it.logId ?? it.req?.id ?? `unreadable-${it.name}`;
        // Cain's request already applied (the reply to an earlier push was lost,
        // or the add-on restarted before letting it go): never apply twice.
        if (it.local && it.req && seen.has(id) && !it.error) { outcomes.push(null); continue; }
        const base = { id, from: clean(it.req?.from ?? "unknown", 80), kind: it.req?.kind ?? "unknown",
          summary: clean(it.req?.summary ?? "(unreadable request)", 200), at: at.toISOString() };
        let o: Outcome;
        if (it.error) o = { ...base, state: "rejected", reason: clean(it.error) };
        else if (seen.has(id)) o = { ...base, state: "rejected", reason: "an id that was already used" };
        else if (it.req!.kind === "note") o = { ...base, state: "relayed" };
        else o = decide(it.req!, !!it.local, base, !it.local && it.keyed === true);
        if (it.repoPath && existsSync(join(cfg.dir, it.repoPath))) rmSync(join(cfg.dir, it.repoPath), { force: true });
        logOutcome(cfg, o);
        seen.add(id);
        if (STALL_ID.test(id) && !st.stallIds![id]) st.stallIds![id] = o.at;   // from its first use: a mark is good for a window after its own time
        o.commit = commit(message(o));
        outcomes.push(o);
        // A hold that ended or moved may let a waiting take through, before anything newer.
        if (o.state === "done" && st.waiting.length) settle();
      }
      if (commits === 0) {
        // Nothing to push: a good round all the same. Cain's requests that were
        // already applied are let go, with their status file if it was never written.
        finish(cfg, st, items, outcomes, book);
        return { applied: items.length, ok: true };
      }
      // What this round pushes, in case it stops before saving it below.
      // Its seen marker is the store as committed; loadState takes this record only once that commit is on GitHub.
      writeAtomic(`${stateFile(cfg)}.next`, JSON.stringify({ commit: git(cfg, ["rev-parse", "HEAD"]),
        state: { ...st, commitments: seenOf(storeText(cfg.dir), st.commitments) } }));
    } catch (e) {
      log(`stopped this round, nothing let go: ${(e as Error).message}`);
      markStale(cfg, "the keeper's round stopped");
      return { applied: 0, ok: false };
    }
    try {
      git(cfg, ["push", "--quiet", "origin", `HEAD:${cfg.branch}`]);
    } catch (e) {
      // A lost race, or a push GitHub refused. Confirm before deciding.
      try { git(cfg, ["fetch", "--quiet", "origin", cfg.branch]); git(cfg, ["merge-base", "--is-ancestor", "HEAD", `origin/${cfg.branch}`]); }
      catch { log(`push didn't land (${(e as Error).message}); starting over`); continue; }
    }
    // GitHub has it: the holds and waiting takes are saved, the requests can go,
    // and Cain hears what needs him.
    st!.pushed = git(cfg, ["rev-parse", "HEAD"]);
    finish(cfg, st!, items, outcomes, book);
    rmSync(`${stateFile(cfg)}.next`, { force: true });
    items.forEach((it, i) => {
      const o = outcomes[i];
      if (o) report(cfg, o, !!it.local, it.req, !!it.error, told.get(o.id));
      if (o && it.markBad) relay(cfg, MARK_FAILED_LINE);
    });
    for (const s of settled) report(cfg, s.o, s.local, s.req, false, told.get(s.o.id));
    return { applied: items.length, ok: true };
  }
  log("gave up this round after three tries; will try again");
  markStale(cfg, "the keeper's round couldn't push");
  return { applied: 0, ok: false };
}

// A round that failed: the overdue count in the status stays, marked stale from the first failure on,
// so the check-in never reads an old count as current. Only that field changes; the rest is the last
// good round's.
function markStale(cfg: Config, why: string) {
  const f = stateFile(cfg);
  try {
    const j = JSON.parse(readFileSync(f, "utf8"));
    if (!j || typeof j !== "object" || !j.overdue || typeof j.overdue !== "object" || j.overdue.stale) return;
    j.overdue.stale = { since: (cfg.now?.() ?? new Date()).toISOString(), why };
    writeAtomic(f, JSON.stringify(j));
  } catch { /* no status yet: nothing to mark */ }
}

// A round that finished: its state saved (so it counts as the keeper working), and
// Cain's queued requests let go. One that was applied in an earlier round that
// stopped before writing its status file gets that file from the log.
function finish(cfg: Config, st: State, items: Pending[], outcomes: (Outcome | null)[], book: Map<string, Outcome>) {
  st.overdue = overdueNow(cfg.dir, cfg.now?.() ?? new Date(), cfg.tz, st.commitments);
  st.commitments = seenOf(storeText(cfg.dir), st.commitments);
  writeAtomic(stateFile(cfg), JSON.stringify(st));
  mkdirSync(cfg.outcomes, { recursive: true });
  items.forEach((it, i) => {
    if (!it.local) return;
    rmSync(it.local, { force: true });
    const before = !outcomes[i] && it.req ? book.get(it.req.id) : undefined;
    if (before && !existsSync(outcomeFile(cfg, before.id))) writeFileSync(outcomeFile(cfg, before.id), JSON.stringify(before));
  });
  // Laptop holds that ran out: to Cain, and a day later to his morning message (ran-out.ts).
  if (st.ranOut && Object.keys(st.ranOut).length) {
    const t = tree(cfg), file = stateFile(cfg), s = st;
    if (!ranOutUnsaved.has(file)) ranOutUnsaved.set(file, new Map());
    st.ranOut = ranOutPass(st.ranOut, { holds: st.holds, downtime: st.downtime, list: t.read(PENDING_PATH), site: t.read(SURFACE_FILE),
      now: cfg.now?.() ?? new Date(), tz: cfg.tz, unsaved: ranOutUnsaved.get(file)!,
      say: (line) => {
        try { if (relay(cfg, line)) return true; log("couldn't relay a laptop hold that ran out (the line isn't in the queue); trying again next round"); return false; }
        catch (e) { log(`couldn't relay a laptop hold that ran out (${(e as Error).message}); trying again next round`); return false; }
      },
      changedAfter: (id, e) => rowChangedAfter(cfg, id, e),
      save: (kept) => { try { writeAtomic(file, JSON.stringify({ ...s, ranOut: kept })); return true; } catch (e) { log(`couldn't save the laptop holds that ran out (${(e as Error).message}); trying again next round`); return false; } } });
  }
}

// Whether an item's row changed in the record's history after a laptop hold on it ran out while the list couldn't be
// read (ran-out.ts). The lapse is the commit the keeper stood on then (the entry's seen): the row's last known text up
// to that commit is compared with each later commit's, oldest first, skipping those where the list or the row can't be
// read; any difference is a change after the lapse. null when the history can't be read; false with no commit kept,
// or one the clone no longer has (nothing to compare: it settles as before).
const ROW_LOOK_BACK = 50;   // commits of the list before the lapse looked through for its row's last known text
export function rowChangedAfter(cfg: Config, id: string, e: Entry): boolean | null {
  if (e.row !== UNKNOWN || !e.seen) return false;
  const at = (c: string): string | null => {
    const f = gitFileAt(cfg.dir, c, PENDING_PATH);
    if ("error" in f || f.text === null) return null;
    const open = openRows(f.text);
    return open.has(id) ? rowHash(open.get(id)!.join("\n")) : null;
  };
  try { git(cfg, ["cat-file", "-e", `${e.seen}^{commit}`]); } catch { return false; }
  let before: string[], after: string[];
  try {
    before = git(cfg, ["rev-list", `--max-count=${ROW_LOOK_BACK}`, e.seen, "--", PENDING_PATH]).split("\n").filter(Boolean);
    after = git(cfg, ["rev-list", "--reverse", `${e.seen}..HEAD`, "--", PENDING_PATH]).split("\n").filter(Boolean);
  } catch { return null; }
  let last: string | null = null;
  for (const c of before) if ((last = at(c)) !== null) break;
  for (const c of after) {
    const r = at(c);
    if (r === null) continue;
    if (last !== null && r !== last) return true;
    last = r;
  }
  return false;
}

// Once a day: the deterministic check, written to state/record-check.md.
export function nightly(cfg: Config): boolean {
  try {
    sync(cfg);
    const files = new Map<string, string>();
    const exists = new Set<string>();
    const walk = (rel: string, collect: boolean) => {
      const abs = rel ? join(cfg.dir, rel) : cfg.dir;
      for (const n of readdirSync(abs)) {
        if (n === ".git") continue;
        const r = rel ? `${rel}/${n}` : n;
        const st = lstatSync(join(abs, n));
        if (st.isSymbolicLink()) continue;
        exists.add(r);
        if (st.isDirectory()) walk(r, collect || ["areas", "archive", "rules", "state"].includes(r));
        else if (collect && n.endsWith(".md") && st.size <= MAX_RAW) files.set(r, readFileSync(join(abs, n), "utf8"));
      }
    };
    walk("", false);
    const findings = hygiene(files, exists);
    const day = (cfg.now?.() ?? new Date()).toLocaleDateString("en-CA", { timeZone: cfg.tz });
    const report = hygieneReport(findings, day);
    const p = join(cfg.dir, "state", "record-check.md");
    const strip = (s: string) => s.replace(/^\d{4}-\d\d-\d\d: /m, "");
    if (existsSync(p) && strip(readFileSync(p, "utf8")) === strip(report)) return true;
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, report);
    git(cfg, ["add", "state/record-check.md"]);
    git(cfg, ["commit", "--quiet", "-m", `Nightly record check: ${findings.length} to look at`]);
    git(cfg, ["push", "--quiet", "origin", `HEAD:${cfg.branch}`]);
    if (findings.length) relay(cfg, `Nightly record check found ${findings.length} thing(s) to fix; they're in state/record-check.md. Fix what you can, record what you did, and bring Dane only what is his to decide.`);
    log(`nightly check: ${findings.length} finding(s)`);
    return true;
  } catch (e) {
    log(`nightly check didn't finish: ${(e as Error).message}`);
    return false;
  }
}

// The keeper's loop. Cain's own queue is looked at every 2 seconds and a round runs
// as soon as it has something; GitHub's inbox gets a round every minute regardless.
// A round that fails waits for the next minute, so an outage isn't retried every
// 2 seconds.
export async function keep(cfg: Config, o: {
  pollMs?: number; fullMs?: number; stop?: () => boolean; nightly?: boolean;
  clock?: () => number; sleep?: (ms: number) => Promise<unknown>; run?: (cfg: Config) => { ok: boolean };
} = {}) {
  const pollMs = o.pollMs ?? 2_000, fullMs = o.fullMs ?? 60_000;
  const clock = o.clock ?? Date.now, sleep = o.sleep ?? ((ms: number) => Bun.sleep(ms)), run = o.run ?? cycle;
  let due = 0, paused = false, lastNight = "", lastTry = -Infinity;
  while (!o.stop?.()) {
    if (clock() >= due || (!paused && queued(cfg))) {
      let ok = false;
      try { ok = run(cfg).ok; } catch (e) { log(`cycle error: ${e}`); }
      due = clock() + fullMs;
      paused = !ok;
    }
    if (o.nightly !== false) {
      const now = new Date();
      const hm = now.toLocaleTimeString("en-GB", { timeZone: cfg.tz, hour: "2-digit", minute: "2-digit" }).replace(":", "");
      const day = now.toLocaleDateString("en-CA", { timeZone: cfg.tz });
      // At most one try an hour if it fails, so a broken check doesn't spam.
      if (hm >= cfg.hygieneAt && lastNight !== day && Date.now() - lastTry > 3_600_000) {
        lastTry = Date.now();
        if (nightly(cfg)) lastNight = day;
      }
    }
    await sleep(pollMs);
  }
}

const waitText = (w: Overdue["list"][number]["outside"]) => {
  if (!w) return "";
  const aside = w.setAside ? `; ${w.setAside} repl${w.setAside === 1 ? "y" : "ies"} set aside (a repeated mail, an unlisted sender or before they were asked)` : "";
  return w.replied ? ` [${clean(w.name, 120)} replied ${clean(w.replied, 10)}${w.logged ? ` (logged ${clean(w.logged, 10)})` : ""}${w.late ? ", late" : ""}: act on it${aside}]`
    : ` [waits on ${clean(w.name, 120)} since ${clean(w.since, 10)}: no reply recorded on this promise${aside}]`;
};
// record.sh overdue: the overdue count and each missed commitment, as the keeper last worked it out in
// its status (never from the working copy, which a round may be in the middle of changing). With no
// count in the status yet, it is worked out from the last pushed revision.
export function overdueLines(status: string, dir: string, ref: string, now: Date, tz: string): { code: number; text: string } {
  let st: any = null;
  try { st = JSON.parse(readFileSync(status, "utf8")); } catch { st = null; }
  let o: OverdueStatus | undefined = st && typeof st.overdue === "object" ? st.overdue : undefined;
  let from = "the keeper's status";
  if (!o) {
    const f = gitFileAt(dir, ref, COMMITMENTS_PATH);
    if ("error" in f) return { code: 1, text: `the overdue count can't be worked out: the keeper's status has no count, and ${f.error}` };
    const text = f.text;
    const seen = st && st.commitments && Number.isSafeInteger(st.commitments.next) ? st.commitments as StoreSeen : null;
    const s = parseCommitments(text, seen);
    const surf = gitFileAt(dir, ref, SURFACE_FILE);
    o = s ? overdue(s, now, tz, areasOf("error" in surf ? null : surf.text)) : { error: storeWhy(text, seen), at: now.toISOString() };
    from = `the last pushed revision (${ref})`;
  }
  if ("error" in o) return { code: 1, text: `the overdue count can't be worked out: ${clean(o.error, 200)}` };
  const stale = o.stale ? ` (stale: ${clean(o.stale.why, 80)} at ${clean(o.stale.since, 30)}; this is the count from ${clean(o.at, 30)})` : "";
  return { code: 0, text: [`overdue: ${o.count}${stale}`,
    ...o.list.map((c) => `${c.id} ${c.item} due ${c.due}, ${c.days} day${c.days === 1 ? "" : "s"} over (${c.class}): ${clean(c.text, 200)}${waitText(c.outside)}`)]
    .join("\n") + (from === "the keeper's status" ? "" : `\n(from ${from}: the keeper hasn't written a count yet)`) };
}

// record.sh migrate-dry-run (section 8): what the migration would write for every open item, against one
// record revision (HEAD, resolved once, both files read from it), written nowhere.
export function migrateDryRunText(dir: string, now: Date, tz: string, seen?: StoreSeen | null): { code: number; text: string } {
  const head = Bun.spawnSync(["git", "-C", dir, "rev-parse", "--verify", "HEAD^{commit}"], { stdout: "pipe", stderr: "pipe" });
  const rev = head.stdout.toString().trim();
  if (head.exitCode !== 0 || !/^[0-9a-f]{40}$/.test(rev)) return { code: 1, text: "the record's revision can't be read" };
  const store = gitFileAt(dir, rev, COMMITMENTS_PATH);
  if ("error" in store) return { code: 1, text: store.error };
  const text = store.text;
  const s = parseCommitments(text, seen);
  if (!s) return { code: 1, text: storeWhy(text, seen) };
  const pend = gitFileAt(dir, rev, PENDING_PATH);
  if ("error" in pend) return { code: 1, text: pend.error };
  const pending = pend.text;
  if (pending === null) return { code: 1, text: `${PENDING_PATH} doesn't exist at ${rev}` };
  const r = migrationDryRun(pending, s, now, tz);
  const missed = r.lines.filter((l) => l.commitment.state === "missed").length, triage = r.lines.filter((l) => l.triage).length;
  return { code: 0, text: [
    `dry run against record revision ${rev}: ${r.lines.length} open item(s) would get a first commitment (${missed} missed, ${triage} for triage); nothing written`,
    ...r.lines.map((l) => JSON.stringify(l)),
    ...(r.skipped.length ? [`already holding commitments, left as they are: ${r.skipped.join(", ")}`] : []),
  ].join("\n") };
}

// The keeper's status, for the store's seen record (record.sh's readers).
function statusSeen(status: string): StoreSeen | null {
  try { const c = JSON.parse(readFileSync(status, "utf8")).commitments; return c && Number.isSafeInteger(c.next) && Number.isSafeInteger(c.count) ? c : null; } catch { return null; }
}

if (import.meta.main && ["overdue", "migrate-dry-run"].includes(process.argv[2] ?? "")) {
  const dir = process.env.RECORD_DIR ?? "/data/record", tz = process.env.CHECKIN_TZ ?? "America/New_York";
  const now = process.env.RECORD_NOW ? new Date(process.env.RECORD_NOW) : new Date();
  const status = process.env.RECORD_HOLDS ?? "/data/record-holds.json", ref = `origin/${process.env.RECORD_BRANCH ?? "main"}`;
  const r = process.argv[2] === "overdue" ? overdueLines(status, dir, ref, now, tz) : migrateDryRunText(dir, now, tz, statusSeen(status));
  (r.code ? console.error : console.log)(r.text);
  process.exit(r.code);
}

if (import.meta.main) {
  const cfg: Config = {
    remote: process.env.RECORD_REMOTE ?? "https://github.com/HyndeSyte/org.git",
    dir: process.env.RECORD_DIR ?? "/data/record",
    queue: process.env.RECORD_QUEUE ?? "/data/record-queue",
    outcomes: process.env.RECORD_OUTCOMES ?? "/data/record-outcomes",
    relay: process.env.RELAY_QUEUE ?? "/data/relay.queue",
    branch: process.env.RECORD_BRANCH ?? "main",
    token: process.env.RECORD_TOKEN || undefined,
    hygieneAt: process.env.RECORD_CHECK_AT ?? "0230",
    tz: process.env.CHECKIN_TZ ?? "America/New_York",
    holds: process.env.RECORD_HOLDS ?? "/data/record-holds.json",
    link: process.env.RECORD_LINK_STATE ?? "/data/link/state.json",
  };
  delete process.env.RECORD_TOKEN;   // kept only in cfg, handed to git per call
  if (!cfg.token) {
    log("no GitHub token in the add-on's options yet; the record keeper is waiting");
    while (true) await Bun.sleep(3_600_000);
  }
  startStallKey(cfg);
  log("keeping the record");
  await keep(cfg, { fullMs: Number(process.env.RECORD_INTERVAL_S ?? 60) * 1000, pollMs: Number(process.env.RECORD_POLL_MS ?? 2000) });
}

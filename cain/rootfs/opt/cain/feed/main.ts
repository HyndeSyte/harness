// The surface feed (Cain 0.21.0; rounds 1 and 2 of pull request 130): after the record keeper's change to
// the open list reaches GitHub (state/PENDING.md, state/holds.json or state/notes/ in the keeper's
// origin/main), it uploads a fresh signed snapshot to Dane's site, at most once a minute, the last change
// in a burst winning. No one approves each upload (Dane's decision of Dec 1): the exporter's strict checks,
// the filter config Cain can't loosen and the signer decide. A row holding an unknown word or matching a
// term is left out; any other refusal sends nothing.
//
// Runs as root, from the run script. Each upload runs as the `surface` user (as-surface, side.ts) on a
// copy of the record pinned at the commit the watcher confirmed, cloned for that run from the keeper's
// root-owned copy with hooks, fsmonitor and alternates off, and read only to it. Runs are one at a time
// (one loop, and a kernel lock on the lock file). No upload before a dry run on the real record passed for
// the current filter config. The three keys come from the App's options (read by root alone), reach this
// process's environment only, and go to the uploader on its stdin: never an argument, a file Cain can
// read, or a log line. With any of them empty the feed is off, and says so once.
import { dlopen, FFIType } from "bun:ffi";
import { realpathSync, chmodSync, closeSync, constants, existsSync, fstatSync, lchownSync, lstatSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterDry, afterRun, ALARMS, dryDue, dryOk, dueAt, emptyOptions, envName, fresh, heldBack, noteChange, OPTION_NAMES, SETTLE_MS, staleDue, statusLine, WATCHED, type AlarmName, type FeedState, type RunResult } from "./core.ts";
import { DRY_REPORT, ensureCainDir, ensureLayout, layout, LAST_RUN, outDir, PENDING_RESULT, REFUSED_WORDS, RERUN, runRecord, systemIds, TOKENS, treeMode, type Ids, type Layout } from "./layout.ts";
import { markSelfOff, mergeLine, mergePending, offReason, policyHash, preparePolicy, ROOT_GIT, rootGitEnv, writeAtomic } from "./policy.ts";

const log = (m: string) => console.log(`[surface-feed] ${m}`);

export interface Deps {
  now: () => number;
  tip: () => string | null;                         // the keeper's origin/main, or null
  touched: (from: string, to: string) => boolean;   // whether a watched path changed between them
  policy: () => string;                             // the filter config's digest
  off: () => string | null;                         // why uploads are off now (item 3, the self-off mark)
  rerun: () => boolean;                             // Cain asked for an upload now
  // Exactly that commit; null when another run holds the lock (nothing ran, the change stays pending).
  upload: (commit: string, afterUnknown: boolean) => Promise<RunResult | null>;
  // The dry run (round 2, item 2): the whole gate on that commit and the current config, nothing sent.
  dryRun: (commit: string) => Promise<RunResult | null>;
  selfOff: (cls: string, at: string) => void;
  alarm: (kind: string, cause: string) => void;     // the owner's alarm, through notice.sh (group "surface")
  clearAlarms: () => void;
  save: (st: FeedState) => void;
  status: (line: string) => void;
  log: (m: string) => void;
}

// The feed: one state, one run at a time. tick() looks (a new confirmed record commit that touched the
// open list, a changed filter config, or Cain's ask makes an upload due) and runs a due upload of the
// commit seen; a tick during a run only looks, so what it sees stays pending for the next run. Nothing
// here types a line to Cain or writes the record: his feedback is the status file alone.
export function makeFeed(d: Deps, start: FeedState = fresh()) {
  let st: FeedState = { ...fresh(), ...start, alarms: { ...fresh().alarms, ...(start.alarms ?? {}) } };
  let busy = false;
  const look = () => {
    const now = d.now();
    const tip = d.tip();
    if (tip && tip !== st.seen) {
      const changed = st.seen === null || d.touched(st.seen, tip);
      st = { ...st, seen: tip };
      if (changed) st = noteChange(st, now);
      d.save(st);
    }
    const ph = d.policy();
    if (ph !== st.policySeen) {
      const first = st.policySeen === null;
      st = { ...st, policySeen: ph };
      if (!first) st = noteChange(st, now);
      d.save(st);
    }
    if (d.rerun()) {
      st = { ...st, lastChange: Math.min(st.lastChange ?? Infinity, now - SETTLE_MS) };
      d.save(st);
    }
  };
  const raise = (name: AlarmName, cause: string) => d.alarm(ALARMS[name], cause);
  const tick = async (): Promise<FeedState> => {
    look();
    if (busy) return st;
    const now = d.now();
    const off = d.off();
    if (off) {
      // The day's clock for a pending change starts again once the feed is on.
      if (st.pendingSince !== null && st.pendingSince !== now) { st = { ...st, pendingSince: now }; d.save(st); }
      d.status(statusLine(st, off, now));
      return st;
    }
    if (staleDue(st, now)) {
      raise("stale", "a change to the open list has waited over 24 hours");
      st = { ...st, alarms: { ...st.alarms, stale: true } };
      d.save(st);
    }
    const commit = st.seen;
    const policy = st.policySeen ?? d.policy();
    if (commit && !dryOk(st, policy)) {
      if (dryDue(st, policy, now)) {
        busy = true;
        try {
          const r = await d.dryRun(commit);
          if (r !== null) {
            const out = afterDry(st, d.now(), r, policy);
            st = out.state;
            d.log(out.log);
            d.save(st);
          }
        } finally {
          busy = false;
        }
      }
      d.status(statusLine(st, d.off(), d.now()));
      return st;
    }
    const due = dueAt(st);
    if (due !== null && now >= due && commit) {
      if (heldBack(st, commit, policy, now)) {
        // Nothing changed that would change a refusal: the change is spent (its day's retry stands).
        st = { ...st, lastChange: null };
        d.save(st);
      } else {
        busy = true;
        try {
          const r = await d.upload(commit, st.afterUnknown);
          if (r === null) return st;
          const out = afterRun(st, now, d.now(), r, commit, policy);
          st = out.state;
          d.log(out.log);
          if (out.selfOff) d.selfOff(out.selfOff, new Date(d.now()).toISOString());
          if (out.alarm) raise(out.alarm.name, out.alarm.cause);
          if (out.clear) d.clearAlarms();
          d.save(st);
        } finally {
          busy = false;
        }
      }
    }
    d.status(statusLine(st, d.off(), d.now()));
    return st;
  };
  return { tick, state: () => st, busy: () => busy };
}

export function gitOut(cwd: string, args: string[]): string | null {
  const p = Bun.spawnSync(["git", ...ROOT_GIT, "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", env: rootGitEnv() });
  return p.exitCode === 0 ? p.stdout.toString().trim() : null;
}
function gitOk(cwd: string, args: string[]) {
  if (gitOut(cwd, args) === null) throw new Error(`git ${args[0]} failed`);
}

// Round 2 of pull request 130, item 6: root runs git only on a repository root alone can write. The
// keeper's copy (the clone's source, and what the watcher reads) must be root's, its folder, .git, config
// and hooks not writable by anyone else and no link among them. Null when it is; otherwise why not.
export function sourceProblem(source: string, rootUid = 0): string | null {
  const paths = [source, join(source, ".git"), join(source, ".git", "config"), join(source, ".git", "hooks"), join(source, ".git", "objects", "info")];
  for (const p of paths) {
    let st;
    try { st = lstatSync(p); } catch { if (p === source || p.endsWith(".git")) return `${p} isn't there`; continue; }
    if (st.isSymbolicLink()) return `${p} is a link`;
    if (st.uid !== rootUid) return `${p} isn't root's`;
    if ((st.mode & 0o022) !== 0) return `${p} is writable by another user`;
  }
  return null;
}

// The run copy (item 4; round 2, item 6): the record exactly at `commit`, cloned from the keeper's copy (its
// origin/main) with --no-local (no hard links, no alternates), no template, hooks and fsmonitor off on both
// ends, the file transport allowed for this clone alone, and no system or global config; git copies no
// config from the source. Its branch's upstream is the copy itself at the same commit, so the exporter's
// revision checks hold and its fetch of that upstream changes nothing. Root's and read only to the uploader
// (directories 0550, files 0440), but for FETCH_HEAD, which the exporter's fetch rewrites and nothing reads.
export function pinRecord(l: Layout, source: string, commit: string, ids: Ids) {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) throw new Error("not a commit");
  const bad = sourceProblem(source, ids.rootUid ?? 0);
  if (bad) throw new Error(`the keeper's copy isn't root's alone: ${bad}`);
  const r = runRecord(l);
  if (existsSync(r)) treeMode(r, ids.rootUid ?? 0, ids.surfaceGid, 0o750, 0o640);  // writable again, to remove
  rmSync(r, { recursive: true, force: true });
  const uploadPack = `git -c core.hooksPath=/dev/null -c core.fsmonitor=false upload-pack`;
  const clone = Bun.spawnSync(["git", ...ROOT_GIT, "-c", "protocol.file.allow=always", "clone", "-q", "--no-local", "--no-checkout", "--no-tags",
    "--template=", "--upload-pack", uploadPack, "-c", "remote.origin.fetch=+refs/remotes/origin/main:refs/pinned/tip", "--", source, r],
    { cwd: l.run, stdout: "pipe", stderr: "pipe", env: rootGitEnv() });
  if (clone.exitCode !== 0) throw new Error("git clone failed");
  if (existsSync(join(r, ".git", "objects", "info", "alternates"))) throw new Error("the copy has alternates");
  for (const [k, v] of [["gc.auto", "0"], ["maintenance.auto", "false"], ["core.hooksPath", "/dev/null"], ["core.fsmonitor", "false"], ["fetch.writeCommitGraph", "false"]])
    gitOk(r, ["config", k, v]);
  if (gitOut(r, ["cat-file", "-e", `${commit}^{commit}`]) === null) throw new Error("the commit isn't in the keeper's history");
  gitOk(r, ["update-ref", "refs/heads/pinned", commit]);
  gitOk(r, ["update-ref", "refs/heads/main", commit]);
  gitOk(r, ["update-ref", "refs/remotes/pin/pinned", commit]);
  // Nothing of the source's refs or remote stays.
  gitOk(r, ["remote", "remove", "origin"]);
  for (const ref of (gitOut(r, ["for-each-ref", "--format=%(refname)"]) ?? "").split("\n").filter(Boolean))
    if (!["refs/heads/pinned", "refs/heads/main", "refs/remotes/pin/pinned"].includes(ref)) gitOk(r, ["update-ref", "-d", ref]);
  // Its upstream is itself, by its absolute path (git's ownership check matches the image's safe.directory
  // entry for that path; "." would be checked as a relative path and refused).
  gitOk(r, ["config", "remote.pin.url", realpathSync(r)]);
  gitOk(r, ["config", "remote.pin.fetch", "+refs/heads/pinned:refs/remotes/pin/pinned"]);
  gitOk(r, ["config", "branch.main.remote", "pin"]);
  gitOk(r, ["config", "branch.main.merge", "refs/heads/pinned"]);
  gitOk(r, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  gitOk(r, ["reset", "-q", "--hard", "refs/heads/main"]);
  if (gitOut(r, ["rev-parse", "HEAD"]) !== commit) throw new Error("the copy isn't at the commit");
  const fh = join(r, ".git", "FETCH_HEAD");
  writeFileSync(fh, "");
  treeMode(r, ids.rootUid ?? 0, ids.surfaceGid, 0o550, 0o440);
  lchownSync(fh, ids.surfaceUid, ids.surfaceGid);
  chmodSync(fh, 0o600);
}

// One run at a time across processes too (round 2, item 7): flock(2) on the lock file, which the kernel
// lets go of when its holder dies, however it dies. Returns the open descriptor that holds it, or null
// when another holds it; releaseLock closes it.
const LOCK_EX = 2, LOCK_NB = 4;
let flockFn: ((fd: number, op: number) => number) | null = null;
function flock(fd: number, op: number): number {
  if (!flockFn) {
    let lib = null;
    for (const name of ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1", "libc.so"]) {
      try { lib = dlopen(name, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }); break; } catch { /* the next */ }
    }
    if (!lib) throw new Error("no flock in this system's C library");
    flockFn = lib.symbols.flock as (fd: number, op: number) => number;
  }
  return flockFn(fd, op);
}
export function takeLock(path: string): number | null {
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    if (flock(fd, LOCK_EX | LOCK_NB) === 0) return fd;
  } catch { /* fall through: not held */ }
  closeSync(fd);
  return null;
}
export const releaseLock = (fd: number) => closeSync(fd);

// A file of the uploader's, read by root without following a link, plain files under 256 KiB only.
export function readOwn(path: string): string | null {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > 256 * 1024) return null;
      const buf = Buffer.alloc(st.size);
      let n = 0;
      while (n < st.size) { const r = readSync(fd, buf, n, st.size - n, n); if (r <= 0) break; n += r; }
      return buf.subarray(0, n).toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

// After a run (round 2, item 1): the places and the left-out rows' words are root's alone (0600, root's
// folder), never copied where Cain can read; a dry run's report the same way, both in one file.
export function keepReports(l: Layout, ids: Ids, dry = false) {
  const put = (name: string, text: string | null) => {
    const at = join(l.feed, name);
    if (text === null) return void rmSync(at, { force: true });
    writeAtomic(at, text, 0o600);
    lchownSync(at, ids.rootUid ?? 0, ids.rootGid ?? 0);
  };
  const places = readOwn(join(outDir(l), LAST_RUN)) ?? "";
  const words = readOwn(join(outDir(l), TOKENS));
  if (dry) return put(DRY_REPORT, `${new Date().toISOString()} dry run: the places and outcome\n${places}\n# the refused words of the rows left out\n${words ?? "(none)\n"}`);
  put(LAST_RUN, places);
  put(REFUSED_WORDS, words);
}

// Round 2, item 5: a signing key left in Cain's folders (an older version kept one at
// /data/cain/surface/key/surface.key) is deleted at each start and logged. Files named surface.key, found
// without following a link, a few levels deep.
export function removeOldKeys(dirs: string[], log: (m: string) => void, depth = 6): string[] {
  const gone: string[] = [];
  const walk = (d: string, n: number) => {
    let names: string[];
    try { names = readdirSync(d); } catch { return; }
    for (const name of names) {
      const p = join(d, name);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { if (n > 0) walk(p, n - 1); continue; }
      if (name === "surface.key" && st.isFile()) {
        try { rmSync(p, { force: true }); gone.push(p); log(`deleted an old surface signing key in Cain's folders: ${p}; remove its public entry from the Worker's and the app's key lists (DOCS.md)`); }
        catch { log(`couldn't delete an old surface signing key at ${p}`); }
      }
    }
  };
  for (const d of dirs) {
    try { if (!lstatSync(d).isDirectory()) continue; } catch { continue; }
    walk(d, depth);
  }
  return gone;
}

// Cain's ask for an upload now: a plain file in his folder, removed; nothing it points to is read.
export function takeRerun(dir: string): boolean {
  const at = join(dir, RERUN);
  try {
    if (lstatSync(at).isDirectory()) return false;
    rmSync(at, { force: true });
    return true;
  } catch {
    return false;
  }
}

// The owner's alarms, through the App's notice script (its group "surface"); tests pass their own.
export function noticeCall(notice: string, args: string[], log: (m: string) => void) {
  try {
    const r = Bun.spawnSync(["timeout", "-k", "2", "40", notice, ...args], { stdout: "inherit", stderr: "inherit" });
    if (r.exitCode !== 0) log(`the alarm (${args.slice(0, 2).join(" ")}) didn't go yet (notice.sh ${r.exitCode})`);
  } catch (e) { log(`couldn't reach notice.sh: ${String(e).slice(0, 80)}`); }
}

if (import.meta.main) {
  const l = layout();
  const record = process.env.RECORD_DIR ?? "/data/record";
  const notice = process.env.SURFACE_NOTICE ?? "/opt/cain/notice.sh";
  const asSurface = (process.env.SURFACE_AS_CMD ?? "/opt/cain/as-surface").split(" ").filter(Boolean);
  const cainDirs = (process.env.SURFACE_CAIN_DIRS ?? "/data/cain:/data/work").split(":").filter(Boolean);
  const side = new URL("./side.ts", import.meta.url).pathname;
  // The keys, kept only here and handed to the uploader on its stdin.
  const keys = { id: process.env.SURFACE_ACCESS_CLIENT_ID ?? "", secret: process.env.SURFACE_ACCESS_CLIENT_SECRET ?? "", token: process.env.SURFACE_PUBLISHER_TOKEN ?? "" };
  const empty = emptyOptions(process.env);
  for (const n of OPTION_NAMES) delete process.env[envName(n)];

  const ids = systemIds();
  removeOldKeys(cainDirs, log);
  for (const s of ensureLayout(l, ids)) log(s);
  ensureCainDir(l, ids);
  const statusFile = join(l.feed, "status.txt");
  let lastStatus = "";
  const status = (line: string) => { if (line !== lastStatus) { writeAtomic(statusFile, line + "\n", 0o644); lastStatus = line; } };
  try {
    for (const s of preparePolicy(l)) log(s);
  } catch (e) {
    log(`couldn't prepare the filter config: ${(e as Error).message}`);
  }
  for (const s of ensureLayout(l, ids)) log(s);
  // The signing key, made once as the uploader (only it and root can read it).
  const kg = Bun.spawnSync([...asSurface, "bun", side, "keygen"], { stdout: "pipe", stderr: "pipe" });
  for (const line of kg.stdout.toString().split("\n").filter(Boolean)) log(line.slice(0, 300));
  if (kg.exitCode !== 0) log("couldn't make the signing key; the uploads will say why");

  if (empty.length) {
    const why = `${empty.join(", ")} empty in the App's options`;
    log(`off: ${why}`);
    status(statusLine(fresh(), why, Date.now()));
    while (true) await Bun.sleep(3_600_000);
  }

  const stateFile = join(l.feed, "state.json");
  let st: FeedState = fresh();
  try { if (existsSync(stateFile)) st = { ...fresh(), ...JSON.parse(readFileSync(stateFile, "utf8")) }; } catch { log("its state couldn't be read; starting afresh"); }
  log("on: uploads after each change to the open list, at most once a minute, once a dry run passed, while the owner's enable flag and his own terms are there");
  const lockFile = join(l.feed, "run.lock");
  const rootUid = ids.rootUid ?? 0;

  // One run of the uploader under the lock: the copy pinned at the commit, then side.ts as surface.
  const run = async (commit: string, afterUnknown: boolean, check: boolean): Promise<RunResult | null> => {
    const fd = takeLock(lockFile);
    if (fd === null) return null;
    try {
      ensureLayout(l, ids);
      try {
        pinRecord(l, record, commit, ids);
      } catch (e) {
        log(`couldn't pin the record at the watcher's commit: ${(e as Error).message}`);
        return { stored: false, cls: "revision" };
      }
      const child = Bun.spawn([...asSurface, "bun", side, "export"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      child.stdin.write(JSON.stringify({ ...keys, afterUnknown, check }));
      await child.stdin.end();
      const out = await new Response(child.stdout).text();
      await child.exited;
      let r: RunResult = { stored: false, cls: "unknown" };
      try {
        const v = JSON.parse(out.trim().split("\n").pop() ?? "");
        const leftOut = v && v.leftOut && Number.isInteger(v.leftOut.term) && Number.isInteger(v.leftOut.unknown) ? { term: v.leftOut.term, unknown: v.leftOut.unknown } : undefined;
        if (v && v.stored === true) r = { stored: true, ...(leftOut ? { leftOut } : {}) };
        else if (v && v.stored === false && typeof v.cls === "string") r = { stored: false, cls: v.cls, ...(leftOut ? { leftOut } : {}) };
      } catch { /* unknown */ }
      try { keepReports(l, ids, check); } catch { log("couldn't keep the run's report"); }
      return r;
    } finally {
      releaseLock(fd);
    }
  };

  const feed = makeFeed({
    now: Date.now,
    tip: () => (sourceProblem(record, rootUid) ? null : gitOut(record, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"])),
    // A history the keeper's copy no longer has (a rewrite) counts as a change.
    touched: (from, to) => {
      const out = gitOut(record, ["diff", "--name-only", from, to, "--", ...WATCHED]);
      return out === null || out !== "";
    },
    policy: () => policyHash(l),
    off: () => {
      const why = offReason(l);
      if (why) return why;
      const bad = sourceProblem(record, rootUid);
      return bad ? `the record keeper's copy isn't root's alone (${bad})` : null;
    },
    rerun: () => takeRerun(l.cainDir),
    upload: (commit, afterUnknown) => run(commit, afterUnknown, false),
    dryRun: (commit) => run(commit, false, true),
    selfOff: (cls, at) => markSelfOff(l, cls, at),
    alarm: (kind, cause) => noticeCall(notice, ["tell", kind, cause], log),
    clearAlarms: () => noticeCall(notice, ["clear", "surface"], log),
    save: (s) => writeAtomic(stateFile, JSON.stringify(s), 0o600),
    status,
    log,
  }, st);
  while (true) {
    try {
      // Cain's additions, merged first (additions only; removals and allow words ignored and logged).
      const m = mergePending(l);
      if (m) {
        const line = mergeLine(m);
        log(line);
        writeAtomic(join(l.diag, PENDING_RESULT), `${new Date().toISOString()} ${line}\n`, 0o640);
        lchownSync(join(l.diag, PENDING_RESULT), ids.rootUid ?? 0, ids.cainGid);
      }
      await feed.tick();
    } catch (e) {
      log(`a look failed: ${(e as Error).name}`);
    }
    await Bun.sleep(5_000);
  }
}

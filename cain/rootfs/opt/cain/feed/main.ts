// The surface feed (Cain 0.21.0; round 1 of pull request 130): after the record keeper's change to the
// open list reaches GitHub (state/PENDING.md, state/holds.json or state/notes/ in the keeper's
// origin/main), it uploads a fresh signed snapshot to Dane's site, at most once a minute, the last change
// in a burst winning. No one approves each upload (Dane's decision of Dec 1): the exporter's strict checks,
// the filter config Cain can't loosen and the signer decide, and a refusal sends nothing.
//
// Runs as root, from the run script. Each upload runs as the `surface` user (as-surface, side.ts) on a
// copy of the record pinned at the commit the watcher confirmed, remade for that run and read only to it.
// Runs are one at a time (a lock file, and one loop). The three keys come from the App's options, reach
// this process's environment only, and go to the uploader on its stdin: never an argument, a file Cain
// can read, or a log line. With any of them empty the feed is off, and says so once.
import { realpathSync, appendFileSync, chmodSync, closeSync, constants, existsSync, fstatSync, lchownSync, lstatSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterRun, dueAt, emptyOptions, envName, fresh, heldBack, noteChange, OPTION_NAMES, SETTLE_MS, statusLine, WATCHED, WORD_CLASSES, type FeedState, type RunResult } from "./core.ts";
import { ensureCainDir, ensureLayout, layout, LAST_RUN, outDir, PENDING_RESULT, RERUN, runRecord, systemIds, TOKENS, treeMode, type Ids, type Layout } from "./layout.ts";
import { markSelfOff, mergeLine, mergePending, offReason, policyHash, preparePolicy, writeAtomic } from "./policy.ts";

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
  selfOff: (cls: string, at: string) => void;
  relay: (text: string) => void;                    // a line typed into Cain's session
  save: (st: FeedState) => void;
  status: (line: string) => void;
  log: (m: string) => void;
}

// The feed: one state, one run at a time. tick() looks (a new confirmed record commit that touched the
// open list, a changed filter config, or Cain's ask makes an upload due) and runs a due upload of the
// commit seen; a tick during a run only looks, so what it sees stays pending for the next run.
export function makeFeed(d: Deps, start: FeedState = fresh()) {
  let st: FeedState = start;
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
  const tick = async (): Promise<FeedState> => {
    look();
    if (busy) return st;
    const now = d.now();
    const off = d.off();
    if (off) {
      d.status(statusLine(st, off, now));
      return st;
    }
    const due = dueAt(st);
    const commit = st.seen;
    if (due !== null && now >= due && commit) {
      const policy = st.policySeen ?? d.policy();
      if (heldBack(st, commit, policy)) {
        // Nothing changed since a refusal that would only come again: the change is spent.
        st = { ...st, lastChange: null, retryAt: null };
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
          if (out.cain) d.relay(out.cain);
          if (out.dane) d.relay(out.dane);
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

function gitOut(cwd: string, args: string[]): string | null {
  const p = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/", GIT_TERMINAL_PROMPT: "0" } });
  return p.exitCode === 0 ? p.stdout.toString().trim() : null;
}
function gitOk(cwd: string, args: string[]) {
  if (gitOut(cwd, ["-c", "core.hooksPath=/dev/null", ...args]) === null) throw new Error(`git ${args[0]} failed`);
}

// The run copy (item 4): the record exactly at `commit`, fetched from the keeper's copy (its
// origin/main), on a branch whose upstream is the copy itself at the same commit, so the exporter's
// revision checks hold and its fetch of that upstream changes nothing. Root's and read only to the uploader (directories 0550, files
// 0440), but for FETCH_HEAD, which the exporter's fetch of that upstream rewrites and nothing reads.
export function pinRecord(l: Layout, source: string, commit: string, ids: Ids) {
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) throw new Error("not a commit");
  const r = runRecord(l);
  if (existsSync(r)) treeMode(r, ids.rootUid ?? 0, ids.surfaceGid, 0o750, 0o640);  // writable again, to remove
  rmSync(r, { recursive: true, force: true });
  gitOk(l.run, ["init", "-q", "-b", "main", r]);
  for (const [k, v] of [["gc.auto", "0"], ["maintenance.auto", "false"], ["core.hooksPath", "/dev/null"], ["fetch.writeCommitGraph", "false"]])
    gitOk(r, ["config", k, v]);
  gitOk(r, ["fetch", "-q", "--no-tags", source, "+refs/remotes/origin/main:refs/pinned/tip"]);
  if (gitOut(r, ["cat-file", "-e", `${commit}^{commit}`]) === null) throw new Error("the commit isn't in the keeper's history");
  gitOk(r, ["update-ref", "refs/heads/pinned", commit]);
  gitOk(r, ["update-ref", "refs/heads/main", commit]);
  gitOk(r, ["update-ref", "refs/remotes/pin/pinned", commit]);
  gitOk(r, ["update-ref", "-d", "refs/pinned/tip"]);
  // Its upstream is itself, by its absolute path (git's ownership check matches the image's safe.directory
  // entry for that path; "." would be checked as a relative path and refused).
  gitOk(r, ["config", "remote.pin.url", realpathSync(r)]);
  gitOk(r, ["config", "remote.pin.fetch", "+refs/heads/pinned:refs/remotes/pin/pinned"]);
  gitOk(r, ["config", "branch.main.remote", "pin"]);
  gitOk(r, ["config", "branch.main.merge", "refs/heads/pinned"]);
  gitOk(r, ["reset", "-q", "--hard", "refs/heads/main"]);
  if (gitOut(r, ["rev-parse", "HEAD"]) !== commit) throw new Error("the copy isn't at the commit");
  const fh = join(r, ".git", "FETCH_HEAD");
  writeFileSync(fh, "");
  treeMode(r, ids.rootUid ?? 0, ids.surfaceGid, 0o550, 0o440);
  lchownSync(fh, ids.surfaceUid, ids.surfaceGid);
  chmodSync(fh, 0o600);
}

// One run at a time across processes too: a lock file root makes exclusively, its holder's pid inside; one
// whose holder is gone is taken over.
export function takeLock(path: string): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(path, "wx", 0o600);
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch {
      let pid = NaN;
      try { pid = Number(readFileSync(path, "utf8")); } catch { /* gone */ }
      let alive = false;
      if (Number.isInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); alive = true; } catch (e) { alive = (e as NodeJS.ErrnoException).code === "EPERM"; }
      }
      if (alive) return false;
      rmSync(path, { force: true });
    }
  }
  return false;
}
export const releaseLock = (path: string) => rmSync(path, { force: true });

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

// What Cain may read after a run: the places (always), and a word refusal's words alone (item 6).
export function copyDiagnostics(l: Layout, ids: Ids, r: RunResult) {
  const put = (name: string, text: string | null) => {
    const at = join(l.diag, name);
    if (text === null) return void rmSync(at, { force: true });
    writeAtomic(at, text, 0o640);
    lchownSync(at, ids.rootUid ?? 0, ids.cainGid);
  };
  put(LAST_RUN, readOwn(join(outDir(l), LAST_RUN)) ?? "");
  const word = !r.stored && WORD_CLASSES.includes(r.cls);
  put(TOKENS, word ? readOwn(join(outDir(l), TOKENS)) : null);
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

if (import.meta.main) {
  const l = layout();
  const record = process.env.RECORD_DIR ?? "/data/record";
  const relayQueue = process.env.RELAY_QUEUE ?? "/data/relay.queue";
  const asSurface = (process.env.SURFACE_AS_CMD ?? "/opt/cain/as-surface").split(" ").filter(Boolean);
  const side = new URL("./side.ts", import.meta.url).pathname;
  // The keys, kept only here and handed to the uploader on its stdin.
  const keys = { id: process.env.SURFACE_ACCESS_CLIENT_ID ?? "", secret: process.env.SURFACE_ACCESS_CLIENT_SECRET ?? "", token: process.env.SURFACE_PUBLISHER_TOKEN ?? "" };
  const empty = emptyOptions(process.env);
  for (const n of OPTION_NAMES) delete process.env[envName(n)];

  const ids = systemIds();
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
  log("on: uploads after each change to the open list, at most once a minute, while the owner's enable flag and his own terms are there");
  const lockFile = join(l.feed, "run.lock");

  const feed = makeFeed({
    now: Date.now,
    tip: () => gitOut(record, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"]),
    // A history the keeper's copy no longer has (a rewrite) counts as a change.
    touched: (from, to) => {
      const out = gitOut(record, ["diff", "--name-only", from, to, "--", ...WATCHED]);
      return out === null || out !== "";
    },
    policy: () => policyHash(l),
    off: () => offReason(l),
    rerun: () => takeRerun(l.cainDir),
    upload: async (commit, afterUnknown) => {
      if (!takeLock(lockFile)) return null;
      try {
        ensureLayout(l, ids);
        try {
          pinRecord(l, record, commit, ids);
        } catch (e) {
          log(`couldn't pin the record at the watcher's commit: ${(e as Error).message}`);
          return { stored: false, cls: "revision" };
        }
        const child = Bun.spawn([...asSurface, "bun", side, "export"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
        child.stdin.write(JSON.stringify({ ...keys, afterUnknown }));
        await child.stdin.end();
        const out = await new Response(child.stdout).text();
        await child.exited;
        let r: RunResult = { stored: false, cls: "unknown" };
        try {
          const v = JSON.parse(out.trim().split("\n").pop() ?? "");
          if (v && v.stored === true) r = { stored: true };
          else if (v && v.stored === false && typeof v.cls === "string") r = v as RunResult;
        } catch { /* unknown */ }
        try { copyDiagnostics(l, ids, r); } catch { log("couldn't write the diagnostics for Cain"); }
        return r;
      } finally {
        releaseLock(lockFile);
      }
    },
    selfOff: (cls, at) => markSelfOff(l, cls, at),
    relay: (text) => appendFileSync(relayQueue, JSON.stringify({ text }) + "\n"),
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

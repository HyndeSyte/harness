// The surface feed (Cain 0.21.0, and round 1 of pull request 130): debounce, refusals that send nothing and
// leak no word, the uploader's own user, a filter config Cain can't loosen, default off until real, pinned
// and serialized runs, refusals that never feed the watcher, diagnostics Cain can act on, the marker on the
// data volume, one word list, and the copy of the exporter the image carries.
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterRun, ALARMS, CLASSES, DAY_MS, dueAt, emptyOptions, fresh, MAX_TRIES, MIN_GAP_MS, noteChange, parseOutcome,
  RETRY_MS, SETTLE_MS, statusLine, WATCHED, type FeedState, type RunResult,
} from "../rootfs/opt/cain/feed/core.ts";
import { gitOut, keepReports, makeFeed, pinRecord, readOwn, releaseLock, removeOldKeys, sourceProblem, takeLock, takeRerun, type Deps } from "../rootfs/opt/cain/feed/main.ts";
import { exportArgs, readKeys, runExport } from "../rootfs/opt/cain/feed/side.ts";
import {
  canRead, canWrite, ensureCainDir, ensureLayout, keyFile, layout, markerFile, may, onDisk, outDir, runRecord, spec, CONFIG, TERMS, type Ids, type Layout,
} from "../rootfs/opt/cain/feed/layout.ts";
import { enabled, isStarter, markSelfOff, mergeLine, mergePending, mergeText, MIN_TERMS, offReason, policyHash, preparePolicy, termEntries } from "../rootfs/opt/cain/feed/policy.ts";

const ROOT = join(import.meta.dir, "..", "..");
const OPT = join(ROOT, "cain", "rootfs", "opt", "cain");
const EXPORTER = join(OPT, "surface", "export", "index.ts");
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" }).trim();
const ME = process.getuid!(), MYG = process.getgid!();
// The ids as the image sets them, for the table's reading (cain 1000, surface 1002)...
const IMAGE: Ids = { surfaceUid: 1002, surfaceGid: 1002, cainUid: 1000, cainGid: 1000 };
const CAIN = { uid: 1000, gids: [1000] }, SURFACE = { uid: 1002, gids: [1002] };
// ...and this test's own, for laying it out on disk (a test can't chown to another user).
const SELF: Ids = { rootUid: ME, rootGid: MYG, surfaceUid: ME, surfaceGid: MYG, cainUid: ME, cainGid: MYG };
const SEA = "a1b2c3d4e5f6a7b8c9d0".repeat(2);

const REAL_TERMS = ["Hollinsby", "Oakhollow", "Kestrelvane", "Brambleton", "Quillfeather", "Marrowby", "Tansyford", "Wrenhollow", "Ashgrove", "Fernwick", "re:pellwick\\w*"].join("\n") + "\n";

function tmpLayout(): Layout {
  const d = mkdtempSync(join(tmpdir(), "feed-layout-"));
  mkdirSync(join(d, "cain"));
  return {
    feed: join(d, "surface-feed"), diag: join(d, "surface-feed", "diag"), policy: join(d, "surface-policy"),
    uploader: join(d, "surface-uploader"), run: join(d, "surface-run"), cainDir: join(d, "cain", "surface"),
    starter: join(OPT, "surface", "starter"), exporter: EXPORTER,
  };
}
function ready(l: Layout, terms = REAL_TERMS): Layout {
  ensureLayout(l, SELF);
  ensureCainDir(l, SELF);
  preparePolicy(l);
  writeFileSync(join(l.policy, TERMS), terms);
  writeFileSync(join(l.feed, "enabled"), "");
  return l;
}

// A fake world for makeFeed(): a clock, the keeper's tip, the filter digest, every upload, dry run and alarm recorded.
function world(results: (RunResult | null)[] = [], dryResults: (RunResult | null)[] = []) {
  let now = 1_000_000;
  let tip: string | null = "c0";
  let touched = true;
  let policy = "p0";
  let off: string | null = null;
  let rerunAsked = false;
  let gate: Promise<void> | null = null;
  const uploads: { at: number; commit: string; afterUnknown: boolean }[] = [], dryRuns: { at: number; commit: string }[] = [];
  const alarms: string[] = [], clears: number[] = [], statuses: string[] = [], logs: string[] = [], selfOffs: string[] = [];
  const d: Deps = {
    now: () => now,
    tip: () => tip,
    touched: () => touched,
    policy: () => policy,
    off: () => off,
    rerun: () => { const r = rerunAsked; rerunAsked = false; return r; },
    upload: async (commit, afterUnknown) => {
      uploads.push({ at: now, commit, afterUnknown });
      if (gate) await gate;
      return results.length ? results.shift()! : { stored: true };
    },
    dryRun: async (commit) => {
      dryRuns.push({ at: now, commit });
      return dryResults.length ? dryResults.shift()! : { stored: true };
    },
    selfOff: (cls) => void selfOffs.push(cls),
    alarm: (kind) => void alarms.push(kind),
    clearAlarms: () => void clears.push(now),
    save: () => {},
    status: (l) => void statuses.push(l),
    log: (m) => void logs.push(m),
  };
  return {
    d, uploads, dryRuns, alarms, clears, statuses, logs, selfOffs,
    advance: (ms: number) => void (now += ms),
    commit: (c: string, t = true) => { tip = c; touched = t; },
    setPolicy: (p: string) => void (policy = p),
    setOff: (o: string | null) => void (off = o),
    ask: () => void (rerunAsked = true),
    hold: () => { let release!: () => void; gate = new Promise((r) => (release = r)); return () => { gate = null; release(); }; },
    get now() { return now; },
  };
}
// A feed whose dry run passed for the filter config p0.
const start = (): FeedState => ({ ...fresh(), seen: "c0", policySeen: "p0", dry: { policy: "p0", passed: true, at: 0, cls: null } });

describe("debounce: at most once a minute, the last change in a burst wins", () => {
  test("the first look uploads (the store holds nothing yet), after the dry run and the settle time", async () => {
    const w = world();
    const f = makeFeed(w.d);
    await f.tick();
    expect(w.dryRuns.length).toBe(1);
    expect(w.uploads.length).toBe(0);
    w.advance(SETTLE_MS);
    await f.tick();
    expect(w.uploads.length).toBe(1);
    expect(f.state().lastGood).not.toBeNull();
  });

  test("a burst of changes is one upload, made after the last of them settles, of the last commit", async () => {
    const w = world();
    const f = makeFeed(w.d, start());
    for (let i = 1; i <= 5; i++) { w.commit(`c${i}`); await f.tick(); w.advance(4_000); }
    expect(w.uploads.length).toBe(0);
    const lastChangeAt = w.now - 4_000;
    for (let i = 0; i < 20; i++) { w.advance(1_000); await f.tick(); }
    expect(w.uploads.map((u) => [u.at, u.commit])).toEqual([[lastChangeAt + SETTLE_MS, "c5"]]);
  });

  test("never two uploads within a minute, and a change during the wait still goes", async () => {
    const w = world();
    const f = makeFeed(w.d, start());
    w.commit("c1"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    const first = w.uploads[0].at;
    w.commit("c2");
    for (let i = 0; i < 120; i++) { w.advance(1_000); await f.tick(); }
    expect(w.uploads.length).toBe(2);
    expect(w.uploads[1].at - first).toBeGreaterThanOrEqual(MIN_GAP_MS);
    for (let i = 0; i < 300; i++) { w.advance(1_000); await f.tick(); }
    expect(w.uploads.length).toBe(2);
  });

  test("a commit that touched nothing watched makes nothing due; Cain's rerun does", async () => {
    const w = world();
    const f = makeFeed(w.d, start());
    w.commit("c1", false);
    for (let i = 0; i < 90; i++) { w.advance(1_000); await f.tick(); }
    expect(w.uploads.length).toBe(0);
    expect(f.state().seen).toBe("c1");
    w.ask();
    await f.tick();
    expect(w.uploads.length).toBe(1);
  });

  test("dueAt: settle after the change, the minute after the run, a retry", () => {
    expect(dueAt(noteChange({ ...fresh(), lastRun: 0 }, 5_000))).toBe(MIN_GAP_MS);
    expect(dueAt(noteChange(fresh(), 5_000))).toBe(5_000 + SETTLE_MS);
    expect(dueAt(fresh())).toBeNull();
    expect(dueAt({ ...fresh(), retryAt: 7 })).toBe(7);
  });
});

describe("item 4: pinned, serialized runs", () => {
  test("each run exports the exact commit the watcher confirmed; a change during the run stays pending for the next", async () => {
    const w = world();
    const f = makeFeed(w.d, start());
    w.commit("c1"); await f.tick(); w.advance(SETTLE_MS);
    const release = w.hold();
    const running = f.tick();                      // the run of c1 starts and waits
    await Bun.sleep(5);
    expect(f.busy()).toBe(true);
    w.advance(2_000); w.commit("c2");
    await f.tick();                                // a look during the run: noted, no second run
    expect(w.uploads.map((u) => u.commit)).toEqual(["c1"]);
    release();
    await running;
    expect(f.state().lastChange).not.toBeNull();   // c2 still pending
    for (let i = 0; i < 90; i++) { w.advance(1_000); await f.tick(); }
    expect(w.uploads.map((u) => u.commit)).toEqual(["c1", "c2"]);
    expect(f.state().exported).toBe("c2");
  });

  test("a run another process holds the lock for runs nothing and leaves the change pending", async () => {
    const w = world([null]);
    const f = makeFeed(w.d, start());
    w.commit("c1"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    expect(f.state().lastRun).toBeNull();
    expect(f.state().lastChange).not.toBeNull();
    w.advance(5_000); await f.tick();
    expect(w.uploads.length).toBe(2);
    expect(f.state().lastGood).not.toBeNull();
  });

  test("the run lock (round 2, item 7): a kernel lock, exclusive while its holder lives, let go when it crashes", async () => {
    const d = mkdtempSync(join(tmpdir(), "feed-lock-"));
    const lock = join(d, "run.lock");
    const fd = takeLock(lock);
    expect(fd).not.toBeNull();
    expect(takeLock(lock)).toBeNull();
    releaseLock(fd!);
    // Another process takes it, says so, and is killed outright (no cleanup of any kind runs).
    const holder = Bun.spawn(["bun", "-e", `import { takeLock } from ${JSON.stringify(join(OPT, "feed", "main.ts"))}; if (takeLock(${JSON.stringify(lock)}) === null) process.exit(3); console.log("held"); await Bun.sleep(60000);`], { stdout: "pipe", stderr: "inherit" });
    const reader = holder.stdout.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first.trim()).toBe("held");
    expect(takeLock(lock)).toBeNull();               // held while it lives, whatever its age
    holder.kill("SIGKILL");
    await holder.exited;
    const again = takeLock(lock);                    // the kernel let go when it died; no liveness check
    expect(again).not.toBeNull();
    releaseLock(again!);
    const main = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    expect(main).not.toMatch(/process\.kill\(pid, 0\)/);
  });

  test("after an unknown outcome the next run reads the store back first; retries stop at 3 for one commit", async () => {
    const w = world([{ stored: false, cls: "unknown-outcome" }, { stored: false, cls: "unknown-outcome" }, { stored: false, cls: "unknown-outcome" }]);
    const f = makeFeed(w.d, start());
    w.commit("a".repeat(40)); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    for (let i = 0; i < 30; i++) { w.advance(RETRY_MS / 5); await f.tick(); }
    expect(w.uploads.map((u) => u.afterUnknown)).toEqual([false, true, true]);
    expect(MAX_TRIES).toBe(3);
    expect(f.state().blocked?.cls).toBe("unknown-outcome");
    expect(w.alarms).toEqual([ALARMS.retries]);
    // A new commit runs again, still reading back first.
    w.commit("b".repeat(40)); w.advance(SETTLE_MS); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    expect(w.uploads.length).toBe(4);
    expect(w.uploads[3]).toMatchObject({ commit: "b".repeat(40), afterUnknown: true });
    expect(f.state().afterUnknown).toBe(false);
  });

  test("pinRecord: the copy is exactly the commit asked for, though the keeper moved on; read only, its upstream itself", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-pin-"));
    const bare = join(d, "github.git"), keeper = join(d, "keeper");
    git(d, "init", "-q", "--bare", "-b", "main", bare);
    git(d, "clone", "-q", bare, keeper);
    mkdirSync(join(keeper, "state"));
    writeFileSync(join(keeper, "state", "PENDING.md"), "one\n");
    git(keeper, "add", "-A"); git(keeper, "commit", "-qm", "one"); git(keeper, "push", "-q", "origin", "HEAD:main");
    const first = git(keeper, "rev-parse", "HEAD");
    writeFileSync(join(keeper, "state", "PENDING.md"), "two\n");
    git(keeper, "commit", "-qam", "two"); git(keeper, "push", "-q", "origin", "HEAD:main"); git(keeper, "fetch", "-q");
    const l = tmpLayout();
    ensureLayout(l, SELF);
    pinRecord(l, keeper, first, SELF);
    const r = runRecord(l);
    expect(git(r, "rev-parse", "HEAD")).toBe(first);
    expect(git(r, "rev-parse", "@{upstream}")).toBe(first);
    expect(readFileSync(join(r, "state", "PENDING.md"), "utf8")).toBe("one\n");
    expect(statSync(join(r, "state", "PENDING.md")).mode & 0o777).toBe(0o440);
    expect(statSync(join(r, "state")).mode & 0o777).toBe(0o550);
    expect(statSync(join(r, ".git", "FETCH_HEAD")).mode & 0o777).toBe(0o600);
    expect(() => pinRecord(l, keeper, "f".repeat(40), SELF)).toThrow();
    expect(() => pinRecord(l, keeper, "not-a-commit", SELF)).toThrow();
  });
});

describe("item 5, and round 2 item 3: refusals never feed the watcher, and never loop", () => {
  test("round 2, item 3: a deterministic refusal isn't tried again for a new record commit or a rerun; once a day, or on a new filter config", async () => {
    const w = world([{ stored: false, cls: "rejected" }, { stored: false, cls: "rejected" }, { stored: false, cls: "rejected" }]);
    const f = makeFeed(w.d, start());
    w.commit("c1"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    expect(w.uploads.length).toBe(1);
    // New commits, every ten minutes for hours, and Cain's reruns: nothing runs.
    for (let i = 2; i < 60; i++) { w.commit(`c${i}`); w.ask(); w.advance(10 * 60_000); await f.tick(); }
    expect(w.uploads.length).toBe(1);
    expect(w.statuses.at(-1)).toContain("or when the filter config changes");
    // A new filter config runs it again at once (after its dry run).
    w.setPolicy("p1"); await f.tick();
    w.advance(SETTLE_MS); await f.tick();
    expect(w.uploads.length).toBe(2);
    // And a day after the last refusal, once, though nothing changed.
    const at = w.now;
    for (let i = 0; i < 25; i++) { w.advance(60 * 60_000); await f.tick(); }
    expect(w.uploads.length).toBe(3);
    expect(w.uploads[2].at - at).toBeGreaterThanOrEqual(DAY_MS);
  });

  test("only transient classes retry on a timer; a deterministic one waits a day", () => {
    for (const cls of ["revision", "unknown-outcome", "unresolved"] as const)
      expect([cls, afterRun(fresh(), 0, 0, { stored: false, cls }, "c", "p").state.retryAt]).toEqual([cls, RETRY_MS]);
    for (const cls of ["unknown-word", "rejected", "config", "key", "gate", "unknown", "record"] as const) {
      const s = afterRun(fresh(), 0, 0, { stored: false, cls }, "c", "p").state;
      expect([cls, s.retryAt, s.blocked]).toEqual([cls, DAY_MS, { commit: "c", policy: "p", cls, until: DAY_MS }]);
    }
  });

  test("history and preflight refusals turn the feed off: the mark, the status, the owner's alarm once", async () => {
    for (const cls of ["history", "preflight"] as const) {
      const w = world([{ stored: false, cls }]);
      const f = makeFeed(w.d, start());
      w.commit("c1"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
      expect(w.selfOffs).toEqual([cls]);
      expect(w.alarms).toEqual([ALARMS.off]);
      expect(f.state().retryAt).toBeNull();
    }
    const l = ready(tmpLayout());
    expect(offReason(l, ME)).toBeNull();
    markSelfOff(l, "history", "2026-12-02T00:00:00.000Z");
    expect(offReason(l, ME)).toContain("turned itself off after a history refusal");
    expect(statusLine(fresh(), offReason(l, ME), 0)).toMatch(/^surface feed: off \(the feed turned itself off/);
    rmSync(join(l.feed, "self-off"));
    expect(offReason(l, ME)).toBeNull();
  });

  test("round 2, item 3: feedback for Cain is the feed's status files alone: nothing typed to his session, nothing in the record", () => {
    const main = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    const core = readFileSync(join(OPT, "feed", "core.ts"), "utf8");
    for (const src of [main, core]) {
      expect(src).not.toMatch(/relay\.queue|RELAY_QUEUE|appendFileSync|relay:/);
      expect(src).not.toMatch(/record-queue|RECORD_QUEUE/);
    }
    for (const w of ["cainTask", "daneLine", "gaveUpLine", "selfOffLine"]) expect(core).not.toContain(`function ${w}`);
  });

  test("the feed's state and Cain's diagnostics live outside the record, and outside every watched path", () => {
    const l = layout({});
    for (const p of [l.feed, l.diag, l.policy, l.uploader, l.run, l.cainDir]) {
      expect(p.startsWith("/data/record")).toBe(false);
      for (const w of WATCHED) expect(p.includes(w)).toBe(false);
    }
  });

  test("only the exporter's class and counts lines are read; any other text is an unknown refusal", () => {
    const leak = "unknown word: state/PENDING.md:9: title\nzorblat Kestrel\nunattended: refused (unknown-word); nothing sent.";
    expect(parseOutcome(leak, 1)).toEqual({ stored: false, cls: "unknown-word" });
    expect(parseOutcome("unattended: stored.", 0)).toEqual({ stored: true });
    expect(parseOutcome("unattended: stored.", 1)).toEqual({ stored: false, cls: "unknown" });
    expect(parseOutcome("unattended: refused (zorblat); nothing sent.", 1)).toEqual({ stored: false, cls: "unknown" });
    expect(parseOutcome("", null)).toEqual({ stored: false, cls: "unknown" });
    const counted = "unattended: left out 2 row(s) for a term, 1 for an unknown word.\nunattended: stored.";
    expect(parseOutcome(counted, 0)).toEqual({ stored: true, leftOut: { term: 2, unknown: 1 } });
    expect(parseOutcome("unattended: checked.", 0)).toEqual({ stored: false, cls: "unknown" });
    expect(parseOutcome("unattended: checked.", 0, true)).toEqual({ stored: true });
  });

  test("the status line: the last good upload, the last refusal's class, the rows left out by reason, the next due", () => {
    const at = Date.parse("2026-12-01T15:00:00Z");
    const st = afterRun(noteChange(start(), 0), 0, at, { stored: false, cls: "rejected", leftOut: { term: 1, unknown: 2 } }, "c", "p0").state;
    expect(statusLine({ ...st, seen: "c" }, null, at)).toBe(
      "surface feed: last good upload never; last refusal rejected at 2026-12-01T15:00:00.000Z, 1 in a row; last run left out 3 row(s) (1 for a term, 2 for an unknown word); next due 2026-12-02T15:00:00.000Z, or when the filter config changes",
    );
    const good = afterRun(st, 0, Date.parse("2026-12-01T15:02:00Z"), { stored: true, leftOut: { term: 0, unknown: 0 } }, "c", "p0").state;
    expect(statusLine(good, null, 0)).toMatch(/last good upload 2026-12-01T15:02:00.000Z; last refusal rejected at .*, since cleared; last run left out 0 row\(s\).*; next due nothing due/);
    expect(statusLine(fresh(), "surface_publisher_token empty in the App's options", 0)).toBe("surface feed: off (surface_publisher_token empty in the App's options)");
  });
});

describe("round 2, item 1: unknown words drop rows, and never reach the assistant", () => {
  test("the refused words, the places and the dry run's report are root's alone (0600, root's folder); Cain and surface read none", () => {
    const l = layout({});
    for (const n of ["refused-words.txt", "last-run.txt", "dry-run.txt"]) {
      const p = join(l.feed, n);
      expect(spec(l, IMAGE).find((e) => e.path === p)).toMatchObject({ uid: 0, gid: 0, mode: 0o600 });
      expect([p, canRead(l, IMAGE, p, CAIN), canRead(l, IMAGE, p, SURFACE)]).toEqual([p, false, false]);
    }
    // Nothing of a word or a place where Cain can read.
    for (const e of spec(l, IMAGE).filter((x) => x.path.startsWith(l.diag + "/"))) expect(e.path).toBe(join(l.diag, "pending-result.txt"));
  });

  test("keepReports copies the uploader's words and places into root's folder at 0600, never the diagnostics folder", () => {
    const l = ready(tmpLayout());
    mkdirSync(outDir(l), { recursive: true });
    writeFileSync(join(outDir(l), "rejected-tokens.txt"), "# unknown words\nzorblatquix\n");
    writeFileSync(join(outDir(l), "last-run.txt"), "unattended: stored.\n");
    keepReports(l, SELF);
    expect(readFileSync(join(l.feed, "refused-words.txt"), "utf8")).toContain("zorblatquix");
    expect(statSync(join(l.feed, "refused-words.txt")).mode & 0o777).toBe(0o600);
    expect(statSync(join(l.feed, "last-run.txt")).mode & 0o777).toBe(0o600);
    expect(readdirSync(l.diag).filter((n) => n !== "pending-result.txt")).toEqual([]);
    keepReports(l, SELF, true);
    expect(readFileSync(join(l.feed, "dry-run.txt"), "utf8")).toContain("zorblatquix");
    expect(statSync(join(l.feed, "dry-run.txt")).mode & 0o777).toBe(0o600);
  });

  test("the status gives only counts by reason; Cain's commands, CLAUDE.md and DOCS carry no refused-words path for him", () => {
    const line = statusLine({ ...start(), leftOut: { term: 4, unknown: 5 } }, null, 0);
    expect(line).toContain("last run left out 9 row(s) (4 for a term, 5 for an unknown word)");
    const sh = readFileSync(join(OPT, "surface-feed.sh"), "utf8");
    expect(sh).not.toMatch(/rejected-tokens|refused-words|last-run|\bwords\)|\bplaces\)/);
    const claude = readFileSync(join(OPT, "CLAUDE.md"), "utf8");
    const at = claude.indexOf("## The surface feed");
    const section = claude.slice(at, claude.indexOf("\n## ", at + 5));
    expect(section).not.toMatch(/refused words|rejected-tokens|surface-feed\.sh words|places/);
    const docs = readFileSync(join(ROOT, "cain", "DOCS.md"), "utf8");
    const d0 = docs.indexOf("## The surface feed");
    const feed = docs.slice(d0, docs.indexOf("\n## ", d0 + 5));
    expect(feed).not.toMatch(/rejected-tokens|diag\/last-run|propose/i);
    expect(feed).toContain("refused-words.txt");
  });
});

describe("round 2, item 2: the first upload only after a dry run on the real record", () => {
  test("no upload until a dry run passes for the current filter config; a failed one waits a day or a new config", async () => {
    const w = world([], [{ stored: false, cls: "row-warning" }, { stored: false, cls: "row-warning" }]);
    const f = makeFeed(w.d, { ...fresh(), seen: "c0", policySeen: "p0" });
    w.commit("c1");
    for (let i = 0; i < 120; i++) { w.advance(60_000); await f.tick(); }
    expect(w.dryRuns.length).toBe(1);
    expect(w.uploads.length).toBe(0);
    expect(w.statuses.at(-1)).toMatch(/^surface feed: no upload until a dry run on the current record and filter config passes; the last one was refused \(row-warning\)/);
    // New commits don't run it again.
    for (let i = 2; i < 10; i++) { w.commit(`c${i}`); w.advance(60_000); await f.tick(); }
    expect(w.dryRuns.length).toBe(1);
    // A new filter config does (and it fails again); then a day later once more, which passes.
    w.setPolicy("p1"); await f.tick();
    expect(w.dryRuns.length).toBe(2);
    for (let i = 0; i < 25; i++) { w.advance(60 * 60_000); await f.tick(); }
    expect(w.dryRuns.length).toBe(3);
    expect(f.state().dry).toMatchObject({ policy: "p1", passed: true });
    w.advance(SETTLE_MS); await f.tick();
    expect(w.uploads.length).toBe(1);
  });

  test("a policy change needs a new dry run before the next upload", async () => {
    const w = world();
    const f = makeFeed(w.d, start());
    w.commit("c1"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    expect([w.dryRuns.length, w.uploads.length]).toEqual([0, 1]);
    w.setPolicy("p1"); w.advance(MIN_GAP_MS); await f.tick();
    expect([w.dryRuns.length, w.uploads.length]).toEqual([1, 1]);
    w.advance(SETTLE_MS); await f.tick();
    expect(w.uploads.length).toBe(2);
    expect(f.state().dry?.policy).toBe("p1");
  });

  test("off while a starter marker or a starter line remains anywhere in the terms file, whatever the count", () => {
    const starter = readFileSync(join(OPT, "surface", "starter", TERMS), "utf8");
    const own = REAL_TERMS + "Lindenholt\n";
    const l = ready(tmpLayout(), own);
    expect(offReason(l, ME)).toBeNull();
    // One starter line among the owner's.
    writeFileSync(join(l.policy, TERMS), own + "re:surprise\\w*\n");
    expect(offReason(l, ME)).toContain("still holds the image's made-up starter");
    // The marker at the end of a long file.
    writeFileSync(join(l.policy, TERMS), own + starter.split("\n")[0] + "\n");
    expect(offReason(l, ME)).toContain("still holds the image's made-up starter");
    expect(isStarter("Lindenholt\n  Juniper  \n", starter)).toBe(true);
  });

  test("the uploader's dry run passes --check (nothing sent), and the feed keeps its report root's", () => {
    const l = layout({});
    expect(exportArgs(l, false, true).at(-1)).toBe("--check");
    expect(exportArgs(l, true, true)).not.toContain("--after-unknown");
    const main = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    expect(main).toContain("dryRun: (commit) => run(commit, false, true)");
    expect(main).toContain("keepReports(l, ids, check)");
  });
});

describe("round 2, item 4: the owner hears directly, once an episode", () => {
  test("transient retries running out raise one alarm; the next good upload clears it", async () => {
    const t = { stored: false, cls: "unresolved" } as const;
    const w = world([t, t, t, t, t, t, { stored: true }]);
    const f = makeFeed(w.d, start());
    w.commit("c1"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    for (let i = 0; i < 20; i++) { w.advance(RETRY_MS); await f.tick(); }
    expect(w.alarms).toEqual([ALARMS.retries]);
    w.commit("c2"); w.advance(SETTLE_MS); await f.tick();
    for (let i = 0; i < 20; i++) { w.advance(RETRY_MS); await f.tick(); }
    expect(w.alarms).toEqual([ALARMS.retries]);   // the same episode: once
    w.commit("c3"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    expect(f.state().lastGood).not.toBeNull();
    expect(w.clears.length).toBe(1);
    expect(f.state().alarms).toEqual({ off: false, retries: false, stale: false });
  });

  test("no good upload within 24 hours of a pending change: one alarm; cleared by the next good upload", async () => {
    const r = { stored: false, cls: "rejected" } as const;
    const w = world([r, r, { stored: true }]);
    const f = makeFeed(w.d, start());
    w.commit("c1"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    for (let i = 0; i < 23; i++) { w.advance(60 * 60_000); await f.tick(); }
    expect(w.alarms).toEqual([]);
    for (let i = 0; i < 30; i++) { w.advance(60 * 60_000); await f.tick(); }
    expect(w.alarms).toEqual([ALARMS.stale]);
    expect(f.state().lastGood).not.toBeNull();
    expect(w.clears.length).toBe(1);
  });

  test("while the feed is off no day's alarm counts; once on, the day starts", async () => {
    const w = world();
    const f = makeFeed(w.d, start());
    w.setOff("the owner's enable flag isn't set");
    w.commit("c1");
    for (let i = 0; i < 50; i++) { w.advance(60 * 60_000); await f.tick(); }
    expect(w.alarms).toEqual([]);
    w.setOff(null);
    await f.tick();
    expect(w.alarms).toEqual([]);
  });

  test("notice.sh has the surface group: three alarms, each raised and cleared, each naming its cause", () => {
    const NOTICE = join(OPT, "notice.sh");
    const src = readFileSync(NOTICE, "utf8");
    expect(src).toMatch(/GROUPS_ALL="[^"]* surface"/);
    expect(src).toContain("surface-off|surface-retries|surface-stale) echo surface ;;");
    expect(src).toContain('surface) groups="surface" ;;');
    for (const k of Object.values(ALARMS)) {
      const r = Bun.spawnSync(["bash", NOTICE, "text", k, "a cause"], { stdout: "pipe", stderr: "pipe" });
      expect([k, r.exitCode]).toEqual([k, 0]);
      const t = r.stdout.toString();
      expect(t).toContain("(a cause)");
      expect(t).not.toContain("—");
    }
    const main = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    expect(main).toContain('noticeCall(notice, ["tell", kind, cause], log)');
    expect(main).toContain('noticeCall(notice, ["clear", "surface"], log)');
  });
});

describe("item 1: the uploader's own identity", () => {
  test("the table: only surface (and root) can read the key, the marker and its home; Cain can't, nor write the config", () => {
    const l = layout({});
    for (const p of [keyFile(l), markerFile(l), join(l.uploader, "key"), outDir(l)]) {
      expect([p, canRead(l, IMAGE, p, CAIN)]).toEqual([p, false]);
      expect([p, canRead(l, IMAGE, p, SURFACE)]).toEqual([p, true]);
    }
    for (const p of [join(l.policy, TERMS), join(l.policy, CONFIG)]) {
      expect([p, canWrite(l, IMAGE, p, CAIN), canRead(l, IMAGE, p, CAIN)]).toEqual([p, false, false]);
      expect([p, canWrite(l, IMAGE, p, SURFACE), canRead(l, IMAGE, p, SURFACE)]).toEqual([p, false, true]);
    }
    for (const p of [join(l.diag, "pending-result.txt"), join(l.feed, "status.txt")]) {
      expect([p, canRead(l, IMAGE, p, CAIN), canWrite(l, IMAGE, p, CAIN)]).toEqual([p, true, false]);
      expect([p, canRead(l, IMAGE, p, SURFACE)]).toEqual([p, p.endsWith("status.txt")]);
    }
    for (const p of [join(l.feed, "enabled"), join(l.feed, "self-off"), join(l.feed, "state.json")]) {
      expect([p, canWrite(l, IMAGE, p, CAIN), canWrite(l, IMAGE, p, SURFACE)]).toEqual([p, false, false]);
    }
    // The marker is on the persistent data volume (item 8).
    expect(markerFile(l)).toBe("/data/surface-uploader/key/surface.last-upload.json");
  });

  test("ensureLayout sets every mode in the table on disk, and removes a link planted at a managed path", () => {
    const l = tmpLayout();
    mkdirSync(l.feed);
    symlinkSync("/etc", l.diag);
    ensureLayout(l, SELF);
    expect(lstatSync(l.diag).isDirectory()).toBe(true);
    mkdirSync(join(l.uploader, "key"), { recursive: true });
    writeFileSync(keyFile(l), "k"); writeFileSync(markerFile(l), "{}");
    preparePolicy(l);
    ensureLayout(l, SELF);
    for (const e of spec(l, SELF)) {
      const got = onDisk(e.path);
      if (got) expect([e.path, got.mode]).toEqual([e.path, e.mode]);
    }
    expect(onDisk(join(l.policy, ".git", "HEAD"))?.mode).toBe(0o640);
  });

  test("Cain's folder: made when missing; a link at its name is left alone and never used", () => {
    const l = tmpLayout();
    expect(ensureCainDir(l, SELF)).toBe(true);
    const l2 = tmpLayout();
    symlinkSync("/etc", l2.cainDir);
    expect(ensureCainDir(l2, SELF)).toBe(false);
    expect(mergePending(l2)).toBeNull();
  });

  test("the keys reach the uploader on stdin only; as-surface runs as surface with nothing of root's environment", () => {
    const main = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    expect(main).toContain('Bun.spawn([...asSurface, "bun", side, "export"], { stdin: "pipe"');
    expect(main).toContain("child.stdin.write(JSON.stringify({ ...keys, afterUnknown, check }))");
    expect(main).not.toMatch(/as-cain|asCain/);
    const as = readFileSync(join(OPT, "as-surface"), "utf8");
    expect(as).toContain("setpriv --reuid=surface --regid=surface --init-groups --no-new-privs --inh-caps=-all --bounding-set=-all");
    expect(as).toContain("env -i HOME=/data/surface-uploader");
    const run = readFileSync(join(ROOT, "cain", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
    expect(run).toContain('bun "$OPT/feed/main.ts"');
    expect(run.split("\n").filter((l) => /SURFACE_(ACCESS|PUBLISHER)/.test(l) && /echo|printf|log/.test(l))).toEqual([]);
    expect(readKeys('{"id":"a","secret":"b","token":"c","afterUnknown":true}')).toEqual({ id: "a", secret: "b", token: "c", afterUnknown: true, check: false });
    expect(readKeys('{"id":"a","secret":"","token":"c"}')).toBeNull();
  });

  test("the image makes the surface user, a read-only root-owned exporter tree, and git's trust of root's repositories", () => {
    const df = readFileSync(join(ROOT, "cain", "Dockerfile"), "utf8");
    expect(df).toContain("useradd -u 1002 -g surface -d /data/surface-uploader -M -s /usr/sbin/nologin surface");
    expect(df).toContain("chown -R root:root /opt/cain/surface");
    expect(df).toContain("chmod -R a+rX,a-w /opt/cain/surface");
    for (const p of ["/opt/cain/surface", "/data/surface-policy", "/data/surface-run/record"]) expect(df).toContain(`safe.directory ${p}`);
    // The clean check takes no index lock (a root git refreshing the index would leave it writable), and
    // the modes are set after it.
    expect(df).toContain('test -z "$(git --no-optional-locks -C /opt/cain/surface status --porcelain --untracked-files=all --ignored)"');
    expect(df.indexOf("--no-optional-locks -C /opt/cain/surface status")).toBeLessThan(df.indexOf("chmod -R a+rX,a-w /opt/cain/surface"));
    expect(df).toContain("/opt/cain/as-surface");
  });
});

describe("item 2: a filter config Cain can't loosen", () => {
  test("additions merge; removals and allow-list lines are ignored and logged by line number, never the term", () => {
    const { text, result } = mergeText("# terms\nJuniper\n", "Oakhollow\n-Juniper\n!Juniper\nremove: Juniper\nallow: zorblat\nallow_words: kestrel\nJuniper\nre:(a+)+\n");
    expect(text).toBe("# terms\nJuniper\nOakhollow\n");
    expect(result).toEqual({ added: 1, already: 1, ignoredRemovals: [2, 3, 4], ignoredAllow: [5, 6], refused: [8] });
    const line = mergeLine(result);
    expect(line).toContain("ignored 3 removals (line 2, 3, 4)");
    expect(line).toContain("ignored 2 allow-list lines (line 5, 6)");
    expect(line).not.toMatch(/Juniper|zorblat|kestrel|Oakhollow/);
  });

  test("the pending file in Cain's folder: an addition is merged and committed; a removal is ignored and logged; the file is taken", () => {
    const l = ready(tmpLayout());
    const before = git(l.policy, "rev-parse", "HEAD");
    writeFileSync(join(l.cainDir, "pending-terms.txt"), "Pinecrest\n-Hollinsby\n");
    const r = mergePending(l)!;
    expect(r.added).toBe(1);
    expect(r.ignoredRemovals).toEqual([2]);
    const terms = readFileSync(join(l.policy, TERMS), "utf8");
    expect(terms).toContain("Pinecrest");
    expect(terms).toContain("Hollinsby");
    expect(git(l.policy, "rev-parse", "HEAD")).not.toBe(before);
    expect(git(l.policy, "status", "--porcelain")).toBe("");
    expect(existsSync(join(l.cainDir, "pending-terms.txt"))).toBe(false);
    expect(mergePending(l)).toBeNull();
  });

  test("a pending file that is a link is never followed", () => {
    const l = ready(tmpLayout());
    const secret = join(l.feed, "secret.txt");
    writeFileSync(secret, "Leakedterm\n");
    symlinkSync(secret, join(l.cainDir, "pending-terms.txt"));
    const r = mergePending(l)!;
    expect(r.added).toBe(0);
    expect(r.refused).toEqual([0]);
    expect(readFileSync(join(l.policy, TERMS), "utf8")).not.toContain("Leakedterm");
    expect(existsSync(secret)).toBe(true);
  });

  test("the config's modes: root's, group surface read only, nothing for others (so not Cain)", () => {
    const l = layout({});
    for (const f of [TERMS, CONFIG]) {
      const e = spec(l, IMAGE).find((x) => x.path === join(l.policy, f))!;
      expect([e.uid, e.gid, e.mode]).toEqual([0, 1002, 0o640]);
    }
    expect(spec(l, IMAGE).find((x) => x.path === l.policy)).toMatchObject({ uid: 0, gid: 1002, mode: 0o750 });
  });
});

describe("item 3: default off until real", () => {
  test("off while the enable flag is absent, or not root's", () => {
    const l = ready(tmpLayout());
    expect(offReason(l, ME)).toBeNull();
    rmSync(join(l.feed, "enabled"));
    expect(offReason(l, ME)).toContain("enable flag");
    symlinkSync(join(l.policy, TERMS), join(l.feed, "enabled"));
    expect(enabled(l, ME)).toBe(false);
    rmSync(join(l.feed, "enabled"));
    writeFileSync(join(l.feed, "enabled"), "");
    expect(enabled(l, ME + 1)).toBe(false);
  });

  test("off while the terms file is the starter, by its marker or its bytes", () => {
    const l = ready(tmpLayout(), readFileSync(join(OPT, "surface", "starter", TERMS), "utf8"));
    expect(offReason(l, ME)).toBe("the private terms file still holds the image's made-up starter (its marker or one of its lines)");
    // The marker, even with ten more entries added after it.
    writeFileSync(join(l.policy, TERMS), readFileSync(join(OPT, "surface", "starter", TERMS), "utf8") + REAL_TERMS);
    expect(offReason(l, ME)).toBe("the private terms file still holds the image's made-up starter (its marker or one of its lines)");
    // Its bytes, with no marker (a starter without one).
    const s = mkdtempSync(join(tmpdir(), "feed-starter-"));
    writeFileSync(join(s, TERMS), REAL_TERMS);
    expect(isStarter(REAL_TERMS, REAL_TERMS)).toBe(true);
    const l2 = ready({ ...tmpLayout(), starter: join(OPT, "surface", "starter") });
    writeFileSync(join(l2.policy, TERMS), REAL_TERMS);
    expect(offReason({ ...l2, starter: s }, ME)).toBe("the private terms file still holds the image's made-up starter (its marker or one of its lines)");
  });

  test("off with fewer than 10 entries", () => {
    const nine = REAL_TERMS.split("\n").slice(0, 9).join("\n") + "\n";
    expect(termEntries(nine).length).toBe(9);
    const l = ready(tmpLayout(), "# notes don't count\n" + nine);
    expect(MIN_TERMS).toBe(10);
    expect(offReason(l, ME)).toBe("the private terms file has 9 entries, fewer than 10");
    writeFileSync(join(l.policy, TERMS), nine + "Tenthword\n");
    expect(offReason(l, ME)).toBeNull();
  });

  test("the feed itself while off uploads nothing and says off in the status", async () => {
    const w = world();
    const f = makeFeed(w.d, start());
    w.setOff("the owner's enable flag isn't set");
    w.commit("c1");
    for (let i = 0; i < 90; i++) { w.advance(1_000); await f.tick(); }
    expect(w.uploads.length).toBe(0);
    expect(w.statuses.at(-1)).toBe("surface feed: off (the owner's enable flag isn't set)");
    w.setOff(null);
    await f.tick();
    expect(w.uploads.length).toBe(1);
  });

  test("the feed process started with an option empty: says off once, writes the status, uploads nothing", async () => {
    const l = tmpLayout();
    const relay = join(l.feed + "-relay.queue");
    // Round 2, item 5: an old signing key left in Cain's folder is deleted at start, and logged.
    const old = join(l.feed, "..", "cain", "surface", "key");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "surface.key"), "-----BEGIN PRIVATE KEY-----\nnot a real key\n-----END PRIVATE KEY-----\n");
    writeFileSync(join(old, "surface.pub.entry"), "public\n");
    const child = Bun.spawn(["bun", join(OPT, "feed", "main.ts")], {
      env: {
        PATH: process.env.PATH!, SURFACE_FEED_DIR: l.feed, SURFACE_POLICY_DIR: l.policy, SURFACE_UPLOADER_HOME: l.uploader,
        SURFACE_RUN_DIR: l.run, SURFACE_DIR: l.cainDir, RELAY_QUEUE: relay, SURFACE_AS_CMD: "", SURFACE_STARTER: l.starter,
        SURFACE_EXPORTER: EXPORTER, RECORD_DIR: join(l.feed, "..", "record"), SURFACE_CAIN_DIRS: join(l.feed, "..", "cain"),
        SURFACE_NOTICE: "/bin/false",
        ROOT_UID: String(ME), ROOT_GID: String(MYG), SURFACE_UID: String(ME), SURFACE_GID: String(MYG), CAIN_UID: String(ME), CAIN_GID: String(MYG),
        SURFACE_ACCESS_CLIENT_ID: "id", SURFACE_ACCESS_CLIENT_SECRET: "secret-value", SURFACE_PUBLISHER_TOKEN: "",
      },
      stdout: "pipe", stderr: "pipe",
    });
    const statusFile = join(l.feed, "status.txt");
    for (let i = 0; i < 150 && !existsSync(statusFile); i++) await Bun.sleep(100);
    await Bun.sleep(300);
    child.kill();
    const out = await new Response(child.stdout).text();
    expect(readFileSync(statusFile, "utf8")).toBe("surface feed: off (surface_publisher_token empty in the App's options)\n");
    expect(out.split("\n").filter((x) => x.includes("off:"))).toEqual(["[surface-feed] off: surface_publisher_token empty in the App's options"]);
    expect(out).not.toContain("secret-value");
    expect(existsSync(relay)).toBe(false);
    expect(out.split("\n").filter((x) => x.includes("made one from the image's made-up starter")).length).toBe(2);
    expect(existsSync(join(old, "surface.key"))).toBe(false);
    expect(existsSync(join(old, "surface.pub.entry"))).toBe(true);
    expect(out).toContain(`deleted an old surface signing key in Cain's folders: ${join(old, "surface.key")}`);
    expect(existsSync(keyFile(l))).toBe(true);     // the key made once, in the uploader's home
    expect(statSync(keyFile(l)).mode & 0o777).toBe(0o600);
  });
});

describe("items 6 and 8: the run's reports; the marker on the data volume", () => {
  function recordFor(l: Layout, row: string) {
    const d = join(l.feed, "..");
    const bare = join(d, "github.git"), keeper = join(d, "keeper");
    git(d, "init", "-q", "--bare", "-b", "main", bare);
    git(d, "clone", "-q", bare, keeper);
    cpSync(join(ROOT, "surface", "export", "fixtures", "synthetic", "state"), join(keeper, "state"), { recursive: true });
    const p = join(keeper, "state", "PENDING.md");
    writeFileSync(p, readFileSync(p, "utf8").trimEnd() + "\n" + row + "\n");
    git(keeper, "add", "-A"); git(keeper, "commit", "-qm", "record"); git(keeper, "push", "-q", "origin", "HEAD:main"); git(keeper, "fetch", "-q");
    return { keeper, commit: git(keeper, "rev-parse", "HEAD") };
  }

  test("the real exporter on the pinned copy, as the dry run runs it: the word's row left out and counted, nothing sent, the words root's alone", async () => {
    const l = ready(tmpLayout());
    // The exporter config of the image's starter, with the record's fixture names.
    const { keeper, commit } = recordFor(l, "| S3 | Ask Kestrelvanez to zorblatquix the shed. | Cain | Read it. | | Done. | 2026-11-18 |");
    cpSync(join(ROOT, "surface", "export", "fixtures", "exporter.json"), join(l.policy, CONFIG));
    preparePolicy(l);
    ensureLayout(l, SELF);
    pinRecord(l, keeper, commit, SELF);
    execFileSync("bun", [EXPORTER, "--keygen", join(l.uploader, "key")], { stdio: "ignore" });
    const r = await runExport(l, { id: "the-id-value", secret: "the-secret-value", token: "the-token-value", check: true });
    expect(r).toEqual({ stored: true, leftOut: { term: 0, unknown: 1 } });
    keepReports(l, SELF, true);
    const report = readFileSync(join(l.feed, "dry-run.txt"), "utf8");
    expect(report).toContain("unattended: checked.");
    expect(report).toContain("# unknown words\nzorblatquix\n# capitalised words\nKestrelvanez\n");
    expect(report).not.toContain("the-id-value");
    expect(statSync(join(l.feed, "dry-run.txt")).mode & 0o777).toBe(0o600);
    expect(existsSync(markerFile(l))).toBe(false);   // nothing went anywhere
    // The words never reach the diagnostics Cain reads.
    expect(readdirSync(l.diag).filter((n) => n !== "pending-result.txt")).toEqual([]);
  });

  test("the exporter's arguments: the pinned copy, root's terms and config, the uploader's key, the words to its own folder", () => {
    const l = layout({});
    expect(exportArgs(l)).toEqual([
      "--record", "/data/surface-run/record", "--private-terms", "/data/surface-policy/private-terms.txt", "--config", "/data/surface-policy/exporter.json",
      "--key", "/data/surface-uploader/key/surface.key", "--put", "https://ingest.heycain.com/snapshot", "--unattended",
      "--rejected-tokens", "/data/surface-uploader/out/rejected-tokens.txt",
    ]);
    expect(exportArgs(l, true).at(-1)).toBe("--after-unknown");
  });

  test("readOwn follows no link", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-own-"));
    writeFileSync(join(d, "a"), "x");
    symlinkSync(join(d, "a"), join(d, "b"));
    expect(readOwn(join(d, "a"))).toBe("x");
    expect(readOwn(join(d, "b"))).toBeNull();
  });

  test("the marker survives a rebuild-like reset of the image paths: the exporter tree remade, the data volume kept", async () => {
    const l = tmpLayout();
    const image = join(l.feed, "..", "opt");
    const copyImage = () => { rmSync(image, { recursive: true, force: true }); cpSync(join(OPT, "surface"), image, { recursive: true });
      git(image, "init", "-q", "-b", "main"); git(image, "add", "-A"); git(image, "commit", "-qm", "image"); };
    copyImage();
    const li = { ...l, exporter: join(image, "export", "index.ts") };
    ensureLayout(li, SELF);
    mkdirSync(join(li.uploader, "key"), { recursive: true });
    writeFileSync(markerFile(li), JSON.stringify({ commit: SEA, seq: 1, id: "e".repeat(64), at: "2026-12-01T00:00:00.000Z" }) + "\n");
    copyImage();                                     // the image's paths replaced, as an update does
    expect(markerFile(li).startsWith(image)).toBe(false);
    expect(JSON.parse(readFileSync(markerFile(li), "utf8")).commit).toBe(SEA);
    const { lastUploadFile } = await import(join(image, "export", "index.ts"));
    expect(lastUploadFile(keyFile(li))).toBe(markerFile(li));
  });
});

describe("item 9: one word list and one loader", () => {
  test("exactly one vocabulary in the exporter and one vendored copy, read by one loader each, the copy identical", () => {
    const files = execFileSync("git", ["-C", ROOT, "ls-files"], { encoding: "utf8" }).split("\n");
    expect(files.filter((f) => /(^|\/)vocabulary[^/]*\.txt$/.test(f)).sort()).toEqual(["cain/rootfs/opt/cain/surface/export/vocabulary.txt", "surface/export/vocabulary.txt"]);
    const readers = files.filter((f) => /\.(ts|py|sh)$/.test(f) && !/\.test\.ts$/.test(f) && !f.includes("/tools/") && existsSync(join(ROOT, f)) && /vocabulary\.txt"\)/.test(readFileSync(join(ROOT, f), "utf8")));
    expect(readers.sort()).toEqual(["cain/rootfs/opt/cain/surface/export/lib.ts", "surface/export/lib.ts"]);
    for (const f of readers) expect(readFileSync(join(ROOT, f), "utf8").match(/vocabulary\.txt"\)/g)!.length).toBe(1);
    expect(readFileSync(join(ROOT, files.find((f) => f === "cain/rootfs/opt/cain/surface/export/vocabulary.txt")!), "utf8")).toBe(readFileSync(join(ROOT, "surface/export/vocabulary.txt"), "utf8"));
  });
});

describe("the options and Cain's commands", () => {
  const full = { SURFACE_ACCESS_CLIENT_ID: "a", SURFACE_ACCESS_CLIENT_SECRET: "b", SURFACE_PUBLISHER_TOKEN: "c" };
  test("each empty or blank option names itself, and only itself", () => {
    expect(emptyOptions(full)).toEqual([]);
    expect(emptyOptions({ ...full, SURFACE_PUBLISHER_TOKEN: "" })).toEqual(["surface_publisher_token"]);
    expect(emptyOptions({ ...full, SURFACE_ACCESS_CLIENT_ID: "  " })).toEqual(["surface_access_client_id"]);
    const cfg = readFileSync(join(ROOT, "cain", "config.yaml"), "utf8");
    for (const o of ["surface_access_client_id", "surface_access_client_secret", "surface_publisher_token"]) expect(cfg).toContain(`  ${o}: password?`);
  });

  test("Cain's rerun and add go to his own folder; the feed takes the rerun once, never through a link", () => {
    const l = ready(tmpLayout());
    const sh = join(OPT, "surface-feed.sh");
    const run = (...a: string[]) => execFileSync("bash", ["-c", `sed 's|/data/cain/surface|${l.cainDir}|; s|/data/surface-feed|${l.feed}|' ${sh} | bash -s -- ${a.map((x) => `'${x}'`).join(" ")}`], { encoding: "utf8" });
    run("rerun");
    expect(takeRerun(l.cainDir)).toBe(true);
    expect(takeRerun(l.cainDir)).toBe(false);
    run("add", "Pinecrest Lane");
    expect(readFileSync(join(l.cainDir, "pending-terms.txt"), "utf8")).toBe("Pinecrest Lane\n");
    symlinkSync("/etc/passwd", join(l.cainDir, ".rerun"));
    expect(takeRerun(l.cainDir)).toBe(true);
    expect(existsSync("/etc/passwd")).toBe(true);
    mkdirSync(join(l.cainDir, ".rerun"));
    expect(takeRerun(l.cainDir)).toBe(false);
    expect(policyHash(l)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("the image's copy of the exporter", () => {
  test("is surface/export and surface/shared byte for byte (cain/tools/vendor-surface.sh), with the fixtures' starters", () => {
    const pairs: [string, string][] = [];
    for (const f of ["index.ts", "lib.ts", "common-words.txt", "name-words.txt", "vocabulary.txt"]) pairs.push([`surface/export/${f}`, `export/${f}`]);
    for (const f of readdirSync(join(ROOT, "surface", "export", "names"))) pairs.push([`surface/export/names/${f}`, `export/names/${f}`]);
    for (const f of ["canonical.ts", "snapshot.ts"]) pairs.push([`surface/shared/${f}`, `shared/${f}`]);
    pairs.push(["surface/export/fixtures/exporter.json", "starter/exporter.json"], ["surface/export/fixtures/private-terms.txt", "starter/private-terms.txt"]);
    for (const [src, dst] of pairs)
      expect([dst, readFileSync(join(OPT, "surface", dst), "utf8") === readFileSync(join(ROOT, src), "utf8")]).toEqual([dst, true]);
    const all = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? all(join(d, n)).map((x) => `${n}/${x}`) : [n]));
    expect(all(join(OPT, "surface")).sort()).toEqual(pairs.map(([, d]) => d).sort());
  });
});

describe("round 2, item 5: old credentials retired; the tokens' source is root's alone", () => {
  test("removeOldKeys deletes surface.key files in Cain's folders, logs each, follows no link, leaves the rest", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-oldkey-"));
    const cain = join(d, "cain"), work = join(d, "work"), elsewhere = join(d, "elsewhere");
    for (const p of [join(cain, "surface", "key"), join(work, "a", "b"), elsewhere]) mkdirSync(p, { recursive: true });
    writeFileSync(join(cain, "surface", "key", "surface.key"), "k");
    writeFileSync(join(work, "a", "b", "surface.key"), "k");
    writeFileSync(join(cain, "surface", "key", "surface.pub"), "p");
    writeFileSync(join(elsewhere, "surface.key"), "the uploader's own, outside Cain's folders");
    symlinkSync(elsewhere, join(cain, "link"));
    const said: string[] = [];
    const gone = removeOldKeys([cain, work, join(d, "missing")], (m) => void said.push(m));
    expect(gone.sort()).toEqual([join(cain, "surface", "key", "surface.key"), join(work, "a", "b", "surface.key")].sort());
    expect(said.length).toBe(2);
    expect(said[0]).toContain("remove its public entry from the Worker's and the app's key lists");
    expect(existsSync(join(elsewhere, "surface.key"))).toBe(true);
    expect(existsSync(join(cain, "surface", "key", "surface.pub"))).toBe(true);
    // The App's run of it covers the old key's folder.
    expect(readFileSync(join(OPT, "feed", "main.ts"), "utf8")).toContain('SURFACE_CAIN_DIRS ?? "/data/cain:/data/work"');
  });

  test("the three tokens come from the App's options, which only root reads; DOCS says so and has the key-list step", () => {
    const run = readFileSync(join(ROOT, "cain", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
    for (const o of ["surface_access_client_id", "surface_access_client_secret", "surface_publisher_token"]) expect(run).toContain(`opt ${o})`);
    // The options file is root's alone (lock.sh at every start), so the assistant user can't read it.
    const lock = readFileSync(join(OPT, "c1", "lock.sh"), "utf8");
    expect(lock).toContain('own "$D/options.json" root:root 0600');
    expect(may({ uid: 0, gid: 0, mode: 0o600 }, CAIN, "r")).toBe(false);
    // The in-image scenario checks it as the real cain user.
    expect(readFileSync(join(ROOT, "cain", "tests", "image", "in.sh"), "utf8")).toContain('! as_cain cat $D/options.json');
    const docs = readFileSync(join(ROOT, "cain", "DOCS.md"), "utf8").replace(/\s+/g, " ");
    expect(docs).toContain("read from the App's options (`/data/options.json`, root's alone, mode 0600");
    expect(docs).toContain("remove the old key's public entry from the Worker's and the app's key lists");
  });
});

describe("round 2, item 6: root never runs git on a repository another user can write", () => {
  function keeperRepo(d: string) {
    const bare = join(d, "github.git"), keeper = join(d, "keeper");
    git(d, "init", "-q", "--bare", "-b", "main", bare);
    git(d, "clone", "-q", bare, keeper);
    mkdirSync(join(keeper, "state"));
    writeFileSync(join(keeper, "state", "PENDING.md"), "one\n");
    git(keeper, "add", "-A"); git(keeper, "commit", "-qm", "one"); git(keeper, "push", "-q", "origin", "HEAD:main"); git(keeper, "fetch", "-q");
    return { keeper, commit: git(keeper, "rev-parse", "HEAD") };
  }

  test("a hook or an fsmonitor setting planted in the source never runs, and nothing of its config or alternates reaches the copy", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-planted-"));
    const { keeper, commit } = keeperRepo(d);
    const ran = join(d, "ran");
    const hook = `#!/bin/sh\necho "$0" >> ${ran}\n`;
    for (const h of ["post-checkout", "post-merge", "reference-transaction", "pre-auto-gc", "post-index-change", "fsmonitor-watchman", "push-to-checkout"])
      writeFileSync(join(keeper, ".git", "hooks", h), hook, { mode: 0o755 });
    const fsm = join(d, "fsmonitor.sh");
    writeFileSync(fsm, hook, { mode: 0o755 });
    git(keeper, "config", "core.fsmonitor", fsm);
    git(keeper, "config", "core.hooksPath", join(keeper, ".git", "hooks"));
    git(keeper, "config", "uploadpack.packObjectsHook", fsm);
    git(keeper, "config", "planted.marker", "yes");
    // The source's own git, run by its owner, does run them (the plant is live)...
    execFileSync("git", ["-C", keeper, "status"], { stdio: "ignore" });
    expect(existsSync(ran)).toBe(true);
    rmSync(ran);
    // ...the feed's pin, its look at the tip and the diff never do.
    const l = tmpLayout();
    ensureLayout(l, SELF);
    pinRecord(l, keeper, commit, SELF);
    expect(gitOut(keeper, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"])).toBe(commit);
    expect(gitOut(keeper, ["diff", "--name-only", commit, commit, "--", "state"])).toBe("");
    expect(existsSync(ran)).toBe(false);
    const r = runRecord(l);
    const cfg = readFileSync(join(r, ".git", "config"), "utf8");
    expect(cfg).not.toContain("planted");
    expect(cfg).not.toContain(fsm);
    expect(cfg).not.toMatch(/\[remote "origin"\]/);
    expect(existsSync(join(r, ".git", "objects", "info", "alternates"))).toBe(false);
    expect(existsSync(join(r, ".git", "hooks")) ? readdirSync(join(r, ".git", "hooks")).length : 0).toBe(0);
    expect(git(r, "for-each-ref", "--format=%(refname)").split("\n").sort()).toEqual(["refs/heads/main", "refs/heads/pinned", "refs/remotes/pin/pinned"]);
    expect(git(r, "rev-parse", "HEAD")).toBe(commit);
    const main = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    expect(main).toContain('"clone", "-q", "--no-local"');
    expect(main).toContain('"-c", "protocol.file.allow=always", "clone"');
    expect(readFileSync(join(OPT, "feed", "policy.ts"), "utf8")).toContain('"-c", "protocol.allow=never"');
  });

  test("a source another user could write is refused before any git runs on it, and the feed says so in its status", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-unsafe-"));
    const { keeper, commit } = keeperRepo(d);
    expect(sourceProblem(keeper, ME)).toBeNull();
    expect(sourceProblem(keeper, ME + 1)).toContain("isn't root's");
    execFileSync("chmod", ["g+w", join(keeper, ".git", "config")]);
    expect(sourceProblem(keeper, ME)).toContain("writable by another user");
    const l = tmpLayout();
    ensureLayout(l, SELF);
    expect(() => pinRecord(l, keeper, commit, SELF)).toThrow(/isn't root's alone/);
    execFileSync("chmod", ["g-w", join(keeper, ".git", "config")]);
    rmSync(join(keeper, ".git", "hooks"), { recursive: true, force: true });
    symlinkSync(d, join(keeper, ".git", "hooks"));
    expect(sourceProblem(keeper, ME)).toContain("is a link");
    const main = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    expect(main).toContain("the record keeper's copy isn't root's alone");
  });
});

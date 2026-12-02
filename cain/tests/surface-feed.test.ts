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
  afterRun, cainTask, CLASSES, daneLine, dueAt, emptyOptions, fresh, gaveUpLine, MAX_TRIES, MIN_GAP_MS, noteChange, parseOutcome,
  RETRY_MS, selfOffLine, SETTLE_MS, statusLine, TELL_DANE_AFTER, WATCHED, type FeedState, type RunResult,
} from "../rootfs/opt/cain/feed/core.ts";
import { copyDiagnostics, makeFeed, pinRecord, readOwn, releaseLock, takeLock, takeRerun, type Deps } from "../rootfs/opt/cain/feed/main.ts";
import { exportArgs, readKeys, runExport } from "../rootfs/opt/cain/feed/side.ts";
import {
  canRead, canWrite, ensureCainDir, ensureLayout, keyFile, layout, markerFile, onDisk, outDir, runRecord, spec, CONFIG, TERMS, type Ids, type Layout,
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

const REAL_TERMS = ["Juniper", "Oakhollow", "Kestrelvane", "Brambleton", "Quillfeather", "Marrowby", "Tansyford", "Wrenhollow", "Ashgrove", "Fernwick", "re:surprise\\w*"].join("\n") + "\n";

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

// A fake world for makeFeed(): a clock, the keeper's tip, the filter digest, every upload and relay recorded.
function world(results: (RunResult | null)[] = []) {
  let now = 1_000_000;
  let tip: string | null = "c0";
  let touched = true;
  let policy = "p0";
  let off: string | null = null;
  let rerunAsked = false;
  let gate: Promise<void> | null = null;
  const uploads: { at: number; commit: string; afterUnknown: boolean }[] = [], relays: string[] = [], statuses: string[] = [], logs: string[] = [], selfOffs: string[] = [];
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
    selfOff: (cls) => void selfOffs.push(cls),
    relay: (t) => void relays.push(t),
    save: () => {},
    status: (l) => void statuses.push(l),
    log: (m) => void logs.push(m),
  };
  return {
    d, uploads, relays, statuses, logs, selfOffs,
    advance: (ms: number) => void (now += ms),
    commit: (c: string, t = true) => { tip = c; touched = t; },
    setPolicy: (p: string) => void (policy = p),
    setOff: (o: string | null) => void (off = o),
    ask: () => void (rerunAsked = true),
    hold: () => { let release!: () => void; gate = new Promise((r) => (release = r)); return () => { gate = null; release(); }; },
    get now() { return now; },
  };
}
const start = (): FeedState => ({ ...fresh(), seen: "c0", policySeen: "p0" });

describe("debounce: at most once a minute, the last change in a burst wins", () => {
  test("the first look uploads (the store holds nothing yet), after the settle time", async () => {
    const w = world();
    const f = makeFeed(w.d);
    await f.tick();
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

  test("the run lock: exclusive while its holder lives, taken over once it is gone", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-lock-"));
    const lock = join(d, "run.lock");
    expect(takeLock(lock)).toBe(true);
    expect(takeLock(lock)).toBe(false);
    releaseLock(lock);
    writeFileSync(lock, "999999999");               // a holder that no longer runs
    expect(takeLock(lock)).toBe(true);
  });

  test("after an unknown outcome the next run reads the store back first; retries stop at 3 for one commit", async () => {
    const w = world([{ stored: false, cls: "unknown-outcome" }, { stored: false, cls: "unknown-outcome" }, { stored: false, cls: "unknown-outcome" }]);
    const f = makeFeed(w.d, start());
    w.commit("a".repeat(40)); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    for (let i = 0; i < 30; i++) { w.advance(RETRY_MS / 5); await f.tick(); }
    expect(w.uploads.map((u) => u.afterUnknown)).toEqual([false, true, true]);
    expect(MAX_TRIES).toBe(3);
    expect(f.state().blocked?.cls).toBe("unknown-outcome");
    expect(w.relays.filter((r) => r.startsWith("The surface feed tried 3 times"))).toEqual([gaveUpLine("unknown-outcome")]);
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

describe("item 5: refusals never feed the watcher", () => {
  test("strict refusals: one task for Cain per streak, Dane's line once at the third, cleared by a good upload", async () => {
    const results: RunResult[] = [
      { stored: false, cls: "unknown-word" }, { stored: false, cls: "unknown-word" }, { stored: false, cls: "unknown-word" },
      { stored: false, cls: "unknown-word" }, { stored: true }, { stored: false, cls: "unknown-word" },
    ];
    const w = world(results);
    const f = makeFeed(w.d, start());
    for (let i = 1; i <= 6; i++) { w.commit(`c${i}`); await f.tick(); w.advance(MIN_GAP_MS); await f.tick(); }
    expect(w.uploads.length).toBe(6);
    const tasks = w.relays.filter((r) => r.startsWith("The surface feed didn't upload"));
    const dane = w.relays.filter((r) => r.includes("Tell Dane"));
    expect(tasks.length).toBe(2);
    expect(dane.length).toBe(1);
    expect(w.relays.indexOf(dane[0])).toBe(1);
    expect(f.state().streak?.n).toBe(1);
  });

  test("a deterministic refusal isn't tried again until the record commit or the filter config changes; a rerun alone doesn't", async () => {
    const w = world([{ stored: false, cls: "unknown-word" }]);
    const f = makeFeed(w.d, start());
    w.commit("c1"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    expect(w.uploads.length).toBe(1);
    for (let i = 0; i < 3; i++) { w.ask(); w.advance(MIN_GAP_MS); await f.tick(); }
    for (let i = 0; i < 60; i++) { w.advance(RETRY_MS / 10); await f.tick(); }
    expect(w.uploads.length).toBe(1);
    expect(w.statuses.at(-1)).toContain("waiting for a change to the record or the filter config");
    w.setPolicy("p1"); w.advance(SETTLE_MS); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    expect(w.uploads.length).toBe(2);
    w.commit("c2"); w.advance(MIN_GAP_MS); await f.tick(); w.advance(SETTLE_MS); await f.tick();
    expect(w.uploads.map((u) => u.commit)).toEqual(["c1", "c1", "c2"]);
  });

  test("only transient classes retry on a timer", () => {
    for (const cls of ["revision", "unknown-outcome", "unresolved"] as const)
      expect([cls, afterRun(fresh(), 0, 0, { stored: false, cls }, "c", "p").state.retryAt]).toEqual([cls, RETRY_MS]);
    for (const cls of ["unknown-word", "rejected", "config", "key", "gate", "unknown", "record"] as const) {
      const s = afterRun(fresh(), 0, 0, { stored: false, cls }, "c", "p").state;
      expect([cls, s.retryAt, s.blocked]).toEqual([cls, null, { commit: "c", policy: "p", cls }]);
    }
  });

  test("history and preflight refusals turn the feed off: the mark, the status, one line to Cain", async () => {
    for (const cls of ["history", "preflight"] as const) {
      const w = world([{ stored: false, cls }]);
      const f = makeFeed(w.d, start());
      w.commit("c1"); await f.tick(); w.advance(SETTLE_MS); await f.tick();
      expect(w.selfOffs).toEqual([cls]);
      expect(w.relays).toEqual([selfOffLine(cls)]);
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

  test("no task, line or status names a word or the report, and each keeps the refusal out of the watched paths", () => {
    for (const cls of CLASSES) {
      for (const m of [cainTask(cls), daneLine(cls), gaveUpLine(cls), selfOffLine(cls)]) {
        expect(m).not.toMatch(/dry-run|--report|private\.txt|Build item/);
        expect(m).not.toContain("—");
      }
      for (const m of [cainTask(cls), gaveUpLine(cls), selfOffLine(cls)]) expect(m).toContain("Keep this out of the open list, holds and notes");
    }
    expect(TELL_DANE_AFTER).toBe(3);
  });

  test("the feed's state and Cain's diagnostics live outside the record, and outside every watched path", () => {
    const l = layout({});
    for (const p of [l.feed, l.diag, l.policy, l.uploader, l.run, l.cainDir]) {
      expect(p.startsWith("/data/record")).toBe(false);
      for (const w of WATCHED) expect(p.includes(w)).toBe(false);
    }
  });

  test("only the exporter's class line is read; any other text is an unknown refusal", () => {
    const leak = "unknown word: state/PENDING.md:9: title\nzorblat Kestrel\nunattended: refused (unknown-word); nothing sent.";
    expect(parseOutcome(leak, 1)).toEqual({ stored: false, cls: "unknown-word" });
    expect(parseOutcome("unattended: stored.", 0)).toEqual({ stored: true });
    expect(parseOutcome("unattended: stored.", 1)).toEqual({ stored: false, cls: "unknown" });
    expect(parseOutcome("unattended: refused (zorblat); nothing sent.", 1)).toEqual({ stored: false, cls: "unknown" });
    expect(parseOutcome("", null)).toEqual({ stored: false, cls: "unknown" });
  });

  test("the status line: the last good upload, the last refusal's class, the next due", () => {
    const st = afterRun(noteChange(fresh(), 0), 0, Date.parse("2026-12-01T15:00:00Z"), { stored: false, cls: "rejected" }, "c", "p").state;
    expect(statusLine({ ...st, seen: "c", policySeen: "p" }, null, Date.parse("2026-12-01T15:00:00Z"))).toBe(
      "surface feed: last good upload never; last refusal rejected at 2026-12-01T15:00:00.000Z, 1 in a row; next due waiting for a change to the record or the filter config",
    );
    const good = afterRun(st, 0, Date.parse("2026-12-01T15:02:00Z"), { stored: true }, "c", "p").state;
    expect(statusLine(good, null, 0)).toMatch(/last good upload 2026-12-01T15:02:00.000Z; last refusal rejected at .*, since cleared; next due nothing due/);
    expect(statusLine(fresh(), "surface_publisher_token empty in the App's options", 0)).toBe("surface feed: off (surface_publisher_token empty in the App's options)");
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
    for (const p of [join(l.diag, "rejected-tokens.txt"), join(l.diag, "last-run.txt"), join(l.feed, "status.txt")]) {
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
    expect(main).toContain("child.stdin.write(JSON.stringify({ ...keys, afterUnknown }))");
    expect(main).not.toMatch(/as-cain|asCain/);
    const as = readFileSync(join(OPT, "as-surface"), "utf8");
    expect(as).toContain("setpriv --reuid=surface --regid=surface --init-groups --no-new-privs --inh-caps=-all --bounding-set=-all");
    expect(as).toContain("env -i HOME=/data/surface-uploader");
    const run = readFileSync(join(ROOT, "cain", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
    expect(run).toContain('bun "$OPT/feed/main.ts"');
    expect(run.split("\n").filter((l) => /SURFACE_(ACCESS|PUBLISHER)/.test(l) && /echo|printf|log/.test(l))).toEqual([]);
    expect(readKeys('{"id":"a","secret":"b","token":"c","afterUnknown":true}')).toEqual({ id: "a", secret: "b", token: "c", afterUnknown: true });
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
    writeFileSync(join(l.cainDir, "pending-terms.txt"), "Pinecrest\n-Juniper\n");
    const r = mergePending(l)!;
    expect(r.added).toBe(1);
    expect(r.ignoredRemovals).toEqual([2]);
    const terms = readFileSync(join(l.policy, TERMS), "utf8");
    expect(terms).toContain("Pinecrest");
    expect(terms).toContain("Juniper");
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
    expect(offReason(l, ME)).toBe("the private terms file is still the image's made-up starter");
    // The marker, even with ten more entries added after it.
    writeFileSync(join(l.policy, TERMS), readFileSync(join(OPT, "surface", "starter", TERMS), "utf8") + REAL_TERMS);
    expect(offReason(l, ME)).toBe("the private terms file is still the image's made-up starter");
    // Its bytes, with no marker (a starter without one).
    const s = mkdtempSync(join(tmpdir(), "feed-starter-"));
    writeFileSync(join(s, TERMS), REAL_TERMS);
    expect(isStarter(REAL_TERMS, REAL_TERMS)).toBe(true);
    const l2 = ready({ ...tmpLayout(), starter: join(OPT, "surface", "starter") });
    writeFileSync(join(l2.policy, TERMS), REAL_TERMS);
    expect(offReason({ ...l2, starter: s }, ME)).toBe("the private terms file is still the image's made-up starter");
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
    const child = Bun.spawn(["bun", join(OPT, "feed", "main.ts")], {
      env: {
        PATH: process.env.PATH!, SURFACE_FEED_DIR: l.feed, SURFACE_POLICY_DIR: l.policy, SURFACE_UPLOADER_HOME: l.uploader,
        SURFACE_RUN_DIR: l.run, SURFACE_DIR: l.cainDir, RELAY_QUEUE: relay, SURFACE_AS_CMD: "", SURFACE_STARTER: l.starter,
        SURFACE_EXPORTER: EXPORTER, RECORD_DIR: join(l.feed, "..", "record"),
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
    expect(existsSync(keyFile(l))).toBe(true);     // the key made once, in the uploader's home
    expect(statSync(keyFile(l)).mode & 0o777).toBe(0o600);
  });
});

describe("items 6 and 8: diagnostics Cain can act on; the marker on the data volume", () => {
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

  test("the real exporter on the pinned copy: a word refusal before any request; the words alone for Cain, never in the places", async () => {
    const l = ready(tmpLayout());
    // The exporter config of the image's starter, with the record's fixture names.
    const { keeper, commit } = recordFor(l, "| S3 | Ask Kestrelvanez to zorblatquix the shed. | Cain | Read it. | | Done. | 2026-11-18 |");
    cpSync(join(ROOT, "surface", "export", "fixtures", "exporter.json"), join(l.policy, CONFIG));
    preparePolicy(l);
    ensureLayout(l, SELF);
    pinRecord(l, keeper, commit, SELF);
    execFileSync("bun", [EXPORTER, "--keygen", join(l.uploader, "key")], { stdio: "ignore" });
    const r = await runExport(l, { id: "the-id-value", secret: "the-secret-value", token: "the-token-value" });
    expect(r).toEqual({ stored: false, cls: "unknown-word" });
    copyDiagnostics(l, SELF, r);
    const words = readFileSync(join(l.diag, "rejected-tokens.txt"), "utf8");
    expect(words).toBe("# unknown words\nzorblatquix\n# capitalised words\nKestrelvanez\n");
    expect(words).not.toContain("shed");
    const places = readFileSync(join(l.diag, "last-run.txt"), "utf8");
    expect(places).toContain("unattended: refused (unknown-word); nothing sent.");
    expect(places).not.toContain("zorblatquix");
    expect(places).not.toContain("the-id-value");
    expect(statSync(join(l.diag, "rejected-tokens.txt")).mode & 0o777).toBe(0o640);
    expect(existsSync(markerFile(l))).toBe(false);
    // A refusal that isn't about words leaves no words file.
    copyDiagnostics(l, SELF, { stored: false, cls: "rejected" });
    expect(existsSync(join(l.diag, "rejected-tokens.txt"))).toBe(false);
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

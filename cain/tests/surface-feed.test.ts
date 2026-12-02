// The surface feed (Cain 0.21.0): debounce, a refusal that sends nothing and leaks no word, the feed off
// while an option is empty, and the copy of the exporter the image carries.
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterRun, cainTask, CLASSES, daneLine, dueAt, emptyOptions, fresh, MIN_GAP_MS, noteChange, parseOutcome, RETRY_MS, SETTLE_MS,
  statusLine, TELL_DANE_AFTER, type FeedState, type RunResult,
} from "../rootfs/opt/cain/feed/core.ts";
import { tick, type Deps } from "../rootfs/opt/cain/feed/main.ts";
import { commitPolicy, exportArgs, GITIGNORE, prepare, readKeys, rerun, runExport, syncRecord, takeRerun, type Paths } from "../rootfs/opt/cain/feed/side.ts";

const ROOT = join(import.meta.dir, "..", "..");
const OPT = join(ROOT, "cain", "rootfs", "opt", "cain");
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" }).trim();

// A fake world for tick(): a clock, the keeper's tip, and every upload and relay recorded.
function world(results: RunResult[] = []) {
  let now = 1_000_000;
  let tip: string | null = "c0";
  let touched = true;
  let rerunAsked = false;
  const uploads: number[] = [], relays: string[] = [], statuses: string[] = [], logs: string[] = [];
  const d: Deps = {
    now: () => now,
    tip: () => tip,
    touched: () => touched,
    rerun: () => { const r = rerunAsked; rerunAsked = false; return r; },
    upload: async () => (uploads.push(now), results.shift() ?? { stored: true }),
    relay: (t) => void relays.push(t),
    save: () => {},
    status: (l) => void statuses.push(l),
    log: (m) => void logs.push(m),
  };
  return {
    d, uploads, relays, statuses, logs,
    at: (t: number) => void (now = t),
    advance: (ms: number) => void (now += ms),
    commit: (c: string, t = true) => { tip = c; touched = t; },
    ask: () => void (rerunAsked = true),
    get now() { return now; },
  };
}

describe("debounce: at most once a minute, the last change in a burst wins", () => {
  test("the first look uploads (the store holds nothing yet), after the settle time", async () => {
    const w = world();
    let st = await tick(fresh(), w.d);
    expect(w.uploads.length).toBe(0);
    w.advance(SETTLE_MS);
    st = await tick(st, w.d);
    expect(w.uploads.length).toBe(1);
    expect(st.lastGood).not.toBeNull();
  });

  test("a burst of changes is one upload, made after the last of them settles", async () => {
    const w = world();
    let st: FeedState = { ...fresh(), seen: "c0" };
    for (let i = 1; i <= 5; i++) {
      w.commit(`c${i}`);
      st = await tick(st, w.d);
      w.advance(4_000); // each change inside the settle time of the one before
    }
    expect(w.uploads.length).toBe(0);
    const lastChangeAt = w.now - 4_000;
    for (let i = 0; i < 20; i++) { w.advance(1_000); st = await tick(st, w.d); }
    expect(w.uploads).toEqual([lastChangeAt + SETTLE_MS]);
  });

  test("never two uploads within a minute, and a change during the wait still goes", async () => {
    const w = world();
    let st: FeedState = { ...fresh(), seen: "c0" };
    w.commit("c1");
    st = await tick(st, w.d);
    w.advance(SETTLE_MS);
    st = await tick(st, w.d);
    const first = w.uploads[0];
    w.commit("c2");
    for (let i = 0; i < 120; i++) { w.advance(1_000); st = await tick(st, w.d); }
    expect(w.uploads.length).toBe(2);
    expect(w.uploads[1] - first).toBeGreaterThanOrEqual(MIN_GAP_MS);
    for (let i = 0; i < 300; i++) { w.advance(1_000); st = await tick(st, w.d); }
    expect(w.uploads.length).toBe(2); // nothing changed since: nothing due
  });

  test("a commit that touched nothing watched makes nothing due; Cain's rerun does", async () => {
    const w = world();
    let st: FeedState = { ...fresh(), seen: "c0" };
    w.commit("c1", false);
    for (let i = 0; i < 90; i++) { w.advance(1_000); st = await tick(st, w.d); }
    expect(w.uploads.length).toBe(0);
    expect(st.seen).toBe("c1");
    w.ask();
    st = await tick(st, w.d);
    expect(w.uploads.length).toBe(1);
  });

  test("dueAt: settle after the change, the minute after the run, a retry", () => {
    const st = noteChange({ ...fresh(), lastRun: 0 }, 5_000);
    expect(dueAt(st)).toBe(MIN_GAP_MS);
    expect(dueAt(noteChange(fresh(), 5_000))).toBe(5_000 + SETTLE_MS);
    expect(dueAt(fresh())).toBeNull();
    expect(dueAt({ ...fresh(), retryAt: 7 })).toBe(7);
  });
});

describe("a refusal: nothing uploaded, Cain gets a task, Dane hears only on the third in a row", () => {
  test("strict refusals: one task for Cain per streak, Dane's line once at the third, cleared by a good upload", async () => {
    const results: RunResult[] = [
      { stored: false, cls: "unknown-word" }, { stored: false, cls: "unknown-word" }, { stored: false, cls: "unknown-word" },
      { stored: false, cls: "unknown-word" }, { stored: true }, { stored: false, cls: "unknown-word" },
    ];
    const w = world(results);
    let st: FeedState = { ...fresh(), seen: "c0" };
    for (let i = 1; i <= 6; i++) {
      w.commit(`c${i}`);
      st = await tick(st, w.d);
      w.advance(MIN_GAP_MS);
      st = await tick(st, w.d);
    }
    expect(w.uploads.length).toBe(6);
    const tasks = w.relays.filter((r) => r.startsWith("The surface feed didn't upload"));
    const dane = w.relays.filter((r) => r.includes("Tell Dane"));
    expect(tasks.length).toBe(2); // the first streak, and the new one after the good upload
    expect(dane.length).toBe(1);
    expect(w.relays.indexOf(dane[0])).toBe(1); // right after the third refusal, not before
    expect(st.streak?.n).toBe(1);
  });

  test("a change of class starts a new streak: Dane hears nothing for three refusals of different kinds", async () => {
    const w = world([{ stored: false, cls: "unknown-word" }, { stored: false, cls: "capitalised-word" }, { stored: false, cls: "unknown-word" }]);
    let st: FeedState = { ...fresh(), seen: "c0" };
    for (let i = 1; i <= 3; i++) { w.commit(`c${i}`); st = await tick(st, w.d); w.advance(MIN_GAP_MS); st = await tick(st, w.d); }
    expect(w.relays.some((r) => r.includes("Tell Dane"))).toBe(false);
  });

  test("a transient refusal tries again by itself; a word refusal waits for a change or a rerun", () => {
    const a = afterRun(fresh(), 0, 0, { stored: false, cls: "unknown-outcome" });
    expect(a.state.retryAt).toBe(RETRY_MS);
    const b = afterRun(fresh(), 0, 0, { stored: false, cls: "unknown-word" });
    expect(b.state.retryAt).toBeNull();
    expect(dueAt(b.state)).toBeNull();
  });

  test("no message names a word, a row's text or the report: only the class in plain words", () => {
    for (const cls of CLASSES) {
      for (const m of [cainTask(cls), daneLine(cls)]) {
        expect(m).not.toMatch(/dry-run|--report|private\.txt/);
        expect(m).not.toContain("—");
      }
    }
    expect(TELL_DANE_AFTER).toBe(3);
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
    const st = afterRun(noteChange(fresh(), 0), 0, Date.parse("2026-12-01T15:00:00Z"), { stored: false, cls: "capitalised-word" }).state;
    expect(statusLine(st, null, Date.parse("2026-12-01T15:00:00Z"))).toBe(
      "surface feed: last good upload never; last refusal capitalised-word at 2026-12-01T15:00:00.000Z, 1 in a row; next due nothing due",
    );
    const good = afterRun(st, 0, Date.parse("2026-12-01T15:02:00Z"), { stored: true }).state;
    expect(statusLine(good, null, 0)).toMatch(/last good upload 2026-12-01T15:02:00.000Z; last refusal capitalised-word at .*, since cleared; next due nothing due/);
    expect(statusLine(fresh(), "surface_publisher_token empty in the App's options", 0)).toBe(
      "surface feed: off (surface_publisher_token empty in the App's options)",
    );
  });
});

describe("the options: any empty, the feed is off", () => {
  const full = { SURFACE_ACCESS_CLIENT_ID: "a", SURFACE_ACCESS_CLIENT_SECRET: "b", SURFACE_PUBLISHER_TOKEN: "c" };
  test("each empty or blank option names itself, and only itself", () => {
    expect(emptyOptions(full)).toEqual([]);
    expect(emptyOptions({ ...full, SURFACE_PUBLISHER_TOKEN: "" })).toEqual(["surface_publisher_token"]);
    expect(emptyOptions({ ...full, SURFACE_ACCESS_CLIENT_ID: "  " })).toEqual(["surface_access_client_id"]);
    expect(emptyOptions({})).toEqual(["surface_access_client_id", "surface_access_client_secret", "surface_publisher_token"]);
  });

  test("the feed itself, started with an option empty: says off once, writes the status, uploads nothing", async () => {
    const d = mkdtempSync(join(tmpdir(), "feed-off-"));
    const relay = join(d, "relay.queue");
    const child = Bun.spawn(["bun", join(OPT, "feed", "main.ts")], {
      env: {
        PATH: process.env.PATH!, SURFACE_FEED_DIR: join(d, "state"), SURFACE_DIR: join(d, "surface"), RELAY_QUEUE: relay, CAIN_AS_CMD: "",
        SURFACE_STARTER: join(OPT, "surface", "starter"), RECORD_DIR: join(d, "record"),
        SURFACE_ACCESS_CLIENT_ID: "id", SURFACE_ACCESS_CLIENT_SECRET: "secret-value", SURFACE_PUBLISHER_TOKEN: "",
      },
      stdout: "pipe", stderr: "pipe",
    });
    const statusFile = join(d, "state", "status.txt");
    for (let i = 0; i < 100 && !existsSync(statusFile); i++) await Bun.sleep(100);
    await Bun.sleep(300);
    child.kill();
    const out = await new Response(child.stdout).text();
    expect(readFileSync(statusFile, "utf8")).toBe("surface feed: off (surface_publisher_token empty in the App's options)\n");
    expect(out.split("\n").filter((l) => l.includes("off:"))).toEqual(["[surface-feed] off: surface_publisher_token empty in the App's options"]);
    expect(out).not.toContain("secret-value");
    expect(existsSync(relay)).toBe(false);
    // The starters were still made, one line each.
    expect(out.split("\n").filter((l) => l.includes("made a starter")).length).toBe(2);
  });

  test("the run script hands the three options to the feed alone, and never prints them", () => {
    const run = readFileSync(join(ROOT, "cain", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
    expect(run).toContain('bun "$OPT/feed/main.ts"');
    for (const o of ["surface_access_client_id", "surface_access_client_secret", "surface_publisher_token"]) expect(run).toContain(`opt ${o}`);
    expect(run.split("\n").filter((l) => /SURFACE_(ACCESS|PUBLISHER)/.test(l) && /echo|printf|log/.test(l))).toEqual([]);
    const cfg = readFileSync(join(ROOT, "cain", "config.yaml"), "utf8");
    for (const o of ["surface_access_client_id", "surface_access_client_secret", "surface_publisher_token"]) expect(cfg).toContain(`  ${o}: password?`);
  });
});

describe("his side: the folder, his copy of the record, the upload", () => {
  function folder(): Paths {
    const d = mkdtempSync(join(tmpdir(), "feed-side-"));
    const source = join(d, "keeper-record");
    mkdirSync(join(source, "state"), { recursive: true });
    cpSync(join(ROOT, "surface", "export", "fixtures", "synthetic", "state", "PENDING.md"), join(source, "state", "PENDING.md"));
    // The keeper's copy: a clone of GitHub (a bare repository here), so it has an origin/main.
    const bare = join(d, "github.git");
    git(d, "init", "-q", "--bare", "-b", "main", bare);
    git(source, "init", "-q", "-b", "main");
    git(source, "add", "-A");
    git(source, "commit", "-qm", "record");
    git(source, "remote", "add", "origin", bare);
    git(source, "push", "-q", "-u", "origin", "main");
    return { dir: join(d, "surface"), source, exporter: join(ROOT, "surface", "export", "index.ts"), starter: join(OPT, "surface", "starter") };
  }

  test("prepare: starters when missing, said once each; the two files committed in a repository that ignores all else", () => {
    const p = folder();
    expect(prepare(p).length).toBe(2);
    expect(prepare(p)).toEqual([]);
    expect(readFileSync(join(p.dir, ".gitignore"), "utf8")).toBe(GITIGNORE);
    expect(git(p.dir, "ls-files").split("\n").sort()).toEqual([".gitignore", "exporter.json", "private-terms.txt"]);
    expect(statSync(join(p.dir, "private-terms.txt")).mode & 0o777).toBe(0o600);
    // A key folder beside them is never tracked or seen as a change.
    mkdirSync(join(p.dir, "key"));
    writeFileSync(join(p.dir, "key", "surface.key"), "x");
    expect(git(p.dir, "status", "--porcelain")).toBe("");
    // A changed terms file is committed by the next commit (the exporter signs only committed inputs).
    writeFileSync(join(p.dir, "private-terms.txt"), readFileSync(join(p.dir, "private-terms.txt"), "utf8") + "Elderberry\n");
    expect(commitPolicy(p)).toBe(true);
    expect(commitPolicy(p)).toBe(false);
  });

  test("his copy follows only what the keeper has confirmed on GitHub, never a commit not pushed", () => {
    const p = folder();
    prepare(p);
    const r = syncRecord(p);
    const pushed = git(p.source, "rev-parse", "HEAD");
    expect(git(r, "rev-parse", "HEAD")).toBe(pushed);
    expect(git(r, "rev-parse", "@{upstream}")).toBe(pushed);
    writeFileSync(join(p.source, "state", "PENDING.md"), "not pushed\n");
    git(p.source, "commit", "-qam", "local only");
    syncRecord(p);
    expect(git(r, "rev-parse", "HEAD")).toBe(pushed);
    git(p.source, "push", "-q");
    syncRecord(p);
    expect(git(r, "rev-parse", "HEAD")).toBe(git(p.source, "rev-parse", "HEAD"));
  });

  test("the exporter always runs --put --unattended with the terms and the config, to the ingest hostname", () => {
    const p: Paths = { dir: "/d", source: "/s", exporter: "/e", starter: "/t" };
    expect(exportArgs(p, "/d/record")).toEqual([
      "--record", "/d/record", "--private-terms", "/d/private-terms.txt", "--config", "/d/exporter.json",
      "--key", "/d/key/surface.key", "--put", "https://ingest.heycain.com/snapshot", "--unattended",
    ]);
    expect(readKeys('{"id":"a","secret":"b","token":"c"}')).toEqual({ id: "a", secret: "b", token: "c" });
    expect(readKeys('{"id":"a","secret":"","token":"c"}')).toBeNull();
    expect(readKeys("not json")).toBeNull();
  });

  test("an upload the exporter refuses: the class comes back, last-run.txt keeps places only (mode 0600), never a key", async () => {
    const p = folder();
    // A stand-in exporter: prints a place and the class line, and echoes nothing it was given.
    const fake = join(p.dir + "-fake.ts");
    writeFileSync(fake, 'console.error("unknown word: state/PENDING.md:9: title");\nconsole.error(`id ${process.env.SURFACE_ACCESS_CLIENT_ID}`);\nconsole.error("unattended: refused (unknown-word); nothing sent.");\nprocess.exit(1);\n');
    const r = await runExport({ ...p, exporter: fake }, { id: "the-id-value", secret: "the-secret-value", token: "the-token-value" });
    expect(r).toEqual({ stored: false, cls: "unknown-word" });
    const kept = readFileSync(join(p.dir, "last-run.txt"), "utf8");
    expect(kept).toContain("state/PENDING.md:9: title");
    expect(kept).not.toContain("the-id-value");
    expect(statSync(join(p.dir, "last-run.txt")).mode & 0o777).toBe(0o600);
  });

  test("the real exporter on a record with an unknown word: refused by class before any request, the word nowhere", async () => {
    const p = folder();
    const word = "zorblatquix";
    const pending = join(p.source, "state", "PENDING.md");
    writeFileSync(pending, readFileSync(pending, "utf8").trimEnd() + `\n| S3 | A row to ${word} soon. | Cain | Read it. | | Done. | 2026-11-18 |\n`);
    git(p.source, "commit", "-qam", "a row");
    git(p.source, "push", "-q");
    prepare(p);
    execFileSync("bun", [p.exporter, "--keygen", join(p.dir, "key")], { stdio: "ignore" });
    const r = await runExport(p, { id: "the-id-value", secret: "the-secret-value", token: "the-token-value" });
    expect(r).toEqual({ stored: false, cls: "unknown-word" });
    const kept = readFileSync(join(p.dir, "last-run.txt"), "utf8");
    expect(kept).toContain("unattended: refused (unknown-word); nothing sent.");
    expect(kept).not.toContain(word);
    expect(existsSync(join(p.dir, "key", "surface.last-upload.json"))).toBe(false);
  });

  test("Cain's rerun: committed, then taken by the feed once; a folder at its name is never taken", () => {
    const p = folder();
    prepare(p);
    rerun(p);
    expect(takeRerun(p.dir)).toBe(true);
    expect(takeRerun(p.dir)).toBe(false);
    symlinkSync("/etc/passwd", join(p.dir, ".rerun"));
    expect(takeRerun(p.dir)).toBe(true); // the link itself removed, nothing it points to read
    expect(existsSync("/etc/passwd")).toBe(true);
    mkdirSync(join(p.dir, ".rerun"));
    expect(takeRerun(p.dir)).toBe(false);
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
    // Nothing else in it: no test, no fixture record.
    const all = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? all(join(d, n)).map((x) => `${n}/${x}`) : [n]));
    expect(all(join(OPT, "surface")).sort()).toEqual(pairs.map(([, d]) => d).sort());
  });

  test("the image commits it, lets cain's git read it, and checks it is clean", () => {
    const df = readFileSync(join(ROOT, "cain", "Dockerfile"), "utf8");
    expect(df).toContain("git -C /opt/cain/surface init -q -b main");
    expect(df).toContain("safe.directory /opt/cain/surface");
    expect(df).toContain('test -z "$(git -C /opt/cain/surface status --porcelain --untracked-files=all --ignored)"');
  });
});

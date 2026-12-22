// What /data holds (rootfs/opt/cain/data-upkeep.ts): the leftovers cleared, the size line, and config.yaml's
// backup_exclude, which may leave out only what is made again.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DU_DEPTH, KEEP_DAYS, line, prune, PRUNES, readDays, report, rowsOf, type Run } from "../rootfs/opt/cain/data-upkeep";
import { dryKeeps, oldDry } from "../rootfs/opt/cain/feed/core";

const CAIN = join(import.meta.dir, "..");
const DAY = 86_400_000, NOW = Date.parse("2026-12-22T12:00:00Z"), MB = 1024;
const real: Run = (cmd) => { const p = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" }); return { code: p.exitCode ?? 99, out: p.stdout.toString(), err: p.stderr.toString() }; };
const fresh = () => mkdtempSync(join(tmpdir(), "cain-data-")).replaceAll("\\", "/");
function put(root: string, rel: string, days = 0) {
  const f = join(root, rel);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, "x");
  const t = new Date(Date.now() - days * DAY);
  utimesSync(f, t, t);
  return f;
}

describe("the leftovers", () => {
  test("only old ones in their own folders go; answers, keys, the record and new files stay", () => {
    const d = fresh(), old = 60;
    const gone = [".bun/install/cache/@t@/a.pile", "record-outcomes/r1.json"].map((f) => put(d, f, old));
    const kept = [put(d, ".bun/install/cache/@t@/new.pile", 3), put(d, "record-outcomes/r2.json", 3),
      ...[".bun/install/cache/some-package/index.js", "record/state/PENDING.md", "link/state.json", "link/talk-key", "trust/cards.json",
        "surface-feed/key/surface.key", "record-stall.key", "codex/auth.json", "review-queue/x.json", "work/ship-gate-1.json",
        "cain/.claude/projects/-data-work/memory/MEMORY.md", "cain/.claude/projects/-data-work/s.jsonl"].map((f) => put(d, f, old))];
    const clone = join(d, "codex/.tmp/plugins-clone-ab"), live = join(d, "codex/.tmp/plugins-clone-new"), plugins = join(d, "codex/.tmp/plugins");
    for (const x of [clone, live, plugins]) mkdirSync(x, { recursive: true });
    for (const x of [clone, plugins]) utimesSync(x, new Date(Date.now() - 5 * DAY), new Date(Date.now() - 5 * DAY));
    const said: string[] = [];
    prune(d, "", real, (m) => said.push(m));
    // The old way (no launcher), his folder's two prunes are skipped, said once.
    expect(said).toEqual(["Cain's own folder isn't cleared: CAIN_AS is empty"]);
    expect([...gone, clone].filter(existsSync)).toEqual([]);
    expect([...kept, live, plugins].filter((f) => !existsSync(f))).toEqual([]);
  });
  test("what lies in his folder is looked at and deleted as him, and not at all with no launcher", () => {
    const calls: string[][] = [], exec: Run = (c) => { calls.push(c); return { code: 0, out: "", err: "" }; };
    prune("/data", "/opt/cain/as-cain", exec, () => {});
    const his = calls.filter((c) => c.some((a) => a.includes("data/cain") || a.includes("data\\cain")));
    expect(his.length).toBe(2);
    expect(his.every((c) => c[0] === "/opt/cain/as-cain")).toBe(true);
    calls.length = 0;
    const said: string[] = [];
    prune("/data", "", exec, (m) => said.push(m));
    expect(said.length).toBe(1);
    expect(calls.flat().some((a) => a.includes("as-cain") || /data[\\/]cain/.test(a))).toBe(false);
  });
  test("every one is bounded by age, and a failure is said, not thrown", () => {
    for (const p of PRUNES) expect(p.find).toContain("-mtime");
    const said: string[] = [];
    prune("/data", "", (c) => ({ code: c[0] === "test" ? 0 : 1, out: "", err: "find: no\nmore" }), (m) => said.push(m));
    expect(said[0]).toBe("couldn't clear Bun's compiled copies: find: no");
    expect(said.filter((m) => m.startsWith("Cain's own folder"))).toHaveLength(1);
  });
});

test("the feed's dry runs: the newest 20 stay, with the one turned on whatever its age", () => {
  const dry = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`d${i}`, { at: i }]));
  expect(oldDry(dry, ["d29", "d3"]).sort()).toEqual(["d0", "d1", "d2", "d4", "d5", "d6", "d7", "d8", "d9"]);
  expect(oldDry({ a: { at: 1 } }, [])).toEqual([]);
  const main = readFileSync(join(CAIN, "rootfs/opt/cain/feed/main.ts"), "utf8");
  expect(main).toContain('const keep = C.dryKeeps(c.id, on, there, [st.raised["surface-dryrun"], st.owed?.["surface-dryrun"]?.cause]);');
  expect(main).toContain("if (keep === null) log(");
  expect(main).toContain("else for (const k of C.oldDry(st.dry, keep))");
});

test("PR 320 round 1: an enabled file there but unreadable prunes nothing; a dry run still asked about is kept", () => {
  const dry = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${i}`.padStart(16, "a"), { at: i }]));
  const id = (i: number) => `${i}`.padStart(16, "a");
  // Readable, missing, and there but unreadable (a link, too large, not a file: readNoFollow's error string).
  expect(dryKeeps(id(29), Buffer.from(`${id(1)}\n`), true, [])).toEqual([id(29), id(1)]);
  expect(dryKeeps(id(29), "missing or a link", false, [])).toEqual([id(29)]);
  expect(dryKeeps(id(29), "missing or a link", true, [])).toBeNull();
  expect(dryKeeps(id(29), "too large", true, [])).toBeNull();
  // PR 320 round 2: an enabled file that is empty, malformed or partly written prunes nothing either.
  for (const bad of ["", "\n", "not an id", id(1).slice(0, 9), `${id(1)}x`, id(1).toUpperCase().replace(/A/g, "G")])
    expect(dryKeeps(id(29), Buffer.from(bad), true, [])).toBeNull();
  // The surface-dryrun notice raised (or owed) names the one whose approval is asked; a failed one names none.
  const keep = dryKeeps(id(29), "missing or a link", false, [`${id(2)} 10 1 2 3 0 4`, `${id(3)} 9 1 2 3 0 4 again`, "failed exit 3", undefined])!;
  expect(keep).toEqual([id(29), id(2), id(3)]);
  const gone = oldDry(dry, keep);
  expect(gone).not.toContain(id(2));
  expect(gone).not.toContain(id(3));
  expect(gone).toContain(id(4));
});

describe("the size line", () => {
  const du = [`${300 * MB}\t/data/cain/.claude/projects/-data-work`, `${310 * MB}\t/data/cain/.claude/projects`, `${320 * MB}\t/data/cain/.claude`,
    `${5 * MB}\t/data/cain/.cache`, `${330 * MB}\t/data/cain`, `${40 * MB}\t/data/work/repo`, `${41 * MB}\t/data/work`, `${8 * MB}\t/data/codex/.tmp`, `${9 * MB}\t/data/codex`, `${70 * MB}\t/data/record`,
    `${10 * MB}\t/data/record/.git`, `${450 * MB}\t/data`, "junk"].join("\n");
  test("rows never overlap: they add up to the whole", () => {
    const { total, rows } = rowsOf(du, "/data");
    expect(total).toBe(450 * MB);
    expect(Object.values(rows).reduce((a, b) => a + b, 0)).toBe(total);
    expect(rows["cain/.claude/projects"]).toBe(310 * MB);
    expect(rows["codex itself"]).toBe(MB);
    expect("cain/.claude/projects".split("/").length).toBe(DU_DEPTH);
    // Nothing is named from inside his work, his projects or the record.
    expect(Object.keys(rows).filter((k) => /^(work|record|cain\/\.claude\/projects)\//.test(k))).toEqual([]);
  });
  test("his home names only the tools' folders: any other folder of his is in one cain other row", () => {
    const du2 = [`${3 * MB}\t/data/cain/my-made-up-plans/deep`, `${4 * MB}\t/data/cain/my-made-up-plans`, `${2 * MB}\t/data/cain/.config`,
      `${6 * MB}\t/data/cain/.bun`, `${20 * MB}\t/data/cain/.claude`, `${33 * MB}\t/data/cain`, `${40 * MB}\t/data`].join("\n");
    const { total, rows } = rowsOf(du2, "/data");
    expect(Object.keys(rows).filter((k) => k.includes("made-up"))).toEqual([]);
    expect(rows["cain other"]).toBe(5 * MB);                       // the made-up folder and his loose files
    expect(rows["cain/.config"]).toBe(2 * MB);
    expect(rows["cain/.bun"]).toBe(6 * MB);
    expect(rows["cain itself"]).toBeUndefined();
    expect(Object.values(rows).reduce((a, b) => a + b, 0)).toBe(total);
    expect(line({ at: NOW, total, files: 1, rows }, [])).not.toContain("made-up");
  });
  test("it names what grew, against a week ago when there is one", () => {
    const day = (ago: number, a: number, b: number) => ({ at: NOW - ago * DAY, total: a + b, files: 9, rows: { record: a, "work/x": b } });
    const s = line(day(0, 70 * MB, 900 * MB), [day(20, 1, 1), day(8, 69.5 * MB, 700 * MB), day(1, 70 * MB, 890 * MB)]);
    expect(s).toBe("/data holds 970 MB in 9 files and folders. Biggest: work/x 900 MB, record 70 MB. In 8.0 days: +201 MB, most in work/x +200 MB.");
    expect(line(day(0, 1, 1), [])).toEndWith("No earlier day to compare with yet.");
  });
  test("one entry a day is kept, the newest KEEP_DAYS, and a damaged file starts over", () => {
    const d = fresh(), f = join(d, "data-sizes.json"), said: string[] = [];
    const exec: Run = (c) => ({ code: 1, err: "", out: c.includes("--inodes") ? `7\t${d}\n` : `${9 * MB}\t${d}/record\n4\t${d}/jobs\n${10 * MB}\t${d}\n` });
    writeFileSync(f, "{broken");
    for (let i = 0; i < KEEP_DAYS + 5; i++) report(d, exec, NOW + i * DAY, (m) => said.push(m));
    report(d, exec, NOW + (KEEP_DAYS + 4) * DAY + 3_600_000, (m) => said.push(m));      // a restart the same day
    const days = readDays(f);
    expect(days.length).toBe(KEEP_DAYS);
    expect(days.at(-1)).toEqual({ at: NOW + (KEEP_DAYS + 4) * DAY, total: 10 * MB, files: 7, rows: { record: 9 * MB } });
    expect(said.length).toBe(KEEP_DAYS + 6);
  });
  test("du itself, on a real folder", () => {
    const d = fresh(), said: string[] = [];
    put(d, "record/a"); put(d, "work/b/c");
    writeFileSync(join(d, "record/big"), Buffer.alloc(3 << 20, 1));
    report(d, real, NOW, (m) => said.push(m));
    expect(said[0]).toMatch(/^\/data holds 3 MB in \d+ files and folders\. Biggest: record 3 MB, /);
  });
});

// The Supervisor's rule (supervisor/apps/app.py _is_excluded_by_filter, PurePath.match): the pattern's parts against the
// path's last parts, "*" within one part; a folder that matches is left out whole. keeper/tests/exclude.test.ts has it in full.
describe("backup_exclude", () => {
  const config = readFileSync(join(CAIN, "config.yaml"), "utf8").replaceAll("\r\n", "\n");
  const patterns = [...config.slice(config.indexOf("backup_exclude:"), config.indexOf("\ntimeout:")).matchAll(/^\s+- "([^"]+)"$/gm)].map((m) => m[1]);
  const part = (n: string, p: string) => new RegExp(`^${p.split("*").map((x) => x.replace(/[.+^${}()|[\]\\?]/g, "\\$&")).join(".*")}$`, "s").test(n);
  const match = (path: string, p: string) => { const a = path.split("/"), b = p.split("/"); return b.length <= a.length && b.every((x, i) => part(a[a.length - b.length + i], x)); };
  // The path as the Supervisor sees it (supervisor/config.py APPS_DATA; addons/data before); tests/test_cain_backup_exclude.py
  // runs the same through Python's own PurePath.match.
  const out = (rel: string) => ["data/apps/data/0fcc2575_cain", "data/addons/data/0fcc2575_cain"].map((o) =>
    rel.split("/").some((_, i, a) => patterns.some((p) => match(`/${o}/${a.slice(0, i + 1).join("/")}`, p)))).reduce((x, y) => { expect(x).toBe(y); return x; });
  test("what is made again stays out", () => {
    for (const f of ["surface-feed/mirror/objects/ab/cd", "surface-feed/run/record/state/PENDING.md", "link/repo.git/HEAD", "codex/.tmp/plugins/x",
      "codex/tmp/arg0/y", ".bun/install/cache/@t@/a.pile", "cain/.bun/install/cache/@t@/a.pile", ".cache/x", "cain/.cache/x",
      "cain/.claude/shell-snapshots/a.sh", "cain/.claude/session-env/s/e", "link/deploy_key", "link/ship.key"])
      expect([f, out(f)]).toEqual([f, true]);
  });
  test("his record, his answers, the sign-ins, Cain's memory and transcripts, and the site's and stall check's keys stay in", () => {
    for (const f of ["options.json", "record/state/PENDING.md", "record/.git/HEAD", "record-queue/a.json", "record-holds.json", "record-stall.key",
      "link/state.json", "link/state.json.2", "link/site.json", "link/talk-key", "link/talk.json", "link/review-decisions.json", "link/discord.env",
      "surface-feed/key/surface.key", "surface-feed/old/surface.key", "surface-feed/state.json", "surface-feed/rotation.json", "surface-feed/enabled",
      "surface-policy/private-terms.txt", "trust/cards.json", "trust/reviewed.json", "review-queue/x.json", "review-rounds.json", "review-spend.json",
      "codex/auth.json", "codex/config.toml", "cain/.claude.json", "cain/.claude/.credentials.json", "cain/.claude/history.jsonl",
      "cain/.claude/projects/-data-work/s.jsonl", "cain/.claude/projects/-data-work/memory/MEMORY.md", "work/pending/note.md", "work/some-repo/.cache/x", "work/some-repo/codex/tmp/x", "work/some-repo/link/repo.git/HEAD", "work/some-repo/.claude/session-env/x", "work/some-repo/node_modules/a.js", "work/r/.bun/install/cache/a", "cain/x/.bun/install/cache/a", "cain/surface-feed/mirror/a", "cain/cain/.cache/a", "cain/.claude/file-history/s/f", "codex/logs_2.sqlite", "work/ship-gate-1.json",
      "discord/access.json", "site-talk/in/a.json", "pc-jobs-reuse-used.jsonl", "c1/state", "c1/before/work/a", "probe/stuck.json"])
      expect([f, out(f)]).toEqual([f, false]);
  });
});

test("the App runs it daily, and Claude Code's own 30-day clearing is set by the App", () => {
  const run = readFileSync(join(CAIN, "rootfs/etc/services.d/cain/run"), "utf8");
  expect(run).toContain('(\n  sleep 900 || true\n  service_loop "data upkeep" 85500 env CAIN_AS="${CAIN_AS:-}" nice -n 19 bun "$OPT/data-upkeep.ts"\n) &');
  expect(run.indexOf('export CAIN_AS="$OPT/as-cain"')).toBeLessThan(run.indexOf("data-upkeep.ts"));
  expect(JSON.parse(readFileSync(join(CAIN, "rootfs/opt/cain/settings.json"), "utf8")).cleanupPeriodDays).toBe(30);
});

test("PR 320 round 2: its line, run under nounset with CAIN_AS unset, reaches data-upkeep.ts, which says it skipped his folder", () => {
  const run = readFileSync(join(CAIN, "rootfs/etc/services.d/cain/run"), "utf8");
  const cmd = /service_loop "data upkeep" 85500 (.*)$/m.exec(run)![1];
  const p = Bun.spawnSync(["bash", "-c", `set -o errexit -o nounset; unset CAIN_AS; OPT="${join(CAIN, "rootfs/opt/cain")}"; ${cmd}`],
    { env: { ...process.env, CAIN_DATA_DIR: fresh(), CAIN_AS: undefined }, stdout: "pipe", stderr: "pipe" });
  expect([p.exitCode, p.stderr.toString()]).toEqual([0, ""]);
  expect(p.stdout.toString()).toContain("[data] Cain's own folder isn't cleared: CAIN_AS is empty");
});

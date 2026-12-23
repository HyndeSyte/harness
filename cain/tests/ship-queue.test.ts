// The stack tool (tools/ship-queue.ts), on a real git repository in a temp dir: changes joined each on the
// one before it, judged by the landing's own rule (onlyMain), and by the real check_pr.py where Python has yaml.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { onlyMain } from "../rootfs/opt/cain/link/merge";
import { gitIn, line, pairs, push, readList, stack, withLines, type Check, type Entry, type Pull } from "../tools/ship-queue";

const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), "ship-queue-test-")); made.push(d); return d; };
const sh = (dir: string, ...args: string[]) => {
  const r = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

const config = (v: string, more = "") => `name: Cain\nversion: "${v}"\nslug: cain\n${more}`;
const docker = (v: string) => `FROM x\nLABEL \\\n    io.hass.version="${v}" \\\n    other="1"\n`;
const LOG = "# Changelog\n\n## 1.0.0\n\n- First.\n";
const BODY = "## What changed\n\nx\n\n## How it was tested\n\nx\n\n## Not verified\n\nx\n\n## Anything the owner must do\n\nNothing.\n";

// main at 1.0.0 with one App; each change is a branch from it, one version step up with its own section.
function repo() {
  const origin = temp(), dir = temp();
  sh(origin, "init", "--quiet", "--bare", "-b", "main");
  sh(dir, "init", "--quiet", "-b", "main");
  sh(dir, "remote", "add", "origin", origin);
  const put = (files: Record<string, string>) => { for (const [f, s] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), s); } };
  const commit = (msg: string) => { sh(dir, "add", "-A"); sh(dir, "commit", "--quiet", "-m", msg); return sh(dir, "rev-parse", "HEAD"); };
  put({ "cain/config.yaml": config("1.0.0"), "cain/Dockerfile": docker("1.0.0"), "cain/CHANGELOG.md": LOG, "cain/shared.txt": "1\n2\n3\n4\n5\n6\n7\n8\n9\n", "notes.md": "n\n",
    ".github/workflows/tests.yml": "on: { pull_request: }\njobs:\n  pytest: { runs-on: x }\n  bun: { runs-on: x }\n  secrets: { runs-on: x }\n",
    ".github/workflows/pr.yml": "on: { pull_request_target: }\njobs:\n  pr: { runs-on: x }\n" });
  const main = commit("main");
  sh(dir, "push", "--quiet", "origin", "main");
  let n = 0;
  const change = (files: Record<string, string>, step: string | null = "1.0.1", from = main): Entry => {
    const number = ++n, branch = `claude/c${number}`;
    sh(dir, "checkout", "--quiet", "-b", branch, from);
    put({ ...(step ? { "cain/config.yaml": config(step), "cain/Dockerfile": docker(step), "cain/CHANGELOG.md": LOG.replace("## 1.0.0", `## ${step}\n\n- Change ${number}.\n\n## 1.0.0`) } : {}), ...files });
    const head = commit(`c${number}`);
    sh(dir, "push", "--quiet", "origin", branch);
    sh(dir, "checkout", "--quiet", "main");
    return { reviewed: head, pull: { number, title: `c${number}`, branch, base: "main", head, body: BODY, open: true, draft: false, fork: false } };
  };
  const show = (at: string, f: string) => sh(dir, "show", `${at}:${f}`);
  const refs = () => sh(origin, "for-each-ref", "--format=%(refname) %(objectname)");
  return { dir, origin, main, put, commit, change, show, refs, git: gitIn(dir) };
}
const passes: Check = () => [];
const again = (e: Entry, over: Partial<Pull>): Entry => ({ ...e, pull: { ...e.pull, ...over } });
const T = 60_000;

describe("the queue, joined ahead", () => {
  test("three changes to one App: each on the one before, numbered in order, and landable only in order", async () => {
    const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" }, "1.1.0"), r.change({ "cain/c.txt": "c\n" })];
    const before = r.refs(), rows = await stack(r.git, passes, q, r.main);
    expect(rows.map((x) => x.state)).toEqual(["ready", "ready", "ready"]);
    expect(rows[0].head).toBe(q[0].reviewed);                 // already on main: nothing to add
    expect(rows.slice(1).map((x) => x.steps)).toEqual([["cain 1.1.0"], ["cain 1.1.1"]]);
    expect(r.show(rows[2].head, "cain/config.yaml")).toBe(config("1.1.1").trim());
    expect(r.show(rows[2].head, "cain/Dockerfile")).toBe(docker("1.1.1").trim());
    expect(r.show(rows[2].head, "cain/CHANGELOG.md")).toBe("# Changelog\n\n## 1.1.1\n\n- Change 3.\n\n## 1.1.0\n\n- Change 2.\n\n## 1.0.1\n\n- Change 1.\n\n## 1.0.0\n\n- First.");
    expect(sh(r.dir, "ls-tree", "--name-only", rows[2].head, "cain/")).toContain("cain/a.txt\ncain/b.txt\ncain/c.txt");
    // The landing's own rule: yes on the head before it, no while that one isn't in main.
    expect((await onlyMain({ git: r.git }, q[2].reviewed, rows[2].head, rows[1].head)).result).toBe("yes");
    expect(await onlyMain({ git: r.git }, q[2].reviewed, rows[2].head, rows[0].head)).toEqual({ result: "no", why: "it merges in a commit that isn't on main" });
    expect(r.refs()).toBe(before);                            // a dry run moves nothing
  }, T);

  test("a conflict is reported by file and skipped, and the queue goes on without it", async () => {
    const r = repo(), q = [r.change({ "cain/shared.txt": "ONE\n2\n3\n4\n5\n6\n7\n8\n9\n" }), r.change({ "cain/shared.txt": "uno\n2\n3\n4\n5\n6\n7\n8\n9\n" }), r.change({ "cain/c.txt": "c\n" })];
    const rows = await stack(r.git, passes, q, r.main);
    expect(rows.map((x) => [x.state, x.files])).toEqual([["ready", []], ["conflict", ["cain/shared.txt"]], ["ready", []]]);
    expect(rows[1].head).toBe("");
    expect(rows[2].on).toBe(rows[0].head);
    expect((await pairs(r.git, q, r.main)).map((p) => [p.a, p.b, p.conflict])).toEqual([[1, 2, true], [1, 3, false], [2, 3, false]]);
  }, T);

  test("a reviewed file another change also changed needs review again, though git joins it", async () => {
    const r = repo(), q = [r.change({ "cain/shared.txt": "ONE\n2\n3\n4\n5\n6\n7\n8\n9\n" }), r.change({ "cain/shared.txt": "1\n2\n3\n4\n5\n6\n7\n8\nNINE\n" }),
      r.change({ "cain/config.yaml": config("1.0.1", "ports: 1\n") }), r.change({ "cain/d.txt": "d\n" })];
    const rows = await stack(r.git, passes, q, r.main);
    expect(rows.map((x) => [x.state, x.files])).toEqual([["ready", []], ["review", ["cain/shared.txt"]], ["ready", []], ["ready", []]]);
    expect(line(rows[1])).toContain("NEEDS REVIEW AGAIN");
    expect(r.show(rows[3].head, "cain/config.yaml")).toBe(config("1.0.3", "ports: 1").trim());
    // The other way round, the change that touched config.yaml itself sees it changed under it.
    const back = await stack(r.git, passes, [r.change({ "cain/config.yaml": config("1.0.1", "\n\n\nend: 1\n") }), r.change({ "cain/config.yaml": `top: 1\n${config("1.0.1")}` })], r.main);
    expect(back[1].state).not.toBe("ready");
  }, T);

  test("a commit added after the review is never passed off as reviewed", async () => {
    const r = repo(), e = r.change({ "cain/a.txt": "a\n" }), next = r.change({ "cain/b.txt": "b\n" });
    sh(r.dir, "checkout", "--quiet", e.pull.branch);
    r.put({ "cain/a.txt": "changed since\n" });
    const head = r.commit("late");
    const rows = await stack(r.git, passes, [again(e, { head }), next, { ...next, reviewed: head }], r.main);
    expect(rows.map((x) => x.state)).toEqual(["review", "ready", "review"]);
    expect(rows[2].why).toBe("the reviewed head isn't in its branch");
  }, T);

  test("drafts, stacked, closed and main itself are left out", async () => {
    const r = repo(), e = r.change({ "cain/a.txt": "a\n" });
    const rows = await stack(r.git, passes, [again(e, { draft: true }), again(e, { base: "claude/other" }), again(e, { open: false }), again(e, { branch: "main" }), again(e, { fork: true })], r.main);
    expect(rows.map((x) => x.state)).toEqual(Array(5).fill("left out"));
  }, T);
});

describe("pushing, and the next run after a landing", () => {
  test("plain pushes to the changes' own branches; after one lands the next is first, with no new commit", async () => {
    const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })], wrote: [number, string][] = [], sent: string[][] = [];
    const git: typeof r.git = async (args, o) => { if (args[0] === "push") sent.push(args); return r.git(["-c", "core.hooksPath=/dev/null", ...args], o); };
    const rows = await stack(git, passes, q, r.main);
    await push(git, "origin", rows, (pr, body) => wrote.push([pr, body]));
    expect(sent).toEqual([["push", "origin", `${rows[1].head}:refs/heads/claude/c2`]]);
    expect(wrote.map((w) => w[0])).toEqual([1]);              // only the first one's description
    expect(wrote[0][1]).toContain(`Caught up with main: ${r.main.slice(0, 12)}`);
    expect(r.refs()).toContain(`refs/heads/main ${r.main}`);

    const landed = rows[0].head, now = [q[0], again(q[1], { head: rows[1].head })];
    const after = await stack(git, passes, now, landed);
    expect(after.map((x) => [x.state, x.head])).toEqual([["landed", ""], ["ready", rows[1].head]]);
    sent.length = 0;
    await push(git, "origin", after, (pr, body) => wrote.push([pr, body]));
    expect(sent).toEqual([]);
    expect(wrote[1]).toEqual([2, expect.stringContaining(`Caught up with main: ${landed.slice(0, 12)}`)]);
  }, T);

  test("a branch that moved meanwhile is not overwritten, and the run stops there", async () => {
    const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" }), r.change({ "cain/c.txt": "c\n" })];
    const rows = await stack(r.git, passes, q, r.main);
    sh(r.dir, "checkout", "--quiet", "claude/c2");
    r.put({ "cain/late.txt": "x\n" });
    const late = r.commit("late");
    sh(r.dir, "push", "--quiet", "origin", "claude/c2");
    const git: typeof r.git = (args, o) => r.git(["-c", "core.hooksPath=/dev/null", ...args], o);
    const done = await push(git, "origin", rows, () => {});
    expect(done[done.length - 1]).toContain("2: the push was refused");
    expect(r.refs()).toContain(`refs/heads/claude/c2 ${late}`);
    expect(r.refs()).toContain(`refs/heads/claude/c3 ${q[2].reviewed}`);
  }, T);

  test("a change whose neighbour dropped out says so, and is not ready", async () => {
    const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })];
    const rows = await stack(r.git, passes, q, r.main);
    const [alone] = await stack(r.git, passes, [again(q[1], { head: rows[1].head })], r.main);
    expect([alone.state, alone.why]).toEqual(["review", "it merges in a commit that isn't on main"]);
  }, T);
});

test("the list and the description's lines", () => {
  const sha = "a".repeat(40);
  expect(readList(`# order\n12 ${sha}  # first\n\n`)).toEqual([{ pr: 12, reviewed: sha }]);
  expect(() => readList("12 abc123")).toThrow("reviewed head");
  expect(() => readList(`1 ${sha}\n1 ${sha}`)).toThrow("twice");
  const body = withLines("Top\r\n\r\nChangelog: Cain 1.0.1 aaaaaaaaaaaa\r\n\r\nEnd\r\n", ["Changelog: Cain 1.0.2 bbbbbbbbbbbb", "Changelog: Harness 2.0.0 cccccccccccc", "Caught up with main: 111111111111"]);
  expect(body).toBe("Top\n\nChangelog: Cain 1.0.2 bbbbbbbbbbbb\n\nEnd\n\nChangelog: Harness 2.0.0 cccccccccccc\nCaught up with main: 111111111111\n");
  expect(withLines(body, ["Caught up with main: 222222222222"])).toBe(body.replace("111111111111", "222222222222"));
});

const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const hasYaml = spawnSync(python, ["-c", "import yaml"]).status === 0;
test.skipIf(!hasYaml)("the real check_pr.py passes each head on the one before it, and not on main", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" }), r.change({ "cain/c.txt": "c\n" }, null)];
  const said = join(temp(), "body.md"), script = resolve(import.meta.dir, "../../.github/scripts/check_pr.py");
  const check: Check = (base, head, body) => {
    writeFileSync(said, body);
    const p = spawnSync(python, ["-I", "-X", "utf8", script, "--base", base, "--head", head, "--body-file", said], { cwd: r.dir, encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "" } });
    return p.status === 0 ? [] : `${p.stdout}${p.stderr}`.split(/\r?\n/).filter(Boolean);
  };
  const rows = await stack(r.git, check, q, r.main);
  expect(rows.map((x) => [x.state, x.why.includes("one step up")])).toEqual([["ready", false], ["ready", false], ["refused", true]]);
  expect(rows[1].body).toMatch(/^Changelog: Cain 1\.0\.2 [0-9a-f]{12}$/m);
  expect(check(r.main, rows[1].head, rows[1].body).join(" ")).toContain("one step up");
}, T);

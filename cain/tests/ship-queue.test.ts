// The stack tool (tools/ship-queue.ts) on a real git repository, judged by the landing's own rule (onlyMain),
// and by the real check_pr.py where Python has yaml.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { onlyMain } from "../rootfs/opt/cain/link/merge";
import { cli, gitIn, landsWhole, oneRepo, pairs, push, readList, repoOf, stack, withLines, type Check, type Describe, type Entry, type Pull } from "../tools/ship-queue";

const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const temp = () => { const d = mkdtempSync(join(tmpdir(), "ship-queue-test-")); made.push(d); return d; };
const sh = (dir: string, ...args: string[]) => {
  const r = spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};

const config = (v: string, more = "") => `name: Cain\nversion: "${v}"\nslug: cain\n${more}`;
const lines = (first: string, last = "9") => `${first}\n2\n3\n4\n5\n6\n7\n8\n${last}\n`;
const docker = (v: string) => `FROM x\nLABEL \\\n    io.hass.version="${v}" \\\n    other="1"\n`;
const LOG = "# Changelog\n\n## 1.0.0\n\n- First.\n";
// main's check_pr.py in these repositories, for cli(): it passes, but only when it isn't told it runs in Actions.
const CHECK_STUB = 'import os, sys\nif os.environ.get("GITHUB_ACTIONS"):\n    print("run as in Actions")\n    sys.exit(1)\n';
const BODY = "## What changed\n\nx\n\n## How it was tested\n\nx\n\n## Not verified\n\nx\n\n## Anything the owner must do\n\nNothing.\n";

// main at 1.0.0 with one App; each change is a branch from it, one version step up with its own section.
// origin is a bare repository at <root>/o/r.git.
function repo(o: { docker?: boolean } = {}) {
  const root = temp(), origin = join(root, "o", "r.git"), dir = temp(), withDocker = o.docker ?? true;
  mkdirSync(origin, { recursive: true });
  sh(origin, "init", "--quiet", "--bare", "-b", "main");
  sh(dir, "init", "--quiet", "-b", "main");
  sh(dir, "remote", "add", "origin", origin);
  const put = (files: Record<string, string>) => { for (const [f, s] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), s); } };
  const commit = (msg: string) => { sh(dir, "add", "-A"); sh(dir, "commit", "-qm", msg); return sh(dir, "rev-parse", "HEAD"); };
  put({ "cain/config.yaml": config("1.0.0"), ...(withDocker ? { "cain/Dockerfile": docker("1.0.0") } : {}), "cain/CHANGELOG.md": LOG, "cain/shared.txt": lines("1"), "notes.md": "n\n",
    ".github/scripts/check_pr.py": CHECK_STUB,
    ".github/workflows/tests.yml": "on: { pull_request: }\njobs:\n  pytest: { runs-on: x }\n  bun: { runs-on: x }\n  secrets: { runs-on: x }\n",
    ".github/workflows/pr.yml": "on: { pull_request_target: }\njobs:\n  pr: { runs-on: x }\n" });
  const main = commit("main");
  sh(dir, "push", "--quiet", "origin", "main");
  let n = 0;
  const change = (files: Record<string, string>, step: string | null = "1.0.1"): Entry => {
    const number = ++n, branch = `claude/c${number}`;
    sh(dir, "checkout", "--quiet", "-b", branch, main);
    put({ ...(step ? { "cain/config.yaml": config(step), ...(withDocker ? { "cain/Dockerfile": docker(step) } : {}), "cain/CHANGELOG.md": LOG.replace("## 1.0.0", `## ${step}\n\n- Change ${number}.\n\n## 1.0.0`) } : {}), ...files });
    const head = commit(`c${number}`);
    sh(dir, "push", "--quiet", "origin", branch);
    sh(dir, "checkout", "--quiet", "main");
    return { reviewed: head, pull: { number, branch, base: "main", head, body: BODY, open: true, draft: false, fork: false } };
  };
  return { root, origin, dir, main, put, commit, change, git: gitIn(dir), show: (at: string, f: string) => sh(dir, "show", `${at}:${f}`),
    refs: () => sh(origin, "for-each-ref", "--format=%(refname) %(objectname)") };
}
const passes: Check = () => [];
const again = (e: Entry, over: Partial<Pull>): Entry => ({ ...e, pull: { ...e.pull, ...over } });
const T = 300_000;   // a loaded Windows laptop takes a tenth of a second for each git call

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
    // The landing's own rule: yes on the head before it, no while that one isn't in main.
    expect((await onlyMain({ git: r.git }, q[2].reviewed, rows[2].head, rows[1].head)).result).toBe("yes");
    expect(await onlyMain({ git: r.git }, q[2].reviewed, rows[2].head, rows[0].head)).toEqual({ result: "no", why: "it merges in a commit that isn't on main" });
    expect(r.refs()).toBe(before);                            // a dry run moves nothing
  }, T);

  test("a conflict is reported by file and skipped, and the queue goes on without it", async () => {
    const r = repo(), q = [r.change({ "cain/shared.txt": lines("ONE") }), r.change({ "cain/shared.txt": lines("uno") }), r.change({ "cain/c.txt": "c\n" })];
    const rows = await stack(r.git, passes, q, r.main);
    expect(rows.map((x) => [x.state, x.files])).toEqual([["ready", []], ["conflict", ["cain/shared.txt"]], ["ready", []]]);
    expect(sh(r.dir, "rev-parse", `${rows[2].head}^2`)).toBe(rows[0].head);
    const p = await pairs(r.git, passes, q, r.main);
    expect(p.apart).toEqual([]);
    expect(p.pairs.map(([a, b, why]) => [a, b, why.includes("CONFLICT") && why.includes("cain/shared.txt"), why === ""])).toEqual([[1, 2, true, false], [1, 3, false, true], [2, 3, false, true]]);
  }, T);

  test("a reviewed file another change also changed needs review again, though git joins it", async () => {
    const r = repo(), q = [r.change({ "cain/shared.txt": lines("ONE"), "cain/config.yaml": config("1.0.1", "ports: 1\n") }), r.change({ "cain/shared.txt": lines("1", "NINE") }),
      r.change({ "cain/d.txt": "d\n" }), r.change({ "cain/config.yaml": `# top\n${config("1.0.1")}` })];
    const rows = await stack(r.git, passes, q, r.main);
    expect(rows.map((x) => [x.state, x.files])).toEqual([["ready", []], ["review", ["cain/shared.txt"]], ["ready", []], ["review", ["cain/config.yaml"]]]);
    expect(r.show(rows[2].head, "cain/config.yaml")).toBe(config("1.0.2", "ports: 1"));
  }, T);

  test("a commit after the review is never passed off as reviewed; drafts, stacked, closed and main are left out", async () => {
    const r = repo(), e = r.change({ "cain/a.txt": "a\n" });
    sh(r.dir, "checkout", "--quiet", e.pull.branch);
    r.put({ "cain/a.txt": "changed since\n" });
    const head = r.commit("late");
    const rows = await stack(r.git, passes, [again(e, { head }), { ...e, reviewed: head },
      ...[{ draft: true }, { base: "claude/other" }, { open: false }, { branch: "main" }, { fork: true }].map((x) => again(e, x))], r.main);
    expect(rows.map((x) => x.state)).toEqual(["refused", "review", ...Array(5).fill("left out")]);
    expect(rows[0].why).toContain("not one of this tool's own merges");
  }, T);
});

// Descriptions on "GitHub": read and write, and what was written.
function pages(start: Record<number, string> = {}) {
  const bodies = new Map(Object.entries(start).map(([k, v]) => [Number(k), v])), wrote: [number, string][] = [];
  const d: Describe = { read: (pr) => bodies.get(pr) ?? BODY, write: (pr, body) => { wrote.push([pr, body]); bodies.set(pr, body); } };
  return { d, wrote, bodies };
}
const LEASE = (branch: string, head: string) => ["push", "--no-follow-tags", `--force-with-lease=refs/heads/${branch}:${head}`, "origin"];

test("leased pushes: a branch that moved on stops the run, and after a landing the next is first with no new commit", async () => {
  const r = repo(), q = ["a", "b", "c"].map((x) => r.change({ [`cain/${x}.txt`]: x })), sent: string[][] = [], { d, wrote } = pages();
  const git: typeof r.git = async (args, o) => { if (args[0] === "push") sent.push(args); return r.git(["-c", "core.hooksPath=/dev/null", ...args], o); };
  const rows = await stack(git, passes, q, r.main);
  sh(r.dir, "checkout", "--quiet", "claude/c3");
  r.put({ "cain/late.txt": "x\n" });
  const late = r.commit("late");
  sh(r.dir, "push", "--quiet", "origin", "claude/c3");
  const done = await push(git, rows, d);
  expect(sent).toEqual([2, 3].map((n) => [...LEASE(`claude/c${n}`, q[n - 1].reviewed), `${rows[n - 1].head}:refs/heads/claude/c${n}`]));
  expect(done[done.length - 1]).toContain("3: the push was refused");
  for (const ref of [`claude/c2 ${rows[1].head}`, `claude/c3 ${late}`, `main ${r.main}`]) expect(r.refs()).toContain(`refs/heads/${ref}`);
  expect(wrote).toEqual([[1, `${BODY}\nCaught up with main: ${r.main.slice(0, 12)}`], [2, `${BODY}\nStacked on: #1`]]);

  const second = again(q[1], { head: rows[1].head, body: wrote[1][1] }), landed = rows[0].head;
  const after = await stack(git, passes, [q[0], second], landed);
  expect(after.map((x) => [x.state, x.head])).toEqual([["landed", ""], ["ready", rows[1].head]]);   // its own merge is taken
  await push(git, after, d);
  expect(sent.length).toBe(2);
  expect(wrote[2]).toEqual([2, `${BODY}\nCaught up with main: ${landed.slice(0, 12)}`]);           // no longer stacked
  // Had the first dropped out instead, the second is stranded and says so.
  const [alone] = await stack(git, passes, [second], r.main);
  expect([alone.state, alone.why]).toEqual(["review", "it merges in a commit that isn't on main"]);
}, T);

test("a push publishes only the branch: no tag, though push.followTags is on", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })];
  sh(r.dir, "config", "push.followTags", "true");
  sh(r.dir, "tag", "-a", "-m", "not for publishing", "v-local", q[1].reviewed);
  const rows = await stack(r.git, passes, q, r.main), done = await push(r.git, rows, pages().d);
  expect(done).toContain(`2: pushed ${rows[1].head}`);
  expect(r.refs()).toContain(`refs/heads/claude/c2 ${rows[1].head}`);
  expect(r.refs()).not.toContain("refs/tags/");
}, T);

test("a branch rewound to an ancestor of the head judged stops the run", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })];
  const rows = await stack(r.git, passes, q, r.main), { d, wrote } = pages();
  sh(r.dir, "push", "--quiet", "--force", "origin", `${r.main}:refs/heads/claude/c2`);   // someone put it back
  const done = await push(r.git, rows, d);
  expect(done[done.length - 1]).toContain("2: the push was refused");
  expect(r.refs()).toContain(`refs/heads/claude/c2 ${r.main}`);
  expect(wrote.map((w) => w[0])).toEqual([1]);
}, T);

test("a description edited during the run is never written over", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" })];
  const rows = await stack(r.git, passes, q, r.main), { d, wrote } = pages({ 1: `${BODY}\nEdited meanwhile.` });
  expect(await push(r.git, rows, d)).toEqual(["1: already there", "1: description changed during the run, rerun"]);
  expect(wrote).toEqual([]);
}, T);

test("a head with any commit but the tool's own since its review is refused, though it only merges main", async () => {
  const r = repo(), e = r.change({ "cain/a.txt": "a\n" });
  r.put({ "notes.md": "moved on\n" });
  const main = r.commit("main moves");
  sh(r.dir, "checkout", "--quiet", e.pull.branch);
  sh(r.dir, "merge", "--quiet", "--no-edit", "-m", "Merge branch 'main'", "main");
  const head = sh(r.dir, "rev-parse", "HEAD");
  sh(r.dir, "checkout", "--quiet", "main");
  expect((await onlyMain({ git: r.git }, e.reviewed, head, main)).result).toBe("yes");
  const [row] = await stack(r.git, passes, [again(e, { head })], main);
  expect([row.state, row.why]).toEqual(["refused", `its head has ${head.slice(0, 12)} since the reviewed head, not one of this tool's own merges`]);
}, T);

test("an App with no Dockerfile gets none written (and the landing's rule then asks for a review)", async () => {
  const r = repo({ docker: false }), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })];
  const rows = await stack(r.git, passes, q, r.main);
  expect(rows.map((x) => [x.state, x.steps])).toEqual([["ready", []], ["review", ["cain 1.0.2"]]]);
  expect(rows[1].why).toContain("cain/Dockerfile isn't a plain file");
  expect(r.show(rows[1].head, "cain/config.yaml")).toBe(config("1.0.2").trim());
  expect(sh(r.dir, "ls-tree", "-r", "--name-only", rows[1].head, "cain/")).not.toContain("Dockerfile");
}, T);

test("pairs go through the queue's own checks, and those not ready alone are left apart", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" }), r.change({ "cain/c.txt": "c\n" }), r.change({ "cain/d.txt": "d\n" })];
  const check: Check = (_, head) => (head === q[2].reviewed ? ["the pr check says no"] : []);
  const p = await pairs(r.git, check, [q[0], q[1], q[2], again(q[3], { draft: true })], r.main);
  expect(p.apart.map((x) => [x.pull.number, x.state, x.why])).toEqual([[3, "refused", "the pr check says no"], [4, "left out", "it is a draft"]]);
  expect(p.pairs).toEqual([[1, 2, ""]]);
}, T);

test("main's landings: each pull request's own head, or the queue refuses", async () => {
  const r = repo(), e = r.change({ "cain/a.txt": "a\n" });
  expect(await landsWhole(r.git, [{ number: 7, head: r.main }], r.main)).toBe("");
  expect(await landsWhole(r.git, [{ number: 7, head: r.main }, { number: 8, head: e.reviewed }], r.main)).toContain("landings 8 aren't their own heads");
  expect(await landsWhole(r.git, [{ number: 9, head: "f".repeat(40) }], r.main)).toContain("landings 9");
  expect(await landsWhole(r.git, [], r.main)).toContain("can't be told");
}, T);

test("one repository: origin's one push URL and gh's repository agree", async () => {
  const r = repo();
  expect(["https://github.com/O/r.git", "https://x@github.com/O/r", "git@github.com:O/r.git", "ssh://git@github.com/O/r.git", "https://gitlab.com/O/r", "/tmp/o/r.git"].map(repoOf))
    .toEqual(["O/r", "O/r", "O/r", "O/r", null, null]);
  sh(r.dir, "remote", "set-url", "origin", "https://github.com/o/r.git");
  expect(await oneRepo(r.git, "O/R\n")).toBe("O/R");
  await expect(oneRepo(r.git, "o/other")).rejects.toThrow("origin is o/r, but gh's repository is o/other");
  sh(r.dir, "config", "--add", "remote.origin.pushurl", "https://github.com/o/r.git");
  sh(r.dir, "config", "--add", "remote.origin.pushurl", "https://github.com/o/fork.git");
  await expect(oneRepo(r.git, "o/r")).rejects.toThrow("origin has 2 push URLs");
  sh(r.dir, "config", "--unset-all", "remote.origin.pushurl");
  sh(r.dir, "config", "remote.origin.pushurl", "https://github.com/o/fork.git");
  await expect(oneRepo(r.git, "o/r")).rejects.toThrow("origin is o/fork");
  // insteadOf counts: the effective URL is the one judged.
  sh(r.dir, "config", "--unset-all", "remote.origin.pushurl");
  sh(r.dir, "config", "url.https://github.com/o/fork.git.pushInsteadOf", "https://github.com/o/r.git");
  await expect(oneRepo(r.git, "o/r")).rejects.toThrow("origin is o/fork");
}, T);

test("the list: one line a change, no pull request and no reviewed head twice", () => {
  const sha = "a".repeat(40), other = "b".repeat(40);
  expect(readList(`# order\n12 ${sha}  # first\n\n`)).toEqual([{ pr: 12, reviewed: sha }]);
  expect(() => readList("12 abc123")).toThrow("reviewed head");
  expect(() => readList(`12 ${sha}\n12 ${other}\n`)).toThrow("pull request 12 is on the list twice");
  expect(() => readList(`12 ${sha}\n13 ${sha}\n`)).toThrow(`reviewed head ${sha} is on the list twice`);
});

test("the description's lines: the last whole line of each exact shape, never a quoted one", () => {
  const h = (c: string) => c.repeat(12);
  expect(withLines("Top\r\n\r\nChangelog: Cain 1.0.1 aaaaaaaaaaaa\r\n\r\nEnd\r\n", ["Changelog: Cain 1.0.2 bbbbbbbbbbbb", "Changelog: Harness 2.0.0 cccccccccccc"]))
    .toBe("Top\n\nChangelog: Cain 1.0.2 bbbbbbbbbbbb\n\nEnd\n\nChangelog: Harness 2.0.0 cccccccccccc");
  const quoted = `Last round said:\n\`\`\`\nChangelog: Cain 1.0.1 ${h("d")}\nCaught up with main: ${h("d")}\n\`\`\`\n    Changelog: Cain 1.0.0 ${h("d")}\nChangelog: Cain is what moves\n\nChangelog: Cain 1.0.1 ${h("a")}\nCaught up with main: ${h("e")}`;
  expect(withLines(quoted, [`Changelog: Cain 1.0.2 ${h("b")}`, `Caught up with main: ${h("f")}`]))
    .toBe(quoted.replace(`1.0.1 ${h("a")}`, `1.0.2 ${h("b")}`).replace(h("e"), h("f")));
  expect(withLines(`Top\n\nStacked on: #4\n\nEnd`, [`Caught up with main: ${h("f")}`], ["Stacked on: #"])).toBe(`Top\n\nEnd\n\nCaught up with main: ${h("f")}`);
  expect(() => withLines("x", ["Changelog: Cain soon"])).toThrow("not a line this tool writes");
});

// cli() end to end: gh stubbed on PATH, origin a github.com address reached through a stand-in ssh.
test.skipIf(process.platform === "win32")("cli: one repository, a dry run that moves nothing, then --push", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })], bin = temp(), state = join(bin, "state.json");
  sh(r.dir, "remote", "set-url", "origin", "git@github.com:o/r.git");
  writeFileSync(join(bin, "ssh.sh"), `for a; do last=$a; done\ncd "$FAKE_ROOT" && eval "git \${last#git-}"\n`);
  writeFileSync(join(bin, "gh.ts"), GH_STUB);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "gh.ts")}" "$@"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const rest = (e: Entry) => ({ head: { ref: e.pull.branch, sha: e.pull.head, repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, body: BODY, state: "open", draft: false });
  const save = (merged: string) => writeFileSync(state, JSON.stringify({ repo: "o/r", calls: [], pulls: Object.fromEntries(q.map((e) => [e.pull.number, rest(e)])),
    merged: [{ number: 90, merged_at: "2026-12-01T00:00:00Z", head: { sha: merged } }, { number: 91, merged_at: null, head: { sha: "f".repeat(40) } }] }));
  const list = join(bin, "list.txt");
  writeFileSync(list, q.map((e) => `${e.pull.number} ${e.reviewed}`).join("\n"));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_SSH_COMMAND: `sh ${join(bin, "ssh.sh")}`, GIT_SSH_VARIANT: "simple",
    FAKE_ROOT: r.root, GH_STATE: state, GITHUB_ACTIONS: "true", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: "0" };
  const go = async (...flags: string[]) => { const out: string[] = []; const code = await cli([list, ...flags], { dir: r.dir, env, print: (s) => out.push(s) }); return { code, out: out.join("\n") }; };
  const seen = () => JSON.parse(readFileSync(state, "utf8"));
  const before = r.refs();

  save(r.main);
  const dry = await go();
  expect(dry.out).toMatch(/^o\/r main [0-9a-f]{40}\n1 {2}READY .*\n2 {2}READY /);
  expect(dry.out).toContain("Dry run: nothing was pushed or edited.");
  expect([dry.code, r.refs()]).toEqual([0, before]);

  save(q[0].reviewed);   // a landing that isn't in main: squashed
  const squashed = await go("--push");
  expect([squashed.code, squashed.out.includes("Nothing pushed: main's recent landings 90"), r.refs()]).toEqual([1, true, before]);

  save(r.main);
  const pushed = await go("--push");
  expect(pushed.code).toBe(0);
  expect(pushed.out).toContain("1: description set\n2: pushed ");
  const s = seen(), c2 = sh(r.origin, "rev-parse", "claude/c2");
  expect(pushed.out).toContain(`2: pushed ${c2}`);
  expect(sh(r.origin, "log", "-1", "--format=%P %s", c2)).toBe(`${q[1].reviewed} ${q[0].reviewed} Catch up with pull request 1, ahead of it in the queue`);
  expect([s.pulls[1].body, s.pulls[2].body]).toEqual([`${BODY}\nCaught up with main: ${r.main.slice(0, 12)}`, `${BODY}\nStacked on: #1`]);
  const calls: string[][] = s.calls;
  expect(calls[0]).toEqual(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  for (const c of calls.slice(1)) expect(c.some((a) => a.startsWith("repos/o/r/"))).toBe(true);
  expect(calls.filter((c) => c.includes("PATCH")).length).toBe(2);
}, T);

// gh, as far as cli() uses it: the state file holds the repository, the pull requests and the landings.
const GH_STUB = `import { readFileSync, writeFileSync } from "node:fs";
const file = process.env.GH_STATE, s = JSON.parse(readFileSync(file, "utf8")), a = process.argv.slice(2);
s.calls.push(a);
const done = (out) => { writeFileSync(file, JSON.stringify(s)); if (out !== undefined) process.stdout.write(out); process.exit(0); };
if (a[0] === "repo" && a[1] === "view") done(s.repo + "\\n");
const path = a.find((x) => x.startsWith("repos/")), n = /\\/pulls\\/(\\d+)$/.exec(path ?? "")?.[1];
if (a.includes("PATCH") && n) { s.pulls[n].body = JSON.parse(readFileSync(0, "utf8")).body; done(""); }
if (a[0] === "api" && n) done(JSON.stringify(s.pulls[n]));
if (a[0] === "api" && /\\/pulls\\?state=closed/.test(path)) done(JSON.stringify(s.merged));
process.stderr.write("stub gh: not handled\\n"); process.exit(1);
`;

const python = process.platform === "win32" ? "python" : "python3";
test.skipIf(spawnSync(python, ["-c", "import yaml"]).status !== 0)("the real check_pr.py passes each head on the one before it, and not on main", async () => {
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

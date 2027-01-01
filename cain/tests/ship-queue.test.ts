// The stack tool (tools/ship-queue.ts) on a real git repository, judged by the landing's own rule (onlyMain),
// and by the real check_pr.py where Python has yaml.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { onlyMain } from "../rootfs/opt/cain/link/merge";
import { cli, gitIn, joins, landsWhole, line, oneRepo, onlyOwn, pairs, push, readList, repoOf, stack, type Check, type Entry, type Pull } from "../tools/ship-queue";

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
    expect(rows.map((x) => x.state)).toEqual(["ready", "joined", "joined"]);   // the two behind wait for their push and lines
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
    expect(rows.map((x) => [x.state, x.files])).toEqual([["ready", []], ["conflict", ["cain/shared.txt"]], ["joined", []]]);
    expect(sh(r.dir, "rev-parse", `${rows[2].head}^2`)).toBe(rows[0].head);
    const p = await pairs(r.git, passes, q, r.main);
    expect(p.apart).toEqual([]);
    expect(p.pairs.map(([a, b, why]) => [a, b, why.includes("CONFLICT") && why.includes("cain/shared.txt"), why === ""])).toEqual([[1, 2, true, false], [1, 3, false, true], [2, 3, false, true]]);
  }, T);

  test("a reviewed file another change also changed needs review again, though git joins it", async () => {
    const r = repo(), q = [r.change({ "cain/shared.txt": lines("ONE"), "cain/config.yaml": config("1.0.1", "ports: 1\n") }), r.change({ "cain/shared.txt": lines("1", "NINE") }),
      r.change({ "cain/d.txt": "d\n" }), r.change({ "cain/config.yaml": `# top\n${config("1.0.1")}` })];
    const rows = await stack(r.git, passes, q, r.main);
    expect(rows.map((x) => [x.state, x.files])).toEqual([["ready", []], ["review", ["cain/shared.txt"]], ["joined", []], ["review", ["cain/config.yaml"]]]);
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

const LEASE = (branch: string, head: string) => ["push", "--no-follow-tags", `--force-with-lease=refs/heads/${branch}:${head}`, "origin"];

test("leased pushes: a branch that moved on stops the run, and after a landing the next is first with no new commit", async () => {
  const r = repo(), q = ["a", "b", "c"].map((x) => r.change({ [`cain/${x}.txt`]: x })), sent: string[][] = [];
  const git: typeof r.git = async (args, o) => { if (args[0] === "push") sent.push(args); return r.git(["-c", "core.hooksPath=/dev/null", ...args], o); };
  const rows = await stack(git, passes, q, r.main);
  sh(r.dir, "checkout", "--quiet", "claude/c3");
  r.put({ "cain/late.txt": "x\n" });
  const late = r.commit("late");
  sh(r.dir, "push", "--quiet", "origin", "claude/c3");
  const done = await push(git, rows);
  expect(sent).toEqual([2, 3].map((n) => [...LEASE(`claude/c${n}`, q[n - 1].reviewed), `${rows[n - 1].head}:refs/heads/claude/c${n}`]));
  expect(done[done.length - 1]).toContain("3: the push was refused");
  for (const ref of [`claude/c2 ${rows[1].head}`, `claude/c3 ${late}`, `main ${r.main}`]) expect(r.refs()).toContain(`refs/heads/${ref}`);
  expect(rows.map((x) => x.lines)).toEqual([[], ["Stacked on: #1"], ["Stacked on: #2"]]);   // the first is on main as reviewed

  const second = again(q[1], { head: rows[1].head }), landed = rows[0].head;
  const after = await stack(git, passes, [q[0], second], landed);
  expect(after.map((x) => [x.state, x.head])).toEqual([["landed", ""], ["joined", rows[1].head]]);   // its own merge is taken
  expect(await push(git, after)).toEqual(["2: already there"]);
  expect(sent.length).toBe(2);
  expect(after[1].lines).toEqual([`Caught up with main: ${landed.slice(0, 12)}`]);                  // no longer stacked
  // Called ready only once the lines are in its description; a Stacked on line is no refusal once it is pushed.
  const told = (e: Entry, l: string) => again(e, { body: `${BODY}\r\n${l}\r\n` });
  expect(line(after[1])).toStartWith("2  JOINED, NOT READY UNTIL ITS DESCRIPTION LINES ARE RIGHT  next to land");
  const queued = await stack(git, passes, [q[0], told(second, "Stacked on: #1")], r.main);
  expect(queued.map((x) => [x.state, x.lines, x.drop, line(x).split("  ")[1]])).toEqual([["ready", [], [], "READY"], ["ready", [], [], "READY"]]);
  // After the landing, a stale line is one to take out, and the head is ready once the lines are right.
  const [, stale] = await stack(git, passes, [q[0], told(second, "Stacked on: #1")], landed), [, front] = await stack(git, passes, [q[0], told(second, after[1].lines[0])], landed);
  expect([stale.state, stale.lines, stale.drop, front.state, front.lines, front.drop, line(front).split("  ")[1]]).toEqual(["joined", after[1].lines, ["Stacked on: #1"], "ready", [], [], "READY"]);
  // A line for an older main is stale too.
  const [, old] = await stack(git, passes, [q[0], told(second, `Caught up with main: ${r.main.slice(0, 12)}`)], landed);
  expect([old.state, old.lines, old.drop]).toEqual(["joined", after[1].lines, [`Caught up with main: ${r.main.slice(0, 12)}`]]);
  // Listed without the change ahead, no stacked push of this run is on it: its Stacked on line refuses it.
  const [unseen] = await stack(git, passes, [told(second, "Stacked on: #1")], landed);
  expect([unseen.state, unseen.why]).toEqual(["refused", expect.stringContaining('its description says "Stacked on: #1" and no stacked push of this run is on its head')]);
  // Had the first dropped out instead, the second is stranded and says so.
  const [alone] = await stack(git, passes, [second], r.main);
  expect([alone.state, alone.why]).toEqual(["refused", `its head has ${rows[1].head.slice(0, 12)} since the reviewed head, not one of this tool's own merges (its second parent isn't the one it names)`]);
}, T);

test("a push publishes only the branch: no tag, though push.followTags is on", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })];
  sh(r.dir, "config", "push.followTags", "true");
  sh(r.dir, "tag", "-a", "-m", "not for publishing", "v-local", q[1].reviewed);
  const rows = await stack(r.git, passes, q, r.main), done = await push(r.git, rows);
  expect(done).toContain(`2: pushed ${rows[1].head}`);
  expect(r.refs()).toContain(`refs/heads/claude/c2 ${rows[1].head}`);
  expect(r.refs()).not.toContain("refs/tags/");
}, T);

test("a branch rewound to an ancestor of the head judged stops the run", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })];
  const rows = await stack(r.git, passes, q, r.main);
  sh(r.dir, "push", "--quiet", "--force", "origin", `${r.main}:refs/heads/claude/c2`);   // someone put it back
  const done = await push(r.git, rows);
  expect(done[done.length - 1]).toContain("2: the push was refused");
  expect(r.refs()).toContain(`refs/heads/claude/c2 ${r.main}`);
}, T);

test("a head that doesn't descend from the branch head judged is refused before any push", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" }), r.change({ "cain/c.txt": "c\n" })], sent: string[][] = [];
  const git: typeof r.git = async (args, o) => { if (args[0] === "push") sent.push(args); return r.git(args, o); };
  const rows = await stack(git, passes, q, r.main), before = r.refs();
  rows[1] = { ...rows[1], head: q[2].reviewed };              // not on claude/c2's head: a push would drop its commit
  const done = await push(git, rows);
  expect(done).toEqual(["1: already there", `2: refused, ${q[2].reviewed} doesn't descend from the branch head judged (${q[1].reviewed}), so the run stops`]);
  expect([sent, r.refs()]).toEqual([[], before]);
}, T);

test("a catch-up merge made by hand is taken when it is the one the tool would make, and refused with any edit of its own", async () => {
  const r = repo(), e = r.change({ "cain/a.txt": "a\n" });
  r.put({ "notes.md": "moved on\n" });
  const main = r.commit("main moves");
  sh(r.dir, "checkout", "--quiet", e.pull.branch);
  sh(r.dir, "merge", "--quiet", "--no-edit", "-m", "Merge branch 'main'", "main");
  const head = sh(r.dir, "rev-parse", "HEAD");
  sh(r.dir, "checkout", "--quiet", "main");
  expect((await onlyMain({ git: r.git }, e.reviewed, head, main)).result).toBe("yes");
  const [row] = await stack(r.git, passes, [again(e, { head })], main);
  expect([row.state, row.head, row.lines]).toEqual(["ready", head, []]);
  sh(r.dir, "checkout", "--quiet", "--detach", head);
  r.put({ "cain/new.txt": "slipped in\n" });
  sh(r.dir, "add", "-A");
  sh(r.dir, "commit", "--quiet", "--amend", "--no-edit");
  const edited = sh(r.dir, "rev-parse", "HEAD");
  sh(r.dir, "checkout", "--quiet", "main");
  const [no] = await stack(r.git, passes, [again(e, { head: edited })], main);
  expect([no.state, no.why]).toEqual(["refused", `its head has ${edited.slice(0, 12)} since the reviewed head, not one of this tool's own merges (its files aren't the merge of its parents)`]);
}, T);

test("a merge is the tool's own only by its parents and its tree, never by its message alone", async () => {
  const r = repo(), e = r.change({ "cain/a.txt": "a\n" });
  r.put({ "notes.md": "moved on\n" });
  const main = r.commit("main moves");
  const [row] = await stack(r.git, passes, [e], main);
  expect(await onlyOwn(r.git, e.reviewed, row.head, main)).toEqual({ why: "", stacked: false, seconds: [main] });   // the tool's own merge is taken
  const tree = sh(r.dir, "rev-parse", `${row.head}^{tree}`), other = sh(r.dir, "rev-parse", `${main}^{tree}`);
  const fake = (t: string, second: string) => sh(r.dir, "commit-tree", t, "-p", e.reviewed, "-p", second, "-m", "Catch up with main");
  // Its title, but a tree that isn't the merge of its parents.
  expect((await onlyOwn(r.git, e.reviewed, fake(other, main), main)).why).toContain("its files aren't the merge of its parents");
  // Its title and its tree, but a second parent that isn't main.
  sh(r.dir, "checkout", "--quiet", "-b", "side", main);
  r.put({ "side.txt": "s\n" });
  const side = r.commit("side");
  sh(r.dir, "checkout", "--quiet", "main");
  expect((await onlyOwn(r.git, e.reviewed, fake(tree, side), main)).why).toContain("its second parent isn't the one it names");
  // Named after a change ahead: only that change's heads in this run.
  const named = sh(r.dir, "commit-tree", tree, "-p", e.reviewed, "-p", main, "-m", "Catch up with pull request 7, ahead of it in the queue");
  expect((await onlyOwn(r.git, e.reviewed, named, r.main, new Map([[7, [side]]]))).why).toContain("second parent");
  expect(await onlyOwn(r.git, e.reviewed, named, r.main, new Map([[7, [main]]]))).toEqual({ why: "", stacked: true, seconds: [main] });   // a stacked push
  // A merge of main is never a stacked push, though its second parent is a head of the change ahead.
  expect(await onlyOwn(r.git, e.reviewed, row.head, main, new Map([[7, [main]]]))).toEqual({ why: "", stacked: false, seconds: [main] });
}, T);

test("a list entry that is a stacked head sent back as reviewed is refused, and the rest go on", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })];
  const rows = await stack(r.git, passes, q, r.main);
  // Its merge rewritten away: only the description still says it was stacked.
  const marked = sh(r.dir, "commit-tree", `${q[1].reviewed}^{tree}`, "-p", q[1].reviewed, "-m", "Round 2"), body = `${BODY}\nStacked on: #1\n`;
  const sent = [{ ...q[1], reviewed: rows[1].head, pull: { ...q[1].pull, head: rows[1].head } }, again(q[1], { number: 3, head: marked }), { ...q[1], reviewed: marked, pull: { ...q[1].pull, number: 4, head: marked, body } }, q[0]];
  const after = await stack(r.git, passes, sent, r.main);
  expect(after.map((x) => [x.state, x.why.slice(0, 31)])).toEqual([["refused", "the reviewed head carries " + rows[1].head.slice(0, 5)], ["refused", "its head has " + marked.slice(0, 12) + " since"],
    ["refused", 'its description says "Stacked o'], ["ready", "next to land"]]);
}, T);

test("a stacked head sent back as reviewed and caught up with main by hand is still refused: only a stacked push of this run clears its Stacked on line", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })];
  const rows = await stack(r.git, passes, q, r.main);
  // The stacked head, its merge rewritten away: one commit on its reviewed head that holds the change ahead too.
  const marked = sh(r.dir, "commit-tree", `${rows[1].head}^{tree}`, "-p", q[1].reviewed, "-m", "Round 2");
  r.put({ "notes.md": "moved on\n" });
  const main = r.commit("main moves");
  sh(r.dir, "checkout", "--quiet", "--detach", marked);
  sh(r.dir, "merge", "--quiet", "--no-edit", "-m", "Merge branch 'main'", main);   // a builder's catch-up by hand
  const hand = sh(r.dir, "rev-parse", "HEAD");
  sh(r.dir, "checkout", "--quiet", "main");
  const sent: Entry = { reviewed: marked, pull: { ...q[1].pull, head: hand, body: `${BODY}\nStacked on: #1\n` } };
  const why = 'its description says "Stacked on: #1" and no stacked push of this run is on its head since the reviewed one';
  for (const list of [[sent], [q[0], sent]]) {
    const out = await stack(r.git, passes, list, main), row = out[out.length - 1];
    expect([row.state, row.why.slice(0, why.length), row.head]).toEqual(["refused", why, ""]);
  }
}, T);

test("Caught up with main is asked by the head's structure: a hand merge of main on a stacked push still asks it", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })];
  const rows = await stack(r.git, passes, q, r.main), stacked = rows[1].head;
  sh(r.dir, "merge", "--quiet", "--ff-only", q[0].reviewed);                      // the first lands as it is
  r.put({ "notes.md": "moved on\n" });
  const main = r.commit("another landing");
  sh(r.dir, "checkout", "--quiet", "--detach", stacked);
  sh(r.dir, "merge", "--quiet", "--no-edit", "-m", "Merge branch 'main'", main);   // a builder's catch-up by hand
  const hand = sh(r.dir, "rev-parse", "HEAD");
  sh(r.dir, "checkout", "--quiet", "main");
  const second = again(q[1], { head: hand, body: `${BODY}\nStacked on: #1\n` }), want = `Caught up with main: ${main.slice(0, 12)}`;
  const [, row] = await stack(r.git, passes, [q[0], second], main);
  expect([row.state, row.head, row.lines, row.drop]).toEqual(["joined", hand, [want], ["Stacked on: #1"]]);
  const [, done] = await stack(r.git, passes, [q[0], again(second, { body: `${BODY}\n${want}\n` })], main);
  expect([done.state, done.lines, done.drop, line(done).split("  ")[1]]).toEqual(["ready", [], [], "READY"]);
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
  const ask = `Changelog: Cain 1.0.1 ${"b".repeat(12)}`;
  const check: Check = (_, head, body) => (head === q[2].reviewed ? ["the pr check says no"] : head === q[1].reviewed && !body.includes(ask) ? [`add the line "${ask}"`] : []);
  // The second is joined, not ready, on main alone (a line to go): it still joins, so it is paired, not left apart.
  const [alone] = await stack(r.git, check, [q[1]], r.main);
  expect([alone.state, alone.lines, line(alone).split("  ")[1]]).toEqual(["joined", [ask], "JOINED, NOT READY UNTIL ITS DESCRIPTION LINES ARE RIGHT"]);
  const p = await pairs(r.git, check, [q[0], q[1], q[2], again(q[3], { draft: true })], r.main);
  expect(p.apart.map((x) => [x.pull.number, x.state, x.why])).toEqual([[3, "refused", "the pr check says no"], [4, "left out", "it is a draft"]]);
  expect(p.pairs).toEqual([[1, 2, ""]]);
  expect(joins(alone) && !joins(p.apart[0])).toBe(true);
}, T);

test("main's landings, a report: each pull request's own head, and whether five were seen", async () => {
  const r = repo(), e = r.change({ "cain/a.txt": "a\n" }), five = (head: string) => [1, 2, 3, 4, 5].map((number) => ({ number, head }));
  expect(await landsWhole(r.git, five(r.main), r.main)).toBe("each of the 5 sampled is its pull request's own head");
  expect(await landsWhole(r.git, [...five(r.main).slice(0, 4), { number: 8, head: e.reviewed }], r.main)).toBe("landings 8 aren't their own heads (squashed or rebased?)");
  expect(await landsWhole(r.git, [{ number: 9, head: "f".repeat(40) }], r.main)).toBe("only 1 merged pull request seen, not enough evidence of how they land; landings 9 aren't their own heads (squashed or rebased?)");
  expect(await landsWhole(r.git, [], r.main)).toContain("only 0 merged pull requests seen");
}, T);

test("one repository: origin's one push URL and gh's repository agree", async () => {
  const r = repo();
  expect(["https://github.com/O/r.git", "https://x@github.com/O/r", "git@github.com:O/r.git", "ssh://git@github.com/O/r.git", "https://gitlab.com/O/r", "/tmp/o/r.git"].map(repoOf))
    .toEqual(["O/r", "O/r", "O/r", "O/r", null, null]);
  sh(r.dir, "remote", "set-url", "origin", "https://github.com/o/r.git");
  expect(await oneRepo(r.git, "https://github.com/O/R\n")).toBe("O/R");
  await expect(oneRepo(r.git, "https://github.com/o/other")).rejects.toThrow("origin is o/r, but gh's repository is o/other");
  // The same owner and name on another host, either side, is refused.
  for (const ghUrl of ["https://ghe.example.com/o/r", "o/r", "https://github.com.example.com/o/r"]) await expect(oneRepo(r.git, ghUrl)).rejects.toThrow("gh's repository isn't on github.com");
  for (const url of ["https://gitlab.com/o/r.git", "git@ghe.example.com:o/r.git"]) {
    sh(r.dir, "remote", "set-url", "--push", "origin", url);
    await expect(oneRepo(r.git, "https://github.com/o/r")).rejects.toThrow("origin isn't a github.com repository");
  }
  sh(r.dir, "config", "--unset-all", "remote.origin.pushurl");
  sh(r.dir, "config", "--add", "remote.origin.pushurl", "https://github.com/o/r.git");
  sh(r.dir, "config", "--add", "remote.origin.pushurl", "https://github.com/o/fork.git");
  await expect(oneRepo(r.git, "https://github.com/o/r")).rejects.toThrow("origin has 2 push URLs");
  sh(r.dir, "config", "--unset-all", "remote.origin.pushurl");
  sh(r.dir, "config", "remote.origin.pushurl", "https://github.com/o/fork.git");
  await expect(oneRepo(r.git, "https://github.com/o/r")).rejects.toThrow("origin is o/fork");
  // insteadOf counts: the effective URL is the one judged.
  sh(r.dir, "config", "--unset-all", "remote.origin.pushurl");
  sh(r.dir, "config", "url.https://github.com/o/fork.git.pushInsteadOf", "https://github.com/o/r.git");
  await expect(oneRepo(r.git, "https://github.com/o/r")).rejects.toThrow("origin is o/fork");
}, T);

test("the list: one line a change, no pull request and no reviewed head twice", () => {
  const sha = "a".repeat(40), other = "b".repeat(40);
  expect(readList(`# order\n12 ${sha}  # first\n\n`)).toEqual([{ pr: 12, reviewed: sha }]);
  expect(() => readList("12 abc123")).toThrow("reviewed head");
  expect(() => readList(`12 ${sha}\n12 ${other}\n`)).toThrow("pull request 12 is on the list twice");
  expect(() => readList(`12 ${sha}\n13 ${sha}\n`)).toThrow(`reviewed head ${sha} is on the list twice`);
});

test("the description's lines: printed, never written; a line of another shape refuses its row alone", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" }), r.change({ "cain/c.txt": "c\n" })], good = `Changelog: Cain 1.0.1 ${"a".repeat(12)}`;
  const check: Check = (base, _, body) => {
    const want = base === r.main ? good : "Changelog: Cain soon";
    return body.split("\n").includes(want) ? [] : [`The description isn't for this round of changes: add the line "${want}" (it changes when the CHANGELOG does).`];
  };
  const rows = await stack(r.git, check, [q[0], q[1]], r.main);
  expect(rows.map((x) => [x.state, x.lines])).toEqual([["joined", [good]], ["refused", []]]);   // joined, not ready: a line to go
  expect(rows[1].why).toBe('main\'s check asks for a line not of the shape "Changelog: <App> <version> <12 hex>": "Changelog: Cain soon"');
  expect(rows.map((x) => x.pull.body)).toEqual([BODY, BODY]);
  // Asked for any other line, a row is refused in the check's own words, not for that line's shape.
  const other = 'The description names no parent: add the line "Stacked on: #7".';
  const [row] = await stack(r.git, () => [other], [q[2]], r.main);
  expect([row.state, row.why, row.lines]).toEqual(["refused", other, []]);
}, T);

// cli() end to end: gh stubbed on PATH, origin a github.com address reached through a stand-in ssh.
test.skipIf(process.platform === "win32")("cli: github.com only, a dry run that moves nothing, then --push that writes no description", async () => {
  const r = repo(), q = [r.change({ "cain/a.txt": "a\n" }), r.change({ "cain/b.txt": "b\n" })], bin = temp(), state = join(bin, "state.json");
  sh(r.dir, "remote", "set-url", "origin", "git@github.com:o/r.git");
  writeFileSync(join(bin, "ssh.sh"), `for a; do last=$a; done\ncd "$FAKE_ROOT" && eval "git \${last#git-}"\n`);
  writeFileSync(join(bin, "gh.ts"), GH_STUB);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "gh.ts")}" "$@"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  const rest = (e: Entry) => ({ head: { ref: e.pull.branch, sha: e.pull.head, repo: { full_name: "o/r" } }, base: { ref: "main", repo: { full_name: "o/r" } }, body: BODY, state: "open", draft: false });
  // Landings: a page of 100 closed pull requests none merged, then one merged (fewer than five: said so).
  const save = (o: { merged?: string; url?: string; squash?: boolean } = {}) => writeFileSync(state, JSON.stringify({ url: o.url ?? "https://github.com/o/r", calls: [],
    settings: { allow_squash_merge: o.squash ?? false, allow_rebase_merge: false, allow_merge_commit: true },
    pulls: Object.fromEntries(q.map((e) => [e.pull.number, rest(e)])),
    pages: [Array.from({ length: 100 }, (_, i) => ({ number: 200 + i, merged_at: null, head: { sha: "f".repeat(40) } })),
      [{ number: 90, merged_at: "2026-12-01T00:00:00Z", head: { sha: o.merged ?? r.main } }]] }));
  const list = join(bin, "list.txt");
  writeFileSync(list, q.map((e) => `${e.pull.number} ${e.reviewed}`).join("\n"));
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, GIT_SSH_COMMAND: `sh ${join(bin, "ssh.sh")}`, GIT_SSH_VARIANT: "simple", GH_HOST: "",
    FAKE_ROOT: r.root, GH_STATE: state, GITHUB_ACTIONS: "true", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_COUNT: "0" };
  const go = async (flags: string[], more: Record<string, string> = {}) => {
    const out: string[] = [];
    const code = await cli([list, ...flags], { dir: r.dir, env: { ...env, ...more }, print: (s) => out.push(s) }).catch((e) => `threw: ${e.message}`);
    return { code, out: out.join("\n") };
  };
  const seen = () => JSON.parse(readFileSync(state, "utf8"));
  const before = r.refs();

  save();
  const dry = await go([]);
  expect(dry.out).toMatch(/^o\/r main [0-9a-f]{40}\n1 {2}READY .*\n2 {2}JOINED, NOT READY UNTIL IT IS PUSHED AND ITS DESCRIPTION LINES ARE RIGHT /);
  expect(dry.out).toContain(`\n2 description line: Stacked on: #1\n1 ready, 1 joined but not ready yet (a push or description lines to go), 0 not joined.\nDry run: nothing was pushed.`);
  expect([dry.code, r.refs()]).toEqual([0, before]);
  const both = await go(["--pairs"]);   // the second joins alone and in the pair, though neither time ready
  expect(both.out).toContain("\n1 of 1 pairs join in list order, by the queue's own checks: 1+2\nDry run: nothing was pushed.");
  expect(both.out).not.toContain("left apart");

  // Not github.com: gh's repository on another host, or GH_HOST set at all.
  save({ url: "https://ghe.example.com/o/r" });
  expect(await go(["--push"])).toEqual({ code: "threw: gh's repository isn't on github.com", out: "" });
  save();
  expect(await go(["--push"], { GH_HOST: "ghe.example.com" })).toEqual({ code: "threw: GH_HOST is set: this tool works on github.com only, so unset it", out: "" });
  expect(seen().calls).toEqual([]);
  expect(r.refs()).toBe(before);

  save({ squash: true });   // the repository allows squash merging
  const squash = await go(["--push"]);
  expect([squash.code, squash.out.split("\n").pop(), r.refs()]).toEqual([1, "Nothing pushed: o/r allows squash or rebase merging, and this queue needs each head to land as it is.", before]);

  save({ merged: q[0].reviewed });   // a landing that isn't its own head in main: reported, not a gate
  const pushed = await go(["--push"]);
  expect(pushed.code).toBe(0);
  expect(pushed.out).toContain("Landings, a sample from the pull requests changed last (a report): only 1 merged pull request seen, not enough evidence of how they land; landings 90 aren't their own heads (squashed or rebased?).\n1: already there\n2: pushed ");
  const s = seen(), c2 = sh(r.origin, "rev-parse", "claude/c2");
  expect(pushed.out).toContain(`2: pushed ${c2}`);
  expect(sh(r.origin, "log", "-1", "--format=%P %s", c2)).toBe(`${q[1].reviewed} ${q[0].reviewed} Catch up with pull request 1, ahead of it in the queue`);
  expect([s.pulls[1].body, s.pulls[2].body]).toEqual([BODY, BODY]);
  const calls: string[][] = s.calls;
  expect(calls[0]).toEqual(["repo", "view", "--json", "url", "--jq", ".url"]);
  for (const c of calls.slice(1)) expect(c.slice(0, 4)).toEqual(["api", "--hostname", "github.com", c[3]]);
  for (const c of calls.slice(1)) expect(/^repos\/o\/r(\/|$)/.test(c[3])).toBe(true);
  expect(calls.filter((c) => c.some((a) => /^-X$|^--method$|PATCH|POST|--input|^-f$|^-F$/.test(a))).length).toBe(0);
  expect(calls.filter((c) => c[3].includes("state=closed")).map((c) => /[?&]page=(\d+)/.exec(c[3])?.[1])).toEqual(["1", "2"]);
}, T);

// gh, as far as cli() uses it: the state file holds the repository, its settings, the pull requests and the landings.
const GH_STUB = `import { readFileSync, writeFileSync } from "node:fs";
const file = process.env.GH_STATE, s = JSON.parse(readFileSync(file, "utf8")), a = process.argv.slice(2);
s.calls.push(a);
const done = (out) => { writeFileSync(file, JSON.stringify(s)); if (out !== undefined) process.stdout.write(out); process.exit(0); };
if (a[0] === "repo" && a[1] === "view") done(s.url + "\\n");
const path = a.find((x) => x.startsWith("repos/")), n = /\\/pulls\\/(\\d+)$/.exec(path ?? "")?.[1];
if (a[0] === "api" && path === "repos/o/r") done(JSON.stringify(s.settings));
if (a[0] === "api" && n && !a.includes("-X")) done(JSON.stringify(s.pulls[n]));
if (a[0] === "api" && /\\/pulls\\?state=closed/.test(path)) done(JSON.stringify(s.pages[Number(/[?&]page=(\\d+)/.exec(path)[1]) - 1] ?? []));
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
  expect(rows.map((x) => [x.state, x.why.includes("one step up")])).toEqual([["joined", false], ["joined", false], ["refused", true]]);
  expect(rows[0].lines).toEqual([expect.stringMatching(/^Changelog: Cain 1\.0\.1 [0-9a-f]{12}$/)]);   // joined, not ready, until it is in
  expect(rows[1].lines).toEqual([expect.stringMatching(/^Changelog: Cain 1\.0\.2 [0-9a-f]{12}$/), "Stacked on: #1"]);
  expect(check(rows[0].head, rows[1].head, BODY).join(" ")).toContain(rows[1].lines[0]);   // the line it asks for is the one printed
  expect(check(rows[0].head, rows[1].head, `${BODY}\n${rows[1].lines.join("\n")}\n`)).toEqual([]);
  expect(check(r.main, rows[1].head, BODY).join(" ")).toContain("one step up");
}, T);

// Prepares the next landings ahead (RELEASING.md, Build step 10): each reviewed change is caught up on the
// one before it in the queue, with its version step and its own CHANGELOG section on top, so the checks of
// all of them run side by side and one landing is followed at once by the next.
//
//   bun cain/tools/ship-queue.ts <list> [--pairs]     say what would happen; nothing leaves this copy
//   bun cain/tools/ship-queue.ts <list> --push        push the ready heads, and set the first one's description
//   bun cain/tools/ship-queue.ts --open [--pairs]     try every open change, at its head as it is (never pushes)
//
// <list>: one change a line, in landing order: "<pull request> <reviewed head, 40 characters>". # starts a
// comment. Run it again after each landing: a landed change is passed over and the next one's turn comes.
//
// What it never does: merge into main, force a push, delete a branch, or touch a checkout (it writes git
// objects only). It holds no judgment of its own on what a review covers: the landing's own rule (onlyMain) and
// main's own check_pr.py judge every head against the one before it. It is stricter in one way: a file the
// review saw that another change also changed is sent back to review, though git joins it cleanly.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { onlyMain, PINNED, PINNED_ENV, type Git } from "../rootfs/opt/cain/link/merge";
import { stepUp, type Kind } from "../rootfs/opt/cain/link/release";

export const DEPTH = 8;                 // the most heads one run pushes: each starts a full set of checks
const SHA = /^[0-9a-f]{40}$/;
const WHO = { GIT_AUTHOR_NAME: "HyndeSyte", GIT_AUTHOR_EMAIL: "HyndeSyte@users.noreply.github.com",
  GIT_COMMITTER_NAME: "HyndeSyte", GIT_COMMITTER_EMAIL: "HyndeSyte@users.noreply.github.com" };

export interface Pull { number: number; title: string; branch: string; base: string; head: string; body: string; open: boolean; draft: boolean; fork: boolean }
export interface Entry { pull: Pull; reviewed: string }
export type GitRun = (args: string[], o?: { env?: Record<string, string>; input?: string }) => Promise<Git>;
// The problems main's check_pr.py finds in head against base, with this description; [] when it passes.
export type Check = (base: string, head: string, body: string) => string[];
export type State = "ready" | "landed" | "conflict" | "review" | "refused" | "left out";
export interface Row { pull: Pull; reviewed: string; state: State; why: string; files: string[]; on: string; head: string; body: string; steps: string[] }

export function gitIn(dir: string): GitRun {
  return async (args, o) => {
    const r = spawnSync("git", ["-C", dir, ...args], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...o?.env }, input: o?.input ?? "",
      encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true });
    let out = r.stdout ?? "";
    // The link runs on Linux and takes only a git folder that starts with "/". On Windows it is the same
    // folder without its drive (its one use, info/attributes, is checked on the real path in stack()).
    if (args.includes("--absolute-git-dir")) out = out.replace(/^[A-Za-z]:(?=\/)/, "");
    return { code: r.status ?? 1, out, err: r.stderr ?? String(r.error ?? "") };
  };
}
const pinned = (git: GitRun, args: string[], o: { env?: Record<string, string>; input?: string } = {}) =>
  git([...PINNED, ...args], { ...o, env: { ...PINNED_ENV, ...o.env } });
async function must(git: GitRun, args: string[], o?: { env?: Record<string, string>; input?: string }): Promise<string> {
  const r = await pinned(git, args, o);
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.err.trim().split("\n")[0]}`);
  return r.out;
}
const isIn = async (git: GitRun, a: string, b: string) => (await pinned(git, ["merge-base", "--is-ancestor", a, b])).code === 0;
const changed = async (git: GitRun, a: string, b: string) =>
  (await must(git, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", a, b])).split("\0").filter(Boolean);

const LINE = { "config.yaml": /^(version: ?"?)(\d+\.\d+\.\d+)("?\r?)$/m, Dockerfile: /^([ \t]*io\.hass\.version=")(\d+\.\d+\.\d+)("[ \t]*\\?\r?)$/m };
const versionOf = (config: string) => LINE["config.yaml"].exec(config)?.[2] ?? null;
const at = (text: string, file: keyof typeof LINE, version: string) => text.replace(LINE[file], (_, a, _v, b) => a + version + b);
const cut = (log: string) => { const i = log.startsWith("## ") ? 0 : log.indexOf("\n## ") + 1; return i || log.startsWith("## ") ? [log.slice(0, i), log.slice(i)] : [log, ""]; };

export type Joined = { head: string; shared: string[]; steps: string[] } | { conflicts: string[] } | { why: string };

// tip (a branch as it is, holding its reviewed head) caught up on `on`: git's own merge, and for an App both
// stepped, the version once more on its two lines and the change's own section on top of the CHANGELOG.
export async function joinOn(git: GitRun, reviewed: string, tip: string, on: string, message: string): Promise<Joined> {
  if (await isIn(git, on, tip)) {
    const seen = new Set(await changed(git, reviewed, tip));
    return { head: tip, steps: [], shared: seen.size ? await sharedFiles(git, reviewed, tip, on) : [] };
  }
  const bases = async (a: string) => (await pinned(git, ["merge-base", "--all", a, on])).out.split("\n").filter(Boolean);
  const [mine, whole] = [await bases(tip), await bases(reviewed)];
  if (mine.length !== 1 || whole.length !== 1) return { why: "it has no single common base with the change before it" };
  const m = await pinned(git, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", `--merge-base=${mine[0]}`, tip, on]);
  const [tree, ...rest] = m.out.split("\0");
  if (m.code > 1 || !SHA.test(tree)) throw new Error(`git merge-tree failed: ${m.err.trim().split("\n")[0]}`);
  const conflicts = new Set(rest.filter(Boolean));
  const book = await bookkeeping(git, whole[0], reviewed, on);
  for (const p of book.files.keys()) conflicts.delete(p);
  for (const p of book.stuck) conflicts.add(p);
  if (conflicts.size) return { conflicts: [...conflicts].sort() };
  if (m.code === 1 && !book.files.size) return { why: "git left a conflict it named no file for" };

  const dir = mkdtempSync(join(tmpdir(), "ship-queue-"));
  try {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    await must(git, ["read-tree", tree], { env });
    for (const [path, text] of book.files) {
      const oid = (await must(git, ["hash-object", "-w", "--no-filters", "--stdin"], { input: text })).trim();
      await must(git, ["update-index", "--add", "--cacheinfo", `100644,${oid},${path}`], { env });
    }
    const final = (await must(git, ["write-tree"], { env })).trim();
    const head = (await must(git, ["commit-tree", final, "-p", tip, "-p", on, "-m", message], { env: WHO })).trim();
    return { head, steps: book.steps, shared: await sharedFiles(git, reviewed, head, on) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// The Apps both the change and `on` stepped since their base: each one's three files as they must be, and
// the files that can't be joined that way.
async function bookkeeping(git: GitRun, base: string, r: string, on: string): Promise<{ files: Map<string, string>; stuck: string[]; steps: string[] }> {
  const files = new Map<string, string>(), stuck: string[] = [], steps: string[] = [];
  const three = async (path: string) => {
    const out: string[] = [];
    for (const c of [base, r, on]) {
      const g = await pinned(git, ["cat-file", "blob", `${c}:${path}`]);
      if (g.code !== 0) return null;
      out.push(g.out);
    }
    return out;
  };
  for (const cfg of (await changed(git, base, r)).filter((p) => /^[^/]+\/config\.yaml$/.test(p))) {
    const app = cfg.split("/")[0], texts = await three(cfg);
    const [vb, vr, vn] = (texts ?? []).map(versionOf);
    if (!vb || !vr || !vn || vr === vb || vn === vb) continue;            // only one side stepped: git's own merge has it
    const kind = (["patch", "minor", "major"] as Kind[]).find((k) => stepUp(vb, k) === vr);
    if (!kind) { stuck.push(cfg); continue; }
    const next = stepUp(vn, kind);
    for (const file of ["config.yaml", "Dockerfile"] as const) {
      const t = file === "config.yaml" ? texts : await three(`${app}/${file}`);
      const merged = t && (await threeWay(git, t.map((x) => at(x, file, next))));
      if (merged == null) stuck.push(`${app}/${file}`); else files.set(`${app}/${file}`, merged);
    }
    const log = await three(`${app}/CHANGELOG.md`);
    const [b, mine, main] = (log ?? ["", "", ""]).map(cut);
    const own = mine[1].slice(0, mine[1].length - b[1].length), heading = `## ${vr}`;
    if (!log || !b[1] || !main[1] || mine[0] !== b[0] || own + b[1] !== mine[1] || !/^\r?\n/.test(own.slice(heading.length)) || !own.startsWith(heading))
      stuck.push(`${app}/CHANGELOG.md`);
    else files.set(`${app}/CHANGELOG.md`, `${main[0]}## ${next}${own.slice(heading.length)}${main[1]}`);
    steps.push(`${app} ${next}`);
  }
  return { files, stuck, steps };
}
async function threeWay(git: GitRun, [b, r, n]: string[]): Promise<string | null> {
  const dir = mkdtempSync(join(tmpdir(), "ship-queue-"));
  try {
    const [pb, pr, pn] = ["base", "ours", "theirs"].map((x) => join(dir, x));
    writeFileSync(pb, b); writeFileSync(pr, r); writeFileSync(pn, n);
    const g = await pinned(git, ["merge-file", "-p", "-q", pr, pb, pn]);
    return g.code === 0 ? g.out : null;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// The files the review saw that aren't as it saw them, but for a version line and the CHANGELOG (whose own
// section onlyMain holds to the letter).
async function sharedFiles(git: GitRun, r: string, head: string, on: string): Promise<string[]> {
  const base = (await must(git, ["merge-base", r, on])).trim();
  // A reviewed head that holds `on` already has it as its base: then what the review saw is all since then.
  const now = new Set(await changed(git, r, head)), out: string[] = [];
  for (const p of (await changed(git, base, r)).filter((x) => now.has(x))) {
    const file = /^[^/]+\/(config\.yaml|Dockerfile|CHANGELOG\.md)$/.exec(p)?.[1];
    if (file === "CHANGELOG.md") continue;
    if (file) {
      const [a, b] = await Promise.all([r, head].map(async (c) => (await pinned(git, ["cat-file", "blob", `${c}:${p}`])).out));
      if (at(a, file as keyof typeof LINE, "0.0.0") === at(b, file as keyof typeof LINE, "0.0.0")) continue;
    }
    out.push(p);
  }
  return out;
}

const FRONT = "Caught up with main: ";
// The description with these lines, each in place of the one it follows (the same App's round line, the last
// main), or at the end.
export function withLines(body: string, lines: string[]): string {
  const out = body.replace(/\r\n/g, "\n").trimEnd().split("\n");
  for (const l of lines) {
    const kind = l.startsWith(FRONT) ? FRONT : `${l.split(" ").slice(0, 2).join(" ")} `;
    const i = out.findIndex((x) => x.trim().startsWith(kind));
    if (i >= 0) out[i] = l; else out.push(...(/^(Changelog|Caught up with main): /.test(out[out.length - 1]) ? [l] : ["", l]));
  }
  return out.join("\n") + "\n";
}

export async function stack(git: GitRun, check: Check, queue: Entry[], main: string): Promise<Row[]> {
  const own = (await must(git, ["rev-parse", "--git-path", "info/attributes"])).trim();
  const top = (await must(git, ["rev-parse", "--show-toplevel"])).trim();
  if (existsSync(resolve(top, own))) throw new Error("this copy has an attributes file of its own (info/attributes), so its merges can't be trusted");
  const rows: Row[] = [];
  let on = main, before = "main";
  for (const { pull, reviewed } of queue) {
    const row: Row = { pull, reviewed, state: "left out", why: "", files: [], on, head: "", body: pull.body, steps: [] };
    rows.push(row);
    const say = (state: State, why: string, files: string[] = []) => { row.state = state; row.why = why; row.files = files; };
    if (pull.fork || pull.branch === "main" || pull.branch === pull.base) { say("left out", "its branch isn't one this tool may push to"); continue; }
    if (SHA.test(pull.head) && (await isIn(git, pull.head, main))) { say("landed", "it is in main already"); continue; }
    if (!pull.open) { say("left out", "it is closed"); continue; }
    if (pull.draft) { say("left out", "it is a draft"); continue; }
    if (pull.base !== "main") { say("left out", `it stands on ${pull.base}, not on main`); continue; }
    if (!(await isIn(git, reviewed, pull.head))) { say("review", "the reviewed head isn't in its branch"); continue; }
    const j = await joinOn(git, reviewed, pull.head, on, on === main ? "Catch up with main" : `Catch up with main and pull request ${before}, ahead of it in the queue`);
    if ("why" in j) { say("conflict", j.why); continue; }
    if ("conflicts" in j) { say("conflict", `it conflicts with ${before === "main" ? "main" : "main or a change ahead of it"}`, j.conflicts); continue; }
    row.head = j.head; row.steps = j.steps;
    const said = await onlyMain({ git }, reviewed, j.head, on);
    if (said.result !== "yes") { say(said.result === "no" ? "review" : "refused", said.why); continue; }
    if (j.shared.length) { say("review", "files its review saw were changed by main or a change ahead of it", j.shared); continue; }
    let problems = check(on, j.head, row.body);
    const lines = problems.map((p) => /add the line "(Changelog: [^"]+)"/.exec(p)?.[1]).filter((x): x is string => !!x);
    if (lines.length) { row.body = withLines(row.body, lines); problems = check(on, j.head, row.body); }
    if (problems.length) { say("refused", problems.join(" ")); continue; }
    if (on === main) row.body = withLines(row.body, [FRONT + main.slice(0, 12)]);
    say("ready", on === main ? "next to land" : `lands after pull request ${before}`);
    on = j.head; before = String(pull.number);
  }
  return rows;
}

// Pushes what is ready, first to last: ordinary pushes, so a branch that moved meanwhile is refused by GitHub
// and the run stops there. Only the first one's description is written: that edit runs its pr check again
// against main as it is now; the others' turn comes at the next run.
export async function push(git: GitRun, remote: string, rows: Row[], describe: (pr: number, body: string) => void): Promise<string[]> {
  const done: string[] = [], ready = rows.filter((r) => r.state === "ready");
  for (const [i, r] of ready.slice(0, DEPTH).entries()) {
    if (r.head !== r.pull.head) {
      const p = await git(["push", remote, `${r.head}:refs/heads/${r.pull.branch}`]);
      if (p.code !== 0) { done.push(`${r.pull.number}: the push was refused, so the run stops here (${p.err.trim().split("\n").slice(-3).join(" ")})`); return done; }
      done.push(`${r.pull.number}: pushed ${r.head}`);
    } else done.push(`${r.pull.number}: already there`);
    if (i === 0 && r.body !== r.pull.body.replace(/\r\n/g, "\n")) { describe(r.pull.number, r.body); done.push(`${r.pull.number}: description set, so its pr check runs again`); }
  }
  if (ready.length > DEPTH) done.push(`${ready.length - DEPTH} more are ready; run again after the next landing (at most ${DEPTH} at once)`);
  return done;
}

export function readList(text: string): { pr: number; reviewed: string }[] {
  const out = text.split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim()).filter(Boolean).map((l) => {
    const m = /^(\d+)\s+([0-9a-f]{40})$/.exec(l);
    if (!m) throw new Error(`the list has a line that isn't "<pull request> <reviewed head, 40 characters>": ${l}`);
    return { pr: Number(m[1]), reviewed: m[2] };
  });
  if (new Set(out.map((x) => x.pr)).size !== out.length) throw new Error("the list names a pull request twice");
  return out;
}

// Which pairs join: each change that joins main by itself, the later one of the list put on the earlier.
export async function pairs(git: GitRun, queue: Entry[], main: string): Promise<{ a: number; b: number; files: string[]; conflict: boolean }[]> {
  const alone: { e: Entry; head: string }[] = [], out: { a: number; b: number; files: string[]; conflict: boolean }[] = [];
  for (const e of queue) {
    const j = await joinOn(git, e.reviewed, e.pull.head, main, "a try");
    if ("head" in j) alone.push({ e, head: j.head });
  }
  for (const [i, a] of alone.entries()) for (const b of alone.slice(i + 1)) {
    const j = await joinOn(git, b.e.reviewed, b.e.pull.head, a.head, "a try");
    out.push({ a: a.e.pull.number, b: b.e.pull.number, conflict: !("head" in j), files: "head" in j ? j.shared : "conflicts" in j ? j.conflicts : [j.why] });
  }
  return out;
}

const WORDS: Record<State, string> = { ready: "READY", landed: "LANDED", conflict: "CONFLICT", review: "NEEDS REVIEW AGAIN", refused: "REFUSED", "left out": "LEFT OUT" };
export const line = (r: Row) => `${r.pull.number}  ${WORDS[r.state]}  ${[r.why, r.files.join(", "), r.steps.join(", "), r.state === "ready" ? r.head : ""].filter(Boolean).join(" | ")}`;

async function cli(argv: string[]): Promise<number> {
  const flags = argv.filter((a) => a.startsWith("--")), files = argv.filter((a) => !a.startsWith("--"));
  const open = flags.includes("--open"), send = flags.includes("--push");
  if (flags.some((f) => !["--open", "--push", "--pairs"].includes(f)) || files.length !== (open ? 0 : 1) || (open && send)) {
    console.error("usage: ship-queue.ts <list> [--push] [--pairs], or ship-queue.ts --open [--pairs]");
    return 2;
  }
  const dir = resolve(import.meta.dir, "../.."), git = gitIn(dir), remote = "origin";
  const run = (cmd: string, args: string[], input = "") => spawnSync(cmd, args, { cwd: dir, input, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true });
  const gh = (args: string[], input?: string) => {
    const r = run("gh", args, input);
    if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${(r.stderr ?? "").trim().split("\n")[0]}`);
    return r.stdout;
  };
  const FIELDS = "number,title,headRefName,headRefOid,baseRefName,body,isDraft,isCrossRepository,state";
  const pull = (p: any): Pull => ({ number: p.number, title: p.title, branch: p.headRefName, base: p.baseRefName, head: p.headRefOid, body: p.body ?? "",
    open: p.state === "OPEN", draft: p.isDraft, fork: p.isCrossRepository });
  const queue: Entry[] = open
    ? JSON.parse(gh(["pr", "list", "--state", "open", "--limit", "200", "--json", FIELDS])).map(pull)
      .filter((p: Pull) => !p.draft && !p.fork && p.base === "main").sort((a: Pull, b: Pull) => a.number - b.number).map((p: Pull) => ({ pull: p, reviewed: p.head }))
    : readList(readFileSync(files[0], "utf8")).map((x) => ({ reviewed: x.reviewed, pull: pull(JSON.parse(gh(["pr", "view", String(x.pr), "--json", FIELDS]))) }));
  const got = await git(["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", remote, "+refs/heads/main:refs/remotes/origin/main", ...queue.map((e) => e.pull.head)]);
  if (got.code !== 0) throw new Error(`the fetch failed: ${got.err.trim().split("\n")[0]}`);
  const main = (await must(git, ["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"])).trim();

  const tmp = mkdtempSync(join(tmpdir(), "ship-queue-"));
  try {
    const script = join(tmp, "check_pr.py"), said = join(tmp, "body.md");
    writeFileSync(script, await must(git, ["cat-file", "blob", `${main}:.github/scripts/check_pr.py`]));
    const check: Check = (base, head, body) => {
      writeFileSync(said, body);
      const r = run(process.env.PYTHON || (process.platform === "win32" ? "python" : "python3"), ["-I", "-X", "utf8", script, "--base", base, "--head", head, "--body-file", said]);
      if (r.status === 0) return [];
      const lines = (r.stdout ?? "").split(/\r?\n/).map((l) => l.replace(/^::error::/, "").trim()).filter(Boolean);
      return lines.length ? lines : [`check_pr.py didn't run: ${(r.stderr ?? "").trim().split("\n").pop()}`];
    };
    const rows = await stack(git, check, queue, main);
    console.log(`main ${main}${open ? "\nEvery open change at its head as it is: whether a review covers that head is not checked." : ""}`);
    for (const r of rows) console.log(line(r));
    if (flags.includes("--pairs")) {
      const all = await pairs(git, queue, main);
      for (const p of all.filter((x) => x.files.length)) console.log(`${p.a} then ${p.b}: ${p.conflict ? "CONFLICT" : "same files, needs review again"} | ${p.files.join(", ")}`);
      console.log(`${all.filter((x) => !x.files.length).length} of ${all.length} pairs join cleanly: ${all.filter((x) => !x.files.length).map((x) => `${x.a}+${x.b}`).join(" ")}`);
    }
    if (!send) { console.log("Dry run: nothing was pushed or edited."); return 0; }
    const done = await push(git, remote, rows, (pr, body) => { gh(["api", "-X", "PATCH", `repos/{owner}/{repo}/pulls/${pr}`, "--input", "-"], JSON.stringify({ body })); });
    for (const l of done) console.log(l);
    return done.some((l) => l.includes("refused")) ? 1 : 0;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

if (import.meta.main) cli(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(String(e?.message ?? e)); process.exit(1); });

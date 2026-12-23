// Prepares the next landings ahead (RELEASING.md, Build step 10): each reviewed change caught up on the one
// before it, with its version step, so all their checks run side by side.
//   bun cain/tools/ship-queue.ts <list> [--pairs]    say what would happen; nothing leaves this copy
//   bun cain/tools/ship-queue.ts <list> --push       push the joined heads, each only forward
// <list>: "<pull request> <reviewed head, 40 characters>" a line, in landing order; # starts a comment.
// It never edits a description: it prints the lines each joined head still needs there, and the stale ones to
// take out, for the builder to change once the head is pushed. A row is called ready only when the head it
// would push is the pull request's head now and its description lines are right; until then it is joined.
// It never merges into main, deletes a branch or touches a checkout (it writes git objects only), and a push
// only moves a branch forward from the head it judged. The landing's own rule (onlyMain) and main's
// check_pr.py judge every head against the one before it. It is stricter in one way: a file the review saw
// that another change also changed goes back to review.
// github.com only: gh's repository and origin's one push URL must be the same github.com repository, GH_HOST
// is refused, and every gh api call names github.com and the repository. A list entry is a reviewed head:
// one that carries this tool's own merges beyond main is refused, and so is one whose description says Stacked
// on unless a stacked push of this run (onto a change ahead on the list, landed or not) is on its head. A head
// it takes is its reviewed head plus catch-up merges that are, by parents and tree, the ones this tool makes
// (step 10's by hand too), nothing else.
// The landing it needs: each pull request's own head lands in main as it is, by fast-forward (the link's
// way) or a merge commit, since the next head stands on that exact commit. --push refuses while the
// repository allows squash or rebase merging; a sample of main's landings is reported, not judged.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { onlyMain, PINNED, PINNED_ENV, type Git } from "../rootfs/opt/cain/link/merge";
import { stepUp, type Kind } from "../rootfs/opt/cain/link/release";

const DEPTH = 8;   // the most heads one run pushes: each starts a full set of checks
const SHA = /^[0-9a-f]{40}$/;
const WHO = ["-c", "user.name=HyndeSyte", "-c", "user.email=HyndeSyte@users.noreply.github.com"];

export interface Pull { number: number; branch: string; base: string; head: string; body: string; open: boolean; draft: boolean; fork: boolean }
export interface Entry { pull: Pull; reviewed: string }
type Extra = { env?: Record<string, string>; input?: string };
export type GitRun = (args: string[], o?: Extra) => Promise<Git>;
// What main's check_pr.py finds wrong; [] when it passes.
export type Check = (base: string, head: string, body: string) => string[];
// ready: joined, its head is the pull request's head now and its description lacks nothing and holds no stale
// line. joined: joined the same way, but it waits for a push or a description edit (or both). Both are pushed.
export type State = "ready" | "joined" | "landed" | "conflict" | "review" | "refused" | "left out";
// lines: what the description of a joined head still lacks, each to go on a line of its own. drop: the
// description's Stacked on or Caught up with main lines that don't match this run, to take out.
export interface Row { pull: Pull; state: State; why: string; files: string[]; head: string; lines: string[]; drop: string[]; steps: string[] }
export const joins = (r: Row) => r.state === "ready" || r.state === "joined";

export function gitIn(dir: string, base: NodeJS.ProcessEnv = process.env): GitRun {
  return async (args, o) => {
    const r = spawnSync("git", ["-C", dir, ...args], { env: { ...base, GIT_TERMINAL_PROMPT: "0", ...o?.env }, input: o?.input ?? "",
      encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true });
    let out = r.stdout ?? "";
    // onlyMain takes only a folder that starts with "/", to look for info/attributes: stack() looks itself.
    if (args.includes("--absolute-git-dir")) out = out.replace(/^[A-Za-z]:(?=\/)/, "");
    return { code: r.status ?? 1, out, err: r.stderr ?? String(r.error ?? "") };
  };
}
const pinned = (git: GitRun, args: string[], o: Extra = {}) => git([...PINNED, ...args], { ...o, env: { ...PINNED_ENV, ...o.env } });
async function inTemp<T>(f: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "ship-queue-"));
  try { return await f(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}
async function must(git: GitRun, args: string[], o?: Extra): Promise<string> {
  const r = await pinned(git, args, o);
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.err.trim().split("\n")[0]}`);
  return r.out;
}
const isIn = async (git: GitRun, a: string, b: string) => (await pinned(git, ["merge-base", "--is-ancestor", a, b])).code === 0;
const WALK_MAX = 50;
const OWN = /^Catch up with (main|pull request (\d+), ahead of it in the queue)$/;
const MARK = /^Stacked on: #\d+$/;
const linesOf = (body: string) => body.split("\n").map((l) => l.trim());
// What the walk from the reviewed head to the head found. why: "" when head is reviewed plus only this tool's
// own catch-up merges (each on the first-parent line), else why not. A merge is the tool's own when its second
// parent is in main, or is the change ahead in this run its message names (`ahead`, a pull request's heads, a
// landed one's included), and its tree is exactly the one the tool makes from its two parents. So a Build's own
// catch-up (RELEASING.md, Build step 10) is taken too, whatever its message. stacked: one of them is a stacked
// push, its second parent a head of the change ahead it names; a merge of main alone never is. seconds: the
// second parents of the merges walked.
export interface Own { why: string; stacked: boolean; seconds: string[] }
export async function onlyOwn(git: GitRun, reviewed: string, head: string, main: string, ahead: Map<number, string[]> = new Map()): Promise<Own> {
  const seen: Own = { why: "", stacked: false, seconds: [] };
  for (let c = head, n = 0; c !== reviewed; n++) {
    const [parents, tree, ...message] = (await must(git, ["log", "-1", "--format=%P%n%T%n%B", c])).split("\n");
    const p = parents.split(" ").filter(Boolean), m = OWN.exec(message.join("\n").trim()), not = `its head has ${c.slice(0, 12)} since the reviewed head, not one of this tool's own merges`;
    if (n >= WALK_MAX || p.length !== 2) return { ...seen, why: not };
    const stacked = !!(m?.[2] && ahead.get(Number(m[2]))?.includes(p[1]));
    if (!stacked && !(await isIn(git, p[1], main))) return { ...seen, why: `${not} (its second parent isn't the one it names)` };
    const j = await joinOn(git, reviewed, p[0], p[1], "");
    if (!("head" in j) || j.head === p[0] || (await must(git, ["rev-parse", `${j.head}^{tree}`])).trim() !== tree) return { ...seen, why: `${not} (its files aren't the merge of its parents)` };
    seen.stacked ||= stacked;
    seen.seconds.push(p[1]);
    c = p[0];
  }
  return seen;
}
// "" when the reviewed head has no commit beyond main that carries this tool's own merge titles, else why not.
async function plainReviewed(git: GitRun, { reviewed }: Entry, main: string): Promise<string> {
  const log = (await must(git, ["log", "-z", "--format=%H%n%B", reviewed, "--not", main])).split("\0").filter(Boolean);
  for (const entry of log) {
    const [sha, ...message] = entry.replace(/^\n/, "").split("\n");
    if (message.some((l) => OWN.test(l.trim()))) return `the reviewed head carries ${sha.slice(0, 12)}, one of this tool's own merges: send the change's own reviewed head`;
  }
  return "";
}
const changed = async (git: GitRun, a: string, b: string) =>
  (await must(git, ["diff-tree", "-r", "-z", "--no-renames", "--name-only", a, b])).split("\0").filter(Boolean);

const LINE = { "config.yaml": /^(version: ?"?)(\d+\.\d+\.\d+)("?\r?)$/m, Dockerfile: /^([ \t]*io\.hass\.version=")(\d+\.\d+\.\d+)("[ \t]*\\?\r?)$/m };
type Lined = keyof typeof LINE;
const at = (text: string, file: Lined, version: string) => text.replace(LINE[file], (_, a, _v, b) => a + version + b);
const cut = (log: string) => { const i = log.indexOf("\n## ") + 1; return i ? [log.slice(0, i), log.slice(i)] : [log, ""]; };
// A file at each of these commits, "" where it isn't there.
const blobs = (git: GitRun, commits: string[], path: string) => Promise.all(commits.map(async (c) => {
  const g = await pinned(git, ["cat-file", "blob", `${c}:${path}`]);
  return g.code === 0 ? g.out : "";
}));
const anyHas = async (git: GitRun, commits: string[], path: string) => {
  for (const c of commits) if ((await pinned(git, ["cat-file", "-e", `${c}:${path}`])).code === 0) return true;
  return false;
};

type Joined = { head: string; shared: string[]; steps: string[] } | { conflicts: string[] };

// tip (a branch's head now) caught up on `on`: git's own merge, and step 10's bookkeeping for an App both stepped.
async function joinOn(git: GitRun, reviewed: string, tip: string, on: string, message: string): Promise<Joined> {
  if (await isIn(git, on, tip)) return { head: tip, steps: [], shared: await sharedFiles(git, reviewed, tip, on) };
  const bases = async (a: string) => (await pinned(git, ["merge-base", "--all", a, on])).out.split("\n").filter(Boolean);
  const [mine, whole] = [await bases(tip), await bases(reviewed)];
  if (mine.length !== 1 || whole.length !== 1) return { conflicts: ["no single common base with what it goes on"] };
  const m = await pinned(git, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", `--merge-base=${mine[0]}`, tip, on]);
  const [tree, ...rest] = m.out.split("\0");
  if (m.code > 1 || !SHA.test(tree)) throw new Error(`git merge-tree failed: ${m.err.trim().split("\n")[0]}`);
  const conflicts = new Set(rest.filter(Boolean));
  const book = await bookkeeping(git, whole[0], reviewed, on);
  for (const p of book.files.keys()) conflicts.delete(p);
  for (const p of book.stuck) conflicts.add(p);
  if (conflicts.size) return { conflicts: [...conflicts].sort() };
  if (m.code === 1 && !book.files.size) return { conflicts: ["git named no file"] };

  return inTemp(async (dir) => {
    const env = { GIT_INDEX_FILE: join(dir, "index") };
    await must(git, ["read-tree", tree], { env });
    for (const [path, text] of book.files) {
      const oid = (await must(git, ["hash-object", "-w", "--no-filters", "--stdin"], { input: text })).trim();
      await must(git, ["update-index", "--add", "--cacheinfo", `100644,${oid},${path}`], { env });
    }
    const final = (await must(git, ["write-tree"], { env })).trim();
    const head = (await must(git, [...WHO, "commit-tree", final, "-p", tip, "-p", on, "-m", message])).trim();
    return { head, steps: book.steps, shared: await sharedFiles(git, reviewed, head, on) };
  });
}

// Each App both sides stepped since their base: its three files as they must be, and those that can't be.
async function bookkeeping(git: GitRun, base: string, r: string, on: string): Promise<{ files: Map<string, string>; stuck: string[]; steps: string[] }> {
  const files = new Map<string, string>(), stuck: string[] = [], steps: string[] = [];
  for (const cfg of (await changed(git, base, r)).filter((p) => /^[^/]+\/config\.yaml$/.test(p))) {
    const app = cfg.split("/")[0], all = [base, r, on], texts = await blobs(git, all, cfg);
    const [vb, vr, vn] = texts.map((t) => LINE["config.yaml"].exec(t)?.[2]);
    if (!vb || !vr || !vn || vr === vb || vn === vb) continue;     // only one side stepped: git's merge has it
    const kind = (["patch", "minor", "major"] as Kind[]).find((k) => stepUp(vb, k) === vr);
    if (!kind) { stuck.push(cfg); continue; }
    const next = stepUp(vn, kind);
    for (const file of ["config.yaml", "Dockerfile"] as const) {
      if (file === "Dockerfile" && !(await anyHas(git, all, `${app}/${file}`))) continue;   // none has one: never write an empty one
      const t = file === "config.yaml" ? texts : await blobs(git, all, `${app}/${file}`);
      const merged = await threeWay(git, t.map((x) => at(x, file, next)));
      if (merged === null) stuck.push(`${app}/${file}`); else files.set(`${app}/${file}`, merged);
    }
    const [b, mine, main] = (await blobs(git, all, `${app}/CHANGELOG.md`)).map(cut);
    const own = mine[1].slice(0, mine[1].length - b[1].length), heading = `## ${vr}`;
    if (!b[1] || !main[1] || mine[0] !== b[0] || own + b[1] !== mine[1] || !own.startsWith(`${heading}\n`)) stuck.push(`${app}/CHANGELOG.md`);
    else files.set(`${app}/CHANGELOG.md`, `${main[0]}## ${next}${own.slice(heading.length)}${main[1]}`);
    steps.push(`${app} ${next}`);
  }
  return { files, stuck, steps };
}
const threeWay = (git: GitRun, texts: string[]) => inTemp(async (dir) => {
  const [b, r, n] = texts.map((t, i) => { const f = join(dir, String(i)); writeFileSync(f, t); return f; });
  const g = await pinned(git, ["merge-file", "-p", "-q", r, b, n]);
  return g.code === 0 ? g.out : null;
});

// The files the change touched that aren't as its review saw them, but for the bookkeeping (onlyMain's to judge).
async function sharedFiles(git: GitRun, r: string, head: string, on: string): Promise<string[]> {
  const now = new Set(await changed(git, r, head)), out: string[] = [];
  if (!now.size) return out;
  const base = (await must(git, ["merge-base", r, on])).trim();
  for (const p of (await changed(git, base, r)).filter((x) => now.has(x))) {
    const file = /^[^/]+\/(config\.yaml|Dockerfile|CHANGELOG\.md)$/.exec(p)?.[1];
    if (file === "CHANGELOG.md") continue;
    if (file) {
      const [b, mine, h] = (await blobs(git, [base, r, head], p)).map((t) => at(t, file as Lined, "0.0.0"));
      if (mine === b || mine === h) continue;
    }
    out.push(p);
  }
  return out;
}

const FRONT = "Caught up with main: ", STACKED = "Stacked on: #", PLACED = /^(Stacked on: #\d+|Caught up with main: .*)$/;
const CHANGELOG = /^Changelog: \S+ \d+\.\d+\.\d+ [0-9a-f]{12}$/;

export async function stack(git: GitRun, check: Check, queue: Entry[], main: string): Promise<Row[]> {
  const [top, own] = (await must(git, ["rev-parse", "--show-toplevel", "--git-path", "info/attributes"])).split("\n");
  if (existsSync(resolve(top, own))) throw new Error("this copy has an attributes file of its own (info/attributes)");
  const rows: Row[] = [];
  let on = main, before = "main";
  const ahead = new Map<number, string[]>(), landed = new Set<string>();
  for (const { pull, reviewed } of queue) {
    const row: Row = { pull, state: "left out", why: "", files: [], head: "", lines: [], drop: [], steps: [] };
    rows.push(row);
    const say = (state: State, why: string, files: string[] = []) => { row.state = state; row.why = why; row.files = files; };
    if (await isIn(git, pull.head, main)) { say("landed", "it is in main already"); ahead.set(pull.number, [pull.head]); landed.add(pull.head); continue; }
    const out = pull.fork || pull.branch === "main" ? "its branch isn't one this tool may push to" : !pull.open ? "it is closed"
      : pull.draft ? "it is a draft" : pull.base !== "main" ? `it stands on ${pull.base}, not on main` : "";
    if (out) { say("left out", out); continue; }
    const stackedIn = await plainReviewed(git, { pull, reviewed }, main);
    if (stackedIn) { say("refused", stackedIn); continue; }
    if (!(await isIn(git, reviewed, pull.head))) { say("review", "the reviewed head isn't in its branch"); continue; }
    const own = await onlyOwn(git, reviewed, pull.head, main, ahead);
    if (own.why) { say("refused", own.why); continue; }
    // A Stacked on line is cleared only by a stacked push this run can see: a head of the change ahead, landed or
    // not, as the second parent of a merge since the reviewed head. Without one, the listed head may be a stacked
    // head sent back as reviewed (its merges rewritten away, a catch-up with main perhaps made on it by hand).
    const mark = linesOf(pull.body).find((l) => MARK.test(l));
    if (mark && !own.stacked) { say("refused", `its description says "${mark}" and no stacked push of this run is on its head since the reviewed one, so its review may have seen another change: list the change's own reviewed head, list the change ahead of it too, or take the line out once that one is in main`); continue; }
    const j = await joinOn(git, reviewed, pull.head, on, on === main ? "Catch up with main" : `Catch up with pull request ${before}, ahead of it in the queue`);
    if ("conflicts" in j) { say("conflict", on === main ? "with main" : "with main or a change ahead of it", j.conflicts); continue; }
    row.head = j.head; row.steps = j.steps;
    const said = await onlyMain({ git }, reviewed, j.head, on);
    if (said.result !== "yes") { say(said.result === "no" ? "review" : "refused", said.why); continue; }
    if (j.shared.length) { say("review", "main or a change ahead of it changed files its review saw", j.shared); continue; }
    // The Changelog lines main's check asks for: each of the one shape, or this row alone is refused. Anything
    // else it asks for stays one of its problems.
    let problems = check(on, j.head, pull.body);
    const asked = problems.map((p) => /add the line "(Changelog: [^"]*)"/.exec(p)?.[1]).filter((x): x is string => x !== undefined);
    const odd = asked.find((l) => !CHANGELOG.test(l));
    if (odd !== undefined) { say("refused", `main's check asks for a line not of the shape "Changelog: <App> <version> <12 hex>": ${JSON.stringify(odd)}`); continue; }
    if (asked.length) problems = check(on, j.head, `${pull.body.replace(/\s+$/, "")}\n\n${asked.join("\n")}\n`);
    if (problems.length) { say("refused", problems.join(" ")); continue; }
    // Next to land, only a head pushed as a stacked one needs a line: its pr check last ran before the one ahead
    // landed, and the edit runs it again. Any other head's ran, or will, when it is pushed. Stacked is read from
    // the head's structure: a merge since the reviewed head whose second parent is a landed change ahead.
    const place = on !== main ? STACKED + before : own.seconds.some((s) => landed.has(s)) ? FRONT + main.slice(0, 12) : "";
    const have = linesOf(pull.body);
    row.lines = [...asked, ...(place && !have.includes(place) ? [place] : [])];
    row.drop = [...new Set(have.filter((l) => PLACED.test(l) && l !== place))];
    say(j.head === pull.head && !row.lines.length && !row.drop.length ? "ready" : "joined", on === main ? "next to land" : `lands after pull request ${before}`);
    ahead.set(pull.number, [pull.head, j.head]);
    on = j.head; before = String(pull.number);
  }
  return rows;
}

// Each push only moves its branch forward: the new head must descend from the branch head the tool judged,
// and the push leases that head (a branch moved either way stops the run) and publishes no tag. First to last.
export async function push(git: GitRun, rows: Row[]): Promise<string[]> {
  const done: string[] = [], ready = rows.filter((r) => r.state === "ready" || r.state === "joined");
  for (const r of ready.slice(0, DEPTH)) {
    const { number, branch, head } = r.pull;
    if (r.head === head) { done.push(`${number}: already there`); continue; }
    if (!SHA.test(r.head) || !(await isIn(git, head, r.head))) return [...done, `${number}: refused, ${r.head} doesn't descend from the branch head judged (${head}), so the run stops`];
    const p = await git(["push", "--no-follow-tags", `--force-with-lease=refs/heads/${branch}:${head}`, "origin", `${r.head}:refs/heads/${branch}`]);
    if (p.code !== 0) return [...done, `${number}: the push was refused, so the run stops (${p.err.trim().split("\n").slice(-3).join(" ")})`];
    done.push(`${number}: pushed ${r.head}`);
  }
  return ready.length > DEPTH ? [...done, `${ready.length - DEPTH} more are joined, for the next run`] : done;
}

export function readList(text: string): { pr: number; reviewed: string }[] {
  const list = text.split(/\r?\n/).map((l) => l.replace(/#.*/, "").trim()).filter(Boolean).map((l) => {
    const m = /^(\d+)\s+([0-9a-f]{40})$/.exec(l);
    if (!m) throw new Error(`not "<pull request> <reviewed head, 40 characters>": ${l}`);
    return { pr: Number(m[1]), reviewed: m[2] };
  });
  for (const [i, x] of list.entries()) for (const y of list.slice(0, i)) {
    if (x.pr === y.pr) throw new Error(`pull request ${x.pr} is on the list twice`);
    if (x.reviewed === y.reviewed) throw new Error(`reviewed head ${x.reviewed} is on the list twice`);
  }
  return list;
}

// Each candidate alone on main, then each pair in list order, through the queue's own checks (stack): the
// reviewed head, the head's own commits, the pr check, eligibility and shared files. A candidate that doesn't
// join alone (ready or joined) is left apart, with its reason; a pair is clean when both join.
export async function pairs(git: GitRun, check: Check, queue: Entry[], main: string): Promise<{ apart: Row[]; pairs: [number, number, string][] }> {
  const alone: Entry[] = [], apart: Row[] = [], out: [number, number, string][] = [];
  for (const e of queue) {
    const [r] = await stack(git, check, [e], main);
    if (joins(r)) alone.push(e); else apart.push(r);
  }
  for (const [i, a] of alone.entries()) for (const b of alone.slice(i + 1)) {
    const [first, second] = await stack(git, check, [a, b], main);
    const r = joins(first) ? second : first;
    out.push([a.pull.number, b.pull.number, joins(r) ? "" : line(r)]);
  }
  return { apart, pairs: out };
}

const until = (r: Row) => [r.head !== r.pull.head ? "IT IS PUSHED" : "", r.lines.length || r.drop.length ? "ITS DESCRIPTION LINES ARE RIGHT" : ""].filter(Boolean).join(" AND ");
export const line = (r: Row) => `${r.pull.number}  ${r.state === "review" ? "NEEDS REVIEW AGAIN" : r.state === "joined" ? `JOINED, NOT READY UNTIL ${until(r)}` : r.state.toUpperCase()}  ${[r.why, r.files.join(", "), r.steps.join(", "), joins(r) ? r.head : ""].filter(Boolean).join(" | ")}`;

// "owner/name" of a github.com URL, or null.
export function repoOf(url: string): string | null {
  const m = /^https:\/\/(?:[^@/]+@)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url)
    ?? /^ssh:\/\/git@github\.com(?::22)?\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url) ?? /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
}
// The one repository this run may touch, as "owner/name": gh's (its full URL, which must be on github.com),
// when every effective URL of origin is that same github.com repository and origin has exactly one push URL.
// Otherwise it throws, naming no URL (one may carry a token).
export async function oneRepo(git: GitRun, ghUrl: string): Promise<string> {
  const urls = async (push: boolean) => {
    const r = await git(["remote", "get-url", ...(push ? ["--push"] : []), "--all", "origin"]);
    if (r.code !== 0) throw new Error("this copy has no origin to read");
    return r.out.split("\n").map((x) => x.trim()).filter(Boolean);
  };
  const pushes = await urls(true), fetches = await urls(false);
  if (pushes.length !== 1) throw new Error(`origin has ${pushes.length} push URLs; this tool pushes to exactly one`);
  const mine = /^https:\/\/github\.com\//.test(ghUrl.trim()) ? repoOf(ghUrl.trim()) : null;
  if (!mine) throw new Error("gh's repository isn't on github.com");
  const want = mine.toLowerCase();
  for (const u of [...pushes, ...fetches]) {
    const r = repoOf(u)?.toLowerCase();
    if (r !== want) throw new Error(r ? `origin is ${r}, but gh's repository is ${want}` : "origin isn't a github.com repository");
  }
  return mine;
}

// A report, not a gate: whether each landing in the sample put the pull request's own head in main.
export async function landsWhole(git: GitRun, landed: { number: number; head: string }[], main: string): Promise<string> {
  const not = [];
  for (const l of landed) if (!SHA.test(l.head) || !(await isIn(git, l.head, main))) not.push(l.number);
  const few = landed.length < 5 ? `only ${landed.length} merged pull request${landed.length === 1 ? "" : "s"} seen, not enough evidence of how they land` : "";
  const odd = not.length ? `landings ${not.join(", ")} aren't their own heads (squashed or rebased?)` : "";
  return [few, odd].filter(Boolean).join("; ") || `each of the ${landed.length} sampled is its pull request's own head`;
}

export interface Io { dir?: string; env?: NodeJS.ProcessEnv; print?: (s: string) => void }
export async function cli(argv: string[], io: Io = {}): Promise<number> {
  const dir = io.dir ?? resolve(import.meta.dir, "../.."), env = io.env ?? process.env, print = io.print ?? console.log;
  const flags = argv.filter((a) => a.startsWith("--")), files = argv.filter((a) => !flags.includes(a));
  if (flags.some((f) => !["--push", "--pairs"].includes(f)) || files.length !== 1) { console.error("usage: ship-queue.ts <list> [--push] [--pairs]"); return 2; }
  const git = gitIn(dir, env);
  const run = (cmd: string, args: string[], input = "", more: Record<string, string> = {}) =>
    spawnSync(cmd, args, { cwd: dir, input, env: { ...env, ...more }, encoding: "utf8", windowsHide: true });
  const gh = (args: string[], input?: string) => {
    const r = run("gh", args, input);
    if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${(r.stderr ?? "").trim().split("\n")[0]}`);
    return r.stdout;
  };
  if (env.GH_HOST) throw new Error("GH_HOST is set: this tool works on github.com only, so unset it");
  const list = readList(readFileSync(files[0], "utf8"));
  const repo = await oneRepo(git, gh(["repo", "view", "--json", "url", "--jq", ".url"]));
  const api = (path: string) => JSON.parse(gh(["api", "--hostname", "github.com", `repos/${repo}${path && `/${path}`}`]));
  const queue: Entry[] = list.map(({ pr, reviewed }) => {
    const p = api(`pulls/${pr}`);
    return { reviewed, pull: { number: pr, branch: p.head.ref, base: p.base.ref, head: p.head.sha, body: p.body ?? "", open: p.state === "open",
      draft: !!p.draft, fork: p.head.repo?.full_name !== p.base.repo.full_name } };
  });
  const got = await git(["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", "+refs/heads/main:refs/remotes/origin/main", ...queue.map((e) => e.pull.head)]);
  if (got.code !== 0) throw new Error(`the fetch failed: ${got.err.trim().split("\n")[0]}`);
  const main = (await must(git, ["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"])).trim();

  return inTemp(async (tmp) => {
    const script = join(tmp, "check_pr.py"), said = join(tmp, "body.md");
    writeFileSync(script, await must(git, ["cat-file", "blob", `${main}:.github/scripts/check_pr.py`]));
    const check: Check = (base, head, body) => {
      writeFileSync(said, body);
      // As the tests run it: not as in Actions, whatever this shell says.
      const r = run(process.platform === "win32" ? "python" : "python3", ["-I", "-X", "utf8", script, "--base", base, "--head", head, "--body-file", said], "", { GITHUB_ACTIONS: "" });
      if (r.status === 0) return [];
      const lines = (r.stdout ?? "").split(/\r?\n/).map((l) => l.replace(/^::error::/, "").trim()).filter(Boolean);
      return lines.length ? lines : [`check_pr.py didn't run: ${(r.stderr ?? "").trim().split("\n").pop()}`];
    };
    const rows = await stack(git, check, queue, main);
    print([`${repo} main ${main}`, ...rows.map(line)].join("\n"));
    for (const r of rows) for (const l of r.lines) print(`${r.pull.number} description line: ${l}`);
    for (const r of rows) for (const l of r.drop) print(`${r.pull.number} description line to take out: ${l}`);
    const count = (s: State) => rows.filter((r) => r.state === s).length;
    print(`${count("ready")} ready, ${count("joined")} joined but not ready yet (a push or description lines to go), ${rows.length - count("ready") - count("joined")} not joined.`);
    if (flags.includes("--pairs")) {
      const { apart, pairs: all } = await pairs(git, check, queue, main), clean = all.filter((x) => !x[2]);
      for (const r of apart) print(`left apart, doesn't join on main alone: ${line(r)}`);
      for (const [x, y, why] of all) if (why) print(`${x} then ${y}: ${why}`);
      print(`${clean.length} of ${all.length} pairs join in list order, by the queue's own checks: ${clean.map(([x, y]) => `${x}+${y}`).join(" ")}`);
    }
    if (!flags.includes("--push")) { print("Dry run: nothing was pushed."); return 0; }
    const how = api("");
    if (how.allow_squash_merge !== false || how.allow_rebase_merge !== false) {
      print(`Nothing pushed: ${repo} ${how.allow_squash_merge === undefined || how.allow_rebase_merge === undefined ? "doesn't show its merge settings" : "allows squash or rebase merging"}, and this queue needs each head to land as it is.`);
      return 1;
    }
    // A sample: the pull requests changed last, so one landed long ago but commented on now can be among them.
    const merged: { number: number; head: string; at: string }[] = [];
    for (let page = 1; merged.length < 5 && page <= 10; page++) {
      const got = api(`pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=${page}`) as any[];
      merged.push(...got.filter((p) => p.merged_at).map((p) => ({ number: p.number, head: p.head.sha, at: String(p.merged_at) })));
      if (got.length < 100) break;
    }
    print(`Landings, a sample from the pull requests changed last (a report): ${await landsWhole(git, merged.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5), main)}.`);
    const done = await push(git, rows);
    for (const l of done) print(l);
    return done.some((l) => l.includes("refused")) ? 1 : 0;
  });
}

if (import.meta.main) cli(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(String(e?.message ?? e)); process.exit(1); });

// Landing a pull request on Dane's Ship tap (wave 1, piece B). main is locked so that
// only the link's deploy key (deploykey.ts) can update it (RELEASING.md); this is the
// one place that key is used. It lands exactly the commit his Ship card was for, as a
// fast-forward of main, after checking:
//   - on GitHub's API: the pull request is open, into main, from a branch of this
//     repository, still at that head, and its pytest, bun and pr checks passed there
//     (GitHub Actions), and pcjobs-windows too whenever the head's tests.yml names it
//     or it ran there (headChecks);
//   - over SSH with the deploy key: the pull request's head is that commit, and main
//     is an ancestor of it (so nothing on main is lost, and nothing is merged in);
//   - when its review was of an earlier head (0.19.6): that this head only adds main to it, with the
//     version step and CHANGELOG order that needs (onlyMain);
//   - right before the push: nothing is stopped.
// The push itself is a plain fast-forward, never forced: if main moved meanwhile, git
// refuses it. A push that fails ambiguously (a timeout) is settled by reading main
// again. Nothing here retries a push.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const ACTIONS_APP = 15368;               // GitHub Actions, the source of the required checks
export const CHECKS = ["pytest", "bun", "pr"] as const;
// The Windows run of the PC worker's tests (tests.yml). No ruleset requires it (that takes
// admin rights), so the link does: whenever the head's tests.yml names it, or it ran on the
// head, a Ship card waits for every run of it on that very head to pass (judgeChecks), and
// so does the landing.
export const WINDOWS_CHECK = "pcjobs-windows";
const TESTS_YML = ".github/workflows/tests.yml";

export interface Git { code: number; out: string; err: string }
export interface MergeDeps {
  api: (path: string) => Promise<{ status: number; body: any; headers?: Record<string, string> }>;     // GET https://api.github.com<path> (headers lower-cased, where read)
  git: (args: string[], o?: { ssh?: boolean; timeoutMs?: number }) => Promise<Git>;
  stopped: () => boolean;
  remote?: (repo: string) => string;   // where git fetches and pushes; GitHub over SSH unless a test says
}
// reviewed (0.19.6): the earlier head of this pull request its review was of, when the card's head
// only adds main to it (onlyMain); checked again here before anything is pushed.
export interface Landing { repo: string; pr: number; head: string; reviewed?: string }
export type Landed =
  | { ok: true; already: boolean }
  | { ok: false; why: string; again: boolean; stopped?: boolean };

const no = (why: string, again = false): Landed => ({ ok: false, why, again });
const first = (s: string) => s.split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 120) ?? "";
export const remote = (repo: string) => `git@github.com:${repo}.git`;
const where = (d: Pick<MergeDeps, "remote">, repo: string) => d.remote?.(repo) ?? remote(repo);

// What GitHub says to the deploy key over SSH (ssh -T git@github.com): it knows the key
// (it greets the repository the key belongs to), it doesn't, or it couldn't be reached.
export function keyAnswer(said: string, repo: string): boolean | null {
  if (said.toLowerCase().includes(`hi ${repo.toLowerCase()}!`)) return true;
  if (/permission denied \(publickey\)/i.test(said)) return false;
  return null;
}

// What a pull request changes, for the lines the link builds its Ship card from: GitHub's
// count of its commits and files, the parts it touches that matter most, and (0.11.0) its
// title and what the tap installs.
export interface Facts {
  head: string; commits: number; files: number; areas: string[];
  title?: string;
  bumps?: Bump[] | null;             // what the tap installs (bumpsAt); null: it can't be told
  merged?: boolean;                  // GitHub says it's merged (its head is in main)
}
export interface Bump { app: string; version: string }
const APP_CONFIGS: [string, string][] = [["Cain", "cain/config.yaml"], ["Harness", "harness/config.yaml"]];
const SHA = /^[0-9a-f]{40}$/;
// At most this many pages of a pull request's files are read, for the parts it touches: the
// Apps' versions don't come from them, so a cut list costs only a part not named.
const FILE_PAGES = 3;
const AREAS: [RegExp, string][] = [
  [/^cain\/rootfs\/opt\/cain\/link\//, "Cain's link"],
  [/^cain\/rootfs\/opt\/cain\/hooks\//, "Cain's hooks"],
  [/^cain\/rootfs\/opt\/cain\/settings\.json$/, "Cain's permissions"],
  [/^cain\/rootfs\/opt\/cain\/CLAUDE\.md$/, "Cain's rules"],
  [/^cain\/rootfs\/opt\/cain\/(ship-token|stop)\.ts$/, "Ship and Stop"],
  [/^\.github\//, "GitHub's workflows"],
  [/^(cain|harness)\/Dockerfile$/, "an App's image"],
  [/^RELEASING\.md$/, "the release rules"],
];

// head: the commit the Ship card names. The Apps' versions are read at that very commit (and
// at the pull request's base), never from the pull request's files, which can change between
// two reads; without a head, at the head GitHub gives.
export async function facts(d: Pick<MergeDeps, "api">, repo: string, pr: number, head?: string): Promise<Facts | null> {
  const p = await read(d, `/repos/${repo}/pulls/${pr}`);
  if (!p || p === "missing") return null;
  const at = (head && SHA.test(head.toLowerCase()) ? head : String(p.head?.sha ?? "")).toLowerCase();
  const base = String(p.base?.sha ?? "").toLowerCase();
  const [names, bumps] = await Promise.all([fileNames(d, repo, pr), bumpsAt(d, repo, base, at).catch(() => null)]);
  if (!names) return null;
  return {
    head: String(p.head?.sha ?? "").toLowerCase(),
    commits: Number(p.commits) || 0,
    files: Number(p.changed_files) || names.length,
    areas: AREAS.filter(([re]) => names.some((n) => re.test(n))).map(([, w]) => w),
    title: typeof p.title === "string" ? p.title : "",
    bumps,
    merged: p.merged === true,
  };
}

// The names of a pull request's files, up to FILE_PAGES pages; null when GitHub doesn't answer.
async function fileNames(d: Pick<MergeDeps, "api">, repo: string, pr: number): Promise<string[] | null> {
  const names: string[] = [];
  for (let page = 1; page <= FILE_PAGES; page++) {
    const f = await read(d, `/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    if (!Array.isArray(f)) return null;
    names.push(...f.map((x: any) => String(x?.filename ?? "")));
    if (f.length < 100) break;
  }
  return names;
}

// What the tap installs (0.11.0): each App whose config.yaml version at the head differs from
// its version at the pull request's base, both read at those very commits, Cain first; []
// when none differs. null when any of it can't be read: then what installs can't be told,
// and the card never says nothing does. An App with no config.yaml at the head installs nothing.
export async function bumpsAt(d: Pick<MergeDeps, "api">, repo: string, base: string, head: string): Promise<Bump[] | null> {
  if (!SHA.test(base) || !SHA.test(head)) return null;
  const got = await Promise.all(APP_CONFIGS.flatMap(([, path]) => [versionAt(d, repo, path, base), versionAt(d, repo, path, head)]));
  if (got.some((v) => v === null)) return null;
  const out: Bump[] = [];
  APP_CONFIGS.forEach(([app], i) => {
    const before = got[2 * i], after = got[2 * i + 1];
    if (after !== "none" && after !== before) out.push({ app, version: after as string });
  });
  return out;
}

// An App's version in its config.yaml at one commit: the version, "none" (no such file
// there), or null (GitHub didn't answer, or the file has no version line it can read).
const VERSION_LINE = /^version:[ \t]*(["']?)([0-9]+(?:\.[0-9]+){1,3})\1[ \t]*(?:#.*)?$/m;
export async function versionAt(d: Pick<MergeDeps, "api">, repo: string, path: string, sha: string): Promise<string | "none" | null> {
  const r = await read(d, `/repos/${repo}/contents/${path}?ref=${sha}`);
  if (r === "missing") return "none";
  if (!r || typeof r.content !== "string" || r.encoding !== "base64") return null;
  const m = VERSION_LINE.exec(Buffer.from(r.content, "base64").toString("utf8"));
  return m ? m[2] : null;
}

// A file's bytes at one commit (Keeper 0.1.3, the Ship pass's probe hash): its content, "missing", or null.
export async function fileAt(d: Pick<MergeDeps, "api">, repo: string, path: string, sha: string): Promise<Buffer | "missing" | null> {
  if (!SHA.test(sha)) return null;
  const r = await read(d, `/repos/${repo}/contents/${path}?ref=${sha}`);
  if (r === "missing") return "missing";
  if (!r || typeof r.content !== "string" || r.encoding !== "base64") return null;
  return Buffer.from(r.content, "base64");
}

// A commit's check runs as GitHub has them, read one way for the landing and the Ship card
// (0.11.0): for each required check, by its name, GitHub Actions' latest runs of it, whole: a
// longer list is read page by page, and kept only when every page gives the same total, no
// run comes twice, and the pages add up to that total. So a judgment never rests on part of
// the runs, or on a list that shifted while it was read. The runs, "missing" (GitHub has no
// such commit), or null (no answer, or a list that isn't whole: then nothing is judged).
const RUN_PAGES = 10;                 // 1,000 runs of one check: past that it can't be judged, and the landing waits
async function runsOf(d: Pick<MergeDeps, "api">, repo: string, head: string, name: string, filter: "latest" | "all" = "latest"): Promise<any[] | "missing" | null> {
  return pagesOf(d, (page) => `/repos/${repo}/commits/${head}/check-runs?check_name=${encodeURIComponent(name)}&app_id=${ACTIONS_APP}&filter=${filter}&per_page=100&page=${page}`, "check_runs");
}
// One listing of GitHub's, followed page by page until it is whole (0.12.0, shared by every
// listing the checks read): each page gives the same total, no item comes twice, and the
// pages add up to that total. A page that fails, a total that shifts, a short page before the
// total is reached, or more than RUN_PAGES pages: null, so nothing is judged on part of it.
// "missing" only when the very first page says there's no such thing.
async function pagesOf(d: Pick<MergeDeps, "api">, path: (page: number) => string, key: string): Promise<any[] | "missing" | null> {
  const got: any[] = [];
  let total: number | null = null;
  for (let page = 1; page <= RUN_PAGES; page++) {
    const r = await read(d, path(page));
    if (r === "missing") return page === 1 ? "missing" : null;
    if (!r || !Array.isArray(r[key])) return null;
    const t = Number(r.total_count);
    if (!Number.isInteger(t) || t < 0 || (total !== null && t !== total)) return null;
    total = t;
    got.push(...r[key]);
    if (got.length >= total || r[key].length < 100) break;
  }
  const ids = new Set(got.map((x) => x?.id));
  return got.length === total && ids.size === got.length ? got : null;
}

// Every attempt of pcjobs-windows GitHub lists for the head (0.12.0, seventeenth round), read two
// ways and joined, so neither listing alone decides:
//   - the head's check runs of that name from GitHub Actions with filter=all (every attempt,
//     not only the newest), every page;
//   - GitHub Actions' workflow runs for the head, every page, and for each run every attempt
//     (1 to its run_attempt), that attempt's jobs, every page; a job named pcjobs-windows is
//     an attempt (a job's id is its check run's id, so the two listings join by id).
// Any listing that isn't whole, a page that fails, or more than ATTEMPT_LISTS attempt listings:
// null, and the gate holds. trace, when given, gets every path read, for the dry run.
const ATTEMPT_LISTS = 30;
export interface WindowsAttempt { id: number; name: string; status: string; conclusion: string | null; head_sha: string; app: { id: number }; run_id?: number; run_attempt?: number; via: string[] }
export async function windowsAttempts(d: Pick<MergeDeps, "api">, repo: string, head: string): Promise<WindowsAttempt[] | "missing" | null> {
  const checks = await runsOf(d, repo, head, WINDOWS_CHECK, "all");
  if (checks === "missing") return "missing";
  if (checks === null) return null;
  const runs = await pagesOf(d, (page) => `/repos/${repo}/actions/runs?head_sha=${head}&per_page=100&page=${page}`, "workflow_runs");
  if (runs === null || runs === "missing") return null;
  const out = new Map<number, WindowsAttempt>();
  // Failed over still going over passed: where the two listings disagree on an attempt, the worse reading stands.
  const rank = (z: { status: string; conclusion: string | null }) => z.status !== "completed" ? 1 : z.conclusion === "success" ? 0 : 2;
  const add = (x: any, via: string, extra: Partial<WindowsAttempt> = {}) => {
    const id = Number(x?.id);
    if (!Number.isFinite(id)) return;
    const prev = out.get(id);
    const a: WindowsAttempt = { id, name: String(x?.name ?? ""), status: String(x?.status ?? ""), conclusion: x?.conclusion ?? null,
      head_sha: String(x?.head_sha ?? ""), app: { id: Number(x?.app?.id ?? extra.app?.id) }, ...extra, via: [...(prev?.via ?? []), via] };
    out.set(id, prev && rank(prev) >= rank(a) ? { ...prev, ...extra, status: prev.status, conclusion: prev.conclusion, via: a.via } : prev ? { ...prev, ...a } : a);
  };
  for (const c of checks) if (c?.name === WINDOWS_CHECK && c?.app?.id === ACTIONS_APP) add(c, "check_runs");
  let lists = 0;
  for (const r of runs) {
    if (r?.head_sha !== head) continue;
    const n = Number(r?.run_attempt ?? 1);
    if (!Number.isInteger(n) || n < 1) return null;
    for (let a = 1; a <= n; a++) {
      if (++lists > ATTEMPT_LISTS) return null;
      const jobs = await pagesOf(d, (page) => `/repos/${repo}/actions/runs/${r.id}/attempts/${a}/jobs?per_page=100&page=${page}`, "jobs");
      if (jobs === null || jobs === "missing") return null;
      for (const j of jobs) if (j?.name === WINDOWS_CHECK)
        add({ ...j, head_sha: j?.head_sha ?? head }, `run ${r.id} attempt ${a}`, { app: { id: ACTIONS_APP }, run_id: Number(r.id), run_attempt: a });
    }
  }
  return [...out.values()];
}
export async function checkRuns(d: Pick<MergeDeps, "api">, repo: string, head: string): Promise<any[] | "missing" | null> {
  const each = await Promise.all(CHECKS.map((name) => runsOf(d, repo, head, name)));
  if (each.some((r) => r === "missing")) return "missing";
  if (each.some((r) => r === null)) return null;
  return (each as any[][]).flat();
}

// The head's checks as a Ship card and the landing judge them: the required checks' runs
// (checkRuns), pcjobs-windows's runs read the same way, and whether the head's tests.yml names
// pcjobs-windows at all. Any mention of it there counts (fail closed: a renamed or commented
// job still makes the card wait for a run under that name). windows: it must pass, since
// tests.yml names it or it ran on the head. "missing" or null as for checkRuns; null too
// when tests.yml can't be read, so nothing is judged without knowing whether it's defined.
export interface HeadChecks { runs: any[]; windows: boolean }
export async function headChecks(d: Pick<MergeDeps, "api">, repo: string, head: string): Promise<HeadChecks | "missing" | null> {
  const h = await headDetail(d, repo, head);
  return h === "missing" || h === null ? h : h.checks;
}
// The same reading with what it rests on, for the dry run and the probe's ship_gate step
// (shipGate, below): the workflow file read at the head (named: it names pcjobs-windows;
// absent: the head has no tests.yml) and every Windows attempt seen.
export interface HeadDetail { checks: HeadChecks; workflow: { file: string; read: "named" | "not_named" | "absent" }; attempts: WindowsAttempt[] }
export async function headDetail(d: Pick<MergeDeps, "api">, repo: string, head: string): Promise<HeadDetail | "missing" | null> {
  const [req, win, yml] = await Promise.all([checkRuns(d, repo, head), windowsAttempts(d, repo, head), read(d, `/repos/${repo}/contents/${TESTS_YML}?ref=${head}`)]);
  if (req === "missing" || win === "missing") return "missing";
  if (req === null || win === null || yml === null) return null;
  let named = false;
  if (yml !== "missing") {
    if (typeof yml.content !== "string" || yml.encoding !== "base64") return null;
    named = Buffer.from(yml.content, "base64").toString("utf8").includes(WINDOWS_CHECK);
  }
  // A Windows run for another commit (a stale head) isn't this head's run: it is left out, so
  // it can neither pass the head nor count as having run there (0.12.0). Only a run whose
  // head_sha is this very head counts.
  const mine = win.filter((r) => r?.head_sha === head);
  const ran = mine.some((r) => r?.name === WINDOWS_CHECK && r?.app?.id === ACTIONS_APP);
  return { checks: { runs: [...req, ...mine], windows: named || ran },
    workflow: { file: TESTS_YML, read: yml === "missing" ? "absent" : named ? "named" : "not_named" }, attempts: mine };
}

// Each required check's newest run from GitHub Actions: passed (success only), still
// running, failed (any other conclusion, skipped, neutral and cancelled too), or not run
// yet; with windows, pcjobs-windows after them, judged stricter (0.12.0): every attempt of it
// GitHub lists on the head counts, in whatever order they come, so one still going holds it
// and one that didn't pass refuses it even beside a green re-run. A flaky Windows run needs a
// new commit. The one judgment for the landing (failedChecks) and the Ship card.
export interface CheckState { name: string; state: "passed" | "running" | "failed" | "missing"; conclusion?: string }
export function judgeChecks(runs: any[], windows = false): CheckState[] {
  const names: string[] = windows ? [...CHECKS, WINDOWS_CHECK] : [...CHECKS];
  return names.map((name): CheckState => {
    const mine = runs.filter((r) => r?.name === name && r?.app?.id === ACTIONS_APP).sort((a, b) => Number(b.id) - Number(a.id));
    const r = mine[0];
    if (!r) return { name, state: "missing" };
    if (name === WINDOWS_CHECK) {
      const bad = mine.find((x) => x.status === "completed" && x.conclusion !== "success");
      if (bad) return { name, state: "failed", conclusion: String(bad.conclusion ?? "no result") };
      if (mine.some((x) => x.status !== "completed")) return { name, state: "running" };
      return { name, state: "passed" };
    }
    if (r.status !== "completed") return { name, state: "running" };
    if (r.conclusion !== "success") return { name, state: "failed", conclusion: String(r.conclusion ?? "no result") };
    return { name, state: "passed" };
  });
}

// One answer from GitHub's API, tried twice: its body, "missing" (GitHub says there's no
// such thing), or null (no answer). A 403 or 429 (a rate limit, or a refusal) isn't asked
// again: the link shares 60 unauthenticated reads an hour, and asking at once won't mend it.
// It is a failed page (null), whatever its body holds: the listing isn't whole, and the landing,
// the Ship card and the gate's report all hold on it.
async function read(d: Pick<MergeDeps, "api">, path: string): Promise<any | "missing" | null> {
  for (let i = 0; i < 2; i++) {
    try {
      const r = await d.api(path);
      if (r.status === 200 && r.body) return r.body;
      if (r.status === 404) return "missing";
      if (r.status === 403 || r.status === 429) return null;
    } catch { /* try once more */ }
  }
  return null;
}

// Fetched over SSH with the deploy key: main as GitHub has it now, and the very commit
// his card was for (by its sha, so no ref that lags behind can stand in for it), into
// refs the link keeps for itself. A key GitHub refuses, a host key that isn't GitHub's,
// a commit GitHub doesn't have, or one that fails the link's check won't mend by
// waiting: those end the landing. Anything else (the network, a timeout) is tried again.
async function fetchBoth(d: MergeDeps, l: Landing, withHead: boolean): Promise<Landed | null> {
  const r = await d.git(["-c", "fetch.fsckObjects=true", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", where(d, l.repo),
    ...(withHead ? [`+${l.head}:refs/ship/pull`] : []), "+refs/heads/main:refs/ship/main"], { ssh: true, timeoutMs: 90_000 });
  if (r.code === 0) return null;
  if (KEY_REFUSED.test(r.err)) return no(DEPLOY_KEY_REFUSED);
  if (HOST_KEY.test(r.err)) return no("GitHub's SSH host key isn't one the link knows, so it won't send anything there");
  if (/not our ref|unadvertised object|couldn't find remote ref|no such remote ref/i.test(r.err)) return no("GitHub doesn't have that commit");
  if (/fsck|is corrupt|bad object|missing (blob|tree|commit)/i.test(r.err)) return no("what GitHub sent failed the link's check (fsck), so it won't land it");
  return no(`the link couldn't fetch it from GitHub (${first(r.err) || `git exit ${r.code}`})`, true);
}
const KEY_REFUSED = /permission denied \(publickey\)|denied to deploy key|ERROR: Repository not found/i;
const HOST_KEY = /host key verification failed|remote host identification has changed/i;
const DEPLOY_KEY_REFUSED = "GitHub refused the link's deploy key, so shipping needs its key set up again";

async function sha(d: MergeDeps, ref: string): Promise<string> {
  const r = await d.git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return r.code === 0 ? r.out.trim() : "";
}

async function ancestor(d: MergeDeps, a: string, b: string): Promise<boolean> {
  return (await d.git(["merge-base", "--is-ancestor", a, b])).code === 0;
}

// Whether main has this commit now: true, false, or null when GitHub can't be read.
export async function inMain(d: MergeDeps, repo: string, head: string): Promise<boolean | null> {
  const r = await d.git(["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", where(d, repo), "+refs/heads/main:refs/ship/main"],
    { ssh: true, timeoutMs: 60_000 });
  if (r.code !== 0) return null;
  if (!(await sha(d, head))) return false;
  return ancestor(d, head, "refs/ship/main");
}

// A head that only adds main to its reviewed head (Cain 0.19.6). Outside reviews are capped at
// three rounds a change, and a landing is a fast-forward of main: so when several finished pull
// requests were at their last round, landing one left the others behind main, and the merge of
// main each then needed made a head no round was left to review. A Ship card and a landing may
// therefore take a head H whose review was of an earlier head R of the same pull request, only
// when H differs from R by merges of main and the release bookkeeping they need, and nothing else:
//   - R is on H's first-parent chain, every commit from H back to R along it is either a merge
//     with exactly two parents, the second a commit on main (an ancestor of main's ref here), or a
//     one-parent commit, and at least one is such a merge;
//   - the release bookkeeping (releaseBook): for each App whose version R changed while the newest
//     main H merged changed it too, its version stepped once more, exactly one step above that
//     main's, the same kind of step R took (patch, minor or major), and its CHANGELOG with R's own
//     section, word for word, on top of main's newer ones under the new version's heading. Only
//     three files of each such App may carry it: the `version:` line of config.yaml, the
//     io.hass.version label line of the Dockerfile, and CHANGELOG.md;
//   - each merge is the merge git makes of its parents by itself (git merge-tree --write-tree)
//     except in those files: a conflict anywhere else was resolved by hand, and a file anywhere
//     else that differs from git's merge was edited. Each one-parent commit changes those files
//     only, and at least one of them;
//   - and H's tree is exactly the clean merge of R with the newest main it merged, those files
//     resolved by the rule above: each of them byte for byte what releaseBook gives, and nothing
//     else differs.
// Nothing else (another file or line, a CHANGELOG whose text differs, a version that isn't one
// step above main's, a merge of another branch, a hand-resolved conflict elsewhere) passes: that
// head needs a review of its own, as before. Its checks are judged on H itself, as for any head,
// and main must still be an ancestor of H.
// ok: it only adds main and its bookkeeping. Otherwise why not, in plain words; again: git itself
// failed, so trying later may tell (the commits weren't all here, say).
export type OnlyMain = { ok: true } | { ok: false; why: string; again?: boolean };
const NOT_MAIN = "it has a commit since the reviewed head that isn't a merge of main or its version step";
export async function onlyMain(d: Pick<MergeDeps, "git">, reviewed: string, head: string, main: string): Promise<OnlyMain> {
  const not = (why: string): OnlyMain => ({ ok: false, why });
  const r = reviewed.toLowerCase(), h = head.toLowerCase();
  if (!SHA.test(r) || !SHA.test(h)) return not("the reviewed head or this head isn't a full commit sha");
  if (r === h) return { ok: true };
  if ((await sha(d, r)) !== r) return not("the reviewed head isn't in this head's history");
  if ((await sha(d, h)) !== h) return { ok: false, why: "the link doesn't have this head's commits", again: true };
  if (!(await ancestor(d, r, h))) return not("the reviewed head isn't in this head's history");
  const list = await d.git(["rev-list", "--first-parent", "--parents", `${r}..${h}`]);
  if (list.code !== 0) return { ok: false, why: `git couldn't list the commits since the reviewed head (${first(list.err) || `git exit ${list.code}`})`, again: true };
  const chain = list.out.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s+/));
  if (!chain.length) return not("the reviewed head isn't in this head's history");
  // The chain's shape first: merges of main and one-parent commits, back to R.
  for (let i = 0; i < chain.length; i++) {
    const [, p1, p2, ...more] = chain[i];
    const down = i + 1 < chain.length ? chain[i + 1][0] : r;
    if (!p1 || more.length) return not(NOT_MAIN);
    if (p1 !== down) return not("the reviewed head isn't on its first-parent line");
    if (p2 && !(await ancestor(d, p2, main))) return not("it merges in a commit that isn't on main");
  }
  const newest = chain.find((x) => x.length === 3)?.[2];
  if (!newest) return not(NOT_MAIN);
  // Everything since R that main doesn't have is that chain, and nothing else.
  const own = await d.git(["rev-list", h, `^${r}`, `^${main}`]);
  if (own.code !== 0) return { ok: false, why: `git couldn't list the commits since the reviewed head (${first(own.err) || `git exit ${own.code}`})`, again: true };
  const mine = new Set(chain.map((x) => x[0]));
  if (own.out.split("\n").map((l) => l.trim()).filter(Boolean).some((c) => !mine.has(c))) return not(NOT_MAIN);
  // The bookkeeping the newest main asks of R: the files it may touch, and what each must hold.
  const book = await releaseBook(d, r, newest);
  if (!book.ok) return book;
  const outside = (paths: string[]) => paths.some((p) => !book.want.has(p));
  for (const [c, p1, p2] of chain) {
    if (p2) {
      const m = await mergeTree(d, p1, p2);
      if (!m) return { ok: false, why: "git couldn't redo a merge of main in it", again: true };
      if (outside(m.conflicts)) return not("a merge of main in it had conflicts, resolved by hand");
      const diff = await changed(d, m.tree, c);
      if (!diff) return { ok: false, why: "git couldn't compare a merge of main in it", again: true };
      if (outside(diff)) return not("a merge of main in it isn't the merge git makes by itself");
    } else {
      const diff = await changed(d, p1, c);
      if (!diff) return { ok: false, why: "git couldn't compare a commit in it", again: true };
      if (!diff.length || outside(diff)) return not(NOT_MAIN);
    }
  }
  // And H's tree is the clean merge of R with the newest main it merged, its bookkeeping files as
  // releaseBook says, byte for byte.
  const whole = await mergeTree(d, r, newest);
  if (!whole) return { ok: false, why: "git couldn't redo the merge of main into the reviewed head", again: true };
  if (outside(whole.conflicts)) return not("merging main into the reviewed head has conflicts");
  const diff = await changed(d, whole.tree, h);
  if (!diff) return { ok: false, why: "git couldn't compare this head with the merge of main into the reviewed head", again: true };
  if (outside(diff)) return not("its files aren't what merging main into the reviewed head gives");
  for (const [path, want] of book.want) {
    const [got, mode, was] = [await blobAt(d, h, path), await modeAt(d, h, path), await modeAt(d, r, path)];
    if (got !== want.text || mode !== was) return not(want.why);
  }
  return { ok: true };
}

// The release bookkeeping a head that catches up with main carries (Cain 0.19.6): for each App
// (a top-level folder with a config.yaml) whose version R changed from the main it came from (the
// merge base of R and M) while M changed it too, exactly what three of its files must hold.
//   - <app>/config.yaml and <app>/Dockerfile: the three-way merge of the base's, R's and M's
//     with their one version line (`version:`; the io.hass.version label) set aside, clean, then
//     that line carrying the new version: M's version stepped once, as R stepped from the base's.
//     A Dockerfile without that label line on all three sides isn't bookkeeping: it must merge
//     cleanly as any file.
//   - <app>/CHANGELOG.md: R's must be the base's with one section added on top of the base's first,
//     headed with R's version; the new one is M's with that section, word for word, on top of M's
//     first, its heading line the new version's.
// want maps each path to the exact text H must have there, and what to say when it doesn't.
type Book = { ok: true; want: Map<string, { text: string; why: string }> } | { ok: false; why: string; again?: boolean };
async function releaseBook(d: Pick<MergeDeps, "git">, r: string, m: string): Promise<Book> {
  const not = (why: string): Book => ({ ok: false, why });
  const want = new Map<string, { text: string; why: string }>();
  const mb = await d.git(["merge-base", r, m]);
  const base = mb.out.trim();
  if (mb.code !== 0 || !SHA.test(base)) return { ok: false, why: "git couldn't find where the reviewed head left main", again: true };
  const tree = await d.git(["ls-tree", "-r", "-z", "--name-only", r]);
  if (tree.code !== 0) return { ok: false, why: "git couldn't read the reviewed head's files", again: true };
  const apps = tree.out.split("\0").filter((p) => /^[^/]+\/config\.yaml$/.test(p)).map((p) => p.slice(0, -"/config.yaml".length));
  for (const app of apps) {
    const cfg = `${app}/config.yaml`;
    const texts = [await blobAt(d, base, cfg), await blobAt(d, r, cfg), await blobAt(d, m, cfg)];
    if (texts.some((t) => t === null)) continue;          // an App new on one side: nothing to step
    const [vb, vr, vm] = texts.map((t) => versionLine(t!, "config.yaml")?.version ?? null);
    if (!vb || !vr || !vm || vr === vb || vm === vb) continue;   // R didn't step it, or main didn't: plain merge
    const kind = stepOf(vb, vr);
    if (kind === null) return not(`${app}'s version on the reviewed head isn't one step above the main it came from`);
    const next = stepUp(vm, kind);
    const stepped = `${app}'s version isn't ${next}, one step above main's ${vm} as the reviewed head stepped, on its version line alone`;
    const c = await bumped(d, texts as string[], "config.yaml", next);
    if (c === null) return { ok: false, why: "git couldn't redo the merge of a version line", again: true };
    if (c === false) return not(`${cfg} can't take in main by its version line alone`);
    want.set(cfg, { text: c, why: stepped });
    const dock = `${app}/Dockerfile`;
    const files = [await blobAt(d, base, dock), await blobAt(d, r, dock), await blobAt(d, m, dock)];
    if (files.every((t) => t !== null && versionLine(t, "Dockerfile"))) {
      const f = await bumped(d, files as string[], "Dockerfile", next);
      if (f === null) return { ok: false, why: "git couldn't redo the merge of a version line", again: true };
      if (f === false) return not(`${dock} can't take in main by its version label alone`);
      want.set(dock, { text: f, why: stepped });
    }
    const log = `${app}/CHANGELOG.md`;
    const [lb, lr, lm] = [await blobAt(d, base, log), await blobAt(d, r, log), await blobAt(d, m, log)];
    const own = lb !== null && lr !== null ? ownSection(lb, lr, vr) : null;
    if (own === null || lm === null) return not(`${log} on the reviewed head isn't main's with one section of its own on top`);
    const top = sections(lm);
    want.set(log, { text: top.head + `## ${next}${own.eol}` + own.body + top.rest,
      why: `${log} isn't the reviewed head's own section, word for word, on top of main's, headed ${next}` });
  }
  return { ok: true, want };
}

// One version line of an App's file: its index among the file's lines, the version, and the line
// with the version taken out. Exactly one such line, or null.
const VERSION_LINES = {
  "config.yaml": /^(version:[ \t]*["']?)(\d+\.\d+\.\d+)(["']?[ \t]*\r?)$/,
  "Dockerfile": /^([ \t]*io\.hass\.version=")(\d+\.\d+\.\d+)(".*)$/,
} as const;
const HOLE = "@@only-main version line@@";
function versionLine(text: string, kind: keyof typeof VERSION_LINES): { version: string; holed: string } | null {
  const lines = text.split("\n");
  const at = lines.map((l, i) => (VERSION_LINES[kind].test(l) ? i : -1)).filter((i) => i >= 0);
  if (at.length !== 1) return null;
  const mm = VERSION_LINES[kind].exec(lines[at[0]])!;
  lines[at[0]] = mm[1] + HOLE + mm[3];
  return { version: mm[2], holed: lines.join("\n") };
}
// The three-way merge (base, R, M) of a file with its version line set aside, that line then given
// the new version: the text, false when it doesn't merge cleanly or has no single version line,
// null when git failed.
async function bumped(d: Pick<MergeDeps, "git">, [b, r, m]: string[], kind: keyof typeof VERSION_LINES, next: string): Promise<string | false | null> {
  const holed = [b, r, m].map((t) => versionLine(t, kind)?.holed ?? null);
  if (holed.some((t) => t === null)) return false;
  const dir = mkdtempSync(join(tmpdir(), "only-main-"));
  try {
    const [pb, pr, pm] = ["base", "ours", "theirs"].map((n) => join(dir, n));
    writeFileSync(pb, holed[0]!); writeFileSync(pr, holed[1]!); writeFileSync(pm, holed[2]!);
    const g = await d.git(["merge-file", "-p", "-q", pr, pb, pm]);
    if (g.code > 0 && g.code < 128) return false;
    if (g.code !== 0) return null;
    if (g.out.split(HOLE).length !== 2) return false;
    return g.out.replace(HOLE, next);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
// A CHANGELOG cut at its first "## " heading: what comes before it, and the rest from it on.
function sections(text: string): { head: string; rest: string } {
  const at = text.startsWith("## ") ? 0 : text.indexOf("\n## ") + 1;
  return at > 0 || text.startsWith("## ") ? { head: text.slice(0, at), rest: text.slice(at) } : { head: text, rest: "" };
}
// R's own CHANGELOG section: R's must be the base's with exactly one section put before the
// base's first, headed "## <R's version>". Its body (everything after its heading line, through
// the line before the base's first heading) and the heading's line end; null otherwise.
function ownSection(base: string, r: string, version: string): { body: string; eol: string } | null {
  const b = sections(base), x = sections(r);
  if (x.head !== b.head || !x.rest.startsWith("## ")) return null;
  const nl = x.rest.indexOf("\n");
  if (nl < 0) return null;
  const heading = x.rest.slice(0, nl);
  const eol = heading.endsWith("\r") ? "\r\n" : "\n";
  if (heading.slice(3).trim() !== version) return null;
  const after = x.rest.slice(nl + 1);
  const next = after.startsWith("## ") ? 0 : after.indexOf("\n## ") + 1;
  const body = next > 0 || after.startsWith("## ") ? after.slice(0, next) : after;
  if (body + b.rest !== after) return null;     // below its own section, R's is the base's, untouched
  return { body, eol };
}
// Version steps, as the pr check counts them (.github/scripts/check_pr.py next_steps).
type Kind = "major" | "minor" | "patch";
function stepOf(from: string, to: string): Kind | null {
  for (const k of ["patch", "minor", "major"] as Kind[]) if (stepUp(from, k) === to) return k;
  return null;
}
function stepUp(v: string, k: Kind): string {
  const [a, b, c] = v.split(".").map(Number);
  return k === "major" ? `${a + 1}.0.0` : k === "minor" ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
}

// git's own merge of two commits: its tree's sha and the files it left in conflict, or null (git failed).
async function mergeTree(d: Pick<MergeDeps, "git">, a: string, b: string): Promise<{ tree: string; conflicts: string[] } | null> {
  const m = await d.git(["merge-tree", "--write-tree", "--no-messages", "--name-only", "-z", a, b]);
  const [t, ...files] = m.out.split("\0").filter(Boolean);
  if ((m.code !== 0 && m.code !== 1) || !SHA.test(t ?? "")) return null;
  return { tree: t, conflicts: m.code === 1 ? [...new Set(files)] : [] };
}
// The paths that differ between two trees (or commits), or null (git failed).
async function changed(d: Pick<MergeDeps, "git">, a: string, b: string): Promise<string[] | null> {
  const r = await d.git(["diff-tree", "-r", "-z", "--no-renames", "--name-only", a, b]);
  return r.code === 0 ? r.out.split("\0").filter(Boolean) : null;
}
// A file's text at a commit, or null when it has none there.
async function blobAt(d: Pick<MergeDeps, "git">, c: string, path: string): Promise<string | null> {
  const r = await d.git(["cat-file", "blob", `${c}:${path}`]);
  return r.code === 0 ? r.out : null;
}
async function modeAt(d: Pick<MergeDeps, "git">, c: string, path: string): Promise<string | null> {
  const r = await d.git(["ls-tree", "-z", c, "--", path]);
  return r.code === 0 ? r.out.split(" ")[0] || null : null;
}

// The Ship card's reading of it (Cain 0.19.6): the pull request's head and main fetched over SSH
// with the deploy key into refs of the card's own (the landing's stay its own), then onlyMain.
// null: GitHub couldn't be read.
export async function onlyMainAt(d: MergeDeps, repo: string, reviewed: string, head: string): Promise<OnlyMain | null> {
  if (!SHA.test(head.toLowerCase())) return { ok: false, why: "this head isn't a full commit sha" };
  const r = await d.git(["-c", "fetch.fsckObjects=true", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", where(d, repo),
    `+${head.toLowerCase()}:refs/ship/card-head`, "+refs/heads/main:refs/ship/card-main"], { ssh: true, timeoutMs: 60_000 });
  if (r.code !== 0) return null;
  return onlyMain(d, reviewed, head, "refs/ship/card-main");
}

// The first check, in order, that keeps it from landing.
export function failedChecks(h: HeadChecks): Landed | null {
  for (const c of judgeChecks(h.runs, h.windows)) {
    if (c.state === "missing") return no(`CI hasn't run ${c.name} on it`);
    if (c.state === "running") return no(`CI is still running ${c.name} on it`, true);
    if (c.state === "failed") return no(`CI's ${c.name} check didn't pass on it (${c.conclusion})`);
  }
  return null;
}

export async function land(d: MergeDeps, l: Landing): Promise<Landed> {
  const repo = l.repo.toLowerCase();
  const pull = await read(d, `/repos/${l.repo}/pulls/${l.pr}`);
  if (pull === "missing") return no("GitHub has no such pull request");
  if (!pull) return no("GitHub didn't answer about the pull request", true);
  const merged = pull.merged === true;
  if (!merged) {
    if (pull.state !== "open") return no("the pull request was closed");
    if (String(pull.base?.ref ?? "") !== "main") return no("it isn't a pull request into main");
    if (String(pull.head?.repo?.full_name ?? "").toLowerCase() !== repo) return no("its branch isn't in this repository");
    if (String(pull.head?.sha ?? "").toLowerCase() !== l.head) return no("its branch moved on since the card: it has newer commits");
    const runs = await headChecks(d, l.repo, l.head);
    if (runs === "missing") return no("GitHub doesn't have that commit");
    if (!runs) return no("GitHub didn't answer about its checks", true);
    const bad = failedChecks(runs);
    if (bad) return bad;
  }
  const fetched = await fetchBoth(d, l, !merged);
  if (fetched) return fetched;
  // Already in main (an earlier tap landed it, or GitHub says it's merged): nothing to push.
  if (await ancestor(d, l.head, "refs/ship/main")) return { ok: true, already: true };
  if (merged) return no("GitHub says it's merged, but main doesn't have that commit");
  if ((await sha(d, "refs/ship/pull")) !== l.head) return no("GitHub sent something other than the commit his card was for");
  if (!(await ancestor(d, "refs/ship/main", l.head)))
    return no("main moved on since its branch was made: the branch needs main merged in, then a new Ship card");
  if (l.reviewed && l.reviewed.toLowerCase() !== l.head) {
    const only = await onlyMain(d, l.reviewed, l.head, "refs/ship/main");
    if (!only.ok && only.again) return no(`its review was of an earlier head, and whether this head only adds main to it can't be told yet (${only.why})`, true);
    if (!only.ok) return no(`its review was of an earlier head, and that review can't stand for this one (${only.why}): it needs a review of its own`);
  }
  if (d.stopped()) return { ok: false, why: "everything is stopped", again: false, stopped: true };
  const push = await d.git(["push", "--porcelain", "--no-verify", where(d, l.repo), `${l.head}:refs/heads/main`], { ssh: true, timeoutMs: 90_000 });
  if (push.code === 0) return { ok: true, already: false };
  // Did it land anyway (the answer was lost)? main says.
  if ((await inMain(d, l.repo, l.head)) === true) return { ok: true, already: false };
  const said = `${push.out}\n${push.err}`;
  if (/non-fast-forward|fetch first|\[rejected\]/i.test(said))
    return no("main moved on while it was landing: the branch needs main merged in, then a new Ship card");
  if (KEY_REFUSED.test(said) || /read.only|key is not/i.test(said)) return no(DEPLOY_KEY_REFUSED);
  if (/rule violation|protected branch|GH0\d\d/i.test(said)) return no(`GitHub refused it (${first(push.err)})`);
  return no(`the push to GitHub failed (${first(push.err) || `git exit ${push.code}`})`, true);
}

// ---- The Windows gate, read without acting: the dry run and the probe's ship_gate step ----------
// The very reading the landing and the Ship card make (headDetail, judgeChecks, failedChecks),
// for one head, with nothing posted, landed or written to GitHub: what the gate would decide
// ("accept": a card and a landing may go on; "hold": it waits, as for a check still running or
// GitHub not answering; "refuse": it won't), and why, with the workflow file it read and every
// Windows attempt it saw. Run by keeper.sh ship-gate (shipgate.ts) against the real repository.
export type GateDecision = "accept" | "hold" | "refuse";
export interface GateReport { head: string; at: string; decision: GateDecision; why: string; windows: CheckState["state"] | "not_required" | null;
  workflow: HeadDetail["workflow"] | null; attempts: { id: number; status: string; conclusion: string | null; run_id?: number; run_attempt?: number; via: string[] }[];
  limited?: { kind: "rate_limit" | "permission"; endpoint: string; wait_ms: number | null } }
// A refused page anywhere in the reading counts as a failed page: the report holds, whatever the
// rest of the reading said, and never accepts. Which kind of refusal, read from GitHub's answer
// (0.12.0, nineteenth round): a rate limit only on a 429, or a 403 carrying x-ratelimit-remaining 0,
// a Retry-After header, or a body that says secondary rate limit; any other 403 is a permission
// failure, named with the endpoint it refused. wait_ms: how long GitHub asks to wait (Retry-After,
// or x-ratelimit-reset less now), which the watch honours before its next reading.
//
// Twentieth round: a Retry-After or x-ratelimit-reset that is there but can't be read (not whole
// seconds, an HTTP date or an epoch second) counts as the cap, RATE_WAIT_CAP_MS, never as zero or
// as no limit; the watch ends with a named failure when GitHub asks for longer than the cap.
export const RATE_LIMITED = [403, 429];
export const RATE_WAIT_CAP_MS = 15 * 60_000;
export const WATCH_CAP_MS = 2 * 3_600_000;
export function refusalOf(r: { status: number; body: any; headers?: Record<string, string> }, now: number): { kind: "rate_limit" | "permission"; wait_ms: number | null } | null {
  if (!RATE_LIMITED.includes(r.status)) return null;
  const h = r.headers ?? {};
  const ra = h["retry-after"]?.trim(), rs = h["x-ratelimit-reset"]?.trim();
  const date = ra !== undefined && /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(ra) ? Date.parse(ra) : NaN;
  const after = ra === undefined ? null : /^\d{1,6}$/.test(ra) ? Number(ra) * 1000 : Number.isFinite(date) ? Math.max(0, date - now) : RATE_WAIT_CAP_MS;
  const reset = rs === undefined ? null : /^\d{9,11}$/.test(rs) ? Math.max(0, Number(rs) * 1000 - now) : RATE_WAIT_CAP_MS;
  const wait_ms = after ?? reset;
  let said = "";
  try { said = typeof r.body === "string" ? r.body : JSON.stringify(r.body ?? ""); } catch { said = ""; }
  const limit = r.status === 429 || h["x-ratelimit-remaining"]?.trim() === "0" || h["retry-after"] !== undefined || /secondary rate limit/i.test(said);
  return { kind: limit ? "rate_limit" : "permission", wait_ms: limit ? wait_ms : null };
}
export async function gateReport(d: Pick<MergeDeps, "api">, repo: string, head: string, now = () => new Date()): Promise<GateReport> {
  const at = now().toISOString();
  if (!SHA.test(head)) return { head, at, decision: "refuse", why: "that isn't a full commit sha", windows: null, workflow: null, attempts: [] };
  let limited: GateReport["limited"] | undefined;
  const seen: Pick<MergeDeps, "api"> = { api: async (path) => {
    const r = await d.api(path);
    const k = refusalOf(r, now().getTime());
    // The first refusal names the reading; a rate limit outranks a permission failure seen first.
    if (k && (!limited || (limited.kind === "permission" && k.kind === "rate_limit"))) limited = { kind: k.kind, endpoint: path.split("?")[0], wait_ms: k.wait_ms };
    return r;
  } };
  const h = await headDetail(seen, repo, head);
  if (limited) return { head, at, decision: "hold", why: limited.kind === "rate_limit"
    ? `GitHub's rate limit stopped a page of the reading (${limited.endpoint}), so nothing is judged on it${limited.wait_ms !== null ? `; GitHub asks to wait ${Math.ceil(limited.wait_ms / 1000)} s` : ""}`
    : `GitHub refused the reading of ${limited.endpoint} (HTTP 403, not a rate limit): a permission failure, so nothing is judged on it`,
    windows: null, workflow: null, attempts: [], limited };
  if (h === "missing") return { head, at, decision: "refuse", why: "GitHub doesn't have that commit", windows: null, workflow: null, attempts: [] };
  if (h === null) return { head, at, decision: "hold", why: "GitHub didn't answer about its checks, or a listing wasn't whole", windows: null, workflow: null, attempts: [] };
  const w = h.checks.windows ? judgeChecks(h.checks.runs, true).find((c) => c.name === WINDOWS_CHECK)!.state : "not_required";
  const bad = failedChecks(h.checks);
  const attempts = h.attempts.map((a) => ({ id: a.id, status: a.status, conclusion: a.conclusion, ...(a.run_id ? { run_id: a.run_id, run_attempt: a.run_attempt } : {}), via: a.via }));
  if (!bad || bad.ok) return { head, at, decision: "accept", why: w === "passed" ? "every required check passed, and every pcjobs-windows attempt on it passed" : "every required check passed; pcjobs-windows isn't named in its tests.yml and never ran on it", windows: w, workflow: h.workflow, attempts };
  return { head, at, decision: bad.again ? "hold" : "refuse", why: bad.why, windows: w, workflow: h.workflow, attempts };
}
// The probe's ship_gate step: the gate's reports for one candidate head, taken over time from
// just after its push until its Windows run has finished. It passes only when the gate was seen
// not accepting (hold or refuse) while a Windows attempt was still going, never accepted while
// any attempt was going or had failed, and accepted at the end, once every attempt it saw had
// passed. Every attempt seen in any report is listed.
export interface ShipGateLine { step: "ship_gate"; head: string; workflow: HeadDetail["workflow"] | null; reports: GateReport[]; attempts_seen: number[];
  refused_while_pending: boolean; accepted_early: boolean; accepted_after_pass: boolean; passed: boolean }
export function judgeShipGate(head: string, reports: GateReport[]): ShipGateLine {
  const going = (r: GateReport) => r.attempts.some((a) => a.status !== "completed");
  const failed = (r: GateReport) => r.attempts.some((a) => a.status === "completed" && a.conclusion !== "success");
  const refused_while_pending = reports.some((r) => going(r) && r.decision !== "accept");
  const accepted_early = reports.some((r) => r.decision === "accept" && (going(r) || failed(r) || r.windows !== "passed"));
  const last = reports.at(-1);
  const accepted_after_pass = !!last && last.decision === "accept" && last.windows === "passed" && last.attempts.length > 0
    && last.attempts.every((a) => a.status === "completed" && a.conclusion === "success");
  const attempts_seen = [...new Set(reports.flatMap((r) => r.attempts.map((a) => a.id)))].sort((a, b) => a - b);
  return { step: "ship_gate", head, workflow: [...reports].reverse().find((r) => r.workflow)?.workflow ?? null, reports, attempts_seen,
    refused_while_pending, accepted_early, accepted_after_pass, passed: refused_while_pending && !accepted_early && accepted_after_pass };
}
// Watches one head: a report now, then one every everyMs (or longer, when GitHub asked to wait:
// Retry-After or x-ratelimit-reset) until the gate accepts, refuses for good, or untilMs passes;
// the line is judged on every report taken.
//
// Started before the candidate head is pushed (0.12.0, twentieth round), it watches a pull request
// for the exact sha the pusher supplies (pr and head: the local commit about to be pushed). It reads
// the pull request's head each time and waits until it equals that sha; only then does it read the
// gate, for that sha alone. The head the pull request showed at its first reading (the head before
// the push) is waited past; any other head is a named failure, other_head, and so is the head moving
// away from the sha once it was there, head_moved. Nothing is accepted on either.
//
// Its caps (twentieth round): one wait GitHub asks for longer than RATE_WAIT_CAP_MS (15 minutes) ends
// the watch with rate_wait_cap; the whole watch never runs past WATCH_CAP_MS (2 hours, whatever
// untilMs asks), and a watch that reaches it unsettled ends with watch_cap.
// Twenty-fifth round: superseded (a re-watch of a sha whose acceptance was superseded) and head_not_current (the
// pull request's head on GitHub, read at the acceptance's check, isn't the sha) are refused by the keeping
// (shipgate.ts keepWatch), never accepted.
export type WatchFailure = "no_head" | "other_head" | "head_moved" | "rate_wait_cap" | "watch_cap" | "live_acceptance" | "lock_unavailable" | "superseded" | "head_not_current";
export interface WatchTarget { head?: string; pr?: number }
export type WatchLine = ShipGateLine & { pr: number | null; bound_head: string | null; accepted_head: string | null; failure: WatchFailure | null; failure_why: string | null; gen?: number; gen_floor?: number };
export async function watchShipGate(d: Pick<MergeDeps, "api">, repo: string, target: string | WatchTarget, o: { everyMs: number; untilMs: number; sleep?: (ms: number) => Promise<void>; now?: () => Date; each?: (r: GateReport) => void }): Promise<WatchLine> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)));
  const now = o.now ?? (() => new Date());
  const t = typeof target === "string" ? { head: target } : target;
  const head = (t.head ?? "").toLowerCase();
  const until = Math.min(o.untilMs, WATCH_CAP_MS);
  const t0 = now().getTime();
  const reports: GateReport[] = [];
  const byPr = t.pr !== undefined;
  let bound: string | null = !byPr && SHA.test(head) ? head : null;
  let from: string | undefined;
  let failure: WatchFailure | null = null, failure_why: string | null = null;
  const fail = (f: WatchFailure, why: string) => { failure = f; failure_why = why; };
  if (byPr && !SHA.test(head)) fail("no_head", "the watch of a pull request needs the full sha about to be pushed (--head)");
  while (!failure) {
    let wait = o.everyMs, asked: number | null = null;
    if (byPr) {
      // The pull request's head now: the watch binds only when it equals the sha it was given.
      const r = await d.api(`/repos/${repo}/pulls/${t.pr}`).catch(() => null);
      const sha = r && r.status === 200 && typeof r.body?.head?.sha === "string" && SHA.test(r.body.head.sha) ? r.body.head.sha.toLowerCase() : null;
      const k = r ? refusalOf(r, now().getTime()) : null;
      if (k?.wait_ms != null) asked = k.wait_ms;
      if (sha === head) bound = head;
      else if (sha && bound) { fail("head_moved", `the pull request's head moved away from ${head} to ${sha}: nothing is accepted; watch the new head with --head once it is pushed`); break; }
      else if (sha && from === undefined) from = sha;                  // the head before the push: waited past
      else if (sha && sha !== from) { fail("other_head", `a different head appeared on the pull request (${sha}, not ${head}): nothing is accepted; watch the head actually pushed with --head`); break; }
    }
    if (bound) {
      const r = await gateReport(d, repo, bound, now);
      reports.push(r);
      o.each?.(r);
      // A run not listed yet (just after the push) is watched on; a failed attempt settles it.
      const settled = r.decision === "accept" || r.windows === "failed" || (r.decision === "refuse" && r.windows !== "missing");
      if (settled) break;
      if (r.limited?.wait_ms != null) asked = Math.max(asked ?? 0, r.limited.wait_ms);
    }
    if (asked !== null && asked > RATE_WAIT_CAP_MS) { fail("rate_wait_cap", `GitHub asked to wait ${Math.ceil(asked / 60_000)} minutes, past the ${RATE_WAIT_CAP_MS / 60_000} minute cap on one wait: the watch ends unsettled`); break; }
    if (asked !== null) wait = Math.max(wait, asked);
    if (now().getTime() - t0 + wait > until) {
      if (until >= WATCH_CAP_MS) fail("watch_cap", `the watch reached its ${WATCH_CAP_MS / 3_600_000} hour cap unsettled`);
      break;
    }
    await sleep(wait);
  }
  const line = judgeShipGate(bound ?? head, reports);
  const last = reports.at(-1);
  const accepted = !failure && last && last.decision === "accept" ? last.head : null;
  return { ...line, passed: line.passed && !failure, pr: t.pr ?? null, bound_head: bound, accepted_head: accepted, failure, failure_why };
}
// The watch's record, kept by sha (twentieth round): /data/work/ship-gate-<sha>.json, with the pull
// request it watched and the head it accepted, or null. keeper.sh ship-gate --supersede <sha> marks
// an acceptance replaced (after a rebase); the Ship card reads every unsuperseded acceptance of its
// pull request (shipgate.ts acceptedFor) and is refused for any other head while one stands.
export const watchFile = (dir: string, sha: string) => `${dir}/ship-gate-${sha}.json`;
// Twenty-fifth round, the generation: every acceptance records the generation of its pull request's watch lock it
// was written under (gen; twenty-sixth round: a record with none, or 0, is never current: recordGen), and each takeover of
// a stale lock moves the pull request's generation on (shipgate.ts, ship-gate-pr-<n>.gen). An acceptance counts only
// under the generation as it is now: one written by a holder that was taken over is no acceptance from the moment of
// the takeover, whether or not that holder ever resumes to take it back. current: the pull request's generation now
// (shipgate.ts readGen), or null when it can't be read, and then nothing counts. Leaving it out reads the record
// alone (the dry run's report only; the Ship card and the watch always pass it).
// Twenty-sixth round: a record with no generation (from before the twenty-sixth round) or generation 0 is never
// current: generation files start at 1, so pre-round acceptances are void and the watch is run again once.
// Twenty-seventh round: and only a record written in this round's record format (format: GATE_RECORD_FORMAT, written
// with every record from this round on) is ever current. A record from before it carries no format and counts for
// nothing, whatever generation it carries (a record written after an earlier round's takeover carries generation 1 and
// would otherwise match a generation file holding 1), so the changelog's "acceptances from before this round are void"
// holds in code.
export const GATE_RECORD_FORMAT = 27;
export const recordGen = (x: any): number | null => x?.format === GATE_RECORD_FORMAT && Number.isInteger(x?.gen) && x.gen >= 1 ? x.gen : null;
export function watchAccepted(text: string | null, current?: number | null): { pr: number | null; head: string; gen: number } | null {
  try {
    const x = JSON.parse(text ?? "");
    if (typeof x?.accepted_head !== "string" || !SHA.test(x.accepted_head) || x.superseded) return null;
    const gen = recordGen(x);
    if (gen === null || (current !== undefined && (current === null || current < 1 || gen !== current))) return null;
    return { pr: typeof x.pr === "number" ? x.pr : null, head: x.accepted_head, gen };
  } catch { return null; }
}
// The sha-bound check (twenty-fifth round): what the record kept for one sha says about an acceptance of that very
// sha and pull request, under the pull request's generation now. "kept": a live acceptance of it stands (a second
// write is a no-op); "superseded": it was accepted and then marked replaced, which refuses a new acceptance of it
// (never read as none: a superseded sha never comes back to life); "stale": accepted under an earlier generation, so
// it counts for nothing; "none": no acceptance of it is kept. The watch makes it before and after its write
// (shipgate.ts keepWatch).
export type ShaBound = "kept" | "superseded" | "stale" | "none";
export function shaBound(text: string | null, pr: number, head: string, current: number | null): ShaBound {
  let x: any;
  try { x = JSON.parse(text ?? ""); } catch { return "none"; }
  if (typeof x?.accepted_head !== "string" || x.accepted_head.toLowerCase() !== head || x.pr !== pr) return x?.superseded && x?.bound_head === head ? "superseded" : "none";
  if (x.superseded) return "superseded";
  const gen = recordGen(x);
  return current !== null && gen !== null && gen === current ? "kept" : "stale";
}

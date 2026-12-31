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
//     version step and CHANGELOG order that needs, or a first patch step it was reviewed without (onlyMain);
//   - right before the push: nothing is stopped, and the main it lands on is kept in the link's own
//     landing record (landingLog), durably, before main is changed (Cain 0.20.2).
// The push itself is a plain fast-forward, never forced: if main moved meanwhile, git
// refuses it (on a review of an earlier head, its lease names the main it judged, so it goes
// only from that one). A push that fails ambiguously (a timeout) is settled by reading main
// again. Nothing here retries a push.
import { closeSync, existsSync, fsyncSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { claimsReview } from "../gate/cain";
import { syncFolder } from "./auth";
import { drillRule, noteRule, NOTES, stamp, StampRefusal, stampTrailers, stepUp, type Kind, type Tree } from "./release";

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
  git: (args: string[], o?: { ssh?: boolean; timeoutMs?: number; env?: Record<string, string> }) => Promise<Git>;   // env: added to its own (onlyMain's PINNED_ENV)
  stopped: () => boolean;
  remote?: (repo: string) => string;   // where git fetches and pushes; GitHub over SSH unless a test says
  tz?: string;                         // his time zone, for when GitHub's read limit returns (limitWatch)
  landings?: Landings;                 // the link's own landing record (Cain 0.20.2): without it nothing lands
}
// The link's landing record (Cain 0.20.2). main is locked so that only the link lands pull requests, so
// the main each head landed on is known only here: kept at each landing, before main is changed, and
// read back when that head's Ship card is shown again (onlyMain). History after the landing is never
// used for it: a fast-forward can put a side branch on main's first-parent line and hide a real main.
// keep: throws when the record can't be kept durably (then nothing lands). before: the main the head
// landed on, null when none was kept, "unreadable" when the record can't be read.
export interface Landings {
  keep: (head: string, before: string) => void;
  before: (head: string) => string | null | "unreadable";
}
// The record as a file of the link's own (root's, in its 0700 folder, the file 0600): one JSON line per
// landing, {"head", "before", "at"}, appended and synced (and its folder synced when it is new). Read
// back, the newest line for a head wins (an earlier push of it that failed is followed by the one that
// landed). A last line with no line end is a write cut off before its push, which never went: it is
// left out, and cut away at the next keep. Any other line that doesn't read as a landing makes the whole
// record unreadable.
export function landingLog(path: string, sync: (dir: string) => void = syncFolder): Landings {
  return {
    keep: (head, before) => {
      const h = head.toLowerCase(), b = before.toLowerCase();
      if (!SHA.test(h) || !SHA.test(b)) throw new Error("a landing is kept only by full commit shas");
      let made = false;
      try {
        // A write cut off at the end (its push never went) is cut away first, so the line below starts clean.
        const text = statSync(path).size > 0 ? readFileSync(path, "utf8") : "";
        if (text && !text.endsWith("\n")) truncateSync(path, Buffer.byteLength(text.slice(0, text.lastIndexOf("\n") + 1)));
      } catch (e: any) { if (e?.code === "ENOENT") made = true; else throw e; }
      const fd = openSync(path, "a", 0o600);
      try { writeSync(fd, `${JSON.stringify({ head: h, before: b, at: new Date().toISOString() })}\n`); fsyncSync(fd); }
      finally { closeSync(fd); }
      if (made) sync(dirname(path));
    },
    before: (head) => {
      let text: string;
      try { text = readFileSync(path, "utf8"); } catch (e: any) { return e?.code === "ENOENT" ? null : "unreadable"; }
      const lines = text.split("\n");
      lines.pop();                                    // after the last line end: empty, or a write cut off
      let found: string | null = null;
      for (const line of lines) {
        if (!line.trim()) continue;
        let x: any;
        try { x = JSON.parse(line); } catch { return "unreadable"; }
        if (typeof x?.head !== "string" || typeof x?.before !== "string" || !SHA.test(x.head) || !SHA.test(x.before)) return "unreadable";
        if (x.head.toLowerCase() === head.toLowerCase()) found = x.before.toLowerCase();
      }
      return found;
    },
  };
}
// reviewed (0.19.6): the earlier head of this pull request its review was of, when the card's head
// only adds main to it (onlyMain); checked again here before anything is pushed.
// clean: for a version step added after the review (onlyMain's added), whether every review of the reviewed head is still clean,
// read at the tap (core.ts uncleanOf): its refusal, again when the reviews only can't be read right now, or null. Missing: that step never lands.
export interface Unclean { why: string; again: boolean }
export interface Landing { repo: string; pr: number; head: string; reviewed?: string; clean?: () => Unclean | null }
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
// null, and the gate holds.
// Few reads: every edit of a pull request adds a run to its head. So with two or more runs that passed at their
// only attempt, the head's check runs of every name are listed once, after the runs, when all the jobs of those
// exist. Such a run's own jobs stay unread when that shows its jobs and no Windows job (noWindows); it still counts
// toward ATTEMPT_LISTS. A run that ended any other way is always read, whatever is listed for it, and so is every
// run of the workflow the Windows job is in: one that passed can still hold a skipped or an excused Windows job.
const ATTEMPT_LISTS = 30;
const once = (r: any, head: string) => r?.head_sha === head && r.run_attempt === 1 && r.status === "completed" && r.conclusion === "success" && Number.isInteger(r.check_suite_id)
  && typeof r.path === "string" && !r.path.includes(TESTS_YML);
function noWindows(r: any, head: string, all: any[]): boolean {
  const own = all.filter((c) => c?.check_suite?.id === r.check_suite_id);
  return once(r, head) && own.length > 0 && own.every((c) => c.status === "completed" && typeof c.name === "string" && c.name !== WINDOWS_CHECK);
}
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
  const every = runs.filter((r) => once(r, head)).length < 2 ? []
    : await pagesOf(d, (page) => `/repos/${repo}/commits/${head}/check-runs?app_id=${ACTIONS_APP}&filter=all&per_page=100&page=${page}`, "check_runs");
  if (every === null || every === "missing") return null;
  let lists = 0;
  for (const r of runs) {
    if (r?.head_sha !== head) continue;
    if (noWindows(r, head, every)) { if (++lists > ATTEMPT_LISTS) return null; continue; }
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
// Limited, in place of null, when it was GitHub's read limit that refused one of these reads.
export interface HeadChecks { runs: any[]; windows: boolean }
export interface Limited { limit: string }
export async function headChecks(d: Pick<MergeDeps, "api" | "tz">, repo: string, head: string): Promise<HeadChecks | Limited | "missing" | null> {
  const seen = limitWatch(d), h = await headDetail(seen, repo, head), limit = seen.limit();
  if (h === null) return limit === null ? null : { limit };
  return h === "missing" ? h : h.checks;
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
// when H differs from R by merges of main and the release bookkeeping they need, and nothing else.
// Its first outside review (round 1) made each of these exact:
//   - the copy first: it isn't shallow, it has no info/attributes of its own, and R, H and main
//     are all commits in it (cat-file -e); R is an ancestor of H;
//   - the walk: R is on H's first-parent chain within WALK_MAX commits; each commit from H back to
//     R along it has one parent or two, and each merge's second parent is a
//     commit of main (an ancestor of the main read here) that the newest main merged also has;
//   - one merge base: every three-way merge (each one on the chain, and R with the newest main N)
//     and the test of which versions R changed use the one base merge-base --all gives; two or
//     more (a criss-cross) refuses;
//   - the exempt paths, from the base B of R and N, R and N alone (never from H): for each App
//     folder at the repo root whose config.yaml version both R and N changed from B, exactly its
//     config.yaml, Dockerfile and CHANGELOG.md, case and all, and for Harness the one line of its package
//     that says the same number (versionFiles). Nothing else is exempt;
//   - conflicts: every path git's merge-tree leaves in conflict (its staged entries and each
//     CONFLICT message's paths: contents, rename/delete, modify/delete, mode, binary, file and
//     directory) outside the exempt paths refuses, on every merge of the chain and on R with N;
//   - entries: every path but the exempt ones has, in each merge on the chain, exactly the tree
//     entry (mode, type, object) of git's own merge of its parents; in each one-parent commit,
//     exactly its parent's (and the commit changes an exempt path); in H, exactly that of git's
//     merge of R with N. Each exempt path, in every commit of the chain, is a regular 100644 file;
//     in H it holds exactly the bytes releaseBook computes. A mode flip, a symlink, a gitlink, a
//     rename to or from an exempt path, or git's own conflict markers left in one, refuses;
//   - git can't be steered: each merge-tree, merge-file, ls-tree, hash-object and the rest runs
//     with attributes from the empty tree (--attr-source and GIT_ATTR_SOURCE, no system file, no
//     core.attributesFile) and config pinned (no system or global config, merge.renames,
//     merge.directoryRenames, merge.renormalize=false, merge.conflictStyle, core.autocrlf), the
//     same invocation on the card and at the landing (PINNED);
//   - fail closed: every git call's exit code and the shape of its output are checked. Anything
//     unexpected is an error, and only an explicit "yes" lets the review stand.
// A step added after the review: R may have been reviewed with no version step for an App (Cain
// or Harness, no other) whose shipped files it changes. H may then carry one, for one App only, made in a commit of
// its own or in a merge of main, and that App's version files join the exempt ones only when H's version there isn't N's:
//   - config.yaml and the Dockerfile's label (and Harness's __version__ line) at exactly one patch step above N's, as above;
//   - CHANGELOG.md is N's, byte for byte, with exactly one new section on top, "## <that version>". No review
//     read its words, so they must fit addedNotes, and "yes" hands them back (added) for the Ship card to show;
//   - no merge need be on the chain, since R may hold main already: N is then the main R came from. A merge on it
//     must bring in main R's line doesn't have yet: one of an older main would count main's own changes as R's;
//   - an App R changed with no step that H leaves without one refuses: two Apps that both lack one need a review.
// R off H's first-parent line (Cain 0.35.43): R was joined in as a merge's second parent, or behind another join. H is then
// judged by what it holds, not by the order of its joins (joined, madeByRule):
//   - every commit that neither R nor main has, WALK_MAX at most, is a merge of two parents, each on main, in R's history, or
//     another such merge; R itself isn't in main;
//   - one newest main holds every other main merged and the main R came from;
//   - each merge is held as one on the chain is, and since all of them reach main's history, its exempt files are all git's own
//     merge, or byte for byte what is asked of H, for the part of R and the main it holds itself. So no file or version in it
//     comes from what another join made;
//   - H is held to a fresh merge of R with that newest main, as above, whatever the merges between held. A step added after
//     the review isn't taken.
// A later main asks for a new number the same way: the step is always counted from the newest main merged.
// Nothing else (another file or line, a CHANGELOG whose text differs, a version that isn't one
// step above main's, a merge of another branch, a hand-resolved conflict elsewhere) passes: that
// head needs a review of its own, as before. Its checks are judged on H itself, as for any head,
// and main must still be an ancestor of H.
// A head already in main (it landed but never installed, so its card is shown again, Cain 0.20.2) is
// judged the same way against the main it landed on, as the link recorded it at that landing
// (Landings), never against main now and never from history: commits that main had are main, and
// everything else since R is checked by these rules. A head in main with no recorded landing (one that
// landed before the record was kept) is refused by name: only a fresh review of it can card it again.
// "yes": it only adds main and its bookkeeping. "no": it doesn't, why in plain words. "error": git
// failed or answered in a shape it never should, so it can't be told (trying later may: the
// commits weren't all here, say). Only "yes" counts.
//
// A stamped candidate C (docs/design/build-and-ship.md, 3.4): only a caller that asks (stamped; the lane
// will, nothing does yet) gets this judgment, never a head by its commit message, which anyone can write.
// Every other caller's rules are those above. R is the reviewed head the caller names, N main as read here:
//   - the graph: C has one parent, P. P is R itself when R holds N, or else the merge of R (first) and N,
//     with git's own merge tree and no conflict. No other commit between, and R isn't itself a stamp;
//   - C's message is exactly the stamp's, naming R and N;
//   - the unstamped change follows the note rule by itself: R against the main it came from, P against N;
//   - C's tree is P's with exactly the stamp computed here from P, and no other path different.
export interface AddedStep { app: string; version: string; notes: string }
export type OnlyMain = { result: "yes"; added?: AddedStep } | { result: "no"; why: string } | { result: "error"; why: string };
export const WALK_MAX = 50;
const NOT_MAIN = "it has a commit since the reviewed head that isn't a merge of main or its version step";
export const NO_LANDING = "it is already in main, and the link kept no record of the main it landed on (it landed before Cain 0.20.2), so only a fresh review of this head can card it again";
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// Every git call onlyMain makes: attributes from the empty tree and config pinned, whatever the copy says.
export const PINNED_ENV: Record<string, string> = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1",
  GIT_ATTR_SOURCE: EMPTY_TREE };
export const PINNED = [`--attr-source=${EMPTY_TREE}`, "-c", "core.attributesFile=/dev/null", "-c", "merge.renames=true",
  "-c", "merge.directoryRenames=conflict", "-c", "merge.renormalize=false", "-c", "merge.conflictStyle=merge",
  "-c", "diff.renames=false", "-c", "core.autocrlf=false", "-c", "core.ignoreCase=false", "-c", "core.precomposeUnicode=false",
  "-c", "core.quotePath=false"];
class Verdict extends Error { constructor(readonly kind: "no" | "error", why: string) { super(why); } }
const refuse = (why: string): never => { throw new Verdict("no", why); };
const broke = (why: string): never => { throw new Verdict("error", why); };
type G = Pick<MergeDeps, "git">;
async function pinned(d: G, args: string[]): Promise<Git> {
  return d.git([...PINNED, ...args], { env: PINNED_ENV, timeoutMs: 60_000 });
}
// A pinned git call that must exit 0 (or one of codes), or it's an error.
async function must(d: G, args: string[], what: string, codes = [0]): Promise<Git> {
  const r = await pinned(d, args);
  if (!codes.includes(r.code)) broke(`git couldn't ${what} (${first(r.err) || `git exit ${r.code}`})`);
  return r;
}

export async function onlyMain(d: G, reviewed: string, head: string, main: string, landings?: Landings, stamped = false): Promise<OnlyMain> {
  return verdict(() => judgeOnlyMain(d, reviewed, head, main, landings, stamped));
}
// Whether a head's own change is a drill release in the note form (release.ts drillRule).
export async function drillRelease(d: G, head: string, main: string): Promise<OnlyMain> {
  return verdict(async () => {
    if (!SHA.test(head) || !SHA.test(main)) refuse("the head or main isn't a full commit sha");
    const onMain = await treeOf(d, main);
    await drillRule(await treeOf(d, await oneBase(d, head, main)), await treeOf(d, head), onMain);
  });
}
async function verdict(judge: () => Promise<void | AddedStep>): Promise<OnlyMain> {
  try { const added = await judge(); return added ? { result: "yes", added } : { result: "yes" }; }
  catch (e) {
    if (e instanceof StampRefusal) return { result: "no", why: e.message };
    if (e instanceof Verdict) return e.kind === "no" ? { result: "no", why: e.message } : { result: "error", why: e.message };
    return { result: "error", why: `the link hit an error (${String(e).slice(0, 80)})` };
  }
}

async function judgeOnlyMain(d: G, reviewed: string, head: string, mainRef: string, landings: Landings | undefined, stamped: boolean): Promise<void | AddedStep> {
  const r = reviewed.toLowerCase(), h = head.toLowerCase();
  if (!SHA.test(r) || !SHA.test(h)) refuse("the reviewed head or this head isn't a full commit sha");
  // The copy: whole, with no attributes of its own.
  const shallow = (await must(d, ["rev-parse", "--is-shallow-repository"], "tell whether its copy is whole")).out.trim();
  if (shallow === "true") broke("the link's copy of the repository is shallow");
  if (shallow !== "false") broke("git couldn't tell whether its copy is whole");
  const gitDir = (await must(d, ["rev-parse", "--absolute-git-dir"], "find its copy")).out.trim();
  if (!gitDir.startsWith("/") || gitDir.includes("\n")) broke("git couldn't find its copy");
  if (existsSync(join(gitDir, "info", "attributes"))) broke("the link's copy has an attributes file of its own (info/attributes)");
  // main, read once: everything below is judged against this one commit.
  const mr = await must(d, ["rev-parse", "--verify", "--quiet", `${mainRef}^{commit}`], "read main", [0, 1]);
  let m = mr.out.trim();
  if (mr.code !== 0 || !SHA.test(m)) broke("the link doesn't have main");
  for (const [c, what] of [[r, "the reviewed head"], [h, "this head"], [m, "main"]] as const)
    if ((await pinned(d, ["cat-file", "-e", `${c}^{commit}`])).code !== 0) broke(`the link doesn't have ${what}'s commit`);
  if (r === h) return stamped ? refuse("it has no stamp on top of the reviewed head") : undefined;
  if (!(await isAncestor(d, r, h))) refuse("the reviewed head isn't in this head's history");
  // Already in main (Cain 0.20.2): judged against the main the link recorded at its landing, and only that.
  if (await isAncestor(d, h, m)) m = await landedOn(d, h, m, landings);
  if (stamped) return judgeStamped(d, r, h, m);

  // The walk: H's first-parent chain back to R, at most WALK_MAX commits.
  const w = await must(d, ["rev-list", "--first-parent", "--parents", `--max-count=${WALK_MAX + 1}`, h], "list this head's commits");
  const lines = w.out.split("\n").filter(Boolean).map((l) => l.split(" "));
  if (!lines.length || lines[0][0] !== h || lines.some((l) => l.some((x) => !SHA.test(x))))
    broke("git listed this head's commits in a shape it never should");
  const at = lines.findIndex((l) => l[0] === r);
  if (at < 0) return held(d, r, h, await joined(d, r, h, m), true);
  const chain = lines.slice(0, at);
  for (let i = 0; i < chain.length; i++) {
    const [, p1, p2, ...more] = chain[i];
    if (!p1 || more.length) refuse(NOT_MAIN);                       // a root commit, or a merge of more than two
    if (p1 !== lines[i + 1][0]) broke("git listed this head's commits in a shape it never should");
    void p2;
  }
  const merges = chain.filter((x) => x.length === 3);
  const newest = merges.length ? merges[0][2] : await oneBase(d, r, m);
  for (const [, , p2] of merges) {
    if (!(await isAncestor(d, p2, m))) refuse("it merges in a commit that isn't on main");
    if (!(await isAncestor(d, p2, newest))) refuse("it merges in a main newer than the newest it merged");
  }
  // Everything since R that main doesn't have is that chain, and nothing else.
  const own = await must(d, ["rev-list", h, `^${r}`, `^${m}`], "list the commits since the reviewed head");
  const mine = new Set(chain.map((x) => x[0]));
  const ownList = own.out.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!ownList.length || ownList.some((c) => !SHA.test(c))) broke("git listed the commits since the reviewed head in a shape it never should");
  if (ownList.some((c) => !mine.has(c))) refuse(NOT_MAIN);
  return held(d, r, h, { chain, newest });
}

// The commits since R when R isn't on H's first-parent line, and the newest main they merge. git lists what neither R
// nor main has; a parent it doesn't list must be proven to be on main or in R's history.
type Since = { chain: string[][]; newest: string };
async function joined(d: G, r: string, h: string, m: string): Promise<Since> {
  if (await isAncestor(d, r, m)) refuse("the reviewed head is already in main, and isn't on this head's first-parent line");
  const l = await must(d, ["rev-list", "--parents", `--max-count=${WALK_MAX + 1}`, h, `^${r}`, `^${m}`], "list the commits since the reviewed head");
  const chain = l.out.split("\n").filter(Boolean).map((x) => x.split(" "));
  if (!chain.length || chain[0][0] !== h || chain.some((x) => x.some((c) => !SHA.test(c))))
    broke("git listed the commits since the reviewed head in a shape it never should");
  if (chain.length > WALK_MAX) refuse(`the reviewed head isn't on this head's first-parent line within ${WALK_MAX} commits`);
  if (chain.some((x) => x.length !== 3)) refuse(NOT_MAIN);             // a commit of its own, a root, or a merge of more than two
  const mine = new Set(chain.map((x) => x[0])), mains: string[] = [];
  for (const p of new Set(chain.flatMap((x) => x.slice(1)))) {
    if (mine.has(p)) continue;
    if (await isAncestor(d, p, m)) mains.push(p);
    else if (!(await isAncestor(d, p, r))) broke("git listed the commits since the reviewed head in a shape it never should");
  }
  let newest = await oneBase(d, r, m);                                 // the main R has: the newest merged must hold it too
  for (const p of mains) if (await isAncestor(d, newest, p)) newest = p;
  for (const p of mains) if (!(await isAncestor(d, p, newest))) refuse("it merges in two mains, and neither holds the other");
  return { chain, newest };
}
// The exempt files of such a join c (got), redo being git's own merge of its parents: all of them redo's, or each exactly what
// the part of R in c, merged with the newest main in c, asks for. Neither of those two commits is a join of the chain.
async function madeByRule(d: G, c: string, r: string, newest: string, exempt: Set<string>, got: Map<string, string>, redo: Map<string, string>, conflicted: Set<string>): Promise<void> {
  const plain = (p: string) => !!got.get(p)?.startsWith("100644 blob ");
  const asGit = (p: string) => plain(p) && !conflicted.has(p) && got.get(p) === redo.get(p);
  if ([...exempt].every(asGit)) return;
  const part = await oneBase(d, c, r), n = await oneBase(d, c, newest);
  const { want } = await releaseBook(d, await oneBase(d, part, n), part, n, await entries(d, n));   // n's entries: no step but R's own
  for (const p of exempt) {
    const w = want.get(p);
    if (w ? got.get(p) !== `100644 blob ${w.oid}` : !asGit(p)) refuse(`a merge in it gives ${p} what neither git's own merge nor the release step gives`);
  }
}

// The commits since R and H itself, held to R and the newest main merged. joins: they came from joined.
async function held(d: G, r: string, h: string, { chain, newest }: Since, joins = false): Promise<void | AddedStep> {
  const merges = chain.filter((x) => x.length === 3);
  // The bookkeeping the newest main asks of R: the exempt paths, and what H must hold at each.
  const base = await oneBase(d, r, newest);
  const final = await entries(d, h);
  const book = await releaseBook(d, base, r, newest, final);
  if (joins && book.added) refuse("its version step was added after the review, and the reviewed head isn't on its first-parent line");
  if (book.added) for (const [, p1, p2] of merges) if (await isAncestor(d, p2, p1)) refuse("it merges in a main it already has, and adds a version step");
  const plainAt = (e: Map<string, string>) => {
    for (const p of book.exempt) if (!e.get(p)?.startsWith("100644 blob ")) refuse(`${p} isn't a plain file in it`);
  };
  for (const [c, p1, p2] of chain) {
    const got = await entries(d, c);
    plainAt(got);
    if (p2) {
      const mt = await mergeTree(d, await oneBase(d, p1, p2), p1, p2);
      if ([...mt.conflicted].some((p) => !book.exempt.has(p))) refuse("a merge of main in it had conflicts, resolved by hand");
      const redo = await entries(d, mt.tree);
      sameOutside(redo, got, book.exempt, "a merge of main in it isn't the merge git makes by itself", !!book.added);
      if (joins && c !== h) await madeByRule(d, c, r, newest, book.exempt, got, redo, mt.conflicted);     // H's are held below
    } else {
      const before = await entries(d, p1);
      sameOutside(before, got, book.exempt, NOT_MAIN, !!book.added);
      if (![...book.exempt].some((p) => before.get(p) !== got.get(p))) refuse(NOT_MAIN);
    }
  }
  // And H is the clean merge of R with the newest main it merged, its exempt paths byte for byte
  // what releaseBook gives.
  const whole = await mergeTree(d, base, r, newest);
  if ([...whole.conflicted].some((p) => !book.exempt.has(p))) refuse("merging main into the reviewed head has conflicts");
  sameOutside(await entries(d, whole.tree), final, book.exempt, "its files aren't what merging main into the reviewed head gives");
  for (const [p, want] of book.want) if (final.get(p) !== `100644 blob ${want.oid}`) refuse(want.why);
  if ([...final.keys()].some((p) => p.startsWith(NOTES))) refuse(UNSTAMPED);
  if (book.added) await stepOnTheWay(d, r, chain.slice(1), book.added);     // H itself is held above
  return book.added;
}

const UNSTAMPED = "it carries change notes, which only the lane stamps and lands";
// A step added after the review, on the way (round 2): H's bytes alone aren't enough, since every commit of the chain reaches
// main's history. In each, the step's own files are R merged with the main merged by then (R itself before any), but for the
// version line, and its CHANGELOG is that main's, or that with the one new section on top, H's words exactly. The number on
// that line and that heading (round 3) is only R's, that main's, one patch step above it, or the step H adds.
async function stepOnTheWay(d: G, r: string, chain: string[][], added: AddedStep): Promise<void> {
  const app = APP_CONFIGS.find(([n]) => n === added.app)![1].split("/")[0], log = `${app}/CHANGELOG.md`, cfg = `${app}/config.yaml`;
  const text = async (e: Map<string, string>, p: string) => {
    if (!e.get(p)?.startsWith("100644 blob ")) refuse(`${p} isn't a plain file in it`);
    return blobText(d, e.get(p)!.slice(-40), p);
  };
  const off = (p: string) => refuse(`${NOT_MAIN} (it changes ${p} on the way)`);
  const number = async (e: Map<string, string>) => versionLine(await text(e, cfg), "config.yaml")?.version ?? refuse(`${cfg} has no version line`);
  let n = r;
  for (const [c, , p2] of [...chain].reverse()) {
    if (p2) n = p2;
    const base = n === r ? r : await oneBase(d, r, n);
    const [eb, er, en, ec] = await Promise.all([base, r, n, c].map((x) => entries(d, x)));
    const vn = await number(en), allowed = new Set([await number(er), vn, stepUp(vn, "patch"), added.version]);
    for (const [p, kind] of versionFiles(app)) {
      if (![eb, er, en].some((e) => e.has(p))) continue;                      // not exempt: sameOutside holds it
      const got = await text(ec, p), v = versionLine(got, kind)?.version;
      if (!v || !allowed.has(v) || got !== await bumped(d, [await text(eb, p), await text(er, p), await text(en, p)], kind, v, p)) off(p);
    }
    const lm = await text(en, log), got = await text(ec, log), v = /^## (\d+\.\d+\.\d+)\n/.exec(sections(got).rest)?.[1];
    if (got !== lm && (!v || !allowed.has(v) || ownSection(lm, got, v)?.body !== `\n${added.notes}\n\n`)) off(log);
  }
}
async function judgeStamped(d: G, r: string, c: string, n: string): Promise<void> {
  const top = await commitOf(d, c), said = stampTrailers(top.message);
  if (!said) return refuse("its newest commit isn't a stamp commit");
  if (said.reviewed !== r) refuse("its stamp names another reviewed head");
  if (said.main !== n) refuse("it was stamped for another main");
  if (top.parents.length !== 1) refuse("its stamp commit doesn't have exactly one parent");
  if (stampTrailers((await commitOf(d, r)).message)) refuse("the reviewed head is itself a stamp commit");
  if (await isAncestor(d, r, n)) refuse("the reviewed head is already in main");
  const [p] = top.parents, base = await oneBase(d, r, n), main = await treeOf(d, n);
  if (base === n) {
    if (p !== r) refuse("its stamp isn't right on top of the reviewed head");
  } else {
    if ((await commitOf(d, p)).parents.join(" ") !== `${r} ${n}`) refuse("its stamp isn't on top of one merge of the reviewed head and main");
    if (!(await isAncestor(d, n, c))) refuse("main isn't in its history");
    const mt = await mergeTree(d, base, r, n);
    if (mt.conflicted.size) refuse("merging main into the reviewed head has conflicts");
    const tree = (await must(d, ["rev-parse", "--verify", `${p}^{tree}`], "read a merge's tree")).out.trim();
    if (tree !== mt.tree) refuse("its merge of main isn't the merge git makes by itself");
    await noteRule(await treeOf(d, base), await treeOf(d, r), main);
  }
  const before = await treeOf(d, p), after = await treeOf(d, c);
  await noteRule(main, before, main);
  const want = await stamp(before);
  sameOutside(before.entries, after.entries, new Set(want.keys()), "its stamp commit changes something a stamp doesn't");
  for (const [path, text] of want)
    if (after.entries.get(path) !== (text === null ? undefined : `100644 blob ${await hashText(d, text)}`)) refuse(`${path} isn't what the stamp of its change notes gives`);
}
// A commit's parents and its whole message, as it is stored. git counts as parents only the lines right after
// the tree's, and keeps a commit that names another one further down: that one is refused, never counted.
async function commitOf(d: G, c: string): Promise<{ parents: string[]; message: string }> {
  const { out } = await must(d, ["cat-file", "commit", c], "read a commit");
  const at = out.indexOf("\n\n"), head = out.slice(0, at).split("\n");
  const end = head.findIndex((l, i) => i > 0 && !l.startsWith("parent ")), parents = head.slice(1, end).map((l) => l.slice(7));
  if (at < 0 || end < 1 || !/^tree [0-9a-f]{40}$/.test(head[0]) || parents.some((p) => !SHA.test(p))) broke("git read a commit in a shape it never should");
  if (head.slice(end).some((l) => l.startsWith("parent "))) refuse("a commit in it names a parent where git doesn't read one");
  return { parents, message: out.slice(at + 2) };
}
// A commit's files, for release.ts. A name that isn't UTF-8 can't be told from another here.
async function treeOf(d: G, c: string): Promise<Tree> {
  const e = await entries(d, c);
  if ([...e.keys()].some((p) => p.includes("\ufffd"))) broke("a file's name isn't UTF-8");
  return { entries: e, read: (p) => blobText(d, e.get(p)!.slice(-40), p) };
}
// A head today's landing doesn't take: a stamp commit, or one whose change notes would land with no version
// stepped. null: neither, so it lands as ever.
async function laneOnly(d: G, head: string): Promise<Landed | null> {
  try {
    if (stampTrailers((await commitOf(d, head)).message)) return no("it is a stamped candidate, which only the lane lands");
    const notes = await must(d, ["ls-tree", "-r", "--name-only", "--full-tree", head, "--", NOTES], "look for change notes");
    return notes.out.trim() ? no(UNSTAMPED) : null;
  } catch (e) { return no(`whether it carries change notes can't be told yet (${e instanceof Verdict ? e.message : String(e).slice(0, 80)})`, true); }
}

// The main a head already in main landed on, as the link's landing record has it, checked against the
// copy: a commit here, in main's history now, behind the head and not already holding it. No record
// refuses by name (NO_LANDING); a record that can't be read, or doesn't fit, is an error.
async function landedOn(d: G, h: string, m: string, landings?: Landings): Promise<string> {
  let got: string | null | "unreadable";
  try { got = landings ? landings.before(h) : null; } catch { got = "unreadable"; }
  if (got === "unreadable") broke("the link's record of its landings can't be read");
  if (got === null) refuse(NO_LANDING);
  const b = String(got).toLowerCase();
  if (!SHA.test(b)) broke("the link's record of its landings can't be read");
  if ((await pinned(d, ["cat-file", "-e", `${b}^{commit}`])).code !== 0) broke("the link doesn't have the main this head landed on");
  if (!(await isAncestor(d, b, m))) broke("the main the link recorded for this head's landing isn't in main's history");
  if (b === h || (await isAncestor(d, h, b)) || !(await isAncestor(d, b, h)))
    broke("the main the link recorded for this head's landing isn't the one it landed on");
  return b;
}
async function isAncestor(d: G, a: string, b: string): Promise<boolean> {
  const r = await must(d, ["merge-base", "--is-ancestor", a, b], "tell which commit comes first", [0, 1]);
  return r.code === 0;
}
// The one merge base of two commits; none, or more than one (a criss-cross), refuses.
async function oneBase(d: G, a: string, b: string): Promise<string> {
  const r = await must(d, ["merge-base", "--all", a, b], "find a merge base", [0, 1]);
  const bases = r.out.split("\n").map((l) => l.trim()).filter(Boolean);
  if (r.code === 1 && !bases.length) refuse("a merge in it has no common base");
  if (r.code !== 0 || !bases.length || bases.some((x) => !SHA.test(x))) broke("git found a merge base in a shape it never should");
  if (bases.length > 1) refuse("a merge in it has more than one merge base (a criss-cross)");
  return bases[0];
}
// git's own merge of a and b on base: its tree, and every path it left in conflict (staged
// entries and the paths of each CONFLICT message). Exit 0 clean, 1 conflicts, anything else an error.
async function mergeTree(d: G, base: string, a: string, b: string): Promise<{ tree: string; conflicted: Set<string> }> {
  const m = await must(d, ["merge-tree", "--write-tree", "-z", `--merge-base=${base}`, a, b], "redo a merge of main", [0, 1]);
  const bad = () => broke("git redid a merge in a shape it never should");
  const tok = m.out.split("\0");
  if (tok.length < 2 || tok[tok.length - 1] !== "") bad();
  tok.pop();
  const tree = tok[0];
  if (!SHA.test(tree)) bad();
  const conflicted = new Set<string>();
  let i = 1;
  for (; i < tok.length && tok[i] !== ""; i++) {
    const e = /^\d{6} [0-9a-f]{40} [123]\t(.+)$/s.exec(tok[i]);
    if (!e) bad();
    conflicted.add(e![1]);
  }
  if (i < tok.length) {
    i++;                                                               // the blank before the messages
    while (i < tok.length) {
      if (!/^\d+$/.test(tok[i])) bad();
      const n = Number(tok[i]);
      if (n < 1 || i + n + 2 >= tok.length) bad();
      if (tok[i + n + 1].startsWith("CONFLICT")) for (const p of tok.slice(i + 1, i + n + 1)) conflicted.add(p);
      i += n + 3;
    }
  }
  if (m.code === 0 && conflicted.size) bad();
  if (m.code === 1 && !conflicted.size) bad();
  return { tree, conflicted };
}
// Every tree entry of a commit or tree, by path: "mode type object".
async function entries(d: G, treeish: string): Promise<Map<string, string>> {
  const r = await must(d, ["ls-tree", "-r", "-z", "--full-tree", treeish], "read a tree");
  const out = new Map<string, string>();
  for (const rec of r.out.split("\0").filter(Boolean)) {
    const e = /^(\d{6}) (blob|commit) ([0-9a-f]{40})\t(.+)$/s.exec(rec);
    if (!e || out.has(e[4])) broke("git read a tree in a shape it never should");
    out.set(e![4], `${e![1]} ${e![2]} ${e![3]}`);
  }
  if (!out.size) broke("git read a tree with nothing in it");
  return out;
}
function sameOutside(want: Map<string, string>, got: Map<string, string>, exempt: Set<string>, why: string, name = false): void {
  for (const p of new Set([...want.keys(), ...got.keys()])) if (!exempt.has(p) && want.get(p) !== got.get(p))
    refuse(name ? `${why} (it changes ${p.replace(/[^\w.\/-]/g, "?").slice(0, 100)})` : why);    // a step's refusal names the file that stopped it
}
// A blob's text, checked byte for byte: the text hashed again must be that very blob.
async function blobText(d: G, oid: string, path: string): Promise<string> {
  const r = await must(d, ["cat-file", "blob", oid], "read a file");
  if ((await hashText(d, r.out)) !== oid) refuse(`${path} isn't plain text`);
  return r.out;
}
async function hashText(d: G, text: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "only-main-"));
  try {
    const f = join(dir, "blob");
    writeFileSync(f, text);
    const out = (await must(d, ["hash-object", "--no-filters", "-t", "blob", f], "hash a file")).out.trim();
    if (!SHA.test(out)) broke("git hashed a file in a shape it never should");
    return out;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// The release bookkeeping a head that catches up with main carries (Cain 0.19.6), from the base
// B, R and the newest main N alone: for each App (a repo-root folder with a config.yaml in all
// three) whose version R changed from B while N changed it too, the exempt paths and exactly what
// H must hold at each.
//   - <app>/config.yaml and <app>/Dockerfile: each with exactly one strictly anchored version line
//     (`version:`; the io.hass.version label) in B, R and N, the rest of that line the same in all
//     three; the three-way merge (git merge-file: 0 clean, more than 0 conflicts, less an error)
//     with that line set aside must be clean, then the line carries the new version: N's stepped
//     once, as R stepped from B's;
//   - <app>/CHANGELOG.md: R's must be B's with one section inserted on top, headed with R's
//     version, and nothing else changed; the new one is N's with that section, word for word, on
//     top of N's first, its heading the new version's.
// eh, H's own entries, is read only for a step R was reviewed without: whether H has one, and its notes.
type Book = { exempt: Set<string>; want: Map<string, { oid: string; why: string }>; added?: AddedStep };
async function releaseBook(d: G, base: string, r: string, n: string, eh: Map<string, string>): Promise<Book> {
  const exempt = new Set<string>();
  let added: AddedStep | undefined, bare = "";
  const want = new Map<string, { oid: string; why: string }>();
  const [eb, er, en] = [await entries(d, base), await entries(d, r), await entries(d, n)];
  const apps = [...er.keys()].filter((p) => /^[^/]+\/config\.yaml$/.test(p)).map((p) => p.slice(0, -"/config.yaml".length));
  const plain = async (path: string): Promise<[string, string, string]> => {
    const es = [eb.get(path), er.get(path), en.get(path)];
    if (es.some((e) => !e?.startsWith("100644 blob "))) refuse(`${path} isn't a plain file on the main it came from, the reviewed head and main`);
    const out: string[] = [];
    for (const e of es) out.push(await blobText(d, e!.slice(-40), path));
    return out as [string, string, string];
  };
  // The App's two version lines at next, everything else in both files the three-way merge.
  const numbers = async (app: string, next: string, why: string) => {
    for (const [path, kind] of versionFiles(app)) {
      if (kind === "__init__.py" && ![eb, er, en].some((e) => e.has(path))) continue;   // no such file anywhere: not exempt, so H can't add it
      exempt.add(path);
      want.set(path, { oid: await hashText(d, await bumped(d, await plain(path), kind, next, path)), why });
    }
  };
  for (const app of apps) {
    const cfg = `${app}/config.yaml`;
    if (!eb.has(cfg) || !en.has(cfg)) continue;                         // an App new on one side: nothing to step
    if (er.get(cfg) === eb.get(cfg) || en.get(cfg) === eb.get(cfg)) continue;   // one side didn't touch it
    const texts = await plain(cfg);
    const lines = texts.map((t) => versionLine(t, "config.yaml"));
    if (lines.some((l) => l === null)) refuse(`${cfg} doesn't have exactly one version line`);
    const [vb, vr, vn] = lines.map((l) => l!.version);
    if (vr === vb || vn === vb) continue;                               // R didn't step it, or main didn't: plain merge
    for (const f of ["config.yaml", "Dockerfile", "CHANGELOG.md"]) exempt.add(`${app}/${f}`);
    const kind = stepOf(vb, vr);
    if (kind === null) refuse(`${app}'s version on the reviewed head isn't one step above the main it came from`);
    const next = stepUp(vn, kind!);
    await numbers(app, next, `${app}'s version isn't ${next}, one step above main's ${vn} as the reviewed head stepped, on its version line alone`);
    const log = `${app}/CHANGELOG.md`;
    const [lb, lr, lm] = await plain(log);
    const mine = ownSection(lb, lr, vr);
    if (mine === null) refuse(`${log} on the reviewed head isn't the main it came from with one section of its own on top`);
    const top = sections(lm);
    if (!top.rest.startsWith("## ")) refuse(`${log} on main has no section to go on top of`);
    want.set(log, { oid: await hashText(d, top.head + `## ${next}${mine!.eol}` + mine!.body + top.rest),
      why: `${log} isn't the reviewed head's own section, word for word, on top of main's, headed ${next}` });
  }
  // The step R was reviewed without, for the Apps a Ship card names.
  for (const [name, cfg] of APP_CONFIGS) {
    const app = cfg.slice(0, cfg.indexOf("/")), log = `${app}/CHANGELOG.md`;
    const ships = [...new Set([...eb.keys(), ...er.keys()])].some((p) => p.startsWith(`${app}/`) && !/^(tests|tools)\//.test(p.slice(app.length + 1)) && eb.get(p) !== er.get(p));
    if (exempt.has(cfg) || !ships) continue;
    const [vb, vr, vn, vh] = await Promise.all([eb, er, en, eh].map(async (e) =>
      e.get(cfg)?.startsWith("100644 blob ") ? versionLine(await blobText(d, e.get(cfg)!.slice(-40), cfg), "config.yaml")?.version : undefined));
    if (!vb || !vn || vr !== vb) continue;                              // R stepped it: nothing more is exempt
    if (vh === vn) { bare = name; continue; }                           // H doesn't step it: nothing is exempt
    if (added) refuse("it adds more than one version step after the review");
    for (const f of ["config.yaml", "Dockerfile", "CHANGELOG.md"]) exempt.add(`${app}/${f}`);
    const next = stepUp(vn, "patch");
    await numbers(app, next, `${app}'s version, added after the review, isn't ${next}, one patch step above main's ${vn}, on its version line alone`);
    if (er.get(log) !== eb.get(log)) refuse(`the reviewed head changed ${log} but not ${app}'s version, so a step can't be added after its review`);
    const [, , lm] = await plain(log), at = eh.get(log);
    const own = at?.startsWith("100644 blob ") && sections(lm).rest ? ownSection(lm, await blobText(d, at.slice(-40), log), next) : null;
    if (own?.eol !== "\n") return refuse(`${log} isn't main's with exactly one new section on top, headed ${next}`);
    const notes = addedNotes(own.body);
    if (notes === null) return refuse(`${log}'s section for ${next} was added after the review, so it must be plain: ${ADDED_RULE}`);
    added = { app: name, version: next, notes };
  }
  if (added && bare) refuse(`${bare}'s files changed too, and it has no version step: two Apps that both lack one need a review`);
  return { exempt, want, added };
}
// The words of a section no review read (its body, after the heading's line): a blank line, one to 8 list items
// of one line each, a blank line. The Ship card shows them as a quotation under a heading of its own (core.ts addedLines),
// so what is refused is form, never ordinary words: only the characters below, each line begun the same way, so no
// look-alike or hidden character, line end, heading, quote mark, mark-up, mention, image or HTML, and no address, link or
// :emoji:. A sentence that claims a review (gate/cain.ts claimsReview) is the one thing refused for what it says.
// With every other line of the card at its longest (787 characters, the quote marks in them), 1000 leaves 213 of
// Discord's 2000 for Cain's own line. A second message could hold more, but the tap would then stand on a card
// without the words, so longer notes are refused, never cut.
const ADDED_MAX = 1000;
export const ADDED_RULE = `one to 8 lines, each "- " and plain words (unaccented letters, digits and simple punctuation), no mark-up, no links, file names or :emoji:, ${ADDED_MAX} characters at most, and no sentence that reads as a review's verdict`;
export function addedNotes(body: string): string | null {
  const m = /^\n((?:- [A-Za-z0-9"'(][A-Za-z0-9 .,;:!?'"()\/%+$-]*\n){1,8})\n$/.exec(body);
  if (!m) return null;
  const notes = m[1].slice(0, -1);
  // A file name has a dot between a letter or digit and a letter (run.c, a.b); a path, a slash at a word's start, after one (src/)
  // or between two (src/main, my-app/x), but for the few pairs ordinary words use.
  return notes.length > ADDED_MAX || / ( |\n|$)|:\/\/|www\.|[a-z0-9]\.[a-z]|(?:^|[^a-z0-9])\/[a-z0-9]|:[a-z0-9+-]+:|(?:\d+\.){3}\d/i.test(notes) || pathIn(notes) || claimsReview(notes) ? null : notes;
}
const PAIRS = new Set(["and/or", "yes/no", "on/off", "n/a", "w/o"]);
const pathIn = (t: string) => [...t.matchAll(/([A-Za-z0-9-]*)\/(?=([A-Za-z0-9-]*))/g)].some(([, a, b]) =>
  !!a && (!b || !(PAIRS.has(`${a}/${b}`.toLowerCase()) || /^\d+$/.test(a) && /^\d+$/.test(b))));

// One version line of an App's file. Exactly one line may mention it (LOOSE), and that line must
// match STRICT: the version, and the line with the version taken out. null otherwise.
const VERSION_LINES = {
  "config.yaml": { loose: /^\s*["']?version["']?\s*:/, strict: /^(version: ?"?)(\d+\.\d+\.\d+)("?\r?)$/ },
  "Dockerfile": { loose: /io\.hass\.version/, strict: /^([ \t]*io\.hass\.version=")(\d+\.\d+\.\d+)("[ \t]*\\?\r?)$/ },
  "__init__.py": { loose: /__version__/, strict: /^(__version__ = ")(\d+\.\d+\.\d+)("\r?)$/ },
} as const;
// Where an App's version number is written: its config.yaml, its Dockerfile's label, and for Harness the one line of its
// package that says it too (tests/test_family_add_051.py holds that line to config.yaml's). The same number, on that line alone.
const ALSO: Record<string, [string, keyof typeof VERSION_LINES][]> = { harness: [["harness/app/harness/__init__.py", "__init__.py"]] };
const versionFiles = (app: string): [string, keyof typeof VERSION_LINES][] =>
  [[`${app}/config.yaml`, "config.yaml"], [`${app}/Dockerfile`, "Dockerfile"], ...(ALSO[app] ?? [])];
const HOLE = "@@only-main version line@@";
function versionLine(text: string, kind: keyof typeof VERSION_LINES): { version: string; line: string; holed: string } | null {
  if (text.includes(HOLE)) return null;
  const lines = text.split("\n");
  const at = lines.map((l, i) => (VERSION_LINES[kind].loose.test(l) ? i : -1)).filter((i) => i >= 0);
  if (at.length !== 1) return null;
  const mm = VERSION_LINES[kind].strict.exec(lines[at[0]]);
  if (!mm) return null;
  const line = mm[1] + HOLE + mm[3];
  lines[at[0]] = line;
  return { version: mm[2], line, holed: lines.join("\n") };
}
// The three-way merge (B, R, N) of a file with its version line set aside, that line then given
// the new version. git merge-file: 0 is clean, more than 0 the number of conflicts, less (255 as
// an exit code) an error; only a clean merge counts.
async function bumped(d: G, [b, r, n]: string[], kind: keyof typeof VERSION_LINES, next: string, path: string): Promise<string> {
  const vs = [b, r, n].map((t) => versionLine(t, kind));
  if (vs.some((v) => v === null)) refuse(`${path} doesn't have exactly one version line`);
  if (vs.some((v) => v!.line !== vs[0]!.line)) refuse(`${path}'s version line changed beyond its version`);
  const dir = mkdtempSync(join(tmpdir(), "only-main-"));
  let out: string;
  try {
    const [pb, pr, pn] = ["base", "ours", "theirs"].map((x) => join(dir, x));
    writeFileSync(pb, vs[0]!.holed); writeFileSync(pr, vs[1]!.holed); writeFileSync(pn, vs[2]!.holed);
    const g = await pinned(d, ["merge-file", "-p", "-q", pr, pb, pn]);
    const merged = mergeFileResult(g.code);
    if (merged === "error") broke(`git couldn't redo the merge of ${path} (${first(g.err) || `git exit ${g.code}`})`);
    if (merged === "conflict") refuse(`${path} can't take in main by its version line alone`);
    out = g.out;
  } finally { rmSync(dir, { recursive: true, force: true }); }
  if (out!.split(HOLE).length !== 2) refuse(`${path} can't take in main by its version line alone`);
  const text = out!.replace(HOLE, next);
  if (versionLine(text, kind)?.version !== next) refuse(`${path} can't take in main by its version line alone`);
  return text;
}
// git merge-file's exit: 0 clean; 1 to 127 its count of conflicts (124 is timeout(1)'s, so an
// error); anything else (a negative count, 255; a signal) an error.
export function mergeFileResult(code: number): "clean" | "conflict" | "error" {
  return code === 0 ? "clean" : code > 0 && code < 128 && code !== 124 ? "conflict" : "error";
}
// A CHANGELOG cut at its first "## " heading: what comes before it, and the rest from it on.
function sections(text: string): { head: string; rest: string } {
  if (text.startsWith("## ")) return { head: "", rest: text };
  const at = text.indexOf("\n## ");
  return at < 0 ? { head: text, rest: "" } : { head: text.slice(0, at + 1), rest: text.slice(at + 1) };
}
// R's own CHANGELOG section: R's must be the base's with exactly one section inserted before the
// base's first, its heading line exactly "## <R's version>", and nothing else changed. Its body
// (everything after its heading line, through the line before the base's first heading) and the
// heading's line end; null otherwise.
function ownSection(base: string, r: string, version: string): { body: string; eol: string } | null {
  const b = sections(base), x = sections(r);
  if (x.head !== b.head || !x.rest.startsWith("## ")) return null;
  const nl = x.rest.indexOf("\n");
  if (nl < 0) return null;
  const heading = x.rest.slice(0, nl);
  const eol = heading.endsWith("\r") ? "\r\n" : "\n";
  if (heading !== `## ${version}${eol === "\r\n" ? "\r" : ""}`) return null;
  const after = x.rest.slice(nl + 1);
  const body = after.startsWith("## ") ? "" : after.indexOf("\n## ") < 0 ? after : after.slice(0, after.indexOf("\n## ") + 1);
  if (body + b.rest !== after) return null;     // below its own section, R's is the base's, untouched
  return { body, eol };
}
// Version steps, as the pr check counts them (.github/scripts/check_pr.py next_steps).
function stepOf(from: string, to: string): Kind | null {
  for (const k of ["patch", "minor", "major"] as Kind[]) if (stepUp(from, k) === to) return k;
  return null;
}

// The Ship card's reading of it (Cain 0.19.6): the pull request's head and main fetched over SSH
// with the deploy key into refs of the card's own (the landing's stay its own, and it reads it all
// again from its own fetch), then onlyMain. A fetch that fails is an error: no "yes".
export async function onlyMainAt(d: MergeDeps, repo: string, reviewed: string, head: string): Promise<OnlyMain> {
  const h = head.toLowerCase();
  if (!SHA.test(h)) return { result: "no", why: "this head isn't a full commit sha" };
  const r = await d.git(["-c", "fetch.fsckObjects=true", "fetch", "--quiet", "--no-tags", "--no-write-fetch-head", where(d, repo),
    `+${h}:refs/ship/card-head`, "+refs/heads/main:refs/ship/card-main"], { ssh: true, timeoutMs: 60_000 });
  if (r.code !== 0) return { result: "error", why: `the link couldn't fetch from GitHub (${first(r.err) || `git exit ${r.code}`})` };
  if ((await sha(d, "refs/ship/card-head")) !== h) return { result: "error", why: "GitHub sent something other than this head" };
  return onlyMain(d, reviewed, h, "refs/ship/card-main", d.landings);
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

// One judgement's own reads of GitHub, and limit(): its read limit in words once one of these very reads was refused for it,
// else null. Nothing is kept for the next judgement, so no other failure is ever called a limit. The time is only ever
// GitHub's own, rounded up to the minute: its reset time counts only with no read left (a burst limit names no time by it).
function limitWatch(d: Pick<MergeDeps, "api" | "tz">): Pick<MergeDeps, "api"> & { limit: () => string | null } {
  let spent = false, back = 0;
  const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: d.tz || "America/New_York", hour: "numeric", minute: "2-digit" }).format(Math.ceil(ms / 60_000) * 60_000);
  return {
    api: async (path) => {
      const r = await d.api(path), at = Date.now();
      if (refusalOf(r, at)?.kind === "rate_limit") {
        const h = r.headers ?? {}, wait = h["retry-after"]?.trim(), reset = h["x-ratelimit-remaining"]?.trim() === "0" ? h["x-ratelimit-reset"]?.trim() : undefined;
        spent = true;
        back = Math.max(back, /^\d{1,6}$/.test(wait ?? "") ? at + Number(wait) * 1000 : wait === undefined && /^\d{9,11}$/.test(reset ?? "") ? Number(reset) * 1000 : 0);
      }
      return r;
    },
    limit: () => !spent ? null : `GitHub's read limit is spent ${back ? `until ${clock(back)}` : "(GitHub didn't say until when)"}, so this couldn't be checked`,
  };
}

export async function land(d: MergeDeps, l: Landing): Promise<Landed> {
  const repo = l.repo.toLowerCase();
  const seen = limitWatch(d), pull = await read(seen, `/repos/${l.repo}/pulls/${l.pr}`);
  if (pull === "missing") return no("GitHub has no such pull request");
  if (!pull) return no(seen.limit() ?? "GitHub didn't answer about the pull request", true);
  const merged = pull.merged === true;
  if (!merged) {
    if (pull.state !== "open") return no("the pull request was closed");
    if (String(pull.base?.ref ?? "") !== "main") return no("it isn't a pull request into main");
    if (String(pull.head?.repo?.full_name ?? "").toLowerCase() !== repo) return no("its branch isn't in this repository");
    if (String(pull.head?.sha ?? "").toLowerCase() !== l.head) return no("its branch moved on since the card: it has newer commits");
    const runs = await headChecks(d, l.repo, l.head);
    if (runs === "missing") return no("GitHub doesn't have that commit");
    if (!runs) return no("GitHub didn't answer about its checks", true);
    if ("limit" in runs) return no(runs.limit, true);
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
  // A review of an earlier head (0.19.6): judged here from the refs this landing fetched itself, never
  // the card's reading, against the one main sha it read, and the push then goes only from that main.
  if (!d.landings) return no("the link has no landing record to keep, so it lands nothing");
  const main = await sha(d, "refs/ship/main");
  if (!SHA.test(main)) return no("the link couldn't read the main it fetched", true);
  const held = await laneOnly(d, l.head);
  if (held) return held;
  let lease: string[] = [];
  if (l.reviewed && l.reviewed.toLowerCase() !== l.head) {
    const only = await onlyMain(d, l.reviewed, l.head, main);
    if (only.result === "no") return no(`its review was of an earlier head, and that review can't stand for this one (${only.why}): it needs a review of its own`);
    if (only.result !== "yes") return no(`its review was of an earlier head, and whether this head only adds main to it can't be told yet (${"why" in only ? only.why : "no answer"})`, true);
    if (only.added) {
      const unclean = l.clean ? l.clean() : { why: "the link can't read its reviews here, and it adds a version step no review saw", again: false };
      if (unclean) return no(unclean.why, unclean.again);
    }
    lease = [`--force-with-lease=refs/heads/main:${main}`];   // still a fast-forward (main is an ancestor of the head): only from the main judged
  }
  if (d.stopped()) return { ok: false, why: "everything is stopped", again: false, stopped: true };
  // The main it lands on, kept before main is changed (Cain 0.20.2): its card shown again is judged against it.
  try { d.landings.keep(l.head, main); }
  catch (e) { return no(`the link couldn't keep its record of this landing (${String(e).slice(0, 80)}), so it didn't land it`, true); }
  const push = await d.git(["push", "--porcelain", "--no-verify", ...lease, where(d, l.repo), `${l.head}:refs/heads/main`], { ssh: true, timeoutMs: 90_000 });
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

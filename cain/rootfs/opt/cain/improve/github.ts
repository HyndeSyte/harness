// GitHub, read for the problem-finder (Cain 0.21.0): HyndeSyte/harness is public, so these are plain
// unauthenticated REST reads. GitHub allows 60 of those an hour per address, and the Pi's Ship gate may
// read from the same address without a token, so the finder keeps to a small budget a day (25 reads by
// default), stops while fewer than 20 are left in the hour, stops at the first refusal (403 or 429), and
// gives each read 15 seconds. Nothing here fails the day: a read that doesn't happen leaves its part of
// the signals "not read", and the scoreboard says how much was read.
//
// What is read, in this order (cheapest and most telling first):
//   1. the newest 100 pull requests (one read: titles, bodies, opened, merged, head);
//   2. the failed workflow runs since the window began (one read a 100, at most 3);
//   3. each merged pull request's commits (for redo Builds), once: a merged one never changes;
//   4. each failing head's check runs (which checks failed), once the head's checks have all finished.
// 3 and 4 are kept in a cache (/data/improve/github-cache.json), so after the first days only the new
// ones cost a read; what the budget didn't reach today is read on the next days.
import type { CheckRun, PrCommit, Pull, Run } from "./signals.ts";
import { pullOf } from "./signals.ts";

export type GhFetch = (url: string, init: RequestInit) => Promise<Response>;
export type GhCache = { checks: Record<string, CheckRun[]>; commits: Record<string, PrCommit[]> };
export const emptyCache = (): GhCache => ({ checks: {}, commits: {} });

export class GitHub {
  calls = 0; remaining: number | null = null; stopped: string | null = null;
  constructor(public o: { repo?: string; base?: string; fetch?: GhFetch; budget?: number; minRemaining?: number; timeoutMs?: number; cache?: GhCache; log?: (m: string) => void }) {}
  get repo() { return this.o.repo ?? "HyndeSyte/harness"; }
  get cache(): GhCache { return (this.o.cache ??= emptyCache()); }
  // One read, or null when it isn't made (budget, rate limit, an earlier refusal) or fails.
  async get(path: string): Promise<any | null> {
    if (this.stopped) return null;
    if (this.calls >= (this.o.budget ?? 25)) { this.stopped = "the day's read budget is used"; return null; }
    if (this.remaining !== null && this.remaining < (this.o.minRemaining ?? 20)) { this.stopped = "GitHub's hourly allowance is nearly used"; return null; }
    this.calls++;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.o.timeoutMs ?? 15_000);
    try {
      const r = await (this.o.fetch ?? fetch)(`${this.o.base ?? "https://api.github.com"}${path}`, {
        headers: { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "cain-improve" },
        signal: ctl.signal, redirect: "follow",
      });
      const rem = Number(r.headers.get("x-ratelimit-remaining"));
      if (r.headers.get("x-ratelimit-remaining") !== null && Number.isFinite(rem)) this.remaining = rem;
      if (r.status === 403 || r.status === 429) { this.stopped = `GitHub refused a read (HTTP ${r.status})`; return null; }
      if (!r.ok) { this.o.log?.(`a GitHub read failed: HTTP ${r.status}`); return null; }
      return await r.json();
    } catch (e) {
      this.o.log?.(`a GitHub read failed: ${ctl.signal.aborted ? "no answer in 15 seconds" : String((e as Error)?.message ?? e).slice(0, 80)}`);
      return null;
    } finally { clearTimeout(timer); }
  }

  async pulls(): Promise<Pull[] | null> {
    const j = await this.get(`/repos/${this.repo}/pulls?state=all&sort=updated&direction=desc&per_page=100`);
    return Array.isArray(j) ? j.map(pullOf).filter((p): p is Pull => !!p) : null;
  }
  async failedRuns(sinceDay: string): Promise<Run[] | null> {
    const out: Run[] = [];
    for (let page = 1; page <= 3; page++) {
      const j = await this.get(`/repos/${this.repo}/actions/runs?status=failure&per_page=100&page=${page}&created=%3E%3D${sinceDay}`);
      if (!j || !Array.isArray(j.workflow_runs)) return page === 1 ? null : out;
      for (const r of j.workflow_runs) out.push({ id: Number(r.id), name: String(r.name ?? ""), head_sha: String(r.head_sha ?? ""), head_branch: String(r.head_branch ?? ""),
        created_at: String(r.created_at ?? ""), conclusion: r.conclusion ?? null, event: String(r.event ?? "") });
      if (j.workflow_runs.length < 100) break;
    }
    return out;
  }
  // A head's check runs, from the cache or one read; kept once every one has finished.
  async checkRuns(sha: string): Promise<CheckRun[] | null> {
    if (!/^[0-9a-f]{40}$/i.test(sha)) return null;
    const hit = this.cache.checks[sha];
    if (hit) return hit;
    const j = await this.get(`/repos/${this.repo}/commits/${sha}/check-runs?per_page=100&filter=all`);
    if (!j || !Array.isArray(j.check_runs)) return null;
    const list: CheckRun[] = j.check_runs.map((c: any) => ({ name: String(c.name ?? ""), conclusion: c.conclusion ?? null, status: String(c.status ?? "") }));
    if (list.length && list.every((c) => c.status === "completed")) this.cache.checks[sha] = list;
    return list;
  }
  // A merged pull request's commits, from the cache or one read (a merged one doesn't change).
  async commits(pr: number, merged: boolean): Promise<PrCommit[] | null> {
    const hit = this.cache.commits[String(pr)];
    if (hit) return hit;
    const j = await this.get(`/repos/${this.repo}/pulls/${pr}/commits?per_page=100`);
    if (!Array.isArray(j)) return null;
    const list: PrCommit[] = j.map((c: any) => ({ sha: String(c.sha ?? ""), at: String(c.commit?.committer?.date ?? c.commit?.author?.date ?? ""), message: String(c.commit?.message ?? "").split("\n")[0].slice(0, 200) }));
    if (merged) this.cache.commits[String(pr)] = list;
    return list;
  }
}

// The cache kept bounded: the newest 400 heads and 200 pull requests.
export function pruneCache(c: GhCache): GhCache {
  const keep = <T>(o: Record<string, T>, n: number) => Object.fromEntries(Object.entries(o).slice(-n));
  return { checks: keep(c.checks ?? {}, 400), commits: keep(c.commits ?? {}, 200) };
}

// Everything GitHub gives the signals, read within the budget. heads: how many failing heads there were,
// and for how many the check runs were read.
export type GhData = { pulls: Pull[] | null; runs: Run[] | null; checks: Map<string, CheckRun[]>; commits: Map<number, PrCommit[]>;
  heads: { failing: number; read: number }; merged: { total: number; read: number }; calls: number; stopped: string | null };
export async function readGitHub(gh: GitHub, o: { sinceDay: string; mergedPulls: (all: Pull[]) => Pull[]; windowPulls: (all: Pull[]) => Pull[] }): Promise<GhData> {
  const out: GhData = { pulls: null, runs: null, checks: new Map(), commits: new Map(), heads: { failing: 0, read: 0 }, merged: { total: 0, read: 0 }, calls: 0, stopped: null };
  out.pulls = await gh.pulls();
  if (out.pulls) {
    out.runs = await gh.failedRuns(o.sinceDay);
    const merged = o.mergedPulls(out.pulls);
    out.merged.total = merged.length;
    for (const p of merged) { const c = await gh.commits(p.number, true); if (c) { out.commits.set(p.number, c); out.merged.read++; } }
    if (out.runs) {
      const refs = new Set(o.windowPulls(out.pulls).map((p) => p.head_ref));
      const heads = [...new Set(out.runs.filter((r) => refs.has(r.head_branch)).sort((a, b) => b.created_at.localeCompare(a.created_at)).map((r) => r.head_sha))];
      out.heads.failing = heads.length;
      for (const sha of heads) { const c = await gh.checkRuns(sha); if (c) { out.checks.set(sha, c); out.heads.read++; } }
    }
  }
  out.calls = gh.calls; out.stopped = gh.stopped;
  return out;
}

// The surface's smoke test, automated (surface/README.md, Deploy, step 4), in the cleanup job (a clean
// runner that installs nothing and reads nothing the deploy job wrote). Three parts:
// - anonymous requests to every hostname, each at / and /snapshot (and the digest on the custom one):
//   each must get a 302 to this team's Access login carrying this application's audience, or a 403
//   that Access itself served (round 1, fix 2); a 403 from the Worker or Pages, a 404, a 5xx, a 200 or
//   anything else fails. The Worker's workers.dev host must not answer as the Worker at all;
// - the live account read through the API (protectionProblems, the same check the mint job ran before
//   the deploy), now with the Worker deployed;
// - GitHub (follow-up 7): the bun job, with pytest and pr, a required check on main, from GitHub Actions.
// The service token's own checks (follow-up 12: 403 at GET /snapshot, the digest's fields only at the
// digest route) run on the Pi, where its secret lives (pi.ts smoke).
//
// Run: bun --no-install surface/deploy/smoke.ts   (CLOUDFLARE_SETUP_TOKEN, SURFACE_HOSTNAME,
//      SURFACE_OWNER_EMAIL, SURFACE_AUD, GITHUB_TOKEN, GITHUB_REPOSITORY)
import { cloudflare, type Cf, type Fetch } from "./cloudflare";
import { accountId, ownerEmailOf, PROJECT, WORKER, hostnameProblem, protectionProblems, teamOf } from "./setup";

export type Verdict = { url: string; ok: boolean; what: string; retry?: boolean };

// What marks a 403 as Access's own (not the Worker's or Pages'): Access's own response header naming
// this team, or its block page, which links to the team's domain under /cdn-cgi/access/. Unverified
// against the live service (README, Not verified): a 403 with neither fails closed.
export function accessServed403(headers: Headers, body: string, team: string, url: string): boolean {
  const teamHost = team.replace(/^https:\/\//, "");
  let host = "";
  try {
    host = new URL(url).host.toLowerCase();
  } catch {}
  const domain = (headers.get("cf-access-domain") ?? "").trim().toLowerCase();
  if (domain && (domain === teamHost || domain === host)) return true;
  if (/^\s*[{[]/.test(body)) return false; // a JSON body is the Worker's
  return body.includes(teamHost) && body.includes("/cdn-cgi/access/");
}

// One anonymous request, no credentials, no redirect followed.
export async function anonymous(fetchFn: Fetch, url: string, team: string, aud: string): Promise<Verdict> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: "GET", redirect: "manual", headers: { "user-agent": "surface-smoke" } });
  } catch {
    return { url, ok: false, retry: true, what: "no answer (an Access-covered host must answer with a redirect or Access's 403)" };
  }
  const body = res.status === 403 ? await res.text().catch(() => "") : (await res.body?.cancel().catch(() => {}), "");
  if (res.status === 302) {
    const loc = res.headers.get("location") ?? "";
    let u: URL | null = null;
    try {
      u = new URL(loc, url);
    } catch {}
    if (!u || u.protocol !== "https:") return { url, ok: false, what: "302 with no usable location" };
    if (`https://${u.host.toLowerCase()}` !== team) return { url, ok: false, what: `302 to somewhere other than this team's Access (${u.host || "no host"})` };
    if (!u.pathname.startsWith("/cdn-cgi/access/login/")) return { url, ok: false, what: "302 to this team, but not to its Access login" };
    if (u.searchParams.get("kid") !== aud) return { url, ok: false, what: "302 to an Access login for another application (its audience is not this one's)" };
    return { url, ok: true, what: "302 to this application's Access login" };
  }
  if (res.status === 403) {
    if (accessServed403(res.headers, body, team, url)) return { url, ok: true, what: "403 from Access" };
    return { url, ok: false, what: "403, but not one Access served (the Worker's or Pages' own)" };
  }
  if (res.status >= 500) return { url, ok: false, retry: true, what: `${res.status}` };
  return { url, ok: false, what: `${res.status}${res.status === 200 ? ": served without Access" : ""}` };
}

// The Worker's workers.dev host: no such host, or Cloudflare's own page, never the Worker (whose every
// answer is JSON with cache-control no-store).
export async function notTheWorker(fetchFn: Fetch, url: string): Promise<Verdict> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: "GET", redirect: "manual", headers: { "user-agent": "surface-smoke" } });
  } catch {
    return { url, ok: true, what: "no answer" };
  }
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text().catch(() => "");
  let worker = false;
  try {
    const j = JSON.parse(text);
    worker = !!j && typeof j === "object" && typeof (j as { error?: unknown }).error === "string";
  } catch {}
  if (worker || (type.includes("application/json") && res.headers.get("cache-control") === "no-store"))
    return { url, ok: false, what: `${res.status}: the Worker answers on workers.dev` };
  return { url, ok: true, what: `${res.status}, not the Worker` };
}

// The hosts to probe: the custom hostname, the Pages production host, one deployment's own host (a
// preview-style <hash>.<project>.pages.dev), and the Worker's workers.dev host.
export async function hostsOf(cf: Cf, acct: string, host: string): Promise<{ covered: string[]; workersDev: string | null }> {
  const project = await cf.get<{ subdomain: string }>(`/accounts/${acct}/pages/projects/${PROJECT}`);
  const covered = [host, project.subdomain];
  const deployments = await cf.rows<{ url?: string }>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments`);
  const one = (deployments ?? []).map((d) => {
    try {
      return new URL(String(d.url)).host;
    } catch {
      return "";
    }
  }).find((h) => h.endsWith("." + project.subdomain));
  if (one) covered.push(one);
  let workersDev: string | null = null;
  try {
    const sub = await cf.get<{ subdomain?: string }>(`/accounts/${acct}/workers/subdomain`);
    if (sub?.subdomain) workersDev = `${WORKER}.${sub.subdomain}.workers.dev`;
  } catch {}
  return { covered, workersDev };
}

export function urlsFor(covered: string[], host: string): string[] {
  const out: string[] = [];
  for (const h of covered) {
    out.push(`https://${h}/`, `https://${h}/snapshot`);
    if (h === host) out.push(`https://${h}/snapshot/digest`);
  }
  return out;
}

// Follow-up 7: the bun job is a required check on main (with pytest and pr), from GitHub Actions.
export const REQUIRED = ["bun", "pytest", "pr"] as const;
export const GITHUB_ACTIONS_APP = 15368;
export async function requiredCheckProblems(fetchFn: Fetch, repo: string, token: string): Promise<string[]> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return ["GITHUB_REPOSITORY is not owner/name"];
  let rules: { type?: string; parameters?: { required_status_checks?: { context?: string; integration_id?: number }[] } }[];
  try {
    const res = await fetchFn(`https://api.github.com/repos/${repo}/rules/branches/main`, {
      method: "GET",
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "user-agent": "surface-smoke" },
    });
    if (!res.ok) return [`GitHub's rules for main could not be read (${res.status})`];
    rules = await res.json();
  } catch {
    return ["GitHub's rules for main could not be read"];
  }
  const checks = (Array.isArray(rules) ? rules : []).filter((r) => r.type === "required_status_checks").flatMap((r) => r.parameters?.required_status_checks ?? []);
  return REQUIRED.filter((c) => !checks.some((x) => x.context === c && x.integration_id === GITHUB_ACTIONS_APP)).map(
    (c) => `${c} is not a required check on main from GitHub Actions`,
  );
}

export async function smoke(
  cf: Cf,
  want: { host: string; owner: string; aud: string },
  fetchFn: Fetch,
  github: { repo: string; token: string } | null,
  log: (l: string) => void,
  retries = 10,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<string[]> {
  const { host } = want;
  const bad = hostnameProblem(host);
  if (bad) return [bad];
  if (!want.aud) return ["SURFACE_AUD is not set (the setup's audience tag)"];
  const acct = await accountId(cf);
  const team = teamOf(await cf.get<{ auth_domain?: string }>(`/accounts/${acct}/access/organizations`));
  const { covered, workersDev } = await hostsOf(cf, acct, host);
  const problems: string[] = [];
  for (const url of urlsFor(covered, host)) {
    // A new custom hostname takes a few minutes for its certificate: no answer or a 5xx is tried again,
    // every 30 seconds for up to 5 minutes; anything else is the verdict.
    let v = await anonymous(fetchFn, url, team, want.aud);
    for (let i = 0; !v.ok && v.retry && i < retries; i++) {
      await wait(30_000);
      v = await anonymous(fetchFn, url, team, want.aud);
    }
    log(`${v.ok ? "ok  " : "FAIL"} anonymous ${url}: ${v.what}`);
    if (!v.ok) problems.push(`anonymous ${url}: ${v.what}`);
  }
  if (!workersDev) problems.push("the account's workers.dev subdomain could not be read");
  else {
    const v = await notTheWorker(fetchFn, `https://${workersDev}/snapshot`);
    log(`${v.ok ? "ok  " : "FAIL"} workers.dev ${v.url}: ${v.what}`);
    if (!v.ok) problems.push(`workers.dev: ${v.what}`);
  }
  for (const p of await protectionProblems(cf, acct, { host, pages: covered[1], owner: want.owner, aud: want.aud, workerMayBeAbsent: false })) {
    log(`FAIL account: ${p}`);
    problems.push(p);
  }
  if (github) {
    for (const p of await requiredCheckProblems(fetchFn, github.repo, github.token)) {
      log(`FAIL GitHub: ${p}`);
      problems.push(p);
    }
  } else problems.push("GITHUB_TOKEN and GITHUB_REPOSITORY are needed for the required-check test");
  return problems;
}

if (import.meta.main) {
  const env = (k: string) => (process.env[k] ?? "").trim();
  (async () => {
    const cf = cloudflare(env("CLOUDFLARE_SETUP_TOKEN"));
    const gh = env("GITHUB_TOKEN") && env("GITHUB_REPOSITORY") ? { repo: env("GITHUB_REPOSITORY"), token: env("GITHUB_TOKEN") } : null;
    const want = { host: env("SURFACE_HOSTNAME"), owner: ownerEmailOf(process.env.SURFACE_OWNER_EMAIL), aud: env("SURFACE_AUD") };
    const problems = await smoke(cf, want, (u, i) => fetch(u, i), gh, (l) => console.log(l));
    if (problems.length) {
      console.error(`smoke: ${problems.length} check(s) failed; nothing real is uploaded until every one passes`);
      return 1;
    }
    console.log("smoke: every check passed");
    return 0;
  })().then(
    (c) => process.exit(c),
    (e) => {
      console.error(`smoke: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}

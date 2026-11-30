// The surface's smoke test (surface/README.md, Deploy), in two places, judged by one rule:
// - the deploy job's canary (round 2, fix 3, deploy.ts): before anything real is uploaded, anonymous
//   requests with redirects off to the custom host at /, /snapshot and /snapshot?x, the production
//   pages.dev host, a preview alias and the canary's own deployment host must each get Access's
//   challenge for the application covering that URL, and the Worker's workers.dev URL must not answer
//   as the Worker;
// - the cleanup job, after the real upload: the same requests again (the preview alias is the canary's
//   from that run), the live account read through the API (protectionProblems, as before the deploy),
//   and GitHub (follow-up 7): the bun job, with pytest and pr, a required check on main.
// Access's challenge is a 302 to this team's /cdn-cgi/access/login/ carrying the covering application's
// audience, or a 403 Access itself served (round 1, fix 2); a 403 from the Worker or Pages, a 404, a 5xx,
// a 200 or anything else fails. The service token's own checks (follow-up 12) run on the Pi, where its
// secret lives (pi.ts smoke).
//
// Run: bun --no-install surface/deploy/smoke.ts   (CLOUDFLARE_SETUP_TOKEN, SURFACE_HOSTNAME,
//      SURFACE_OWNER_EMAIL, SURFACE_PREVIEW_HOST, GITHUB_TOKEN, GITHUB_REPOSITORY)
import { cloudflare, type Cf, type Fetch } from "./cloudflare";
import { accountId, audsOf, ownerEmailOf, PROJECT, WORKER, hostnameProblem, protectionProblems, teamOf, zoneOf, type AppKind } from "./setup";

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
export async function notTheWorker(fetchFn: Fetch, url: string, marker?: string): Promise<Verdict> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: "GET", redirect: "manual", headers: { "user-agent": "surface-smoke" } });
  } catch {
    return { url, ok: true, what: "no answer" };
  }
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text().catch(() => "");
  let worker = !!marker && text.includes(marker);
  try {
    const j = JSON.parse(text);
    worker ||= !!j && typeof j === "object" && typeof (j as { error?: unknown }).error === "string";
  } catch {}
  if (worker || (type.includes("application/json") && res.headers.get("cache-control") === "no-store"))
    return { url, ok: false, what: `${res.status}: the Worker answers on workers.dev` };
  return { url, ok: true, what: `${res.status}, not the Worker` };
}

// The requests every probe makes, each with the application whose challenge it must get: the custom
// host at /, /snapshot and /snapshot?x (and the digest), the production pages.dev host, a preview alias
// and one deployment's own host when given.
export interface Probe {
  url: string;
  app: AppKind;
}
export function probesFor(host: string, pages: string, extra: string[] = []): Probe[] {
  const out: Probe[] = [
    { url: `https://${host}/`, app: "app" },
    { url: `https://${host}/snapshot`, app: "publish" },
    { url: `https://${host}/snapshot?x`, app: "publish" },
    { url: `https://${host}/snapshot/digest`, app: "publish" },
    { url: `https://${pages}/`, app: "pages" },
  ];
  for (const h of extra) {
    if (!h.endsWith(`.${pages}`) || !/^[a-z0-9-]+\.[a-z0-9-]+\.pages\.dev$/.test(h)) throw new Error(`${h} is not a preview host of ${pages}`);
    out.push({ url: `https://${h}/`, app: "pages" });
  }
  return out;
}

// The Worker's workers.dev URL: <script>.<account subdomain>.workers.dev, or null when the account has
// no workers.dev subdomain at all (then there is no such host).
export async function workersDevUrl(cf: Cf, acct: string): Promise<string | null> {
  try {
    const sub = await cf.get<{ subdomain?: string }>(`/accounts/${acct}/workers/subdomain`);
    return sub?.subdomain ? `https://${WORKER}.${sub.subdomain}.workers.dev/snapshot` : null;
  } catch {
    return null;
  }
}

// Every probe, each tried again on a failure the retry rule allows (no answer or a 5xx; a canary that
// is non-sensitive may allow any, while Access settles). The problems, empty when all passed.
export async function probeAll(
  fetchFn: Fetch,
  probes: Probe[],
  team: string,
  auds: Record<AppKind, string>,
  workersDev: string | null,
  log: (l: string) => void,
  o: { retries: number; wait: (ms: number) => Promise<void>; retryAll?: boolean; marker?: string },
): Promise<string[]> {
  const problems: string[] = [];
  for (const p of probes) {
    let v = await anonymous(fetchFn, p.url, team, auds[p.app]);
    for (let i = 0; !v.ok && (v.retry || o.retryAll) && i < o.retries; i++) {
      await o.wait(30_000);
      v = await anonymous(fetchFn, p.url, team, auds[p.app]);
    }
    log(`${v.ok ? "ok  " : "FAIL"} anonymous ${p.url}: ${v.what}`);
    if (!v.ok) problems.push(`anonymous ${p.url}: ${v.what}`);
  }
  if (workersDev) {
    const v = await notTheWorker(fetchFn, workersDev, o.marker);
    log(`${v.ok ? "ok  " : "FAIL"} workers.dev ${v.url}: ${v.what}`);
    if (!v.ok) problems.push(`workers.dev: ${v.what}`);
  } else log("ok   workers.dev: the account has no workers.dev subdomain, so there is no such host");
  return problems;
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
  want: { host: string; owner: string; preview?: string },
  fetchFn: Fetch,
  github: { repo: string; token: string } | null,
  log: (l: string) => void,
  retries = 10,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<string[]> {
  const { host } = want;
  const bad = hostnameProblem(host);
  if (bad) return [bad];
  const acct = await accountId(cf);
  const zone = await zoneOf(cf, acct, host);
  const team = teamOf(await cf.get<{ auth_domain?: string }>(`/accounts/${acct}/access/organizations`));
  const auds = await audsOf(cf, acct);
  const project = await cf.get<{ subdomain: string }>(`/accounts/${acct}/pages/projects/${PROJECT}`);
  const probes = probesFor(host, project.subdomain, want.preview ? [want.preview] : []);
  // A new custom hostname takes a few minutes for its certificate: no answer or a 5xx is tried again,
  // every 30 seconds for up to 5 minutes; anything else is the verdict.
  const problems = await probeAll(fetchFn, probes, team, auds, await workersDevUrl(cf, acct), log, { retries, wait });
  for (const p of await protectionProblems(cf, acct, { host, pages: project.subdomain, owner: want.owner, zone: zone.id, auds, workerMayBeAbsent: false })) {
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
    const want = { host: env("SURFACE_HOSTNAME"), owner: ownerEmailOf(process.env.SURFACE_OWNER_EMAIL), preview: env("SURFACE_PREVIEW_HOST") || undefined };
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

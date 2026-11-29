// The surface's smoke test, automated (surface/README.md, Deploy, step 4). Three parts:
// - anonymous requests to every hostname, each at / and /snapshot (and the digest on the custom one):
//   each must get a redirect to Access (to <team>.cloudflareaccess.com) or a 403, never a 200, never
//   anything else; the Worker's workers.dev host must not answer as the Worker at all;
// - the live account read through the API (follow-up 7, and the workers.dev follow-up): the one Access
//   application exactly as the setup made it, its owner policy exactly the owner's email, its exporter
//   policy (once there) exactly the one exporter service token and nothing else, no other application
//   on these hosts, and the deployed Worker with workers.dev and preview URLs off;
// - GitHub (follow-up 7): the bun job, with pytest and pr, a required check on main, from GitHub Actions.
// The service token's own checks (follow-up 12: 403 at GET /snapshot, the digest's fields only at the
// digest route) run on the Pi, where its secret lives (pi.ts smoke).
//
// Run: bun surface/deploy/smoke.ts   (CLOUDFLARE_SETUP_TOKEN, SURFACE_HOSTNAME, GITHUB_TOKEN, GITHUB_REPOSITORY)
import { cloudflare, type Cf, type Fetch } from "./cloudflare";
import { accountId, APP_NAME, EXPORTER_POLICY, OWNER_POLICY, ownerEmail, PROJECT, SERVICE_TOKEN, SESSION, WORKER, hostnameProblem, touches } from "./setup";

export type Verdict = { url: string; ok: boolean; what: string };

// One anonymous request, no credentials, no redirect followed.
export async function anonymous(fetchFn: Fetch, url: string, team: string): Promise<Verdict> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: "GET", redirect: "manual", headers: { "user-agent": "surface-smoke" } });
  } catch {
    return { url, ok: false, what: "no answer (an Access-covered host must answer with a redirect or a 403)" };
  }
  await res.body?.cancel().catch(() => {});
  if (res.status === 403) return { url, ok: true, what: "403" };
  if ([301, 302, 303, 307, 308].includes(res.status)) {
    const loc = res.headers.get("location") ?? "";
    let host = "";
    try {
      host = new URL(loc, url).host.toLowerCase();
    } catch {}
    if (`https://${host}` === team || host.endsWith(".cloudflareaccess.com")) {
      if (`https://${host}` !== team) return { url, ok: false, what: `a redirect to another team's Access (${host})` };
      return { url, ok: true, what: `${res.status} to Access` };
    }
    return { url, ok: false, what: `${res.status} to somewhere other than Access (${host || "no location"})` };
  }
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
  const deployments = await cf.get<{ url?: string }[]>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments`);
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

interface App {
  id: string;
  name: string;
  type: string;
  destinations?: { uri: string }[];
  self_hosted_domains?: string[];
  session_duration?: string;
  allowed_idps?: string[];
  policies?: { id: string; precedence?: number }[];
}
interface Policy {
  id: string;
  name: string;
  decision: string;
  include?: unknown[];
  exclude?: unknown[];
  require?: unknown[];
}

// Follow-up 7 and the workers.dev follow-up: the live account, read. Problems, or none.
export async function accountProblems(cf: Cf, acct: string, host: string, pages: string, owner: string): Promise<string[]> {
  const problems: string[] = [];
  const apps = await cf.list<App>(`/accounts/${acct}/access/apps`);
  const hosts = [host, pages, `*.${pages}`];
  const destinations = (a: App) => (a.destinations?.map((d) => d.uri) ?? a.self_hosted_domains ?? []).slice().sort();
  const mine = apps.filter((a) => a.name === APP_NAME);
  if (mine.length !== 1) return [`${mine.length} Access applications named ${APP_NAME}; there must be exactly one`];
  const app = mine[0];
  if (app.type !== "self_hosted") problems.push("the Access application is not self-hosted");
  if (JSON.stringify(destinations(app)) !== JSON.stringify(hosts.slice().sort())) problems.push("the Access application doesn't cover exactly the custom hostname, the Pages host and its previews");
  if (app.session_duration !== SESSION) problems.push(`the Access application's session is not ${SESSION}`);
  const idps = await cf.get<{ id: string; type: string }[]>(`/accounts/${acct}/access/identity_providers`);
  const otp = (idps ?? []).filter((i) => i.type === "onetimepin").map((i) => i.id);
  if ((app.allowed_idps ?? []).length !== 1 || !otp.includes(app.allowed_idps![0])) problems.push("the Access application allows a login other than the one-time PIN");
  for (const other of apps.filter((a) => a !== app))
    if (destinations(other).some((d) => touches(d, hosts)))
      problems.push(`another Access application (${other.name}) covers a surface host`);
  // Its policies: the owner's first, then (once there) the exporter's; nothing else.
  const attached = (app.policies ?? []).slice().sort((a, b) => (a.precedence ?? 0) - (b.precedence ?? 0));
  const all = await cf.list<Policy>(`/accounts/${acct}/access/policies`);
  const byId = new Map(all.map((p) => [p.id, p]));
  const names = attached.map((p) => byId.get(p.id)?.name ?? "an unknown policy");
  if (!(names.length === 1 && names[0] === OWNER_POLICY) && !(names.length === 2 && names[0] === OWNER_POLICY && names[1] === EXPORTER_POLICY))
    problems.push(`the Access application's policies are not exactly "${OWNER_POLICY}" (then "${EXPORTER_POLICY}"): ${names.join(", ") || "none"}`);
  const ownerP = attached.map((p) => byId.get(p.id)).find((p) => p?.name === OWNER_POLICY);
  if (ownerP) {
    const inc = JSON.stringify(ownerP.include ?? []);
    if (ownerP.decision !== "allow" || inc !== JSON.stringify([{ email: { email: owner } }]) || (ownerP.exclude ?? []).length || (ownerP.require ?? []).length)
      problems.push(`the "${OWNER_POLICY}" policy is not Allow for exactly the owner's email`);
  }
  const exporterP = attached.map((p) => byId.get(p.id)).find((p) => p?.name === EXPORTER_POLICY);
  const tokens = await cf.list<{ id: string; name: string }>(`/accounts/${acct}/access/service_tokens`);
  const exporter = tokens.filter((t) => t.name === SERVICE_TOKEN);
  if (exporterP) {
    // Follow-up 7: the service token's policy lets in exactly the one exporter token, no identity, no
    // other token, no "any service token". Access can't tell methods or paths apart inside one
    // application; the Worker refuses the token everywhere but PUT /snapshot and GET /snapshot/digest
    // (the Pi's smoke test proves that live).
    const want = exporter.length === 1 ? JSON.stringify([{ service_token: { token_id: exporter[0].id } }]) : null;
    if (exporterP.decision !== "non_identity" || JSON.stringify(exporterP.include ?? []) !== want || (exporterP.exclude ?? []).length || (exporterP.require ?? []).length)
      problems.push(`the "${EXPORTER_POLICY}" policy is not Service Auth for exactly the one ${SERVICE_TOKEN} token`);
  }
  if (exporter.length > 1) problems.push(`${exporter.length} service tokens are named ${SERVICE_TOKEN}; there must be one`);
  // The deployed Worker: no workers.dev host and no preview URLs, whatever the dashboard did.
  try {
    const sub = await cf.get<{ enabled?: boolean; previews_enabled?: boolean }>(`/accounts/${acct}/workers/scripts/${WORKER}/subdomain`);
    if (sub?.enabled !== false) problems.push("the Worker's workers.dev host is on");
    if (sub?.previews_enabled !== false) problems.push("the Worker's preview URLs are on");
  } catch (e) {
    problems.push(`the Worker's workers.dev setting could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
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
  host: string,
  fetchFn: Fetch,
  github: { repo: string; token: string } | null,
  log: (l: string) => void,
  retries = 10,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<string[]> {
  const bad = hostnameProblem(host);
  if (bad) return [bad];
  const acct = await accountId(cf);
  const org = await cf.get<{ auth_domain: string }>(`/accounts/${acct}/access/organizations`);
  const team = `https://${String(org.auth_domain).toLowerCase()}`;
  const { covered, workersDev } = await hostsOf(cf, acct, host);
  const problems: string[] = [];
  for (const url of urlsFor(covered, host)) {
    // A new custom hostname takes a few minutes for its certificate: anything but a 200 (served without
    // Access, never retried) or a pass is tried again, every 30 seconds for up to 5 minutes.
    let v = await anonymous(fetchFn, url, team);
    for (let i = 0; !v.ok && !v.what.startsWith("200") && i < retries; i++) {
      await wait(30_000);
      v = await anonymous(fetchFn, url, team);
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
  const pages = covered[1];
  for (const p of await accountProblems(cf, acct, host, pages, await ownerEmail(cf))) {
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
    const problems = await smoke(cf, env("SURFACE_HOSTNAME"), (u, i) => fetch(u, i), gh, (l) => console.log(l));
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

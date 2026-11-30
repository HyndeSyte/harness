// The surface's smoke test (surface/README.md, Deploy), in three places, judged by one rule:
// - the deploy job's canary (deploy.ts), before anything real is uploaded: anonymous requests with
//   redirects off to the custom host at /, /snapshot, /snapshot?x and /snapshot/digest, the production
//   pages.dev host, the canary's preview alias and its own deployment host must each get Access's
//   challenge for the application covering that URL, and the canary Worker's workers.dev URL must give
//   Cloudflare's error 1042. It proves Access covers those hosts and paths, and that workers.dev off
//   hides a script, on this account, today; nothing about the real build (held round 3, item 4);
// - the deploy job again, after the real upload and before the run counts as done: the same requests
//   at the live hosts, the real deployment's own host and every alias it was given, and the real
//   Worker's workers.dev URL;
// - the cleanup job: the same requests again (the preview alias is the canary's from that run), the
//   live account read through the API (protectionProblems, as before the deploy), and GitHub
//   (follow-up 7): the bun job, with pytest and pr, a required check on main.
// Access's challenge is a 302 to this team's /cdn-cgi/access/login/ carrying the covering application's
// audience, or a 403 Access itself served (round 1, fix 2); a 403 from the Worker or Pages, a 404, a 5xx,
// a 200 or anything else fails. The service token's own checks (follow-up 12) run on the Pi, where its
// secret lives (pi.ts smoke).
//
// Run: bun --no-install surface/deploy/smoke.ts   (CLOUDFLARE_SETUP_TOKEN, SURFACE_HOSTNAME,
//      SURFACE_OWNER_EMAIL, SURFACE_PREVIEW_HOST, GITHUB_TOKEN, GITHUB_REPOSITORY)
import { randomBytes } from "node:crypto";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
import { accountId, audsOf, ownerEmailOf, PROJECT, WORKER, hostnameProblem, protectionProblems, teamOf, zoneOf, type AppKind } from "./setup";
import { liveWorker } from "./upload";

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

// A Worker's workers.dev host, with workers.dev off (held round 3, item 6): it passes only on the one
// answer Cloudflare documents for a workers.dev URL with no Worker serving it, its error 1042 (as text,
// "error code: 1042", or its error page, "Error 1042"), with a 4xx or 5xx status. No answer at all (a
// DNS failure, a timeout, the runner's network) fails and is tried again: the workers.dev name always
// resolves while the account has a workers.dev subdomain, so silence proves nothing. The Worker's own
// JSON, or the canary's marker, fails at once. The API read of the flags (off) is the other half.
export const WORKERS_DEV_OFF = /\berror code:?\s*1042\b|\bError\s+1042\b/i;
export async function workersDevOff(fetchFn: Fetch, url: string, marker?: string): Promise<Verdict> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: "GET", redirect: "manual", headers: { "user-agent": "surface-smoke" } });
  } catch {
    return { url, ok: false, retry: true, what: "no answer (a workers.dev host with workers.dev off answers Cloudflare's error 1042)" };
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
  if (res.status >= 400 && WORKERS_DEV_OFF.test(text)) return { url, ok: true, what: `${res.status}, Cloudflare's error 1042 (no Worker serves this workers.dev URL)` };
  return { url, ok: false, retry: res.status >= 500, what: `${res.status}, not Cloudflare's error 1042 (the one answer that shows workers.dev off)` };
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
    { url: `https://${host}/snapshot/attach`, app: "attach" },
    { url: `https://${pages}/`, app: "pages" },
  ];
  for (const h of extra) {
    if (!h.endsWith(`.${pages}`) || !/^[a-z0-9-]+\.[a-z0-9-]+\.pages\.dev$/.test(h)) throw new Error(`${h} is not a preview host of ${pages}`);
    out.push({ url: `https://${h}/`, app: "pages" });
  }
  return out;
}

// --- workers.dev, decided by the API (review round 1 of pull request 97, item 2) --------------------

// Cloudflare documents error 1042 for more than a workers.dev URL with workers.dev off (a Worker
// fetching a same-zone Worker; a name with no Worker at all), so the answer alone proves nothing. The
// gate is the API: the script's own subdomain setting read back (GET .../workers/scripts/<name>/
// subdomain), enabled false and previews_enabled false, each exactly. The probe's host is built from
// what the API read (the script's name as its upload answered it, the account's subdomain from GET
// /workers/subdomain), never from config. The 1042 probe stays as a second check, of the script's
// workers.dev host and a preview host of it, each twice with a short wait between.
export type WorkersDevState = { enabled: unknown; previews_enabled: unknown };
export async function scriptSubdomain(cf: Cf, acct: string, script: string): Promise<WorkersDevState | null> {
  if (!/^[a-z0-9-]{1,63}$/.test(script)) throw new Error(`${script} is not a Worker script name`);
  try {
    const s = await cf.get<WorkersDevState>(`/accounts/${acct}/workers/scripts/${script}/subdomain`);
    if (!s || typeof s !== "object") throw new Error(`the workers.dev setting of ${script} is not an answer this can read`);
    return s;
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return null;
    throw e;
  }
}
export async function accountSubdomain(cf: Cf, acct: string): Promise<string | null> {
  try {
    const sub = await cf.get<{ subdomain?: string }>(`/accounts/${acct}/workers/subdomain`);
    if (!sub?.subdomain || !/^[a-z0-9-]+$/.test(sub.subdomain)) throw new Error("the account's workers.dev subdomain could not be read");
    return sub.subdomain;
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return null;
    throw e;
  }
}

export interface GateOptions {
  // A script the API lists nowhere is allowed (nothing is served under its name): only in the preflight,
  // before a script exists. Everywhere else a script with no API state fails.
  absentOk?: boolean;
  // A version id of the script, for its own version URL (<first 8>-<script>.<subdomain>.workers.dev).
  version?: string | null;

  wait: (ms: number) => Promise<void>;
  // The wait between the two probes of each host.
  delayMs?: number;
  marker?: string;
  log: (l: string) => void;
}
export async function workersDevGate(cf: Cf, acct: string, script: string, fetchFn: Fetch, o: GateOptions): Promise<string[]> {
  const problems: string[] = [];
  const state = await scriptSubdomain(cf, acct, script);
  if (!state) {
    const listed = (await cf.rows<{ id: string }>(`/accounts/${acct}/workers/scripts`)).some((s) => s.id === script);
    if (!o.absentOk || listed) {
      problems.push(`workers.dev of ${script}: the API holds no workers.dev setting for it, so nothing shows its workers.dev is off`);
      o.log(`FAIL workers.dev ${script}: no API state`);
      return problems;
    }
    o.log(`ok   workers.dev ${script}: no such script (the API lists none by that name), so nothing is served under it`);
  } else {
    if (state.enabled !== false) problems.push(`workers.dev of ${script}: the API reads enabled ${JSON.stringify(state.enabled)}, not false`);
    if (state.previews_enabled !== false) problems.push(`workers.dev of ${script}: the API reads previews_enabled ${JSON.stringify(state.previews_enabled)}, not false`);
    o.log(`${problems.length ? "FAIL" : "ok  "} workers.dev ${script}: the API reads enabled ${JSON.stringify(state.enabled)}, previews_enabled ${JSON.stringify(state.previews_enabled)}`);
    if (problems.length) return problems;
  }
  const sub = await accountSubdomain(cf, acct);
  if (!sub) {
    o.log("ok   workers.dev: the account has no workers.dev subdomain (the API's 404), so there is no such host");
    return problems;
  }
  // Review round 1 of pull request 98, item 4: a script that is there has its live version's own URL
  // probed anonymously (previews_enabled off covers version URLs too; the probe shows it). A version not
  // given is read from the script's deployments; one that can't be read fails, never a stand-in.
  let version = o.version ?? null;
  if (state && !version) {
    try {
      version = (await liveWorker(cf, acct, script)).version;
    } catch (e) {
      version = null;
      o.log(`FAIL workers.dev ${script}: its live version could not be read (${e instanceof Error ? e.message : String(e)})`);
    }
  }
  const prefix = (version ?? "").replace(/-/g, "").slice(0, 8);
  if (state && !/^[0-9a-f]{8}$/.test(prefix)) {
    problems.push(`workers.dev of ${script}: the live version's id could not be read, so its own version URL can't be probed`);
    return problems;
  }
  const hosts = [`https://${script}.${sub}.workers.dev/`, `https://${/^[0-9a-f]{8}$/.test(prefix) ? prefix : "00000000"}-${script}.${sub}.workers.dev/`];
  for (let round = 0; round < 2; round++) {
    if (round) await o.wait(o.delayMs ?? 5_000);
    for (const url of hosts) {
      const v = await workersDevOff(fetchFn, url, o.marker);
      o.log(`${v.ok ? "ok  " : "FAIL"} workers.dev ${url}: ${v.what}${round ? " (again, after a wait)" : ""}`);
      if (!v.ok) problems.push(`workers.dev ${url}: ${v.what}`);
    }
  }
  return [...new Set(problems)];
}

// Every probe, each tried again on a failure the retry rule allows (no answer or a 5xx; a canary that
// is non-sensitive may allow any, while Access settles). The problems, empty when all passed.
export async function probeAll(
  fetchFn: Fetch,
  probes: Probe[],
  team: string,
  auds: Record<AppKind, string>,
  log: (l: string) => void,
  o: { retries: number; wait: (ms: number) => Promise<void>; retryAll?: boolean },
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
  return problems;
}

// The full probe set (review round 1 of pull request 97, items 1b and 3): anonymous requests to the
// custom host's paths, the production pages.dev host, a wildcard preview host never deployed (a fresh
// random name: *.<project>.pages.dev must be covered whole), the canary's branch alias and any other
// host given, each needing Access's challenge; and the workers.dev gate of each script given (the API's
// setting, then error 1042 on its workers.dev and preview hosts). The preflight runs it before any
// upload, the deploy after, the attach after its secret writes.
export async function probeSet(
  cf: Cf,
  r: { host: string; accountId: string; teamDomain: string; pages: string; auds: Record<AppKind, string> },
  fetchFn: Fetch,
  log: (l: string) => void,
  o: { wait: (ms: number) => Promise<void>; retries: number; retryAll?: boolean; extraHosts?: string[]; scripts?: { name: string; absentOk?: boolean; version?: string | null; marker?: string }[]; delayMs?: number },
): Promise<string[]> {
  const wildcard = `preflight-${randomBytes(4).toString("hex")}.${r.pages}`;
  const extra = [wildcard, `canary.${r.pages}`, ...(o.extraHosts ?? [])].filter((h, i, all) => all.indexOf(h) === i);
  const problems = await probeAll(fetchFn, probesFor(r.host, r.pages, extra), r.teamDomain, r.auds, log, { retries: o.retries, wait: o.wait, retryAll: o.retryAll });
  for (const sc of o.scripts ?? [{ name: WORKER }])
    problems.push(...(await workersDevGate(cf, r.accountId, sc.name, fetchFn, { absentOk: sc.absentOk, version: sc.version, marker: sc.marker, wait: o.wait, delayMs: o.delayMs, log })));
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
  const problems = await probeAll(fetchFn, probes, team, auds, log, { retries, wait });
  problems.push(...(await workersDevGate(cf, acct, WORKER, fetchFn, { wait, log })));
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

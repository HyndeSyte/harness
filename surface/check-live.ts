// The after-deploy check (surface/README.md, Deploy): a read-only script the operator runs by hand after
// deploying from a main commit. It never writes anything: every request it makes is a GET, and the only
// credentials it reads are a read-only Cloudflare API token (Access: Apps and Policies, Read) and, for the
// one static file below, the owner's own short-lived Access token for the app hostname. It never reads or
// sends the exporter's credentials. It checks:
// - the app hostname serves the expected build id (/build-id.txt, read through Access as the owner);
// - the data routes on both hostnames, asked anonymously, are refused by Access and carry Cache-Control
//   no-store; on the ingest hostname the refusal must be Access's own 401 or 403, never a redirect to a
//   sign-in page (that would mean its policy is Allow, not Service Auth: round 1 of pull request 109, item 3);
// - the Worker's workers.dev host gives no Worker response;
// - the Pages project's pages.dev hostnames (the production one, the main branch alias and a preview
//   alias) are not open: each is refused by Access, or has no deployment (round 1 of pull request 109,
//   item 6);
// - the account's Access applications, read through the API: exactly one application covers each hostname,
//   on the whole hostname (no path), with exactly one policy: on the app hostname, allow the owner's email
//   alone; on the ingest hostname, Service Auth for the exporter's service token alone.
// One plain line per check; on any failure it exits 1, with a line on how to roll back.
//
// Run: bun surface/check-live.ts, with in the environment SURFACE_APP_HOST, SURFACE_INGEST_HOST,
//   SURFACE_BUILD_ID, SURFACE_OWNER_ACCESS_TOKEN, SURFACE_OWNER_EMAIL, SURFACE_ACCESS_TEAM_DOMAIN,
//   SURFACE_APP_ACCESS_APP_ID, SURFACE_INGEST_ACCESS_APP_ID, SURFACE_EXPORTER_SERVICE_TOKEN_ID,
//   SURFACE_WORKERS_SUBDOMAIN, SURFACE_PAGES_PROJECT, SURFACE_CHECK_API_TOKEN, CLOUDFLARE_ACCOUNT_ID.

export const ROLLBACK =
  "Cloudflare's dashboard rollback (Workers and Pages: the deployment's Rollback) restores the last good deployment.";
export const WORKER = "surface-snapshot";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export interface Settings {
  appHost: string;
  ingestHost: string;
  buildId: string;
  ownerAccessToken: string;
  owner: string;
  team: string;
  appAccessId: string;
  ingestAccessId: string;
  exporterTokenId: string;
  workersSubdomain: string;
  pagesProject: string;
  apiToken: string;
  account: string;
}
export type Line = { ok: boolean; text: string };

// One GET, no redirect followed. Network errors and 5xx are tried again a few times: a deploy can take a
// little while to reach every edge.
export async function ask(fetchFn: Fetch, url: string, headers: Record<string, string> = {}, tries = 4, wait = (ms: number) => Bun.sleep(ms)): Promise<Response | null> {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchFn(url, { method: "GET", redirect: "manual", headers: { "user-agent": "surface-check-live", ...headers } });
      if (res.status < 500 || i === tries - 1) return res;
      await res.body?.cancel();
    } catch {
      if (i === tries - 1) return null;
    }
    await wait(3_000);
  }
  return null;
}

// Access's refusal of an anonymous request: a redirect to the team's /cdn-cgi/access/login/, or a 401 or
// 403 that Access served itself (its cf-access-domain header names the team). Null when it is one. With
// login false (the ingest hostname, whose one policy is Service Auth) any redirect is wrong: a redirect to
// a sign-in page there means the policy is Allow, and the exporter would get a login page too.
export const INGEST_LOGIN =
  "Access sent it to a sign-in page: the ingest application's policy action must be Service Auth, not Allow (surface/README.md, One-time setup)";
export function refusalProblem(res: Response | null, team: string, login = true): string | null {
  if (!res) return "no answer";
  if ([301, 302, 303, 307, 308].includes(res.status)) {
    if (!login) return `${res.status}: ${INGEST_LOGIN}`;
    let to: URL;
    try {
      to = new URL(res.headers.get("location") ?? "");
    } catch {
      return `${res.status} with no usable location`;
    }
    if (to.origin !== team) return `${res.status} to ${to.host}, not this team's Access`;
    if (!to.pathname.startsWith("/cdn-cgi/access/login/")) return `${res.status} to this team, but not to its sign-in`;
    return null;
  }
  if (res.status === 401 || res.status === 403) {
    const domain = (res.headers.get("cf-access-domain") ?? "").toLowerCase();
    if (domain && `https://${domain}` === team) return null;
    return `${res.status}, but not from Access`;
  }
  return `${res.status}${res.status >= 200 && res.status < 300 ? ", served without Access" : ""}`;
}

// --- the Access applications ---------------------------------------------------------------------------

export type App = { id?: unknown; name?: unknown; domain?: unknown; self_hosted_domains?: unknown; destinations?: unknown; policies?: unknown };
type Rule = Record<string, unknown>;
const empty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);

// Every hostname-and-path an application covers, as the API gives them.
export function domainsOf(app: App): string[] {
  const out = new Set<string>();
  if (typeof app.domain === "string" && app.domain) out.add(app.domain);
  if (Array.isArray(app.self_hosted_domains)) for (const d of app.self_hosted_domains) if (typeof d === "string" && d) out.add(d);
  if (Array.isArray(app.destinations))
    for (const d of app.destinations) {
      const uri = d && typeof d === "object" ? (d as Rule).uri : undefined;
      if (typeof uri === "string" && uri) out.add(uri);
    }
  return [...out];
}
// A domain entry's hostname and path ("host/path" or "host"), lower case, a scheme dropped.
function split(domain: string): { host: string; path: string } {
  const d = domain.trim().toLowerCase().replace(/^[a-z]+:\/\//, "");
  const i = d.indexOf("/");
  return i < 0 ? { host: d, path: "" } : { host: d.slice(0, i), path: d.slice(i).replace(/\/+$/, "") };
}
// Whether a domain entry covers this hostname: the same host, or a wildcard over it.
function covers(domain: string, host: string): boolean {
  const h = split(domain).host;
  if (h === host) return true;
  if (h.startsWith("*.")) return host.endsWith(h.slice(1));
  return h === "*";
}

// What is wrong with how the account's applications cover one hostname, or null: exactly one application
// covers it, it is the one expected, and it covers the hostname whole, never a path.
export function coverageProblem(apps: App[], host: string, expectedId: string, label: string): string | null {
  const over = apps.filter((a) => domainsOf(a).some((d) => covers(d, host)));
  if (over.length !== 1) return `${over.length} Access applications cover the ${label} hostname, not exactly one`;
  const app = over[0];
  if (app.id !== expectedId) return `the Access application on the ${label} hostname is not the one named in SURFACE_${label.toUpperCase()}_ACCESS_APP_ID`;
  const paths = domainsOf(app).filter((d) => covers(d, host) && split(d).path !== "");
  if (paths.length) return `the ${label} hostname's Access application is on a path, not the whole hostname`;
  return null;
}

// The one policy's shape: what is wrong with it, or null.
function onePolicy(app: App, decision: string, label: string): { rule: Rule } | string {
  const policies = app.policies;
  if (!Array.isArray(policies)) return `the ${label} Access application's policies could not be read`;
  if (policies.length !== 1) return `the ${label} Access application has ${policies.length} policies, not exactly one`;
  const p = policies[0] as Rule;
  if (p.decision !== decision) return `the ${label} Access policy's action is ${JSON.stringify(p.decision)}, not ${decision}`;
  if (!empty(p.exclude)) return `the ${label} Access policy has exclude rules`;
  if (!empty(p.require)) return `the ${label} Access policy has require rules`;
  const include = p.include;
  if (!Array.isArray(include) || include.length !== 1) return `the ${label} Access policy's include is not exactly one rule`;
  const rule = include[0] as Rule;
  if (!rule || typeof rule !== "object" || Object.keys(rule).length !== 1) return `the ${label} Access policy's include is not exactly one rule`;
  return { rule };
}

// The app hostname: allow, the owner's email alone.
export function ownerPolicyProblem(app: App, owner: string): string | null {
  const p = onePolicy(app, "allow", "app");
  if (typeof p === "string") return p;
  const email = (p.rule.email as Rule | null | undefined)?.email;
  if (typeof email !== "string") return "the app Access policy's include is not one email address";
  if (email.trim().toLowerCase() !== owner.trim().toLowerCase()) return "the app Access policy's include is an email other than the owner's";
  return null;
}

// The ingest hostname: Service Auth (non_identity), the exporter's service token alone.
export function servicePolicyProblem(app: App, tokenId: string): string | null {
  const p = onePolicy(app, "non_identity", "ingest");
  if (typeof p === "string") return p;
  const id = (p.rule.service_token as Rule | null | undefined)?.token_id;
  if (typeof id !== "string") return "the ingest Access policy's include is not one service token";
  if (id !== tokenId) return "the ingest Access policy's include is a service token other than the exporter's";
  return null;
}

async function api<T>(fetchFn: Fetch, s: Settings, path: string): Promise<{ result: T; info?: Rule } | string> {
  try {
    const res = await fetchFn(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(s.account)}${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${s.apiToken}` },
    });
    const body = (await res.json()) as { success?: boolean; result?: T; result_info?: Rule };
    if (!res.ok || body.success !== true || body.result === undefined) return `HTTP ${res.status}`;
    return { result: body.result, info: body.result_info };
  } catch {
    return "no answer";
  }
}

// --- the checks ----------------------------------------------------------------------------------------

export async function checkLive(s: Settings, fetchFn: Fetch = fetch, wait?: (ms: number) => Promise<void>): Promise<Line[]> {
  const lines: Line[] = [];
  const line = (problem: string | null, okText: string) => lines.push(problem ? { ok: false, text: problem } : { ok: true, text: okText });
  const app = `https://${s.appHost}`;
  const ingest = `https://${s.ingestHost}`;

  // 1. The build, on the app hostname, read as the owner through Access.
  const b = await ask(fetchFn, `${app}/build-id.txt`, { "cf-access-token": s.ownerAccessToken }, 4, wait);
  const served = b && b.status === 200 ? (await b.text()).trim() : null;
  line(
    served === s.buildId ? null : `${app}/build-id.txt does not serve the expected build id (${served === null ? `not read: ${b ? b.status : "no answer"}` : `it serves ${JSON.stringify(served.slice(0, 80))}`})`,
    `${app} serves build ${s.buildId}`,
  );

  // 2. The data routes, anonymous: refused by Access, never cached.
  for (const url of [`${app}/snapshot`, `${app}/snapshot?x`, `${app}/snapshot/digest`, `${ingest}/snapshot`, `${ingest}/snapshot/digest`]) {
    const res = await ask(fetchFn, url, {}, 4, wait);
    const why = refusalProblem(res, s.team, !url.startsWith(`${ingest}/`));
    const cache = res?.headers.get("cache-control") ?? "";
    await res?.body?.cancel();
    line(
      why ? `GET ${url} without credentials was not refused by Access: ${why}` : /(^|[\s,])no-store($|[\s,])/i.test(cache) ? null : `GET ${url} has no Cache-Control no-store`,
      `GET ${url} without credentials: refused by Access, Cache-Control no-store`,
    );
  }

  // 3. workers.dev: an answer, and never the Worker's.
  const dev = `https://${WORKER}.${s.workersSubdomain}.workers.dev/snapshot`;
  const d = await ask(fetchFn, dev, {}, 4, wait);
  let devProblem: string | null = null;
  if (!d) devProblem = `${dev} gave no answer at all (check SURFACE_WORKERS_SUBDOMAIN)`;
  else {
    const text = await d.text();
    let workerJson = false;
    try {
      const j = JSON.parse(text);
      workerJson = !!j && typeof j === "object" && "error" in j;
    } catch {}
    if (d.status < 400 || workerJson || /private, no-store/.test(d.headers.get("cache-control") ?? ""))
      devProblem = `${dev} answered as the Worker (${d.status}): workers.dev must be off`;
  }
  line(devProblem, `${dev}: no Worker response`);

  // 3b. The Pages project's pages.dev hostnames, anonymous: never open (round 1 of pull request 109, item 6).
  for (const [host, kind] of pagesHosts(s.pagesProject)) {
    const url = `https://${host}/build-id.txt`;
    const res = await ask(fetchFn, url, {}, 4, wait);
    const p = pagesProblem(res, s.team, kind);
    await res?.body?.cancel();
    line(p.problem, `${url}: ${p.okText}`);
  }

  // 4. The Access applications, read through the API (GET only).
  const all: App[] = [];
  let listProblem: string | null = null;
  for (let page = 1; page <= 50; page++) {
    const r = await api<App[]>(fetchFn, s, `/access/apps?per_page=100&page=${page}`);
    if (typeof r === "string") {
      listProblem = `the account's Access applications could not be listed (${r})`;
      break;
    }
    all.push(...r.result);
    const total = Number(r.info?.total_pages ?? 1);
    if (!Number.isFinite(total) || page >= total || r.result.length === 0) break;
  }
  if (listProblem) line(listProblem, "");
  else {
    line(coverageProblem(all, s.appHost, s.appAccessId, "app"), `exactly one Access application covers ${s.appHost}, on the whole hostname`);
    line(coverageProblem(all, s.ingestHost, s.ingestAccessId, "ingest"), `exactly one Access application covers ${s.ingestHost}, on the whole hostname`);
  }
  for (const [id, label, check, okText] of [
    [s.appAccessId, "app", (a: App) => ownerPolicyProblem(a, s.owner), "the app hostname's Access policy: allow, the owner's email only"],
    [s.ingestAccessId, "ingest", (a: App) => servicePolicyProblem(a, s.exporterTokenId), "the ingest hostname's Access policy: Service Auth, the exporter's service token only"],
  ] as const) {
    const r = await api<App>(fetchFn, s, `/access/apps/${encodeURIComponent(id)}`);
    line(typeof r === "string" ? `the ${label} Access application could not be read (${r})` : check(r.result), okText);
  }
  return lines;
}

// The pages.dev hostnames checked: the production one (it always serves the latest production deploy),
// the production branch's alias, and a preview alias no deploy makes (so it shows whether Access covers
// every preview hostname).
export type PagesKind = "production" | "branch" | "preview";
export const PREVIEW_PROBE = "check-live-preview";
export function pagesHosts(project: string): [string, PagesKind][] {
  return [
    [`${project}.pages.dev`, "production"],
    [`main.${project}.pages.dev`, "branch"],
    [`${PREVIEW_PROBE}.${project}.pages.dev`, "preview"],
  ];
}
// Whether a pages.dev hostname is open: refused by Access is closed; a 404 is closed on an alias (no
// deployment there); anything served, or redirected elsewhere, is open.
export function pagesProblem(res: Response | null, team: string, kind: PagesKind): { problem: string | null; okText: string } {
  const host = kind === "production" ? "the production pages.dev hostname" : kind === "branch" ? "the main branch's pages.dev alias" : "a preview pages.dev hostname";
  const fix = "turn on Access for the project's pages.dev hostnames and previews, or turn previews off (surface/README.md, One-time setup)";
  if (!res) return { problem: `${host} gave no answer, so whether pages.dev is open is unknown`, okText: "" };
  if (!refusalProblem(res, team)) return { problem: null, okText: `pages.dev is closed: ${host} is refused by Access` };
  if (kind !== "production" && res.status === 404)
    return { problem: null, okText: `pages.dev is closed: no deployment on ${host}${kind === "preview" ? " (Access does not cover preview hostnames, so previews must stay off)" : ""}` };
  return { problem: `pages.dev is open: ${host} answered ${res.status} without Access; ${fix}`, okText: "" };
}

export const NEEDED = [
  "SURFACE_APP_HOST",
  "SURFACE_INGEST_HOST",
  "SURFACE_BUILD_ID",
  "SURFACE_OWNER_ACCESS_TOKEN",
  "SURFACE_OWNER_EMAIL",
  "SURFACE_ACCESS_TEAM_DOMAIN",
  "SURFACE_APP_ACCESS_APP_ID",
  "SURFACE_INGEST_ACCESS_APP_ID",
  "SURFACE_EXPORTER_SERVICE_TOKEN_ID",
  "SURFACE_WORKERS_SUBDOMAIN",
  "SURFACE_PAGES_PROJECT",
  "SURFACE_CHECK_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
] as const;
const HOST = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

// The settings, or the names of the ones missing or malformed (never their values).
export function settingsFromEnv(env: Record<string, string | undefined>): Settings | string[] {
  const v = (name: string) => (env[name] ?? "").trim();
  const bad: string[] = NEEDED.filter((n) => !v(n));
  for (const n of ["SURFACE_APP_HOST", "SURFACE_INGEST_HOST"]) if (v(n) && !HOST.test(v(n).toLowerCase())) bad.push(`${n} (not a plain hostname)`);
  if (v("SURFACE_PAGES_PROJECT") && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(v("SURFACE_PAGES_PROJECT"))) bad.push("SURFACE_PAGES_PROJECT (not a Pages project name)");
  if (v("SURFACE_APP_HOST") && v("SURFACE_APP_HOST").toLowerCase() === v("SURFACE_INGEST_HOST").toLowerCase()) bad.push("SURFACE_INGEST_HOST (the same as SURFACE_APP_HOST)");
  if (bad.length) return bad;
  return {
    appHost: v("SURFACE_APP_HOST").toLowerCase(),
    ingestHost: v("SURFACE_INGEST_HOST").toLowerCase(),
    buildId: v("SURFACE_BUILD_ID"),
    ownerAccessToken: v("SURFACE_OWNER_ACCESS_TOKEN"),
    owner: v("SURFACE_OWNER_EMAIL"),
    team: v("SURFACE_ACCESS_TEAM_DOMAIN").replace(/\/+$/, "").replace(/^(https?:\/\/)?/i, "https://").toLowerCase(),
    appAccessId: v("SURFACE_APP_ACCESS_APP_ID"),
    ingestAccessId: v("SURFACE_INGEST_ACCESS_APP_ID"),
    exporterTokenId: v("SURFACE_EXPORTER_SERVICE_TOKEN_ID"),
    workersSubdomain: v("SURFACE_WORKERS_SUBDOMAIN"),
    pagesProject: v("SURFACE_PAGES_PROJECT"),
    apiToken: v("SURFACE_CHECK_API_TOKEN"),
    account: v("CLOUDFLARE_ACCOUNT_ID"),
  };
}

// The printed report: one line per check, then the verdict; exit code 1 on any failure.
export function report(lines: Line[]): { text: string[]; code: number } {
  const text = lines.map((l) => `${l.ok ? "ok  " : "FAIL"} ${l.text}`);
  const failed = lines.some((l) => !l.ok);
  text.push(failed ? `FAIL the live surface is not as it should be. ${ROLLBACK}` : "ok   every check passed");
  return { text, code: failed ? 1 : 0 };
}

if (import.meta.main) {
  const s = settingsFromEnv(process.env);
  if (Array.isArray(s)) {
    console.log(`FAIL not set: ${s.join(", ")} (surface/README.md, After a deploy). Nothing was checked.`);
    process.exit(1);
  }
  let out: { text: string[]; code: number };
  try {
    out = report(await checkLive(s));
  } catch {
    out = { text: [`FAIL the check itself failed. ${ROLLBACK}`], code: 1 };
  }
  for (const l of out.text) console.log(l);
  process.exit(out.code);
}

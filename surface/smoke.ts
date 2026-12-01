// The surface's smoke test, run by the deploy job right after the deploy (surface/README.md, Deploy).
// No credential that can read a record. It reads the Access settings through the API with the Access
// read token (CLOUDFLARE_ACCESS_READ_TOKEN: Access apps, policies and service tokens, read only), and
// makes its requests to the app's hosts anonymously, but for one: the build id, read on the Pages
// project's own pages.dev host (behind Access) with the deploy check's service token, which Access lets
// through there and nowhere else. It checks (round 1 of pull request 106, fixes 1 and 5):
// - Access coverage, from the API: every Access application on the custom hostname and on the Pages
//   project's pages.dev hosts is listed, and each of its policies allows only the owner's email, or (as a
//   service-auth policy) only the exporter's service token on exactly <hostname>/snapshot, or only the
//   deploy check's service token on pages.dev. A bypass, everyone, any valid service token, any other
//   rule or decision fails it. The hostname's root, its /snapshot path and both pages.dev hosts must each
//   have an application, the /snapshot one with the owner's policy and the exporter's, and the Worker's
//   ACCESS_AUD must name the /snapshot application's audience. Each service token's client id is checked
//   against the one configured;
// - the custom domain and every Worker route, asked without credentials, get Access's answer (its sign-in
//   redirect to the team's login host, or a refusal Access served itself), never the Worker's; PUT
//   /snapshot without the service token, and with a made-up one, too; nothing else on the host answers
//   without Access either;
// - the new build is live: the Pages production host serves this run's build id (read with the deploy
//   check's token), and refuses an anonymous request;
// - the Worker's workers.dev host gives no Worker response.
// Every request check is retried every 10 seconds for up to two minutes (a deploy takes a little while
// to reach every edge) before it fails. The first failure ends it with one plain line naming it; the
// deploy job then rolls back (surface/release.ts rollback).
//
// Run: bun surface/smoke.ts   (the settings: settingsFromEnv below)

export const WORKER = "surface-snapshot";
export const PROPAGATION_MS = 2 * 60_000;
export const RETRY_MS = 10_000;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export class Failed extends Error {}
const fail = (what: string): never => {
  throw new Failed(what);
};

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => Bun.sleep(ms) };

// One request, no redirect followed; null when nothing answered.
export async function ask(fetchFn: Fetch, url: string, method = "GET", headers: Record<string, string> = {}): Promise<Response | null> {
  try {
    return await fetchFn(url, { method, redirect: "manual", headers: { "user-agent": "surface-smoke", ...headers } });
  } catch {
    return null;
  }
}

// A check that may need the deploy to propagate: tried until it gives no problem, every RETRY_MS, for up
// to PROPAGATION_MS from the first try. Its last problem is what fails.
export async function retried(check: () => Promise<string | null>, clock: Clock, limitMs = PROPAGATION_MS): Promise<string | null> {
  const start = clock.now();
  for (;;) {
    const problem = await check();
    if (problem === null) return null;
    if (clock.now() - start + RETRY_MS > limitMs) return problem;
    await clock.sleep(RETRY_MS);
  }
}

// The Worker's own answers are JSON with an error field, marked private, no-store (worker.ts noStore).
async function looksLikeWorker(res: Response): Promise<boolean> {
  if (/private, no-store/i.test(res.headers.get("cache-control") ?? "") && /json/i.test(res.headers.get("content-type") ?? "")) return true;
  try {
    const j = JSON.parse(await res.clone().text());
    return !!j && typeof j === "object" && "error" in j;
  } catch {
    return false;
  }
}

// Access's answer: a redirect to the team's sign-in (its login host, /cdn-cgi/access/login/), or a 401
// or 403 Access served itself (its cf-access-domain header names the team), and never the Worker's.
// Null when it is Access's, else what it was instead. Cache headers are not judged: Access's own are
// not documented.
export async function accessProblem(res: Response | null, team: string): Promise<string | null> {
  if (!res) return "no answer";
  if (await looksLikeWorker(res)) return `${res.status} from the Worker, not Access`;
  if ([301, 302, 303, 307, 308].includes(res.status)) {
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

// --- Access coverage, read through the API --------------------------------------------------------

export type Rule = Record<string, unknown>;
export type AccessPolicy = { name?: unknown; decision?: unknown; include?: unknown; exclude?: unknown; require?: unknown };
export type AccessApp = {
  id?: unknown;
  name?: unknown;
  aud?: unknown;
  type?: unknown;
  domain?: unknown;
  self_hosted_domains?: unknown;
  destinations?: unknown;
  policies?: unknown;
};

// An application's domains, each as host and path ("" for the whole host).
export type Place = { host: string; path: string };
export function placesOf(app: AccessApp): Place[] {
  const raw: string[] = [];
  if (typeof app.domain === "string") raw.push(app.domain);
  if (Array.isArray(app.self_hosted_domains)) for (const d of app.self_hosted_domains) if (typeof d === "string") raw.push(d);
  if (Array.isArray(app.destinations))
    for (const d of app.destinations) {
      const uri = (d as { uri?: unknown } | null)?.uri;
      if (typeof uri === "string") raw.push(uri);
    }
  const seen = new Set<string>();
  const places: Place[] = [];
  for (const r of raw) {
    const text = r.trim().toLowerCase().replace(/^https?:\/\//, "");
    const slash = text.indexOf("/");
    const host = slash < 0 ? text : text.slice(0, slash);
    const path = slash < 0 ? "" : text.slice(slash).replace(/\/+$/, "").replace(/\/\*$/, "");
    const key = `${host}${path}`;
    if (!seen.has(key)) places.push({ host, path });
    seen.add(key);
  }
  return places;
}

// Whether an application's host pattern covers a host (exact, or a "*." wildcard, or a bare "*").
export function hostCovers(pattern: string, host: string): boolean {
  if (pattern === host) return true;
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) return host.endsWith(pattern.slice(1));
  return false;
}

export interface Coverage {
  hostname: string;
  pagesProject: string;
  owner: string;
  exporterTokenId: string;
  checkTokenId: string;
  workerAuds: string[];
}

// What a policy allows: the owner's email, or one service token by its id. Anything else is a problem.
type Grant = { owner: true } | { token: string };
function grantOf(p: AccessPolicy, owner: string): Grant | string {
  const label = typeof p.name === "string" && p.name ? `policy "${p.name}"` : "a policy";
  const empty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
  if (!empty(p.exclude)) return `${label} has exclude rules`;
  if (!empty(p.require)) return `${label} has require rules`;
  if (!Array.isArray(p.include) || p.include.length !== 1) return `${label}'s include is not exactly one rule`;
  const rule = p.include[0] as Rule;
  const keys = rule && typeof rule === "object" ? Object.keys(rule) : [];
  if (keys.includes("everyone")) return `${label} includes everyone`;
  if (p.decision === "bypass") return `${label} is a bypass`;
  if (keys.length !== 1) return `${label}'s include is not one rule`;
  if (p.decision === "allow") {
    const email = keys[0] === "email" ? (rule.email as Rule | null)?.email : undefined;
    if (typeof email !== "string") return `${label} allows something other than one email address`;
    if (email.trim().toLowerCase() !== owner.trim().toLowerCase()) return `${label} allows an email other than the owner's`;
    return { owner: true };
  }
  if (p.decision === "non_identity") {
    const id = keys[0] === "service_token" ? (rule.service_token as Rule | null)?.token_id : undefined;
    if (typeof id !== "string" || !id) return `${label} is a service-auth policy for something other than one service token`;
    return { token: id };
  }
  return `${label}'s decision is ${JSON.stringify(p.decision)}, not allow or service auth`;
}

// Every application on the custom hostname or the Pages project's pages.dev hosts, judged. Null when
// the coverage is as it should be, else the first problem.
export function coverageProblem(apps: AccessApp[], c: Coverage): string | null {
  const host = c.hostname;
  const pages = `${c.pagesProject}.pages.dev`;
  const previews = `x.${pages}`;
  const onHost = (pl: Place) => hostCovers(pl.host, host);
  const onPages = (pl: Place) => hostCovers(pl.host, pages) || hostCovers(pl.host, previews) || pl.host === `*.${pages}`;
  let root = false;
  let snapshot = false;
  let pagesRoot = false;
  let pagesPreviews = false;
  for (const app of apps) {
    const places = placesOf(app);
    const mine = places.filter((pl) => onHost(pl) || onPages(pl));
    if (!mine.length) continue;
    const name = typeof app.name === "string" && app.name ? `Access application "${app.name}"` : "an Access application";
    if (app.type !== undefined && app.type !== "self_hosted") return `${name} is of type ${JSON.stringify(app.type)}, not self-hosted`;
    if (!Array.isArray(app.policies) || app.policies.length === 0) return `${name} has no policies that could be read`;
    // Where this application sits: only the hostname's /snapshot path, or only pages.dev.
    const snapshotOnly = mine.every((pl) => pl.host === host && pl.path === "/snapshot");
    const pagesOnly = mine.every((pl) => onPages(pl) && !onHost(pl));
    let owner = false;
    let exporter = false;
    for (const p of app.policies as AccessPolicy[]) {
      const g = grantOf(p ?? {}, c.owner);
      if (typeof g === "string") return `${name}: ${g}`;
      if ("owner" in g) owner = true;
      else if (g.token === c.exporterTokenId) {
        if (!snapshotOnly) return `${name} lets the exporter's service token in beyond ${host}/snapshot`;
        exporter = true;
      } else if (g.token === c.checkTokenId) {
        if (!pagesOnly) return `${name} lets the deploy check's service token in beyond ${pages}`;
      } else return `${name} lets in a service token that is neither the exporter's nor the deploy check's`;
    }
    for (const pl of mine) {
      if (pl.host === host && pl.path === "") root = owner || root;
      if (pl.host === host && pl.path === "/snapshot") {
        if (!owner || !exporter) return `${name} on ${host}/snapshot needs both the owner's policy and the exporter's service-auth policy`;
        if (typeof app.aud !== "string" || !c.workerAuds.includes(app.aud)) return `the Worker's ACCESS_AUD does not name ${name}'s audience`;
        snapshot = true;
      }
      if (pl.host === pages && pl.path === "") pagesRoot = true;
      if (pl.host === `*.${pages}` && pl.path === "") pagesPreviews = true;
    }
  }
  if (!root) return `no Access application with the owner's policy covers ${host}`;
  if (!snapshot) return `no Access application covers ${host}/snapshot`;
  if (!pagesRoot) return `no Access application covers ${pages}`;
  if (!pagesPreviews) return `no Access application covers *.${pages}`;
  return null;
}

// --- the run --------------------------------------------------------------------------------------

export interface Settings {
  hostname: string;
  buildId: string;
  pagesProject: string;
  team: string;
  owner: string;
  workerAuds: string[];
  exporterTokenId: string;
  exporterClientId: string;
  checkTokenId: string;
  checkClientId: string;
  checkClientSecret: string;
  workersSubdomain: string;
  accessToken: string;
  account: string;
}

// The Worker's routes, each asked without credentials: every one must get Access's answer.
export const ROUTES: [string, string][] = [
  ["GET", "/snapshot"],
  ["GET", "/snapshot?x"],
  ["DELETE", "/snapshot"],
  ["GET", "/snapshot/digest"],
  ["POST", "/snapshot/attach"],
  ["PUT", "/snapshot"],
];
// Other places on the custom domain, asked without credentials: nothing else is exempt either.
export const ELSEWHERE: [string, string][] = [
  ["GET", "/"],
  ["GET", "/build-id.txt"],
  ["GET", "/snapshotx"],
  ["GET", "/index.html"],
];

const API = "https://api.cloudflare.com/client/v4";
async function api(fetchFn: Fetch, s: Settings, path: string): Promise<{ result: unknown; info?: { page?: number; total_pages?: number } }> {
  let res: Response;
  try {
    res = await fetchFn(`${API}/accounts/${encodeURIComponent(s.account)}${path}`, { headers: { authorization: `Bearer ${s.accessToken}` } });
  } catch {
    return fail(`the Access settings could not be read (no answer for ${path.split("?")[0]})`);
  }
  let body: { success?: boolean; result?: unknown; result_info?: { page?: number; total_pages?: number } } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {}
  if (!res.ok || body.success !== true || body.result === undefined) fail(`the Access settings could not be read (HTTP ${res.status} for ${path.split("?")[0]})`);
  return { result: body.result, info: body.result_info };
}

export async function accessApps(fetchFn: Fetch, s: Settings): Promise<AccessApp[]> {
  const apps: AccessApp[] = [];
  for (let page = 1; page <= 50; page++) {
    const { result, info } = await api(fetchFn, s, `/access/apps?page=${page}&per_page=100`);
    if (!Array.isArray(result)) fail("the Access applications could not be read (not a list)");
    apps.push(...(result as AccessApp[]));
    const total = info?.total_pages;
    if (typeof total !== "number") {
      if ((result as unknown[]).length < 100) return apps;
    } else if (page >= total) return apps;
  }
  return fail("the Access applications could not be read (more than 50 pages)");
}

export async function smoke(s: Settings, fetchFn: Fetch = fetch, clock: Clock = realClock): Promise<string[]> {
  const done: string[] = [];
  const host = `https://${s.hostname}`;

  // Access coverage, through the API.
  const apps = await accessApps(fetchFn, s);
  const coverage = coverageProblem(apps, s);
  if (coverage) fail(coverage);
  for (const [who, id, client] of [
    ["the exporter's", s.exporterTokenId, s.exporterClientId],
    ["the deploy check's", s.checkTokenId, s.checkClientId],
  ] as const) {
    const { result } = await api(fetchFn, s, `/access/service_tokens/${encodeURIComponent(id)}`);
    if ((result as { client_id?: unknown })?.client_id !== client) fail(`${who} service token's client id is not the one configured`);
  }
  done.push("Access coverage: the owner's email everywhere, the exporter's service token on /snapshot only, the deploy check's on pages.dev only; nothing else");

  // Every Worker route and the rest of the custom domain, without credentials: Access's answer.
  for (const [method, path] of [...ROUTES, ...ELSEWHERE]) {
    const why = await retried(async () => accessProblem(await ask(fetchFn, `${host}${path}`, method), s.team), clock);
    if (why) fail(`${method} ${path} without credentials was not Access's answer: ${why}`);
  }
  done.push("the custom domain and the Worker's routes: Access's answer without credentials");

  // PUT /snapshot with a made-up service token: still Access's answer, never the Worker's.
  const madeUp = { "cf-access-client-id": "made-up.access", "cf-access-client-secret": "made-up" };
  const fake = await retried(async () => accessProblem(await ask(fetchFn, `${host}/snapshot`, "PUT", madeUp), s.team), clock);
  if (fake) fail(`PUT /snapshot with a made-up service token was not Access's answer: ${fake}`);
  done.push("PUT /snapshot: refused without the exporter's service token");

  // The new build, on the Pages production host, with the deploy check's token; refused without it.
  const pages = `https://${s.pagesProject}.pages.dev`;
  const anon = await retried(async () => accessProblem(await ask(fetchFn, `${pages}/build-id.txt`), s.team), clock);
  if (anon) fail(`${pages}/build-id.txt without credentials was not Access's answer: ${anon}`);
  const token = { "cf-access-client-id": s.checkClientId, "cf-access-client-secret": s.checkClientSecret };
  const build = await retried(async () => {
    const b = await ask(fetchFn, `${pages}/build-id.txt`, "GET", token);
    if (!b) return "no answer";
    if (b.status !== 200) return `HTTP ${b.status}`;
    return (await b.text()).trim() === s.buildId ? null : "another build id";
  }, clock);
  if (build) fail(`the Pages production deployment does not serve this build (${build})`);
  done.push("Pages: production serves this build, behind Access");

  // workers.dev: never the Worker.
  const dev = `https://${WORKER}.${s.workersSubdomain}.workers.dev/snapshot`;
  const devWhy = await retried(async () => {
    const d = await ask(fetchFn, dev);
    if (!d) return "no answer at all (check SURFACE_WORKERS_SUBDOMAIN)";
    if (d.status < 400 || (await looksLikeWorker(d))) return `answered as the Worker (${d.status}): workers.dev must be off`;
    return null;
  }, clock);
  if (devWhy) fail(`${dev} ${devWhy}`);
  done.push("workers.dev: no Worker response");
  return done;
}

export function settingsFromEnv(env: Record<string, string | undefined>): Settings {
  const need = (name: string) => {
    const v = (env[name] ?? "").trim();
    if (!v) fail(`${name} is not set`);
    return v;
  };
  const team = need("SURFACE_ACCESS_TEAM_DOMAIN").replace(/\/+$/, "").replace(/^(https?:\/\/)?/i, "https://").toLowerCase();
  return {
    hostname: need("SURFACE_HOSTNAME").toLowerCase(),
    buildId: need("SURFACE_BUILD_ID"),
    pagesProject: need("SURFACE_PAGES_PROJECT").toLowerCase(),
    team,
    owner: need("SURFACE_OWNER_EMAIL"),
    workerAuds: need("SURFACE_ACCESS_AUD").split(",").map((a) => a.trim()).filter(Boolean),
    exporterTokenId: need("SURFACE_EXPORTER_TOKEN_ID"),
    exporterClientId: need("SURFACE_PUBLISHER_CLIENT_ID"),
    checkTokenId: need("SURFACE_CHECK_TOKEN_ID"),
    checkClientId: need("SURFACE_CHECK_CLIENT_ID"),
    checkClientSecret: need("SURFACE_CHECK_CLIENT_SECRET"),
    workersSubdomain: need("SURFACE_WORKERS_SUBDOMAIN"),
    accessToken: need("CLOUDFLARE_ACCESS_READ_TOKEN"),
    account: need("CLOUDFLARE_ACCOUNT_ID"),
  };
}

if (import.meta.main) {
  // The failure line goes to standard output and, for the rollback step, to SURFACE_SMOKE_RESULT.
  const result = process.env.SURFACE_SMOKE_RESULT;
  try {
    for (const line of await smoke(settingsFromEnv(process.env))) console.log(`smoke: ${line}`);
    console.log("smoke: passed");
  } catch (e) {
    const what = e instanceof Failed ? e.message : "the smoke test itself failed";
    console.log(`smoke: failed: ${what}`);
    if (result) await Bun.write(result, `${what}\n`);
    process.exit(1);
  }
}

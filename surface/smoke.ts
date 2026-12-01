// The surface's smoke test, run by the deploy job right after the deploy (surface/README.md, Deploy).
// No credential that can read a record. It reads the Access settings through the API with the Access
// read token (CLOUDFLARE_ACCESS_READ_TOKEN: Access apps, policies and service tokens, read only), makes
// its refusal checks anonymously, and its two positive checks with the two service tokens, each on the
// one place Access lets it in (round 2 of pull request 106, items 4 and 6):
// - Access coverage, from the API: every Access application on the custom hostname or the Pages
//   project's pages.dev hosts is listed. On the hostname there are exactly four places: the whole host
//   (the owner only), <hostname>/snapshot (the exporter's service token, and the owner if wanted),
//   <hostname>/build-id.txt (the deploy check's service token, and the owner if wanted), and pages.dev
//   (the owner only). A wildcard or broader application over the hostname (one that could take
//   precedence), any other path, a bypass, everyone, any valid service token, a group or another rule,
//   a reusable policy that adds anyone beyond the owner's email or the two service tokens (each reusable
//   policy is read in full), or an owner session longer than 24 hours fails it. The Worker's ACCESS_AUD
//   must be exactly the audiences of the hostname's whole-host and /snapshot applications. Each service
//   token's client id is checked against the one configured;
// - without credentials, the custom domain and every Worker route get Access's answer (its sign-in
//   redirect to the team's login host, or a refusal Access served itself), never the Worker's; PUT
//   /snapshot with a made-up service token too;
// - the exporter's path, proven: PUT /snapshot with the real exporter service token and a deliberately
//   wrong publisher value reaches the Worker and gets the Worker's own 401 (Access let it through, the
//   Worker checked the value; and its settings are there);
// - the custom domain's build, proven: <hostname>/build-id.txt read with the deploy check's service token
//   is this run's build id; pages.dev without credentials gets Access's answer;
// - the Worker's workers.dev host gives no Worker response.
// The owner's own sign-in is not checked here: it stays a manual check after the first deploy.
// Every request check is retried every 10 seconds for up to two minutes (a deploy takes a little while
// to reach every edge) before it fails. The first failure ends it with one plain line naming it; the
// deploy job then stops and prints what was live before it (surface/release.ts failed). No rollback.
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
export type AccessPolicy = {
  id?: unknown;
  name?: unknown;
  decision?: unknown;
  include?: unknown;
  exclude?: unknown;
  require?: unknown;
  reusable?: unknown;
  session_duration?: unknown;
};
export type AccessApp = {
  id?: unknown;
  name?: unknown;
  aud?: unknown;
  type?: unknown;
  domain?: unknown;
  self_hosted_domains?: unknown;
  destinations?: unknown;
  policies?: unknown;
  session_duration?: unknown;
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

// Whether an application's host pattern covers a host (exact, or a "*." wildcard, or a bare "*", or any
// other pattern with a * in it, read as a wildcard).
export function hostCovers(pattern: string, host: string): boolean {
  if (pattern === host) return true;
  if (!pattern.includes("*")) return false;
  const re = new RegExp(`^${pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  return re.test(host);
}

// A session duration in Access's form ("24h", "30m", "1h30m", "0s"), in milliseconds; null when unreadable.
export function durationMs(text: unknown): number | null {
  if (typeof text !== "string" || !/^(\d+(\.\d+)?(h|m|s|ms|us|µs|ns))+$/.test(text.trim())) return null;
  const unit: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1_000, ms: 1, us: 0.001, "µs": 0.001, ns: 0.000001 };
  let total = 0;
  for (const m of text.trim().matchAll(/(\d+(?:\.\d+)?)(ms|us|µs|ns|h|m|s)/g)) total += Number(m[1]) * unit[m[2]];
  return total;
}
export const MAX_SESSION_MS = 24 * 3_600_000;

export interface Coverage {
  hostname: string;
  pagesProject: string;
  owner: string;
  exporterTokenId: string;
  checkTokenId: string;
  workerAuds: string[];
}

// The places Access must cover, each with who may be let in there.
export const SNAPSHOT_PATH = "/snapshot";
export const BUILD_ID_PATH = "/build-id.txt";
type Role = "host" | "snapshot" | "build-id" | "pages";

// Whether an application touches the custom hostname or the Pages project's hosts at all.
const pagesHosts = (c: Coverage) => [`${c.pagesProject}.pages.dev`, `x.${c.pagesProject}.pages.dev`];
export function inScope(app: AccessApp, c: Coverage): boolean {
  return placesOf(app).some((pl) => hostCovers(pl.host, c.hostname) || pagesHosts(c).some((h) => hostCovers(pl.host, h)) || pl.host === `*.${c.pagesProject}.pages.dev`);
}

// What a policy allows: the owner's email, or one service token by its id. Anything else is a problem.
type Grant = { owner: true } | { token: string };
function grantOf(p: AccessPolicy, owner: string): Grant | string {
  const label = `${p.reusable === true ? "reusable " : ""}${typeof p.name === "string" && p.name ? `policy "${p.name}"` : "a policy"}`;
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
    if (p.session_duration !== undefined && p.session_duration !== null && p.session_duration !== "") {
      const ms = durationMs(p.session_duration);
      if (ms === null || ms > MAX_SESSION_MS) return `${label} gives the owner a session of ${JSON.stringify(p.session_duration)}, over 24 hours`;
    }
    return { owner: true };
  }
  if (p.decision === "non_identity") {
    const id = keys[0] === "service_token" ? (rule.service_token as Rule | null)?.token_id : undefined;
    if (typeof id !== "string" || !id) return `${label} is a service-auth policy for something other than one service token`;
    return { token: id };
  }
  return `${label}'s decision is ${JSON.stringify(p.decision)}, not allow or service auth`;
}

// Every application on the custom hostname or the Pages project's pages.dev hosts, judged (reusable
// policies already read in full, resolvePolicies). Null when the coverage is as it should be, else the
// first problem.
export function coverageProblem(apps: AccessApp[], c: Coverage): string | null {
  const host = c.hostname;
  const pages = `${c.pagesProject}.pages.dev`;
  const seen = new Set<Role>();
  let pagesRoot = false;
  let pagesPreviews = false;
  const audsFor: Record<"host" | "snapshot", string[]> = { host: [], snapshot: [] };
  for (const app of apps) {
    if (!inScope(app, c)) continue;
    const name = typeof app.name === "string" && app.name ? `Access application "${app.name}"` : "an Access application";
    if (app.type !== undefined && app.type !== "self_hosted") return `${name} is of type ${JSON.stringify(app.type)}, not self-hosted`;
    if (!Array.isArray(app.policies) || app.policies.length === 0) return `${name} has no policies that could be read`;
    if (app.session_duration !== undefined && app.session_duration !== null && app.session_duration !== "") {
      const ms = durationMs(app.session_duration);
      if (ms === null || ms > MAX_SESSION_MS) return `${name} has a session of ${JSON.stringify(app.session_duration)}, over 24 hours`;
    }
    // Where it sits: exactly one of the four places, nothing wider.
    const places = placesOf(app);
    const roles = new Set<Role>();
    for (const pl of places) {
      const onHost = hostCovers(pl.host, host);
      if (onHost && pl.host !== host) return `${name} covers ${host} by a wildcard or broader pattern (${pl.host}), which could take precedence`;
      if (onHost) {
        if (pl.path.includes("*")) return `${name} covers a wildcard path on ${host} (${pl.path}), which could take precedence`;
        if (pl.path === "") roles.add("host");
        else if (pl.path === SNAPSHOT_PATH) roles.add("snapshot");
        else if (pl.path === BUILD_ID_PATH) roles.add("build-id");
        else return `${name} covers ${host}${pl.path}, a path that could take precedence over the surface's own applications`;
      } else if (pl.host === pages || pl.host === `*.${pages}`) {
        roles.add("pages");
        if (pl.path !== "") return `${name} covers a path on ${pl.host}, not the whole host`;
        if (pl.host === pages) pagesRoot = true;
        else pagesPreviews = true;
      } else if (pagesHosts(c).some((h) => hostCovers(pl.host, h))) return `${name} covers the Pages hosts by a broader pattern (${pl.host})`;
    }
    if (roles.size !== 1) return `${name} covers more than one of the surface's places (${[...roles].join(", ")}): one application each`;
    const role = [...roles][0];
    seen.add(role);
    let owner = false;
    let exporter = false;
    let check = false;
    for (const p of app.policies as AccessPolicy[]) {
      const g = grantOf(p ?? {}, c.owner);
      if (typeof g === "string") return `${name}: ${g}`;
      if ("owner" in g) owner = true;
      else if (g.token === c.exporterTokenId) {
        if (role !== "snapshot") return `${name} lets the exporter's service token in beyond ${host}${SNAPSHOT_PATH}`;
        exporter = true;
      } else if (g.token === c.checkTokenId) {
        if (role !== "build-id") return `${name} lets the deploy check's service token in beyond ${host}${BUILD_ID_PATH}`;
        check = true;
      } else return `${name} lets in a service token that is neither the exporter's nor the deploy check's`;
    }
    if ((role === "host" || role === "pages") && !owner) return `${name} has no owner's policy`;
    if (role === "snapshot" && !exporter) return `${name} on ${host}${SNAPSHOT_PATH} has no service-auth policy for the exporter's token`;
    if (role === "build-id" && !check) return `${name} on ${host}${BUILD_ID_PATH} has no service-auth policy for the deploy check's token`;
    if (role === "host" || role === "snapshot") {
      if (typeof app.aud !== "string" || !app.aud) return `${name} has no audience tag`;
      audsFor[role].push(app.aud);
    }
  }
  if (!seen.has("host")) return `no Access application covers ${host}`;
  if (!seen.has("snapshot")) return `no Access application covers ${host}${SNAPSHOT_PATH}`;
  if (!seen.has("build-id")) return `no Access application covers ${host}${BUILD_ID_PATH}`;
  if (!pagesRoot) return `no Access application covers ${pages}`;
  if (!pagesPreviews) return `no Access application covers *.${pages}`;
  // The Worker takes assertions for exactly its two places' applications: the owner's (/latest, under the
  // whole-host application) and the exporter's (/snapshot).
  const want = [...new Set([...audsFor.host, ...audsFor.snapshot])].sort();
  const got = [...new Set(c.workerAuds)].sort();
  if (want.join(",") !== got.join(",")) return `the Worker's ACCESS_AUD is not exactly the audiences of the ${host} and ${host}${SNAPSHOT_PATH} applications`;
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
  exporterClientSecret: string;
  checkTokenId: string;
  checkClientId: string;
  checkClientSecret: string;
  workersSubdomain: string;
  accessToken: string;
  account: string;
}

// The Worker's routes, each asked without credentials: every one must get Access's answer. The owner's
// place is /latest; /snapshot and below are the exporter's (round 2 of pull request 106, item 5).
export const ROUTES: [string, string][] = [
  ["GET", "/latest"],
  ["GET", "/latest?x"],
  ["DELETE", "/latest"],
  ["GET", "/snapshot"],
  ["PUT", "/snapshot"],
  ["GET", "/snapshot/digest"],
  ["POST", "/snapshot/attach"],
];
// Other places on the custom domain, asked without credentials: nothing else is exempt either.
export const ELSEWHERE: [string, string][] = [
  ["GET", "/"],
  ["GET", "/build-id.txt"],
  ["GET", "/snapshotx"],
  ["GET", "/latestx"],
  ["GET", "/index.html"],
];
// The publisher value the exporter check sends: deliberately wrong, so the Worker refuses it itself.
export const WRONG_PUBLISHER = "surface-smoke-deliberately-wrong";
// The Worker's own refusal of it (worker.ts PUBLISHER_REFUSED).
export const PUBLISHER_REFUSED = "the publisher header is missing or wrong";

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

// Each reusable policy on an application in scope, read in full from the account's reusable policies (an
// application's list may carry only a reference): it is judged like any other, so one that adds anyone
// beyond the owner's email or the two service tokens fails the coverage.
export async function resolvePolicies(fetchFn: Fetch, s: Settings, apps: AccessApp[]): Promise<AccessApp[]> {
  const out: AccessApp[] = [];
  for (const app of apps) {
    if (!inScope(app, s) || !Array.isArray(app.policies)) {
      out.push(app);
      continue;
    }
    const policies: AccessPolicy[] = [];
    for (const p of app.policies as AccessPolicy[]) {
      const reusable = p?.reusable === true || (p?.include === undefined && typeof p?.id === "string");
      if (!reusable) {
        policies.push(p);
        continue;
      }
      if (typeof p.id !== "string" || !p.id) return fail("a reusable Access policy has no id to read it by");
      const { result } = await api(fetchFn, s, `/access/policies/${encodeURIComponent(p.id)}`);
      policies.push({ ...(result as AccessPolicy), reusable: true });
    }
    out.push({ ...app, policies });
  }
  return out;
}

export async function smoke(s: Settings, fetchFn: Fetch = fetch, clock: Clock = realClock): Promise<string[]> {
  const done: string[] = [];
  const host = `https://${s.hostname}`;

  // Access coverage, through the API.
  const apps = await resolvePolicies(fetchFn, s, await accessApps(fetchFn, s));
  const coverage = coverageProblem(apps, s);
  if (coverage) fail(coverage);
  for (const [who, id, client] of [
    ["the exporter's", s.exporterTokenId, s.exporterClientId],
    ["the deploy check's", s.checkTokenId, s.checkClientId],
  ] as const) {
    const { result } = await api(fetchFn, s, `/access/service_tokens/${encodeURIComponent(id)}`);
    if ((result as { client_id?: unknown })?.client_id !== client) fail(`${who} service token's client id is not the one configured`);
  }
  done.push("Access coverage: the owner only on the host and pages.dev, the exporter's token on /snapshot only, the deploy check's on /build-id.txt only; no wildcard or wider application, reusable policies included, sessions at most 24 hours");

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
  done.push("PUT /snapshot: a made-up service token gets Access's answer");

  // The exporter's path, proven: its real service token and a deliberately wrong publisher value reach
  // the Worker, which refuses the value itself with its own 401.
  const exporter = { "cf-access-client-id": s.exporterClientId, "cf-access-client-secret": s.exporterClientSecret, "x-surface-publisher": WRONG_PUBLISHER, "content-type": "application/json" };
  const through = await retried(async () => {
    let res: Response | null;
    try {
      res = await fetchFn(`${host}/snapshot`, { method: "PUT", redirect: "manual", headers: { "user-agent": "surface-smoke", ...exporter }, body: "{}" });
    } catch {
      res = null;
    }
    if (!res) return "no answer";
    if (res.status !== 401 || !(await looksLikeWorker(res))) return `${res.status}${(await looksLikeWorker(res)) ? " from the Worker" : ", not the Worker's"}`;
    let error: unknown;
    try {
      error = ((await res.json()) as { error?: unknown }).error;
    } catch {}
    return error === PUBLISHER_REFUSED ? null : `401, but not the Worker's refusal of the publisher value`;
  }, clock);
  if (through) fail(`PUT /snapshot with the exporter's service token and a wrong publisher value did not get the Worker's own 401: ${through}`);
  done.push("the exporter's path: Access lets its token through to the Worker, which refuses a wrong publisher value with its own 401");

  // The custom domain's build: /build-id.txt read with the deploy check's token is this run's.
  const token = { "cf-access-client-id": s.checkClientId, "cf-access-client-secret": s.checkClientSecret };
  const build = await retried(async () => {
    const b = await ask(fetchFn, `${host}/build-id.txt`, "GET", token);
    if (!b) return "no answer";
    if (b.status !== 200) return `HTTP ${b.status}`;
    return (await b.text()).trim() === s.buildId ? null : "another build id";
  }, clock);
  if (build) fail(`the custom domain does not serve this build (${build})`);
  // pages.dev stays behind Access.
  const pages = `https://${s.pagesProject}.pages.dev`;
  const anon = await retried(async () => accessProblem(await ask(fetchFn, `${pages}/build-id.txt`), s.team), clock);
  if (anon) fail(`${pages}/build-id.txt without credentials was not Access's answer: ${anon}`);
  done.push("the custom domain serves this build; pages.dev is behind Access");

  // workers.dev: never the Worker.
  const dev = `https://${WORKER}.${s.workersSubdomain}.workers.dev/latest`;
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
    exporterClientSecret: need("SURFACE_PUBLISHER_CLIENT_SECRET"),
    checkTokenId: need("SURFACE_CHECK_TOKEN_ID"),
    checkClientId: need("SURFACE_CHECK_CLIENT_ID"),
    checkClientSecret: need("SURFACE_CHECK_CLIENT_SECRET"),
    workersSubdomain: need("SURFACE_WORKERS_SUBDOMAIN"),
    accessToken: need("CLOUDFLARE_ACCESS_READ_TOKEN"),
    account: need("CLOUDFLARE_ACCOUNT_ID"),
  };
}

if (import.meta.main) {
  // The failure line goes to standard output and, for the deploy job's failure line, to SURFACE_RESULT.
  const result = process.env.SURFACE_RESULT;
  try {
    for (const line of await smoke(settingsFromEnv(process.env))) console.log(`smoke: ${line}`);
    console.log("smoke: passed");
  } catch (e) {
    const what = e instanceof Failed ? e.message : "the smoke test itself failed";
    console.log(`smoke: failed: ${what}`);
    if (result) await Bun.write(result, `smoke test: ${what}\n`);
    process.exit(1);
  }
}

// The surface's smoke test, run by the deploy job right after the deploy (surface/README.md, Deploy).
// No credential that can read a record: every request to the app's host is anonymous, and the one
// Cloudflare API call is a read of the Access application (its token can only read Access settings,
// deploy Workers and deploy Pages). It checks:
// - the new app build is served: the Pages deployment this run made answers /build-id.txt with this
//   run's build id (the build writes it into the web output);
// - the custom domain is behind Access: / gets Access's sign-in challenge for the application read below;
// - the Worker's routes, asked without credentials, are refused (Access's challenge, never an answer),
//   each with Cache-Control no-store;
// - the Worker's workers.dev host gives no Worker response;
// - the Access application's policy, read through the API: one policy, decision allow, its include the
//   owner's email alone, nothing excluded or required.
// The first failure ends it with one plain line naming it and how to roll back.
//
// Run: bun surface/smoke.ts   (SURFACE_HOSTNAME, SURFACE_BUILD_ID, SURFACE_DEPLOYMENT_URL,
//      SURFACE_ACCESS_TEAM_DOMAIN, SURFACE_ACCESS_APP_ID, SURFACE_OWNER_EMAIL, SURFACE_WORKERS_SUBDOMAIN,
//      CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID)

export const ROLLBACK =
  "Cloudflare's dashboard rollback (Workers and Pages: previous deployment) restores the last good one.";
export const WORKER = "surface-snapshot";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export class Failed extends Error {}
const fail = (what: string): never => {
  throw new Failed(what);
};

// One request, no credentials, no redirect followed. Network errors and 5xx are tried again a few times:
// a deploy can take a little while to reach every edge.
export async function ask(fetchFn: Fetch, url: string, method = "GET", tries = 6, wait = (ms: number) => Bun.sleep(ms)): Promise<Response | null> {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchFn(url, { method, redirect: "manual", headers: { "user-agent": "surface-smoke" } });
      if (res.status < 500 || i === tries - 1) return res;
      await res.body?.cancel();
    } catch {
      if (i === tries - 1) return null;
    }
    await wait(5_000);
  }
  return null;
}

// Access's sign-in challenge: a redirect to the team's /cdn-cgi/access/login/ (for `aud` when given),
// or a 401 or 403 Access served itself (its cf-access-domain header names the team). Null when it is
// one, else what it was instead.
export function challengeProblem(res: Response | null, team: string, aud?: string): string | null {
  if (!res) return "no answer";
  if ([301, 302, 303, 307, 308].includes(res.status)) {
    let to: URL;
    try {
      to = new URL(res.headers.get("location") ?? "");
    } catch {
      return `${res.status} with no usable location`;
    }
    if (to.origin !== team) return `${res.status} to ${to.host}, not this team's Access`;
    if (!to.pathname.startsWith("/cdn-cgi/access/login/")) return `${res.status} to this team, but not to its sign-in`;
    if (aud !== undefined && to.searchParams.get("kid") !== aud) return `${res.status} to the sign-in of another Access application`;
    return null;
  }
  if ((res.status === 401 || res.status === 403) && aud === undefined) {
    const domain = (res.headers.get("cf-access-domain") ?? "").toLowerCase();
    if (domain && (`https://${domain}` === team || team.endsWith(`//${domain}`))) return null;
    return `${res.status}, but not from Access`;
  }
  return `${res.status}${res.status >= 200 && res.status < 300 ? ", served without Access" : ""}`;
}

// The Access application, as the API gives it: what is wrong with its one policy, or null.
export type Rule = Record<string, unknown>;
export type AccessPolicy = { decision?: unknown; include?: unknown; exclude?: unknown; require?: unknown };
export function policyProblem(app: { policies?: unknown }, owner: string): string | null {
  const policies = app.policies;
  if (!Array.isArray(policies)) return "the Access application's policies could not be read";
  if (policies.length !== 1) return `the Access application has ${policies.length} policies, not exactly one`;
  const p = policies[0] as AccessPolicy;
  if (p.decision !== "allow") return `the Access policy's decision is ${JSON.stringify(p.decision)}, not allow`;
  const empty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
  if (!empty(p.exclude)) return "the Access policy has exclude rules";
  if (!empty(p.require)) return "the Access policy has require rules";
  const include = p.include;
  if (!Array.isArray(include) || include.length !== 1) return "the Access policy's include is not exactly one rule";
  const rule = include[0] as Rule;
  const keys = rule && typeof rule === "object" ? Object.keys(rule) : [];
  const email = keys.length === 1 && keys[0] === "email" ? (rule.email as Rule | null)?.email : undefined;
  if (typeof email !== "string") return "the Access policy's include is not one email address";
  if (email.trim().toLowerCase() !== owner.trim().toLowerCase()) return "the Access policy's include is an email other than the owner's";
  return null;
}

export interface Settings {
  hostname: string;
  buildId: string;
  deploymentUrl: string;
  team: string;
  appId: string;
  owner: string;
  workersSubdomain: string;
  token: string;
  account: string;
}

// The Worker's routes, each asked without credentials: every one must get Access's challenge.
export const ROUTES: [string, string][] = [
  ["GET", "/snapshot"],
  ["GET", "/snapshot?x"],
  ["PUT", "/snapshot"],
  ["DELETE", "/snapshot"],
  ["GET", "/snapshot/digest"],
  ["POST", "/snapshot/attach"],
];

export async function smoke(s: Settings, fetchFn: Fetch = fetch, wait?: (ms: number) => Promise<void>): Promise<string[]> {
  const done: string[] = [];
  const host = `https://${s.hostname}`;

  // The Access application, read once (the only Cloudflare API call).
  let app: { aud?: unknown; policies?: unknown } = {};
  try {
    const res = await fetchFn(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(s.account)}/access/apps/${encodeURIComponent(s.appId)}`, {
      headers: { authorization: `Bearer ${s.token}` },
    });
    const body = (await res.json()) as { success?: boolean; result?: typeof app };
    if (!res.ok || body.success !== true || !body.result) fail(`the Access application could not be read (HTTP ${res.status})`);
    app = body.result!;
  } catch (e) {
    if (e instanceof Failed) throw e;
    fail("the Access application could not be read (no answer)");
  }
  const policy = policyProblem(app, s.owner);
  if (policy) fail(policy);
  if (typeof app.aud !== "string" || !app.aud) fail("the Access application has no audience tag");
  done.push("Access policy: allow, the owner's email only");

  // The custom domain: Access's challenge for that application.
  const root = challengeProblem(await ask(fetchFn, `${host}/`, "GET", 6, wait), s.team, app.aud as string);
  if (root) fail(`${host}/ did not give Access's sign-in challenge: ${root}`);
  done.push(`${host}/: Access's sign-in challenge`);

  // The new build, on the deployment this run made.
  const deployment = s.deploymentUrl.replace(/\/+$/, "");
  const b = await ask(fetchFn, `${deployment}/build-id.txt`, "GET", 6, wait);
  const served = b && b.status === 200 ? (await b.text()).trim() : null;
  if (served !== s.buildId) fail(`the new Pages deployment does not serve this build (build id ${served === null ? `not read, ${b ? b.status : "no answer"}` : "differs"})`);
  done.push("Pages: the new deployment serves this build");

  // The Worker's routes, without credentials: refused, never cached.
  for (const [method, path] of ROUTES) {
    const res = await ask(fetchFn, `${host}${path}`, method, 6, wait);
    const why = challengeProblem(res, s.team);
    if (why) fail(`${method} ${path} without credentials was not refused by Access: ${why}`);
    if (!/(^|[\s,])no-store($|[\s,])/i.test(res!.headers.get("cache-control") ?? "")) fail(`${method} ${path} has no Cache-Control no-store`);
    await res!.body?.cancel();
  }
  done.push("the Worker's routes: refused without credentials, Cache-Control no-store");

  // workers.dev: an answer, and never the Worker's.
  const dev = `https://${WORKER}.${s.workersSubdomain}.workers.dev/snapshot`;
  const d = await ask(fetchFn, dev, "GET", 6, wait);
  if (!d) fail(`${dev} gave no answer at all (check SURFACE_WORKERS_SUBDOMAIN)`);
  const text = await d!.text();
  let workerJson = false;
  try {
    const j = JSON.parse(text);
    workerJson = !!j && typeof j === "object" && "error" in j;
  } catch {}
  if (d!.status < 400 || workerJson || /private, no-store/.test(d!.headers.get("cache-control") ?? ""))
    fail(`${dev} answered as the Worker (${d!.status}): workers.dev must be off`);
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
    deploymentUrl: need("SURFACE_DEPLOYMENT_URL"),
    team,
    appId: need("SURFACE_ACCESS_APP_ID"),
    owner: need("SURFACE_OWNER_EMAIL"),
    workersSubdomain: need("SURFACE_WORKERS_SUBDOMAIN"),
    token: need("CLOUDFLARE_API_TOKEN"),
    account: need("CLOUDFLARE_ACCOUNT_ID"),
  };
}

if (import.meta.main) {
  try {
    for (const line of await smoke(settingsFromEnv(process.env))) console.log(`smoke: ${line}`);
    console.log("smoke: passed");
  } catch (e) {
    const what = e instanceof Failed ? e.message : "the smoke test itself failed";
    console.log(`::error::Surface smoke test failed: ${what}. ${ROLLBACK}`);
    process.exit(1);
  }
}

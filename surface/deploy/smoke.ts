// The surface's smoke test (surface/README.md, Deploy), run by the deploy job right after each deploy,
// with no credential that can read records (the simple deploy, item 4):
// - anonymous requests, redirects off, to the custom host at /, /snapshot, /snapshot?x,
//   /snapshot/digest and /snapshot/attach, the project's production domains, a random host under the
//   *.<project>.pages.dev wildcard, the new deployment's own hash URL, and every deployment URL and
//   alias the paginated deployment list names (review round 2 of pull request 101, item 1: all of them,
//   not a sample), each needing Access's challenge for the application covering that URL;
// - each data route with its method (GET, PUT and DELETE /snapshot, GET /snapshot/digest, POST
//   /snapshot/attach), asked anonymously and with a wrong-audience assertion and cookie (unsigned: no
//   credential at all), each needing Access's challenge, never an answer (review round 2, item 3). No
//   request carries a credential that could read a record, and nothing here checks that the owner gets
//   in: the owner's own sign-in is the acceptance check (surface/README.md, Deploy);
// - the app's page loads: the custom host's challenge leads to this team's Access login page, which
//   answers 200 with a page; and the deployed Pages production deployment reads back production with its
//   build finished;
// - the Worker's workers.dev and every version URL the API lists, off by the API and Cloudflare's error
//   1042; and the account read back (protectionProblems).
// Access's challenge is a 302 to this team's /cdn-cgi/access/login/ carrying the covering application's
// audience, or a 403 Access itself served (round 1, fix 2); a 403 from the Worker or Pages, a 404, a 5xx,
// a 200 or anything else fails. The service token's own checks (follow-up 12) run on the Pi, where its
// secret lives (pi.ts smoke). The cleanup job runs the GitHub half (`required-checks`): the bun job, with
// pytest and pr, a required check on main.
//
// Run: bun --no-install surface/deploy/smoke.ts [required-checks]   (CLOUDFLARE_SETUP_TOKEN,
//      SURFACE_HOSTNAME, SURFACE_OWNER_EMAIL; GITHUB_TOKEN and GITHUB_REPOSITORY for required-checks)
import { randomBytes } from "node:crypto";
import { CfError, type Cf, type Fetch } from "./cloudflare";
import { accountId, audsOf, ownerEmailOf, PROJECT, WORKER, hostnameProblem, protectionProblems, teamOf, zoneOf, type AppKind } from "./setup";
import { listVersions, liveWorker, liveProduction } from "./upload";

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

// One request with no credentials, no redirect followed (extra headers: only the smoke test's unsigned
// wrong-audience assertion and cookie, which unlock nothing).
export async function anonymous(fetchFn: Fetch, url: string, team: string, aud: string, extra: Record<string, string> = {}, method = "GET"): Promise<Verdict> {
  let res: Response;
  try {
    res = await fetchFn(url, { method, redirect: "manual", credentials: "omit", headers: { "user-agent": "surface-smoke", ...extra } });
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
// JSON fails at once. The API read of the flags (off) is the other half.
export const WORKERS_DEV_OFF = /\berror code:?\s*1042\b|\bError\s+1042\b/i;
export async function workersDevOff(fetchFn: Fetch, url: string): Promise<Verdict> {
  let res: Response;
  try {
    res = await fetchFn(url, { method: "GET", redirect: "manual", headers: { "user-agent": "surface-smoke" } });
  } catch {
    return { url, ok: false, retry: true, what: "no answer (a workers.dev host with workers.dev off answers Cloudflare's error 1042)" };
  }
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text().catch(() => "");
  let worker = false;
  try {
    const j = JSON.parse(text);
    worker ||= !!j && typeof j === "object" && typeof (j as { error?: unknown }).error === "string";
  } catch {}
  if (worker || (type.includes("application/json") && /\bno-store\b/.test(res.headers.get("cache-control") ?? "")))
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
  // Review round 2 of pull request 98, item 2: a script that is there has every version URL and alias the
  // API lists probed anonymously, not only the live one's (previews_enabled off covers them all; the
  // probes show it), and the live version's (or a given one's) too. A list that can't be read, or a
  // script with no version to probe, fails, never a stand-in.
  const labels: string[] = [];
  if (state) {
    let versions: { id: string; alias: string | null }[] = [];
    try {
      versions = await listVersions(cf, acct, script);
    } catch (e) {
      problems.push(`workers.dev of ${script}: its versions could not be read (${e instanceof Error ? e.message : String(e)}), so their URLs can't be probed`);
      return problems;
    }
    let live = o.version ?? null;
    if (!live) {
      try {
        live = (await liveWorker(cf, acct, script)).version;
      } catch (e) {
        o.log(`FAIL workers.dev ${script}: its live version could not be read (${e instanceof Error ? e.message : String(e)})`);
        problems.push(`workers.dev of ${script}: the live version's id could not be read, so its own version URL can't be probed`);
        return problems;
      }
    }
    for (const id of [...versions.map((v) => v.id), ...(live ? [live] : [])]) {
      const prefix = id.replace(/-/g, "").slice(0, 8);
      if (/^[0-9a-f]{8}$/.test(prefix) && !labels.includes(prefix)) labels.push(prefix);
    }
    for (const v of versions) if (v.alias && !labels.includes(v.alias)) labels.push(v.alias);
    if (!labels.length) {
      problems.push(`workers.dev of ${script}: the API lists no version, so no version URL can be probed`);
      return problems;
    }
  } else labels.push("00000000");
  const hosts = [`https://${script}.${sub}.workers.dev/`, ...labels.map((l) => `https://${l}-${script}.${sub}.workers.dev/`)];
  for (let round = 0; round < 2; round++) {
    if (round) await o.wait(o.delayMs ?? 5_000);
    for (const url of hosts) {
      const v = await workersDevOff(fetchFn, url);
      o.log(`${v.ok ? "ok  " : "FAIL"} workers.dev ${url}: ${v.what}${round ? " (again, after a wait)" : ""}`);
      if (!v.ok) problems.push(`workers.dev ${url}: ${v.what}`);
    }
  }
  return [...new Set(problems)];
}

// Every probe, each tried again on a failure the retry rule allows (no answer or a 5xx; retryAll: any,
// while Access settles). The problems, empty when all passed.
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

// The data routes, each with the method it answers and the application in front of it (review round 2
// of pull request 101, item 3: every method of every data route).
export const DATA_ROUTES = [
  ["/snapshot", "GET", "publish"],
  ["/snapshot", "PUT", "publish"],
  ["/snapshot", "DELETE", "publish"],
  ["/snapshot/digest", "GET", "publish"],
  ["/snapshot/attach", "POST", "attach"],
] as const;

// An unsigned assertion naming another application's audience: no credential, nothing it could unlock.
export function wrongAudienceAssertion(aud: string, team: string): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${b64({ alg: "RS256", kid: "surface-smoke", typ: "JWT" })}.${b64({ aud: [aud], iss: team, email: "smoke@surface.invalid", iat: now, exp: now + 300 })}.c21va2U`;
}

// The data routes refuse (item 4; review round 2 of pull request 101, item 3): each data route, with its
// method, asked anonymously, then with an assertion and a CF_Authorization cookie naming another
// application's audience (the app's own, for the publish routes; the publish one's, for the attach
// route), unsigned. Access must challenge both like any anonymous request, never pass them on.
export async function wrongAudience(
  fetchFn: Fetch,
  o: { host: string; team: string; auds: Record<AppKind, string>; retries: number; wait: (ms: number) => Promise<void>; log: (l: string) => void },
): Promise<string[]> {
  const problems: string[] = [];
  for (const [path, method, app] of DATA_ROUTES) {
    const other = app === "attach" ? o.auds.publish : o.auds.app;
    const jwt = wrongAudienceAssertion(other, o.team);
    const url = `https://${o.host}${path}`;
    for (const [what, extra] of [
      ["anonymous", {}],
      ["wrong audience", { "cf-access-jwt-assertion": jwt, cookie: `CF_Authorization=${jwt}` }],
    ] as const) {
      let v = await anonymous(fetchFn, url, o.team, o.auds[app], extra, method);
      for (let i = 0; !v.ok && v.retry && i < o.retries; i++) {
        await o.wait(30_000);
        v = await anonymous(fetchFn, url, o.team, o.auds[app], extra, method);
      }
      o.log(`${v.ok ? "ok  " : "FAIL"} ${what} ${method} ${url}: ${v.what}`);
      if (!v.ok) problems.push(`${what === "anonymous" ? "an anonymous" : "a wrong-audience"} ${method} ${url}: ${v.what}`);
    }
  }
  return problems;
}

// The app's page loads (item 4), with no credential: the custom host's challenge leads to this team's
// Access login, and that page answers 200 with HTML.
export async function appPageLoads(fetchFn: Fetch, host: string, team: string, log: (l: string) => void): Promise<string[]> {
  const url = `https://${host}/`;
  try {
    const first = await fetchFn(url, { method: "GET", redirect: "manual", credentials: "omit", headers: { "user-agent": "surface-smoke" } });
    await first.body?.cancel().catch(() => {});
    const loc = first.headers.get("location") ?? "";
    const login = first.status === 302 ? new URL(loc, url) : null;
    if (!login || `https://${login.host.toLowerCase()}` !== team) return [`the app's page ${url}: no redirect to this team's Access login (${first.status})`];
    const page = await fetchFn(login.toString(), { method: "GET", redirect: "manual", credentials: "omit", headers: { "user-agent": "surface-smoke" } });
    const type = page.headers.get("content-type") ?? "";
    const body = await page.text().catch(() => "");
    const ok = page.status === 200 && type.includes("text/html") && /<html/i.test(body);
    log(`${ok ? "ok  " : "FAIL"} the app's page ${url}: its Access login page answered ${page.status}`);
    return ok ? [] : [`the app's page ${url}: its Access login page answered ${page.status} ${type || "(no type)"}, not a page`];
  } catch (e) {
    return [`the app's page ${url}: no answer (${e instanceof Error ? e.message : String(e)})`];
  }
}

// The Pages hosts the smoke test probes, all read from the API (review round 1 of pull request 101,
// item 5; review round 2, item 1: every one, not a sample). The bare <project>.pages.dev host and every
// production domain the project lists (the custom domain among them), a random host under the
// *.<project>.pages.dev wildcard (never deployed), the new deployment's own hash URL (read from the API
// by its id, so it is probed even before the list shows it), and every deployment URL and every alias
// (branch aliases included) the paginated deployment list returns, every page of it. Each must answer
// with Access's challenge. A list or an address this can't read fails the run.
export type PagesHosts = { production: string[]; wildcard: string; hashes: string[]; aliases: string[] };
export async function pagesHosts(cf: Cf, acct: string, pages: string, own?: string): Promise<PagesHosts> {
  const project = await cf.get<{ subdomain?: string; domains?: unknown }>(`/accounts/${acct}/pages/projects/${PROJECT}`);
  if (!Array.isArray(project?.domains)) throw new Error(`the Pages project ${PROJECT}'s production domains could not be read`);
  const production = [...new Set([pages, ...(project.domains as unknown[]).map((d) => String(d).toLowerCase())])];
  for (const d of production) if (!/^[a-z0-9.-]+$/.test(d) || !d.includes(".")) throw new Error(`the Pages project lists a production domain this can't read (${d})`);
  const hostOf = (u: string) => {
    try {
      return new URL(u).host.toLowerCase();
    } catch {
      throw new Error(`Pages lists a deployment address this can't read (${u})`);
    }
  };
  type Dep = { id?: string; url?: string; aliases?: string[] | null };
  // The new deployment's own record first, then every page of the list.
  const deps: Dep[] = [];
  if (own) deps.push(await cf.get<Dep>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments/${own}`));
  deps.push(...(await cf.list<Dep>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments`, 25)));
  const hashes: string[] = [];
  const aliases: string[] = [];
  for (const d of deps) {
    if (typeof d?.url !== "string") throw new Error(`Pages lists the deployment ${d?.id ?? "(no id)"} with no address`);
    const h = hostOf(d.url);
    if (h !== pages && !hashes.includes(h)) hashes.push(h);
    if (d.aliases !== undefined && d.aliases !== null && !Array.isArray(d.aliases)) throw new Error(`Pages lists the deployment ${d.id ?? "(no id)"} with aliases this can't read`);
    for (const a of d.aliases ?? []) {
      if (typeof a !== "string") throw new Error(`Pages lists the deployment ${d.id ?? "(no id)"} with an alias this can't read`);
      const x = hostOf(a);
      if (x !== pages && !production.includes(x) && !aliases.includes(x)) aliases.push(x);
    }
  }
  return { production, wildcard: `smoke-${randomBytes(6).toString("hex")}.${pages}`, hashes, aliases: aliases.filter((a) => !hashes.includes(a)) };
}
export function pagesProbes(host: string, pages: string, h: PagesHosts): Probe[] {
  const out: Probe[] = [];
  for (const d of h.production) if (d !== host) out.push({ url: `https://${d}/`, app: d === pages || d.endsWith(".pages.dev") ? "pages" : "app" });
  return [...out, ...probesFor(host, pages, [h.wildcard, ...h.hashes, ...h.aliases]).filter((p) => !out.some((o) => o.url === p.url))];
}

// The probe set (review round 1 of pull request 97, items 1b and 3): anonymous requests to the custom
// host's paths, the production pages.dev host, a wildcard preview host never deployed (a fresh random
// name: *.<project>.pages.dev must be covered whole) and any other host given, each needing Access's
// challenge; and the Worker's workers.dev gate. The attach runs it after its secret writes.
export async function probeSet(
  cf: Cf,
  r: { host: string; accountId: string; teamDomain: string; pages: string; auds: Record<AppKind, string> },
  fetchFn: Fetch,
  log: (l: string) => void,
  o: { wait: (ms: number) => Promise<void>; retries: number; retryAll?: boolean; extraHosts?: string[]; delayMs?: number },
): Promise<string[]> {
  const wildcard = `preflight-${randomBytes(4).toString("hex")}.${r.pages}`;
  const extra = [wildcard, ...(o.extraHosts ?? [])].filter((h, i, all) => all.indexOf(h) === i);
  const problems = await probeAll(fetchFn, probesFor(r.host, r.pages, extra), r.teamDomain, r.auds, log, { retries: o.retries, wait: o.wait, retryAll: o.retryAll });
  problems.push(...(await workersDevGate(cf, r.accountId, WORKER, fetchFn, { wait: o.wait, delayMs: o.delayMs, log })));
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

// The smoke test after a deploy (item 4). The problems, empty when every check passed. `deployment`: the
// Pages production deployment the deploy just made, which must read back production and finished, and
// be the project's live one.
export async function smoke(
  cf: Cf,
  want: { host: string; owner: string; deployment?: string },
  fetchFn: Fetch,
  log: (l: string) => void,
  o: { retries?: number; wait?: (ms: number) => Promise<void>; retryAll?: boolean } = {},
): Promise<string[]> {
  const retries = o.retries ?? 10;
  const wait = o.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const { host } = want;
  const bad = hostnameProblem(host);
  if (bad) return [bad];
  const acct = await accountId(cf);
  const zone = await zoneOf(cf, acct, host);
  const team = teamOf(await cf.get<{ auth_domain?: string }>(`/accounts/${acct}/access/organizations`));
  const auds = await audsOf(cf, acct);
  const project = await cf.get<{ subdomain: string }>(`/accounts/${acct}/pages/projects/${PROJECT}`);
  const pages = project.subdomain;
  const problems: string[] = [];
  if (want.deployment) {
    const d = await cf.get<{ id?: string; environment?: string; latest_stage?: { status?: string } }>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments/${want.deployment}`);
    if (d?.environment !== "production") problems.push(`the Pages deployment ${want.deployment} reads back ${JSON.stringify(d?.environment ?? null)}, not production`);
    if (d?.latest_stage?.status !== "success") problems.push(`the Pages deployment ${want.deployment}'s build reads ${JSON.stringify(d?.latest_stage?.status ?? null)}, not success`);
    const live = await liveProduction(cf, acct, PROJECT);
    if (live !== want.deployment) problems.push(`the Pages project's live deployment is ${live ?? "none"}, not ${want.deployment}`);
  }
  // The bare pages.dev host, the project's production domains, a random wildcard host, the new
  // deployment's own hash URL, and every deployment's hash host and alias on every page of the list. A new custom hostname takes a few minutes for its certificate: no answer
  // or a 5xx is tried again, every 30 seconds.
  const ph = await pagesHosts(cf, acct, pages, want.deployment);
  log(`the Pages hosts probed: production ${ph.production.join(", ")}; the wildcard ${ph.wildcard}; ${ph.hashes.length} deployment hash hosts (${ph.hashes.join(", ") || "none"}); ${ph.aliases.length} aliases (${ph.aliases.join(", ") || "none"})`);
  problems.push(...(await probeAll(fetchFn, pagesProbes(host, pages, ph), team, auds, log, { retries, wait, retryAll: o.retryAll })));
  problems.push(...(await wrongAudience(fetchFn, { host, team, auds, retries, wait, log })));
  problems.push(...(await appPageLoads(fetchFn, host, team, log)));
  problems.push(...(await workersDevGate(cf, acct, WORKER, fetchFn, { wait, log })));
  for (const p of await protectionProblems(cf, acct, { host, pages, owner: want.owner, zone: zone.id, auds, workerMayBeAbsent: false })) {
    log(`FAIL account: ${p}`);
    problems.push(p);
  }
  return problems;
}

if (import.meta.main) {
  const env = (k: string) => (process.env[k] ?? "").trim();
  (async () => {
    if (process.argv[2] !== "required-checks") {
      console.error("usage: bun --no-install surface/deploy/smoke.ts required-checks (the deploy job runs the Cloudflare smoke test itself, deploy.ts)");
      return 2;
    }
    if (!env("GITHUB_TOKEN") || !env("GITHUB_REPOSITORY")) {
      console.error("smoke: GITHUB_TOKEN and GITHUB_REPOSITORY are needed for the required-check test");
      return 1;
    }
    const problems = await requiredCheckProblems((u, i) => fetch(u, i), env("GITHUB_REPOSITORY"), env("GITHUB_TOKEN"));
    for (const p of problems) console.error(`smoke: ${p}`);
    if (problems.length) return 1;
    console.log("smoke: bun, pytest and pr are required checks on main from GitHub Actions");
    return 0;
  })().then(
    (c) => process.exit(c),
    (e) => {
      console.error(`smoke: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}

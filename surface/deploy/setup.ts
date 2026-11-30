// The surface's Cloudflare setup, scripted and idempotent (surface/README.md, Deploy). It replaces the
// checklist's hand steps 1 and 2: the Pages project, the Zero Trust team and its one-time PIN login, the
// owner's Allow policy, the three Access applications (the whole app on the custom hostname, the
// project's pages.dev host and its previews, and the publish endpoint, path-scoped), the Pages custom
// hostname and its proxied CNAME. Each step reads what is there first and changes only what differs, so
// a second run changes nothing. It refuses, naming the thing, rather than overwrite anything it didn't
// make (a DNS record pointing elsewhere, another application on the hosts).
//
// The order is Cloudflare's documented one (round 2, fix 3; Pages known issues: a custom domain can't
// be added while an Access policy already covers it): the pages.dev application first, then the custom
// domain and its CNAME while nothing is deployed to the project, then, once Pages reads the domain back
// active, the two applications on the custom hostname. Nothing is deployed before all three are there
// and read back (protectionProblems), and the custom domain is never added while the project serves a
// deployment.
//
// It runs only in jobs that install nothing (round 1, fix 1; round 2, fix 1): the surface workflow's
// deploy, cleanup and attach jobs, with the one account-owned token the owner made
// (CLOUDFLARE_SETUP_TOKEN, in the protected surface-cloudflare environment). No npm code ever runs
// beside it. The deploy job mints one narrow token for its uploads through the account's own token API
// and revokes it in a finally (deploy.ts). The exporter's service token is made on the Pi (pi.ts), where
// its secret lives.
//
// Run: bun --no-install surface/deploy/setup.ts verify | revoke | attach <out file>
//      (the deploy and its cleanup are deploy.ts)
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { ATTACH_PATH as WORKER_ATTACH_PATH, ATTACH_TTL_MS as WORKER_ATTACH_TTL_MS } from "../worker/src/worker";
import { join } from "node:path";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
import { seal } from "./box";
import type { OutsideRecord } from "./record";

export const PROJECT = "surface";
export const WORKER = "surface-snapshot";
// The three Access applications (fix 3, fix 5): the whole app on the custom hostname, the project's
// pages.dev host and its previews, and the publish endpoint (path-scoped, the exporter's policy only
// there).
export const APP_NAME = "surface";
export const PAGES_APP = "surface pages.dev";
export const PUBLISH_APP = "surface publish";
// The attach's consume side (review round 2 of pull request 97, item 3): its own path-scoped application
// on exactly /snapshot/attach, the owner's policy only, but for the minutes an attach run adds its own
// throwaway Service Auth policy (recorded first, restored and read back after). So the publish
// application's policies never change during an attach, and the Worker knows this application's audience
// (ATTACH_AUD, a plain variable set at deploy time) to tell the consume side's assertions apart.
export const ATTACH_APP = "surface attach";
export const ATTACH_PATH = "/snapshot/attach";
export const OWNER_POLICY = "surface owner";
export const EXPORTER_POLICY = "surface exporter";
// The exporter's service tokens are named for the run whose Pi token made them: "surface-exporter run
// <id> attempt <n>" (fix 5).
export const SERVICE_TOKEN = "surface-exporter";
export const SESSION = "720h";
// The Worker's route on the app's own hostname (fix 8): one pattern ending in * so a query string still
// reaches the Worker, which answers 404 itself for every path but /snapshot and /snapshot/digest.
export const ROUTE_PATTERNS = ["/snapshot*"] as const;
export const PUBLISH_PATHS = ["/snapshot", "/snapshot/digest"] as const;
// How long a minted token lives: the deploy's for the hour, the Pi's for 15 minutes (fix 4).
export const MINT_TTL_MS = 60 * 60_000;
export const PI_TTL_MS = 15 * 60_000;
// The exporter's service token lives a year (pi.ts asks for exactly this).
export const SERVICE_TOKEN_DURATION = "8760h";
export const SERVICE_TOKEN_MS = 8760 * 3_600_000;
// What every box this file seals says it is, so one kind is never taken for another.
export const BOX_KINDS = { pi: "surface pi token", publisher: "surface publisher value" } as const;

export type Log = (line: string) => void;

// Every object a run creates, by kind and id, as it creates it (review round 1 of pull request 97, item
// 8), so a failed run leaves nothing unnamed: the cleanup names each one still present, removes those
// that aren't lasting, and compares the rest with the baseline. Lasting: the setup's own objects (the
// team, the login, the owner's policy, the project, its domain and CNAME, the three applications) and
// the deploy's real ones (the production deployment, the Worker, its route).
export type CreatedKind =
  | "access org"
  | "access login"
  | "access policy"
  | "access app"
  | "access service token"
  | "pages project"
  | "pages domain"
  | "dns record"
  | "pages deployment"
  | "worker script"
  | "worker route"
  | "worker secret"
  | "token";
export interface Created {
  kind: CreatedKind;
  id: string;
  name: string;
  lasting: boolean;
}
export type Record_ = (c: Created) => void;

// Every existing object a run changes, with its value as it was, recorded before the change (review
// round 2 of pull request 97, item 5), so a failed run restores it, reads it back and compares the
// account with the baseline; a difference fails as "incomplete containment", by name. Only Access
// policies and applications are ever changed in place (a route is only ever made or removed).
export type ChangedKind = "access policy" | "access app";
export interface Changed {
  kind: ChangedKind;
  id: string;
  name: string;
  prior: Record<string, unknown>;
  // What this run wrote over it (review round 3 of pull request 97, item 3): a restore first reads the
  // object and compares it with this; an object someone changed since is left as it is.
  wrote: Record<string, unknown>;
}
export type Change_ = (c: Changed) => void;
// A plain copy of an object the API answered (what a restore sends back).
export const plainOf = (v: object): Record<string, unknown> => JSON.parse(JSON.stringify(v));

// The one configured value: the app's hostname, a plain DNS name (lower case, two labels or more, no
// scheme, port, path or wildcard). Null when it is one, else the problem.
export function hostnameProblem(host: string | undefined): string | null {
  const h = (host ?? "").trim();
  if (!h) return "SURFACE_HOSTNAME is not set (the repository variable holding the app's hostname)";
  if (h !== h.toLowerCase()) return "SURFACE_HOSTNAME must be lower case";
  if (h.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(h))
    return "SURFACE_HOSTNAME must be a plain hostname, like surface.example.com (no https://, path, port or wildcard)";
  if (h.endsWith(".pages.dev") || h.endsWith(".workers.dev")) return "SURFACE_HOSTNAME must be on the owner's own domain, not pages.dev or workers.dev";
  return null;
}

// The owner's email (the environment secret SURFACE_OWNER_EMAIL): the one identity Access lets in and
// the Worker's OWNER_EMAIL. The setup token is account-owned, so it can't read a user's email (fix 1a).
export function ownerEmailOf(value: string | undefined): string {
  const v = (value ?? "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new Error("SURFACE_OWNER_EMAIL is not set to one email address (a secret of the surface-cloudflare environment)");
  return v;
}

// --- reading the account ------------------------------------------------------------------------

export async function accountId(cf: Cf): Promise<string> {
  const accounts = await cf.rows<{ id: string }>("/accounts");
  if (accounts.length !== 1 || !/^[0-9a-f]{32}$/.test(String(accounts[0]?.id))) throw new Error(`the token sees ${accounts.length} accounts; it must see exactly one`);
  return accounts[0].id;
}

// The zone the hostname is in: the longest of its suffixes that is an active zone on this account.
export async function zoneOf(cf: Cf, acct: string, host: string): Promise<{ id: string; name: string }> {
  const labels = host.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const name = labels.slice(i).join(".");
    const zones = await cf.rows<{ id: string; name: string; status: string; account?: { id?: string } }>(`/zones?name=${encodeURIComponent(name)}`);
    const z = zones.find((x) => x.name === name && x.account?.id === acct);
    if (z) {
      if (z.status !== "active") throw new Error(`the zone ${name} is ${z.status}, not active yet (a new domain's zone is active once its registration completes)`);
      return { id: z.id, name: z.name };
    }
  }
  throw new Error(`no zone on this account holds ${host}: buy the domain on Cloudflare Registrar (or add its zone) first`);
}

// --- Pages ---------------------------------------------------------------------------------------

type Project = { name: string; subdomain: string; source?: unknown; production_branch?: string };
export async function ensurePages(cf: Cf, acct: string, log: Log, record: Record_ = () => {}): Promise<{ subdomain: string }> {
  const path = `/accounts/${acct}/pages/projects/${PROJECT}`;
  let project: Project | null = null;
  if (await cf.exists(path)) project = await cf.get(path);
  if (!project) {
    // Direct Upload: no Git source, so Cloudflare never builds it; CI uploads its checked build.
    project = await cf.post(`/accounts/${acct}/pages/projects`, { name: PROJECT, production_branch: "main" });
    log(`Pages project ${PROJECT}: created (Direct Upload)`);
    record({ kind: "pages project", id: PROJECT, name: PROJECT, lasting: true });
  } else log(`Pages project ${PROJECT}: there`);
  if (project!.source) throw new Error(`the Pages project ${PROJECT} has a Git connection; it must be Direct Upload (CI uploads its checked build)`);
  if (project!.production_branch !== "main") throw new Error(`the Pages project ${PROJECT}'s production branch is not main`);
  if (!project!.subdomain || !/^[a-z0-9-]+\.pages\.dev$/.test(project!.subdomain)) throw new Error(`the Pages project ${PROJECT} has no pages.dev subdomain`);
  return { subdomain: project!.subdomain };
}

type Domain = { name: string; status?: string };
const domainsOf = (cf: Cf, acct: string) => cf.rows<Domain>(`/accounts/${acct}/pages/projects/${PROJECT}/domains`);

// The Pages custom hostname, added only the documented way (fix 3): while no Access application covers
// the hostname (Cloudflare can't add a custom domain under one) and while the project serves no
// deployment (so nothing is served on the hostname before Access covers it). Then its CNAME. Returns
// whether Pages reads the domain back active.
export async function ensurePagesDomain(cf: Cf, acct: string, zone: string, host: string, target: string, log: Log, record: Record_ = () => {}): Promise<boolean> {
  let mine = (await domainsOf(cf, acct)).filter((d) => d.name === host);
  if (!mine.length) {
    const apps = await cf.list<App>(`/accounts/${acct}/access/apps`);
    const covering = apps.filter((a) => destinationsOf(a).some((d) => touches(d, [host])));
    if (covering.length)
      throw new Error(
        `the Pages custom domain ${host} is missing while an Access application covers it (${covering.map((a) => a.name).join(", ")}); Cloudflare can't add a custom domain under Access. Remove those applications by hand (with nothing deployed), then run the setup again`,
      );
    const deployments = await cf.rows<{ id: string }>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments`);
    if (deployments.length)
      throw new Error(`the Pages custom domain ${host} is missing while the project holds ${deployments.length} deployment(s): adding it now would serve them on ${host} before Access covers it. Delete the project's deployments by hand, then run the setup again`);
    await cf.post(`/accounts/${acct}/pages/projects/${PROJECT}/domains`, { name: host });
    log(`Pages custom hostname ${host}: added (no Access application on it yet, nothing deployed)`);
    record({ kind: "pages domain", id: host, name: host, lasting: true });
    mine = (await domainsOf(cf, acct)).filter((d) => d.name === host);
  } else log(`Pages custom hostname ${host}: there`);
  await ensureDns(cf, zone, host, target, log, record);
  return mine.length === 1 && mine[0].status === "active";
}

type DnsRecord = { id: string; type: string; name: string; content: string; proxied?: boolean };

// What the hostname's records say (fix 4): "none", "ok" (exactly one CNAME, proxied true, whose target
// is exactly the project's pages.dev host, whoever made it: the setup, or Pages itself when it added the
// custom domain), or the problem. Both are read back, not assumed.
export function dnsVerdict(records: DnsRecord[], host: string, target: string): "none" | "ok" | string {
  const mine = records.filter((r) => r.name === host);
  if (records.length !== mine.length) return `DNS ${host}: the lookup returned records for other names`;
  if (!mine.length) return "none";
  if (mine.length === 1 && mine[0].type === "CNAME" && mine[0].content === target) {
    if (mine[0].proxied !== true) return `DNS ${host} is a CNAME to ${target} that is not proxied (proxied is ${JSON.stringify(mine[0].proxied)}); turn the proxy on for it (orange cloud), then run the setup again`;
    return "ok";
  }
  return `DNS ${host} already has a record that is not one proxied CNAME to exactly ${target}; remove or fix it by hand, then run the setup again`;
}

export const readDns = (cf: Cf, zone: string, host: string) => cf.rows<DnsRecord>(`/zones/${zone}/dns_records?name=${encodeURIComponent(host)}`);

// The hostname's DNS record: a proxied CNAME to the project's pages.dev name. One that points elsewhere
// is refused, never changed. When the record appears between the read and the write (Pages making its
// own), the write's refusal is read again and a proxied CNAME to the project is taken as there.
export async function ensureDns(cf: Cf, zone: string, host: string, target: string, log: Log, record: Record_ = () => {}): Promise<void> {
  const v = dnsVerdict(await readDns(cf, zone, host), host, target);
  if (v === "ok") return log(`DNS ${host}: there`);
  if (v !== "none") throw new Error(v);
  try {
    const made = await cf.post<{ id?: string }>(`/zones/${zone}/dns_records`, { type: "CNAME", name: host, content: target, proxied: true, ttl: 1, comment: "surface: the app (Pages)" });
    record({ kind: "dns record", id: String(made?.id ?? host), name: `CNAME ${host}`, lasting: true });
  } catch (e) {
    const again = dnsVerdict(await readDns(cf, zone, host), host, target);
    if (again === "ok") return log(`DNS ${host}: there (made meanwhile, a proxied CNAME to ${target})`);
    if (again !== "none") throw new Error(again);
    throw e;
  }
  const back = dnsVerdict(await readDns(cf, zone, host), host, target);
  if (back !== "ok") throw new Error(back === "none" ? `DNS ${host}: the CNAME did not read back` : back);
  log(`DNS ${host}: CNAME to ${target}, proxied, created and read back`);
}

// --- Zero Trust ---------------------------------------------------------------------------------

// The team domain (https://<team>.cloudflareaccess.com). Made when the account has none yet, with the
// team name SURFACE_TEAM or a default from the account id.
export async function ensureOrg(cf: Cf, acct: string, team: string | undefined, log: Log, record: Record_ = () => {}): Promise<string> {
  let org: { auth_domain?: string } | null = null;
  try {
    org = await cf.get(`/accounts/${acct}/access/organizations`);
  } catch (e) {
    if (!(e instanceof CfError) || e.status !== 404) throw e;
  }
  if (!org?.auth_domain) {
    const name = (team || `surface-${acct.slice(0, 8)}`).toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name)) throw new Error("SURFACE_TEAM must be a plain team name (letters, digits and hyphens)");
    try {
      org = await cf.post(`/accounts/${acct}/access/organizations`, { name, auth_domain: `${name}.cloudflareaccess.com` });
    } catch (e) {
      throw new Error(
        `Zero Trust isn't set up on the account yet and the API couldn't set it up (${e instanceof Error ? e.message : String(e)}): open Zero Trust once in the Cloudflare app or site, pick the Free plan, then run the setup again`,
      );
    }
    log(`Zero Trust team: made`);
    record({ kind: "access org", id: String(org?.auth_domain ?? ""), name: "the Zero Trust team", lasting: true });
  } else log(`Zero Trust team: there`);
  return teamOf(org);
}
export function teamOf(org: { auth_domain?: unknown } | null): string {
  const d = String(org?.auth_domain ?? "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(d)) throw new Error("the Zero Trust team's domain could not be read");
  return `https://${d}`;
}

export async function ensureOtp(cf: Cf, acct: string, log: Log, record: Record_ = () => {}): Promise<string> {
  const idps = await cf.rows<{ id: string; type: string }>(`/accounts/${acct}/access/identity_providers`);
  const otp = idps.find((i) => i.type === "onetimepin");
  if (otp) {
    log("Access login: one-time PIN there");
    return otp.id;
  }
  const made = await cf.post<{ id: string }>(`/accounts/${acct}/access/identity_providers`, { name: "One-time PIN", type: "onetimepin", config: {} });
  log("Access login: one-time PIN added");
  record({ kind: "access login", id: made.id, name: "One-time PIN", lasting: true });
  return made.id;
}

type Include = { email?: { email: string }; service_token?: { token_id: string } };
interface Policy {
  id: string;
  name: string;
  decision: string;
  include?: unknown[];
  exclude?: unknown[];
  require?: unknown[];
}
const sameInclude = (a: unknown[], b: unknown[]) => JSON.stringify(a) === JSON.stringify(b);

// A reusable Access policy by name: made, or set to exactly this decision and include (and no exclude
// or require) when it differs.
export async function ensurePolicy(
  cf: Cf,
  acct: string,
  name: string,
  decision: "allow" | "non_identity",
  include: Include[],
  log: Log,
  record: Record_ = () => {},
  lasting = true,
  change: Change_ = () => {},
): Promise<string> {
  const all = await cf.list<Policy>(`/accounts/${acct}/access/policies`);
  const named = all.filter((p) => p.name === name);
  if (named.length > 1) throw new Error(`more than one Access policy is named "${name}"; remove the extra by hand`);
  const body = { name, decision, include, exclude: [], require: [], session_duration: SESSION };
  if (!named.length) {
    const made = await cf.post<{ id: string }>(`/accounts/${acct}/access/policies`, body);
    log(`Access policy "${name}": made`);
    record({ kind: "access policy", id: made.id, name, lasting });
    return made.id;
  }
  const p = named[0];
  if (p.decision !== decision || !sameInclude(p.include ?? [], include) || (p.exclude ?? []).length || (p.require ?? []).length) {
    change({ kind: "access policy", id: p.id, name, prior: plainOf(p), wrote: plainOf(body) });
    await cf.put(`/accounts/${acct}/access/policies/${p.id}`, body);
    log(`Access policy "${name}": set`);
  } else log(`Access policy "${name}": there`);
  return p.id;
}

// The exporter's policy as it stands, by name (made only by the attach step): its id, or null.
export async function exporterPolicyId(cf: Cf, acct: string): Promise<string | null> {
  const named = (await cf.list<Policy>(`/accounts/${acct}/access/policies`)).filter((p) => p.name === EXPORTER_POLICY);
  if (named.length > 1) throw new Error(`more than one Access policy is named "${EXPORTER_POLICY}"; remove the extra by hand`);
  return named[0]?.id ?? null;
}

interface App {
  id: string;
  aud: string;
  name: string;
  type: string;
  domain?: string;
  destinations?: { type?: string; uri: string }[];
  self_hosted_domains?: string[];
  session_duration?: string;
  allowed_idps?: string[];
  auto_redirect_to_identity?: boolean;
  app_launcher_visible?: boolean;
  policies?: { id: string; precedence?: number }[];
}

// The three applications (fix 3, fix 5), each self-hosted, one-time PIN only, 30-day sessions:
// - app: the custom hostname whole, the owner's policy only;
// - pages: the project's production pages.dev host and its previews (Cloudflare documents that the
//   Pages Access integration covers previews only, so this one is explicit), the owner's policy only;
// - publish: exactly /snapshot and /snapshot/digest on the custom hostname, the owner's policy, then the
//   exporter's Service Auth policy once attached. A path-scoped application is the more specific one,
//   so it alone decides those two paths; the exporter's policy is on no other application.
// - attach: exactly /snapshot/attach on the custom hostname (review round 2 of pull request 97, item 3),
//   the owner's policy only outside an attach run.
export type AppKind = "app" | "pages" | "publish" | "attach";
export const APP_KINDS = ["app", "pages", "publish", "attach"] as const;
export const APP_NAMES: Record<AppKind, string> = { app: APP_NAME, pages: PAGES_APP, publish: PUBLISH_APP, attach: ATTACH_APP };
export function appDestinations(kind: AppKind, host: string, pages: string): string[] {
  if (kind === "app") return [host];
  if (kind === "pages") return [pages, `*.${pages}`];
  if (kind === "attach") return [`${host}${ATTACH_PATH}`];
  return PUBLISH_PATHS.map((p) => `${host}${p}`);
}
// Every host an application of the surface covers.
export const coveredHosts = (host: string, pages: string) => [host, pages, `*.${pages}`];

// What Access must cover (review round 1 of pull request 97, item 1a): the custom host whole, the
// production <project>.pages.dev host, every host below it (*.<project>.pages.dev: each preview, branch
// alias and deployment hash host), the publish paths, and each of the Worker's routes. Given the
// destinations of the surface's own applications, the ones not covered, by name.
export function requiredCoverage(host: string, pages: string): string[] {
  return [host, pages, `*.${pages}`, ...PUBLISH_PATHS.map((p) => `${host}${p}`), `${host}${ATTACH_PATH}`, ...ROUTE_PATTERNS.map((p) => `${host}${p}`)];
}
export function uncoveredBy(destinations: string[], host: string, pages: string): string[] {
  const covers = (d: string, want: string) => {
    const [dh, ...dp] = d.toLowerCase().split("/");
    const [wh, ...wp] = want.toLowerCase().split("/");
    const hostOk = dh === wh || (dh.startsWith("*.") && (wh.endsWith(dh.slice(1)) || wh === dh));
    if (!hostOk) return false;
    if (!dp.length) return true;
    const dpath = "/" + dp.join("/");
    const wpath = "/" + wp.join("/");
    return wpath === dpath || wpath.startsWith(dpath + "/");
  };
  return requiredCoverage(host, pages).filter((w) => !destinations.some((d) => covers(d, w)));
}

export function wantedApp(kind: AppKind, host: string, pages: string, idp: string, policies: string[]) {
  const destinations = appDestinations(kind, host, pages);
  return {
    name: APP_NAMES[kind],
    type: "self_hosted",
    domain: destinations[0],
    destinations: destinations.map((uri) => ({ type: "public", uri })),
    session_duration: SESSION,
    allowed_idps: [idp],
    auto_redirect_to_identity: true,
    app_launcher_visible: false,
    policies: policies.map((id, i) => ({ id, precedence: i + 1 })),
  };
}
// Whether an application's destination covers one of these hosts: the same host, a host below one of
// them, or a wildcard (or a path) that covers one.
export function touches(destination: string, hosts: string[]): boolean {
  const d = destination.toLowerCase().split("/")[0];
  return hosts.some((raw) => {
    const h = raw.replace(/^\*\./, "");
    if (d === raw || d === h || d.endsWith("." + h)) return true;
    return d.startsWith("*.") && (h === d.slice(2) || h.endsWith(d.slice(1)));
  });
}
const destinationsOf = (a: App) => (a.destinations?.map((d) => d.uri) ?? a.self_hosted_domains ?? []).slice().sort();
const policiesOf = (a: App) => (a.policies ?? []).slice().sort((x, y) => (x.precedence ?? 0) - (y.precedence ?? 0)).map((p) => p.id);
const OURS = new Set(Object.values(APP_NAMES));
export function appDiffers(a: App, want: ReturnType<typeof wantedApp>): string[] {
  const out: string[] = [];
  if (a.type !== want.type) out.push("type");
  if (JSON.stringify(destinationsOf(a)) !== JSON.stringify(want.destinations.map((d) => d.uri).slice().sort())) out.push("destinations");
  if (a.session_duration !== want.session_duration) out.push("session");
  if (JSON.stringify(a.allowed_idps ?? []) !== JSON.stringify(want.allowed_idps)) out.push("logins");
  if (a.auto_redirect_to_identity !== true) out.push("redirect");
  if (a.app_launcher_visible !== false) out.push("launcher");
  if (JSON.stringify(policiesOf(a)) !== JSON.stringify(want.policies.map((p) => p.id))) out.push("policies");
  return out;
}

// One application, by name. An application not the surface's whose destinations touch its hosts is
// refused (a second one could carry a looser policy).
export async function ensureApp(
  cf: Cf,
  acct: string,
  want: ReturnType<typeof wantedApp>,
  hosts: string[],
  log: Log,
  record: Record_ = () => {},
  change: Change_ = () => {},
): Promise<{ id: string; aud: string }> {
  const apps = await cf.list<App>(`/accounts/${acct}/access/apps`);
  const others = apps.filter((a) => !OURS.has(a.name) && destinationsOf(a).some((d) => touches(d, hosts)));
  if (others.length) throw new Error(`another Access application covers the surface's hosts (${others.map((a) => a.name).join(", ")}); remove it by hand`);
  const named = apps.filter((a) => a.name === want.name);
  if (named.length > 1) throw new Error(`more than one Access application is named ${want.name}; remove the extra by hand`);
  if (!named.length) {
    const made = await cf.post<App>(`/accounts/${acct}/access/apps`, want);
    log(`Access application ${want.name}: made`);
    record({ kind: "access app", id: made.id, name: want.name, lasting: true });
    return { id: made.id, aud: made.aud };
  }
  const diff = appDiffers(named[0], want);
  if (diff.length) {
    change({ kind: "access app", id: named[0].id, name: want.name, prior: plainOf(named[0]), wrote: plainOf(want) });
    const set = await cf.put<App>(`/accounts/${acct}/access/apps/${named[0].id}`, want);
    log(`Access application ${want.name}: set (${diff.join(", ")})`);
    return { id: set.id ?? named[0].id, aud: set.aud ?? named[0].aud };
  }
  log(`Access application ${want.name}: there`);
  return { id: named[0].id, aud: named[0].aud };
}

export interface SetupResult {
  host: string;
  accountId: string;
  // The one-time PIN login's id.
  idp: string;
  zoneId: string;
  teamDomain: string;
  pages: string;
  // The publish application's audience: the Worker's ACCESS_AUD (/snapshot and /snapshot/digest reach
  // the Worker under Access, and that application decides both; /snapshot/attach is the attach
  // application's, ATTACH_AUD).
  aud: string;
  auds: Record<AppKind, string>;
}

export interface SetupOptions {
  // Each existing object the setup changes, with its prior value, before the change (item 5).
  change?: Change_;
  // The exporter's service token id (the attach step): its policy made exactly that token.
  exporterTokenId?: string;
  // Waiting for Pages to read the custom domain back active: the wait between reads, and how many.
  wait?: (ms: number) => Promise<void>;
  polls?: number;
  // Each object the setup creates, as it creates it (item 8).
  record?: Record_;
}

// The whole setup, in Cloudflare's documented order (fix 3): Zero Trust, the login and the owner's
// policy; the Pages project and the application on its pages.dev host and previews; the custom domain
// and its CNAME while nothing is deployed and no application covers the hostname; then, once Pages
// reads the domain back active, the two applications on the custom hostname. A domain not active yet
// stops it (nothing is deployed, nothing is served): the next run carries on.
export async function setup(cf: Cf, host: string, team: string | undefined, owner: string, log: Log, o: SetupOptions = {}): Promise<SetupResult> {
  const bad = hostnameProblem(host);
  if (bad) throw new Error(bad);
  const acct = await accountId(cf);
  const zone = await zoneOf(cf, acct, host);
  const rec = o.record ?? (() => {});
  const chg = o.change ?? (() => {});
  const teamDomain = await ensureOrg(cf, acct, team, log, rec);
  const idp = await ensureOtp(cf, acct, log, rec);
  const ownerPolicy = await ensurePolicy(cf, acct, OWNER_POLICY, "allow", [{ email: { email: owner } }], log, rec, true, chg);
  // The exporter's policy is Service Auth (decision non_identity) or nothing: Access ignores a service
  // token on a plain Allow policy, so one made or changed to Allow is refused by name (item 3).
  const exporter = o.exporterTokenId
    ? await ensurePolicy(cf, acct, EXPORTER_POLICY, "non_identity", [{ service_token: { token_id: o.exporterTokenId } }], log, rec, true, chg)
    : await exporterPolicyId(cf, acct);
  if (exporter) {
    const p = (await cf.list<Policy>(`/accounts/${acct}/access/policies`)).find((x) => x.id === exporter);
    if (p?.decision !== "non_identity") throw new Error(`the "${EXPORTER_POLICY}" policy is not Service Auth (its action is ${JSON.stringify(p?.decision)}); Access would not let the exporter's service token through it. Set it to Service Auth or remove it, then run again`);
  }
  if (!exporter) log("Access policy for the exporter: none yet (the attach step makes it once the Pi has made its service token)");
  const { subdomain } = await ensurePages(cf, acct, log, rec);
  const hosts = coveredHosts(host, subdomain);
  const pagesApp = await ensureApp(cf, acct, wantedApp("pages", host, subdomain, idp, [ownerPolicy]), hosts, log, rec, chg);
  let active = await ensurePagesDomain(cf, acct, zone.id, host, subdomain, log, rec);
  const wait = o.wait ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let i = 0; !active && i < (o.polls ?? 20); i++) {
    await wait(15_000);
    active = (await domainsOf(cf, acct)).some((d) => d.name === host && d.status === "active");
  }
  if (!active)
    throw new Error(
      `the Pages custom domain ${host} is not active yet (Pages is still checking it). Nothing is deployed and nothing is served there; run the workflow again in a few minutes and the setup carries on with Access on ${host}`,
    );
  log(`Pages custom hostname ${host}: active`);
  const app = await ensureApp(cf, acct, wantedApp("app", host, subdomain, idp, [ownerPolicy]), hosts, log, rec, chg);
  const publish = await ensureApp(cf, acct, wantedApp("publish", host, subdomain, idp, exporter ? [ownerPolicy, exporter] : [ownerPolicy]), hosts, log, rec, chg);
  const attach = await ensureApp(cf, acct, wantedApp("attach", host, subdomain, idp, [ownerPolicy]), hosts, log, rec, chg);
  return {
    host,
    accountId: acct,
    idp,
    zoneId: zone.id,
    teamDomain,
    pages: subdomain,
    aud: publish.aud,
    auds: { app: app.aud, pages: pagesApp.aud, publish: publish.aud, attach: attach.aud },
  };
}

// --- restoring what a failed run changed (review round 2 of pull request 97, item 5) -------------------

// The fields of a policy or an application that a restore puts back and reads back.
const POLICY_FIELDS = ["name", "decision", "include", "exclude", "require", "session_duration"] as const;
const APP_FIELDS = ["name", "type", "domain", "destinations", "self_hosted_domains", "session_duration", "allowed_idps", "auto_redirect_to_identity", "app_launcher_visible", "policies"] as const;
function restorable(c: Changed): Record<string, unknown> {
  const fields: readonly string[] = c.kind === "access policy" ? POLICY_FIELDS : APP_FIELDS;
  const out: Record<string, unknown> = {};
  for (const f of fields) if (f in c.prior) out[f] = c.prior[f];
  if (Array.isArray(out.policies))
    out.policies = (out.policies as { id: string; precedence?: number }[])
      .slice()
      .sort((x, y) => (x.precedence ?? 0) - (y.precedence ?? 0))
      .map((p, i) => ({ id: p.id, precedence: i + 1 }));
  return out;
}
function comparable(kind: ChangedKind, v: Record<string, unknown>, only?: string[]): string {
  const o = restorable({ kind, id: "", name: "", prior: v, wrote: {} });
  if (Array.isArray(o.destinations)) o.destinations = (o.destinations as { uri?: string }[]).map((d) => d.uri ?? d).sort();
  return JSON.stringify(
    Object.keys(o)
      .filter((k) => !only || only.includes(k))
      .sort()
      .map((k) => [k, o[k]]),
  );
}
// Whether an object as it reads now is still what this run wrote: each field this run wrote, compared
// (a field Cloudflare adds of its own, like self_hosted_domains, isn't one this run wrote).
export function stillAsWritten(kind: ChangedKind, now: Record<string, unknown>, wrote: Record<string, unknown>): boolean {
  const fields = Object.keys(restorable({ kind, id: "", name: "", prior: wrote, wrote: {} }));
  return comparable(kind, now, fields) === comparable(kind, wrote, fields);
}
export function changeList() {
  const list: Changed[] = [];
  return {
    list,
    // The first prior of each object is the one a restore goes back to.
    add(c: Changed) {
      if (!list.some((x) => x.kind === c.kind && x.id === c.id)) list.push(c);
    },
  };
}

// Each changed object put back to its recorded value, newest first, and read back. Before each restore
// the object is read and compared with what this run wrote (review round 3 of pull request 97, item 3):
// if it differs, someone else changed it since, so it is left as it is, restoring stops there, and the
// problem names it (the caller fails as incomplete containment). The problems, empty when every one
// reads back exactly as it was.
export async function restoreChanged(cf: Cf, acct: string, changes: Changed[], log: Log): Promise<string[]> {
  const problems: string[] = [];
  for (const c of [...changes].reverse()) {
    const path = `/accounts/${acct}/access/${c.kind === "access policy" ? "policies" : "apps"}/${c.id}`;
    try {
      const now = await cf.get<Record<string, unknown>>(path);
      if (!stillAsWritten(c.kind, now ?? {}, c.wrote)) {
        problems.push(`${c.kind} ${c.name} (${c.id}) is no longer what this run wrote (changed by someone else since); left as it is, and restoring stopped there`);
        break;
      }
      await cf.put(path, restorable(c));
      const back = await cf.get<Record<string, unknown>>(path);
      if (comparable(c.kind, back ?? {}) !== comparable(c.kind, c.prior)) throw new Error("it reads back otherwise");
      log(`restored: ${c.kind} ${c.name}, read back as it was`);
    } catch (e) {
      problems.push(`${c.kind} ${c.name} (${c.id}) could not be restored: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return problems;
}

// The three applications' audiences, read from the account by name (the smoke test and the cleanup's
// re-check, which don't run the setup).
export async function audsOf(cf: Cf, acct: string): Promise<Record<AppKind, string>> {
  const apps = await cf.list<App>(`/accounts/${acct}/access/apps`);
  const out = {} as Record<AppKind, string>;
  for (const k of APP_KINDS) {
    const a = apps.filter((x) => x.name === APP_NAMES[k]);
    if (a.length !== 1 || typeof a[0].aud !== "string" || !a[0].aud) throw new Error(`the Access application ${APP_NAMES[k]} could not be read (${a.length} named so)`);
    out[k] = a[0].aud;
  }
  return out;
}

// --- reading protection back (fix 3, fix 4) ---------------------------------------------------------

export interface ProtectionWant {
  host: string;
  pages: string;
  owner: string;
  zone: string;
  auds?: Record<AppKind, string>;
  workerMayBeAbsent: boolean;
}

// Everything that keeps the surface behind Access, read back from the API: the three applications, each
// exactly its destinations, self-hosted, one-time PIN only, 30-day sessions, its audience; no other
// application touching the hosts; the owner's policy on each (Allow, exactly the owner's email) and the
// exporter's only on the publish application, after the owner's (Service Auth, exactly one
// surface-exporter service token); the Pages project Direct Upload with the custom domain active; the
// hostname's one CNAME, proxied true, to exactly the project's pages.dev host (fix 4); and the Worker with
// workers.dev and previews off and its one route. Any answer it can't read is a problem too. The deploy
// job runs it before it mints anything and again after the uploads; the cleanup job runs it once more.
// workerMayBeAbsent: before the first deploy there is no Worker to read, which is safe (nothing is
// served); after a deploy it must be there.
export async function protectionProblems(cf: Cf, acct: string, want: ProtectionWant): Promise<string[]> {
  const problems: string[] = [];
  const read = async <T>(what: string, f: () => Promise<T>): Promise<T | null> => {
    try {
      return await f();
    } catch (e) {
      problems.push(`${what} could not be read (${e instanceof Error ? e.message : String(e)})`);
      return null;
    }
  };
  const hosts = coveredHosts(want.host, want.pages);
  const apps = await read("the Access applications", () => cf.list<App>(`/accounts/${acct}/access/apps`));
  const all = await read("the Access policies", () => cf.list<Policy>(`/accounts/${acct}/access/policies`));
  const idps = await read("the Access logins", () => cf.rows<{ id: string; type: string }>(`/accounts/${acct}/access/identity_providers`));
  const tokens = await read("the Access service tokens", () => cf.list<{ id: string; name: string }>(`/accounts/${acct}/access/service_tokens`));
  if (apps) {
    const byId = new Map((all ?? []).map((p) => [p.id, p]));
    const plain = (p: Policy) => !(p.exclude ?? []).length && !(p.require ?? []).length;
    for (const kind of APP_KINDS) {
      const name = APP_NAMES[kind];
      const mine = apps.filter((a) => a.name === name);
      if (mine.length !== 1) {
        problems.push(`${mine.length} Access applications named ${name}; there must be exactly one`);
        continue;
      }
      const app = mine[0];
      if (app.type !== "self_hosted") problems.push(`the Access application ${name} is not self-hosted`);
      if (JSON.stringify(destinationsOf(app)) !== JSON.stringify(appDestinations(kind, want.host, want.pages).slice().sort()))
        problems.push(`the Access application ${name} doesn't cover exactly ${appDestinations(kind, want.host, want.pages).join(", ")}`);
      if (app.session_duration !== SESSION) problems.push(`the Access application ${name}'s session is not ${SESSION}`);
      if (typeof app.aud !== "string" || !app.aud) problems.push(`the Access application ${name} has no audience tag`);
      else if (want.auds && app.aud !== want.auds[kind]) problems.push(`the Access application ${name}'s audience tag is not the one the setup read`);
      if (idps) {
        const otp = idps.filter((i) => i.type === "onetimepin").map((i) => i.id);
        if ((app.allowed_idps ?? []).length !== 1 || !otp.includes(app.allowed_idps![0])) problems.push(`the Access application ${name} allows a login other than the one-time PIN`);
      }
      if (!all) continue;
      const names = policiesOf(app).map((id) => byId.get(id)?.name ?? "an unknown policy");
      const ok = names.length === 1 && names[0] === OWNER_POLICY ? true : kind === "publish" && names.length === 2 && names[0] === OWNER_POLICY && names[1] === EXPORTER_POLICY;
      if (!ok)
        problems.push(`the Access application ${name}'s policies are not exactly "${OWNER_POLICY}"${kind === "publish" ? ` (then "${EXPORTER_POLICY}")` : ""}: ${names.join(", ") || "none"}`);
      const ownerP = policiesOf(app).map((id) => byId.get(id)).find((p) => p?.name === OWNER_POLICY);
      if (ownerP && (ownerP.decision !== "allow" || !sameInclude(ownerP.include ?? [], [{ email: { email: want.owner } }]) || !plain(ownerP)))
        problems.push(`the "${OWNER_POLICY}" policy is not Allow for exactly the owner's email`);
      const exporterP = policiesOf(app).map((id) => byId.get(id)).find((p) => p?.name === EXPORTER_POLICY);
      if (exporterP && kind === "publish" && tokens) {
        // Exactly one surface-exporter service token, no identity, no other token, no "any service
        // token"; the Worker refuses the token everywhere but PUT /snapshot and GET /snapshot/digest.
        const inc = (exporterP.include ?? []) as Include[];
        const id = inc.length === 1 && Object.keys(inc[0]).length === 1 ? inc[0].service_token?.token_id : undefined;
        const known = !!id && tokens.some((t) => t.id === id && isExporterTokenName(t.name));
        if (exporterP.decision !== "non_identity" || !known || !plain(exporterP))
          problems.push(`the "${EXPORTER_POLICY}" policy is not Service Auth for exactly one ${SERVICE_TOKEN} token`);
      }
    }
    for (const other of apps.filter((a) => !OURS.has(a.name)))
      if (destinationsOf(other).some((d) => touches(d, hosts))) problems.push(`another Access application (${other.name}) covers a surface host`);
    const missing = uncoveredBy(apps.filter((a) => OURS.has(a.name)).flatMap(destinationsOf), want.host, want.pages);
    if (missing.length) problems.push(`Access doesn't cover ${missing.join(", ")}`);
  }
  // The Pages project: Direct Upload only, the custom domain active.
  const project = await read("the Pages project", () => cf.get<{ subdomain?: string; source?: unknown }>(`/accounts/${acct}/pages/projects/${PROJECT}`));
  if (project && (project.subdomain !== want.pages || project.source)) problems.push("the Pages project is not the Direct Upload project the setup made");
  const domains = await read("the Pages custom domains", () => domainsOf(cf, acct));
  if (domains) {
    const d = domains.filter((x) => x.name === want.host);
    if (d.length !== 1 || d[0].status !== "active") problems.push(`the Pages custom domain ${want.host} is not there and active`);
  }
  // The CNAME (fix 4): read back, proxied true, to exactly the project's pages.dev host.
  const dns = await read("the hostname's DNS", () => readDns(cf, want.zone, want.host));
  if (dns) {
    const v = dnsVerdict(dns, want.host, want.pages);
    if (v !== "ok") problems.push(v === "none" ? `DNS ${want.host} has no record` : v);
  }
  // The Worker: no workers.dev host and no preview URLs, whatever the dashboard did; its one route.
  let sub: { enabled?: unknown; previews_enabled?: unknown } | null = null;
  try {
    sub = await cf.get(`/accounts/${acct}/workers/scripts/${WORKER}/subdomain`);
  } catch (e) {
    if (!(e instanceof CfError && e.status === 404 && want.workerMayBeAbsent))
      problems.push(`the Worker's workers.dev setting could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
  if (sub) {
    if (sub.enabled !== false) problems.push(sub.enabled === true ? "the Worker's workers.dev host is on" : "the Worker's workers.dev setting is not a plain off");
    if (sub.previews_enabled !== false) problems.push(sub.previews_enabled === true ? "the Worker's preview URLs are on" : "the Worker's preview setting is not a plain off");
  }
  const routes = await read("the zone's Worker routes", () => cf.list<{ pattern: string; script?: string }>(`/zones/${want.zone}/workers/routes`));
  if (routes) {
    const onHost = routes.filter((r) => r.pattern.split("/")[0] === want.host || touches(r.pattern, [want.host]));
    const expected = ROUTE_PATTERNS.map((p) => `${want.host}${p}`);
    const ok = onHost.every((r) => expected.includes(r.pattern) && r.script === WORKER) && (want.workerMayBeAbsent || expected.every((p) => onHost.some((r) => r.pattern === p)));
    if (!ok) problems.push(`the Worker routes on ${want.host} are not exactly ${expected.join(", ")} to ${WORKER}: ${onHost.map((r) => `${r.pattern} to ${r.script ?? "none"}`).join(", ") || "none"}`);
  }
  return problems;
}

// --- tokens for the hour (round 1, fix 1a, fix 6; round 2, fix 6) -------------------------------------

export const SCOPE = { account: "com.cloudflare.api.account", zone: "com.cloudflare.api.account.zone" } as const;
type Scope = keyof typeof SCOPE;

// What each minted token may do, by Cloudflare's permission group names, on the account or the zone.
export const MINTS = {
  // The deploy's uploads (deploy.ts): Pages, the Worker's script and settings, its route.
  deploy: { account: ["Pages Write", "Workers Scripts Write"], zone: ["Workers Routes Write", "Zone Read"] },
  // The Pi's publisher step: only the exporter's service token (round 1, fix 4).
  pi: { account: ["Access: Service Tokens Write"], zone: [] as string[] },
} as const;
export type MintKind = keyof typeof MINTS;

// Every minted token is named for its kind, its run and its attempt (fix 6), so the cleanup finds any
// one still live by its exact name, and a token of another run or kind is never taken for this one's.
export function tokenName(kind: MintKind, run: string, attempt: string): string {
  if (!/^(\d+|local)$/.test(run) || !/^\d+$/.test(attempt)) throw new Error("the run id and attempt must be numbers");
  return `surface ${kind} run ${run} attempt ${attempt}`;
}
// The Pi's token's name says which exporter service token it may make (fix 5).
export function exporterNameFor(piTokenName: string): string {
  const m = /^surface pi run (\d+) attempt (\d+)$/.exec(piTokenName);
  if (!m) throw new Error("that token is not one the surface minted for the Pi");
  return `${SERVICE_TOKEN} run ${m[1]} attempt ${m[2]}`;
}
export const isExporterTokenName = (name: unknown) => typeof name === "string" && /^surface-exporter run \d+ attempt \d+$/.test(name);

const whole = (iso: string) => iso.replace(/\.\d{3}Z$/, "Z");

type Group = { id: string; name: string; scopes?: string[] };
// A permission group by its name at the scope it is used at: "Access: Apps and Policies Write", for
// one, exists at the account and the zone. None, or more than one at that scope, fails.
export function groupAt(groups: Group[], name: string, scope: Scope): { id: string } {
  const g = groups.filter((x) => x.name === name && Array.isArray(x.scopes) && x.scopes.includes(SCOPE[scope]));
  if (g.length !== 1) throw new Error(`Cloudflare has ${g.length ? "more than one" : "no"} permission group named "${name}" at the ${scope} scope`);
  return { id: g[0].id };
}

export interface Minted {
  id: string;
  value: string;
  name: string;
  notBefore: string;
  expires: string;
}

export async function mint(cf: Cf, kind: MintKind, acct: string, zone: string | null, now: number, run: string, attempt: string): Promise<Minted> {
  const name = tokenName(kind, run, attempt);
  const groups = await cf.rows<Group>(`/accounts/${acct}/tokens/permission_groups`);
  const spec = MINTS[kind];
  const policies: unknown[] = [{ effect: "allow", resources: { [`${SCOPE.account}.${acct}`]: "*" }, permission_groups: spec.account.map((n) => groupAt(groups, n, "account")) }];
  if (spec.zone.length) {
    if (!zone) throw new Error("a zone is needed for this token");
    policies.push({ effect: "allow", resources: { [`${SCOPE.zone}.${zone}`]: "*" }, permission_groups: spec.zone.map((n) => groupAt(groups, n, "zone")) });
  }
  const notBefore = whole(new Date(now - 60_000).toISOString());
  const expires = whole(new Date(now + (kind === "pi" ? PI_TTL_MS : MINT_TTL_MS)).toISOString());
  const made = await cf.post<{ id: string; value: string }>(`/accounts/${acct}/tokens`, { name, policies, not_before: notBefore, expires_on: expires });
  if (!made?.id || !/^[0-9a-f]{32}$/.test(made.id) || typeof made.value !== "string" || !made.value) throw new Error("Cloudflare made no token");
  return { id: made.id, value: made.value, name, notBefore, expires };
}

// A minted token, revoked by id. Only one this file minted (named "surface <kind> run ..."), so a wrong
// id can never revoke the owner's own token.
export async function revoke(cf: Cf, acct: string, id: string, kind?: MintKind): Promise<void> {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("not a token id");
  let t: { name?: string } | null = null;
  try {
    t = await cf.get(`/accounts/${acct}/tokens/${id}`);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return; // gone already (expired and cleaned, or revoked)
    throw e;
  }
  const ok = kind ? String(t?.name ?? "").startsWith(`surface ${kind} run `) : /^surface (deploy|pi) run /.test(String(t?.name ?? ""));
  if (!ok) throw new Error(`the token ${id} is not one the surface minted${kind ? ` for ${kind}` : ""}; not revoked`);
  await cf.del(`/accounts/${acct}/tokens/${id}`);
}

// The account's tokens with exactly this name (a run's), whatever their state.
export async function tokensNamed(cf: Cf, acct: string, name: string): Promise<{ id: string; name: string; status?: string }[]> {
  return (await cf.list<{ id: string; name: string; status?: string }>(`/accounts/${acct}/tokens`)).filter((t) => t.name === name);
}

// --- the Worker, after its deploy ----------------------------------------------------------------

export async function putSecret(cf: Cf, acct: string, name: string, value: string): Promise<void> {
  await cf.put(`/accounts/${acct}/workers/scripts/${WORKER}/secrets`, { name, text: value, type: "secret_text" });
}

// Round 1, follow-up 5: what the deployed Worker holds, checked against what it should: the key list
// exactly as surface/public-keys.txt gives it, the Access settings, the app's origin, the store's
// binding, and the three secrets by name (their values are never read: the API doesn't return them).
// Returns the problems (empty when right) and which secrets are still to be set.
export async function deployedProblems(
  cf: Cf,
  acct: string,
  want: { keys: string; team: string; aud: string; attachAud?: string; origin?: string },
): Promise<{ problems: string[]; missingSecrets: string[] }> {
  const settings = await cf.get<{ bindings?: { name: string; type: string; text?: string; class_name?: string }[] }>(
    `/accounts/${acct}/workers/scripts/${WORKER}/settings`,
  );
  const b = settings?.bindings ?? [];
  const text = (name: string) => b.find((x) => x.name === name && x.type === "plain_text")?.text;
  const problems: string[] = [];
  const deployed = text("SNAPSHOT_PUBLIC_KEYS");
  if (deployed !== want.keys) {
    const ids = (s: string | undefined) => (s ?? "").split(",").filter(Boolean).map((e) => e.split(":")[0] + (e.endsWith(":retired") ? " (retired)" : ""));
    problems.push(`the deployed SNAPSHOT_PUBLIC_KEYS is not surface/public-keys.txt's list (deployed: ${ids(deployed).join(", ") || "none"}; file: ${ids(want.keys).join(", ") || "none"})`);
  }
  if (text("ACCESS_TEAM_DOMAIN") !== want.team) problems.push("the deployed ACCESS_TEAM_DOMAIN is not the account's team domain");
  if (text("ACCESS_AUD") !== want.aud) problems.push("the deployed ACCESS_AUD is not the surface publish application's audience tag");
  if (want.attachAud !== undefined && text("ATTACH_AUD") !== want.attachAud) problems.push("the deployed ATTACH_AUD is not the surface attach application's audience tag");
  if (want.origin !== undefined && text("APP_ORIGIN") !== want.origin) problems.push("the deployed APP_ORIGIN is not https://<the app's hostname>");
  if (!b.some((x) => x.name === "STORE" && x.type === "durable_object_namespace" && x.class_name === "SnapshotStore")) problems.push("the STORE binding to SnapshotStore is missing");
  const missingSecrets = ["OWNER_EMAIL", "PUBLISHER_CLIENT_ID", "PUBLISHER_TOKEN"].filter((n) => !b.some((x) => x.name === n && x.type === "secret_text"));
  return { problems, missingSecrets };
}

// --- the attach step (round 1, fix 4; round 2, fix 5) -----------------------------------------------

type ServiceToken = { id: string; name: string; client_id: string; created_at?: string; updated_at?: string; expires_at?: string };

// The exporter's service token, found by the client id the Pi printed and checked against the Pi's
// token (fix 5): exactly one with that client id, named for the Pi token's run and attempt, made after
// the Pi token's not_before and before its expiry, and expiring when the Pi asked (a year after it was
// made, to the minute).
export async function exporterToken(cf: Cf, acct: string, clientId: string, piTokenId: string): Promise<ServiceToken> {
  if (!/^[0-9a-f]{32}\.access$/.test(clientId)) throw new Error("the exporter's client id is not one (32 hex digits, then .access)");
  if (!/^[0-9a-f]{32}$/.test(piTokenId)) throw new Error("the Pi token id is not a token id (pi.ts publisher printed it)");
  const pi = await cf.get<{ name?: string; not_before?: string; expires_on?: string }>(`/accounts/${acct}/tokens/${piTokenId}`);
  const wantName = exporterNameFor(String(pi?.name ?? ""));
  const from = Date.parse(String(pi?.not_before ?? ""));
  const to = Date.parse(String(pi?.expires_on ?? ""));
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error("the Pi token's not_before and expiry could not be read");
  const match = (await cf.list<ServiceToken>(`/accounts/${acct}/access/service_tokens`)).filter((t) => t.client_id === clientId);
  if (match.length !== 1) throw new Error(`${match.length} service tokens have that client id; there must be exactly one (run pi.ts publisher again)`);
  const t = match[0];
  if (t.name !== wantName) throw new Error(`the service token with that client id is not named ${wantName} (the Pi token's run and attempt)`);
  const made = Date.parse(String(t.created_at ?? ""));
  if (!Number.isFinite(made) || made < from || made > to) throw new Error("the service token was not made while the Pi token was valid");
  const expires = Date.parse(String(t.expires_at ?? ""));
  if (!Number.isFinite(expires) || Math.abs(expires - made - SERVICE_TOKEN_MS) > 120_000) throw new Error(`the service token doesn't expire ${SERVICE_TOKEN_DURATION} after it was made, as planned`);
  return t;
}

// The exporter's policy, read back: Service Auth naming exactly that one token, and only the publish
// application carries it (fix 5).
async function exporterPolicyReadBack(cf: Cf, acct: string, token: ServiceToken, log: Log): Promise<void> {
  const policies = await cf.list<Policy>(`/accounts/${acct}/access/policies`);
  const exporter = policies.filter((p) => p.name === EXPORTER_POLICY);
  if (exporter.length !== 1 || exporter[0].decision !== "non_identity" || !sameInclude(exporter[0].include ?? [], [{ service_token: { token_id: token.id } }]) || (exporter[0].exclude ?? []).length || (exporter[0].require ?? []).length)
    throw new Error(`the "${EXPORTER_POLICY}" policy did not read back as Service Auth for exactly that one token`);
  const apps = await cf.list<App>(`/accounts/${acct}/access/apps`);
  const carrying = apps.filter((a) => policiesOf(a).includes(exporter[0].id)).map((a) => a.name);
  if (JSON.stringify(carrying) !== JSON.stringify([PUBLISH_APP])) throw new Error(`the exporter's policy is on ${carrying.join(", ") || "no application"}, not on ${PUBLISH_APP} alone`);
  log(`Access policy "${EXPORTER_POLICY}": read back, Service Auth, exactly ${token.name}, on ${PUBLISH_APP} only`);
}

// How long a challenge waits for the Pi's prove (the Worker's own bound).
export const ATTACH_TTL_MS = WORKER_ATTACH_TTL_MS;
if (WORKER_ATTACH_PATH !== ATTACH_PATH) throw new Error("the attach path differs between the setup and the Worker");
// The attach run's own throwaway service token and its policy, named for the run.
export const consumerName = (run: string, attempt: string) => `surface attach-consumer run ${run} attempt ${attempt}`;

export async function deleteSecret(cf: Cf, acct: string, name: string): Promise<void> {
  try {
    await cf.del(`/accounts/${acct}/workers/scripts/${WORKER}/secrets/${name}`);
  } catch (e) {
    if (!(e instanceof CfError && e.status === 404)) throw e;
  }
}

// The candidate service token as Access holds it (review round 2 of pull request 97, item 3; review round
// 3, item 4): its client id, its secret's version, when its secret last changed, when it expires, and any
// grace period a rotation left for its previous secret. Read before the nonce is made and again after
// the receipt is consumed: every one of those fields must be there in both reads and equal (a rotation,
// a refresh, a new expiry or a new secret version refuses), and a grace period still running refuses, so
// the receipt can only have come from the one secret the token held throughout.
export type CandidateState = { client_id: string; client_secret_version: string; updated_at: string; expires_at: string; grace: string | null };
export const CANDIDATE_FIELDS = ["client_id", "client_secret_version", "updated_at", "expires_at", "grace"] as const;
export async function candidateState(cf: Cf, acct: string, id: string, now: number): Promise<CandidateState> {
  const t = await cf.get<Record<string, unknown>>(`/accounts/${acct}/access/service_tokens/${id}`);
  const text = (k: string) => (typeof t?.[k] === "string" && t[k] ? String(t[k]) : typeof t?.[k] === "number" && Number.isFinite(t[k]) ? String(t[k]) : "");
  const missing = ["client_id", "client_secret_version", "updated_at", "expires_at"].filter((k) => !text(k));
  if (missing.length) throw new Error(`the candidate service token's ${missing.join(", ")} could not be read; nothing is attached`);
  const updated = text("updated_at");
  const expires = text("expires_at");
  if (!Number.isFinite(Date.parse(updated)) || !Number.isFinite(Date.parse(expires))) throw new Error("the candidate service token's updated_at and expires_at could not be read; nothing is attached");
  const g = t?.previous_client_secret_expires_at;
  if (g !== undefined && g !== null && g !== "" && (typeof g !== "string" || !Number.isFinite(Date.parse(g)))) throw new Error("the candidate service token's previous-secret grace could not be read; nothing is attached");
  const grace = typeof g === "string" && g ? g : null;
  if (grace && Date.parse(grace) > now) throw new Error(`the candidate service token was rotated with a grace period for its previous secret, still running until ${grace}; nothing is attached (wait for it to end, or rotate without one)`);
  if (Date.parse(expires) <= now) throw new Error("the candidate service token has expired; nothing is attached");
  return { client_id: text("client_id"), client_secret_version: text("client_secret_version"), updated_at: updated, expires_at: expires, grace };
}
export function candidateChange(a: CandidateState, b: CandidateState): string | null {
  for (const k of CANDIDATE_FIELDS) if (a[k] !== b[k]) return `the candidate service token's ${k} changed during the attach (${a[k] ?? "none"} to ${b[k] ?? "none"})`;
  return null;
}

// The attach run's own throwaway service token (review round 3 of pull request 97, item 4): made for the
// shortest time that covers the attach's whole bound (the challenge's 30 minutes, then its close), not
// an hour. Its expiry is read back from the answer; a token that would outlive this is refused. The live
// self-test makes its own service token with the same duration first, so a duration Access won't take
// stops the deploy's gate by name before any attach.
export const THROWAWAY_TOKEN_MINUTES = 35;
export const THROWAWAY_TOKEN_DURATION = `${THROWAWAY_TOKEN_MINUTES}m`;
export function throwawayExpiryProblem(t: { expires_at?: unknown }, madeAt: number): string | null {
  const exp = Date.parse(String(t?.expires_at ?? ""));
  if (!Number.isFinite(exp)) return "its expiry could not be read";
  if (exp > madeAt + (THROWAWAY_TOKEN_MINUTES + 2) * 60_000) return `it expires at ${String(t.expires_at)}, later than ${THROWAWAY_TOKEN_DURATION} from now`;
  return null;
}

export interface AttachInput {
  host: string;
  team?: string;
  owner: string;
  clientId: string;
  piTokenId: string;
  run: string;
  attempt: string;
  piBoxKey: string;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  // The edge, as the job meets it (the consume side through Access, and the probes after).
  fetch: Fetch;
  // How often the run asks for the receipt while the Pi proves.
  pollMs?: number;
  record?: Record_;
  // Hides a value in the job's log (GitHub's add-mask); the tests pass their own.
  mask?: (value: string) => void;
  // The probes after the attach: Access and workers.dev, the full set.
  probe: (r: SetupResult) => Promise<string[]>;
  // The run's record outside the runner (review round 3 of pull request 97, item 7): each created id and
  // each prior Access value written there before the next Cloudflare write; the earlier records read
  // first, and a policy beyond the attach application's recorded baseline refuses the run.
  outside: OutsideRecord;
}

// The attach run (fix 5; review round 1 of pull request 97, item 3; review round 2, item 3), one job run,
// after the Pi has made the exporter's service token (pi.ts publisher printed its client id), with the
// setup token, in a job that installs nothing. The trusted job holds the owner's setup token, which can
// edit Access, tokens and scripts: it is inside the trust boundary, and nothing here guards against it.
// The possession proof guards against attaching a stale, wrong or leaked candidate.
// 1. the account's inventory, the baseline; the candidate found by its client id and checked against
//    the Pi's token (exporterToken), and its state read (candidateState: no grace period running);
// 2. the setup (each existing object it changes recorded with its prior value), and the exporter's
//    Service Auth policy, exactly the candidate, on the publish application only, read back;
// 3. a random 256-bit nonce and a random challenge id made here, the nonce kept only in this process;
// 4. the run's own throwaway service token (its secret only in this process, masked) on a Service Auth
//    policy of its own, added to the attach application alone (its prior value recorded first): the
//    publish application's policies never change during the attach;
// 5. the challenge opened in the Durable Object through that application as the throwaway token (the
//    nonce's hash, the candidate's client id, the creation time and the expiry): no Worker secret or
//    variable changes, so the live Worker version stays the same;
// 6. the run waits while Cain runs pi.ts prove on the Pi (it prints the same challenge id), then
//    consumes the receipt for its own nonce and challenge id; the candidate's state read again and
//    compared (a rotation or any change refuses);
// 7. only then the Worker's PUBLISHER_CLIENT_ID and PUBLISHER_TOKEN set (the publisher value sealed to
//    the Pi's box key), older exporter tokens deleted;
// and whatever happened: the challenge closed, the attach application restored to its recorded value
// and read back, the throwaway policy and token deleted and read back gone; on a failure each other
// changed object restored and read back, and the account compared with the baseline ("incomplete
// containment" by name on any difference); then Access read back and the full probe set run.
export async function attachRun(owner: Cf, o: AttachInput, log: Log): Promise<{ sealed: string; result: SetupResult; challenge: string }> {
  const { outsideRecorder, fenced, attachBaselineProblem } = await import("./record");
  const out = outsideRecorder(o.outside, { job: "attach", run: o.run, attempt: o.attempt });
  try {
    return await attachWhole(fenced(owner, out.flush), o, log, out, attachBaselineProblem);
  } finally {
    await out.flush();
  }
}

async function attachWhole(
  cf: Cf,
  o: AttachInput,
  log: Log,
  out: { created: (c: Created) => void; changed: (cs: Changed[]) => void; baseline: (ids: string[]) => void },
  attachBaselineProblem: (cf: Cf, acct: string, earlier: Awaited<ReturnType<OutsideRecord["earlier"]>>) => Promise<string | null>,
): Promise<{ sealed: string; result: SetupResult; challenge: string }> {
  const { inventory, differences } = await import("./inventory");
  const rec = o.record ?? (() => {});
  const made: Created[] = [];
  const record: Record_ = (c) => {
    made.push(c);
    out.created(c);
    rec(c);
  };
  const acct = await accountId(cf);
  const zone = await zoneOf(cf, acct, o.host);
  const baseline = await inventory(cf, acct, zone.id, consumerName(o.run, o.attempt));
  const stale = await attachBaselineProblem(cf, acct, await o.outside.earlier());
  if (stale) throw new Error(stale);
  const token = await exporterToken(cf, acct, o.clientId, o.piTokenId);
  const first = await candidateState(cf, acct, token.id, o.now());
  const changes = changeList();
  const result = await setup(cf, o.host, o.team, o.owner, log, {
    exporterTokenId: token.id,
    wait: o.wait,
    record,
    change: (c) => {
      changes.add(c);
      out.changed(changes.list);
    },
  });
  await exporterPolicyReadBack(cf, acct, token, log);
  // The attach application's policies as the setup left them: the baseline the next run holds it to.
  const attachNow = (await cf.list<App>(`/accounts/${acct}/access/apps`)).find((a) => a.name === ATTACH_APP);
  out.baseline(attachNow ? policiesOf(attachNow) : []);
  const nonce = randomBytes(32).toString("hex");
  const hash = createHash("sha256").update(nonce).digest("hex");
  const challenge = randomBytes(16).toString("hex");
  const name = consumerName(o.run, o.attempt);
  let consumer: { id: string; client_id: string; client_secret: string } | null = null;
  let consumerPolicy: string | null = null;
  let attachPrior: Changed | null = null;
  let opened = false;
  let sealed = "";
  let failure: unknown = null;
  const cleanupProblems: string[] = [];
  const consumeSide = (body: Record<string, unknown>) =>
    o.fetch(`https://${o.host}${ATTACH_PATH}`, {
      method: "POST",
      redirect: "manual",
      headers: { "CF-Access-Client-Id": consumer!.client_id, "CF-Access-Client-Secret": consumer!.client_secret, "content-type": "application/json", "user-agent": "surface-attach" },
      body: JSON.stringify(body),
    });
  const answer = async (res: Response) => ((await res.json().catch(() => null)) as Record<string, unknown> | null) ?? {};
  try {
    const askedAt = o.now();
    const made_ = await cf.post<{ id?: string; client_id?: string; client_secret?: string; expires_at?: string }>(`/accounts/${acct}/access/service_tokens`, { name, duration: THROWAWAY_TOKEN_DURATION });
    if (!made_?.id || !made_.client_id || !made_.client_secret) throw new Error("Cloudflare made no service token for the attach run");
    consumer = { id: made_.id, client_id: made_.client_id, client_secret: made_.client_secret };
    (o.mask ?? mask)(consumer.client_secret);
    record({ kind: "access service token", id: consumer.id, name, lasting: false });
    const tooLong = throwawayExpiryProblem(made_, askedAt);
    if (tooLong) throw new Error(`the attach run's own service token: ${tooLong}; nothing is attached`);
    consumerPolicy = await ensurePolicy(cf, acct, name, "non_identity", [{ service_token: { token_id: consumer.id } }], log, record, false);
    const attachApp = (await cf.list<App>(`/accounts/${acct}/access/apps`)).filter((a) => a.name === ATTACH_APP);
    if (attachApp.length !== 1) throw new Error(`${attachApp.length} Access applications named ${ATTACH_APP}; there must be exactly one`);
    // Review round 3, item 4: before the challenge opens, the attach application holds exactly its
    // baseline policy set (the owner's policy alone, as the setup made it); anything else refuses.
    const ownerId = (await cf.list<Policy>(`/accounts/${acct}/access/policies`)).filter((p) => p.name === OWNER_POLICY).map((p) => p.id);
    if (ownerId.length !== 1 || JSON.stringify(policiesOf(attachApp[0])) !== JSON.stringify(ownerId))
      throw new Error(`the ${ATTACH_APP} application holds ${JSON.stringify(policiesOf(attachApp[0]))}, not exactly its baseline (the "${OWNER_POLICY}" policy alone); nothing is opened`);
    const policies = [...ownerId, consumerPolicy];
    const body = { ...attachApp[0], policies: policies.map((id, i) => ({ id, precedence: i + 1 })) };
    attachPrior = { kind: "access app", id: attachApp[0].id, name: ATTACH_APP, prior: plainOf(attachApp[0]), wrote: plainOf(body) };
    out.changed([...changes.list, attachPrior]);
    await cf.put(`/accounts/${acct}/access/apps/${attachApp[0].id}`, body);
    const back = await cf.get<App>(`/accounts/${acct}/access/apps/${attachApp[0].id}`);
    if (JSON.stringify(policiesOf(back)) !== JSON.stringify(policies)) throw new Error(`the ${ATTACH_APP} application did not read back with the run's own policy`);
    log(`the run's own throwaway service token and its Service Auth policy: on ${ATTACH_APP} only (${PUBLISH_APP} unchanged)`);
    // Open the challenge as the throwaway token, once Access lets it through (its policy may take a while).
    const created = o.now();
    const expires = created + ATTACH_TTL_MS;
    while (!opened) {
      if (o.now() >= expires) throw new Error("Access did not let the attach run's own token through to open the challenge in time; nothing is attached");
      let res: Response | null = null;
      try {
        res = await consumeSide({ op: "open", id: challenge, hash, client_id: o.clientId, created: o.now(), expires });
      } catch {}
      const b = res ? await answer(res) : {};
      if (res?.status === 200 && b.opened === true && b.challenge === challenge) opened = true;
      else if (res && (res.status === 400 || res.status === 409)) throw new Error(`the Worker refused to open the challenge (${res.status}: ${String(b.error ?? "")}); nothing is attached`);
      else await o.wait(o.pollMs ?? 15_000);
    }
    log(`the attach is waiting (until ${new Date(expires).toISOString()}), challenge ${challenge}: run pi.ts prove on the Pi now; it prints this challenge id`);
    let done: Record<string, unknown> | null = null;
    while (!done) {
      if (o.now() >= expires) throw new Error("the Pi did not prove within the attach's time (pi.ts prove was not run, or Access refused it); nothing is attached. Run the attach again");
      let res: Response | null = null;
      try {
        res = await consumeSide({ op: "consume", id: challenge, nonce });
      } catch {}
      const b = res ? await answer(res) : {};
      if (res?.status === 200 && b.consumed === true) done = b;
      else if (res && (res.status === 403 || res.status === 409 || res.status === 410 || res.status === 400)) throw new Error(`the Worker refused to complete the attach (${res.status}: ${String(b.error ?? "")}); nothing is attached`);
      else await o.wait(o.pollMs ?? 15_000);
    }
    if (done.client_id !== o.clientId) throw new Error("the receipt is for another service token; nothing is attached");
    if (done.challenge !== challenge) throw new Error("the receipt is for another challenge; nothing is attached");
    const second = await candidateState(cf, acct, token.id, o.now());
    const moved = candidateChange(first, second);
    if (moved) throw new Error(`${moved}; nothing is attached`);
    log(`the receipt: consumed for this run's nonce and challenge ${challenge} (the Pi passed Access as the candidate's service token, unchanged throughout)`);
    const publisherValue = randomBytes(32).toString("base64url");
    await putSecret(cf, acct, "PUBLISHER_CLIENT_ID", o.clientId);
    await putSecret(cf, acct, "PUBLISHER_TOKEN", publisherValue);
    log("the Worker's PUBLISHER_CLIENT_ID and PUBLISHER_TOKEN: set (not shown)");
    sealed = JSON.stringify(
      seal(o.piBoxKey, JSON.stringify({ v: 2, kind: BOX_KINDS.publisher, client_id: o.clientId, host: o.host, publisher: publisherValue, expires: whole(new Date(o.now() + 24 * 3_600_000).toISOString()) })),
    );
    for (const old of (await cf.list<ServiceToken>(`/accounts/${acct}/access/service_tokens`)).filter((t) => (t.name === SERVICE_TOKEN || isExporterTokenName(t.name)) && t.id !== token.id)) {
      await cf.del(`/accounts/${acct}/access/service_tokens/${old.id}`);
      log("an older exporter service token: deleted");
    }
  } catch (e) {
    failure = e;
  } finally {
    if (opened && consumer) {
      const res = await consumeSide({ op: "close", id: challenge }).catch(() => null);
      if (res?.status !== 200) log(`the challenge could not be closed (${res?.status ?? "no answer"}); it expires on its own at the latest 30 minutes after it opened`);
    }
    if (attachPrior) cleanupProblems.push(...(await restoreChanged(cf, acct, [attachPrior], log)));
    if (consumerPolicy) {
      await cf.del(`/accounts/${acct}/access/policies/${consumerPolicy}`).catch((e) => {
        if (!(e instanceof CfError && e.status === 404)) cleanupProblems.push(`the run's own policy could not be deleted (${e instanceof Error ? e.message : String(e)})`);
      });
      if (await cf.exists(`/accounts/${acct}/access/policies/${consumerPolicy}`)) cleanupProblems.push(`the run's own policy ${consumerPolicy} did not read back gone`);
    }
    if (consumer) {
      await cf.del(`/accounts/${acct}/access/service_tokens/${consumer.id}`).catch((e) => {
        if (!(e instanceof CfError && e.status === 404)) cleanupProblems.push(`the run's own service token could not be deleted (${e instanceof Error ? e.message : String(e)})`);
      });
      if ((await cf.list<{ id: string }>(`/accounts/${acct}/access/service_tokens`)).some((t) => t.id === consumer!.id)) cleanupProblems.push(`the run's own service token ${consumer.id} did not read back gone`);
    }
    if (!cleanupProblems.length) log("the challenge closed; the attach application restored and read back; the run's own policy and service token deleted and read back gone");
  }
  const problems = [...cleanupProblems];
  if (failure) {
    // Item 5: each other changed object restored and read back, then the account compared with the
    // baseline (what this run made and meant to last, like a first exporter policy, aside).
    problems.push(...(await restoreChanged(cf, acct, changes.list, log)));
    // Review round 3, item 4: the policy that admits the candidate's prove is the "surface exporter"
    // Service Auth policy on the publish application, naming exactly the candidate. Once the publish
    // application is restored (it no longer carries it), a policy this run made for it is deleted and read
    // back gone; one that was there before was restored to its prior value above.
    for (const c of made.filter((x) => x.kind === "access policy" && x.name === EXPORTER_POLICY)) {
      if (problems.length) break;
      try {
        await cf.del(`/accounts/${acct}/access/policies/${c.id}`).catch((e) => {
          if (!(e instanceof CfError && e.status === 404)) throw e;
        });
        if (await cf.exists(`/accounts/${acct}/access/policies/${c.id}`)) throw new Error("it is still there");
        log(`the policy that admitted the candidate's prove ("${EXPORTER_POLICY}", made by this run): deleted and read back gone`);
      } catch (e) {
        problems.push(`the "${EXPORTER_POLICY}" policy this run made (${c.id}) could not be shown deleted: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const after = await inventory(cf, acct, zone.id, consumerName(o.run, o.attempt));
    const mine = new Set(made.filter((c) => c.lasting && !(c.kind === "access policy" && c.name === EXPORTER_POLICY)).map((c) => `${c.kind} ${c.id}`));
    const diff = differences(baseline, after, { host: o.host, pages: result.pages, owner: o.owner, deployments: [] }).filter((d) => ![...mine].some((k) => d.startsWith(`${k}:`)));
    diff.push(...[...changes.list, ...(attachPrior ? [attachPrior] : [])].filter((c) => after[`${c.kind} ${c.id}`] !== baseline[`${c.kind} ${c.id}`]).map((c) => `${c.kind} ${c.name} (${c.id}) is not as it was before the run`));
    if (problems.length || diff.length) throw new Error(`INCOMPLETE CONTAINMENT: ${[...problems, ...new Set(diff)].join("; ")}; the attach failed first: ${failure instanceof Error ? failure.message : String(failure)}`);
  }
  problems.push(...(await protectionProblems(cf, acct, { host: o.host, pages: result.pages, owner: o.owner, zone: result.zoneId, auds: result.auds, workerMayBeAbsent: false })));
  problems.push(...(await o.probe(result)));
  if (failure) throw failure instanceof Error && problems.length ? new Error(`${failure.message}; and after it: ${problems.join("; ")}`) : failure;
  if (problems.length) throw new Error(`Access or workers.dev read back wrong after the attach: ${problems.join("; ")}`);
  return { sealed, result, challenge };
}

// --- the command line (the attach job, and checks by hand) ---------------------------------------------

export const env = (k: string) => (process.env[k] ?? "").trim();
export function need(k: string): string {
  const v = env(k);
  if (!v) throw new Error(`${k} is not set`);
  return v;
}
// A line for a later job (GITHUB_OUTPUT). Values are one line.
export function ghOutput(name: string, value: string) {
  if (/[\r\n]/.test(value)) throw new Error(`${name}: not one line`);
  const file = env("GITHUB_OUTPUT");
  if (!file) throw new Error("GITHUB_OUTPUT is not set (run this in a workflow)");
  appendFileSync(file, `${name}=${value}\n`);
}
// Hidden in the job's log from here on (GitHub's own masking command; the line itself is never shown).
export const mask = (value: string) => process.stdout.write(`::add-mask::${value}\n`);
// A one-way stand-in for a value an inventory must not hold (an email in a policy): its sha256.
export const digestOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v ?? null)).digest("hex");

export async function cli(args: string[]): Promise<number> {
  const [cmd, out] = args;
  const cf = cloudflare(need("CLOUDFLARE_SETUP_TOKEN"));
  const log: Log = (l) => console.log(l);
  const owner = () => ownerEmailOf(process.env.SURFACE_OWNER_EMAIL);
  if (cmd === "verify") {
    const host = need("SURFACE_HOSTNAME");
    const acct = await accountId(cf);
    const zone = await zoneOf(cf, acct, host);
    const project = await cf.get<{ subdomain: string }>(`/accounts/${acct}/pages/projects/${PROJECT}`);
    const problems = await protectionProblems(cf, acct, { host, pages: project.subdomain, owner: owner(), zone: zone.id, workerMayBeAbsent: args.includes("--before-deploy") });
    for (const p of problems) console.error(`verify: ${p}`);
    if (problems.length) return 1;
    console.log("verify: the three Access applications cover every host as made, the CNAME is proxied to the project, and the Worker has workers.dev and previews off");
    return 0;
  }
  if (cmd === "attach") {
    if (!out) throw new Error("attach needs the sealed publisher box's output file");
    const piToken = env("SURFACE_PI_TOKEN_ID");
    if (!/^[0-9a-f]{32}$/.test(piToken)) throw new Error("SURFACE_PI_TOKEN_ID is not a token id (pi.ts publisher printed it)");
    let acct = "";
    const { probeSet } = await import("./smoke");
    const { githubRecord } = await import("./record");
    const fetchFn: Fetch = (u, i) => fetch(u, i);
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    try {
      acct = await accountId(cf);
      const { sealed } = await attachRun(
        cf,
        {
          host: need("SURFACE_HOSTNAME"),
          team: env("SURFACE_TEAM") || undefined,
          owner: owner(),
          clientId: need("SURFACE_EXPORTER_CLIENT_ID"),
          piTokenId: piToken,
          run: need("GITHUB_RUN_ID"),
          attempt: need("GITHUB_RUN_ATTEMPT"),
          piBoxKey: need("SURFACE_PI_BOX_KEY"),
          now: () => Date.now(),
          wait,
          fetch: fetchFn,
          probe: (r) => probeSet(cf, r, fetchFn, log, { wait, retries: 6 }),
          outside: githubRecord({ api: env("GITHUB_API_URL") || undefined, repo: need("GITHUB_REPOSITORY"), token: need("GITHUB_TOKEN"), sha: need("GITHUB_SHA"), job: "attach", run: need("GITHUB_RUN_ID"), attempt: need("GITHUB_RUN_ATTEMPT"), fetch: fetchFn }),
        },
        log,
      );
      writeFileSync(out, sealed + "\n");
      console.log("attach: the Pi's receipt consumed for this run's nonce and challenge, the Worker's publisher secrets set, the publisher value sealed to the Pi, Access and workers.dev probed");
    } finally {
      if (acct) {
        await revoke(cf, acct, piToken, "pi");
        console.log("attach: the Pi's token is revoked");
      }
    }
    return 0;
  }
  console.error("usage: bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/setup.ts verify [--before-deploy] | attach <out file>");
  return 2;
}

if (import.meta.main) {
  cli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`setup: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}

export const HERE = import.meta.dir;
export const KEYS_FILE = join(import.meta.dir, "..", "public-keys.txt");
export const readText = (p: string) => readFileSync(p, "utf8");

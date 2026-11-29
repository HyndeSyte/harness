// The surface's Cloudflare setup, scripted and idempotent (surface/README.md, Deploy). It replaces the
// checklist's hand steps 1 and 2: the Pages project and its custom hostname, the DNS record, the Zero
// Trust team and its one-time PIN login, the one Access application covering the custom hostname, the
// Pages host and its previews, and the owner's Allow policy. Each step reads what is there first and
// changes only what differs, so a second run changes nothing. It refuses, naming the thing, rather than
// overwrite anything it didn't make (a DNS record pointing elsewhere, a second application on the host).
//
// It runs only in jobs that install nothing (round 1, fix 1): the surface workflow's mint job, its
// cleanup job and its attach job, with the one account-owned token the owner made
// (CLOUDFLARE_SETUP_TOKEN, in the protected surface-cloudflare environment). No npm code ever runs
// beside that token. The mint job mints the deploy's narrow tokens through the account's own token API
// (POST /accounts/<id>/tokens, so every token stays in that one account) and hands them to the deploy
// job only sealed to the deploy job's key (box.ts). Before anything is minted it reads Access back and
// fails closed on any mismatch (protectionProblems, fix 3). The exporter's service token is made on the
// Pi (pi.ts), where its secret lives.
//
// Run: bun --no-install surface/deploy/setup.ts setup | verify | mint deploy | mint pi <out file> |
//      revoke | owner-secret | check-deployed | attach <out file>
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { cloudflare, CfError, type Cf } from "./cloudflare";
import { seal } from "./box";

export const PROJECT = "surface";
export const WORKER = "surface-snapshot";
export const APP_NAME = "surface";
export const OWNER_POLICY = "surface owner";
export const EXPORTER_POLICY = "surface exporter";
export const SERVICE_TOKEN = "surface-exporter";
export const SESSION = "720h";
// The Worker's routes on the app's own hostname (fix 8): one pattern per path, each ending in * so a
// query string still reaches the Worker, which enforces the exact paths itself (anything else is 404).
export const ROUTE_PATTERNS = ["/snapshot*"] as const;
// How long a minted token lives: the deploy's for the hour, the Pi's for 15 minutes (fix 4).
export const MINT_TTL_MS = 60 * 60_000;
export const PI_TTL_MS = 15 * 60_000;
// What every box this file seals says it is, so one kind is never taken for another.
export const BOX_KINDS = { deploy: "surface deploy tokens", pi: "surface pi token", publisher: "surface publisher value" } as const;

export type Log = (line: string) => void;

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

// --- Pages --------------------------------------------------------------------------------------

export async function ensurePages(cf: Cf, acct: string, log: Log): Promise<{ subdomain: string }> {
  const path = `/accounts/${acct}/pages/projects/${PROJECT}`;
  let project: { name: string; subdomain: string; source?: unknown; production_branch?: string } | null = null;
  if (await cf.exists(path)) project = await cf.get(path);
  if (!project) {
    // Direct Upload: no Git source, so Cloudflare never builds it; CI uploads its checked build.
    project = await cf.post(`/accounts/${acct}/pages/projects`, { name: PROJECT, production_branch: "main" });
    log(`Pages project ${PROJECT}: created (Direct Upload)`);
  } else log(`Pages project ${PROJECT}: there`);
  if (project!.source) throw new Error(`the Pages project ${PROJECT} has a Git connection; it must be Direct Upload (CI uploads its checked build)`);
  if (!project!.subdomain || !/^[a-z0-9-]+\.pages\.dev$/.test(project!.subdomain)) throw new Error(`the Pages project ${PROJECT} has no pages.dev subdomain`);
  return { subdomain: project!.subdomain };
}

export async function ensurePagesDomain(cf: Cf, acct: string, host: string, log: Log): Promise<void> {
  const domains = await cf.rows<{ name: string }>(`/accounts/${acct}/pages/projects/${PROJECT}/domains`);
  if (domains.some((d) => d.name === host)) return log(`Pages custom hostname ${host}: there`);
  await cf.post(`/accounts/${acct}/pages/projects/${PROJECT}/domains`, { name: host });
  log(`Pages custom hostname ${host}: added`);
}

type DnsRecord = { id: string; type: string; name: string; content: string; proxied?: boolean };
const sameName = (a: string, b: string) => a.toLowerCase().replace(/\.$/, "") === b.toLowerCase().replace(/\.$/, "");

// What the hostname's records say: "none", "ok" (exactly one proxied CNAME to the project's pages.dev
// host, whoever made it: the setup, or Pages itself when it added the custom domain, fix 7), or the
// problem.
export function dnsVerdict(records: DnsRecord[], host: string, target: string): "none" | "ok" | string {
  const mine = records.filter((r) => sameName(r.name, host));
  if (!mine.length) return "none";
  if (mine.length === 1 && mine[0].type === "CNAME" && sameName(mine[0].content, target)) {
    if (mine[0].proxied !== true) return `DNS ${host} is a CNAME to ${target} that is not proxied; turn the proxy on for it (orange cloud), then run the setup again`;
    return "ok";
  }
  return `DNS ${host} already has a record that is not a proxied CNAME to ${target}; remove or fix it by hand, then run the setup again`;
}

// The hostname's DNS record: a proxied CNAME to the project's pages.dev name. One that points elsewhere
// is refused, never changed. When the record appears between the read and the write (Pages making its
// own), the write's refusal is read again and a CNAME to the project is taken as there.
export async function ensureDns(cf: Cf, zone: string, host: string, target: string, log: Log): Promise<void> {
  const read = () => cf.rows<DnsRecord>(`/zones/${zone}/dns_records?name=${encodeURIComponent(host)}`);
  const v = dnsVerdict(await read(), host, target);
  if (v === "ok") return log(`DNS ${host}: there`);
  if (v !== "none") throw new Error(v);
  try {
    await cf.post(`/zones/${zone}/dns_records`, { type: "CNAME", name: host, content: target, proxied: true, ttl: 1, comment: "surface: the app (Pages)" });
  } catch (e) {
    const again = dnsVerdict(await read(), host, target);
    if (again === "ok") return log(`DNS ${host}: there (made meanwhile, a CNAME to ${target})`);
    if (again !== "none") throw new Error(again);
    throw e;
  }
  log(`DNS ${host}: CNAME to ${target}, proxied, created`);
}

// --- Zero Trust ---------------------------------------------------------------------------------

// The team domain (https://<team>.cloudflareaccess.com). Made when the account has none yet, with the
// team name SURFACE_TEAM or a default from the account id.
export async function ensureOrg(cf: Cf, acct: string, team: string | undefined, log: Log): Promise<string> {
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
  } else log(`Zero Trust team: there`);
  return teamOf(org);
}
export function teamOf(org: { auth_domain?: unknown } | null): string {
  const d = String(org?.auth_domain ?? "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(d)) throw new Error("the Zero Trust team's domain could not be read");
  return `https://${d}`;
}

export async function ensureOtp(cf: Cf, acct: string, log: Log): Promise<string> {
  const idps = await cf.rows<{ id: string; type: string }>(`/accounts/${acct}/access/identity_providers`);
  const otp = idps.find((i) => i.type === "onetimepin");
  if (otp) {
    log("Access login: one-time PIN there");
    return otp.id;
  }
  const made = await cf.post<{ id: string }>(`/accounts/${acct}/access/identity_providers`, { name: "One-time PIN", type: "onetimepin", config: {} });
  log("Access login: one-time PIN added");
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
export async function ensurePolicy(cf: Cf, acct: string, name: string, decision: "allow" | "non_identity", include: Include[], log: Log): Promise<string> {
  const all = await cf.list<Policy>(`/accounts/${acct}/access/policies`);
  const named = all.filter((p) => p.name === name);
  if (named.length > 1) throw new Error(`more than one Access policy is named "${name}"; remove the extra by hand`);
  const body = { name, decision, include, exclude: [], require: [], session_duration: SESSION };
  if (!named.length) {
    const made = await cf.post<{ id: string }>(`/accounts/${acct}/access/policies`, body);
    log(`Access policy "${name}": made`);
    return made.id;
  }
  const p = named[0];
  if (p.decision !== decision || !sameInclude(p.include ?? [], include) || (p.exclude ?? []).length || (p.require ?? []).length) {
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

// What the one Access application must be: self-hosted, one audience for the custom hostname whole (the
// Worker's routes included), the Pages production host and its previews; one-time PIN only, straight to
// it; 30-day sessions; the given policies in order.
export function wantedApp(host: string, pages: string, idp: string, policies: string[]) {
  return {
    name: APP_NAME,
    type: "self_hosted",
    domain: host,
    destinations: coveredHosts(host, pages).map((uri) => ({ type: "public", uri })),
    session_duration: SESSION,
    allowed_idps: [idp],
    auto_redirect_to_identity: true,
    app_launcher_visible: false,
    policies: policies.map((id, i) => ({ id, precedence: i + 1 })),
  };
}
export const coveredHosts = (host: string, pages: string) => [host, pages, `*.${pages}`];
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
export function appDiffers(a: App, want: ReturnType<typeof wantedApp>): string[] {
  const out: string[] = [];
  if (a.type !== want.type) out.push("type");
  if (JSON.stringify(destinationsOf(a)) !== JSON.stringify(want.destinations.map((d) => d.uri).slice().sort())) out.push("destinations");
  if (a.session_duration !== want.session_duration) out.push("session");
  if (JSON.stringify(a.allowed_idps ?? []) !== JSON.stringify(want.allowed_idps)) out.push("logins");
  if (a.auto_redirect_to_identity !== true) out.push("redirect");
  if (a.app_launcher_visible !== false) out.push("launcher");
  const pol = (a.policies ?? []).slice().sort((x, y) => (x.precedence ?? 0) - (y.precedence ?? 0)).map((p) => p.id);
  if (JSON.stringify(pol) !== JSON.stringify(want.policies.map((p) => p.id))) out.push("policies");
  return out;
}

// The application, by name. Another application whose destinations touch these hosts is refused (a
// second one could carry a looser policy).
export async function ensureApp(cf: Cf, acct: string, want: ReturnType<typeof wantedApp>, log: Log): Promise<{ id: string; aud: string }> {
  const apps = await cf.list<App>(`/accounts/${acct}/access/apps`);
  const hosts = new Set(want.destinations.map((d) => d.uri));
  const others = apps.filter((a) => a.name !== APP_NAME && destinationsOf(a).some((d) => touches(d, [...hosts])));
  if (others.length) throw new Error(`another Access application covers the surface's hosts (${others.map((a) => a.name).join(", ")}); remove it by hand`);
  const named = apps.filter((a) => a.name === APP_NAME);
  if (named.length > 1) throw new Error(`more than one Access application is named ${APP_NAME}; remove the extra by hand`);
  if (!named.length) {
    const made = await cf.post<App>(`/accounts/${acct}/access/apps`, want);
    log(`Access application ${APP_NAME}: made`);
    return { id: made.id, aud: made.aud };
  }
  const diff = appDiffers(named[0], want);
  if (diff.length) {
    const set = await cf.put<App>(`/accounts/${acct}/access/apps/${named[0].id}`, want);
    log(`Access application ${APP_NAME}: set (${diff.join(", ")})`);
    return { id: set.id ?? named[0].id, aud: set.aud ?? named[0].aud };
  }
  log(`Access application ${APP_NAME}: there`);
  return { id: named[0].id, aud: named[0].aud };
}

export interface SetupResult {
  accountId: string;
  zoneId: string;
  teamDomain: string;
  aud: string;
  pages: string;
  appId: string;
}

// The whole setup, in order: Access first, so no host answers before it is behind Access (the Pages
// project's hosts exist from the project's creation; nothing is deployed to it until the deploy job).
// The exporter's policy is the attach step's (fix 4): given its token id, the setup makes the policy
// exactly that token and attaches it second; without, a policy already there stays attached as it is
// (and protectionProblems checks it).
export async function setup(cf: Cf, host: string, team: string | undefined, owner: string, log: Log, exporterTokenId?: string): Promise<SetupResult> {
  const bad = hostnameProblem(host);
  if (bad) throw new Error(bad);
  const acct = await accountId(cf);
  const zone = await zoneOf(cf, acct, host);
  const teamDomain = await ensureOrg(cf, acct, team, log);
  const idp = await ensureOtp(cf, acct, log);
  const ownerPolicy = await ensurePolicy(cf, acct, OWNER_POLICY, "allow", [{ email: { email: owner } }], log);
  const policies = [ownerPolicy];
  const exporter = exporterTokenId
    ? await ensurePolicy(cf, acct, EXPORTER_POLICY, "non_identity", [{ service_token: { token_id: exporterTokenId } }], log)
    : await exporterPolicyId(cf, acct);
  if (exporter) policies.push(exporter);
  else log("Access policy for the exporter: none yet (the attach step makes it once the Pi has made its service token)");
  const { subdomain } = await ensurePages(cf, acct, log);
  const app = await ensureApp(cf, acct, wantedApp(host, subdomain, idp, policies), log);
  await ensurePagesDomain(cf, acct, host, log);
  await ensureDns(cf, zone.id, host, subdomain, log);
  return { accountId: acct, zoneId: zone.id, teamDomain, aud: app.aud, pages: subdomain, appId: app.id };
}

// --- reading protection back (fix 3) --------------------------------------------------------------

// Everything that keeps the surface behind Access, read back from the API: the one application named
// surface, covering exactly the custom hostname, the pages.dev host and its previews, one-time PIN only,
// 30-day sessions, this audience; no other application touching those hosts; its policies exactly the
// owner's (Allow, exactly the owner's email) and, once there, the exporter's (Service Auth, exactly one
// surface-exporter service token), nothing else; the Pages project Direct Upload; and the Worker with
// workers.dev and previews off. Any answer it can't read is a problem too. The mint job runs it before
// it mints anything (so nothing is uploaded or deployed unless it passes), and the cleanup job again
// after the deploy. workerMayBeAbsent: before the first deploy there is no Worker to read, which is
// safe (nothing is served); after a deploy it must be there.
export async function protectionProblems(
  cf: Cf,
  acct: string,
  want: { host: string; pages: string; owner: string; aud?: string; workerMayBeAbsent: boolean },
): Promise<string[]> {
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
  if (!apps) return problems;
  const mine = apps.filter((a) => a.name === APP_NAME);
  if (mine.length !== 1) return [...problems, `${mine.length} Access applications named ${APP_NAME}; there must be exactly one`];
  const app = mine[0];
  if (app.type !== "self_hosted") problems.push("the Access application is not self-hosted");
  if (JSON.stringify(destinationsOf(app)) !== JSON.stringify(hosts.slice().sort()))
    problems.push("the Access application doesn't cover exactly the custom hostname, the Pages host and its previews");
  if (app.session_duration !== SESSION) problems.push(`the Access application's session is not ${SESSION}`);
  if (typeof app.aud !== "string" || !app.aud) problems.push("the Access application has no audience tag");
  else if (want.aud !== undefined && app.aud !== want.aud) problems.push("the Access application's audience tag is not the one the setup read");
  const idps = await read("the Access logins", () => cf.rows<{ id: string; type: string }>(`/accounts/${acct}/access/identity_providers`));
  if (idps) {
    const otp = idps.filter((i) => i.type === "onetimepin").map((i) => i.id);
    if ((app.allowed_idps ?? []).length !== 1 || !otp.includes(app.allowed_idps![0])) problems.push("the Access application allows a login other than the one-time PIN");
  }
  for (const other of apps.filter((a) => a !== app))
    if (destinationsOf(other).some((d) => touches(d, hosts))) problems.push(`another Access application (${other.name}) covers a surface host`);
  // Its policies: the owner's first, then (once there) the exporter's; nothing else.
  const attached = (app.policies ?? []).slice().sort((a, b) => (a.precedence ?? 0) - (b.precedence ?? 0));
  const all = await read("the Access policies", () => cf.list<Policy>(`/accounts/${acct}/access/policies`));
  if (all) {
    const byId = new Map(all.map((p) => [p.id, p]));
    const names = attached.map((p) => byId.get(p.id)?.name ?? "an unknown policy");
    if (!(names.length === 1 && names[0] === OWNER_POLICY) && !(names.length === 2 && names[0] === OWNER_POLICY && names[1] === EXPORTER_POLICY))
      problems.push(`the Access application's policies are not exactly "${OWNER_POLICY}" (then "${EXPORTER_POLICY}"): ${names.join(", ") || "none"}`);
    const plain = (p: Policy) => !(p.exclude ?? []).length && !(p.require ?? []).length;
    const ownerP = attached.map((p) => byId.get(p.id)).find((p) => p?.name === OWNER_POLICY);
    if (ownerP && (ownerP.decision !== "allow" || !sameInclude(ownerP.include ?? [], [{ email: { email: want.owner } }]) || !plain(ownerP)))
      problems.push(`the "${OWNER_POLICY}" policy is not Allow for exactly the owner's email`);
    const exporterP = attached.map((p) => byId.get(p.id)).find((p) => p?.name === EXPORTER_POLICY);
    if (exporterP) {
      // Follow-up 7: exactly one surface-exporter service token, no identity, no other token, no "any
      // service token". Access can't tell methods or paths apart inside one application; the Worker
      // refuses the token everywhere but PUT /snapshot and GET /snapshot/digest.
      const tokens = await read("the Access service tokens", () => cf.list<{ id: string; name: string }>(`/accounts/${acct}/access/service_tokens`));
      const inc = (exporterP.include ?? []) as Include[];
      const id = inc.length === 1 && Object.keys(inc[0]).length === 1 ? inc[0].service_token?.token_id : undefined;
      const known = !!tokens && !!id && tokens.some((t) => t.id === id && t.name === SERVICE_TOKEN);
      if (tokens && (exporterP.decision !== "non_identity" || !known || !plain(exporterP)))
        problems.push(`the "${EXPORTER_POLICY}" policy is not Service Auth for exactly one ${SERVICE_TOKEN} token`);
    }
  }
  // The Pages project: Direct Upload only.
  const project = await read("the Pages project", () => cf.get<{ subdomain?: string; source?: unknown }>(`/accounts/${acct}/pages/projects/${PROJECT}`));
  if (project && (project.subdomain !== want.pages || project.source)) problems.push("the Pages project is not the Direct Upload project the setup made");
  // The Worker: no workers.dev host and no preview URLs, whatever the dashboard did.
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
  return problems;
}

// --- tokens for the hour (fix 1a, fix 6) -----------------------------------------------------------

export const SCOPE = { account: "com.cloudflare.api.account", zone: "com.cloudflare.api.account.zone" } as const;
type Scope = keyof typeof SCOPE;

// What each minted token may do, by Cloudflare's permission group names, on the account or the zone.
export const MINTS = {
  // The Pages deploy: Pages only.
  pages: { account: ["Pages Write"], zone: [] as string[] },
  // The Worker deploy: its script and settings on the account, its routes on the zone.
  worker: { account: ["Workers Scripts Write"], zone: ["Workers Routes Write", "Zone Read"] },
  // The Pi's publisher step: only the exporter's service token (fix 4).
  pi: { account: ["Access: Service Tokens Write"], zone: [] as string[] },
} as const;
export type MintKind = keyof typeof MINTS;

const whole = (iso: string) => iso.replace(/\.\d{3}Z$/, "Z");

type Group = { id: string; name: string; scopes?: string[] };
// A permission group by its name at the scope it is used at: "Access: Apps and Policies Write", for
// one, exists at the account and the zone. None, or more than one at that scope, fails.
export function groupAt(groups: Group[], name: string, scope: Scope): { id: string } {
  const g = groups.filter((x) => x.name === name && Array.isArray(x.scopes) && x.scopes.includes(SCOPE[scope]));
  if (g.length !== 1) throw new Error(`Cloudflare has ${g.length ? "more than one" : "no"} permission group named "${name}" at the ${scope} scope`);
  return { id: g[0].id };
}

export async function mint(cf: Cf, kind: MintKind, acct: string, zone: string | null, now: number, run: string): Promise<{ id: string; value: string; expires: string }> {
  const groups = await cf.rows<Group>(`/accounts/${acct}/tokens/permission_groups`);
  const spec = MINTS[kind];
  const policies: unknown[] = [{ effect: "allow", resources: { [`${SCOPE.account}.${acct}`]: "*" }, permission_groups: spec.account.map((n) => groupAt(groups, n, "account")) }];
  if (spec.zone.length) {
    if (!zone) throw new Error("a zone is needed for this token");
    policies.push({ effect: "allow", resources: { [`${SCOPE.zone}.${zone}`]: "*" }, permission_groups: spec.zone.map((n) => groupAt(groups, n, "zone")) });
  }
  const expires = whole(new Date(now + (kind === "pi" ? PI_TTL_MS : MINT_TTL_MS)).toISOString());
  const made = await cf.post<{ id: string; value: string }>(`/accounts/${acct}/tokens`, {
    name: `surface ${kind} ${run}`.slice(0, 120),
    policies,
    not_before: whole(new Date(now - 60_000).toISOString()),
    expires_on: expires,
  });
  if (!made?.id || !/^[0-9a-f]{32}$/.test(made.id) || typeof made.value !== "string" || !made.value) throw new Error("Cloudflare made no token");
  return { id: made.id, value: made.value, expires };
}

// A minted token, revoked by id. Only one this file minted (its name starts "surface "), so a wrong id
// can never revoke the owner's own token.
export async function revoke(cf: Cf, acct: string, id: string, kind?: MintKind): Promise<void> {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("not a token id");
  let t: { name?: string } | null = null;
  try {
    t = await cf.get(`/accounts/${acct}/tokens/${id}`);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return; // gone already (expired and cleaned, or revoked)
    throw e;
  }
  if (!String(t?.name ?? "").startsWith(kind ? `surface ${kind} ` : "surface ")) throw new Error(`the token ${id} is not one the surface minted${kind ? ` for ${kind}` : ""}; not revoked`);
  await cf.del(`/accounts/${acct}/tokens/${id}`);
}

// --- the Worker, after its deploy ----------------------------------------------------------------

export async function putSecret(cf: Cf, acct: string, name: string, value: string): Promise<void> {
  await cf.put(`/accounts/${acct}/workers/scripts/${WORKER}/secrets`, { name, text: value, type: "secret_text" });
}

// Follow-up 5: what the deployed Worker holds, checked against what it should: the key list exactly as
// surface/public-keys.txt gives it (and so the same key ids), the two Access settings, the store's
// binding, and the three secrets by name (their values are never read: the API doesn't return them).
// Returns the problems (empty when right) and which secrets are still to be set.
export async function deployedProblems(
  cf: Cf,
  acct: string,
  want: { keys: string; team: string; aud: string },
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
  if (text("ACCESS_AUD") !== want.aud) problems.push("the deployed ACCESS_AUD is not the surface application's audience tag");
  if (!b.some((x) => x.name === "STORE" && x.type === "durable_object_namespace" && x.class_name === "SnapshotStore")) problems.push("the STORE binding to SnapshotStore is missing");
  const missingSecrets = ["OWNER_EMAIL", "PUBLISHER_CLIENT_ID", "PUBLISHER_TOKEN"].filter((n) => !b.some((x) => x.name === n && x.type === "secret_text"));
  return { problems, missingSecrets };
}

// --- the attach step (fix 4) ----------------------------------------------------------------------

// After the Pi has made the exporter's service token (pi.ts publisher printed its client id), with the
// setup token, in a job that installs nothing: the exporter's Service Auth policy exactly that token,
// attached second; the Worker's PUBLISHER_CLIENT_ID and PUBLISHER_TOKEN set (the publisher value made
// here, from this runner's random source, and handed to the Pi only sealed to its box key, so it never
// travels in the clear and the Pi's narrow token never needs Workers access); older surface-exporter
// tokens deleted once the new one is attached; then Access read back. The caller revokes the Pi's
// token (cli, in a finally).
export async function attach(
  cf: Cf,
  o: { host: string; team?: string; owner: string; clientId: string; piBoxKey: string; now: number },
  log: Log,
): Promise<{ sealed: string; result: SetupResult }> {
  if (!/^[0-9a-f]{32}\.access$/.test(o.clientId)) throw new Error("the exporter's client id is not one (32 hex digits, then .access)");
  const acct = await accountId(cf);
  const tokens = await cf.list<{ id: string; name: string; client_id: string }>(`/accounts/${acct}/access/service_tokens`);
  const match = tokens.filter((t) => t.client_id === o.clientId);
  if (match.length !== 1 || match[0].name !== SERVICE_TOKEN) throw new Error(`no single ${SERVICE_TOKEN} service token has that client id; run pi.ts publisher again`);
  const result = await setup(cf, o.host, o.team, o.owner, log, match[0].id);
  const publisherValue = randomBytes(32).toString("base64url");
  await putSecret(cf, acct, "PUBLISHER_CLIENT_ID", o.clientId);
  await putSecret(cf, acct, "PUBLISHER_TOKEN", publisherValue);
  log("the Worker's PUBLISHER_CLIENT_ID and PUBLISHER_TOKEN: set (not shown)");
  const sealed = JSON.stringify(
    seal(o.piBoxKey, JSON.stringify({ v: 2, kind: BOX_KINDS.publisher, client_id: o.clientId, host: o.host, publisher: publisherValue, expires: whole(new Date(o.now + 24 * 3_600_000).toISOString()) })),
  );
  for (const old of tokens.filter((t) => t.name === SERVICE_TOKEN && t.id !== match[0].id)) {
    await cf.del(`/accounts/${acct}/access/service_tokens/${old.id}`);
    log("an older exporter service token: deleted");
  }
  const problems = await protectionProblems(cf, acct, { host: o.host, pages: result.pages, owner: o.owner, aud: result.aud, workerMayBeAbsent: false });
  if (problems.length) throw new Error(`Access read back wrong after the attach: ${problems.join("; ")}`);
  return { sealed, result };
}

// --- the command line (the workflow's steps) ------------------------------------------------------

const env = (k: string) => (process.env[k] ?? "").trim();
function need(k: string): string {
  const v = env(k);
  if (!v) throw new Error(`${k} is not set`);
  return v;
}
// A line for a later step (GITHUB_ENV) or job (GITHUB_OUTPUT). Values are one line.
function ghFile(k: "GITHUB_ENV" | "GITHUB_OUTPUT", name: string, value: string) {
  if (/[\r\n]/.test(value)) throw new Error(`${name}: not one line`);
  const file = env(k);
  if (!file) throw new Error(`${k} is not set (run this in a workflow)`);
  appendFileSync(file, `${name}=${value}\n`);
}
// Hidden in the job's log from here on (GitHub's own masking command; the line itself is never shown).
const mask = (value: string) => process.stdout.write(`::add-mask::${value}\n`);

// The deploy's box: both narrow tokens, sealed to the deploy job's key, bound to this run and attempt
// (the deploy job refuses a box from another attempt, so a re-run of the deploy job alone can't skip
// this job's protection check, fix 3).
export function deployPayload(t: { pages: { id: string; value: string }; worker: { id: string; value: string }; expires: string; run: string; attempt: string }) {
  return JSON.stringify({ v: 2, kind: BOX_KINDS.deploy, run_id: t.run, run_attempt: t.attempt, expires: t.expires, pages: t.pages.value, worker: t.worker.value });
}

export async function cli(args: string[]): Promise<number> {
  const [cmd, kind, out] = args;
  const cf = cloudflare(need("CLOUDFLARE_SETUP_TOKEN"));
  const log: Log = (l) => console.log(l);
  const run = env("GITHUB_RUN_ID") || "local";
  const owner = () => ownerEmailOf(process.env.SURFACE_OWNER_EMAIL);
  if (cmd === "setup") {
    const r = await setup(cf, need("SURFACE_HOSTNAME"), env("SURFACE_TEAM") || undefined, owner(), log);
    for (const [k, v] of Object.entries({ account_id: r.accountId, zone_id: r.zoneId, team_domain: r.teamDomain, aud: r.aud, pages: r.pages, app_id: r.appId }))
      ghFile("GITHUB_OUTPUT", k, v);
    console.log("setup: done; a second run changes nothing");
    return 0;
  }
  if (cmd === "verify") {
    const problems = await protectionProblems(cf, need("SURFACE_ACCOUNT_ID"), {
      host: need("SURFACE_HOSTNAME"),
      pages: need("SURFACE_PAGES"),
      owner: owner(),
      aud: need("SURFACE_AUD"),
      workerMayBeAbsent: kind === "--before-deploy",
    });
    for (const p of problems) console.error(`verify: ${p}`);
    if (problems.length) {
      console.error("verify: Access is not as the setup made it; nothing is minted, uploaded or deployed");
      return 1;
    }
    console.log("verify: one Access application covers every host, its policies are exactly as made, and the Worker has workers.dev and previews off");
    return 0;
  }
  if (cmd === "mint" && kind === "deploy") {
    const acct = need("SURFACE_ACCOUNT_ID");
    const now = Date.now();
    const pages = await mint(cf, "pages", acct, null, now, run);
    ghFile("GITHUB_OUTPUT", "pages_token_id", pages.id);
    const worker = await mint(cf, "worker", acct, need("SURFACE_ZONE_ID"), now, run);
    ghFile("GITHUB_OUTPUT", "worker_token_id", worker.id);
    mask(pages.value);
    mask(worker.value);
    const box = seal(need("SURFACE_DEPLOY_BOX_KEY"), deployPayload({ pages, worker, expires: pages.expires, run, attempt: need("GITHUB_RUN_ATTEMPT") }));
    ghFile("GITHUB_OUTPUT", "box", JSON.stringify(box));
    console.log(`mint: the Pages and Worker tokens, until ${pages.expires}, sealed to the deploy job's key`);
    return 0;
  }
  if (cmd === "mint" && kind === "pi") {
    if (!out) throw new Error("mint pi needs the sealed box's output file");
    const box = need("SURFACE_PI_BOX_KEY");
    const host = need("SURFACE_HOSTNAME");
    const acct = need("SURFACE_ACCOUNT_ID");
    const t = await mint(cf, "pi", acct, null, Date.now(), run);
    mask(t.value);
    const payload = JSON.stringify({ v: 2, kind: BOX_KINDS.pi, token: t.value, token_id: t.id, expires: t.expires, account_id: acct, host });
    writeFileSync(out, JSON.stringify(seal(box, payload)) + "\n");
    console.log(`mint: a token for the Pi's publisher step (Access service tokens only), sealed to SURFACE_PI_BOX_KEY, until ${t.expires}`);
    return 0;
  }
  if (cmd === "revoke") {
    // revoke <kind> <id>...: each a token this file minted for that kind.
    if (kind !== "pages" && kind !== "worker" && kind !== "pi") throw new Error("revoke needs pages, worker or pi");
    const acct = need("SURFACE_ACCOUNT_ID");
    const ids = args.slice(2).filter(Boolean);
    if (!ids.length) return (console.log(`revoke: no ${kind} token to revoke`), 0);
    for (const id of ids) await revoke(cf, acct, id, kind);
    console.log(`revoke: the ${kind} token is revoked`);
    return 0;
  }
  if (cmd === "owner-secret") {
    await putSecret(cf, need("SURFACE_ACCOUNT_ID"), "OWNER_EMAIL", owner());
    console.log("owner-secret: OWNER_EMAIL set on the Worker (not shown)");
    return 0;
  }
  if (cmd === "check-deployed") {
    const keys = readFileSync(need("SURFACE_KEYS_LINE_FILE"), "utf8").trim();
    const r = await deployedProblems(cf, need("SURFACE_ACCOUNT_ID"), { keys, team: need("SURFACE_TEAM_DOMAIN"), aud: need("SURFACE_AUD") });
    for (const p of r.problems) console.error(`check-deployed: ${p}`);
    if (r.missingSecrets.length) console.log(`check-deployed: not set yet: ${r.missingSecrets.join(", ")} (the Worker answers 503 until they are)`);
    if (r.problems.length) return 1;
    console.log("check-deployed: the deployed key list is surface/public-keys.txt's, and the Access settings are the account's");
    return 0;
  }
  if (cmd === "attach") {
    if (!kind) throw new Error("attach needs the sealed publisher box's output file");
    const piToken = env("SURFACE_PI_TOKEN_ID");
    if (!/^[0-9a-f]{32}$/.test(piToken)) throw new Error("SURFACE_PI_TOKEN_ID is not a token id (pi.ts publisher printed it)");
    let acct = "";
    try {
      acct = await accountId(cf);
      const { sealed } = await attach(
        cf,
        { host: need("SURFACE_HOSTNAME"), team: env("SURFACE_TEAM") || undefined, owner: owner(), clientId: need("SURFACE_EXPORTER_CLIENT_ID"), piBoxKey: need("SURFACE_PI_BOX_KEY"), now: Date.now() },
        log,
      );
      writeFileSync(kind, sealed + "\n");
      console.log("attach: the exporter's policy attached, the Worker's publisher secrets set, the publisher value sealed to the Pi");
    } finally {
      if (acct) {
        await revoke(cf, acct, piToken, "pi");
        console.log("attach: the Pi's token is revoked");
      }
    }
    return 0;
  }
  console.error("usage: bun --no-install surface/deploy/setup.ts setup | verify [--before-deploy] | mint deploy | mint pi <out file> | revoke <pages|worker|pi> <id>... | owner-secret | check-deployed | attach <out file>");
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

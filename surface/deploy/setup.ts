// The surface's Cloudflare setup, scripted and idempotent (surface/README.md, Deploy). It replaces the
// checklist's hand steps 1 and 2: the Pages project and its custom hostname, the DNS record, the Zero
// Trust team and its one-time PIN login, the one Access application covering the custom hostname, the
// Pages host and its previews, and the owner's Allow policy. Each step reads what is there first and
// changes only what differs, so a second run changes nothing. It refuses, naming the thing, rather than
// overwrite anything it didn't make (a DNS record pointing elsewhere, a second application on the host).
//
// It runs in the surface workflow's setup job with the one token the owner made (CLOUDFLARE_SETUP_TOKEN,
// in the protected surface-cloudflare environment). Wrangler never gets that token: each deploy job
// mints its own token for the hour, allowed only what it needs (mint, below), and revokes it after. The
// exporter's service token is made on the Pi (pi.ts), where its secret lives.
//
// Run: bun surface/deploy/setup.ts setup | mint <pages|worker> | mint pi <out file> | revoke | owner-secret | check-deployed
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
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
// The routes the Worker answers on the app's own hostname.
export const ROUTES = ["/snapshot", "/snapshot/digest"] as const;
// How long a minted token lives.
export const MINT_TTL_MS = 60 * 60_000;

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

// --- reading the account ------------------------------------------------------------------------

export async function accountId(cf: Cf): Promise<string> {
  const accounts = await cf.get<{ id: string }[]>("/accounts");
  if (!Array.isArray(accounts) || accounts.length !== 1) throw new Error(`the token sees ${Array.isArray(accounts) ? accounts.length : 0} accounts; it must see exactly one`);
  return accounts[0].id;
}

// The zone the hostname is in: the longest of its suffixes that is an active zone on this account.
export async function zoneOf(cf: Cf, acct: string, host: string): Promise<{ id: string; name: string }> {
  const labels = host.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const name = labels.slice(i).join(".");
    const zones = await cf.get<{ id: string; name: string; status: string; account?: { id?: string } }[]>(`/zones?name=${encodeURIComponent(name)}`);
    const z = (zones ?? []).find((x) => x.name === name && (!x.account?.id || x.account.id === acct));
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
  const domains = await cf.get<{ name: string }[]>(`/accounts/${acct}/pages/projects/${PROJECT}/domains`);
  if ((domains ?? []).some((d) => d.name === host)) return log(`Pages custom hostname ${host}: there`);
  await cf.post(`/accounts/${acct}/pages/projects/${PROJECT}/domains`, { name: host });
  log(`Pages custom hostname ${host}: added`);
}

// The hostname's DNS record: a proxied CNAME to the project's pages.dev name. One already there that
// points elsewhere, or isn't proxied, is refused, never changed.
export async function ensureDns(cf: Cf, zone: string, host: string, target: string, log: Log): Promise<void> {
  const records = await cf.get<{ id: string; type: string; name: string; content: string; proxied?: boolean }[]>(
    `/zones/${zone}/dns_records?name=${encodeURIComponent(host)}`,
  );
  const mine = (records ?? []).filter((r) => r.name === host);
  if (!mine.length) {
    await cf.post(`/zones/${zone}/dns_records`, { type: "CNAME", name: host, content: target, proxied: true, ttl: 1, comment: "surface: the app (Pages)" });
    return log(`DNS ${host}: CNAME to ${target}, proxied, created`);
  }
  const ok = mine.length === 1 && mine[0].type === "CNAME" && mine[0].content === target && mine[0].proxied === true;
  if (!ok) throw new Error(`DNS ${host} already has a record that is not a proxied CNAME to ${target}; remove or fix it by hand, then run the setup again`);
  log(`DNS ${host}: there`);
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
  return `https://${String(org!.auth_domain).toLowerCase()}`;
}

export async function ensureOtp(cf: Cf, acct: string, log: Log): Promise<string> {
  const idps = await cf.get<{ id: string; type: string }[]>(`/accounts/${acct}/access/identity_providers`);
  const otp = (idps ?? []).find((i) => i.type === "onetimepin");
  if (otp) {
    log("Access login: one-time PIN there");
    return otp.id;
  }
  const made = await cf.post<{ id: string }>(`/accounts/${acct}/access/identity_providers`, { name: "One-time PIN", type: "onetimepin", config: {} });
  log("Access login: one-time PIN added");
  return made.id;
}

// The owner's email: the account's own (the token reads it with User Details Read). Never printed.
export async function ownerEmail(cf: Cf): Promise<string> {
  const u = await cf.get<{ email?: string }>("/user");
  if (!u?.email || !/^[^\s@]+@[^\s@]+$/.test(u.email)) throw new Error("the token can't read the account's email (it needs User Details Read)");
  return u.email.toLowerCase();
}

type Include = { email?: { email: string }; service_token?: { token_id: string } };
interface Policy {
  id: string;
  name: string;
  decision: string;
  include: Include[];
  exclude?: unknown[];
  require?: unknown[];
}
const sameInclude = (a: Include[], b: Include[]) => JSON.stringify(a) === JSON.stringify(b);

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

// The exporter's service token, by name: its id, or null while the Pi hasn't made it.
export async function exporterTokenId(cf: Cf, acct: string): Promise<string | null> {
  const tokens = await cf.list<{ id: string; name: string }>(`/accounts/${acct}/access/service_tokens`);
  const mine = tokens.filter((t) => t.name === SERVICE_TOKEN);
  if (mine.length > 1) throw new Error(`more than one service token is named ${SERVICE_TOKEN}; the Pi's publisher step keeps one`);
  return mine[0]?.id ?? null;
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
    destinations: [host, pages, `*.${pages}`].map((uri) => ({ type: "public", uri })),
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
export async function setup(cf: Cf, host: string, team: string | undefined, log: Log): Promise<SetupResult> {
  const bad = hostnameProblem(host);
  if (bad) throw new Error(bad);
  const acct = await accountId(cf);
  const zone = await zoneOf(cf, acct, host);
  const teamDomain = await ensureOrg(cf, acct, team, log);
  const idp = await ensureOtp(cf, acct, log);
  const owner = await ownerEmail(cf);
  const ownerPolicy = await ensurePolicy(cf, acct, OWNER_POLICY, "allow", [{ email: { email: owner } }], log);
  // The exporter's policy, once the Pi has made its token: exactly that token.
  const token = await exporterTokenId(cf, acct);
  const policies = [ownerPolicy];
  if (token) policies.push(await ensurePolicy(cf, acct, EXPORTER_POLICY, "non_identity", [{ service_token: { token_id: token } }], log));
  else log("Access policy for the exporter: none yet (the Pi makes the service token; until then no upload can pass Access)");
  const { subdomain } = await ensurePages(cf, acct, log);
  const app = await ensureApp(cf, acct, wantedApp(host, subdomain, idp, policies), log);
  await ensurePagesDomain(cf, acct, host, log);
  await ensureDns(cf, zone.id, host, subdomain, log);
  return { accountId: acct, zoneId: zone.id, teamDomain, aud: app.aud, pages: subdomain, appId: app.id };
}

// --- tokens for the hour --------------------------------------------------------------------------

// What each minted token may do, by Cloudflare's permission group names, on the account or the zone.
export const MINTS = {
  // The Pages deploy: Pages only.
  pages: { account: ["Pages Write"], zone: [] as string[] },
  // The Worker deploy: its script (and its secrets and settings) and its routes on the zone.
  worker: { account: ["Workers Scripts Write"], zone: ["Workers Routes Write", "Zone Read"] },
  // The Pi's publisher step: the exporter's service token, its policy on the application, and the
  // Worker's two publisher secrets.
  pi: { account: ["Access: Service Tokens Write", "Access: Apps and Policies Write", "Workers Scripts Write"], zone: [] as string[] },
} as const;
export type MintKind = keyof typeof MINTS;

const whole = (iso: string) => iso.replace(/\.\d{3}Z$/, "Z");

export async function mint(cf: Cf, kind: MintKind, acct: string, zone: string | null, now: number, run: string): Promise<{ id: string; value: string; expires: string }> {
  const groups = await cf.get<{ id: string; name: string }[]>("/user/tokens/permission_groups");
  const idOf = (name: string) => {
    const g = (groups ?? []).filter((x) => x.name === name);
    if (g.length !== 1) throw new Error(`Cloudflare has no single permission group named "${name}"`);
    return { id: g[0].id };
  };
  const spec = MINTS[kind];
  const policies: unknown[] = [{ effect: "allow", resources: { [`com.cloudflare.api.account.${acct}`]: "*" }, permission_groups: spec.account.map(idOf) }];
  if (spec.zone.length) {
    if (!zone) throw new Error("a zone is needed for this token");
    policies.push({ effect: "allow", resources: { [`com.cloudflare.api.account.zone.${zone}`]: "*" }, permission_groups: spec.zone.map(idOf) });
  }
  const expires = whole(new Date(now + MINT_TTL_MS).toISOString());
  const made = await cf.post<{ id: string; value: string }>("/user/tokens", {
    name: `surface ${kind} ${run}`.slice(0, 120),
    policies,
    not_before: whole(new Date(now - 60_000).toISOString()),
    expires_on: expires,
  });
  if (!made?.id || typeof made.value !== "string" || !made.value) throw new Error("Cloudflare made no token");
  return { id: made.id, value: made.value, expires };
}

export async function revoke(cf: Cf, id: string): Promise<void> {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("not a token id");
  await cf.del(`/user/tokens/${id}`);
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

export async function cli(args: string[]): Promise<number> {
  const [cmd, kind, out] = args;
  const cf = cloudflare(need("CLOUDFLARE_SETUP_TOKEN"));
  const log: Log = (l) => console.log(l);
  if (cmd === "setup") {
    const r = await setup(cf, need("SURFACE_HOSTNAME"), env("SURFACE_TEAM") || undefined, log);
    for (const [k, v] of Object.entries({ account_id: r.accountId, zone_id: r.zoneId, team_domain: r.teamDomain, aud: r.aud, pages: r.pages, app_id: r.appId }))
      ghFile("GITHUB_OUTPUT", k, v);
    console.log("setup: done; a second run changes nothing");
    return 0;
  }
  if (cmd === "mint" && (kind === "pages" || kind === "worker")) {
    const t = await mint(cf, kind, need("SURFACE_ACCOUNT_ID"), env("SURFACE_ZONE_ID") || null, Date.now(), env("GITHUB_RUN_ID") || "local");
    mask(t.value);
    ghFile("GITHUB_ENV", "CLOUDFLARE_API_TOKEN", t.value);
    ghFile("GITHUB_ENV", "SURFACE_MINTED_TOKEN_ID", t.id);
    console.log(`mint: a ${kind} token for this job, until ${t.expires}`);
    return 0;
  }
  if (cmd === "mint" && kind === "pi") {
    if (!out) throw new Error("mint pi needs the sealed box's output file");
    const box = need("SURFACE_PI_BOX_KEY");
    const host = need("SURFACE_HOSTNAME");
    const acct = need("SURFACE_ACCOUNT_ID");
    const t = await mint(cf, "pi", acct, null, Date.now(), env("GITHUB_RUN_ID") || "local");
    mask(t.value);
    const payload = JSON.stringify({ v: 1, token: t.value, token_id: t.id, expires: t.expires, account_id: acct, host, app_id: need("SURFACE_APP_ID") });
    writeFileSync(out, JSON.stringify(seal(box, payload)) + "\n");
    console.log(`mint: a token for the Pi's publisher step, sealed to SURFACE_PI_BOX_KEY, until ${t.expires}`);
    return 0;
  }
  if (cmd === "revoke") {
    await revoke(cf, need("SURFACE_MINTED_TOKEN_ID"));
    console.log("revoke: the job's token is revoked");
    return 0;
  }
  if (cmd === "owner-secret") {
    const email = await ownerEmail(cf);
    mask(email);
    await putSecret(cf, need("SURFACE_ACCOUNT_ID"), "OWNER_EMAIL", email);
    console.log("owner-secret: OWNER_EMAIL set on the Worker (the account's email; not shown)");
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
  console.error("usage: bun surface/deploy/setup.ts setup | mint <pages|worker> | mint pi <out file> | revoke | owner-secret | check-deployed");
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

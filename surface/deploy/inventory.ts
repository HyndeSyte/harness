// The account inventory (round 2, fix 2; surface/README.md, Deploy). Before the setup's first write
// (held round 3, item 7) the trusted deploy job lists the account and puts the list in its outputs; after the narrow token is
// revoked, the cleanup job lists it again and compares. Any difference beyond what the run was meant
// to make fails the run and is named.
//
// The list is a flat map, one entry a thing, "<kind> <name>" to a short value, so a difference names the
// thing. It holds names, ids, flags and digests, never a secret and never the owner's email: an Access
// policy's rules are kept as their sha256 only. Fields that move on their own (times, last seen, a
// domain's status) are left out.
import { APP_KINDS, APP_NAMES, appDestinations, digestOf, EXPORTER_POLICY, OWNER_POLICY, PROJECT, ROUTE_PATTERNS, SESSION, uncoveredBy, WORKER, type Log } from "./setup";
import { CfError, type Cf } from "./cloudflare";

export type Inventory = Record<string, string>;

// The live self-test's record (review round 1 of pull request 97, item 9; review round 2, item 6): a
// variable of the Pages project's production environment, "<version> <account> <deploy code sha256>
// <time> run <id>", written once every live check passed on this account for that deploy code. The
// inventory keeps its version only.
export const SELFTEST_VAR = "SURFACE_LIVE_SELFTEST";
export const SELFTEST_VERSION = "v2";

const sorted = (xs: string[]) => xs.slice().sort();

export async function inventory(cf: Cf, acct: string, zone: string, runTokenName: string): Promise<Inventory> {
  const out: Inventory = {};
  const put = (k: string, v: string) => {
    if (k in out) throw new Error(`the inventory has ${k} twice`);
    out[k] = v;
  };
  // Worker scripts: each with its workers.dev and preview flags, its cron triggers and its secret names.
  for (const s of await cf.rows<{ id: string }>(`/accounts/${acct}/workers/scripts`)) {
    const name = String(s.id);
    const sub = await cf.get<{ enabled?: unknown; previews_enabled?: unknown }>(`/accounts/${acct}/workers/scripts/${name}/subdomain`);
    put(`worker ${name}`, `workers_dev=${JSON.stringify(sub?.enabled)} previews=${JSON.stringify(sub?.previews_enabled)}`);
    const cron = await cf.get<{ schedules?: { cron?: string }[] }>(`/accounts/${acct}/workers/scripts/${name}/schedules`);
    if (!Array.isArray(cron?.schedules)) throw new Error(`the Worker ${name}'s cron triggers could not be read`);
    for (const c of cron.schedules) put(`cron ${name} ${String(c.cron)}`, "set");
    for (const sec of await cf.rows<{ name: string; type?: string }>(`/accounts/${acct}/workers/scripts/${name}/secrets`)) put(`secret ${name} ${sec.name}`, String(sec.type ?? ""));
  }
  // Routes on the app's zone.
  for (const r of await cf.list<{ id: string; pattern: string; script?: string }>(`/zones/${zone}/workers/routes`)) put(`route ${r.pattern}`, String(r.script ?? "none"));
  // Pages projects: each with its source, its deployments and its custom domains.
  for (const p of await cf.list<{ name: string; subdomain?: string; source?: unknown; production_branch?: string; deployment_configs?: { production?: { env_vars?: Record<string, { value?: unknown }> } } }>(`/accounts/${acct}/pages/projects`, 10)) {
    const st = p.deployment_configs?.production?.env_vars?.[SELFTEST_VAR]?.value;
    put(`pages ${p.name}`, `${p.subdomain ?? ""} production=${p.production_branch ?? ""} source=${p.source ? "git" : "none"}${st === undefined ? "" : ` selftest=${String(st).split(" ")[0]}`}`);
    // Every deployment, old ones included, with each host it answers on (its own and its aliases):
    // the cleanup probes each one for Access's challenge (review round 1 of pull request 97, item 1d).
    for (const d of await cf.list<{ id: string; url?: string; aliases?: string[] | null; environment?: string; deployment_trigger?: { metadata?: { branch?: string } } }>(`/accounts/${acct}/pages/projects/${p.name}/deployments`, 25)) {
      const hosts = [d.url, ...(d.aliases ?? [])].filter((x): x is string => typeof x === "string").map((x) => x.replace(/^https:\/\//, "").replace(/\/$/, ""));
      put(`pages ${p.name} deployment ${d.id}`, `${d.environment ?? ""} ${d.deployment_trigger?.metadata?.branch ?? ""} ${hosts.join(",")}`.trim());
    }
    for (const d of await cf.rows<{ name: string }>(`/accounts/${acct}/pages/projects/${p.name}/domains`)) put(`pages ${p.name} domain ${d.name}`, "there");
  }
  // Access: applications, policies and service tokens.
  for (const a of await cf.list<{ id: string; name: string; type?: string; aud?: string; destinations?: { uri: string }[]; self_hosted_domains?: string[]; domain?: string; allowed_idps?: string[]; session_duration?: string; policies?: { id: string; precedence?: number }[] }>(`/accounts/${acct}/access/apps`)) {
    const dest = sorted(a.destinations?.map((d) => d.uri) ?? a.self_hosted_domains ?? (a.domain ? [a.domain] : []));
    const pol = (a.policies ?? []).slice().sort((x, y) => (x.precedence ?? 0) - (y.precedence ?? 0)).map((p) => p.id);
    put(`access app ${a.id}`, JSON.stringify({ name: a.name, type: a.type, aud: a.aud, destinations: dest, logins: a.allowed_idps ?? [], session: a.session_duration, policies: pol }));
  }
  for (const p of await cf.list<{ id: string; name: string; decision?: string; include?: unknown; exclude?: unknown; require?: unknown; session_duration?: string }>(`/accounts/${acct}/access/policies`))
    put(`access policy ${p.id}`, JSON.stringify({ name: p.name, decision: p.decision, rules: digestOf([p.include ?? [], p.exclude ?? [], p.require ?? []]), session: p.session_duration }));
  for (const t of await cf.list<{ id: string; name: string; client_id?: string; expires_at?: string }>(`/accounts/${acct}/access/service_tokens`))
    put(`access service token ${t.id}`, JSON.stringify({ name: t.name, client_id: t.client_id, expires: t.expires_at }));
  // Account tokens named for this run (its deploy token; the cleanup revokes any still live).
  for (const t of await cf.list<{ id: string; name: string }>(`/accounts/${acct}/tokens`)) if (t.name === runTokenName) put(`token ${t.id}`, t.name);
  return out;
}

// What the run was meant to make (and may have made only in part, when it stopped early). The baseline
// is taken before the setup's first write (held round 3, item 7), so the setup's own changes are in the
// plan, each only in exactly the shape the setup makes it:
// - the Pages project (Direct Upload, production branch main, the pages.dev name the project has) and
//   its custom domain, the hostname;
// - the owner's Access policy: Allow, rules exactly the owner's email (as their sha256), 30-day
//   sessions;
// - the three Access applications, each self-hosted, exactly its destinations, one login, 30-day
//   sessions, and policies the owner's alone (the publish application: the owner's, then the
//   exporter's policy as it already was);
// and the deploy's: the Worker with workers.dev and previews off; its one route; the Pages deployments
// the run made (by id, from the deploy job's outputs); the Worker's OWNER_EMAIL secret. Nothing else may
// differ: not another application, policy, token, Worker (the canary Worker is deleted before the
// comparison), route, project, domain, deployment or secret.
export interface Plan {
  host: string;
  // The project's pages.dev name, as the account reads it now (blank when there is no project).
  pages: string;
  owner: string;
  deployments: string[];
  // The run closed traffic (review round 2 of pull request 97, items 2 and 5): the Worker's route may
  // then be gone.
  closed?: boolean;
}

const parsed = (v: string | undefined): Record<string, unknown> | null => {
  if (v === undefined) return null;
  try {
    const o = JSON.parse(v);
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function differences(before: Inventory, after: Inventory, plan: Plan): string[] {
  const out: string[] = [];
  const route = ROUTE_PATTERNS.map((p) => `route ${plan.host}${p}`);
  const deployment = new Set(plan.deployments.map((id) => `pages ${PROJECT} deployment ${id}`));
  const ownerRules = digestOf([[{ email: { email: plan.owner } }], [], []]);
  const policyName = (id: unknown) => parsed(after[`access policy ${String(id)}`])?.name;
  const ownerPolicy = (a: Record<string, unknown> | null) =>
    !!a && a.name === OWNER_POLICY && a.decision === "allow" && a.rules === ownerRules && a.session === SESSION;
  const ourApp = (a: Record<string, unknown> | null): boolean => {
    if (!a || !plan.pages) return false;
    const kind = APP_KINDS.find((k) => APP_NAMES[k] === a.name);
    if (!kind) return false;
    const names = (Array.isArray(a.policies) ? a.policies : []).map(policyName);
    const policiesOk = same(names, [OWNER_POLICY]) || (kind === "publish" && same(names, [OWNER_POLICY, EXPORTER_POLICY]));
    return (
      a.type === "self_hosted" &&
      same(a.destinations, appDestinations(kind, plan.host, plan.pages).slice().sort()) &&
      a.session === SESSION &&
      Array.isArray(a.logins) &&
      a.logins.length === 1 &&
      policiesOk
    );
  };
  const allowed = (k: string, b: string | undefined, a: string | undefined): boolean => {
    if (k === `worker ${WORKER}`) return a === "workers_dev=false previews=false";
    if (route.includes(k)) return (b === undefined && a === WORKER) || (!!plan.closed && a === undefined && (b === undefined || b === WORKER));
    if (deployment.has(k)) return b === undefined && a !== undefined;
    if (k === `secret ${WORKER} OWNER_EMAIL`) return b === undefined && a === "secret_text";
    if (k === `pages ${PROJECT}`) {
      const shape = (x: string | undefined) => x === `${plan.pages} production=main source=none` || x === `${plan.pages} production=main source=none selftest=${SELFTEST_VERSION}`;
      // Made by the setup, or given the self-test's record this run: nothing else.
      return !!plan.pages && shape(a) && (b === undefined || (shape(b) && !b.includes("selftest=") && a.includes("selftest=")));
    }
    if (k === `pages ${PROJECT} domain ${plan.host}`) return b === undefined && a === "there";
    if (k.startsWith("access policy ")) return ownerPolicy(parsed(a)) && (b === undefined || parsed(b)?.name === OWNER_POLICY);
    if (k.startsWith("access app ")) return ourApp(parsed(a)) && (b === undefined || parsed(b)?.name === parsed(a)?.name);
    return false;
  };
  for (const k of sorted([...new Set([...Object.keys(before), ...Object.keys(after)])])) {
    const b = before[k];
    const a = after[k];
    if (b === a) continue;
    if (allowed(k, b, a)) continue;
    if (b === undefined) out.push(`${k}: added (${a})`);
    else if (a === undefined) out.push(`${k}: removed (was ${b})`);
    else out.push(`${k}: changed (${b} to ${a})`);
  }
  return out;
}

// What the plan requires of the account as it is after the run, whatever changed (review round 1 of
// pull request 97, items 1a and 3): the surface's applications cover the custom host, the production
// pages.dev host, *.<project>.pages.dev, the publish paths and the Worker's routes; and the exporter's
// policy, where there is one, is Service Auth (Access ignores a service token on an Allow policy).
export function standingProblems(after: Inventory, plan: Plan): string[] {
  const out: string[] = [];
  const ours = new Set(Object.values(APP_NAMES));
  const dest: string[] = [];
  for (const [k, v] of Object.entries(after)) {
    if (k.startsWith("access app ")) {
      const a = parsed(v);
      if (a && ours.has(String(a.name)) && Array.isArray(a.destinations)) dest.push(...a.destinations.map(String));
    }
    if (k.startsWith("access policy ")) {
      const p = parsed(v);
      if (p?.name === EXPORTER_POLICY && p.decision !== "non_identity") out.push(`${k}: the "${EXPORTER_POLICY}" policy is ${JSON.stringify(p.decision)}, not Service Auth`);
    }
  }
  if (plan.pages) for (const m of uncoveredBy(dest, plan.host, plan.pages)) out.push(`Access doesn't cover ${m}`);
  return out;
}

// The hosts each Pages deployment answers on, from an inventory.
export function deploymentHostsOf(inv: Inventory, project = PROJECT): { id: string; environment: string; branch: string; hosts: string[] }[] {
  const out: { id: string; environment: string; branch: string; hosts: string[] }[] = [];
  const prefix = `pages ${project} deployment `;
  for (const [k, v] of Object.entries(inv))
    if (k.startsWith(prefix)) {
      const [environment = "", branch = "", hosts = ""] = v.split(" ");
      out.push({ id: k.slice(prefix.length), environment, branch, hosts: hosts ? hosts.split(",") : [] });
    }
  return out;
}

// The inventory, in and out of a job output: one line of JSON, an object of strings.
export function parseInventory(text: string): Inventory {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("the deploy job's inventory is not JSON");
  }
  if (!v || typeof v !== "object" || Array.isArray(v) || !Object.values(v).every((x) => typeof x === "string")) throw new Error("the deploy job's inventory is not a list of things");
  return v as Inventory;
}

// Whether a read failed only because the thing is not there (a 404), for callers that allow it.
export const notThere = (e: unknown) => e instanceof CfError && e.status === 404;
export const say = (log: Log, problems: string[], what: string) => {
  for (const p of problems) log(`FAIL ${what}: ${p}`);
};

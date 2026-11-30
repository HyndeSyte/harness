// The account inventory (round 2, fix 2; surface/README.md, Deploy). Before it mints anything the
// trusted deploy job lists the account and puts the list in its outputs; after the narrow token is
// revoked, the cleanup job lists it again and compares. Any difference beyond what the run was meant
// to make fails the run and is named.
//
// The list is a flat map, one entry a thing, "<kind> <name>" to a short value, so a difference names the
// thing. It holds names, ids, flags and digests, never a secret and never the owner's email: an Access
// policy's rules are kept as their sha256 only. Fields that move on their own (times, last seen, a
// domain's status) are left out.
import { WORKER, PROJECT, ROUTE_PATTERNS, digestOf, type Log } from "./setup";
import { CfError, type Cf } from "./cloudflare";

export type Inventory = Record<string, string>;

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
  for (const p of await cf.list<{ name: string; subdomain?: string; source?: unknown; production_branch?: string }>(`/accounts/${acct}/pages/projects`, 10)) {
    put(`pages ${p.name}`, `${p.subdomain ?? ""} production=${p.production_branch ?? ""} source=${p.source ? "git" : "none"}`);
    for (const d of await cf.list<{ id: string; environment?: string; deployment_trigger?: { metadata?: { branch?: string } } }>(`/accounts/${acct}/pages/projects/${p.name}/deployments`, 25))
      put(`pages ${p.name} deployment ${d.id}`, `${d.environment ?? ""} ${d.deployment_trigger?.metadata?.branch ?? ""}`.trim());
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

// What the run was meant to make (and may have made only in part, when it stopped early): the Worker,
// with workers.dev and previews off; its one route; the Pages deployments it made (by id, from the
// deploy job's outputs); the Worker's OWNER_EMAIL secret. Nothing else may differ.
export interface Plan {
  host: string;
  deployments: string[];
}

export function differences(before: Inventory, after: Inventory, plan: Plan): string[] {
  const out: string[] = [];
  const route = ROUTE_PATTERNS.map((p) => `route ${plan.host}${p}`);
  const deployment = new Set(plan.deployments.map((id) => `pages ${PROJECT} deployment ${id}`));
  const allowed = (k: string, b: string | undefined, a: string | undefined): boolean => {
    if (k === `worker ${WORKER}`) return a === "workers_dev=false previews=false";
    if (route.includes(k)) return b === undefined && a === WORKER;
    if (deployment.has(k)) return b === undefined && a !== undefined;
    if (k === `secret ${WORKER} OWNER_EMAIL`) return b === undefined && a === "secret_text";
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

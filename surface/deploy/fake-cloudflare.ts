// For the tests: Cloudflare's API in memory, the calls the setup, the deploy, its cleanup, the smoke test
// and the Pi make, with the shapes the API documents (an envelope of success, result and result_info).
// A token it minted may do only what its permission groups allow (a path prefix a group), until it is
// revoked or expires; the owner's setup token may do anything. Made-up values only.
//
// Review round 1 of pull request 97 adds what the deploy now reads and undoes: Pages' production
// deployment (canonical_deployment), its rollback and a deployment's delete; each Worker script's
// versions and deployments (every upload and every secret change makes a new version, as Cloudflare
// does) and a rollback to a kept version; the Durable Object namespaces; Workers custom domains; the
// project's environment variables. And fakeEdge: the edge as an anonymous visitor or a service token
// meets it, with Access in front (an Allow policy never lets a service token through: only a Service
// Auth one does), the real Worker behind its route (its own code, its secrets and an in-memory Durable
// Object), workers.dev's error 1042, and Pages serving each deployment on its hosts.
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { Fetch } from "./cloudflare";
import { createWorker, SnapshotStore, type Env } from "../worker/src/worker";

export const ACCOUNT = "0123456789abcdef0123456789abcdef";
export const ZONE = "fedcba9876543210fedcba9876543210";
export const OWNER = "owner@example.com";
export const SETUP_TOKEN = ["setup", "token", "example"].join("-");
// The fake account's Zero Trust team (its own name, so the Worker's key cache never mixes it with
// another test file's team).
export const FAKE_TEAM = "https://fake-edge-team.cloudflareaccess.com";

type Row = Record<string, unknown> & { id: string };
// The classes a module exports: "export class X", and the names an "export { ... }" list gives.
export function exportsOf(module: string): Set<string> {
  const out = new Set<string>();
  for (const m of module.matchAll(/\bexport\s+class\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]);
  for (const m of module.matchAll(/\bexport\s*\{([^}]*)\}/g)) for (const part of m[1].split(",")) out.add(part.trim().split(/\s+as\s+/).pop()!.trim());
  return out;
}
let counter = 0;
const newId = () => (++counter).toString(16).padStart(32, "0");
const uuid = () => {
  const h = newId();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
};

export interface FakeOptions {
  zoneName?: string;
  zoneStatus?: string;
  org?: boolean;
  pagesMakesCname?: boolean;
  // How many reads of the custom domain stay "pending" before it reads "active" (0: active at once).
  domainPendingReads?: number;
  // Refuse to add a custom domain while an Access application covers it (Cloudflare's known issue).
  refuseDomainUnderAccess?: boolean;
  // The name a script's upload answers with, by script (Cloudflare's own: the script's name).
  uploadAnswerNames?: Record<string, string>;
  // A Pages deployment's build stage as the API reads it (Cloudflare's: success once it is live).
  pagesStage?: string;
  // Pages answering a deployment to the production branch as a preview (a wrong answer, for the tests).
  pagesAnswersPreview?: boolean;
  // Review round 1 of pull request 101. The stages a new deployment's reads give, one a read, the last
  // kept (item 3); a production deployment that never becomes the canonical one (item 3); an upload that
  // ignores keep_bindings and drops what it doesn't carry (item 1).
  pagesStages?: string[];
  pagesCanonicalStays?: boolean;
  ignoresKeepBindings?: boolean;
  now?: () => number;
}

// Each version keeps the migration tag the script had when it was made: Cloudflare refuses a rollback to
// a version across a Durable Object migration (review round 2 of pull request 97, item 1), modelled here
// as code 10220 (the fake's number; the live self-test checks the rollback itself on a throwaway).
export type Version = { id: string; number?: number; metadata: Record<string, unknown>; module: string; secrets: Map<string, string>; tag?: string; annotations?: Record<string, string> };
// A deployment: one version at 100%, or (review round 2 of pull request 98, item 1) a new version at 0%
// beside the live one at 100%, which only a request naming it in Cloudflare-Workers-Version-Overrides
// reaches.
export type Deployment = { id: string; versions: { version_id: string; percentage: number }[]; created_on: string };
export interface Script {
  metadata: Record<string, unknown>;
  module: string;
  migration_tag?: string;
  classes: Set<string>;
  secrets: Map<string, string>;
  sub: { enabled: unknown; previews_enabled: unknown };
  schedules: { cron: string }[];
  versions: Version[];
  deployments: Deployment[];
}
// A script as a test adds it by hand (no versions yet: one is made from what it is given).
export function scriptOf(o: Partial<Script> = {}): Script {
  const s: Script = { metadata: {}, module: "", classes: new Set(), secrets: new Map(), sub: { enabled: false, previews_enabled: false }, schedules: [], versions: [], deployments: [], ...o };
  if (!s.versions.length) newVersion(s);
  return s;
}
// A new version of a script from what it holds now, deployed at 100%.
function newVersion(s: Script): string {
  const id = uuid();
  s.versions.push({ id, number: s.versions.length + 1, metadata: structuredClone(s.metadata), module: s.module, secrets: new Map(s.secrets), tag: s.migration_tag });
  s.deployments.unshift({ id: uuid(), versions: [{ version_id: id, percentage: 100 }], created_on: new Date().toISOString() });
  return id;
}
// The version taking the script's traffic: the one at 100% of its newest deployment.
export const currentVersion = (s: Script) => s.deployments[0]?.versions.find((v) => v.percentage === 100)?.version_id;
// What a script serves as: its version at 100% (or, with an override naming a version in the current
// deployment, that one).
export function servedVersion(s: Script, override?: string | null): Version | undefined {
  const dep = s.deployments[0];
  const id = override && dep?.versions.some((v) => v.version_id === override) ? override : currentVersion(s);
  return s.versions.find((v) => v.id === id);
}
export const ROLLBACK_ACROSS_MIGRATION = 10220;
// A versions upload carrying migrations (the fake's own code: Cloudflare takes migrations only on a
// script upload).
export const VERSION_WITH_MIGRATION = 10211;
// Pages refusing to delete the latest deployment on the production branch (the fake's own code).
export const LATEST_ON_BRANCH = 8000099;
// A forced delete sent for a production-branch deployment (the fake's own code: the surface sends none).
export const FORCED_PRODUCTION_DELETE = 8000098;

export function fakeCloudflare(opts: FakeOptions = {}) {
  const now = opts.now ?? (() => Date.now());
  const state = {
    zones: [{ id: ZONE, name: opts.zoneName ?? "example.com", status: opts.zoneStatus ?? "active", account: { id: ACCOUNT } }] as Row[],
    projects: [] as Row[],
    domains: [] as Row[],
    domainReads: 0,
    dns: [] as Row[],
    org: (opts.org ? { auth_domain: FAKE_TEAM.slice(8), name: "fake-edge-team" } : null) as Record<string, unknown> | null,
    idps: [] as Row[],
    policies: [] as Row[],
    apps: [] as Row[],
    serviceTokens: [] as (Row & { client_secret?: string })[],
    tokens: [] as Row[],
    // The Worker scripts by name: their metadata, module, secrets, flags and schedules.
    scripts: new Map<string, Script>(),
    // Durable Object namespaces, one a class a script's migrations made.
    namespaces: [] as { id: string; name: string; script: string; class: string }[],
    // Workers custom domains (none unless a test adds one).
    workerDomains: [] as ({ id: string; hostname: string; service: string } & Record<string, unknown>)[],
    routes: [] as Row[],
    // Durable Object classes whose data a migration or a script's deletion destroyed (never, by the
    // deploy's rule).
    destroyed: [] as string[],
    deployments: [] as Row[],
    forcedProductionDeletes: [] as string[],
    // The sha256 of each Worker module the API was sent, by script, in order (review round 2 of pull
    // request 98, item 5).
    // Every deployment a script was sent (POST .../deployments), in order.
    workerDeployments: [] as { script: string; versions: { version_id: string; percentage: number }[] }[],
    moduleDigests: [] as { script: string; via: "script" | "version"; sha256: string }[],
    // Pages' asset store: hash to its base64 and content type; the upload tokens it gave.
    assets: new Map<string, { value: string; contentType: string }>(),
    uploadJwts: new Set<string>(),
    workersSubdomain: "example-sub" as string | null,
    // A test's hook: a status for a call that must fail (null: the call goes on).
    refuse: null as ((method: string, path: string, by: string) => number | null) | null,
    // Cloudflare's permission groups as the account's token API lists them, each with its scopes; one
    // name ("Access: Apps and Policies Write") at both the account and the zone, as on the live list.
    groups: (
      [
        ["Pages Write", "com.cloudflare.api.account"],
        ["Workers Scripts Write", "com.cloudflare.api.account"],
        ["Workers Routes Write", "com.cloudflare.api.account.zone"],
        ["Zone Read", "com.cloudflare.api.account.zone"],
        ["Access: Service Tokens Write", "com.cloudflare.api.account"],
        ["Access: Apps and Policies Write", "com.cloudflare.api.account"],
        ["Access: Apps and Policies Write", "com.cloudflare.api.account.zone"],
      ] as const
    ).map(([name, scope], i) => ({ id: `a${i}`.padEnd(32, "0"), name, scopes: [scope] as string[] })),
  };
  const writes: string[] = [];
  // The stages each deployment's reads still give (opts.pagesStages).
  const stageReads = new Map<string, string[]>();
  // Every call: its method, path and which token made it ("setup", a minted token's name, or "upload").
  const log: { method: string; path: string; by: string }[] = [];
  const ok = (result: unknown, status = 200) => new Response(JSON.stringify({ success: true, errors: [], result, result_info: { page: 1, total_pages: 1 } }), { status });
  const nope = (status: number, code = 1000) => new Response(JSON.stringify({ success: false, errors: [{ code, message: "no" }], result: null }), { status });
  const A = `/accounts/${ACCOUNT}`;
  // What each permission group lets a minted token reach.
  const reach: Record<string, (m: string, p: string) => boolean> = {
    "Pages Write": (_m, p) => p.startsWith(`${A}/pages/`),
    "Workers Scripts Write": (_m, p) => p.startsWith(`${A}/workers/`),
    "Workers Routes Write": (_m, p) => p.startsWith(`/zones/${ZONE}/workers/routes`),
    "Zone Read": (m, p) => m === "GET" && (p === "/zones" || p === `/zones/${ZONE}`),
    "Access: Service Tokens Write": (_m, p) => p.startsWith(`${A}/access/service_tokens`),
  };
  const groupName = (id: string) => state.groups.find((g) => g.id === id)?.name ?? "";

  const fetch: Fetch = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/client\/v4/, "");
    const method = String(init.method ?? "GET");
    const auth = /^Bearer (\S+)$/.exec(new Headers(init.headers).get("authorization") ?? "")?.[1];
    if (!auth) return nope(401, 10000);
    let by = "setup";
    if (auth !== SETUP_TOKEN) {
      if (state.uploadJwts.has(auth)) {
        by = "upload";
        if (!path.startsWith("/pages/assets/")) return nope(403, 10000);
      } else {
        const t = state.tokens.find((x) => x.value === auth);
        if (!t || Date.parse(String(t.expires_on)) <= now()) return nope(401, 10000);
        by = String(t.name);
        const groups = (t.policies as { permission_groups: { id: string }[] }[]).flatMap((p) => p.permission_groups.map((g) => groupName(g.id)));
        if (!groups.some((g) => reach[g]?.(method, path))) return nope(403, 10000);
      }
    } else if (path.startsWith("/pages/assets/")) return nope(401, 10000);
    log.push({ method, path, by });
    // A call a test makes fail (review round 2 of pull request 97: a failed rollback, a failed delete).
    const refused = state.refuse?.(method, path, by) ?? null;
    if (refused) return nope(refused, 10013);
    const isForm = init.body instanceof FormData;
    const body = init.body && !isForm ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") writes.push(`${method} ${path}`);
    const m = (re: RegExp) => re.exec(path);
    if (method === "GET" && path === "/accounts") return ok([{ id: ACCOUNT, name: "example" }]);
    if (method === "GET" && path === "/zones") return ok(state.zones.filter((z) => z.name === u.searchParams.get("name")));
    // Pages: any project by name (the surface's, and the live self-test's throwaway, review round 2 of
    // pull request 97, item 6), each with its own deployments, production (canonical) deployment and
    // pages.dev host.
    if (path === `${A}/pages/projects`) {
      if (method === "GET") return ok(state.projects.map(({ canonical: _c, ...p }) => p));
      if (state.projects.some((p) => p.name === body.name)) return nope(409, 8000002);
      const p = { id: newId(), name: body.name, subdomain: body.name === "surface" ? "surface-x1.pages.dev" : `${body.name}-x1.pages.dev`, production_branch: body.production_branch };
      state.projects.push(p);
      return ok(p);
    }
    if (path.startsWith("/pages/assets/")) {
      if (path === "/pages/assets/check-missing" && method === "POST") return ok((body.hashes as string[]).filter((h) => !state.assets.has(h)));
      if (path === "/pages/assets/upload" && method === "POST") {
        for (const a of body as { key: string; value: string; metadata: { contentType: string }; base64: boolean }[]) {
          if (!a.base64 || !/^[0-9a-f]{32}$/.test(a.key)) return nope(400);
          state.assets.set(a.key, { value: a.value, contentType: a.metadata.contentType });
        }
        return ok(null);
      }
      if (path === "/pages/assets/upsert-hashes" && method === "POST") return ok(null);
    }
    const pm = new RegExp(`^${A}/pages/projects/([a-z0-9-]+)(/.*)?$`).exec(path);
    if (pm) {
      const pname = pm[1];
      const prest = pm[2] ?? "";
      const p = state.projects.find((x) => x.name === pname);
      if (!p) return nope(404, 8000007);
      const mine = () => state.deployments.filter((d) => d.project === pname);
      if (prest === "") {
        if (method === "GET") {
          const canon = state.deployments.find((d) => d.id === p.canonical);
          const { canonical: _c, ...rest } = p;
          const domains = [String(p.subdomain), ...(pname === "surface" ? state.domains.map((d) => String(d.name)) : [])];
          return ok({ ...rest, domains, canonical_deployment: canon ? { id: canon.id, environment: "production" } : null });
        }
        if (method === "PATCH") {
          // Only the production environment's variables (the live self-test's record), merged.
          const vars = (body?.deployment_configs?.production?.env_vars ?? {}) as Record<string, unknown>;
          const cfgs = (p.deployment_configs ??= { production: { env_vars: {} } }) as { production: { env_vars: Record<string, unknown> } };
          for (const [k, v] of Object.entries(vars)) if (v === null) delete cfgs.production.env_vars[k];
          else cfgs.production.env_vars[k] = v;
          return ok(p);
        }
        if (method === "DELETE") {
          // The project goes with every deployment it has.
          state.projects.splice(state.projects.indexOf(p), 1);
          state.deployments = state.deployments.filter((d) => d.project !== pname);
          return ok(null);
        }
        return nope(405);
      }
      if (prest === "/domains") {
        if (pname !== "surface") return method === "GET" ? ok([]) : nope(405);
        if (method === "GET") {
          state.domainReads++;
          return ok(state.domains.map((d) => ({ ...d, status: state.domainReads > (opts.domainPendingReads ?? 0) ? "active" : "pending" })));
        }
        const covered = state.apps.some((a) => ((a.destinations as { uri: string }[]) ?? []).some((d) => d.uri.split("/")[0] === body.name));
        if (opts.refuseDomainUnderAccess !== false && covered) return nope(400, 8000018);
        const d = { id: newId(), name: body.name };
        state.domains.push(d);
        state.domainReads = 0;
        // With the zone in the same account, Pages makes the custom domain's CNAME itself.
        if (opts.pagesMakesCname && !state.dns.some((r) => r.name === body.name)) state.dns.push({ id: newId(), type: "CNAME", name: body.name, content: String(p.subdomain), proxied: true });
        return ok(d);
      }
      if (prest === "/upload-token" && method === "GET") {
        const jwt = `upload.${newId()}.jwt`;
        state.uploadJwts.add(jwt);
        return ok({ jwt });
      }
      if (prest === "/deployments") {
        // Paged as Cloudflare pages it (review round 2 of pull request 101, item 1): page and per_page,
        // with result_info's total_pages.
        if (method === "GET") {
          const all = mine().map(({ project: _p, ...d }) => d);
          const per = Number(u.searchParams.get("per_page") ?? 0) || all.length || 1;
          const page = Number(u.searchParams.get("page") ?? 1) || 1;
          return new Response(JSON.stringify({ success: true, errors: [], result: all.slice((page - 1) * per, page * per), result_info: { page, per_page: per, total_pages: Math.max(1, Math.ceil(all.length / per)) } }));
        }
        if (!isForm) return nope(400);
        const f = init.body as FormData;
        const manifest = JSON.parse(String(f.get("manifest"))) as Record<string, string>;
        if (Object.values(manifest).some((h) => !state.assets.has(h))) return nope(400, 8000096);
        const branch = String(f.get("branch") ?? "main");
        const headers = f.get("_headers");
        const id = uuid();
        const sub = String(p.subdomain);
        const production = branch === String(p.production_branch);
        const d = {
          id,
          project: pname,
          url: `https://${id.slice(0, 8)}.${sub}`,
          aliases: production ? [`https://${sub}`] : [`https://${branch}.${sub}`],
          environment: production ? "production" : "preview",
          latest_stage: { name: "deploy", status: opts.pagesStage ?? "success" },
          deployment_trigger: { metadata: { branch, commit_message: String(f.get("commit_message") ?? "") } },
          manifest,
          headers: headers instanceof Blob ? await headers.text() : null,
        };
        state.deployments.push(d);
        if (opts.pagesStages) stageReads.set(id, [...opts.pagesStages]);
        if (production && !opts.pagesCanonicalStays) p.canonical = id;
        const { project: _p, ...shown } = d;
        return ok(opts.pagesAnswersPreview ? { ...shown, environment: "preview" } : shown);
      }
      const dm = /^\/deployments\/([0-9a-f-]{36})(\/rollback)?$/.exec(prest);
      if (dm) {
        const at = state.deployments.findIndex((d) => d.id === dm[1] && d.project === pname);
        if (at < 0) return nope(404, 8000009);
        const d = state.deployments[at];
        if (dm[2] && method === "POST") {
          // Only to an earlier production deployment.
          if (d.environment !== "production") return nope(400, 8000010);
          p.canonical = d.id;
          return ok(d);
        }
        if (!dm[2] && method === "GET") {
          const q = stageReads.get(d.id);
          if (q?.length) {
            const status = q.length > 1 ? q.shift()! : q[0];
            return ok({ ...d, latest_stage: { name: "deploy", status } });
          }
          return ok(d);
        }
        if (!dm[2] && method === "DELETE") {
          // The live production deployment can't be deleted; a preview needs force when it has aliases.
          if (p.canonical === d.id) return nope(400, 8000034);
          // Review round 3 of pull request 97, item 1: nor the latest deployment on the production branch,
          // even once a rollback moved production off it (force or not). Modelled with the fake's own
          // code; the live self-test checks the refusal on a throwaway.
          const branchOf = (x: Row) => (x.deployment_trigger as { metadata?: { branch?: string } } | undefined)?.metadata?.branch;
          const latest = [...mine()].reverse().find((x) => branchOf(x) === branchOf(d));
          // Review round 1 of pull request 98, item 5: the surface never sends a forced delete on the
          // production branch. The fake keeps each one it is sent, refused, so a test shows none was.
          if (u.searchParams.get("force") === "true" && branchOf(d) === String(p.production_branch)) {
            state.forcedProductionDeletes.push(d.id);
            return nope(400, FORCED_PRODUCTION_DELETE);
          }
          if (branchOf(d) === String(p.production_branch) && latest?.id === d.id) return nope(400, LATEST_ON_BRANCH);
          if ((d.aliases as string[]).length && u.searchParams.get("force") !== "true") return nope(400, 8000035);
          state.deployments.splice(at, 1);
          return ok(null);
        }
        return nope(405);
      }
      return nope(404, 7003);
    }
    if (path === `/zones/${ZONE}/dns_records`) {
      if (method === "GET") return ok(state.dns.filter((r) => r.name === u.searchParams.get("name")));
      const r = { id: newId(), ...body };
      state.dns.push(r);
      return ok(r);
    }
    // Zero Trust.
    if (path === `${A}/access/organizations`) {
      if (method === "GET") return state.org ? ok(state.org) : nope(404, 12130);
      state.org = { ...body };
      return ok(state.org);
    }
    if (path === `${A}/access/identity_providers`) {
      if (method === "GET") return ok(state.idps);
      const i = { id: newId(), ...body };
      state.idps.push(i);
      return ok(i);
    }
    const list = (rows: Row[], extra: (b: Record<string, unknown>) => Record<string, unknown> = () => ({})) => {
      if (method === "GET") return ok(rows);
      if (method === "POST") {
        const r = { id: newId(), ...body, ...extra(body) };
        rows.push(r);
        return ok(r);
      }
      return nope(405);
    };
    const one = (rows: Row[], id: string) => {
      const i = rows.findIndex((r) => r.id === id);
      if (i < 0) return nope(404);
      if (method === "GET") return ok(rows[i]);
      if (method === "PUT") return ok((rows[i] = { ...body, id }));
      if (method === "DELETE") return ok({ id: rows.splice(i, 1)[0].id });
      return nope(405);
    };
    if (path === `${A}/access/policies`) return list(state.policies);
    let r = m(new RegExp(`^${A}/access/policies/([0-9a-f]{32})$`));
    if (r) return one(state.policies, r[1]);
    if (path === `${A}/access/apps`) return list(state.apps, () => ({ aud: "aud" + newId().slice(-8) }));
    r = m(new RegExp(`^${A}/access/apps/([0-9a-f]{32})$`));
    if (r) {
      if (method === "PUT") {
        const old = state.apps.find((a) => a.id === r![1]);
        if (!old) return nope(404);
        Object.assign(old, body, { id: old.id, aud: old.aud });
        return ok(old);
      }
      return one(state.apps, r[1]);
    }
    if (path === `${A}/access/service_tokens`) {
      if (method === "GET") return ok(state.serviceTokens.map(({ client_secret: _s, ...t }) => { const { previous_client_secret: _p, ...shown } = t as Record<string, unknown>; return shown; }));
      const made = now();
      // A Go-style duration of hours and minutes (Access's own format); the default is a year.
      const dm = /^(?:(\d+)h)?(?:(\d+)m)?$/.exec(String(body.duration ?? ""));
      const hours = body.duration && dm && (dm[1] || dm[2]) ? Number(dm[1] ?? 0) + Number(dm[2] ?? 0) / 60 : 8760;
      const t = {
        id: newId(),
        name: body.name,
        client_id: `${newId()}.access`,
        client_secret: newId() + newId(),
        duration: body.duration,
        client_secret_version: 1,
        enabled: true,
        created_at: new Date(made).toISOString(),
        updated_at: new Date(made).toISOString(),
        expires_at: new Date(made + hours * 3_600_000).toISOString(),
      };
      state.serviceTokens.push(t);
      return ok(t);
    }
    // A rotation (review round 2 of pull request 97, item 3): a new secret, updated_at moved, and with a
    // grace period the previous secret still lets the token in until it ends.
    r = m(new RegExp(`^${A}/access/service_tokens/([0-9a-f]{32})/rotate$`));
    if (r && method === "POST") {
      const t = state.serviceTokens.find((x) => x.id === r![1]);
      if (!t) return nope(404);
      const grace = typeof body?.previous_client_secret_expires_at === "string" ? body.previous_client_secret_expires_at : null;
      if (grace) Object.assign(t, { previous_client_secret: t.client_secret, previous_client_secret_expires_at: grace });
      else delete (t as Record<string, unknown>).previous_client_secret_expires_at;
      t.client_secret = newId() + newId();
      (t as Record<string, unknown>).client_secret_version = Number((t as Record<string, unknown>).client_secret_version ?? 1) + 1;
      t.updated_at = new Date(now()).toISOString();
      const { previous_client_secret: _p, ...shown } = t as Record<string, unknown>;
      return ok(shown);
    }
    r = m(new RegExp(`^${A}/access/service_tokens/([0-9a-f]{32})$`));
    if (r) {
      if (method === "GET") {
        const t = state.serviceTokens.find((x) => x.id === r![1]);
        if (!t) return nope(404);
        const { client_secret: _s, previous_client_secret: _p, ...shown } = t as Record<string, unknown>;
        return ok(shown);
      }
      return one(state.serviceTokens, r[1]);
    }
    // Account-owned tokens: the user-level token API is never called.
    if (method === "GET" && path === `${A}/tokens/permission_groups`) return ok(state.groups);
    if (path === `${A}/tokens`) {
      if (method === "GET") return ok(state.tokens.map(({ value: _v, ...t }) => t));
      if (method === "POST") {
        const t = { id: newId(), ...body, status: "active", value: ["minted", newId()].join("-") };
        state.tokens.push(t);
        return ok(t);
      }
    }
    r = m(new RegExp(`^${A}/tokens/([0-9a-f]{32})$`));
    if (r) {
      if (method === "GET") {
        const t = state.tokens.find((x) => x.id === r![1]);
        if (!t) return nope(404);
        const { value: _v, ...rest } = t;
        return ok(rest);
      }
      return one(state.tokens, r[1]);
    }
    // Workers.
    if (method === "GET" && path === `${A}/workers/scripts`) return ok([...state.scripts.entries()].map(([id, s]) => ({ id, migration_tag: s.migration_tag })));
    r = m(new RegExp(`^${A}/workers/scripts/([a-z0-9-]+)(/.*)?$`));
    if (r) {
      const name = r[1];
      const rest = r[2] ?? "";
      const s = state.scripts.get(name);
      if (rest === "" && method === "PUT") {
        if (!isForm) return nope(400);
        const f = init.body as FormData;
        const meta = JSON.parse(String(f.get("metadata"))) as Record<string, unknown>;
        const mod = f.get(String(meta.main_module));
        if (!(mod instanceof Blob) || mod.type !== "application/javascript+module") return nope(400, 10021);
        const migrations = meta.migrations as { old_tag?: string; new_tag?: string; steps?: Record<string, unknown>[] } | undefined;
        if (migrations && (migrations.old_tag ?? undefined) !== s?.migration_tag) return nope(400, 10079);
        const bindings = (meta.bindings as { type: string; class_name?: string }[]) ?? [];
        const tag = migrations?.new_tag ?? s?.migration_tag;
        if (bindings.some((b) => b.type === "durable_object_namespace") && !tag) return nope(400, 10074);
        const text = await mod.text();
        state.moduleDigests.push({ script: name, via: "script", sha256: createHash("sha256").update(new Uint8Array(await mod.arrayBuffer())).digest("hex") });
        const exported = exportsOf(text);
        // A Durable Object binding to a class the module doesn't export (10061).
        if (bindings.some((b) => b.type === "durable_object_namespace" && !exported.has(String(b.class_name)))) return nope(400, 10061);
        // The classes the script's migrations made; a deleted or renamed class goes, and its objects'
        // data with it (state.destroyed records that it happened).
        const steps = migrations?.steps ?? [];
        const deleted = new Set(steps.flatMap((st) => ((st.deleted_classes as string[]) ?? []).concat(((st.renamed_classes as { from: string }[]) ?? []).map((x) => x.from))));
        const classes = new Set([...(s?.classes ?? []), ...steps.flatMap((st) => (st.new_sqlite_classes as string[]) ?? [])].filter((c) => !deleted.has(c)));
        // Cloudflare refuses a new version that drops a class existing objects depend on, unless a
        // migration deletes it (10064).
        if ([...(s?.classes ?? [])].some((c) => !deleted.has(c) && !exported.has(c))) return nope(400, 10064);
        for (const c of deleted) state.destroyed.push(`${name} ${c}`);
        const keepList = opts.ignoresKeepBindings ? [] : ((meta.keep_bindings as string[]) ?? []);
        const keep = keepList.includes("secret_text");
        // Bindings of a kept type the upload doesn't carry stay as they were (keep_bindings).
        const sentNames = new Set(((meta.bindings as { name?: string }[]) ?? []).map((b) => b.name));
        const keptOther = ((s?.metadata.bindings as { type: string; name?: string }[]) ?? []).filter((b) => b.type !== "secret_text" && keepList.includes(b.type) && !sentNames.has(b.name));
        // A namespace for each class made; a deleted class's namespace goes.
        for (const c of classes) if (!state.namespaces.some((n) => n.script === name && n.class === c)) state.namespaces.push({ id: newId(), name: `${name}_${c}`, script: name, class: c });
        state.namespaces = state.namespaces.filter((n) => n.script !== name || classes.has(n.class));
        const secrets = new Map(keep && s ? s.secrets : []);
        for (const b of (meta.bindings as { type: string; name?: string; text?: string }[]) ?? []) if (b.type === "secret_text" && b.name) secrets.set(b.name, String(b.text ?? ""));
        const next: Script = {
          metadata: { ...meta, bindings: [...((meta.bindings as { type: string }[]) ?? []).filter((b) => b.type !== "secret_text"), ...keptOther] },
          module: text,
          migration_tag: tag,
          classes,
          secrets,
          sub: s?.sub ?? { enabled: true, previews_enabled: true },
          schedules: s?.schedules ?? [],
          versions: s?.versions ?? [],
          deployments: s?.deployments ?? [],
        };
        state.scripts.set(name, next);
        newVersion(next);
        return ok({ id: opts.uploadAnswerNames?.[name] ?? name, etag: newId() });
      }
      if (!s) return nope(404, 10007);
      if (rest === "" && method === "DELETE") {
        if (s.classes.size) state.destroyed.push(...[...s.classes].map((c) => `${name} ${c}`));
        state.scripts.delete(name);
        state.namespaces = state.namespaces.filter((n) => n.script !== name);
        return ok({ id: name });
      }
      const sec = /^\/secrets\/([A-Za-z0-9_]+)$/.exec(rest);
      if (sec && method === "DELETE") {
        if (!s.secrets.delete(sec[1])) return nope(404, 10056);
        newVersion(s);
        return ok(null);
      }
      // Review round 2 of pull request 98, item 1: a version uploaded without deploying it (Cloudflare's
      // versions upload: no migrations, the script must be there already), listed and read by id.
      if (rest === "/versions" && method === "POST") {
        if (!isForm) return nope(400);
        const f = init.body as FormData;
        const meta = JSON.parse(String(f.get("metadata"))) as Record<string, unknown>;
        if ("migrations" in meta) return nope(400, VERSION_WITH_MIGRATION);
        const mod = f.get(String(meta.main_module));
        if (!(mod instanceof Blob) || mod.type !== "application/javascript+module") return nope(400, 10021);
        const text = await mod.text();
        state.moduleDigests.push({ script: name, via: "version", sha256: createHash("sha256").update(new Uint8Array(await mod.arrayBuffer())).digest("hex") });
        const bindings = (meta.bindings as { type: string; class_name?: string; name?: string; text?: string }[]) ?? [];
        const exported = exportsOf(text);
        if (bindings.some((b) => b.type === "durable_object_namespace" && !exported.has(String(b.class_name)))) return nope(400, 10061);
        if ([...s.classes].some((c) => !exported.has(c))) return nope(400, 10064);
        const keep = ((meta.keep_bindings as string[]) ?? []).includes("secret_text");
        const secrets = new Map(keep ? s.secrets : []);
        for (const b of bindings) if (b.type === "secret_text" && b.name) secrets.set(b.name, String(b.text ?? ""));
        const id = uuid();
        const annotations = (meta.annotations ?? {}) as Record<string, string>;
        s.versions.push({ id, number: s.versions.length + 1, metadata: { ...meta, bindings: bindings.filter((b) => b.type !== "secret_text") }, module: text, secrets, tag: s.migration_tag, annotations });
        return ok({ id, number: s.versions.length, metadata: { main_module: meta.main_module }, annotations });
      }
      if (rest === "/versions" && method === "GET")
        return ok({ items: s.versions.map((v) => ({ id: v.id, number: v.number, metadata: { created_on: new Date().toISOString() }, annotations: v.annotations ?? {} })) });
      const vm = /^\/versions\/([0-9a-f-]{36})$/.exec(rest);
      if (vm && method === "GET") {
        const v = s.versions.find((x) => x.id === vm[1]);
        if (!v) return nope(404, 10007);
        return ok({ id: v.id, number: v.number, annotations: v.annotations ?? {}, resources: { bindings: v.metadata.bindings ?? [] }, metadata: { main_module: v.metadata.main_module } });
      }
      if (rest === "/deployments") {
        if (method === "GET") return ok({ deployments: s.deployments.map((d) => ({ id: d.id, created_on: d.created_on, strategy: "percentage", versions: d.versions.map((v) => ({ ...v })) })) });
        if (method === "POST") {
          // A deployment: one version at 100%, or two whose percentages add up to 100 (a 0% one among
          // them reached only by an override). The script is what its 100% version holds.
          const vs = (body?.versions ?? []) as { version_id?: string; percentage?: number }[];
          const known = vs.every((x) => typeof x.version_id === "string" && typeof x.percentage === "number" && x.percentage >= 0 && x.percentage <= 100 && s.versions.some((v) => v.id === x.version_id));
          const sum = vs.reduce((a, x) => a + Number(x.percentage ?? 0), 0);
          if (!vs.length || vs.length > 2 || !known || sum !== 100 || new Set(vs.map((x) => x.version_id)).size !== vs.length) return nope(400, 10200);
          for (const x of vs) {
            const v = s.versions.find((y) => y.id === x.version_id)!;
            if ((v.tag ?? undefined) !== (s.migration_tag ?? undefined)) return nope(400, ROLLBACK_ACROSS_MIGRATION);
          }
          const top = vs.find((x) => x.percentage === 100);
          if (top) {
            const v = s.versions.find((x) => x.id === top.version_id)!;
            s.metadata = structuredClone(v.metadata);
            s.module = v.module;
            s.secrets = new Map(v.secrets);
          }
          s.deployments.unshift({ id: uuid(), versions: vs.map((x) => ({ version_id: String(x.version_id), percentage: Number(x.percentage) })), created_on: new Date().toISOString() });
          state.workerDeployments.push({ script: name, versions: s.deployments[0].versions.map((x) => ({ ...x })) });
          return ok({ id: s.deployments[0].id });
        }
      }
      if (rest === "/subdomain") {
        if (method === "GET") return ok(s.sub);
        if (method === "POST") return ok((s.sub = { enabled: body.enabled, previews_enabled: body.previews_enabled }));
      }
      if (rest === "/schedules" && method === "GET") return ok({ schedules: s.schedules });
      if (rest === "/secrets") {
        if (method === "GET") return ok([...s.secrets.keys()].map((n) => ({ name: n, type: "secret_text" })));
        if (method === "PUT") {
          s.secrets.set(body.name, body.text);
          newVersion(s);
          return ok({ name: body.name, type: "secret_text" });
        }
      }
      if (rest === "/settings" && method === "GET") {
        const bindings = ((s.metadata.bindings as Record<string, unknown>[]) ?? []).map((b) =>
          b.type === "durable_object_namespace" ? { ...b, namespace_id: state.namespaces.find((n) => n.script === name && n.class === b.class_name)?.id } : b,
        );
        return ok({ bindings: [...bindings, ...[...s.secrets.keys()].map((n) => ({ name: n, type: "secret_text" }))] });
      }
    }
    if (method === "GET" && path === `${A}/workers/durable_objects/namespaces`) return ok(state.namespaces);
    if (method === "GET" && path === `${A}/workers/domains`) return ok(state.workerDomains);
    if (method === "PUT" && path === `${A}/workers/domains`) {
      // Attach or update a custom domain, by hostname.
      const at = state.workerDomains.findIndex((d) => d.hostname === body.hostname);
      const d = { id: at >= 0 ? state.workerDomains[at].id : newId(), ...body };
      if (at >= 0) state.workerDomains[at] = d;
      else state.workerDomains.push(d);
      return ok(d);
    }
    if (method === "GET" && path === `${A}/workers/subdomain`) return state.workersSubdomain ? ok({ subdomain: state.workersSubdomain }) : nope(404, 10007);
    if (path === `/zones/${ZONE}/workers/routes`) return list(state.routes);
    r = m(new RegExp(`^/zones/${ZONE}/workers/routes/([0-9a-f]{32})$`));
    if (r) return one(state.routes, r[1]);
    return nope(404, 7003);
  };
  return { fetch, state, writes, log };
}
export type Fake = ReturnType<typeof fakeCloudflare>;

// --- the edge ----------------------------------------------------------------------------------

// The fake team's signing key, one for the whole test run, and its kid.
const TEAM_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 });
const TEAM_KID = "fake-edge-kid";
const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");
function assertion(claims: Record<string, unknown>): string {
  const head = b64u(JSON.stringify({ alg: "RS256", kid: TEAM_KID, typ: "JWT" }));
  const body = b64u(JSON.stringify(claims));
  return `${head}.${body}.${b64u(sign("RSA-SHA256", Buffer.from(`${head}.${body}`), TEAM_KEY.privateKey))}`;
}

const edgeStores = new WeakMap<object, Map<string, ReturnType<typeof memoryNamespace>>>();
// The self-test throwaway's Durable Object data, by namespace id.
const edgeData = new WeakMap<object, Map<string, Map<string, string>>>();

export interface EdgeOptions {
  // Applications Access ignores (a hole in Access, by name).
  uncover?: string[];
  // workers.dev not answering at all.
  silentWorkersDev?: boolean;
  // Hosts served with no Access at all.
  open?: (host: string) => boolean;
  // One method on one path served with no Access (review round 2 of pull request 101, item 3).
  openRoute?: (method: string, host: string, path: string) => boolean;
  // Every request the edge was sent: its method, URL and headers (item 3: no credential among them).
  seen?: { method: string; url: string; headers: Headers }[];
  // The edge not applying Cloudflare-Workers-Version-Overrides (as while a deployment propagates).
  ignoreOverrides?: boolean;
  // The team's Access login page not answering.
  loginDown?: boolean;
  // A version's own answer in place of its code's (a broken build, for the tests): null lets it run.
  serve?: (script: string, version: string, req: Request) => Response | null;
  now?: () => number;
}

// The edge: what a request meets. Access first (the most specific application covering the URL): no
// credentials get a 302 to the team's login for that application's audience; a service token's headers
// get through only when a Service Auth (non_identity) policy on that application names that token and
// its secret is right; an Allow policy never lets a service token through (Access's 403). Then the
// Worker on a route of the host (the real Worker's code, with its secrets and an in-memory Durable
// Object, given Access's assertion), or Pages' deployment for the host. workers.dev and its preview
// hosts give error 1042 unless the script is there with that flag on.
export function fakeEdge(f: Fake, o: EdgeOptions = {}): Fetch {
  const now = o.now ?? (() => Date.now());
  // One Durable Object store per script for the fake account, however many edges are made over it.
  if (!edgeStores.has(f)) edgeStores.set(f, new Map());
  const stores = edgeStores.get(f)!;
  if (!edgeData.has(f)) edgeData.set(f, new Map());
  const doData = edgeData.get(f)!;
  const edge: Fetch = async (url, init = {}) => {
    const u = new URL(url);
    const h = new Headers(init.headers);
    o.seen?.push({ method: String(init.method ?? "GET"), url, headers: h });
    if (u.host === "api.github.com") return new Response(JSON.stringify([{ type: "required_status_checks", parameters: { required_status_checks: ["pytest", "bun", "pr"].map((context) => ({ context, integration_id: 15368 })) } }]));
    const team = `https://${String(f.state.org?.auth_domain ?? "")}`;
    if (`https://${u.host}` === team && u.pathname === "/cdn-cgi/access/certs")
      return new Response(JSON.stringify({ keys: [{ ...TEAM_KEY.publicKey.export({ format: "jwk" }), kid: TEAM_KID, alg: "RS256", use: "sig" }] }));
    // This team's Access login page, as an anonymous visitor sees it.
    if (`https://${u.host}` === team && u.pathname.startsWith("/cdn-cgi/access/login/"))
      return o.loginDown ? new Response("down", { status: 502 }) : new Response("<!doctype html><html><title>Sign in</title></html>", { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    if (u.host.endsWith(".workers.dev")) {
      if (o.silentWorkersDev) throw new Error("no answer");
      const label = u.host.split(".")[0];
      // <script>, or a preview host: <first 8 of a version id>-<script> or <alias>-<script>.
      const direct = f.state.scripts.has(label) ? label : null;
      const scriptName = direct ?? [...f.state.scripts.keys()].find((n) => label.endsWith(`-${n}`));
      const s = scriptName ? f.state.scripts.get(scriptName) : undefined;
      const prefix = scriptName && !direct ? label.slice(0, -scriptName.length - 1) : "";
      const version = s && prefix ? s.versions.find((v) => v.id.replace(/-/g, "").startsWith(prefix) || v.annotations?.["workers/alias"] === prefix) : undefined;
      const on = s && (prefix ? !!version && s.sub.previews_enabled === true : s.sub.enabled === true);
      if (!s || !on) return new Response("error code: 1042", { status: 404, headers: { "content-type": "text/plain" } });
      return run(scriptName!, new Request(url, { method: init.method ?? "GET", headers: h }), version?.id);
    }
    if (o.open?.(u.host)) return new Response("<html>served</html>", { status: 200 });
    if (o.openRoute?.(String(init.method ?? "GET"), u.host, u.pathname)) return new Response(JSON.stringify({ served: true }), { status: 200, headers: { "content-type": "application/json" } });
    const covering = f.state.apps
      .filter((a) => !(o.uncover ?? []).includes(String(a.name)))
      .flatMap((a) => ((a.destinations as { uri: string }[]) ?? []).map((d) => ({ a, uri: d.uri })))
      .filter(({ uri }) => {
        const [host, ...rest] = uri.split("/");
        const p = rest.length ? `/${rest.join("/")}` : "";
        const hostOk = host === u.host || (host.startsWith("*.") && u.host.endsWith(host.slice(1)));
        return hostOk && (!p || u.pathname === p || u.pathname.startsWith(p + "/"));
      })
      .sort((x, y) => y.uri.length - x.uri.length);
    let jwt: string | null = null;
    if (covering.length) {
      const app = covering[0].a;
      const id = h.get("CF-Access-Client-Id");
      const secret = h.get("CF-Access-Client-Secret");
      if (!id || !secret) return new Response(null, { status: 302, headers: { location: `${team}/cdn-cgi/access/login/${u.host}?kid=${app.aud}&redirect_url=${encodeURIComponent(u.pathname)}` } });
      const graceOk = (t: Record<string, unknown>) => typeof t.previous_client_secret === "string" && t.previous_client_secret === secret && Date.parse(String(t.previous_client_secret_expires_at)) > now();
      const tok = f.state.serviceTokens.find((t) => t.client_id === id && (t.client_secret === secret || graceOk(t)));
      const policies = ((app.policies as { id: string }[]) ?? []).map((p) => f.state.policies.find((x) => x.id === p.id)).filter(Boolean) as Row[];
      const names = (p: Row) => ((p.include as { service_token?: { token_id?: string } }[]) ?? []).some((i) => i.service_token?.token_id === tok?.id);
      // Only Service Auth lets a service token in; the same token named on an Allow policy does not.
      const lets = !!tok && policies.some((p) => p.decision === "non_identity" && names(p));
      if (!lets) return new Response(`<html>Forbidden. ${team.slice(8)}/cdn-cgi/access/</html>`, { status: 403, headers: { "content-type": "text/html" } });
      const t = Math.floor(now() / 1000);
      jwt = assertion({ aud: [app.aud], iss: team, common_name: tok!.client_id, sub: "", iat: t, exp: t + 3600, type: "app" });
    }
    const route = f.state.routes.find((r) => {
      const [host, ...rest] = String(r.pattern).split("/");
      const prefix = "/" + rest.join("/").replace(/\*$/, "");
      return host === u.host && u.pathname.startsWith(prefix);
    });
    if (route && f.state.scripts.has(String(route.script))) {
      const fwd = new Headers(h);
      fwd.delete("CF-Access-Client-Secret");
      if (jwt) fwd.set("cf-access-jwt-assertion", jwt);
      // Cloudflare-Workers-Version-Overrides: <script>="<version id>" reaches that version only while
      // it is in the script's current deployment (at 0% too); otherwise the request goes by percentage.
      const over = o.ignoreOverrides ? null : (new RegExp(`(?:^|,)\\s*${String(route.script)}="([0-9a-f-]{36})"`).exec(h.get("cloudflare-workers-version-overrides") ?? "")?.[1] ?? null);
      return run(String(route.script), new Request(url, { method: init.method ?? "GET", headers: fwd, ...(init.body ? { body: init.body } : {}) }), over);
    }
    const ds = f.state.deployments as { id: string; project: string; url: string; aliases: string[]; manifest: Record<string, string>; environment: string }[];
    const hostOf = (x: string) => new URL(x).host;
    // The project a host is under: its production pages.dev host, a host below it, or (the surface's)
    // the custom domain; its production host serves the canonical deployment, any other the newest
    // deployment holding that host.
    const proj = f.state.projects.find((p) => u.host === p.subdomain || u.host.endsWith(`.${String(p.subdomain)}`)) ?? (f.state.domains.some((x) => x.name === u.host) ? f.state.projects.find((p) => p.name === "surface") : undefined);
    const canon = ds.find((d) => d.id === proj?.canonical);
    const d = !proj ? undefined : u.host === proj.subdomain || f.state.domains.some((x) => x.name === u.host) ? canon : [...ds].reverse().find((x) => x.project === proj.name && (hostOf(x.url) === u.host || x.aliases.some((a) => hostOf(a) === u.host)));
    const hash = d?.manifest[u.pathname === "/" ? "/index.html" : u.pathname];
    if (!hash) return new Response("<html>nothing here</html>", { status: 404 });
    return new Response(Buffer.from(f.state.assets.get(hash)!.value, "base64"), { status: 200 });
  };
  async function run(name: string, req: Request, override?: string | null): Promise<Response> {
    const script = f.state.scripts.get(name)!;
    const served = servedVersion(script, override) ?? { id: "", metadata: script.metadata, module: script.module, secrets: script.secrets };
    const s = { ...script, metadata: served.metadata, module: served.module, secrets: served.secrets };
    const replaced = served.id ? o.serve?.(name, served.id, req) : null;
    if (replaced) return replaced;
    if (s.module.includes("surface placeholder")) return new Response(JSON.stringify({ error: "the surface's placeholder: nothing is served yet" }), { status: 503, headers: { "content-type": "application/json" } });
    const canaryLine = /surface canary [0-9a-f]+/.exec(s.module);
    if (canaryLine) return new Response(canaryLine[0], { status: 200 });
    if (s.module.includes("surface live self-test")) {
      // The self-test's Worker: it echoes what Access gave it (the assertion's client id) and the
      // attach header, and keeps one seeded value in its Durable Object: the data lives in the
      // binding's namespace, so it survives a code deploy and is gone with the namespace.
      const a = req.headers.get("cf-access-jwt-assertion");
      let cn: unknown = null;
      let aud: unknown = null;
      if (a) ({ common_name: cn, aud } = JSON.parse(Buffer.from(a.split(".")[1], "base64url").toString()));
      const op = req.headers.get("x-surface-selftest");
      const bound = ((s.metadata.bindings as { type: string; class_name?: string }[]) ?? []).find((b) => b.type === "durable_object_namespace");
      const ns = bound ? f.state.namespaces.find((n) => n.script === name && n.class === bound.class_name) : undefined;
      let seed: string | null = null;
      if (op && ns && exportsOf(s.module).has(String(bound!.class_name))) {
        if (!doData.has(ns.id)) doData.set(ns.id, new Map());
        if (op.startsWith("seed ")) doData.get(ns.id)!.set("seed", op.slice(5));
        seed = doData.get(ns.id)!.get("seed") ?? "";
      }
      const version = /surface self-test version (\w+)/.exec(s.module)?.[1] ?? null;
      return new Response(JSON.stringify({ selftest: true, version, common_name: cn, aud, seed }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (!stores.has(name)) stores.set(name, memoryNamespace());
    const env: Env = { STORE: stores.get(name)!.ns, SNAPSHOT_PUBLIC_KEYS: "", ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "", OWNER_EMAIL: "", PUBLISHER_CLIENT_ID: "", PUBLISHER_TOKEN: "" };
    const vars: Record<string, string> = {};
    for (const b of (s.metadata.bindings as { type: string; name: string; text?: string }[]) ?? []) if (b.type === "plain_text") vars[b.name] = String(b.text ?? "");
    for (const [k, v] of s.secrets) vars[k] = v;
    Object.assign(env, vars);
    return createWorker({ fetch: (u) => edge(u, {}), now }).fetch(req, env);
  }
  return edge;
}

// A Durable Object namespace in memory: one SnapshotStore per name, its storage a Map, and
// blockConcurrencyWhile a real lock, as the runtime gives it.
export function memoryNamespace() {
  const maps = new Map<string, Map<string, unknown>>();
  const objects = new Map<string, SnapshotStore>();
  const objectOf = (name: string) => {
    if (!objects.has(name)) {
      const m = maps.get(name) ?? new Map<string, unknown>();
      maps.set(name, m);
      let chain: Promise<unknown> = Promise.resolve();
      const state = {
        storage: { get: async (k: string) => m.get(k), put: async (k: string, v: unknown) => void m.set(k, structuredClone(v)), delete: async (k: string) => m.delete(k) },
        blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
          const r = chain.then(fn, fn);
          chain = r.catch(() => {});
          return r;
        },
      };
      objects.set(name, new SnapshotStore(state));
    }
    return objects.get(name)!;
  };
  return { maps, ns: { idFromName: (n: string) => n, get: (id: unknown) => ({ fetch: (r: Request) => objectOf(String(id)).fetch(r) }) } };
}

// For the tests: Cloudflare's API in memory, the calls the setup, the deploy, its cleanup, the smoke test
// and the Pi make, with the shapes the API documents (an envelope of success, result and result_info).
// A token it minted may do only what its permission groups allow (a path prefix a group), until it is
// revoked or expires; the owner's setup token may do anything. Made-up values only.
import type { Fetch } from "./cloudflare";

export const ACCOUNT = "0123456789abcdef0123456789abcdef";
export const ZONE = "fedcba9876543210fedcba9876543210";
export const OWNER = "owner@example.com";
export const SETUP_TOKEN = ["setup", "token", "example"].join("-");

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
  now?: () => number;
}

export function fakeCloudflare(opts: FakeOptions = {}) {
  const now = opts.now ?? (() => Date.now());
  const state = {
    zones: [{ id: ZONE, name: opts.zoneName ?? "example.com", status: opts.zoneStatus ?? "active", account: { id: ACCOUNT } }] as Row[],
    projects: [] as Row[],
    domains: [] as Row[],
    domainReads: 0,
    dns: [] as Row[],
    org: (opts.org ? { auth_domain: "example-team.cloudflareaccess.com", name: "example-team" } : null) as Record<string, unknown> | null,
    idps: [] as Row[],
    policies: [] as Row[],
    apps: [] as Row[],
    serviceTokens: [] as (Row & { client_secret?: string })[],
    tokens: [] as Row[],
    // The Worker scripts by name: their metadata, module, secrets, flags and schedules.
    scripts: new Map<string, { metadata: Record<string, unknown>; module: string; migration_tag?: string; classes: Set<string>; secrets: Map<string, string>; sub: { enabled: unknown; previews_enabled: unknown }; schedules: { cron: string }[] }>(),
    routes: [] as Row[],
    // Durable Object classes whose data a migration or a script's deletion destroyed (never, by the
    // deploy's rule).
    destroyed: [] as string[],
    deployments: [] as Row[],
    // Pages' asset store: hash to its base64 and content type; the upload tokens it gave.
    assets: new Map<string, { value: string; contentType: string }>(),
    uploadJwts: new Set<string>(),
    workersSubdomain: "example-sub" as string | null,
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
    const isForm = init.body instanceof FormData;
    const body = init.body && !isForm ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") writes.push(`${method} ${path}`);
    const m = (re: RegExp) => re.exec(path);
    if (method === "GET" && path === "/accounts") return ok([{ id: ACCOUNT, name: "example" }]);
    if (method === "GET" && path === "/zones") return ok(state.zones.filter((z) => z.name === u.searchParams.get("name")));
    // Pages.
    if (path === `${A}/pages/projects`) {
      if (method === "GET") return ok(state.projects);
      const p = { id: newId(), name: body.name, subdomain: "surface-x1.pages.dev", production_branch: body.production_branch };
      state.projects.push(p);
      return ok(p);
    }
    if (path === `${A}/pages/projects/surface`) {
      const p = state.projects[0];
      return method === "GET" ? (p ? ok(p) : nope(404, 8000007)) : nope(405);
    }
    if (path === `${A}/pages/projects/surface/domains`) {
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
      if (opts.pagesMakesCname && !state.dns.some((r) => r.name === body.name))
        state.dns.push({ id: newId(), type: "CNAME", name: body.name, content: state.projects[0]?.subdomain ?? "surface-x1.pages.dev", proxied: true });
      return ok(d);
    }
    if (path === `${A}/pages/projects/surface/upload-token` && method === "GET") {
      const jwt = `upload.${newId()}.jwt`;
      state.uploadJwts.add(jwt);
      return ok({ jwt });
    }
    if (path === "/pages/assets/check-missing" && method === "POST") return ok((body.hashes as string[]).filter((h) => !state.assets.has(h)));
    if (path === "/pages/assets/upload" && method === "POST") {
      for (const a of body as { key: string; value: string; metadata: { contentType: string }; base64: boolean }[]) {
        if (!a.base64 || !/^[0-9a-f]{32}$/.test(a.key)) return nope(400);
        state.assets.set(a.key, { value: a.value, contentType: a.metadata.contentType });
      }
      return ok(null);
    }
    if (path === "/pages/assets/upsert-hashes" && method === "POST") return ok(null);
    if (path === `${A}/pages/projects/surface/deployments`) {
      if (method === "GET") return ok(state.deployments);
      if (!isForm) return nope(400);
      const f = init.body as FormData;
      const manifest = JSON.parse(String(f.get("manifest"))) as Record<string, string>;
      if (Object.values(manifest).some((h) => !state.assets.has(h))) return nope(400, 8000096);
      const branch = String(f.get("branch") ?? "main");
      const headers = f.get("_headers");
      const id = uuid();
      const sub = String(state.projects[0]?.subdomain);
      const production = branch === String(state.projects[0]?.production_branch);
      const d = {
        id,
        url: `https://${id.slice(0, 8)}.${sub}`,
        aliases: production ? [`https://${sub}`] : [`https://${branch}.${sub}`],
        environment: production ? "production" : "preview",
        deployment_trigger: { metadata: { branch } },
        manifest,
        headers: headers instanceof Blob ? await headers.text() : null,
      };
      state.deployments.push(d);
      return ok(d);
    }
    // Another project (made by hand): no deployments, no domains.
    const other = new RegExp(`^${A}/pages/projects/([a-z0-9-]+)/(deployments|domains)$`).exec(path);
    if (other && other[1] !== "surface" && method === "GET" && state.projects.some((p) => p.name === other[1])) return ok([]);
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
      if (method === "GET") return ok(state.serviceTokens.map(({ client_secret: _s, ...t }) => t));
      const made = now();
      const hours = Number(/^(\d+)h$/.exec(String(body.duration))?.[1] ?? 8760);
      const t = {
        id: newId(),
        name: body.name,
        client_id: `${newId()}.access`,
        client_secret: newId() + newId(),
        duration: body.duration,
        created_at: new Date(made).toISOString(),
        expires_at: new Date(made + hours * 3_600_000).toISOString(),
      };
      state.serviceTokens.push(t);
      return ok(t);
    }
    r = m(new RegExp(`^${A}/access/service_tokens/([0-9a-f]{32})$`));
    if (r) return one(state.serviceTokens, r[1]);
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
        const keep = ((meta.keep_bindings as string[]) ?? []).includes("secret_text");
        state.scripts.set(name, {
          metadata: meta,
          module: text,
          migration_tag: tag,
          classes,
          secrets: keep && s ? s.secrets : new Map(),
          sub: s?.sub ?? { enabled: true, previews_enabled: true },
          schedules: s?.schedules ?? [],
        });
        return ok({ id: name });
      }
      if (!s) return nope(404, 10007);
      if (rest === "" && method === "DELETE") {
        if (s.classes.size) state.destroyed.push(...[...s.classes].map((c) => `${name} ${c}`));
        state.scripts.delete(name);
        return ok({ id: name });
      }
      const sec = /^\/secrets\/([A-Za-z0-9_]+)$/.exec(rest);
      if (sec && method === "DELETE") {
        if (!s.secrets.delete(sec[1])) return nope(404, 10056);
        return ok(null);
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
          return ok({ name: body.name, type: "secret_text" });
        }
      }
      if (rest === "/settings" && method === "GET")
        return ok({ bindings: [...((s.metadata.bindings as unknown[]) ?? []), ...[...s.secrets.keys()].map((n) => ({ name: n, type: "secret_text" }))] });
    }
    if (method === "GET" && path === `${A}/workers/subdomain`) return state.workersSubdomain ? ok({ subdomain: state.workersSubdomain }) : nope(404, 10007);
    if (path === `/zones/${ZONE}/workers/routes`) return list(state.routes);
    r = m(new RegExp(`^/zones/${ZONE}/workers/routes/([0-9a-f]{32})$`));
    if (r) return one(state.routes, r[1]);
    return nope(404, 7003);
  };
  return { fetch, state, writes, log };
}

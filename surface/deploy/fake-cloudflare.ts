// For the tests: Cloudflare's API in memory, the calls the setup, the smoke test and the Pi make, with
// the shapes the API documents (an envelope of success, result and result_info). Made-up values only.
import type { Fetch } from "./cloudflare";

export const ACCOUNT = "0123456789abcdef0123456789abcdef";
export const ZONE = "fedcba9876543210fedcba9876543210";
export const OWNER = "owner@example.com";

type Row = Record<string, unknown> & { id: string };
let counter = 0;
const newId = () => (++counter).toString(16).padStart(32, "0");

export function fakeCloudflare(opts: { zoneName?: string; zoneStatus?: string; org?: boolean; pagesMakesCname?: boolean; noScript?: boolean } = {}) {
  const state = {
    zones: [{ id: ZONE, name: opts.zoneName ?? "example.com", status: opts.zoneStatus ?? "active", account: { id: ACCOUNT } }] as Row[],
    projects: [] as Row[],
    domains: [] as Row[],
    dns: [] as Row[],
    org: (opts.org ? { auth_domain: "example-team.cloudflareaccess.com", name: "example-team" } : null) as Record<string, unknown> | null,
    idps: [] as Row[],
    policies: [] as Row[],
    apps: [] as Row[],
    serviceTokens: [] as (Row & { client_secret?: string })[],
    tokens: [] as Row[],
    secrets: new Map<string, string>(),
    settings: { bindings: [] as Record<string, unknown>[] },
    scriptSubdomain: { enabled: false, previews_enabled: false },
    deployments: [] as Row[],
    scriptExists: !opts.noScript,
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
  const ok = (result: unknown, status = 200) =>
    new Response(JSON.stringify({ success: true, errors: [], result, result_info: { page: 1, total_pages: 1 } }), { status });
  const nope = (status: number, code = 1000) => new Response(JSON.stringify({ success: false, errors: [{ code, message: "no" }], result: null }), { status });
  const fetch: Fetch = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/client\/v4/, "");
    const method = String(init.method ?? "GET");
    const auth = new Headers(init.headers).get("authorization") ?? "";
    if (!/^Bearer \S+$/.test(auth)) return nope(401, 10000);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") writes.push(`${method} ${path}`);
    const A = `/accounts/${ACCOUNT}`;
    const m = (re: RegExp) => re.exec(path);
    if (method === "GET" && path === "/accounts") return ok([{ id: ACCOUNT, name: "example" }]);
    if (method === "GET" && path === "/zones") return ok(state.zones.filter((z) => z.name === u.searchParams.get("name")));
    if (path === `${A}/pages/projects/surface`) {
      const p = state.projects[0];
      return method === "GET" ? (p ? ok(p) : nope(404, 8000007)) : nope(405);
    }
    if (path === `${A}/pages/projects` && method === "POST") {
      const p = { id: newId(), name: body.name, subdomain: "surface-x1.pages.dev", production_branch: body.production_branch };
      state.projects.push(p);
      return ok(p);
    }
    if (path === `${A}/pages/projects/surface/domains`) {
      if (method === "GET") return ok(state.domains);
      const d = { id: newId(), name: body.name };
      state.domains.push(d);
      // With the zone in the same account, Pages makes the custom domain's CNAME itself (fix 7).
      if (opts.pagesMakesCname && !state.dns.some((r) => r.name === body.name))
        state.dns.push({ id: newId(), type: "CNAME", name: body.name, content: state.projects[0]?.subdomain ?? "surface-x1.pages.dev", proxied: true });
      return ok(d);
    }
    if (path === `${A}/pages/projects/surface/deployments`) return ok(state.deployments);
    if (path === `/zones/${ZONE}/dns_records`) {
      if (method === "GET") return ok(state.dns.filter((r) => r.name === u.searchParams.get("name")));
      const r = { id: newId(), ...body };
      state.dns.push(r);
      return ok(r);
    }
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
      const t = { id: newId(), name: body.name, client_id: `${newId()}.access`, client_secret: newId() + newId(), duration: body.duration };
      state.serviceTokens.push(t);
      return ok(t);
    }
    r = m(new RegExp(`^${A}/access/service_tokens/([0-9a-f]{32})$`));
    if (r) return one(state.serviceTokens, r[1]);
    // Account-owned tokens (fix 1a): the user-level token API is never called.
    if (method === "GET" && path === `${A}/tokens/permission_groups`) return ok(state.groups);
    if (method === "POST" && path === `${A}/tokens`) {
      const t = { id: newId(), ...body, value: "minted-" + newId() };
      state.tokens.push(t);
      return ok(t);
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
    if (method === "PUT" && path === `${A}/workers/scripts/surface-snapshot/secrets`) {
      state.secrets.set(body.name, body.text);
      return ok({ name: body.name, type: "secret_text" });
    }
    if (method === "GET" && path === `${A}/workers/scripts/surface-snapshot/settings`)
      return ok({ bindings: [...state.settings.bindings, ...[...state.secrets.keys()].map((name) => ({ name, type: "secret_text" }))] });
    if (method === "GET" && path === `${A}/workers/scripts/surface-snapshot/subdomain`) return state.scriptExists ? ok(state.scriptSubdomain) : nope(404, 10007);
    if (method === "GET" && path === `${A}/workers/subdomain`) return ok({ subdomain: "example-sub" });
    return nope(404, 7003);
  };
  return { fetch, state, writes };
}

// The after-deploy check's decisions (surface/check-live.ts), against a made-up Cloudflare in memory.
import { describe, expect, test } from "bun:test";
import { checkLive, coverageProblem, INGEST_LOGIN, pagesProblem, PREVIEW_PROBE, ownerPolicyProblem, refusalProblem, report, ROLLBACK, servicePolicyProblem, settingsFromEnv, type App, type Fetch, type Settings } from "./check-live";

// Made-up values only.
const TEAM = "https://example-team.cloudflareaccess.com";
const OWNER = "owner@example.com";
const TOKEN_ID = "service-token-id-example";
const S: Settings = {
  appHost: "surface.example.com",
  ingestHost: "ingest.example.com",
  buildId: "0123abcd",
  ownerAccessToken: "owner-access-token-example",
  owner: OWNER,
  team: TEAM,
  appAccessId: "app-access-example",
  ingestAccessId: "ingest-access-example",
  exporterTokenId: TOKEN_ID,
  workersSubdomain: "example",
  pagesProject: "surface",
  apiToken: "read-token-example",
  account: "account-example",
};
const ownerPolicy = { decision: "allow", include: [{ email: { email: OWNER } }], exclude: [], require: [] };
const servicePolicy = { decision: "non_identity", include: [{ service_token: { token_id: TOKEN_ID } }], exclude: [], require: [] };
const APPS: App[] = [
  { id: S.appAccessId, domain: "surface.example.com", policies: [ownerPolicy] },
  { id: S.ingestAccessId, domain: "ingest.example.com", policies: [servicePolicy] },
  { id: "elsewhere", domain: "other.example.net", policies: [] },
];
const API = `https://api.cloudflare.com/client/v4/accounts/${S.account}`;
const challenge = () =>
  new Response(null, { status: 302, headers: { location: `${TEAM}/cdn-cgi/access/login/surface.example.com?kid=x`, "cache-control": "private, max-age=0, no-store, no-cache, must-revalidate" } });
const serviceRefusal = () => new Response("Forbidden", { status: 403, headers: { "cf-access-domain": "example-team.cloudflareaccess.com", "cache-control": "no-store" } });

// A Cloudflare that passes every check; `over` replaces one answer by URL. Every request is recorded.
function cloudflare(over: Record<string, () => Response> = {}, apps: App[] = APPS) {
  const seen: { url: string; method: string; headers: Record<string, string> }[] = [];
  const f: Fetch = async (url, init) => {
    seen.push({ url, method: init?.method ?? "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    if (over[url]) return over[url]();
    if (url.startsWith(`${API}/access/apps?`)) return Response.json({ success: true, result: apps, result_info: { total_pages: 1 } });
    if (url.startsWith(`${API}/access/apps/`)) {
      const app = apps.find((a) => url.endsWith(`/${a.id}`));
      return app ? Response.json({ success: true, result: app }) : Response.json({ success: false }, { status: 404 });
    }
    if (url === "https://surface.example.com/build-id.txt")
      return new Headers(init?.headers).get("cf-access-token") === S.ownerAccessToken ? new Response(`${S.buildId}\n`) : challenge();
    if (url.startsWith("https://surface.example.com/")) return challenge();
    if (url.startsWith("https://ingest.example.com/")) return serviceRefusal();
    if (url.endsWith(".workers.dev/snapshot")) return new Response("error code: 1042", { status: 404 });
    // The pages.dev hostnames, behind Access (the project's own application, previews included).
    if (/^https:\/\/([a-z0-9-]+\.)?surface\.pages\.dev\//.test(url)) return challenge();
    return new Response("unexpected", { status: 599 });
  };
  return { f, seen };
}
const noWait = async () => {};
const failures = async (over: Record<string, () => Response> = {}, apps: App[] = APPS) =>
  (await checkLive(S, cloudflare(over, apps).f, noWait)).filter((l) => !l.ok).map((l) => l.text);

describe("the after-deploy check", () => {
  test("everything as it should be passes, one line per check", async () => {
    const lines = await checkLive(S, cloudflare().f, noWait);
    expect(lines.every((l) => l.ok)).toBe(true);
    expect(lines).toHaveLength(14);
    const r = report(lines);
    expect(r.code).toBe(0);
    expect(r.text).toHaveLength(15);
  });

  test("it never writes: every request is a GET; the API token goes only to the API, the owner's Access token only to the build id", async () => {
    const { f, seen } = cloudflare();
    await checkLive(S, f, noWait);
    expect(seen.every((r) => r.method === "GET")).toBe(true);
    for (const r of seen) {
      expect([r.url, "authorization" in r.headers]).toEqual([r.url, r.url.startsWith("https://api.cloudflare.com/")]);
      expect([r.url, "cf-access-token" in r.headers]).toEqual([r.url, r.url === "https://surface.example.com/build-id.txt"]);
      // Nothing of the exporter's credentials is ever sent.
      for (const h of ["cf-access-client-id", "cf-access-client-secret", "x-surface-publisher"]) expect(h in r.headers).toBe(false);
    }
    const src = await Bun.file(new URL("./check-live.ts", import.meta.url)).text();
    for (const name of ["SURFACE_ACCESS_CLIENT_ID", "SURFACE_ACCESS_CLIENT_SECRET", "SURFACE_PUBLISHER_TOKEN", "CLOUDFLARE_API_TOKEN"]) expect(src).not.toContain(name);
    expect(src).not.toMatch(/method:\s*"(PUT|POST|DELETE|PATCH)"/);
  });

  test("any failure exits non-zero and names the dashboard rollback", async () => {
    const r = report(await checkLive(S, cloudflare({ "https://surface.example.com/build-id.txt": () => new Response("older") }).f, noWait));
    expect(r.code).toBe(1);
    expect(r.text.at(-1)).toContain(ROLLBACK);
    expect(ROLLBACK).toMatch(/dashboard rollback .* restores the last good deployment/);
  });

  test("the app hostname must serve the expected build id", async () => {
    expect(await failures({ "https://surface.example.com/build-id.txt": () => new Response("older") })).toEqual([
      'https://surface.example.com/build-id.txt does not serve the expected build id (it serves "older")',
    ]);
    expect((await failures({ "https://surface.example.com/build-id.txt": () => challenge() }))[0]).toMatch(/not read: 302/);
  });

  test("each data route, anonymous, must be Access's refusal with no-store", async () => {
    for (const url of ["https://surface.example.com/snapshot", "https://surface.example.com/snapshot?x", "https://surface.example.com/snapshot/digest", "https://ingest.example.com/snapshot", "https://ingest.example.com/snapshot/digest"]) {
      expect(await failures({ [url]: () => Response.json({ error: "x" }, { status: 403 }) })).toEqual([`GET ${url} without credentials was not refused by Access: 403, but not from Access`]);
      expect((await failures({ [url]: () => Response.json({}) }))[0]).toMatch(/served without Access/);
    }
    for (const url of ["https://surface.example.com/snapshot", "https://surface.example.com/snapshot?x", "https://surface.example.com/snapshot/digest"])
      expect(await failures({ [url]: () => new Response(null, { status: 302, headers: { location: `${TEAM}/cdn-cgi/access/login/x` } }) })).toEqual([`GET ${url} has no Cache-Control no-store`]);
  });

  test("round 1 of pull request 109, item 3: on the ingest hostname a 302 to a login page is wrong (the policy must be Service Auth, not Allow)", async () => {
    for (const url of ["https://ingest.example.com/snapshot", "https://ingest.example.com/snapshot/digest"])
      for (const status of [302, 303, 307]) {
        const login = () => new Response(null, { status, headers: { location: `${TEAM}/cdn-cgi/access/login/ingest.example.com?kid=x`, "cache-control": "no-store" } });
        expect(await failures({ [url]: login })).toEqual([`GET ${url} without credentials was not refused by Access: ${status}: ${INGEST_LOGIN}`]);
      }
    expect(INGEST_LOGIN).toMatch(/Service Auth, not Allow/);
    // The same redirect on the app hostname is the right refusal there.
    expect(refusalProblem(challenge(), TEAM, true)).toBeNull();
    expect(refusalProblem(challenge(), TEAM, false)).toBe(`302: ${INGEST_LOGIN}`);
    expect(refusalProblem(serviceRefusal(), TEAM, false)).toBeNull();
  });

  test("round 1 of pull request 109, item 6: whether pages.dev is open is reported", async () => {
    const prod = "https://surface.pages.dev/build-id.txt";
    const main = "https://main.surface.pages.dev/build-id.txt";
    const preview = `https://${PREVIEW_PROBE}.surface.pages.dev/build-id.txt`;
    const lines = await checkLive(S, cloudflare().f, noWait);
    for (const u of [prod, main, preview]) expect(lines.find((l) => l.text.startsWith(u))?.text).toMatch(/pages\.dev is closed: .* refused by Access/);
    // Served without Access: open, on each hostname.
    for (const u of [prod, main, preview]) {
      const f = await failures({ [u]: () => new Response("0123abcd\n") });
      expect([u, f.length, f[0]]).toEqual([u, 1, expect.stringMatching(/^pages\.dev is open: .* answered 200 without Access; turn on Access/)]);
    }
    // Previews off, no Access on them: a 404 on an alias is closed, and says previews must stay off.
    const off = await checkLive(S, cloudflare({ [preview]: () => new Response("not found", { status: 404 }), [main]: () => new Response("not found", { status: 404 }) }).f, noWait);
    expect(off.every((l) => l.ok)).toBe(true);
    expect(off.find((l) => l.text.startsWith(preview))?.text).toMatch(/no deployment .* previews must stay off/);
    // A 404 on the production pages.dev hostname isn't Access's refusal: reported as open.
    expect((await failures({ [prod]: () => new Response("x", { status: 404 }) }))[0]).toMatch(/pages\.dev is open: the production pages\.dev hostname answered 404/);
    expect(pagesProblem(null, TEAM, "preview").problem).toMatch(/unknown/);
  });

  test("workers.dev must answer, and never as the Worker", async () => {
    const dev = "https://surface-snapshot.example.workers.dev/snapshot";
    expect((await failures({ [dev]: () => Response.json({ error: "x" }, { status: 404, headers: { "cache-control": "private, no-store" } }) }))[0]).toMatch(/answered as the Worker/);
    expect((await failures({ [dev]: () => new Response("ok") }))[0]).toMatch(/answered as the Worker \(200\)/);
  });

  test("the Access applications must be one per hostname, each with its one policy", async () => {
    const extra = [...APPS, { id: "path-app", domain: "surface.example.com/snapshot", policies: [ownerPolicy] }];
    expect(await failures({}, extra)).toEqual(["2 Access applications cover the app hostname, not exactly one"]);
    const wild = [...APPS, { id: "wild", domain: "*.example.com", policies: [ownerPolicy] }];
    expect(await failures({}, wild)).toEqual(["2 Access applications cover the app hostname, not exactly one", "2 Access applications cover the ingest hostname, not exactly one"]);
    const twoPolicies = [{ ...APPS[0], policies: [ownerPolicy, servicePolicy] }, APPS[1]];
    expect(await failures({}, twoPolicies)).toEqual(["the app Access application has 2 policies, not exactly one"]);
    expect(await failures({ [`${API}/access/apps?per_page=100&page=1`]: () => Response.json({ success: false }, { status: 403 }) })).toEqual(["the account's Access applications could not be listed (HTTP 403)"]);
  });
});

describe("one Access application per hostname, on the whole hostname", () => {
  test("none, two, the wrong one, or one on a path are named", () => {
    expect(coverageProblem(APPS, "surface.example.com", S.appAccessId, "app")).toBeNull();
    expect(coverageProblem([], "surface.example.com", S.appAccessId, "app")).toMatch(/0 Access applications/);
    expect(coverageProblem([{ id: "other", domain: "surface.example.com" }], "surface.example.com", S.appAccessId, "app")).toMatch(/not the one named/);
    expect(coverageProblem([{ id: S.appAccessId, domain: "surface.example.com/snapshot" }], "surface.example.com", S.appAccessId, "app")).toMatch(/on a path/);
    expect(coverageProblem([{ id: S.appAccessId, domain: "surface.example.com", self_hosted_domains: ["surface.example.com/x"] }], "surface.example.com", S.appAccessId, "app")).toMatch(/on a path/);
    expect(coverageProblem([{ id: S.appAccessId, destinations: [{ type: "public", uri: "Surface.Example.com/" }] }], "surface.example.com", S.appAccessId, "app")).toBeNull();
    // A sibling hostname that only shares a suffix is not covered.
    expect(coverageProblem([...APPS, { id: "x", domain: "notsurface.example.com" }], "surface.example.com", S.appAccessId, "app")).toBeNull();
  });
});

describe("the two policies, read", () => {
  const owner = (over: Record<string, unknown>) => ({ policies: [{ ...ownerPolicy, ...over }] });
  const service = (over: Record<string, unknown>) => ({ policies: [{ ...servicePolicy, ...over }] });
  test("the app hostname: allow, the owner's email alone", () => {
    expect(ownerPolicyProblem(owner({}), OWNER)).toBeNull();
    expect(ownerPolicyProblem(owner({ include: [{ email: { email: "Owner@Example.com" } }] }), OWNER)).toBeNull();
    expect(ownerPolicyProblem({}, OWNER)).toMatch(/could not be read/);
    expect(ownerPolicyProblem(owner({ decision: "bypass" }), OWNER)).toMatch(/not allow/);
    expect(ownerPolicyProblem(owner({ include: [{ everyone: {} }] }), OWNER)).toMatch(/not one email address/);
    expect(ownerPolicyProblem(owner({ include: [{ email: { email: OWNER } }, { service_token: { token_id: TOKEN_ID } }] }), OWNER)).toMatch(/not exactly one rule/);
    expect(ownerPolicyProblem(owner({ include: [{ email: { email: "other@example.com" } }] }), OWNER)).toMatch(/other than the owner's/);
    expect(ownerPolicyProblem(owner({ exclude: [{ email: { email: "x@example.com" } }] }), OWNER)).toMatch(/exclude/);
    expect(ownerPolicyProblem(owner({ require: [{ country: { country_code: "GB" } }] }), OWNER)).toMatch(/require/);
  });
  test("the ingest hostname: Service Auth, the exporter's service token alone", () => {
    expect(servicePolicyProblem(service({}), TOKEN_ID)).toBeNull();
    expect(servicePolicyProblem(service({ decision: "allow" }), TOKEN_ID)).toMatch(/not non_identity/);
    expect(servicePolicyProblem(service({ include: [{ any_valid_service_token: {} }] }), TOKEN_ID)).toMatch(/not one service token/);
    expect(servicePolicyProblem(service({ include: [{ service_token: { token_id: "another" } }] }), TOKEN_ID)).toMatch(/other than the exporter's/);
    expect(servicePolicyProblem(service({ include: [{ email: { email: OWNER } }] }), TOKEN_ID)).toMatch(/not one service token/);
    expect(servicePolicyProblem({ policies: [servicePolicy, ownerPolicy] }, TOKEN_ID)).toMatch(/2 policies/);
  });
});

describe("Access's refusal, told from anything else", () => {
  test("a redirect to this team's sign-in, or Access's own 401 or 403", () => {
    expect(refusalProblem(challenge(), TEAM)).toBeNull();
    expect(refusalProblem(serviceRefusal(), TEAM)).toBeNull();
    expect(refusalProblem(null, TEAM)).toBe("no answer");
    expect(refusalProblem(new Response(null, { status: 302, headers: { location: `${TEAM}/elsewhere` } }), TEAM)).toMatch(/not to its sign-in/);
    expect(refusalProblem(new Response(null, { status: 302, headers: { location: "https://evil.example.net/cdn-cgi/access/login/x" } }), TEAM)).toMatch(/not this team's Access/);
    expect(refusalProblem(new Response(null, { status: 404 }), TEAM)).toBe("404");
  });
});

describe("the settings", () => {
  const env = {
    SURFACE_APP_HOST: "Surface.Example.com",
    SURFACE_INGEST_HOST: "ingest.example.com",
    SURFACE_BUILD_ID: "b",
    SURFACE_OWNER_ACCESS_TOKEN: "o",
    SURFACE_OWNER_EMAIL: OWNER,
    SURFACE_ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com/",
    SURFACE_APP_ACCESS_APP_ID: "a",
    SURFACE_INGEST_ACCESS_APP_ID: "i",
    SURFACE_EXPORTER_SERVICE_TOKEN_ID: "t",
    SURFACE_WORKERS_SUBDOMAIN: "w",
    SURFACE_PAGES_PROJECT: "surface",
    SURFACE_CHECK_API_TOKEN: "r",
    CLOUDFLARE_ACCOUNT_ID: "c",
  };
  test("each one is needed, by name only; the hostnames are plain and different; the team domain takes one form", () => {
    const s = settingsFromEnv(env);
    if (Array.isArray(s)) throw new Error("settings refused");
    expect([s.team, s.appHost]).toEqual([TEAM, "surface.example.com"]);
    expect(settingsFromEnv({ ...env, SURFACE_OWNER_EMAIL: " " })).toEqual(["SURFACE_OWNER_EMAIL"]);
    expect(settingsFromEnv({ ...env, SURFACE_INGEST_HOST: "surface.example.com" })).toEqual(["SURFACE_INGEST_HOST (the same as SURFACE_APP_HOST)"]);
    expect(settingsFromEnv({ ...env, SURFACE_APP_HOST: "https://surface.example.com/" })).toEqual(["SURFACE_APP_HOST (not a plain hostname)"]);
    expect(settingsFromEnv({ ...env, SURFACE_PAGES_PROJECT: "" })).toEqual(["SURFACE_PAGES_PROJECT"]);
    expect(settingsFromEnv({ ...env, SURFACE_PAGES_PROJECT: "surface.pages.dev" })).toEqual(["SURFACE_PAGES_PROJECT (not a Pages project name)"]);
  });
});

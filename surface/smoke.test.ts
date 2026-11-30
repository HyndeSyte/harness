// The smoke test's decisions (surface/smoke.ts), against a made-up Cloudflare in memory.
import { describe, expect, test } from "bun:test";
import { challengeProblem, policyProblem, ROUTES, settingsFromEnv, smoke, type Fetch, type Settings } from "./smoke";

// Made-up values only.
const TEAM = "https://example-team.cloudflareaccess.com";
const AUD = "a".repeat(64);
const OWNER = "owner@example.com";
const S: Settings = {
  hostname: "surface.example.com",
  buildId: "0123abcd.42",
  deploymentUrl: "https://1a2b3c4d.surface.pages.dev",
  team: TEAM,
  appId: "app-id-example",
  owner: OWNER,
  workersSubdomain: "example",
  token: "token-example",
  account: "account-example",
};
const ownerPolicy = { decision: "allow", include: [{ email: { email: OWNER } }], exclude: [], require: [] };
const challenge = (aud = AUD) =>
  new Response(null, {
    status: 302,
    headers: { location: `${TEAM}/cdn-cgi/access/login/surface.example.com?kid=${aud}&redirect_url=%2F`, "cache-control": "private, max-age=0, no-store, no-cache, must-revalidate" },
  });

// A Cloudflare that passes every check; `over` replaces one answer by URL (and method).
function cloudflare(over: Record<string, () => Response> = {}): Fetch {
  return async (url, init) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    if (over[key]) return over[key]();
    if (url.startsWith("https://api.cloudflare.com/")) return Response.json({ success: true, result: { aud: AUD, policies: [ownerPolicy] } });
    if (url === `${S.deploymentUrl}/build-id.txt`) return new Response(`${S.buildId}\n`);
    if (url.startsWith("https://surface.example.com/")) return challenge();
    if (url.endsWith(".workers.dev/snapshot")) return new Response("error code: 1042", { status: 404 });
    return new Response("unexpected", { status: 599 });
  };
}
const noWait = async () => {};
const run = async (over: Record<string, () => Response> = {}, s: Settings = S) => {
  try {
    await smoke(s, cloudflare(over), noWait);
    return "passed";
  } catch (e) {
    return (e as Error).message;
  }
};

describe("the smoke test", () => {
  test("everything as it should be passes, each check named", async () => {
    expect(await smoke(S, cloudflare(), noWait)).toHaveLength(5);
  });

  test("the custom domain must give Access's challenge for this application", async () => {
    expect(await run({ "GET https://surface.example.com/": () => new Response("<html>app</html>") })).toMatch(/did not give Access's sign-in challenge: 200, served without Access/);
    expect(await run({ "GET https://surface.example.com/": () => challenge("b".repeat(64)) })).toMatch(/another Access application/);
    expect(await run({ "GET https://surface.example.com/": () => new Response(null, { status: 302, headers: { location: "https://evil.example.net/cdn-cgi/access/login/x" } }) })).toMatch(/not this team's Access/);
  });

  test("the new deployment must serve this run's build id", async () => {
    expect(await run({ [`GET ${S.deploymentUrl}/build-id.txt`]: () => new Response("older.1") })).toMatch(/does not serve this build \(build id differs\)/);
    expect(await run({ [`GET ${S.deploymentUrl}/build-id.txt`]: () => new Response("no", { status: 404 }) })).toMatch(/build id not read, 404/);
  });

  test("each Worker route without credentials must be Access's refusal, with no-store", async () => {
    for (const [method, path] of ROUTES) {
      const url = `https://surface.example.com${path}`;
      expect(await run({ [`${method} ${url}`]: () => Response.json({ error: "x" }, { status: 403 }) })).toMatch(new RegExp(`${method} .* was not refused by Access: 403, but not from Access`));
      expect(await run({ [`${method} ${url}`]: () => Response.json({}, { status: 200 }) })).toMatch(/served without Access/);
      expect(await run({ [`${method} ${url}`]: () => new Response(null, { status: 302, headers: { location: `${TEAM}/cdn-cgi/access/login/x` } }) })).toMatch(/has no Cache-Control no-store/);
    }
    // Access's own 403 (its header names the team) counts as refused.
    const own = () => new Response("Forbidden", { status: 403, headers: { "cf-access-domain": "example-team.cloudflareaccess.com", "cache-control": "no-store" } });
    expect(await run({ "PUT https://surface.example.com/snapshot": own })).toBe("passed");
  });

  test("workers.dev must answer, and never as the Worker", async () => {
    const dev = "GET https://surface-snapshot.example.workers.dev/snapshot";
    expect(await run({ [dev]: () => Response.json({ error: "x" }, { status: 403, headers: { "cache-control": "private, no-store" } }) })).toMatch(/answered as the Worker/);
    expect(await run({ [dev]: () => new Response("ok") })).toMatch(/answered as the Worker \(200\)/);
    const silent: Fetch = async (url, init) => {
      if (url.endsWith(".workers.dev/snapshot")) throw new Error("no such host");
      return cloudflare()(url, init);
    };
    expect(await smoke(S, silent, noWait).catch((e) => e.message)).toMatch(/gave no answer at all/);
  });

  test("the Access application must read back with the owner's policy alone", async () => {
    const api = `GET https://api.cloudflare.com/client/v4/accounts/${S.account}/access/apps/${S.appId}`;
    const app = (result: unknown, ok = true) => () => Response.json({ success: ok, result }, { status: ok ? 200 : 403 });
    expect(await run({ [api]: app(null, false) })).toMatch(/could not be read \(HTTP 403\)/);
    expect(await run({ [api]: app({ aud: AUD, policies: [ownerPolicy, ownerPolicy] }) })).toMatch(/2 policies/);
    expect(await run({ [api]: app({ aud: "", policies: [ownerPolicy] }) })).toMatch(/no audience tag/);
  });
});

describe("the Access policy, read", () => {
  const p = (over: Record<string, unknown>) => ({ policies: [{ ...ownerPolicy, ...over }] });
  test("decision allow, include the owner's email alone, nothing excluded or required", () => {
    expect(policyProblem(p({}), OWNER)).toBeNull();
    expect(policyProblem(p({ include: [{ email: { email: "Owner@Example.com" } }] }), OWNER)).toBeNull();
    expect(policyProblem(p({ exclude: undefined, require: undefined }), OWNER)).toBeNull();
  });
  test("anything else is named", () => {
    expect(policyProblem({}, OWNER)).toMatch(/could not be read/);
    expect(policyProblem({ policies: [] }, OWNER)).toMatch(/0 policies/);
    expect(policyProblem(p({ decision: "bypass" }), OWNER)).toMatch(/not allow/);
    expect(policyProblem(p({ decision: "non_identity" }), OWNER)).toMatch(/not allow/);
    expect(policyProblem(p({ include: [{ everyone: {} }] }), OWNER)).toMatch(/not one email address/);
    expect(policyProblem(p({ include: [{ email_domain: { domain: "example.com" } }] }), OWNER)).toMatch(/not one email address/);
    expect(policyProblem(p({ include: [{ email: { email: OWNER } }, { email: { email: "other@example.com" } }] }), OWNER)).toMatch(/not exactly one rule/);
    expect(policyProblem(p({ include: [{ email: { email: "other@example.com" } }] }), OWNER)).toMatch(/other than the owner's/);
    expect(policyProblem(p({ exclude: [{ email: { email: "x@example.com" } }] }), OWNER)).toMatch(/exclude/);
    expect(policyProblem(p({ require: [{ country: { country_code: "GB" } }] }), OWNER)).toMatch(/require/);
  });
});

describe("Access's challenge, told from anything else", () => {
  test("a redirect to this team's sign-in, or Access's own 401 or 403", () => {
    expect(challengeProblem(challenge(), TEAM, AUD)).toBeNull();
    expect(challengeProblem(challenge(), TEAM)).toBeNull();
    expect(challengeProblem(new Response(null, { status: 401, headers: { "cf-access-domain": "example-team.cloudflareaccess.com" } }), TEAM)).toBeNull();
    expect(challengeProblem(null, TEAM)).toBe("no answer");
    expect(challengeProblem(new Response(null, { status: 302, headers: { location: `${TEAM}/elsewhere` } }), TEAM)).toMatch(/not to its sign-in/);
    expect(challengeProblem(new Response(null, { status: 404 }), TEAM)).toBe("404");
  });
});

describe("the settings", () => {
  test("each one is needed, and the team domain takes one form", () => {
    const env = {
      SURFACE_HOSTNAME: "Surface.Example.com",
      SURFACE_BUILD_ID: "b",
      SURFACE_DEPLOYMENT_URL: "https://x.surface.pages.dev",
      SURFACE_ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com/",
      SURFACE_ACCESS_APP_ID: "a",
      SURFACE_OWNER_EMAIL: OWNER,
      SURFACE_WORKERS_SUBDOMAIN: "w",
      CLOUDFLARE_API_TOKEN: "t",
      CLOUDFLARE_ACCOUNT_ID: "c",
    };
    const s = settingsFromEnv(env);
    expect([s.team, s.hostname]).toEqual([TEAM, "surface.example.com"]);
    expect(() => settingsFromEnv({ ...env, SURFACE_OWNER_EMAIL: " " })).toThrow("SURFACE_OWNER_EMAIL is not set");
  });
});

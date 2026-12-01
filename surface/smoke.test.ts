// The smoke test's decisions (surface/smoke.ts), against a made-up Cloudflare in memory.
import { describe, expect, test } from "bun:test";
import {
  accessProblem,
  coverageProblem,
  ELSEWHERE,
  hostCovers,
  placesOf,
  PROPAGATION_MS,
  retried,
  ROUTES,
  settingsFromEnv,
  smoke,
  type AccessApp,
  type Clock,
  type Fetch,
  type Settings,
} from "./smoke";

// Made-up values only.
const TEAM = "https://example-team.cloudflareaccess.com";
const OWNER = "owner@example.com";
const SNAP_AUD = "s".repeat(64);
const S: Settings = {
  hostname: "surface.example.com",
  buildId: "0123abcd.42",
  pagesProject: "surface",
  team: TEAM,
  owner: OWNER,
  workerAuds: [SNAP_AUD],
  exporterTokenId: "exporter-token-id",
  exporterClientId: "exporter.access",
  checkTokenId: "check-token-id",
  checkClientId: "check.access",
  checkClientSecret: "check-secret-example",
  workersSubdomain: "example",
  accessToken: "token-example",
  account: "account-example",
};
const ownerPolicy = { name: "owner", decision: "allow", include: [{ email: { email: OWNER } }], exclude: [], require: [] };
const exporterPolicy = { name: "exporter", decision: "non_identity", include: [{ service_token: { token_id: S.exporterTokenId } }] };
const checkPolicy = { name: "check", decision: "non_identity", include: [{ service_token: { token_id: S.checkTokenId } }] };
const APPS: AccessApp[] = [
  { name: "surface", type: "self_hosted", aud: "r".repeat(64), domain: "surface.example.com", policies: [ownerPolicy] },
  { name: "surface snapshot", type: "self_hosted", aud: SNAP_AUD, domain: "surface.example.com/snapshot", policies: [ownerPolicy, exporterPolicy] },
  {
    name: "surface pages.dev",
    type: "self_hosted",
    aud: "p".repeat(64),
    domain: "surface.pages.dev",
    self_hosted_domains: ["surface.pages.dev", "*.surface.pages.dev"],
    policies: [ownerPolicy, checkPolicy],
  },
  { name: "elsewhere", type: "self_hosted", domain: "other.example.net", policies: [{ decision: "bypass", include: [{ everyone: {} }] }] },
];
const challenge = () =>
  new Response(null, { status: 302, headers: { location: `${TEAM}/cdn-cgi/access/login/surface.example.com?kid=x&redirect_url=%2F` } });
const workerRefusal = (status = 403) =>
  new Response(JSON.stringify({ error: "x" }), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" } });

// A Cloudflare that passes every check; `over` replaces one answer by method and URL.
function cloudflare(over: Record<string, () => Response> = {}, apps: AccessApp[] = APPS): Fetch {
  return async (url, init) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    if (over[key]) return over[key]();
    const headers = new Headers(init?.headers);
    if (url.startsWith("https://api.cloudflare.com/client/v4/accounts/account-example/access/apps?")) {
      const page = Number(new URL(url).searchParams.get("page"));
      return Response.json({ success: true, result: page === 1 ? apps : [], result_info: { page, total_pages: 1 } });
    }
    if (url.endsWith("/access/service_tokens/exporter-token-id")) return Response.json({ success: true, result: { client_id: S.exporterClientId } });
    if (url.endsWith("/access/service_tokens/check-token-id")) return Response.json({ success: true, result: { client_id: S.checkClientId } });
    if (url === "https://surface.pages.dev/build-id.txt") {
      if (headers.get("cf-access-client-id") === S.checkClientId && headers.get("cf-access-client-secret") === S.checkClientSecret)
        return new Response(`${S.buildId}\n`);
      return challenge();
    }
    if (url.startsWith("https://surface.example.com/")) return challenge();
    if (url.endsWith(".workers.dev/snapshot")) return new Response("error code: 1042", { status: 404 });
    return new Response("unexpected", { status: 599 });
  };
}
// A clock that moves only when slept on.
const fakeClock = (): Clock & { slept: number } => {
  let t = 0;
  const c = { slept: 0, now: () => t, sleep: async (ms: number) => void ((t += ms), (c.slept += ms)) };
  return c;
};
const run = async (over: Record<string, () => Response> = {}, apps: AccessApp[] = APPS) => {
  try {
    await smoke(S, cloudflare(over, apps), fakeClock());
    return "passed";
  } catch (e) {
    return (e as Error).message;
  }
};

describe("the smoke test", () => {
  test("everything as it should be passes, each check named", async () => {
    const lines = await smoke(S, cloudflare(), fakeClock());
    expect(lines).toHaveLength(5);
  });

  test("fix 1: owner routes and the rest of the host are refused without credentials, by Access and not the Worker", async () => {
    for (const [method, path] of [...ROUTES, ...ELSEWHERE]) {
      const url = `https://surface.example.com${path}`;
      expect(await run({ [`${method} ${url}`]: () => workerRefusal() })).toMatch(new RegExp(`${method} .* was not Access's answer: 403 from the Worker, not Access`));
      expect(await run({ [`${method} ${url}`]: () => new Response("<html>app</html>") })).toMatch(/served without Access/);
      expect(await run({ [`${method} ${url}`]: () => new Response(null, { status: 302, headers: { location: "https://evil.example.net/cdn-cgi/access/login/x" } }) })).toMatch(/not this team's Access/);
    }
  });

  test("fix 1: PUT /snapshot is refused without the service token, and with a made-up one", async () => {
    expect(await run({ "PUT https://surface.example.com/snapshot": () => workerRefusal(401) })).toMatch(/PUT \/snapshot without credentials was not Access's answer/);
    // A fetch that lets a made-up service token through to the Worker fails the check.
    const leaky: Fetch = async (url, init) => {
      if (url === "https://surface.example.com/snapshot" && new Headers(init?.headers).get("cf-access-client-id")) return workerRefusal();
      return cloudflare()(url, init);
    };
    expect(await smoke(S, leaky, fakeClock()).catch((e) => e.message)).toMatch(/made-up service token was not Access's answer: 403 from the Worker/);
  });

  test("fix 5: no Cache-Control is asked of Access's own answers; its own 401 or 403 counts", async () => {
    const own = () => new Response("Forbidden", { status: 403, headers: { "cf-access-domain": "example-team.cloudflareaccess.com" } });
    expect(await run({ "PUT https://surface.example.com/snapshot": own })).toBe("passed");
    expect(await run({ "GET https://surface.example.com/snapshot": () => new Response("no", { status: 403 }) })).toMatch(/403, but not from Access/);
  });

  test("fix 5: the build id is read on pages.dev with the deploy check's token, and pages.dev refuses without it", async () => {
    const url = "GET https://surface.pages.dev/build-id.txt";
    let calls = 0;
    const older: Fetch = async (u, init) => {
      if (`${init?.method ?? "GET"} ${u}` === url && new Headers(init?.headers).get("cf-access-client-id")) {
        calls++;
        return new Response("older.1");
      }
      return cloudflare()(u, init);
    };
    expect(await smoke(S, older, fakeClock()).catch((e) => e.message)).toMatch(/does not serve this build \(another build id\)/);
    expect(calls).toBeGreaterThan(1);
    expect(await run({ [url]: () => new Response(S.buildId) })).toMatch(/build-id.txt without credentials was not Access's answer: 200, served without Access/);
  });

  test("fix 4: request checks retry for up to two minutes, then fail; a late success passes", async () => {
    const clock = fakeClock();
    let n = 0;
    const slow: Fetch = async (u, init) => {
      if (u === "https://surface.example.com/" && n++ < 5) return new Response("not yet", { status: 404 });
      return cloudflare()(u, init);
    };
    expect(await smoke(S, slow, clock)).toHaveLength(5);
    expect(clock.slept).toBe(50_000);
    const never = fakeClock();
    const broken: Fetch = async (u, init) => (u === "https://surface.example.com/" ? new Response("no", { status: 404 }) : cloudflare()(u, init));
    expect(await smoke(S, broken, never).catch((e) => e.message)).toMatch(/GET \/ without credentials was not Access's answer: 404/);
    expect(never.slept).toBeLessThanOrEqual(PROPAGATION_MS);
    expect(never.slept).toBeGreaterThanOrEqual(PROPAGATION_MS - 10_000);
  });

  test("workers.dev must answer, and never as the Worker", async () => {
    const dev = "GET https://surface-snapshot.example.workers.dev/snapshot";
    expect(await run({ [dev]: () => workerRefusal() })).toMatch(/answered as the Worker/);
    expect(await run({ [dev]: () => new Response("ok") })).toMatch(/answered as the Worker \(200\)/);
    const silent: Fetch = async (url, init) => {
      if (url.endsWith(".workers.dev/snapshot")) throw new Error("no such host");
      return cloudflare()(url, init);
    };
    expect(await smoke(S, silent, fakeClock()).catch((e) => e.message)).toMatch(/no answer at all/);
  });

  test("the Access settings must be readable, and each service token's client id the configured one", async () => {
    const apps = "GET https://api.cloudflare.com/client/v4/accounts/account-example/access/apps?page=1&per_page=100";
    expect(await run({ [apps]: () => Response.json({ success: false }, { status: 403 }) })).toMatch(/could not be read \(HTTP 403 for \/access\/apps\)/);
    const tok = "GET https://api.cloudflare.com/client/v4/accounts/account-example/access/service_tokens/exporter-token-id";
    expect(await run({ [tok]: () => Response.json({ success: true, result: { client_id: "other.access" } }) })).toMatch(/exporter's service token's client id is not the one configured/);
  });

  test("the applications are read page by page", async () => {
    const pages: Fetch = async (url, init) => {
      if (url.includes("/access/apps?")) {
        const page = Number(new URL(url).searchParams.get("page"));
        return Response.json({ success: true, result: [APPS[page - 1]].filter(Boolean), result_info: { page, total_pages: 3 } });
      }
      return cloudflare()(url, init);
    };
    expect(await smoke(S, pages, fakeClock())).toHaveLength(5);
  });
});

describe("fix 5: Access coverage, from the API", () => {
  const C = { hostname: S.hostname, pagesProject: S.pagesProject, owner: OWNER, exporterTokenId: S.exporterTokenId, checkTokenId: S.checkTokenId, workerAuds: [SNAP_AUD] };
  const swap = (i: number, over: Partial<AccessApp>) => APPS.map((a, j) => (j === i ? { ...a, ...over } : a));

  test("the owner everywhere, the exporter's token on /snapshot only, the check's on pages.dev only passes; other hosts are not judged", () => {
    expect(coverageProblem(APPS, C)).toBeNull();
  });

  test("a bypass, everyone, any valid service token or another rule on the hostname fails", () => {
    expect(coverageProblem(swap(0, { policies: [ownerPolicy, { name: "open", decision: "bypass", include: [{ everyone: {} }] }] }), C)).toMatch(/"open" includes everyone/);
    expect(coverageProblem(swap(0, { policies: [{ name: "b", decision: "bypass", include: [{ email: { email: OWNER } }] }] }), C)).toMatch(/"b" is a bypass/);
    expect(coverageProblem(swap(0, { policies: [{ name: "e", decision: "allow", include: [{ everyone: {} }] }] }), C)).toMatch(/includes everyone/);
    expect(coverageProblem(swap(1, { policies: [ownerPolicy, { name: "any", decision: "non_identity", include: [{ any_valid_service_token: {} }] }] }), C)).toMatch(/"any" is a service-auth policy for something other than one service token/);
    expect(coverageProblem(swap(0, { policies: [{ name: "d", decision: "allow", include: [{ email_domain: { domain: "example.com" } }] }] }), C)).toMatch(/other than one email address/);
    expect(coverageProblem(swap(0, { policies: [{ name: "o", decision: "allow", include: [{ email: { email: "other@example.com" } }] }] }), C)).toMatch(/an email other than the owner's/);
    expect(coverageProblem(swap(0, { policies: [{ ...ownerPolicy, include: [ownerPolicy.include[0], { email: { email: "other@example.com" } }] }] }), C)).toMatch(/not exactly one rule/);
    expect(coverageProblem(swap(0, { policies: [{ ...ownerPolicy, exclude: [{ email: { email: "x@example.com" } }] }] }), C)).toMatch(/exclude/);
    expect(coverageProblem(swap(0, { policies: [{ ...ownerPolicy, require: [{ country: { country_code: "GB" } }] }] }), C)).toMatch(/require/);
    expect(coverageProblem(swap(0, { policies: [{ ...ownerPolicy, decision: "deny" }] }), C)).toMatch(/decision is "deny"/);
    expect(coverageProblem(swap(0, { policies: [] }), C)).toMatch(/no policies/);
    expect(coverageProblem(swap(0, { type: "bookmark" }), C)).toMatch(/not self-hosted/);
  });

  test("the exporter's token only on exactly the /snapshot path; the check's only on pages.dev; no other token", () => {
    expect(coverageProblem(swap(0, { policies: [ownerPolicy, exporterPolicy] }), C)).toMatch(/exporter's service token in beyond surface.example.com\/snapshot/);
    expect(coverageProblem(swap(1, { domain: "surface.example.com/snapshot/digest" }), C)).toMatch(/exporter's service token in beyond/);
    expect(coverageProblem(swap(1, { self_hosted_domains: ["surface.example.com/snapshot", "surface.example.com/other"] }), C)).toMatch(/exporter's service token in beyond/);
    expect(coverageProblem(swap(0, { policies: [ownerPolicy, checkPolicy] }), C)).toMatch(/deploy check's service token in beyond surface.pages.dev/);
    expect(coverageProblem(swap(2, { policies: [ownerPolicy, exporterPolicy] }), C)).toMatch(/exporter's service token in beyond/);
    const stranger = { decision: "non_identity", include: [{ service_token: { token_id: "someone-else" } }] };
    expect(coverageProblem(swap(1, { policies: [ownerPolicy, exporterPolicy, stranger] }), C)).toMatch(/neither the exporter's nor the deploy check's/);
    // A wildcard application over the hostname is judged too.
    const wild: AccessApp = { name: "wild", type: "self_hosted", domain: "*.example.com", policies: [{ decision: "bypass", include: [{ everyone: {} }] }] };
    expect(coverageProblem([...APPS, wild], C)).toMatch(/"wild"/);
  });

  test("each place must be covered, /snapshot with both policies and the Worker's audience", () => {
    expect(coverageProblem(APPS.filter((_, i) => i !== 0), C)).toMatch(/no Access application with the owner's policy covers surface.example.com/);
    expect(coverageProblem(APPS.filter((_, i) => i !== 1), C)).toMatch(/no Access application covers surface.example.com\/snapshot/);
    expect(coverageProblem(swap(1, { policies: [exporterPolicy] }), C)).toMatch(/needs both the owner's policy and the exporter's/);
    expect(coverageProblem(swap(1, { policies: [ownerPolicy] }), C)).toMatch(/needs both/);
    expect(coverageProblem(swap(1, { aud: "z".repeat(64) }), C)).toMatch(/ACCESS_AUD does not name/);
    expect(coverageProblem(swap(2, { self_hosted_domains: ["surface.pages.dev"] }), C)).toMatch(/no Access application covers \*\.surface.pages.dev/);
    expect(coverageProblem(swap(2, { domain: "x.surface.pages.dev", self_hosted_domains: ["*.surface.pages.dev"] }), C)).toMatch(/no Access application covers surface.pages.dev$/);
  });

  test("domains are read from domain, self_hosted_domains and destinations", () => {
    expect(placesOf({ domain: "Surface.Example.com/snapshot/", destinations: [{ type: "public", uri: "surface.example.com/*" }] })).toEqual([
      { host: "surface.example.com", path: "/snapshot" },
      { host: "surface.example.com", path: "" },
    ]);
    expect([hostCovers("*.example.com", "surface.example.com"), hostCovers("*.example.com", "example.com"), hostCovers("*", "a.b")]).toEqual([true, false, true]);
  });
});

describe("Access's answer, told from anything else", () => {
  test("a redirect to this team's sign-in, or Access's own 401 or 403; never the Worker's", async () => {
    expect(await accessProblem(challenge(), TEAM)).toBeNull();
    expect(await accessProblem(new Response(null, { status: 401, headers: { "cf-access-domain": "example-team.cloudflareaccess.com" } }), TEAM)).toBeNull();
    expect(await accessProblem(null, TEAM)).toBe("no answer");
    expect(await accessProblem(new Response(null, { status: 302, headers: { location: `${TEAM}/elsewhere` } }), TEAM)).toMatch(/not to its sign-in/);
    expect(await accessProblem(new Response(null, { status: 404 }), TEAM)).toBe("404");
    const fromWorker = new Response(JSON.stringify({ error: "x" }), { status: 403, headers: { "cf-access-domain": "example-team.cloudflareaccess.com" } });
    expect(await accessProblem(fromWorker, TEAM)).toMatch(/from the Worker/);
  });

  test("retried: stops at the first pass, or after the limit with the last problem", async () => {
    const clock = fakeClock();
    let n = 0;
    expect(await retried(async () => (n++ < 2 ? `try ${n}` : null), clock)).toBeNull();
    expect(clock.slept).toBe(20_000);
    const c2 = fakeClock();
    let m = 0;
    expect(await retried(async () => `try ${++m}`, c2)).toBe("try 13");
    expect(c2.slept).toBe(120_000);
  });
});

describe("the settings", () => {
  test("each one is needed, and the team domain takes one form", () => {
    const env = {
      SURFACE_HOSTNAME: "Surface.Example.com",
      SURFACE_BUILD_ID: "b",
      SURFACE_PAGES_PROJECT: "surface",
      SURFACE_ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com/",
      SURFACE_OWNER_EMAIL: OWNER,
      SURFACE_ACCESS_AUD: ` ${SNAP_AUD} , ${"t".repeat(64)}`,
      SURFACE_EXPORTER_TOKEN_ID: "e",
      SURFACE_PUBLISHER_CLIENT_ID: "e.access",
      SURFACE_CHECK_TOKEN_ID: "c",
      SURFACE_CHECK_CLIENT_ID: "c.access",
      SURFACE_CHECK_CLIENT_SECRET: "s",
      SURFACE_WORKERS_SUBDOMAIN: "w",
      CLOUDFLARE_ACCESS_READ_TOKEN: "t",
      CLOUDFLARE_ACCOUNT_ID: "c",
    };
    const s = settingsFromEnv(env);
    expect([s.team, s.hostname, s.workerAuds]).toEqual([TEAM, "surface.example.com", [SNAP_AUD, "t".repeat(64)]]);
    expect(() => settingsFromEnv({ ...env, SURFACE_OWNER_EMAIL: " " })).toThrow("SURFACE_OWNER_EMAIL is not set");
    expect(() => settingsFromEnv({ ...env, CLOUDFLARE_ACCESS_READ_TOKEN: "" })).toThrow("CLOUDFLARE_ACCESS_READ_TOKEN is not set");
  });
});

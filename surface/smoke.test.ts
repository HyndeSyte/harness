// The smoke test's decisions (surface/smoke.ts), against a made-up Cloudflare in memory. Round 2 of pull
// request 106: the positive paths (item 4), the owner's place off /snapshot (item 5), and the Access
// inventory (item 6).
import { describe, expect, test } from "bun:test";
import {
  accessProblem,
  coverageProblem,
  durationMs,
  ELSEWHERE,
  hostCovers,
  placesOf,
  PROPAGATION_MS,
  PUBLISHER_REFUSED,
  retried,
  ROUTES,
  settingsFromEnv,
  smoke,
  WRONG_PUBLISHER,
  type AccessApp,
  type Clock,
  type Fetch,
  type Settings,
} from "./smoke";
import { PUBLISHER_REFUSED as WORKER_PUBLISHER_REFUSED } from "./worker/src/worker";

// Made-up values only.
const TEAM = "https://example-team.cloudflareaccess.com";
const OWNER = "owner@example.com";
const HOST_AUD = "r".repeat(64);
const SNAP_AUD = "s".repeat(64);
const S: Settings = {
  hostname: "surface.example.com",
  buildId: "0123abcd.42",
  pagesProject: "surface",
  team: TEAM,
  owner: OWNER,
  workerAuds: [HOST_AUD, SNAP_AUD],
  exporterTokenId: "exporter-token-id",
  exporterClientId: "exporter.access",
  exporterClientSecret: "exporter-secret-example",
  checkTokenId: "check-token-id",
  checkClientId: "check.access",
  checkClientSecret: "check-secret-example",
  workersSubdomain: "example",
  accessToken: "token-example",
  account: "account-example",
};
const ownerPolicy = { name: "owner", decision: "allow", include: [{ email: { email: OWNER } }], exclude: [], require: [], session_duration: "24h" };
const exporterPolicy = { name: "exporter", decision: "non_identity", include: [{ service_token: { token_id: S.exporterTokenId } }] };
const checkPolicy = { name: "check", decision: "non_identity", include: [{ service_token: { token_id: S.checkTokenId } }] };
const APPS: AccessApp[] = [
  { name: "surface", type: "self_hosted", aud: HOST_AUD, domain: "surface.example.com", session_duration: "24h", policies: [ownerPolicy] },
  { name: "surface snapshot", type: "self_hosted", aud: SNAP_AUD, domain: "surface.example.com/snapshot", policies: [exporterPolicy] },
  { name: "surface build id", type: "self_hosted", aud: "b".repeat(64), domain: "surface.example.com/build-id.txt", policies: [checkPolicy] },
  {
    name: "surface pages.dev",
    type: "self_hosted",
    aud: "p".repeat(64),
    domain: "surface.pages.dev",
    self_hosted_domains: ["surface.pages.dev", "*.surface.pages.dev"],
    policies: [ownerPolicy],
  },
  { name: "elsewhere", type: "self_hosted", domain: "other.example.net", policies: [{ decision: "bypass", include: [{ everyone: {} }] }] },
];
const challenge = () =>
  new Response(null, { status: 302, headers: { location: `${TEAM}/cdn-cgi/access/login/surface.example.com?kid=x&redirect_url=%2F` } });
const workerAnswer = (status: number, error = "x") =>
  new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" } });
const workerRefusal = (status = 403) => workerAnswer(status);

// A Cloudflare that passes every check; `over` replaces one answer by method and URL.
function cloudflare(over: Record<string, () => Response> = {}, apps: AccessApp[] = APPS, reusable: Record<string, unknown> = {}): Fetch {
  return async (url, init) => {
    const key = `${init?.method ?? "GET"} ${url}`;
    if (over[key]) return over[key]();
    const headers = new Headers(init?.headers);
    if (url.startsWith("https://api.cloudflare.com/client/v4/accounts/account-example/access/apps?")) {
      const page = Number(new URL(url).searchParams.get("page"));
      return Response.json({ success: true, result: page === 1 ? apps : [], result_info: { page, total_pages: 1 } });
    }
    const pol = url.match(/\/access\/policies\/([^/?]+)$/);
    if (pol) return reusable[pol[1]] ? Response.json({ success: true, result: reusable[pol[1]] }) : Response.json({ success: false }, { status: 404 });
    if (url.endsWith("/access/service_tokens/exporter-token-id")) return Response.json({ success: true, result: { client_id: S.exporterClientId } });
    if (url.endsWith("/access/service_tokens/check-token-id")) return Response.json({ success: true, result: { client_id: S.checkClientId } });
    const tokenIs = (id: string, secret: string) => headers.get("cf-access-client-id") === id && headers.get("cf-access-client-secret") === secret;
    // The custom domain: Access lets the check token in on /build-id.txt only, the exporter's on /snapshot only.
    if (url === "https://surface.example.com/build-id.txt" && tokenIs(S.checkClientId, S.checkClientSecret)) return new Response(`${S.buildId}\n`);
    if (key === "PUT https://surface.example.com/snapshot" && tokenIs(S.exporterClientId, S.exporterClientSecret))
      return headers.get("x-surface-publisher") === WRONG_PUBLISHER ? workerAnswer(401, PUBLISHER_REFUSED) : workerAnswer(400, "not json");
    if (url.startsWith("https://surface.example.com/")) return challenge();
    if (url.startsWith("https://surface.pages.dev/")) return challenge();
    if (url.endsWith(".workers.dev/latest")) return new Response("error code: 1042", { status: 404 });
    return new Response("unexpected", { status: 599 });
  };
}
// A clock that moves only when slept on.
const fakeClock = (): Clock & { slept: number } => {
  let t = 0;
  const c = { slept: 0, now: () => t, sleep: async (ms: number) => void ((t += ms), (c.slept += ms)) };
  return c;
};
const run = async (over: Record<string, () => Response> = {}, apps: AccessApp[] = APPS, reusable: Record<string, unknown> = {}) => {
  try {
    await smoke(S, cloudflare(over, apps, reusable), fakeClock());
    return "passed";
  } catch (e) {
    return (e as Error).message;
  }
};
const CHECKS = 6;

describe("the smoke test", () => {
  test("everything as it should be passes, each check named", async () => {
    const lines = await smoke(S, cloudflare(), fakeClock());
    expect(lines).toHaveLength(CHECKS);
  });

  test("owner routes, the exporter's routes and the rest of the host are refused without credentials, by Access and not the Worker", async () => {
    expect(ROUTES.map(([m, p]) => `${m} ${p}`)).toEqual(expect.arrayContaining(["GET /latest", "DELETE /latest", "GET /snapshot", "PUT /snapshot", "GET /snapshot/digest"]));
    for (const [method, path] of [...ROUTES, ...ELSEWHERE]) {
      const url = `https://surface.example.com${path}`;
      expect(await run({ [`${method} ${url}`]: () => workerRefusal() })).toMatch(new RegExp(`${method} .* was not Access's answer: 403 from the Worker, not Access`));
      expect(await run({ [`${method} ${url}`]: () => new Response("<html>app</html>") })).toMatch(/served without Access/);
      expect(await run({ [`${method} ${url}`]: () => new Response(null, { status: 302, headers: { location: "https://evil.example.net/cdn-cgi/access/login/x" } }) })).toMatch(/not this team's Access/);
    }
  });

  test("PUT /snapshot with a made-up service token gets Access's answer", async () => {
    const leaky: Fetch = async (url, init) => {
      if (url === "https://surface.example.com/snapshot" && new Headers(init?.headers).get("cf-access-client-id") === "made-up.access") return workerRefusal();
      return cloudflare()(url, init);
    };
    expect(await smoke(S, leaky, fakeClock()).catch((e) => e.message)).toMatch(/made-up service token was not Access's answer: 403 from the Worker/);
  });

  test("item 4: the exporter's path is proven by the Worker's own 401 to its real token with a wrong publisher value", async () => {
    // The smoke test expects the Worker's exact refusal text.
    expect(PUBLISHER_REFUSED).toBe(WORKER_PUBLISHER_REFUSED);
    const sent: Headers[] = [];
    const watch: Fetch = async (url, init) => {
      if (url === "https://surface.example.com/snapshot" && init?.method === "PUT") sent.push(new Headers(init.headers));
      return cloudflare()(url, init);
    };
    await smoke(S, watch, fakeClock());
    const real = sent.find((h) => h.get("cf-access-client-id") === S.exporterClientId)!;
    expect([real.get("cf-access-client-secret"), real.get("x-surface-publisher")]).toEqual([S.exporterClientSecret, WRONG_PUBLISHER]);
    // Access stopped it (its own answer), the Worker answered something else, or a 401 not the Worker's.
    const only = (r: () => Response) => async (u: string, i?: RequestInit) =>
      u === "https://surface.example.com/snapshot" && new Headers(i?.headers).get("cf-access-client-id") === S.exporterClientId ? r() : cloudflare()(u, i);
    expect(await smoke(S, only(challenge), fakeClock()).catch((e) => e.message)).toMatch(/did not get the Worker's own 401: 302, not the Worker's/);
    expect(await smoke(S, only(() => workerAnswer(503, "the Worker's Access settings are not configured")), fakeClock()).catch((e) => e.message)).toMatch(/did not get the Worker's own 401: 503 from the Worker/);
    expect(await smoke(S, only(() => workerAnswer(401, "something else")), fakeClock()).catch((e) => e.message)).toMatch(/401, but not the Worker's refusal/);
    expect(await smoke(S, only(() => new Response("Unauthorized", { status: 401, headers: { "cf-access-domain": "example-team.cloudflareaccess.com" } })), fakeClock()).catch((e) => e.message)).toMatch(/401, not the Worker's/);
  });

  test("item 4: the build id is read on the custom domain's /build-id.txt with the deploy check's token, not on pages.dev", async () => {
    const asked: string[] = [];
    const watch: Fetch = async (url, init) => {
      if (new Headers(init?.headers).get("cf-access-client-id") === S.checkClientId) asked.push(url);
      return cloudflare()(url, init);
    };
    await smoke(S, watch, fakeClock());
    expect([...new Set(asked)]).toEqual(["https://surface.example.com/build-id.txt"]);
    let calls = 0;
    const older: Fetch = async (u, init) => {
      if (u === "https://surface.example.com/build-id.txt" && new Headers(init?.headers).get("cf-access-client-id")) {
        calls++;
        return new Response("older.1");
      }
      return cloudflare()(u, init);
    };
    expect(await smoke(S, older, fakeClock()).catch((e) => e.message)).toMatch(/custom domain does not serve this build \(another build id\)/);
    expect(calls).toBeGreaterThan(1);
    // pages.dev must still be behind Access.
    expect(await run({ "GET https://surface.pages.dev/build-id.txt": () => new Response(S.buildId) })).toMatch(/pages.dev\/build-id.txt without credentials was not Access's answer: 200, served without Access/);
  });

  test("request checks retry for up to two minutes, then fail; a late success passes", async () => {
    const clock = fakeClock();
    let n = 0;
    const slow: Fetch = async (u, init) => {
      if (u === "https://surface.example.com/" && n++ < 5) return new Response("not yet", { status: 404 });
      return cloudflare()(u, init);
    };
    expect(await smoke(S, slow, clock)).toHaveLength(CHECKS);
    expect(clock.slept).toBe(50_000);
    const never = fakeClock();
    const broken: Fetch = async (u, init) => (u === "https://surface.example.com/" ? new Response("no", { status: 404 }) : cloudflare()(u, init));
    expect(await smoke(S, broken, never).catch((e) => e.message)).toMatch(/GET \/ without credentials was not Access's answer: 404/);
    expect(never.slept).toBeLessThanOrEqual(PROPAGATION_MS);
    expect(never.slept).toBeGreaterThanOrEqual(PROPAGATION_MS - 10_000);
  });

  test("workers.dev must answer, and never as the Worker", async () => {
    const dev = "GET https://surface-snapshot.example.workers.dev/latest";
    expect(await run({ [dev]: () => workerRefusal() })).toMatch(/answered as the Worker/);
    expect(await run({ [dev]: () => new Response("ok") })).toMatch(/answered as the Worker \(200\)/);
    const silent: Fetch = async (url, init) => {
      if (url.endsWith(".workers.dev/latest")) throw new Error("no such host");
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
        return Response.json({ success: true, result: [APPS[page - 1]].filter(Boolean), result_info: { page, total_pages: APPS.length } });
      }
      return cloudflare()(url, init);
    };
    expect(await smoke(S, pages, fakeClock())).toHaveLength(CHECKS);
  });

  test("item 6: a reusable policy is read in full and judged; one adding anyone else fails", async () => {
    const ref = { id: "pol-1", name: "shared owner", reusable: true };
    const withRef = APPS.map((a, i) => (i === 0 ? { ...a, policies: [ref] } : a));
    expect(await run({}, withRef, { "pol-1": { ...ownerPolicy, id: "pol-1" } })).toBe("passed");
    expect(await run({}, withRef, { "pol-1": { ...ownerPolicy, include: [{ email: { email: "friend@example.com" } }] } })).toMatch(/reusable policy "owner" allows an email other than the owner's/);
    expect(await run({}, withRef, { "pol-1": { ...ownerPolicy, include: [{ group: { id: "g" } }] } })).toMatch(/reusable policy "owner" allows something other than one email address/);
    expect(await run({}, withRef, { "pol-1": { ...ownerPolicy, include: [{ everyone: {} }] } })).toMatch(/includes everyone/);
    expect(await run({}, withRef, { "pol-1": { ...checkPolicy } })).toMatch(/deploy check's service token in beyond/);
    expect(await run({}, withRef, {})).toMatch(/could not be read \(HTTP 404 for \/access\/policies\/pol-1\)/);
  });
});

describe("item 6: Access coverage, from the API", () => {
  const C = { hostname: S.hostname, pagesProject: S.pagesProject, owner: OWNER, exporterTokenId: S.exporterTokenId, checkTokenId: S.checkTokenId, workerAuds: [HOST_AUD, SNAP_AUD] };
  const swap = (i: number, over: Partial<AccessApp>) => APPS.map((a, j) => (j === i ? { ...a, ...over } : a));

  test("the owner on the host and pages.dev, the exporter's token on /snapshot only, the check's on /build-id.txt only passes; other hosts are not judged", () => {
    expect(coverageProblem(APPS, C)).toBeNull();
    // The owner may be let in on /snapshot and /build-id.txt too.
    expect(coverageProblem(swap(1, { policies: [ownerPolicy, exporterPolicy] }), C)).toBeNull();
    expect(coverageProblem(swap(2, { policies: [ownerPolicy, checkPolicy] }), C)).toBeNull();
  });

  test("a wildcard or broader application over the hostname fails, whatever its policies", () => {
    const owners = [ownerPolicy];
    for (const domain of ["*.example.com", "*", "surface.example.*", "*urface.example.com", "*.example.com/snapshot"]) {
      const wide: AccessApp = { name: "wide", type: "self_hosted", aud: "w".repeat(64), domain, policies: owners };
      expect([domain, coverageProblem([...APPS, wide], C)]).toEqual([domain, expect.stringMatching(/"wide" covers surface.example.com by a wildcard or broader pattern/)]);
    }
    for (const domain of ["surface.example.com/snap*", "surface.example.com/*/x"]) {
      const wild: AccessApp = { name: "wild", type: "self_hosted", aud: "w".repeat(64), domain, policies: owners };
      expect([domain, coverageProblem([...APPS, wild], C)]).toEqual([domain, expect.stringMatching(/"wild" covers a wildcard path/)]);
    }
    for (const domain of ["surface.example.com/latest", "surface.example.com/snapshot/digest", "surface.example.com/index.html"]) {
      const other: AccessApp = { name: "other", type: "self_hosted", aud: "w".repeat(64), domain, policies: owners };
      expect([domain, coverageProblem([...APPS, other], C)]).toEqual([domain, expect.stringMatching(/could take precedence over the surface's own applications/)]);
    }
    expect(coverageProblem([...APPS, { name: "all pages", type: "self_hosted", domain: "*.pages.dev", policies: owners }], C)).toMatch(/broader pattern \(\*\.pages\.dev\)/);
  });

  test("an owner session over 24 hours fails, on the application or the owner's policy", () => {
    expect(coverageProblem(swap(0, { session_duration: "730h" }), C)).toMatch(/"surface" has a session of "730h", over 24 hours/);
    expect(coverageProblem(swap(3, { session_duration: "24h1m" }), C)).toMatch(/over 24 hours/);
    expect(coverageProblem(swap(0, { session_duration: "forever" }), C)).toMatch(/over 24 hours/);
    expect(coverageProblem(swap(0, { policies: [{ ...ownerPolicy, session_duration: "168h" }] }), C)).toMatch(/gives the owner a session of "168h", over 24 hours/);
    expect(coverageProblem(swap(0, { session_duration: "30m", policies: [{ ...ownerPolicy, session_duration: "12h" }] }), C)).toBeNull();
    expect([durationMs("24h"), durationMs("1h30m"), durationMs("90s"), durationMs("1d"), durationMs("")]).toEqual([86_400_000, 5_400_000, 90_000, null, null]);
  });

  test("a bypass, everyone, any valid service token, a group or another rule fails", () => {
    expect(coverageProblem(swap(0, { policies: [ownerPolicy, { name: "open", decision: "bypass", include: [{ everyone: {} }] }] }), C)).toMatch(/"open" includes everyone/);
    expect(coverageProblem(swap(0, { policies: [{ name: "b", decision: "bypass", include: [{ email: { email: OWNER } }] }] }), C)).toMatch(/"b" is a bypass/);
    expect(coverageProblem(swap(1, { policies: [exporterPolicy, { name: "any", decision: "non_identity", include: [{ any_valid_service_token: {} }] }] }), C)).toMatch(/"any" is a service-auth policy for something other than one service token/);
    expect(coverageProblem(swap(0, { policies: [{ name: "d", decision: "allow", include: [{ email_domain: { domain: "example.com" } }] }] }), C)).toMatch(/other than one email address/);
    expect(coverageProblem(swap(0, { policies: [{ name: "o", decision: "allow", include: [{ email: { email: "other@example.com" } }] }] }), C)).toMatch(/an email other than the owner's/);
    expect(coverageProblem(swap(0, { policies: [{ ...ownerPolicy, include: [ownerPolicy.include[0], { email: { email: "other@example.com" } }] }] }), C)).toMatch(/not exactly one rule/);
    expect(coverageProblem(swap(0, { policies: [{ ...ownerPolicy, exclude: [{ email: { email: "x@example.com" } }] }] }), C)).toMatch(/exclude/);
    expect(coverageProblem(swap(0, { policies: [{ ...ownerPolicy, require: [{ country: { country_code: "GB" } }] }] }), C)).toMatch(/require/);
    expect(coverageProblem(swap(0, { policies: [{ ...ownerPolicy, decision: "deny" }] }), C)).toMatch(/decision is "deny"/);
    expect(coverageProblem(swap(0, { policies: [] }), C)).toMatch(/no policies/);
    expect(coverageProblem(swap(0, { type: "bookmark" }), C)).toMatch(/not self-hosted/);
  });

  test("each token only on its one place; no other token; one place per application", () => {
    expect(coverageProblem(swap(0, { policies: [ownerPolicy, exporterPolicy] }), C)).toMatch(/exporter's service token in beyond surface.example.com\/snapshot/);
    expect(coverageProblem(swap(3, { policies: [ownerPolicy, exporterPolicy] }), C)).toMatch(/exporter's service token in beyond/);
    expect(coverageProblem(swap(2, { policies: [exporterPolicy] }), C)).toMatch(/exporter's service token in beyond/);
    expect(coverageProblem(swap(3, { policies: [ownerPolicy, checkPolicy] }), C)).toMatch(/deploy check's service token in beyond surface.example.com\/build-id.txt/);
    expect(coverageProblem(swap(1, { policies: [exporterPolicy, checkPolicy] }), C)).toMatch(/deploy check's service token in beyond/);
    const stranger = { decision: "non_identity", include: [{ service_token: { token_id: "someone-else" } }] };
    expect(coverageProblem(swap(1, { policies: [exporterPolicy, stranger] }), C)).toMatch(/neither the exporter's nor the deploy check's/);
    expect(coverageProblem(swap(1, { self_hosted_domains: ["surface.example.com/snapshot", "surface.example.com/build-id.txt"] }), C)).toMatch(/more than one of the surface's places/);
    expect(coverageProblem(swap(0, { self_hosted_domains: ["surface.example.com", "surface.pages.dev"] }), C)).toMatch(/more than one of the surface's places/);
  });

  test("each place must be covered with its policy, and ACCESS_AUD must be exactly the host's and /snapshot's audiences", () => {
    expect(coverageProblem(APPS.filter((_, i) => i !== 0), C)).toMatch(/no Access application covers surface.example.com$/);
    expect(coverageProblem(APPS.filter((_, i) => i !== 1), C)).toMatch(/no Access application covers surface.example.com\/snapshot/);
    expect(coverageProblem(APPS.filter((_, i) => i !== 2), C)).toMatch(/no Access application covers surface.example.com\/build-id.txt/);
    expect(coverageProblem(swap(1, { policies: [ownerPolicy] }), C)).toMatch(/no service-auth policy for the exporter's token/);
    expect(coverageProblem(swap(2, { policies: [ownerPolicy] }), C)).toMatch(/no service-auth policy for the deploy check's token/);
    expect(coverageProblem(swap(3, { self_hosted_domains: ["surface.pages.dev"] }), C)).toMatch(/no Access application covers \*\.surface.pages.dev/);
    expect(coverageProblem(swap(3, { domain: "x.surface.pages.dev", self_hosted_domains: ["*.surface.pages.dev"] }), C)).toMatch(/broader pattern|no Access application covers surface.pages.dev$/);
    for (const auds of [[SNAP_AUD], [HOST_AUD], [HOST_AUD, SNAP_AUD, "b".repeat(64)], [HOST_AUD, "z".repeat(64)]])
      expect(coverageProblem(APPS, { ...C, workerAuds: auds })).toMatch(/ACCESS_AUD is not exactly the audiences/);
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
      SURFACE_PUBLISHER_CLIENT_SECRET: "es",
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
    expect(() => settingsFromEnv({ ...env, SURFACE_PUBLISHER_CLIENT_SECRET: "" })).toThrow("SURFACE_PUBLISHER_CLIENT_SECRET is not set");
  });
});

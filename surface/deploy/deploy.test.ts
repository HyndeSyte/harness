// The deploy's scripts (surface/README.md, Deploy), against Cloudflare's API in memory (made up whole)
// and an edge that answers as Access would: the setup in Cloudflare's documented order; Access read
// back before anything is served; the artifacts checked against the build's digests; the canary probed
// before anything real is uploaded; the uploads through the API with one narrow token, revoked in a
// finally; the account's inventory and the cleanup's comparison; the Pi's backup gate, fresh keys and
// publisher steps; the attach; and the smoke test's checks. Round 2's fixes are named by number (the
// workflow's own lint is workflow.test.ts).
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blake3Hex } from "./blake3";
import { makeBoxKey, open, seal } from "./box";
import { cloudflare, CfError, type Fetch } from "./cloudflare";
import { bundleWorker, cleanLeftoversStep, cleanup, deploy, deployCodeHash, deploymentHosts, removeMadeStep, type DeployDeps, type DeployInput } from "./deploy";
import { ACCOUNT, currentVersion, FAKE_TEAM, fakeCloudflare, fakeEdge, LATEST_ON_BRANCH, OWNER, ROLLBACK_ACROSS_MIGRATION, scriptOf, SETUP_TOKEN, ZONE, type EdgeOptions } from "./fake-cloudflare";
import { differences, inventory, standingProblems } from "./inventory";
import { leftovers } from "./ledger";
import { BOX_KEY, backupExcludes, backupProblem, envText, existingKeys, finish, init, newBox, openPayload, PENDING, prove, publisher, PUBLISHER_ENV, readEnv, tokenSmoke, uncovered } from "./pi";
import {
  APP_NAME,
  ATTACH_APP,
  attachRun,
  candidateChange,
  candidateState,
  THROWAWAY_TOKEN_DURATION,
  throwawayExpiryProblem,
  consumerName,
  digestOf,
  rulesOf,
  SESSION,
  audsOf,
  BOX_KINDS,
  deployedProblems,
  dnsVerdict,
  EXPORTER_POLICY,
  exporterNameFor,
  groupAt,
  hostnameProblem,
  mint,
  MINT_TTL_MS,
  OWNER_POLICY,
  ownerEmailOf,
  PAGES_APP,
  PI_TTL_MS,
  protectionProblems,
  PUBLISH_APP,
  revoke,
  setup,
  tokenName,
  tokensNamed,
  touches,
  WORKER,
} from "./setup";
import { accessServed403, accountSubdomain, anonymous, probeSet, probesFor, scriptSubdomain, requiredCheckProblems, smoke, workersDevGate, workersDevOff } from "./smoke";
import { selfTestRecord } from "./selftest";
import {
  afterUploadProblems,
  canary,
  canaryName,
  checkedWeb,
  deleteCanaryWorker,
  deletePreviewDeployment,
  migrationProblem,
  classProblems,
  distProblems,
  exportedClasses,
  HEADERS_FILE,
  initialMigration,
  metadataProblems,
  pagesDeploy,
  pagesHash,
  readTree,
  sha256Hex,
  treeDigest,
  workerConfig,
  workerMetadata,
  placeholderDeploy,
  uploadVersion,
  deployVersions,
  liveWorker,
} from "./upload";
import { keysLine, keysOfFile } from "../check-keys";
import { makeKeyPair } from "../export/lib";

// The committed headers file (surface/app/public/_headers), as the trusted job reads it.
const HEADERS = readFileSync(HEADERS_FILE, "utf8");
// A Worker bundle standing in for the real one (the deploy bundles src/index.ts unless given one): it
// exports the store's class, as Cloudflare requires once the Durable Object exists.
const BUNDLE = "export class SnapshotStore {}\nexport default { fetch() {} };\n";

const HOST = "surface.example.com";
const PAGES = "surface-x1.pages.dev";
const TEAM = FAKE_TEAM;
const WRANGLER = readFileSync(join(import.meta.dir, "..", "worker", "wrangler.toml"), "utf8");
const quiet = () => {
  const lines: string[] = [];
  return { log: (l: string) => void lines.push(l), lines };
};
const noWait = async () => {};
const client = (f = fakeCloudflare({ org: true })) => ({ f, cf: cloudflare(SETUP_TOKEN, f.fetch) });
const made = async (f = fakeCloudflare({ org: true })) => {
  const c = client(f);
  const r = await setup(c.cf, HOST, undefined, OWNER, quiet().log, { wait: noWait });
  return { ...c, r };
};
const want = (r: { pages: string; zoneId: string; auds: Record<"app" | "pages" | "publish" | "attach", string> }, workerMayBeAbsent = true) => ({
  host: HOST,
  pages: r.pages,
  owner: OWNER,
  zone: r.zoneId,
  auds: r.auds,
  workerMayBeAbsent,
});

// The edge (fake-cloudflare.ts fakeEdge): Access in front (the most specific application covering the
// URL; a service token only through a Service Auth policy), the real Worker on its route, Pages serving
// each deployment, workers.dev's error 1042.
const edge = (f: ReturnType<typeof fakeCloudflare>, over: EdgeOptions = {}): Fetch => fakeEdge(f, over);

describe("the configured values", () => {
  test("a plain lower-case hostname on the owner's domain passes; anything else is named", () => {
    expect(hostnameProblem("surface.example.com")).toBeNull();
    expect(hostnameProblem("app.surface.example.co.uk")).toBeNull();
    for (const bad of ["", "https://surface.example.com", "surface.example.com/x", "Surface.example.com", "*.example.com", "example", "surface.pages.dev", "x.workers.dev", "surface.example.com:443"])
      expect([bad, hostnameProblem(bad)]).not.toEqual([bad, null]);
  });
  test("the owner's email comes from the SURFACE_OWNER_EMAIL secret, one address", () => {
    expect(ownerEmailOf(" Owner@Example.com ")).toBe(OWNER);
    for (const bad of [undefined, "", "owner", "a b@example.com", "owner@example"]) expect(() => ownerEmailOf(bad)).toThrow(/SURFACE_OWNER_EMAIL/);
  });
});

describe("fix 3: the setup, in Cloudflare's documented order", () => {
  test("an empty account: the pages.dev application, then the custom domain and its CNAME, then the two on the hostname; a second run writes nothing", async () => {
    const { f, cf } = client(fakeCloudflare());
    const q = quiet();
    const r = await setup(cf, HOST, undefined, OWNER, q.log, { wait: noWait });
    expect(r.accountId).toBe(ACCOUNT);
    expect(r.zoneId).toBe(ZONE);
    expect(r.teamDomain).toBe(`https://surface-${ACCOUNT.slice(0, 8)}.cloudflareaccess.com`);
    expect(r.pages).toBe(PAGES);
    const dest = (name: string) => ((f.state.apps.find((a) => a.name === name)!.destinations as { uri: string }[]) ?? []).map((d) => d.uri);
    expect(dest(APP_NAME)).toEqual([HOST]);
    expect(dest(PAGES_APP)).toEqual([PAGES, `*.${PAGES}`]);
    expect(dest(PUBLISH_APP)).toEqual([`${HOST}/snapshot`, `${HOST}/snapshot/digest`]);
    expect(dest(ATTACH_APP)).toEqual([`${HOST}/snapshot/attach`]);
    expect(r.aud).toBe(String(f.state.apps.find((a) => a.name === PUBLISH_APP)!.aud));
    expect(r.auds.attach).toBe(String(f.state.apps.find((a) => a.name === ATTACH_APP)!.aud));
    for (const a of f.state.apps) {
      expect(a.type).toBe("self_hosted");
      expect(a.session_duration).toBe("720h");
      expect(a.allowed_idps).toEqual([f.state.idps[0].id]);
      expect((a.policies as { id: string }[]).map((p) => p.id)).toEqual([f.state.policies[0].id]);
    }
    expect(f.state.idps[0].type).toBe("onetimepin");
    expect(f.state.policies.map((p) => [p.name, p.decision, p.include])).toEqual([[OWNER_POLICY, "allow", [{ email: { email: OWNER } }]]]);
    expect(f.state.dns).toMatchObject([{ type: "CNAME", name: HOST, content: PAGES, proxied: true }]);
    expect(f.state.projects[0].source).toBeUndefined();
    // The order: the pages.dev application, the custom domain, its CNAME, then the hostname's three.
    const apps = f.writes.map((w, i) => [w, i] as const).filter(([w]) => w === `POST /accounts/${ACCOUNT}/access/apps`).map(([, i]) => i);
    const domain = f.writes.indexOf(`POST /accounts/${ACCOUNT}/pages/projects/surface/domains`);
    const dns = f.writes.indexOf(`POST /zones/${ZONE}/dns_records`);
    expect(apps.length).toBe(4);
    expect(apps[0]).toBeLessThan(domain);
    expect(domain).toBeLessThan(dns);
    expect(dns).toBeLessThan(apps[1]);
    expect(f.state.apps.map((a) => a.name)).toEqual([PAGES_APP, APP_NAME, PUBLISH_APP, ATTACH_APP]);
    expect(q.lines.join("\n")).not.toContain(OWNER);
    expect(cf.calls.some((c) => c.includes(" /user"))).toBe(false);
    const before = f.writes.length;
    const again = await setup(cf, HOST, undefined, OWNER, quiet().log, { wait: noWait });
    expect(f.writes.length).toBe(before);
    expect(again).toEqual(r);
  });

  test("a custom domain not active yet stops it, nothing on the hostname, nothing deployed; the next run carries on", async () => {
    const f = fakeCloudflare({ org: true, domainPendingReads: 1000 });
    const { cf } = client(f);
    await expect(setup(cf, HOST, undefined, OWNER, quiet().log, { wait: noWait, polls: 3 })).rejects.toThrow(/not active yet.*Nothing is deployed/);
    expect(f.state.apps.map((a) => a.name)).toEqual([PAGES_APP]);
    expect(f.state.deployments).toEqual([]);
    const g = fakeCloudflare({ org: true, domainPendingReads: 3 });
    const waits: number[] = [];
    await setup(cloudflare(SETUP_TOKEN, g.fetch), HOST, undefined, OWNER, quiet().log, { wait: async (ms) => void waits.push(ms), polls: 5 });
    expect(waits.length).toBeGreaterThan(0);
    expect(g.state.apps.map((a) => a.name)).toEqual([PAGES_APP, APP_NAME, PUBLISH_APP, ATTACH_APP]);
  });

  test("the domain is never added under Access, nor while the project serves a deployment", async () => {
    // Access already on the hostname (the known issue): refused, naming it, before any write to Pages.
    const a = await made();
    a.f.state.domains.length = 0;
    await expect(setup(a.cf, HOST, undefined, OWNER, quiet().log, { wait: noWait })).rejects.toThrow(/missing while an Access application covers it .*surface/);
    // A deployment there: refused, so nothing is served on the hostname before Access covers it.
    const b = client();
    await setup(b.cf, HOST, undefined, OWNER, quiet().log, { wait: noWait });
    b.f.state.domains.length = 0;
    b.f.state.apps = b.f.state.apps.filter((x) => x.name === PAGES_APP);
    b.f.state.deployments.push({ id: "d1", project: "surface", url: `https://d1.${PAGES}`, aliases: [], environment: "production" });
    await expect(setup(b.cf, HOST, undefined, OWNER, quiet().log, { wait: noWait })).rejects.toThrow(/holds 1 deployment/);
    expect(b.f.state.domains).toEqual([]);
  });

  test("it refuses what it didn't make: a DNS record elsewhere, another application on the hosts", async () => {
    const a = client();
    a.f.state.dns.push({ id: "1".repeat(32), type: "A", name: HOST, content: "192.0.2.1", proxied: false });
    await expect(setup(a.cf, HOST, undefined, OWNER, quiet().log, { wait: noWait })).rejects.toThrow(/DNS surface\.example\.com already has a record/);
    expect(a.f.state.dns.length).toBe(1);
    const b = client();
    b.f.state.apps.push({ id: "2".repeat(32), name: "old", type: "self_hosted", destinations: [{ uri: `*.${PAGES}` }], aud: "x" });
    await expect(setup(b.cf, HOST, undefined, OWNER, quiet().log, { wait: noWait })).rejects.toThrow(/another Access application covers/);
  });

  test("another application touches the hosts when it names one, a host below one, or a wildcard over one", () => {
    const hosts = [HOST, PAGES, `*.${PAGES}`];
    for (const d of [HOST, `${HOST}/snapshot`, "*.example.com", `abc.${PAGES}`, "*.pages.dev", "x.surface.example.com"]) expect([d, touches(d, hosts)]).toEqual([d, true]);
    for (const d of ["other.example.com", "example.com", "surface-x2.pages.dev", "*.other.example.com"]) expect([d, touches(d, hosts)]).toEqual([d, false]);
  });

  test("no zone for the hostname, or one not active yet, stops it naming why", async () => {
    await expect(setup(client(fakeCloudflare({ zoneName: "other.example" })).cf, HOST, undefined, OWNER, quiet().log)).rejects.toThrow(/no zone on this account holds/);
    await expect(setup(client(fakeCloudflare({ zoneStatus: "pending" })).cf, HOST, undefined, OWNER, quiet().log)).rejects.toThrow(/is pending, not active/);
  });

  test("an error names the call and Cloudflare's codes, never the token; a list that isn't one throws", async () => {
    const f = fakeCloudflare();
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    const e = await cf.get("/accounts/x/nothing").catch((x) => x);
    expect(e).toBeInstanceOf(CfError);
    expect(String(e.message)).toBe("Cloudflare GET /accounts/x/nothing: 404 (codes 7003)");
    expect(String(e.message)).not.toContain(SETUP_TOKEN);
    expect(() => cloudflare("two words")).toThrow();
    const odd = cloudflare("t", async () => new Response(JSON.stringify({ success: true, result: { not: "a list" } })));
    await expect(odd.list("/accounts/x/access/apps")).rejects.toThrow(/not a list/);
    await expect(odd.rows("/accounts")).rejects.toThrow(/not a list/);
  });
});

describe("fix 4: the CNAME, proxied true and to exactly <project>.pages.dev, read back", () => {
  const rec = (content: string, proxied: unknown = true, type = "CNAME", name = HOST) => ({ id: "1".repeat(32), type, name, content, proxied } as { id: string; type: string; name: string; content: string; proxied?: boolean });
  test("only one proxied CNAME to exactly the project's host passes", () => {
    expect(dnsVerdict([rec(PAGES)], HOST, PAGES)).toBe("ok");
    expect(dnsVerdict([], HOST, PAGES)).toBe("none");
    for (const [name, records] of [
      ["proxied false", [rec(PAGES, false)]],
      ["proxied missing", [{ id: "1".repeat(32), type: "CNAME", name: HOST, content: PAGES }]],
      ["proxied the text true", [rec(PAGES, "true")]],
      ["another project", [rec("other-project.pages.dev")]],
      ["a suffix of it", [rec(`x.${PAGES}`)]],
      ["upper case", [rec(PAGES.toUpperCase())]],
      ["a trailing dot", [rec(`${PAGES}.`)]],
      ["two records", [rec(PAGES), rec(PAGES)]],
      ["an A record", [rec("192.0.2.1", true, "A")]],
    ] as const)
      expect([name, dnsVerdict([...records], HOST, PAGES)]).not.toEqual([name, "ok"]);
    expect(dnsVerdict([rec(PAGES, false)], HOST, PAGES)).toMatch(/not proxied \(proxied is false\)/);
  });
  test("Pages making the CNAME itself is accepted, idempotently; a race is read again", async () => {
    const { f, cf } = client(fakeCloudflare({ org: true, pagesMakesCname: true }));
    await setup(cf, HOST, undefined, OWNER, quiet().log, { wait: noWait });
    expect(f.state.dns.length).toBe(1);
    const writes = f.writes.length;
    await setup(cf, HOST, undefined, OWNER, quiet().log, { wait: noWait });
    expect(f.writes.length).toBe(writes);
    const h = fakeCloudflare({ org: true });
    const elsewhere: Fetch = async (url, i) => {
      if (String(i.method) === "POST" && new URL(url).pathname.endsWith("/dns_records")) {
        h.state.dns.push({ id: "9".repeat(32), type: "CNAME", name: HOST, content: PAGES, proxied: false });
        return new Response(JSON.stringify({ success: false, errors: [{ code: 81053 }], result: null }), { status: 400 });
      }
      return h.fetch(url, i);
    };
    await expect(setup(cloudflare(SETUP_TOKEN, elsewhere), HOST, undefined, OWNER, quiet().log, { wait: noWait })).rejects.toThrow(/not proxied/);
  });
  test("the pre-deploy check and the cleanup's re-check both read it back: proxied=false and another target fail them", async () => {
    for (const [name, change, why] of [
      ["proxied=false", (r: Record<string, unknown>) => void (r.proxied = false), /not proxied \(proxied is false\)/],
      ["another target", (r: Record<string, unknown>) => void (r.content = "evil.example.net"), /not one proxied CNAME to exactly/],
      ["gone", null, /has no record/],
    ] as const) {
      const { f, cf, r } = await made();
      if (change) change(f.state.dns[0]);
      else f.state.dns.length = 0;
      expect([name, (await protectionProblems(cf, ACCOUNT, want(r))).join("\n")]).toEqual([name, expect.stringMatching(why)]);
      const c = await cleanup(cf, { host: HOST, owner: OWNER, run: "5", attempt: "1", tokenId: "", inventory: JSON.stringify(await inventory(cf, ACCOUNT, ZONE, tokenName("deploy", "5", "1"))), deployments: [], realDeployed: false }, quiet().log);
      expect([name, c.join("\n")]).toEqual([name, expect.stringMatching(why)]);
    }
  });
});

describe("Access read back before anything is served", () => {
  test("right after the setup it passes (no Worker yet is safe before the first deploy, a problem after)", async () => {
    const { cf, r } = await made();
    expect(await protectionProblems(cf, ACCOUNT, want(r, true))).toEqual([]);
    expect((await protectionProblems(cf, ACCOUNT, want(r, false))).join("\n")).toMatch(/workers\.dev setting could not be read/);
  });
  test("each mismatch is named", async () => {
    const app = (f: ReturnType<typeof fakeCloudflare>, name: string) => f.state.apps.find((a) => a.name === name)!;
    const cases: [string, (f: ReturnType<typeof fakeCloudflare>) => void, RegExp][] = [
      ["the hostname application on the pages.dev host too", (f) => void (app(f, APP_NAME).destinations as unknown[]).push({ uri: PAGES }), /surface doesn't cover exactly/],
      ["the pages.dev application without previews", (f) => void (app(f, PAGES_APP).destinations = [{ uri: PAGES }]), /surface pages\.dev doesn't cover exactly/],
      ["the publish application on the whole host", (f) => void (app(f, PUBLISH_APP).destinations = [{ uri: HOST }]), /surface publish doesn't cover exactly/],
      ["no pages.dev application", (f) => void (f.state.apps = f.state.apps.filter((a) => a.name !== PAGES_APP)), /0 Access applications named surface pages\.dev/],
      ["a looser owner policy", (f) => void (f.state.policies[0].include = [{ email: { email: OWNER } }, { everyone: {} }]), /not Allow for exactly the owner's email/],
      ["an exclude on the owner policy", (f) => void (f.state.policies[0].exclude = [{ everyone: {} }]), /not Allow for exactly/],
      ["an extra policy", (f) => {
        f.state.policies.push({ id: "8".repeat(32), name: "extra", decision: "bypass", include: [{ everyone: {} }] });
        (app(f, APP_NAME).policies as unknown[]).push({ id: "8".repeat(32), precedence: 2 });
      }, /surface's policies are not exactly/],
      ["no policy at all", (f) => void (app(f, PAGES_APP).policies = []), /policies are not exactly .*none/],
      ["the exporter's policy on the whole app (fix 5)", (f) => {
        f.state.serviceTokens.push({ id: "7".repeat(32), name: "surface-exporter run 1 attempt 1", client_id: "c.access" });
        f.state.policies.push({ id: "6".repeat(32), name: EXPORTER_POLICY, decision: "non_identity", include: [{ service_token: { token_id: "7".repeat(32) } }] });
        (app(f, APP_NAME).policies as unknown[]).push({ id: "6".repeat(32), precedence: 2 });
      }, /application surface's policies are not exactly "surface owner": surface owner, surface exporter/],
      ["an exporter policy for any service token", (f) => {
        f.state.policies.push({ id: "6".repeat(32), name: EXPORTER_POLICY, decision: "non_identity", include: [{ any_valid_service_token: {} }] });
        (app(f, PUBLISH_APP).policies as unknown[]).push({ id: "6".repeat(32), precedence: 2 });
      }, /not Service Auth for exactly one/],
      ["another login", (f) => void (app(f, PUBLISH_APP).allowed_idps = ["x".repeat(32)]), /surface publish allows a login other than the one-time PIN/],
      ["another application on a host", (f) => void f.state.apps.push({ id: "5".repeat(32), name: "loose", type: "self_hosted", destinations: [{ uri: `${HOST}/snapshot/digest` }], aud: "y" }), /another Access application \(loose\)/],
      ["a Git-connected Pages project", (f) => void (f.state.projects[0].source = { type: "github" }), /not the Direct Upload project/],
      ["the custom domain gone", (f) => void (f.state.domains.length = 0), /custom domain surface\.example\.com is not there and active/],
      ["another route on the host", (f) => void f.state.routes.push({ id: "4".repeat(32), pattern: `${HOST}/*`, script: "other" }), /Worker routes on surface\.example\.com are not exactly/],
    ];
    for (const [name, change, expected] of cases) {
      const { f, cf, r } = await made();
      change(f);
      expect([name, (await protectionProblems(cf, ACCOUNT, want(r))).join("\n")]).toEqual([name, expect.stringMatching(expected)]);
    }
    const { cf, r } = await made();
    expect((await protectionProblems(cf, ACCOUNT, { ...want(r), auds: { ...r.auds, publish: "another-aud" } })).join("\n")).toMatch(/surface publish's audience tag is not the one/);
  });
  test("an ambiguous answer fails closed: a list that isn't one, or a call refused", async () => {
    const { f, r } = await made();
    const odd = cloudflare("t", async (url, i) => {
      if (new URL(url).pathname.endsWith("/access/policies")) return new Response(JSON.stringify({ success: true, result: { id: "x" } }));
      if (new URL(url).pathname.endsWith("/access/identity_providers")) return new Response(JSON.stringify({ success: false, errors: [{ code: 10000 }] }), { status: 403 });
      return f.fetch(url, { ...i, headers: { authorization: `Bearer ${SETUP_TOKEN}` } });
    });
    const p = (await protectionProblems(odd, ACCOUNT, want(r))).join("\n");
    expect(p).toMatch(/Access policies could not be read/);
    expect(p).toMatch(/Access logins could not be read/);
    const none = cloudflare("t", async () => new Response("", { status: 500 }));
    expect((await protectionProblems(none, ACCOUNT, want(r))).join("\n")).toMatch(/Access applications could not be read/);
  });
});

describe("tokens, each named for its run and attempt (fix 6)", () => {
  type Made = { policies: { resources: Record<string, string>; permission_groups: { id: string }[] }[]; expires_on: string; name: string };
  test("the deploy's one narrow token and the Pi's, through the account's token API, each its own groups at their own scope", async () => {
    const { f, cf } = client();
    const now = Date.parse("2026-11-29T12:00:00Z");
    const d = await mint(cf, "deploy", ACCOUNT, ZONE, now, "77", "2");
    const pi = await mint(cf, "pi", ACCOUNT, null, now, "77", "2");
    expect(cf.calls.filter((c) => c.startsWith("POST"))).toEqual(Array(2).fill(`POST /accounts/${ACCOUNT}/tokens`));
    const nameOf = (id: string) => f.state.groups.find((g) => g.id === id)!.name;
    const madeOf = (id: string): Made => {
      const x = f.state.tokens.find((t) => t.id === id)!;
      return { policies: x.policies as Made["policies"], expires_on: String(x.expires_on), name: String(x.name) };
    };
    const shape = (m: Made) => m.policies.map((p) => [Object.keys(p.resources), p.permission_groups.map((g) => nameOf(g.id))]);
    expect(shape(madeOf(d.id))).toEqual([
      [[`com.cloudflare.api.account.${ACCOUNT}`], ["Pages Write", "Workers Scripts Write"]],
      [[`com.cloudflare.api.account.zone.${ZONE}`], ["Workers Routes Write", "Zone Read"]],
    ]);
    expect(madeOf(d.id).name).toBe("surface deploy run 77 attempt 2");
    expect(Date.parse(madeOf(d.id).expires_on) - now).toBe(MINT_TTL_MS);
    expect(shape(madeOf(pi.id))).toEqual([[[`com.cloudflare.api.account.${ACCOUNT}`], ["Access: Service Tokens Write"]]]);
    expect(madeOf(pi.id).name).toBe("surface pi run 77 attempt 2");
    expect(Date.parse(madeOf(pi.id).expires_on) - now).toBe(PI_TTL_MS);
    expect(() => tokenName("deploy", "77; x", "1")).toThrow(/numbers/);
    expect(exporterNameFor("surface pi run 77 attempt 2")).toBe("surface-exporter run 77 attempt 2");
    expect(() => exporterNameFor("surface deploy run 77 attempt 2")).toThrow();
  });
  test("a name at both scopes resolves at the scope it is used at; none, or two at that scope, fails before any token", async () => {
    const groups = [
      { id: "1".repeat(32), name: "Access: Apps and Policies Write", scopes: ["com.cloudflare.api.account"] },
      { id: "2".repeat(32), name: "Access: Apps and Policies Write", scopes: ["com.cloudflare.api.account.zone"] },
      { id: "4".repeat(32), name: "Twice", scopes: ["com.cloudflare.api.account"] },
      { id: "5".repeat(32), name: "Twice", scopes: ["com.cloudflare.api.account"] },
    ];
    expect(groupAt(groups, "Access: Apps and Policies Write", "zone")).toEqual({ id: "2".repeat(32) });
    expect(() => groupAt(groups, "Twice", "account")).toThrow(/more than one/);
    const { f, cf } = client();
    f.state.groups = f.state.groups.filter((g) => g.name !== "Zone Read");
    await expect(mint(cf, "deploy", ACCOUNT, ZONE, 0, "1", "1")).rejects.toThrow(/no permission group named "Zone Read" at the zone/);
    expect(f.state.tokens.length).toBe(0);
  });
  test("revoke deletes only a token the surface minted, of that kind, by id; tokensNamed finds a run's", async () => {
    const { f, cf } = client();
    const t = await mint(cf, "deploy", ACCOUNT, ZONE, Date.now(), "9", "1");
    await expect(revoke(cf, ACCOUNT, t.id, "pi")).rejects.toThrow(/not one the surface minted for pi/);
    expect((await tokensNamed(cf, ACCOUNT, "surface deploy run 9 attempt 1")).map((x) => x.id)).toEqual([t.id]);
    expect(await tokensNamed(cf, ACCOUNT, "surface deploy run 9 attempt 2")).toEqual([]);
    await revoke(cf, ACCOUNT, t.id, "deploy");
    await revoke(cf, ACCOUNT, t.id, "deploy");
    f.state.tokens.push({ id: "c".repeat(32), name: "the owner's setup token" });
    await expect(revoke(cf, ACCOUNT, "c".repeat(32))).rejects.toThrow(/not one the surface minted/);
    await expect(revoke(cf, ACCOUNT, "not-an-id")).rejects.toThrow(/not a token id/);
  });
});

describe("fix 1: the uploads, through the API, from the checked artifacts", () => {
  test("BLAKE3 matches its published vectors, so Pages' asset names are wrangler's", () => {
    const vec = (n: number) => new Uint8Array(n).map((_, i) => i % 251);
    expect(blake3Hex("")).toBe("af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262");
    expect(blake3Hex("abc")).toBe("6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85");
    expect(blake3Hex(vec(1))).toBe("2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213");
    expect(blake3Hex(vec(1024))).toBe("42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7");
    expect(blake3Hex(vec(1025))).toBe("d00278ae47eb27b34faecf67b4fe263f82d5412916c1ffd97c8cb7fb814b8444");
    expect(blake3Hex(vec(2048))).toBe("e776b6028c7cd22a4d0ba182a8bf62205d2ef576467e838ed6f2529b85fba24a");
    expect(blake3Hex(vec(4097))).toBe("9b4052b38f1c5fc8b1f9ff7ac7b27cd242487b3d890d15c96a1c25b8aa0fb995");
    expect(blake3Hex(vec(31744))).toBe("62b6960e1a44bcc1eb1a611a8d6235b6b4b78f32e7abc4fb4c6cdcce94895c47");
    expect(pagesHash("index.html", new TextEncoder().encode("hi"))).toBe(blake3Hex("aGk=html").slice(0, 32));
  });
  test("the web build's digest moves with any file; the trusted job's build must equal both runners'", () => {
    const dir = mkdtempSync(join(tmpdir(), "surface-dist-"));
    writeFileSync(join(dir, "index.html"), "<html>");
    mkdirSync(join(dir, "js"));
    writeFileSync(join(dir, "js", "a.js"), "x");
    const files = readTree(dir);
    expect([...files.keys()]).toEqual(["index.html", "js/a.js"]);
    expect(treeDigest(files)).toBe(sha256Hex(`${sha256Hex("<html>")}  index.html\n${sha256Hex("x")}  js/a.js\n`));
    const web = WEB();
    const d = treeDigest(web);
    expect(checkedWeb(web, { runnerDigests: [d, d], headersText: HEADERS, pinned: d })).toBe(web);
    expect(() => checkedWeb(web, { runnerDigests: [d, "0".repeat(64)], headersText: HEADERS, pinned: d })).toThrow(/differs from a build runner's/);
    web.set("extra.txt", new Uint8Array(1));
    expect(() => checkedWeb(web, { runnerDigests: [d, d], headersText: HEADERS, pinned: d })).toThrow(/not the reviewed one pinned/);
    const e = treeDigest(web);
    expect(() => checkedWeb(web, { runnerDigests: [d, d], headersText: HEADERS, pinned: e })).toThrow(/differs from a build runner's/);
  });
  test("held round 3, item 2: the web export's content rules, with the committed _headers, in the trusted job", () => {
    const page = (html: string, headers = HEADERS) =>
      new Map<string, Uint8Array>([
        ["index.html", new TextEncoder().encode(html)],
        ["js/web/a.js", new TextEncoder().encode("console.log(1)")],
        ["_headers", new TextEncoder().encode(headers)],
      ]);
    expect(distProblems(page('<html><script src="/js/web/a.js" defer></script></html>'), HEADERS)).toEqual([]);
    // The build's _headers must be the committed file, byte for byte (a build can't set or weaken one).
    expect(distProblems(page("<html></html>", HEADERS.replace("script-src 'self'", "script-src 'self' https://evil.example")), HEADERS)).toEqual(["the web build's _headers is not byte for byte surface/app/public/_headers"]);
    expect(distProblems(new Map([...page("<html></html>")].filter(([k]) => k !== "_headers")), HEADERS)).toEqual(["the web build has no _headers"]);
    // An inline script, or a snapshot, in the export.
    expect(distProblems(page("<html><script>fetch('/snapshot')</script></html>"), HEADERS).join("\n")).toMatch(/index\.html has an inline script/);
    expect(distProblems(new Map([...page("<html></html>"), ["snapshot.json", new Uint8Array(1)]]), HEADERS).join("\n")).toMatch(/holds a snapshot/);
    // The committed file itself must hold the strict policy.
    const loose = HEADERS.replace("connect-src 'self'", "connect-src *");
    expect(distProblems(page("<html></html>", loose), loose).join("\n")).toMatch(/connect-src must be 'self' alone/);
    // And the committed file today does.
    expect(distProblems(page("<html></html>"), HEADERS)).toEqual([]);
  });
  test("Pages Direct Upload: only the missing assets, the manifest, _headers apart; code or routing files are refused", async () => {
    const { f, cf } = await made();
    const t = await mint(cf, "deploy", ACCOUNT, ZONE, Date.now(), "3", "1");
    const narrow = cloudflare(t.value, f.fetch);
    const files = new Map<string, Uint8Array>([
      ["index.html", new TextEncoder().encode("<html>app</html>")],
      ["_expo/static/js/a.js", new TextEncoder().encode("console.log(1)")],
      ["_headers", new TextEncoder().encode("/*\n  X-Content-Type-Options: nosniff\n")],
    ]);
    const d = await pagesDeploy(narrow, ACCOUNT, "surface", files, { branch: "main", commit: "a".repeat(40), message: "m" }, f.fetch);
    const row = f.state.deployments.find((x) => x.id === d.id)!;
    const dep = { manifest: row.manifest as Record<string, string>, headers: String(row.headers), environment: String(row.environment) };
    expect(Object.keys(dep.manifest).sort()).toEqual(["/_expo/static/js/a.js", "/index.html"]);
    expect(dep.manifest["/index.html"]).toBe(pagesHash("index.html", files.get("index.html")!));
    expect(dep.headers).toContain("nosniff");
    expect(dep.environment).toBe("production");
    expect(f.state.assets.get(dep.manifest["/index.html"])).toEqual({ value: Buffer.from("<html>app</html>").toString("base64"), contentType: "text/html" });
    // The assets went with Pages' own upload token, the rest with the narrow token; never the setup token.
    expect(f.log.filter((c) => c.path.startsWith("/pages/assets/")).every((c) => c.by === "upload")).toBe(true);
    const uploadCalls = f.log.filter((c) => c.path.endsWith("/pages/projects/surface/upload-token") || (c.method === "POST" && c.path.endsWith("/pages/projects/surface/deployments")));
    expect(uploadCalls.map((c) => c.by)).toEqual([t.name, t.name]);
    // Again: nothing missing, nothing uploaded.
    const uploads = f.log.filter((c) => c.path === "/pages/assets/upload").length;
    await pagesDeploy(narrow, ACCOUNT, "surface", files, { branch: "main", commit: "a".repeat(40), message: "m" }, f.fetch);
    expect(f.log.filter((c) => c.path === "/pages/assets/upload").length).toBe(uploads);
    // Item 4: each Pages control file, and anything not a plain static file, is refused before a call.
    const calls = f.log.length;
    for (const bad of ["_worker.js", "_worker.bundle", "_redirects", "_routes.json", "functions/x.js", "node_modules/a.js", "x.wasm"])
      await expect(pagesDeploy(narrow, ACCOUNT, "surface", new Map([...files, [bad, new Uint8Array(1)]]), { branch: "main", commit: "a".repeat(40), message: "m" }, f.fetch)).rejects.toThrow(/the build is refused/);
    expect(f.log.length).toBe(calls);
  });
  test("the Worker's upload: wrangler.toml's date, store and variables, the deploy's own, secrets kept, migrations only when due", () => {
    const cfg = workerConfig(WRANGLER);
    expect(cfg.compatibilityDate).toBe("2026-11-01");
    expect(cfg.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["SnapshotStore"] }]);
    const fresh = workerMetadata(cfg, { ACCESS_AUD: "a" }, { exists: false, tag: null });
    expect(fresh).toEqual({
      main_module: "index.js",
      compatibility_date: "2026-11-01",
      bindings: [
        { type: "durable_object_namespace", name: "STORE", class_name: "SnapshotStore" },
        { type: "plain_text", name: "STORE_NAME", text: "latest" },
        { type: "plain_text", name: "ACCESS_AUD", text: "a" },
      ],
      keep_bindings: ["secret_text"],
      migrations: { new_tag: "v1", steps: [{ new_sqlite_classes: ["SnapshotStore"] }] },
    });
    expect("migrations" in workerMetadata(cfg, {}, { exists: true, tag: "v1" })).toBe(false);
    expect(() => workerConfig(WRANGLER.replace('new_sqlite_classes = ["SnapshotStore"]', 'deleted_classes = ["SnapshotStore"]'))).toThrow(/can't send/);
    expect(() => workerConfig(WRANGLER.replace('STORE_NAME = "latest"', "STORE_NAME = 1"))).toThrow(/not text/);
  });
  test("the canary holds nothing of the app or a record, its marker is fresh each time, and its Worker has no class", () => {
    const a = canary();
    const b = canary();
    expect(a.marker).not.toBe(b.marker);
    expect([...a.files.keys()]).toEqual(["index.html"]);
    expect(a.worker).toContain(a.line);
    expect(a.worker).not.toMatch(/OWNER|PUBLISHER|threads|snapshot\b/i);
    expect(exportedClasses(a.worker)).toEqual([]);
    // Item 7: each run's canary has a name of its own, never the live script's.
    expect(canaryName("41", "1")).toBe("surface-canary-41-1");
    expect(canaryName("41", "2")).not.toBe(canaryName("41", "1"));
    expect(canaryName("41", "1")).not.toBe(WORKER);
    expect(() => canaryName("x", "1")).toThrow(/must be numbers/);
  });
  test("held round 3, item 3: Cloudflare's Durable Object rules, modelled; no upload ever drops or renames the store's class", async () => {
    const { f, cf } = await made();
    const cfg = workerConfig(WRANGLER);
    // The real bundle exports the class; one that doesn't is refused here, before it is sent.
    expect(exportedClasses(await bundleWorker())).toEqual(["SnapshotStore"]);
    expect(exportedClasses("var a = 1;\nexport {\n  X as SnapshotStore,\n  w as default\n};")).toEqual(["SnapshotStore"]);
    expect(classProblems("export default {}", cfg)).toEqual(["the Worker bundle doesn't export SnapshotStore, the class its STORE binding names (Cloudflare refuses it, 10064)"]);
    const bare = new TextEncoder().encode("export default {}");
    await expect(uploadVersion(cf, ACCOUNT, WORKER, bare, sha256Hex(bare), cfg, {}, {}, { exists: true, tag: "v1", version: null, namespaces: {} })).rejects.toThrow(/doesn't export SnapshotStore/);
    expect(f.log.some((c) => c.method !== "GET" && c.path.includes(`/workers/scripts/${WORKER}`))).toBe(false);
    // The fake refuses as Cloudflare does: a binding to a class the module doesn't export (10061); once
    // the class exists, a version that drops it (10064), as the round-2 canary would have been.
    const put = async (module: string, meta: Record<string, unknown>) => {
      const form = new FormData();
      form.append("metadata", JSON.stringify({ main_module: "index.js", compatibility_date: "2026-11-01", ...meta }));
      form.append("index.js", new File([module], "index.js", { type: "application/javascript+module" }));
      return cf.form("PUT", `/accounts/${ACCOUNT}/workers/scripts/${WORKER}`, form).then(() => 0, (e: CfError) => e.codes[0]);
    };
    const store = { bindings: [{ type: "durable_object_namespace", name: "STORE", class_name: "SnapshotStore" }] };
    expect(await put("export default {}", { ...store, migrations: { new_tag: "v1", steps: [{ new_sqlite_classes: ["SnapshotStore"] }] } })).toBe(10061);
    expect(await put(BUNDLE, { ...store, migrations: { new_tag: "v1", steps: [{ new_sqlite_classes: ["SnapshotStore"] }] } })).toBe(0);
    expect(await put("export default {}", { bindings: [] })).toBe(10064);
    expect(await put(BUNDLE, store)).toBe(0);
    expect(f.state.destroyed).toEqual([]);
    // The metadata this deploy sends has no way to delete or rename a class, whatever wrangler.toml says.
    for (const live of [{ exists: false, tag: null }, { exists: true, tag: "v1" }]) expect(JSON.stringify(workerMetadata(cfg, {}, live))).not.toMatch(/deleted_classes|renamed_classes|transferred_classes/);
  });
  test("review round 2, item 1: no migration in an ordinary deploy; the first carries the initial one; anything else is refused before upload", async () => {
    const cfg = workerConfig(WRANGLER);
    const live = { exists: true, tag: "v1" };
    // Exact metadata, checked before it is sent: a first deploy's migrations are exactly the initial one;
    // a later deploy's are none at all, over the initial tag.
    expect(metadataProblems(workerMetadata(cfg, {}, { exists: false, tag: null }), cfg, { exists: false, tag: null })).toEqual([]);
    expect(metadataProblems(workerMetadata(cfg, {}, live), cfg, live)).toEqual([]);
    expect(metadataProblems({ ...workerMetadata(cfg, {}, live), migrations: { old_tag: "v1", new_tag: "v2", steps: [{ new_sqlite_classes: ["X"] }] } }, cfg, live)).toEqual([
      expect.stringMatching(/sends no migrations; this one does/),
    ]);
    expect(metadataProblems({ ...workerMetadata(cfg, {}, live), migrations: { old_tag: "v1", new_tag: "v1", steps: [] } }, cfg, live)).toEqual([expect.stringMatching(/sends no migrations/)]);
    expect(metadataProblems({ ...workerMetadata(cfg, {}, { exists: false, tag: null }), migrations: { new_tag: "v1", steps: [{ new_sqlite_classes: ["SnapshotStore"] }, { deleted_classes: ["SnapshotStore"] }] } }, cfg, { exists: false, tag: null }).join("; ")).toMatch(/deletes, renames or transfers.*exactly the store's initial migration/);
    expect(metadataProblems({ ...workerMetadata(cfg, {}, live), tail_consumers: [] }, cfg, live)).toEqual(["the upload's metadata has tail_consumers, which this deploy never sends"]);
    expect(metadataProblems(workerMetadata(cfg, {}, live), cfg, { exists: true, tag: "v2" })).toEqual([expect.stringMatching(/tag is v2, not the store's initial v1/)]);
    // wrangler.toml with a second migration: refused before anything is sent (changing migrations is
    // out of this pipeline).
    const two = workerConfig(WRANGLER + '\n[[migrations]]\ntag = "v2"\nnew_sqlite_classes = ["Other"]\n');
    expect(() => initialMigration(two)).toThrow(/holds 2 migrations.*separate owner-approved change/);
    expect(migrationProblem(two, { exists: true, tag: "v1", version: "x", namespaces: {} })).toMatch(/holds 2 migrations/);
    const { f, cf } = await made();
    await expect(placeholderDeploy(cf, ACCOUNT, WORKER, two)).rejects.toThrow(/holds 2 migrations/);
    const b = new TextEncoder().encode(BUNDLE);
    await expect(uploadVersion(cf, ACCOUNT, WORKER, b, sha256Hex(b), two, {}, {}, { exists: true, tag: "v1", version: null, namespaces: {} })).rejects.toThrow(/holds 2 migrations/);
    expect(f.log.some((c) => c.method !== "GET" && c.path.includes(`/workers/scripts/${WORKER}`))).toBe(false);
    // A first deploy (the placeholder, carrying the initial migration), then versions: none sends
    // migrations, the tag stays v1. A versions upload carrying migrations is refused by Cloudflare.
    await placeholderDeploy(cf, ACCOUNT, WORKER, cfg);
    expect(f.state.scripts.get(WORKER)!.metadata.migrations).toEqual({ new_tag: "v1", steps: [{ new_sqlite_classes: ["SnapshotStore"] }] });
    const first = currentVersion(f.state.scripts.get(WORKER)!)!;
    const b2 = new TextEncoder().encode(BUNDLE + "// 2\n");
    const v2 = await uploadVersion(cf, ACCOUNT, WORKER, b2, sha256Hex(b2), cfg, {}, {}, await liveWorker(cf, ACCOUNT, WORKER));
    await deployVersions(cf, ACCOUNT, WORKER, [{ version_id: v2, percentage: 100 }]);
    expect(f.state.scripts.get(WORKER)!.metadata.migrations).toBeUndefined();
    expect(f.state.scripts.get(WORKER)!.migration_tag).toBe("v1");
    // So the rollback to the first version works.
    await cf.post(`/accounts/${ACCOUNT}/workers/scripts/${WORKER}/deployments`, { strategy: "percentage", versions: [{ version_id: first, percentage: 100 }] });
    expect(currentVersion(f.state.scripts.get(WORKER)!)).toBe(first);
    // The fake models Cloudflare's refusal of a rollback across a migration: a version made before a
    // migration (sent by hand here, never by the deploy) can't be rolled back to.
    const form = new FormData();
    form.append("metadata", JSON.stringify({ ...workerMetadata(cfg, {}, { exists: false, tag: null }), migrations: { old_tag: "v1", new_tag: "v2", steps: [{ new_sqlite_classes: ["Other"] }] } }));
    form.append("index.js", new File([BUNDLE + "export class Other {}\n"], "index.js", { type: "application/javascript+module" }));
    await cf.form("PUT", `/accounts/${ACCOUNT}/workers/scripts/${WORKER}`, form);
    const err = await cf.post(`/accounts/${ACCOUNT}/workers/scripts/${WORKER}/deployments`, { strategy: "percentage", versions: [{ version_id: first, percentage: 100 }] }).then(() => null, (e: CfError) => e);
    expect(err?.codes).toEqual([ROLLBACK_ACROSS_MIGRATION]);
    // And the deploy refuses to upload over the migrated script at all.
    await expect(uploadVersion(cf, ACCOUNT, WORKER, b, sha256Hex(b), cfg, {}, {}, await liveWorker(cf, ACCOUNT, WORKER))).rejects.toThrow(/tag is v2, not the store's initial v1|migration tag v2 is not the store's initial v1/);
  });
});

/// A whole deploy against the fake and the edge: a small web build standing in for the real one (the
// deploy builds surface/app/web itself unless given one; build.test.ts covers that build), both runners'
// digests of it, the committed headers, the key list.
const WEB = () =>
  new Map<string, Uint8Array>([
    ["_headers", new TextEncoder().encode(HEADERS)],
    ["app.js", new TextEncoder().encode("console.log('the app')")],
    ["index.html", new TextEncoder().encode('<html>the app<script type="module" src="/app.js"></script></html>')],
  ]);
async function artifacts(bundle = BUNDLE): Promise<Omit<DeployInput, "host" | "owner" | "run" | "attempt">> {
  const k = makeKeyPair();
  const digest = treeDigest(WEB());
  const worker = sha256Hex(new TextEncoder().encode(bundle));
  return {
    commit: "b".repeat(40),
    runnerDigests: [digest, digest],
    workerDigests: [worker, worker],
    web: { keys: "", talkUrl: "" },
    webPin: digest,
    headersText: HEADERS,
    keysText: `${k.publicEntry}\n`,
    wranglerToml: WRANGLER,
  };
}
type Edge = EdgeOptions;
async function deployed(o: { f?: ReturnType<typeof fakeCloudflare>; cf?: ReturnType<typeof cloudflare>; edge?: Edge; uncover?: string[]; input?: Partial<DeployInput>; deps?: Partial<DeployDeps> } = {}) {
  const f = o.f ?? fakeCloudflare({ org: true });
  const cf = o.cf ?? cloudflare(SETUP_TOKEN, f.fetch);
  const outputs: Record<string, string> = {};
  const q = quiet();
  const bundle = o.deps && "bundle" in o.deps ? (o.deps.bundle ? await o.deps.bundle() : await bundleWorker()) : BUNDLE;
  const input: DeployInput = { host: HOST, owner: OWNER, run: "41", attempt: "1", ...(await artifacts(bundle)), ...o.input };
  const err = await deploy(cf, input, {
    output: (k, v) => void (outputs[k] = v),
    log: q.log,
    fetch: edge(f, { uncover: o.uncover, ...o.edge }),
    apiFetch: f.fetch,
    now: () => Date.now(),
    wait: noWait,
    canaryRetries: 1,
    narrow: (t) => cloudflare(t, f.fetch),
    mask: () => {},
    bundle: async () => BUNDLE,
    webBuild: async () => WEB(),
    runCheck: () => [],
    ...o.deps,
  }).then(
    () => null,
    (e: Error) => e,
  );
  return { f, cf, outputs, lines: q.lines, err, input };
}
const cleanupOf = (cf: ReturnType<typeof cloudflare>, o: Record<string, string>, run = "41", x: { f?: ReturnType<typeof fakeCloudflare>; passed?: boolean; log?: (l: string) => void; edge?: EdgeOptions } = {}) =>
  cleanup(
    cf,
    {
      host: HOST,
      owner: OWNER,
      run,
      attempt: "1",
      inventory: o.inventory ?? "",
      deployments: [o.deployment_real].filter(Boolean) as string[],
      realDeployed: !!o.deployment_real,
      deployPassed: x.passed ?? true,
    },
    x.log ?? quiet().log,
    x.f ? { fetch: edge(x.f, x.edge), wait: noWait, retries: 0 } : {},
  );
const probed = (lines: string[]) => lines.filter((l) => /^(ok  |FAIL) (anonymous|workers\.dev) https/.test(l)).map((l) => /^(?:ok  |FAIL) (?:anonymous|workers\.dev) (\S+):/.exec(l)![1]);
const OWN = new RegExp(`^https://[0-9a-f]{8}\\.${PAGES.replace(/\./g, "\\.")}/$`);
const section = (lines: string[], from: RegExp, to: RegExp) => {
  const a = lines.findIndex((l) => from.test(l));
  const b = lines.findIndex((l, i) => i > a && to.test(l));
  return lines.slice(a, b < 0 ? undefined : b);
};
const CANARY = canaryName("41", "1");
const writesBy = (f: ReturnType<typeof fakeCloudflare>, re: RegExp) => f.log.filter((c) => c.method !== "GET" && re.test(c.path));

describe("the trusted deploy, whole (review round 1 of pull request 97)", () => {
  test("a first deploy: the self-test, Access read back, the preflight, the canary, then the real build and Worker, read back and probed live; the token revoked; the cleanup clean", async () => {
    const { f, outputs, lines, err } = await deployed();
    expect(err).toBeNull();
    expect(Object.keys(outputs).sort()).toEqual(["account_id", "canary_worker", "deployment_canary", "deployment_real", "inventory", "kept_pages", "kept_worker", "made", "token_id", "worker_version"]);
    expect(outputs.canary_worker).toBe(CANARY);
    // The order: the self-test, the read-back, the preflight, the token, the canary, the placeholder, what
    // is live, the version uploaded, at 0%, checked, then Pages and the version at 100%.
    const at = (re: RegExp) => lines.findIndex((l) => re.test(l));
    const order = [
      /^Access read back/,
      /^the live self-test passed every step/,
      /^the preflight:/,
      /^the narrow token .*minted/,
      /^the canary passed/,
      /^a first deploy: the Worker surface-snapshot made as the inert placeholder/,
      /^live before the upload/,
      /^the new Worker version .*: uploaded, not deployed/,
      /^the new Worker version .*: in the deployment at 0%/,
      /^the new Worker version .*: its data routes checked before any traffic/,
      /^the real web build and the Worker version .* at 100%/,
      /^the real deployment, live:/,
    ].map(at);
    expect(order.every((x, i) => x > -1 && (i === 0 || x > order[i - 1]))).toBe(true);
    // Review round 2 of pull request 98, item 1: the version went to 0% beside the placeholder, then to
    // 100% alone; nothing else was deployed.
    const placeholder = outputs.kept_worker;
    expect(f.state.workerDeployments.filter((x) => x.script === WORKER)).toEqual([
      { script: WORKER, versions: [{ version_id: placeholder, percentage: 100 }, { version_id: outputs.worker_version, percentage: 0 }] },
      { script: WORKER, versions: [{ version_id: outputs.worker_version, percentage: 100 }] },
    ]);
    // Item 5: the module the API got is exactly the bytes whose digest the build jobs gave.
    expect(f.state.moduleDigests.filter((x) => x.script === WORKER && x.via === "version").map((x) => x.sha256)).toEqual([sha256Hex(new TextEncoder().encode(BUNDLE))]);
    // Item 3: the ledger named every temporary object by id; each is gone; no leftover is there.
    const temp = JSON.parse(outputs.made) as { kind: string; id: string }[];
    expect(temp.map((x) => x.kind)).toEqual(expect.arrayContaining(["token", "pages deployment", "worker script", "access service token", "access policy"]));
    expect(await leftovers(cloudflare(SETUP_TOKEN, f.fetch), ACCOUNT, ZONE)).toEqual([]);
    // Nothing was uploaded before the preflight passed and the token was minted.
    const firstUpload = f.log.findIndex((c) => c.method !== "GET" && /\/pages\/projects\/surface\/deployments$|\/workers\/scripts\/surface-(snapshot|canary-\d+)$/.test(c.path));
    const mintAt = f.log.findIndex((c) => c.method === "POST" && c.path.endsWith("/tokens"));
    expect(mintAt).toBeGreaterThan(-1);
    expect(firstUpload).toBeGreaterThan(mintAt);
    // The narrow token: revoked; it never touched Access; the setup token made no real upload.
    expect(f.state.tokens).toEqual([]);
    const narrow = "surface deploy run 41 attempt 1";
    expect(f.log.filter((c) => c.by === narrow).some((c) => c.path.includes("/access/"))).toBe(false);
    expect(f.log.slice(mintAt).filter((c) => c.method !== "GET" && /\/pages\/projects\/surface\/deployments$|\/workers\/scripts\/surface-(snapshot|canary-\d+)$|\/workers\/routes$/.test(c.path)).every((c) => c.by === narrow)).toBe(true);
    // Item 1d: the canary preview is deleted after its probes; only the production deployment is left.
    expect(f.state.deployments.map((d) => [d.id, d.environment])).toEqual([[outputs.deployment_real, "production"]]);
    expect(f.state.projects[0].canonical).toBe(outputs.deployment_real);
    expect(writesBy(f, new RegExp(`/deployments/${outputs.deployment_canary}$`)).map((c) => c.method)).toEqual(["DELETE"]);
    // Item 7: the canary Worker is this run's own name, made and deleted; the live script uploaded once.
    expect(f.log.filter((c) => c.path.endsWith(`/workers/scripts/${CANARY}`) && c.method !== "GET").map((c) => c.method)).toEqual(["PUT", "DELETE"]);
    expect(f.state.scripts.has(CANARY)).toBe(false);
    expect(f.log.filter((c) => c.method === "PUT" && c.path.endsWith(`/workers/scripts/${WORKER}`)).length).toBe(1);
    expect(f.log.filter((c) => c.method === "POST" && c.path.endsWith(`/workers/scripts/${WORKER}/versions`)).length).toBe(1);
    expect(f.state.destroyed.filter((x) => !x.startsWith("surface-selftest-"))).toEqual([]);
    const real = f.state.deployments[0];
    expect(Buffer.from(f.state.assets.get((real.manifest as Record<string, string>)["/index.html"])!.value, "base64").toString()).toContain("the app");
    expect(real.headers).toBe(HEADERS);
    const s = f.state.scripts.get(WORKER)!;
    expect(s.module).toBe(BUNDLE);
    expect(s.sub).toEqual({ enabled: false, previews_enabled: false });
    expect(s.migration_tag).toBe("v1");
    expect(f.state.routes).toMatchObject([{ pattern: `${HOST}/snapshot*`, script: WORKER }]);
    expect(s.secrets.get("OWNER_EMAIL")).toBe(OWNER);
    // Item 1b: the preflight's probe set: every surface host and path, a fresh preview host, the canary
    // alias, and workers.dev of both scripts (neither there yet: the API lists none).
    const pre = section(lines, /^the live self-test passed every step/, /^the preflight:/);
    expect(probed(pre).filter((u) => u.includes("pages.dev") || u.includes(HOST))).toEqual([
      `https://${HOST}/`,
      `https://${HOST}/snapshot`,
      `https://${HOST}/snapshot?x`,
      `https://${HOST}/snapshot/digest`,
      `https://${HOST}/snapshot/attach`,
      `https://${PAGES}/`,
      expect.stringMatching(new RegExp(`^https://preflight-[0-9a-f]{8}\\.${PAGES.replace(/\./g, "\\.")}/$`)),
      `https://canary.${PAGES}/`,
    ]);
    expect(pre.filter((l) => /^ok   workers\.dev (surface-snapshot|surface-canary-41-1): no such script/.test(l)).length).toBe(2);
    // Item 1d: the canary's own hash host and alias probed; its workers.dev by the API, then 1042 twice.
    const can = section(lines, /^the canary: a Pages preview/, /^the canary passed/);
    expect(probed(can)).toContain(`https://canary.${PAGES}/`);
    expect(probed(can).some((u) => OWN.test(u))).toBe(true);
    expect(can).toContain(`ok   workers.dev ${CANARY}: the API reads enabled false, previews_enabled false`);
    expect(can.filter((l) => l.startsWith(`ok   workers.dev https://${CANARY}.example-sub.workers.dev/`)).length).toBe(2);
    // The real deployment, live: the full set plus its own hosts, and the Worker by the API and 1042.
    const live = section(lines, /^read back: the Worker's settings/, /^the real deployment, live:/);
    expect(probed(live)).toContain(`https://${String(real.url).replace("https://", "")}/`);
    expect(live).toContain(`ok   workers.dev ${WORKER}: the API reads enabled false, previews_enabled false`);
    expect(lines.join("\n")).not.toContain(OWNER);
    // The cleanup: nothing beyond the plan, every deployment's host probed.
    expect(await cleanupOf(cloudflare(SETUP_TOKEN, f.fetch), outputs, "41", { f })).toEqual([]);
  });

  test("a second deploy over the first: no self-test, the Worker's migration not sent again, the store's class and namespace kept, the cleanup clean", async () => {
    const first = await deployed();
    expect(first.err).toBeNull();
    const ns = first.f.state.namespaces.find((n) => n.script === WORKER)!.id;
    const again = await deployed({ f: first.f, input: { run: "44" } });
    expect(again.err).toBeNull();
    expect(again.lines.some((l) => /^the live self-test: passed on this account for this deploy code before/.test(l))).toBe(true);
    expect(again.lines.some((l) => /^ok   self-test /.test(l))).toBe(false);
    expect(first.f.state.scripts.get(WORKER)!.metadata.migrations).toBeUndefined();
    expect([...first.f.state.scripts.get(WORKER)!.classes]).toEqual(["SnapshotStore"]);
    expect(first.f.state.namespaces.find((n) => n.script === WORKER)!.id).toBe(ns);
    expect(again.outputs.kept_pages).toBe(first.outputs.deployment_real);
    expect(await cleanupOf(again.cf, again.outputs, "44", { f: first.f })).toEqual([]);
  });

  test("with no bundle given, the job bundles src/index.ts itself; a bundle without the store's class is refused before anything is written", async () => {
    const { f, err } = await deployed({ deps: { bundle: undefined } });
    expect(err).toBeNull();
    expect(f.state.scripts.get(WORKER)!.module).toBe(await bundleWorker());
    const g = fakeCloudflare({ org: true });
    const bad = await deployed({ f: g, deps: { bundle: async () => "export default {}" } });
    expect(String(bad.err?.message)).toMatch(/doesn't export SnapshotStore/);
    expect(g.writes).toEqual([]);
  });

  test("nothing is sent when the run's own conditions fail or the web build differs from a runner's; nothing is minted when Access reads back wrong", async () => {
    const e = fakeCloudflare({ org: true });
    const c = await deployed({ f: e, deps: { runCheck: () => ["bunfig.toml preloads code (or doesn't parse); refused"] } });
    expect(String(c.err?.message)).toMatch(/the run's own conditions fail; nothing is built or sent: bunfig\.toml preloads/);
    expect(e.log).toEqual([]);
    const f = fakeCloudflare({ org: true });
    const a = await deployed({ f, input: { runnerDigests: ["0".repeat(64), treeDigest(WEB())] } });
    expect(String(a.err?.message)).toMatch(/differs from a build runner's/);
    expect(f.log).toEqual([]);
    const g = fakeCloudflare({ org: true });
    await setup(cloudflare(SETUP_TOKEN, g.fetch), HOST, undefined, OWNER, () => {}, { wait: noWait });
    g.state.routes.push({ id: "4".repeat(32), pattern: `${HOST}/*`, script: "other" });
    const b = await deployed({ f: g });
    expect(String(b.err?.message)).toMatch(/nothing is minted or uploaded/);
    expect(g.writes.some((w) => w.endsWith("/tokens"))).toBe(false);
  });

  test("item 1b: a preflight probe that fails stops the run before any upload and before any token", async () => {
    for (const uncover of [[PAGES_APP], [PUBLISH_APP], [APP_NAME]]) {
      const first = await deployed();
      expect(first.err).toBeNull();
      const f = first.f;
      const uploads = f.state.deployments.length;
      const writes = f.writes.length;
      const { outputs, err, lines } = await deployed({ f, uncover, input: { run: "48" } });
      expect([uncover, String(err?.message)]).toEqual([uncover, expect.stringMatching(/^the preflight probes failed; nothing is uploaded: anonymous https:\/\//)]);
      expect(lines.some((l) => l.startsWith("FAIL anonymous"))).toBe(true);
      expect(outputs.token_id).toBeUndefined();
      expect(f.state.deployments.length).toBe(uploads);
      // The setup, read back, wrote nothing: nothing at all was written by the failed run.
      expect(f.writes.slice(writes)).toEqual([]);
    }
    // A wildcard preview host left out of Access.
    const first = await deployed();
    const w = await deployed({ f: first.f, edge: { open: (h) => h.startsWith("preflight-") }, input: { run: "49" } });
    expect(String(w.err?.message)).toMatch(/the preflight probes failed.*preflight-[0-9a-f]{8}\.surface-x1\.pages\.dev\/: 200/);
    // On a first deploy the self-test's own challenge step stops it even earlier, by name.
    const g = await deployed({ uncover: [PAGES_APP] });
    expect(String(g.err?.message)).toMatch(/^the live self-test's challenge step: anonymous https:\/\/surface-x1\.pages\.dev\/: 404/);
    expect(g.f.state.deployments).toEqual([]);
  });

  test("item 1a: Access must cover the production pages.dev host, *.<project>.pages.dev, the custom host and the Worker's routes; a narrower application is named", async () => {
    const { cf, r } = await made();
    expect(await protectionProblems(cf, ACCOUNT, want(r))).toEqual([]);
    const { f } = await made();
    const p = f.state.apps.find((x) => x.name === PAGES_APP)!;
    p.destinations = [{ type: "public", uri: PAGES }];
    const problems = await protectionProblems(cloudflare(SETUP_TOKEN, f.fetch), ACCOUNT, want(r));
    expect(problems).toContain(`Access doesn't cover *.${PAGES}`);
    const { uncoveredBy, requiredCoverage } = await import("./setup");
    expect(requiredCoverage(HOST, PAGES)).toEqual([HOST, PAGES, `*.${PAGES}`, `${HOST}/snapshot`, `${HOST}/snapshot/digest`, `${HOST}/snapshot/attach`, `${HOST}/snapshot*`]);
    expect(uncoveredBy([HOST, PAGES, `*.${PAGES}`], HOST, PAGES)).toEqual([]);
    expect(uncoveredBy([`${HOST}/snapshot`, PAGES, `*.${PAGES}`], HOST, PAGES)).toEqual([HOST, `${HOST}/snapshot*`]);
  });

  test("review round 1 of pull request 98, item 1: a failing probe after the upload stops the deploy by name, naming what is live and the previous good ids; nothing is rolled back, closed or deleted", async () => {
    const first = await deployed();
    expect(first.err).toBeNull();
    const f = first.f;
    const keptPages = first.outputs.deployment_real;
    const keptVersion = currentVersion(f.state.scripts.get(WORKER)!)!;
    // The new production deployment's own host served without Access while it is production.
    const open = (h: string) => f.state.deployments.some((d) => d.id === f.state.projects[0].canonical && d.id !== keptPages && new URL(String(d.url)).host === h);
    const before = f.log.length;
    const again = await deployed({ f, edge: { open }, input: { run: "45" }, deps: { bundle: async () => BUNDLE + "// a newer build\n" } });
    const failedPages = again.outputs.deployment_real;
    const failedVersion = currentVersion(f.state.scripts.get(WORKER)!)!;
    expect(failedVersion).not.toBe(keptVersion);
    const msg = String(again.err?.message);
    expect(msg).toStartWith("the real deployment failed and the deploy stopped; nothing was rolled back, closed or deleted: anonymous https://");
    expect(msg).toContain(`live now: Pages production deployment ${failedPages}, the Worker ${WORKER} at version ${failedVersion}`);
    expect(msg).toContain(`To put back, each one tap in Cloudflare's dashboard: Pages project surface, deployment ${keptPages} (Rollback to this deployment); Worker ${WORKER}, version ${keptVersion} (Deployments, deploy that version)`);
    expect(msg).toEndWith("The records stay safe meanwhile: the Worker checks Access's signed assertion on every data route.");
    expect(again.lines).toContain(`FAIL ${msg}`);
    // Nothing put back: the failed deployment and version stay live; no rollback, no closed page, no
    // route removal, no delete of anything on the production branch.
    expect(f.state.projects[0].canonical).toBe(failedPages);
    expect(f.state.routes).toMatchObject([{ pattern: `${HOST}/snapshot*`, script: WORKER }]);
    const since = f.log.slice(before);
    expect(since.some((c) => c.method === "POST" && /\/rollback$/.test(c.path))).toBe(false);
    // The Worker's deployments: the new version at 0%, then at 100%; nothing after the failure.
    expect(f.state.workerDeployments.slice(-2)).toEqual([
      { script: WORKER, versions: [{ version_id: keptVersion, percentage: 100 }, { version_id: failedVersion, percentage: 0 }] },
      { script: WORKER, versions: [{ version_id: failedVersion, percentage: 100 }] },
    ]);
    expect(since.filter((c) => c.method === "POST" && /\/workers\/scripts\/surface-snapshot\/deployments$/.test(c.path)).length).toBe(2);
    expect(since.some((c) => c.method === "DELETE" && /\/workers\/routes\/|\/workers\/scripts\/surface-snapshot$/.test(c.path))).toBe(false);
    expect(since.some((c) => c.method === "DELETE" && c.path.includes(`/deployments/${failedPages}`))).toBe(false);
    expect(f.state.forcedProductionDeletes).toEqual([]);
    expect(f.state.tokens).toEqual([]);
    expect(again.outputs.kept_pages).toBe(keptPages);
    expect(again.outputs.kept_worker).toBe(keptVersion);
    // The data stays safe: the Worker refuses a data route without Access's signed assertion.
    const data = await edge(f, { uncover: ["surface publish", "surface"] })(`https://${HOST}/snapshot`, { method: "GET" });
    expect(data.status).toBeGreaterThanOrEqual(401);
    expect(data.status).not.toBe(200);
    // The cleanup names the failed deployment as residue and deletes nothing of production.
    const q = quiet();
    expect(await cleanupOf(again.cf, again.outputs, "45", { f, passed: false, log: q.log })).toEqual([]);
    expect(q.lines).toContain(`left by this failed run, as named residue under Access (a production-branch deployment is never deleted): pages deployment ${failedPages}`);
    expect(f.state.deployments.some((d) => d.id === failedPages)).toBe(true);
    expect(f.state.forcedProductionDeletes).toEqual([]);
  });

  test("review round 1 of pull request 98, item 1: a first deploy that fails after its upload names that there is nothing to put back", async () => {
    const f = fakeCloudflare({ org: true });
    const open = (h: string) => f.state.deployments.some((d) => d.project === "surface" && d.environment === "production" && new URL(String(d.url)).host === h);
    const r = await deployed({ f, edge: { open } });
    const msg = String(r.err?.message);
    expect(msg).toStartWith("the real deployment failed and the deploy stopped; nothing was rolled back, closed or deleted: ");
    expect(msg).toContain(`live now: Pages production deployment ${r.outputs.deployment_real}, the Worker ${WORKER} at version ${currentVersion(f.state.scripts.get(WORKER)!)}`);
    // Review round 2 of pull request 98, item 7: the only earlier Worker version is the placeholder,
    // which a one-tap rollback can reach (it exists, no migration between).
    expect(msg).toContain(`To put back, each one tap in Cloudflare's dashboard: Pages: no earlier production deployment (a first deploy; nothing to put back); the Worker ${WORKER}, version ${r.outputs.kept_worker}: the inert placeholder of this first deploy, answering 503 everywhere`);
    expect(f.state.routes).toMatchObject([{ pattern: `${HOST}/snapshot*`, script: WORKER }]);
    expect(f.state.deployments.filter((d) => d.project === "surface").map((d) => d.id)).toEqual([r.outputs.deployment_real]);
    expect(await cleanupOf(r.cf, r.outputs, "41", { f, passed: false })).toEqual([]);
  });

  test("an upload that fails on a first deploy stops by name, still revokes the token and deletes the canary; the cleanup names the half-made deploy", async () => {
    const f = fakeCloudflare({ org: true });
    const failing: Fetch = async (url, i) => (new URL(url).pathname.endsWith(`/workers/scripts/${WORKER}`) && String(i.method) === "PUT" ? new Response(JSON.stringify({ success: false, errors: [{ code: 10021 }] }), { status: 400 }) : f.fetch(url, i));
    const { err, outputs } = await deployed({ f, input: { run: "43" }, deps: { apiFetch: failing, narrow: (t) => cloudflare(t, failing) } });
    // The placeholder's upload is refused: nothing of the app reached Cloudflare, Pages included.
    expect(String(err?.message)).toMatch(/Cloudflare PUT \/accounts\/[0-9a-f]+\/workers\/scripts\/surface-snapshot: 400 \(codes 10021\)/);
    expect(outputs.deployment_real).toBeUndefined();
    expect(f.state.deployments).toEqual([]);
    expect(f.state.tokens).toEqual([]);
    expect(f.state.scripts.has(canaryName("43", "1"))).toBe(false);
    expect(await cleanupOf(cloudflare(SETUP_TOKEN, f.fetch), outputs, "43", { f, passed: false })).toEqual([]);
  });

  test("item 1d: a canary reachable without Access stops the run; its preview and Worker are deleted in the finally; nothing real is uploaded", async () => {
    const f = fakeCloudflare({ org: true });
    // The canary deployment's own hash host left open (only once it exists).
    const open = (h: string) => f.state.deployments.some((d) => d.environment === "preview" && new URL(String(d.url)).host === h);
    const { outputs, err } = await deployed({ f, edge: { open } });
    expect(String(err?.message)).toMatch(/the canary was reachable without Access's challenge.*; nothing real is uploaded: anonymous https:\/\/[0-9a-f]{8}\.surface-x1\.pages\.dev\/: 200/);
    expect(outputs.deployment_real).toBeUndefined();
    expect(f.state.deployments).toEqual([]);
    expect(f.state.scripts.has(WORKER)).toBe(false);
    expect(f.state.scripts.has(CANARY)).toBe(false);
    expect(f.state.tokens).toEqual([]);
  });

  test("review round 2 of pull request 98, item 3: the cleanup deletes nothing; a canary preview carrying any run's tag is a leftover, reported by id, until the owner's clean leftovers deletes it; a deployment's host served without Access fails the cleanup", async () => {
    const { f, cf, outputs } = await deployed();
    const owner = cloudflare(SETUP_TOKEN, f.fetch);
    const page = new Map([["index.html", new TextEncoder().encode("<p>x</p>")]]);
    // A canary preview another run left, and one carrying this run's own tag from another attempt.
    const other = await pagesDeploy(owner, ACCOUNT, "surface", page, { branch: "canary", commit: "c".repeat(40), message: "surface canary surface-run-40-1" }, f.fetch);
    const mine = await pagesDeploy(owner, ACCOUNT, "surface", page, { branch: "canary", commit: "c".repeat(40), message: "surface canary surface-run-41-2" }, f.fetch);
    const before = f.log.length;
    const q = quiet();
    const p = await cleanupOf(cf, outputs, "41", { f, log: q.log });
    expect(f.log.slice(before).filter((c) => c.method !== "GET")).toEqual([]);
    expect(q.lines).toContain(`FAIL leftover, not deleted: pages deployment the canary preview ${mine.id} (${mine.id})`);
    expect(q.lines).toContain(`FAIL leftover, not deleted: pages deployment the canary preview ${other.id} (${other.id})`);
    expect(p[0]).toMatch(/^the pipeline's leftovers are there, by id \(never deleted by a run; the owner's "clean leftovers" run deletes them\): /);
    expect(f.state.deployments.some((d) => d.id === mine.id)).toBe(true);
    // A deploy refuses to start while they are there, naming them by id.
    const blocked = await deployed({ f, input: { run: "47" } });
    expect(String(blocked.err?.message)).toMatch(new RegExp(`the pipeline's leftovers from an earlier run are there, by id: .*${mine.id}.*run the surface workflow by hand with "clean leftovers" ticked`));
    expect(blocked.outputs.made).toBeUndefined();
    // The owner's clean leftovers: listed by prefix and deleted; then the cleanup is clean.
    const c = quiet();
    expect(await cleanLeftoversStep(owner, HOST, c.log)).toEqual([]);
    expect(c.lines[0]).toMatch(/^clean leftovers: found 2: /);
    expect(f.state.deployments.some((d) => d.id === mine.id || d.id === other.id)).toBe(false);
    expect(await cleanupOf(cf, outputs, "41", { f })).toEqual([]);
    // The production deployment's own host served without Access fails the cleanup.
    const host = new URL(String(f.state.deployments[0].url)).host;
    const r = await cleanupOf(cf, outputs, "41", { f, edge: { open: (h) => h === host } });
    expect(r).toEqual([`a Pages deployment's host is not behind Access: anonymous https://${host}/: 200: served without Access`]);
    expect(f.state.forcedProductionDeletes).toEqual([]);
  });

  test("review round 2 of pull request 98, item 3: an ambiguous canary creation returns no id, so the run never deletes it; it is a leftover reported by id; a canary script already there for this attempt is not this attempt's to delete", async () => {
    const f = fakeCloudflare({ org: true });
    // The creation goes through at Cloudflare, but the answer is lost.
    const lossy: Fetch = async (url, i) => {
      const res = await f.fetch(url, i);
      if (String(i.method) === "POST" && new URL(url).pathname.endsWith("/pages/projects/surface/deployments") && String((i.body as FormData).get("branch")) === "canary") return new Response("", { status: 502 });
      return res;
    };
    const r = await deployed({ f, deps: { apiFetch: lossy, narrow: (t) => cloudflare(t, lossy) } });
    const left = f.state.deployments.find((d) => d.environment === "preview")!;
    expect(String(r.err?.message)).toContain(`Cloudflare POST /accounts/${ACCOUNT}/pages/projects/surface/deployments: 502`);
    expect(f.log.some((c) => c.method === "DELETE" && c.path.includes(left.id))).toBe(false);
    expect((JSON.parse(r.outputs.made) as { id: string }[]).some((x) => x.id === left.id)).toBe(false);
    // The always() step deletes only the ledger's ids: not this one.
    const step = quiet();
    expect(await removeMadeStep(cloudflare(SETUP_TOKEN, f.fetch), HOST, r.outputs.made, step.log)).toEqual([]);
    expect(f.state.deployments.some((d) => d.id === left.id)).toBe(true);
    const q = quiet();
    const p = await cleanupOf(r.cf, r.outputs, "41", { f, passed: false, log: q.log });
    expect(p[0]).toStartWith("the pipeline's leftovers are there, by id");
    expect(p[0]).toContain(`pages deployment the canary preview ${left.id} (${left.id})`);
    expect(f.state.deployments.some((d) => d.id === left.id)).toBe(true);
    // A script of this attempt's canary name already there: a leftover; the deploy refuses, deletes nothing.
    const g = fakeCloudflare({ org: true });
    g.state.scripts.set(CANARY, scriptOf());
    const s = await deployed({ f: g });
    expect(String(s.err?.message)).toMatch(/the pipeline's leftovers from an earlier run are there, by id: worker script surface-canary-41-1 \(surface-canary-41-1\)/);
    expect(g.state.scripts.has(CANARY)).toBe(true);
    expect(g.log.some((c) => c.method === "DELETE" && c.path.endsWith(`/workers/scripts/${CANARY}`))).toBe(false);
  });

  test("review round 1 of pull request 98, item 2: every object a run makes carries its run id in its name or tag, so the cleanup finds it on Cloudflare; nothing is written outside Cloudflare", async () => {
    const f = fakeCloudflare({ org: true });
    const r = await deployed({ f });
    expect(r.err).toBeNull();
    // The canary script carried this run's tag; the canary preview's and the production deployment's
    // commit messages name it too.
    const put = f.log.find((c) => c.method === "PUT" && c.path.endsWith(`/workers/scripts/${CANARY}`));
    expect(put).toBeDefined();
    expect(f.state.deployments.map((d) => (d.deployment_trigger as { metadata: { commit_message: string } }).metadata.commit_message)).toEqual([`surface ${"b".repeat(12)} surface-run-41-1`]);
    expect(f.log.filter((c) => c.method === "POST" && c.path.endsWith("/pages/projects/surface/deployments")).length).toBe(2);
    // The made objects are named in the log as they are made.
    expect(r.lines.some((l) => /^made: token surface deploy run 41 attempt 1 \([0-9a-f]{32}\), not meant to last$/.test(l))).toBe(true);
    expect(r.lines.some((l) => /^made: worker script surface-canary-41-1 \(surface-canary-41-1\), not meant to last$/.test(l))).toBe(true);
    // Nothing reaches GitHub from the deploy.
    expect(f.log.some((c) => c.path.includes("check-runs"))).toBe(false);
  });

  test("item 2: workers.dev is decided by the API: no API state fails though the probe gives 1042; previews_enabled true fails; the probe is repeated", async () => {
    const { f, cf } = await deployed();
    const q = quiet();
    // A name with no Worker at all: Cloudflare answers 1042 there too, so it proves nothing.
    expect(await workersDevGate(cf, ACCOUNT, "surface-nothing", edge(f), { wait: noWait, log: q.log })).toEqual([
      "workers.dev of surface-nothing: the API holds no workers.dev setting for it, so nothing shows its workers.dev is off",
    ]);
    f.state.scripts.get(WORKER)!.sub.previews_enabled = true;
    expect(await workersDevGate(cf, ACCOUNT, WORKER, edge(f), { wait: noWait, log: q.log })).toEqual([`workers.dev of ${WORKER}: the API reads previews_enabled true, not false`]);
    f.state.scripts.get(WORKER)!.sub = { enabled: "maybe", previews_enabled: false };
    expect(await workersDevGate(cf, ACCOUNT, WORKER, edge(f), { wait: noWait, log: q.log })).toEqual([`workers.dev of ${WORKER}: the API reads enabled "maybe", not false`]);
    // The API off, the probe on (switched on between the read and the probe): the second check catches it.
    f.state.scripts.get(WORKER)!.sub = { enabled: false, previews_enabled: false };
    let n = 0;
    const flip: Fetch = async (u, i) => {
      if (new URL(u).host.endsWith(".workers.dev") && ++n === 3) f.state.scripts.get(WORKER)!.sub.enabled = true;
      return edge(f)(u, i);
    };
    const waits: number[] = [];
    const r = await workersDevGate(cf, ACCOUNT, WORKER, flip, { wait: async (ms) => void waits.push(ms), log: q.log, delayMs: 5000 });
    expect(waits).toEqual([5000]);
    expect(r).toEqual([`workers.dev https://${WORKER}.example-sub.workers.dev/: 404: the Worker answers on workers.dev`]);
  });

  test("item 2: the placeholder's upload must answer with the script's own name; another stops the deploy by name before any version", async () => {
    const f = fakeCloudflare({ org: true, uploadAnswerNames: { [WORKER]: "surface-elsewhere" } });
    const { err } = await deployed({ f });
    expect(String(err?.message)).toMatch(/the placeholder's upload answered the name "surface-elsewhere", not surface-snapshot/);
    expect(f.log.some((c) => c.method === "POST" && c.path.endsWith(`/workers/scripts/${WORKER}/versions`))).toBe(false);
    expect(f.state.routes).toEqual([]);
  });

  test("item 7: the canary is deleted only by its own pattern, with no bindings, routes or custom domains; the migrations are checked before the upload", async () => {
    const { f, cf } = await deployed();
    const set = (name: string, o: Parameters<typeof scriptOf>[0] = {}) => f.state.scripts.set(name, scriptOf(o));
    set(canaryName("99", "1"), { metadata: { bindings: [{ type: "plain_text", name: "X", text: "y" }] } });
    await expect(deleteCanaryWorker(cf, ACCOUNT, ZONE, canaryName("99", "1"))).rejects.toThrow(/has bindings; it is not a canary, not deleted/);
    set(canaryName("98", "1"));
    f.state.routes.push({ id: "5".repeat(32), pattern: "x.example.com/*", script: canaryName("98", "1") });
    await expect(deleteCanaryWorker(cf, ACCOUNT, ZONE, canaryName("98", "1"))).rejects.toThrow(/has a route/);
    set(canaryName("97", "1"));
    f.state.workerDomains.push({ id: "6".repeat(32), hostname: "y.example.com", service: canaryName("97", "1") });
    await expect(deleteCanaryWorker(cf, ACCOUNT, ZONE, canaryName("97", "1"))).rejects.toThrow(/has a custom domain/);
    await expect(deleteCanaryWorker(cf, ACCOUNT, ZONE, WORKER)).rejects.toThrow(/is not a canary script's name/);
    expect(f.state.scripts.has(WORKER)).toBe(true);
    set(canaryName("96", "1"));
    expect(await deleteCanaryWorker(cf, ACCOUNT, ZONE, canaryName("96", "1"))).toBe(true);
    // A live script whose migration tag isn't in the committed sequence, or has none: refused before the upload.
    const cfg = workerConfig(WRANGLER);
    expect(migrationProblem(cfg, { exists: true, tag: "v9", version: "x", namespaces: {} })).toMatch(/v9 is not the store's initial v1/);
    expect(migrationProblem(cfg, { exists: true, tag: null, version: "x", namespaces: {} })).toMatch(/has no migration tag/);
    expect(migrationProblem(cfg, { exists: false, tag: null, version: null, namespaces: {} })).toBeNull();
    for (const n of ["99", "98", "97"]) f.state.scripts.delete(canaryName(n, "1"));
    f.state.routes = f.state.routes.filter((r) => r.script === WORKER);
    f.state.scripts.get(WORKER)!.migration_tag = "v9";
    const again = await deployed({ f, input: { run: "46" } });
    expect(String(again.err?.message)).toMatch(/v9 is not the store's initial v1/);
    expect(f.log.filter((c) => c.method === "PUT" && c.path.endsWith(`/workers/scripts/${WORKER}`)).length).toBe(1);
    expect(f.log.filter((c) => c.method === "POST" && c.path.endsWith(`/workers/scripts/${WORKER}/versions`)).length).toBe(1);
    // After the upload: the store's namespace must be the one it was.
    const before = { exists: true, tag: "v1", version: "a", namespaces: { STORE: "n1" } };
    expect(afterUploadProblems(cfg, before, { ...before, namespaces: { STORE: "n2" } })).toEqual(["the Worker's STORE binding moved to another Durable Object namespace (n1 to n2): the store's data is in the old one"]);
    expect(afterUploadProblems(cfg, before, { ...before, tag: null })).toEqual(["the Worker's migration tag reads none after the upload, not v1", "the Worker's migration tag moved in the upload (v1 to none)"]);
    expect(afterUploadProblems(cfg, before, before)).toEqual([]);
  });

  test("item 8, review round 2 of pull request 98 item 3: a dead run's objects: the cleanup deletes none, reports each by id; the owner's clean leftovers deletes them by prefix, never the production ones or the surface's own", async () => {
    const f = fakeCloudflare({ org: true });
    // The run dies in its self-test, before it could remove its throwaways.
    const die: Fetch = async (url, i) => {
      if (new URL(url).pathname.endsWith("/access/service_tokens") && String(i.method) === "POST") throw new Error("the runner died");
      return f.fetch(url, i);
    };
    const r = await deployed({ f, cf: cloudflare(SETUP_TOKEN, die) });
    expect(r.err).not.toBeNull();
    // What a runner killed outright leaves: this run's throwaways (another attempt's too), and another run's.
    const owner = cloudflare(SETUP_TOKEN, f.fetch);
    f.state.scripts.set("surface-selftest-41-1", scriptOf());
    f.state.scripts.set("surface-selftest-41-2", scriptOf());
    f.state.scripts.set("surface-selftest-40-1", scriptOf());
    const tok = await owner.post<{ id: string }>(`/accounts/${ACCOUNT}/access/service_tokens`, { name: "surface selftest run 41 attempt 1", duration: "35m" });
    const pol = await owner.post<{ id: string }>(`/accounts/${ACCOUNT}/access/policies`, { name: "surface attach-consumer run 41 attempt 1", decision: "non_identity", include: [{ service_token: { token_id: tok.id } }] });
    const otherPol = await owner.post<{ id: string }>(`/accounts/${ACCOUNT}/access/policies`, { name: "surface deploy-check run 40 attempt 1", decision: "non_identity", include: [] });
    await owner.post(`/accounts/${ACCOUNT}/pages/projects`, { name: "surface-selftest-41-1", production_branch: "main" });
    // The attach application carries the dead run's policy: the clean takes it off first.
    const attach = f.state.apps.find((a) => a.name === ATTACH_APP)!;
    attach.policies = [...(attach.policies as { id: string; precedence: number }[]), { id: pol.id, precedence: 2 }];
    const before = f.log.length;
    const q = quiet();
    const p = await cleanupOf(owner, r.outputs, "41", { f, passed: false, log: q.log });
    expect(f.log.slice(before).filter((c) => c.method !== "GET")).toEqual([]);
    for (const what of ["worker script surface-selftest-41-1", "worker script surface-selftest-41-2", "worker script surface-selftest-40-1", `access policy surface attach-consumer run 41 attempt 1 (${pol.id})`, `access policy surface deploy-check run 40 attempt 1 (${otherPol.id})`, `access service token surface selftest run 41 attempt 1 (${tok.id})`, "pages project surface-selftest-41-1"])
      expect([what, q.lines.some((l) => l.startsWith(`FAIL leftover, not deleted: ${what}`))]).toEqual([what, true]);
    expect(p[0]).toMatch(/^the pipeline's leftovers are there, by id/);
    // The owner's run: every one deleted, the policy off the attach application before it is deleted,
    // and before the token.
    const c = quiet();
    const cleanedFrom = f.log.length;
    expect(await cleanLeftoversStep(owner, HOST, c.log)).toEqual([]);
    expect(f.state.scripts.has("surface-selftest-41-1") || f.state.scripts.has("surface-selftest-40-1")).toBe(false);
    expect(f.state.policies.some((x) => x.id === pol.id || x.id === otherPol.id)).toBe(false);
    expect(f.state.serviceTokens.some((x) => x.id === tok.id)).toBe(false);
    expect((attach.policies as { id: string }[]).map((x) => x.id)).not.toContain(pol.id);
    const writes = f.log.slice(cleanedFrom).filter((x) => x.method !== "GET").map((x) => `${x.method} ${x.path}`);
    const at = (re: RegExp) => writes.findIndex((w) => re.test(w));
    expect(at(new RegExp(`^PUT .*/access/apps/${attach.id}$`))).toBeLessThan(at(new RegExp(`^DELETE .*/access/policies/${pol.id}$`)));
    expect(at(new RegExp(`^DELETE .*/access/policies/${pol.id}$`))).toBeLessThan(at(new RegExp(`^DELETE .*/access/service_tokens/${tok.id}$`)));
    // The surface's own applications, project and script are never touched.
    const deletes = f.log.filter((x) => x.method === "DELETE");
    const apps = f.state.apps.filter((a) => [APP_NAME, PAGES_APP, ATTACH_APP, PUBLISH_APP].includes(String(a.name))).map((a) => String(a.id));
    expect(deletes.some((x) => apps.some((id) => x.path.endsWith(`/access/apps/${id}`)) || x.path.endsWith("/pages/projects/surface") || x.path.endsWith(`/workers/scripts/${WORKER}`))).toBe(false);
  });

  test("item 9: the live self-test gates the first real upload; a live answer that differs from the fake stops the run by name and nothing is recorded", async () => {
    const f = fakeCloudflare({ org: true });
    // Cloudflare takes the upload the fake refuses with 10061.
    let n = 0;
    const lax: Fetch = async (url, i) => {
      if (String(i.method) === "PUT" && /\/workers\/scripts\/surface-selftest-\d+-\d+$/.test(new URL(url).pathname) && ++n === 1)
        return new Response(JSON.stringify({ success: true, errors: [], result: { id: "surface-selftest-41-1" } }), { status: 200 });
      return f.fetch(url, i);
    };
    const r = await deployed({ f, cf: cloudflare(SETUP_TOKEN, lax) });
    expect(String(r.err?.message)).toBe("the live self-test's 10061 step: the upload was taken, where the fake answers otherwise; nothing real is uploaded");
    expect(r.lines).toContain("FAIL self-test 10061: the upload was taken");
    expect(f.state.deployments).toEqual([]);
    expect(f.state.scripts.has(WORKER)).toBe(false);
    expect(await selfTestRecord(cloudflare(SETUP_TOKEN, f.fetch), ACCOUNT, deployCodeHash())).toBeNull();
    expect(f.writes.some((w) => w.endsWith("/tokens"))).toBe(false);
    // Access letting a service token through only on an Allow policy (the fake refuses that): the
    // service-auth step fails, by name.
    const g = fakeCloudflare({ org: true });
    const allow: Fetch = async (url, i) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/access/policies") && String(i.method) === "POST") {
        const body = JSON.parse(String(i.body));
        if (/^surface selftest run/.test(body.name)) return g.fetch(url, { ...i, body: JSON.stringify({ ...body, decision: "allow" }) });
      }
      return g.fetch(url, i);
    };
    const s = await deployed({ f: g, cf: cloudflare(SETUP_TOKEN, allow) });
    expect(String(s.err?.message)).toMatch(/^the live self-test's service auth step: Access answered 403, not the Worker/);
    // Each run's self-test results are in its log; a passed one is recorded once and not run again.
    const ok = await deployed();
    expect(ok.lines.filter((l) => /^ok   self-test /.test(l)).map((l) => l.split(":")[0])).toEqual([
      "ok   self-test 10061",
      "ok   self-test upload",
      "ok   self-test binding",
      "ok   self-test throwaway token",
      "ok   self-test 10064",
      "ok   self-test subdomain",
      "ok   self-test secret",
      "ok   self-test service auth",
      "ok   self-test service auth",
      "ok   self-test two audiences",
      "ok   self-test two tokens",
      "ok   self-test seed",
      "ok   self-test version override",
      "ok   self-test pages alias",
      "ok   self-test delete",
      "ok   self-test challenge",
      "ok   self-test gone",
    ]);
    expect(await selfTestRecord(ok.cf, ACCOUNT, deployCodeHash())).toMatch(new RegExp(`^v2 ${ACCOUNT} ${deployCodeHash()} \\S+ run 41$`));
  });

  test("review round 1 of pull request 98, item 6: the gate keeps only the steps that still matter; its record names the account and the deploy code's hash, and another hash runs it again", async () => {
    const ok = await deployed();
    expect(ok.err).toBeNull();
    const f = ok.f;
    // Every throwaway is gone: the script, the project (with its deployments), the Access objects, the route.
    expect([...f.state.scripts.keys()].filter((k) => k.startsWith("surface-selftest-"))).toEqual([]);
    expect(f.state.projects.map((p) => p.name)).toEqual(["surface"]);
    expect(f.state.deployments.every((d) => d.project === "surface")).toBe(true);
    expect(f.state.apps.some((a) => /selftest/.test(String(a.name)))).toBe(false);
    expect(f.state.serviceTokens.some((t) => /selftest/.test(String(t.name)))).toBe(false);
    expect(f.state.routes.map((r) => r.pattern)).toEqual([`${HOST}/snapshot*`]);
    // The removed machinery is gone from the gate: no rollback, no closing, no latest delete.
    const st = "surface-selftest-41-1";
    expect(f.log.some((c) => c.method === "POST" && /\/rollback$/.test(c.path))).toBe(false);
    // Review round 2 of pull request 98, item 1: the one deployment the gate sends is the version
    // override step's (a version at 0% beside the live one), never a rollback.
    expect(f.state.workerDeployments.filter((x) => x.script === st).map((x) => x.versions.map((v) => v.percentage))).toEqual([[100, 0]]);
    expect(ok.lines.some((l) => /^ok   self-test version override: the version [0-9a-f-]{36} uploaded without deploying; with the override it answered as "3", without as "2"; every listed version URL refused with 1042$/.test(l))).toBe(true);
    expect(ok.lines.some((l) => /self-test (first closing|closing|worker rollback|pages rollback|latest delete)/.test(l))).toBe(false);
    // What stays: the forced delete of a non-production deployment (the canary preview's), never one on
    // the production branch; the older deployment's host challenged; the seed kept across a code deploy;
    // the live version's own URL refused; the throwaway token's duration and enabled flag; the two
    // audiences and one policy naming two tokens.
    expect(f.log.some((c) => c.method === "DELETE" && new RegExp(`/pages/projects/${st}/deployments/[0-9a-f-]+$`).test(c.path))).toBe(true);
    expect(f.state.forcedProductionDeletes).toEqual([]);
    expect(ok.lines.some((l) => new RegExp(`^ok   anonymous https://[0-9a-f]{8}\\.${st}-x1\\.pages\\.dev/`).test(l))).toBe(true);
    expect(ok.lines.some((l) => /^ok   self-test seed: seeded ok; a code deploy taken; the namespace kept; read back .*"version":"2".*"seed":"[0-9a-f]{16}"/.test(l))).toBe(true);
    expect(ok.lines.some((l) => /^ok   self-test subdomain: read back \{"enabled":false,"previews_enabled":false\}; a script that doesn't exist has no setting; workers\.dev and the live version [0-9a-f-]+'s own URL refused with 1042$/.test(l))).toBe(true);
    expect(ok.lines.some((l) => new RegExp(`^ok   workers\\.dev https://[0-9a-f]{8}-${st}\\.example-sub\\.workers\\.dev/: `).test(l))).toBe(true);
    expect(ok.lines.some((l) => /^ok   self-test throwaway token: a service token asked for 35m was taken and expires within it$/.test(l))).toBe(true);
    expect(ok.lines.some((l) => /^ok   self-test two audiences: the prove path's token reached the Worker with \["aud[0-9a-f]{8}"\], the attach path's with \["aud[0-9a-f]{8}"\]; across, Access answered 403 and 403$/.test(l))).toBe(true);
    expect(ok.lines.some((l) => /^ok   self-test two tokens: the first token reached the Worker with \["aud[0-9a-f]{8}"\] as "[0-9a-f]{32}\.access", the second with \["aud[0-9a-f]{8}"\] as "[0-9a-f]{32}\.access"$/.test(l))).toBe(true);
    // A second deploy of the same code on the same account: not again.
    const again = await deployed({ f, input: { run: "44" } });
    expect(again.lines.some((l) => /^ok   self-test /.test(l))).toBe(false);
    // Another deploy code's hash: the self-test runs again before any upload; so does another account's record.
    const other = await deployed({ f, input: { run: "47", codeHash: "e".repeat(64) } });
    expect(other.err).toBeNull();
    expect(other.lines.filter((l) => /^ok   self-test /.test(l)).length).toBe(17);
    expect(await selfTestRecord(other.cf, ACCOUNT, "e".repeat(64))).toMatch(/^v2 /);
    expect(await selfTestRecord(other.cf, ACCOUNT, deployCodeHash())).toBeNull();
    const vars = (f.state.projects[0].deployment_configs as { production: { env_vars: Record<string, { value: string }> } }).production.env_vars;
    vars.SURFACE_LIVE_SELFTEST.value = vars.SURFACE_LIVE_SELFTEST.value.replace(ACCOUNT, "f".repeat(32));
    expect(await selfTestRecord(other.cf, ACCOUNT, "e".repeat(64))).toBeNull();
    // A seeded object that doesn't survive a code deploy stops it by name, and nothing real is uploaded.
    const h = fakeCloudflare({ org: true });
    let puts = 0;
    const forget: Fetch = async (url, i) => {
      const res = await h.fetch(url, i);
      if (String(i.method) === "PUT" && /\/workers\/scripts\/surface-selftest-[\d-]+$/.test(new URL(url).pathname) && ++puts === 4) for (const n of h.state.namespaces) n.id = `${n.id.slice(0, 31)}f`;
      return res;
    };
    const t = await deployed({ f: h, cf: cloudflare(SETUP_TOKEN, forget) });
    expect(String(t.err?.message)).toMatch(/^the live self-test's seed step: .*the namespace now /);
    expect(h.state.scripts.has(WORKER)).toBe(false);
    // A live workers.dev that serves the throwaway's version URL differs from the fake: stopped by name.
    const v = fakeCloudflare({ org: true });
    const served: Fetch = async (url, i) => (/^[0-9a-f]{8}-surface-selftest-/.test(new URL(url).host) ? new Response("served", { status: 200 }) : edge(v)(url, i));
    const w = await deployed({ f: v, edge: {}, deps: { fetch: served } });
    expect(String(w.err?.message)).toMatch(/^the live self-test's subdomain step: .*workers\.dev https:\/\/[0-9a-f]{8}-surface-selftest-41-1\.example-sub\.workers\.dev\/: 200/);
    expect(v.state.scripts.has(WORKER)).toBe(false);
    // A live service token that doesn't read back enabled differs from the fake too.
    const e = fakeCloudflare({ org: true });
    const off: Fetch = async (url, i) => {
      const res = await e.fetch(url, i);
      if (String(i.method ?? "GET") === "GET" && /\/access\/service_tokens\/[0-9a-f]{32}$/.test(new URL(url).pathname)) {
        const b = await res.json();
        return new Response(JSON.stringify({ ...b, result: { ...b.result, enabled: undefined } }), { status: res.status });
      }
      return res;
    };
    const x = await deployed({ f: e, cf: cloudflare(SETUP_TOKEN, off) });
    expect(String(x.err?.message)).toMatch(/^the live self-test's throwaway token step: a service token asked for 35m: it reads back enabled undefined, not true/);
    // And a live Access that lets one audience's token through on the other's path differs too.
    const m = fakeCloudflare({ org: true });
    const leaky: Fetch = async (url, i) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/access/apps") && String(i.method) === "POST") {
        const body = JSON.parse(String(i.body));
        // The attach path's application gets both throwaway policies.
        if (/\/surface-selftest-[\d-]+\/attach$/.test(String(body.domain))) {
          const both = m.state.policies.filter((p) => /^surface selftest run/.test(String(p.name))).map((p, n) => ({ id: p.id, precedence: n + 1 }));
          return m.fetch(url, { ...i, body: JSON.stringify({ ...body, policies: both }) });
        }
      }
      return m.fetch(url, i);
    };
    const n2 = await deployed({ f: m, cf: cloudflare(SETUP_TOKEN, leaky) });
    expect(String(n2.err?.message)).toMatch(/^the live self-test's two audiences step: .*across, Access answered 200 and 403/);
  });

});

describe("fix 2: the inventory, and the cleanup's comparison", () => {
  test("it lists the account's things by name, holds no email and no secret, and changes with any of them", async () => {
    const { f, cf, outputs } = await deployed();
    f.state.serviceTokens.push({ id: "e".repeat(32), name: "surface-exporter run 1 attempt 1", client_id: "c.access", client_secret: "never-listed", expires_at: "2027-01-01T00:00:00Z" });
    const inv = await inventory(cf, ACCOUNT, ZONE, "surface deploy run 41 attempt 1");
    const keys = Object.keys(inv);
    for (const prefix of ["worker surface-snapshot", "secret surface-snapshot OWNER_EMAIL", `route ${HOST}/snapshot*`, "pages surface", `pages surface deployment ${outputs.deployment_real}`, `pages surface domain ${HOST}`, "access app ", "access policy ", "access service token "])
      expect([prefix, keys.some((k) => k.startsWith(prefix))]).toEqual([prefix, true]);
    expect(inv["worker surface-snapshot"]).toBe("workers_dev=false previews=false");
    const text = JSON.stringify(inv);
    expect(text).not.toContain(OWNER);
    expect(text).not.toContain("never-listed");
  });

  test("any difference beyond the plan fails the cleanup and is named", async () => {
    const cases: [string, (f: ReturnType<typeof fakeCloudflare>) => void, RegExp][] = [
      ["workers.dev turned on", (f) => void (f.state.scripts.get(WORKER)!.sub.enabled = true), /worker surface-snapshot: added \(workers_dev=true previews=false\)/],
      ["another Worker", (f) => void f.state.scripts.set("other", { metadata: {}, module: "", classes: new Set(), secrets: new Map(), sub: { enabled: false, previews_enabled: false }, schedules: [] }), /worker other: added/],
      ["a cron trigger", (f) => void f.state.scripts.get(WORKER)!.schedules.push({ cron: "* * * * *" }), /cron surface-snapshot \* \* \* \* \*: added/],
      ["another route", (f) => void f.state.routes.push({ id: "4".repeat(32), pattern: "x.example.com/*", script: WORKER }), /route x\.example\.com\/\*: added/],
      ["a secret", (f) => void f.state.scripts.get(WORKER)!.secrets.set("EXTRA", "v"), /secret surface-snapshot EXTRA: added/],
      ["an unplanned deployment", (f) => void f.state.deployments.push({ id: "f0f0f0f0-0000-0000-0000-000000000000", project: "surface", environment: "production", url: "x", aliases: [] }), /deployment f0f0f0f0.*: added/],
      ["a domain", (f) => void f.state.domains.push({ id: "3".repeat(32), name: "other.example.com" }), /pages surface domain other\.example\.com: added/],
      ["another Pages project", (f) => void f.state.projects.push({ id: "9".repeat(32), name: "other", subdomain: "other.pages.dev" }), /pages other: added/],
      ["an Access application", (f) => void f.state.apps.push({ id: "2".repeat(32), name: "x", type: "self_hosted", destinations: [{ uri: "x.example.com" }], aud: "z" }), /access app 2+: added/],
      // The owner's policy is new since the baseline (taken before the setup), so it is named as added,
      // in the shape it is in: not the owner's alone.
      ["a policy's rules", (f) => void (f.state.policies[0].include = [{ everyone: {} }]), /access policy [0-9a-f]+: added \(\{"name":"surface owner","decision":"allow"/],
      ["a service token", (f) => void f.state.serviceTokens.push({ id: "e".repeat(32), name: "t", client_id: "c.access" }), /access service token e+: added/],
    ];
    for (const [name, change, why] of cases) {
      const { f, cf, outputs } = await deployed();
      change(f);
      const p = await cleanupOf(cf, outputs);
      expect([name, p.join("\n")]).toEqual([name, expect.stringMatching(why)]);
    }
  });

  test("review round 2 of pull request 98, item 3: the attempt's own deploy token is revoked by the id its mint returned (the ledger); any other deploy token, this run's other attempt's included, is a leftover reported by id and never revoked by a run", async () => {
    const { f, cf, outputs } = await deployed();
    // The deploy's own token is gone, by its id from the ledger.
    expect((JSON.parse(outputs.made) as { kind: string; id: string }[]).filter((x) => x.kind === "token").map((x) => x.id)).toEqual([outputs.token_id]);
    expect(f.state.tokens).toEqual([]);
    const a2 = await mint(cf, "deploy", ACCOUNT, ZONE, Date.now(), "41", "2");
    const other = await mint(cf, "deploy", ACCOUNT, ZONE, Date.now(), "42", "1");
    const q = quiet();
    const p = await cleanup(cf, { host: HOST, owner: OWNER, run: "41", attempt: "1", inventory: outputs.inventory, deployments: [outputs.deployment_real], realDeployed: true, deployPassed: true }, q.log);
    expect(p[0]).toBe(`the pipeline's leftovers are there, by id (never deleted by a run; the owner's "clean leftovers" run deletes them): token surface deploy run 41 attempt 2 (${a2.id}); token surface deploy run 42 attempt 1 (${other.id})`);
    expect(f.state.tokens.map((t) => t.id).sort()).toEqual([a2.id, other.id].sort());
    // The always() step deletes exactly the ids its step wrote: the same output again changes nothing.
    expect(await removeMadeStep(cf, HOST, outputs.made, quiet().log)).toEqual([]);
    expect(f.state.tokens.map((t) => t.id).sort()).toEqual([a2.id, other.id].sort());
  });

  test("the comparison allows exactly the plan: the Worker with its flags off, its route, the run's deployments, OWNER_EMAIL", () => {
    const plan = { host: HOST, pages: PAGES, owner: OWNER };
    const before = { "pages surface": `${PAGES} production=main source=none` };
    const after = {
      "pages surface": `${PAGES} production=main source=none`,
      "worker surface-snapshot": "workers_dev=false previews=false",
      [`route ${HOST}/snapshot*`]: WORKER,
      "pages surface deployment d-1": "production main",
      "secret surface-snapshot OWNER_EMAIL": "secret_text",
    };
    expect(differences(before, after, { ...plan, deployments: ["d-1"] })).toEqual([]);
    expect(differences(before, after, { ...plan, deployments: [] })).toEqual(["pages surface deployment d-1: added (production main)"]);
    expect(differences(before, { ...after, [`route ${HOST}/snapshot*`]: "other" }, { ...plan, deployments: ["d-1"] })).toEqual([`route ${HOST}/snapshot*: added (other)`]);
    const { ["secret surface-snapshot OWNER_EMAIL"]: _gone, ...without } = after;
    expect(differences({ ...after }, without, { ...plan, deployments: ["d-1"] })).toEqual(["secret surface-snapshot OWNER_EMAIL: removed (was secret_text)"]);
    expect(differences({}, { "worker surface-canary": "workers_dev=false previews=false" }, { ...plan, deployments: [] })).toEqual(["worker surface-canary: added (workers_dev=false previews=false)"]);
  });

  test("review round 1 of pull request 97: the plan requires Access's whole coverage and a Service Auth exporter policy; the self-test's record only in its shape; every deployment's hosts listed", async () => {
    const { f, cf, outputs } = await deployed();
    const inv = await inventory(cf, ACCOUNT, ZONE, "surface deploy run 41 attempt 1");
    const plan = { host: HOST, pages: PAGES, owner: OWNER, deployments: [] };
    expect(standingProblems(inv, plan)).toEqual([]);
    // Item 1a: the pages.dev application narrowed to the production host leaves every preview uncovered.
    f.state.apps.find((a) => a.name === PAGES_APP)!.destinations = [{ type: "public", uri: PAGES }];
    expect(standingProblems(await inventory(cf, ACCOUNT, ZONE, "x"), plan)).toEqual([`Access doesn't cover *.${PAGES}`]);
    expect((await cleanupOf(cf, outputs)).join("\n")).toContain(`the account differs beyond this run's plan: Access doesn't cover *.${PAGES}`);
    // Item 9: the self-test's record is allowed only as the setup's project gaining it.
    expect(inv["pages surface"]).toBe(`${PAGES} production=main source=none selftest=v2`);
    const base = { "pages surface": `${PAGES} production=main source=none` };
    expect(differences(base, { "pages surface": `${PAGES} production=main source=none selftest=v2` }, plan)).toEqual([]);
    expect(differences(base, { "pages surface": `${PAGES} production=main source=none selftest=v0` }, plan).length).toBe(1);
    // Item 1d: each deployment with the hosts it answers on.
    const dep = Object.entries(inv).find(([k]) => k.startsWith("pages surface deployment "))!;
    expect(dep[1]).toMatch(new RegExp(`^production main [0-9a-f]{8}\\.${PAGES.replace(/\./g, "\\.")},${PAGES.replace(/\./g, "\\.")}$`));
  });

  test("held round 3, item 7: the baseline is taken before the setup's first write; the setup's own things are allowed only in its exact shape", async () => {
    // On an empty account the baseline holds none of what the setup makes.
    const { outputs, f, cf } = await deployed();
    const base = JSON.parse(outputs.inventory) as Record<string, string>;
    expect(Object.keys(base).filter((k) => /^(pages surface|access )/.test(k))).toEqual([]);
    expect(f.log.findIndex((c) => c.method !== "GET")).toBeGreaterThan(f.log.findIndex((c) => c.path.endsWith("/access/service_tokens")));
    // And yet the cleanup is clean: the project, its domain, the owner's policy and the three
    // applications are the plan's.
    expect(await cleanupOf(cf, outputs)).toEqual([]);
    const plan = { host: HOST, pages: PAGES, owner: OWNER, deployments: [] };
    const owner = JSON.stringify({ name: OWNER_POLICY, decision: "allow", rules: digestOf([rulesOf([{ email: { email: OWNER } }]), [], []]), session: SESSION });
    const app = (o: Record<string, unknown> = {}) => JSON.stringify({ name: APP_NAME, type: "self_hosted", aud: "a", destinations: [HOST], logins: ["i"], session: SESSION, policies: ["p1"], ...o });
    const after = { "access policy p1": owner, "access app x": app() };
    expect(differences({}, after, plan)).toEqual([]);
    // Anything else, or the setup's things in another shape, is named.
    const cases: [string, Record<string, string>][] = [
      ["a policy for someone else", { ...after, "access policy p1": owner.replace(digestOf([rulesOf([{ email: { email: OWNER } }]), [], []]), digestOf([rulesOf([{ everyone: {} }]), [], []])) }],
      ["an application on another host", { ...after, "access app x": app({ destinations: ["other.example.com"] }) }],
      ["an application with a second policy", { ...after, "access app x": app({ policies: ["p1", "p2"] }), "access policy p2": owner.replace(OWNER_POLICY, "x") }],
      ["an application of another name", { ...after, "access app y": app({ name: "other" }) }],
      ["the project with a Git source", { ...after, "pages surface": `${PAGES} production=main source=git` }],
    ];
    for (const [name, changed] of cases) expect([name, differences({}, changed, plan).length > 0]).toEqual([name, true]);
  });

  test("held round 3, item 7: a change made to the account while the setup runs is caught (the baseline was before it)", async () => {
    const g = fakeCloudflare({ org: true });
    g.state.policies.push({ id: "7".repeat(32), name: "someone else's", decision: "allow", include: [{ email: { email: "a@example.org" } }], exclude: [], require: [] });
    // Someone loosens an unrelated policy while the setup makes its first application (round 2 took
    // the baseline after the setup, so this became part of it and escaped the diff).
    const sneaky: Fetch = async (url, i) => {
      if (new URL(url).pathname.endsWith("/access/apps") && String(i.method) === "POST") g.state.policies[0].include = [{ everyone: {} }];
      return g.fetch(url, i);
    };
    const out: Record<string, string> = {};
    const err = await deploy(cloudflare(SETUP_TOKEN, sneaky), { host: HOST, owner: OWNER, run: "47", attempt: "1", ...(await artifacts()) }, { output: (k, v) => void (out[k] = v), log: () => {}, fetch: edge(g), apiFetch: g.fetch, now: Date.now, wait: noWait, canaryRetries: 1, narrow: (t) => cloudflare(t, g.fetch), mask: () => {}, bundle: async () => BUNDLE, webBuild: async () => WEB(), runCheck: () => [] }).then(() => null, (e) => e);
    expect(err).toBeNull();
    const p = await cleanupOf(cloudflare(SETUP_TOKEN, g.fetch), out, "47");
    expect(p).toEqual([expect.stringMatching(new RegExp(`the account differs beyond this run's plan: access policy ${"7".repeat(32)}: changed`))]);
  });

  test("review round 2 of pull request 98, item 3: a canary Worker left behind is a leftover the cleanup reports; the owner's clean deletes it by the canary rule only", async () => {
    const { f, cf, outputs } = await deployed();
    f.state.scripts.set(CANARY, scriptOf());
    const q = quiet();
    expect((await cleanupOf(cf, outputs, "41", { log: q.log }))[0]).toContain(`worker script ${CANARY} (${CANARY})`);
    expect(f.state.scripts.has(CANARY)).toBe(true);
    expect(await cleanLeftoversStep(cf, HOST, quiet().log)).toEqual([]);
    expect(f.state.scripts.has(CANARY)).toBe(false);
    // One with a binding is no canary: refused by name, kept.
    f.state.scripts.set(CANARY, scriptOf({ metadata: { bindings: [{ type: "plain_text", name: "X", text: "y" }] } }));
    expect((await cleanLeftoversStep(cf, HOST, quiet().log)).join("\n")).toContain(`worker script ${CANARY} (${CANARY}), a leftover of the pipeline's, could not be deleted: the script ${CANARY} has bindings; it is not a canary, not deleted`);
    expect(f.state.scripts.has(CANARY)).toBe(true);
  });
});
describe("the sealed boxes", () => {
  test("only the Pi's key opens a box to it; a changed box or another key is refused", () => {
    const pi = makeBoxKey();
    const other = makeBoxKey();
    const sealed = seal(pi.publicRaw, "a value for the Pi");
    expect(JSON.stringify(sealed)).not.toContain("a value for the Pi");
    expect(open(pi.privatePem, sealed)).toBe("a value for the Pi");
    expect(() => open(other.privatePem, sealed)).toThrow(/does not open/);
    const ct = Buffer.from(sealed.ct, "base64url");
    ct[0] ^= 1;
    expect(() => open(pi.privatePem, { ...sealed, ct: ct.toString("base64url") })).toThrow(/does not open/);
    expect(() => seal("not a key", "x")).toThrow();
  });
});

describe("the Pi's init: Cain's backups leave its secrets out, and its keys are fresh (fix 9)", () => {
  const yaml = (lines: string[]) => `name: Cain\nbackup_exclude:\n${lines.map((l) => `  - "${l}"`).join("\n")}\ntimeout: 30\n`;
  const ALL = ["surface/box.key*", "surface/keys/surface.key*", "surface/publisher.env*"];
  test("the list is read from config.yaml; each of the three must be covered", () => {
    expect(backupExcludes(yaml(["link/deploy_key*", ...ALL]))).toEqual(["link/deploy_key*", ...ALL]);
    expect(backupExcludes("name: x\n")).toEqual([]);
    expect(uncovered(ALL, "surface/")).toEqual([]);
    expect(uncovered(["surface/**"], "surface/")).toEqual([]);
    expect(uncovered(["surface/*"], "surface/")).toEqual(["surface/keys/surface.key*"]);
    expect(uncovered(["surface/box.key", "surface/keys/surface.key*", "surface/publisher.env"], "surface/")).toEqual(["surface/box.key*", "surface/publisher.env*"]);
  });
  const fresh = () => {
    const root = mkdtempSync(join(tmpdir(), "surface-data-"));
    const cfg = join(root, "config.yaml");
    writeFileSync(cfg, yaml(ALL));
    return { root, dir: join(root, "surface"), cfg };
  };
  test("init refuses, making nothing, while Cain's config lacks them; with them it makes fresh keys", () => {
    const { root, dir, cfg } = fresh();
    writeFileSync(cfg, yaml(["link/deploy_key*", "surface/box.key*"]));
    expect(() => init(dir, quiet().log, { cainConfig: cfg, dataRoot: root })).toThrow(/doesn't leave out surface\/keys\/surface\.key\*, surface\/publisher\.env\*/);
    expect(existsSync(dir)).toBe(false);
    expect(backupProblem(dir, join(root, "missing.yaml"), root)).toMatch(/can't be read/);
    writeFileSync(cfg, yaml(ALL));
    const r = init(dir, quiet().log, { cainConfig: cfg, dataRoot: root });
    expect(r.box).toMatch(/^[A-Za-z0-9_-]{43}$/);
    if (process.platform !== "win32") expect(statSync(join(dir, "keys", "surface.key")).mode & 0o777).toBe(0o600);
    // A second init is refused: it never reuses or overwrites key material.
    const box = readFileSync(join(dir, BOX_KEY), "utf8");
    expect(() => init(dir, quiet().log, { cainConfig: cfg, dataRoot: root })).toThrow(/already holds key material \(box\.key, keys\/surface\.key/);
    expect(readFileSync(join(dir, BOX_KEY), "utf8")).toBe(box);
  });
  test("any key material at all in the folder stops init: each kind, a temporary file too; two inits make different keys", () => {
    const made: string[] = [];
    for (const name of ["box.key", "box.key.tmp-1-abcd", "keys/surface.key", "keys/surface.pub.entry", "keys/other", "publisher.env", "publisher.env.pending"]) {
      const { root, dir, cfg } = fresh();
      mkdirSync(join(dir, "keys"), { recursive: true });
      writeFileSync(join(dir, name), "x");
      expect([name, existingKeys(dir)]).toEqual([name, [name]]);
      expect(() => init(dir, quiet().log, { cainConfig: cfg, dataRoot: root })).toThrow(/already holds key material/);
      expect(readFileSync(join(dir, name), "utf8")).toBe("x");
    }
    for (let i = 0; i < 2; i++) {
      const { root, dir, cfg } = fresh();
      made.push(init(dir, quiet().log, { cainConfig: cfg, dataRoot: root }).box);
    }
    expect(made[0]).not.toBe(made[1]);
  });
  test("new-box makes a fresh box key only when none is there", () => {
    const { root, dir, cfg } = fresh();
    init(dir, quiet().log, { cainConfig: cfg, dataRoot: root });
    expect(() => newBox(dir, quiet().log)).toThrow(/box\.key is there already/);
    const before = readFileSync(join(dir, BOX_KEY), "utf8");
    writeFileSync(join(dir, BOX_KEY), "");
    require("node:fs").rmSync(join(dir, BOX_KEY));
    const b = newBox(dir, quiet().log);
    expect(b).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(readFileSync(join(dir, BOX_KEY), "utf8")).not.toBe(before);
  });
  test("Cain's config.yaml in this repository doesn't leave them out yet (a separate Cain change), so init refuses today", () => {
    expect(backupProblem("/data/surface", join(import.meta.dir, "..", "..", "cain", "config.yaml"))).toMatch(/doesn't leave out surface\/box\.key\*/);
  });
});


describe("fix 5, and item 3 of review rounds 1 and 2 of pull request 97: the Pi's publisher step, the attach run (a single-use receipt only the Pi can make) and finish", () => {
  // The Pi proves a moment after the challenge opened: Access's assertion is issued in a later second
  // (review round 3, item 4: one from the challenge's own second is refused).
  const later = (f: ReturnType<typeof fakeCloudflare>, o: EdgeOptions = {}) => edge(f, { now: () => Date.now() + 1_500, ...o });
  async function onPi() {
    const first = await deployed();
    const { f, cf } = first;
    const dir = mkdtempSync(join(tmpdir(), "surface-pi-"));
    const box = makeBoxKey();
    writeFileSync(join(dir, BOX_KEY), box.privatePem);
    const piToken = await mint(cf, "pi", ACCOUNT, null, Date.now(), "50", "1");
    const payload = { v: 3, kind: BOX_KINDS.pi, token: piToken.value, token_id: piToken.id, token_name: piToken.name, expires: piToken.expires, account_id: ACCOUNT, host: HOST };
    const sealed = JSON.stringify(seal(box.publicRaw, JSON.stringify(payload)));
    const piCf = cloudflare(piToken.value, f.fetch);
    // The attach run, with a clock of its own: each wait moves it a minute on. onWait stands for Cain
    // running pi.ts prove while the run waits (or doing nothing).
    const att = async (clientId: string, o: { piTokenId?: string; onWait?: (n: number) => Promise<void>; run?: string; cf?: ReturnType<typeof cloudflare> } = {}) => {
      let t = Date.now();
      let n = 0;
      const q = quiet();
      const r = await attachRun(
        o.cf ?? cf,
        {
          host: HOST,
          owner: OWNER,
          clientId,
          piTokenId: o.piTokenId ?? piToken.id,
          run: o.run ?? "60",
          attempt: "1",
          piBoxKey: box.publicRaw,
          now: () => t,
          wait: async () => {
            t += 60_000;
            await (o.onWait ?? (async (i: number) => (i === 1 ? prove(later(f), dir, quiet().log) : undefined)))(++n);
          },
          fetch: edge(f),
          pollMs: 0,
          mask: () => {},
          probe: (res) => probeSet(cf, res, edge(f), q.log, { wait: noWait, retries: 0 }),
        },
        q.log,
      );
      return { ...r, lines: q.lines };
    };
    return { f, cf, piCf, dir, sealed, box, piToken, att };
  }
  const pol = (f: ReturnType<typeof fakeCloudflare>, name: string) => (f.state.apps.find((a) => a.name === name)!.policies as { id: string }[]).map((x) => x.id);
  const consumerGone = (f: ReturnType<typeof fakeCloudflare>) =>
    !f.state.serviceTokens.some((x) => String(x.name).startsWith("surface attach-consumer")) && !f.state.policies.some((p) => String(p.name).startsWith("surface attach-consumer"));
  test("the whole flow: the token made on the Pi, the challenge opened in the Durable Object by the run's own token on the attach application, the Pi's prove through the attach application naming it, the receipt consumed for the run's own nonce, the run's own token and policy off at once, then attached to the publish application only, read back and probed", async () => {
    const t = await onPi();
    const q = quiet();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), q.log);
    expect(t.piCf.calls.every((c) => c.includes(`/accounts/${ACCOUNT}/access/service_tokens`))).toBe(true);
    const tok = t.f.state.serviceTokens[0];
    expect(tok.name).toBe("surface-exporter run 50 attempt 1");
    expect(ids).toEqual({ clientId: String(tok.client_id), piTokenId: t.piToken.id });
    expect(q.lines.join("\n")).not.toContain(String(tok.client_secret));
    if (process.platform !== "win32") expect(statSync(join(t.dir, PENDING)).mode & 0o777).toBe(0o600);
    // While the run waits: the live Worker version is the one before the attach (no secret or variable
    // changed), the publish application is untouched (the owner's policy alone, no exporter policy yet),
    // and the attach application alone holds the run's own policy, naming its throwaway token and the
    // candidate (review round 1 of pull request 98, item 3: the prove goes through the attach application).
    const owner = t.f.state.policies.find((p) => p.name === OWNER_POLICY)!.id;
    const versionBefore = currentVersion(t.f.state.scripts.get(WORKER)!);
    let during: { version?: string; publish: string[]; attach: string[]; proveLines: string[]; include: unknown; exporter: boolean } | null = null;
    const r = await t.att(ids.clientId, {
      onWait: async (n) => {
        if (n !== 1) return;
        const pq = quiet();
        await prove(later(t.f), t.dir, pq.log);
        const run = t.f.state.policies.find((p) => String(p.name).startsWith("surface attach-consumer"));
        during = { version: currentVersion(t.f.state.scripts.get(WORKER)!), publish: pol(t.f, PUBLISH_APP), attach: pol(t.f, ATTACH_APP), proveLines: pq.lines, include: run?.include, exporter: t.f.state.policies.some((p) => p.name === EXPORTER_POLICY) };
      },
    });
    const exporter = t.f.state.policies.find((x) => x.name === EXPORTER_POLICY)!;
    expect(during!.version).toBe(versionBefore);
    expect(during!.publish).toEqual([owner]);
    expect(during!.exporter).toBe(false);
    expect(during!.attach.length).toBe(2);
    expect(during!.attach[0]).toBe(owner);
    const consumerTok = t.f.log.find((c) => c.method === "POST" && c.path.endsWith("/access/service_tokens") && c.by === "setup");
    expect(consumerTok).toBeDefined();
    expect((during!.include as { service_token: { token_id: string } }[]).map((x) => x.service_token.token_id).at(1)).toBe(String(tok.id));
    // The throwaway token is deleted before the exporter's policy is written.
    const delTok = t.f.log.findIndex((c) => c.method === "DELETE" && /\/access\/service_tokens\/[0-9a-f]{32}$/.test(c.path));
    const exporterWrite = t.f.log.findIndex((c) => c.method === "POST" && c.path.endsWith("/access/policies") && t.f.log.indexOf(c) > delTok);
    expect(delTok).toBeGreaterThan(-1);
    expect(exporterWrite).toBeGreaterThan(delTok);
    // The Pi's prove names the run's challenge id, and the run's log names the same.
    expect(r.challenge).toMatch(/^[0-9a-f]{32}$/);
    expect(during!.proveLines).toEqual([`the receipt is recorded for challenge ${r.challenge}: check that the attach run's log names the same challenge id; the run completes on its own`]);
    expect(r.lines.some((l) => l.includes(`challenge ${r.challenge}: run pi.ts prove on the Pi now`))).toBe(true);
    expect(r.lines.some((l) => /^the receipt: consumed for this run's nonce and challenge [0-9a-f]{32}/.test(l))).toBe(true);
    expect(exporter.decision).toBe("non_identity");
    expect(exporter.include).toEqual([{ service_token: { token_id: tok.id } }]);
    expect(pol(t.f, PUBLISH_APP)).toEqual([owner, exporter.id]);
    expect(pol(t.f, APP_NAME)).toEqual([owner]);
    // The run's own policy taken off the attach application (the owner's alone again), the run's own
    // token and policy gone and read back gone, the challenge closed.
    expect(pol(t.f, ATTACH_APP)).toEqual([owner]);
    expect(consumerGone(t.f)).toBe(true);
    expect(r.lines).toContain("the challenge closed; the run's own policy off the attach application and deleted, its throwaway service token deleted, each read back");
    expect(t.f.log.some((c) => c.method === "GET" && /\/access\/policies\/[0-9a-f]{32}$/.test(c.path))).toBe(true);
    const s = t.f.state.scripts.get(WORKER)!;
    expect([...s.secrets.keys()].some((k) => k.startsWith("ATTACH_"))).toBe(false);
    expect(t.f.state.serviceTokens.map((x) => x.name)).toEqual([tok.name]);
    expect(s.secrets.get("PUBLISHER_CLIENT_ID")).toBe(ids.clientId);
    // After both secret writes: the full Access and workers.dev probe set, the consume side included.
    expect(r.lines.filter((l) => /^ok   (anonymous|workers\.dev) /.test(l)).length).toBeGreaterThan(8);
    expect(r.lines.some((l) => l.startsWith(`ok   anonymous https://${HOST}/snapshot/attach:`))).toBe(true);
    const value = s.secrets.get("PUBLISHER_TOKEN")!;
    expect(r.sealed).not.toContain(value);
    finish(t.dir, r.sealed, quiet().log);
    expect(readEnv(join(t.dir, PUBLISHER_ENV))).toEqual({ SURFACE_PUT_HOST: HOST, SURFACE_ACCESS_CLIENT_ID: ids.clientId, SURFACE_ACCESS_CLIENT_SECRET: String(tok.client_secret), SURFACE_PUBLISHER_TOKEN: value });
    expect(existsSync(join(t.dir, BOX_KEY))).toBe(false);
    const a = await audsOf(t.cf, ACCOUNT);
    expect(await protectionProblems(t.cf, ACCOUNT, { host: HOST, pages: PAGES, owner: OWNER, zone: ZONE, auds: a, workerMayBeAbsent: false })).toEqual([]);
    // The exporter's own token now reads the digest through Access and the Worker; it can't reach the
    // consume side (Access refuses it there).
    expect(await tokenSmoke(edge(t.f), readEnv(join(t.dir, PUBLISHER_ENV)), true, quiet().log)).toEqual([]);
    const env = readEnv(join(t.dir, PUBLISHER_ENV));
    const side = await edge(t.f)(`https://${HOST}/snapshot/attach`, { method: "POST", headers: { "CF-Access-Client-Id": env.SURFACE_ACCESS_CLIENT_ID, "CF-Access-Client-Secret": env.SURFACE_ACCESS_CLIENT_SECRET }, body: "{}" });
    expect(side.status).toBe(403);
  });
  test("the job can't complete it without the Pi: no prove, nothing attached; the run's own token and policy removed, the publish application never touched, the account as it was", async () => {
    const t = await onPi();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    const owner = t.f.state.policies.find((p) => p.name === OWNER_POLICY)!.id;
    const before = await inventory(t.cf, ACCOUNT, ZONE, "x");
    const q = quiet();
    await expect(t.att(ids.clientId, { onWait: async () => {} })).rejects.toThrow(/the Pi did not prove within the attach's time.*nothing is attached/);
    const s = t.f.state.scripts.get(WORKER)!;
    expect(s.secrets.has("PUBLISHER_CLIENT_ID")).toBe(false);
    expect(consumerGone(t.f)).toBe(true);
    // Review round 1 of pull request 98, item 3: the publish application is never written before a
    // consumed receipt, so there is nothing to restore; the run only takes its own policy and token back off.
    expect(pol(t.f, PUBLISH_APP)).toEqual([owner]);
    expect(pol(t.f, ATTACH_APP)).toEqual([owner]);
    const after = await inventory(t.cf, ACCOUNT, ZONE, "x");
    expect(Object.keys(after).filter((k) => !(k in before))).toEqual([]);
    expect(t.f.state.policies.some((p) => p.name === EXPORTER_POLICY)).toBe(false);
    const pub = String(t.f.state.apps.find((a) => a.name === PUBLISH_APP)!.id);
    expect(t.f.log.some((c) => c.method === "PUT" && c.path.endsWith(`/access/apps/${pub}`))).toBe(false);
    for (const k of Object.keys(before)) expect([k, after[k]]).toEqual([k, before[k]]);
    void q;
  });
  test("review round 2, item 3: rotate-then-prove fails; a grace period on the candidate refuses before anything is made", async () => {
    // The candidate rotated while the run waits (the Pi proves with the new secret): the second read of
    // the candidate differs, so nothing is attached.
    const t = await onPi();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    const tok = t.f.state.serviceTokens[0];
    const e = await t
      .att(ids.clientId, {
        onWait: async (n) => {
          if (n !== 1) return;
          const rotated = await t.cf.post<{ client_secret: string }>(`/accounts/${ACCOUNT}/access/service_tokens/${tok.id}/rotate`, {});
          const pending = join(t.dir, PENDING);
          writeFileSync(pending, readFileSync(pending, "utf8").replace(/SURFACE_ACCESS_CLIENT_SECRET=.*/, `SURFACE_ACCESS_CLIENT_SECRET=${rotated.client_secret}`));
          await prove(later(t.f), t.dir, quiet().log);
        },
      })
      .catch((x: Error) => x);
    expect(String(e?.message)).toMatch(/the candidate service token's client_secret_version changed during the attach \(1 to 2\); nothing is attached/);
    expect(t.f.state.scripts.get(WORKER)!.secrets.has("PUBLISHER_CLIENT_ID")).toBe(false);
    expect(consumerGone(t.f)).toBe(true);
    // A rotation with a grace period still running (the old secret still lets the token in): refused
    // before the nonce is made, and nothing is opened.
    const u = await onPi();
    const ids2 = await publisher(u.piCf, u.dir, openPayload(u.dir, u.sealed), quiet().log);
    const tok2 = u.f.state.serviceTokens[0];
    await u.cf.post(`/accounts/${ACCOUNT}/access/service_tokens/${tok2.id}/rotate`, { previous_client_secret_expires_at: new Date(Date.now() + 3_600_000).toISOString() });
    const writes = u.f.writes.length;
    await expect(u.att(ids2.clientId)).rejects.toThrow(/rotated with a grace period for its previous secret, still running until .*; nothing is attached/);
    expect(u.f.writes.length).toBe(writes);
    // The token as Access reads it names the grace; the secrets themselves are never in an answer.
    const read = await u.cf.get<Record<string, unknown>>(`/accounts/${ACCOUNT}/access/service_tokens/${tok2.id}`);
    expect(typeof read.previous_client_secret_expires_at).toBe("string");
    expect(JSON.stringify(read)).not.toMatch(/client_secret"/);
  });
  test("review round 3, item 4: each compared field of the candidate must be there in both reads; a missing one refuses before anything is made", async () => {
    const t = await onPi();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    const tok = t.f.state.serviceTokens[0];
    // The candidate's own read, with one field left out of Access's answer.
    const without = (field: string): Fetch => async (url, i) => {
      const res = await t.f.fetch(url, i);
      if (String(i.method ?? "GET") !== "GET" || !new URL(url).pathname.endsWith(`/access/service_tokens/${tok.id}`)) return res;
      const b = await res.json();
      delete b.result[field];
      return new Response(JSON.stringify(b), { status: res.status });
    };
    expect(await candidateState(t.cf, ACCOUNT, tok.id, Date.now())).toMatchObject({ client_id: ids.clientId, client_secret_version: "1", grace: null });
    for (const field of ["client_id", "client_secret_version", "updated_at", "expires_at"])
      await expect(candidateState(cloudflare(SETUP_TOKEN, without(field)), ACCOUNT, tok.id, Date.now())).rejects.toThrow(new RegExp(`the candidate service token's ${field} could not be read; nothing is attached`));
    // A whole attach run against an answer without the secret's version: refused before anything is written.
    const writes = t.f.writes.length;
    const e = await attachRun(
      cloudflare(SETUP_TOKEN, without("client_secret_version")),
      { host: HOST, owner: OWNER, clientId: ids.clientId, piTokenId: t.piToken.id, run: "63", attempt: "1", piBoxKey: t.box.publicRaw, now: () => Date.now(), wait: noWait, fetch: edge(t.f), pollMs: 0, mask: () => {}, probe: async () => [] },
      quiet().log,
    ).catch((x: Error) => x);
    expect(String((e as Error).message)).toBe("the candidate service token's client_secret_version could not be read; nothing is attached");
    expect(t.f.writes.length).toBe(writes);
  });
  test("review round 3, item 4: the attach application must hold exactly its baseline before a challenge opens; the run's own token is the shortest that covers the attach", async () => {
    const t = await onPi();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    // A policy beyond the baseline on the attach application before the run (one a dead earlier run left
    // there): the setup, which never edits an existing Access object, stops naming it; nothing is written.
    const left = (await t.cf.post<{ id: string }>(`/accounts/${ACCOUNT}/access/policies`, { name: "left there", decision: "non_identity", include: [], exclude: [], require: [], session_duration: "720h" })).id;
    const app0 = t.f.state.apps.find((a) => a.name === ATTACH_APP)!;
    const was = app0.policies;
    app0.policies = [...(was as { id: string }[]), { id: left, precedence: 2 }];
    const w0 = t.f.writes.length;
    const e0 = await t.att(ids.clientId).catch((x: Error) => x);
    expect(String((e0 as Error).message)).toMatch(/^the Access application surface attach \([0-9a-f]{32}\) differs from what the setup wants \(policies\); the setup never edits an existing Access object, so nothing was changed/);
    expect(t.f.writes.length).toBe(w0);
    app0.policies = was;
    // One added after the setup's read, while the run makes its own token: the attach's own write
    // compares first and refuses, nothing opened.
    const stray = (await t.cf.post<{ id: string }>(`/accounts/${ACCOUNT}/access/policies`, { name: "stray", decision: "non_identity", include: [], exclude: [], require: [], session_duration: "720h" })).id;
    const real = t.f.fetch;
    const sneak: Fetch = async (url, i) => {
      const res = await real(url, i);
      if (String(i.method) === "POST" && new URL(url).pathname.endsWith("/access/service_tokens")) {
        const app = t.f.state.apps.find((a) => a.name === ATTACH_APP)!;
        app.policies = [...(app.policies as { id: string }[]), { id: stray, precedence: 2 }];
      }
      return res;
    };
    const g = cloudflare(SETUP_TOKEN, sneak);
    let t0 = Date.now();
    const lq = quiet();
    const e = await attachRun(
      g,
      { host: HOST, owner: OWNER, clientId: ids.clientId, piTokenId: t.piToken.id, run: "61", attempt: "1", piBoxKey: t.box.publicRaw, now: () => t0, wait: async () => void (t0 += 60_000), fetch: edge(t.f), pollMs: 0, mask: () => {}, probe: async () => [] },
      lq.log,
    ).catch((x: Error) => x);
    expect(String((e as Error).message)).toMatch(/^the attach failed and stopped: the surface attach application holds \[.*\], not \[.*\] as the attach expects; nothing written to it/);
    // Nothing was opened in the Durable Object; the run's own token and policy are gone.
    expect(lq.lines.some((l) => /the attach is waiting/.test(l))).toBe(false);
    expect(consumerGone(t.f)).toBe(true);
    // The throwaway token: asked for the attach's bound (35 minutes), not an hour; one that would outlive it
    // is refused.
    expect(THROWAWAY_TOKEN_DURATION).toBe("35m");
    expect(throwawayExpiryProblem({ expires_at: new Date(1_000_000 + 35 * 60_000).toISOString() }, 1_000_000)).toBeNull();
    expect(throwawayExpiryProblem({ expires_at: new Date(1_000_000 + 60 * 60_000).toISOString() }, 1_000_000)).toMatch(/later than 35m from now/);
    expect(throwawayExpiryProblem({}, 1_000_000)).toBe("its expiry could not be read");
    const u = await onPi();
    const ids2 = await publisher(u.piCf, u.dir, openPayload(u.dir, u.sealed), quiet().log);
    const asked: unknown[] = [];
    const watch: Fetch = async (url, i) => {
      if (String(i.method) === "POST" && new URL(url).pathname.endsWith("/access/service_tokens")) asked.push(JSON.parse(String(i.body)).duration);
      return u.f.fetch(url, i);
    };
    await attachRun(
      cloudflare(SETUP_TOKEN, watch),
      { host: HOST, owner: OWNER, clientId: ids2.clientId, piTokenId: u.piToken.id, run: "62", attempt: "1", piBoxKey: u.box.publicRaw, now: () => Date.now(), wait: async () => void (await prove(later(u.f), u.dir, quiet().log).catch(() => {})), fetch: edge(u.f), pollMs: 0, mask: () => {}, probe: async () => [] },
      quiet().log,
    );
    expect(asked).toEqual(["35m"]);
  });
  test("a Pi without the right secret can't prove (Access refuses it), and a prove with nothing waiting records nothing", async () => {
    const t = await onPi();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    // Nothing waiting yet.
    await expect(prove(later(t.f), t.dir, quiet().log)).rejects.toThrow(/Access refused the service token \(403\)|no attach is waiting/);
    const pending = join(t.dir, PENDING);
    const good = readFileSync(pending, "utf8");
    writeFileSync(pending, good.replace(/SURFACE_ACCESS_CLIENT_SECRET=.*/, "SURFACE_ACCESS_CLIENT_SECRET=wrong"));
    let refused = "";
    await expect(
      t.att(ids.clientId, {
        onWait: async (n) => {
          if (n === 1) refused = await prove(later(t.f), t.dir, quiet().log).then(() => "", (e: Error) => e.message);
        },
      }),
    ).rejects.toThrow(/did not prove/);
    expect(refused).toMatch(/Access refused the service token \(403\)/);
    expect(t.f.state.scripts.get(WORKER)!.secrets.has("PUBLISHER_CLIENT_ID")).toBe(false);
  });
  test("a replayed prove (the receipt answered once) and a challenge from an earlier attach don't complete a new one", async () => {
    const t = await onPi();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    // The Pi proves twice while one run waits: the second gets nothing.
    let second = "";
    await t.att(ids.clientId, {
      onWait: async (n) => {
        if (n !== 1) return;
        await prove(later(t.f), t.dir, quiet().log);
        second = await prove(later(t.f), t.dir, quiet().log).then(() => "", (e: Error) => e.message);
      },
    });
    expect(second).toMatch(/recorded no receipt \(409: this challenge was answered already\)/);
    // A new attach run: an earlier run's receipt doesn't stand for it; without a new prove it times out.
    const { publisher: _p, ...rest } = { publisher };
    void rest;
    writeFileSync(join(t.dir, BOX_KEY), t.box.privatePem);
    await expect(t.att(ids.clientId, { onWait: async () => {}, run: "61" })).rejects.toThrow(/did not prove/);
  });
  test("item 3: the exporter's policy must be Service Auth: an Allow policy is refused by the setup and the cleanup's plan, and Access lets no service token through one", async () => {
    const t = await onPi();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    await t.att(ids.clientId);
    const exporter = t.f.state.policies.find((p) => p.name === EXPORTER_POLICY)!;
    exporter.decision = "allow";
    await expect(setup(t.cf, HOST, undefined, OWNER, quiet().log, { wait: noWait })).rejects.toThrow(/the "surface exporter" policy is not Service Auth \(its action is "allow"\)/);
    // The edge (as Access does) refuses the exporter's token on an Allow policy.
    const env = readEnv(join(t.dir, PENDING));
    const res = await edge(t.f)(`https://${HOST}/snapshot/digest`, { method: "GET", headers: { "CF-Access-Client-Id": env.SURFACE_ACCESS_CLIENT_ID, "CF-Access-Client-Secret": env.SURFACE_ACCESS_CLIENT_SECRET } });
    expect(res.status).toBe(403);
    const inv = await inventory(t.cf, ACCOUNT, ZONE, "surface deploy run 1 attempt 1");
    expect(standingProblems(inv, { host: HOST, pages: PAGES, owner: OWNER, deployments: [] })).toEqual([expect.stringMatching(/the "surface exporter" policy is "allow", not Service Auth/)]);
  });
  test("the lookup by client id: exactly one, this run's name, made while the Pi token was valid, with the planned expiry", async () => {
    const cases: [string, (t: Awaited<ReturnType<typeof onPi>>, tok: Record<string, unknown>) => void, RegExp][] = [
      ["another run's name", (_t, tok) => void (tok.name = "surface-exporter run 49 attempt 1"), /not named surface-exporter run 50 attempt 1/],
      ["the old plain name", (_t, tok) => void (tok.name = "surface-exporter"), /not named/],
      ["made before the Pi token", (t, tok) => void (tok.created_at = new Date(Date.parse(String(t.f.state.tokens.find((x) => x.id === t.piToken.id)!.not_before)) - 60_000).toISOString()), /not made while the Pi token was valid/],
      ["made after its expiry", (t, tok) => void (tok.created_at = new Date(Date.parse(t.piToken.expires) + 60_000).toISOString()), /not made while/],
      ["another expiry", (_t, tok) => void (tok.expires_at = new Date(Date.parse(String(tok.created_at)) + 24 * 3_600_000).toISOString()), /doesn't expire 8760h after/],
      ["a second token with that client id", (t, tok) => void t.f.state.serviceTokens.push({ ...(tok as Record<string, unknown>), id: "d".repeat(32) } as never), /2 service tokens have that client id/],
    ];
    for (const [name, change, why] of cases) {
      const t = await onPi();
      const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
      change(t, t.f.state.serviceTokens[0]);
      const e = await t.att(ids.clientId).catch((x) => x);
      expect([name, String(e?.message)]).toEqual([name, expect.stringMatching(why)]);
      expect(t.f.state.policies.some((p) => p.name === EXPORTER_POLICY)).toBe(false);
    }
    const t = await onPi();
    await expect(t.att("0".repeat(32) + ".access")).rejects.toThrow(/0 service tokens have that client id/);
    await expect(t.att("not an id")).rejects.toThrow(/not one/);
    const deployToken = await mint(t.cf, "deploy", ACCOUNT, ZONE, Date.now(), "51", "1");
    await expect(t.att("1".repeat(32) + ".access", { piTokenId: deployToken.id })).rejects.toThrow(/not one the surface minted for the Pi/);
  });
  test("--rotate: a new token on the Pi; the attach moves the policy to it, reads it back, and deletes the old", async () => {
    const t = await onPi();
    const p = openPayload(t.dir, t.sealed);
    const first = await publisher(t.piCf, t.dir, p, quiet().log);
    finish(t.dir, (await t.att(first.clientId)).sealed, quiet().log);
    writeFileSync(join(t.dir, BOX_KEY), t.box.privatePem);
    expect((await publisher(t.piCf, t.dir, p, quiet().log)).clientId).toBe(first.clientId);
    const second = await publisher(t.piCf, t.dir, p, quiet().log, true);
    expect(second.clientId).not.toBe(first.clientId);
    const { sealed } = await t.att(second.clientId, { run: "62" });
    expect(t.f.state.serviceTokens.map((x) => x.client_id)).toEqual([second.clientId]);
    finish(t.dir, sealed, quiet().log);
    expect(readEnv(join(t.dir, PUBLISHER_ENV)).SURFACE_ACCESS_CLIENT_ID).toBe(second.clientId);
  });
  test("refusals: an expired, foreign or wrong-kind box; a box naming no run; a finish for another token", async () => {
    const t = await onPi();
    expect(() => openPayload(t.dir, t.sealed, Date.now() + 2 * 3_600_000)).toThrow(/expired/);
    const wrong = (o: Record<string, unknown>) => JSON.stringify(seal(t.box.publicRaw, JSON.stringify({ v: 3, kind: BOX_KINDS.pi, token: "x", token_id: "1".repeat(32), token_name: "surface pi run 1 attempt 1", expires: "2999-01-01T00:00:00Z", account_id: ACCOUNT, host: HOST, ...o })));
    expect(() => openPayload(t.dir, wrong({ kind: BOX_KINDS.publisher }))).toThrow(/no token for the publisher step/);
    expect(() => openPayload(t.dir, wrong({ token_name: "surface deploy run 1 attempt 1" }))).toThrow(/no token for the publisher step/);
    expect(() => openPayload(t.dir, wrong({ v: 2 }))).toThrow(/no token for the publisher step/);
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    const other = JSON.stringify(seal(t.box.publicRaw, JSON.stringify({ v: 2, kind: BOX_KINDS.publisher, client_id: "1".repeat(32) + ".access", host: HOST, publisher: "p".repeat(43), expires: "2999-01-01T00:00:00Z" })));
    expect(() => finish(t.dir, other, quiet().log)).toThrow(/another service token/);
    const late = JSON.stringify(seal(t.box.publicRaw, JSON.stringify({ v: 2, kind: BOX_KINDS.publisher, client_id: ids.clientId, host: HOST, publisher: "p".repeat(43), expires: "2000-01-01T00:00:00Z" })));
    expect(() => finish(t.dir, late, quiet().log)).toThrow(/expired/);
  });
  test("publisher.env takes plain values only", () => {
    expect(() => envText({ SURFACE_PUT_HOST: HOST, SURFACE_ACCESS_CLIENT_ID: "a b", SURFACE_ACCESS_CLIENT_SECRET: "x", SURFACE_PUBLISHER_TOKEN: "y" })).toThrow();
  });

  // Review round 2 of pull request 98, item 4: the candidate read again immediately after the exporter
  // policy's write; any change takes the candidate back off the policy and stops by name.
  const bumpAfter = (f: ReturnType<typeof fakeCloudflare>, write: (method: string, path: string, body: Record<string, unknown> | null) => boolean, candidate: () => string, change: (row: Record<string, unknown>) => void) =>
    cloudflare(SETUP_TOKEN, async (url, i) => {
      const res = await f.fetch(url, i);
      const body = typeof i.body === "string" ? (JSON.parse(i.body) as Record<string, unknown>) : null;
      if (res.ok && write(String(i.method), new URL(url).pathname.replace(/^\/client\/v4/, ""), body)) change(f.state.serviceTokens.find((x) => x.client_id === candidate())! as Record<string, unknown>);
      return res;
    });
  test("review round 2 of pull request 98, item 4: the candidate's secret version moving right after the exporter policy is made takes the candidate back off (the policy off the publish application and deleted), and stops by name", async () => {
    const t = await onPi();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    const owner = t.f.state.policies.find((p) => p.name === OWNER_POLICY)!.id;
    const cf2 = bumpAfter(t.f, (m, _p, b) => m === "POST" && b?.name === EXPORTER_POLICY, () => ids.clientId, (row) => void (row.client_secret_version = Number(row.client_secret_version) + 1));
    const err = await t.att(ids.clientId, { cf: cf2 }).then(() => null, (e: Error) => e.message);
    expect(err).toMatch(/the candidate service token changed right after the exporter policy's write \(the candidate service token's client_secret_version changed during the attach \(1 to 2\)\); the candidate taken back off: the "surface exporter" policy off surface publish and deleted; nothing else is attached/);
    expect(pol(t.f, PUBLISH_APP)).toEqual([owner]);
    expect(t.f.state.policies.some((p) => p.name === EXPORTER_POLICY)).toBe(false);
    expect(t.f.state.scripts.get(WORKER)!.secrets.has("PUBLISHER_CLIENT_ID")).toBe(false);
    expect(consumerGone(t.f)).toBe(true);
  });
  test("review round 2 of pull request 98, item 4: a candidate turned off (or its enabled field gone) right after the exporter policy is moved to it takes it back off: the policy names the token it named before again", async () => {
    for (const change of [(row: Record<string, unknown>) => void (row.enabled = false), (row: Record<string, unknown>) => void delete row.enabled]) {
      const t = await onPi();
      const p = openPayload(t.dir, t.sealed);
      const first = await publisher(t.piCf, t.dir, p, quiet().log);
      finish(t.dir, (await t.att(first.clientId)).sealed, quiet().log);
      writeFileSync(join(t.dir, BOX_KEY), t.box.privatePem);
      const second = await publisher(t.piCf, t.dir, p, quiet().log, true);
      const exporter = t.f.state.policies.find((x) => x.name === EXPORTER_POLICY)!;
      const firstId = t.f.state.serviceTokens.find((x) => x.client_id === first.clientId)!.id;
      const cf2 = bumpAfter(t.f, (m, path) => m === "PUT" && path.endsWith(`/access/policies/${exporter.id}`), () => second.clientId, change);
      const err = await t.att(second.clientId, { cf: cf2, run: "62" }).then(() => null, (e: Error) => e.message);
      expect(err).toMatch(/changed right after the exporter policy's write .*the candidate taken back off the "surface exporter" policy \(it names the token it named before again\); nothing else is attached/);
      const back = t.f.state.policies.find((x) => x.name === EXPORTER_POLICY)!;
      expect(back.id).toBe(exporter.id);
      expect(back.include).toEqual([{ service_token: { token_id: firstId } }]);
    }
  });
  test("review round 2 of pull request 98, item 4: the publish application's whole policy set is read before and after the write; a policy slipped onto it meanwhile stops the attach by name", async () => {
    const t = await onPi();
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    const stray = (await t.cf.post<{ id: string }>(`/accounts/${ACCOUNT}/access/policies`, { name: "stray", decision: "allow", include: [{ everyone: {} }] })).id;
    const publish = t.f.state.apps.find((a) => a.name === PUBLISH_APP)!;
    // Slipped in after the write and its own read-back, just as the candidate is read again.
    const cand = () => t.f.state.serviceTokens.find((x) => x.client_id === ids.clientId)!.id;
    const cf2 = bumpAfter(t.f, (m, path) => m === "GET" && path.endsWith(`/access/service_tokens/${cand()}`) && t.f.state.policies.some((x) => x.name === EXPORTER_POLICY), () => ids.clientId, () => {
      const list = publish.policies as { id: string; precedence: number }[];
      if (!list.some((x) => x.id === stray)) list.push({ id: stray, precedence: 3 });
    });
    const err = await t.att(ids.clientId, { cf: cf2 }).then(() => null, (e: Error) => e.message);
    expect(err).toMatch(/the surface publish application's policies read .*stray.*not exactly the owner's then the exporter's naming the candidate only; nothing else is attached/);
    expect(t.f.state.scripts.get(WORKER)!.secrets.has("PUBLISHER_CLIENT_ID")).toBe(false);
  });
  test("review round 2 of pull request 98, item 4: the prover sends no cookies, only the service token's two headers", async () => {
    const t = await onPi();
    await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    let seen: RequestInit | null = null;
    await prove(async (_u, i) => ((seen = i), new Response(JSON.stringify({ error: "no attach is waiting" }), { status: 404 })), t.dir, quiet().log).catch(() => {});
    expect(seen!.credentials).toBe("omit");
    const h = new Headers(seen!.headers);
    expect(h.has("cookie")).toBe(false);
    expect([...h.keys()].sort()).toEqual(["cf-access-client-id", "cf-access-client-secret", "content-type", "user-agent"]);
  });
});

describe("the smoke test's checks", () => {
  const AUD = "aud-of-this-app";
  const login = (kid = AUD, host = TEAM) => `${host}/cdn-cgi/access/login/${HOST}?kid=${kid}&redirect_url=%2F`;
  const reply = (status: number, headers: Record<string, string> = {}, body = "") => async () => new Response(body, { status, headers });
  const verdict = async (r: ReturnType<typeof reply>) => anonymous(r, `https://${HOST}/`, TEAM, AUD);
  test("only a 302 to this team's login for this application's audience, or Access's own 403, passes", async () => {
    expect((await verdict(reply(302, { location: login() }))).ok).toBe(true);
    expect((await verdict(reply(403, { "cf-access-domain": TEAM.slice(8) }))).ok).toBe(true);
    expect((await verdict(reply(403, { "content-type": "text/html" }, `<html><a href="${TEAM}/cdn-cgi/access/logout">Forbidden</a></html>`))).ok).toBe(true);
    const fails: [string, ReturnType<typeof reply>, RegExp][] = [
      ["another application's login", reply(302, { location: login("another-aud") }), /another application/],
      ["no audience", reply(302, { location: `${TEAM}/cdn-cgi/access/login/${HOST}` }), /another application/],
      ["another team", reply(302, { location: login(AUD, "https://other-team.cloudflareaccess.com") }), /other than this team's Access/],
      ["a 301 to the login", reply(301, { location: login() }), /^301$/],
      ["the Worker's 403", reply(403, { "content-type": "application/json" }, JSON.stringify({ error: "not the owner" })), /not one Access served/],
      ["a bare 403", reply(403), /not one Access served/],
      ["a 404", reply(404), /^404$/],
      ["a 503", reply(503), /^503$/],
      ["a 200", reply(200, {}, "<html>"), /served without Access/],
      ["no answer", async () => Promise.reject(new Error("dns")), /no answer/],
    ];
    for (const [name, r, why] of fails) {
      const v = await verdict(r);
      expect([name, v.ok, v.what]).toEqual([name, false, expect.stringMatching(why)]);
    }
    expect((await verdict(reply(503))).retry).toBe(true);
    expect((await verdict(reply(403))).retry).toBeUndefined();
    expect(accessServed403(new Headers(), "", TEAM, `https://${HOST}/`)).toBe(false);
  });
  test("held round 3, item 6: workers.dev passes only on Cloudflare's error 1042; no answer, another page, the Worker's JSON or the canary's marker fails", async () => {
    // The one pass: the documented answer for a workers.dev URL no Worker serves, as text or its page.
    expect((await workersDevOff(reply(404, { "content-type": "text/plain" }, "error code: 1042"), "https://w/")).ok).toBe(true);
    expect((await workersDevOff(reply(404, { "content-type": "text/html" }, "<html><h1>Error 1042</h1></html>"), "https://w/")).ok).toBe(true);
    // No answer is not proof the host is off: it fails, and is tried again.
    const silent = await workersDevOff(async () => Promise.reject(new Error("dns")), "https://w/");
    expect([silent.ok, silent.retry]).toEqual([false, true]);
    // Any other answer fails: a page that isn't 1042, a 1042 with a 200, the Worker, the canary.
    expect((await workersDevOff(reply(404, { "content-type": "text/html" }, "<html>nothing here</html>"), "https://w/")).ok).toBe(false);
    expect((await workersDevOff(reply(200, {}, "error code: 1042"), "https://w/")).ok).toBe(false);
    expect((await workersDevOff(reply(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }, JSON.stringify({ error: "x" })), "https://w/")).ok).toBe(false);
    expect((await workersDevOff(reply(404, {}, "surface canary abc error code: 1042"), "https://w/", "abc")).ok).toBe(false);
    // The workers.dev URL: none only on the API's own 404 for the account's subdomain; any other failure throws.
    const f = fakeCloudflare({ org: true });
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    expect(await accountSubdomain(cf, ACCOUNT)).toBe("example-sub");
    f.state.workersSubdomain = null;
    expect(await accountSubdomain(cf, ACCOUNT)).toBeNull();
    const down = cloudflare(SETUP_TOKEN, async () => new Response(JSON.stringify({ success: false, errors: [{ code: 10000 }] }), { status: 500 }));
    await expect(accountSubdomain(down, ACCOUNT)).rejects.toThrow(/500/);
    await expect(scriptSubdomain(down, ACCOUNT, WORKER)).rejects.toThrow(/500/);
  });
  test("the probes: the custom host at /, /snapshot, /snapshot?x, the digest and the attach's consume side, pages.dev, and previews, each with its application", () => {
    expect(probesFor(HOST, PAGES, [`canary.${PAGES}`])).toEqual([
      { url: `https://${HOST}/`, app: "app" },
      { url: `https://${HOST}/snapshot`, app: "publish" },
      { url: `https://${HOST}/snapshot?x`, app: "publish" },
      { url: `https://${HOST}/snapshot/digest`, app: "publish" },
      { url: `https://${HOST}/snapshot/attach`, app: "attach" },
      { url: `https://${PAGES}/`, app: "pages" },
      { url: `https://canary.${PAGES}/`, app: "pages" },
    ]);
    expect(() => probesFor(HOST, PAGES, ["evil.example.com"])).toThrow(/not a preview host/);
  });
  test("the whole smoke after a deploy: passes; the hostname's application lifted from /snapshot fails it", async () => {
    const { f, cf } = await deployed();
    const gh = { repo: "o/r", token: "t" };
    expect(await smoke(cf, { host: HOST, owner: OWNER, preview: `canary.${PAGES}` }, edge(f), gh, quiet().log, 0, noWait)).toEqual([]);
    const p = await smoke(cf, { host: HOST, owner: OWNER }, edge(f, { uncover: [PUBLISH_APP] }), gh, quiet().log, 0, noWait);
    expect(p).toEqual([`anonymous https://${HOST}/snapshot: 302 to an Access login for another application (its audience is not this one's)`, `anonymous https://${HOST}/snapshot?x: 302 to an Access login for another application (its audience is not this one's)`, `anonymous https://${HOST}/snapshot/digest: 302 to an Access login for another application (its audience is not this one's)`]);
    f.state.scripts.get(WORKER)!.sub.previews_enabled = true;
    expect(await smoke(cf, { host: HOST, owner: OWNER }, edge(f), gh, quiet().log, 0, noWait)).toEqual(["workers.dev of surface-snapshot: the API reads previews_enabled true, not false", "the Worker's preview URLs are on"]);
  });
  test("follow-up 7: bun, pytest and pr required on main from GitHub Actions, as GitHub answers it", async () => {
    const rules = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "pytest", integration_id: 15368 }, { context: "bun", integration_id: 15368 }, { context: "pr", integration_id: 15368 }] } }];
    expect(await requiredCheckProblems(reply(200, {}, JSON.stringify(rules)), "o/r", "t")).toEqual([]);
    expect((await requiredCheckProblems(reply(403), "o/r", "t"))[0]).toMatch(/could not be read/);
  });
  test("follow-up 12, on the Pi: the service token gets the Worker's 403 at /snapshot and the four digest fields only", async () => {
    const env = { SURFACE_PUT_HOST: HOST, SURFACE_ACCESS_CLIENT_ID: "c.access", SURFACE_ACCESS_CLIENT_SECRET: "s", SURFACE_PUBLISHER_TOKEN: "p" };
    const digest = JSON.stringify({ digest: "a".repeat(64), seq: 3, commit: "b".repeat(40), key_id: "c".repeat(16) });
    const site = (over: Record<string, Response> = {}) => async (url: string) => {
      const path = new URL(url).pathname;
      if (over[path]) return over[path];
      if (path === "/snapshot") return new Response(JSON.stringify({ error: "not the owner" }), { status: 403 });
      if (path === "/snapshot/digest") return new Response(digest, { status: 200 });
      return new Response("<html>app</html>", { status: 200 });
    };
    expect(await tokenSmoke(site(), env, false, quiet().log)).toEqual([]);
    expect((await tokenSmoke(site({ "/snapshot": new Response("", { status: 302, headers: { location: `${TEAM}/x` } }) }), env, false, quiet().log))[0]).toMatch(/got 302/);
  });
  test("follow-up 5: the deployed key list must be the file's, entry for entry; the Access settings the account's", async () => {
    const { cf, input } = await deployed();
    const keys = keysLine((await keysOfFile(input.keysText))!);
    const aud = (await audsOf(cf, ACCOUNT)).publish;
    expect(await deployedProblems(cf, ACCOUNT, { keys, team: TEAM, aud, origin: `https://${HOST}` })).toEqual({ problems: [], missingSecrets: ["PUBLISHER_CLIENT_ID", "PUBLISHER_TOKEN"] });
    const other = await deployedProblems(cf, ACCOUNT, { keys: keys + ",x", team: TEAM, aud: "aud-2", origin: "https://x" });
    expect(other.problems.join("\n")).toMatch(/SNAPSHOT_PUBLIC_KEYS/);
    expect(other.problems.join("\n")).toMatch(/ACCESS_AUD/);
    expect(other.problems.join("\n")).toMatch(/APP_ORIGIN/);
  });
});

describe("review round 1 of pull request 98: no recovery machinery", () => {
  test("item 1: the closed files, their pin, the record outside the runner and the rollback, closing and restore code are gone", async () => {
    for (const f of ["closed/index.html", "closed/worker.js", "closed/closed.pin.json", "record.ts"]) expect([f, existsSync(join(import.meta.dir, f))]).toEqual([f, false]);
    const up = await import("./upload");
    const st = await import("./setup");
    for (const name of ["contain", "rollBack", "closeTraffic", "closedWorkerDeploy", "removeOwnRoute", "closedFiles", "deletePagesDeployment"]) expect([name, name in up]).toEqual([name, false]);
    for (const name of ["restoreChanged", "changeList", "stillAsWritten"]) expect([name, name in st]).toEqual([name, false]);
    const src = ["deploy.ts", "upload.ts", "setup.ts", "selftest.ts"].map((f) => readFileSync(join(import.meta.dir, f), "utf8")).join("\n");
    expect(src).not.toMatch(/\/rollback`/);
    // Review round 2 of pull request 98, item 1: a Worker deployment is sent from deployVersions alone (the
    // 0% stage, the promotion, and taking an unpromoted version back out) and the self-test's override
    // step; never a rollback to a kept version.
    expect([...src.matchAll(/\/deployments`, \{ strategy/g)].length).toBe(2);
  });

  test("item 2: the setup only creates or verifies; an existing Access object that differs stops it, named, with nothing changed", async () => {
    const { f, cf } = await made();
    // The owner's policy and an application each changed by hand.
    const owner = f.state.policies.find((p) => p.name === OWNER_POLICY)!;
    owner.include = [{ email: { email: "someone@example.org" } }];
    const writes = f.writes.length;
    await expect(setup(cf, HOST, undefined, OWNER, quiet().log, { wait: noWait })).rejects.toThrow(
      new RegExp(`^the Access policy "surface owner" \\(${owner.id}\\) differs from what the setup wants \\(include\\); the setup never edits an existing Access object, so nothing was changed`),
    );
    expect(f.writes.length).toBe(writes);
    owner.include = [{ email: { email: OWNER } }];
    const app = f.state.apps.find((a) => a.name === APP_NAME)!;
    app.session_duration = "1h";
    await expect(setup(cf, HOST, undefined, OWNER, quiet().log, { wait: noWait })).rejects.toThrow(new RegExp(`^the Access application surface \\(${app.id}\\) differs from what the setup wants \\(session\\)`));
    expect(f.writes.length).toBe(writes);
    expect(f.log.some((c) => c.method === "PUT" && /\/access\/(apps|policies)\//.test(c.path))).toBe(false);
    // A deploy stops on it before anything is minted or uploaded.
    const r = await deployed({ f });
    expect(String(r.err?.message)).toMatch(/differs from what the setup wants \(session\)/);
    expect(f.state.scripts.has(WORKER)).toBe(false);
  });

  test("item 3: in both token reads the candidate must read enabled true; a null or absent grace is never rotated; a present one must be in the past and unchanged", async () => {
    const f = fakeCloudflare({ org: true });
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    const t = await cf.post<{ id: string }>(`/accounts/${ACCOUNT}/access/service_tokens`, { name: "surface-exporter run 1 attempt 1" });
    const row = f.state.serviceTokens.find((x) => x.id === t.id)! as Record<string, unknown>;
    const now = Date.now();
    expect((await candidateState(cf, ACCOUNT, t.id, now)).grace).toBeNull();
    row.previous_client_secret_expires_at = null;
    expect((await candidateState(cf, ACCOUNT, t.id, now)).grace).toBeNull();
    for (const v of [false, undefined, "true", 1]) {
      row.enabled = v;
      await expect(candidateState(cf, ACCOUNT, t.id, now)).rejects.toThrow(/does not read back enabled .*; nothing is attached|reads back with no enabled field; nothing is attached/);
    }
    row.enabled = true;
    const past = new Date(now - 60_000).toISOString();
    row.previous_client_secret_expires_at = past;
    const a = await candidateState(cf, ACCOUNT, t.id, now);
    expect(a.grace).toBe(past);
    row.previous_client_secret_expires_at = new Date(now).toISOString();
    await expect(candidateState(cf, ACCOUNT, t.id, now)).rejects.toThrow(/grace period for its previous secret, still running/);
    row.previous_client_secret_expires_at = "soon";
    await expect(candidateState(cf, ACCOUNT, t.id, now)).rejects.toThrow(/previous-secret grace could not be read/);
    // Present, in the past, but changed between the two reads: refused.
    row.previous_client_secret_expires_at = new Date(now - 30_000).toISOString();
    const b = await candidateState(cf, ACCOUNT, t.id, now);
    expect(candidateChange(a, b)).toMatch(/^the candidate service token's grace changed during the attach/);
  });

  test("item 3: the candidate turned off during the attach refuses the second read; nothing is attached and the run's own things are gone", async () => {
    const first = await deployed();
    const { f, cf } = first;
    const dir = mkdtempSync(join(tmpdir(), "surface-pi-"));
    const box = makeBoxKey();
    writeFileSync(join(dir, BOX_KEY), box.privatePem);
    const piToken = await mint(cf, "pi", ACCOUNT, null, Date.now(), "50", "1");
    const sealed = JSON.stringify(seal(box.publicRaw, JSON.stringify({ v: 3, kind: BOX_KINDS.pi, token: piToken.value, token_id: piToken.id, token_name: piToken.name, expires: piToken.expires, account_id: ACCOUNT, host: HOST })));
    const ids = await publisher(cloudflare(piToken.value, f.fetch), dir, openPayload(dir, sealed), quiet().log);
    let t = Date.now();
    const e = await attachRun(
      cf,
      {
        host: HOST,
        owner: OWNER,
        clientId: ids.clientId,
        piTokenId: piToken.id,
        run: "64",
        attempt: "1",
        piBoxKey: box.publicRaw,
        now: () => t,
        wait: async () => {
          t += 60_000;
          await prove(edge(f, { now: () => Date.now() + 1_500 }), dir, quiet().log).catch(() => {});
          (f.state.serviceTokens.find((x) => x.client_id === ids.clientId) as Record<string, unknown>).enabled = false;
        },
        fetch: edge(f),
        pollMs: 0,
        mask: () => {},
        probe: async () => [],
      },
      quiet().log,
    ).catch((x: Error) => x);
    expect(String((e as Error).message)).toMatch(/^the attach failed and stopped: the candidate service token does not read back enabled \(enabled false\); nothing is attached$/);
    expect(f.state.policies.some((p) => p.name === EXPORTER_POLICY)).toBe(false);
    expect(f.state.scripts.get(WORKER)!.secrets.has("PUBLISHER_CLIENT_ID")).toBe(false);
    expect(f.state.serviceTokens.some((x) => String(x.name).startsWith("surface attach-consumer"))).toBe(false);
    expect(f.state.policies.some((x) => String(x.name).startsWith("surface attach-consumer"))).toBe(false);
  });

  test("item 5: a delete with force=true is never sent for a deployment on the production branch; a preview's is", async () => {
    const { f, outputs } = await deployed();
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    const before = f.log.length;
    await expect(deletePreviewDeployment(cf, ACCOUNT, "surface", outputs.deployment_real)).rejects.toThrow(/is on the production branch \(main\); never deleted, left as named residue under Access/);
    expect(f.log.slice(before).some((c) => c.method === "DELETE")).toBe(false);
    // A production-branch deployment that isn't production (an older one) is refused just the same.
    const page = new Map([["index.html", new TextEncoder().encode("<p>x</p>")]]);
    const newer = await pagesDeploy(cf, ACCOUNT, "surface", page, { branch: "main", commit: "c".repeat(40), message: "m" }, f.fetch);
    await expect(deletePreviewDeployment(cf, ACCOUNT, "surface", outputs.deployment_real)).rejects.toThrow(/on the production branch/);
    expect(f.state.projects[0].canonical).toBe(newer.id);
    // A preview is deleted with force (its aliases with it), and read back gone.
    const preview = await pagesDeploy(cf, ACCOUNT, "surface", page, { branch: "canary", commit: "c".repeat(40), message: "m" }, f.fetch);
    expect(await deletePreviewDeployment(cf, ACCOUNT, "surface", preview.id)).toBe(true);
    expect(f.state.deployments.some((d) => d.id === preview.id)).toBe(false);
    expect(await deletePreviewDeployment(cf, ACCOUNT, "surface", preview.id)).toBe(false);
    // Across every deploy, cleanup and self-test in this file's runs, the fake saw none.
    expect(f.state.forcedProductionDeletes).toEqual([]);
  });

  test("item 4: workers.dev, previews and the live version's URL are off and read back; the live version's own URL is probed anonymously and must be refused", async () => {
    const { f, lines } = await deployed();
    const v = currentVersion(f.state.scripts.get(WORKER)!)!;
    const host = `${v.replace(/-/g, "").slice(0, 8)}-${WORKER}.example-sub.workers.dev`;
    const live = section(lines, /^the real web build and the Worker version/, /^the real deployment, live/);
    expect(live.filter((l) => l.startsWith(`ok   workers.dev https://${host}/: `)).length).toBe(2);
    expect(live.some((l) => l === `ok   workers.dev ${WORKER}: the API reads enabled false, previews_enabled false`)).toBe(true);
    // Review round 2 of pull request 98, item 2: the new version's own URL served (not yet deployed, not
    // the live one): the gate after the upload catches it, and nothing is deployed.
    const g = fakeCloudflare({ org: true });
    const firstG = await deployed({ f: g });
    const newer = (host: string) => g.state.scripts.get(WORKER)!.versions.some((x) => x.module.includes("newer") && x.id.replace(/-/g, "").startsWith(host.slice(0, 8)));
    const served: Fetch = async (url, i) => (/^[0-9a-f]{8}-surface-snapshot\./.test(new URL(url).host) && newer(new URL(url).host) ? new Response("served", { status: 200 }) : edge(g)(url, i));
    const deploysBefore = g.state.workerDeployments.length;
    const r = await deployed({ f: g, input: { run: "48" }, deps: { fetch: served, bundle: async () => BUNDLE + "// newer\n" } });
    expect(String(r.err?.message)).toMatch(new RegExp(`^the Worker's version URLs or workers\\.dev are not off; nothing deployed, the live version stays ${firstG.outputs.worker_version}: workers\\.dev https://[0-9a-f]{8}-surface-snapshot\\.example-sub\\.workers\\.dev/: 200`));
    expect(g.state.workerDeployments.length).toBe(deploysBefore);
    expect(currentVersion(g.state.scripts.get(WORKER)!)).toBe(firstG.outputs.worker_version);
    // Every version the API lists is probed, the old ones too, and an alias.
    g.state.scripts.get(WORKER)!.versions[0].annotations = { "workers/alias": "staging" };
    const q2 = quiet();
    expect(await workersDevGate(cloudflare(SETUP_TOKEN, g.fetch), ACCOUNT, WORKER, edge(g), { wait: noWait, log: q2.log })).toEqual([]);
    for (const x of g.state.scripts.get(WORKER)!.versions) expect(q2.lines.some((l) => l.startsWith(`ok   workers.dev https://${x.id.replace(/-/g, "").slice(0, 8)}-${WORKER}.example-sub.workers.dev/`))).toBe(true);
    expect(q2.lines.some((l) => l.startsWith(`ok   workers.dev https://staging-${WORKER}.example-sub.workers.dev/`))).toBe(true);
    // A script there whose live version can't be read fails rather than probing a stand-in.
    const h = fakeCloudflare({ org: true });
    await deployed({ f: h });
    const hc = cloudflare(SETUP_TOKEN, async (url, i) => (new URL(url).pathname.endsWith(`/workers/scripts/${WORKER}/deployments`) ? new Response(JSON.stringify({ success: true, errors: [], result: { deployments: [] } })) : h.fetch(url, i)));
    const q = quiet();
    expect(await workersDevGate(hc, ACCOUNT, WORKER, edge(h), { wait: noWait, log: q.log })).toEqual([`workers.dev of ${WORKER}: the live version's id could not be read, so its own version URL can't be probed`]);
  });
});

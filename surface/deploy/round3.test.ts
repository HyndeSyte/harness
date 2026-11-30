// Review round 2 of pull request 98 (the description's "Round 3 fixes"): each fix pinned by a test that
// fails without it. The whole deploy runs against the fake Cloudflare and its edge (fake-cloudflare.ts).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cloudflare, type Fetch } from "./cloudflare";
import { deploy, removeMadeStep, rollbackTargets, type DeployDeps, type DeployInput } from "./deploy";
import { ACCOUNT, currentVersion, fakeCloudflare, fakeEdge, OWNER, SETUP_TOKEN, ZONE, type EdgeOptions } from "./fake-cloudflare";
import { Ledger, leftovers, parseMade, removeMade } from "./ledger";
import { appDiffers, ATTACH_APP, ensurePolicy, OWNER_POLICY, policyDiffers, PUBLISH_APP, rulesOf, setup, wantedApp, WORKER } from "./setup";
import { MARK_HEADER, OVERRIDE_HEADER } from "./smoke";
import { HEADERS_FILE, liveWorker, metadataProblems, moduleBytes, sha256Hex, treeDigest, workerConfig, workerMetadata } from "./upload";
import { makeKeyPair } from "../export/lib";
import { createWorker, DEPLOY_MARK_HEADER, type Env } from "../worker/src/worker";

const HEADERS = readFileSync(HEADERS_FILE, "utf8");
const BUNDLE = "export class SnapshotStore {}\nexport default { fetch() {} };\n";
const HOST = "surface.example.com";
const WRANGLER = readFileSync(join(import.meta.dir, "..", "worker", "wrangler.toml"), "utf8");
const quiet = () => {
  const lines: string[] = [];
  return { log: (l: string) => void lines.push(l), lines };
};
const noWait = async () => {};
const WEB = () =>
  new Map<string, Uint8Array>([
    ["_headers", new TextEncoder().encode(HEADERS)],
    ["app.js", new TextEncoder().encode("console.log('the app')")],
    ["index.html", new TextEncoder().encode('<html>the app<script type="module" src="/app.js"></script></html>')],
  ]);
const sha = (t: string) => sha256Hex(new TextEncoder().encode(t));

async function run(o: { f?: ReturnType<typeof fakeCloudflare>; edge?: EdgeOptions; input?: Partial<DeployInput>; deps?: Partial<DeployDeps>; bundle?: string } = {}) {
  const f = o.f ?? fakeCloudflare({ org: true });
  const cf = cloudflare(SETUP_TOKEN, f.fetch);
  const outputs: Record<string, string> = {};
  const q = quiet();
  const bundle = o.bundle ?? BUNDLE;
  const digest = treeDigest(WEB());
  const k = makeKeyPair();
  const input: DeployInput = {
    host: HOST,
    owner: OWNER,
    run: "41",
    attempt: "1",
    commit: "b".repeat(40),
    runnerDigests: [digest, digest],
    workerDigests: [sha(bundle), sha(bundle)],
    web: { keys: "", talkUrl: "" },
    webPin: digest,
    headersText: HEADERS,
    keysText: `${k.publicEntry}\n`,
    wranglerToml: WRANGLER,
    ...o.input,
  };
  const err = await deploy(cf, input, {
    output: (key, v) => void (outputs[key] = v),
    log: q.log,
    fetch: fakeEdge(f, o.edge ?? {}),
    apiFetch: f.fetch,
    now: () => Date.now(),
    wait: noWait,
    canaryRetries: 1,
    narrow: (t) => cloudflare(t, f.fetch),
    mask: () => {},
    bundle: async () => bundle,
    webBuild: async () => WEB(),
    runCheck: () => [],
    ...o.deps,
  }).then(
    () => null,
    (e: Error) => e,
  );
  return { f, cf, outputs, lines: q.lines, err };
}

describe("item 1: an untested Worker version never takes traffic", () => {
  test("the version is checked at 0% through the override header before the live one moves; each check names it; the answers carry its mark", async () => {
    const first = await run();
    expect(first.err).toBeNull();
    const f = first.f;
    const kept = first.outputs.worker_version;
    // Every request the checks make while the version sits at 0%: the live version still takes the traffic.
    const seen: { url: string; override: string | null; live: string | undefined; method: string }[] = [];
    const watch: Fetch = async (url, i) => {
      const h = new Headers(i.headers);
      if (h.get("user-agent") === "surface-deploy-check" || (h.has(OVERRIDE_HEADER) && !h.has("cf-access-client-id")))
        seen.push({ url, override: h.get(OVERRIDE_HEADER), live: currentVersion(f.state.scripts.get(WORKER)!), method: String(i.method) });
      return fakeEdge(f)(url, i);
    };
    const again = await run({ f, input: { run: "45" }, deps: { fetch: watch }, bundle: BUNDLE + "// newer\n" });
    expect(again.err).toBeNull();
    const v = again.outputs.worker_version;
    expect(v).not.toBe(kept);
    expect(seen.map((x) => `${x.method} ${new URL(x.url).pathname}`)).toEqual(["GET /snapshot", "GET /snapshot/digest", "POST /snapshot/attach", "GET /snapshot", "GET /snapshot/digest", "POST /snapshot/attach"]);
    expect(seen.every((x) => x.override === `${WORKER}="${v}"` && x.live === kept)).toBe(true);
    expect(again.lines.filter((l) => l.startsWith(`ok   version ${v.slice(0, 8)} `))).toHaveLength(6);
    // Only after: the version at 100%, the live one replaced.
    expect(f.state.workerDeployments.slice(-2)).toEqual([
      { script: WORKER, versions: [{ version_id: kept, percentage: 100 }, { version_id: v, percentage: 0 }] },
      { script: WORKER, versions: [{ version_id: v, percentage: 100 }] },
    ]);
    // The check's own token and policy: on the attach application only while it ran, gone after.
    expect(f.state.serviceTokens.some((t) => /deploy-check/.test(String(t.name)))).toBe(false);
    expect(f.state.policies.some((p) => /deploy-check/.test(String(p.name)))).toBe(false);
    expect(f.state.apps.find((a) => a.name === ATTACH_APP)!.policies).toHaveLength(1);
    expect(f.log.some((c) => c.method === "PUT" && c.path.endsWith(`/access/apps/${f.state.apps.find((a) => a.name === PUBLISH_APP)!.id}`))).toBe(false);
  });

  test("a version that answers another application's token with data: nothing deployed, Pages untouched, the live version alone at 100% again, the run stops by name", async () => {
    const first = await run();
    const f = first.f;
    const kept = first.outputs.worker_version;
    const pagesBefore = f.state.projects.find((p) => p.name === "surface")!.canonical;
    const newer = (id: string) => f.state.scripts.get(WORKER)!.versions.find((x) => x.id === id)?.module.includes("leaky");
    const r = await run({
      f,
      input: { run: "46" },
      bundle: BUNDLE + "// leaky\n",
      // While the version sits at 0%, a hole in Access on the custom host (the publish and app
      // applications ignored) lets the token's request reach the version, which answers it with data.
      deps: {
        fetch: (url, i) => {
          const staged = f.state.scripts.get(WORKER)!.deployments[0].versions.length === 2;
          const hole: EdgeOptions = { uncover: ["surface publish", "surface"], serve: (_s, id, req) => (newer(id) && new URL(req.url).pathname === "/snapshot" && req.headers.has("cf-access-client-id") ? new Response("{}", { status: 200 }) : null) };
          return fakeEdge(f, staged ? hole : {})(url, i);
        },
      },
    });
    const v = r.outputs.worker_version;
    const msg = String(r.err?.message);
    expect(msg).toStartWith(`the new Worker version ${v} failed its checks before taking any traffic; nothing was deployed, the live version stays ${kept}: `);
    expect(msg).toContain(`the new Worker version ${v}, another application's token refused at GET /snapshot: 200: answered with data`);
    expect(msg).toEndWith(`; the new version taken back out of the deployment (the live version ${kept} alone at 100%)`);
    expect(currentVersion(f.state.scripts.get(WORKER)!)).toBe(kept);
    expect(f.state.scripts.get(WORKER)!.deployments[0].versions).toEqual([{ version_id: kept, percentage: 100 }]);
    expect(f.state.workerDeployments.some((x) => x.versions.some((y) => y.version_id === v && y.percentage === 100))).toBe(false);
    expect(f.state.projects.find((p) => p.name === "surface")!.canonical).toBe(pagesBefore);
    expect(r.outputs.deployment_real).toBeUndefined();
  });

  test("an override the edge doesn't apply is answered by the live version without the new mark: the acceptance check fails, nothing deployed", async () => {
    const first = await run();
    const f = first.f;
    const kept = first.outputs.worker_version;
    const r = await run({ f, input: { run: "47" }, bundle: BUNDLE + "// other\n", edge: { ignoreOverrides: true } });
    expect(String(r.err?.message)).toContain("the attach application's token accepted at POST /snapshot/attach: answered without this version's mark");
    expect(currentVersion(f.state.scripts.get(WORKER)!)).toBe(kept);
  });

  test("the version must accept the attach application's token: a refusal there stops the run, nothing deployed", async () => {
    const f = fakeCloudflare({ org: true });
    const r = await run({ f });
    expect(r.err).toBeNull();
    const g = await run({ f, input: { run: "48" }, bundle: BUNDLE + "// x\n", edge: { serve: (_s, id, req) => (f.state.scripts.get(WORKER)!.versions.find((x) => x.id === id)?.module.includes("// x") && new URL(req.url).pathname === "/snapshot/attach" ? new Response(JSON.stringify({ error: "an assertion for another application" }), { status: 403 }) : null) } });
    expect(String(g.err?.message)).toContain("the attach application's token accepted at POST /snapshot/attach: 403 (an assertion for another application), not the version's acceptance");
  });

  test("a first deploy: the inert placeholder is made, set off and routed before any version; the app's version is checked at 0% beside it", async () => {
    const r = await run();
    expect(r.err).toBeNull();
    const writes = r.f.log.filter((c) => c.method !== "GET" && c.path.includes(`/workers/scripts/${WORKER}`)).map((c) => `${c.method} ${c.path.replace(`/accounts/${ACCOUNT}/workers/scripts/${WORKER}`, "")}`);
    expect(writes.slice(0, 5)).toEqual(["PUT ", "POST /subdomain", "POST /versions", "POST /deployments", "POST /deployments"]);
    const placeholder = r.f.state.scripts.get(WORKER)!.versions[0];
    expect(placeholder.module).toContain("surface placeholder");
    expect(placeholder.id).toBe(r.outputs.kept_worker);
    // The route was made before the version was uploaded.
    const routeAt = r.f.log.findIndex((c) => c.method === "POST" && c.path.endsWith("/workers/routes"));
    const versionAt = r.f.log.findIndex((c) => c.method === "POST" && c.path.endsWith(`/workers/scripts/${WORKER}/versions`));
    expect(routeAt).toBeGreaterThan(-1);
    expect(routeAt).toBeLessThan(versionAt);
  });
});

describe("item 2: workers.dev and every version URL off before any upload", () => {
  test("an existing script's subdomain is set off and read back before the version upload", async () => {
    const first = await run();
    const f = first.f;
    f.state.scripts.get(WORKER)!.sub = { enabled: false, previews_enabled: false };
    const before = f.log.length;
    const r = await run({ f, input: { run: "49" }, bundle: BUNDLE + "// y\n" });
    expect(r.err).toBeNull();
    const since = f.log.slice(before).filter((c) => c.path.includes(`/workers/scripts/${WORKER}/`));
    const setOff = since.findIndex((c) => c.method === "POST" && c.path.endsWith("/subdomain"));
    const readBack = since.findIndex((c, i) => i > setOff && c.method === "GET" && c.path.endsWith("/subdomain"));
    const upload = since.findIndex((c) => c.method === "POST" && c.path.endsWith("/versions"));
    expect(setOff).toBeGreaterThan(-1);
    expect(readBack).toBeGreaterThan(setOff);
    expect(upload).toBeGreaterThan(readBack);
  });
  test("wrangler.toml must keep workers_dev and preview_urls false; the upload metadata never carries a workers.dev or preview setting", () => {
    expect(() => workerConfig(WRANGLER.replace("workers_dev = false", "workers_dev = true"))).toThrow(/workers_dev = false and preview_urls = false/);
    expect(() => workerConfig(WRANGLER.replace("preview_urls = false\n", ""))).toThrow(/workers_dev = false and preview_urls = false/);
    const cfg = workerConfig(WRANGLER);
    const live = { exists: true, tag: "v1" };
    expect(metadataProblems(workerMetadata(cfg, {}, live, { OWNER_EMAIL: OWNER }), cfg, live)).toEqual([]);
    expect(metadataProblems({ ...workerMetadata(cfg, {}, live), workers_dev: true }, cfg, live).join("; ")).toMatch(/workers_dev, which this deploy never sends.*workers\.dev or preview setting/);
    expect(metadataProblems(workerMetadata(cfg, {}, live, { PUBLISHER_TOKEN: "x" }), cfg, live)).toEqual(["the upload's metadata carries a secret other than OWNER_EMAIL"]);
  });
});

describe("item 3: cleanup by the attempt's own ids only", () => {
  test("the ledger holds exact ids as each create returns, writes them out each time, and refuses an id-less create", () => {
    const outs: string[] = [];
    const l = new Ledger((j) => outs.push(j));
    l.add({ kind: "access service token", id: "a".repeat(32), name: "surface deploy-check run 1 attempt 1", lasting: false });
    l.add({ kind: "access policy", id: "b".repeat(32), name: "surface deploy-check run 1 attempt 1", lasting: false });
    l.add({ kind: "worker route", id: "c".repeat(32), name: "x", lasting: true });
    expect(outs).toHaveLength(3);
    expect(JSON.parse(outs[2]).map((x: { id: string }) => x.id)).toEqual(["a".repeat(32), "b".repeat(32)]);
    expect(() => l.add({ kind: "token", id: "", name: "x", lasting: false })).toThrow(/returned no id/);
    expect(() => parseMade("{")).toThrow(/not JSON; nothing is deleted/);
    expect(() => parseMade(JSON.stringify([{ kind: "dns record", id: "x", name: "y" }]))).toThrow(/can't read; nothing is deleted/);
    expect(parseMade("")).toEqual([]);
  });

  test("the always() step: a crashed attempt's Service Auth policy is taken off the attach application and deleted before its token; nothing else, a same-prefixed object of another attempt included, is touched", async () => {
    const f = fakeCloudflare({ org: true });
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    await setup(cf, HOST, undefined, OWNER, quiet().log, { wait: noWait });
    const A = `/accounts/${ACCOUNT}`;
    const tok = await cf.post<{ id: string }>(`${A}/access/service_tokens`, { name: "surface deploy-check run 41 attempt 1", duration: "35m" });
    const pol = await cf.post<{ id: string }>(`${A}/access/policies`, { name: "surface deploy-check run 41 attempt 1", decision: "non_identity", include: [{ service_token: { token_id: tok.id } }] });
    const otherTok = await cf.post<{ id: string }>(`${A}/access/service_tokens`, { name: "surface deploy-check run 41 attempt 2", duration: "35m" });
    const attach = f.state.apps.find((a) => a.name === ATTACH_APP)!;
    attach.policies = [...(attach.policies as { id: string; precedence: number }[]), { id: pol.id, precedence: 2 }];
    // The step's output: the token first, then the policy, as they were made.
    const made = JSON.stringify([
      { kind: "access service token", id: tok.id, name: "surface deploy-check run 41 attempt 1" },
      { kind: "access policy", id: pol.id, name: "surface deploy-check run 41 attempt 1" },
    ]);
    const from = f.log.length;
    expect(await removeMadeStep(cf, HOST, made, quiet().log)).toEqual([]);
    const writes = f.log.slice(from).filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);
    expect(writes).toEqual([`PUT ${A}/access/apps/${attach.id}`, `DELETE ${A}/access/policies/${pol.id}`, `DELETE ${A}/access/service_tokens/${tok.id}`]);
    expect(f.state.serviceTokens.some((t) => t.id === otherTok.id)).toBe(true);
    expect((await leftovers(cf, ACCOUNT, ZONE)).map((x) => x.id)).toEqual([otherTok.id]);
  });

  test("never the surface's own: a ledger naming the production Worker or project refuses, by name", async () => {
    const f = fakeCloudflare({ org: true });
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    const p = await removeMade(cf, ACCOUNT, ZONE, [
      { kind: "worker script", id: WORKER, name: WORKER, lasting: false },
      { kind: "pages project", id: "surface", name: "surface", lasting: false },
    ], quiet().log);
    expect(p.join("\n")).toMatch(/never deleted[\s\S]*never deleted/);
  });
});

describe("item 5: the Worker bundle's bytes", () => {
  test("the digest of the exact bytes sent must equal the build jobs'; a mismatch refuses before anything is sent", async () => {
    expect(() => moduleBytes(BUNDLE, sha("something else"))).toThrow(/is not the one the build jobs bundled.*nothing uploaded/);
    expect(moduleBytes(BUNDLE, sha(BUNDLE))).toEqual(new TextEncoder().encode(BUNDLE));
    const f = fakeCloudflare({ org: true });
    const r = await run({ f, input: { workerDigests: [sha("other"), sha("other")] } });
    expect(String(r.err?.message)).toMatch(/is not the one the build jobs bundled/);
    expect(f.log.filter((c) => c.method !== "GET")).toEqual([]);
    const g = fakeCloudflare({ org: true });
    const s = await run({ f: g, input: { workerDigests: [sha(BUNDLE), sha("other")] } });
    expect(String(s.err?.message)).toMatch(/the same digest from the two build runners/);
    expect(g.log.filter((c) => c.method !== "GET")).toEqual([]);
  });
  test("the module Cloudflare receives has exactly that digest", async () => {
    const r = await run();
    expect(r.err).toBeNull();
    expect(r.f.state.moduleDigests.filter((x) => x.script === WORKER && x.via === "version")).toEqual([{ script: WORKER, via: "version", sha256: sha(BUNDLE) }]);
  });
});

describe("item 6: existing Access objects compared by named fields only", () => {
  test("extra unknown fields, timestamps, defaults and order don't differ; a named field does; an unknown rule kind never matches", () => {
    const want = [{ email: { email: OWNER } }, { service_token: { token_id: "t1" } }];
    const extra = {
      id: "p",
      uid: "u",
      name: OWNER_POLICY,
      decision: "allow",
      include: [{ service_token: { token_id: "t1", extra: 1 } }, { email: { email: OWNER.toUpperCase() } }],
      exclude: [],
      require: [],
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-11-01T00:00:00Z",
      approval_required: false,
      isolation_required: false,
      session_duration: "24h",
      reusable: true,
      some_new_field: { anything: true },
    };
    expect(policyDiffers(extra, "allow", want)).toEqual([]);
    expect(policyDiffers({ ...extra, decision: "non_identity" }, "allow", want)).toEqual(["action"]);
    expect(policyDiffers({ ...extra, include: [{ everyone: {} }] }, "allow", want)).toEqual(["include"]);
    expect(policyDiffers({ ...extra, exclude: [{ ip: { ip: "1.2.3.4/32" } }] }, "allow", want)).toEqual(["exclude"]);
    expect(policyDiffers({ ...extra, require: [{ email: { email: OWNER } }] }, "allow", want)).toEqual(["require"]);
    expect(rulesOf([{ email: { email: "a@x" }, service_token: { token_id: "t" } }])[0]).toMatch(/^several kinds/);
    expect(rulesOf([{ group: { id: "g" } }])).toEqual(['other group {"id":"g"}']);
    const app = wantedApp("publish", HOST, "surface-x1.pages.dev", "idp", ["p1", "p2"]);
    const live = { ...app, id: "a", aud: "x", created_at: "t", updated_at: "t", policies: [{ id: "p2", precedence: 2, name: "x", created_at: "t" }, { id: "p1", precedence: 1 }], destinations: [...app.destinations].reverse(), enable_binding_cookie: false, http_only_cookie_attribute: true, tags: [] };
    expect(appDiffers(live, app)).toEqual([]);
    expect(appDiffers({ ...live, domain: "other.example.com" }, app)).toEqual(["domain"]);
    expect(appDiffers({ ...live, destinations: [{ type: "public", uri: `${HOST}/other` }] }, app)).toEqual(["destinations"]);
  });
  test("the setup passes an existing policy that carries extra fields and its include in another order", async () => {
    const f = fakeCloudflare({ org: true });
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    await cf.post(`/accounts/${ACCOUNT}/access/policies`, { name: "x", decision: "non_identity", include: [{ service_token: { token_id: "b" } }, { service_token: { token_id: "a" } }], exclude: [], require: [], created_at: "t", reusable: true });
    const writes = f.writes.length;
    await ensurePolicy(cf, ACCOUNT, "x", "non_identity", [{ service_token: { token_id: "a" } }, { service_token: { token_id: "b" } }], quiet().log);
    expect(f.writes.length).toBe(writes);
  });
});

describe("item 7: a previous version named only when a one-tap rollback can work", () => {
  test("a kept Worker version no longer listed, a migration tag moved, or a Pages deployment gone: each said so, none named", async () => {
    const first = await run();
    const second = await run({ f: first.f, input: { run: "51" }, bundle: BUNDLE + "// b\n" });
    expect(second.err).toBeNull();
    const f = first.f;
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    const now = await liveWorker(cf, ACCOUNT, WORKER);
    const kept = { pages: first.outputs.deployment_real, worker: { ...now, version: first.outputs.worker_version } };
    expect(await rollbackTargets(cf, ACCOUNT, kept)).toEqual([`Pages project surface, deployment ${kept.pages} (Rollback to this deployment)`, `Worker ${WORKER}, version ${kept.worker.version} (Deployments, deploy that version)`]);
    // The migration tag moved since.
    expect((await rollbackTargets(cf, ACCOUNT, { ...kept, worker: { ...kept.worker, tag: "v0" } }))[1]).toBe(`the Worker: no one-tap rollback to version ${kept.worker.version} can work (the Durable Object migration tag moved (v0 to v1))`);
    // A namespace changed.
    expect((await rollbackTargets(cf, ACCOUNT, { ...kept, worker: { ...kept.worker, namespaces: { STORE: "elsewhere" } } }))[1]).toMatch(/can work \(a Durable Object binding's namespace changed\)$/);
    // The version no longer listed.
    const s = f.state.scripts.get(WORKER)!;
    s.versions = s.versions.filter((x) => x.id !== kept.worker.version);
    expect((await rollbackTargets(cf, ACCOUNT, kept))[1]).toBe(`the Worker: no one-tap rollback to version ${kept.worker.version} can work (it is no longer listed)`);
    // The Pages deployment gone.
    f.state.deployments = f.state.deployments.filter((d) => d.id !== kept.pages);
    expect((await rollbackTargets(cf, ACCOUNT, kept))[0]).toBe(`Pages: the earlier production deployment ${kept.pages} could not be read back, so no one-tap rollback to it is named`);
  });
});

describe("the Worker's deploy mark", () => {
  test("every answer carries the version's DEPLOY_MARK; none without one, or with one that isn't plain", async () => {
    const env = (mark?: string): Env => ({
      STORE: { idFromName: (n: string) => n, get: () => ({ fetch: async () => new Response("{}") }) },
      SNAPSHOT_PUBLIC_KEYS: "",
      ACCESS_TEAM_DOMAIN: "",
      ACCESS_AUD: "",
      OWNER_EMAIL: "",
      PUBLISHER_CLIENT_ID: "",
      PUBLISHER_TOKEN: "",
      ...(mark === undefined ? {} : { DEPLOY_MARK: mark }),
    });
    const w = createWorker({ fetch: async () => new Response("{}"), now: () => Date.now() });
    expect(DEPLOY_MARK_HEADER).toBe(MARK_HEADER);
    for (const path of ["/snapshot", "/nope", "/snapshot/attach"]) {
      const res = await w.fetch(new Request(`https://${HOST}${path}`, { method: path.endsWith("attach") ? "POST" : "GET" }), env("surface-run-1-1-abc"));
      expect([path, res.headers.get(DEPLOY_MARK_HEADER)]).toEqual([path, "surface-run-1-1-abc"]);
    }
    expect((await w.fetch(new Request(`https://${HOST}/snapshot`), env())).headers.get(DEPLOY_MARK_HEADER)).toBeNull();
    expect((await w.fetch(new Request(`https://${HOST}/snapshot`), env("a b\nc"))).headers.get(DEPLOY_MARK_HEADER)).toBeNull();
  });
});

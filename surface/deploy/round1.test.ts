// Review round 1 of pull request 101 (the simple deploy): each item pinned by a test that fails without
// its fix. The whole deploy runs against the fake Cloudflare and its edge (fake-cloudflare.ts).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cloudflare, type Fetch } from "./cloudflare";
import { deploy, rollbackTargets, type DeployDeps, type DeployInput } from "./deploy";
import { ACCOUNT, currentVersion, fakeCloudflare, fakeEdge, OWNER, SETUP_TOKEN, ZONE, type EdgeOptions, type FakeOptions } from "./fake-cloudflare";
import { PROJECT, WORKER } from "./setup";
import { SAMPLE_NEWEST } from "./smoke";
import { HEADERS_FILE, keepTypes, missingBindings, previewsOn, sha256Hex, treeDigest } from "./upload";
import { makeKeyPair } from "../export/lib";

const HEADERS = readFileSync(HEADERS_FILE, "utf8");
const BUNDLE = "export class SnapshotStore {}\nexport default { fetch() {} };\n";
const HOST = "surface.example.com";
const PAGES = "surface-x1.pages.dev";
const WRANGLER = readFileSync(join(import.meta.dir, "..", "worker", "wrangler.toml"), "utf8");
const WEB = () =>
  new Map<string, Uint8Array>([
    ["_headers", new TextEncoder().encode(HEADERS)],
    ["app.js", new TextEncoder().encode("console.log('the app')")],
    ["index.html", new TextEncoder().encode('<html>the app<script type="module" src="/app.js"></script></html>')],
  ]);
const sha = (t: string) => sha256Hex(new TextEncoder().encode(t));
const A = `/accounts/${ACCOUNT}`;

let runs = 60;
async function run(o: { f?: ReturnType<typeof fakeCloudflare>; opts?: FakeOptions; edge?: EdgeOptions; deps?: Partial<DeployDeps>; api?: (f: ReturnType<typeof fakeCloudflare>) => Fetch } = {}) {
  // The options object itself, so a test may change it between runs.
  const f = o.f ?? fakeCloudflare(Object.assign(o.opts ?? {}, { org: true }));
  const cf = cloudflare(SETUP_TOKEN, f.fetch);
  const outputs: Record<string, string> = {};
  const lines: string[] = [];
  const digest = treeDigest(WEB());
  const k = makeKeyPair();
  const api = o.api ? o.api(f) : f.fetch;
  const input: DeployInput = {
    host: HOST,
    owner: OWNER,
    run: String(runs++),
    attempt: "1",
    commit: "b".repeat(40),
    runnerDigests: [digest, digest],
    workerDigests: [sha(BUNDLE), sha(BUNDLE)],
    web: { keys: "", talkUrl: "" },
    webPin: digest,
    headersText: HEADERS,
    keysText: `${k.publicEntry}\n`,
    wranglerToml: WRANGLER,
  };
  let waits = 0;
  const err = await deploy(cf, input, {
    output: (key, v) => void (outputs[key] = v),
    log: (l) => void lines.push(l),
    fetch: fakeEdge(f, o.edge ?? {}),
    apiFetch: api,
    now: () => Date.now(),
    wait: async () => void waits++,
    retries: 1,
    narrow: (t) => cloudflare(t, api),
    mask: () => {},
    bundle: async () => BUNDLE,
    webBuild: async () => WEB(),
    runCheck: () => [],
    ...o.deps,
  }).then(
    () => null,
    (e: Error) => e,
  );
  return { f, cf, outputs, lines, err, waits };
}

describe("item 1: a direct script upload never drops a secret or binding set outside the pipeline", () => {
  test("keep_bindings names secrets and every binding type the Worker has; the settings are read back", async () => {
    expect(keepTypes([])).toEqual(["secret_text"]);
    expect(keepTypes([{ type: "kv_namespace" }, { type: "secret_text" }, { type: "secret_key" }, { type: "plain_text" }])).toEqual(["kv_namespace", "plain_text", "secret_key", "secret_text"]);
    expect(missingBindings([{ name: "A", type: "secret_text" }, { name: "B", type: "kv_namespace" }], [{ name: "B", type: "kv_namespace" }])).toEqual(["A (secret_text)"]);
    expect(missingBindings([{ name: "A", type: "secret_text" }], [{ name: "A", type: "plain_text" }])).toEqual(["A (secret_text)"]);
    const first = await run();
    expect(first.err).toBeNull();
    const s = first.f.state.scripts.get(WORKER)!;
    s.metadata = { ...s.metadata, bindings: [...((s.metadata.bindings as unknown[]) ?? []), { type: "kv_namespace", name: "CACHE", namespace_id: "n" }] };
    s.secrets.set("PUBLISHER_TOKEN", "set-by-the-attach");
    const again = await run({ f: first.f });
    expect(again.err).toBeNull();
    const sent = again.f.state.scripts.get(WORKER)!;
    expect(sent.metadata.keep_bindings).toEqual(["durable_object_namespace", "kv_namespace", "plain_text", "secret_text"]);
    expect(sent.secrets.get("PUBLISHER_TOKEN")).toBe("set-by-the-attach");
  });

  test("a secret the upload does not carry, dropped by the upload anyway: the run fails naming it", async () => {
    const opts: FakeOptions = { org: true };
    const first = await run({ opts });
    expect(first.err).toBeNull();
    first.f.state.scripts.get(WORKER)!.secrets.set("PUBLISHER_TOKEN", "set-by-the-attach");
    opts.ignoresKeepBindings = true;
    const r = await run({ f: first.f });
    expect(String(r.err?.message)).toMatch(/after the upload the Worker surface-snapshot is missing PUBLISHER_TOKEN \(secret_text\); a secret or binding set outside the pipeline was dropped/);
    // It stops before the smoke test.
    expect(r.lines.some((l) => /^the smoke test passed/.test(l))).toBe(false);
  });
});

describe("item 2 lives in surface/worker/worker.test.ts (round 1 of pull request 101, item 2)", () => {
  test("named there", () => {
    expect(readFileSync(join(import.meta.dir, "..", "worker", "worker.test.ts"), "utf8")).toContain("a valid service-token assertion on a data route is refused");
  });
});

describe("item 3: Pages waits for success and the canonical production deployment, on the configured production branch", () => {
  test("a stage still on its way is waited for; the run goes on once it reads success and is canonical", async () => {
    const r = await run({ opts: { pagesStages: ["idle", "active", "active", "success"] } });
    expect(r.err).toBeNull();
    expect(r.waits).toBeGreaterThanOrEqual(3);
    expect(r.lines.some((l) => /latest stage reports success and it is the project's canonical production deployment/.test(l))).toBe(true);
  });
  test("a stage that reports failure fails by name", async () => {
    const r = await run({ opts: { pagesStages: ["active", "failure"] } });
    expect(String(r.err?.message)).toMatch(/the Pages deployment [0-9a-f-]+'s latest stage deploy reports failure, not success/);
    expect(r.f.state.scripts.get(WORKER)!.module).toContain("surface placeholder");
  });
  test("a production deployment that never becomes the canonical one fails by name", async () => {
    const opts: FakeOptions = { org: true };
    const first = await run({ opts });
    expect(first.err).toBeNull();
    opts.pagesCanonicalStays = true;
    const r = await run({ f: first.f, deps: { polls: 3 } });
    expect(String(r.err?.message)).toMatch(new RegExp(`did not go live: its latest stage deploy reads "success", the project's canonical production deployment is ${first.outputs.deployment_real} \\(not success and this one\\)`));
  });
  test("the project's configured production branch is used, whatever its name", async () => {
    const f = fakeCloudflare({ org: true });
    await cloudflare(SETUP_TOKEN, f.fetch).post(`${A}/pages/projects`, { name: PROJECT, production_branch: "production" });
    const r = await run({ f });
    expect(r.err).toBeNull();
    const d = f.state.deployments.find((x) => x.id === r.outputs.deployment_real)!;
    expect((d.deployment_trigger as { metadata: { branch: string } }).metadata.branch).toBe("production");
    expect(d.environment).toBe("production");
  });
});

describe("item 4: previews read and set off on every custom-domain and route entry for the Worker", () => {
  test("a route entry reporting previews on is set off and read back off; the deploy goes on", async () => {
    const first = await run();
    expect(first.err).toBeNull();
    const route = first.f.state.routes.find((x) => x.script === WORKER)!;
    route.previews_enabled = true;
    const r = await run({ f: first.f });
    expect(r.err).toBeNull();
    expect(r.f.log.some((c) => c.method === "PUT" && c.path === `/zones/${ZONE}/workers/routes/${route.id}`)).toBe(true);
    expect(r.f.state.routes.find((x) => x.script === WORKER)!.previews_enabled).toBe(false);
    expect(previewsOn({ previews_enabled: false, preview_urls: true })).toEqual(["preview_urls"]);
  });
  test("an entry that still reports previews on after it was set off fails the run before the upload", async () => {
    const first = await run();
    first.f.state.routes.find((x) => x.script === WORKER)!.previews_enabled = true;
    // An API that answers the write but changes nothing.
    const deaf = (f: ReturnType<typeof fakeCloudflare>): Fetch => async (u, i) =>
      i.method === "PUT" && u.includes("/workers/routes/") ? new Response(JSON.stringify({ success: true, errors: [], result: {} })) : f.fetch(u, i);
    const uploads = first.f.state.deployments.length;
    const r = await run({ f: first.f, api: deaf });
    expect(String(r.err?.message)).toMatch(/nothing uploaded: the route surface\.example\.com\/snapshot\* for surface-snapshot still reports previews_enabled true after it was set off/);
    expect(r.f.state.deployments.length).toBe(uploads);
  });
  test("a custom-domain entry reporting previews on is set off too (and a custom domain still stops the run)", async () => {
    const first = await run();
    first.f.state.workerDomains.push({ id: "d1", hostname: "worker.example.com", service: WORKER, zone_id: ZONE, previews_enabled: true });
    const r = await run({ f: first.f });
    expect(r.f.log.some((c) => c.method === "PUT" && c.path === `${A}/workers/domains`)).toBe(true);
    expect(r.f.state.workerDomains[0].previews_enabled).toBe(false);
    expect(String(r.err?.message)).toMatch(/the Workers custom domain worker\.example\.com serves surface-snapshot/);
  });
});

describe("item 5: the smoke test probes the production domains, the wildcard and older deployments' hash hosts", () => {
  test("a production domain the project lists, served without Access, fails the smoke test by name", async () => {
    const first = await run();
    expect(first.err).toBeNull();
    first.f.state.domains.push({ id: "e".repeat(32), name: "other.example.com" });
    const r = await run({ f: first.f });
    expect(String(r.err?.message)).toMatch(/anonymous https:\/\/other\.example\.com\/: 200: served without Access/);
  });
  test("a random wildcard host, different each run, must be challenged", async () => {
    const a = await run();
    const b = await run();
    const wild = (lines: string[]) => /the wildcard (smoke-[0-9a-f]{12}\.surface-x1\.pages\.dev)/.exec(lines.join("\n"))?.[1];
    expect(wild(a.lines)).toBeDefined();
    expect(wild(a.lines)).not.toBe(wild(b.lines));
    const r = await run({ f: a.f, edge: { open: (h) => h.startsWith("smoke-") } });
    expect(String(r.err?.message)).toMatch(/anonymous https:\/\/smoke-[0-9a-f]{12}\.surface-x1\.pages\.dev\/: 200: served without Access/);
  });
  test("older deployments' hash hosts: the newest ones and the oldest are probed; the oldest left open fails", async () => {
    const first = await run();
    expect(first.err).toBeNull();
    // Older deployments, oldest first, before the run's own.
    const old = Array.from({ length: SAMPLE_NEWEST + 4 }, (_, i) => `${String(i).padStart(8, "a")}-0000-0000-0000-000000000000`);
    first.f.state.deployments.unshift(...old.map((id) => ({ id, project: PROJECT, url: `https://${id.slice(0, 8)}.${PAGES}`, aliases: [], environment: "production", manifest: {}, latest_stage: { name: "deploy", status: "success" } })));
    // The fake lists oldest first; Pages lists newest first.
    const listNewestFirst: (f: ReturnType<typeof fakeCloudflare>) => Fetch = (f) => async (u, i) => {
      const res = await f.fetch(u, i);
      if ((i.method ?? "GET") !== "GET" || !new URL(u).pathname.endsWith(`/pages/projects/${PROJECT}/deployments`)) return res;
      const j = await res.json();
      return new Response(JSON.stringify({ ...j, result: [...j.result].reverse() }));
    };
    const oldest = `${old[0].slice(0, 8)}.${PAGES}`;
    const clean = await run({ f: first.f, api: listNewestFirst, deps: {} });
    const sampled = /(\d+) deployment hash hosts \(([^)]*)\)/.exec(clean.lines.join("\n"))!;
    expect(Number(sampled[1])).toBe(SAMPLE_NEWEST + 1);
    expect(sampled[2]).toContain(oldest);
    const r = await run({ f: first.f, edge: { open: (h) => h === oldest } });
    expect(String(r.err?.message)).toContain(`anonymous https://${oldest}/: 200: served without Access`);
  });
});

describe("item 6: the rollback ids recorded before any write, and when a Worker rollback is not possible", () => {
  test("recorded before the first write; a failure anywhere after names them", async () => {
    const first = await run();
    expect(first.err).toBeNull();
    const pages = first.outputs.deployment_real;
    const version = first.outputs.worker_version;
    first.f.state.workerDomains.push({ id: "d1", hostname: "worker.example.com", service: WORKER });
    const from = first.f.log.length;
    const r = await run({ f: first.f });
    expect([r.outputs.kept_pages, r.outputs.kept_worker]).toEqual([pages, version]);
    // The two reads come before any write of this run.
    const calls = r.f.log.slice(from);
    const firstWrite = calls.findIndex((c) => c.method !== "GET");
    const readPages = calls.findIndex((c) => c.method === "GET" && c.path === `${A}/pages/projects/${PROJECT}`);
    const readWorker = calls.findIndex((c) => c.method === "GET" && c.path === `${A}/workers/scripts/${WORKER}/deployments`);
    expect(readPages).toBeGreaterThan(-1);
    expect(readWorker).toBeGreaterThan(-1);
    expect(Math.max(readPages, readWorker)).toBeLessThan(firstWrite);
    // A failure before any upload (the custom domain) names them too.
    const msg = String(r.err?.message);
    expect(msg).toContain(`the Pages project surface's deployment ${pages}`);
    expect(msg).toContain(`the Worker surface-snapshot's version ${version} (Deployments, deploy that version)`);
  });
  test("a first deploy says plainly a Worker rollback is not possible", async () => {
    const r = await run({ edge: { loginDown: true } });
    expect(String(r.err?.message)).toContain("the Worker: nothing to go back to, a Worker rollback is not possible (this was its first deploy)");
    expect(r.outputs.kept_worker).toBe("");
  });
  test("a Durable Object migration between the kept version and what is live: a Worker rollback is not possible, said plainly", async () => {
    const worker = { exists: true, tag: "v1", version: "11111111-2222-3333-4444-555555555555", namespaces: {} };
    expect(rollbackTargets({ pages: null, worker }, "v2")[1]).toBe(
      "the Worker: a rollback to its version 11111111-2222-3333-4444-555555555555 is not possible (a Durable Object migration lies between it, tag v1, and what is live, tag v2; Cloudflare refuses a rollback across a migration)",
    );
    expect(rollbackTargets({ pages: null, worker }, "v1")[1]).toBe(`the Worker ${WORKER}'s version ${worker.version} (Deployments, deploy that version)`);
    // Whole: the live tag moved during a deploy whose smoke test then fails.
    const first = await run();
    expect(first.err).toBeNull();
    const kept = currentVersion(first.f.state.scripts.get(WORKER)!);
    // The tag moves while the smoke test runs (at its read of the account's workers.dev subdomain).
    first.f.state.refuse = (method, path) => {
      if (method === "GET" && path === `${A}/workers/subdomain`) first.f.state.scripts.get(WORKER)!.migration_tag = "v2";
      return null;
    };
    const r = await run({ f: first.f, edge: { loginDown: true } });
    expect(String(r.err?.message)).toContain(`the Worker: a rollback to its version ${kept} is not possible (a Durable Object migration lies between it, tag v1, and what is live, tag v2`);
  });
});

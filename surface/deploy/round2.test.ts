// Review round 2 of pull request 101 (the simple deploy): each item pinned by a test that fails without
// its fix. The whole deploy runs against the fake Cloudflare and its edge (fake-cloudflare.ts). Item 4
// (no shared cache on data routes) is in surface/worker/worker.test.ts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cloudflare, type Fetch } from "./cloudflare";
import { deploy, type DeployDeps, type DeployInput } from "./deploy";
import { ACCOUNT, fakeCloudflare, fakeEdge, OWNER, SETUP_TOKEN, type EdgeOptions, type FakeOptions } from "./fake-cloudflare";
import { EXPORTER_POLICY, exporterTokenGuard, PAGES_APP, PROJECT, PUBLISH_APP, uncoveredBy, WORKER } from "./setup";
import { bindingProblems, BINDING_TARGETS, HEADERS_FILE, sha256Hex, treeDigest } from "./upload";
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
type F = ReturnType<typeof fakeCloudflare>;

let runs = 200;
async function run(o: { f?: F; opts?: FakeOptions; edge?: EdgeOptions; deps?: Partial<DeployDeps>; api?: (f: F) => Fetch; setup?: (f: F) => Fetch } = {}) {
  const f = o.f ?? fakeCloudflare(Object.assign(o.opts ?? {}, { org: true }));
  const cf = cloudflare(SETUP_TOKEN, o.setup ? o.setup(f) : f.fetch);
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
    commit: "c".repeat(40),
    runnerDigests: [digest, digest],
    workerDigests: [sha(BUNDLE), sha(BUNDLE)],
    web: { keys: "", talkUrl: "" },
    webPin: digest,
    headersText: HEADERS,
    keysText: `${k.publicEntry}\n`,
    wranglerToml: WRANGLER,
  };
  const from = f.log.length;
  const err = await deploy(cf, input, {
    output: (key, v) => void (outputs[key] = v),
    log: (l) => void lines.push(l),
    fetch: fakeEdge(f, o.edge ?? {}),
    apiFetch: api,
    now: () => Date.now(),
    wait: async () => {},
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
  return { f, cf, outputs, lines, err, calls: f.log.slice(from) };
}
const writes = (calls: { method: string }[]) => calls.filter((c) => c.method !== "GET");
const uuidAt = (i: number) => `${(0xa0000000 + i).toString(16)}-0000-4000-8000-000000000000`;
const oldDeployment = (id: string, aliases: string[] = []) => ({
  id,
  project: PROJECT,
  url: `https://${id.slice(0, 8)}.${PAGES}`,
  aliases,
  environment: "preview",
  manifest: {},
  latest_stage: { name: "deploy", status: "success" },
});

describe("item 1: every Pages host is probed, and Access covers the bare pages.dev host as well as the wildcard", () => {
  test("every deployment URL on every page of the list is probed, not a sample: one in the middle of the second page, left open, fails", async () => {
    const first = await run();
    expect(first.err).toBeNull();
    // Forty older deployments: two pages at 25 a page, with the run's own.
    const old = Array.from({ length: 40 }, (_, i) => uuidAt(i));
    first.f.state.deployments.unshift(...old.map((id) => oldDeployment(id)));
    const middle = `${old[30].slice(0, 8)}.${PAGES}`;
    const clean = await run({ f: first.f });
    expect(clean.err).toBeNull();
    const counted = /(\d+) deployment hash hosts \(([^)]*)\)/.exec(clean.lines.join("\n"))!;
    // All forty, the first run's and this run's own: every deployment's host.
    expect(Number(counted[1])).toBe(new Set(clean.f.state.deployments.map((d) => new URL(String(d.url)).host)).size);
    expect(Number(counted[1])).toBeGreaterThan(40);
    for (const id of old) expect(counted[2]).toContain(`${id.slice(0, 8)}.${PAGES}`);
    // The list was read page by page.
    expect(clean.calls.filter((c) => c.method === "GET" && c.path === `${A}/pages/projects/${PROJECT}/deployments`).length).toBeGreaterThanOrEqual(2);
    const r = await run({ f: first.f, edge: { open: (h) => h === middle } });
    expect(String(r.err?.message)).toContain(`anonymous https://${middle}/: 200: served without Access`);
  });

  test("every branch alias the list names is probed; one left open fails", async () => {
    const first = await run();
    first.f.state.deployments.unshift(oldDeployment(uuidAt(77), [`https://feature-x.${PAGES}`]));
    const clean = await run({ f: first.f });
    expect(clean.err).toBeNull();
    expect(clean.lines.join("\n")).toContain(`aliases (feature-x.${PAGES})`);
    const r = await run({ f: first.f, edge: { open: (h) => h === `feature-x.${PAGES}` } });
    expect(String(r.err?.message)).toContain(`anonymous https://feature-x.${PAGES}/: 200: served without Access`);
  });

  test("the new deployment's own hash URL is probed even when the list doesn't show it yet", async () => {
    // The list leaves out the newest deployment (as while it propagates).
    const lagging = (f: F): Fetch => async (u, i) => {
      const res = await f.fetch(u, i);
      if ((i.method ?? "GET") !== "GET" || !new URL(u).pathname.endsWith(`/pages/projects/${PROJECT}/deployments`)) return res;
      const j = await res.json();
      const newest = f.state.deployments.at(-1)?.id;
      return new Response(JSON.stringify({ ...j, result: j.result.filter((d: { id: string }) => d.id !== newest) }));
    };
    const ownHost = (f: F) => new URL(String(f.state.deployments.at(-1)!.url)).host;
    const clean = await run({ setup: lagging });
    expect(clean.err).toBeNull();
    expect(clean.lines.join("\n")).toContain(ownHost(clean.f));
    const f = fakeCloudflare({ org: true });
    const r = await run({ f, setup: lagging, edge: { open: (h) => f.state.deployments.length > 0 && h === ownHost(f) } });
    expect(String(r.err?.message)).toMatch(/anonymous https:\/\/[0-9a-f]{8}\.surface-x1\.pages\.dev\/: 200: served without Access/);
  });

  test("the bare <project>.pages.dev host and the custom production domain are probed", async () => {
    const r = await run({ edge: { open: (h) => h === PAGES } });
    expect(String(r.err?.message)).toContain(`anonymous https://${PAGES}/: 200: served without Access`);
    const c = await run({ edge: { open: (h) => h === HOST } });
    expect(String(c.err?.message)).toContain(`anonymous https://${HOST}/: 200: served without Access`);
  });

  test("the setup verifies Access covers the bare pages.dev host as well as the wildcard: an application with the wildcard only stops the run", async () => {
    expect(uncoveredBy([HOST, `*.${PAGES}`, `${HOST}/snapshot`], HOST, PAGES)).toContain(PAGES);
    expect(uncoveredBy([HOST, PAGES, `${HOST}/snapshot`], HOST, PAGES)).toContain(`*.${PAGES}`);
    const first = await run();
    expect(first.err).toBeNull();
    const app = first.f.state.apps.find((a) => a.name === PAGES_APP)!;
    app.destinations = [{ type: "public", uri: `*.${PAGES}` }];
    const uploads = first.f.state.deployments.length;
    const r = await run({ f: first.f });
    expect(String(r.err?.message)).toMatch(/surface pages\.dev .*(destinations|doesn't cover exactly surface-x1\.pages\.dev, \*\.surface-x1\.pages\.dev)/);
    expect(r.f.state.deployments.length).toBe(uploads);
  });
});

describe("item 2: bindings read before the upload, kept by type, refused when unsupported or colliding, compared by target after", () => {
  test("the bindings are read before the PUT, and keep_bindings names every live type", async () => {
    const first = await run();
    const s = first.f.state.scripts.get(WORKER)!;
    s.metadata = { ...s.metadata, bindings: [...((s.metadata.bindings as unknown[]) ?? []), { type: "r2_bucket", name: "FILES", bucket_name: "b1" }] };
    const r = await run({ f: first.f });
    expect(r.err).toBeNull();
    const settingsRead = r.calls.findIndex((c) => c.method === "GET" && c.path === `${A}/workers/scripts/${WORKER}/settings`);
    const put = r.calls.findIndex((c) => c.method === "PUT" && c.path === `${A}/workers/scripts/${WORKER}`);
    expect(settingsRead).toBeGreaterThan(-1);
    expect(settingsRead).toBeLessThan(put);
    expect(r.f.state.scripts.get(WORKER)!.metadata.keep_bindings).toEqual(["durable_object_namespace", "plain_text", "r2_bucket", "secret_text"]);
  });

  test("a live binding of a type the deploy can't keep and compare refuses the upload, nothing sent", async () => {
    const first = await run();
    const s = first.f.state.scripts.get(WORKER)!;
    s.metadata = { ...s.metadata, bindings: [...((s.metadata.bindings as unknown[]) ?? []), { type: "hyperdrive", name: "DB", id: "h1" }] };
    const versions = s.versions.length;
    const r = await run({ f: first.f });
    expect(String(r.err?.message)).toMatch(/the Worker's upload is refused before it is sent: the Worker has the DB binding of type hyperdrive, which this deploy can't keep and compare/);
    expect(r.calls.some((c) => c.method === "PUT" && c.path === `${A}/workers/scripts/${WORKER}`)).toBe(false);
    expect(r.f.state.scripts.get(WORKER)!.versions.length).toBe(versions);
    expect("hyperdrive" in BINDING_TARGETS).toBe(false);
  });

  test("a name that would collide refuses the upload, nothing sent", async () => {
    const first = await run();
    const s = first.f.state.scripts.get(WORKER)!;
    s.metadata = { ...s.metadata, bindings: [...((s.metadata.bindings as unknown[]) ?? []), { type: "plain_text", name: "TWICE", text: "a" }] };
    s.secrets.set("TWICE", "b");
    const r = await run({ f: first.f });
    expect(String(r.err?.message)).toMatch(/the Worker has more than one binding named TWICE \(plain_text, secret_text\); the upload's names would collide/);
    expect(r.calls.some((c) => c.method === "PUT" && c.path === `${A}/workers/scripts/${WORKER}`)).toBe(false);
    expect(bindingProblems([], { bindings: [{ name: "X", type: "plain_text" }, { name: "X", type: "secret_text" }] })).toEqual(["the upload would send more than one binding named X"]);
  });

  test("after the upload, type, name and target are compared, not names only: a kept binding pointed elsewhere fails by name", async () => {
    const first = await run();
    const s = first.f.state.scripts.get(WORKER)!;
    s.metadata = { ...s.metadata, bindings: [...((s.metadata.bindings as unknown[]) ?? []), { type: "kv_namespace", name: "CACHE", namespace_id: "n1" }] };
    // An upload that keeps the name and type but moves the target.
    const moves = (f: F): Fetch => async (u, i) => {
      const res = await f.fetch(u, i);
      if (i.method === "PUT" && new URL(u).pathname.endsWith(`/workers/scripts/${WORKER}`)) {
        const now = f.state.scripts.get(WORKER)!;
        now.metadata = { ...now.metadata, bindings: (now.metadata.bindings as Record<string, unknown>[]).map((b) => (b.name === "CACHE" ? { ...b, namespace_id: "n2" } : b)) };
      }
      return res;
    };
    const r = await run({ f: first.f, api: moves });
    expect(String(r.err?.message)).toContain("after the upload the Worker surface-snapshot's bindings point elsewhere: CACHE (kv_namespace) namespace_id n1 to n2");
  });

  test("the store's Durable Object binding is compared by class and namespace", async () => {
    const first = await run();
    const moves = (f: F): Fetch => async (u, i) => {
      const res = await f.fetch(u, i);
      if (i.method === "PUT" && new URL(u).pathname.endsWith(`/workers/scripts/${WORKER}`)) for (const n of f.state.namespaces) if (n.script === WORKER) n.id = "f".repeat(32);
      return res;
    };
    const r = await run({ f: first.f, api: moves });
    expect(String(r.err?.message)).toMatch(/bindings point elsewhere: STORE \(durable_object_namespace\) namespace_id [0-9a-f]{32} to f{32}/);
  });

  test("the README says secrets' values are kept by Cloudflare from the deployed script, not re-sent", () => {
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8");
    expect(readme).toContain("their values are kept by Cloudflare from the deployed script, not re-sent");
  });
});

describe("item 3: the smoke test holds no credential that can read a record", () => {
  test("every method of every data route is asked anonymously: an open PUT /snapshot fails", async () => {
    const r = await run({ edge: { openRoute: (m, h, p) => m === "PUT" && h === HOST && p === "/snapshot" } });
    expect(String(r.err?.message)).toContain(`an anonymous PUT https://${HOST}/snapshot: 200: served without Access`);
    const d = await run({ edge: { openRoute: (m, h, p) => m === "DELETE" && h === HOST && p === "/snapshot" } });
    expect(String(d.err?.message)).toContain(`an anonymous DELETE https://${HOST}/snapshot: 200: served without Access`);
  });

  test("no request the deploy sends to the edge carries a credential, and nothing checks that the owner gets in", async () => {
    const seen: { method: string; url: string; headers: Headers }[] = [];
    const r = await run({ edge: { seen } });
    expect(r.err).toBeNull();
    expect(seen.length).toBeGreaterThan(10);
    for (const s of seen) {
      for (const h of ["cf-access-client-id", "cf-access-client-secret", "authorization", "x-surface-publisher"]) expect([s.url, h, s.headers.get(h)]).toEqual([s.url, h, null]);
      // An assertion, when there is one, is the smoke test's own unsigned one.
      const a = s.headers.get("cf-access-jwt-assertion");
      if (a) expect(a.split(".")[2]).toBe("c21va2U");
    }
    expect(r.lines.some((l) => /owner accepted|owner's own sign-in passed/i.test(l))).toBe(false);
    const readme = readFileSync(join(import.meta.dir, "..", "README.md"), "utf8");
    expect(readme).toContain("The owner's own sign-in is the acceptance check");
  });
});

describe("item 5: every deploy run reads the exporter's service token again", () => {
  // The exporter attached as the attach step leaves it: its token, and the "surface exporter" policy
  // naming it on the publish application.
  const attach = (f: F, grace?: unknown) => {
    const id = "7".repeat(32);
    const t: Record<string, unknown> = {
      id,
      name: "surface-exporter run 5 attempt 1",
      client_id: `${"8".repeat(32)}.access`,
      client_secret: "x",
      client_secret_version: 2,
      enabled: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    };
    if (grace !== undefined) t.previous_client_secret_expires_at = grace;
    f.state.serviceTokens.push(t as never);
    const pid = "6".repeat(32);
    f.state.policies.push({ id: pid, name: EXPORTER_POLICY, decision: "non_identity", include: [{ service_token: { token_id: id } }], exclude: [], require: [] });
    const app = f.state.apps.find((a) => a.name === PUBLISH_APP)!;
    app.policies = [...((app.policies as { id: string; precedence: number }[]) ?? []), { id: pid, precedence: 2 }];
    return id;
  };

  test("a rotation grace period running stops the run by name before anything is written", async () => {
    const first = await run();
    expect(first.err).toBeNull();
    const until = new Date(Date.now() + 3_600_000).toISOString();
    attach(first.f, until);
    const r = await run({ f: first.f });
    expect(String(r.err?.message)).toBe(
      `the exporter's service token: surface-exporter run 5 attempt 1 is in a rotation grace period until ${until} (its previous secret is still accepted); run the deploy again once the grace period ends; the deploy stops before writing anything`,
    );
    expect(writes(r.calls)).toEqual([]);
  });

  test("a state that can't be read stops the run by name before anything is written", async () => {
    const first = await run();
    const id = attach(first.f);
    first.f.state.refuse = (m, p) => (m === "GET" && p === `${A}/access/service_tokens/${id}` ? 500 : null);
    const r = await run({ f: first.f });
    expect(String(r.err?.message)).toMatch(new RegExp(`^the exporter's service token: its state could not be read \\(token ${id}: Cloudflare GET .*: 500.*\\); the deploy stops before writing anything$`));
    expect(writes(r.calls)).toEqual([]);
    first.f.state.refuse = null;
    const garbled = await run({ f: (Object.assign(first.f.state.serviceTokens.find((t) => t.id === id)!, { previous_client_secret_expires_at: "soon" }), first.f) });
    expect(String(garbled.err?.message)).toMatch(/its state could not be read \(surface-exporter run 5 attempt 1's previous-secret grace field reads "soon"\)/);
    expect(writes(garbled.calls)).toEqual([]);
  });

  test("a grace period that has ended, or no exporter yet, lets the run go on, read every run", async () => {
    const first = await run();
    expect(first.err).toBeNull();
    expect(first.lines).toContain(`the exporter's service token: none attached yet (no "${EXPORTER_POLICY}" policy), nothing to read`);
    attach(first.f, new Date(Date.now() - 60_000).toISOString());
    const r = await run({ f: first.f });
    expect(r.err).toBeNull();
    expect(r.lines).toContain("the exporter's service token surface-exporter run 5 attempt 1: read again, no rotation grace period running");
    // Read before any write, each run.
    const read = r.calls.findIndex((c) => c.method === "GET" && c.path === `${A}/access/service_tokens/${"7".repeat(32)}`);
    expect(read).toBeGreaterThan(-1);
    expect(read).toBeLessThan(r.calls.findIndex((c) => c.method !== "GET"));
    const cf = cloudflare(SETUP_TOKEN, first.f.fetch);
    expect(await exporterTokenGuard(cf, ACCOUNT, Date.now())).toContain("no rotation grace period running");
  });
});

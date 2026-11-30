// The simple deploy's own cases, and those of review round 2 of pull request 98 that still stand: each
// pinned by a test that fails without it. The whole deploy runs against the fake Cloudflare and its edge
// (fake-cloudflare.ts).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cloudflare, type Fetch } from "./cloudflare";
import { deploy, removeMadeStep, rollbackTargets, type DeployDeps, type DeployInput } from "./deploy";
import { ACCOUNT, fakeCloudflare, fakeEdge, OWNER, SETUP_TOKEN, type EdgeOptions } from "./fake-cloudflare";
import { Ledger, leftovers, parseMade, removeMade } from "./ledger";
import { appDiffers, ATTACH_APP, consumerName, ensurePolicy, OWNER_POLICY, policyDiffers, rulesOf, setup, wantedApp, WORKER } from "./setup";
import { HEADERS_FILE, metadataProblems, moduleBytes, sha256Hex, treeDigest, workerConfig, workerMetadata } from "./upload";
import { makeKeyPair } from "../export/lib";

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
    retries: 1,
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

describe("the Worker's settings file and metadata", () => {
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

describe("item 7: a cleanup deletes only the attach's own throwaway token and its policy, made in this attempt", () => {
  const NAME = consumerName("41", "1");
  test("the ledger holds exact ids as each create returns, writes them out each time, and refuses an id-less create; its output takes only a policy or a service token", () => {
    const outs: string[] = [];
    const l = new Ledger((j) => outs.push(j));
    l.add({ kind: "access service token", id: "a".repeat(32), name: NAME, lasting: false });
    l.add({ kind: "access policy", id: "b".repeat(32), name: NAME, lasting: false });
    l.add({ kind: "access policy", id: "c".repeat(32), name: "surface exporter", lasting: true });
    expect(outs).toHaveLength(3);
    expect(JSON.parse(outs[2]).map((x: { id: string }) => x.id)).toEqual(["a".repeat(32), "b".repeat(32)]);
    expect(() => l.add({ kind: "token", id: "", name: "x", lasting: false })).toThrow(/returned no id/);
    expect(() => parseMade("{")).toThrow(/not JSON; nothing is deleted/);
    for (const kind of ["dns record", "worker script", "worker route", "pages deployment", "pages project", "access app", "token"])
      expect(() => parseMade(JSON.stringify([{ kind, id: "x", name: NAME }]))).toThrow(/of a kind a cleanup never deletes; nothing is deleted/);
    expect(parseMade("")).toEqual([]);
  });

  test("the always() step: the attempt's Service Auth policy is taken off the attach application and deleted before its token; another attempt's, by the same prefix, is left and only reported", async () => {
    const f = fakeCloudflare({ org: true });
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    await setup(cf, HOST, undefined, OWNER, quiet().log, { wait: noWait });
    const A = `/accounts/${ACCOUNT}`;
    const tok = await cf.post<{ id: string }>(`${A}/access/service_tokens`, { name: NAME, duration: "35m" });
    const pol = await cf.post<{ id: string }>(`${A}/access/policies`, { name: NAME, decision: "non_identity", include: [{ service_token: { token_id: tok.id } }] });
    const other = consumerName("41", "2");
    const otherTok = await cf.post<{ id: string }>(`${A}/access/service_tokens`, { name: other, duration: "35m" });
    const attach = f.state.apps.find((a) => a.name === ATTACH_APP)!;
    attach.policies = [...(attach.policies as { id: string; precedence: number }[]), { id: pol.id, precedence: 2 }];
    // The step's output: the token first, then the policy, as they were made.
    const made = JSON.stringify([
      { kind: "access service token", id: tok.id, name: NAME },
      { kind: "access policy", id: pol.id, name: NAME },
    ]);
    const from = f.log.length;
    expect(await removeMadeStep(cf, made, "41", "1", quiet().log)).toEqual([]);
    const writes = f.log.slice(from).filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`);
    expect(writes).toEqual([`PUT ${A}/access/apps/${attach.id}`, `DELETE ${A}/access/policies/${pol.id}`, `DELETE ${A}/access/service_tokens/${tok.id}`]);
    expect(f.state.serviceTokens.some((t) => t.id === otherTok.id)).toBe(true);
    expect((await leftovers(cf, ACCOUNT)).map((x) => x.id)).toEqual([otherTok.id]);
    // Another attempt's ids in this attempt's output: refused by name, nothing sent.
    const before = f.log.length;
    const p = await removeMadeStep(cf, JSON.stringify([{ kind: "access service token", id: otherTok.id, name: other }]), "41", "1", quiet().log);
    expect(p).toEqual([expect.stringMatching(/it is not named surface attach-consumer run 41 attempt 1 \(this attempt's own\); not deleted/)]);
    expect(f.log.slice(before).filter((c) => c.method !== "GET")).toEqual([]);
    // An id whose object reads back under another name (the owner's policy, say): refused, nothing sent.
    const owner = f.state.policies.find((x) => x.name === OWNER_POLICY)!;
    const q = await removeMade(cf, ACCOUNT, [{ kind: "access policy", id: String(owner.id), name: NAME, lasting: false }], "41", "1", quiet().log);
    expect(q).toEqual([expect.stringMatching(/reads back named "surface owner", not surface attach-consumer run 41 attempt 1; not deleted/)]);
    expect(f.state.policies.some((x) => x.id === owner.id)).toBe(true);
    expect(f.log.slice(before).filter((c) => c.method !== "GET")).toEqual([]);
  });

  test("never anything else: a deployment, a script, a project, an application, a DNS record or a route is refused by kind", async () => {
    const f = fakeCloudflare({ org: true });
    const cf = cloudflare(SETUP_TOKEN, f.fetch);
    const kinds = ["worker script", "pages project", "pages deployment", "access app", "dns record", "worker route"] as const;
    const p = await removeMade(cf, ACCOUNT, kinds.map((kind) => ({ kind, id: "x", name: NAME, lasting: false })), "41", "1", quiet().log);
    expect(p.length).toBe(kinds.length);
    for (const x of p) expect(x).toMatch(/is never deleted by a run/);
    expect(f.log.filter((c) => c.method !== "GET")).toEqual([]);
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
    // The placeholder first (a first deploy), then exactly the checked bytes.
    expect(r.f.state.moduleDigests.filter((x) => x.script === WORKER).map((x) => x.sha256).slice(1)).toEqual([sha(BUNDLE)]);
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

describe("item 4: the previous ids named for a one-tap rollback, or nothing to go back to", () => {
  test("both previous ids named; a first deploy names nothing to go back to", () => {
    const worker = { exists: true, tag: "v1", version: "11111111-2222-3333-4444-555555555555", namespaces: {} };
    expect(rollbackTargets({ pages: "aaaaaaaa-0000-0000-0000-000000000000", worker })).toEqual([
      `the Pages project surface's deployment aaaaaaaa-0000-0000-0000-000000000000 (Deployments, "Rollback to this deployment")`,
      `the Worker ${WORKER}'s version ${worker.version} (Deployments, deploy that version)`,
    ]);
    expect(rollbackTargets({ pages: null, worker, first: true })).toEqual(["Pages: nothing to go back to (no earlier production deployment)", "the Worker: nothing to go back to, a Worker rollback is not possible (this was its first deploy)"]);
  });
});

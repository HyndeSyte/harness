// The surface's deploy (surface/README.md, Deploy; round 2, fixes 1 to 3), in three jobs of the surface
// workflow:
//
//   build     (surface-build: no Cloudflare credentials, no environment) the Worker bundled from
//             src/index.ts by Bun, before any npm code runs in that job, and the folder's and the
//             bundle's sha256 digests for the job's outputs. The app's web export is the build job's own
//             step (npm, from its committed lockfile).
//   deploy    (surface-deploy: the protected environment, this repository's code only, nothing
//             installed) the two artifacts checked against the build's digests; the setup and Access
//             read back; the account's inventory, into the job's outputs; one narrow token minted for
//             the hour; the canary deployed and probed anonymously (every probe Access's challenge, or
//             nothing real is uploaded); the real web build and Worker uploaded, read back; the token
//             revoked in a finally.
//   cleanup   (surface-cleanup: always; no artifacts, the deploy job's outputs only) the run's token
//             revoked by the id the deploy job gave, and any other token of the run's name still live;
//             the account listed again and compared with the deploy job's inventory: any difference
//             beyond what the run was meant to make fails the run, by name; then the read-back again.
//
// Run: bun surface/deploy/deploy.ts build <out folder> <web export folder>
//      bun --no-install surface/deploy/deploy.ts deploy | cleanup
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cloudflare, type Cf, type Fetch } from "./cloudflare";
import { differences, inventory, parseInventory, type Inventory } from "./inventory";
import {
  accountId,
  deployedProblems,
  env,
  ghOutput,
  KEYS_FILE,
  mask,
  mint,
  need,
  ownerEmailOf,
  PROJECT,
  protectionProblems,
  putSecret,
  revoke,
  ROUTE_PATTERNS,
  setup,
  tokenName,
  tokensNamed,
  WORKER,
  zoneOf,
  type Log,
  type SetupResult,
} from "./setup";
import { probeAll, probesFor, workersDevUrl } from "./smoke";
import { canary, checkedArtifacts, ensureRoute, pagesDeploy, readTree, sha256Hex, treeDigest, workerConfig, workerDeploy } from "./upload";
import { keysOfFile, keysLine } from "../check-keys";
import { seal } from "./box";
import { BOX_KINDS } from "./setup";

export const WRANGLER_TOML = join(import.meta.dir, "..", "worker", "wrangler.toml");
export const WORKER_ENTRY = join(import.meta.dir, "..", "worker", "src", "index.ts");
// The canary's preview branch: its alias is canary.<project>.pages.dev.
export const CANARY_BRANCH = "canary";

// --- the build job ------------------------------------------------------------------------------

// The Worker as one ES module, bundled by Bun from src/index.ts (the same bundler the workerd suite
// runs it from). Its digest is the sha256 of exactly these bytes.
export async function bundleWorker(): Promise<string> {
  const built = await Bun.build({ entrypoints: [WORKER_ENTRY], target: "browser", format: "esm" });
  if (!built.success || built.outputs.length !== 1) throw new Error("the Worker did not bundle into one module");
  return built.outputs[0].text();
}

// --- the deploy job -----------------------------------------------------------------------------

export interface DeployInput {
  host: string;
  team?: string;
  owner: string;
  run: string;
  attempt: string;
  commit: string;
  distDir: string;
  bundleFile: string;
  distSha256: string;
  workerSha256: string;
  keysText: string;
  wranglerToml: string;
  // With pi_box on (a run by hand): a 15-minute token for the Pi's publisher step, sealed to this key,
  // written here.
  piBox?: { key: string; out: string };
}

export interface DeployDeps {
  // Everything that leaves the job, by name: the job's outputs (GITHUB_OUTPUT).
  output: (name: string, value: string) => void;
  log: Log;
  // The anonymous probes' fetch (the edge) and the API's (Pages' asset store, the narrow token's client).
  fetch: Fetch;
  apiFetch?: Fetch;
  now: () => number;
  wait: (ms: number) => Promise<void>;
  // How often a canary probe is tried again before the run stops (it is non-sensitive, so any failure
  // may be Access still settling).
  canaryRetries?: number;
  polls?: number;
  // The narrow token's client, from its value (the tests give the fake's).
  narrow?: (token: string) => Cf;
  // Hides a value in the job's log (GitHub's add-mask); the tests pass their own.
  mask?: (value: string) => void;
}

// The trusted job, whole. Nothing is sent to Cloudflare until both artifacts match the build job's
// digests; nothing is minted until Access reads back right; nothing real is uploaded until every canary
// probe got Access's challenge; and the narrow token is revoked whatever happened.
export async function deploy(cf: Cf, i: DeployInput, d: DeployDeps): Promise<void> {
  const { dist, bundle } = checkedArtifacts(i);
  d.log(`the artifacts: the web build (${dist.size} files) and the Worker bundle match the build job's digests`);
  const keys = await keysOfFile(i.keysText);
  if (!keys) throw new Error("surface/public-keys.txt is not a key list");
  if (!keys.some((k) => !k.retired)) throw new Error("surface/public-keys.txt holds no active key; add the exporter's surface.pub.entry first");
  const cfg = workerConfig(i.wranglerToml);
  const r: SetupResult = await setup(cf, i.host, i.team, i.owner, d.log, { wait: d.wait, polls: d.polls });
  d.output("account_id", r.accountId);
  const want = { host: i.host, pages: r.pages, owner: i.owner, zone: r.zoneId, auds: r.auds };
  const before = await protectionProblems(cf, r.accountId, { ...want, workerMayBeAbsent: true });
  if (before.length) throw new Error(`Access is not as the setup made it; nothing is minted or uploaded: ${before.join("; ")}`);
  d.log("Access read back: the three applications, their policies, the CNAME, the custom domain, the Worker's settings");
  const runName = tokenName("deploy", i.run, i.attempt);
  const inv = await inventory(cf, r.accountId, r.zoneId, runName);
  if (Object.keys(inv).some((k) => k.startsWith("token "))) throw new Error(`a token named ${runName} is already there; re-run the whole workflow, not this job`);
  d.output("inventory", JSON.stringify(inv));
  d.log(`the account's inventory: ${Object.keys(inv).length} things, in this job's outputs`);
  const token = await mint(cf, "deploy", r.accountId, r.zoneId, d.now(), i.run, i.attempt);
  (d.mask ?? mask)(token.value);
  d.output("token_id", token.id);
  d.log(`the narrow token ${token.name}: minted until ${token.expires}`);
  try {
    const narrow = (d.narrow ?? ((t: string) => cloudflare(t, d.apiFetch ?? d.fetch)))(token.value);
    await uploads(narrow, cf, r, i, d, { dist, bundle, cfg, keys: keysLine(keys) });
  } finally {
    await revoke(cf, r.accountId, token.id, "deploy");
    d.log("the narrow token: revoked");
  }
  if (i.piBox) {
    const t = await mint(cf, "pi", r.accountId, null, d.now(), i.run, i.attempt);
    (d.mask ?? mask)(t.value);
    const payload = JSON.stringify({ v: 3, kind: BOX_KINDS.pi, token: t.value, token_id: t.id, token_name: t.name, expires: t.expires, account_id: r.accountId, host: i.host });
    writeFileSync(i.piBox.out, JSON.stringify(seal(i.piBox.key, payload)) + "\n");
    d.log(`a token for the Pi's publisher step (Access service tokens only), sealed to SURFACE_PI_BOX_KEY, until ${t.expires}`);
  }
}

async function uploads(
  narrow: Cf,
  cf: Cf,
  r: SetupResult,
  i: DeployInput,
  d: DeployDeps,
  a: { dist: Map<string, Uint8Array>; bundle: string; cfg: ReturnType<typeof workerConfig>; keys: string },
): Promise<void> {
  const acct = r.accountId;
  const pattern = `${i.host}${ROUTE_PATTERNS[0]}`;
  // The canary (fix 3): the production branch and a preview branch on Pages, the Worker on its route.
  const c = canary();
  const api = d.apiFetch ?? d.fetch;
  const main = await pagesDeploy(narrow, acct, PROJECT, c.files, { branch: "main", commit: i.commit, message: "surface canary" }, api);
  d.output("deployment_canary", main.id);
  const preview = await pagesDeploy(narrow, acct, PROJECT, c.files, { branch: CANARY_BRANCH, commit: i.commit, message: "surface canary preview" }, api);
  d.output("deployment_preview", preview.id);
  await workerDeploy(narrow, acct, WORKER, c.worker, a.cfg, {});
  await ensureRoute(narrow, r.zoneId, pattern, WORKER);
  d.log("the canary: on Pages (main and the canary branch) and as the Worker on its route");
  const previewHost = `${CANARY_BRANCH}.${r.pages}`;
  const extra = [previewHost];
  try {
    const own = new URL(preview.url).host;
    if (own !== previewHost && own.endsWith(`.${r.pages}`)) extra.push(own);
  } catch {}
  d.output("preview_host", previewHost);
  const probes = probesFor(i.host, r.pages, extra);
  const failed = await probeAll(d.fetch, probes, r.teamDomain, r.auds, await workersDevUrl(cf, acct), d.log, {
    retries: d.canaryRetries ?? 6,
    wait: d.wait,
    retryAll: true,
    marker: c.marker,
  });
  if (failed.length) throw new Error(`the canary was reachable without Access's challenge; nothing real is uploaded: ${failed.join("; ")}`);
  d.log("the canary: every probe got Access's challenge");
  // The real uploads: exactly the artifacts the build job made.
  const real = await pagesDeploy(narrow, acct, PROJECT, a.dist, { branch: "main", commit: i.commit, message: `surface ${i.commit.slice(0, 12)}` }, api);
  d.output("deployment_real", real.id);
  await workerDeploy(narrow, acct, WORKER, a.bundle, a.cfg, {
    SNAPSHOT_PUBLIC_KEYS: a.keys,
    ACCESS_TEAM_DOMAIN: r.teamDomain,
    ACCESS_AUD: r.aud,
    APP_ORIGIN: `https://${i.host}`,
  });
  await ensureRoute(narrow, r.zoneId, pattern, WORKER);
  await putSecret(narrow, acct, "OWNER_EMAIL", i.owner);
  d.log("the real web build and Worker: uploaded; OWNER_EMAIL set (not shown)");
  // Read back what was deployed, and Access again with the Worker there.
  const dep = await deployedProblems(cf, acct, { keys: a.keys, team: r.teamDomain, aud: r.aud, origin: `https://${i.host}` });
  const after = await protectionProblems(cf, acct, { host: i.host, pages: r.pages, owner: i.owner, zone: r.zoneId, auds: r.auds, workerMayBeAbsent: false });
  if (dep.missingSecrets.length) d.log(`not set yet: ${dep.missingSecrets.join(", ")} (the Worker answers 503 until the attach run sets them)`);
  if (dep.problems.length || after.length) throw new Error(`the deploy read back wrong: ${[...dep.problems, ...after].join("; ")}`);
  d.log("read back: the Worker's settings, workers.dev and previews off, its route, and Access");
}

// --- the cleanup job ----------------------------------------------------------------------------

export interface CleanupInput {
  host: string;
  owner: string;
  run: string;
  attempt: string;
  // From the deploy job's outputs only.
  tokenId: string;
  inventory: string;
  deployments: string[];
  // Whether the deploy job reached its real upload (its deployment_real output): the Worker must then be
  // there.
  realDeployed: boolean;
}

// The cleanup, always: the run's token revoked by id, then any token still live with the run's name;
// the account listed again and compared with the deploy job's inventory. The problems, empty when the
// account holds exactly what the run was meant to make.
export async function cleanup(cf: Cf, i: CleanupInput, log: Log): Promise<string[]> {
  const problems: string[] = [];
  const acct = await accountId(cf);
  const runName = tokenName("deploy", i.run, i.attempt);
  if (i.tokenId) {
    await revoke(cf, acct, i.tokenId, "deploy");
    log("the deploy job's token: revoked (or gone already)");
  }
  for (const t of await tokensNamed(cf, acct, runName)) {
    await revoke(cf, acct, t.id, "deploy");
    log(`a token named ${runName} still live: revoked`);
  }
  const left = await tokensNamed(cf, acct, runName);
  if (left.length) problems.push(`${left.length} token(s) named ${runName} are still there after revoking`);
  if (!i.inventory) {
    log("no inventory from the deploy job (it stopped before minting anything): nothing to compare");
    return problems;
  }
  const before = parseInventory(i.inventory);
  const zone = await zoneOf(cf, acct, i.host);
  const after: Inventory = await inventory(cf, acct, zone.id, runName);
  const diff = differences(before, after, { host: i.host, deployments: i.deployments });
  for (const p of diff) log(`FAIL inventory: ${p}`);
  problems.push(...diff.map((p) => `the account differs beyond this run's plan: ${p}`));
  if (!diff.length) log(`the inventory: ${Object.keys(after).length} things, none changed beyond this run's plan`);
  // The read-back again (fix 4: the CNAME's target and proxied flag among it), the Worker required once
  // the run uploaded the real one.
  const project = await cf.get<{ subdomain: string }>(`/accounts/${acct}/pages/projects/${PROJECT}`);
  const again = await protectionProblems(cf, acct, { host: i.host, pages: project.subdomain, owner: i.owner, zone: zone.id, workerMayBeAbsent: !i.realDeployed });
  for (const p of again) log(`FAIL read back: ${p}`);
  problems.push(...again);
  return problems;
}

// --- the command line ---------------------------------------------------------------------------

export async function cli(args: string[]): Promise<number> {
  const cmd = args[0];
  const log: Log = (l) => console.log(l);
  if (cmd === "build") {
    const [, out, web] = args;
    if (!out || !web) throw new Error("build needs the Worker's out folder and the web export folder");
    mkdirSync(out, { recursive: true });
    const bundle = await bundleWorker();
    writeFileSync(join(out, "index.js"), bundle);
    ghOutput("worker_sha256", sha256Hex(new TextEncoder().encode(bundle)));
    console.log("build: the Worker bundle, and its sha256 in this step's outputs");
    if (web !== "-") {
      ghOutput("dist_sha256", treeDigest(readTree(web)));
      console.log("build: the web export's sha256 in this step's outputs");
    }
    return 0;
  }
  if (cmd === "digest") {
    // digest <web export folder>: its digest, for the build job's outputs.
    ghOutput("dist_sha256", treeDigest(readTree(need("SURFACE_DIST_DIR"))));
    console.log("digest: the web export's sha256 in this step's outputs");
    return 0;
  }
  const cf = cloudflare(need("CLOUDFLARE_SETUP_TOKEN"));
  const owner = ownerEmailOf(process.env.SURFACE_OWNER_EMAIL);
  if (cmd === "deploy") {
    const piKey = env("SURFACE_PI_BOX") === "true" ? need("SURFACE_PI_BOX_KEY") : "";
    await deploy(
      cf,
      {
        host: need("SURFACE_HOSTNAME"),
        team: env("SURFACE_TEAM") || undefined,
        owner,
        run: need("GITHUB_RUN_ID"),
        attempt: need("GITHUB_RUN_ATTEMPT"),
        commit: need("GITHUB_SHA"),
        distDir: need("SURFACE_DIST_DIR"),
        bundleFile: need("SURFACE_WORKER_BUNDLE"),
        distSha256: need("SURFACE_DIST_SHA256"),
        workerSha256: need("SURFACE_WORKER_SHA256"),
        keysText: readFileSync(KEYS_FILE, "utf8"),
        wranglerToml: readFileSync(WRANGLER_TOML, "utf8"),
        ...(piKey ? { piBox: { key: piKey, out: need("SURFACE_PI_BOX_OUT") } } : {}),
      },
      { output: ghOutput, log, fetch: (u, i) => fetch(u, i), now: () => Date.now(), wait: (ms) => new Promise((r) => setTimeout(r, ms)) },
    );
    console.log("deploy: done");
    return 0;
  }
  if (cmd === "cleanup") {
    const problems = await cleanup(
      cf,
      {
        host: need("SURFACE_HOSTNAME"),
        owner,
        run: need("GITHUB_RUN_ID"),
        attempt: need("GITHUB_RUN_ATTEMPT"),
        tokenId: env("SURFACE_TOKEN_ID"),
        inventory: env("SURFACE_INVENTORY"),
        deployments: ["SURFACE_DEPLOYMENT_CANARY", "SURFACE_DEPLOYMENT_PREVIEW", "SURFACE_DEPLOYMENT_REAL"].map(env).filter(Boolean),
        realDeployed: !!env("SURFACE_DEPLOYMENT_REAL"),
      },
      log,
    );
    if (problems.length) {
      for (const p of problems) console.error(`cleanup: ${p}`);
      return 1;
    }
    console.log("cleanup: the run's tokens are revoked and the account holds only what the run was meant to make");
    return 0;
  }
  console.error("usage: bun surface/deploy/deploy.ts build <out> <web|-> | bun --no-install surface/deploy/deploy.ts deploy | cleanup");
  return 2;
}

if (import.meta.main) {
  cli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`deploy: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}

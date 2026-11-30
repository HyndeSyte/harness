// The surface's deploy (surface/README.md, Deploy), in jobs of the surface workflow:
//
//   build, build-check  (surface-build and surface-build-check: no Cloudflare credentials, no
//             environment, two runners that share nothing) the app's web export, each from the committed
//             lockfile, each giving its sha256 digest (digest); only surface-build's bytes go up as an
//             artifact. No Worker: npm code runs in these jobs, so nothing from them decides the Worker.
//   deploy    (surface-deploy: the protected environment, this repository's code only, nothing
//             installed) the web export checked against both digests and its content rules; the Worker
//             bundled here from src/index.ts; the account's inventory, before the setup writes
//             anything; the setup and Access read back; one narrow token minted for the hour; the canary
//             (a Pages preview and a Worker of its own, never the live app or script) probed
//             anonymously; the real web build and Worker uploaded, read back, and probed live where they
//             take traffic; the token revoked in a finally.
//   cleanup   (surface-cleanup: always; no artifacts, the deploy job's outputs only) the run's token
//             revoked by the id the deploy job gave, and any other token of the run's name still live;
//             the canary Worker deleted if still there; the account listed again and compared with the
//             deploy job's inventory: any difference beyond what the run was meant to make fails the
//             run, by name; then the read-back again.
//
// Run: bun --no-install surface/deploy/deploy.ts digest | deploy | cleanup
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
import { differences, inventory, parseInventory, type Inventory } from "./inventory";
import {
  accountId,
  deployedProblems,
  env,
  ghOutput,
  hostnameProblem,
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
import {
  canary,
  CANARY_WORKER,
  canaryWorkerDeploy,
  checkedArtifacts,
  classProblems,
  deleteCanaryWorker,
  ensureRoute,
  HEADERS_FILE,
  pagesDeploy,
  readTree,
  sha256Hex,
  treeDigest,
  workerConfig,
  workerDeploy,
} from "./upload";
import { keysOfFile, keysLine } from "../check-keys";
import { seal } from "./box";
import { BOX_KINDS } from "./setup";

export const WRANGLER_TOML = join(import.meta.dir, "..", "worker", "wrangler.toml");
export const WORKER_ENTRY = join(import.meta.dir, "..", "worker", "src", "index.ts");
// The canary's preview branch (never the production one): its alias is canary.<project>.pages.dev.
export const CANARY_BRANCH = "canary";

// --- the Worker's bundle ------------------------------------------------------------------------

// The folder every module of the Worker's bundle must come from: surface/, this checkout's own code.
export const SURFACE_DIR = join(import.meta.dir, "..");

// The Worker as one ES module, bundled by Bun from src/index.ts (the same bundler the workerd suite
// runs it from), in the trusted deploy job itself from its own checkout (held round 3, item 1): no
// artifact or digest from a job that ran npm code decides it. Every import must resolve to a file of
// this repository under surface/ and outside any node_modules folder; anything else (a package, a
// node: or URL import) stops the bundle, so it can't take code from anywhere but this commit.
export async function bundleWorker(): Promise<string> {
  const refused: string[] = [];
  const built = await Bun.build({
    entrypoints: [WORKER_ENTRY],
    target: "browser",
    format: "esm",
    plugins: [
      {
        name: "surface-only",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind === "entry-point-build") return undefined;
            const spec = args.path;
            if (!spec.startsWith(".") && !spec.startsWith("/")) refused.push(spec);
            else {
              const full = resolve(args.importer ? dirname(args.importer) : SURFACE_DIR, spec);
              const rel = relative(SURFACE_DIR, full);
              if (rel.startsWith("..") || /(^|[\\/])node_modules([\\/]|$)/.test(rel)) refused.push(spec);
            }
            return undefined;
          });
        },
      },
    ],
  });
  if (refused.length) throw new Error(`the Worker imports something outside this repository's surface/ code (${[...new Set(refused)].join(", ")}); it is bundled from this commit only`);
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
  // The two clean builds' digests (surface-build's, whose bytes distDir holds, and surface-build-check's).
  distSha256: string;
  distRebuildSha256: string;
  // surface/app/public/_headers, from this job's own checkout.
  headersText: string;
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
  // How often a probe is tried again before the run stops (the canary's, being non-sensitive, on any
  // failure, while Access settles; the real deployment's on no answer or a 5xx).
  canaryRetries?: number;
  polls?: number;
  // The narrow token's client, from its value (the tests give the fake's).
  narrow?: (token: string) => Cf;
  // Hides a value in the job's log (GitHub's add-mask); the tests pass their own.
  mask?: (value: string) => void;
  // The Worker's bundle (the tests give their own; the job bundles src/index.ts itself).
  bundle?: () => Promise<string>;
}

// The trusted job, whole. Nothing is sent to Cloudflare until the web export matches both clean
// builds and passes its content rules, and the Worker is bundled here from this job's own checkout
// (held round 3, items 1 and 2); the account's inventory is taken before the setup's first write (item
// 7); nothing is minted until Access reads back right; nothing real is uploaded until every canary probe
// passed; the run is done only once the real deployment, probed where it takes traffic, passed too
// (item 4); and the narrow token is revoked whatever happened.
export async function deploy(cf: Cf, i: DeployInput, d: DeployDeps): Promise<void> {
  const { dist } = checkedArtifacts(i);
  d.log(`the web export (${dist.size} files): both clean builds agree, these are their bytes, and its content rules hold`);
  const cfg = workerConfig(i.wranglerToml);
  const bundle = await (d.bundle ?? bundleWorker)();
  const missing = classProblems(bundle, cfg);
  if (missing.length) throw new Error(missing.join("; "));
  d.log(`the Worker: bundled here from src/index.ts (sha256 ${sha256Hex(new TextEncoder().encode(bundle))})`);
  const keys = await keysOfFile(i.keysText);
  if (!keys) throw new Error("surface/public-keys.txt is not a key list");
  if (!keys.some((k) => !k.retired)) throw new Error("surface/public-keys.txt holds no active key; add the exporter's surface.pub.entry first");
  // The baseline, before anything is written (reads only: the account, the zone, the inventory).
  const bad = hostnameProblem(i.host);
  if (bad) throw new Error(bad);
  const acct = await accountId(cf);
  const zone = await zoneOf(cf, acct, i.host);
  const runName = tokenName("deploy", i.run, i.attempt);
  const inv = await inventory(cf, acct, zone.id, runName);
  if (Object.keys(inv).some((k) => k.startsWith("token "))) throw new Error(`a token named ${runName} is already there; re-run the whole workflow, not this job`);
  d.output("inventory", JSON.stringify(inv));
  d.log(`the account's inventory, before the setup writes anything: ${Object.keys(inv).length} things, in this job's outputs`);
  const r: SetupResult = await setup(cf, i.host, i.team, i.owner, d.log, { wait: d.wait, polls: d.polls });
  d.output("account_id", r.accountId);
  const want = { host: i.host, pages: r.pages, owner: i.owner, zone: r.zoneId, auds: r.auds };
  const before = await protectionProblems(cf, r.accountId, { ...want, workerMayBeAbsent: true });
  if (before.length) throw new Error(`Access is not as the setup made it; nothing is minted or uploaded: ${before.join("; ")}`);
  d.log("Access read back: the three applications, their policies, the CNAME, the custom domain, the Worker's settings");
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

// Every host a Pages deployment answers on: its own, and each alias it was given, other than the
// production pages.dev host (probed anyway). probesFor refuses any not under the project's name.
export function deploymentHosts(pages: string, dep: { url: string; aliases: string[] }): string[] {
  const out: string[] = [];
  for (const u of [dep.url, ...dep.aliases]) {
    let h: string;
    try {
      h = new URL(u).host;
    } catch {
      throw new Error(`Pages gave a deployment address this can't read (${u})`);
    }
    if (h !== pages && !out.includes(h)) out.push(h);
  }
  return out;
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
  const api = d.apiFetch ?? d.fetch;
  const retries = d.canaryRetries ?? 6;
  // The canary (held round 3, item 3): a Pages preview deployment on its own branch (never the
  // production branch, so the live app is never replaced) and a Worker of its own (never the live
  // script, so the store's class is never dropped and Cloudflare's 10064 never arises).
  const c = canary();
  const preview = await pagesDeploy(narrow, acct, PROJECT, c.files, { branch: CANARY_BRANCH, commit: i.commit, message: "surface canary" }, api);
  d.output("deployment_canary", preview.id);
  const previewHost = `${CANARY_BRANCH}.${r.pages}`;
  d.output("preview_host", previewHost);
  let failed: string[];
  try {
    await canaryWorkerDeploy(narrow, acct, c.worker, a.cfg.compatibilityDate);
    d.log("the canary: a Pages preview (the canary branch) and the canary Worker, workers.dev and previews off; nothing live replaced");
    const probes = probesFor(i.host, r.pages, [previewHost, ...deploymentHosts(r.pages, preview).filter((h) => h !== previewHost)]);
    failed = await probeAll(d.fetch, probes, r.teamDomain, r.auds, [{ url: await workersDevUrl(cf, acct, CANARY_WORKER, "/"), marker: c.marker }], d.log, { retries, wait: d.wait, retryAll: true });
  } finally {
    await deleteCanaryWorker(narrow, acct);
    d.log("the canary Worker: deleted");
  }
  if (failed.length) throw new Error(`the canary was reachable without Access's challenge, or workers.dev off didn't hide it; nothing real is uploaded: ${failed.join("; ")}`);
  d.log("the canary passed: Access challenges every surface host and path, and workers.dev off hides a script (this proves Access and the account's settings, not the real build)");
  // The real uploads: exactly the checked web export, and the Worker bundled here.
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
  // The real deployment, where it takes traffic (held round 3, item 4): the live hosts and paths, the
  // real deployment's own host and every alias Pages gave it, and the real Worker's workers.dev URL.
  const live = probesFor(i.host, r.pages, deploymentHosts(r.pages, real));
  const wrong = await probeAll(d.fetch, live, r.teamDomain, r.auds, [{ url: await workersDevUrl(cf, acct, WORKER, "/snapshot") }], d.log, { retries, wait: d.wait });
  if (wrong.length)
    throw new Error(`the real deployment, live, is not behind Access everywhere; the run fails (the Worker still refuses every request without the owner's or the exporter's verified assertion): ${wrong.join("; ")}`);
  d.log("the real deployment, live: every host and path got Access's challenge, and workers.dev gave error 1042");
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
// the canary Worker deleted if a run died before its finally; the account listed again and compared
// with the deploy job's inventory. The problems, empty when the account holds exactly what the run was
// meant to make.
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
  if (await deleteCanaryWorker(cf, acct)) log(`the canary Worker ${CANARY_WORKER} was still there: deleted`);
  if (!i.inventory) {
    log("no inventory from the deploy job (it stopped before writing anything): nothing to compare");
    return problems;
  }
  const before = parseInventory(i.inventory);
  const zone = await zoneOf(cf, acct, i.host);
  const after: Inventory = await inventory(cf, acct, zone.id, runName);
  let pages = "";
  try {
    pages = (await cf.get<{ subdomain?: string }>(`/accounts/${acct}/pages/projects/${PROJECT}`))?.subdomain ?? "";
  } catch (e) {
    if (!(e instanceof CfError && e.status === 404)) throw e;
  }
  const diff = differences(before, after, { host: i.host, pages, owner: i.owner, deployments: i.deployments });
  for (const p of diff) log(`FAIL inventory: ${p}`);
  problems.push(...diff.map((p) => `the account differs beyond this run's plan: ${p}`));
  if (!diff.length) log(`the inventory: ${Object.keys(after).length} things, none changed beyond this run's plan`);
  if (!pages) {
    problems.push(`the Pages project ${PROJECT} is not there (the setup stopped before making it)`);
    return problems;
  }
  // The read-back again (fix 4: the CNAME's target and proxied flag among it), the Worker required once
  // the run uploaded the real one.
  const again = await protectionProblems(cf, acct, { host: i.host, pages, owner: i.owner, zone: zone.id, workerMayBeAbsent: !i.realDeployed });
  for (const p of again) log(`FAIL read back: ${p}`);
  problems.push(...again);
  return problems;
}

// --- the command line ---------------------------------------------------------------------------

export async function cli(args: string[]): Promise<number> {
  const cmd = args[0];
  const log: Log = (l) => console.log(l);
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
        distSha256: need("SURFACE_DIST_SHA256"),
        distRebuildSha256: need("SURFACE_DIST_REBUILD_SHA256"),
        headersText: readFileSync(HEADERS_FILE, "utf8"),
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
        deployments: ["SURFACE_DEPLOYMENT_CANARY", "SURFACE_DEPLOYMENT_REAL"].map(env).filter(Boolean),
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
  console.error("usage: bun --no-install surface/deploy/deploy.ts digest | deploy | cleanup");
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

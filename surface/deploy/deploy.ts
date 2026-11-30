// The surface's deploy (surface/README.md, Deploy), in jobs of the surface workflow:
//
//   web, web-check  (surface-web and surface-web-check: no Cloudflare credentials, no environment, two
//             runners that share nothing) the web app bundled from source and the vendored packages by
//             this repository's own bundler, and the Worker bundled from src/index.ts (build.ts
//             web-digest), nothing installed; each gives both digests. No artifact: the trusted job builds
//             the same bytes itself and needs them to agree.
//   deploy    (surface-deploy: the protected environment, this repository's code only, nothing
//             installed, Bun with the empty pinned config and --no-macros) the run's own conditions
//             checked (no symbolic link under surface/, no preload, macros off); the web app and the
//             Worker bundled here from this checkout, the web build the reviewed one pinned in
//             surface/app/web.pin.json, both equal to both runners' digests, and its rules; the account's
//             inventory before the setup writes anything; the setup, which only creates or verifies;
//             Access read back; the Access probes as a preflight; one narrow token; then, every run,
//             workers.dev and previews set off and read back on the real script (a first deploy makes it
//             as an inert placeholder first) and its one route; the web build deployed straight to the
//             Pages project's production branch (the answer must say production) and the Worker uploaded
//             with its full metadata, deployed at 100%; read back; the smoke test (smoke.ts), with no
//             credential that can read records. A failure stops the run by name, naming the previous
//             Pages deployment and Worker version the owner may put back with one tap in Cloudflare while
//             Cloudflare still keeps them. Nothing is rolled back, closed or deleted by the run.
//   remove-made (the attach job's always() step) exactly the ids the attach step wrote to its outputs,
//             its own throwaway Service Auth policy (first) and service token, deleted. Nothing else is
//             ever deleted by a run.
//   cleanup   (surface-cleanup: always) deletes nothing: an attach's leftovers reported by id; the
//             account listed again and compared with the deploy job's inventory, every Pages deployment
//             and alias probed for Access's challenge; then the read-back again.
//
// Run: bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy | remove-made | cleanup
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleWorker, buildWeb, readWebPin, runProblems, webSettings, type WebSettings } from "./build";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
import { deploymentHostsOf, differences, inventory, parseInventory, standingProblems, type Inventory } from "./inventory";
import { describeLeftovers, leftovers, parseMade, removeMade } from "./ledger";
import {
  accountId,
  audsOf,
  BOX_KINDS,
  deployedProblems,
  env,
  exporterTokenGuard,
  ghOutput,
  hostnameProblem,
  KEYS_FILE,
  mask,
  mint,
  need,
  ownerEmailOf,
  PROJECT,
  protectionProblems,
  revoke,
  ROUTE_PATTERNS,
  setup,
  tokenName,
  WORKER,
  zoneOf,
  type Log,
  type SetupResult,
} from "./setup";
import { probeAll, probesFor, smoke } from "./smoke";
import {
  afterUploadProblems,
  checkedWeb,
  classProblems,
  ensureRoute,
  HEADERS_FILE,
  initialMigration,
  liveProduction,
  liveWorker,
  migrationProblem,
  moduleBytes,
  pagesDeploy,
  pagesLive,
  placeholderDeploy,
  runTag,
  scriptOff,
  sha256Hex,
  uploadWorker,
  workerConfig,
  type Kept,
} from "./upload";
import { keysOfFile, keysLine } from "../check-keys";
import { seal } from "./box";

export const WRANGLER_TOML = join(import.meta.dir, "..", "worker", "wrangler.toml");
export { bundleWorker };

// --- the deploy job -----------------------------------------------------------------------------

export interface DeployInput {
  host: string;
  team?: string;
  owner: string;
  run: string;
  attempt: string;
  commit: string;
  // The web app's digest as each of the two build runners made it for this commit.
  runnerDigests: string[];
  // The Worker module's sha256 as each of the two build runners bundled it (review round 2 of pull
  // request 98, item 5): the bytes the uploader sends must have exactly this digest.
  workerDigests: string[];
  // The web app's public settings (the key list's line, the talk link).
  web: WebSettings;
  // The reviewed web build's sha256 (surface/app/web.pin.json): the deploy refuses any other bytes.
  webPin: string;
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
  // How often a probe is tried again before the run stops (the preflight's on any failure, while Access
  // settles; the smoke test's on no answer or a 5xx).
  retries?: number;
  polls?: number;
  // The narrow token's client, from its value (the tests give the fake's).
  narrow?: (token: string) => Cf;
  // Hides a value in the job's log (GitHub's add-mask); the tests pass their own.
  mask?: (value: string) => void;
  // The two bundles (the tests may give their own; the job bundles from its checkout).
  bundle?: () => Promise<string>;
  webBuild?: (s: WebSettings) => Promise<Map<string, Uint8Array>>;
  // The run's own conditions (build.ts runProblems); the tests check them in their own file.
  runCheck?: () => string[];
}

// The trusted job, whole. Nothing is sent to Cloudflare until the run's own conditions hold, the web
// app built here is the reviewed one pinned in the repository, equals both build runners' and passes its
// rules, and the Worker bundled from this checkout has the runners' digest; the inventory is taken before
// the setup's first write; nothing is uploaded until Access reads back right and the preflight probes
// pass. Then the deploy goes straight to production, and the smoke test decides the run.
export async function deploy(cf: Cf, i: DeployInput, d: DeployDeps): Promise<void> {
  const cond = (d.runCheck ?? (() => runProblems()))();
  if (cond.length) throw new Error(`the run's own conditions fail; nothing is built or sent: ${cond.join("; ")}`);
  const web = checkedWeb(await (d.webBuild ?? buildWeb)(i.web), { runnerDigests: i.runnerDigests, headersText: i.headersText, pinned: i.webPin });
  d.log(`the web app (${web.size} files): bundled here from source and the vendored packages, the reviewed bytes pinned in surface/app/web.pin.json, the same as both build runners', and its rules hold`);
  const cfg = workerConfig(i.wranglerToml);
  initialMigration(cfg);
  const bundle = await (d.bundle ?? (() => bundleWorker()))();
  const missing = classProblems(bundle, cfg);
  if (missing.length) throw new Error(missing.join("; "));
  // The exact bytes the uploader will send, their digest equal to both build runners'.
  if (i.workerDigests.length < 2 || i.workerDigests.some((x) => x !== i.workerDigests[0])) throw new Error("the Worker needs the same digest from the two build runners; nothing uploaded");
  const bytes = moduleBytes(bundle, i.workerDigests[0]);
  d.log(`the Worker: bundled here from src/index.ts, sha256 ${sha256Hex(bytes)}, the same as both build runners'; these exact bytes are the ones sent`);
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
  const left = await leftovers(cf, acct);
  if (left.length) d.log(`an attach's leftovers are there (reported only, never deleted by a run): ${describeLeftovers(left)}`);
  // Review round 2 of pull request 101, item 5: the exporter's service token read again, every run,
  // before any write; a rotation grace period running, or a state that can't be read, stops it by name.
  d.log(await exporterTokenGuard(cf, acct, d.now()));
  // Review round 1 of pull request 101, item 6: what is live, recorded before any write (the setup's
  // first included): the canonical Pages deployment and the Worker's deployed version. Every failure
  // from here on names them, or says plainly that a Worker rollback is not possible.
  const kept: Kept & { first: boolean } = { pages: await liveProduction(cf, acct, PROJECT), worker: await liveWorker(cf, acct, WORKER), first: false };
  kept.first = !kept.worker.exists;
  d.output("kept_pages", kept.pages ?? "");
  d.output("kept_worker", kept.worker.version ?? "");
  d.log(`live before any write: Pages ${kept.pages ?? "(no production deployment yet)"}, the Worker's version ${kept.worker.version ?? "(none: a first deploy)"}, its migration tag ${kept.worker.tag ?? "(none)"}`);
  try {
    await deployed(cf, i, d, { web, bytes, workerSha: i.workerDigests[0], cfg, keys: keysLine(keys), acct });
  } catch (e) {
    const problem = e instanceof Error ? e.message : String(e);
    let live: { pages: string | null; worker: string | null; tag: string | null } | string;
    try {
      const w = await liveWorker(cf, acct, WORKER);
      live = { pages: await liveProduction(cf, acct, PROJECT), worker: w.version, tag: w.tag };
    } catch (x) {
      live = x instanceof Error ? x.message : String(x);
    }
    const message = failedDeployMessage([problem], rollbackTargets(kept, typeof live === "string" ? undefined : live.tag), live);
    d.log(`FAIL ${message}`);
    throw new Error(message);
  }
}

type Built = { web: Map<string, Uint8Array>; bytes: Uint8Array; workerSha: string; cfg: ReturnType<typeof workerConfig>; keys: string; acct: string };

async function deployed(cf: Cf, i: DeployInput, d: DeployDeps, x: Built): Promise<void> {
  const r: SetupResult = await setup(cf, i.host, i.team, i.owner, d.log, { wait: d.wait, polls: d.polls, record: (c) => d.log(`made: ${c.kind} ${c.name} (${c.id})`) });
  d.output("account_id", r.accountId);
  const retries = d.retries ?? 6;
  const before = await protectionProblems(cf, r.accountId, { host: i.host, pages: r.pages, owner: i.owner, zone: r.zoneId, auds: r.auds, workerMayBeAbsent: true, workerFlagsSetNext: true });
  if (before.length) throw new Error(`Access is not as the setup made it; nothing is minted or uploaded: ${before.join("; ")}`);
  d.log("Access read back: the four applications, their policies and coverage, the CNAME, the custom domain, the Worker's settings");
  // The Access probes as a preflight, before any upload: any failure stops the run here.
  const wildcard = `preflight-${randomBytes(4).toString("hex")}.${r.pages}`;
  const pre = await probeAll(d.fetch, probesFor(i.host, r.pages, [wildcard]), r.teamDomain, r.auds, d.log, { retries, wait: d.wait, retryAll: true });
  if (pre.length) throw new Error(`the preflight probes failed; nothing is uploaded: ${pre.join("; ")}`);
  d.log("the preflight: every surface host and path and a fresh preview host got Access's challenge");
  const token = await mint(cf, "deploy", r.accountId, r.zoneId, d.now(), i.run, i.attempt);
  (d.mask ?? mask)(token.value);
  d.output("token_id", token.id);
  d.log(`the narrow token ${token.name}: minted until ${token.expires}`);
  try {
    const narrow = (d.narrow ?? ((t: string) => cloudflare(t, d.apiFetch ?? d.fetch)))(token.value);
    await uploads(narrow, cf, r, i, d, { ...x, retries });
  } finally {
    await revoke(cf, r.accountId, token.id, "deploy");
    d.log("the narrow token: revoked");
  }
  if (i.piBox) {
    const t = await mint(cf, "pi", r.accountId, null, d.now(), i.run, i.attempt);
    // Handed to the Pi (it expires on its own after 15 minutes; the attach revokes it).
    (d.mask ?? mask)(t.value);
    const payload = JSON.stringify({ v: 3, kind: BOX_KINDS.pi, token: t.value, token_id: t.id, token_name: t.name, expires: t.expires, account_id: r.accountId, host: i.host });
    writeFileSync(i.piBox.out, JSON.stringify(seal(i.piBox.key, payload)) + "\n");
    d.log(`a token for the Pi's publisher step (Access service tokens only), sealed to SURFACE_PI_BOX_KEY, until ${t.expires}`);
  }
}

// What a failed deploy names for the owner to put back (item 4; review round 1 of pull request 101,
// item 6): the Pages deployment and the Worker version that were live before any write, by id, each one
// tap in Cloudflare's dashboard while Cloudflare still keeps them; or, when there was none, that there is
// nothing to go back to. A Worker rollback is not possible on a first deploy (no earlier version), nor
// across a Durable Object migration (the live migration tag, liveTag, differs from the kept version's):
// the message says so plainly.
export function rollbackTargets(kept: Kept & { first?: boolean }, liveTag?: string | null): string[] {
  const out: string[] = [];
  out.push(kept.pages ? `the Pages project ${PROJECT}'s deployment ${kept.pages} (Deployments, "Rollback to this deployment")` : `Pages: nothing to go back to (no earlier production deployment)`);
  if (kept.first || !kept.worker.exists || !kept.worker.version) out.push(`the Worker: nothing to go back to, a Worker rollback is not possible (this was its first deploy)`);
  else if (liveTag !== undefined && (liveTag ?? null) !== (kept.worker.tag ?? null))
    out.push(
      `the Worker: a rollback to its version ${kept.worker.version} is not possible (a Durable Object migration lies between it, tag ${kept.worker.tag ?? "none"}, and what is live, tag ${liveTag ?? "none"}; Cloudflare refuses a rollback across a migration)`,
    );
  else out.push(`the Worker ${WORKER}'s version ${kept.worker.version} (Deployments, deploy that version)`);
  return out;
}

// The failed deploy's message: what failed, what is live now (read again), and what can be put back.
export function failedDeployMessage(problems: string[], back: string[], live: { pages: string | null; worker: string | null } | string): string {
  const now =
    typeof live === "string"
      ? `what is live now could not be read (${live})`
      : `live now: Pages production deployment ${live.pages ?? "(none)"}, the Worker ${WORKER} at version ${live.worker ?? "(none)"}`;
  return (
    `the deploy failed and stopped; nothing was rolled back, closed or deleted: ${problems.join("; ")}. ${now}. ` +
    `The previous ones may be put back with one tap each in Cloudflare's dashboard while Cloudflare still keeps them: ${back.join("; ")}. ` +
    `The records stay safe meanwhile: the Worker checks Access's signed assertion on every data route.`
  );
}

async function uploads(narrow: Cf, cf: Cf, r: SetupResult, i: DeployInput, d: DeployDeps, a: Built & { retries: number }): Promise<void> {
  const acct = r.accountId;
  const pattern = `${i.host}${ROUTE_PATTERNS[0]}`;
  const api = d.apiFetch ?? d.fetch;
  const tag = runTag(i.run, i.attempt);
  // The real Worker. Every run, before the upload: workers.dev and previews set off and read back, no
  // other host serving it, its one route. On a first deploy the script is made first as the inert
  // placeholder (the store's initial migration goes with it).
  const was = await liveWorker(cf, acct, WORKER);
  const migration = migrationProblem(a.cfg, was);
  if (migration) throw new Error(migration);
  if (!was.exists) {
    await placeholderDeploy(narrow, acct, WORKER, a.cfg);
    d.log(`a first deploy: the Worker ${WORKER} made as the inert placeholder (503 to everything, the store's initial migration)`);
  }
  await scriptOff(narrow, acct, r.zoneId, WORKER, pattern);
  d.log(`the Worker ${WORKER}: workers.dev and previews set off and read back, no custom domain or other route serving it`);
  const route = await ensureRoute(narrow, r.zoneId, pattern, WORKER);
  if (route.made) d.log(`made: worker route ${pattern} (${route.id})`);
  // The script as it is now (the placeholder on a first deploy), for the upload's own checks.
  const now = await liveWorker(cf, acct, WORKER);
  const plain = { SNAPSHOT_PUBLIC_KEYS: a.keys, ACCESS_TEAM_DOMAIN: r.teamDomain, ACCESS_AUD: r.aud, ATTACH_AUD: r.auds.attach, APP_ORIGIN: `https://${i.host}` };
  let problems: string[] = [];
  try {
    const real = await pagesDeploy(narrow, acct, PROJECT, a.web, { commit: i.commit, message: `surface ${i.commit.slice(0, 12)} ${tag}` }, api);
    d.output("deployment_real", real.id);
    d.log(`the web build: Pages production deployment ${real.id}`);
    // Item 3: its latest stage success and the project's canonical production deployment this one.
    await pagesLive(narrow, acct, PROJECT, real.id, { wait: d.wait, polls: d.polls });
    d.log(`the web build: deployment ${real.id}'s latest stage reports success and it is the project's canonical production deployment`);
    await uploadWorker(narrow, acct, WORKER, a.bytes, a.workerSha, a.cfg, plain, { OWNER_EMAIL: i.owner }, now);
    const after = await liveWorker(cf, acct, WORKER);
    d.output("worker_version", after.version ?? "");
    d.log(`the Worker: uploaded with every binding kept, live at 100% as version ${after.version ?? "(unread)"} (OWNER_EMAIL set with it, not shown)`);
    // Read back what was deployed, the migration tag and the store's namespace, and Access again.
    const dep = await deployedProblems(cf, acct, { keys: a.keys, team: r.teamDomain, aud: r.aud, attachAud: r.auds.attach, origin: `https://${i.host}` });
    if (dep.missingSecrets.length) d.log(`not set yet: ${dep.missingSecrets.join(", ")} (the Worker answers 503 until the attach run sets them)`);
    problems = [
      ...dep.problems,
      ...(dep.missingSecrets.includes("OWNER_EMAIL") ? ["the Worker's OWNER_EMAIL did not read back set"] : []),
      ...afterUploadProblems(a.cfg, now, after),
    ];
    if (!problems.length) {
      d.log("read back: the Worker's settings, its version, migration tag and store namespace");
      problems = await smoke(cf, { host: i.host, owner: i.owner, deployment: real.id }, d.fetch, d.log, { retries: a.retries, wait: d.wait });
    }
  } catch (e) {
    problems.push(`the deploy stopped: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!problems.length) {
    d.log("the smoke test passed: every host and alias got Access's challenge, the data routes refused anonymous and wrong-audience requests, the app's page loads, and workers.dev and every version URL are off");
    return;
  }
  // The caller (deploy) names what was live before any write.
  throw new Error(problems.join("; "));
}

// --- the always() step: what this attach attempt made, by its exact ids ------------------------------

// The attach job's last step, run whatever happened: exactly the ids the attempt's own step wrote to its
// outputs as each create returned (parseMade: only its throwaway Service Auth policy and service token),
// deleted by id (removeMade: the policy taken off the attach application and deleted before its token,
// each only when it is named for this attempt). Nothing is searched for.
export async function removeMadeStep(cf: Cf, made: string, run: string, attempt: string, log: Log): Promise<string[]> {
  const list = parseMade(made);
  if (!list.length) {
    log("the attempt's step made nothing not meant to last, or deleted it already");
    return [];
  }
  return removeMade(cf, await accountId(cf), list, run, attempt, log);
}

// --- the cleanup job ----------------------------------------------------------------------------

export interface CleanupInput {
  host: string;
  owner: string;
  run: string;
  attempt: string;
  inventory: string;
  deployments: string[];
  // Whether the deploy job reached its real upload (its deployment_real output): the Worker must then be
  // there.
  realDeployed: boolean;
  // Whether the deploy job passed.
  deployPassed: boolean;
}

const RUN_TAG = (run: string) => {
  if (!/^\d+$/.test(run)) throw new Error("the run id must be a number");
  return new RegExp(`(^| )surface-run-${run}-\\d+( |$)`);
};

// The production deployments this run made on the production branch: never deleted; named, so a failed
// one is known residue (Access covers its hosts).
async function runProductionDeployments(cf: Cf, acct: string, run: string): Promise<string[]> {
  const tag = RUN_TAG(run);
  try {
    return (await cf.list<{ id: string; environment?: string; deployment_trigger?: { metadata?: { branch?: string; commit_message?: string } } }>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments`, 25))
      .filter((dep) => tag.test(String(dep.deployment_trigger?.metadata?.commit_message ?? "")))
      .map((dep) => dep.id);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return [];
    throw e;
  }
}

// The cleanup, always, after the deploy job: it deletes nothing. An attach's leftovers, any run's,
// reported by id (only reported: the owner may delete them by hand); the account listed again and
// compared with the deploy job's inventory, what the plan requires of it checked, and every Pages
// deployment's hosts probed for Access's challenge. The problems, empty when the account holds exactly
// what the run was meant to make.
export async function cleanup(cf: Cf, i: CleanupInput, log: Log, o: { fetch?: Fetch; wait?: (ms: number) => Promise<void>; retries?: number } = {}): Promise<string[]> {
  const problems: string[] = [];
  const acct = await accountId(cf);
  const runName = tokenName("deploy", i.run, i.attempt);
  let zoneId = "";
  try {
    zoneId = (await zoneOf(cf, acct, i.host)).id;
  } catch (e) {
    problems.push(`the zone could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
  for (const l of await leftovers(cf, acct)) log(`reported, not deleted: an attach's leftover ${l.kind} ${l.name} (${l.id}); it expired with its 35 minutes, and may be deleted by hand in Cloudflare`);
  const ownProduction = await runProductionDeployments(cf, acct, i.run);
  if (!i.deployPassed) for (const id of ownProduction) log(`left by this failed run, as named residue under Access (a production-branch deployment is never deleted): pages deployment ${id}`);
  if (!i.inventory) {
    log("no inventory from the deploy job (it stopped before writing anything): nothing to compare");
    return problems;
  }
  const before = parseInventory(i.inventory);
  const after: Inventory = await inventory(cf, acct, zoneId, runName);
  let pages = "";
  try {
    pages = (await cf.get<{ subdomain?: string }>(`/accounts/${acct}/pages/projects/${PROJECT}`))?.subdomain ?? "";
  } catch (e) {
    if (!(e instanceof CfError && e.status === 404)) throw e;
  }
  const plan = { host: i.host, pages, owner: i.owner, deployments: [...new Set([...i.deployments, ...ownProduction])] };
  const diff = [...differences(before, after, plan), ...standingProblems(after, plan)];
  for (const p of diff) log(`FAIL inventory: ${p}`);
  problems.push(...diff.map((p) => `the account differs beyond this run's plan: ${p}`));
  if (!diff.length) log(`the inventory: ${Object.keys(after).length} things, none changed beyond this run's plan`);
  if (!pages) {
    problems.push(`the Pages project ${PROJECT} is not there (the setup stopped before making it)`);
    return problems;
  }
  // Item 1d: every Pages deployment, old ones included, and each alias, must challenge an anonymous
  // request (the pages.dev application covers them all).
  if (o.fetch) {
    const team = await cf.get<{ auth_domain?: string }>(`/accounts/${acct}/access/organizations`).then((x) => `https://${String(x?.auth_domain ?? "")}`);
    const auds = await audsOf(cf, acct);
    const hosts = [...new Set(deploymentHostsOf(after).flatMap((x) => x.hosts))].filter((h) => h !== pages && h.endsWith(`.${pages}`));
    const bad = await probeAll(o.fetch, probesFor(i.host, pages, hosts), team, auds, log, { retries: o.retries ?? 3, wait: o.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms))) });
    problems.push(...bad.map((b) => `a Pages deployment's host is not behind Access: ${b}`));
  }
  // The read-back again (fix 4: the CNAME's target and proxied flag among it), the Worker and its route
  // required once the run uploaded the real one.
  const again = await protectionProblems(cf, acct, { host: i.host, pages, owner: i.owner, zone: zoneId, workerMayBeAbsent: !i.realDeployed });
  for (const p of again) log(`FAIL read back: ${p}`);
  problems.push(...again);
  return problems;
}

// --- the command line ---------------------------------------------------------------------------

export async function cli(args: string[]): Promise<number> {
  const cmd = args[0];
  const log: Log = (l) => console.log(l);
  const cf = cloudflare(need("CLOUDFLARE_SETUP_TOKEN"));
  const fetchFn: Fetch = (u, i) => fetch(u, i);
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  if (cmd === "deploy") {
    const owner = ownerEmailOf(process.env.SURFACE_OWNER_EMAIL);
    const pin = readWebPin();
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
        runnerDigests: [need("SURFACE_WEB_SHA256"), need("SURFACE_WEB_CHECK_SHA256")],
        workerDigests: [need("SURFACE_WORKER_SHA256"), need("SURFACE_WORKER_CHECK_SHA256")],
        web: await webSettings(pin),
        webPin: pin.sha256,
        headersText: readFileSync(HEADERS_FILE, "utf8"),
        keysText: readFileSync(KEYS_FILE, "utf8"),
        wranglerToml: readFileSync(WRANGLER_TOML, "utf8"),
        ...(piKey ? { piBox: { key: piKey, out: need("SURFACE_PI_BOX_OUT") } } : {}),
      },
      {
        output: ghOutput,
        log,
        fetch: fetchFn,
        now: () => Date.now(),
        wait,
      },
    );
    console.log("deploy: done");
    return 0;
  }
  if (cmd === "remove-made") {
    const problems = await removeMadeStep(cf, env("SURFACE_MADE"), need("GITHUB_RUN_ID"), need("GITHUB_RUN_ATTEMPT"), log);
    if (problems.length) {
      for (const p of problems) console.error(`remove-made: ${p}`);
      return 1;
    }
    console.log("remove-made: everything this attempt made and didn't mean to last is gone");
    return 0;
  }
  if (cmd === "cleanup") {
    const problems = await cleanup(
      cf,
      {
        host: need("SURFACE_HOSTNAME"),
        owner: ownerEmailOf(process.env.SURFACE_OWNER_EMAIL),
        run: need("GITHUB_RUN_ID"),
        attempt: need("GITHUB_RUN_ATTEMPT"),
        inventory: env("SURFACE_INVENTORY"),
        deployments: ["SURFACE_DEPLOYMENT_REAL"].map(env).filter(Boolean),
        realDeployed: !!env("SURFACE_DEPLOYMENT_REAL"),
        deployPassed: env("DEPLOY_RESULT") === "success",
      },
      log,
      { fetch: fetchFn, wait },
    );
    if (problems.length) {
      for (const p of problems) console.error(`cleanup: ${p}`);
      return 1;
    }
    console.log("cleanup: the account holds only what the run was meant to make");
    return 0;
  }
  console.error("usage: bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy | remove-made | cleanup");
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

// The surface's deploy (surface/README.md, Deploy), in jobs of the surface workflow:
//
//   web, web-check  (surface-web and surface-web-check: no Cloudflare credentials, no environment, two
//             runners that share nothing) the web app bundled from source and the vendored packages by
//             this repository's own bundler (build.ts web-digest), nothing installed; each gives its
//             digest. No artifact: the trusted job builds the same bytes itself and needs them to agree.
//   deploy    (surface-deploy: the protected environment, this repository's code only, nothing
//             installed, Bun with the empty pinned config and --no-macros) the run's own conditions
//             checked (no symbolic link under surface/, no preload, macros off); the web app and the
//             Worker bundled here from this checkout, the web build the reviewed one pinned in
//             surface/app/web.pin.json, equal to both runners' digests, and its rules; the account's
//             inventory before the setup writes anything; the setup, which only creates or verifies (an
//             existing Access object that differs stops it, named, nothing changed); the live self-test
//             until it has passed on this account for this deploy code; Access read back; the full probe
//             set as a preflight; one narrow token; the canary (a Pages preview deleted by the id its
//             creation returned, and a Worker of this run's and attempt's own name); what is live kept
//             (the production deployment, the Worker's version, its migration tag and store namespace);
//             the real uploads (no migration but a first deploy's initial one), read back and probed
//             where they take traffic. On any failed probe, read-back or upload after them the deploy
//             stops and fails by name: what failed, which deployment and Worker version are live, and the
//             previous good Pages deployment and Worker version (both ids), each put back with one tap in
//             Cloudflare's dashboard. Nothing is rolled back, closed or restored by the run (review round 1
//             of pull request 98, item 1): the records stay safe because the Worker checks Access's signed
//             assertion on every data route. The token is revoked in a finally.
//   cleanup   (surface-cleanup: always) the run's token revoked; the objects this run created, found by
//             reading Cloudflare back for the run's own name prefix and run id, deleted (never the
//             production script, the production Pages project or the custom-host and pages.dev Access
//             applications, and never a deployment on the production branch); the account listed again
//             and compared with the deploy job's inventory, every Pages deployment and alias probed for
//             Access's challenge; then the read-back again.
//
// Run: bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy | cleanup
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleWorker, buildWeb, readWebPin, runProblems, webSettings, type WebSettings } from "./build";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
import { deploymentHostsOf, differences, inventory, parseInventory, standingProblems, type Inventory } from "./inventory";
import {
  accountId,
  APP_NAME,
  audsOf,
  deployedProblems,
  env,
  ghOutput,
  hostnameProblem,
  KEYS_FILE,
  mask,
  mint,
  need,
  ownerEmailOf,
  PAGES_APP,
  PROJECT,
  protectionProblems,
  putSecret,
  revoke,
  ROUTE_PATTERNS,
  setup,
  tokenName,
  WORKER,
  zoneOf,
  type Created,
  type Log,
  type SetupResult,
} from "./setup";
import { probeAll, probesFor, probeSet, workersDevGate } from "./smoke";
import {
  afterUploadProblems,
  canary,
  canaryName,
  canaryNameFree,
  canaryWorkerDeploy,
  CANARY_PATTERN,
  checkedWeb,
  classProblems,
  deleteCanaryWorker,
  deletePreviewDeployment,
  deploymentGone,
  ensureRoute,
  HEADERS_FILE,
  initialMigration,
  liveProduction,
  liveWorker,
  migrationProblem,
  pagesDeploy,
  runTag,
  sha256Hex,
  workerConfig,
  workerDeploy,
  type Kept,
} from "./upload";
import { liveSelfTest, selfTestRecord } from "./selftest";
import { keysOfFile, keysLine } from "../check-keys";
import { seal } from "./box";
import { BOX_KINDS } from "./setup";

export const WRANGLER_TOML = join(import.meta.dir, "..", "worker", "wrangler.toml");
// The canary's preview branch (never the production one): its alias is canary.<project>.pages.dev.
export const CANARY_BRANCH = "canary";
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
  // The web app's public settings (the key list's line, the talk link).
  web: WebSettings;
  // The reviewed web build's sha256 (surface/app/web.pin.json): the deploy refuses any other bytes.
  webPin: string;
  // surface/app/public/_headers, from this job's own checkout.
  headersText: string;
  // The deploy code's hash (deployCodeHash; the tests may give one): the live self-test's record names it.
  codeHash?: string;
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
  // The two bundles (the tests may give their own; the job bundles from its checkout).
  bundle?: () => Promise<string>;
  webBuild?: (s: WebSettings) => Promise<Map<string, Uint8Array>>;
  // The run's own conditions (build.ts runProblems); the tests check them in their own file.
  runCheck?: () => string[];
}

// The deploy code's own hash (item 6): the sha256 of every deploy source file the trusted job runs, by
// name, so the live self-test's record is for exactly this code.
export const DEPLOY_SOURCES = ["blake3.ts", "box.ts", "build.ts", "cloudflare.ts", "deploy.ts", "inventory.ts", "selftest.ts", "setup.ts", "smoke.ts", "upload.ts", "pinned.bunfig.toml"] as const;
export function deployCodeHash(dir = import.meta.dir): string {
  return sha256Hex(DEPLOY_SOURCES.map((f) => `${sha256Hex(readFileSync(join(dir, f)))}  ${f}\n`).join(""));
}

// The trusted job, whole. Nothing is sent to Cloudflare until the run's own conditions hold, the web
// app built here is the reviewed one pinned in the repository, equals both build runners' and passes its
// rules, and the Worker is bundled from this checkout; the inventory is taken before the setup's first
// write; nothing real is uploaded until the live self-test has passed on this account for this deploy
// code, Access reads back right, the preflight probes pass and the canary passes; the real uploads are
// read back and probed live, and a failure there stops the run by name (nothing rolled back, closed or
// restored); the narrow token is revoked whatever happened.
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
  await deployed(cf, i, d, { web, bundle, cfg, keys: keysLine(keys), acct });
}

// Each object a run makes is named in the log as it is made. The cleanup finds what this run made by
// reading Cloudflare back for the run's own names (review round 1 of pull request 98, item 2), never from
// a record the run kept.
const logMade = (log: Log) => (c: Created) => log(`made: ${c.kind} ${c.name} (${c.id})${c.lasting ? "" : ", not meant to last"}`);

async function deployed(cf: Cf, i: DeployInput, d: DeployDeps, x: { web: Map<string, Uint8Array>; bundle: string; cfg: ReturnType<typeof workerConfig>; keys: string; acct: string }): Promise<void> {
  const { acct } = x;
  const record = logMade(d.log);
  const r: SetupResult = await setup(cf, i.host, i.team, i.owner, d.log, { wait: d.wait, polls: d.polls, record });
  d.output("account_id", r.accountId);
  const retries = d.canaryRetries ?? 6;
  const before = await protectionProblems(cf, r.accountId, { host: i.host, pages: r.pages, owner: i.owner, zone: r.zoneId, auds: r.auds, workerMayBeAbsent: true });
  if (before.length) throw new Error(`Access is not as the setup made it; nothing is minted or uploaded: ${before.join("; ")}`);
  d.log("Access read back: the four applications, their policies and coverage, the CNAME, the custom domain, the Worker's settings");
  // Item 9 (review round 2, item 6): the live self-test, before any real upload, until it has passed on
  // this account for this deploy code.
  const codeHash = i.codeHash ?? deployCodeHash();
  const recorded = await selfTestRecord(cf, acct, codeHash);
  if (recorded) d.log(`the live self-test: passed on this account for this deploy code before (${recorded})`);
  else {
    d.log(`the live self-test: not passed on this account for this deploy code (${codeHash.slice(0, 12)}) yet; running it on throwaway names before anything real is uploaded`);
    await liveSelfTest(cf, {
      acct,
      zone: r.zoneId,
      host: i.host,
      pages: r.pages,
      team: r.teamDomain,
      auds: r.auds,
      idp: r.idp,
      run: i.run,
      attempt: i.attempt,
      commit: i.commit,
      codeHash,
      compatibilityDate: x.cfg.compatibilityDate,
      fetch: d.fetch,
      apiFetch: d.apiFetch ?? d.fetch,
      wait: d.wait,
      retries,
      record,
      log: d.log,
      now: d.now,
    });
  }
  // Item 1b: the full probe set as a preflight, before any upload: any failure stops the run here.
  const canaryWorker = canaryName(i.run, i.attempt);
  const liveBefore = await liveWorker(cf, acct, WORKER);
  const pre = await probeSet(cf, r, d.fetch, d.log, {
    wait: d.wait,
    retries,
    retryAll: true,
    scripts: [
      { name: WORKER, absentOk: !liveBefore.exists, version: liveBefore.version },
      { name: canaryWorker, absentOk: true },
    ],
  });
  if (pre.length) throw new Error(`the preflight probes failed; nothing is uploaded: ${pre.join("; ")}`);
  d.log("the preflight: every surface host and path, a fresh preview host and the canary alias got Access's challenge; workers.dev, previews and the live version's own URL are off");
  const token = await mint(cf, "deploy", r.accountId, r.zoneId, d.now(), i.run, i.attempt);
  record({ kind: "token", id: token.id, name: token.name, lasting: false });
  (d.mask ?? mask)(token.value);
  d.output("token_id", token.id);
  d.log(`the narrow token ${token.name}: minted until ${token.expires}`);
  try {
    const narrow = (d.narrow ?? ((t: string) => cloudflare(t, d.apiFetch ?? d.fetch)))(token.value);
    await uploads(narrow, cf, r, i, d, { web: x.web, bundle: x.bundle, cfg: x.cfg, keys: x.keys, canaryWorker, record, retries });
  } finally {
    await revoke(cf, r.accountId, token.id, "deploy");
    d.log("the narrow token: revoked");
  }
  if (i.piBox) {
    const t = await mint(cf, "pi", r.accountId, null, d.now(), i.run, i.attempt);
    record({ kind: "token", id: t.id, name: t.name, lasting: false });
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

// The failed deploy's message (review round 1 of pull request 98, item 1): what failed, what is live now
// (read again: an upload that stopped may still have changed either), and the previous good Pages
// deployment and Worker version by id, each put back with one tap in Cloudflare's dashboard. Nothing is
// put back by the run.
export function failedDeployMessage(problems: string[], kept: Kept, live: { pages: string | null; worker: string | null } | string): string {
  const now =
    typeof live === "string"
      ? `what is live now could not be read (${live})`
      : `live now: Pages production deployment ${live.pages ?? "(none)"}, the Worker ${WORKER} at version ${live.worker ?? "(none)"}`;
  const back = [
    kept.pages ? `Pages project ${PROJECT}, deployment ${kept.pages} (Rollback to this deployment)` : `Pages: no earlier production deployment (a first deploy; nothing to put back)`,
    kept.worker.version ? `Worker ${WORKER}, version ${kept.worker.version} (Deployments, deploy that version)` : `the Worker: no earlier version (a first deploy; nothing to put back)`,
  ];
  return (
    `the real deployment failed and the deploy stopped; nothing was rolled back, closed or deleted: ${problems.join("; ")}. ` +
    `${now}. The previous good ones, each one tap in Cloudflare's dashboard: ${back.join("; ")}. ` +
    `The records stay safe meanwhile: the Worker checks Access's signed assertion on every data route.`
  );
}

async function uploads(
  narrow: Cf,
  cf: Cf,
  r: SetupResult,
  i: DeployInput,
  d: DeployDeps,
  a: { web: Map<string, Uint8Array>; bundle: string; cfg: ReturnType<typeof workerConfig>; keys: string; canaryWorker: string; record: (c: Created) => void; retries: number },
): Promise<void> {
  const acct = r.accountId;
  const pattern = `${i.host}${ROUTE_PATTERNS[0]}`;
  const api = d.apiFetch ?? d.fetch;
  const tag = runTag(i.run, i.attempt);
  // The canary (held round 3, item 3; review round 1 of pull request 97, items 1d and 7): a Pages
  // preview deployment on its own branch, its commit message carrying the run's tag, probed at its own
  // host and the canary alias and deleted by the id its creation returned in a finally; and a Worker of
  // its own run's and attempt's name, deleted by that name in a finally. Whatever is left, the cleanup
  // finds by the run's own names.
  const c = canary();
  // The canary's name is this attempt's alone: a script already there under it is residue, never ours.
  await canaryNameFree(narrow, acct, a.canaryWorker);
  d.output("canary_worker", a.canaryWorker);
  let preview: Awaited<ReturnType<typeof pagesDeploy>> | null = null;
  let failed: string[] = [];
  const residue: string[] = [];
  try {
    preview = await pagesDeploy(narrow, acct, PROJECT, c.files, { branch: CANARY_BRANCH, commit: i.commit, message: `surface canary ${tag}` }, api);
    a.record({ kind: "pages deployment", id: preview.id, name: `the canary preview ${preview.id}`, lasting: false });
    d.output("deployment_canary", preview.id);
    const answered = await canaryWorkerDeploy(narrow, acct, a.canaryWorker, c.worker, a.cfg.compatibilityDate, tag);
    a.record({ kind: "worker script", id: a.canaryWorker, name: a.canaryWorker, lasting: false });
    d.log(`the canary: a Pages preview (the canary branch) and the Worker ${a.canaryWorker}; nothing live replaced`);
    const hosts = [`${CANARY_BRANCH}.${r.pages}`, ...deploymentHosts(r.pages, preview)];
    failed = await probeAll(d.fetch, probesFor(i.host, r.pages, [...new Set(hosts)]), r.teamDomain, r.auds, d.log, { retries: a.retries, wait: d.wait, retryAll: true });
    failed.push(...(await workersDevGate(cf, acct, answered, d.fetch, { marker: c.marker, wait: d.wait, log: d.log })));
  } finally {
    if (preview) {
      try {
        await deletePreviewDeployment(narrow, acct, PROJECT, preview.id);
        if (!(await deploymentGone(narrow, acct, PROJECT, preview.id))) throw new Error("it is still listed");
        d.log(`the canary preview ${preview.id}: deleted by its id`);
      } catch (e) {
        residue.push(`the canary preview ${preview.id} could not be deleted (${e instanceof Error ? e.message : String(e)})`);
      }
    }
    try {
      if (await deleteCanaryWorker(narrow, acct, r.zoneId, a.canaryWorker)) d.log(`the canary Worker ${a.canaryWorker}: deleted by its name`);
    } catch (e) {
      residue.push(`the canary Worker ${a.canaryWorker}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (failed.length) throw new Error(`the canary was reachable without Access's challenge, or workers.dev was not shown off; nothing real is uploaded: ${failed.join("; ")}`);
  if (residue.length) throw new Error(`the canary left residue; nothing real is uploaded: ${residue.join("; ")}`);
  d.log("the canary passed: Access challenges its preview and alias, and the API and error 1042 show its workers.dev off (this proves Access and the account's settings on a throwaway script, not the real deploy)");
  // Item 1c: what is live, kept before the real upload (a failure names both ids); item 7 and review
  // round 2, item 1: the migrations checked against it.
  const kept: Kept = { pages: await liveProduction(cf, acct, PROJECT), worker: await liveWorker(cf, acct, WORKER) };
  const migration = migrationProblem(a.cfg, kept.worker);
  if (migration) throw new Error(migration);
  d.output("kept_pages", kept.pages ?? "");
  d.output("kept_worker", kept.worker.version ?? "");
  d.log(`kept before the upload: Pages ${kept.pages ?? "(no production deployment yet)"}, the Worker's version ${kept.worker.version ?? "(no Worker yet)"}, its migration tag ${kept.worker.tag ?? "(none)"}`);
  let problems: string[] = [];
  try {
    const real = await pagesDeploy(narrow, acct, PROJECT, a.web, { branch: "main", commit: i.commit, message: `surface ${i.commit.slice(0, 12)} ${tag}` }, api);
    a.record({ kind: "pages deployment", id: real.id, name: `the production deployment ${real.id}`, lasting: true });
    d.output("deployment_real", real.id);
    if (!kept.worker.exists) a.record({ kind: "worker script", id: WORKER, name: WORKER, lasting: true });
    const answered = await workerDeploy(
      narrow,
      acct,
      WORKER,
      a.bundle,
      a.cfg,
      { SNAPSHOT_PUBLIC_KEYS: a.keys, ACCESS_TEAM_DOMAIN: r.teamDomain, ACCESS_AUD: r.aud, ATTACH_AUD: r.auds.attach, APP_ORIGIN: `https://${i.host}` },
      kept.worker,
    );
    const route = await ensureRoute(narrow, r.zoneId, pattern, WORKER);
    if (route.made) a.record({ kind: "worker route", id: route.id, name: pattern, lasting: true });
    await putSecret(narrow, acct, "OWNER_EMAIL", i.owner);
    d.log("the real web build and Worker: uploaded; OWNER_EMAIL set (not shown)");
    // Read back what was deployed, the migration tag and the store's namespace, and Access again.
    const dep = await deployedProblems(cf, acct, { keys: a.keys, team: r.teamDomain, aud: r.aud, attachAud: r.auds.attach, origin: `https://${i.host}` });
    if (dep.missingSecrets.length) d.log(`not set yet: ${dep.missingSecrets.join(", ")} (the Worker answers 503 until the attach run sets them)`);
    const after = await liveWorker(cf, acct, WORKER);
    problems = [
      ...dep.problems,
      ...afterUploadProblems(a.cfg, kept.worker, after),
      ...(await protectionProblems(cf, acct, { host: i.host, pages: r.pages, owner: i.owner, zone: r.zoneId, auds: r.auds, workerMayBeAbsent: false })),
    ];
    if (!problems.length) {
      d.log("read back: the Worker's settings, its migration tag and store namespace, workers.dev and previews off, its route, and Access");
      // The real deployment where it takes traffic, the full set, its own host and aliases, and the
      // Worker's workers.dev, previews and the live version's own URL by the API and error 1042 (its name
      // as the upload answered; review round 1 of pull request 98, item 4).
      problems = await probeSet(cf, r, d.fetch, d.log, { wait: d.wait, retries: a.retries, extraHosts: deploymentHosts(r.pages, real), scripts: [{ name: answered || WORKER, version: after.version }] });
      if (answered !== WORKER) problems.push(`the Worker's upload answered the name ${JSON.stringify(answered)}, not ${WORKER}`);
    }
  } catch (e) {
    problems.push(`the upload stopped: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!problems.length) {
    d.log("the real deployment, live: every host and path got Access's challenge, and workers.dev, previews and the live version's own URL are off by the API and error 1042");
    return;
  }
  // Review round 1 of pull request 98, item 1: stop and fail by name; nothing is put back by the run.
  let live: { pages: string | null; worker: string | null } | string;
  try {
    live = { pages: await liveProduction(cf, acct, PROJECT), worker: (await liveWorker(cf, acct, WORKER)).version };
  } catch (e) {
    live = e instanceof Error ? e.message : String(e);
  }
  const message = failedDeployMessage(problems, kept, live);
  d.log(`FAIL ${message}`);
  throw new Error(message);
}

// --- the cleanup job ----------------------------------------------------------------------------

export interface CleanupInput {
  host: string;
  owner: string;
  // The run's id: every object this run made carries it in its name (any attempt of the run).
  run: string;
  attempt: string;
  // From the deploy job's outputs only.
  tokenId: string;
  inventory: string;
  deployments: string[];
  // Whether the deploy job reached its real upload (its deployment_real output): the Worker must then be
  // there.
  realDeployed: boolean;
  // Whether the deploy job passed.
  deployPassed: boolean;
}

// What this run made and didn't mean to last, found by reading Cloudflare back (review round 1 of pull
// request 98, item 2): each object's own name must carry the run's own prefix and this run's id, read
// from Cloudflare, never from a record the run kept. Never the production script, the production Pages
// project or the custom-host and pages.dev Access applications, and never a deployment on the production
// branch.
export function runNames(run: string) {
  if (!/^\d+$/.test(run)) throw new Error("the run id must be a number");
  return {
    script: new RegExp(`^surface-(canary|selftest)-${run}-\\d+$`),
    project: new RegExp(`^surface-selftest-${run}-\\d+$`),
    route: new RegExp(`/surface-selftest-${run}-\\d+\\*$`),
    access: new RegExp(`^surface (selftest|attach-consumer) run ${run} attempt \\d+$`),
    tag: new RegExp(`(^| )surface-run-${run}-\\d+( |$)`),
    token: new RegExp(`^surface deploy run ${run} attempt \\d+$`),
  };
}
const NEVER_APPS = new Set([APP_NAME, PAGES_APP]);

export async function removeRunObjects(cf: Cf, acct: string, zone: string, run: string, log: Log): Promise<string[]> {
  const n = runNames(run);
  const A = `/accounts/${acct}`;
  const problems: string[] = [];
  const attempt = async (what: string, f: () => Promise<unknown>) => {
    try {
      await f();
      log(`left by this run and not meant to last: ${what}, deleted`);
    } catch (e) {
      if (e instanceof CfError && e.status === 404) return;
      problems.push(`${what} was left by this run and could not be deleted: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  // In an order that never leaves a path open: routes first, then projects and deployments, then
  // Access, then the scripts.
  if (zone)
    for (const rt of await cf.list<{ id: string; pattern: string; script?: string }>(`/zones/${zone}/workers/routes`))
      if (n.route.test(rt.pattern) && rt.script !== WORKER && n.script.test(String(rt.script ?? ""))) await attempt(`the route ${rt.pattern}`, () => cf.del(`/zones/${zone}/workers/routes/${rt.id}`));
  for (const p of await cf.list<{ name: string }>(`${A}/pages/projects`, 10))
    if (p.name !== PROJECT && n.project.test(p.name)) await attempt(`the Pages project ${p.name}`, () => cf.del(`${A}/pages/projects/${p.name}`));
  let deps: { id: string; environment?: string; deployment_trigger?: { metadata?: { branch?: string; commit_message?: string } } }[] = [];
  try {
    deps = await cf.list(`${A}/pages/projects/${PROJECT}/deployments`, 25);
  } catch (e) {
    if (!(e instanceof CfError && e.status === 404)) throw e;
  }
  for (const dep of deps) {
    const meta = dep.deployment_trigger?.metadata;
    if (!n.tag.test(String(meta?.commit_message ?? ""))) continue;
    if (dep.environment === "production" || meta?.branch !== CANARY_BRANCH) continue;
    await attempt(`the canary preview ${dep.id}`, async () => {
      if (!(await deletePreviewDeployment(cf, acct, PROJECT, dep.id))) return;
      if (!(await deploymentGone(cf, acct, PROJECT, dep.id))) throw new Error("it is still listed");
    });
  }
  for (const app of await cf.list<{ id: string; name: string }>(`${A}/access/apps`))
    if (!NEVER_APPS.has(app.name) && n.access.test(app.name)) await attempt(`the Access application ${app.name}`, () => cf.del(`${A}/access/apps/${app.id}`));
  for (const pol of await cf.list<{ id: string; name: string }>(`${A}/access/policies`))
    if (n.access.test(pol.name)) await attempt(`the Access policy ${pol.name}`, () => cf.del(`${A}/access/policies/${pol.id}`));
  for (const t of await cf.list<{ id: string; name: string }>(`${A}/access/service_tokens`))
    if (n.access.test(t.name)) await attempt(`the service token ${t.name}`, () => cf.del(`${A}/access/service_tokens/${t.id}`));
  for (const s of await cf.rows<{ id: string }>(`${A}/workers/scripts`)) {
    if (s.id === WORKER || !n.script.test(s.id)) continue;
    if (CANARY_PATTERN.test(s.id)) await attempt(`the canary Worker ${s.id}`, () => deleteCanaryWorker(cf, acct, zone || null, s.id));
    else
      await attempt(`the self-test Worker ${s.id}`, async () => {
        if (zone && (await cf.list<{ script?: string }>(`/zones/${zone}/workers/routes`)).some((r) => r.script === s.id)) throw new Error("it still has a route; not deleted");
        await cf.del(`${A}/workers/scripts/${s.id}`);
      });
  }
  return problems;
}

// The production deployments this run made on the production branch: never deleted; named, so a failed
// one is known residue (Access covers its hosts).
async function runProductionDeployments(cf: Cf, acct: string, run: string): Promise<string[]> {
  const n = runNames(run);
  try {
    return (await cf.list<{ id: string; environment?: string; deployment_trigger?: { metadata?: { branch?: string; commit_message?: string } } }>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments`, 25))
      .filter((dep) => n.tag.test(String(dep.deployment_trigger?.metadata?.commit_message ?? "")) && dep.deployment_trigger?.metadata?.branch !== CANARY_BRANCH)
      .map((dep) => dep.id);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return [];
    throw e;
  }
}

// The cleanup, always: the run's token revoked by id, then any deploy token still live with this run's
// name; every object this run made and didn't mean to last, found by its name on Cloudflare, deleted; the
// account listed again and compared with the deploy job's inventory, what the plan requires of it
// checked, and every Pages deployment's hosts probed for Access's challenge. The problems, empty when the
// account holds exactly what the run was meant to make.
export async function cleanup(cf: Cf, i: CleanupInput, log: Log, o: { fetch?: Fetch; wait?: (ms: number) => Promise<void>; retries?: number } = {}): Promise<string[]> {
  const problems: string[] = [];
  const acct = await accountId(cf);
  const runName = tokenName("deploy", i.run, i.attempt);
  if (i.tokenId) {
    await revoke(cf, acct, i.tokenId, "deploy");
    log("the deploy job's token: revoked (or gone already)");
  }
  const named = runNames(i.run).token;
  const live = async () => (await cf.list<{ id: string; name: string }>(`/accounts/${acct}/tokens`)).filter((t) => named.test(t.name));
  for (const t of await live()) {
    await revoke(cf, acct, t.id, "deploy");
    log(`a token named ${t.name} still live: revoked`);
  }
  const left = await live();
  if (left.length) problems.push(`${left.length} deploy token(s) of run ${i.run} are still there after revoking`);
  let zoneId = "";
  try {
    zoneId = (await zoneOf(cf, acct, i.host)).id;
  } catch (e) {
    problems.push(`the zone could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
  problems.push(...(await removeRunObjects(cf, acct, zoneId, i.run, log)));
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
  const owner = ownerEmailOf(process.env.SURFACE_OWNER_EMAIL);
  const fetchFn: Fetch = (u, i) => fetch(u, i);
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  if (cmd === "deploy") {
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
    console.log("cleanup: the run's tokens are revoked and the account holds only what the run was meant to make");
    return 0;
  }
  console.error("usage: bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy | cleanup");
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

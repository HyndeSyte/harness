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
//             inventory before the setup writes anything; the setup, each object it makes recorded by
//             its exact id and each existing one it changes recorded with its prior value; the live
//             self-test until it has passed on this account for this deploy code; Access read back; the
//             full probe set as a preflight; one narrow token; the canary (a Pages preview deleted by
//             the id its creation returned, and a Worker of this run's and attempt's own name); what is
//             live kept (the production deployment, the Worker's version, its migration tag and store
//             namespace); the real uploads (no migration but a first deploy's initial one), read back and
//             probed where they take traffic; on any failure after them the rollback through the API, or,
//             if any step of it fails or there is nothing to go back to, the closing (the committed
//             closed page as production, the Worker's workers.dev and previews off, the committed closed
//             Worker live, the route this run made removed), then the probes that show it closed; each
//             created id and prior Access value also written outside the runner (a GitHub check run)
//             before the next write, and the earlier runs' records read first (record.ts); a failed run that changed an existing Access object closes, restores each and
//             compares the account with the baseline; the token revoked in a finally.
//   cleanup   (surface-cleanup: always; the deploy job's outputs only) the run's token revoked; the
//             run's canary script and every other object it recorded and didn't mean to last removed by
//             their exact ids; anything else matching a pattern named as residue and left alone; the
//             account listed again and compared with the deploy job's inventory, every Pages deployment
//             and alias probed for Access's challenge; then the read-back again.
//
// Run: bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy | cleanup
import { closeSync, fsyncSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { bundleWorker, buildWeb, readWebPin, runProblems, webSettings, type WebSettings } from "./build";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
import { deploymentHostsOf, differences, inventory, parseInventory, standingProblems, type Inventory } from "./inventory";
import {
  accountId,
  ATTACH_APP,
  audsOf,
  changeList,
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
  restoreChanged,
  revoke,
  ROUTE_PATTERNS,
  setup,
  tokenName,
  tokensNamed,
  WORKER,
  zoneOf,
  type Changed,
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
  closeTraffic,
  contain,
  deleteCanaryWorker,
  deletePagesDeployment,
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
  type MadeRoute,
} from "./upload";
import { liveSelfTest, selfTestRecord, SELFTEST_PATTERN } from "./selftest";
import { keysOfFile, keysLine } from "../check-keys";
import { seal } from "./box";
import { attachBaselineProblem, fenced, githubRecord, outsideRecorder, type OutsideRecord } from "./record";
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
  // The file the run's record of what it made is written to after each object (the workflow uploads it
  // as a run artifact whatever happens, while the runner lives).
  recordFile?: string;
  // The run's record outside the runner (review round 3 of pull request 97, item 7: a check run through
  // GitHub's API in the job; the tests keep it in memory). Each created id and each prior Access value
  // is written there before the run's next Cloudflare write, and the earlier records are read first.
  outside?: OutsideRecord;
}

// The run's record of what it made (item 8; review round 2 of pull request 97, item 4): each object's
// exact id, kept as soon as it exists, in the job's outputs and in a file the workflow uploads as a run
// artifact whatever happens (written whole and flushed after each object), so a run that dies anywhere
// leaves its list for the cleanup and for the owner. And the ids of each existing object it changed
// (item 5; the prior values stay in the job's memory only: they can hold the owner's email).
export function runObjects(output: (name: string, value: string) => void, file?: string, rec?: ReturnType<typeof outsideRecorder>) {
  const list: Created[] = [];
  let changed: { kind: string; id: string; name: string }[] = [];
  const flush = () => {
    if (!file) return;
    const fd = openSync(file, "w");
    try {
      writeSync(fd, JSON.stringify({ created: list, changed }) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  return {
    list,
    record(c: Created) {
      if (list.some((x) => x.kind === c.kind && x.id === c.id)) return;
      list.push(c);
      rec?.created(c);
      output("created", JSON.stringify(list));
      flush();
    },
    changed(cs: Changed[]) {
      changed = cs.map(({ kind, id, name }) => ({ kind, id, name }));
      rec?.changed(cs);
      output("changed", JSON.stringify(changed));
      flush();
    },
  };
}

// The deploy code's own hash (item 6): the sha256 of every deploy source file the trusted job runs, by
// name, so the live self-test's record is for exactly this code.
export const DEPLOY_SOURCES = ["blake3.ts", "box.ts", "build.ts", "cloudflare.ts", "deploy.ts", "inventory.ts", "selftest.ts", "setup.ts", "smoke.ts", "upload.ts", "closed/index.html", "closed/worker.js", "closed/closed.pin.json", "pinned.bunfig.toml"] as const;
export function deployCodeHash(dir = import.meta.dir): string {
  return sha256Hex(DEPLOY_SOURCES.map((f) => `${sha256Hex(readFileSync(join(dir, f)))}  ${f}\n`).join(""));
}

type RunState = { closed: string | null; real: boolean; route: MadeRoute | null };
// How the closed Worker goes up in place of the real one: wrangler.toml's date and store binding.
const closedWorkerOf = (cfg: ReturnType<typeof workerConfig>) => ({ compatibilityDate: cfg.compatibilityDate, durableObjects: cfg.durableObjects });

// The trusted job, whole. Nothing is sent to Cloudflare until the run's own conditions hold, the web
// app built here is the reviewed one pinned in the repository, equals both build runners' and passes its
// rules, and the Worker is bundled from this checkout; the inventory is taken before the setup's first
// write; nothing real is uploaded until the live self-test has passed on this account for this deploy
// code, Access reads back right, the preflight probes pass and the canary passes; the real uploads are
// probed live and contained if anything fails (rolled back, or closed); the narrow token is revoked
// whatever happened; and a failed run that changed an existing Access object closes traffic, restores
// each one, reads it back and compares the account with the baseline (item 5).
export async function deploy(owner: Cf, i: DeployInput, d: DeployDeps): Promise<void> {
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
  if (!d.outside) throw new Error("the deploy needs its record outside the runner (a GitHub check run); nothing is sent");
  const rec = outsideRecorder(d.outside, { job: "deploy", run: i.run, attempt: i.attempt });
  // Every write waits for the record of what came before it to be out of the runner.
  const cf = fenced(owner, rec.flush);
  const acct = await accountId(cf);
  const zone = await zoneOf(cf, acct, i.host);
  const runName = tokenName("deploy", i.run, i.attempt);
  const inv = await inventory(cf, acct, zone.id, runName);
  if (Object.keys(inv).some((k) => k.startsWith("token "))) throw new Error(`a token named ${runName} is already there; re-run the whole workflow, not this job`);
  // Item 7: the earlier runs' records, read before anything is written; a policy beyond the attach
  // application's recorded baseline refuses the run.
  const stale = await attachBaselineProblem(cf, acct, await d.outside.earlier());
  if (stale) throw new Error(stale);
  d.output("inventory", JSON.stringify(inv));
  d.log(`the account's inventory, before the setup writes anything: ${Object.keys(inv).length} things, in this job's outputs`);
  const made = runObjects(d.output, d.recordFile, rec);
  try {
    await deployWhole(cf, i, d, { web, cfg, bundle, keys: keysLine(keys), inv, acct, zone, runName, made, rec });
  } finally {
    await rec.flush();
  }
}

async function deployWhole(
  cf: Cf,
  i: DeployInput,
  d: DeployDeps,
  o: { web: Map<string, Uint8Array>; cfg: ReturnType<typeof workerConfig>; bundle: string; keys: string; inv: Inventory; acct: string; zone: { id: string }; runName: string; made: ReturnType<typeof runObjects>; rec: ReturnType<typeof outsideRecorder> },
): Promise<void> {
  const { web, cfg, bundle, inv, acct, zone, runName, made } = o;
  const changes = changeList();
  const state: RunState = { closed: null, real: false, route: null };
  const api = d.apiFetch ?? d.fetch;
  try {
    await deployed(cf, i, d, { web, bundle, cfg, keys: o.keys, acct, made, changes, state, rec: o.rec });
  } catch (e) {
    const first = e instanceof Error ? e.message : String(e);
    if (!changes.list.length) throw e;
    // Item 5: traffic closed first (unless the containment already closed it), then each changed object
    // restored and read back, then the account compared with the baseline.
    d.log(`the run failed after changing ${changes.list.length} existing Access object(s): closing traffic, then restoring each`);
    if (!state.closed) {
      try {
        const c = await closeTraffic(cf, acct, { project: PROJECT, worker: WORKER, zone: zone.id, routePatterns: ROUTE_PATTERNS.map((p) => `${i.host}${p}`), commit: i.commit, fetchFn: api, closedWorker: closedWorkerOf(cfg), route: state.route });
        state.closed = c.closed || "(no Pages project: nothing served)";
        if (c.closed) {
          made.record({ kind: "pages deployment", id: c.closed, name: `the closed page ${c.closed}`, lasting: true });
          d.output("closed", c.closed);
        }
      } catch (x) {
        throw new Error(`INCOMPLETE CONTAINMENT: traffic could not be closed (${x instanceof Error ? x.message : String(x)}); nothing restored yet; the run failed first: ${first}`);
      }
    }
    const restored = await restoreChanged(cf, acct, changes.list, d.log);
    const after = await inventory(cf, acct, zone.id, runName);
    const plan = { host: i.host, pages: (await cf.get<{ subdomain?: string }>(`/accounts/${acct}/pages/projects/${PROJECT}`).catch(() => null))?.subdomain ?? "", owner: i.owner, deployments: lastingDeployments(made.list), closed: true };
    const diff = [
      ...differences(inv, after, plan),
      ...changes.list.filter((c) => after[`${c.kind} ${c.id}`] !== inv[`${c.kind} ${c.id}`]).map((c) => `${c.kind} ${c.name} (${c.id}) is not as it was before the run`),
    ];
    if (restored.length || diff.length) throw new Error(`INCOMPLETE CONTAINMENT: ${[...restored, ...diff].join("; ")}; the run failed first: ${first}`);
    throw new Error(`${first}; contained: traffic closed (the committed closed page ${state.closed}, the committed closed Worker, the route this run made removed), each changed Access object restored and read back, and the account matches the baseline`);
  }
}

const lastingDeployments = (list: Created[]) => list.filter((c) => c.kind === "pages deployment" && c.lasting).map((c) => c.id);

async function deployed(
  cf: Cf,
  i: DeployInput,
  d: DeployDeps,
  x: { web: Map<string, Uint8Array>; bundle: string; cfg: ReturnType<typeof workerConfig>; keys: string; acct: string; made: ReturnType<typeof runObjects>; changes: ReturnType<typeof changeList>; state: RunState; rec: ReturnType<typeof outsideRecorder> },
): Promise<void> {
  const { acct, made } = x;
  const r: SetupResult = await setup(cf, i.host, i.team, i.owner, d.log, {
    wait: d.wait,
    polls: d.polls,
    record: made.record,
    change: (c) => {
      x.changes.add(c);
      made.changed(x.changes.list);
    },
  });
  d.output("account_id", r.accountId);
  // Item 7: the attach application's policies as the setup left them, the baseline the next run holds
  // it to (a run that dies mid-attach leaves its own policy beyond it).
  x.rec.baseline(((await cf.list<{ name: string; policies?: { id: string }[] }>(`/accounts/${acct}/access/apps`)).find((a) => a.name === ATTACH_APP)?.policies ?? []).map((p) => p.id));
  const retries = d.canaryRetries ?? 6;
  const want = { host: i.host, pages: r.pages, owner: i.owner, zone: r.zoneId, auds: r.auds };
  const before = await protectionProblems(cf, r.accountId, { ...want, workerMayBeAbsent: true });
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
      record: made.record,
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
  d.log("the preflight: every surface host and path, a fresh preview host and the canary alias got Access's challenge; workers.dev is off for both scripts");
  const token = await mint(cf, "deploy", r.accountId, r.zoneId, d.now(), i.run, i.attempt);
  made.record({ kind: "token", id: token.id, name: token.name, lasting: false });
  (d.mask ?? mask)(token.value);
  d.output("token_id", token.id);
  d.log(`the narrow token ${token.name}: minted until ${token.expires}`);
  try {
    const narrow = fenced((d.narrow ?? ((t: string) => cloudflare(t, d.apiFetch ?? d.fetch)))(token.value), x.rec.flush);
    await uploads(narrow, cf, r, i, d, { web: x.web, bundle: x.bundle, cfg: x.cfg, keys: x.keys, canaryWorker, record: made.record, retries, state: x.state });
  } finally {
    await revoke(cf, r.accountId, token.id, "deploy");
    d.log("the narrow token: revoked");
  }
  if (i.piBox) {
    const t = await mint(cf, "pi", r.accountId, null, d.now(), i.run, i.attempt);
    made.record({ kind: "token", id: t.id, name: t.name, lasting: false });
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

// The canary-branch deployments a run did not record: residue, named by id and left alone (item 4).
async function canaryResidue(cf: Cf, acct: string, recorded: string[]): Promise<string[]> {
  try {
    return (await cf.list<{ id: string; environment?: string; deployment_trigger?: { metadata?: { branch?: string } } }>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments`, 25))
      .filter((dep) => dep.environment !== "production" && dep.deployment_trigger?.metadata?.branch === CANARY_BRANCH && !recorded.includes(dep.id))
      .map((dep) => dep.id);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return [];
    throw e;
  }
}

async function uploads(
  narrow: Cf,
  cf: Cf,
  r: SetupResult,
  i: DeployInput,
  d: DeployDeps,
  a: { web: Map<string, Uint8Array>; bundle: string; cfg: ReturnType<typeof workerConfig>; keys: string; canaryWorker: string; record: (c: Created) => void; retries: number; state: RunState },
): Promise<void> {
  const acct = r.accountId;
  const pattern = `${i.host}${ROUTE_PATTERNS[0]}`;
  const api = d.apiFetch ?? d.fetch;
  const tag = runTag(i.run, i.attempt);
  // The canary (held round 3, item 3; review round 1 of pull request 97, items 1d and 7; review round 2,
  // item 4): a Pages preview deployment on its own branch, recorded by the id its creation returned,
  // probed at its own host and the canary alias and deleted by that id in a finally; and a Worker of its
  // own run's and attempt's name, recorded before its upload, deleted by that name in a finally. A
  // creation that gives no clear answer leaves anything it may have made as residue, named by id.
  const c = canary();
  // The canary's name is this attempt's alone: a script already there under it is residue, never ours.
  await canaryNameFree(narrow, acct, a.canaryWorker);
  d.output("canary_worker", a.canaryWorker);
  a.record({ kind: "worker script", id: a.canaryWorker, name: a.canaryWorker, lasting: false });
  let preview: Awaited<ReturnType<typeof pagesDeploy>> | null = null;
  let failed: string[] = [];
  const residue: string[] = [];
  try {
    try {
      preview = await pagesDeploy(narrow, acct, PROJECT, c.files, { branch: CANARY_BRANCH, commit: i.commit, message: `surface canary ${tag}` }, api);
    } catch (e) {
      const left = await canaryResidue(cf, acct, []).catch(() => [] as string[]);
      throw new Error(`the canary preview's creation gave no clear answer (${e instanceof Error ? e.message : String(e)})${left.length ? `; residue, left alone: ${left.map((x) => `pages deployment ${x}`).join(", ")}` : ""}`);
    }
    a.record({ kind: "pages deployment", id: preview.id, name: `the canary preview ${preview.id}`, lasting: false });
    d.output("deployment_canary", preview.id);
    const answered = await canaryWorkerDeploy(narrow, acct, a.canaryWorker, c.worker, a.cfg.compatibilityDate, tag);
    d.log(`the canary: a Pages preview (the canary branch) and the Worker ${a.canaryWorker}; nothing live replaced`);
    const hosts = [`${CANARY_BRANCH}.${r.pages}`, ...deploymentHosts(r.pages, preview)];
    failed = await probeAll(d.fetch, probesFor(i.host, r.pages, [...new Set(hosts)]), r.teamDomain, r.auds, d.log, { retries: a.retries, wait: d.wait, retryAll: true });
    failed.push(...(await workersDevGate(cf, acct, answered, d.fetch, { marker: c.marker, wait: d.wait, log: d.log })));
  } finally {
    if (preview) {
      try {
        await deletePagesDeployment(narrow, acct, PROJECT, preview.id);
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
  // Item 1c: what is live, kept before the real upload; item 7 and review round 2, item 1: the
  // migrations checked against it.
  const kept: Kept = { pages: await liveProduction(cf, acct, PROJECT), worker: await liveWorker(cf, acct, WORKER) };
  const migration = migrationProblem(a.cfg, kept.worker);
  if (migration) throw new Error(migration);
  d.output("kept_pages", kept.pages ?? "");
  d.output("kept_worker", kept.worker.version ?? "");
  d.log(`kept before the upload: Pages ${kept.pages ?? "(no production deployment yet)"}, the Worker's version ${kept.worker.version ?? "(no Worker yet)"}, its migration tag ${kept.worker.tag ?? "(none)"}`);
  let real: Awaited<ReturnType<typeof pagesDeploy>> | null = null;
  let route: MadeRoute | null = null;
  let problems: string[] = [];
  let answered = "";
  a.state.real = true;
  try {
    real = await pagesDeploy(narrow, acct, PROJECT, a.web, { branch: "main", commit: i.commit, message: `surface ${i.commit.slice(0, 12)} ${tag}` }, api);
    a.record({ kind: "pages deployment", id: real.id, name: `the production deployment ${real.id}`, lasting: true });
    d.output("deployment_real", real.id);
    if (!kept.worker.exists) a.record({ kind: "worker script", id: WORKER, name: WORKER, lasting: true });
    answered = await workerDeploy(
      narrow,
      acct,
      WORKER,
      a.bundle,
      a.cfg,
      { SNAPSHOT_PUBLIC_KEYS: a.keys, ACCESS_TEAM_DOMAIN: r.teamDomain, ACCESS_AUD: r.aud, ATTACH_AUD: r.auds.attach, APP_ORIGIN: `https://${i.host}` },
      kept.worker,
    );
    route = await ensureRoute(narrow, r.zoneId, pattern, WORKER);
    a.state.route = route;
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
      // Item 4 of round 3, item 1c here: the real deployment where it takes traffic, the full set, its
      // own host and aliases, and the Worker's workers.dev by the API and error 1042 (its name as the
      // upload answered).
      problems = await probeSet(cf, r, d.fetch, d.log, { wait: d.wait, retries: a.retries, extraHosts: deploymentHosts(r.pages, real), scripts: [{ name: answered || WORKER, version: after.version }] });
      if (answered !== WORKER) problems.push(`the Worker's upload answered the name ${JSON.stringify(answered)}, not ${WORKER}`);
    }
  } catch (e) {
    problems.push(`the upload stopped: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!problems.length) {
    d.log("the real deployment, live: every host and path got Access's challenge, and workers.dev is off by the API and error 1042");
    return;
  }
  // Item 1c, review round 2 item 2: put back what was live through the API, or close; then probe the
  // custom host, the pages.dev hosts and workers.dev to show them closed, and fail by name.
  d.log(`the real deployment failed: ${problems.join("; ")}; containing`);
  const target = { project: PROJECT, worker: WORKER, zone: r.zoneId, routePatterns: ROUTE_PATTERNS.map((p) => `${i.host}${p}`), commit: i.commit, fetchFn: api, closedWorker: closedWorkerOf(a.cfg) };
  const done = await contain(narrow, cf, acct, { ...target, kept, made: { pages: real?.id ?? null, route } }, d.log);
  if (done.closed) {
    a.state.closed = done.closed;
    a.record({ kind: "pages deployment", id: done.closed, name: `the closed page ${done.closed}`, lasting: true });
    d.output("closed", done.closed);
  }
  const after = await liveWorker(cf, acct, WORKER).catch(() => null);
  const open = await probeSet(cf, r, d.fetch, d.log, {
    wait: d.wait,
    retries: a.retries,
    extraHosts: real ? deploymentHosts(r.pages, real) : [],
    // Review round 3, item 2: the failed version's own preview URL is probed too.
    scripts: [
      { name: WORKER, absentOk: !kept.worker.exists, version: after?.version ?? null },
      ...(done.failedVersion && done.failedVersion !== after?.version ? [{ name: WORKER, absentOk: !kept.worker.exists, version: done.failedVersion }] : []),
    ],
  });
  const how =
    done.how === "rolled back"
      ? `rolled back (${done.lines.join("; ") || "nothing had changed"})${done.residue.length ? `; residue, left alone: ${done.residue.join(", ")}` : ""}`
      : `CLOSED by the closing fallback (${done.lines.join("; ")})${done.residue.length ? `; residue, left alone: ${done.residue.join(", ")}` : ""}`;
  throw new Error(`the real deployment failed and was ${how}; ${open.length ? `STILL OPEN after it: ${open.join("; ")}` : "the custom host, the pages.dev hosts and workers.dev probe closed"}: ${problems.join("; ")}`);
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
  // The run's canary script's name, and every object the run recorded (item 8).
  canaryWorker: string;
  created: string;
  // The ids of each existing object the run changed (item 5), and its closed page when it closed.
  changed?: string;
  closed?: string;
  // Whether the deploy job passed.
  deployPassed: boolean;
}

// Whether a recorded object is still there.
async function present(cf: Cf, acct: string, zone: string, c: Created): Promise<boolean> {
  const notThere = (e: unknown) => {
    if (e instanceof CfError && e.status === 404) return false;
    throw e;
  };
  const A = `/accounts/${acct}`;
  switch (c.kind) {
    case "token":
      return cf.get(`${A}/tokens/${c.id}`).then(() => true, notThere);
    case "pages deployment":
      return cf.get(`${A}/pages/projects/${PROJECT}/deployments/${c.id}`).then(() => true, notThere);
    case "pages project":
      return cf.get(`${A}/pages/projects/${c.id}`).then(() => true, notThere);
    case "worker script":
      return (await cf.rows<{ id: string }>(`${A}/workers/scripts`)).some((s) => s.id === c.id);
    case "worker route":
      return (await cf.list<{ id: string }>(`/zones/${zone}/workers/routes`)).some((r) => r.id === c.id);
    case "access service token":
      return (await cf.list<{ id: string }>(`${A}/access/service_tokens`)).some((t) => t.id === c.id);
    case "access app":
      return cf.get(`${A}/access/apps/${c.id}`).then(() => true, notThere);
    case "access policy":
      return cf.get(`${A}/access/policies/${c.id}`).then(() => true, notThere);
    default:
      return true;
  }
}

// A recorded object that wasn't meant to last, removed by its exact recorded id, each only by the rule
// for its kind and name: a token the surface minted, a canary preview (never the production deployment),
// a canary or self-test script with no route or custom domain, a self-test project, a self-test or attach
// route, application, policy or service token by its run's name. Nothing is ever found by a pattern and
// deleted (review round 2 of pull request 97, item 4).
async function remove(cf: Cf, acct: string, zone: string, c: Created): Promise<void> {
  const A = `/accounts/${acct}`;
  const named = /^surface (selftest|attach-consumer) run \d+ attempt \d+$/.test(c.name);
  switch (c.kind) {
    case "token":
      return revoke(cf, acct, c.id);
    case "pages deployment": {
      if ((await liveProduction(cf, acct, PROJECT)) === c.id) throw new Error(`${c.name} is the live production deployment; not removed`);
      await deletePagesDeployment(cf, acct, PROJECT, c.id);
      if (!(await deploymentGone(cf, acct, PROJECT, c.id))) throw new Error(`${c.name} did not read back deleted`);
      return;
    }
    case "pages project":
      if (!SELFTEST_PATTERN.test(c.id)) throw new Error(`the Pages project ${c.id} is not a self-test project; not removed`);
      await cf.del(`${A}/pages/projects/${c.id}`);
      return;
    case "worker script":
      if (CANARY_PATTERN.test(c.id)) {
        await deleteCanaryWorker(cf, acct, zone, c.id);
        return;
      }
      if (SELFTEST_PATTERN.test(c.id)) {
        if ((await cf.list<{ script?: string }>(`/zones/${zone}/workers/routes`)).some((r) => r.script === c.id)) throw new Error(`the self-test script ${c.id} still has a route; not removed`);
        await cf.del(`${A}/workers/scripts/${c.id}`);
        return;
      }
      throw new Error(`${c.id} is not a canary or self-test script; not removed`);
    case "worker route":
      if (!/\/surface-selftest-\d+-\d+\*$/.test(c.name)) throw new Error(`the route ${c.name} is not a self-test route; not removed`);
      await cf.del(`/zones/${zone}/workers/routes/${c.id}`);
      return;
    case "access app":
    case "access policy":
    case "access service token":
      if (!named) throw new Error(`${c.kind} ${c.name} is not one a run makes for the hour; not removed`);
      await cf.del(`${A}/access/${c.kind === "access app" ? "apps" : c.kind === "access policy" ? "policies" : "service_tokens"}/${c.id}`);
      return;
    default:
      throw new Error(`${c.kind} ${c.name} can't be removed by the cleanup`);
  }
}

export function parseCreated(text: string): Created[] {
  if (!text) return [];
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("the deploy job's list of what it made is not JSON");
  }
  if (!Array.isArray(v) || !v.every((c) => c && typeof c.kind === "string" && typeof c.id === "string" && typeof c.name === "string" && typeof c.lasting === "boolean"))
    throw new Error("the deploy job's list of what it made is not a list of objects");
  return v as Created[];
}

// The cleanup, always: the run's token revoked by id, then any token still live with the run's name;
// the run's canary script deleted by its recorded name; each object the run recorded named when it is
// still there, and removed by its exact id when it wasn't meant to last; any canary-branch deployment the
// run did not record named as residue and left alone; each existing object the run changed named; the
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
  for (const t of await tokensNamed(cf, acct, runName)) {
    await revoke(cf, acct, t.id, "deploy");
    log(`a token named ${runName} still live: revoked`);
  }
  const left = await tokensNamed(cf, acct, runName);
  if (left.length) problems.push(`${left.length} token(s) named ${runName} are still there after revoking`);
  let zoneId = "";
  try {
    zoneId = (await zoneOf(cf, acct, i.host)).id;
  } catch (e) {
    problems.push(`the zone could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
  // Item 7, review round 2 item 4: only this run's and attempt's canary script, by its recorded name.
  if (i.canaryWorker) {
    try {
      if (i.canaryWorker !== canaryName(i.run, i.attempt)) throw new Error(`it is not this run's and attempt's canary (${canaryName(i.run, i.attempt)}); not deleted`);
      if (await deleteCanaryWorker(cf, acct, zoneId || null, i.canaryWorker)) log(`the canary Worker ${i.canaryWorker} was still there: deleted by its name`);
    } catch (e) {
      problems.push(`the canary Worker ${i.canaryWorker}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Item 8, review round 2 item 4: each object the run made, named when still there; removed by its
  // exact id when it wasn't meant to last.
  const created = parseCreated(i.created);
  for (const c of created.filter((x) => !(x.kind === "worker script" && x.id === i.canaryWorker))) {
    if (!(await present(cf, acct, zoneId, c))) continue;
    if (c.lasting) {
      if (!i.deployPassed) log(`left by this failed run, as the setup or the deploy means it to last: ${c.kind} ${c.name}`);
      continue;
    }
    try {
      await remove(cf, acct, zoneId, c);
      log(`left by this run and not meant to last: ${c.kind} ${c.name}, removed by its id`);
    } catch (e) {
      problems.push(`${c.kind} ${c.name} was left by this run and could not be removed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Review round 2, item 4: a canary-branch deployment this run did not record is residue: named by id,
  // never deleted by its branch.
  for (const id of await canaryResidue(cf, acct, created.filter((c) => c.kind === "pages deployment").map((c) => c.id)))
    problems.push(`residue, left alone: pages deployment ${id} on the canary branch, not recorded by this run (remove it by hand once its run is known)`);
  for (const c of parseChanged(i.changed ?? "")) log(`changed by this run (restored by the deploy job when it failed; the comparison below shows it): ${c.kind} ${c.name} (${c.id})`);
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
  const plan = { host: i.host, pages, owner: i.owner, deployments: [...new Set([...i.deployments, ...lastingDeployments(created), ...(i.closed ? [i.closed] : [])])], closed: !!i.closed };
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
  // The read-back again (fix 4: the CNAME's target and proxied flag among it), the Worker required once
  // the run uploaded the real one (and its route, unless the run closed).
  const again = await protectionProblems(cf, acct, { host: i.host, pages, owner: i.owner, zone: zoneId, workerMayBeAbsent: !i.realDeployed || !!i.closed });
  for (const p of again) log(`FAIL read back: ${p}`);
  problems.push(...again);
  return problems;
}

export function parseChanged(text: string): { kind: string; id: string; name: string }[] {
  if (!text) return [];
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("the deploy job's list of what it changed is not JSON");
  }
  if (!Array.isArray(v) || !v.every((c) => c && typeof c.kind === "string" && typeof c.id === "string" && typeof c.name === "string")) throw new Error("the deploy job's list of what it changed is not a list of objects");
  return v as { kind: string; id: string; name: string }[];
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
        recordFile: env("SURFACE_RECORD_FILE") || undefined,
        outside: githubRecord({ api: env("GITHUB_API_URL") || undefined, repo: need("GITHUB_REPOSITORY"), token: need("GITHUB_TOKEN"), sha: need("GITHUB_SHA"), job: "deploy", run: need("GITHUB_RUN_ID"), attempt: need("GITHUB_RUN_ATTEMPT"), fetch: fetchFn }),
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
        canaryWorker: env("SURFACE_CANARY_WORKER"),
        created: env("SURFACE_CREATED"),
        changed: env("SURFACE_CHANGED"),
        closed: env("SURFACE_CLOSED"),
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

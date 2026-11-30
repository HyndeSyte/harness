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
//             inventory before the setup writes anything, and no leftovers of the pipeline's (by prefix)
//             there; the setup, which only creates or verifies; the live self-test until it has passed on
//             this account for this deploy code; Access read back; the full probe set as a preflight; one
//             narrow token; the canary (a Pages preview of the real web build on its own branch, its own
//             hash host and alias probed under Access before anything reaches the production branch, and
//             a Worker of this attempt's own name); workers.dev and previews set off and read back on the
//             real script before any upload (a first deploy makes it as an inert placeholder first); the
//             new Worker uploaded as a version, not deployed: every version URL and alias the API lists
//             probed, then the version put in the deployment at 0% (no traffic moves), its data routes
//             checked through the override header as the deploy's own throwaway token (anonymous
//             refused, another application's token refused, the attach application's accepted), and only
//             then the Pages production deployment and the version at 100%, read back and probed. A failed
//             check leaves the live version alone at 100%; a failure after the promotion stops the run by
//             name, naming a previous Pages deployment and Worker version only where a one-tap rollback to
//             it can work. Every object the attempt made is held by its exact id in memory (the ledger) and
//             in the step's outputs; the ones not meant to last are deleted by id in a finally, and again
//             by the always() step after it.
//   remove-made (the deploy and attach jobs' always() step) exactly the ids the attempt's own step wrote
//             to its outputs, deleted, the Service Auth policy before its token.
//   cleanup   (surface-cleanup: always) deletes nothing: the pipeline's leftovers (by prefix, any run)
//             reported by id; the account listed again and compared with the deploy job's inventory, every
//             Pages deployment and alias probed for Access's challenge; then the read-back again.
//   clean-leftovers (by hand, the "clean leftovers" input only) the leftovers listed by prefix and
//             deleted.
//
// Run: bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy | remove-made | cleanup | clean-leftovers
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleWorker, buildWeb, readWebPin, runProblems, webSettings, type WebSettings } from "./build";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
import { deploymentHostsOf, differences, inventory, parseInventory, standingProblems, type Inventory } from "./inventory";
import { cleanLeftovers, describeLeftovers, Ledger, leftovers, parseMade, refuseLeftovers, removeMade } from "./ledger";
import {
  accountId,
  audsOf,
  BOX_KINDS,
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
  revoke,
  ROUTE_PATTERNS,
  setup,
  tokenName,
  withCheckToken,
  WORKER,
  zoneOf,
  type Created,
  type Log,
  type SetupResult,
} from "./setup";
import { probeAll, probesFor, probeSet, versionChecks, workersDevGate } from "./smoke";
import {
  afterUploadProblems,
  canary,
  canaryName,
  canaryNameFree,
  canaryWorkerDeploy,
  CANARY_BRANCH_NAME,
  checkedWeb,
  classProblems,
  deleteCanaryWorker,
  deletePreviewDeployment,
  deploymentGone,
  deployVersions,
  ensureRoute,
  HEADERS_FILE,
  initialMigration,
  liveProduction,
  liveWorker,
  migrationProblem,
  moduleBytes,
  pagesDeploy,
  placeholderDeploy,
  runTag,
  sha256Hex,
  uploadVersion,
  versionExists,
  workerConfig,
  workersDevOff,
  type Kept,
} from "./upload";
import { liveSelfTest, selfTestRecord } from "./selftest";
import { keysOfFile, keysLine } from "../check-keys";
import { seal } from "./box";

export const WRANGLER_TOML = join(import.meta.dir, "..", "worker", "wrangler.toml");
// The canary's preview branch (never the production one): its alias is canary.<project>.pages.dev.
export const CANARY_BRANCH = CANARY_BRANCH_NAME;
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
export const DEPLOY_SOURCES = ["blake3.ts", "box.ts", "build.ts", "cloudflare.ts", "deploy.ts", "inventory.ts", "ledger.ts", "selftest.ts", "setup.ts", "smoke.ts", "upload.ts", "pinned.bunfig.toml"] as const;
export function deployCodeHash(dir = import.meta.dir): string {
  return sha256Hex(DEPLOY_SOURCES.map((f) => `${sha256Hex(readFileSync(join(dir, f)))}  ${f}\n`).join(""));
}

// The trusted job, whole. Nothing is sent to Cloudflare until the run's own conditions hold, the web
// app built here is the reviewed one pinned in the repository, equals both build runners' and passes its
// rules, and the Worker bundled from this checkout has the runners' digest; the inventory is taken before
// the setup's first write, and the pipeline's leftovers stop the run before it; nothing real is uploaded
// until the live self-test has passed on this account for this deploy code, Access reads back right, the
// preflight probes pass and the canary passes; the new Worker takes traffic only after its checks at 0%;
// whatever happened, the attempt's own objects not meant to last are deleted by their exact ids.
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
  // Item 5: the exact bytes the uploader will send, their digest equal to both build runners'.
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
  // Review round 2 of pull request 98, item 3: anything of the pipeline's an earlier run left is named
  // by id and stops the run; only the owner's "clean leftovers" run deletes it.
  await refuseLeftovers(cf, acct, zone.id);
  const ledger = new Ledger((json) => d.output("made", json));
  let failure: unknown = null;
  try {
    await deployed(cf, i, d, { web, bytes, workerSha: i.workerDigests[0], cfg, keys: keysLine(keys), acct, ledger });
  } catch (e) {
    failure = e;
  }
  const left = await removeMade(cf, acct, zone.id, ledger.temporary(), d.log).catch((e: unknown) => [`the attempt's own objects could not be listed for deletion (${e instanceof Error ? e.message : String(e)})`]);
  if (failure) throw left.length ? new Error(`${failure instanceof Error ? failure.message : String(failure)}; and not shown gone: ${left.join("; ")}`) : failure;
  if (left.length) throw new Error(`the attempt's own objects not shown gone: ${left.join("; ")}`);
}

// Each object a run makes is named in the log as it is made, and held by its exact id in the attempt's
// ledger (review round 2 of pull request 98, item 3).
const logMade = (log: Log, ledger: Ledger) => (c: Created) => {
  log(`made: ${c.kind} ${c.name} (${c.id})${c.lasting ? "" : ", not meant to last"}`);
  ledger.add(c);
};

type Built = { web: Map<string, Uint8Array>; bytes: Uint8Array; workerSha: string; cfg: ReturnType<typeof workerConfig>; keys: string; acct: string; ledger: Ledger };

async function deployed(cf: Cf, i: DeployInput, d: DeployDeps, x: Built): Promise<void> {
  const { acct } = x;
  const record = logMade(d.log, x.ledger);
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
  d.log("the preflight: every surface host and path, a fresh preview host and the canary alias got Access's challenge; workers.dev, previews and every version URL are off");
  const token = await mint(cf, "deploy", r.accountId, r.zoneId, d.now(), i.run, i.attempt);
  record({ kind: "token", id: token.id, name: token.name, lasting: false });
  (d.mask ?? mask)(token.value);
  d.output("token_id", token.id);
  d.log(`the narrow token ${token.name}: minted until ${token.expires}`);
  try {
    const narrow = (d.narrow ?? ((t: string) => cloudflare(t, d.apiFetch ?? d.fetch)))(token.value);
    await uploads(narrow, cf, r, i, d, { ...x, canaryWorker, record, retries });
  } finally {
    await revoke(cf, r.accountId, token.id, "deploy");
    d.log("the narrow token: revoked");
  }
  if (i.piBox) {
    const t = await mint(cf, "pi", r.accountId, null, d.now(), i.run, i.attempt);
    // Handed to the Pi (it expires on its own after 15 minutes): kept in the ledger, never deleted by it.
    record({ kind: "token", id: t.id, name: t.name, lasting: true });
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

// What a failed deploy may name for the owner to put back (review round 2 of pull request 98, item 7):
// a previous Pages deployment or Worker version only when a one-tap rollback to it can work. Pages: the
// earlier production deployment is still there. The Worker: the earlier version is still listed, and no
// Durable Object lifecycle change happened between (the migration tag and each binding's namespace read
// the same now as before). Otherwise it says why there is none.
export async function rollbackTargets(cf: Cf, acct: string, kept: Kept & { first?: boolean }): Promise<string[]> {
  const out: string[] = [];
  if (!kept.pages) out.push("Pages: no earlier production deployment (a first deploy; nothing to put back)");
  else {
    let there = false;
    try {
      there = await cf.exists(`/accounts/${acct}/pages/projects/${PROJECT}/deployments/${kept.pages}`);
    } catch {}
    out.push(there ? `Pages project ${PROJECT}, deployment ${kept.pages} (Rollback to this deployment)` : `Pages: the earlier production deployment ${kept.pages} could not be read back, so no one-tap rollback to it is named`);
  }
  const v = kept.worker.version;
  if (!v) out.push("the Worker: no earlier version (nothing to put back)");
  else {
    let why: string | null = null;
    try {
      if (!(await versionExists(cf, acct, WORKER, v))) why = "it is no longer listed";
      else {
        const now = await liveWorker(cf, acct, WORKER).catch(() => null);
        const settings = now ? null : await cf.get<{ bindings?: { type?: string; name?: string; namespace_id?: string }[] }>(`/accounts/${acct}/workers/scripts/${WORKER}/settings`).catch(() => null);
        const tag = now?.tag ?? (await cf.rows<{ id: string; migration_tag?: string }>(`/accounts/${acct}/workers/scripts`).then((rows) => rows.find((r) => r.id === WORKER)?.migration_tag ?? null).catch(() => undefined));
        const namespaces: Record<string, string> = now?.namespaces ?? {};
        for (const b of settings?.bindings ?? []) if (b.type === "durable_object_namespace" && b.name && b.namespace_id) namespaces[b.name] = b.namespace_id;
        if (tag === undefined) why = "the Worker's migration tag could not be read";
        else if ((tag ?? null) !== kept.worker.tag) why = `the Durable Object migration tag moved (${kept.worker.tag ?? "none"} to ${tag ?? "none"})`;
        else if (Object.entries(kept.worker.namespaces).some(([k, ns]) => namespaces[k] !== ns)) why = "a Durable Object binding's namespace changed";
      }
    } catch (e) {
      why = `it could not be checked (${e instanceof Error ? e.message : String(e)})`;
    }
    if (why) out.push(`the Worker: no one-tap rollback to version ${v} can work (${why})`);
    else if (kept.first) out.push(`the Worker ${WORKER}, version ${v}: the inert placeholder of this first deploy, answering 503 everywhere (Deployments, deploy that version)`);
    else out.push(`Worker ${WORKER}, version ${v} (Deployments, deploy that version)`);
  }
  return out;
}

// The failed deploy's message (review round 1 of pull request 98, item 1; review round 2, item 7): what
// failed, what is live now (read again: an upload that stopped may still have changed either), and what
// can be put back with one tap in Cloudflare's dashboard. Nothing is put back by the run.
export function failedDeployMessage(problems: string[], back: string[], live: { pages: string | null; worker: string | null } | string): string {
  const now =
    typeof live === "string"
      ? `what is live now could not be read (${live})`
      : `live now: Pages production deployment ${live.pages ?? "(none)"}, the Worker ${WORKER} at version ${live.worker ?? "(none)"}`;
  return (
    `the real deployment failed and the deploy stopped; nothing was rolled back, closed or deleted: ${problems.join("; ")}. ` +
    `${now}. To put back, each one tap in Cloudflare's dashboard: ${back.join("; ")}. ` +
    `The records stay safe meanwhile: the Worker checks Access's signed assertion on every data route.`
  );
}

async function uploads(narrow: Cf, cf: Cf, r: SetupResult, i: DeployInput, d: DeployDeps, a: Built & { canaryWorker: string; record: (c: Created) => void; retries: number }): Promise<void> {
  const acct = r.accountId;
  const pattern = `${i.host}${ROUTE_PATTERNS[0]}`;
  const api = d.apiFetch ?? d.fetch;
  const tag = runTag(i.run, i.attempt);
  // The canary: a Pages preview deployment of the real web build (the same manifest the production
  // deployment will carry) on its own branch, its commit message carrying the run's tag, probed at its
  // own hash host and the canary alias under Access before anything reaches the production branch (Pages
  // has no API that promotes a preview, so this is the check before it; review round 2 of pull request
  // 98, item 1), and deleted by the id its creation returned; and a Worker of its own run's and attempt's
  // name, deleted by that name. Both are in the attempt's ledger too.
  const c = canary();
  await canaryNameFree(narrow, acct, a.canaryWorker);
  d.output("canary_worker", a.canaryWorker);
  let preview: Awaited<ReturnType<typeof pagesDeploy>> | null = null;
  let failed: string[] = [];
  const residue: string[] = [];
  try {
    preview = await pagesDeploy(narrow, acct, PROJECT, a.web, { branch: CANARY_BRANCH, commit: i.commit, message: `surface canary ${tag}` }, api);
    a.record({ kind: "pages deployment", id: preview.id, name: `the canary preview ${preview.id}`, lasting: false });
    d.output("deployment_canary", preview.id);
    const answered = await canaryWorkerDeploy(narrow, acct, a.canaryWorker, c.worker, a.cfg.compatibilityDate, tag);
    a.record({ kind: "worker script", id: a.canaryWorker, name: a.canaryWorker, lasting: false });
    d.log(`the canary: a Pages preview of the real web build (the canary branch) and the Worker ${a.canaryWorker}; nothing live replaced`);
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
  d.log("the canary passed: Access challenges the real web build's preview at its own hash host and alias, and the API and error 1042 show its Worker's workers.dev off");

  // The real Worker (review round 2 of pull request 98, items 1 and 2). Its workers.dev and previews are
  // set off and read back before any upload; on a first deploy the script is made first as the inert
  // placeholder (the only way a migration goes), set off at once, and its route made.
  const was = await liveWorker(cf, acct, WORKER);
  const migration = migrationProblem(a.cfg, was);
  if (migration) throw new Error(migration);
  const first = !was.exists;
  if (first) {
    await placeholderDeploy(narrow, acct, WORKER, a.cfg);
    a.record({ kind: "worker script", id: WORKER, name: WORKER, lasting: true });
    d.log(`a first deploy: the Worker ${WORKER} made as the inert placeholder (503 to everything, the store's initial migration), workers.dev and previews off and read back`);
  } else {
    await workersDevOff(narrow, acct, WORKER);
    d.log(`the Worker ${WORKER}: workers.dev and previews set off and read back before the upload`);
  }
  const route = await ensureRoute(narrow, r.zoneId, pattern, WORKER);
  if (route.made) a.record({ kind: "worker route", id: route.id, name: pattern, lasting: true });
  const kept: Kept & { first: boolean } = { pages: await liveProduction(cf, acct, PROJECT), worker: await liveWorker(cf, acct, WORKER), first };
  if (!kept.worker.version) throw new Error(`the Worker ${WORKER}'s live version could not be read; nothing uploaded`);
  d.output("kept_pages", kept.pages ?? "");
  d.output("kept_worker", kept.worker.version);
  d.log(`live before the upload: Pages ${kept.pages ?? "(no production deployment yet)"}, the Worker's version ${kept.worker.version}${first ? " (the placeholder)" : ""}, its migration tag ${kept.worker.tag ?? "(none)"}`);
  // Item 1: the new Worker as a version, not deployed; item 5: exactly the checked bytes.
  const mark = `${tag}-${randomBytes(6).toString("hex")}`;
  const plain = { SNAPSHOT_PUBLIC_KEYS: a.keys, ACCESS_TEAM_DOMAIN: r.teamDomain, ACCESS_AUD: r.aud, ATTACH_AUD: r.auds.attach, APP_ORIGIN: `https://${i.host}`, DEPLOY_MARK: mark };
  const version = await uploadVersion(narrow, acct, WORKER, a.bytes, a.workerSha, a.cfg, plain, { OWNER_EMAIL: i.owner }, kept.worker);
  d.output("worker_version", version);
  d.log(`the new Worker version ${version}: uploaded, not deployed (OWNER_EMAIL set with it, not shown)`);
  // Item 2: every version URL and alias the API lists, the new one's among them, refused.
  const off = await workersDevGate(cf, acct, WORKER, d.fetch, { version: kept.worker.version, wait: d.wait, log: d.log });
  if (off.length) throw new Error(`the Worker's version URLs or workers.dev are not off; nothing deployed, the live version stays ${kept.worker.version}: ${off.join("; ")}`);
  // Item 1: the version at 0% beside the live one at 100% (no traffic moves), checked through the
  // override header; a failed check puts the deployment back to the live version alone and stops.
  const alone = [{ version_id: kept.worker.version, percentage: 100 }];
  let staged = false;
  let promoted = false;
  const unstage = async (): Promise<string> => {
    if (!staged || promoted) return "";
    try {
      await deployVersions(narrow, acct, WORKER, alone);
      staged = false;
      return `; the new version taken back out of the deployment (the live version ${kept.worker.version} alone at 100%)`;
    } catch (e) {
      return `; the new version could not be taken back out of the deployment, where it sits at 0% (${e instanceof Error ? e.message : String(e)})`;
    }
  };
  try {
    await deployVersions(narrow, acct, WORKER, [...alone, { version_id: version, percentage: 0 }]);
    staged = true;
    d.log(`the new Worker version ${version}: in the deployment at 0% beside ${kept.worker.version} at 100%; no traffic moved`);
    const checks = await withCheckToken(cf, acct, { run: i.run, attempt: i.attempt, now: d.now, record: a.record, log: d.log, mask: d.mask }, (token) =>
      versionChecks(d.fetch, { host: i.host, team: r.teamDomain, auds: r.auds, script: WORKER, version, mark, token, retries: a.retries, wait: d.wait, log: d.log }),
    );
    if (checks.length) throw new Error(checks.join("; "));
    d.log(`the new Worker version ${version}: its data routes checked before any traffic (anonymous refused, another application's token refused, the attach application's accepted)`);
  } catch (e) {
    const back = await unstage();
    const message = `the new Worker version ${version} failed its checks before taking any traffic; nothing was deployed, the live version stays ${kept.worker.version}: ${e instanceof Error ? e.message : String(e)}${back}`;
    d.log(`FAIL ${message}`);
    throw new Error(message);
  }
  let problems: string[] = [];
  try {
    const real = await pagesDeploy(narrow, acct, PROJECT, a.web, { branch: "main", commit: i.commit, message: `surface ${i.commit.slice(0, 12)} ${tag}` }, api);
    a.record({ kind: "pages deployment", id: real.id, name: `the production deployment ${real.id}`, lasting: true });
    d.output("deployment_real", real.id);
    await deployVersions(narrow, acct, WORKER, [{ version_id: version, percentage: 100 }]);
    promoted = true;
    d.log(`the real web build and the Worker version ${version} at 100%`);
    // Read back what was deployed, the migration tag and the store's namespace, and Access again.
    const dep = await deployedProblems(cf, acct, { keys: a.keys, team: r.teamDomain, aud: r.aud, attachAud: r.auds.attach, origin: `https://${i.host}` });
    if (dep.missingSecrets.length) d.log(`not set yet: ${dep.missingSecrets.join(", ")} (the Worker answers 503 until the attach run sets them)`);
    const after = await liveWorker(cf, acct, WORKER);
    problems = [
      ...dep.problems,
      ...(dep.missingSecrets.includes("OWNER_EMAIL") ? ["the Worker's OWNER_EMAIL did not read back set"] : []),
      ...(after.version !== version ? [`the Worker's live version reads ${after.version ?? "none"}, not ${version}`] : []),
      ...afterUploadProblems(a.cfg, kept.worker, after),
      ...(await protectionProblems(cf, acct, { host: i.host, pages: r.pages, owner: i.owner, zone: r.zoneId, auds: r.auds, workerMayBeAbsent: false })),
    ];
    if (!problems.length) {
      d.log("read back: the Worker's settings, its version, migration tag and store namespace, workers.dev and previews off, its route, and Access");
      // The real deployment where it takes traffic, the full set, its own hash host and aliases, and
      // the Worker's workers.dev and every version URL by the API and error 1042.
      problems = await probeSet(cf, r, d.fetch, d.log, { wait: d.wait, retries: a.retries, extraHosts: deploymentHosts(r.pages, real), scripts: [{ name: WORKER, version: after.version }] });
    }
  } catch (e) {
    problems.push(`the upload stopped: ${e instanceof Error ? e.message : String(e)}${await unstage()}`);
  }
  if (!problems.length) {
    d.log("the real deployment, live: every host and path got Access's challenge, and workers.dev, previews and every version URL are off by the API and error 1042");
    return;
  }
  // Stop and fail by name; nothing is put back by the run (but a version never promoted was taken back
  // out of the deployment above).
  let live: { pages: string | null; worker: string | null } | string;
  try {
    live = { pages: await liveProduction(cf, acct, PROJECT), worker: (await liveWorker(cf, acct, WORKER)).version };
  } catch (e) {
    live = e instanceof Error ? e.message : String(e);
  }
  const message = failedDeployMessage(problems, await rollbackTargets(cf, acct, kept), live);
  d.log(`FAIL ${message}`);
  throw new Error(message);
}

// --- the always() step: what this attempt made, by its exact ids ----------------------------------

// The deploy and attach jobs' last step, run whatever happened: exactly the ids the attempt's own step
// wrote to its outputs as each create returned (parseMade), deleted by id (removeMade: the Service Auth
// policy taken off its application and deleted before its token). Nothing is searched for.
export async function removeMadeStep(cf: Cf, host: string, made: string, log: Log): Promise<string[]> {
  const list = parseMade(made);
  if (!list.length) {
    log("the attempt's step made nothing not meant to last, or deleted it already");
    return [];
  }
  const acct = await accountId(cf);
  let zone: string | null = null;
  try {
    zone = (await zoneOf(cf, acct, host)).id;
  } catch {}
  return removeMade(cf, acct, zone, list, log);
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
      .filter((dep) => tag.test(String(dep.deployment_trigger?.metadata?.commit_message ?? "")) && dep.deployment_trigger?.metadata?.branch !== CANARY_BRANCH)
      .map((dep) => dep.id);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return [];
    throw e;
  }
}

// The cleanup, always, after the deploy job: it deletes nothing (review round 2 of pull request 98, item
// 3: only the attempt that made an object deletes it, by its exact id). The pipeline's leftovers, any
// run's, reported by id; the account listed again and compared with the deploy job's inventory, what the
// plan requires of it checked, and every Pages deployment's hosts probed for Access's challenge. The
// problems, empty when the account holds exactly what the run was meant to make.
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
  const left = await leftovers(cf, acct, zoneId || null);
  for (const l of left) log(`FAIL leftover, not deleted: ${l.kind} ${l.name} (${l.id})`);
  if (left.length) problems.push(`the pipeline's leftovers are there, by id (never deleted by a run; the owner's "clean leftovers" run deletes them): ${describeLeftovers(left)}`);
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

// The owner's explicit run ("clean leftovers"): the pipeline's leftovers listed by prefix and deleted.
export async function cleanLeftoversStep(cf: Cf, host: string, log: Log): Promise<string[]> {
  const acct = await accountId(cf);
  let zone: string | null = null;
  try {
    zone = (await zoneOf(cf, acct, host)).id;
  } catch {}
  return cleanLeftovers(cf, acct, zone, log);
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
    const problems = await removeMadeStep(cf, need("SURFACE_HOSTNAME"), env("SURFACE_MADE"), log);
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
    console.log("cleanup: no leftovers, and the account holds only what the run was meant to make");
    return 0;
  }
  if (cmd === "clean-leftovers") {
    const problems = await cleanLeftoversStep(cf, need("SURFACE_HOSTNAME"), log);
    if (problems.length) {
      for (const p of problems) console.error(`clean-leftovers: ${p}`);
      return 1;
    }
    console.log("clean-leftovers: none left");
    return 0;
  }
  console.error("usage: bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy | remove-made | cleanup | clean-leftovers");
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

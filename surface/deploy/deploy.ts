// The surface's deploy (surface/README.md, Deploy), in jobs of the surface workflow:
//
//   web, web-check  (surface-web and surface-web-check: no Cloudflare credentials, no environment, two
//             runners that share nothing) the web app bundled from source and the vendored packages by
//             this repository's own bundler (build.ts web-digest), nothing installed; each gives its
//             digest. No artifact: the trusted job builds the same bytes itself and needs them to agree.
//   deploy    (surface-deploy: the protected environment, this repository's code only, nothing
//             installed, Bun with the empty pinned config) the run's own conditions checked (no
//             symbolic link under surface/, no preload); the web app and the Worker bundled here from
//             this checkout, the web build equal to both runners' digests and its rules; the account's
//             inventory before the setup writes anything; the setup, each object it makes recorded; the
//             live self-test on a first deploy; Access read back; the full probe set as a preflight; one
//             narrow token; the canary (a Pages preview, deleted after, and a Worker of its own name,
//             deleted after); what is live kept (the production deployment, the Worker's version, its
//             migration tag and store namespace); the real uploads, read back and probed where they
//             take traffic, and rolled back by the API if any probe fails; the token revoked in a
//             finally.
//   cleanup   (surface-cleanup: always; no artifacts, the deploy job's outputs only) the run's token
//             revoked; the run's canary script and any canary deployment deleted; each object the run
//             made and left named, and the ones that weren't meant to last removed; the account listed
//             again and compared with the deploy job's inventory, every Pages deployment and alias
//             probed for Access's challenge; then the read-back again.
//
// Run: bun --no-install --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy | cleanup
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bundleWorker, buildWeb, readWebPin, runProblems, webSettings, type WebSettings } from "./build";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
import { deploymentHostsOf, differences, inventory, parseInventory, standingProblems, type Inventory } from "./inventory";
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
  type AppKind,
  type Created,
  type Log,
  type SetupResult,
} from "./setup";
import { anonymous, probeAll, probesFor, probeSet, workersDevGate, workersDevOff } from "./smoke";
import {
  afterUploadProblems,
  canary,
  canaryName,
  canaryWorkerDeploy,
  CANARY_PATTERN,
  checkedWeb,
  classProblems,
  deleteCanaryWorker,
  deletePagesDeployment,
  ensureRoute,
  HEADERS_FILE,
  liveProduction,
  liveWorker,
  migrationProblem,
  pagesDeploy,
  rollBack,
  sha256Hex,
  workerConfig,
  workerDeploy,
  type Kept,
} from "./upload";
import { liveSelfTest, selfTestRecord, SELFTEST_PATTERN } from "./selftest";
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

// The run's record of what it made (item 8): kept in the job's outputs after each object, so a run that
// dies anywhere leaves its list for the cleanup.
export function runObjects(output: (name: string, value: string) => void) {
  const list: Created[] = [];
  return {
    list,
    record(c: Created) {
      if (list.some((x) => x.kind === c.kind && x.id === c.id)) return;
      list.push(c);
      output("created", JSON.stringify(list));
    },
  };
}

// The trusted job, whole. Nothing is sent to Cloudflare until the run's own conditions hold, the web
// app built here equals both build runners' and passes its rules, and the Worker is bundled from this
// checkout; the inventory is taken before the setup's first write; nothing real is uploaded until the
// live self-test has passed once on the account, Access reads back right, the preflight probes pass and
// the canary passes; the real uploads are probed live and rolled back if any probe fails; and the narrow
// token is revoked whatever happened.
export async function deploy(cf: Cf, i: DeployInput, d: DeployDeps): Promise<void> {
  const cond = (d.runCheck ?? (() => runProblems()))();
  if (cond.length) throw new Error(`the run's own conditions fail; nothing is built or sent: ${cond.join("; ")}`);
  const web = checkedWeb(await (d.webBuild ?? buildWeb)(i.web), { runnerDigests: i.runnerDigests, headersText: i.headersText, pinned: i.webPin });
  d.log(`the web app (${web.size} files): bundled here from source and the vendored packages, the reviewed bytes pinned in surface/app/web.pin.json, the same as both build runners', and its rules hold`);
  const cfg = workerConfig(i.wranglerToml);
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
  const made = runObjects(d.output);
  const r: SetupResult = await setup(cf, i.host, i.team, i.owner, d.log, { wait: d.wait, polls: d.polls, record: made.record });
  d.output("account_id", r.accountId);
  const retries = d.canaryRetries ?? 6;
  const want = { host: i.host, pages: r.pages, owner: i.owner, zone: r.zoneId, auds: r.auds };
  const before = await protectionProblems(cf, r.accountId, { ...want, workerMayBeAbsent: true });
  if (before.length) throw new Error(`Access is not as the setup made it; nothing is minted or uploaded: ${before.join("; ")}`);
  d.log("Access read back: the three applications, their policies and coverage, the CNAME, the custom domain, the Worker's settings");
  // Item 9: the live self-test, before any real upload, until it has passed once on this account.
  const recorded = await selfTestRecord(cf, acct);
  if (recorded) d.log(`the live self-test: passed on this account before (${recorded})`);
  else {
    d.log("the live self-test: not passed on this account yet; running it on throwaway names before anything real is uploaded");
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
      compatibilityDate: cfg.compatibilityDate,
      fetch: d.fetch,
      wait: d.wait,
      retries,
      record: made.record,
      log: d.log,
      now: d.now,
    });
  }
  // Item 1b: the full probe set as a preflight, before any upload: any failure stops the run here.
  const canaryWorker = canaryName(i.run);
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
  (d.mask ?? mask)(token.value);
  d.output("token_id", token.id);
  made.record({ kind: "token", id: token.id, name: token.name, lasting: false });
  d.log(`the narrow token ${token.name}: minted until ${token.expires}`);
  try {
    const narrow = (d.narrow ?? ((t: string) => cloudflare(t, d.apiFetch ?? d.fetch)))(token.value);
    await uploads(narrow, cf, r, i, d, { web, bundle, cfg, keys: keysLine(keys), canaryWorker, record: made.record, retries });
  } finally {
    await revoke(cf, r.accountId, token.id, "deploy");
    d.log("the narrow token: revoked");
  }
  if (i.piBox) {
    const t = await mint(cf, "pi", r.accountId, null, d.now(), i.run, i.attempt);
    (d.mask ?? mask)(t.value);
    made.record({ kind: "token", id: t.id, name: t.name, lasting: false });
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

// After a failed live probe, whether each failing URL is closed now: Access's challenge, or nothing
// served there (a 404 with no deployment behind it); a workers.dev URL, error 1042.
async function stillOpen(fetchFn: Fetch, failed: string[], team: string, auds: Record<AppKind, string>): Promise<string[]> {
  const open: string[] = [];
  for (const f of failed) {
    const m = /^(anonymous|workers\.dev) (https:\/\/\S+?):/.exec(f);
    if (!m) continue;
    const url = m[2];
    if (m[1] === "workers.dev") {
      if (!(await workersDevOff(fetchFn, url)).ok) open.push(url);
      continue;
    }
    if ((await Promise.all(Object.values(auds).map((a) => anonymous(fetchFn, url, team, a)))).some((v) => v.ok)) continue;
    try {
      const res = await fetchFn(url, { method: "GET", redirect: "manual" });
      await res.body?.cancel().catch(() => {});
      if (res.status !== 404) open.push(url);
    } catch {
      open.push(url);
    }
  }
  return open;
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
  // The canary (held round 3, item 3; review round 1 of pull request 97, items 1d and 7): a Pages
  // preview deployment on its own branch, probed at its own host and the canary alias and deleted in a
  // finally; and a Worker of its own run's name, recorded before its upload, deleted in a finally.
  const c = canary();
  d.output("canary_worker", a.canaryWorker);
  a.record({ kind: "worker script", id: a.canaryWorker, name: a.canaryWorker, lasting: false });
  let preview: Awaited<ReturnType<typeof pagesDeploy>> | null = null;
  let failed: string[] = [];
  try {
    preview = await pagesDeploy(narrow, acct, PROJECT, c.files, { branch: CANARY_BRANCH, commit: i.commit, message: "surface canary" }, api);
    d.output("deployment_canary", preview.id);
    a.record({ kind: "pages deployment", id: preview.id, name: `the canary preview ${preview.id}`, lasting: false });
    // An earlier attempt of this run may have left its canary script: removed first, by the same rule.
    await deleteCanaryWorker(narrow, acct, r.zoneId, a.canaryWorker);
    const answered = await canaryWorkerDeploy(narrow, acct, a.canaryWorker, c.worker, a.cfg.compatibilityDate);
    d.log(`the canary: a Pages preview (the canary branch) and the Worker ${a.canaryWorker}; nothing live replaced`);
    const hosts = [`${CANARY_BRANCH}.${r.pages}`, ...deploymentHosts(r.pages, preview)];
    failed = await probeAll(d.fetch, probesFor(i.host, r.pages, [...new Set(hosts)]), r.teamDomain, r.auds, d.log, { retries: a.retries, wait: d.wait, retryAll: true });
    failed.push(...(await workersDevGate(cf, acct, answered, d.fetch, { marker: c.marker, wait: d.wait, log: d.log })));
  } finally {
    if (preview && (await deletePagesDeployment(narrow, acct, PROJECT, preview.id))) d.log(`the canary preview ${preview.id}: deleted`);
    if (await deleteCanaryWorker(narrow, acct, r.zoneId, a.canaryWorker)) d.log(`the canary Worker ${a.canaryWorker}: deleted`);
  }
  if (failed.length) throw new Error(`the canary was reachable without Access's challenge, or workers.dev was not shown off; nothing real is uploaded: ${failed.join("; ")}`);
  d.log("the canary passed: Access challenges its preview and alias, and the API and error 1042 show its workers.dev off (this proves Access and the account's settings on a throwaway script, not the real deploy)");
  // Item 1c: what is live, kept before the real upload; item 7: the migrations checked against it.
  const kept: Kept = { pages: await liveProduction(cf, acct, PROJECT), worker: await liveWorker(cf, acct, WORKER) };
  const migration = migrationProblem(a.cfg, kept.worker);
  if (migration) throw new Error(migration);
  d.output("kept_pages", kept.pages ?? "");
  d.output("kept_worker", kept.worker.version ?? "");
  d.log(`kept before the upload: Pages ${kept.pages ?? "(no production deployment yet)"}, the Worker's version ${kept.worker.version ?? "(no Worker yet)"}, its migration tag ${kept.worker.tag ?? "(none)"}`);
  let real: Awaited<ReturnType<typeof pagesDeploy>> | null = null;
  let route: { made: boolean; id: string } | null = null;
  let problems: string[] = [];
  let answered = "";
  try {
    real = await pagesDeploy(narrow, acct, PROJECT, a.web, { branch: "main", commit: i.commit, message: `surface ${i.commit.slice(0, 12)}` }, api);
    d.output("deployment_real", real.id);
    a.record({ kind: "pages deployment", id: real.id, name: `the production deployment ${real.id}`, lasting: true });
    answered = await workerDeploy(
      narrow,
      acct,
      WORKER,
      a.bundle,
      a.cfg,
      { SNAPSHOT_PUBLIC_KEYS: a.keys, ACCESS_TEAM_DOMAIN: r.teamDomain, ACCESS_AUD: r.aud, APP_ORIGIN: `https://${i.host}` },
      kept.worker,
    );
    if (!kept.worker.exists) a.record({ kind: "worker script", id: WORKER, name: WORKER, lasting: true });
    route = await ensureRoute(narrow, r.zoneId, pattern, WORKER);
    if (route.made) a.record({ kind: "worker route", id: route.id, name: pattern, lasting: true });
    await putSecret(narrow, acct, "OWNER_EMAIL", i.owner);
    d.log("the real web build and Worker: uploaded; OWNER_EMAIL set (not shown)");
    // Read back what was deployed, the migration tag and the store's namespace, and Access again.
    const dep = await deployedProblems(cf, acct, { keys: a.keys, team: r.teamDomain, aud: r.aud, origin: `https://${i.host}` });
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
  // Item 1c: put back what was live, through the API, then probe again that what was exposed is closed.
  d.log(`the real deployment failed: ${problems.join("; ")}; rolling back`);
  const done = await rollBack(narrow, acct, { project: PROJECT, kept, made: { pages: real?.id ?? null, route, worker: WORKER, zone: r.zoneId }, commit: i.commit, fetchFn: api });
  for (const line of done) d.log(`rollback: ${line}`);
  // The closed page, when there was nothing to go back to, is a deployment this run made and leaves.
  const nowLive = await liveProduction(cf, acct, PROJECT);
  if (nowLive && nowLive !== kept.pages) a.record({ kind: "pages deployment", id: nowLive, name: `the closed page ${nowLive}`, lasting: true });
  const open = await stillOpen(d.fetch, problems, r.teamDomain, r.auds);
  throw new Error(
    `the real deployment failed and was rolled back (${done.join("; ") || "nothing had changed"}); ${open.length ? `STILL OPEN after the rollback: ${open.join(", ")}` : "the exposed URLs are closed again"}: ${problems.join("; ")}`,
  );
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

// A recorded object that wasn't meant to last, removed, each only by the rule for its kind and name: a
// token the surface minted, a canary preview (never the production deployment), a canary or self-test
// script with no route or custom domain, a self-test or attach route, application, policy or service
// token by its run's name.
async function remove(cf: Cf, acct: string, zone: string, c: Created): Promise<void> {
  const A = `/accounts/${acct}`;
  const named = /^surface (selftest|attach-consumer) run \d+ attempt \d+$/.test(c.name);
  switch (c.kind) {
    case "token":
      return revoke(cf, acct, c.id);
    case "pages deployment": {
      if ((await liveProduction(cf, acct, PROJECT)) === c.id) throw new Error(`${c.name} is the live production deployment; not removed`);
      await deletePagesDeployment(cf, acct, PROJECT, c.id);
      return;
    }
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
      if (!/\/surface-selftest-\d+\*$/.test(c.name)) throw new Error(`the route ${c.name} is not a self-test route; not removed`);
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
// the run's canary script and any canary preview deleted; each object the run recorded named when it is
// still there, and removed when it wasn't meant to last; the account listed again and compared with the
// deploy job's inventory, what the plan requires of it checked, and every Pages deployment's hosts
// probed for Access's challenge. The problems, empty when the account holds exactly what the run was
// meant to make.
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
  // Item 7: only this run's canary script, by the canary rule.
  if (i.canaryWorker) {
    try {
      if (await deleteCanaryWorker(cf, acct, zoneId || null, i.canaryWorker)) log(`the canary Worker ${i.canaryWorker} was still there: deleted`);
    } catch (e) {
      problems.push(`the canary Worker ${i.canaryWorker}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // Item 1d: every non-production deployment on the canary branch, deleted.
  try {
    for (const dep of await cf.list<{ id: string; environment?: string; deployment_trigger?: { metadata?: { branch?: string } } }>(`/accounts/${acct}/pages/projects/${PROJECT}/deployments`, 25))
      if (dep.environment !== "production" && dep.deployment_trigger?.metadata?.branch === CANARY_BRANCH) {
        await deletePagesDeployment(cf, acct, PROJECT, dep.id);
        log(`a canary preview ${dep.id} was still there: deleted`);
      }
  } catch (e) {
    if (!(e instanceof CfError && e.status === 404)) throw e;
  }
  // Item 8: each object the run made, named when still there; removed when it wasn't meant to last.
  for (const c of parseCreated(i.created).filter((x) => !(x.kind === "worker script" && x.id === i.canaryWorker))) {
    if (!(await present(cf, acct, zoneId, c))) continue;
    if (c.lasting) {
      if (!i.deployPassed) log(`left by this failed run, as the setup or the deploy means it to last: ${c.kind} ${c.name}`);
      continue;
    }
    try {
      await remove(cf, acct, zoneId, c);
      log(`left by this run and not meant to last: ${c.kind} ${c.name}, removed`);
    } catch (e) {
      problems.push(`${c.kind} ${c.name} was left by this run and could not be removed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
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
  const created = parseCreated(i.created);
  const plan = { host: i.host, pages, owner: i.owner, deployments: [...new Set([...i.deployments, ...created.filter((c) => c.kind === "pages deployment" && c.lasting).map((c) => c.id)])] };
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
    const { audsOf } = await import("./setup");
    const auds = await audsOf(cf, acct);
    const hosts = [...new Set(deploymentHostsOf(after).flatMap((x) => x.hosts))].filter((h) => h !== pages && h.endsWith(`.${pages}`));
    const bad = await probeAll(o.fetch, probesFor(i.host, pages, hosts), team, auds, log, { retries: o.retries ?? 3, wait: o.wait ?? ((ms) => new Promise((r) => setTimeout(r, ms))) });
    problems.push(...bad.map((b) => `a Pages deployment's host is not behind Access: ${b}`));
  }
  // The read-back again (fix 4: the CNAME's target and proxied flag among it), the Worker required once
  // the run uploaded the real one.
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
      { output: ghOutput, log, fetch: fetchFn, now: () => Date.now(), wait },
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
  console.error("usage: bun --no-install --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy | cleanup");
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

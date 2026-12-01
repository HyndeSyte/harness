// The surface's deploy steps around wrangler (surface/README.md, Deploy). Cloudflare's own tool does every
// upload and deploy; this only orders the steps, reads back what wrangler says, and decides. No uploader
// of its own, no secret printed, and no recovery machinery (round 2 of pull request 106): a failure stops
// the run with one line naming why, what was live before it, and how to roll back by hand.
//
// The push-to-main deploy (.github/workflows/surface.yml, job surface-deploy):
//   bun surface/release.ts gate      the switch is exactly "true" and surface-production exists, limited
//                                    to the branch main (GitHub's API, read only)
//   bun surface/release.ts record    before anything changes: the live Worker version id, its secret
//                                    names, and the live Pages production deployment id, kept in
//                                    SURFACE_STATE. With --need-worker (the deploy job) it stops when no
//                                    Worker exists yet: the secrets workflow creates it
//   bun surface/release.ts code      the Worker's code only: `wrangler deploy` with the two routes and no
//                                    secrets file, so every secret stays as it is (wrangler keeps them);
//                                    then read back: a new version is live, tagged with this build, with
//                                    the same secret names as before
//   bun surface/release.ts failed    after any failure: the one line (why, both recorded ids, the
//                                    dashboard steps to roll back by hand)
//
// The secrets workflow (.github/workflows/surface-secrets.yml, run by hand, the only place secrets are set):
//   bun surface/release.ts gate, then record, then
//   bun surface/release.ts secrets   one new version carrying the full expected secret set (`wrangler
//                                    versions upload --secrets-file`), any extra secret removed with
//                                    `wrangler versions secret delete` (each a new version built on the
//                                    newest, never deployed), the names of the exact version to deploy
//                                    compared, and that version id deployed once (`wrangler versions
//                                    deploy <id>@100%`). With no Worker yet: `wrangler deploy
//                                    --secrets-file` with the routes (a version upload can't apply the
//                                    Durable Object migration), and its names compared after.
//
// Every wrangler command and flag here was checked against the pinned wrangler's own source (4.156.2, in
// surface/worker/workerd's lockfile): see the README, Deploy, "The wrangler commands".

import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

export const WORKER = "surface-snapshot";
export const ENVIRONMENT = "surface-production";
export const PAGES_PROJECT = "surface";

export class Failed extends Error {}
const fail = (what: string): never => {
  throw new Failed(what);
};

export type RunResult = { code: number; stdout: string; stderr: string };
// Runs wrangler with these arguments (the pinned one, from surface/worker/workerd's lockfile).
export type Wrangler = (args: string[]) => Promise<RunResult>;
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// --- the gate (round 1 fix 6, kept as it was) --------------------------------------------------------

// The switch: the repository variable SURFACE_DEPLOY, exactly "true" (the job's own `if` compares
// without regard to case, so this checks it again exactly).
export function switchProblem(value: string | undefined): string | null {
  return value === "true" ? null : `the repository variable SURFACE_DEPLOY is ${JSON.stringify(value ?? "")}, not exactly "true"`;
}

// The environment, read through GitHub's API: it exists, deploys only from selected branches, and the
// one rule is the branch main.
export async function environmentProblem(fetchFn: Fetch, repo: string, token: string): Promise<string | null> {
  const get = async (path: string) => {
    let res: Response;
    try {
      res = await fetchFn(`https://api.github.com/repos/${repo}${path}`, {
        headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" },
      });
    } catch {
      return { status: 0, body: null as unknown };
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {}
    return { status: res.status, body };
  };
  const env = await get(`/environments/${ENVIRONMENT}`);
  if (env.status === 404) return `the ${ENVIRONMENT} environment does not exist`;
  if (env.status !== 200) return `the ${ENVIRONMENT} environment could not be read (HTTP ${env.status})`;
  const policy = (env.body as { deployment_branch_policy?: { protected_branches?: unknown; custom_branch_policies?: unknown } | null })?.deployment_branch_policy;
  if (!policy || policy.custom_branch_policies !== true || policy.protected_branches !== false)
    return `the ${ENVIRONMENT} environment is not limited to selected branches`;
  const rules = await get(`/environments/${ENVIRONMENT}/deployment-branch-policies?per_page=100`);
  if (rules.status !== 200) return `the ${ENVIRONMENT} environment's branch rules could not be read (HTTP ${rules.status})`;
  const list = (rules.body as { branch_policies?: unknown })?.branch_policies;
  if (!Array.isArray(list)) return `the ${ENVIRONMENT} environment's branch rules could not be read`;
  const ok = list.length === 1 && (list[0] as { name?: unknown }).name === "main" && ((list[0] as { type?: unknown }).type ?? "branch") === "branch";
  return ok ? null : `the ${ENVIRONMENT} environment's branch rule is not exactly the branch main`;
}

// --- what is live, recorded before anything changes -------------------------------------------------

export type Live = { worker: string | null; pages: string | null; secrets: string[] | null };

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

// The live Worker version: the one version at 100% (null when the Worker has never been deployed).
export async function liveWorker(wrangler: Wrangler): Promise<string | null> {
  const r = await wrangler(["deployments", "status", "--name", WORKER, "--json"]);
  if (r.code !== 0) {
    if (/has no deployments|does not exist|script_not_found|\b10007\b/i.test(`${r.stdout}\n${r.stderr}`)) return null;
    return fail("the live Worker version could not be read (wrangler deployments status failed)");
  }
  const d = parseJson(r.stdout) as { versions?: { version_id?: unknown; percentage?: unknown }[] } | undefined;
  const versions = d?.versions;
  if (!Array.isArray(versions) || versions.length !== 1 || versions[0].percentage !== 100 || typeof versions[0].version_id !== "string")
    return fail("the live Worker deployment is not one version at 100%");
  return versions[0].version_id;
}

const CF = "https://api.cloudflare.com/client/v4";

// The live Pages production deployment: the project's canonical deployment (null before the first).
export async function livePages(fetchFn: Fetch, token: string, account: string, project: string): Promise<string | null> {
  let ok = false;
  let status = 0;
  let result: unknown;
  try {
    const res = await fetchFn(`${CF}/accounts/${encodeURIComponent(account)}/pages/projects/${encodeURIComponent(project)}`, { headers: { authorization: `Bearer ${token}` } });
    status = res.status;
    const body = (parseJson(await res.text()) ?? {}) as { success?: unknown; result?: unknown };
    ok = res.ok && body.success === true;
    result = body.result;
  } catch {}
  if (!ok) return fail(`the live Pages deployment could not be read (HTTP ${status})`);
  const canonical = (result as { canonical_deployment?: { id?: unknown } | null })?.canonical_deployment;
  if (canonical === null || canonical === undefined) return null;
  if (typeof canonical.id !== "string" || !canonical.id) return fail("the live Pages deployment has no id");
  return canonical.id;
}

export async function record(wrangler: Wrangler, fetchFn: Fetch, s: { token: string; account: string; needWorker: boolean }): Promise<Live> {
  const worker = await liveWorker(wrangler);
  if (worker === null && s.needWorker)
    fail("the Worker does not exist yet: run the surface-secrets workflow once first (surface/README.md, One-time setup); nothing was changed");
  const secrets = worker === null ? null : await secretNames(wrangler, worker);
  const pages = await livePages(fetchFn, s.token, s.account, PAGES_PROJECT);
  return { worker, pages, secrets };
}

// --- the Worker's code only (round 2, item 2) ------------------------------------------------------

// The Worker's two routes on the app's hostname: the owner's /latest and the exporter's /snapshot (each
// with a * so a query string still reaches the Worker, which enforces the exact paths itself).
export const routesFor = (hostname: string) => [`${hostname}/latest*`, `${hostname}/snapshot*`];

// `wrangler deploy`: the code and wrangler.toml's bindings, the routes, and no --secrets-file. The pinned
// wrangler sends keep_bindings ["secret_text", "secret_key"] on every deploy (its source: "Never delete
// secret bindings when deploying. Inherit unchanged secrets from the previous Worker Version"), so the
// new version carries the live secrets unchanged.
export function codeDeployArgs(hostname: string, tag: string): string[] {
  return ["deploy", ...routesFor(hostname).flatMap((r) => ["--route", r]), "--tag", tag, "--message", `surface ${tag}`];
}

export async function deployCode(wrangler: Wrangler, s: { hostname: string; tag: string; recorded: Live }): Promise<string> {
  if (s.recorded.worker === null || s.recorded.secrets === null) return fail("no live Worker was recorded");
  const r = await wrangler(codeDeployArgs(s.hostname, s.tag));
  if (r.code !== 0) fail("wrangler deploy of the Worker's code failed");
  const live = await liveWorker(wrangler);
  if (live === null || live === s.recorded.worker) return fail("wrangler deploy finished but no new Worker version is live");
  const v = await view(wrangler, live);
  if (v.annotations?.["workers/tag"] !== s.tag) fail(`the live Worker version ${live} is not this build's (tag ${s.tag})`);
  const names = await secretNames(wrangler, live);
  if (names.join(" ") !== s.recorded.secrets.join(" "))
    fail(`the code deploy changed the Worker's secret names: before ${s.recorded.secrets.join(" ") || "none"}, now ${names.join(" ") || "none"}`);
  return live;
}

// --- secrets, set only by the secrets workflow (round 2, item 2) ------------------------------------

// The Worker's settings, by name, from the secrets workflow's environment. PUBLISHER_TOKEN_PREVIOUS only
// during a rotation (when the environment has it).
export const REQUIRED_SECRETS = [
  "OWNER_EMAIL",
  "PUBLISHER_CLIENT_ID",
  "PUBLISHER_TOKEN",
  "EXPORTER_ROTATION",
  "ACCESS_TEAM_DOMAIN",
  "ACCESS_AUD",
  "APP_ORIGIN",
  "SNAPSHOT_PUBLIC_KEYS",
] as const;
export const OPTIONAL_SECRETS = ["PUBLISHER_TOKEN_PREVIOUS"] as const;
const ROTATION = /^(idle|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z)$/;

export function secretsFrom(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of REQUIRED_SECRETS) {
    const v = (env[name] ?? "").trim();
    if (!v) fail(`the Worker setting ${name} is blank`);
    out[name] = v;
  }
  for (const name of OPTIONAL_SECRETS) {
    const v = (env[name] ?? "").trim();
    if (v) out[name] = v;
  }
  if (!ROTATION.test(out.EXPORTER_ROTATION)) fail('the rotation record (SURFACE_EXPORTER_ROTATION) is neither "idle" nor an ISO time in UTC');
  return out;
}

type Version = { id?: unknown; annotations?: Record<string, unknown>; metadata?: { created_on?: unknown }; resources?: { bindings?: unknown } };

// The recent versions, oldest first (the pinned wrangler sorts `versions list` by created_on), newest last.
async function versions(wrangler: Wrangler): Promise<Version[]> {
  const r = await wrangler(["versions", "list", "--name", WORKER, "--json"]);
  const list = r.code === 0 ? parseJson(r.stdout) : undefined;
  if (!Array.isArray(list)) return fail("the Worker's versions could not be read");
  return list as Version[];
}
async function view(wrangler: Wrangler, id: string): Promise<Version> {
  const r = await wrangler(["versions", "view", id, "--name", WORKER, "--json"]);
  const v = r.code === 0 ? (parseJson(r.stdout) as Version | undefined) : undefined;
  if (!v || typeof v !== "object") return fail(`Worker version ${id} could not be read`);
  return v;
}
// A version's secret names, sorted.
export async function secretNames(wrangler: Wrangler, id: string): Promise<string[]> {
  const bindings = (await view(wrangler, id)).resources?.bindings;
  if (!Array.isArray(bindings)) return fail(`the secrets of Worker version ${id} could not be read`);
  return bindings
    .filter((b: { type?: unknown }) => b?.type === "secret_text" || b?.type === "secret_key")
    .map((b: { name?: unknown }) => String(b.name))
    .sort();
}

const tagOf = (v: Version) => v.annotations?.["workers/tag"];

// The newest versions must be exactly these tags, in this order, with nothing after them: so each version
// is the one this run made, and each delete was built on the one before it (`wrangler versions secret
// delete` patches the account's newest version, `/versions/latest`, not the deployed one).
async function newestAre(wrangler: Wrangler, tags: string[]): Promise<string[]> {
  const list = await versions(wrangler);
  const tail = list.slice(-tags.length);
  if (tail.length !== tags.length || tail.some((v, i) => tagOf(v) !== tags[i] || typeof v.id !== "string"))
    return fail(`the newest Worker versions are not this run's (${tags.join(", ")}): another upload happened meanwhile, or one of this run's is missing`);
  if (list.filter((v) => tags.includes(String(tagOf(v)))).length !== tags.length) return fail(`a Worker version tag of this run (${tags.join(", ")}) is used twice`);
  return tail.map((v) => v.id as string);
}

export type SecretsRun = { id: string; deleted: string[]; first: boolean };

// The secrets workflow's whole Worker step, given the secrets file it wrote and the expected names.
export async function setSecrets(
  wrangler: Wrangler,
  s: { file: string; expected: string[]; tag: string; hostname: string; recorded: Live },
): Promise<SecretsRun> {
  const want = [...s.expected].sort();
  const same = (names: string[]) => names.join(" ") === want.join(" ");
  if (s.recorded.worker === null) {
    // No Worker yet: one deploy creates it with the code, the routes, the migration and every secret.
    const r = await wrangler([...codeDeployArgs(s.hostname, s.tag), "--secrets-file", s.file]);
    if (r.code !== 0) fail("the first wrangler deploy (code, routes and secrets) failed");
    const live = await liveWorker(wrangler);
    if (live === null) return fail("the first deploy finished but no Worker version is live");
    const names = await secretNames(wrangler, live);
    if (!same(names)) fail(`the first Worker version holds other secrets than expected: it holds ${names.join(" ")}, expected ${want.join(" ")}`);
    return { id: live, deleted: [], first: true };
  }
  // One new version: the code from main and every expected secret (others it inherits are removed below).
  const up = await wrangler(["versions", "upload", "--secrets-file", s.file, "--tag", s.tag, "--message", `surface secrets ${s.tag}`]);
  if (up.code !== 0) fail("wrangler versions upload (the secrets) failed");
  const [uploaded] = await newestAre(wrangler, [s.tag]);
  const held = await secretNames(wrangler, uploaded);
  const missing = want.filter((n) => !held.includes(n));
  if (missing.length) fail(`the uploaded Worker version lacks ${missing.join(", ")}`);
  const extras = held.filter((n) => !want.includes(n));
  const tags = [s.tag];
  for (const [i, name] of extras.entries()) {
    const tag = `${s.tag}.d${i + 1}`;
    const r = await wrangler(["versions", "secret", "delete", name, "--name", WORKER, "--tag", tag, "--message", `surface secrets: delete ${name}`]);
    if (r.code !== 0) fail(`wrangler versions secret delete ${name} failed`);
    tags.push(tag);
    await newestAre(wrangler, tags);
  }
  const chain = await newestAre(wrangler, tags);
  const id = chain[chain.length - 1];
  const names = await secretNames(wrangler, id);
  if (!same(names)) fail(`the Worker version to deploy (${id}) holds other secrets than expected: it holds ${names.join(" ")}, expected ${want.join(" ")}`);
  const d = await wrangler(["versions", "deploy", `${id}@100%`, "--name", WORKER, "--message", `surface secrets ${s.tag}`, "--yes"]);
  if (d.code !== 0) fail(`wrangler versions deploy of version ${id} failed`);
  if ((await liveWorker(wrangler)) !== id) fail(`Worker version ${id} is not the live one after its deploy`);
  return { id, deleted: extras, first: false };
}

// --- the failure line (round 2, item 1) ------------------------------------------------------------

// One line: why, what was live before the run, and how to roll back by hand. No rollback is made here.
export function failureLine(why: string, recorded: Live | null): string {
  if (recorded === null) return `Surface deploy failed: ${why}. It stopped before recording what was live, so nothing was changed.`;
  const w = recorded.worker;
  const p = recorded.pages;
  const ids = `Before this run: Worker version ${w ?? "none"}, Pages deployment ${p ?? "none"}.`;
  const steps: string[] = [];
  if (w) steps.push(`Workers: Workers & Pages, ${WORKER}, Deployments, roll back to version ${w}`);
  if (p) steps.push(`Pages: Workers & Pages, ${PAGES_PROJECT}, Deployments, production deployment ${p}, Rollback`);
  const none = !w && !p ? " This was the first deploy: there is nothing to roll back to." : !w ? " The Worker had no earlier version: nothing to roll back to there." : !p ? " Pages had no earlier production deployment: nothing to roll back to there." : "";
  const hand = steps.length ? ` To roll back by hand in Cloudflare's dashboard (only what this run changed): ${steps.join("; ")}.` : "";
  return `Surface deploy failed: ${why}. ${ids}${hand}${none}`;
}

// --- the command line -------------------------------------------------------------------------------

const need = (name: string): string => {
  const v = (process.env[name] ?? "").trim();
  if (!v) fail(`${name} is not set`);
  return v;
};

function realWrangler(): Wrangler {
  const bin = new URL("./worker/workerd/node_modules/.bin/wrangler", import.meta.url).pathname;
  const cwd = new URL("./worker", import.meta.url).pathname;
  return async (args) => {
    const p = Bun.spawn([bin, ...args], { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "true" } });
    const [stdout, stderr, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, stdout, stderr };
  };
}

const readState = (): Live => JSON.parse(readFileSync(need("SURFACE_STATE"), "utf8")) as Live;

async function main(cmd: string | undefined, flags: string[]): Promise<void> {
  if (cmd === "gate") {
    const s = switchProblem(process.env.SURFACE_DEPLOY);
    if (s) fail(s);
    const e = await environmentProblem(fetch, need("GITHUB_REPOSITORY"), need("GITHUB_TOKEN"));
    if (e) fail(`${e} (surface/README.md, One-time setup)`);
    console.log(`gate: SURFACE_DEPLOY is "true" and ${ENVIRONMENT} is limited to main`);
  } else if (cmd === "record") {
    const live = await record(realWrangler(), fetch, { token: need("CLOUDFLARE_API_TOKEN"), account: need("CLOUDFLARE_ACCOUNT_ID"), needWorker: flags.includes("--need-worker") });
    writeFileSync(need("SURFACE_STATE"), JSON.stringify(live));
    console.log(`record: live Worker version ${live.worker ?? "none"}, live Pages deployment ${live.pages ?? "none"}`);
  } else if (cmd === "code") {
    const id = await deployCode(realWrangler(), { hostname: need("SURFACE_HOSTNAME"), tag: need("SURFACE_BUILD_ID"), recorded: readState() });
    console.log(`code: Worker version ${id} is live, this build's code, its secrets as they were`);
  } else if (cmd === "secrets") {
    const file = need("SURFACE_SECRETS_FILE");
    try {
      const values = secretsFrom(process.env);
      writeFileSync(file, JSON.stringify(values), { mode: 0o600 });
      const r = await setSecrets(realWrangler(), { file, expected: Object.keys(values), tag: need("SURFACE_TAG"), hostname: need("SURFACE_HOSTNAME"), recorded: readState() });
      console.log(
        `secrets: Worker version ${r.id} is live with exactly ${Object.keys(values).sort().join(" ")} (values not shown)${r.deleted.length ? `; removed ${r.deleted.join(", ")}` : ""}${r.first ? "; the Worker's first deploy" : ""}`,
      );
    } finally {
      rmSync(file, { force: true });
    }
  } else if (cmd === "failed") {
    const stateFile = process.env.SURFACE_STATE;
    const recorded = stateFile && existsSync(stateFile) ? readState() : null;
    const resultFile = process.env.SURFACE_RESULT;
    const why = (resultFile && existsSync(resultFile) ? readFileSync(resultFile, "utf8").trim() : "") || "a step failed (see the run's log)";
    console.log(`::error::${failureLine(why, recorded)}`);
    process.exit(1);
  } else fail(`unknown command ${JSON.stringify(cmd ?? "")}`);
}

if (import.meta.main) {
  try {
    await main(process.argv[2], process.argv.slice(3));
  } catch (e) {
    const what = e instanceof Failed ? e.message : "the release step itself failed";
    console.log(`::error::${what}`);
    // The reason, for the failure line (release.ts failed).
    const result = process.env.SURFACE_RESULT;
    if (result) writeFileSync(result, `${what}\n`);
    process.exit(1);
  }
}

// The deploy job's steps around wrangler (surface/README.md, Deploy; round 1 of pull request 106, fixes
// 3, 4 and 6). Cloudflare's own tool does every upload and deploy; this only orders the steps, reads
// back what wrangler and the APIs say, and decides. No uploader of its own, no secret printed.
//
//   bun surface/release.ts gate       the switch is exactly "true" and the surface-production environment
//                                     exists, limited to the branch main (GitHub's API, read only)
//   bun surface/release.ts record     before anything changes: the live Worker version id and the live
//                                     Pages production deployment id, kept in SURFACE_STATE
//   bun surface/release.ts secrets    the Worker's settings, written to SURFACE_SECRETS_FILE (mode 600)
//                                     for `wrangler versions upload --secrets-file`
//   bun surface/release.ts prepare    the version that upload made (by its tag): its secret names compared
//                                     with the expected list, extras deleted explicitly (one new version,
//                                     not deployed), compared again; its id kept for go-live
//   bun surface/release.ts go-live    that one version deployed once, at 100%
//   bun surface/release.ts rollback   after a failure: the Worker back to the recorded version (wrangler
//                                     rollback) and Pages production back to the recorded deployment,
//                                     each only if it changed; one line naming both ids
//
// Every step before go-live changes nothing live: a version upload is not deployed, and a secret deleted
// with `wrangler versions secret bulk` makes a new version, also not deployed.

import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";

export const WORKER = "surface-snapshot";
export const ENVIRONMENT = "surface-production";

export class Failed extends Error {}
const fail = (what: string): never => {
  throw new Failed(what);
};

export type RunResult = { code: number; stdout: string; stderr: string };
// Runs wrangler with these arguments (the pinned one, from surface/worker/workerd's lockfile).
export type Wrangler = (args: string[]) => Promise<RunResult>;
export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

// --- fix 6: the gate --------------------------------------------------------------------------------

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

// --- fix 4: what is live, recorded before anything changes ------------------------------------------

export type Live = { worker: string | null; pages: string | null };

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
    return fail("the live Worker deployment is not one version at 100%, so there is no single version to roll back to");
  return versions[0].version_id;
}

const CF = "https://api.cloudflare.com/client/v4";
async function cf(fetchFn: Fetch, token: string, path: string, method = "GET"): Promise<{ ok: boolean; status: number; result: unknown }> {
  try {
    const res = await fetchFn(`${CF}${path}`, { method, headers: { authorization: `Bearer ${token}` } });
    const body = (parseJson(await res.text()) ?? {}) as { success?: unknown; result?: unknown };
    return { ok: res.ok && body.success === true, status: res.status, result: body.result };
  } catch {
    return { ok: false, status: 0, result: undefined };
  }
}

// The live Pages production deployment: the project's canonical deployment (null before the first).
export async function livePages(fetchFn: Fetch, token: string, account: string, project: string): Promise<string | null> {
  const r = await cf(fetchFn, token, `/accounts/${encodeURIComponent(account)}/pages/projects/${encodeURIComponent(project)}`);
  if (!r.ok) return fail(`the live Pages deployment could not be read (HTTP ${r.status})`);
  const canonical = (r.result as { canonical_deployment?: { id?: unknown } | null })?.canonical_deployment;
  if (canonical === null || canonical === undefined) return null;
  if (typeof canonical.id !== "string" || !canonical.id) return fail("the live Pages deployment has no id");
  return canonical.id;
}

// --- fix 3: one version with the code and every secret ----------------------------------------------

// The Worker's settings, by name, from the deploy job's environment. PUBLISHER_TOKEN_PREVIOUS only during
// a rotation (when the environment has it).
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

// The recent versions, oldest first (wrangler sorts them), the newest last.
async function versions(wrangler: Wrangler): Promise<Version[]> {
  const r = await wrangler(["versions", "list", "--name", WORKER, "--json"]);
  const list = r.code === 0 ? parseJson(r.stdout) : undefined;
  if (!Array.isArray(list)) return fail("the Worker's versions could not be read");
  return list as Version[];
}
// The one version with this tag, which must also be the newest.
async function newestTagged(wrangler: Wrangler, tag: string): Promise<string> {
  const list = await versions(wrangler);
  const tagged = list.filter((v) => v.annotations?.["workers/tag"] === tag);
  if (tagged.length !== 1 || typeof tagged[0].id !== "string") return fail(`no single Worker version is tagged ${tag}`);
  if (list[list.length - 1] !== tagged[0]) return fail(`the Worker version tagged ${tag} is not the newest: another upload happened meanwhile`);
  return tagged[0].id;
}
// A version's secret names, sorted.
export async function secretNames(wrangler: Wrangler, id: string): Promise<string[]> {
  const r = await wrangler(["versions", "view", id, "--name", WORKER, "--json"]);
  const v = r.code === 0 ? (parseJson(r.stdout) as Version | undefined) : undefined;
  const bindings = v?.resources?.bindings;
  if (!Array.isArray(bindings)) return fail(`the secrets of Worker version ${id} could not be read`);
  return bindings
    .filter((b: { type?: unknown }) => b?.type === "secret_text" || b?.type === "secret_key")
    .map((b: { name?: unknown }) => String(b.name))
    .sort();
}

// The uploaded version, checked; extras deleted into one new version; that version's id.
export async function prepare(wrangler: Wrangler, tag: string, expected: string[], writeFile: (path: string, text: string) => void, tmp: string): Promise<{ id: string; deleted: string[] }> {
  const want = [...expected].sort();
  const uploaded = await newestTagged(wrangler, tag);
  const held = await secretNames(wrangler, uploaded);
  const missing = want.filter((n) => !held.includes(n));
  if (missing.length) fail(`the uploaded Worker version lacks ${missing.join(", ")}`);
  const extras = held.filter((n) => !want.includes(n));
  let id = uploaded;
  if (extras.length) {
    const file = `${tmp}/surface-delete-secrets.json`;
    writeFile(file, JSON.stringify(Object.fromEntries(extras.map((n) => [n, null]))));
    const cleanTag = `${tag}.clean`;
    const r = await wrangler(["versions", "secret", "bulk", file, "--name", WORKER, "--tag", cleanTag, "--message", `delete ${extras.join(", ")}`]);
    if (r.code !== 0) fail(`deleting the Worker's extra secrets (${extras.join(", ")}) failed`);
    id = await newestTagged(wrangler, cleanTag);
  }
  const final = await secretNames(wrangler, id);
  if (final.join(" ") !== want.join(" ")) fail(`the Worker version to deploy holds other secrets than expected: it holds ${final.join(" ")}, expected ${want.join(" ")}`);
  return { id, deleted: extras };
}

export async function goLive(wrangler: Wrangler, id: string, message: string): Promise<void> {
  const r = await wrangler(["versions", "deploy", `${id}@100%`, "--name", WORKER, "--message", message, "--yes"]);
  if (r.code !== 0) fail(`deploying Worker version ${id} failed`);
}

// --- fix 4: the rollback ----------------------------------------------------------------------------

export async function rollback(
  wrangler: Wrangler,
  fetchFn: Fetch,
  s: { token: string; account: string; project: string; recorded: Live; reason: string },
): Promise<{ ok: boolean; line: string }> {
  const parts: string[] = [];
  let ok = true;
  // The Worker.
  let nowWorker: string | null | undefined;
  try {
    nowWorker = await liveWorker(wrangler);
  } catch {
    nowWorker = undefined;
  }
  if (s.recorded.worker === null) {
    if (nowWorker === null) parts.push("Worker: unchanged (never deployed)");
    else {
      parts.push("Worker: no earlier version to roll back to (first deploy)");
      ok = false;
    }
  } else if (nowWorker === s.recorded.worker) parts.push(`Worker: unchanged at version ${s.recorded.worker}`);
  else {
    const r = await wrangler(["rollback", s.recorded.worker, "--name", WORKER, "--message", "surface deploy failed", "--yes"]);
    let back: string | null | undefined;
    try {
      back = r.code === 0 ? await liveWorker(wrangler) : undefined;
    } catch {
      back = undefined;
    }
    if (back === s.recorded.worker) parts.push(`Worker: rolled back to version ${s.recorded.worker}`);
    else {
      parts.push(`Worker: rollback to version ${s.recorded.worker} FAILED`);
      ok = false;
    }
  }
  // Pages.
  let nowPages: string | null | undefined;
  try {
    nowPages = await livePages(fetchFn, s.token, s.account, s.project);
  } catch {
    nowPages = undefined;
  }
  if (s.recorded.pages === null) {
    if (nowPages === null) parts.push("Pages: unchanged (no production deployment)");
    else {
      parts.push("Pages: no earlier production deployment to roll back to (first deploy)");
      ok = false;
    }
  } else if (nowPages === s.recorded.pages) parts.push(`Pages: unchanged at deployment ${s.recorded.pages}`);
  else {
    const path = `/accounts/${encodeURIComponent(s.account)}/pages/projects/${encodeURIComponent(s.project)}/deployments/${encodeURIComponent(s.recorded.pages)}/rollback`;
    const r = await cf(fetchFn, s.token, path, "POST");
    let back: string | null | undefined;
    try {
      back = r.ok ? await livePages(fetchFn, s.token, s.account, s.project) : undefined;
    } catch {
      back = undefined;
    }
    if (back === s.recorded.pages) parts.push(`Pages: rolled back to deployment ${s.recorded.pages}`);
    else {
      parts.push(`Pages: rollback to deployment ${s.recorded.pages} FAILED`);
      ok = false;
    }
  }
  const tail = ok ? "" : " Roll back by hand in Cloudflare's dashboard (Workers and Pages: previous deployment).";
  return { ok, line: `Surface deploy failed: ${s.reason}. ${parts.join("; ")}.${tail}` };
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

const output = (pairs: Record<string, string>) => {
  const file = process.env.GITHUB_OUTPUT;
  const text = Object.entries(pairs).map(([k, v]) => `${k}=${v}\n`).join("");
  if (file) writeFileSync(file, text, { flag: "a" });
};

async function main(cmd: string | undefined): Promise<void> {
  const state = () => need("SURFACE_STATE");
  if (cmd === "gate") {
    const s = switchProblem(process.env.SURFACE_DEPLOY);
    if (s) fail(s);
    const e = await environmentProblem(fetch, need("GITHUB_REPOSITORY"), need("GITHUB_TOKEN"));
    if (e) fail(`${e} (surface/README.md, One-time setup)`);
    console.log(`gate: SURFACE_DEPLOY is "true" and ${ENVIRONMENT} is limited to main`);
  } else if (cmd === "record") {
    const live: Live = {
      worker: await liveWorker(realWrangler()),
      pages: await livePages(fetch, need("CLOUDFLARE_API_TOKEN"), need("CLOUDFLARE_ACCOUNT_ID"), need("SURFACE_PAGES_PROJECT")),
    };
    writeFileSync(state(), JSON.stringify(live));
    output({ first_deploy: live.worker === null ? "true" : "false" });
    console.log(`record: live Worker version ${live.worker ?? "none (first deploy)"}, live Pages deployment ${live.pages ?? "none"}`);
  } else if (cmd === "secrets") {
    const file = need("SURFACE_SECRETS_FILE");
    writeFileSync(file, JSON.stringify(secretsFrom(process.env)), { mode: 0o600 });
    chmodSync(file, 0o600);
    output({ names: Object.keys(secretsFrom(process.env)).sort().join(" ") });
    console.log(`secrets: ${Object.keys(secretsFrom(process.env)).sort().join(" ")} (values not shown)`);
  } else if (cmd === "prepare") {
    const r = await prepare(realWrangler(), need("SURFACE_BUILD_ID"), need("SURFACE_SECRET_NAMES").split(/\s+/), (p, t) => writeFileSync(p, t, { mode: 0o600 }), need("RUNNER_TEMP"));
    output({ version: r.id });
    console.log(`prepare: Worker version ${r.id} holds exactly the expected secrets${r.deleted.length ? ` (deleted: ${r.deleted.join(", ")})` : ""}`);
  } else if (cmd === "go-live") {
    const id = need("SURFACE_VERSION");
    await goLive(realWrangler(), id, `surface ${need("SURFACE_BUILD_ID")}`);
    console.log(`go-live: Worker version ${id} deployed at 100%`);
  } else if (cmd === "rollback") {
    const recorded = JSON.parse(readFileSync(state(), "utf8")) as Live;
    const resultFile = process.env.SURFACE_SMOKE_RESULT;
    const reason = resultFile && existsSync(resultFile) ? readFileSync(resultFile, "utf8").trim() || "a step failed" : "a step before the smoke test failed";
    const r = await rollback(realWrangler(), fetch, {
      token: need("CLOUDFLARE_API_TOKEN"),
      account: need("CLOUDFLARE_ACCOUNT_ID"),
      project: need("SURFACE_PAGES_PROJECT"),
      recorded,
      reason,
    });
    console.log(`::error::${r.line}`);
    process.exit(1);
  } else fail(`unknown command ${JSON.stringify(cmd ?? "")}`);
}

if (import.meta.main) {
  try {
    await main(process.argv[2]);
  } catch (e) {
    console.log(`::error::${e instanceof Failed ? e.message : "the release step itself failed"}`);
    process.exit(1);
  }
}

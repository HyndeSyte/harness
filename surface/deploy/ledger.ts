// What one job attempt made, and what it may delete (review round 2 of pull request 98, item 3).
//
// - The ledger holds, in this process's memory, the exact id of every object a create in this job attempt
//   returned, as it returned it. Every object a run makes is named in a per-attempt namespace (its run id
//   and attempt). The run's finally deletes exactly the ledger's objects that weren't meant to last, by
//   id, in an order that never leaves a path open, and the policy before its token.
// - Each time the ledger grows it is written to the job step's outputs (`made`), so a cleanup step of the
//   same job, run with if: always(), deletes exactly those ids even when the process itself died. The step
//   gets them from this attempt's own step outputs only; it never searches.
// - Anything else that looks like the pipeline's (by its name prefix: another attempt's or a crashed
//   run's) is never deleted by a deploy, a cleanup or an attach: it is reported by id (leftovers), and a
//   deploy or an attach refuses to start while one is there. The owner's explicit run of the workflow with
//   the "clean leftovers" input lists them by prefix and deletes them (cleanLeftovers), so a crashed run
//   never blocks deploys for good.
import { CfError, type Cf } from "./cloudflare";
import { PROJECT, WORKER, revoke, type Created, type Log } from "./setup";
import { CANARY_BRANCH_NAME, CANARY_PATTERN, deleteCanaryWorker, deletePreviewDeployment, deploymentGone } from "./upload";

export class Ledger {
  readonly made: Created[] = [];
  constructor(private readonly out?: (json: string) => void) {}
  add(c: Created): void {
    if (!c.id) throw new Error(`a create of ${c.kind} ${c.name} returned no id`);
    this.made.push({ ...c });
    this.out?.(JSON.stringify(this.temporary()));
  }
  // The ledger's objects not meant to last, in the order they were made.
  temporary(): Created[] {
    return this.made.filter((c) => !c.lasting);
  }
}

// The ledger as the cleanup step reads it back from the step's outputs: a list of exact ids by kind, each
// shape checked; anything else is refused (nothing is deleted from an answer this can't read).
export function parseMade(text: string): Created[] {
  if (!text.trim()) return [];
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("the step's made output is not JSON; nothing is deleted");
  }
  if (!Array.isArray(v)) throw new Error("the step's made output is not a list; nothing is deleted");
  const kinds = new Set(Object.keys(ORDER));
  return v.map((x) => {
    const c = x as Partial<Created>;
    if (!c || typeof c.id !== "string" || !c.id || typeof c.name !== "string" || typeof c.kind !== "string" || !kinds.has(c.kind)) throw new Error("the step's made output holds an entry this can't read; nothing is deleted");
    return { kind: c.kind, id: c.id, name: c.name, lasting: false } as Created;
  });
}

// The delete order: routes first (no path left to a script), then Pages deployments and projects, then
// Access applications, then each Access policy (taken off any application that lists it first) before
// any service token, then Worker scripts, then API tokens last.
const ORDER: Record<string, number> = {
  "worker route": 0,
  "pages deployment": 1,
  "pages project": 2,
  "access app": 3,
  "access policy": 4,
  "access service token": 5,
  "worker script": 6,
  token: 7,
};

type App = { id: string; name: string; policies?: { id: string; precedence?: number }[] } & Record<string, unknown>;
const policiesOf = (a: App) => (a.policies ?? []).slice().sort((x, y) => (x.precedence ?? 0) - (y.precedence ?? 0)).map((p) => p.id);

// One policy taken off every application that lists it (only that id; the rest of each list as it
// reads), each read back.
async function offApplications(cf: Cf, acct: string, policy: string): Promise<void> {
  for (const app of await cf.list<App>(`/accounts/${acct}/access/apps`)) {
    if (!policiesOf(app).includes(policy)) continue;
    const fresh = await cf.get<App>(`/accounts/${acct}/access/apps/${app.id}`);
    const left = policiesOf(fresh).filter((x) => x !== policy);
    await cf.put(`/accounts/${acct}/access/apps/${app.id}`, { ...JSON.parse(JSON.stringify(fresh)), policies: left.map((id, i) => ({ id, precedence: i + 1 })) });
    if (policiesOf(await cf.get<App>(`/accounts/${acct}/access/apps/${app.id}`)).includes(policy)) throw new Error(`it is still on the application ${app.name}`);
  }
}

const gone404 = (e: unknown) => {
  if (!(e instanceof CfError && e.status === 404)) throw e;
};

// One object deleted by its exact id, by its kind's own rule, and read back gone.
async function deleteOne(cf: Cf, acct: string, zone: string | null, c: Created): Promise<void> {
  const A = `/accounts/${acct}`;
  switch (c.kind) {
    case "worker route":
      if (!zone) throw new Error("the zone is not known");
      await cf.del(`/zones/${zone}/workers/routes/${c.id}`).catch(gone404);
      if (await cf.exists(`/zones/${zone}/workers/routes/${c.id}`)) throw new Error("it is still there");
      return;
    case "pages deployment": {
      // A canary preview of the surface project, or a self-test project's deployment (gone with its
      // project). Never one on the production branch (deletePreviewDeployment refuses it).
      if (!(await cf.exists(`${A}/pages/projects/${PROJECT}/deployments/${c.id}`))) return;
      await deletePreviewDeployment(cf, acct, PROJECT, c.id);
      if (!(await deploymentGone(cf, acct, PROJECT, c.id))) throw new Error("it is still listed");
      return;
    }
    case "pages project":
      if (c.id === PROJECT) throw new Error("the surface's own project is never deleted");
      await cf.del(`${A}/pages/projects/${c.id}`).catch(gone404);
      if (await cf.exists(`${A}/pages/projects/${c.id}`)) throw new Error("it is still there");
      return;
    case "access app":
      await cf.del(`${A}/access/apps/${c.id}`).catch(gone404);
      if (await cf.exists(`${A}/access/apps/${c.id}`)) throw new Error("it is still there");
      return;
    case "access policy":
      if (!(await cf.exists(`${A}/access/policies/${c.id}`))) return;
      await offApplications(cf, acct, c.id);
      await cf.del(`${A}/access/policies/${c.id}`).catch(gone404);
      if (await cf.exists(`${A}/access/policies/${c.id}`)) throw new Error("it is still there");
      return;
    case "access service token":
      await cf.del(`${A}/access/service_tokens/${c.id}`).catch(gone404);
      if ((await cf.list<{ id: string }>(`${A}/access/service_tokens`)).some((t) => t.id === c.id)) throw new Error("it is still there");
      return;
    case "worker script":
      if (c.id === WORKER) throw new Error("the surface's own Worker is never deleted");
      if (CANARY_PATTERN.test(c.id)) {
        await deleteCanaryWorker(cf, acct, zone, c.id);
        return;
      }
      if (zone && (await cf.list<{ script?: string }>(`/zones/${zone}/workers/routes`)).some((r) => r.script === c.id)) throw new Error("it still has a route; not deleted");
      await cf.del(`${A}/workers/scripts/${c.id}`).catch(gone404);
      if ((await cf.rows<{ id: string }>(`${A}/workers/scripts`)).some((s) => s.id === c.id)) throw new Error("it is still listed");
      return;
    case "token":
      await revoke(cf, acct, c.id);
      return;
    default:
      throw new Error(`a ${c.kind} is never deleted by a run`);
  }
}

// Exactly the given objects (this attempt's, from its ledger), each by its exact id, in the order above.
// The problems, by kind, name and id; empty when every one is gone.
export async function removeMade(cf: Cf, acct: string, zone: string | null, made: Created[], log: Log, label = "made by this attempt and not meant to last"): Promise<string[]> {
  const problems: string[] = [];
  const todo = made.filter((c) => !c.lasting).map((c, i) => ({ c, i }));
  todo.sort((a, b) => (ORDER[a.c.kind] ?? 99) - (ORDER[b.c.kind] ?? 99) || a.i - b.i);
  for (const { c } of todo) {
    try {
      await deleteOne(cf, acct, zone, c);
      log(`${label}: ${c.kind} ${c.name} (${c.id}), gone`);
    } catch (e) {
      problems.push(`${c.kind} ${c.name} (${c.id}), ${label}, could not be deleted: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return problems;
}

// --- leftovers: anything that looks like the pipeline's, by its name prefix ---------------------------

export const LEFTOVER_PREFIX = {
  script: /^surface-(canary|selftest)-\d+-\d+$/,
  project: /^surface-selftest-\d+-\d+$/,
  access: /^surface (selftest|attach-consumer|deploy-check) run \d+ attempt \d+$/,
  token: /^surface deploy run \d+ attempt \d+$/,
  tag: /(^| )surface-run-\d+-\d+( |$)/,
};

export type Leftover = Created;

// Every object of the pipeline's own kinds whose name says it was a run's throwaway, by id, whatever run
// made it: never deleted here, only listed. The surface's own Worker and project, its applications, the
// exporter's tokens and a deployment on the production branch are never among them.
export async function leftovers(cf: Cf, acct: string, zone: string | null): Promise<Leftover[]> {
  const A = `/accounts/${acct}`;
  const out: Leftover[] = [];
  const add = (kind: Created["kind"], id: string, name: string) => out.push({ kind, id, name, lasting: false });
  if (zone)
    for (const rt of await cf.list<{ id: string; pattern: string; script?: string }>(`/zones/${zone}/workers/routes`))
      if (rt.script !== WORKER && LEFTOVER_PREFIX.script.test(String(rt.script ?? ""))) add("worker route", rt.id, rt.pattern);
  for (const p of await cf.list<{ name: string }>(`${A}/pages/projects`, 10)) if (p.name !== PROJECT && LEFTOVER_PREFIX.project.test(p.name)) add("pages project", p.name, p.name);
  let deps: { id: string; environment?: string; deployment_trigger?: { metadata?: { branch?: string; commit_message?: string } } }[] = [];
  try {
    deps = await cf.list(`${A}/pages/projects/${PROJECT}/deployments`, 25);
  } catch (e) {
    gone404(e);
  }
  for (const d of deps) {
    const meta = d.deployment_trigger?.metadata;
    if (d.environment !== "production" && meta?.branch === CANARY_BRANCH_NAME && LEFTOVER_PREFIX.tag.test(String(meta?.commit_message ?? ""))) add("pages deployment", d.id, `the canary preview ${d.id}`);
  }
  for (const app of await cf.list<{ id: string; name: string }>(`${A}/access/apps`)) if (LEFTOVER_PREFIX.access.test(app.name)) add("access app", app.id, app.name);
  for (const pol of await cf.list<{ id: string; name: string }>(`${A}/access/policies`)) if (LEFTOVER_PREFIX.access.test(pol.name)) add("access policy", pol.id, pol.name);
  for (const t of await cf.list<{ id: string; name: string }>(`${A}/access/service_tokens`)) if (LEFTOVER_PREFIX.access.test(t.name)) add("access service token", t.id, t.name);
  for (const s of await cf.rows<{ id: string }>(`${A}/workers/scripts`)) if (s.id !== WORKER && LEFTOVER_PREFIX.script.test(s.id)) add("worker script", s.id, s.id);
  for (const t of await cf.list<{ id: string; name: string }>(`${A}/tokens`)) if (LEFTOVER_PREFIX.token.test(t.name)) add("token", t.id, t.name);
  return out;
}

export const describeLeftovers = (l: Leftover[]) => l.map((x) => `${x.kind} ${x.name} (${x.id})`).join("; ");

// A deploy or an attach refuses to start while the pipeline's leftovers are there: named by id, with the
// owner's way out.
export async function refuseLeftovers(cf: Cf, acct: string, zone: string | null): Promise<void> {
  const l = await leftovers(cf, acct, zone);
  if (l.length)
    throw new Error(
      `the pipeline's leftovers from an earlier run are there, by id: ${describeLeftovers(l)}. Nothing is made or uploaded; run the surface workflow by hand with "clean leftovers" ticked to delete them, then run again`,
    );
}

// The owner's explicit run ("clean leftovers"): the leftovers listed by prefix, then deleted, each by its
// own rule, in the order that never leaves a path open, and listed again. The problems.
export async function cleanLeftovers(cf: Cf, acct: string, zone: string | null, log: Log): Promise<string[]> {
  const found = await leftovers(cf, acct, zone);
  if (!found.length) {
    log("clean leftovers: none found");
    return [];
  }
  log(`clean leftovers: found ${found.length}: ${describeLeftovers(found)}`);
  const problems = await removeMade(cf, acct, zone, found, log, "a leftover of the pipeline's");
  const still = await leftovers(cf, acct, zone);
  if (still.length) problems.push(`still there after the clean: ${describeLeftovers(still)}`);
  return problems;
}

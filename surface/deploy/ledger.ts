// What one attach attempt made, and the only things a cleanup ever deletes (the simple deploy, item 7).
//
// - The attach run makes two throwaway objects: its own Access service token and the Service Auth policy
//   naming it, both named for the attempt ("surface attach-consumer run <run> attempt <attempt>"). The
//   ledger holds, in this process's memory, the exact id of each as its create returned it, and writes the
//   list to the job step's outputs (`made`) each time it grows, so the job's if: always() step deletes
//   exactly those ids even when the process itself died. The step gets them from this attempt's own step
//   outputs only; it never searches.
// - Nothing else is ever deleted by a deploy, an attach or a cleanup: never a deployment, a script, a
//   project, an Access application, a DNS record or a route. The policy is taken off the attach
//   application and deleted before its token.
// - Anything else that looks like an attach's throwaway (another attempt's, a crashed run's) is a
//   leftover: reported by id by the cleanup job, never deleted by a run.
import { CfError, type Cf } from "./cloudflare";
import { ATTACH_APP, consumerName, type Created, type Log } from "./setup";

// The only kinds a cleanup deletes, in its order: the policy before its token.
const ORDER: Record<string, number> = { "access policy": 0, "access service token": 1 };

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

// The ledger as the always() step reads it back from the step's outputs: a list of exact ids, each an
// Access policy or service token; anything else is refused (nothing is deleted from an answer this can't
// read).
export function parseMade(text: string): Created[] {
  if (!text.trim()) return [];
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("the step's made output is not JSON; nothing is deleted");
  }
  if (!Array.isArray(v)) throw new Error("the step's made output is not a list; nothing is deleted");
  return v.map((x) => {
    const c = x as Partial<Created>;
    if (!c || typeof c.id !== "string" || !c.id || typeof c.name !== "string" || typeof c.kind !== "string" || !(c.kind in ORDER))
      throw new Error("the step's made output holds an entry this can't read, or of a kind a cleanup never deletes; nothing is deleted");
    return { kind: c.kind, id: c.id, name: c.name, lasting: false } as Created;
  });
}

type App = { id: string; name: string; policies?: { id: string; precedence?: number }[] } & Record<string, unknown>;
const policiesOf = (a: App) => (a.policies ?? []).slice().sort((x, y) => (x.precedence ?? 0) - (y.precedence ?? 0)).map((p) => p.id);

const gone404 = (e: unknown) => {
  if (!(e instanceof CfError && e.status === 404)) throw e;
};

// One object deleted by its exact id, read back gone. Only this attempt's own throwaway names: anything
// named otherwise is refused, nothing sent.
async function deleteOne(cf: Cf, acct: string, c: Created, name: string): Promise<void> {
  const A = `/accounts/${acct}`;
  if (c.name !== name) throw new Error(`it is not named ${name} (this attempt's own); not deleted`);
  if (c.kind === "access policy") {
    let p: { name?: unknown } | null = null;
    try {
      p = await cf.get(`${A}/access/policies/${c.id}`);
    } catch (e) {
      gone404(e);
      return;
    }
    if (p?.name !== name) throw new Error(`it reads back named ${JSON.stringify(p?.name ?? null)}, not ${name}; not deleted`);
    // Off the attach application first (only that id; the rest of its list as it reads), read back.
    for (const app of (await cf.list<App>(`${A}/access/apps`)).filter((a) => a.name === ATTACH_APP)) {
      const fresh = await cf.get<App>(`${A}/access/apps/${app.id}`);
      if (!policiesOf(fresh).includes(c.id)) continue;
      const left = policiesOf(fresh).filter((x) => x !== c.id);
      await cf.put(`${A}/access/apps/${app.id}`, { ...JSON.parse(JSON.stringify(fresh)), policies: left.map((id, i) => ({ id, precedence: i + 1 })) });
      if (policiesOf(await cf.get<App>(`${A}/access/apps/${app.id}`)).includes(c.id)) throw new Error(`it is still on the application ${app.name}`);
    }
    if ((await cf.list<App>(`${A}/access/apps`)).some((a) => policiesOf(a).includes(c.id))) throw new Error("another application carries it; not deleted (take it off by hand)");
    await cf.del(`${A}/access/policies/${c.id}`).catch(gone404);
    if (await cf.exists(`${A}/access/policies/${c.id}`)) throw new Error("it is still there");
    return;
  }
  if (c.kind === "access service token") {
    const t = (await cf.list<{ id: string; name: string }>(`${A}/access/service_tokens`)).find((x) => x.id === c.id);
    if (!t) return;
    if (t.name !== name) throw new Error(`it reads back named ${JSON.stringify(t.name)}, not ${name}; not deleted`);
    await cf.del(`${A}/access/service_tokens/${c.id}`).catch(gone404);
    if ((await cf.list<{ id: string }>(`${A}/access/service_tokens`)).some((x) => x.id === c.id)) throw new Error("it is still there");
    return;
  }
  throw new Error(`a ${c.kind} is never deleted by a run`);
}

// Exactly the given objects (this attempt's, from its ledger), each by its exact id, the policy before
// the token. The problems, by kind, name and id; empty when every one is gone.
export async function removeMade(cf: Cf, acct: string, made: Created[], run: string, attempt: string, log: Log): Promise<string[]> {
  const name = consumerName(run, attempt);
  const problems: string[] = [];
  const todo = made.filter((c) => !c.lasting).map((c, i) => ({ c, i }));
  todo.sort((a, b) => (ORDER[a.c.kind] ?? 99) - (ORDER[b.c.kind] ?? 99) || a.i - b.i);
  for (const { c } of todo) {
    try {
      await deleteOne(cf, acct, c, name);
      log(`made by this attempt and not meant to last: ${c.kind} ${c.name} (${c.id}), gone`);
    } catch (e) {
      problems.push(`${c.kind} ${c.name} (${c.id}), made by this attempt, could not be deleted: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return problems;
}

// --- leftovers: reported only ----------------------------------------------------------------------

export const LEFTOVER_NAME = /^surface attach-consumer run \d+ attempt \d+$/;

export type Leftover = Created;

// Every Access policy or service token named like an attach's throwaway, whatever run made it: only
// listed, never deleted here or anywhere else in the pipeline.
export async function leftovers(cf: Cf, acct: string): Promise<Leftover[]> {
  const A = `/accounts/${acct}`;
  const out: Leftover[] = [];
  for (const pol of await cf.list<{ id: string; name: string }>(`${A}/access/policies`)) if (LEFTOVER_NAME.test(pol.name)) out.push({ kind: "access policy", id: pol.id, name: pol.name, lasting: false });
  for (const t of await cf.list<{ id: string; name: string }>(`${A}/access/service_tokens`)) if (LEFTOVER_NAME.test(t.name)) out.push({ kind: "access service token", id: t.id, name: t.name, lasting: false });
  return out;
}

export const describeLeftovers = (l: Leftover[]) => l.map((x) => `${x.kind} ${x.name} (${x.id})`).join("; ");

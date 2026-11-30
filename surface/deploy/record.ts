// The run's record outside the runner (review round 3 of pull request 97, item 7). A job's outputs and
// its artifact are written by the runner itself: a runner that dies outright loses both. So each id a run
// creates, and each prior value of an existing Access object it changes, is also written to GitHub, right
// after the write that made it and before the run's next Cloudflare write (fenced below): a check run of
// this repository named surface-record, on the run's own commit, its output text the record as JSON. The
// record holds ids, names and Access values only: no token, no secret, and every email address replaced
// by its sha256 (this repository is public).
//
// The next run reads the records of main's recent commits before it writes anything, and refuses to start
// while the attach application holds any policy beyond the newest recorded baseline (the attach
// application's policies as a run read them before it added its own): a run that died mid-attach left
// its throwaway policy there, and the refusal names it and the run that recorded it.
import { createHash } from "node:crypto";
import type { Cf, Fetch } from "./cloudflare";
import { ATTACH_APP, OWNER_POLICY, type Created } from "./setup";

export const RECORD_CHECK = "surface-record";
export const RECORD_VERSION = 1;
// How many of main's newest commits are read for earlier records.
export const RECORD_COMMITS = 20;

export interface RecordBody {
  v: typeof RECORD_VERSION;
  job: "deploy" | "attach";
  run: string;
  attempt: string;
  created: Created[];
  changed: { kind: string; id: string; name: string; prior: unknown }[];
  // The attach application's policy ids as this run read them before it changed anything there (null
  // until read; [] when there is no attach application yet).
  attach_baseline: string[] | null;
}

export interface OutsideRecord {
  // The record written whole, replacing the run's earlier one.
  write(body: RecordBody): Promise<void>;
  // Every earlier record the next run must honour, newest first.
  earlier(): Promise<{ at: string; body: RecordBody }[]>;
}

// Every string that is an email address, replaced by its sha256 (the owner's policy holds the owner's).
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function redacted(v: unknown): unknown {
  if (typeof v === "string") return EMAIL.test(v) ? `sha256:${createHash("sha256").update(v).digest("hex")}` : v;
  if (Array.isArray(v)) return v.map(redacted);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => !/secret|token_value|^value$/i.test(k)).map(([k, x]) => [k, redacted(x)]));
  return v;
}

export function parseRecord(text: unknown): RecordBody | null {
  if (typeof text !== "string") return null;
  try {
    const v = JSON.parse(text) as RecordBody;
    if (v?.v !== RECORD_VERSION || !Array.isArray(v.created) || !Array.isArray(v.changed) || !(v.attach_baseline === null || (Array.isArray(v.attach_baseline) && v.attach_baseline.every((x) => typeof x === "string")))) return null;
    return v;
  } catch {
    return null;
  }
}

// GitHub's API, with the job's own token (checks: write, contents: read). Every failure throws, naming the
// call: a run that can't keep its record outside the runner stops, and one that can't read the earlier
// records doesn't start.
export function githubRecord(o: { api?: string; repo: string; token: string; sha: string; job: RecordBody["job"]; run: string; attempt: string; fetch: Fetch }): OutsideRecord {
  if (!/^[\w.-]+\/[\w.-]+$/.test(o.repo)) throw new Error("GITHUB_REPOSITORY is not owner/name");
  if (!/^[0-9a-f]{40}$/.test(o.sha)) throw new Error("GITHUB_SHA is not a commit");
  if (!o.token || /\s/.test(o.token)) throw new Error("the job's GitHub token is missing");
  const api = o.api ?? "https://api.github.com";
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    let res: Response;
    try {
      res = await o.fetch(`${api}${path}`, {
        method,
        redirect: "manual",
        headers: { authorization: `Bearer ${o.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "surface-record", ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new Error(`GitHub ${method} ${path.split("?")[0]}: no answer`);
    }
    if (!res.ok) throw new Error(`GitHub ${method} ${path.split("?")[0]}: ${res.status}`);
    return (await res.json()) as T;
  };
  let id: number | null = null;
  return {
    async write(body) {
      const text = JSON.stringify(redacted(body));
      if (text.length > 65_000) throw new Error("the run's record is larger than a check run's output holds");
      const output = { title: `surface ${body.job} run ${body.run} attempt ${body.attempt}`, summary: `${body.created.length} created, ${body.changed.length} changed (ids and prior Access values; no secrets)`, text };
      if (id === null) {
        const made = await call<{ id?: unknown }>("POST", `/repos/${o.repo}/check-runs`, { name: RECORD_CHECK, head_sha: o.sha, external_id: `${body.job}-${body.run}-${body.attempt}`, status: "completed", conclusion: "neutral", output });
        if (typeof made?.id !== "number") throw new Error("GitHub made no check run for the run's record");
        id = made.id;
      } else await call("PATCH", `/repos/${o.repo}/check-runs/${id}`, { output });
    },
    async earlier() {
      const commits = await call<{ sha?: unknown }[]>("GET", `/repos/${o.repo}/commits?sha=main&per_page=${RECORD_COMMITS}`);
      if (!Array.isArray(commits)) throw new Error("GitHub's list of main's commits is not a list");
      const shas = [...new Set([o.sha, ...commits.map((c) => String(c?.sha ?? ""))])].filter((s) => /^[0-9a-f]{40}$/.test(s));
      const out: { at: string; body: RecordBody }[] = [];
      for (const sha of shas) {
        const r = await call<{ check_runs?: { name?: string; started_at?: string; output?: { text?: unknown } }[] }>("GET", `/repos/${o.repo}/commits/${sha}/check-runs?check_name=${RECORD_CHECK}&filter=all&per_page=100`);
        if (!Array.isArray(r?.check_runs)) throw new Error(`GitHub's check runs of ${sha} are not a list`);
        for (const c of r.check_runs.filter((x) => x.name === RECORD_CHECK)) {
          const body = parseRecord(c.output?.text);
          if (!body) throw new Error(`a ${RECORD_CHECK} check run on ${sha} holds no record this can read; refusing to start (look at it by hand)`);
          out.push({ at: String(c.started_at ?? ""), body });
        }
      }
      return out.sort((a, b) => b.at.localeCompare(a.at));
    },
  };
}

// For the tests and a dry run: a record kept in memory.
export function memoryRecord(): OutsideRecord & { writes: RecordBody[]; past: { at: string; body: RecordBody }[] } {
  const writes: RecordBody[] = [];
  const past: { at: string; body: RecordBody }[] = [];
  return {
    writes,
    past,
    async write(body) {
      writes.push(JSON.parse(JSON.stringify(redacted(body))));
    },
    async earlier() {
      return past.slice();
    },
  };
}

// The attach application's policies now, and the baseline they must stay within: the newest recorded one,
// or with no record yet, the owner's policy alone (as the setup makes it). A reason to refuse, or null.
export async function attachBaselineProblem(cf: Cf, acct: string, earlier: { at: string; body: RecordBody }[]): Promise<string | null> {
  const apps = (await cf.list<{ id: string; name: string; policies?: { id: string }[] }>(`/accounts/${acct}/access/apps`)).filter((a) => a.name === ATTACH_APP);
  if (!apps.length) return null;
  if (apps.length > 1) return `${apps.length} Access applications are named ${ATTACH_APP}`;
  const have = (apps[0].policies ?? []).map((p) => p.id);
  const newest = earlier.find((r) => r.body.attach_baseline !== null);
  const baseline = newest
    ? newest.body.attach_baseline!
    : (await cf.list<{ id: string; name: string }>(`/accounts/${acct}/access/policies`)).filter((p) => p.name === OWNER_POLICY).map((p) => p.id);
  const extra = have.filter((id) => !baseline.includes(id));
  if (!extra.length) return null;
  const who = extra.map((id) => {
    const by = earlier.find((r) => r.body.created.some((c) => c.id === id));
    const c = by?.body.created.find((x) => x.id === id);
    return by ? `${id} (${c!.name}, recorded by ${by.body.job} run ${by.body.run} attempt ${by.body.attempt})` : `${id} (in no record)`;
  });
  return `the ${ATTACH_APP} application holds ${extra.length === 1 ? "a policy" : "policies"} beyond its recorded baseline (${JSON.stringify(baseline)}): ${who.join(", ")}. An earlier run may have died mid-attach; remove it from the application by hand, then run again. Refusing to start`;
}

// A Cloudflare client whose every write first waits for the run's record to be out of the runner (and
// fails if it couldn't be written): no object is made or changed while an earlier one is unrecorded.
export function fenced(cf: Cf, flush: () => Promise<void>): Cf {
  return {
    calls: cf.calls,
    get: (p) => cf.get(p),
    list: (p, n) => cf.list(p, n),
    rows: (p) => cf.rows(p),
    exists: (p) => cf.exists(p),
    post: async (p, b) => (await flush(), cf.post(p, b)),
    put: async (p, b) => (await flush(), cf.put(p, b)),
    patch: async (p, b) => (await flush(), cf.patch(p, b)),
    del: async (p) => (await flush(), cf.del(p)),
    form: async (m, p, b) => (await flush(), cf.form(m, p, b)),
  };
}

// The run's record as it builds, each change written out at once (in order), and the fence's flush.
export function outsideRecorder(out: OutsideRecord, head: Pick<RecordBody, "job" | "run" | "attempt">) {
  const body: RecordBody = { v: RECORD_VERSION, ...head, created: [], changed: [], attach_baseline: null };
  let pending: Promise<void> = Promise.resolve();
  let failed: unknown = null;
  const push = () => {
    const snap = JSON.parse(JSON.stringify(body)) as RecordBody;
    pending = pending.then(() =>
      out.write(snap).catch((e) => {
        failed ??= e;
      }),
    );
  };
  return {
    body,
    created(c: Created) {
      if (body.created.some((x) => x.kind === c.kind && x.id === c.id)) return;
      body.created.push({ ...c });
      push();
    },
    changed(cs: { kind: string; id: string; name: string; prior: unknown }[]) {
      body.changed = cs.map(({ kind, id, name, prior }) => ({ kind, id, name, prior }));
      push();
    },
    baseline(ids: string[]) {
      body.attach_baseline = ids.slice();
      push();
    },
    async flush() {
      await pending;
      if (failed) throw new Error(`the run's record could not be kept outside the runner (${failed instanceof Error ? failed.message : String(failed)}); nothing more is written`);
    },
  };
}

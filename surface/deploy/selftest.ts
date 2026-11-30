// The live first-run gate (surface/README.md, Deploy; review round 1 of pull request 97, item 9). The
// deploy's tests run against a fake Cloudflare built from its documentation; a few of its behaviours
// only the fake has shown. So the first deploy on an account checks each of them live, on throwaway
// names, before any real upload:
//   10061      a script whose Durable Object binding names a class the module doesn't export is refused;
//   upload     a script with its class and migration is taken;
//   10064      a new version that drops a class existing objects need is refused;
//   subdomain  workers.dev and previews set off read back off; a script that doesn't exist has no
//              setting (the API's 404);
//   secret     a Worker secret is set and deleted, and reads back gone;
//   service    an Access Service Auth policy lets a service token's request through to a Worker with the
//   auth       headers the attach uses (the Worker sees Access's assertion naming the token), and the same
//              path without credentials gets Access's challenge;
//   challenge  an unauthenticated request to each surface host gets Access's challenge;
//   delete     the throwaway script is deleted and listed no more.
// Each result is logged as it comes. Any live answer that differs from the fake's stops the run, by
// name, and nothing real is uploaded. Once all have passed, the account keeps a record (a variable of
// the Pages project's production environment, SURFACE_LIVE_SELFTEST); until it does, every deploy runs
// the self-test again, and no real upload happens before it passes.
import { randomBytes } from "node:crypto";
import { CfError, type Cf, type Fetch } from "./cloudflare";
import { SELFTEST_VAR, SELFTEST_VERSION } from "./inventory";
import { ensurePolicy, PROJECT, type AppKind, type Created, type Log } from "./setup";
import { anonymous, probeSet, scriptSubdomain } from "./smoke";
import { ATTACH_HEADER } from "../worker/src/worker";

export const SELFTEST_PATTERN = /^surface-selftest-\d+$/;
export const selfTestScript = (run: string) => {
  if (!/^\d+$/.test(run)) throw new Error("the run id is not a number");
  return `surface-selftest-${run}`;
};
export const selfTestName = (run: string, attempt: string) => `surface selftest run ${run} attempt ${attempt}`;

// The record, when it is there and of this version: "v1 <time> run <id>".
export async function selfTestRecord(cf: Cf, acct: string): Promise<string | null> {
  const p = await cf.get<{ deployment_configs?: { production?: { env_vars?: Record<string, { value?: unknown }> } } }>(`/accounts/${acct}/pages/projects/${PROJECT}`);
  const v = p?.deployment_configs?.production?.env_vars?.[SELFTEST_VAR]?.value;
  return typeof v === "string" && v.split(" ")[0] === SELFTEST_VERSION ? v : null;
}

const CLASS = "SelfTestStore";
// The throwaway Worker: it echoes the client id in Access's assertion and the attach header, nothing
// else, and holds no data.
export function selfTestModule(withClass: boolean): string {
  return [
    "// The surface live self-test's throwaway Worker (surface/deploy/selftest.ts): it echoes what Access gave it.",
    withClass ? `export class ${CLASS} { constructor() {} async fetch() { return new Response("") } }` : "",
    "export default {",
    "  async fetch(request) {",
    '    const a = request.headers.get("cf-access-jwt-assertion");',
    "    let cn = null;",
    '    try { cn = a ? JSON.parse(atob(a.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).common_name ?? null : null; } catch {}',
    `    return Response.json({ selftest: true, common_name: cn, attach: request.headers.get(${JSON.stringify(ATTACH_HEADER)}) });`,
    "  },",
    "};",
    "",
  ].join("\n");
}

export interface SelfTestInput {
  acct: string;
  zone: string;
  host: string;
  pages: string;
  team: string;
  auds: Record<AppKind, string>;
  idp: string;
  run: string;
  attempt: string;
  compatibilityDate: string;
  fetch: Fetch;
  wait: (ms: number) => Promise<void>;
  retries: number;
  record: (c: Created) => void;
  log: Log;
  now: () => number;
}

export type Step = { step: string; ok: boolean; what: string };

class Differs extends Error {}

// The self-test, whole. Returns every step's result; throws on the first live answer that differs from
// the fake's, naming the step. Its throwaway objects are removed in a finally (and recorded as they are
// made, so the cleanup removes any left).
export async function liveSelfTest(cf: Cf, i: SelfTestInput): Promise<Step[]> {
  const steps: Step[] = [];
  const say = (step: string, ok: boolean, what: string) => {
    steps.push({ step, ok, what });
    i.log(`${ok ? "ok  " : "FAIL"} self-test ${step}: ${what}`);
    if (!ok) throw new Differs(`the live self-test's ${step} step: ${what}, where the fake answers otherwise; nothing real is uploaded`);
  };
  const A = `/accounts/${i.acct}`;
  const script = selfTestScript(i.run);
  const name = selfTestName(i.run, i.attempt);
  const path = `/${script}`;
  const made: { route?: string; app?: string; policy?: string; token?: string; script?: boolean } = {};
  const upload = async (module: string, meta: Record<string, unknown>): Promise<number[] | null> => {
    const form = new FormData();
    form.append("metadata", JSON.stringify({ main_module: "index.js", compatibility_date: i.compatibilityDate, ...meta }));
    form.append("index.js", new File([module], "index.js", { type: "application/javascript+module" }));
    try {
      await cf.form("PUT", `${A}/workers/scripts/${script}`, form);
      return null;
    } catch (e) {
      if (e instanceof CfError && e.status >= 400 && e.status < 500) return e.codes;
      throw e;
    }
  };
  const store = { bindings: [{ type: "durable_object_namespace", name: "STORE", class_name: CLASS }] };
  const migration = { migrations: { new_tag: "st1", steps: [{ new_sqlite_classes: [CLASS] }] } };
  let failed = true;
  try {
    const codes = await upload(selfTestModule(false), { ...store, ...migration });
    if (codes === null) {
      made.script = true;
      i.record({ kind: "worker script", id: script, name: script, lasting: false });
    }
    say("10061", !!codes?.includes(10061), codes === null ? "the upload was taken" : `Cloudflare refused with ${codes.join(", ") || "no code"}`);
    const ok = await upload(selfTestModule(true), { ...store, ...migration });
    made.script = true;
    i.record({ kind: "worker script", id: script, name: script, lasting: false });
    say("upload", ok === null, ok === null ? "a script with its class and migration was taken" : `refused with ${ok.join(", ")}`);
    const drop = await upload(selfTestModule(false), { bindings: [] });
    say("10064", !!drop?.includes(10064), drop === null ? "a version dropping the class was taken" : `Cloudflare refused with ${drop.join(", ") || "no code"}`);
    await cf.post(`${A}/workers/scripts/${script}/subdomain`, { enabled: false, previews_enabled: false });
    const sub = await scriptSubdomain(cf, i.acct, script);
    const none = await scriptSubdomain(cf, i.acct, `${script}-none`);
    say("subdomain", sub?.enabled === false && sub?.previews_enabled === false && none === null, `read back ${JSON.stringify(sub)}; a script that doesn't exist ${none === null ? "has no setting" : `reads ${JSON.stringify(none)}`}`);
    await cf.put(`${A}/workers/scripts/${script}/secrets`, { name: "SELFTEST", text: randomBytes(8).toString("hex"), type: "secret_text" });
    await cf.del(`${A}/workers/scripts/${script}/secrets/SELFTEST`);
    const secrets = await cf.rows<{ name: string }>(`${A}/workers/scripts/${script}/secrets`);
    say("secret", !secrets.some((x) => x.name === "SELFTEST"), secrets.some((x) => x.name === "SELFTEST") ? "the deleted secret is still listed" : "set, deleted, and listed no more");
    // Service Auth, through Access, to the throwaway Worker on a path of its own.
    const tok = await cf.post<{ id?: string; client_id?: string; client_secret?: string }>(`${A}/access/service_tokens`, { name, duration: "1h" });
    if (!tok?.id || !tok.client_id || !tok.client_secret) throw new Differs("the live self-test's service auth step: Cloudflare made no service token");
    made.token = tok.id;
    i.record({ kind: "access service token", id: tok.id, name, lasting: false });
    made.policy = await ensurePolicy(cf, i.acct, name, "non_identity", [{ service_token: { token_id: tok.id } }], () => {}, i.record, false);
    const app = await cf.post<{ id: string; aud: string }>(`${A}/access/apps`, {
      name,
      type: "self_hosted",
      domain: `${i.host}${path}`,
      destinations: [{ type: "public", uri: `${i.host}${path}` }],
      session_duration: "1h",
      allowed_idps: [i.idp],
      auto_redirect_to_identity: true,
      app_launcher_visible: false,
      policies: [{ id: made.policy, precedence: 1 }],
    });
    made.app = app.id;
    i.record({ kind: "access app", id: app.id, name, lasting: false });
    await cf.post(`/zones/${i.zone}/workers/routes`, { pattern: `${i.host}${path}*`, script });
    made.route = (await cf.list<{ id: string; pattern: string }>(`/zones/${i.zone}/workers/routes`)).find((r) => r.pattern === `${i.host}${path}*`)?.id;
    if (made.route) i.record({ kind: "worker route", id: made.route, name: `${i.host}${path}*`, lasting: false });
    let echo: { selftest?: unknown; common_name?: unknown; attach?: unknown } | null = null;
    let status = 0;
    for (let n = 0; n <= i.retries && !(echo?.selftest === true); n++) {
      if (n) await i.wait(30_000);
      try {
        const res = await i.fetch(`https://${i.host}${path}`, { method: "GET", redirect: "manual", headers: { "CF-Access-Client-Id": tok.client_id, "CF-Access-Client-Secret": tok.client_secret, [ATTACH_HEADER]: "prove", "user-agent": "surface-selftest" } });
        status = res.status;
        echo = res.status === 200 ? ((await res.json().catch(() => null)) as typeof echo) : null;
      } catch {
        status = 0;
      }
    }
    say("service auth", echo?.selftest === true && echo.common_name === tok.client_id && echo.attach === "prove", echo ? `the Worker saw ${JSON.stringify(echo)}` : `Access answered ${status || "nothing"}, not the Worker`);
    const anon = await anonymous(i.fetch, `https://${i.host}${path}`, i.team, app.aud);
    say("service auth", anon.ok, `without credentials: ${anon.what}`);
    const challenged = await probeSet(cf, { host: i.host, accountId: i.acct, teamDomain: i.team, pages: i.pages, auds: i.auds }, i.fetch, i.log, { wait: i.wait, retries: i.retries, scripts: [] });
    say("challenge", !challenged.length, challenged.length ? challenged.join("; ") : "every surface host and path got Access's challenge");
    failed = false;
  } finally {
    // Remove the throwaways, in an order that never leaves the path open: the route first.
    if (made.route) await cf.del(`/zones/${i.zone}/workers/routes/${made.route}`).catch(gone);
    if (made.app) await cf.del(`${A}/access/apps/${made.app}`).catch(gone);
    if (made.policy) await cf.del(`${A}/access/policies/${made.policy}`).catch(gone);
    if (made.token) await cf.del(`${A}/access/service_tokens/${made.token}`).catch(gone);
    // On a failure the throwaway script goes too (best effort; the cleanup removes it if this can't).
    if (failed && made.script) await cf.del(`${A}/workers/scripts/${script}`).catch(() => {});
  }
  if (made.script) {
    await cf.del(`${A}/workers/scripts/${script}`).catch(gone);
    const left = (await cf.rows<{ id: string }>(`${A}/workers/scripts`)).some((s) => s.id === script);
    say("delete", !left, left ? "the deleted script is still listed" : "the throwaway script was deleted and is listed no more");
  }
  await cf.patch(`${A}/pages/projects/${PROJECT}`, { deployment_configs: { production: { env_vars: { [SELFTEST_VAR]: { type: "plain_text", value: `${SELFTEST_VERSION} ${new Date(i.now()).toISOString()} run ${i.run}` } } } } });
  if (!(await selfTestRecord(cf, i.acct))) throw new Error("the live self-test's record did not read back on the Pages project");
  i.log(`the live self-test passed every step; recorded on the account (${SELFTEST_VAR})`);
  return steps;
}

const gone = (e: unknown) => {
  if (!(e instanceof CfError && e.status === 404)) throw e;
};

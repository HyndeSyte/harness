// The live first-run gate (surface/README.md, Deploy; review round 1 of pull request 97, item 9; review
// rounds 2 and 3, item 6). The deploy's tests run against a fake Cloudflare built from its documentation;
// a few of its behaviours only the fake has shown. So a deploy checks each of them live, on throwaway
// names (a throwaway Worker and a throwaway Pages project, each named surface-selftest-<run>-<attempt>,
// and Access objects named "surface selftest run <run> attempt <attempt>"), before any real upload:
//   10061      a script whose Durable Object binding names a class the module doesn't export is refused;
//   upload     a first upload, with no prior version: its class and migration are taken;
//   binding    its Durable Object binding reads back with a namespace id, and the account's namespace
//              list names that id for its class;
//   first      a first Pages upload with no prior production deployment, and the Worker's first upload,
//   closing    contained as a failed first deploy is (contain): nothing to go back to, so closed: the
//              committed closed page made production, the Worker's workers.dev and previews off and read
//              back, the committed closed Worker live at 100% (no migration, the same class), read back;
//              the project's hosts challenged and the first version's workers.dev and preview off;
//   10064      a new version that drops a class existing objects need is refused;
//   subdomain  workers.dev and previews set off read back off; a script that doesn't exist has no
//              setting (the API's 404);
//   secret     a Worker secret is set and deleted, and reads back gone;
//   throwaway  a service token made with the attach's throwaway duration (setup.ts
//   token      THROWAWAY_TOKEN_DURATION) is taken and reads back expiring within it;
//   service    an Access Service Auth policy lets a service token's request through to a Worker with the
//   auth       headers the attach uses (the Worker sees Access's assertion naming the token), and the same
//              path without credentials gets Access's challenge;
//   two        the attach's two audiences: two path-scoped applications, as the publish application
//   audiences  (the Pi's prove) and the attach application (the consume side) are, each with its own
//              Service Auth policy and token; each token's request reaches the Worker with exactly its own
//              application's audience, and each is refused by Access on the other's path;
//   seed       an object seeded in the throwaway's Durable Object through that path keeps its data across
//              a code deploy (no migration), and the binding's namespace reads back the same;
//   worker     a rollback to the first version, read back at 100%;
//   rollback
//   pages      the throwaway project behind a throwaway Access application on its pages.dev hosts; two
//   alias      production deployments, and an unauthenticated request to the older one's own host and
//              aliases gets Access's challenge;
//   pages      a Pages rollback to the older deployment, read back as production;
//   rollback
//   latest     after that rollback, Pages refuses to delete the newer deployment, still the latest on the
//   delete     production branch (review round 3, item 1: why a rollback never deletes it);
//   delete     the forced delete of a non-production deployment, read back gone;
//   closing    the closing fallback itself (closeTraffic): the committed closed page made production on
//              the throwaway project, the closed Worker live and the route this test made removed, read
//              back, then its hosts, its Worker's path and its workers.dev probe closed;
//   challenge  an unauthenticated request to each surface host gets Access's challenge;
//   gone       the throwaway script and project are deleted and listed no more.
// Each result is logged as it comes. Any live answer that differs from the fake's stops the run, by
// name, and nothing real is uploaded. Once all have passed, the account keeps a record (a variable of
// the surface Pages project's production environment, SURFACE_LIVE_SELFTEST) naming the account and the
// deploy code's hash (deploy.ts deployCodeHash); a record for another account or another hash, or none,
// runs the self-test again, and no real upload happens before it passes.
import { randomBytes } from "node:crypto";
import { CfError, type Cf, type Fetch } from "./cloudflare";
import { SELFTEST_VAR, SELFTEST_VERSION } from "./inventory";
import { ensurePolicy, PROJECT, THROWAWAY_TOKEN_DURATION, throwawayExpiryProblem, type AppKind, type Created, type Log } from "./setup";
import { anonymous, probeAll, probeSet, scriptSubdomain, workersDevGate } from "./smoke";
import { closeTraffic, contain, deletePagesDeployment, deploymentGone, liveProduction, liveWorker, pagesDeploy, type ClosedWorkerSettings } from "./upload";
import { ATTACH_HEADER } from "../worker/src/worker";

export const SELFTEST_PATTERN = /^surface-selftest-\d+-\d+$/;
export const selfTestScript = (run: string, attempt: string) => {
  if (!/^\d+$/.test(run) || !/^\d+$/.test(attempt)) throw new Error("the run id and attempt must be numbers");
  return `surface-selftest-${run}-${attempt}`;
};
export const selfTestName = (run: string, attempt: string) => `surface selftest run ${run} attempt ${attempt}`;
// The header the throwaway Worker reads: "seed <value>" stores a value in its Durable Object, "read"
// reads it back.
export const SELFTEST_HEADER = "x-surface-selftest";

// The record: "<version> <account> <deploy code sha256> <time> run <id>". It counts only for this
// account and this deploy code.
export function selfTestValue(acct: string, codeHash: string, at: string, run: string): string {
  return `${SELFTEST_VERSION} ${acct} ${codeHash} ${at} run ${run}`;
}
export async function selfTestRecord(cf: Cf, acct: string, codeHash: string): Promise<string | null> {
  const p = await cf.get<{ deployment_configs?: { production?: { env_vars?: Record<string, { value?: unknown }> } } }>(`/accounts/${acct}/pages/projects/${PROJECT}`);
  const v = p?.deployment_configs?.production?.env_vars?.[SELFTEST_VAR]?.value;
  if (typeof v !== "string") return null;
  const [version, account, hash] = v.split(" ");
  return version === SELFTEST_VERSION && account === acct && hash === codeHash ? v : null;
}

// The store's own class name, so the committed closed Worker (which exports it) closes the throwaway too.
const CLASS = "SnapshotStore";
// The throwaway Worker: it echoes the client id in Access's assertion and the attach header, and with
// its class, keeps one seeded value in its Durable Object; nothing else, and nothing of the app.
export function selfTestModule(withClass: boolean, version = "1"): string {
  return [
    "// The surface live self-test's throwaway Worker (surface/deploy/selftest.ts): it echoes what Access gave it.",
    `// surface self-test version ${version}`,
    withClass
      ? `export class ${CLASS} { constructor(state) { this.state = state; } async fetch(request) { if (request.method === "PUT") { await this.state.storage.put("seed", await request.text()); } return new Response(String((await this.state.storage.get("seed")) ?? "")); } }`
      : "",
    "export default {",
    "  async fetch(request, env) {",
    '    const a = request.headers.get("cf-access-jwt-assertion");',
    "    let cn = null;",
    '    try { cn = a ? JSON.parse(atob(a.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).common_name ?? null : null; } catch {}',
    `    const op = request.headers.get(${JSON.stringify(SELFTEST_HEADER)});`,
    "    let seed = null;",
    "    if (op && env.STORE) {",
    '      const stub = env.STORE.get(env.STORE.idFromName("seed"));',
    '      const r = op.startsWith("seed ") ? await stub.fetch("https://store/", { method: "PUT", body: op.slice(5) }) : await stub.fetch("https://store/");',
    "      seed = await r.text();",
    "    }",
    '    let aud = null;',
    '    try { aud = a ? JSON.parse(atob(a.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).aud ?? null : null; } catch {}',
    `    return Response.json({ selftest: true, version: ${JSON.stringify(version)}, common_name: cn, aud, attach: request.headers.get(${JSON.stringify(ATTACH_HEADER)}), seed });`,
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
  commit: string;
  codeHash: string;
  compatibilityDate: string;
  // The edge (the probes and the throwaway's requests) and the API's own fetch (Pages' asset store).
  fetch: Fetch;
  apiFetch: Fetch;
  wait: (ms: number) => Promise<void>;
  retries: number;
  record: (c: Created) => void;
  log: Log;
  now: () => number;
}

export type Step = { step: string; ok: boolean; what: string };

class Differs extends Error {}

const gone = (e: unknown) => {
  if (!(e instanceof CfError && e.status === 404)) throw e;
};

// The self-test, whole. Returns every step's result; throws on the first live answer that differs from
// the fake's, naming the step. Its throwaway objects are recorded by their exact ids as they are made and
// removed in a finally (the cleanup removes any left, by those ids).
export async function liveSelfTest(cf: Cf, i: SelfTestInput): Promise<Step[]> {
  const steps: Step[] = [];
  const say = (step: string, ok: boolean, what: string) => {
    steps.push({ step, ok, what });
    i.log(`${ok ? "ok  " : "FAIL"} self-test ${step}: ${what}`);
    if (!ok) throw new Differs(`the live self-test's ${step} step: ${what}, where the fake answers otherwise; nothing real is uploaded`);
  };
  const A = `/accounts/${i.acct}`;
  const script = selfTestScript(i.run, i.attempt);
  const project = script;
  const name = selfTestName(i.run, i.attempt);
  const path = `/${script}`;
  const pattern = `${i.host}${path}*`;
  const closedWorker: ClosedWorkerSettings = { compatibilityDate: i.compatibilityDate, durableObjects: [{ name: "STORE", class_name: CLASS }] };
  const made: { route?: string; apps: string[]; policies: string[]; tokens: string[]; script?: boolean; project?: boolean } = { apps: [], policies: [], tokens: [] };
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
  const namespaceOf = async () => {
    const settings = await cf.get<{ bindings?: { type?: string; name?: string; namespace_id?: string }[] }>(`${A}/workers/scripts/${script}/settings`);
    return settings?.bindings?.find((b) => b.type === "durable_object_namespace" && b.name === "STORE")?.namespace_id ?? null;
  };
  // A throwaway service token, made with the attach's throwaway duration and read back expiring within it.
  const throwawayToken = async () => {
    const askedAt = i.now();
    const tok = await cf.post<{ id?: string; client_id?: string; client_secret?: string; expires_at?: string }>(`${A}/access/service_tokens`, { name, duration: THROWAWAY_TOKEN_DURATION });
    if (!tok?.id || !tok.client_id || !tok.client_secret) throw new Differs("the live self-test's throwaway token step: Cloudflare made no service token");
    made.tokens.push(tok.id);
    i.record({ kind: "access service token", id: tok.id, name, lasting: false });
    return { tok: { id: tok.id, client_id: tok.client_id, client_secret: tok.client_secret }, long: throwawayExpiryProblem(tok, askedAt) };
  };
  const pathApp = async (sub: string, policy: string) => {
    const app = await cf.post<{ id: string; aud: string }>(`${A}/access/apps`, {
      name,
      type: "self_hosted",
      domain: `${i.host}${sub}`,
      destinations: [{ type: "public", uri: `${i.host}${sub}` }],
      session_duration: "1h",
      allowed_idps: [i.idp],
      auto_redirect_to_identity: true,
      app_launcher_visible: false,
      policies: [{ id: policy, precedence: 1 }],
    });
    made.apps.push(app.id);
    i.record({ kind: "access app", id: app.id, name, lasting: false });
    return app;
  };
  type Echo = { selftest?: unknown; version?: unknown; common_name?: unknown; aud?: unknown; attach?: unknown; seed?: unknown };
  type Tok = { client_id: string; client_secret: string };
  const once = async (tok: Tok, sub: string, op: string | null): Promise<{ echo: Echo | null; status: number }> => {
    try {
      const res = await i.fetch(`https://${i.host}${sub}`, {
        method: "GET",
        redirect: "manual",
        headers: { "CF-Access-Client-Id": tok.client_id, "CF-Access-Client-Secret": tok.client_secret, [ATTACH_HEADER]: "prove", ...(op ? { [SELFTEST_HEADER]: op } : {}), "user-agent": "surface-selftest" },
      });
      return { status: res.status, echo: res.status === 200 ? ((await res.json().catch(() => null)) as Echo | null) : null };
    } catch {
      return { status: 0, echo: null };
    }
  };
  // Asked until the throwaway Worker answers (Access may take a while to let a new policy through).
  const askAs = async (tok: Tok, sub: string, op: string | null) => {
    let r = await once(tok, sub, op);
    for (let n = 1; n <= i.retries && r.echo?.selftest !== true; n++) {
      await i.wait(30_000);
      r = await once(tok, sub, op);
    }
    return r;
  };
  const pagesProbe = (hosts: string[], aud: string) => probeAll(i.fetch, hosts.map((h) => ({ url: `https://${h}/`, app: "pages" as const })), i.team, { ...i.auds, pages: aud }, i.log, { retries: i.retries, wait: i.wait, retryAll: true });
  const hostsOf = (dep: { url: string; aliases: string[] }, sub2: string) => [...new Set([dep.url, ...dep.aliases].map((u) => new URL(u).host))].filter((h) => h !== sub2 && h.endsWith(`.${sub2}`));
  try {
    const codes = await upload(selfTestModule(false), { ...store, ...migration });
    if (codes === null) {
      made.script = true;
      i.record({ kind: "worker script", id: script, name: script, lasting: false });
    }
    say("10061", !!codes?.includes(10061), codes === null ? "the upload was taken" : `Cloudflare refused with ${codes.join(", ") || "no code"}`);
    made.script = true;
    i.record({ kind: "worker script", id: script, name: script, lasting: false });
    const ok = await upload(selfTestModule(true, "1"), { ...store, ...migration });
    say("upload", ok === null, ok === null ? "a first upload, with no prior version, with its class and migration was taken" : `refused with ${ok.join(", ")}`);
    const ns = await namespaceOf();
    const listed = ns ? (await cf.list<{ id: string; class?: string; script?: string }>(`${A}/workers/durable_objects/namespaces`)).find((n) => n.id === ns) : undefined;
    say("binding", !!ns && !!listed && listed.class === CLASS, ns ? `the STORE binding reads back namespace ${ns}${listed ? ` (listed for ${listed.class})` : ", which the account's list doesn't name"}` : "the STORE binding has no namespace id");
    // A throwaway Pages project behind a throwaway Access application on its pages.dev hosts, made before
    // its first deployment so nothing of it is ever served unchallenged.
    const proj = await cf.post<{ name?: string; subdomain?: string }>(`${A}/pages/projects`, { name: project, production_branch: "main" });
    made.project = true;
    i.record({ kind: "pages project", id: project, name: project, lasting: false });
    const sub2 = String(proj?.subdomain ?? "");
    if (!/^[a-z0-9-]+\.pages\.dev$/.test(sub2)) throw new Differs(`the live self-test's pages step: the throwaway project's pages.dev host could not be read (${JSON.stringify(proj?.subdomain)})`);
    const first0 = await throwawayToken();
    say("throwaway token", !first0.long, first0.long ? `a service token asked for ${THROWAWAY_TOKEN_DURATION}: ${first0.long}` : `a service token asked for ${THROWAWAY_TOKEN_DURATION} was taken and expires within it`);
    const tok = first0.tok;
    const policy = await ensurePolicy(cf, i.acct, name, "non_identity", [{ service_token: { token_id: tok.id } }], () => {}, i.record, false);
    made.policies.push(policy);
    const papp = await cf.post<{ id: string; aud: string }>(`${A}/access/apps`, {
      name,
      type: "self_hosted",
      domain: sub2,
      destinations: [sub2, `*.${sub2}`].map((uri) => ({ type: "public", uri })),
      session_duration: "1h",
      allowed_idps: [i.idp],
      auto_redirect_to_identity: true,
      app_launcher_visible: false,
      policies: [{ id: policy, precedence: 1 }],
    });
    made.apps.push(papp.id);
    i.record({ kind: "access app", id: papp.id, name, lasting: false });
    const page = (n: string) => new Map([["index.html", new TextEncoder().encode(`<!doctype html><title>surface self-test</title><p>${n}</p>`)]]);
    const deployTo = async (n: string, branch: string) => {
      const dep = await pagesDeploy(cf, i.acct, project, page(n), { branch, commit: i.commit, message: `surface selftest run ${i.run} attempt ${i.attempt} ${n}` }, i.apiFetch);
      i.record({ kind: "pages deployment", id: dep.id, name: `the self-test's ${n} deployment ${dep.id} of ${project}`, lasting: false });
      return dep;
    };
    // Review round 3, item 6: a first upload with no prior version, contained the way a failed first
    // deploy is: nothing to go back to, so closed (the Worker itself, not only its route).
    const firstPages = await deployTo("first", "main");
    const firstVersion = (await liveWorker(cf, i.acct, script)).version;
    const c1 = await contain(cf, cf, i.acct, {
      project,
      worker: script,
      zone: i.zone,
      routePatterns: [pattern],
      commit: i.commit,
      fetchFn: i.apiFetch,
      closedWorker,
      kept: { pages: null, worker: { exists: false, tag: null, version: null, namespaces: {} } },
      made: { pages: firstPages.id, route: null },
    }, i.log);
    if (c1.closed) i.record({ kind: "pages deployment", id: c1.closed, name: `the self-test's closed page ${c1.closed} of ${project}`, lasting: false });
    const afterFirst = await liveWorker(cf, i.acct, script);
    const firstSub = await scriptSubdomain(cf, i.acct, script);
    const firstOpen = [
      ...(await pagesProbe([sub2, ...hostsOf(firstPages, sub2)], papp.aud)),
      ...(await workersDevGate(cf, i.acct, script, i.fetch, { version: firstVersion, wait: i.wait, log: i.log })),
      ...(await workersDevGate(cf, i.acct, script, i.fetch, { version: afterFirst.version, wait: i.wait, log: i.log })),
    ];
    say(
      "first closing",
      c1.how === "closed" && !!c1.closed && (await liveProduction(cf, i.acct, project)) === c1.closed && !!c1.closedWorker && afterFirst.version === c1.closedWorker && afterFirst.version !== firstVersion && firstSub?.enabled === false && firstSub?.previews_enabled === false && !firstOpen.length,
      `${c1.how}: ${c1.lines.join("; ")}; the Worker reads version ${afterFirst.version} (the closed Worker ${c1.closedWorker}); ${firstOpen.length ? firstOpen.join("; ") : "the project's hosts challenged, the first version's workers.dev and preview off"}`,
    );
    // The throwaway's own Worker back for the steps below (no migration: the tag is there).
    const reup = await upload(selfTestModule(true, "1"), store);
    if (reup !== null) throw new Differs(`the live self-test's first closing step: the throwaway's Worker could not go up again after the closed Worker (${reup.join(", ")})`);
    const first = await liveWorker(cf, i.acct, script);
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
    const app = await pathApp(path, policy);
    await cf.post(`/zones/${i.zone}/workers/routes`, { pattern, script });
    made.route = (await cf.list<{ id: string; pattern: string }>(`/zones/${i.zone}/workers/routes`)).find((r) => r.pattern === pattern)?.id;
    if (made.route) i.record({ kind: "worker route", id: made.route, name: pattern, lasting: false });
    const seen = await askAs(tok, path, null);
    say("service auth", seen.echo?.selftest === true && seen.echo.common_name === tok.client_id && seen.echo.attach === "prove", seen.echo ? `the Worker saw ${JSON.stringify(seen.echo)}` : `Access answered ${seen.status || "nothing"}, not the Worker`);
    const anon = await anonymous(i.fetch, `https://${i.host}${path}`, i.team, app.aud);
    say("service auth", anon.ok, `without credentials: ${anon.what}`);
    // Review round 3, item 6: the attach's two audiences. Two path-scoped applications, as the publish
    // application (the Pi's prove) and the attach application (the consume side) are, each with its own
    // Service Auth policy and token; each token reaches the Worker with exactly its own application's
    // audience, and Access refuses each on the other's path.
    const proveApp = await pathApp(`${path}/prove`, policy);
    const second = await throwawayToken();
    const tokB = second.tok;
    const policyB = (await cf.post<{ id: string }>(`${A}/access/policies`, { name, decision: "non_identity", include: [{ service_token: { token_id: tokB.id } }], exclude: [], require: [], session_duration: "1h" })).id;
    made.policies.push(policyB);
    i.record({ kind: "access policy", id: policyB, name, lasting: false });
    const attachApp = await pathApp(`${path}/attach`, policyB);
    const p1 = await askAs(tok, `${path}/prove`, null);
    const a1 = await askAs(tokB, `${path}/attach`, null);
    const crossA = await once(tok, `${path}/attach`, null);
    const crossP = await once(tokB, `${path}/prove`, null);
    const audIs = (e: Echo | null, aud: string) => JSON.stringify(Array.isArray(e?.aud) ? e!.aud : [e?.aud]) === JSON.stringify([aud]);
    say(
      "two audiences",
      audIs(p1.echo, proveApp.aud) && p1.echo?.common_name === tok.client_id && audIs(a1.echo, attachApp.aud) && a1.echo?.common_name === tokB.client_id && proveApp.aud !== attachApp.aud && crossA.status === 403 && crossP.status === 403,
      `the prove path's token reached the Worker with ${JSON.stringify(p1.echo?.aud ?? p1.status)}, the attach path's with ${JSON.stringify(a1.echo?.aud ?? a1.status)}; across, Access answered ${crossA.status} and ${crossP.status}`,
    );
    // Seed a value, deploy new code with no migration: the same namespace, the same data.
    const value = randomBytes(8).toString("hex");
    const seeded = await askAs(tok, path, `seed ${value}`);
    const again = await upload(selfTestModule(true, "2"), store);
    const nsAfter = await namespaceOf();
    const read = await askAs(tok, path, "read");
    say(
      "seed",
      seeded.echo?.seed === value && again === null && nsAfter === ns && read.echo?.version === "2" && read.echo?.seed === value,
      `seeded ${seeded.echo?.seed === value ? "ok" : JSON.stringify(seeded.echo)}; a code deploy ${again === null ? "taken" : `refused with ${again.join(", ")}`}; the namespace ${nsAfter === ns ? "kept" : `now ${nsAfter}`}; read back ${JSON.stringify(read.echo)}`,
    );
    // The Worker's rollback to its first version, read back at 100%.
    await cf.post(`${A}/workers/scripts/${script}/deployments`, { strategy: "percentage", versions: [{ version_id: first.version, percentage: 100 }] });
    const back = await liveWorker(cf, i.acct, script);
    const old = await askAs(tok, path, "read");
    say("worker rollback", back.version === first.version && old.echo?.version === "1" && old.echo?.seed === value, `the live version reads ${back.version} (kept ${first.version}); the Worker answers ${JSON.stringify(old.echo)}`);
    const depA = await deployTo("a", "main");
    const depB = await deployTo("b", "main");
    const olderHosts = hostsOf(depA, sub2);
    const older = await pagesProbe(olderHosts, papp.aud);
    say("pages alias", olderHosts.length > 0 && !older.length, olderHosts.length ? (older.length ? older.join("; ") : `the older deployment's ${olderHosts.join(", ")} got Access's challenge`) : "the older deployment has no host of its own");
    await cf.post(`${A}/pages/projects/${project}/deployments/${depA.id}/rollback`, {});
    const live = await liveProduction(cf, i.acct, project);
    say("pages rollback", live === depA.id, `production reads ${live} after the rollback to ${depA.id} (from ${depB.id})`);
    // Review round 3, item 1: the newer deployment is still the latest on the production branch, and Pages
    // refuses its delete (which is why a rollback leaves the failed deployment as named residue).
    let refusedLatest: string | null = null;
    try {
      await deletePagesDeployment(cf, i.acct, project, depB.id);
    } catch (e) {
      if (e instanceof CfError && e.status >= 400 && e.status < 500) refusedLatest = `${e.status}${e.codes.length ? ` (codes ${e.codes.join(", ")})` : ""}`;
      else throw e;
    }
    const bStill = !(await deploymentGone(cf, i.acct, project, depB.id));
    say("latest delete", !!refusedLatest && bStill, refusedLatest ? `Pages refused to delete ${depB.id}, the latest on main though not production (${refusedLatest})` : `Pages deleted ${depB.id}, the latest on main${bStill ? "" : ", and it is gone"}`);
    const depC = await deployTo("c", "selftest");
    await deletePagesDeployment(cf, i.acct, project, depC.id);
    const cGone = await deploymentGone(cf, i.acct, project, depC.id);
    say("delete", depC.environment !== "production" && cGone, `the non-production deployment ${depC.id} ${cGone ? "is gone after its forced delete" : "is still there after its forced delete"}`);
    // The closing fallback itself, on the throwaways.
    const closed = await closeTraffic(cf, i.acct, { project, worker: script, zone: i.zone, routePatterns: [pattern], commit: i.commit, fetchFn: i.apiFetch, closedWorker, route: made.route ? { made: true, id: made.route, pattern, script } : null });
    i.record({ kind: "pages deployment", id: closed.closed, name: `the self-test's closed page ${closed.closed} of ${project}`, lasting: false });
    const routeLeft = (await cf.list<{ pattern: string }>(`/zones/${i.zone}/workers/routes`)).some((r) => r.pattern === pattern);
    if (!routeLeft) made.route = undefined;
    const closedVersion = (await liveWorker(cf, i.acct, script)).version;
    const closedOpen = [
      ...(await pagesProbe([sub2, ...olderHosts], papp.aud)),
      ...(await probeAll(i.fetch, [{ url: `https://${i.host}${path}`, app: "app" as const }], i.team, { ...i.auds, app: app.aud }, i.log, { retries: i.retries, wait: i.wait, retryAll: true })),
      ...(await workersDevGate(cf, i.acct, script, i.fetch, { version: closedVersion, wait: i.wait, log: i.log })),
    ];
    say(
      "closing",
      (await liveProduction(cf, i.acct, project)) === closed.closed && !!closed.worker && closedVersion === closed.worker && !routeLeft && !closedOpen.length,
      `production serves the closed page ${closed.closed}; the closed Worker ${closed.worker ?? "is not"} live; the route ${routeLeft ? "is still there" : "is removed"}; ${closedOpen.length ? closedOpen.join("; ") : "its hosts, its Worker's path and its workers.dev probe closed"}`,
    );
    const challenged = await probeSet(cf, { host: i.host, accountId: i.acct, teamDomain: i.team, pages: i.pages, auds: i.auds }, i.fetch, i.log, { wait: i.wait, retries: i.retries, scripts: [] });
    say("challenge", !challenged.length, challenged.length ? challenged.join("; ") : "every surface host and path got Access's challenge");
  } finally {
    // Remove the throwaways, in an order that never leaves a path open: the route first, the project
    // before its Access application.
    if (made.route) await cf.del(`/zones/${i.zone}/workers/routes/${made.route}`).catch(gone);
    if (made.project) await cf.del(`${A}/pages/projects/${project}`).catch(gone);
    for (const id of made.apps) await cf.del(`${A}/access/apps/${id}`).catch(gone);
    for (const id of made.policies) await cf.del(`${A}/access/policies/${id}`).catch(gone);
    for (const id of made.tokens) await cf.del(`${A}/access/service_tokens/${id}`).catch(gone);
    if (made.script) await cf.del(`${A}/workers/scripts/${script}`).catch(gone);
  }
  const scriptLeft = (await cf.rows<{ id: string }>(`${A}/workers/scripts`)).some((s) => s.id === script);
  const projectLeft = await cf.exists(`${A}/pages/projects/${project}`);
  say("gone", !scriptLeft && !projectLeft, `the throwaway script ${scriptLeft ? "is still listed" : "is gone"}, the throwaway project ${projectLeft ? "is still there" : "is gone"}`);
  await cf.patch(`${A}/pages/projects/${PROJECT}`, { deployment_configs: { production: { env_vars: { [SELFTEST_VAR]: { type: "plain_text", value: selfTestValue(i.acct, i.codeHash, new Date(i.now()).toISOString(), i.run) } } } } });
  if (!(await selfTestRecord(cf, i.acct, i.codeHash))) throw new Error("the live self-test's record did not read back on the Pages project");
  i.log(`the live self-test passed every step; recorded on the account for this deploy code (${SELFTEST_VAR}, ${i.codeHash.slice(0, 12)})`);
  return steps;
}

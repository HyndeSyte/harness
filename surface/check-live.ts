// The after-deploy check (surface/README.md, Deploy): a read-only script the operator runs by hand after
// deploying from a main commit. It never writes anything: every request it makes is a GET but five anonymous
// POSTs with an inert body (below), and the only
// credentials it reads are a read-only Cloudflare API token (Access: Apps and Policies, Read; Workers
// Scripts, Read) and, for the build id file, the digest, the outage count, alerts and the use count, the owner's own short-lived Access
// token for the app hostname. It never reads or
// sends the exporter's credentials. It checks:
// - the app hostname serves the expected build id (/build-id.txt, read through Access as the owner);
// - the Worker, not Pages, answers the owner's GET /snapshot/digest on the app hostname, and serves that
//   hostname (round 2 of pull request 109, items 2 and 4);
// - the Worker's two hostname settings, read back through the API, are set and name the two hostnames
//   (round 2, item 4: a blank or mismatched one silently stops the exporter's uploads);
// - the data routes on both hostnames, asked anonymously, are refused by Access and carry Cache-Control
//   no-store; on the ingest hostname the refusal must be Access's own 401 or 403, never a redirect to a
//   sign-in page (that would mean its policy is Allow, not Service Auth: round 1 of pull request 109, item 3);
// - the answer routes that take a POST (/answers, /devices, /alerts and /counts on the app hostname, /answers/ack on the ingest
//   hostname), asked anonymously with an inert body no route accepts, are refused by Access the same way and
//   carry Cache-Control no-store (Cain 0.28.0 review round 4);
// - the Worker's workers.dev host gives no Worker response;
// - the Pages project's pages.dev hostnames (the production one, the main branch alias and a preview
//   alias) are each refused by Access, never served (round 2 of pull request 109, item 1);
// - the account's Access applications, read through the API: exactly one application covers each hostname,
//   on the whole hostname (no path), with exactly one policy holding exactly one include and nothing else:
//   on the app hostname, allow the owner's email alone; on the ingest hostname, Service Auth for the
//   exporter's service token alone (round 2, item 3: anything broader fails).
// One plain line per check; on any failure it exits 1, with a line on how to roll back, or, when only alerts are
// broken, on what is wrong with them.
//
// Run: bun surface/check-live.ts, with in the environment SURFACE_APP_HOST, SURFACE_INGEST_HOST,
//   SURFACE_BUILD_ID, SURFACE_OWNER_ACCESS_TOKEN, SURFACE_OWNER_EMAIL, SURFACE_ACCESS_TEAM_DOMAIN,
//   SURFACE_APP_ACCESS_APP_ID, SURFACE_INGEST_ACCESS_APP_ID, SURFACE_EXPORTER_SERVICE_TOKEN_ID,
//   SURFACE_WORKERS_SUBDOMAIN, SURFACE_PAGES_PROJECT, SURFACE_CHECK_API_TOKEN, CLOUDFLARE_ACCOUNT_ID;
//   and SURFACE_ALERTS_STOPPED=1 only while the alerts' sending key is deleted on purpose.

import { isIsoTime } from "./shared/canonical";
import { DEVICES } from "./shared/visit";
import { deviceName } from "./worker/src/alerts";
import { isOutages } from "./worker/src/outages";
import { parseJson, readCapped } from "./worker/src/worker";

export const ROLLBACK =
  "Cloudflare's dashboard rollback (Workers and Pages: the deployment's Rollback) restores the last good deployment.";
export const WORKER = "surface-snapshot";

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
export interface Settings {
  appHost: string;
  ingestHost: string;
  buildId: string;
  ownerAccessToken: string;
  owner: string;
  team: string;
  appAccessId: string;
  ingestAccessId: string;
  exporterTokenId: string;
  workersSubdomain: string;
  pagesProject: string;
  apiToken: string;
  account: string;
  alertsStopped?: boolean; // the alerts' sending key was deleted on purpose
}
// alerts: what is wrong with alerts, for the last line.
export type Line = { ok: boolean; text: string; alerts?: string };

// One GET, no redirect followed. Network errors and 5xx are tried again a few times: a deploy can take a
// little while to reach every edge.
export async function ask(fetchFn: Fetch, url: string, headers: Record<string, string> = {}, tries = 4, wait = (ms: number) => Bun.sleep(ms)): Promise<Response | null> {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchFn(url, { method: "GET", redirect: "manual", headers: { "user-agent": "surface-check-live", ...headers } });
      if (res.status < 500 || i === tries - 1) return res;
      await res.body?.cancel();
    } catch {
      if (i === tries - 1) return null;
    }
    await wait(3_000);
  }
  return null;
}

// The anonymous POST probes (Cain 0.28.0 review round 4): no credentials, and a body no route of the Worker takes
// (not an answer's envelope, not an enrollment, not {"through": n}), so even a Worker left open would change nothing.
export const INERT_BODY = JSON.stringify({ check: "surface-check-live" });
export async function poke(fetchFn: Fetch, url: string, tries = 4, wait = (ms: number) => Bun.sleep(ms)): Promise<Response | null> {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchFn(url, { method: "POST", redirect: "manual", body: INERT_BODY,
        headers: { "user-agent": "surface-check-live", "content-type": "application/json" } });
      if (res.status < 500 || i === tries - 1) return res;
      await res.body?.cancel();
    } catch {
      if (i === tries - 1) return null;
    }
    await wait(3_000);
  }
  return null;
}

// Access's refusal of an anonymous request: a redirect to the team's /cdn-cgi/access/login/, or a 401 or
// 403 that Access served itself (its cf-access-domain header names the hostname asked for). Null when it is one. With
// login false (the ingest hostname, whose one policy is Service Auth) any redirect is wrong: a redirect to
// a sign-in page there means the policy is Allow, and the exporter would get a login page too.
export const INGEST_LOGIN =
  "Access sent it to a sign-in page: the ingest application's policy action must be Service Auth, not Allow (surface/README.md, One-time setup)";
const LOGIN = "/cdn-cgi/access/login/";
// `host` is the hostname asked for, and `aud` the tag of its own application, read through the API. A 401 or 403 of
// Access names them in cf-access-domain and cf-access-aud; its redirect names them in the sign-in address. Both must
// match wherever an aud is given (without one, the hostname, and that a tag is there). Only whether they match is
// ever said: never a location, a hostname, a tag or a header's value.
export function refusalProblem(res: Response | null, team: string, login: boolean, host: string, aud?: string | null): string | null {
  if (!res) return "no answer";
  if ([301, 302, 303, 307, 308].includes(res.status)) {
    if (!login) return `${res.status}: ${INGEST_LOGIN}`;
    let to: URL;
    try {
      to = new URL(res.headers.get("location") ?? "");
    } catch {
      return `${res.status} with no usable location`;
    }
    if (to.origin !== team) return `${res.status}, but not to this team's Access`;
    if (!to.pathname.startsWith(LOGIN)) return `${res.status} to this team, but not to its sign-in`;
    // The sign-in address is /cdn-cgi/access/login/<hostname>?kid=<the application's tag>&redirect_url=... (Cloudflare's
    // own Pages plugin builds it so, cloudflare/pages-plugins, packages/cloudflare-access/src/api/index.ts, and its
    // documentation calls kid the application's AUD tag). Any other shape fails, saying what was missing.
    const named = to.pathname.slice(LOGIN.length), tags = to.searchParams.getAll("kid");
    if (!named || named.includes("/")) return `${res.status} to this team's sign-in, but not with one hostname after login/`;
    if (named.toLowerCase() !== host.toLowerCase()) return `${res.status} to this team's sign-in, but for another hostname`;
    if (tags.length !== 1 || !tags[0]) return `${res.status} to this team's sign-in, but with ${tags.length > 1 ? "more than one application tag" : "no application tag"} (kid)`;
    if (aud === undefined) return null;
    if (!aud) return `${res.status} to this team's sign-in, but its application's tag could not be read to compare`;
    return tags[0] === aud ? null : `${res.status} to this team's sign-in, but not for this hostname's application`;
  }
  if (res.status === 401 || res.status === 403) {
    const domain = (res.headers.get("cf-access-domain") ?? "").toLowerCase();
    if (!domain) return `${res.status}, but not from Access`;
    if (domain !== host.toLowerCase()) return `${res.status} from Access, but for another hostname`;
    if (aud === undefined) return null;
    if (!aud) return `${res.status} from Access, but its application's tag could not be read to compare`;
    return res.headers.get("cf-access-aud") === aud ? null : `${res.status} from Access, but not from this hostname's application`;
  }
  return `${res.status}${res.status >= 200 && res.status < 300 ? ", served without Access" : ""}`;
}

// --- the Access applications ---------------------------------------------------------------------------

export type App = { id?: unknown; aud?: unknown; name?: unknown; domain?: unknown; self_hosted_domains?: unknown; destinations?: unknown; policies?: unknown };
type Rule = Record<string, unknown>;
const empty = (v: unknown) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);

// Every hostname-and-path an application covers, as the API gives them.
export function domainsOf(app: App): string[] {
  const out = new Set<string>();
  if (typeof app.domain === "string" && app.domain) out.add(app.domain);
  if (Array.isArray(app.self_hosted_domains)) for (const d of app.self_hosted_domains) if (typeof d === "string" && d) out.add(d);
  if (Array.isArray(app.destinations))
    for (const d of app.destinations) {
      const uri = d && typeof d === "object" ? (d as Rule).uri : undefined;
      if (typeof uri === "string" && uri) out.add(uri);
    }
  return [...out];
}
// A domain entry's hostname and path ("host/path" or "host"), lower case, a scheme dropped.
function split(domain: string): { host: string; path: string } {
  const d = domain.trim().toLowerCase().replace(/^[a-z]+:\/\//, "");
  const i = d.indexOf("/");
  return i < 0 ? { host: d, path: "" } : { host: d.slice(0, i), path: d.slice(i).replace(/\/+$/, "") };
}
// Whether a domain entry covers this hostname: the same host, or a wildcard over it.
function covers(domain: string, host: string): boolean {
  const h = split(domain).host;
  if (h === host) return true;
  if (h.startsWith("*.")) return host.endsWith(h.slice(1));
  return h === "*";
}

// What is wrong with how the account's applications cover one hostname, or null: exactly one application
// covers it, it is the one expected, and it covers the hostname whole, never a path.
export function coverageProblem(apps: App[], host: string, expectedId: string, label: string): string | null {
  const over = apps.filter((a) => domainsOf(a).some((d) => covers(d, host)));
  if (over.length !== 1) return `${over.length} Access applications cover the ${label} hostname, not exactly one`;
  const app = over[0];
  if (app.id !== expectedId) return `the Access application on the ${label} hostname is not the one named in SURFACE_${label.toUpperCase()}_ACCESS_APP_ID`;
  const paths = domainsOf(app).filter((d) => covers(d, host) && split(d).path !== "");
  if (paths.length) return `the ${label} hostname's Access application is on a path, not the whole hostname`;
  return null;
}

// The one policy's shape: what is wrong with it, or null. Round 2 of pull request 109, item 3: exactly one
// policy, with exactly one include rule of exactly the expected kind and fields, and no exclude or
// require rules at all (an absent, null or empty list is none; anything else is broader and fails).
const RULE_LISTS = ["include", "exclude", "require"];
function onePolicy(app: App, decision: string, label: string, kind: string, field: string): { value: unknown } | string {
  const policies = app.policies;
  if (!Array.isArray(policies)) return `the ${label} Access application's policies could not be read`;
  if (policies.length !== 1) return `the ${label} Access application has ${policies.length} policies, not exactly one`;
  const p = policies[0] as Rule;
  if (!p || typeof p !== "object") return `the ${label} Access application's policy could not be read`;
  if (p.decision !== decision) return `the ${label} Access policy's action is ${JSON.stringify(p.decision)}, not ${decision}`;
  if (!empty(p.exclude)) return `the ${label} Access policy has exclude rules`;
  if (!empty(p.require)) return `the ${label} Access policy has require rules`;
  // Any other rule list (a field ending in _rules, or holding rules) is an extra rule.
  for (const [k, v] of Object.entries(p))
    if (!RULE_LISTS.includes(k) && /rules?$/.test(k) && !empty(v) && !(v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0))
      return `the ${label} Access policy has extra rules (${k})`;
  const include = p.include;
  if (!Array.isArray(include) || include.length !== 1) return `the ${label} Access policy's include is not exactly one rule`;
  const rule = include[0] as Rule;
  if (!rule || typeof rule !== "object" || Object.keys(rule).length !== 1) return `the ${label} Access policy's include is not exactly one rule`;
  const inner = rule[kind] as Rule | null | undefined;
  if (!inner || typeof inner !== "object" || Array.isArray(inner)) return "";
  if (Object.keys(inner).length !== 1 || !(field in inner)) return `the ${label} Access policy's include rule has fields other than ${kind}.${field}`;
  return { value: inner[field] };
}

// The app hostname: allow, the owner's email alone.
export function ownerPolicyProblem(app: App, owner: string): string | null {
  const p = onePolicy(app, "allow", "app", "email", "email");
  if (p === "") return "the app Access policy's include is not one email address";
  if (typeof p === "string") return p;
  if (typeof p.value !== "string") return "the app Access policy's include is not one email address";
  if (p.value.trim().toLowerCase() !== owner.trim().toLowerCase()) return "the app Access policy's include is an email other than the owner's";
  return null;
}

// The ingest hostname: Service Auth (non_identity), the exporter's service token alone.
export function servicePolicyProblem(app: App, tokenId: string): string | null {
  const p = onePolicy(app, "non_identity", "ingest", "service_token", "token_id");
  if (p === "") return "the ingest Access policy's include is not one service token";
  if (typeof p === "string") return p;
  if (typeof p.value !== "string") return "the ingest Access policy's include is not one service token";
  if (p.value !== tokenId) return "the ingest Access policy's include is a service token other than the exporter's";
  return null;
}

// --- the Worker's hostname settings (round 2 of pull request 109, item 4) -------------------------------

// The Worker's two hostname settings, as the API's script settings give its bindings: what is wrong, or
// null. Each must be a plain-text variable (the deploy file writes them), set, and name its hostname.
export type Binding = { type?: unknown; name?: unknown; text?: unknown };
export function hostSettingsProblems(bindings: unknown, appHost: string, ingestHost: string): string[] {
  if (!Array.isArray(bindings)) return ["the Worker's settings could not be read"];
  const out: string[] = [];
  for (const [name, want] of [["APP_ORIGIN", `https://${appHost}`], ["INGEST_HOSTNAME", ingestHost]] as const) {
    const b = (bindings as Binding[]).filter((x) => x && x.name === name);
    const stop = "while it is, the Worker serves nothing there and the exporter's uploads stop";
    if (b.length === 0) out.push(`the Worker's ${name} is not set (blank): ${stop}`);
    else if (b.length > 1 || b[0].type !== "plain_text") out.push(`the Worker's ${name} is not the one plain-text setting the deploy file writes, so it can't be read back: redeploy with surface/worker/deploy-config.ts`);
    else {
      const v = typeof b[0].text === "string" ? b[0].text.trim().toLowerCase().replace(/\/+$/, "") : "";
      if (!v) out.push(`the Worker's ${name} is blank: ${stop}`);
      else if (v !== want) out.push(`the Worker's ${name} is ${JSON.stringify(v.slice(0, 100))}, not ${JSON.stringify(want)}: ${stop}`);
    }
  }
  return out;
}

// The owner's GET /snapshot/digest on the app hostname, through Access with the owner's own token: what
// is wrong, or null. The Worker's answer is JSON with Cache-Control private, no-store: the digest (200)
// or "no snapshot yet" (404). Pages' answer (HTML, the app's own files) means the Worker's route is not
// taking that path; the Worker's plain-text 404 means its APP_ORIGIN doesn't name this hostname.
export async function digestProblem(res: Response | null): Promise<string | null> {
  if (!res) return "no answer";
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  const cache = res.headers.get("cache-control") ?? "";
  const text = await res.text().catch(() => "");
  if (res.status === 404 && type.startsWith("text/plain") && text === "not found\n")
    return "the Worker does not serve this hostname (its APP_ORIGIN names another, or is blank)";
  if (!type.startsWith("application/json") || !/private, no-store/.test(cache))
    return `${res.status} ${type || "with no content type"}, not the Worker's answer: Pages served it, so the Worker's route does not take /snapshot/digest`;
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (res.status === 200 && typeof body.digest === "string") return null;
  if (res.status === 404 && body.error === "no snapshot yet") return null;
  return `the Worker answered ${res.status}${typeof body.error === "string" ? ` (${body.error.slice(0, 160)})` : ""}, not the owner's digest`;
}

// The owner's GET /outages: which of its three answers the Worker gives, or what is wrong. "unknown" is no
// fault of the deploy: the Worker's log says why it can't count.
const OUTAGES_MAX = 1024;
export async function outagesState(res: Response | null): Promise<{ state: string } | { problem: string }> {
  const bytes = res && (await readCapped(res, OUTAGES_MAX).catch(() => null));
  const answer = bytes && parseJson(bytes)?.value;
  if (res?.status === 200 && isOutages(answer) && /private, no-store/.test(res.headers.get("cache-control") ?? "")) return { state: answer.state };
  return { problem: `${res ? res.status : "no answer"}, not one of the Worker's three answers (does its route take /outages?)` };
}

// The owner's GET /alerts: whether the Worker has its sending key, how many devices alerts are on for (after a key is
// lost or changed, none until he opens the site on each), whether its last sends went through and which
// devices' alerts stopped, or what is wrong.
const isCount = (v: unknown): v is number => Number.isInteger(v) && Number(v) >= 0;
// `broken`: alerts were on and don't come, which no rollback of the site mends; `short`: it is so on some devices only,
// or on purpose (`stopped`).
export async function alertsState(res: Response | null, stopped = false): Promise<{ state: string; broken?: string; short?: string } | { problem: string }> {
  const bytes = res && (await readCapped(res, 4096).catch(() => null));
  const answer = bytes && (parseJson(bytes)?.value as { v?: unknown; key?: unknown; devices?: unknown; had?: unknown; failed?: { status?: unknown; at?: unknown } | null; stopped?: Record<string, unknown> } | null | undefined);
  const n = answer?.devices, had = answer?.had ?? 0;
  if (res?.status !== 200 || answer?.v !== 1 || !(answer.key === null || typeof answer.key === "string") || !isCount(n) || !isCount(had))
    return { problem: `${res ? res.status : "no answer"}, not the Worker's answer (does its route take /alerts?)` };
  const { status, at } = answer.failed ?? {};
  const failing = Number.isInteger(status) && typeof at === "string" && isIsoTime(at) ? `alerts aren't getting through: ${status ? `the push service answered ${status}` : "no answer from the push service"} at ${at}` : "";
  // Two of the site's own fixed words, and a time: nothing else of an answer is printed.
  const ended = Object.entries(answer.stopped ?? {}).filter(([name, at]) => deviceName(name) === name && isIsoTime(at));
  const devices = (k: number) => `${k} device${k > 1 ? "s" : ""}`;
  const state = [answer.key ? `set up, ${n ? devices(n) : "no device"} on` : "not set up", ...(failing ? [`but ${failing}`] : [])].join(", ") + ended.map(([name, at]) => `; stopped on ${name} at ${at}`).join("");
  if (stopped && answer.key) return { state, broken: "the sending key is there after all, though SURFACE_ALERTS_STOPPED says they are stopped on purpose" };
  if (failing) return { state, broken: failing };
  if (n) return ended.length ? { state, short: `alerts stopped on ${ended.map(([name]) => name).join(", ")}; opening the site there turns them on again` } : { state };
  const were = had ? `${devices(had)} had them on before the sending key was lost or changed` : "";
  if (were && stopped) return { state: `${state}, though ${were}`, short: "alerts are stopped on purpose, as SURFACE_ALERTS_STOPPED says" };
  if (!answer.key) return were ? { state: `${state}, though ${were}`, broken: `${were}, and there is none now (as it should be only if it was deleted on purpose)` } : { state };
  if (were || ended.length) return { state: `${state}${were ? `, though ${were}` : ""}`, broken: `no device has them on${were ? `, though ${were}` : " any more"}: the site has to be opened on each` };
  return { state: `${state}: nobody has turned them on, which is no fault` };
}

// The owner's GET /counts: how many screens he opened in the last 7 days, and on which devices the site opened with no
// signal, or what is wrong.
export async function countsState(res: Response | null): Promise<{ state: string } | { problem: string }> {
  const bytes = res && (await readCapped(res, 4096).catch(() => null));
  const a = bytes && (parseJson(bytes)?.value as { v?: unknown; days?: unknown; total?: unknown; noSignal?: Record<string, unknown> } | null | undefined);
  const kept = DEVICES.flatMap((d) => (isCount(a?.noSignal?.[d]) ? [`${a.noSignal[d]} on ${d}`] : [])).join(", ");
  if (res?.status === 200 && a?.v === 1 && a.days === 7 && isCount(a.total)) return { state: `${a.total} screens opened in the last 7 days${kept && `; opened with no signal: ${kept}`}` };
  return { problem: `${res ? res.status : "no answer"}, not the Worker's answer (does its route take /counts?)` };
}

async function api<T>(fetchFn: Fetch, s: Settings, path: string): Promise<{ result: T; info?: Rule } | string> {
  try {
    const res = await fetchFn(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(s.account)}${path}`, {
      method: "GET",
      headers: { authorization: `Bearer ${s.apiToken}` },
    });
    const body = (await res.json()) as { success?: boolean; result?: T; result_info?: Rule };
    if (!res.ok || body.success !== true || body.result === undefined) return `HTTP ${res.status}`;
    return { result: body.result, info: body.result_info };
  } catch {
    return "no answer";
  }
}

// --- the checks ----------------------------------------------------------------------------------------

export async function checkLive(s: Settings, fetchFn: Fetch = fetch, wait?: (ms: number) => Promise<void>): Promise<Line[]> {
  const lines: Line[] = [];
  const line = (problem: string | null, okText: string) => lines.push(problem ? { ok: false, text: problem } : { ok: true, text: okText });
  const app = `https://${s.appHost}`;
  const ingest = `https://${s.ingestHost}`;

  // 1. The build, on the app hostname, read as the owner through Access.
  const b = await ask(fetchFn, `${app}/build-id.txt`, { "cf-access-token": s.ownerAccessToken }, 4, wait);
  const served = b && b.status === 200 ? (await b.text()).trim() : null;
  line(
    served === s.buildId ? null : `${app}/build-id.txt does not serve the expected build id (${served === null ? `not read: ${b ? b.status : "no answer"}` : `it serves ${JSON.stringify(served.slice(0, 80))}`})`,
    `${app} serves build ${s.buildId}`,
  );

  // 1b. The Worker, not Pages, takes the owner's digest on the app hostname, and serves that hostname
  // (round 2 of pull request 109, items 2 and 4). A GET; the answer holds a hash, a revision and a key id.
  const dg = await ask(fetchFn, `${app}/snapshot/digest`, { "cf-access-token": s.ownerAccessToken }, 4, wait);
  const dgWhy = await digestProblem(dg);
  line(dgWhy ? `GET ${app}/snapshot/digest as the owner: ${dgWhy}` : null, `GET ${app}/snapshot/digest as the owner: the Worker answers, not Pages`);

  const og = await outagesState(await ask(fetchFn, `${app}/outages`, { "cf-access-token": s.ownerAccessToken }, 4, wait));
  line("problem" in og ? `GET ${app}/outages as the owner: ${og.problem}` : null, `GET ${app}/outages as the owner: ${"state" in og ? og.state : ""}`);

  const al = await alertsState(await ask(fetchFn, `${app}/alerts`, { "cf-access-token": s.ownerAccessToken }, 4, wait), s.alertsStopped);
  line("problem" in al ? `GET ${app}/alerts as the owner: ${al.problem}` : null, `GET ${app}/alerts as the owner: ${"state" in al ? al.state : ""}`);
  if ("state" in al) Object.assign(lines.at(-1)!, al.broken ? { ok: false, alerts: al.broken } : al.short ? { alerts: al.short } : {});

  const uc = await countsState(await ask(fetchFn, `${app}/counts`, { "cf-access-token": s.ownerAccessToken }, 4, wait));
  line("problem" in uc ? `GET ${app}/counts as the owner: ${uc.problem}` : null, `GET ${app}/counts as the owner: ${"state" in uc ? uc.state : ""}`);

  // The two applications, read by id (GET only): their policies are checked in step 4, and each one's own tag is
  // what a refusal on its hostname must carry.
  const read = { app: await api<App>(fetchFn, s, `/access/apps/${encodeURIComponent(s.appAccessId)}`), ingest: await api<App>(fetchFn, s, `/access/apps/${encodeURIComponent(s.ingestAccessId)}`) };
  const audOf = (r: (typeof read)["app"]) => (typeof r !== "string" && typeof r.result.aud === "string" && r.result.aud ? r.result.aud : null);
  const refused = (res: Response | null, url: string) =>
    url.startsWith(`${ingest}/`) ? refusalProblem(res, s.team, false, s.ingestHost, audOf(read.ingest)) : refusalProblem(res, s.team, true, s.appHost, audOf(read.app));

  // 2. The data routes, anonymous: refused by Access, never cached.
  for (const url of [`${app}/snapshot`, `${app}/snapshot?x`, `${app}/snapshot/digest`, `${app}/answers`, `${app}/devices`, `${app}/outages`, `${app}/alerts`, `${app}/counts`, `${ingest}/snapshot`, `${ingest}/snapshot/digest`, `${ingest}/answers?after=0`]) {
    const res = await ask(fetchFn, url, {}, 4, wait);
    const why = refused(res, url);
    const cache = res?.headers.get("cache-control") ?? "";
    await res?.body?.cancel();
    line(
      why ? `GET ${url} without credentials was not refused by Access: ${why}` : /(^|[\s,])no-store($|[\s,])/i.test(cache) ? null : `GET ${url} has no Cache-Control no-store`,
      `GET ${url} without credentials: refused by Access, Cache-Control no-store`,
    );
  }

  // 2b. The answer routes that take a POST, anonymous, with the inert body: refused by Access, never cached.
  for (const url of [`${app}/answers`, `${app}/devices`, `${app}/alerts`, `${app}/counts`, `${ingest}/answers/ack`]) {
    const res = await poke(fetchFn, url, 4, wait);
    const why = refused(res, url);
    const cache = res?.headers.get("cache-control") ?? "";
    await res?.body?.cancel();
    line(
      why ? `POST ${url} without credentials was not refused by Access: ${why}` : /(^|[\s,])no-store($|[\s,])/i.test(cache) ? null : `POST ${url} has no Cache-Control no-store`,
      `POST ${url} without credentials: refused by Access, Cache-Control no-store`,
    );
  }

  // 3. workers.dev: an answer, and never the Worker's.
  const dev = `https://${WORKER}.${s.workersSubdomain}.workers.dev/snapshot`;
  const d = await ask(fetchFn, dev, {}, 4, wait);
  let devProblem: string | null = null;
  if (!d) devProblem = `${dev} gave no answer at all (check SURFACE_WORKERS_SUBDOMAIN)`;
  else {
    const text = await d.text();
    let workerJson = false;
    try {
      const j = JSON.parse(text);
      workerJson = !!j && typeof j === "object" && "error" in j;
    } catch {}
    if (d.status < 400 || workerJson || /private, no-store/.test(d.headers.get("cache-control") ?? ""))
      devProblem = `${dev} answered as the Worker (${d.status}): workers.dev must be off`;
  }
  line(devProblem, `${dev}: no Worker response`);

  // 3b. The Pages project's pages.dev hostnames, anonymous: never open (round 1 of pull request 109, item 6).
  for (const [host, kind] of pagesHosts(s.pagesProject)) {
    const url = `https://${host}/build-id.txt`;
    const res = await ask(fetchFn, url, {}, 4, wait);
    const p = pagesProblem(res, s.team, kind, host);
    await res?.body?.cancel();
    line(p.problem, `${url}: ${p.okText}`);
  }

  // 3c. The Worker's hostname settings, read back through the API (round 2, item 4).
  const ws = await api<{ bindings?: unknown }>(fetchFn, s, `/workers/scripts/${WORKER}/settings`);
  if (typeof ws === "string") line(`the Worker's settings could not be read (${ws}), so whether its hostname settings are blank is unknown`, "");
  else {
    const p = hostSettingsProblems(ws.result.bindings, s.appHost, s.ingestHost);
    if (p.length) for (const x of p) line(x, "");
    else line(null, `the Worker's APP_ORIGIN and INGEST_HOSTNAME name ${s.appHost} and ${s.ingestHost}`);
  }

  // 4. The Access applications, read through the API (GET only).
  const all: App[] = [];
  let listProblem: string | null = null;
  for (let page = 1; page <= 50; page++) {
    const r = await api<App[]>(fetchFn, s, `/access/apps?per_page=100&page=${page}`);
    if (typeof r === "string") {
      listProblem = `the account's Access applications could not be listed (${r})`;
      break;
    }
    all.push(...r.result);
    const total = Number(r.info?.total_pages ?? 1);
    if (!Number.isFinite(total) || page >= total || r.result.length === 0) break;
  }
  if (listProblem) line(listProblem, "");
  else {
    line(coverageProblem(all, s.appHost, s.appAccessId, "app"), `exactly one Access application covers ${s.appHost}, on the whole hostname`);
    line(coverageProblem(all, s.ingestHost, s.ingestAccessId, "ingest"), `exactly one Access application covers ${s.ingestHost}, on the whole hostname`);
  }
  for (const [label, check, okText] of [
    ["app", (a: App) => ownerPolicyProblem(a, s.owner), "the app hostname's Access policy: allow, the owner's email only"],
    ["ingest", (a: App) => servicePolicyProblem(a, s.exporterTokenId), "the ingest hostname's Access policy: Service Auth, the exporter's service token only"],
  ] as const) {
    const r = read[label];
    line(typeof r === "string" ? `the ${label} Access application could not be read (${r})` : check(r.result), okText);
  }
  return lines;
}

// The pages.dev hostnames checked: the production one (it always serves the latest production deploy),
// the production branch's alias, and a preview alias no deploy makes (so it shows whether Access covers
// every preview hostname: Access answers before Pages looks for a deployment).
export type PagesKind = "production" | "branch" | "preview";
export const PREVIEW_PROBE = "check-live-preview";
export function pagesHosts(project: string): [string, PagesKind][] {
  return [
    [`${project}.pages.dev`, "production"],
    [`main.${project}.pages.dev`, "branch"],
    [`${PREVIEW_PROBE}.${project}.pages.dev`, "preview"],
  ];
}
// Whether a pages.dev hostname is open (round 2 of pull request 109, item 1): it must be refused by Access,
// the production one and every alias alike (one Access application, the owner's email only, on
// <project>.pages.dev and *.<project>.pages.dev). Anything else, the app served, a 404 or a redirect
// elsewhere included, fails.
export function pagesProblem(res: Response | null, team: string, kind: PagesKind, asked: string): { problem: string | null; okText: string } {
  const host = kind === "production" ? "the production pages.dev hostname" : kind === "branch" ? "the main branch's pages.dev alias" : "a preview pages.dev hostname";
  const fix = "put the owner-only Access application on <project>.pages.dev and *.<project>.pages.dev (surface/README.md, One-time setup)";
  if (!res) return { problem: `${host} gave no answer, so whether pages.dev is open is unknown`, okText: "" };
  // Its application is not one this check reads by id, so only the hostname is compared.
  if (!refusalProblem(res, team, true, asked)) return { problem: null, okText: `pages.dev is closed: ${host} is refused by Access` };
  const served = res.status >= 200 && res.status < 300;
  return { problem: `pages.dev is ${served ? "open" : "not behind Access"}: ${host} answered ${res.status} without Access${served ? " (the app itself)" : ""}; ${fix}`, okText: "" };
}

export const NEEDED = [
  "SURFACE_APP_HOST",
  "SURFACE_INGEST_HOST",
  "SURFACE_BUILD_ID",
  "SURFACE_OWNER_ACCESS_TOKEN",
  "SURFACE_OWNER_EMAIL",
  "SURFACE_ACCESS_TEAM_DOMAIN",
  "SURFACE_APP_ACCESS_APP_ID",
  "SURFACE_INGEST_ACCESS_APP_ID",
  "SURFACE_EXPORTER_SERVICE_TOKEN_ID",
  "SURFACE_WORKERS_SUBDOMAIN",
  "SURFACE_PAGES_PROJECT",
  "SURFACE_CHECK_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
] as const;
const HOST = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

// The settings, or the names of the ones missing or malformed (never their values).
export function settingsFromEnv(env: Record<string, string | undefined>): Settings | string[] {
  const v = (name: string) => (env[name] ?? "").trim();
  const bad: string[] = NEEDED.filter((n) => !v(n));
  for (const n of ["SURFACE_APP_HOST", "SURFACE_INGEST_HOST"]) if (v(n) && !HOST.test(v(n).toLowerCase())) bad.push(`${n} (not a plain hostname)`);
  if (v("SURFACE_PAGES_PROJECT") && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(v("SURFACE_PAGES_PROJECT"))) bad.push("SURFACE_PAGES_PROJECT (not a Pages project name)");
  if (v("SURFACE_APP_HOST") && v("SURFACE_APP_HOST").toLowerCase() === v("SURFACE_INGEST_HOST").toLowerCase()) bad.push("SURFACE_INGEST_HOST (the same as SURFACE_APP_HOST)");
  if (!["", "1"].includes(v("SURFACE_ALERTS_STOPPED"))) bad.push("SURFACE_ALERTS_STOPPED (1, or left out)");
  if (bad.length) return bad;
  return {
    appHost: v("SURFACE_APP_HOST").toLowerCase(),
    ingestHost: v("SURFACE_INGEST_HOST").toLowerCase(),
    buildId: v("SURFACE_BUILD_ID"),
    ownerAccessToken: v("SURFACE_OWNER_ACCESS_TOKEN"),
    owner: v("SURFACE_OWNER_EMAIL"),
    team: v("SURFACE_ACCESS_TEAM_DOMAIN").replace(/\/+$/, "").replace(/^(https?:\/\/)?/i, "https://").toLowerCase(),
    appAccessId: v("SURFACE_APP_ACCESS_APP_ID"),
    ingestAccessId: v("SURFACE_INGEST_ACCESS_APP_ID"),
    exporterTokenId: v("SURFACE_EXPORTER_SERVICE_TOKEN_ID"),
    workersSubdomain: v("SURFACE_WORKERS_SUBDOMAIN"),
    pagesProject: v("SURFACE_PAGES_PROJECT"),
    apiToken: v("SURFACE_CHECK_API_TOKEN"),
    account: v("CLOUDFLARE_ACCOUNT_ID"),
    alertsStopped: v("SURFACE_ALERTS_STOPPED") === "1",
  };
}

// The printed report: one line per check, then the verdict; exit code 1 on any failure.
export function report(lines: Line[]): { text: string[]; code: number } {
  const text = lines.map((l) => `${l.ok ? "ok  " : "FAIL"} ${l.text}`);
  const failed = lines.filter((l) => !l.ok);
  const said = lines.find((l) => l.alerts);
  // Alerts that are broken are named here, and never with a rollback, which can lose their key.
  const alerts = !said ? "" : said.ok ? `, but ${said.alerts}` : ` Alerts are broken: ${said.alerts}. Don't roll back for that (surface/README.md, Alerts).`;
  if (failed.some((l) => !l.alerts)) text.push(`FAIL the live surface is not as it should be. ${ROLLBACK}${alerts && !said!.ok ? alerts : ""}`);
  else text.push(failed.length ? `FAIL the site itself is as it should be.${alerts}` : `ok   every check passed${alerts}`);
  return { text, code: failed.length ? 1 : 0 };
}

if (import.meta.main) {
  const s = settingsFromEnv(process.env);
  if (Array.isArray(s)) {
    console.log(`FAIL not set: ${s.join(", ")} (surface/README.md, After a deploy). Nothing was checked.`);
    process.exit(1);
  }
  let out: { text: string[]; code: number };
  try {
    out = report(await checkLive(s));
  } catch {
    out = { text: [`FAIL the check itself failed. ${ROLLBACK}`], code: 1 };
  }
  for (const l of out.text) console.log(l);
  process.exit(out.code);
}

// CI: the Worker must have no workers.dev host and no preview URLs, so it answers only on its
// route behind Access. Fails if workers_dev or preview_urls is missing, or anything but false. The
// store must be the Durable Object: the STORE binding to SnapshotStore with its migration, and no
// KV namespace. Round 2 of pull request 109, item 2: its routes are exactly routesFor (the two data
// paths and the two answer posts on the app hostname, and the whole ingest hostname), and its two
// hostname settings name the same hostnames (placeholders in the template, the operator's in the deploy
// file deploy-config.ts writes).
// Run: bun surface/worker/check-wrangler.ts [path to wrangler.toml]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROADS } from "./src/calendar";

// The template's placeholder hostnames (.invalid never resolves, so the template can't deploy as it is).
export const APP_PLACEHOLDER = "app-hostname.invalid";
export const INGEST_PLACEHOLDER = "ingest-hostname.invalid";
// The only routes the Worker is bound to: the snapshot's two paths and the site's two answer posts
// (/answers, /devices), outage count (/outages), alerts (/alerts) and sealed pages (/calendar, /mail, /life, /readings) on the app hostname, and the whole ingest hostname (the Pi's GET /answers and
// POST /answers/ack included).
export const routesFor = (app: string, ingest: string) => [`${app}/snapshot`, `${app}/snapshot/digest`, `${app}/answers`, `${app}/devices`, `${app}/outages`, `${app}/alerts`, `${app}/alerts/shown`, ...Object.keys(ROADS).map((p) => `${app}${p}`), `${ingest}/*`];

// What is wrong with a parsed config's routes and hostname settings for these two hostnames.
export function routesProblems(config: Record<string, unknown>, app: string, ingest: string): string[] {
  const problems: string[] = [];
  const want = routesFor(app, ingest);
  const routes = config.routes;
  if ("route" in config) problems.push("a single route is set; the routes are the list in routes only");
  if (!Array.isArray(routes) || routes.some((r) => typeof r !== "string"))
    problems.push(`routes must be the plain list ${JSON.stringify(want)}`);
  else if (routes.length !== want.length || want.some((w) => !routes.includes(w)))
    problems.push(`routes are ${JSON.stringify(routes)}, not exactly ${JSON.stringify(want)}`);
  const vars = (config.vars ?? {}) as Record<string, unknown>;
  if (vars.APP_ORIGIN !== `https://${app}`) problems.push(`vars.APP_ORIGIN is ${JSON.stringify(vars.APP_ORIGIN)}, not "https://${app}"`);
  if (vars.INGEST_HOSTNAME !== ingest) problems.push(`vars.INGEST_HOSTNAME is ${JSON.stringify(vars.INGEST_HOSTNAME)}, not "${ingest}"`);
  for (const [name, v] of Object.entries((config.env ?? {}) as Record<string, Record<string, unknown>>))
    for (const key of ["route", "routes", "vars"]) if (v && key in v) problems.push(`env.${name}.${key} is set; routes and hostnames come from the top level only`);
  return problems;
}

export function wranglerProblems(text: string, hosts: { app: string; ingest: string } = { app: APP_PLACEHOLDER, ingest: INGEST_PLACEHOLDER }): string[] {
  let config: Record<string, unknown>;
  try {
    config = Bun.TOML.parse(text) as Record<string, unknown>;
  } catch {
    return ["wrangler.toml does not parse"];
  }
  const problems: string[] = [];
  for (const key of ["workers_dev", "preview_urls"]) {
    if (!(key in config)) problems.push(`${key} is missing (it must be false)`);
    else if (config[key] !== false) problems.push(`${key} is ${JSON.stringify(config[key])} (it must be false)`);
  }
  const bindings = ((config.durable_objects as { bindings?: unknown } | undefined)?.bindings ?? []) as { name?: string; class_name?: string }[];
  if (!bindings.some((b) => b.name === "STORE" && b.class_name === "SnapshotStore"))
    problems.push("the Durable Object binding STORE to SnapshotStore is missing");
  const migrations = (config.migrations ?? []) as { new_sqlite_classes?: string[]; new_classes?: string[] }[];
  if (!migrations.some((m) => [...(m.new_sqlite_classes ?? []), ...(m.new_classes ?? [])].includes("SnapshotStore")))
    problems.push("no migration creates the SnapshotStore class");
  if ("kv_namespaces" in config) problems.push("a KV namespace is configured; the store is the Durable Object");
  problems.push(...routesProblems(config, hosts.app, hosts.ingest));
  // An environment section can turn either back on.
  for (const [name, v] of Object.entries((config.env ?? {}) as Record<string, Record<string, unknown>>))
    for (const key of ["workers_dev", "preview_urls"])
      if (v && key in v && v[key] !== false) problems.push(`env.${name}.${key} is ${JSON.stringify(v[key])} (it must be false)`);
  return problems;
}

if (import.meta.main) {
  const file = process.argv[2] ?? join(import.meta.dir, "wrangler.toml");
  const problems = wranglerProblems(readFileSync(file, "utf8"));
  if (problems.length) {
    for (const p of problems) console.error(`wrangler check: ${file}: ${p}`);
    process.exit(1);
  }
  console.log(`wrangler check: ${file}: workers_dev and preview_urls are false; the store is the Durable Object; the routes are the data paths and answer posts on the app hostname and the whole ingest hostname`);
}

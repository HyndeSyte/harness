// The Worker's deploy file (round 2 of pull request 109, item 2; surface/README.md, Deploy by hand):
// wrangler.toml with its placeholder hostnames replaced by the operator's two, written beside it as
// wrangler.deploy.toml (git ignores it), so the routes and the Worker's two hostname settings come from
// the same two values. Refuses, writing nothing, unless both are plain, different hostnames and the result
// passes the same config check CI runs on the template (check-wrangler.ts).
// Run: SURFACE_APP_HOST=<app hostname> SURFACE_INGEST_HOST=<ingest hostname> bun surface/worker/deploy-config.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { APP_PLACEHOLDER, INGEST_PLACEHOLDER, wranglerProblems } from "./check-wrangler";

export const DEPLOY_FILE = "wrangler.deploy.toml";
const HOST = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

// The deploy file's text, or what is wrong.
export function renderDeployConfig(template: string, appHost: string, ingestHost: string): { text: string } | { problems: string[] } {
  const app = appHost.trim().toLowerCase();
  const ingest = ingestHost.trim().toLowerCase();
  const problems: string[] = [];
  for (const [name, v] of [["SURFACE_APP_HOST", app], ["SURFACE_INGEST_HOST", ingest]] as const) {
    if (!v) problems.push(`${name} is blank`);
    else if (!HOST.test(v) || v.endsWith(".invalid")) problems.push(`${name} is not a plain hostname`);
  }
  if (app && app === ingest) problems.push("SURFACE_APP_HOST and SURFACE_INGEST_HOST are the same hostname");
  if (problems.length) return { problems };
  const text = template.split(APP_PLACEHOLDER).join(app).split(INGEST_PLACEHOLDER).join(ingest);
  const bad = wranglerProblems(text, { app, ingest });
  return bad.length ? { problems: bad } : { text };
}

if (import.meta.main) {
  const r = renderDeployConfig(readFileSync(join(import.meta.dir, "wrangler.toml"), "utf8"), process.env.SURFACE_APP_HOST ?? "", process.env.SURFACE_INGEST_HOST ?? "");
  if ("problems" in r) {
    for (const p of r.problems) console.error(`deploy config: ${p}; nothing written.`);
    process.exit(1);
  }
  const out = join(import.meta.dir, DEPLOY_FILE);
  writeFileSync(out, r.text);
  console.log(`deploy config: wrote ${out} (routes on ${process.env.SURFACE_APP_HOST?.trim().toLowerCase()} and ${process.env.SURFACE_INGEST_HOST?.trim().toLowerCase()})`);
}

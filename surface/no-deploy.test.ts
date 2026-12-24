// No deploy in CI, by design (surface/README.md, Deploy): the surface is deployed by hand from a main
// commit. No GitHub workflow may deploy it or reference a Cloudflare token, the exporter's credentials or
// any other production credential.
import "../cain/tests/own-git.ts";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(import.meta.dir, "..", ".github", "workflows");
const FORBIDDEN: [RegExp, string][] = [
  [/\$\{\{\s*secrets\./, "a repository or environment secret"],
  [/CLOUDFLARE_/, "a Cloudflare credential or account setting"],
  [/SURFACE_(PUBLISHER|ACCESS_CLIENT|OWNER|EXPORTER|CHECK_API)/, "a surface production setting"],
  [/^\s*environment:/m, "a deployment environment"],
  [/wrangler-action/, "Cloudflare's deploy action"],
  [/pages\s+deploy|secret\s+put|wrangler(\.\S*)?\s+deploy(?![^\n]*--dry-run)/, "a deploy command"],
];

test("no workflow deploys the surface or references a production credential", () => {
  const files = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f));
  expect(files).toContain("surface.yml");
  for (const f of files) {
    const text = readFileSync(join(DIR, f), "utf8");
    for (const [re, what] of FORBIDDEN) expect([f, what, re.exec(text)?.[0] ?? null]).toEqual([f, what, null]);
  }
});

test("the check catches what it is for", () => {
  for (const bad of ["CLOUDFLARE_API_TOKEN: ${{ secrets.X }}", "    environment: surface-production", "run: bunx wrangler@4 pages deploy dist", "run: wrangler deploy", "uses: cloudflare/wrangler-action@abc"])
    expect(FORBIDDEN.some(([re]) => re.test(bad))).toBe(true);
  expect(FORBIDDEN.some(([re]) => re.test("run: ./node_modules/.bin/wrangler deploy --dry-run --outdir x"))).toBe(false);
});

// Round 1 of pull request 109, item 5: the manual deploy runbook names the wrangler the lockfile pins, from
// a clean checkout of main, and runs the Worker first, then the app, then the live check.
test("the deploy runbook pins the lockfile's wrangler and keeps its order", () => {
  const lock = readFileSync(join(import.meta.dir, "worker", "workerd", "bun.lock"), "utf8");
  const pinned = /"wrangler": \["wrangler@(\d+\.\d+\.\d+)"/.exec(lock)?.[1];
  expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
  const readme = readFileSync(join(import.meta.dir, "README.md"), "utf8");
  const section = readme.slice(readme.indexOf("### Deploy by hand, from main"), readme.indexOf("### After a deploy: the live check"));
  expect(section).toContain(`wrangler ${pinned}`);
  expect(section).toContain(`# must print ${pinned}`);
  // No other wrangler version is named anywhere in the README.
  for (const m of readme.matchAll(/wrangler@?\s?(\d+\.\d+\.\d+)/g)) expect(m[1]).toBe(pinned!);
  expect(section).toContain("git clone --branch main --single-branch");
  // Round 2 of pull request 109, item 2: the Worker deploys from the deploy file (the routes and the two
  // hostname settings from the same two values), written just before, never from the template.
  const render = section.indexOf("bun surface/worker/deploy-config.ts");
  const worker = section.indexOf('"$W" deploy --config surface/worker/wrangler.deploy.toml');
  expect([render > 0, worker > render]).toEqual([true, true]);
  expect(section).not.toContain("--route");
  expect(section).not.toContain('deploy --config surface/worker/wrangler.toml');
  const app = section.indexOf('"$W" pages deploy surface/app/dist --branch main --project-name surface');
  const check = section.indexOf("bun surface/check-live.ts");
  expect([worker > 0, app > worker, check > app]).toEqual([true, true, true]);
  // The live check after it is one line.
  expect(section).toContain('SURFACE_BUILD_ID="$SHA" bun surface/check-live.ts\n');
});

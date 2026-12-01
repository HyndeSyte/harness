// No deploy in CI, by design (surface/README.md, Deploy): the surface is deployed by hand from a main
// commit. No GitHub workflow may deploy it or reference a Cloudflare token, the exporter's credentials or
// any other production credential.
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

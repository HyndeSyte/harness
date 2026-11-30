// The surface workflow's lint (round 2, fix 1 and fix 6), read from .github/workflows/surface.yml:
// - no npm code next to a Cloudflare token: every job holding one runs only this repository's code
//   under the pinned Bun with --no-install, installs nothing and never names wrangler;
// - the build job holds no Cloudflare credentials and no environment, and its Worker bundle is made
//   before any npm code runs in it;
// - every job has least permissions (contents: read at most), checks out github.sha only without
//   keeping credentials, and every action is pinned by its commit;
// - no cache is saved or restored (no cache action, setup-bun with no-cache, no cache input anywhere);
// - only the trusted deploy job downloads artifacts; the cleanup downloads none and takes the token id
//   and the inventory only from the deploy job's outputs;
// - the Pi's box key is read only in jobs of the protected environment.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tokenName } from "./setup";

type Step = { name?: string; id?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string>; "working-directory"?: string; if?: string };
type Job = { needs?: string[]; if?: string; environment?: string; permissions?: Record<string, string> | string; outputs?: Record<string, string>; env?: Record<string, string>; steps: Step[] };
const TEXT = readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "surface.yml"), "utf8");
const wf = Bun.YAML.parse(TEXT) as { permissions?: Record<string, string>; jobs: Record<string, Job> };
const jobs = Object.entries(wf.jobs);
const textOf = (j: Job) => JSON.stringify(j);
const runs = (j: Job) => j.steps.map((s) => s.run ?? "").join("\n");
// Anything that would run npm code: an install, a package runner, a node_modules binary, wrangler.
const NPM = /\bbun install\b|\bbunx\b|\bnpm\b|\bnpx\b|\bpnpm\b|\byarn\b|node_modules|\bwrangler\b(?!\.toml)|\bexpo\b/;
const TOKENS = ["secrets.CLOUDFLARE_SETUP_TOKEN"];

describe("fix 1: no npm code next to any Cloudflare token", () => {
  const holders = jobs.filter(([, j]) => TOKENS.some((t) => textOf(j).includes(t)));
  test("the jobs holding the setup token are exactly the deploy, the cleanup and the attach, all on the protected environment", () => {
    expect(holders.map(([n]) => n).sort()).toEqual(["surface-attach", "surface-cleanup", "surface-deploy"]);
    for (const [n, j] of holders) expect([n, j.environment]).toEqual([n, "surface-cloudflare"]);
    // No other job names a Cloudflare secret, a token, or the environment.
    for (const [n, j] of jobs.filter(([, j]) => !holders.some(([, h]) => h === j))) {
      expect([n, /secrets\.|CLOUDFLARE|API_TOKEN/.test(textOf(j))]).toEqual([n, false]);
      expect([n, j.environment]).toEqual([n, undefined]);
    }
  });
  test("each runs only this repository's code under the pinned Bun with --no-install, and installs nothing", () => {
    for (const [n, j] of holders) {
      expect([n, NPM.test(runs(j))]).toEqual([n, false]);
      for (const line of runs(j).split("\n").filter((l) => /\bbun\b/.test(l))) expect([n, line]).toEqual([n, expect.stringMatching(/^\s*bun --no-install surface\/deploy\/[a-z-]+\.ts\b/)]);
      const uses = j.steps.map((s) => s.uses?.split("@")[0]).filter(Boolean);
      for (const u of uses) expect([n, ["actions/checkout", "oven-sh/setup-bun", "actions/download-artifact", "actions/upload-artifact"].includes(u!)]).toEqual([n, true]);
      for (const s of j.steps.filter((s) => s.uses?.startsWith("oven-sh/setup-bun"))) expect([n, s.with?.["bun-version"]]).toEqual([n, "1.4.4"]);
    }
  });
  test("wrangler is in no job at all (local development and the workerd tests only)", () => {
    for (const [n, j] of jobs) expect([n, /\bwrangler\b(?!\.toml|\.ts)/.test(runs(j).replace(/check-wrangler\.ts/g, ""))]).toEqual([n, false]);
    expect(TEXT).not.toMatch(/deploy-box|SURFACE_DEPLOY_BOX|surface-deploy-key|surface-mint/);
  });
  test("the build job: no environment, no Cloudflare credentials, the Worker bundled before any npm code, both digests in its outputs", () => {
    const b = wf.jobs["surface-build"];
    expect(b.environment).toBeUndefined();
    expect(textOf(b)).not.toMatch(/secrets\.|CLOUDFLARE/);
    const at = (re: RegExp) => b.steps.findIndex((s) => re.test(s.run ?? ""));
    expect(at(/deploy\.ts build/)).toBeGreaterThan(-1);
    expect(at(/deploy\.ts build/)).toBeLessThan(b.steps.findIndex((s) => NPM.test(s.run ?? "")));
    expect(b.steps[at(/deploy\.ts build/)].run).toMatch(/^bun --no-install /);
    expect(Object.keys(b.outputs ?? {}).sort()).toEqual(["dist_sha256", "worker_sha256"]);
    for (const s of b.steps.filter((s) => /bun install/.test(s.run ?? ""))) expect(s.run).toBe("bun install --frozen-lockfile --ignore-scripts");
    const ups = b.steps.filter((s) => s.uses?.startsWith("actions/upload-artifact")).map((s) => s.with?.name);
    expect(ups).toEqual(["surface-worker-bundle", "surface-web-dist"]);
  });
  test("the deploy job takes the build's artifacts and digests, and the Pi's box key from the environment", () => {
    const d = wf.jobs["surface-deploy"];
    expect(d.needs).toEqual(["surface-build"]);
    const step = d.steps.find((s) => s.id === "deploy")!;
    expect(step.run).toBe("bun --no-install surface/deploy/deploy.ts deploy");
    expect(step.env!.SURFACE_DIST_SHA256).toBe("${{ needs.surface-build.outputs.dist_sha256 }}");
    expect(step.env!.SURFACE_WORKER_SHA256).toBe("${{ needs.surface-build.outputs.worker_sha256 }}");
    expect(d.steps.filter((s) => s.uses?.startsWith("actions/download-artifact")).map((s) => s.with?.name)).toEqual(["surface-web-dist", "surface-worker-bundle"]);
    // Fix 5: the Pi's box key only in jobs on the protected environment.
    for (const [n, j] of jobs.filter(([, j]) => textOf(j).includes("SURFACE_PI_BOX_KEY"))) expect([n, j.environment]).toEqual([n, "surface-cloudflare"]);
    expect(Object.keys(d.outputs ?? {}).sort()).toEqual(["account_id", "deployment_canary", "deployment_preview", "deployment_real", "inventory", "preview_host", "token_id"]);
  });
});

describe("fix 6: isolation between jobs", () => {
  test("least permissions: contents read at most, at the top and in every job", () => {
    expect(wf.permissions).toEqual({ contents: "read" });
    for (const [n, j] of jobs) {
      expect([n, typeof j.permissions === "object"]).toEqual([n, true]);
      const p = j.permissions as Record<string, string>;
      expect([n, Object.entries(p).every(([k, v]) => k === "contents" && v === "read")]).toEqual([n, true]);
    }
    expect(TEXT).not.toMatch(/write-all|read-all|id-token|: write\b/);
  });
  test("no cache saved or restored: no cache action, setup-bun with no-cache, no cache input", () => {
    for (const [n, j] of jobs)
      for (const s of j.steps) {
        expect([n, /cache/.test(s.uses ?? "")]).toEqual([n, false]);
        if (s.uses?.startsWith("oven-sh/setup-bun")) expect([n, s.with?.["no-cache"]]).toEqual([n, true]);
        for (const k of Object.keys(s.with ?? {})) expect([n, k === "cache" || k === "cache-dependency-path"]).toEqual([n, false]);
      }
  });
  test("every action pinned by its commit; every checkout of github.sha only, without credentials", () => {
    for (const [n, j] of jobs)
      for (const s of j.steps.filter((s) => s.uses)) {
        expect([n, s.uses]).toEqual([n, expect.stringMatching(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)]);
        if (s.uses!.startsWith("actions/checkout")) {
          expect([n, s.with?.ref]).toEqual([n, "${{ github.sha }}"]);
          expect([n, s.with?.["persist-credentials"]]).toEqual([n, false]);
        }
      }
    for (const [n, j] of jobs) expect([n, j.steps[0].uses?.startsWith("actions/checkout")]).toEqual([n, true]);
  });
  test("only the trusted deploy job downloads artifacts; the cleanup takes the token id and inventory from its outputs only", () => {
    for (const [n, j] of jobs) expect([n, textOf(j).includes("download-artifact")]).toEqual([n, n === "surface-deploy"]);
    const c = wf.jobs["surface-cleanup"];
    expect(c.needs).toEqual(["surface-deploy"]);
    expect(c.if).toMatch(/^always\(\) && needs\.surface-deploy\.result != 'skipped'$/);
    const step = c.steps.find((s) => /deploy\.ts cleanup/.test(s.run ?? ""))!;
    expect(step.env!.SURFACE_TOKEN_ID).toBe("${{ needs.surface-deploy.outputs.token_id }}");
    expect(step.env!.SURFACE_INVENTORY).toBe("${{ needs.surface-deploy.outputs.inventory }}");
    // Nothing in the cleanup comes from anywhere but the deploy job's outputs and this commit's files.
    const refs = [...textOf(c).matchAll(/\$\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1]);
    for (const r of refs) expect([r, /^(needs\.surface-deploy\.(outputs\.[a-z_]+|result)|secrets\.(CLOUDFLARE_SETUP_TOKEN|SURFACE_OWNER_EMAIL)|vars\.SURFACE_HOSTNAME|github\.(sha|token))$/.test(r)]).toEqual([r, true]);
    expect(runs(c).indexOf("deploy.ts cleanup")).toBeLessThan(runs(c).indexOf("smoke.ts"));
  });
  test("every minted token is named with the run id and attempt", () => {
    expect(tokenName("deploy", "123", "2")).toBe("surface deploy run 123 attempt 2");
    expect(tokenName("pi", "123", "2")).toBe("surface pi run 123 attempt 2");
    const step = wf.jobs["surface-deploy"].steps.find((s) => s.id === "deploy")!;
    // The run id and attempt come from GitHub's own environment (GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT),
    // which the step can't be given another value for.
    expect(Object.keys(step.env!)).not.toContain("GITHUB_RUN_ID");
    expect(Object.keys(step.env!)).not.toContain("GITHUB_RUN_ATTEMPT");
    const src = readFileSync(join(import.meta.dir, "deploy.ts"), "utf8");
    expect(src).toContain('run: need("GITHUB_RUN_ID")');
    expect(src).toContain('attempt: need("GITHUB_RUN_ATTEMPT")');
  });
  test("the deploy and attach share one concurrency group, never cancelled", () => {
    for (const n of ["surface-deploy", "surface-attach"]) expect(TEXT.split(`  ${n}:`)[1].split("\n  surface-")[0]).toContain("group: surface-deploy\n      cancel-in-progress: false");
  });
});

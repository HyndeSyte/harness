// The surface workflow's lint (round 2, fixes 1 and 6; held round 3), read from
// .github/workflows/surface.yml:
// - no npm code next to a Cloudflare token: every job holding one runs only this repository's code
//   under the pinned Bun with --no-install, installs nothing and never names wrangler;
// - the two build jobs hold no Cloudflare credentials and no environment, run the same steps and bundle
//   no Worker; the deploy job takes from them only the web export and the two digests, and bundles the
//   Worker itself (held round 3, items 1 and 2);
// - every job has least permissions (contents: read at most), checks out github.sha only without
//   keeping credentials, and every action is pinned by its commit;
// - no cache is saved or restored (no cache action, setup-bun with no-cache true in every job, no cache
//   input anywhere, and no action but the four pinned ones: item 5);
// - only the trusted deploy job downloads artifacts; the cleanup downloads none and takes the token id
//   and the inventory only from the deploy job's outputs;
// - the Pi's box key is read only in jobs of the protected environment.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tokenName } from "./setup";

type Step = { name?: string; id?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string>; "working-directory"?: string; if?: string };
type Job = { needs?: string[]; if?: string; environment?: string; permissions?: Record<string, string> | string; outputs?: Record<string, string>; env?: Record<string, string>; steps: Step[] };
// Line endings as committed (a Windows checkout may hold CRLF).
const TEXT = readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "surface.yml"), "utf8").replace(/\r\n/g, "\n");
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
  test("held round 3, item 2: two clean builds, no environment, no Cloudflare credentials, the same steps; only the first uploads, each gives its digest", () => {
    const b = wf.jobs["surface-build"];
    const c = wf.jobs["surface-build-check"];
    for (const j of [b, c]) {
      expect(j.environment).toBeUndefined();
      expect(textOf(j)).not.toMatch(/secrets\.|CLOUDFLARE/);
      expect(Object.keys(j.outputs ?? {})).toEqual(["dist_sha256"]);
      expect(j.outputs!.dist_sha256).toBe("${{ steps.dist.outputs.dist_sha256 }}");
      for (const s of j.steps.filter((s) => /bun install/.test(s.run ?? ""))) expect(s.run).toBe("bun install --frozen-lockfile --ignore-scripts");
      // No Worker is bundled in a job that runs npm code (item 1).
      expect(JSON.stringify(j.steps)).not.toMatch(/deploy\.ts build|worker-bundle|WORKER_|index\.js/);
    }
    expect(c.needs).toEqual(b.needs!);
    expect(JSON.stringify(c.env)).toBe(JSON.stringify(b.env));
    const work = (j: Job) => j.steps.filter((s) => !s.uses?.startsWith("actions/upload-artifact")).map((s) => ({ uses: s.uses, run: s.run, id: s.id, env: s.env, with: s.with, wd: s["working-directory"] }));
    expect(work(c)).toEqual(work(b));
    expect(b.steps.filter((s) => s.uses?.startsWith("actions/upload-artifact")).map((s) => s.with?.name)).toEqual(["surface-web-dist"]);
    expect(c.steps.some((s) => s.uses?.startsWith("actions/upload-artifact"))).toBe(false);
  });
  test("held round 3, item 1: the deploy job takes only the web export and the two digests, and bundles the Worker itself", () => {
    const d = wf.jobs["surface-deploy"];
    expect(d.needs).toEqual(["surface-build", "surface-build-check"]);
    const step = d.steps.find((s) => s.id === "deploy")!;
    expect(step.run).toBe("bun --no-install surface/deploy/deploy.ts deploy");
    expect(step.env!.SURFACE_DIST_SHA256).toBe("${{ needs.surface-build.outputs.dist_sha256 }}");
    expect(step.env!.SURFACE_DIST_REBUILD_SHA256).toBe("${{ needs.surface-build-check.outputs.dist_sha256 }}");
    // From the jobs that ran npm code: exactly the two digests, and the web export's bytes.
    const fromBuilds = [...textOf(d).matchAll(/needs\.(surface-build[a-z-]*)\.outputs\.([a-z0-9_]+)/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(fromBuilds.sort()).toEqual(["surface-build dist_sha256", "surface-build-check dist_sha256"]);
    expect(d.steps.filter((s) => s.uses?.startsWith("actions/download-artifact")).map((s) => s.with?.name)).toEqual(["surface-web-dist"]);
    expect(textOf(d)).not.toMatch(/WORKER_BUNDLE|WORKER_SHA256|worker-bundle/);
    // No job anywhere uploads a Worker.
    for (const [n, j] of jobs) for (const s of j.steps.filter((s) => s.uses?.startsWith("actions/upload-artifact"))) expect([n, /worker/i.test(String(s.with?.name))]).toEqual([n, false]);
    const src = readFileSync(join(import.meta.dir, "deploy.ts"), "utf8");
    expect(src).toContain("const bundle = await (d.bundle ?? bundleWorker)();");
    // Fix 5: the Pi's box key only in jobs on the protected environment.
    for (const [n, j] of jobs.filter(([, j]) => textOf(j).includes("SURFACE_PI_BOX_KEY"))) expect([n, j.environment]).toEqual([n, "surface-cloudflare"]);
    expect(Object.keys(d.outputs ?? {}).sort()).toEqual(["account_id", "deployment_canary", "deployment_real", "inventory", "preview_host", "token_id"]);
  });
  test("the attach run's two halves: the proof from its input, the publisher box only from the second", () => {
    const a = wf.jobs["surface-attach"];
    const step = a.steps.find((s) => /setup\.ts attach/.test(s.run ?? ""))!;
    expect(step.env!.SURFACE_ATTACH_PROOF).toBe("${{ inputs.attach_proof }}");
    const up = a.steps.find((s) => s.uses?.startsWith("actions/upload-artifact"))!;
    expect(up.if).toBe("inputs.attach_proof != ''");
    expect(up.with?.name).toBe("surface-publisher-box");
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
  test("held round 3, item 5: no cache saved or restored: no cache action, setup-bun with no-cache true, no cache input, no other action", () => {
    // Only these four actions, so no setup action with a cache of its own on by default comes in unseen.
    const ALLOWED = ["actions/checkout", "oven-sh/setup-bun", "actions/download-artifact", "actions/upload-artifact"];
    for (const [n, j] of jobs) for (const s of j.steps.filter((s) => s.uses)) expect([n, ALLOWED.includes(s.uses!.split("@")[0])]).toEqual([n, true]);
    expect(jobs.flatMap(([, j]) => j.steps).filter((s) => s.uses?.startsWith("oven-sh/setup-bun")).length).toBe(jobs.length);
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

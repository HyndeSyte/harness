// The surface workflow's lint (round 2, fixes 1 and 6; held round 3; review round 1 of pull request 97,
// items 4 to 9), read from .github/workflows/surface.yml:
// - no npm code next to a Cloudflare token: every job holding one runs only this repository's code
//   under the pinned Bun with --no-install, installs nothing and never names wrangler;
// - the two web build jobs hold no Cloudflare credentials and no environment, install nothing, run the
//   same steps under the empty pinned config, and give only a digest; a third job needs the two to
//   agree; the deploy job takes from them only the two digests, and builds both bundles itself; the
//   Metro export is advisory, nothing needs it (items 5 and 9);
// - every bun in a job holding a token, and in the web build jobs, runs this repository's own code with
//   --no-install and --config=surface/deploy/pinned.bunfig.toml, and no wrangler, npx or bunx runs
//   there; no deploy source starts a process but git (items 4 and 6);
// - one concurrency group serializes every run on main, never cancelled in progress (item 7);
// - every job has least permissions (contents: read at most), checks out github.sha only without
//   keeping credentials, and every action is pinned by its commit;
// - no cache is saved or restored (no cache action, setup-bun with no-cache true in every job, no cache
//   input anywhere, and no action but the four pinned ones: item 5);
// - only the trusted deploy job downloads artifacts; the cleanup downloads none and takes the token id
//   and the inventory only from the deploy job's outputs;
// - the Pi's box key is read only in jobs of the protected environment.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tokenName } from "./setup";
import { BUN_VERSION } from "./build";

type Step = { name?: string; id?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string>; "working-directory"?: string; if?: string };
type Job = { needs?: string[]; if?: string; environment?: string; permissions?: Record<string, string> | string; outputs?: Record<string, string>; env?: Record<string, string>; steps: Step[] };
// Line endings as committed (a Windows checkout may hold CRLF).
const TEXT = readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "surface.yml"), "utf8").replace(/\r\n/g, "\n");
const wf = Bun.YAML.parse(TEXT) as { permissions?: Record<string, string>; concurrency?: { group?: string; "cancel-in-progress"?: boolean }; jobs: Record<string, Job> };
const jobs = Object.entries(wf.jobs);
const textOf = (j: Job) => JSON.stringify(j);
const runs = (j: Job) => j.steps.map((s) => s.run ?? "").join("\n");
// Anything that would run npm code: an install, a package runner, a node_modules binary, wrangler.
const NPM = /\bbun install\b|\bbunx\b|\bnpm\b|\bnpx\b|\bpnpm\b|\byarn\b|node_modules|\bwrangler\b(?!\.toml)|\bexpo\b/;
const TOKENS = ["secrets.CLOUDFLARE_SETUP_TOKEN"];

const PINNED = "bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/";
describe("fix 1: no npm code next to any Cloudflare token", () => {
  const holders = jobs.filter(([, j]) => TOKENS.some((t) => textOf(j).includes(t)));
  test("the jobs holding the setup token are exactly the deploy, the cleanup, the attach and the owner's clean leftovers, all on the protected environment", () => {
    expect(holders.map(([n]) => n).sort()).toEqual(["surface-attach", "surface-clean-leftovers", "surface-cleanup", "surface-deploy"]);
    for (const [n, j] of holders) expect([n, j.environment]).toEqual([n, "surface-cloudflare"]);
    // No other job names a Cloudflare secret, a token, or the environment.
    for (const [n, j] of jobs.filter(([, j]) => !holders.some(([, h]) => h === j))) {
      expect([n, /secrets\.|CLOUDFLARE|API_TOKEN/.test(textOf(j))]).toEqual([n, false]);
      expect([n, j.environment]).toEqual([n, undefined]);
    }
  });
  test("items 4 and 6: each runs only this repository's code under the pinned Bun with --no-install and the empty pinned config; no wrangler, npx or bunx", () => {
    for (const [n, j] of [...holders, ...jobs.filter(([n]) => n === "surface-web" || n === "surface-web-check")]) {
      expect([n, NPM.test(runs(j))]).toEqual([n, false]);
      expect([n, /\b(wrangler|npx|bunx)\b/.test(runs(j).replace(/wrangler\.toml/g, ""))]).toEqual([n, false]);
      for (const line of runs(j).split("\n").filter((l) => /\bbun\b/.test(l))) expect([n, line.trim().startsWith(PINNED)]).toEqual([n, true]);
      const uses = j.steps.map((s) => s.uses?.split("@")[0]).filter(Boolean);
      for (const u of uses) expect([n, ["actions/checkout", "oven-sh/setup-bun", "actions/upload-artifact"].includes(u!)]).toEqual([n, true]);
      for (const s of j.steps.filter((s) => s.uses?.startsWith("oven-sh/setup-bun"))) expect([n, s.with?.["bun-version"]]).toEqual([n, "1.4.4"]);
      // Nothing from the environment adds Bun options.
      expect([n, textOf(j).includes("BUN_OPTIONS")]).toEqual([n, false]);
    }
  });
  test("item 4: no deploy source starts a process but git (the bundler's ls-files); none names wrangler, npx or bunx as a command", () => {
    const dir = import.meta.dir;
    for (const f of ["deploy.ts", "upload.ts", "setup.ts", "smoke.ts", "inventory.ts", "cloudflare.ts", "selftest.ts", "build.ts", "blake3.ts", "box.ts"]) {
      const src = readFileSync(join(dir, f), "utf8");
      const spawns = [...src.matchAll(/(?<![\w.])(execFileSync|execFile|spawnSync|spawn|execSync|exec|Bun\.spawn|Bun\.spawnSync|Bun\.\$)\s*\(\s*([^,)]*)/g)].map((m) => `${m[1]}(${m[2].trim()}`);
      expect([f, spawns]).toEqual([f, f === "build.ts" ? ['execFileSync("git"'] : []]);
      expect([f, /["'`](wrangler(?!\.toml)|npx|bunx)\b/.test(src)]).toEqual([f, false]);
    }
  });
  test("review round 2, item 7: every bun the workflow starts runs with --no-macros (bun install only fetches); no talk-link variable reaches a web build", () => {
    for (const [n, j] of jobs)
      for (const line of runs(j).split("\n").filter((l) => /(^|[\s(])bun\s/.test(l) && !/\bbun install\b/.test(l))) expect([n, line, /(^|[\s(])bun --no-install --no-macros |(^|[\s(])bun --no-macros /.test(line)]).toEqual([n, line, true]);
    expect(TEXT).not.toMatch(/vars\.SURFACE_TALK_URL/);
  });
  test("wrangler is in no job at all (local development and the workerd tests only)", () => {
    for (const [n, j] of jobs) expect([n, /\bwrangler\b(?!\.toml|\.ts)/.test(runs(j).replace(/check-wrangler\.ts/g, ""))]).toEqual([n, false]);
    expect(TEXT).not.toMatch(/deploy-box|SURFACE_DEPLOY_BOX|surface-deploy-key|surface-mint/);
  });
  test("items 5 and 9: two web builds on two runners, no environment, no credentials, nothing installed, the same steps; a third job needs them to agree", () => {
    const b = wf.jobs["surface-web"];
    const c = wf.jobs["surface-web-check"];
    for (const j of [b, c]) {
      expect(j.environment).toBeUndefined();
      expect(textOf(j)).not.toMatch(/secrets\.|CLOUDFLARE/);
      expect(Object.keys(j.outputs ?? {})).toEqual(["web_sha256", "worker_sha256"]);
      expect(j.outputs!.web_sha256).toBe("${{ steps.web.outputs.web_sha256 }}");
      expect(j.outputs!.worker_sha256).toBe("${{ steps.web.outputs.worker_sha256 }}");
      expect(runs(j)).not.toMatch(/bun install|expo/);
      expect(j.steps.find((s) => s.id === "web")!.run).toBe(`${PINNED}build.ts web-digest`);
      expect(j.steps.some((s) => s.uses?.startsWith("actions/upload-artifact"))).toBe(false);
    }
    expect(c.needs).toEqual(b.needs!);
    expect(JSON.stringify(c.env)).toBe(JSON.stringify(b.env));
    const work = (j: Job) => j.steps.map((s) => ({ uses: s.uses, run: s.run, id: s.id, env: s.env, with: s.with, wd: s["working-directory"] }));
    expect(work(c)).toEqual(work(b));
    const m = wf.jobs["surface-web-match"];
    expect(m.needs).toEqual(["surface-web", "surface-web-check"]);
    expect(m.if).toBeUndefined();
    const step = m.steps.find((s) => s.env?.A)!;
    expect(step.env).toEqual({
      A: "${{ needs.surface-web.outputs.web_sha256 }}",
      B: "${{ needs.surface-web-check.outputs.web_sha256 }}",
      WA: "${{ needs.surface-web.outputs.worker_sha256 }}",
      WB: "${{ needs.surface-web-check.outputs.worker_sha256 }}",
    });
    expect(step.run).toBe('test -n "$A" && test "$A" = "$B" && test -n "$WA" && test "$WA" = "$WB"');
  });
  test("item 5: the Metro export is advisory: nothing needs it, it gives nothing, and no job uploads or downloads a build", () => {
    for (const [n, j] of jobs) expect([n, (j.needs ?? []).includes("surface-metro")]).toEqual([n, false]);
    expect(wf.jobs["surface-metro"].outputs).toBeUndefined();
    for (const [n, j] of jobs) {
      expect([n, textOf(j).includes("download-artifact")]).toEqual([n, false]);
      for (const s of j.steps.filter((s) => s.uses?.startsWith("actions/upload-artifact"))) expect([n, s.with?.name]).toEqual([n, expect.stringMatching(/^surface-(pi|publisher)-box$/)]);
    }
  });
  test("the deploy job takes only the two web digests and the two Worker digests from the build jobs, and builds both bundles itself", () => {
    const d = wf.jobs["surface-deploy"];
    expect(d.needs).toEqual(["surface-web", "surface-web-check", "surface-web-match"]);
    const step = d.steps.find((s) => s.id === "deploy")!;
    expect(step.run).toBe(`${PINNED}deploy.ts deploy`);
    expect(step.env!.SURFACE_WEB_SHA256).toBe("${{ needs.surface-web.outputs.web_sha256 }}");
    expect(step.env!.SURFACE_WEB_CHECK_SHA256).toBe("${{ needs.surface-web-check.outputs.web_sha256 }}");
    // Review round 2 of pull request 98, item 5: the Worker module's digest from both build runners.
    expect(step.env!.SURFACE_WORKER_SHA256).toBe("${{ needs.surface-web.outputs.worker_sha256 }}");
    expect(step.env!.SURFACE_WORKER_CHECK_SHA256).toBe("${{ needs.surface-web-check.outputs.worker_sha256 }}");
    const fromBuilds = [...textOf(d).matchAll(/needs\.(surface-web[a-z-]*)\.outputs\.([a-z0-9_]+)/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(fromBuilds.sort()).toEqual(["surface-web web_sha256", "surface-web worker_sha256", "surface-web-check web_sha256", "surface-web-check worker_sha256"]);
    const src = readFileSync(join(import.meta.dir, "deploy.ts"), "utf8");
    expect(src).toContain("const bundle = await (d.bundle ?? (() => bundleWorker()))();");
    expect(src).toContain("const web = checkedWeb(await (d.webBuild ?? buildWeb)(i.web)");
    // Fix 5: the Pi's box key only in jobs on the protected environment.
    for (const [n, j] of jobs.filter(([, j]) => textOf(j).includes("SURFACE_PI_BOX_KEY"))) expect([n, j.environment]).toEqual([n, "surface-cloudflare"]);
    expect(Object.keys(d.outputs ?? {}).sort()).toEqual(["account_id", "canary_worker", "deployment_real", "inventory", "kept_pages", "kept_worker", "worker_version"]);
    // Review round 1 of pull request 98, item 2: no record kept outside Cloudflare (no record file, no
    // record artifact, no check run): the cleanup reads Cloudflare back for the run's own names.
    const step2 = d.steps.find((s) => s.id === "deploy")!;
    expect(Object.keys(step2.env!)).not.toContain("SURFACE_RECORD_FILE");
    expect(Object.keys(step2.env!)).not.toContain("GITHUB_TOKEN");
    expect(d.steps.some((s) => s.with?.name === "surface-record")).toBe(false);
    expect(existsSync(join(import.meta.dir, "record.ts"))).toBe(false);
  });
  test("review round 2 of pull request 98, item 3: the deploy and attach jobs each end with an always() step deleting exactly their own step's ids; the owner's clean leftovers runs alone, by hand", () => {
    for (const [job, id] of [["surface-deploy", "deploy"], ["surface-attach", "attach"]] as const) {
      const j = wf.jobs[job];
      const at = j.steps.findIndex((s) => s.id === id);
      const clean = j.steps.findIndex((s) => /deploy\.ts remove-made$/.test(s.run ?? ""));
      expect([job, at > -1 && clean === at + 1]).toEqual([job, true]);
      const step = j.steps[clean] as Job["steps"][number] & { if?: string };
      expect(step.if).toBe("always()");
      expect(step.run).toBe(`${PINNED}deploy.ts remove-made`);
      expect(step.env).toEqual({ CLOUDFLARE_SETUP_TOKEN: "${{ secrets.CLOUDFLARE_SETUP_TOKEN }}", SURFACE_HOSTNAME: "${{ vars.SURFACE_HOSTNAME }}", SURFACE_MADE: `\${{ steps.${id}.outputs.made }}` });
      expect([job, j.if]).toEqual([job, expect.stringContaining("!inputs.clean_leftovers")]);
    }
    const c = wf.jobs["surface-clean-leftovers"];
    expect(c.if).toBe("github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && vars.SURFACE_HOSTNAME != '' && inputs.clean_leftovers");
    expect(c.environment).toBe("surface-cloudflare");
    expect(runs(c).trim()).toBe(`${PINNED}deploy.ts clean-leftovers`);
    expect(TEXT).toContain("      clean_leftovers:\n        description:");
    // Only the clean-leftovers job deletes by prefix: the cleanup job deletes nothing.
    expect(runs(wf.jobs["surface-cleanup"])).not.toMatch(/remove-made|clean-leftovers/);
    const src = readFileSync(join(import.meta.dir, "deploy.ts"), "utf8");
    const cleanupSrc = src.slice(src.indexOf("export async function cleanup("), src.indexOf("export async function cleanLeftoversStep("));
    expect(cleanupSrc).not.toMatch(/\.del\(|revoke\(|removeMade|cleanLeftovers\(/);
  });
  test("item 3: the attach is one run that waits for the Pi; no proof input; its publisher box kept", () => {
    const a = wf.jobs["surface-attach"] as Job & { "timeout-minutes"?: number };
    expect(TEXT).not.toMatch(/attach_proof|SURFACE_ATTACH_PROOF/);
    expect(a.steps.find((s) => /setup\.ts attach/.test(s.run ?? ""))!.run).toBe(`${PINNED}setup.ts attach "$RUNNER_TEMP/surface-publisher-box.json"`);
    expect(a["timeout-minutes"]).toBe(45);
    const up = a.steps.find((s) => s.uses?.startsWith("actions/upload-artifact"))!;
    expect(up.with?.name).toBe("surface-publisher-box");
  });
});

describe("fix 6: isolation between jobs", () => {
  test("least permissions: contents read, at the top and in every job; nothing writes to GitHub", () => {
    expect(wf.permissions).toEqual({ contents: "read" });
    // Review round 1 of pull request 98, item 2: the record outside the runner (a check run) is gone, and
    // with it every job's checks: write.
    for (const [n, j] of jobs) {
      expect([n, typeof j.permissions === "object"]).toEqual([n, true]);
      expect([n, j.permissions]).toEqual([n, { contents: "read" }]);
    }
    expect(TEXT).not.toMatch(/write-all|read-all|id-token/);
    expect([...TEXT.matchAll(/^\s+[\w-]+: write\s*$/gm)].length).toBe(0);
    // The job's own token reaches only the smoke test's read.
    for (const [n, j] of jobs)
      for (const st of j.steps.filter((x) => JSON.stringify(x).includes("github.token"))) expect([n, st.run ?? ""]).toEqual(["surface-cleanup", expect.stringMatching(/smoke\.ts$/)]);
    expect(jobs.filter(([, j]) => JSON.stringify(j).includes("github.token")).map(([n]) => n)).toEqual(["surface-cleanup"]);
  });
  test("review round 3 of pull request 97, item 8: every job runs exactly the one pinned Bun, the version the deploy's own conditions require", () => {
    const steps = jobs.flatMap(([n, j]) => j.steps.filter((x) => x.uses?.startsWith("oven-sh/setup-bun")).map((x) => [n, x.with?.["bun-version"]]));
    expect(steps.length).toBe(jobs.length);
    for (const [n, v] of steps) expect([n, v]).toEqual([n, BUN_VERSION]);
    const tests = readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "tests.yml"), "utf8");
    for (const m of tests.matchAll(/bun-version:\s*"?([^"\s]+)"?/g)) expect(m[1]).toBe(BUN_VERSION);
    expect(BUN_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
  test("held round 3, item 5: no cache saved or restored: no cache action, setup-bun with no-cache true, no cache input, no other action", () => {
    // Only these actions, so no setup action with a cache of its own on by default comes in unseen.
    const ALLOWED = ["actions/checkout", "oven-sh/setup-bun", "actions/upload-artifact"];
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
  test("the cleanup takes the deploy job's outputs only, and reports leftovers on Cloudflare by id", () => {
    const c = wf.jobs["surface-cleanup"];
    expect(c.needs).toEqual(["surface-deploy"]);
    expect(c.if).toMatch(/^always\(\) && needs\.surface-deploy\.result != 'skipped'$/);
    const step = c.steps.find((s) => /deploy\.ts cleanup/.test(s.run ?? ""))!;
    expect(step.run).toBe(`${PINNED}deploy.ts cleanup`);
    expect(Object.keys(step.env!)).not.toContain("SURFACE_TOKEN_ID");
    expect(step.env!.SURFACE_INVENTORY).toBe("${{ needs.surface-deploy.outputs.inventory }}");
    for (const gone of ["SURFACE_CANARY_WORKER", "SURFACE_CREATED", "SURFACE_CHANGED", "SURFACE_CLOSED"]) expect(Object.keys(step.env!)).not.toContain(gone);
    expect(step.env!.DEPLOY_RESULT).toBe("${{ needs.surface-deploy.result }}");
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
  test("item 7: one concurrency group for every run on main, never cancelled in progress; no job has a group of its own", () => {
    const c = wf.concurrency;
    expect(c?.group).toBe("${{ github.ref == 'refs/heads/main' && 'surface-cloudflare' || format('surface-run-{0}', github.run_id) }}");
    expect(c?.["cancel-in-progress"]).toBe(false);
    for (const [n, j] of jobs) expect([n, "concurrency" in j]).toEqual([n, false]);
  });
});

describe("review round 3 of pull request 97, item 8: CODEOWNERS", () => {
  test("the vendored folder, its manifest and the web build's pin have the owner as code owner", () => {
    const text = readFileSync(join(import.meta.dir, "..", "..", ".github", "CODEOWNERS"), "utf8");
    const rules = text.split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => l.trim().split(/\s+/));
    expect(rules).toEqual([
      ["/surface/app/vendor/", "@HyndeSyte"],
      ["/surface/app/vendor.manifest.json", "@HyndeSyte"],
      ["/surface/app/web.pin.json", "@HyndeSyte"],
    ]);
    // Each names a path that exists (review round 2 of pull request 98, item 8: the stale line for the
    // deleted closed folder is gone).
    for (const [p] of rules) expect([p, existsSync(join(import.meta.dir, "..", "..", p))]).toEqual([p, true]);
    expect(text).not.toContain("closed");
  });
});

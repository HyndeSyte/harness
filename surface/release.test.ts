// The deploy steps around wrangler (surface/release.ts), against a made-up wrangler and Cloudflare in
// memory. Round 2 of pull request 106: no automated rollback (item 1), code deploys never touch secrets
// and secrets are set only by the secrets workflow (item 2), the gate as it was (item 3).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  codeDeployArgs,
  deployCode,
  environmentProblem,
  failureLine,
  liveWorker,
  livePages,
  record,
  REQUIRED_SECRETS,
  routesFor,
  secretNames,
  secretsFrom,
  setSecrets,
  switchProblem,
  type Fetch,
  type Live,
  type Wrangler,
} from "./release";

const V_LIVE = "11111111-1111-1111-1111-111111111111";
const V_NEW = "22222222-2222-2222-2222-222222222222";
const TAG = "abc123.42";
const HOST = "surface.example.com";
const EXPECTED = [...REQUIRED_SECRETS].sort();
const binding = (name: string) => ({ type: "secret_text", name });

type V = { id: string; tag?: string; secrets: string[] };
// A made-up Worker: its versions (oldest first), each with its secret names, and the live one. It does
// what the pinned wrangler's source says each command does: deploy and versions upload inherit the newest
// version's secrets (keep_bindings) and add the file's; versions secret delete patches the newest version
// (/versions/latest) into a new one, not deployed; versions deploy makes one version live.
function worker(init: { versions: V[]; live: string | null }) {
  let n = 0;
  const w = { ...init, calls: [] as string[][], failOn: "", files: {} as Record<string, string>, sneak: false };
  const newId = () => `${String(++n).padStart(8, "0")}-0000-0000-0000-000000000000`;
  const latest = () => w.versions[w.versions.length - 1];
  const fileSecrets = (args: string[]) => {
    const i = args.indexOf("--secrets-file");
    return i < 0 ? [] : Object.keys(JSON.parse(w.files[args[i + 1]]));
  };
  const run: Wrangler = async (args) => {
    w.calls.push(args);
    if (w.failOn && args.join(" ").startsWith(w.failOn)) return { code: 1, stdout: "", stderr: "failed" };
    const key = args.slice(0, 2).join(" ");
    const tag = args.includes("--tag") ? args[args.indexOf("--tag") + 1] : undefined;
    if (key === "deployments status") {
      if (w.live === null) return { code: 1, stdout: "", stderr: "✘ [ERROR] This Worker does not exist on your account. [code: 10007]" };
      return { code: 0, stdout: JSON.stringify({ id: "d", versions: [{ version_id: w.live, percentage: 100 }] }), stderr: "" };
    }
    if (key === "versions list")
      return { code: 0, stdout: JSON.stringify(w.versions.map((v) => ({ id: v.id, annotations: v.tag ? { "workers/tag": v.tag } : {}, metadata: {} }))), stderr: "" };
    if (key === "versions view") {
      const v = w.versions.find((x) => x.id === args[2]);
      if (!v) return { code: 1, stdout: "", stderr: "no such version" };
      return { code: 0, stdout: JSON.stringify({ id: v.id, annotations: v.tag ? { "workers/tag": v.tag } : {}, resources: { bindings: [...v.secrets.map(binding), { type: "durable_object_namespace", name: "STORE" }] } }), stderr: "" };
    }
    if (args[0] === "deploy") {
      const inherited = latest()?.secrets ?? [];
      const v = { id: newId(), tag, secrets: [...new Set([...inherited, ...fileSecrets(args)])] };
      w.versions.push(v);
      w.live = v.id;
      return { code: 0, stdout: "", stderr: "" };
    }
    if (key === "versions upload") {
      const inherited = latest()?.secrets ?? [];
      w.versions.push({ id: newId(), tag, secrets: [...new Set([...inherited, ...fileSecrets(args)])] });
      if (w.sneak) w.versions.push({ id: newId(), tag: "someone-else", secrets: inherited });
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args.slice(0, 3).join(" ") === "versions secret delete") {
      w.versions.push({ id: newId(), tag, secrets: latest().secrets.filter((s) => s !== args[3]) });
      return { code: 0, stdout: "", stderr: "" };
    }
    if (key === "versions deploy") {
      w.live = args[2].split("@")[0];
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
  };
  return Object.assign(w, { run });
}
const pagesAt = (live: string | null): Fetch => async (url) =>
  url.endsWith("/pages/projects/surface") ? Response.json({ success: true, result: { canonical_deployment: live === null ? null : { id: live } } }) : new Response("{}", { status: 404 });
const recorded = (over: Partial<Live> = {}): Live => ({ worker: V_LIVE, pages: "pages-old", secrets: EXPECTED, ...over });

describe("item 1: no automated rollback; the live ids recorded, and one line on failure", () => {
  test("the live ids and secret names are recorded before anything changes", async () => {
    const w = worker({ versions: [{ id: V_LIVE, secrets: EXPECTED }], live: V_LIVE });
    expect(await record(w.run, pagesAt("pages-old"), { token: "t", account: "a", needWorker: true })).toEqual({ worker: V_LIVE, pages: "pages-old", secrets: EXPECTED });
    expect(w.calls.every((c) => ["deployments status", "versions view"].includes(c.slice(0, 2).join(" ")))).toBe(true);
  });

  test("the deploy job stops when no Worker exists yet; the secrets workflow records none", async () => {
    const w = worker({ versions: [], live: null });
    expect(await record(w.run, pagesAt(null), { token: "t", account: "a", needWorker: true }).catch((e) => e.message)).toMatch(/does not exist yet: run the surface-secrets workflow once first/);
    expect(await record(w.run, pagesAt(null), { token: "t", account: "a", needWorker: false })).toEqual({ worker: null, pages: null, secrets: null });
  });

  test("the live Worker version (one at 100%), and an unreadable or split one fails", async () => {
    const split: Wrangler = async () => ({ code: 0, stdout: JSON.stringify({ versions: [{ version_id: V_LIVE, percentage: 50 }, { version_id: V_NEW, percentage: 50 }] }), stderr: "" });
    expect(await liveWorker(split).catch((e) => e.message)).toMatch(/not one version at 100%/);
    const broken: Wrangler = async () => ({ code: 1, stdout: "", stderr: "Authentication error [code: 10000]" });
    expect(await liveWorker(broken).catch((e) => e.message)).toMatch(/could not be read/);
    expect(await livePages(async () => new Response("no", { status: 403 }), "t", "a", "surface").catch((e) => e.message)).toMatch(/could not be read \(HTTP 403\)/);
  });

  test("the failure line names why, both ids, and the dashboard steps to roll back by hand", () => {
    expect(failureLine("GET / without credentials was not Access's answer: 200", recorded())).toBe(
      `Surface deploy failed: GET / without credentials was not Access's answer: 200. Before this run: Worker version ${V_LIVE}, Pages deployment pages-old. ` +
        `To roll back by hand in Cloudflare's dashboard (only what this run changed): Workers: Workers & Pages, surface-snapshot, Deployments, roll back to version ${V_LIVE}; ` +
        `Pages: Workers & Pages, surface, Deployments, production deployment pages-old, Rollback.`,
    );
    expect(failureLine("x", recorded({ worker: null, pages: null, secrets: null }))).toMatch(/Worker version none, Pages deployment none\. This was the first deploy: there is nothing to roll back to\.$/);
    expect(failureLine("x", recorded({ pages: null }))).toMatch(/Pages had no earlier production deployment: nothing to roll back to there\.$/);
    expect(failureLine("x", null)).toBe("Surface deploy failed: x. It stopped before recording what was live, so nothing was changed.");
  });

  test("nothing in the deploy steps rolls back: no wrangler rollback, no Pages rollback call, no rollback step in the workflows", () => {
    const src = readFileSync(join(import.meta.dir, "release.ts"), "utf8").replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/"rollback"|\/rollback\b/);
    for (const wf of ["surface.yml", "surface-secrets.yml"]) {
      const text = readFileSync(join(import.meta.dir, "..", ".github", "workflows", wf), "utf8").replace(/^\s*#.*$/gm, "");
      expect([wf, /rollback|wrangler-action/i.test(text)]).toEqual([wf, false]);
    }
  });
});

describe("item 2: the push-to-main deploy is code only; secrets only in the secrets workflow", () => {
  test("the code deploy is wrangler deploy with the two routes and no secrets file", () => {
    expect(codeDeployArgs(HOST, TAG)).toEqual(["deploy", "--route", `${HOST}/latest*`, "--route", `${HOST}/snapshot*`, "--tag", TAG, "--message", `surface ${TAG}`]);
    expect(routesFor(HOST).some((r) => r.includes("secrets"))).toBe(false);
  });

  test("a code deploy leaves every secret as it was, and is read back: new, this build's, the same names", async () => {
    const held = [...EXPECTED, "PUBLISHER_TOKEN_PREVIOUS"].sort();
    const w = worker({ versions: [{ id: V_LIVE, secrets: held }], live: V_LIVE });
    const id = await deployCode(w.run, { hostname: HOST, tag: TAG, recorded: recorded({ secrets: held }) });
    expect(id).not.toBe(V_LIVE);
    expect(await secretNames(w.run, id)).toEqual(held);
    // No secret command of any kind ran.
    expect(w.calls.some((c) => c.includes("--secrets-file") || c.includes("secret") || c[1] === "upload")).toBe(false);
  });

  test("a code deploy that fails, isn't live, isn't this build's or changed the secret names stops with why", async () => {
    const w = worker({ versions: [{ id: V_LIVE, secrets: EXPECTED }], live: V_LIVE });
    w.failOn = "deploy";
    expect(await deployCode(w.run, { hostname: HOST, tag: TAG, recorded: recorded() }).catch((e) => e.message)).toMatch(/wrangler deploy of the Worker's code failed/);
    const other = worker({ versions: [{ id: V_LIVE, secrets: EXPECTED }], live: V_LIVE });
    expect(await deployCode(other.run, { hostname: HOST, tag: TAG, recorded: recorded({ secrets: [...EXPECTED, "OLD"].sort() }) }).catch((e) => e.message)).toMatch(/changed the Worker's secret names/);
    const stuck: Wrangler = async (args) => (args[0] === "deploy" ? { code: 0, stdout: "", stderr: "" } : worker({ versions: [{ id: V_LIVE, secrets: EXPECTED }], live: V_LIVE }).run(args));
    expect(await deployCode(stuck, { hostname: HOST, tag: TAG, recorded: recorded() }).catch((e) => e.message)).toMatch(/no new Worker version is live/);
  });

  const secretsRun = (w: ReturnType<typeof worker>, expected = EXPECTED, rec: Live = recorded()) => {
    w.files["/tmp/s.json"] = JSON.stringify(Object.fromEntries(expected.map((n) => [n, "v"])));
    return setSecrets(w.run, { file: "/tmp/s.json", expected, tag: "secrets-7", hostname: HOST, recorded: rec });
  };

  test("the secrets workflow: one new version with the full set, deployed once by its exact id", async () => {
    const w = worker({ versions: [{ id: V_LIVE, secrets: EXPECTED }], live: V_LIVE });
    const r = await secretsRun(w);
    expect(r.deleted).toEqual([]);
    expect(w.live).toBe(r.id);
    expect(w.versions.find((v) => v.id === r.id)!.tag).toBe("secrets-7");
    expect(w.calls.find((c) => c[1] === "upload")).toEqual(["versions", "upload", "--secrets-file", "/tmp/s.json", "--tag", "secrets-7", "--message", "surface secrets secrets-7"]);
    expect(w.calls.filter((c) => c[1] === "deploy")).toEqual([["versions", "deploy", `${r.id}@100%`, "--name", "surface-snapshot", "--message", "surface secrets secrets-7", "--yes"]]);
  });

  test("extras are removed with wrangler versions secret delete, each on the newest version; the exact version compared is the one deployed", async () => {
    const held = [...EXPECTED, "OLD_SETTING", "PUBLISHER_TOKEN_PREVIOUS"];
    const w = worker({ versions: [{ id: V_LIVE, secrets: held }], live: V_LIVE });
    const r = await secretsRun(w);
    expect(r.deleted).toEqual(["OLD_SETTING", "PUBLISHER_TOKEN_PREVIOUS"]);
    expect(w.calls.filter((c) => c[1] === "secret")).toEqual([
      ["versions", "secret", "delete", "OLD_SETTING", "--name", "surface-snapshot", "--tag", "secrets-7.d1", "--message", "surface secrets: delete OLD_SETTING"],
      ["versions", "secret", "delete", "PUBLISHER_TOKEN_PREVIOUS", "--name", "surface-snapshot", "--tag", "secrets-7.d2", "--message", "surface secrets: delete PUBLISHER_TOKEN_PREVIOUS"],
    ]);
    // Nothing went live until the one deploy, of the last delete's version, whose names were compared.
    const deployAt = w.calls.findIndex((c) => c[1] === "deploy");
    expect(w.calls.slice(0, deployAt).some((c) => c[0] === "deploy")).toBe(false);
    expect(w.versions[w.versions.length - 1].id).toBe(r.id);
    expect(w.live).toBe(r.id);
    expect(await secretNames(w.run, r.id)).toEqual(EXPECTED);
  });

  test("a missing secret, a failed delete, or another upload meanwhile stops before anything goes live", async () => {
    const w1 = worker({ versions: [{ id: V_LIVE, secrets: EXPECTED }], live: V_LIVE });
    w1.failOn = "versions upload";
    expect(await secretsRun(w1).catch((e) => e.message)).toMatch(/versions upload \(the secrets\) failed/);
    const w2 = worker({ versions: [{ id: V_LIVE, secrets: [...EXPECTED, "OLD"] }], live: V_LIVE });
    w2.failOn = "versions secret delete";
    expect(await secretsRun(w2).catch((e) => e.message)).toMatch(/versions secret delete OLD failed/);
    const w3 = worker({ versions: [{ id: V_LIVE, secrets: EXPECTED }], live: V_LIVE });
    w3.sneak = true;
    expect(await secretsRun(w3).catch((e) => e.message)).toMatch(/not this run's/);
    for (const w of [w1, w2, w3]) {
      expect(w.live).toBe(V_LIVE);
      expect(w.calls.some((c) => c[1] === "deploy" || c[0] === "deploy")).toBe(false);
    }
    // A required name the file lacks (a short list given): refused, nothing deployed.
    const w4 = worker({ versions: [{ id: V_LIVE, secrets: [] }], live: V_LIVE });
    w4.files["/tmp/s.json"] = JSON.stringify({ OWNER_EMAIL: "v" });
    expect(await setSecrets(w4.run, { file: "/tmp/s.json", expected: EXPECTED, tag: "t", hostname: HOST, recorded: recorded() }).catch((e) => e.message)).toMatch(/lacks /);
    expect(w4.live).toBe(V_LIVE);
  });

  test("with no Worker yet, the first deploy carries the code, routes and every secret, and is compared after", async () => {
    const w = worker({ versions: [], live: null });
    const r = await secretsRun(w, EXPECTED, recorded({ worker: null, secrets: null, pages: null }));
    expect(r.first).toBe(true);
    expect(w.calls.find((c) => c[0] === "deploy")).toEqual([...codeDeployArgs(HOST, "secrets-7"), "--secrets-file", "/tmp/s.json"]);
    expect(await secretNames(w.run, r.id)).toEqual(EXPECTED);
  });

  test("the settings: every required one, the previous publisher value only when set, the rotation record readable", () => {
    const env: Record<string, string> = Object.fromEntries(EXPECTED.map((n) => [n, `${n.toLowerCase()}-value`]));
    env.EXPORTER_ROTATION = "idle";
    expect(Object.keys(secretsFrom(env)).sort()).toEqual(EXPECTED);
    expect(Object.keys(secretsFrom({ ...env, PUBLISHER_TOKEN_PREVIOUS: "p" }))).toContain("PUBLISHER_TOKEN_PREVIOUS");
    expect(Object.keys(secretsFrom({ ...env, PUBLISHER_TOKEN_PREVIOUS: " " }))).not.toContain("PUBLISHER_TOKEN_PREVIOUS");
    expect(() => secretsFrom({ ...env, EXPORTER_ROTATION: "none" })).toThrow(/neither "idle" nor an ISO time/);
    expect(() => secretsFrom({ ...env, OWNER_EMAIL: "" })).toThrow("the Worker setting OWNER_EMAIL is blank");
  });

  test("the deploy workflow never hands the Worker's secrets to a step; the secrets workflow is run by hand only", () => {
    const deploy = readFileSync(join(import.meta.dir, "..", ".github", "workflows", "surface.yml"), "utf8");
    const job = deploy.slice(deploy.indexOf("  surface-deploy:"));
    for (const s of ["SURFACE_PUBLISHER_TOKEN", "SURFACE_EXPORTER_ROTATION", "--secrets-file", "release.ts secrets"]) expect([s, job.includes(s)]).toEqual([s, false]);
    expect(job).toContain("bun surface/release.ts code");
    const secrets = readFileSync(join(import.meta.dir, "..", ".github", "workflows", "surface-secrets.yml"), "utf8");
    expect(secrets).toMatch(/^on:\n  workflow_dispatch:\n\n/m);
    expect(secrets).toContain("environment: surface-production");
    expect(secrets).toContain("bun surface/release.ts gate");
    expect(secrets).toContain("bun surface/release.ts secrets");
    expect(secrets).toContain("group: surface-deploy");
  });
});

describe("item 3: the gate", () => {
  test("the switch must be exactly the text true", () => {
    expect(switchProblem("true")).toBeNull();
    for (const v of ["TRUE", "True", " true", "true ", "1", "yes", "", undefined]) expect([v, switchProblem(v)]).toEqual([v, expect.stringMatching(/not exactly "true"/)]);
  });

  const github = (env: { status: number; body?: unknown }, rules: { status: number; body?: unknown } = { status: 200, body: { branch_policies: [{ name: "main", type: "branch" }] } }): Fetch =>
    async (url) => {
      if (url === "https://api.github.com/repos/o/r/environments/surface-production") return Response.json(env.body ?? {}, { status: env.status });
      if (url === "https://api.github.com/repos/o/r/environments/surface-production/deployment-branch-policies?per_page=100") return Response.json(rules.body ?? {}, { status: rules.status });
      return new Response("no", { status: 404 });
    };
  const selected = { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };

  test("the environment exists, limited to selected branches, the one rule the branch main", async () => {
    expect(await environmentProblem(github({ status: 200, body: selected }), "o/r", "t")).toBeNull();
    expect(await environmentProblem(github({ status: 404 }), "o/r", "t")).toMatch(/does not exist/);
    expect(await environmentProblem(github({ status: 403 }), "o/r", "t")).toMatch(/could not be read \(HTTP 403\)/);
    expect(await environmentProblem(github({ status: 200, body: { deployment_branch_policy: null } }), "o/r", "t")).toMatch(/not limited to selected branches/);
    for (const list of [[], [{ name: "main" }, { name: "dev" }], [{ name: "*" }], [{ name: "main", type: "tag" }]])
      expect(await environmentProblem(github({ status: 200, body: selected }, { status: 200, body: { branch_policies: list } }), "o/r", "t")).toMatch(/not exactly the branch main/);
    expect(await environmentProblem(github({ status: 200, body: selected }, { status: 500 }), "o/r", "t")).toMatch(/branch rules could not be read/);
  });

  test("both workflows run the gate with SURFACE_DEPLOY and the environment read-back, and add no reviewer rule", () => {
    for (const wf of ["surface.yml", "surface-secrets.yml"]) {
      const text = readFileSync(join(import.meta.dir, "..", ".github", "workflows", wf), "utf8");
      expect([wf, text.includes("SURFACE_DEPLOY: ${{ vars.SURFACE_DEPLOY }}"), text.includes("bun surface/release.ts gate")]).toEqual([wf, true, true]);
    }
    expect(readFileSync(join(import.meta.dir, "release.ts"), "utf8")).not.toMatch(/required_reviewers|protection_rules/);
  });
});

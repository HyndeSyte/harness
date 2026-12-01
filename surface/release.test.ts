// The deploy job's decisions around wrangler (surface/release.ts), against a made-up wrangler and
// Cloudflare in memory. Round 1 of pull request 106, fixes 3, 4 and 6.
import { describe, expect, test } from "bun:test";
import {
  environmentProblem,
  goLive,
  liveWorker,
  livePages,
  prepare,
  REQUIRED_SECRETS,
  rollback,
  secretNames,
  secretsFrom,
  switchProblem,
  type Fetch,
  type Wrangler,
} from "./release";

const V_LIVE = "11111111-1111-1111-1111-111111111111";
const V_UP = "22222222-2222-2222-2222-222222222222";
const V_CLEAN = "33333333-3333-3333-3333-333333333333";
const TAG = "abc123.42";
const EXPECTED = [...REQUIRED_SECRETS];
const binding = (name: string) => ({ type: "secret_text", name });

// A made-up Worker: its versions (oldest first), each with its secret names, and the live one.
function worker(init: { versions: { id: string; tag?: string; secrets: string[] }[]; live: string | null }) {
  const w = { ...init, calls: [] as string[][], failOn: "" };
  const run: Wrangler = async (args) => {
    w.calls.push(args);
    const key = args.slice(0, 2).join(" ");
    if (w.failOn && args.join(" ").startsWith(w.failOn)) return { code: 1, stdout: "", stderr: "failed" };
    if (key === "deployments status") {
      if (w.live === null) return { code: 1, stdout: "", stderr: "✘ [ERROR] A request to the Cloudflare API failed. This Worker does not exist on your account. [code: 10007]" };
      return { code: 0, stdout: JSON.stringify({ id: "d", versions: [{ version_id: w.live, percentage: 100 }] }), stderr: "" };
    }
    if (key === "versions list")
      return { code: 0, stdout: JSON.stringify(w.versions.map((v) => ({ id: v.id, annotations: v.tag ? { "workers/tag": v.tag } : {}, metadata: {} }))), stderr: "" };
    if (key === "versions view") {
      const v = w.versions.find((x) => x.id === args[2]);
      if (!v) return { code: 1, stdout: "", stderr: "no such version" };
      return { code: 0, stdout: JSON.stringify({ id: v.id, resources: { bindings: [...v.secrets.map(binding), { type: "durable_object_namespace", name: "STORE" }] } }), stderr: "" };
    }
    if (args.slice(0, 3).join(" ") === "versions secret bulk") {
      const latest = w.versions[w.versions.length - 1];
      const deleted = Object.keys(JSON.parse(w.files[args[3]]));
      const tag = args[args.indexOf("--tag") + 1];
      w.versions.push({ id: V_CLEAN, tag, secrets: latest.secrets.filter((n) => !deleted.includes(n)) });
      return { code: 0, stdout: "", stderr: "" };
    }
    if (key === "versions deploy") {
      w.live = args[2].split("@")[0];
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "rollback") {
      w.live = args[1];
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
  };
  return Object.assign(w, { run, files: {} as Record<string, string> });
}

describe("fix 3: one version carrying the code and every secret, deployed once", () => {
  test("the uploaded version holding exactly the expected secrets is the one to deploy; nothing deleted", async () => {
    const w = worker({ versions: [{ id: V_LIVE, secrets: EXPECTED }, { id: V_UP, tag: TAG, secrets: EXPECTED }], live: V_LIVE });
    const r = await prepare(w.run, TAG, EXPECTED, (p, t) => (w.files[p] = t), "/tmp");
    expect(r).toEqual({ id: V_UP, deleted: [] });
    // Nothing changed live while preparing.
    expect(w.live).toBe(V_LIVE);
    expect(w.calls.some((c) => c[0] === "versions" && c[1] === "deploy")).toBe(false);
  });

  test("extras are deleted explicitly into one new version, not deployed, and compared again", async () => {
    const held = [...EXPECTED, "OLD_SETTING", "PUBLISHER_TOKEN_PREVIOUS"];
    const w = worker({ versions: [{ id: V_LIVE, secrets: held }, { id: V_UP, tag: TAG, secrets: held }], live: V_LIVE });
    const r = await prepare(w.run, TAG, EXPECTED, (p, t) => (w.files[p] = t), "/tmp");
    expect(r).toEqual({ id: V_CLEAN, deleted: ["OLD_SETTING", "PUBLISHER_TOKEN_PREVIOUS"] });
    expect(JSON.parse(w.files["/tmp/surface-delete-secrets.json"])).toEqual({ OLD_SETTING: null, PUBLISHER_TOKEN_PREVIOUS: null });
    expect(w.live).toBe(V_LIVE);
    await goLive(w.run, r.id, "surface x");
    expect(w.live).toBe(V_CLEAN);
    expect(w.calls.filter((c) => c[1] === "deploy")).toEqual([["versions", "deploy", `${V_CLEAN}@100%`, "--name", "surface-snapshot", "--message", "surface x", "--yes"]]);
  });

  test("a missing secret, an untagged or duplicated upload, or a newer upload meanwhile stops before anything goes live", async () => {
    const run = async (versions: { id: string; tag?: string; secrets: string[] }[]) => {
      const w = worker({ versions, live: V_LIVE });
      const msg = await prepare(w.run, TAG, EXPECTED, (p, t) => (w.files[p] = t), "/tmp").then(() => "ok", (e) => e.message);
      expect(w.live).toBe(V_LIVE);
      return msg;
    };
    expect(await run([{ id: V_UP, tag: TAG, secrets: EXPECTED.slice(1) }])).toMatch(/lacks OWNER_EMAIL/);
    expect(await run([{ id: V_UP, secrets: EXPECTED }])).toMatch(/no single Worker version is tagged/);
    expect(await run([{ id: V_UP, tag: TAG, secrets: EXPECTED }, { id: V_CLEAN, tag: TAG, secrets: EXPECTED }])).toMatch(/no single/);
    expect(await run([{ id: V_UP, tag: TAG, secrets: EXPECTED }, { id: V_CLEAN, tag: "other", secrets: EXPECTED }])).toMatch(/not the newest/);
  });

  test("a failed delete of extras stops before anything goes live", async () => {
    const held = [...EXPECTED, "OLD"];
    const w = worker({ versions: [{ id: V_UP, tag: TAG, secrets: held }], live: V_LIVE });
    w.failOn = "versions secret bulk";
    expect(await prepare(w.run, TAG, EXPECTED, (p, t) => (w.files[p] = t), "/tmp").catch((e) => e.message)).toMatch(/deleting the Worker's extra secrets \(OLD\) failed/);
    expect(w.live).toBe(V_LIVE);
  });

  test("secret names are read from the version's bindings, secrets only", async () => {
    const w = worker({ versions: [{ id: V_UP, tag: TAG, secrets: ["B", "A"] }], live: V_LIVE });
    expect(await secretNames(w.run, V_UP)).toEqual(["A", "B"]);
  });

  test("the settings: every required one, the previous publisher value only when set, the rotation record readable", () => {
    const env: Record<string, string> = Object.fromEntries(EXPECTED.map((n) => [n, `${n.toLowerCase()}-value`]));
    env.EXPORTER_ROTATION = "idle";
    expect(Object.keys(secretsFrom(env)).sort()).toEqual([...EXPECTED].sort());
    expect(Object.keys(secretsFrom({ ...env, PUBLISHER_TOKEN_PREVIOUS: "p" }))).toContain("PUBLISHER_TOKEN_PREVIOUS");
    expect(Object.keys(secretsFrom({ ...env, PUBLISHER_TOKEN_PREVIOUS: " " }))).not.toContain("PUBLISHER_TOKEN_PREVIOUS");
    expect(secretsFrom({ ...env, EXPORTER_ROTATION: "2026-12-08T12:00:00Z" }).EXPORTER_ROTATION).toBe("2026-12-08T12:00:00Z");
    expect(() => secretsFrom({ ...env, EXPORTER_ROTATION: "none" })).toThrow(/neither "idle" nor an ISO time/);
    expect(() => secretsFrom({ ...env, OWNER_EMAIL: "" })).toThrow("the Worker setting OWNER_EMAIL is blank");
  });
});

// A made-up Pages project: its live (canonical) deployment, and the rollback endpoint.
function pages(live: string | null) {
  const p = { live, rollbacks: [] as string[], failRollback: false };
  const fetchFn: Fetch = async (url, init) => {
    const m = url.match(/\/pages\/projects\/surface(\/deployments\/([^/]+)\/rollback)?$/);
    if (!m) return new Response("{}", { status: 404 });
    if (m[1]) {
      if (init?.method !== "POST" || p.failRollback) return Response.json({ success: false }, { status: 500 });
      p.rollbacks.push(m[2]);
      p.live = m[2];
      return Response.json({ success: true, result: {} });
    }
    return Response.json({ success: true, result: { canonical_deployment: p.live === null ? null : { id: p.live } } });
  };
  return Object.assign(p, { fetchFn });
}
const R = (over: Partial<Parameters<typeof rollback>[2]> = {}) => ({
  token: "t",
  account: "a",
  project: "surface",
  recorded: { worker: V_LIVE, pages: "pages-old" },
  reason: "GET / without credentials was not Access's answer: 200, served without Access",
  ...over,
});

describe("fix 4: the live ids, recorded before anything changes, and the rollback", () => {
  test("the live Worker version (one at 100%), none before the first deploy, and an unreadable one fails", async () => {
    expect(await liveWorker(worker({ versions: [], live: V_LIVE }).run)).toBe(V_LIVE);
    expect(await liveWorker(worker({ versions: [], live: null }).run)).toBeNull();
    const split: Wrangler = async () => ({ code: 0, stdout: JSON.stringify({ versions: [{ version_id: V_LIVE, percentage: 50 }, { version_id: V_UP, percentage: 50 }] }), stderr: "" });
    expect(await liveWorker(split).catch((e) => e.message)).toMatch(/not one version at 100%/);
    const broken: Wrangler = async () => ({ code: 1, stdout: "", stderr: "Authentication error [code: 10000]" });
    expect(await liveWorker(broken).catch((e) => e.message)).toMatch(/could not be read/);
  });

  test("the live Pages deployment is the project's canonical one", async () => {
    expect(await livePages(pages("pages-old").fetchFn, "t", "a", "surface")).toBe("pages-old");
    expect(await livePages(pages(null).fetchFn, "t", "a", "surface")).toBeNull();
    const down: Fetch = async () => new Response("no", { status: 403 });
    expect(await livePages(down, "t", "a", "surface").catch((e) => e.message)).toMatch(/could not be read \(HTTP 403\)/);
  });

  test("a smoke failure after both went live rolls both back, and the line names both ids and why", async () => {
    const w = worker({ versions: [], live: V_CLEAN });
    const p = pages("pages-new");
    const r = await rollback(w.run, p.fetchFn, R());
    expect(r.ok).toBe(true);
    expect(w.live).toBe(V_LIVE);
    expect(p.live).toBe("pages-old");
    expect(w.calls.find((c) => c[0] === "rollback")).toEqual(["rollback", V_LIVE, "--name", "surface-snapshot", "--message", "surface deploy failed", "--yes"]);
    expect(r.line).toBe(
      `Surface deploy failed: GET / without credentials was not Access's answer: 200, served without Access. Worker: rolled back to version ${V_LIVE}; Pages: rolled back to deployment pages-old.`,
    );
  });

  test("only what changed is rolled back", async () => {
    const w = worker({ versions: [], live: V_LIVE });
    const p = pages("pages-new");
    const r = await rollback(w.run, p.fetchFn, R());
    expect(w.calls.some((c) => c[0] === "rollback")).toBe(false);
    expect(r.line).toMatch(new RegExp(`Worker: unchanged at version ${V_LIVE}; Pages: rolled back to deployment pages-old\\.$`));
  });

  test("a rollback that doesn't take, or a first deploy, says so and points to the dashboard", async () => {
    const w = worker({ versions: [], live: V_CLEAN });
    w.failOn = "rollback";
    const p = pages("pages-new");
    p.failRollback = true;
    const r = await rollback(w.run, p.fetchFn, R());
    expect(r.ok).toBe(false);
    expect(r.line).toMatch(new RegExp(`Worker: rollback to version ${V_LIVE} FAILED; Pages: rollback to deployment pages-old FAILED\\. Roll back by hand`));
    const first = await rollback(worker({ versions: [], live: V_UP }).run, pages("pages-new").fetchFn, R({ recorded: { worker: null, pages: null } }));
    expect(first.line).toMatch(/Worker: no earlier version to roll back to \(first deploy\); Pages: no earlier production deployment/);
    expect(first.ok).toBe(false);
    // A first deploy that failed before anything went live: nothing to do, and it says so.
    const before = await rollback(worker({ versions: [], live: null }).run, pages(null).fetchFn, R({ recorded: { worker: null, pages: null } }));
    expect([before.ok, before.line]).toEqual([true, expect.stringMatching(/Worker: unchanged \(never deployed\); Pages: unchanged \(no production deployment\)\.$/)]);
  });
});

describe("fix 6: the gate", () => {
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
    expect(await environmentProblem(github({ status: 200, body: { deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } } }), "o/r", "t")).toMatch(/not limited/);
    for (const list of [[], [{ name: "main" }, { name: "dev" }], [{ name: "*" }], [{ name: "main", type: "tag" }]])
      expect(await environmentProblem(github({ status: 200, body: selected }, { status: 200, body: { branch_policies: list } }), "o/r", "t")).toMatch(/not exactly the branch main/);
    expect(await environmentProblem(github({ status: 200, body: selected }, { status: 500 }), "o/r", "t")).toMatch(/branch rules could not be read/);
  });
});

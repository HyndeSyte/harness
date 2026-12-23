// The secret scan on a laptop's push: the pre-push hook (record-prepush.ts) running .github/scripts/secrets-scan.sh.
// A stand-in gitleaks gives each answer everywhere; the real one runs too where there is one (a laptop: GitHub's test
// machines have none). A real git push through the hook is in record-tools.test.ts.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { holdsText } from "../rootfs/opt/cain/record/core.ts";
import { A, SA, cleanEnv, sh } from "./rig.ts";

const SCAN = resolve(import.meta.dir, "../../.github/scripts/secrets-scan.sh");
const HOOK = resolve(import.meta.dir, "../tools/record-prepush.ts");
const PATH = process.env.PATH ?? "";
// PATH less any folder with a gitleaks in it.
const BARE = PATH.split(delimiter).filter((d) => d && !["gitleaks", "gitleaks.exe"].some((n) => existsSync(join(d, n)))).join(delimiter);
const BRANCH = "claude/a-held-branch";

function scanRig() {
  const root = mkdtempSync(join(tmpdir(), "secrets-scan-")), work = join(root, "work"), stubs = join(root, "stubs");
  const init = (name: string, files: Record<string, string>) => {
    sh(["git", "init", "--quiet", "-b", "main", name], root);
    const git = (...a: string[]) => sh(["git", "-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t", ...a], join(root, name));
    const commit = (fs: Record<string, string>, ...how: string[]) => {
      for (const [f, t] of Object.entries(fs)) { mkdirSync(join(root, name, f, ".."), { recursive: true }); writeFileSync(join(root, name, f), t); }
      git("add", "-A"); git("commit", "--quiet", "-m", "x", ...how);
      return git("rev-parse", "HEAD");
    };
    commit(files);
    return { git, commit };
  };
  const { git, commit } = init("work", { "README.md": "x\n" });
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  mkdirSync(stubs);
  const run = (cmd: string[], path: string, env: Record<string, string>, stdin?: string) => {
    const e = cleanEnv(env);
    for (const k of Object.keys(e)) if (k.toUpperCase() === "PATH") delete e[k];
    const p = Bun.spawnSync(cmd, { cwd: work, stdout: "pipe", stderr: "pipe", env: { ...e, PATH: path }, stdin: stdin === undefined ? "ignore" : Buffer.from(stdin) });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
  };
  return {
    work, git, commit,
    stub: (body: string) => { writeFileSync(join(stubs, "gitleaks"), `#!/bin/sh\nif [ "$1" = version ]; then echo 8.28.0; exit 0; fi\n${body}\n`); chmodSync(join(stubs, "gitleaks"), 0o755); },
    scan: (path = `${stubs}${delimiter}${BARE}`) => run(["sh", SCAN, "--installed-only"], path, {}),
    // The hook as git runs it, for a branch this session holds in a stand-in record.
    record: () => {
      const at = new Date().toISOString();
      init("record", { "state/holds.json": holdsText({ P33: { holder: A, for: "chat: x", branches: [BRANCH], taken: at, renewed: at } }) });
      sh(["git", "clone", "--quiet", "record", "org"], root);
    },
    hook: (path = `${stubs}${delimiter}${BARE}`) => run([process.execPath, HOOK, "origin", "https://git.example/harness.git"], path,
      { CLAUDE_CODE_SESSION_ID: SA, RECORD_CLONE: join(root, "org"), RECORD_GUARDED_REMOTE: "harness\\.git$" },
      `refs/heads/${BRANCH} ${git("rev-parse", "HEAD")} refs/heads/${BRANCH} ${"0".repeat(40)}\n`),
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("the secret scan before a push", () => {
  test("clean only when gitleaks finished: its own failures are no pass, even the one it exits 0 on", () => {
    const r = scanRig();
    const head = r.commit({ "a.txt": "a\n" });
    expect(r.scan()).toMatchObject({ code: 3, err: expect.stringContaining("no gitleaks here, so nothing was scanned") });
    // Clean, and given just what isn't on main.
    r.stub(`case "$*" in *"--log-opts=origin/main..${head} "*) exit 0 ;; esac; exit 9`);
    expect(r.scan()).toEqual({ code: 0, out: "", err: "" });
    for (const broken of ["echo '8:00AM ERR [git] fatal: bad object'; echo '8:00AM INF no leaks found'; exit 0", "echo '8:00AM FTL no'; exit 1", "exit 126", "exit 10"]) {
      r.stub(broken);
      expect(r.scan().code).toBe(2);
    }
    r.done();
  }, 120_000);

  test("the hook refuses on a finding or a scan that failed, and says out loud when there is no gitleaks", () => {
    const r = scanRig();
    r.record();
    r.commit({ "a.txt": "a\n" });
    const none = r.hook();
    expect(none.err).toContain("SECRET SCAN DID NOT RUN: gitleaks isn't on this machine's PATH");
    expect(none.code).toBe(0);
    r.stub("echo 'tests/x.test.ts:7 (some-rule, commit 0123456789)' > found.txt; exit 10");
    const found = r.hook();
    expect(found.err).toContain("push refused: the secret scan found a key-like string (the value isn't shown):\n  tests/x.test.ts:7 (some-rule, commit 0123456789)\n");
    expect(found.code).toBe(1);
    r.stub("exit 1");
    const failed = r.hook();
    expect(failed.err).toContain("push refused: the secret scan couldn't finish, so it isn't a pass");
    expect(failed.code).toBe(1);
    r.stub("exit 0");
    const clean = r.hook();
    expect(clean.err).not.toMatch(/secret scan|secrets-scan/i);
    expect(clean.code).toBe(0);
    r.done();
  }, 120_000);

  test.skipIf(!Bun.which("gitleaks"))("the real gitleaks: a made-up key in a test file is stopped by file and line, never its value, until its commit is rewritten", () => {
    const r = scanRig();
    r.record();
    // Random-looking, so the real rule flags it (it passes over the shared fakes), and joined here so this file isn't flagged.
    const value = ["zq7vK2mX9", "pL4tR8wB1", "nY6QH3sJ5"].join(""), file = "tests/made-up.test.ts";
    const text = (v: string) => `import x from "x";\n\nconst api_key = ${v};\n`;
    const sha = r.commit({ [file]: text(`"${value}"`) }), line = `${file}:3 (generic-api-key, commit ${sha.slice(0, 10)})\n`;
    const p = r.hook(PATH);
    expect(p.code).toBe(1);
    expect(p.err).toContain(`\n  ${line}`);
    for (let i = 0; i + 6 <= value.length; i++) expect(p.err + p.out).not.toContain(value.slice(i, i + 6));
    // Listed in the working tree only, or taken out by a later commit: still in what would be pushed.
    writeFileSync(join(r.work, ".gitleaksignore"), `${sha}:${file}:generic-api-key:3\n`);
    expect(r.scan(PATH)).toMatchObject({ code: 1, out: line });
    rmSync(join(r.work, ".gitleaksignore"));
    r.commit({ [file]: text('fakeSecret("key")') });
    expect(r.scan(PATH)).toMatchObject({ code: 1, out: line });
    r.git("reset", "--quiet", "--soft", "origin/main");
    r.commit({});
    expect(r.scan(PATH).code).toBe(0);
    r.done();
  }, 120_000);
});

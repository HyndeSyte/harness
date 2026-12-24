// A Bun test that starts git writes only in the repository it made, whatever the shell says (own-git.ts). Every
// repository here is a throwaway one.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { GIT_POINTS_AT } from "./own-git.ts";

const ROOT = resolve(import.meta.dir, "../..");
const base = mkdtempSync(join(tmpdir(), "own-git-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const files = (dir: string): Record<string, string> => Object.fromEntries(
  (readdirSync(dir, { recursive: true }) as string[]).sort().filter((f) => statSync(join(dir, f)).isFile())
    .map((f) => [f, readFileSync(join(dir, f)).toString("base64")]));

// A test with a throwaway repository, started each way the suites start git: with no env, and with a copy of theirs.
const PROBE = `import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
test("a throwaway repository", () => {
  const dir = mkdtempSync(join(import.meta.dir, "r-"));
  Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "t"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "t@example.com"], { cwd: dir });
  const env = { ...process.env };
  expect(Bun.spawnSync(["git", "commit", "-q", "--allow-empty", "-m", "base"], { cwd: dir, env }).exitCode).toBe(0);
  expect(env.GIT_AUTHOR_DATE).toBe("2026-01-02T03:04:05Z");
});
`;

function run(name: string, cwd: (dir: string) => string) {
  const dir = join(base, name), second = join(dir, "second"), probe = join(dir, "probe.test.ts");
  mkdirSync(second, { recursive: true });
  expect(Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: second }).exitCode).toBe(0);
  writeFileSync(probe, PROBE);
  const before = files(second);
  const r = Bun.spawnSync([process.execPath, "test", probe], { cwd: cwd(dir), stdout: "pipe", stderr: "pipe",
    env: { ...process.env, GIT_DIR: join(second, ".git"), GIT_AUTHOR_DATE: "2026-01-02T03:04:05Z" } });
  return { before, after: files(second), exit: r.exitCode, said: r.stderr.toString() };
}

test("the names are gone here too", () => {
  for (const name of GIT_POINTS_AT) expect(process.env[name]).toBeUndefined();
});

test("a test started from the repository's root leaves the repository GIT_DIR names untouched", () => {
  const r = run("with", () => ROOT);
  expect(r.said).toContain("1 pass");
  expect(r.exit).toBe(0);
  expect(r.after).toEqual(r.before);
}, 60_000);

test("without the preload the same test writes into it", () => {
  const r = run("without", (dir) => dir);         // no bunfig.toml there
  expect(r.after).not.toEqual(r.before);
}, 60_000);

// A Bun test that starts git writes only in the repository it made, whatever the shell says (own-git.ts). Every
// repository here is a throwaway one.
import { GIT_POINTS_AT } from "./own-git.ts";
import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const GUARD = join(import.meta.dir, "own-git.ts");
const base = mkdtempSync(join(tmpdir(), "own-git-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const files = (dir: string): Record<string, string> => Object.fromEntries(
  (readdirSync(dir, { recursive: true }) as string[]).sort().filter((f) => statSync(join(dir, f)).isFile())
    .map((f) => [f, readFileSync(join(dir, f)).toString("base64")]));

// A test with a throwaway repository, as the suites make theirs.
const PROBE = `import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
test("a throwaway repository", () => {
  const dir = mkdtempSync(join(import.meta.dir, "r-"));
  expect(Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: dir }).exitCode).toBe(0);
  Bun.spawnSync(["git", "config", "user.name", "t"], { cwd: dir });
});
`;

function run(name: string, guarded: boolean, more: (git: string) => Record<string, string>) {
  const dir = join(base, name), second = join(dir, "second"), probe = join(dir, "probe.test.ts");
  mkdirSync(second, { recursive: true });
  expect(Bun.spawnSync(["git", "init", "-q", "-b", "main"], { cwd: second }).exitCode).toBe(0);
  writeFileSync(probe, (guarded ? `import ${JSON.stringify(GUARD)};\n` : "") + PROBE);
  const before = files(second);
  const r = Bun.spawnSync([process.execPath, "test", probe], { cwd: ROOT, stdout: "pipe", stderr: "pipe",
    env: { ...process.env, ...more(join(second, ".git")) } });
  return { before, after: files(second), exit: r.exitCode, said: r.stderr.toString(), made: readdirSync(dir).filter((f) => f.startsWith("r-")) };
}

test("with a name set the run stops before any test, says which one and how to start again, and leaves that repository untouched", () => {
  const r = run("set", true, (git) => ({ GIT_DIR: git }));
  expect(r.exit).toBe(1);
  expect(r.said).toContain("No test ran: GIT_DIR is set here and would point the tests' git at another repository. Start again without: env -u GIT_DIR bun test ...");
  expect(r.made).toEqual([]);                    // the probe's test never began
  expect(r.after).toEqual(r.before);
}, 60_000);

test("each of the names stops it, in any case on Windows", () => {
  for (const name of [...GIT_POINTS_AT, ...(process.platform === "win32" ? ["Git_Dir"] : [])]) {
    const r = Bun.spawnSync([process.execPath, GUARD], { env: { ...process.env, [name]: "x" }, stderr: "pipe" });
    expect([name, r.exitCode, r.stderr.toString().includes(`-u ${name} bun test`)]).toEqual([name, 1, true]);
  }
}, 60_000);

test("with none set the same run passes", () => {
  const r = run("unset", true, () => ({}));
  expect([r.exit, r.made.length]).toEqual([0, 1]);
  expect(r.said).toContain("1 pass");
}, 60_000);

test("without the import the same test writes into the repository named", () => {
  const r = run("without", false, (git) => ({ GIT_DIR: git }));
  expect(r.after).not.toEqual(r.before);
}, 60_000);

test("every test file that can start git imports it, itself or through a file it imports", () => {
  const under = (dir: string, end: RegExp) => (readdirSync(join(ROOT, dir), { recursive: true }) as string[])
    .filter((f) => end.test(f) && !/node_modules/.test(f)).map((f) => join(ROOT, dir, f));
  const text = (f: string) => readFileSync(f, "utf8");
  const reach = (f: string, imports: RegExp, seen = new Set<string>()): Set<string> => {
    if (seen.has(f)) return seen;
    seen.add(f);
    for (const m of text(f).matchAll(imports)) {
      const at = resolve(dirname(f), m[1]!), found = [at, `${at}.ts`, join(at, "index.ts")].find((p) => p.endsWith(".ts") && existsSync(p));
      if (found) reach(found, imports, seen);
    }
    return seen;
  };
  const ANY = /(?:from|import)\s*\(?\s*["'](\.[^"']+)["']/g;
  const LOADED = /^import (?!type\b)(?:[^"'()]*?from )?["'](\.[^"']+)["']/gm;        // loaded with the file: not a type, not a later import()
  // Its own text says git, a module it imports names the program, or it runs a script that does.
  const scripts = ["cain", "keeper", "surface"].flatMap((d) => under(d, /\.sh$/)).filter((f) => /^[^#\n]*\bgit -?[a-z-]/im.test(text(f))).map((f) => basename(f));
  const can = (f: string) => /\bgit\b/.test(text(f)) || scripts.some((s) => text(f).includes(s))
    || [...reach(f, ANY)].some((m) => /["'`]git["'`]/.test(text(m)));
  const tests = ["cain/tests", "keeper/tests", "surface"].flatMap((d) => under(d, /\.test\.ts$/));
  expect(tests.length).toBeGreaterThan(100);
  expect(tests.filter((f) => can(f) && !reach(f, LOADED).has(GUARD)).map((f) => f.slice(ROOT.length + 1).replaceAll("\\", "/"))).toEqual([]);
});

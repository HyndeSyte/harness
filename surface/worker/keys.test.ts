// Ninth round, item 7: one key list for the Worker and the app (surface/public-keys.txt), checked by
// surface/check-keys.ts in CI and read by the manual deploy (surface/README.md, Deploy).
import "../../cain/tests/own-git.ts";
import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYS_FILE, keysLine, keysOfFile, keyWiringProblems, rotationProblem } from "../check-keys";
import { makeKeyPair } from "../export/lib";
import { main as exporter } from "../export/index";
import { keyList } from "../shared/snapshot";

const WRANGLER = readFileSync(join(import.meta.dir, "wrangler.toml"), "utf8");
const WORKFLOW = readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "surface.yml"), "utf8");
const a = makeKeyPair();
const b = makeKeyPair();
const file = (...lines: string[]) => ["# a note", "", ...lines, "# another note"].join("\n") + "\n";

describe("ninth round, item 7: one key list", () => {
  test("the repository's own file, wrangler.toml and the surface workflow pass", async () => {
    expect(await keyWiringProblems(readFileSync(KEYS_FILE, "utf8"), WRANGLER, WORKFLOW)).toEqual([]);
  });
  test("the file: one entry a line, # notes; the line both runtimes read is the same list", async () => {
    const keys = await keysOfFile(file(a.publicEntry, `${b.publicEntry}:retired`));
    expect(keys!.map((k) => [k.id, k.retired])).toEqual([[a.publicEntry.split(":")[0], false], [b.publicEntry.split(":")[0], true]]);
    const line = keysLine(keys!);
    expect(line).toBe(`${a.publicEntry},${b.publicEntry}:retired`);
    // What the Worker (SNAPSHOT_PUBLIC_KEYS) and the app (EXPO_PUBLIC_SURFACE_PUBLIC_KEY) parse.
    expect((await keyList(line))!.map((k) => k.id)).toEqual(keys!.map((k) => k.id));
    expect(await keysOfFile(file())).toEqual([]);
  });
  test("a malformed entry, a wrong id, an id twice or two entries on a line is no list", async () => {
    const wrongId = `${"0".repeat(16)}:${a.publicEntry.split(":")[1]}`;
    for (const bad of [file("not-a-key"), file(wrongId), file(a.publicEntry, a.publicEntry), file(`${a.publicEntry},${b.publicEntry}`)])
      expect(await keysOfFile(bad)).toBeNull();
    expect(await keyWiringProblems(file("not-a-key"), WRANGLER, WORKFLOW)).toEqual([expect.stringMatching(/not a key list/)]);
  });
  test("wrangler.toml setting its own list, or the workflow reading a repository variable, fails", async () => {
    const own = WRANGLER.replace("[vars]\n", `[vars]\nSNAPSHOT_PUBLIC_KEYS = "${a.publicEntry}"\n`);
    expect(await keyWiringProblems(file(), own, WORKFLOW)).toEqual([expect.stringMatching(/wrangler\.toml sets SNAPSHOT_PUBLIC_KEYS/)]);
    const envOwn = WRANGLER + `\n[env.staging.vars]\nSNAPSHOT_PUBLIC_KEYS = "${a.publicEntry}"\n`;
    expect((await keyWiringProblems(file(), envOwn, WORKFLOW)).join(" ")).toMatch(/env\.staging sets SNAPSHOT_PUBLIC_KEYS/);
    const viaVar = WORKFLOW.replaceAll('echo "EXPO_PUBLIC_SURFACE_PUBLIC_KEY=$(bun ../check-keys.ts --line)" >> "$GITHUB_ENV"', "true") +
      "\n# EXPO_PUBLIC_SURFACE_PUBLIC_KEY: ${{ vars.SURFACE_PUBLIC_KEYS }}\n";
    const p = await keyWiringProblems(file(), WRANGLER, viaVar);
    expect(p.join(" ")).toMatch(/repository variable SURFACE_PUBLIC_KEYS/);
    expect(p.join(" ")).toMatch(/app build doesn't take EXPO_PUBLIC_SURFACE_PUBLIC_KEY/);
  });
  test("--line --require-active refuses a list with no active key; --key-match reads the file, notes and all", async () => {
    const run = (args: string[], script = join(import.meta.dir, "..", "check-keys.ts")) =>
      Bun.spawnSync(["bun", script, ...args], { stdout: "pipe", stderr: "pipe" });
    // A list with no active key, whatever the repository's own file holds: check-keys.ts reads the
    // public-keys.txt beside it, so a copy of it (and the shared code it imports) runs in a temp
    // folder against its own list. The deploy's key step stops here.
    const noActive = mkdtempSync(join(tmpdir(), "surface-no-active-"));
    try {
      const surface = join(import.meta.dir, "..");
      mkdirSync(join(noActive, "shared"));
      copyFileSync(join(surface, "check-keys.ts"), join(noActive, "check-keys.ts"));
      for (const f of readdirSync(join(surface, "shared")).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts")))
        copyFileSync(join(surface, "shared", f), join(noActive, "shared", f));
      for (const list of [file(), file(`${b.publicEntry}:retired`)]) {
        writeFileSync(join(noActive, "public-keys.txt"), list);
        const r = run(["--line", "--require-active"], join(noActive, "check-keys.ts"));
        expect(r.exitCode).toBe(1);
        expect(r.stderr.toString()).toMatch(/no active key/);
        expect(run(["--line"], join(noActive, "check-keys.ts")).exitCode).toBe(0);
      }
    } finally {
      rmSync(noActive, { recursive: true, force: true });
    }
    expect(run(["--line"]).exitCode).toBe(0);
    const dir = mkdtempSync(join(tmpdir(), "surface-keys-"));
    const quiet = async (f: () => Promise<number>) => {
      const l = console.log, e = console.error;
      console.log = console.error = () => {};
      try {
        return await f();
      } finally {
        console.log = l;
        console.error = e;
      }
    };
    await quiet(() => exporter(["--keygen", dir]));
    const entry = readFileSync(join(dir, "surface.pub.entry"), "utf8").trim();
    const f = join(dir, "public-keys.txt");
    writeFileSync(f, file(b.publicEntry, entry));
    expect(await quiet(() => exporter(["--key-match", "--key", join(dir, "surface.key"), "--pub", f]))).toBe(0);
    writeFileSync(f, file(b.publicEntry, `${entry}:retired`));
    expect(await quiet(() => exporter(["--key-match", "--key", join(dir, "surface.key"), "--pub", f]))).toBe(1);
  });
});

test("the key rotation (Cain 0.21.0): exactly the feed's line added and the old key retired, nothing else", () => {
  const old = "6cb795b5feece885:SuGlz2ihTPn66uNvRwl/qE3RmxcXM/bobjFJmnOAkFo=";
  const line = "0123456789abcdef:" + "A".repeat(43) + "=";
  const base = `# notes\n${old}\n`;
  expect(rotationProblem(base, `# notes\n${old}:retired\n${line}\n`, line)).toBeNull();
  expect(rotationProblem(base, `${old}\n${line}\n`, line)).toMatch(/retire/);
  expect(rotationProblem(base, `${old}:retired\n${line}\n${line.replace("A=", "B=")}\n`, line)).toMatch(/exactly/);
  expect(rotationProblem(base, `${old}:retired\n`, line)).toMatch(/exactly/);
  expect(rotationProblem(base, `${old}:retired\nbad\n`, "bad")).toMatch(/one key-list entry/);
});

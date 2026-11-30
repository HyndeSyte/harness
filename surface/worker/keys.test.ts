// Ninth round, item 7: one key list for the Worker and the app (surface/public-keys.txt), checked by
// surface/check-keys.ts in CI and read by both deploys.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEYS_FILE, keysLine, keysOfFile, keyWiringProblems } from "../check-keys";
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
    const viaVar = WORKFLOW.replaceAll('echo "EXPO_PUBLIC_SURFACE_PUBLIC_KEY=$(bun --no-macros ../check-keys.ts --line)" >> "$GITHUB_ENV"', "true") +
      "\n# EXPO_PUBLIC_SURFACE_PUBLIC_KEY: ${{ vars.SURFACE_PUBLIC_KEYS }}\n";
    const p = await keyWiringProblems(file(), WRANGLER, viaVar);
    expect(p.join(" ")).toMatch(/repository variable SURFACE_PUBLIC_KEYS/);
    expect(p.join(" ")).toMatch(/app build doesn't take EXPO_PUBLIC_SURFACE_PUBLIC_KEY/);
    // The Worker's deploy is surface/deploy/deploy.ts, which reads the file itself: a workflow without it,
    // or passing a key list of its own, fails.
    const noDeploy = WORKFLOW.replace("bun --no-install --no-macros --config=surface/deploy/pinned.bunfig.toml surface/deploy/deploy.ts deploy", "true");
    expect((await keyWiringProblems(file(), WRANGLER, noDeploy)).join(" ")).toMatch(/Worker deploy isn't surface\/deploy\/deploy\.ts deploy/);
    const own2 = WORKFLOW + '\n          SNAPSHOT_PUBLIC_KEYS: "x"\n';
    expect((await keyWiringProblems(file(), WRANGLER, own2)).join(" ")).toMatch(/Worker deploy isn't/);
  });
  test("--line --require-active refuses a list with no active key; --key-match reads the file, notes and all", async () => {
    const run = (args: string[]) =>
      Bun.spawnSync(["bun", join(import.meta.dir, "..", "check-keys.ts"), ...args], { stdout: "pipe", stderr: "pipe" });
    const r = run(["--line", "--require-active"]);
    // The repository's file is empty until the deploy: the deploy jobs stop here.
    expect(r.exitCode).toBe(1);
    expect(r.stderr.toString()).toMatch(/no active key/);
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

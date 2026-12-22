// The pcjobs-windows job's shards (pcjobs-shards.ts): on Linux, before the Windows job, the file's shards
// are checked to be exactly its unsharded set, and a test outside every describe fails the file.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareShards, listNames, readNames, shown } from "./pcjobs-shards.ts";

describe("the pcjobs-windows shards", () => {
  test("two shards (the job's), and three and four, are each exactly the unsharded set, no test in two", () => {
    const full = listNames(null);
    expect(full.length).toBeGreaterThan(300);
    for (const n of [2, 3, 4]) {
      const shards = Array.from({ length: n }, (_, i) => listNames(`${i + 1}/${n}`));
      expect([n, compareShards(full, shards)]).toEqual([n, []]);
    }
  }, 120_000);

  test("compareShards names a test in two shards, one in none, a count that differs and an empty shard", () => {
    expect(compareShards(["a", "b", "c"], [["a", "c"], ["b"]])).toEqual([]);
    expect(compareShards(["a", "a", "b"], [["a", "a"], ["b"]])).toEqual([]);
    expect(compareShards(["a", "b"], [["a", "b"], ["b"]])).toEqual(["in shards 1 and 2: b", "2 times in the shards, 1 unsharded: b"]);
    expect(compareShards(["a", "b"], [["a"], []])).toEqual(["shard 2 of 2 has no tests", "in no shard: b"]);
    expect(compareShards(["a"], [["a"], ["z"]])).toEqual(["in a shard, not in the unsharded set: z"]);
    expect(compareShards([], [[], []])).toEqual(["the unsharded set has no tests", "shard 1 of 2 has no tests", "shard 2 of 2 has no tests"]);
  });

  test("two paths whose joined names collide are still told apart (keys are the JSON name arrays)", () => {
    const dir = mkdtempSync(join(tmpdir(), "pcjobs-keys-"));
    try {
      const file = join(dir, "names.txt");
      writeFileSync(file, JSON.stringify(["a > b", "c"]) + "\n" + JSON.stringify(["a", "b > c"]) + "\n");
      const keys = readNames(file);
      expect(keys.length).toBe(2);
      expect(new Set(keys).size).toBe(2);
      expect(keys.map(shown)).toEqual(["a > b > c", "a > b > c"]);
      // Each shard runs one of the two: they agree. Both in one shard and none in the other: two problems,
      // shown joined.
      expect(compareShards(keys, [[keys[0]], [keys[1]]])).toEqual([]);
      expect(compareShards(keys, [[keys[0], keys[0]], [keys[0]]])).toEqual([
        "in shards 1 and 2: a > b > c", "3 times in the shards, 1 unsharded: a > b > c", "in no shard: a > b > c",
      ]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a test outside every describe fails the file unsharded, as on Linux", () => {
    // A copy of the file beside it (its imports are relative), with one stray test at the end. Not named
    // *.test.ts, so no other run picks it up.
    const copy = join(import.meta.dir, `pcjobs-stray-${process.pid}.tmp.ts`);
    writeFileSync(copy, readFileSync(join(import.meta.dir, "pcjobs.test.ts"), "utf8") + '\ntest("a stray test", () => {});\n');
    try {
      const env: Record<string, string> = { ...process.env as Record<string, string>, PCJOBS_LIST_ONLY: "1", PCJOBS_NAMES: `${copy}.names` };
      delete env.PCJOBS_SHARD;
      const r = spawnSync(process.execPath, ["test", copy], { env, encoding: "utf8", timeout: 60_000 });
      expect(r.status).not.toBe(0);
      expect(r.stderr + r.stdout).toContain("this test is outside every describe, so no one shard of the pcjobs-windows job owns it: a stray test");
    } finally { rmSync(copy, { force: true }); rmSync(`${copy}.names`, { force: true }); }
  }, 60_000);
});

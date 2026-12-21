// Size before build (Cain 0.33.0): the measure against the vectors it shares with check_pr.py.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DIFF_ROOM, readDiff, releaseSize, SIZE_LIMIT, unquotePath } from "../rootfs/opt/cain/review/diff.ts";

const VECTORS = JSON.parse(readFileSync(join(import.meta.dir, "../../tests/fixtures/size-vectors.json"), "utf8"));

describe("the release-affecting measure", () => {
  for (const v of VECTORS.vectors) {
    test(`golden vector: ${v.name}`, () => {
      if (v.refused) expect(() => releaseSize(v.diff)).toThrow();
      else expect(releaseSize(v.diff)).toBe(v.size);
    });
  }

  test("the limit is the shared one, inside the review's room", () => {
    expect(SIZE_LIMIT).toBe(VECTORS.limit);
    expect(SIZE_LIMIT).toBeLessThan(DIFF_ROOM);
    expect(unquotePath('"a/\u{1F600}\\tx.py"')).toBe("a/\u{1F600}\tx.py");      // review round 1: a whole code point
  });

  test("the command reads a real diff from the merge base and says when to stack", () => {
    const dir = mkdtempSync(join(tmpdir(), "size-"));
    const git = (...a: string[]) => {
      const g = spawnSync("git", ["-C", dir, "-c", "user.name=T", "-c", "user.email=t@size.example", ...a], { encoding: "utf8" });
      expect(g.status).toBe(0);
      return g.stdout.trim();
    };
    const put = (path: string, text: string) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), text); };
    const commit = () => { git("add", "-A"); git("commit", "-q", "-m", "c"); return git("rev-parse", "HEAD"); };
    git("init", "-q", "-b", "main");
    put("app/a.ts", "one\n"); commit();
    git("checkout", "-q", "-b", "piece");
    const big = Array.from({ length: 2000 }, (_, i) => `const filler${i} = ${i};`).join("\n") + "\n";
    put("app/a.ts", "one\ntwo\n"); put("tests/a.test.ts", big);
    const small = commit();
    git("checkout", "-q", "main"); put("app/other.ts", big); commit();       // main moves on: not part of the piece
    const n = releaseSize((readDiff(dir, "main", small, { text: true }) as { diff: string }).diff);
    expect(n > 50 && n < 200).toBe(true);
    const cli = (head: string) => spawnSync("bun", [join(import.meta.dir, "../rootfs/opt/cain/review/diff.ts"), "size", "main", head, dir], { encoding: "utf8" });
    expect(cli(small)).toMatchObject({ status: 0, stdout: expect.stringContaining(`${n} characters that affect a release`) });
    // An attribute that makes git show a file as binary doesn't hide it.
    git("checkout", "-q", "piece"); put("app/big.ts", big + big); put(".gitattributes", "*.ts -diff\n");
    expect(cli(commit())).toMatchObject({ status: 1, stdout: expect.stringContaining("stack it") });
  }, 60_000);
});

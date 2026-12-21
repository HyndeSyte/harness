// Size before build (Cain 0.33.0): the measure against the vectors it shares with check_pr.py, and the hook's Piece lines.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BUILD, decide, PIECE_LINES_ON, piecesOf, pieceWhy } from "../rootfs/opt/cain/hooks/remote-trigger";
import { DIFF_ROOM, readDiff, releaseSize, SIZE_LIMIT } from "../rootfs/opt/cain/review/diff.ts";
import { keeperHolds } from "./link-rig";

const VECTORS = JSON.parse(readFileSync(join(import.meta.dir, "../../tests/fixtures/size-vectors.json"), "utf8"));

describe("the release-affecting measure", () => {
  for (const v of VECTORS.vectors) {
    test(`golden vector: ${v.name}`, () => {
      if (v.refused) expect(() => releaseSize(v.diff)).toThrow("can't be read");
      else expect(releaseSize(v.diff)).toBe(v.size);
    });
  }

  test("the limit is the shared one, inside the review's room", () => {
    expect(SIZE_LIMIT).toBe(VECTORS.limit);
    expect(SIZE_LIMIT).toBeLessThan(DIFF_ROOM);
  });

  test("it reads a real diff from the merge base, as a review does, and the command says when to stack", () => {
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
    put("app/a.ts", "one\ntwo\n"); put("tests/a.test.ts", big); put("docs/a.md", big); put("bun.lock", "lock\n");
    const small = commit();
    git("checkout", "-q", "main"); put("app/other.ts", big); commit();       // main moves on: not part of the piece
    const n = releaseSize((readDiff(dir, "main", small) as { diff: string }).diff);
    expect(n > 100 && n < 400).toBe(true);
    const cli = (head: string) => spawnSync("bun", [join(import.meta.dir, "../rootfs/opt/cain/review/diff.ts"), "size", "main", head, dir], { encoding: "utf8" });
    expect(cli(small)).toMatchObject({ status: 0, stdout: expect.stringContaining(`${n} characters that affect a release`) });
    git("checkout", "-q", "piece"); put("app/big.ts", big + big);
    expect(cli(commit())).toMatchObject({ status: 1, stdout: expect.stringContaining("stack it") });
    expect(cli("no-such-ref").status).toBe(2);
  }, 60_000);
});

describe("the Build hook's Piece lines", () => {
  const holds = keeperHolds({ P41: { holder: "cain", branches: ["claude/one-voice-cards"], job: "Cain 0.7.0" } });
  const RUN = { stop: { stopped: false, at: null }, guard: () => ({ ok: true as const }) };
  const build = (text: string) => ({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: `Branch: claude/one-voice-cards\n${text}` } } });

  test("the rule ships off: a Build with no Piece line starts as it does today", () => {
    expect(PIECE_LINES_ON).toBe(false);
    expect(decide(build("Fix the sweep."), holds, RUN)).toBe("");
    expect(decide(build("Piece: all of it, 90,000 characters"), holds, RUN)).toBe("");
  });

  test("switched on, a Build needs a Piece line with an estimate, none over the limit", () => {
    const on = { ...RUN, pieces: true };
    expect(decide(build("Fix the sweep."), holds, on)).toContain("plans its size first");
    expect(decide(build("Piece: the sweep, 12,000 characters"), holds, on)).toBe("");
    expect(decide(build("Piece: the sweep, 12,000 characters\npiece: its card: ~40000.\n  Piece: part 3 of 3 9000"), holds, on)).toBe("");
    expect(decide(build("Piece: the sweep"), holds, on)).toContain("has no estimate");
    expect(decide(build("Piece: the sweep, 12,000 characters\nPiece: the lane, 40,001 characters"), holds, on)).toContain('"Piece: the lane, 40,001 characters" is over the 40000');
  });

  test("a Piece line's estimate is the number it ends with", () => {
    expect(piecesOf("Piece: part 2 of 4, 18,000 characters.\r\nNot a piece: 5\nPiece: 7")).toEqual([{ what: "part 2 of 4, 18,000 characters.", estimate: 18000 }, { what: "7", estimate: 7 }]);
    expect(piecesOf("Piece: v2.5\nPiece: about 12k\nPiece: 1,5\nPiece: x 9999999999999999999999").map((p) => p.estimate)).toEqual([null, null, 5, 1e22]);
    expect(pieceWhy("")).toContain(String(SIZE_LIMIT));
  });
});

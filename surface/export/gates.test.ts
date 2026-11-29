// Ninth round: the idempotence and strict-corpus tests stay mandatory CI gates. They run in tests.yml's
// required `bun` job (a check main's ruleset requires), not only in the surface workflow, which is not
// required. This fails if that step goes, if it stops naming both files, or if it is skipped or allowed
// to fail.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const GATES = ["surface/export/idempotence.test.ts", "surface/export/corpus.test.ts"];

describe("ninth round, item 9: the idempotence and strict-corpus tests are mandatory gates", () => {
  test("both files exist and run in the required bun job, with no if or continue-on-error", () => {
    const tests = Bun.YAML.parse(readFileSync(join(ROOT, ".github", "workflows", "tests.yml"), "utf8")) as {
      jobs: Record<string, { if?: unknown; "continue-on-error"?: unknown; steps: { run?: string; if?: unknown; "continue-on-error"?: unknown }[] }>;
    };
    const bun = tests.jobs.bun;
    expect(bun).toBeDefined();
    expect(bun.if).toBeUndefined();
    expect(bun["continue-on-error"]).toBeUndefined();
    for (const g of GATES) {
      expect(existsSync(join(ROOT, g))).toBe(true);
      const step = bun.steps.find((s) => typeof s.run === "string" && s.run.split(/\s+/).includes(g));
      expect([g, !!step]).toEqual([g, true]);
      expect(step!.run!.trim().startsWith("bun test ")).toBe(true);
      expect(step!.if).toBeUndefined();
      expect(step!["continue-on-error"]).toBeUndefined();
    }
  });
});

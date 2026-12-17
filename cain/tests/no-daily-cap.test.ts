// Cain 0.30.3: Cain's own instructions say what the code does about ordinary work.
// 0.20.3 took the daily count of ordinary builds and reviews out of the code, but Cain's CLAUDE.md
// still said "at most 4 other runs and reviews start in any 24 hours", so Cain kept queueing work for
// the next day that the guard would have let through. These tests pin the two together: the code
// never refuses on a count, and the instructions never claim one.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide, type Readings } from "../rootfs/opt/cain/guard.ts";
import { countStarts, recordStart } from "../rootfs/opt/cain/other-cap.ts";

const CLAUDE_MD = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/CLAUDE.md"), "utf8");
const flat = CLAUDE_MD.replace(/\s+/g, " ");

describe("no daily count of ordinary work", () => {
  // The start counts' lock is the kernel's flock, which the Pi has and Windows doesn't: CI runs this one.
  test.skipIf(process.platform === "win32")("the code: a tenth ordinary start in a day is recorded, never refused", () => {
    const file = join(mkdtempSync(join(tmpdir(), "nocap-")), "other-starts.json");
    for (let i = 0; i < 10; i++) expect(recordStart(file, i % 2 ? "build" : "review", "other", `start ${i}`).ok).toBe(true);
    const c = countStarts(file);
    expect(typeof c === "string" ? c : c.other).toBe(10);
  });

  test("the code: the guard decides ordinary work on the floor alone, with no count among its inputs", () => {
    const now = new Date();
    const healthy: Readings = { plan: { fraction: 0.1, at: now.toISOString(), reason: "test" },
      seats: [{ seat: "openai", left: 0.9 }, { seat: "gemini", left: 0.9 }], floor: 25 };
    expect(decide("other", healthy, now)).toEqual({ ok: true });
    expect(decide.length).toBe(3);                       // label, readings, now: nothing that counts the day
  });

  test("the instructions: no numeric limit on ordinary starts in a day, and they say the floor is the only hold", () => {
    expect(flat).not.toMatch(/at most \d+ (other|ordinary) (runs|starts|builds|reviews)/i);
    expect(flat).not.toMatch(/(other|ordinary) runs and reviews start in any 24 hours/i);
    expect(flat).not.toMatch(/\b\d+ of \d+ (other|ordinary)/i);
    expect(flat).toContain("there is no daily count (since 0.20.3)");
    expect(flat).toContain("Never hold or queue work for a count of the day's starts");
  });
});

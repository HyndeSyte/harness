// Decisions are only ever added to, so a full decisions file used to end all deciding (Dec 3 2026):
// an append past MAX_BYTES now starts the next volume beside it. The keeper's rules only (core.ts).
import { describe, expect, test } from "bun:test";
import { decisionsAppend, plan, parseRequest, volumePath, MAX_BYTES, type Plan, type Request, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { A, PENDING, T0 } from "./rig.ts";

const D = "state/decisions.md";
const HEAD = "# Decisions\n\n| Date | Decision | By | Why |\n|---|---|---|---|\n";
const row = (s: string) => `| Dec 3, 2026 | ${s} | Dane | his words |`;

function world(files: Record<string, string>) {
  const t: Tree = { read: (p) => files[p] ?? null, sha: () => null, blob: () => null };
  let n = 0;
  return {
    files,
    append(text: string, path = D): Plan {
      const parsed = parseRequest(JSON.stringify({ id: `req-${++n}-abcd`, from: A, kind: "change", summary: "s", ops: [{ op: "append", path, text }] }));
      if (parsed.error) return { state: "rejected", reason: parsed.error };
      const p = plan(parsed.req as Request, t, { at: T0, holds: {}, tz: "America/New_York" });
      if (p.state === "ok") for (const [k, v] of p.writes) if (v !== null) files[k] = v;
      return p;
    },
  };
}
// A first volume just short of the cap: one more row won't fit.
const full = () => HEAD + row("x".repeat(MAX_BYTES - HEAD.length - 50)) + "\n";

describe("decisions volumes", () => {
  test("volume names sit beside the first", () => {
    expect([volumePath(D, 1), volumePath(D, 2), volumePath("state/decisions-3.md", 1)]).toEqual([D, "state/decisions-2.md", D]);
    expect(volumePath("areas/money/decisions.md", 4)).toBe("areas/money/decisions-4.md");
  });

  test("an append that fits goes to decisions.md as before", () => {
    const w = world({ "state/PENDING.md": PENDING, [D]: HEAD });
    expect(w.append(row("one")).state).toBe("ok");
    expect(w.files[D]).toBe(HEAD + row("one") + "\n");
    expect(w.files["state/decisions-2.md"]).toBeUndefined();
  });

  test("an append past the cap starts volume 2 with the same table, and later ones follow it", () => {
    const w = world({ "state/PENDING.md": PENDING, [D]: full() });
    const before = w.files[D];
    expect(w.append(row("the first of volume 2")).state).toBe("ok");
    expect(w.files[D]).toBe(before); // the full volume is never touched
    const v2 = w.files["state/decisions-2.md"];
    expect(v2.startsWith("# Decisions, volume 2\n\nContinued from decisions.md, which is full.")).toBe(true);
    expect(v2).toContain("| Date | Decision | By | Why |\n|---|---|---|---|\n" + row("the first of volume 2") + "\n");
    // A request that still names decisions.md lands in the newest volume.
    expect(w.append(row("second")).state).toBe("ok");
    expect(w.files["state/decisions-2.md"].endsWith(row("the first of volume 2") + "\n" + row("second") + "\n")).toBe(true);
    expect(w.files[D]).toBe(before);
  });

  test("volume 3 follows a full volume 2", () => {
    const w = world({ "state/PENDING.md": PENDING, [D]: full(), "state/decisions-2.md": full() });
    expect(w.append(row("three")).state).toBe("ok");
    expect(w.files["state/decisions-3.md"]).toContain("Continued from decisions-2.md");
    expect(w.files["state/decisions-3.md"].endsWith(row("three") + "\n")).toBe(true);
  });

  test("volumes stay append-only, and one append still can't exceed the cap", () => {
    const w = world({ "state/PENDING.md": PENDING, [D]: HEAD, "state/decisions-2.md": HEAD });
    const t: Tree = { read: (p) => w.files[p] ?? null, sha: (p) => (p in w.files ? "0".repeat(40) : null), blob: () => null };
    const put = parseRequest(JSON.stringify({ id: "req-put-abcd", from: A, kind: "change", summary: "s", ops: [{ op: "put", path: "state/decisions-2.md", content: "x\n", base: "0".repeat(40) }] }));
    expect(plan(put.req as Request, t, { at: T0, holds: {}, tz: "America/New_York" })).toEqual({ state: "rejected", reason: "state/decisions-2.md: decisions are only ever added to" });
    expect(w.append("y".repeat(MAX_BYTES + 1)).state).toBe("rejected");
  });

  test("decisionsAppend with no first volume leaves the path alone", () => {
    expect(decisionsAppend("areas/farm/decisions.md", "a", () => null)).toEqual({ path: "areas/farm/decisions.md", content: "a\n" });
  });
});

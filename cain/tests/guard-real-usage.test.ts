// Cain 0.20.0: the usage guard reads the week's real usage, from Claude Code's own figure that Cain's
// status line keeps (statusline.ts, plan-usage.ts), and the link decides every "other" Build run
// (guard.ts LINK_DECIDES_BUILDS, hooks/remote-trigger.ts decideWithGuard).
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide as guardDecide, LINK_DECIDES_BUILDS, type Verdict } from "../rootfs/opt/cain/guard.ts";
import { planFraction, planRecord, readPlanUsage } from "../rootfs/opt/cain/plan-usage.ts";
import { keep } from "../rootfs/opt/cain/statusline.ts";
import { BUILD, decideWithGuard } from "../rootfs/opt/cain/hooks/remote-trigger.ts";
import { keeperHolds } from "./link-rig";

const NOW = new Date("2026-11-29T14:00:00Z");
const RESETS = Math.floor(new Date("2026-12-02T09:00:00Z").getTime() / 1000);
const input = (used: unknown, resets: unknown = RESETS) => ({ model: { id: "x" }, rate_limits: { seven_day: { used_percentage: used, resets_at: resets } } });

describe("the status line keeps Claude Code's weekly figure", () => {
  test("a figure in range is kept whole and shown", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const file = join(dir, "plan-usage.json");
    expect(keep(input(41.6), NOW, file)).toBe("Cain, week 42% used");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ used_percentage: 41.6, resets_at: RESETS, at: NOW.toISOString() });
  });
  test("no window, or one out of range, keeps nothing and leaves the file as it was", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const file = join(dir, "plan-usage.json");
    writeFileSync(file, "before");
    for (const bad of [{}, { rate_limits: {} }, input(null), input("40"), input(-1), input(101), input(40, 0), input(40, "soon"), input(Number.NaN)])
      expect(keep(bad, NOW, file)).toBe("Cain");
    expect(readFileSync(file, "utf8")).toBe("before");
    expect(planRecord(input(0), NOW)).not.toBeNull();
    expect(planRecord(input(100), NOW)).not.toBeNull();
  });
});

describe("the reader turns the kept figure into the guard's fraction", () => {
  const rec = (o: object) => JSON.stringify({ used_percentage: 30, resets_at: RESETS, at: NOW.toISOString(), ...o });
  test("a fresh figure is the fraction, dated when it was written", () => {
    expect(planFraction(rec({ at: "2026-11-29T13:00:00Z" }), NOW)).toMatchObject({ fraction: 0.3, at: "2026-11-29T13:00:00.000Z" });
  });
  test("missing, unparsable, out of range or dated ahead: unknown", () => {
    expect(planFraction(null, NOW).fraction).toBeNull();
    expect(planFraction("{", NOW).fraction).toBeNull();
    expect(planFraction("", NOW).fraction).toBeNull();
    expect(planFraction(rec({ used_percentage: 140 }), NOW).fraction).toBeNull();
    expect(planFraction(rec({ at: "not a time" }), NOW).fraction).toBeNull();
    expect(planFraction(rec({ at: "2026-11-29T15:00:00Z" }), NOW).fraction).toBeNull();
  });
  test("a window that reset after the reading: none of the new week is known used", () => {
    const past = Math.floor(new Date("2026-11-29T09:00:00Z").getTime() / 1000);
    expect(planFraction(rec({ used_percentage: 97, resets_at: past, at: "2026-11-29T08:00:00Z" }), NOW)).toMatchObject({ fraction: 0 });
  });
  test("readPlanUsage reads the file it's given, and the guard decides on it", () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-"));
    const file = join(dir, "plan-usage.json");
    expect(readPlanUsage({ dir, file, now: NOW }).fraction).toBeNull();
    writeFileSync(file, rec({ used_percentage: 50 }));
    const p = readPlanUsage({ dir, file, now: NOW });
    expect(p.fraction).toBe(0.5);
    const r = { plan: p, seats: [], floor: 25 };
    expect(guardDecide("other", r, NOW).ok).toBe(true);
    writeFileSync(file, rec({ used_percentage: 80 }));
    expect(guardDecide("other", { ...r, plan: readPlanUsage({ dir, file, now: NOW }) }, NOW)).toMatchObject({ ok: false, floor: "plan" });
    writeFileSync(file, rec({ used_percentage: 10, at: "2026-11-27T13:00:00Z" }));
    expect(guardDecide("other", { ...r, plan: readPlanUsage({ dir, file, now: NOW }) }, NOW)).toMatchObject({ ok: false, floor: "plan" });   // over a day old
  });
});

describe("the link decides every ordinary Build run", () => {
  const holds = keeperHolds({ P9: { holder: "cain", branches: ["claude/x"] } });
  const call = (label: string) => ({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: `Branch: claude/x\nLabel: ${label}\nDo it.` } } });
  const env = { stop: { stopped: false, at: null } };
  const passes: Verdict = { ok: true };
  test("the switch is on", () => expect(LINK_DECIDES_BUILDS).toBe(true));
  test("the hook's own pass never starts an ordinary run: the link is asked first", async () => {
    let asked = 0;
    const why = await decideWithGuard(call("other"), holds, env, () => passes, async () => { asked++; return { logged: true, why: "the plan has 10% of the week's allowance left, below the 25% reserve floor" }; });
    expect(asked).toBe(1);
    expect(why).toContain("Held by the usage guard");
    expect(why).toContain("10% of the week's allowance left");
  });
  test("the link's pass starts it", async () => {
    expect(await decideWithGuard(call("other"), holds, env, () => ({ ok: false, floor: "plan", why: "stale" }), async () => ({ logged: false, passes: true }))).toBe("");
  });
  test("the link unreachable: held, saying the hold isn't logged", async () => {
    const why = await decideWithGuard(call("other"), holds, env, () => passes, async () => ({ logged: false }));
    expect(why).toContain("Held by the usage guard");
    expect(why).toContain("The hold could not be logged");
  });
  test("core work never asks the link", async () => {
    let asked = 0;
    expect(await decideWithGuard(call("core"), holds, env, () => passes, async () => { asked++; return { logged: true }; })).toBe("");
    expect(asked).toBe(0);
  });
});

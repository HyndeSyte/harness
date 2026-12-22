// Cain 0.30.4: the reserve floor is what holds ordinary work, proven on the real admission path with a
// busy day already counted. Ten or more starts are recorded in the last 24 hours (other-cap.ts, the file
// the link and the review runner share); then each Build goes through the Build hook (decideWithGuard), over
// the link's port (POST /guard-hold), to the link's guard reading real files, and each review through the
// review runner's own admission (admitAndQueue). No stubbed decision anywhere: if the floor check left the
// admission path, the "held" cases below would start.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide as guardDecide, guard, postHold } from "../rootfs/opt/cain/guard.ts";
import { readPlanUsage } from "../rootfs/opt/cain/plan-usage.ts";
import { countStarts, recordStart } from "../rootfs/opt/cain/other-cap.ts";
import { BUILD, decideWithGuard } from "../rootfs/opt/cain/hooks/remote-trigger.ts";
import { DEFAULTS, Runner, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import type { Brief } from "../rootfs/opt/cain/review/core.ts";
import { linkRoutes } from "../rootfs/opt/cain/link/http.ts";
import { keeperHolds, rig } from "./link-rig";

const ME = process.getuid!();
const URGENT = ["core", "commitment", "necessary-fix"] as const;
const sec = (d: Date) => Math.floor(d.getTime() / 1000);

function world() {
  const dir = mkdtempSync(join(tmpdir(), "floor-"));
  const home = join(dir, "cain"), linkDir = join(dir, "link");
  mkdirSync(home); mkdirSync(linkDir, { mode: 0o700 });
  const plan = join(home, "plan-usage.json"), capFile = join(linkDir, "other-starts.json");
  const settings = join(dir, "settings.json"), spend = join(dir, "spend.json"), log = join(dir, "guard.log");
  writeFileSync(settings, JSON.stringify({ format: 1, written_at: new Date().toISOString(), round_cap: 3, reserve_percent: 25,
    caps: { gemini: 10, perplexity: 4, claude: 30, openaiRuns: 200 }, review_limit: 1.5 }));
  writeFileSync(spend, "{}");
  writeFileSync(log, "");
  const reader = () => readPlanUsage({ dir: join(home, ".claude", "projects"), file: plan, uid: ME, now: new Date() });
  const o = { settingsFile: settings, spendFile: spend, tz: "America/New_York", plan: reader };
  const r = rig({ holds: keeperHolds({}) });
  Object.assign((r.link as any).d, {
    guardHold: (label: any, what: string) => guard(label, what, { ...o, now: new Date() }),
    recordStart: (label: string, what: string) => recordStart(capFile, "build", label, what),
    startCounts: () => countStarts(capFile),
    holdLog: (l: string) => { writeFileSync(log, readFileSync(log, "utf8") + l); },
  });
  const routes = linkRoutes({ link: r.link, toHarness: async () => true });
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
    if (req.headers.get("x-harness-key") !== "cain-key") return new Response("{}", { status: 403 });
    return routes(req, new URL(req.url), "cain", await req.text());
  } });
  const post = (l: any, w: string) => postHold(l, w, { url: `http://127.0.0.1:${server.port}`, key: "cain-key", kind: "build" });
  const holds = keeperHolds({ P9: { holder: "cain", branches: ["claude/x"], job: "a" } });
  const env = { stop: { stopped: false, at: null } };
  // The hook's own reading, from the same files: it only words a refusal; the link decides ordinary runs.
  const own = (label: any) => guardDecide(label, { plan: reader(), seats: [], floor: 25 }, new Date());
  let n = 0;
  const build = (label: string) => {
    n++;
    r.later(61_000);                                     // a minute apart on the link's clock: under its flood bound
    return decideWithGuard({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD,
      body: { text: `Branch: claude/x\nLabel: ${label}\nTitle: job ${n}\nDo it.` } } }, holds, env, own, post);
  };
  const q = join(dir, "q");
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: q, spendFile: spend, healthFile: join(dir, "health.json"), termsFile: join(dir, "terms.txt"),
    recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"), roundsFile: join(dir, "rounds.json"), roundCap: 3,
    settingsFile: settings, guardLog: log, otherStartsFile: capFile };
  writeFileSync(cfg.termsFile, "# terms\nAcme Corp\n");
  const runner = new Runner(cfg, { seats: {}, now: () => new Date(), log: () => {}, plan: reader });
  let pr = 100;
  const review = (label: Brief["label"]) => {
    pr++;
    return runner.admitAndQueue({ id: `rv-${pr}`, topic: "A change", question: "Is this sound?", body: "Keep it small.",
      needs_facts: false, consequential: false, seats: ["gemini"], pr: `https://github.com/HyndeSyte/harness/pull/${pr}`, label });
  };
  const usedPlan = (pct: number) => {
    const now = new Date();
    writeFileSync(plan, JSON.stringify({ used_percentage: pct, resets_at: sec(new Date(now.getTime() + 3 * 86_400_000)), at: now.toISOString() }));
  };
  const month = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" }).slice(0, 7);
  const seatSpend = (usd: number) => writeFileSync(spend, JSON.stringify({ [month()]: { gemini: { usd } } }));
  return { capFile, log, plan, build, review, usedPlan, seatSpend, stop: () => server.stop(true) };
}

describe("a busy day: the floor alone holds ordinary work, on the real admission path", () => {
  test.skipIf(process.platform === "win32")("with 10 or more starts in the last 24 hours, other work goes above the floor and is held below it; urgent work always goes", async () => {
    const w = world();
    try {
      // A busy day already on record: twelve ordinary starts and two urgent, all in the last 24 hours.
      for (let i = 0; i < 12; i++) expect(recordStart(w.capFile, i % 2 ? "build" : "review", "other", `earlier ${i}`).ok).toBe(true);
      for (const l of ["core", "necessary-fix"]) expect(recordStart(w.capFile, "build", l, `earlier ${l}`).ok).toBe(true);
      expect(countStarts(w.capFile)).toMatchObject({ other: 12, urgent: 2 });

      // Plan and every seat above the floor: ordinary Builds and reviews are admitted, and counted.
      w.usedPlan(40);
      w.seatSpend(2);                                      // Gemini 80% of its cap left
      expect(await w.build("other")).toBe("");
      expect(w.review("other")).toBeNull();
      expect(countStarts(w.capFile)).toMatchObject({ other: 14 });
      expect(readFileSync(w.log, "utf8")).toBe("");

      // The three cases the floor holds ordinary work in.
      const cases: [string, () => void, string][] = [
        ["the plan below the floor", () => { w.usedPlan(80); w.seatSpend(2); }, "below the 25% reserve floor"],
        ["the plan unknown", () => { rmSync(w.plan, { force: true }); w.seatSpend(2); }, "unknown"],
        ["one review seat below its floor", () => { w.usedPlan(10); w.seatSpend(9.5); }, "Gemini has 5% of its monthly cap left"],
      ];
      for (const [name, set, says] of cases) {
        set();
        const before = countStarts(w.capFile) as { other: number; urgent: number };
        const b = await w.build("other");
        expect(b, name).toContain("Held by the usage guard");
        if (name !== "the plan unknown") expect(b, name).toContain(says);
        const rv = w.review("other");
        expect(rv, name).toContain("held by the usage guard");
        expect(rv, name).toContain(says);
        // Held work is not counted as a start.
        expect(countStarts(w.capFile), name).toMatchObject({ other: before.other });
        // Core, commitment and necessary-fix work is admitted in the same state, Builds and reviews alike.
        for (const l of URGENT) {
          expect(await w.build(l), `${name}: ${l} Build`).toBe("");
          expect(w.review(l), `${name}: ${l} review`).toBeNull();
        }
        expect(countStarts(w.capFile), name).toMatchObject({ other: before.other, urgent: before.urgent + 6 });
      }
      // Each ordinary refusal is on the guard's log.
      expect(readFileSync(w.log, "utf8").trim().split("\n").length).toBeGreaterThanOrEqual(3);

      // Back above the floor with the busiest day yet on record: ordinary work goes again.
      w.usedPlan(40);
      w.seatSpend(2);
      expect((countStarts(w.capFile) as { other: number }).other).toBeGreaterThanOrEqual(10);
      expect(await w.build("other")).toBe("");
      expect(w.review("other")).toBeNull();
    } finally { w.stop(); }
  }, 30_000);
});

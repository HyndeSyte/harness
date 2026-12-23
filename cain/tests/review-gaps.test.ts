// The review runner's gaps that made a review wrong or incomplete.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SeatError, classifyHttp, estimate, fixFor, outbound, parseBrief, prompt, resultJson, reviewedLine, sayLine, showsDiff, type Brief, type Review } from "../rootfs/opt/cain/review/core.ts";
import { diffBody } from "../rootfs/opt/cain/review/diff.ts";
import { DEFAULTS, GEMINI_OUT, Runner, loadReview, maxOutFor, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { countedRounds, readRounds } from "../rootfs/opt/cain/review/rounds.ts";
import { postJson, type SeatFn, type SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";

const plan = (id: string, change: string, over: Partial<Brief> = {}): Brief => ({ id, topic: "A change", question: "Is this sound?", body: "The plan.",
  needs_facts: false, consequential: false, seats: ["gemini"], change, label: "core", ...over });

function rig(say: (n: number) => string[] | Error = () => [], claude?: SeatFn) {
  const dir = mkdtempSync(join(tmpdir(), "gaps-"));
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record"), relayFile: join(dir, "relay"), roundsFile: join(dir, "rounds.json") };
  writeFileSync(cfg.termsFile, "Acme Corp\n");
  const calls: SeatInput[] = [];
  let clock = Date.parse("2026-12-20T15:00:00Z");
  const gemini: SeatFn = async (i) => {
    calls.push(i);
    const s = say(calls.length);
    if (s instanceof Error) throw s;
    return { verdict: "approve", findings: s.map((problem, k) => ({ rank: k + 1, problem, fix: "fix it" })), model: "m", cost_usd: 0.01 };
  };
  const runner = new Runner(cfg, { seats: { gemini, ...(claude ? { claude } : {}) }, now: () => new Date(clock), rand: () => 0.5, log: () => {} });
  return { cfg, runner, calls, later: (ms: number) => { clock += ms; }, get: (id: string) => loadReview(cfg.queueDir, id)!,
    go: async (b: Brief) => { const why = runner.admitAndQueue(b); await runner.tick(); clock += 60_000; return why; } };
}

test("a fix-only round gets the findings of the newest answered round counted for the change, whichever linked key it is under; a clean one leaves none", async () => {
  const t = rig((n) => [["the first's"], [], ["the third's"]][n - 1] ?? []);
  t.cfg.roundCap = 9;
  for (const b of [plan("c-1", "one"), plan("c-2", "two", { supersedes: "one" }), plan("c-3", "three", { supersedes: "two" }), plan("c-4", "one")]) expect(await t.go(b)).toBeNull();
  expect(["c-2", "c-3", "c-4"].map((id) => t.get(id).earlier)).toEqual([["Gemini: the first's"], [], [expect.stringContaining("the third's")]]);
  t.runner.admitAndQueue(plan("c-5", "one"));
  writeFileSync(t.cfg.termsFile, "Acme Corp\nGlobex\n");   // the recheck before sending finds the same source
  await t.runner.tick();
  expect(t.get("c-5").status).toBe("done");
  const many = rig(() => [...Array(35).fill("FOLLOW-UP: small"), "SERIOUS: late"]);      // more than fit: the serious ones go first
  await many.go(plan("c-6", "many")); await many.go(plan("c-7", "many")); await many.go(plan("c-8", "many"));
  expect([many.get("c-8").earlier!.length, many.get("c-8").earlier![0]]).toEqual([30, "Gemini [serious]: late"]);
});

test("no round goes in while any earlier one is still running, one seat done or not; a clean answer lets it go", async () => {
  let down = true;
  const t = rig(undefined, async () => { if (down) throw new SeatError("timeout", "x"); return { verdict: "approve", findings: [], model: "c", cost_usd: 0.01 }; });
  expect(await t.go(plan("n-1", "slow", { seats: ["gemini", "claude"] }))).toBeNull();
  expect(t.get("n-1").seats.map((s) => s.state)).toEqual(["done", "queued"]);   // Claude is tried again in a minute
  expect(t.runner.admitAndQueue(plan("n-2", "slow"))).toContain("(n-1) is still running");
  expect(countedRounds(readRounds(t.cfg.roundsFile!)!, "slow").length).toBe(1);
  down = false;
  t.later(3_600_000);
  await t.runner.tick();
  expect(await t.go(plan("n-3", "slow"))).toBeNull();
  expect(prompt(t.calls[1].brief, "reviewer").user).toContain("(none: the last round that answered left no findings)");
  t.runner.admitAndQueue(plan("n-4", "slow"));
  t.runner.cfg.roundCap = 9;
  expect(t.runner.admitAndQueue(plan("n-5", "slow"))).toContain("(n-4) is still running");   // though two before it answered
});

test("after only lost rounds the whole change has to be sent, said by the brief, and it is full: no serious count, no hold", async () => {
  const t = rig((n) => (n === 1 ? new SeatError("refused", "x") : ["it loses a record"]));
  t.cfg.roundCap = 2;
  await t.go(plan("l-1", "lost"));
  expect(readRounds(t.cfg.roundsFile!)!.changes.lost.rounds[0].state).toBe("lost");
  expect(t.runner.admitAndQueue(plan("l-2", "lost"))).toContain("send the whole change, not only the fixes, with round_kind full");
  expect(await t.go(plan("l-2", "lost", { round_kind: "full" }))).toBeNull();
  expect(t.calls.at(-1)!.brief.round_kind).toBeUndefined();
  const res = JSON.parse(resultJson(t.get("l-2"))), c = readRounds(t.cfg.roundsFile!)!.changes.lost;
  expect([res.round, res.round_kind, res.serious_left, t.get("l-2").unread, c.rounds[1].kind, c.decision]).toEqual([2, "full", undefined, true, "full", undefined]);
});

test("the startup sweep leaves a readable answered round with no findings array alone: it reads as clean", async () => {
  const t = rig(() => []);
  await t.go(plan("w-1", "sweep"));
  edit({ seats: [{ key: "gemini", seat: "gemini", state: "done", verdict: "approve" }] })(join(t.cfg.queueDir, "w-1.json"));
  const rounds = readRounds(t.cfg.roundsFile!)!;
  Object.assign(rounds.changes.sweep.rounds[0], { state: "started", done: false });   // stopped before it was settled
  writeFileSync(t.cfg.roundsFile!, JSON.stringify(rounds));
  const next = new Runner(t.cfg, { seats: {}, now: () => new Date("2026-12-20T16:00:00Z"), log: () => {} });
  next.recoverLost();
  expect(readRounds(t.cfg.roundsFile!)!.changes.sweep.rounds[0].state).toBe("started");
  expect(next.admitAndQueue(plan("w-2", "sweep"))).toBeNull();
  expect(t.get("w-2").earlier).toEqual([]);
});

test("two reviews near a seat's monthly cap never pass it together: the second waits on what the first's call may cost", async () => {
  const t = rig();
  const est = estimate("gemini", DEFAULTS.models.gemini, outbound(plan("k-1", "cap-a")), GEMINI_OUT, "2026-12-20");
  t.runner.cfg.caps = { ...t.runner.cfg.caps, gemini: est * 1.5 };
  t.runner.admitAndQueue(plan("k-1", "cap-a")); t.runner.admitAndQueue(plan("k-2", "cap-b"));
  const [a, b] = [t.get("k-1"), t.get("k-2")];
  await Promise.all([t.runner.advance(a), t.runner.advance(b)]);
  expect([t.calls.length, a.seats[0].state, b.seats[0].error?.kind, t.runner["flying"].get("gemini")]).toEqual([1, "done", "cap", 0]);
});

test("earlier findings from a superseded change are masked, blanked and blocked exactly like the change's own", async () => {
  const at = String.fromCharCode(64);
  for (const f of [`Mail ana${at}example.com about 0.123456.`, `Mail ana${at}corp.net.`, `Mail a.b${at}example.com.`]) {
    const got: unknown[] = [];
    for (const [k1, k2, over] of [["own", "own", {}], ["old", "new", { supersedes: "old" }]] as const) {
      const t = rig(() => [f]);
      await t.go(plan("x-1", k1));
      expect(t.runner.admitAndQueue(plan("x-2", k2, over))).toBeNull();
      got.push([t.get("x-2").earlier, t.get("x-2").earlier_held]);
    }
    expect(got[1]).toEqual(got[0]);
    expect(JSON.stringify(got[0])).toContain(f.includes("ana@example") ? "[email]" : "an email address");
  }
});

// Every state the round before can be in, against what the next one is allowed and given. Round 1 found A; round 2 is in
// the state named. "wait": nothing goes in yet. "whole": only a brief of the whole change, handed no findings. Else a
// fix-only round goes in, handed those findings, and a full one is refused.
type Say = string[] | Error | "reject";
const DOWN = new SeatError("refused", "x"), RETRY = new SeatError("timeout", "x");
const damage = (text: string | null) => (f: string) => (text === null ? rmSync(f) : writeFileSync(f, text));
const edit = (over: object) => (f: string) => writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), ...over }));
const STATES: [string, { gemini?: Say; claude?: Say; body?: string; first?: (f: string) => void; hurt?: (f: string) => void; restart?: boolean }, "wait" | "whole" | string[]][] = [
  ["queued", {}, "wait"],
  ["running, no seat answered", { gemini: RETRY }, "wait"],
  ["running, one seat answered", { gemini: ["B"], claude: RETRY }, "wait"],
  ["answered with findings", { gemini: ["B"] }, ["Gemini: B"]],
  ["answered clean", { gemini: [] }, []],
  ["answered by one seat, with findings", { gemini: ["B"], claude: DOWN }, ["Gemini: B"]],
  ["answered by one seat, clean", { gemini: [], claude: DOWN }, []],
  ["clean from one seat, findings from the other", { gemini: [], claude: ["C"] }, ["Claude: C"]],
  ["not approved, nothing named: it clears nothing", { gemini: "reject" }, ["Gemini: A"]],
  ["not approved, nothing named, and the round before it damaged", { gemini: "reject", first: damage("{") }, "whole"],
  ["lost: no seat answered", { gemini: DOWN }, ["Gemini: A"]],
  ["lost, and its file damaged since", { gemini: DOWN, hurt: damage("{") }, ["Gemini: A"]],
  ["blocked for privacy: it never counts", { gemini: ["B"], body: "Acme Corp" }, ["Gemini: A"]],
  ["damaged before it was settled", { hurt: damage("{") }, "whole"],
  ["damaged before it was settled, then a restart", { hurt: damage("{"), restart: true }, "whole"],
  ["missing before it was settled, then a restart", { hurt: damage(null), restart: true }, "whole"],
  ["damaged after it answered", { gemini: ["B"], hurt: damage("{") }, "whole"],
  ["damaged after it answered, then a restart", { gemini: [], hurt: damage("{"), restart: true }, "whole"],
  ["missing after it answered", { gemini: ["B"], hurt: damage(null) }, "whole"],
  ["readable, its seats gone", { gemini: ["B"], hurt: edit({ seats: undefined }) }, "whole"],
  ["readable, its findings gone: none", { gemini: ["B"], hurt: edit({ seats: [{ seat: "gemini", state: "done", verdict: "approve" }] }) }, []],
  ["another round's record in its place", { gemini: ["B"], hurt: edit({ id: "st-9" }) }, "whole"],
  ["kept as started, its queue file not written yet", { hurt: damage(null) }, "wait"],
  ["wrong key, answered", { gemini: ["B"], hurt: edit({ change: "other" }) }, "whole"],
  ["wrong key, before it was settled, then a restart", { hurt: edit({ change: "other" }), restart: true }, "whole"],
];
for (const alone of [false, true]) test(`the round before, in every state, against what the next is allowed and given${alone ? ", with no older round" : ""}`, async () => {
  for (const [name, s, want] of STATES) {
    let now: { gemini?: Say; claude?: Say } = { gemini: ["A"] };
    const seat = (k: "gemini" | "claude"): SeatFn => async () => {
      const a = now[k]!;
      if (a instanceof Error) throw a;
      return { verdict: a === "reject" ? "reject" : "approve", findings: a === "reject" ? [] : a.map((problem, i) => ({ rank: i + 1, problem, fix: "f" })), model: "m", cost_usd: 0.01 };
    };
    const t = rig(undefined, s.claude ? seat("claude") : undefined);
    t.runner["deps"].seats.gemini = seat("gemini");
    if (!alone) expect(await t.go(plan("st-1", "states"))).toBeNull();
    now = s;
    const b = plan("st-2", "states", { ...(s.claude ? { seats: ["gemini", "claude"] } : {}), ...(s.body ? { body: s.body } : {}) });
    expect(t.runner.admitAndQueue(b)).toBeNull();
    if (s.gemini) await t.runner.tick();
    if (!alone) s.first?.(join(t.cfg.queueDir, "st-1.json"));
    s.hurt?.(join(t.cfg.queueDir, "st-2.json"));
    const next = s.restart ? new Runner(t.cfg, { seats: {}, now: () => new Date("2026-12-20T16:00:00Z"), log: () => {} }) : t.runner;
    if (s.restart) next.recoverLost();
    const fixes = next.admitAndQueue(plan("st-3", "states")), full = fixes === null ? null : next.admitAndQueue(plan("st-3", "states", { round_kind: "full" }));
    const got = fixes?.includes("still running") && full?.includes("still running") ? "wait" : fixes?.includes("send the whole change") && full === null && t.get("st-3").unread ? "whole" : fixes ?? t.get("st-3").earlier ?? "first";
    // With no older round: after a lost one nothing was read, a blocked one leaves this the first, one that named nothing leaves no source.
    const only = alone && s.gemini === "reject" ? "whole" : !alone || !Array.isArray(want) || !want.includes("Gemini: A") ? want : s.body ? "first" : "whole";
    const plain = Array.isArray(got) ? got.map((x) => x.replace(" [serious]", "")) : got;
    expect([name, plain]).toEqual([name, only]);
    if (only === "whole") expect(t.get("st-3").earlier).toBeUndefined();
    if (Array.isArray(plain)) expect(next.admitAndQueue(plan("st-4", "states", { round_kind: "full" }))).toContain("refused");
  }
});

test("seats going side by side never pass the review's limit together: one waits, and goes at what the other cost", async () => {
  let out = 0, most = 0;
  const t = rig(undefined, async () => { most = Math.max(most, ++out); await Bun.sleep(5); out--; return { verdict: "approve", findings: [], model: "c", cost_usd: 0.01 }; });
  const g = t.runner["deps"].seats.gemini!;
  t.runner["deps"].seats.gemini = async (i) => { most = Math.max(most, ++out); await Bun.sleep(5); out--; return g(i); };
  const b = plan("m-1", "money", { seats: ["gemini", "claude"] });
  const [eg, ec] = [estimate("gemini", DEFAULTS.models.gemini, outbound(b), GEMINI_OUT, "2026-12-20"), estimate("claude", DEFAULTS.models.claude, outbound(b), DEFAULTS.maxOut.claude, "2026-12-20")];
  expect(estimate("claude", DEFAULTS.models.claude, outbound(b, { earlier: ["x".repeat(9_000)] }), 1, "2026-12-20")).toBeGreaterThan(estimate("claude", DEFAULTS.models.claude, outbound(b), 1, "2026-12-20"));
  for (const [limit, together] of [[eg + ec + 0.001, 2], [Math.max(eg, ec) + 0.02, 1]]) {
    t.runner.cfg.reviewLimit = limit; most = 0;
    await t.go({ ...b, id: `m-${together}`, change: `money-${together}` });
    expect([most, t.get(`m-${together}`).seats.map((s) => s.state)]).toEqual([together, ["done", "done"]]);
  }
});

test("a pull request's brief without a diff is refused; a change of only documents has one to give", () => {
  const pr = (body: string) => parseBrief(JSON.stringify({ ...plan("p-1", ""), change: undefined, pr: "https://github.com/HyndeSyte/harness/pull/60", body }));
  expect(pr("It moves a file.").error).toContain("no diff");
  const doc = diffBody("diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n+The rule.\n", "Acme Corp\n");
  expect(pr(doc).brief?.body).toContain("+The rule.");
  expect(["@@ -1,3 +1,3 @@ f()\n a\n\n-b", "diff --git a/x b/y\nsimilarity index 100%\nrename from x", "- a list\n+ of points", "@@ -1 +1 @@\n only context",
    "diff --git a/x b/x\nindex 1..2 100644", "diff --git a/x b/x\nnew file mode 100644\nindex 0..2"].map(showsDiff)).toEqual([true, true, false, false, false, false]);
});

test("a usage limit is its own kind and says when it is back", async () => {
  const LIMIT = "You have reached your specified API usage limits. You will regain access on 2026-12-01 at 00:00 UTC.";
  expect([[400, LIMIT], [429, "exceeded its monthly spending cap"], [429, "over your usage limit, retry in 20 seconds"], [400, "credit balance is too low"], [400, "max_tokens is over the limit"]]
    .map(([s, m]) => classifyHttp(s as number, m as string))).toEqual(["limit", "limit", "quota", "credit", "refused"]);
  const e = await postJson(async () => new Response(JSON.stringify({ error: { message: `${LIMIT} (org Initech)` } }), { status: 400 }), "http://x", {}, {}, new AbortController().signal, []).catch((x) => x);
  expect(e.message).toBe("HTTP 400: the usage limit set on this API account is reached, back on 2026-12-01 at 00:00 UTC");
  expect(fixFor("claude", e.kind, e.message)).toContain("Claude API account is reached, back on 2026-12-01 at 00:00 UTC; to have it sooner");
  const t = rig(() => e);
  await t.go(plan("u-1", "usage"));
  expect([t.calls.length, t.runner.health().gemini.kind]).toEqual([1, "limit"]);
  // Only the provider's own code or message says it: a limit echoed from the brief is not one.
  const echo = (body: string) => postJson(async () => new Response(body, { status: 400 }), "http://x", {}, {}, new AbortController().signal, []).catch((x) => x.kind);
  expect([await echo(JSON.stringify({ error: { message: "bad field", input: "the monthly limit is reached" } })), await echo("bad: the monthly limit is reached"),
    classifyHttp(400, "x monthly limit", "bad field")]).toEqual(["refused", "refused", "refused"]);
});

test("a stand-in's stopped-by note comes from the seat it stands in for, by seat, whatever its key", () => {
  const r = { status: "done", seats: [{ key: "g-1", seat: "gemini", state: "blocked", error: { kind: "cap" } },
    { key: "c-1", seat: "claude", stands_in_for: "gemini", state: "done", verdict: "approve" }] } as unknown as Review;
  expect(reviewedLine(r)).toBe("Reviewed: Claude standing in for Gemini (stopped by a cost limit), approve (not independent).");
});

test("Gemini stopped by the per-review limit at the room it really gets: the Reviewed line says why Claude stood in", async () => {
  const t = rig(undefined, async () => ({ verdict: "approve", findings: [], model: "c", cost_usd: 0.01 }));
  const b = plan("s-1", "cost"), est = (out: number) => estimate("gemini", DEFAULTS.models.gemini, outbound(b), out, "2026-12-20");
  t.runner.admitAndQueue(b);
  const r = t.get("s-1"); r.cost_usd = t.runner.cfg.reviewLimit - (est(8_192) + est(GEMINI_OUT)) / 2; saveReview(t.cfg.queueDir, r);
  const cap = t.runner.capCheck.bind(t.runner);
  t.runner.capCheck = (s, ...rest) => (s === "claude" ? null : cap(s, ...rest));
  await t.runner.tick();
  expect(t.calls.length).toBe(0);
  expect(maxOutFor({ maxOut: { ...DEFAULTS.maxOut, gemini: 65_536 } }, "gemini")).toBe(65_536);
  expect(sayLine(t.get("s-1"))).toBe("Reviewed: Claude standing in for Gemini (stopped by a cost limit), approve (not independent).");
});

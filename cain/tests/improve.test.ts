// The daily problem-finder and scoreboard (Cain 0.20.0, rootfs/opt/cain/improve/): every signal on
// fixtures, the privacy redaction, filing once (and again when a closed cause comes back), the path for a
// fix that loosens a limit, the cost bound, the once-a-day guard, the Stop, an answer out of shape filing
// nothing, and relay lines that never carry model text. GitHub and the Claude seat are stubbed: nothing
// here reaches the network.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  askToLanded, failedChecks, inWindow, intakeDay, names, nextItemId, parseIntake, parseLog, parsePending, passes, redact, redoBuilds,
  reviewRounds, spendIn, stuckItems, waitsYet, weekOf, windowPulls, PRIVATE, type Pull, type Run,
} from "../rootfs/opt/cain/improve/signals.ts";
import { CLASSIFY_SCHEMA, RANK_SCHEMA, callOnce, claudeCall, estimateUsd, validateClassify, validateRank, type CallInput, type CallOutput } from "../rootfs/opt/cain/improve/rank.ts";
import { GitHub } from "../rootfs/opt/cain/improve/github.ts";
import { MAX_BOARD_BYTES, plain, renderBoard, rollWeeks, type WeekRow } from "../rootfs/opt/cain/improve/scoreboard.ts";
import { FAIL, Improver, RELAY, blobShaOf, decide, itemState, type ImproveConfig } from "../rootfs/opt/cain/improve/main.ts";
import { configFromEnv, improveConfigFromEnv } from "../rootfs/opt/cain/review/config.ts";

const EM = String.fromCharCode(0x2014);
const MARK = "SECRET-MODEL-TEXT";
const TERMS = "# private terms\nPat\nAcme Corp\n";
const NOW = new Date("2026-11-29T09:00:00Z");            // 04:00 in New York: after the 03:30 run time
const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const sha = (c: string) => c.repeat(40);

const PENDING = (extra = "", done = "| P09 Closed thing: shipped | Nov 20 |") => `# Pending

Intro text.

## Open

| ID | Item | Who | Next step | Waits for | Done when | Since |
|---|---|---|---|---|---|---|
| P10 | Old build thing | Build | do it | | done | Nov 1 |
| P11 | Waits on a date | Cain | wait | after Dec 20 | done | Nov 1 |
| P12 | Blocked on another | Build | x | P10 | done | Nov 1 |
| P13 | Fresh item | Cain | x | | done | Nov 28 |
| P14 | His own | Dane | x | | | Nov 1 |
| P15 | Many builds | **Build** | x | | | Nov 20 |
${extra}
## Done

| Item | Date |
|---|---|
${done}
`;
const INTAKE = `# Intake

| Date | Channel | His words | Where it went |
|---|---|---|---|
| Nov 20 | chat | "too old" | x |
| Dec 30 | chat | "last year" | x |
| Nov 27 | phone, 9 AM | "why is this still stuck?" | x |
| Nov 28 | phone | "Yes" | x |
| Nov 29 | phone | "tell Pat it's done" | x |
`;
const LOG = [
  `${sec("2026-11-29T07:00:00Z")}\tP13: noted (request cain-2026-11-29-0700-p13-note, from cain)`,
  `${sec("2026-11-28T03:00:00Z")}\tMany builds third Build running (request cain-2026-11-28-p15-run3, from cain)`,
  `${sec("2026-11-27T03:00:00Z")}\tP15 reopened after the fix didn't hold (request cain-x, from cain)`,
  `${sec("2026-11-26T03:00:00Z")}\tP15 Build running (request cain-2026-11-26-p15-run2, from cain)`,
  `${sec("2026-11-25T03:00:00Z")}\tP15: Build running (request cain-2026-11-25-p15-run, from cain)`,
  `${sec("2026-11-24T03:00:00Z")}\tP10 waits (request cain-y, from cain)`,
].join("\n") + "\n";

const pull = (o: Partial<Pull> & { number: number }): any => ({
  number: o.number, title: o.title ?? `Change ${o.number}`, body: o.body ?? "What changed.", created_at: o.created_at ?? "2026-11-27T10:00:00Z",
  merged_at: o.merged_at ?? null, closed_at: o.merged_at ?? null, state: o.state ?? (o.merged_at ? "closed" : "open"), updated_at: o.updated_at ?? "2026-11-29T01:00:00Z",
  head: { sha: o.head_sha ?? sha("a"), ref: o.head_ref ?? "claude/a" }, user: { type: o.bot ? "Bot" : "User" },
});
const PULLS = [
  pull({ number: 1, merged_at: "2026-11-28T10:00:00Z", created_at: "2026-11-27T10:00:00Z", head_sha: sha("a"), head_ref: "claude/a", title: "Cain 0.20.1: the guard reads the plan" }),
  pull({ number: 2, merged_at: "2026-11-20T10:00:00Z", created_at: "2026-11-19T10:00:00Z", head_sha: sha("b"), head_ref: "claude/b", updated_at: "2026-11-20T10:00:00Z" }),
  pull({ number: 3, created_at: "2026-11-28T10:00:00Z", head_sha: sha("c"), head_ref: "claude/c" }),
  pull({ number: 4, created_at: "2026-11-28T10:00:00Z", head_sha: sha("d"), head_ref: "dependabot/x", bot: true }),
];
const RUNS = [
  { id: 11, name: "tests", head_sha: sha("a"), head_branch: "claude/a", created_at: "2026-11-27T11:00:00Z", conclusion: "failure", event: "pull_request" },
  { id: 12, name: "pr", head_sha: sha("a"), head_branch: "claude/a", created_at: "2026-11-27T11:00:00Z", conclusion: "failure", event: "pull_request_target" },
  { id: 13, name: "tests", head_sha: sha("c"), head_branch: "claude/c", created_at: "2026-11-28T11:00:00Z", conclusion: "failure", event: "pull_request" },
  { id: 14, name: "pr", head_sha: sha("d"), head_branch: "dependabot/x", created_at: "2026-11-28T11:00:00Z", conclusion: "failure", event: "pull_request_target" },
];
const CHECKS: Record<string, any[]> = {
  [sha("a")]: [{ name: "secrets", conclusion: "failure", status: "completed" }, { name: "bun", conclusion: "success", status: "completed" }, { name: "pr", conclusion: "failure", status: "completed" }],
  [sha("c")]: [{ name: "secrets", conclusion: "failure", status: "completed" }],
};
const COMMITS: Record<string, any[]> = {
  "1": [
    { sha: sha("1"), commit: { committer: { date: "2026-11-27T10:00:00Z" }, message: "Cain 0.20.1: first" } },
    { sha: sha("2"), commit: { committer: { date: "2026-11-27T15:00:00Z" }, message: "Round 1 fixes" } },
    { sha: sha("3"), commit: { committer: { date: "2026-11-28T08:00:00Z" }, message: "Merge remote-tracking branch 'origin/main' into claude/a" } },
  ],
};
function ghFetch(seen: string[] = [], over: (url: string) => Response | null = () => null) {
  return async (url: string): Promise<Response> => {
    seen.push(url);
    const o = over(url);
    if (o) return o;
    const json = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { "x-ratelimit-remaining": "50" } });
    if (url.includes("/pulls?")) return json(PULLS);
    if (url.includes("/actions/runs?")) return json({ workflow_runs: RUNS });
    let m = /\/commits\/([0-9a-f]{40})\/check-runs/.exec(url);
    if (m) return json({ check_runs: CHECKS[m[1]] ?? [] });
    m = /\/pulls\/(\d+)\/commits/.exec(url);
    if (m) return json(COMMITS[m[1]] ?? []);
    return new Response("{}", { status: 404 });
  };
}
const ROUNDS = {
  format: 1, changes: {
    "pr-1": { pr: "https://github.com/HyndeSyte/harness/pull/1", rounds: [
      { id: "r1", at: "2026-11-27T12:00:00Z", kind: "full", state: "answered", done: true },
      { id: "r2", at: "2026-11-27T14:00:00Z", kind: "fixes", state: "answered", done: true },
      { id: "r3", at: "2026-11-27T16:00:00Z", kind: "fixes", state: "answered", done: true }] },
    "pr-3": { pr: "https://github.com/HyndeSyte/harness/pull/3", rounds: [
      { id: "r4", at: "2026-11-28T12:00:00Z", kind: "full", state: "answered", done: true },
      { id: "r5", at: "2026-11-28T13:00:00Z", kind: "fixes", state: "answered", done: true },
      { id: "r6", at: "2026-11-28T14:00:00Z", kind: "fixes", state: "answered", done: true }],
      decision: { id: "pr-3#3", key: "pr-3", round: 3, serious: 1, topic: "t", finding: "f", item: null, pr: null, state: "owed", at: "2026-11-28T15:00:00Z" } },
    "old": { rounds: [{ id: "r0", at: "2026-10-01T12:00:00Z", kind: "full", state: "answered", done: true }] },
  },
};

const CLASSIFY_OK = { messages: [{ n: 1, push: true }, { n: 2, push: false }, { n: 3, push: false }], escaped: [{ pr: 1, fixes: 2 }] };
const cause = (o: any = {}) => ({ key: "fake-keys-fail-secrets", title: `${MARK} made-up test keys fail the secrets check ${EM} on P12 and pull request 3`,
  evidence: ["secrets failed on #1 and #3"], smallest_fix: `${MARK} shared fake values the scan doesn't flag`, loosens: false, ...o });

type Rig = ReturnType<typeof rig>;
function rig(o: { terms?: string | null; rank?: () => string; classify?: () => string; stop?: () => boolean; dailyUsd?: number; spent?: number;
  claude?: boolean; stopReason?: string; pending?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "improve-"));
  const record = join(dir, "record");
  mkdirSync(join(record, "state"), { recursive: true });
  writeFileSync(join(record, "state/PENDING.md"), o.pending ?? PENDING());
  writeFileSync(join(record, "state/intake.md"), INTAKE);
  const termsFile = join(dir, "terms.txt");
  if (o.terms !== null) writeFileSync(termsFile, o.terms ?? TERMS);
  const queueDir = join(dir, "review-queue");
  mkdirSync(queueDir);
  writeFileSync(join(queueDir, "r3.json"), JSON.stringify({ id: "r3", created_at: "2026-11-27T16:00:00Z", status: "done", change: "pr-1", brief: { head: sha("a") } }));
  writeFileSync(join(queueDir, "r6.json"), JSON.stringify({ id: "r6", created_at: "2026-11-28T14:00:00Z", status: "done", change: "pr-3", brief: { head: sha("9") } }));
  writeFileSync(join(dir, "rounds.json"), JSON.stringify(ROUNDS));
  writeFileSync(join(dir, "days.json"), JSON.stringify({ "2026-11-28": { claude: { usd: 1.5, runs: 3 }, gemini: { usd: 0.5, runs: 2 } }, "2026-10-01": { claude: { usd: 9, runs: 1 } } }));
  const cfg: ImproveConfig = {
    dir: join(dir, "improve"), recordDir: record, recordQueue: join(dir, "record-queue"), recordOutcomes: join(dir, "outcomes"),
    roundsFile: join(dir, "rounds.json"), queueDir, spendDaysFile: join(dir, "days.json"), termsFile, planFile: join(dir, "plan.json"),
    tz: "America/New_York", days: 7, at: "0330", models: { classify: "claude-haiku-5-5", rank: "claude-opus-5-5" },
    dailyUsd: o.dailyUsd ?? 0.5, roundCap: 3, ghBudget: 25,
  };
  const state = { clock: NOW, relays: [] as string[], spend: [] as number[], calls: [] as CallInput[], gh: [] as string[], stop: false };
  const claude = async (i: CallInput): Promise<CallOutput> => {
    state.calls.push(i);
    const text = i.model === "claude-haiku-5-5" ? (o.classify ?? (() => JSON.stringify(CLASSIFY_OK)))() : (o.rank ?? (() => JSON.stringify({ causes: [cause()] })))();
    return { text, model: i.model, input: 2_000, output: 500, stop: o.stopReason ?? "end_turn" };
  };
  const make = () => new Improver(cfg, {
    now: () => state.clock, log: () => {}, relay: (t) => state.relays.push(t), stopped: o.stop ?? (() => state.stop),
    claude: o.claude === false ? undefined : claude, claudeSpent: () => o.spent ?? 0, claudeCap: 30, addSpend: (u) => state.spend.push(u),
    fetch: ghFetch(state.gh), git: () => LOG,
  });
  const queue = () => existsSync(cfg.recordQueue) ? readdirSync(cfg.recordQueue).sort().map((n) => JSON.parse(readFileSync(join(cfg.recordQueue, n), "utf8"))) : [];
  const clearQueue = () => rmSync(cfg.recordQueue, { recursive: true, force: true });
  const filed = () => JSON.parse(readFileSync(join(cfg.dir, "filed.json"), "utf8"));
  return { dir, cfg, state, make, queue, clearQueue, filed, imp: make(),
    nextDay: (n = 1) => { state.clock = new Date(state.clock.getTime() + n * 86_400_000); },
    setPending: (t: string) => writeFileSync(join(record, "state/PENDING.md"), t) };
}
const rowAdds = (r: Rig) => r.queue().filter((q) => q.ops.some((op: any) => op.op === "row-add"));
const board = (r: Rig) => r.queue().find((q) => q.id.endsWith("-board"))!.ops[0];
const noModelText = (r: Rig) => { for (const l of r.state.relays) expect(l).not.toContain(MARK); };

describe("signals", () => {
  test("his messages: dates get their year, the window is the last 7 days", () => {
    expect(intakeDay("Nov 29", "2026-11-29")).toBe("2026-11-29");
    expect(intakeDay("Dec 30", "2026-11-29")).toBe("2025-12-30");     // ahead of today: last year
    expect(intakeDay("Smarch 3", "2026-11-29")).toBeNull();
    const rows = parseIntake(INTAKE, "2026-11-29");
    expect(rows.length).toBe(5);
    const w = inWindow(rows, "2026-11-29", 7);
    expect(w.map((r) => r.words)).toEqual(['"why is this still stuck?"', '"Yes"', `"tell Pat it's done"`]);
    expect(w[0].channel).toBe("phone, 9 AM");
  });
  test("the open list and the record's history", () => {
    const p = parsePending(PENDING());
    expect(p.map((x) => x.id)).toEqual(["P10", "P11", "P12", "P13", "P14", "P15"]);
    expect(p[1]).toMatchObject({ item: "Waits on a date", who: "Cain", waits: "after Dec 20", since: "Nov 1" });
    const log = parseLog(LOG);
    expect(log.length).toBe(6);
    expect(names("Test-runs fix Build running (request cain-2026-11-29-0958-p193-mrun, from cain)", "P193")).toBe(true);
    expect(names("P1930 something", "P193")).toBe(false);
    expect(names("P19 something", "P193")).toBe(false);
  });
  test("stuck items: over a day quiet, not waiting by design; 3 or more Build runs; reopened", () => {
    const p = parsePending(PENDING());
    const open = new Set(p.map((x) => x.id));
    expect(waitsYet("after Dec 20", open, "2026-11-29")).toBe(true);
    expect(waitsYet("after Nov 21", open, "2026-11-29")).toBe(false);
    expect(waitsYet("P10", open, "2026-11-29")).toBe(true);
    expect(waitsYet("after P99", open, "2026-11-29")).toBe(false);
    expect(waitsYet("after Jan 5", open, "2026-12-20")).toBe(true);
    const s = stuckItems(p, parseLog(LOG), NOW, "2026-11-29", 7);
    // P10: quiet for 5 days. P15: quiet for 30 hours. P11 waits on a date, P12 on P10, P13 moved 2 hours ago, P14 is Dane's.
    expect(s.stuck.map((x) => x.id)).toEqual(["P10", "P15"]);
    expect(s.stuck[1]).toMatchObject({ who: "Build", idleHours: 30 });
    expect(s.manyRuns).toEqual([{ id: "P15", item: "Many builds", runs: 3 }]);
    expect(s.reopened).toEqual(["P15"]);
    expect(s.stale).toBe(0);
    // A 3-day window: P10, quiet for 5 days, is backlog, counted apart; P15 is still stuck.
    const short = stuckItems(p, parseLog(LOG), NOW, "2026-11-29", 3);
    expect(short.stuck.map((x) => x.id)).toEqual(["P15"]);
    expect(short.stale).toBe(1);
  });
  test("the next item id is one past every id the record and the finder used", () => {
    expect(nextItemId(PENDING(), parseLog(LOG), [])).toBe("P16");
    expect(nextItemId(PENDING(), parseLog(LOG), ["P40"])).toBe("P41");
    expect(nextItemId(PENDING(), [{ at: 1, subject: "cain-x-p77-run" }], [])).toBe("P78");
  });
  test("failed checks: per check name across pull requests, a repeat on 2 or more, bots left out", () => {
    const win = windowPulls(PULLS.map((p) => ({ number: p.number, title: p.title, body: p.body, created_at: p.created_at, merged_at: p.merged_at, closed_at: p.closed_at,
      state: p.state, head_sha: p.head.sha, head_ref: p.head.ref, bot: p.user.type === "Bot", updated_at: p.updated_at })), NOW, 7);
    expect(win.map((p) => p.number)).toEqual([1, 3]);
    const checks = new Map(Object.entries(CHECKS));
    const f = failedChecks(win, RUNS as Run[], checks);
    expect(f.repeats.map((c) => c.name)).toEqual(["secrets"]);
    expect(f.checks.find((c) => c.name === "secrets")).toEqual({ name: "secrets", prs: [1, 3], heads: 2 });
    expect(f.checks.find((c) => c.name === "pr")).toEqual({ name: "pr", prs: [1], heads: 1 });
    // A head whose check runs weren't read counts under its workflow's name.
    const unread = failedChecks(win, RUNS as Run[], new Map());
    expect(unread.checks.find((c) => c.name === "tests")).toEqual({ name: "tests", prs: [1, 3], heads: 2 });
  });
  test("redo Builds per landed change, and hours to landed", () => {
    const merged = [{ number: 1, created_at: "2026-11-27T10:00:00Z", merged_at: "2026-11-28T10:00:00Z" } as Pull, { number: 5, created_at: "2026-11-27T10:00:00Z", merged_at: "2026-11-27T12:00:00Z" } as Pull];
    const commits = new Map([[1, COMMITS["1"].map((c) => ({ sha: c.sha, at: c.commit.committer.date, message: c.commit.message }))]]);
    const r = redoBuilds(merged, commits);
    expect(r.per).toEqual([{ pr: 1, after: 2, merges: 1 }]);
    expect(r.mean).toBe(2);
    expect(r.read).toBe(1);
    expect(askToLanded(merged)).toBe(13);         // the middle of 24 and 2 hours
    expect(askToLanded([])).toBeNull();
  });
  test("review rounds: at the cap, held there, head moved after the last round", () => {
    const pulls = [{ number: 1, head_sha: sha("a") } as Pull, { number: 3, head_sha: sha("c") } as Pull];
    const q = [{ id: "r3", created_at: "", status: "done", head: sha("a") }, { id: "r6", created_at: "", status: "done", head: sha("9") }];
    const r = reviewRounds(ROUNDS as any, q, pulls, 3, NOW, 7);
    expect(r).toEqual({ changes: 2, rounds: 6, perChange: 3, atCap: ["pr-1", "pr-3"], held: ["pr-3"], movedAfterCap: ["pr-3"] });
    expect(reviewRounds(null, [], [], 3, NOW, 7).changes).toBe(0);
  });
  test("spend in the window, from the day ledger", () => {
    expect(spendIn({ "2026-11-28": { claude: { usd: 1.5 }, gemini: { usd: 0.5 } }, "2026-10-01": { claude: { usd: 9 } } }, "2026-11-29", 7)).toBe(2);
  });
  test("weeks start on Monday", () => {
    expect(weekOf("2026-11-29")).toBe("2026-11-23");   // a Sunday
    expect(weekOf("2026-11-30")).toBe("2026-11-30");
  });
});

describe("privacy", () => {
  test("a message that matches the private terms is counted, its text replaced", () => {
    const r = redact(["tell Pat it's done", "the guard holds", "mail me at someone@example.com", "call 555-123-4567"], TERMS);
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.texts).toEqual([PRIVATE, "the guard holds", PRIVATE, PRIVATE]); expect(r.redacted).toBe(3); }
  });
  test("with no usable list nothing may leave", () => {
    expect(redact(["anything"], null).ok).toBe(false);
    expect(redact(["anything"], "# only notes\n").ok).toBe(false);
    expect(passes("plain text", null)).toBe(false);
    expect(passes("plain text", TERMS)).toBe(true);
    expect(passes("Acme Corp again", TERMS)).toBe(false);
    // Longer than a brief's body: checked in pieces, every one must pass.
    const long = Array.from({ length: 3000 }, (_, i) => `line ${i} about the guard and the checks`);
    expect(passes(long.join("\n"), TERMS)).toBe(true);
    expect(passes([...long, "and Acme Corp at the end"].join("\n"), TERMS)).toBe(false);
  });
});

describe("answers in the agreed shape", () => {
  const cin = { messages: ["a", "b"], recent: [{ pr: 9, merged: "2026-11-28T00:00:00Z", text: "x" }], earlier: [{ pr: 8, merged: "2026-11-20T00:00:00Z", text: "y" }, { pr: 7, merged: "2026-10-01T00:00:00Z", text: "z" }] };
  test("classify: every message once; escaped pairs only the data allows", () => {
    const ok = validateClassify(JSON.stringify({ messages: [{ n: 2, push: true }, { n: 1, push: false }], escaped: [{ pr: 9, fixes: 8 }, { pr: 9, fixes: 7 }, { pr: 8, fixes: 9 }] }), cin);
    expect(ok).toEqual({ ok: true, value: { push: [false, true], escaped: [{ pr: 9, fixes: 8 }] } });
    expect(validateClassify(JSON.stringify({ messages: [{ n: 1, push: true }, { n: 1, push: false }], escaped: [] }), cin).ok).toBe(false);
    expect(validateClassify(JSON.stringify({ messages: [{ n: 1, push: true }], escaped: [] }), cin).ok).toBe(false);
    expect(validateClassify(JSON.stringify({ messages: [{ n: 1, push: "yes" }, { n: 2, push: true }], escaped: [] }), cin).ok).toBe(false);
    expect(validateClassify(JSON.stringify({ messages: [{ n: 1, push: true }, { n: 2, push: true }], escaped: [], extra: 1 }), cin).ok).toBe(false);
    expect(validateClassify("nope", cin).ok).toBe(false);
  });
  test("rank: up to 3 causes, each in shape", () => {
    expect(validateRank(JSON.stringify({ causes: [cause()] }))).toMatchObject({ ok: true });
    expect(validateRank(JSON.stringify({ causes: [] }))).toEqual({ ok: true, causes: [] });
    for (const bad of [
      { causes: [cause(), cause({ key: "b-b-b" }), cause({ key: "c-c-c" }), cause({ key: "d-d-d" })] },
      { causes: [cause({ key: "Not A Slug" })] }, { causes: [cause(), cause()] }, { causes: [cause({ loosens: "no" })] },
      { causes: [cause({ evidence: [] })] }, { causes: [{ ...cause(), extra: 1 }] }, { causes: [cause()], more: true }, { causes: "none" },
    ]) expect(validateRank(JSON.stringify(bad)).ok).toBe(false);
    expect(validateRank("{not json").ok).toBe(false);
  });
  test("the schemas are what structured outputs take: objects closed, every field required", () => {
    expect((RANK_SCHEMA as any).properties.causes.items.additionalProperties).toBe(false);
    expect((RANK_SCHEMA as any).properties.causes.items.required.sort()).toEqual(["evidence", "key", "loosens", "smallest_fix", "title"]);
    expect((CLASSIFY_SCHEMA as any).additionalProperties).toBe(false);
  });
});

describe("the Claude call", () => {
  test("adaptive thinking, structured output and effort; only the text blocks are read", async () => {
    const seatValue = ["seat", "value", "for", "tests", "only"].join("-");   // made at run time, not a real one
    let sent: any = null, headers: any = null;
    const call = claudeCall({ key: seatValue, fetch: async (_u, init) => {
      sent = JSON.parse(String(init.body)); headers = init.headers;
      return new Response(JSON.stringify({ model: "claude-opus-5-5", stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 },
        content: [{ type: "thinking", thinking: "" }, { type: "text", text: '{"causes": []}' }] }), { status: 200 });
    } });
    const out = await call({ model: "claude-opus-5-5", system: "s", user: "u", schema: RANK_SCHEMA, maxTokens: 1000, effort: "medium", signal: new AbortController().signal });
    expect(out).toEqual({ text: '{"causes": []}', model: "claude-opus-5-5", input: 105, output: 20, stop: "end_turn" });
    expect(sent.thinking).toEqual({ type: "adaptive" });
    expect(sent.output_config).toEqual({ effort: "medium", format: { type: "json_schema", schema: RANK_SCHEMA } });
    expect(sent.max_tokens).toBe(1000);
    expect(headers["x-api-key"]).toBe(seatValue);
  });
  test("a refusal or a cut answer is a failure that still carries its usage", async () => {
    const stub = (stop: string) => async () => ({ text: "{}", model: "m", input: 10, output: 10, stop });
    for (const stop of ["refusal", "max_tokens"]) {
      const e: any = await callOnce(stub(stop), { model: "m", system: "", user: "", schema: {}, maxTokens: 1, effort: "low" }, 1000).catch((x) => x);
      expect(e?.out?.input).toBe(10);
    }
  });
  test("the estimate is the whole output cap and the prompt", () => {
    expect(estimateUsd("claude-opus-5-5", "2026-11-29", "a".repeat(300), "b".repeat(2700), 10_000)).toBeCloseTo((1000 * 4 + 10_000 * 20) / 1e6, 6);
  });
});

describe("GitHub reads", () => {
  test("a daily budget, a stop at the first refusal, and a floor under the hour's allowance", async () => {
    const seen: string[] = [];
    const gh = new GitHub({ fetch: ghFetch(seen) as any, budget: 2 });
    expect(await gh.pulls()).not.toBeNull();
    expect(await gh.failedRuns("2026-11-22")).not.toBeNull();
    expect(await gh.checkRuns(sha("a"))).toBeNull();
    expect(gh.stopped).toContain("budget");
    expect(seen.length).toBe(2);

    const refused = new GitHub({ fetch: ghFetch([], () => new Response("{}", { status: 403 })) as any });
    expect(await refused.pulls()).toBeNull();
    expect(await refused.pulls()).toBeNull();
    expect(refused.calls).toBe(1);
    expect(refused.stopped).toContain("403");

    const low = new GitHub({ fetch: ghFetch([], () => new Response("[]", { status: 200, headers: { "x-ratelimit-remaining": "5" } })) as any });
    await low.pulls(); await low.pulls();
    expect(low.calls).toBe(1);
    expect(low.stopped).toContain("hourly");
  });
  test("finished heads and merged pull requests are read once, then come from the cache", async () => {
    const seen: string[] = [];
    const gh = new GitHub({ fetch: ghFetch(seen) as any });
    await gh.checkRuns(sha("a")); await gh.checkRuns(sha("a"));
    await gh.commits(1, true); await gh.commits(1, true);
    expect(seen.length).toBe(2);
    expect(await gh.checkRuns("not-a-sha")).toBeNull();
  });
});

describe("the scoreboard", () => {
  const week = (o: Partial<WeekRow> = {}): WeekRow => ({ week: "2026-11-23", day: "2026-11-29", messages: 10, pushes: 2, stuck: 3, manyRuns: 1, repeatChecks: 1, failedPrs: 2,
    merged: 4, redoMean: 2.5, mergesAfterOpen: 1, landedHours: 3, roundsPerChange: 2, held: 1, movedAfterCap: 1, spendUsd: 2, planShare: 0.4, escaped: 1, cameBack: 0, ...o });
  test("a row per week, 8 kept, the newest first; a came-back count stays in its week", () => {
    let rows: WeekRow[] = [];
    for (let i = 0; i < 10; i++) rows = rollWeeks(rows, week({ week: `2026-${String(i + 1).padStart(2, "0")}-05` }));
    expect(rows.length).toBe(8);
    expect(rows[0].week).toBe("2026-10-05");
    rows = rollWeeks(rows, week({ week: "2026-10-05", cameBack: 1 }));
    rows = rollWeeks(rows, week({ week: "2026-10-05", cameBack: 0, stuck: 9 }));
    expect(rows[0]).toMatchObject({ cameBack: 1, stuck: 9 });
  });
  test("plain words on top: no item ids, pull request numbers, hashes or em dashes", () => {
    expect(plain(`Fix P12 ${EM} see pull request 91, #88 and ${sha("a").slice(0, 12)}`)).toBe("Fix an item, see a change, a change and");
    const b = renderBoard({ day: "2026-11-29", days: 7, weeks: [week()], signalLines: ["Check secrets failed on #1, #3 (P12)."], causes: [cause()],
      filing: { kind: "filed", item: "P16", key: "fake-keys-fail-secrets", cameBack: false }, filedKeys: {}, read: [] });
    const top = b.split("## Week by week")[0];
    expect(top).not.toMatch(/\bP\d+\b|#\d+|pull request \d/);
    expect(b).not.toContain(EM);
    expect(b).toContain("filed today as P16");
    expect(b).toContain("Check secrets failed on #1, #3 (P12).");
  });
  test("kept under 20 KB however much there is", () => {
    const b = renderBoard({ day: "2026-11-29", days: 7, weeks: [week()], signalLines: Array.from({ length: 500 }, (_, i) => `line ${i} ${"x".repeat(280)}`),
      causes: [cause(), cause({ key: "b-b-b" }), cause({ key: "c-c-c" })], filing: { kind: "none", why: "" }, filedKeys: {}, read: [] });
    expect(Buffer.byteLength(b)).toBeLessThanOrEqual(MAX_BOARD_BYTES);
    expect(b).toContain("## In plain words");
    expect(b).toContain("## Today's causes");
  });
});

describe("filing", () => {
  const base = { today: "2026-11-29", outcome: () => null, nextId: "P16", requestId: "cain-improve-2026-11-29-file" };
  test("an open filed cause isn't filed again; the next one is", () => {
    const filed = { "fake-keys-fail-secrets": { state: "filed" as const, item: "P15", filed: "2026-11-28", request: "q" } };
    const d = decide([cause(), cause({ key: "guard-cant-read" })], filed, { ...base, pendingText: PENDING() });
    expect(d.filing).toEqual({ kind: "filed", item: "P16", key: "guard-cant-read", cameBack: false });
    expect(d.filedKeys).toEqual({ "fake-keys-fail-secrets": "P15", "guard-cant-read": "P16" });
  });
  test("a cause whose item was closed comes back: filed again, marked", () => {
    const filed = { "fake-keys-fail-secrets": { state: "filed" as const, item: "P09", filed: "2026-11-20", request: "q" } };
    expect(itemState(filed["fake-keys-fail-secrets"], PENDING(), () => null)).toBe("closed");
    const d = decide([cause()], filed, { ...base, pendingText: PENDING() });
    expect(d.filing).toEqual({ kind: "filed", item: "P16", key: "fake-keys-fail-secrets", cameBack: true });
  });
  test("an item the keeper never applied is gone: filed afresh, not as come back", () => {
    const filed = { "fake-keys-fail-secrets": { state: "filed" as const, item: "P30", filed: "2026-11-28", request: "q" } };
    expect(itemState(filed["fake-keys-fail-secrets"], PENDING(), () => "conflict")).toBe("gone");
    expect(itemState(filed["fake-keys-fail-secrets"], PENDING(), () => null)).toBe("pending");
    const d = decide([cause()], filed, { ...base, pendingText: PENDING(), outcome: () => "conflict" });
    expect(d.filing).toEqual({ kind: "filed", item: "P16", key: "fake-keys-fail-secrets", cameBack: false });
  });
  test("a fix that loosens a limit is asked, not filed, and not asked again for two weeks", () => {
    const d = decide([cause({ loosens: true })], {}, { ...base, pendingText: PENDING() });
    expect(d.filing).toEqual({ kind: "asked", key: "fake-keys-fail-secrets" });
    const again = decide([cause({ loosens: true })], d.filed, { ...base, today: "2026-12-05", pendingText: PENDING() });
    expect(again.filing.kind).toBe("none");
  });
});

describe("the daily run", () => {
  test("files the top cause, writes the scoreboard, tells Cain in a template line", async () => {
    const r = rig();
    const res = await r.imp.maybeRun();
    expect(res.ran).toBe(true);
    // Two calls, the Claude seat's models, in order; his private message left as [private].
    expect(r.state.calls.map((c) => c.model)).toEqual(["claude-haiku-5-5", "claude-opus-5-5"]);
    expect(r.state.calls[0].user).toContain(PRIVATE);
    expect(r.state.calls.map((c) => c.system + c.user).join("\n")).not.toContain("Pat");
    expect(r.state.calls[1].user).toContain("why is this still stuck?");      // the push, in his words
    expect(r.state.spend.length).toBe(2);
    const adds = rowAdds(r);
    expect(adds.length).toBe(1);
    const op = adds[0].ops[0];
    expect(adds[0]).toMatchObject({ from: "cain", kind: "change", id: "cain-improve-2026-11-29-file" });
    expect(op).toMatchObject({ op: "row-add", item: "P16" });
    expect(op.cells).toEqual({
      Item: expect.stringContaining("Fix the cause: "), Who: "Build",
      "Next step": "Cain: write the Build job from state/scoreboard.md (cause fake-keys-fail-secrets) and start it under the usual rules",
      "Waits for": "the Build", "Done when": "the cause's signal is gone from the scoreboard for a week",
    });
    expect(op.cells.Item).not.toContain(EM);
    expect(op.cells.Item).not.toMatch(/\bP12\b/);
    const put = board(r);
    expect(put).toMatchObject({ op: "put", path: "state/scoreboard.md", base: "new" });
    expect(Buffer.byteLength(put.content)).toBeLessThan(20_000);
    expect(put.content).toContain("You had to push on something 1 time in the last 7 days (of 3 messages)");
    expect(put.content).toContain("Check secrets failed on 2 pull requests (2 heads): #1, #3 (a repeat).");
    expect(put.content).toContain("#1 fixes #2");
    expect(r.state.relays).toEqual([RELAY.filed("P16", "fake-keys-fail-secrets", false)]);
    noModelText(r);
    expect(r.filed()["fake-keys-fail-secrets"]).toMatchObject({ state: "filed", item: "P16" });
    // GitHub: no read for the bot's pull request, its failing head left out.
    expect(r.state.gh.some((u) => u.includes(sha("d")))).toBe(false);
  });
  test("once a day, also across a restart", async () => {
    const r = rig();
    await r.imp.maybeRun();
    expect((await r.imp.maybeRun()).why).toBe("ran today");
    expect((await r.make().maybeRun()).why).toBe("ran today");
    expect(r.state.calls.length).toBe(2);
    r.state.clock = new Date("2026-11-30T07:00:00Z");          // 02:00 the next day: not yet its time
    expect((await r.make().maybeRun()).why).toBe("not yet its time");
  });
  test("the next day: an open filed cause isn't filed again", async () => {
    const r = rig();
    await r.imp.maybeRun();
    r.clearQueue(); r.state.relays.length = 0;
    r.setPending(PENDING("| P16 | Fix the cause | Build | x | the Build | y | Nov 29 |"));
    r.nextDay();
    await r.make().maybeRun();
    expect(rowAdds(r).length).toBe(0);
    expect(board(r).content).toContain("already filed (P16)");
    expect(r.state.relays).toEqual([]);
  });
  test("a cause that comes back after its item closed is filed again, marked, and counted as escaped", async () => {
    const r = rig();
    await r.imp.maybeRun();
    r.clearQueue(); r.state.relays.length = 0;
    r.setPending(PENDING("", "| P16 Fix the cause: fixed | Nov 29 |\n| P09 Closed thing: shipped | Nov 20 |"));
    r.nextDay();
    await r.make().maybeRun();
    const adds = rowAdds(r);
    expect(adds.length).toBe(1);
    expect(adds[0].ops[0].item).toBe("P17");
    expect(adds[0].ops[0].cells.Item).toContain("(came back)");
    expect(r.state.relays).toEqual([RELAY.filed("P17", "fake-keys-fail-secrets", true)]);
    const weeks = JSON.parse(readFileSync(join(r.cfg.dir, "weeks.json"), "utf8"));
    expect(weeks[0]).toMatchObject({ week: "2026-11-30", cameBack: 1 });
    noModelText(r);
  });
  test("a fix that loosens a limit: no Build filed, Cain asked to put it to Dane as one question", async () => {
    const r = rig({ rank: () => JSON.stringify({ causes: [cause({ loosens: true })] }) });
    await r.imp.maybeRun();
    expect(rowAdds(r).length).toBe(0);
    expect(r.state.relays).toEqual([RELAY.asked("fake-keys-fail-secrets")]);
    expect(board(r).content).toContain("needs Dane's OK");
    noModelText(r);
  });
  test("over the daily cost bound, or the seat's monthly cap: neither call is sent, nothing filed", async () => {
    for (const o of [{ dailyUsd: 0.001 }, { spent: 29.99 }]) {
      const r = rig(o);
      await r.imp.maybeRun();
      expect(r.state.calls.length).toBe(0);
      expect(rowAdds(r).length).toBe(0);
      expect(r.state.relays).toEqual([RELAY.failed("cost")]);
      expect(board(r).content).toContain("No causes today");
    }
  });
  test("an answer out of shape files nothing, and Cain hears it once a day", async () => {
    for (const rank of [() => "not json", () => JSON.stringify({ causes: [{ ...cause(), extra: MARK }] }), () => JSON.stringify({ causes: [cause(), cause({ key: "b-b-b" }), cause({ key: "c-c-c" }), cause({ key: "d-d-d" })] })]) {
      const r = rig({ rank });
      await r.imp.maybeRun();
      expect(rowAdds(r).length).toBe(0);
      expect(r.state.relays).toEqual([RELAY.failed("shape")]);
      expect(board(r).content).toContain("No causes today");
      await r.imp.run("2026-11-29");                          // the same day again: no second line
      expect(r.state.relays.length).toBe(1);
      noModelText(r);
    }
  });
  test("a refused or cut answer: its spend is still kept, nothing filed", async () => {
    const r = rig({ stopReason: "refusal" });
    await r.imp.maybeRun();
    expect(r.state.spend.length).toBe(2);
    expect(rowAdds(r).length).toBe(0);
    expect(r.state.relays).toEqual([RELAY.failed("shape")]);
  });
  test("no private-terms list: nothing leaves the Pi", async () => {
    const r = rig({ terms: null });
    await r.imp.maybeRun();
    expect(r.state.calls.length).toBe(0);
    expect(rowAdds(r).length).toBe(0);
    expect(r.state.relays).toEqual([RELAY.failed("privacy")]);
  });
  test("no Claude key: the scoreboard is still written, nothing filed", async () => {
    const r = rig({ claude: false });
    await r.imp.maybeRun();
    expect(rowAdds(r).length).toBe(0);
    expect(board(r)).toBeTruthy();
    expect(r.state.relays).toEqual([RELAY.failed("nokey")]);
  });
  test("while Dane's Stop holds: nothing read, sent, written or relayed, and the day isn't spent", async () => {
    const r = rig();
    r.state.stop = true;
    expect((await r.imp.maybeRun()).why).toBe("stopped");
    expect(r.state.calls.length + r.state.gh.length + r.state.relays.length).toBe(0);
    expect(existsSync(r.cfg.dir)).toBe(false);
    expect(r.queue().length).toBe(0);
    r.state.stop = false;
    expect((await r.make().maybeRun()).ran).toBe(true);
    const thrown = rig({ stop: () => { throw new Error("unreadable"); } });
    expect((await thrown.imp.maybeRun()).why).toBe("stopped");
  });
  test("a Stop in the middle: nothing filed", async () => {
    let n = 0;
    const r = rig({ stop: () => n++ > 1 });
    const res = await r.imp.maybeRun();
    expect(res.why).toBe("stopped mid-run");
    expect(r.queue().length).toBe(0);
    expect(r.state.relays).toEqual([]);
  });
  test("an error is logged and Cain hears one line", async () => {
    const r = rig();
    const imp = new Improver(r.cfg, { now: () => NOW, log: () => {}, relay: (t) => r.state.relays.push(t), stopped: () => false, claudeSpent: () => 0, claudeCap: 30,
      addSpend: () => {}, fetch: ghFetch() as any, git: () => { throw new Error("boom"); } });
    expect((await imp.maybeRun()).fail).toBe("error");
    expect(r.state.relays).toEqual([RELAY.failed("error")]);
  });
  test("the scoreboard's base is the record copy's blob sha", async () => {
    const r = rig();
    writeFileSync(join(r.cfg.recordDir, "state/scoreboard.md"), "old\n");
    await r.imp.maybeRun();
    expect(board(r).base).toBe(blobShaOf(join(r.cfg.recordDir, "state/scoreboard.md")));
    expect(board(r).base).toBe("3367afdbbf91e638efe983616377c60477cc6612");     // what git hash-object gives for that file
    expect(blobShaOf(join(r.cfg.recordDir, "state/none.md"))).toBe("new");
  });
});

describe("relay lines", () => {
  test("templates of ids, counts and the cause key; fixed failure words", () => {
    const lines = [RELAY.filed("P16", "a-key", false), RELAY.filed("P16", "a-key", true), RELAY.asked("a-key"), ...Object.keys(FAIL).map((k) => RELAY.failed(k as any))];
    for (const l of lines) { expect(l).not.toContain(EM); expect(l.length).toBeLessThan(400); }
  });
});

describe("config", () => {
  test("the finder's models sit beside the seats' and its settings come from the runner's", () => {
    const cfg = configFromEnv({});
    expect(cfg.models.improveClassify).toBe("claude-haiku-5-5");
    expect(cfg.models.improveRank).toBe("claude-opus-5-5");
    const ic = improveConfigFromEnv(cfg, { REVIEW_IMPROVE_AT: "0415", REVIEW_IMPROVE_USD: "0.2" });
    expect(ic).toMatchObject({ dir: "/data/improve", recordDir: "/data/record", recordQueue: "/data/record-queue", at: "0415", dailyUsd: 0.2, days: 7,
      models: { classify: "claude-haiku-5-5", rank: "claude-opus-5-5" }, planFile: "/data/cain/plan-usage.json" });
    expect(improveConfigFromEnv(cfg, { REVIEW_IMPROVE_AT: "soon" }).at).toBe("0330");
  });
});

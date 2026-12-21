// Cain 0.32.0: the two-round review rules, off until the App's review_rules option says two-round.
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLASS_TEST, SERIOUS_CLASSES, SEVERITY_TEST, checkBrief, outbound, privacyCheck, prompt, validateAnswer, type Brief, type Outbound } from "../rootfs/opt/cain/review/core.ts";
import { configFromEnv } from "../rootfs/opt/cain/review/config.ts";
import { DEFAULTS, Runner, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { NO_NEXT, countedRounds, decisionOf, readRounds, writeRounds } from "../rootfs/opt/cain/review/rounds.ts";
import type { SeatAnswer } from "../rootfs/opt/cain/review/seats/common.ts";

const PRN = (n: number) => `https://github.com/HyndeSyte/harness/pull/${n}`;
const brief = (over: Partial<Brief> = {}): Brief => ({ id: "two-a", topic: "The lane's states", question: "Is this sound?", body: "Keep each deadline.",
  needs_facts: false, consequential: false, seats: ["gemini"], pr: PRN(50), label: "core", ...over });
const out = (over: Partial<Outbound> = {}): Outbound => ({ topic: "t", question: "q", body: "b", needs_facts: false, consequential: false, ...over });

function rig(rules?: "two-round", problem = "SERIOUS 1: a tap can be lost") {
  const dir = mkdtempSync(join(tmpdir(), "two-"));
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"),
    roundsFile: join(dir, "rounds.json"), ...(rules ? { rules, roundCap: 2 } : {}) };
  writeFileSync(cfg.termsFile, "Acme Corp\n");
  const sent: Outbound[] = [];
  const seat = async (i: { brief: Outbound }): Promise<SeatAnswer> => { sent.push(i.brief);
    return { verdict: "approve_with_changes", findings: [{ rank: 1, problem, fix: "fix it" }], model: "m", cost_usd: 0.01 }; };
  const runner = new Runner(cfg, { seats: { gemini: seat }, now: () => new Date("2026-12-20T15:00:00Z"), rand: () => 0.5, log: () => {} });
  return { cfg, sent, rounds: () => readRounds(cfg.roundsFile!)!,
    go: async (b: Partial<Brief>) => { const why = runner.admitAndQueue(brief(b)); await runner.tick(); return why; },
    held: (key: string) => (existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8").split("\n") : []).filter(Boolean)
      .map((l) => JSON.parse(l).text as string).find((l) => l.includes(`The review cap is reached for ${key}`))! };
}

test("off by default: three rounds as before, nothing named, today's prompt, and a hold with no successor or closure", async () => {
  expect(configFromEnv({})).toMatchObject({ rules: "today", roundCap: 3 });
  expect(configFromEnv({ REVIEW_RULES: "other" })).toMatchObject({ rules: "today", roundCap: 3 });
  expect(configFromEnv({ REVIEW_RULES: "two-round" })).toMatchObject({ rules: "two-round", roundCap: 2 });
  expect(configFromEnv({ REVIEW_RULES: "two-round", REVIEW_ROUND_CAP: "3" }).roundCap).toBe(3);   // a cap the option gives stays
  const t = rig();
  for (const id of ["off-1", "off-2"]) expect(await t.go({ id })).toBeNull();
  expect(await t.go({ id: "off-3", successor: "claude/lane-two", second_of: "pr-9" })).toBeNull();   // read by no rule
  const d = decisionOf(t.rounds(), "pr-50")!;
  expect(d).toMatchObject({ round: 3, serious: 1 });
  expect([d.successor, d.close, t.rounds().changes["pr-50"].rounds[2].next]).toEqual([undefined, undefined, undefined]);
  expect(t.held("pr-50").endsWith("ask him nothing about rounds, risk or cuts.")).toBe(true);
  expect(t.sent[0].rules).toBeUndefined();
  const sys = prompt(t.sent[0], "reviewer").system;
  expect(sys).toContain(SEVERITY_TEST);
  expect(sys).not.toContain("six classes");
});

test("the six classes replace the serious list; the cause rule and the follow-up line stay word for word", () => {
  const [cause, , serious, follow] = SEVERITY_TEST.split("\n");
  expect(cause.startsWith("A finding holds a piece only if this change itself causes it")).toBe(true);
  const lines = CLASS_TEST.split("\n");
  expect([lines[0], lines[lines.length - 1]]).toEqual([cause, follow]);
  expect(SERIOUS_CLASSES.length).toBe(6);
  SERIOUS_CLASSES.forEach((c, i) => expect(lines).toContain(`${i + 1}. ${c}`));
  for (const b of [out({ rules: "two-round" }), out({ rules: "two-round", round_kind: "fixes", earlier: ["x"] })]) for (const role of ["reviewer", "stand-in", "facts"] as const) {
    const p = prompt(b, role);
    expect(p.system).toContain(CLASS_TEST);
    expect(p.system).toContain('"SERIOUS <class number>:"');
    expect(p.system).not.toContain(serious);
    expect(p.user).toBe(prompt({ ...b, rules: undefined }, role).user);
  }
  const cut = out({ rules: "two-round", cut: true, earlier: ["x"] });   // a cut check keeps today's test
  expect(prompt(cut, "reviewer")).toEqual(prompt({ ...cut, rules: undefined }, "reviewer"));
});

test("a serious mark's class is read off it; any other mark is read as before", () => {
  const f = validateAnswer({ verdict: "approve_with_changes", findings: ["SERIOUS 5: another head can land", "[SERIOUS 2]: the key is logged",
    "SERIOUS: a tap is lost", "FOLLOW-UP: wording", "SERIOUS 9: not a class", "Serious - 2 files are lost"].map((problem, i) => ({ rank: i + 1, problem, fix: "f" })) }).answer!.findings;
  expect(f.map((x) => [x.severity, x.cls, x.problem])).toEqual([["serious", 5, "another head can land"], ["serious", 2, "the key is logged"],
    ["serious", undefined, "a tap is lost"], ["follow-up", undefined, "wording"], [undefined, undefined, "SERIOUS 9: not a class"], ["serious", undefined, "2 files are lost"]]);
});

test("the last round's brief names what a hold does next, and a second version gets its own rounds, once", async () => {
  const t = rig("two-round");
  expect(await t.go({ id: "sv-1" })).toBeNull();
  expect(t.sent[0].rules).toBe("two-round");
  expect(await t.go({ id: "sv-2" })).toContain("last round for pr-50 (2 of 2)");
  expect(await t.go({ id: "sv-2", successor: "claude/lane-two", close: "no second try" })).toContain("exactly one of successor");
  expect(countedRounds(t.rounds(), "pr-50").length).toBe(1);
  expect(await t.go({ id: "sv-2", successor: "claude/lane-two" })).toBeNull();
  expect(decisionOf(t.rounds(), "pr-50")).toMatchObject({ round: 2, serious: 1, successor: "claude/lane-two" });
  expect(t.held("pr-50")).toContain('Its second version starts now, in this same step: a Build on claude/lane-two, a different design, its briefs naming "second_of": "pr-50".');
  expect(await t.go({ id: "sv-x", close: "x" })).toContain("has had 2 outside review rounds");
  // The second version names the held change and counts from one again; no other change can take its place.
  expect(await t.go({ id: "sv-3", pr: PRN(51), second_of: "pr-77" })).toContain("pr-77 is not one");
  expect(await t.go({ id: "sv-3", pr: PRN(51), second_of: PRN(50) })).toBeNull();
  expect(decisionOf(t.rounds(), "pr-50")!.taken).toBe("pr-51");
  expect(await t.go({ id: "sv-y", pr: PRN(52), second_of: PRN(50) })).toContain("already has its second version");
  // Its last round can only close: there is no third version.
  expect(await t.go({ id: "sv-4", pr: PRN(51), successor: "claude/lane-three" })).toContain("since it is a second version");
  expect(await t.go({ id: "sv-4", pr: PRN(51), close: "the lane can't be made safe this way" })).toBeNull();
  const d = decisionOf(t.rounds(), "pr-51")!;
  expect([d.round, d.close, d.successor]).toEqual([2, "the lane can't be made safe this way", undefined]);
  expect(t.held("pr-51").endsWith("Its item closes now, in this same step, with its last brief's reason. Tell him in one line what he can't have and the nearest thing he can.")).toBe(true);
  expect(await t.go({ id: "sv-5", pr: PRN(53), second_of: PRN(51) })).toContain("pr-51 is not one");
});

test("a clean last round holds nothing, and a hold with nothing named still closes", async () => {
  const clean = rig("two-round", "FOLLOW-UP: wording");
  await clean.go({ id: "ok-1" });
  expect(await clean.go({ id: "ok-2", successor: "claude/other" })).toBeNull();
  expect(decisionOf(clean.rounds(), "pr-50")).toBeNull();
  const t = rig("two-round", "a finding with no mark");   // unmarked in a fix-only round: serious
  await t.go({ id: "nn-1" });
  const r = t.rounds();   // a round kept before the rules were switched on
  r.changes["pr-50"].rounds.push({ id: "nn-2", at: "2026-12-20T14:00:00Z", kind: "fixes", state: "started" });
  writeRounds(t.cfg.roundsFile!, r);
  await new Runner(t.cfg, { seats: {}, log: () => {} }).tick();   // a start finds it lost: it never ran
  expect(decisionOf(t.rounds(), "pr-50")).toMatchObject({ round: 2, lost: true, close: NO_NEXT });
  expect(t.held("pr-50").endsWith("with its last brief's reason.")).toBe(true);
});

test("the new brief fields are checked and stay on the Pi, and the privacy check works as before", () => {
  expect(checkBrief({ ...brief(), successor: "claude/lane-two" }).brief!.successor).toBe("claude/lane-two");
  expect(checkBrief({ ...brief(), successor: "main" }).error).toContain("successor must be the branch");
  expect(checkBrief({ ...brief(), close: "two\nlines" }).error).toContain("close must be one line");
  expect(checkBrief({ ...brief(), close: "x".repeat(161) }).error).toContain("close must be one line");
  expect(checkBrief({ ...brief(), second_of: "Not A Key" }).error).toContain("second_of must be");
  expect(checkBrief({ ...brief(), next: "x" }).error).toContain("a field that isn't allowed");
  expect(Object.keys(outbound(brief({ close: "the reason", second_of: "pr-9" }))).sort()).toEqual(["body", "consequential", "needs_facts", "question", "topic"]);
  expect(privacyCheck(brief({ close: "fine" }), "Acme Corp\n")).toEqual({ ok: true });
  expect(privacyCheck(brief({ body: "It names Acme Corp.", close: "fine" }), "Acme Corp\n")).toMatchObject({ ok: false });
  expect(privacyCheck(brief(), null)).toMatchObject({ ok: false });   // no list: nothing goes out
});

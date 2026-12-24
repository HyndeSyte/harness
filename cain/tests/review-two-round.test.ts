// Cain 0.32.0: the two-round review rules, off until the App's review_rules option says two-round.
import "./own-git.ts";
import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRIEF_FIELDS, CLASS_TEST, SERIOUS_CLASSES, SEVERITY_TEST, UNKNOWN_FIELD, checkBrief, parseBrief, privacyCheck, prompt, readClass, readMark, splitNext, validateAnswer,
  type Brief, type Next, type Outbound } from "../rootfs/opt/cain/review/core.ts";
import { configFromEnv } from "../rootfs/opt/cain/review/config.ts";
import { DEFAULTS, Runner, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { NO_NEXT, decisionOf, readRounds, writeRounds } from "../rootfs/opt/cain/review/rounds.ts";
import type { SeatAnswer } from "../rootfs/opt/cain/review/seats/common.ts";

type Given = Partial<Brief & Next>;
const PRN = (n: number) => `https://github.com/HyndeSyte/harness/pull/${n}`;
const brief = (over: Given = {}): Brief & Next => ({ id: "two-a", topic: "The lane's states", question: "Is this sound?", body: "Keep each deadline.",
  needs_facts: false, consequential: false, seats: ["gemini"], pr: PRN(50), label: "core", ...over });
const out = (over: Partial<Outbound> = {}): Outbound => ({ topic: "t", question: "q", body: "b", needs_facts: false, consequential: false, ...over });
const marks = (problems: string[]) => validateAnswer({ verdict: "approve_with_changes", findings: problems.map((problem, i) => ({ rank: i + 1, problem, fix: "f" })) }).answer!.findings;
const shown = (f: ReturnType<typeof marks>) => f.map((x) => [x.severity ?? "", x.cls ?? 0, x.problem]);

function rig(rules?: "two-round", problem = "SERIOUS: a tap can be lost") {
  const dir = mkdtempSync(join(tmpdir(), "two-"));
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"),
    roundsFile: join(dir, "rounds.json"), ...(rules ? { rules, roundCap: 2 } : {}) };
  writeFileSync(cfg.termsFile, "Acme Corp\n");
  const sent: Outbound[] = [];
  const seat = async (i: { brief: Outbound }): Promise<SeatAnswer> => { sent.push(i.brief);
    return { verdict: "approve_with_changes", findings: [{ rank: 1, problem, fix: "fix it" }], model: "m", cost_usd: 0.01 }; };
  const runner = new Runner(cfg, { seats: { gemini: seat }, now: () => new Date("2026-12-20T15:00:00Z"), rand: () => 0.5, log: () => {} });
  return { cfg, sent, runner, rounds: () => readRounds(cfg.roundsFile!)!,
    go: async (b: Given) => { const why = runner.admitAndQueue(brief(b)); await runner.tick(); return why; },
    kept: (id: string) => JSON.parse(readFileSync(join(cfg.queueDir, `${id}.json`), "utf8")),
    held: () => (existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8").split("\n") : []).filter(Boolean)
      .map((l) => JSON.parse(l).text as string).filter((l) => l.includes("The review cap is reached for pr-50")).pop()! };
}

test("off by default: today's cap, brief fields, refusal words, prompt and hold", async () => {
  expect(configFromEnv({})).toMatchObject({ rules: "today", roundCap: 3 });
  expect(configFromEnv({ REVIEW_RULES: "other" })).toMatchObject({ rules: "today", roundCap: 3 });
  expect(configFromEnv({ REVIEW_RULES: "two-round" })).toMatchObject({ rules: "two-round", roundCap: 2 });
  expect(configFromEnv({ REVIEW_RULES: "two-round", REVIEW_ROUND_CAP: "3" }).roundCap).toBe(3);   // a cap the option gives stays
  const t = rig();
  for (const id of ["off-1", "off-2"]) expect(await t.go({ id })).toBeNull();
  expect(Object.keys(BRIEF_FIELDS)).not.toContain("successor");
  for (const extra of [{ successor: "claude/lane-two" }, { close: "x" }]) {
    expect(await t.go({ id: "off-3", ...extra })).toBe(`not a brief: ${UNKNOWN_FIELD}. Nothing was queued.`);
    expect(parseBrief(JSON.stringify(brief(extra)))).toEqual({ error: UNKNOWN_FIELD });
    expect(splitNext(brief(extra))).toEqual({ j: brief(extra) });   // nothing is taken off
  }
  expect(parseBrief(JSON.stringify(brief()))).toEqual(checkBrief(brief()));
  expect(await t.go({ id: "off-3" })).toBeNull();
  const d = decisionOf(t.rounds(), "pr-50")!;
  expect([d.round, d.serious, "successor" in d, "close" in d]).toEqual([3, 1, false, false]);
  expect(t.held().endsWith("ask him nothing about rounds, risk or cuts.")).toBe(true);
  expect(t.sent[0].rules).toBeUndefined();
  expect(prompt(t.sent[0], "reviewer").system).toContain(SEVERITY_TEST);
});

test("the six classes replace the serious list; the cause rule and the follow-up line stay word for word", () => {
  const [cause, , serious, follow] = SEVERITY_TEST.split("\n");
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

test("today's parser is the one it was; only the runner under the two-round rules reads a class", async () => {
  // The reviewer's two examples come first: unmarked before, so a fix-only round counted each as serious. Still so.
  const f = marks(["SERIOUS 1: a tap is lost", "FOLLOW-UP 2: a tap is lost", "[SERIOUS 2]: a key is logged", "SERIOUS: plain", "FOLLOW-UP: wording", "Serious - 2 files are lost", "SERIOUS 9: no class"]);
  expect(shown(f)).toEqual([["", 0, "SERIOUS 1: a tap is lost"], ["", 0, "FOLLOW-UP 2: a tap is lost"], ["", 0, "[SERIOUS 2]: a key is logged"],
    ["serious", 0, "plain"], ["follow-up", 0, "wording"], ["serious", 0, "2 files are lost"], ["", 0, "SERIOUS 9: no class"]]);
  expect(shown(f.map(readMark))).toEqual(shown(f));
  // The class reader: a serious mark's class only, never a follow-up's, never a mark already read.
  expect(shown(f.map(readClass))).toEqual([["serious", 1, "a tap is lost"], ["", 0, "FOLLOW-UP 2: a tap is lost"], ["serious", 2, "a key is logged"],
    ["serious", 0, "plain"], ["follow-up", 0, "wording"], ["serious", 0, "2 files are lost"], ["", 0, "SERIOUS 9: no class"]]);
  for (const rules of [undefined, "two-round"] as const) {
    const t = rig(rules, "SERIOUS 1: a tap is lost");
    await t.go({ id: "mk-1" });
    expect(t.kept("mk-1").seats[0].findings[0]).toEqual(rules ? { rank: 1, problem: "a tap is lost", fix: "fix it", severity: "serious", cls: 1 }
      : { rank: 1, problem: "SERIOUS 1: a tap is lost", fix: "fix it" });
    const u = rig(rules, "FOLLOW-UP 2: a tap is lost");   // unmarked under both: a fix-only round counts it as serious
    await u.go({ id: "fu-1" });
    await u.go({ id: "fu-2", ...(rules ? { close: "no second try" } : {}) });
    expect(u.rounds().changes["pr-50"].rounds[1].serious).toBe(1);
  }
});

test("two-round: the last round's brief names what a hold does next, and the hold keeps and relays it", async () => {
  const t = rig("two-round");
  expect(await t.go({ id: "sv-1", successor: "claude/too-early" })).toBeNull();   // not the last round: nothing is kept
  expect(t.rounds().changes["pr-50"].rounds[0].next).toBeUndefined();
  expect(t.sent[0].rules).toBe("two-round");
  expect(await t.go({ id: "sv-2" })).toContain("last round for pr-50 (2 of 2)");
  expect(await t.go({ id: "sv-2", successor: "claude/lane-two", close: "no second try" })).toContain("exactly one of successor");
  expect(await t.go({ id: "sv-2", successor: "main" })).toContain("successor must be the branch");
  for (const close of ["two\nlines", "   ", ` ${"x".repeat(161)} `, 5 as any]) expect(await t.go({ id: "sv-2", close })).toContain("close must be one line");
  expect(t.rounds().changes["pr-50"].rounds.length).toBe(1);
  expect(await t.go({ id: "sv-2", successor: "claude/lane-two" })).toBeNull();
  const d = decisionOf(t.rounds(), "pr-50")!;
  expect([d.round, d.serious, d.successor, "close" in d]).toEqual([2, 1, "claude/lane-two", false]);
  expect(t.held().endsWith(" Its second version starts now, in this same step: a Build on claude/lane-two, a different design.")).toBe(true);
  expect(await t.go({ id: "sv-x", close: "x" })).toContain("has had 2 outside review rounds");
  // The stored brief never carries the two fields, so the privacy check reads what it always did.
  expect(Object.keys(t.kept("sv-2").brief).every((k) => Object.hasOwn(BRIEF_FIELDS, k))).toBe(true);
  expect(privacyCheck(brief({ close: "fine" }), "Acme Corp\n")).toMatchObject({ ok: false });   // not a stored brief's field
  expect(privacyCheck(brief(), "Acme Corp\n")).toEqual({ ok: true });
  expect(privacyCheck(brief({ body: "It names Acme Corp." }), "Acme Corp\n")).toMatchObject({ ok: false });
  expect(splitNext(brief({ close: " why " }), "two-round")).toEqual({ j: brief(), next: { close: "why" } });
  expect(await t.go({ id: "sv-y", pr: PRN(51), second_of: "pr-50" } as any)).toBe(`not a brief: ${UNKNOWN_FIELD}. Nothing was queued.`);
  // A closure: the reason is trimmed before it is checked, kept, and named in what Cain hears.
  const k = rig("two-round");
  await k.go({ id: "ck-1" });
  expect(await k.go({ id: "ck-2", close: `  ${"x".repeat(160)}  ` })).toBeNull();
  const e = decisionOf(k.rounds(), "pr-50")!;
  expect([e.close, "successor" in e]).toEqual(["x".repeat(160), false]);
  expect(k.held().endsWith(` Its item closes now, in this same step, with the reason its last brief gave: "${"x".repeat(160)}".`)).toBe(true);
});

test("two-round: a hold takes what the round that caused it named, never an earlier round's", async () => {
  const clean = rig("two-round", "FOLLOW-UP: wording");
  await clean.go({ id: "ok-1" });
  expect(await clean.go({ id: "ok-2", successor: "claude/other" })).toBeNull();
  expect(decisionOf(clean.rounds(), "pr-50")).toBeNull();   // a clean last round holds nothing
  // Round 2 named a successor and held. A later round that named nothing is lost and holds again: the new hold is
  // that round's, with no second version, and the other field is cleared, not inherited.
  const t = rig("two-round");
  await t.go({ id: "nn-1" });
  await t.go({ id: "nn-2", successor: "claude/lane-two" });
  const r = t.rounds();
  expect(r.changes["pr-50"].decision).toMatchObject({ round: 2, successor: "claude/lane-two" });
  r.changes["pr-50"].rounds.push({ id: "nn-3", at: "2026-12-20T16:00:00Z", kind: "fixes", state: "started" });
  writeRounds(t.cfg.roundsFile!, r);
  await new Runner({ ...t.cfg, roundCap: 3 }, { seats: {}, log: () => {} }).tick();   // a start finds nn-3 lost: it never ran
  const d = decisionOf(t.rounds(), "pr-50")!;
  expect([d.round, d.lost, d.close, "successor" in d]).toEqual([3, true, NO_NEXT, false]);
  expect(t.held().endsWith(" Its last round named neither a second version nor a reason to close, so its item closes now, in this same step.")).toBe(true);
});

test("two-round: a held change has no cut check; today's is untouched", () => {
  const cutBrief = { id: "cut-1", pr: PRN(50), cut: "x", cut_head: "a".repeat(40) } as any;
  expect(rig("two-round").runner.admitCutCheck(cutBrief)).toBe("refused: under the two-round rules a held change ends in its successor or a closure, so it has no cut check. Nothing was queued.");
  expect(rig().runner.admitCutCheck(cutBrief)).not.toContain("two-round");
});

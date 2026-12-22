// Cain 0.16.0: the review-round cap and the usage guard, run in code (review/rounds.ts, review/runner.ts,
// guard.ts, plan-usage.ts, link/cap.ts, hooks/remote-trigger.ts). The owner's rule: at most three outside
// review rounds a change; if the third still finds something serious, one decision (ship it with that
// risk, or hold it), never a fourth round. And "other" work never spends the reserve.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LABELS as CORE_LABELS, accountRuns, blankEarlierNumbers, earlierCheck, estimate, luhnCard, normalizeText, outbound, prepareEarlier, prompt, parseBrief, resultJson, roundLine, seriousLeft, validateAnswer, verdictsMd, type Brief } from "../rootfs/opt/cain/review/core.ts";
import { TermsUnreadable, loadTerms, newReview, privacyCheck, reviewCheck, termsDigest } from "../rootfs/opt/cain/review/core.ts";
import { diffBody } from "../rootfs/opt/cain/review/diff.ts";
import { cutDiffPart } from "../rootfs/opt/cain/review/cut.ts";
import { DEFAULTS, GEMINI_OUT, RECHECK_CHANGED, RECHECK_NO_ROUNDS, RECHECK_NO_SOURCE, Runner, maxOutFor, loadReview, readTerms, saveReview, type RunnerConfig } from "../rootfs/opt/cain/review/runner.ts";
import { admit, countedRounds, decisionOf, emptyRounds, readRounds, type DecisionRec } from "../rootfs/opt/cain/review/rounds.ts";
import type { SeatAnswer, SeatFn, SeatInput } from "../rootfs/opt/cain/review/seats/common.ts";
import { LABELS, decide as guardDecide, guard, guardLines, readings, seatsLeft } from "../rootfs/opt/cain/guard.ts";
import { readPlanUsage, type PlanReading } from "../rootfs/opt/cain/plan-usage.ts";
import { DECISION_OPTIONS, HOLD, RISK, armedFor, capStateFor, namesRoundPastCap } from "../rootfs/opt/cain/link/cap.ts";
import { ROOT_ROUTES, CAIN_ROUTES, routeAllowed } from "../rootfs/opt/cain/link/auth.ts";
import { BUILD, decide as hookDecide } from "../rootfs/opt/cain/hooks/remote-trigger.ts";
import { keeperHolds, PR, rig, SHA1 } from "./link-rig";

const NOW = new Date("2026-11-21T15:00:00Z");
const TERMS = "# terms\nAcme Corp\n";
const PRN = (n: number) => `https://github.com/HyndeSyte/harness/pull/${n}`;
const brief = (over: Partial<Brief> = {}): Brief => ({
  id: "2026-11-21-cap-a", topic: "The round cap in code", question: "Is this sound?", body: "Keep the cap in the runner.",
  needs_facts: false, consequential: false, seats: ["gemini"], pr: PRN(40), label: "core", ...over,
});
const fresh = (): PlanReading => ({ fraction: 0.1, at: NOW.toISOString(), reason: "test", tokens_week: 1, files: 1 });

function runnerRig(o: { seat?: (i: SeatInput) => Promise<SeatAnswer>; guard?: boolean; cap?: number; plan?: () => PlanReading; claude?: SeatFn; openai?: SeatFn } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "cap-"));
  const cfg: RunnerConfig = { ...DEFAULTS, queueDir: join(dir, "q"), spendFile: join(dir, "spend.json"), healthFile: join(dir, "health.json"),
    termsFile: join(dir, "terms.txt"), recordQueue: join(dir, "record-queue"), relayFile: join(dir, "relay.queue"),
    roundsFile: join(dir, "rounds.json"), roundCap: o.cap ?? 3, settingsFile: join(dir, "settings.json"),
    ...(o.guard ? { guardLog: join(dir, "guard.log") } : {}) };
  writeFileSync(cfg.termsFile, TERMS);
  const calls: SeatInput[] = [];
  const seat: SeatFn = async (i) => { calls.push(i); return (o.seat ?? (async () => ({ verdict: "approve", findings: [], model: "m", cost_usd: 0.01 })))(i); };
  const posted: DecisionRec[] = [];
  let clock = NOW;
  const runner = new Runner(cfg, { seats: { gemini: seat, ...(o.claude ? { claude: o.claude } : {}), ...(o.openai ? { openai: o.openai } : {}) }, now: () => clock, rand: () => 0.5, log: () => {},
    plan: o.plan ?? fresh });
  runner.writeSettings();
  const relays = () => existsSync(cfg.relayFile) ? readFileSync(cfg.relayFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l).text as string) : [];
  return { dir, cfg, runner, calls, posted, relays, later: (ms: number) => { clock = new Date(clock.getTime() + ms); },
    rounds: () => readRounds(cfg.roundsFile!)!, get: (id: string) => loadReview(cfg.queueDir, id)! };
}
const finding = (problem: string) => ({ rank: 1, problem, fix: "fix it" });
const answerWith = (...problems: string[]) => async (): Promise<SeatAnswer> =>
  ({ verdict: problems.length ? "approve_with_changes" : "approve", findings: problems.map(finding), model: "m", cost_usd: 0.01 });
// Cain 0.30.4, second round: digit fixtures are built at runtime (a repeated digit, a computed Luhn digit), so a
// fixture means what its test names even after the repository's own privacy tooling has read the file.
const D = (d: number, n: number) => String(d).repeat(n);
const FLOAT = `0.${D(3, 1)}${D(0, 15)}4`;                                  // a quoted float, 0.3 then fifteen zeros then 4
const luhnOf = (body: string) => { for (let c = 0; c < 10; c++) if (luhnCard(body + c)) return body + c; throw new Error("no Luhn digit"); };
const CARD = luhnOf(`4${D(1, 14)}`);                                         // sixteen digits, Luhn-valid
const DATE = `${D(2, 1)}${D(0, 1)}${D(2, 1)}${D(5, 1)}${D(0, 1)}${D(3, 1)}${D(0, 1)}${D(5, 1)}`;   // 2025-03-05, a valid date
const SPACED = (run: string) => run.match(/.{1,4}/g)!.join(" ");
const SSN = `${D(1, 3)}-${D(4, 2)}-${D(6, 4)}`;
const PHONE = `${D(5, 3)}-${D(8, 3)}-${D(7, 4)}`;
// Cain 0.30.6: the email fixtures are built at runtime too, so this file holds no literal address.
const AT_SIGN = String.fromCharCode(64);
const EMAIL = ["someone", "notexample.com"].join(AT_SIGN);     // not a domain reserved for examples: it blocks
const unexcused = (sent: string[]) => sent.flatMap((f) => accountRuns(normalizeText(f)).filter((r) => !r.excused));

describe("A: the runner counts rounds per change and refuses past the cap", () => {
  test("three rounds go, the fourth is refused with the count and the rule, under a new id too", async () => {
    const t = runnerRig();
    expect(t.runner.admitAndQueue(brief({ id: "cap-r1" }))).toBeNull(); await t.runner.tick();
    expect(t.runner.admitAndQueue(brief({ id: "cap-r2" }))).toBeNull(); await t.runner.tick();          // fixes by default now
    expect(t.runner.admitAndQueue(brief({ id: "cap-r3", round_kind: "fixes" }))).toBeNull();
    expect(t.get("cap-r2")).toMatchObject({ change: "pr-40", round: 2, cap: 3, round_kind: "fixes" });
    const why = t.runner.admitAndQueue(brief({ id: "cap-r4-new-id" }))!;
    expect(why).toContain("pr-40 has had 3 outside review rounds");
    expect(why).toContain("the owner's rule allows at most 3");
    expect(loadReview(t.cfg.queueDir, "cap-r4-new-id")).toBeNull();
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(3);
  });

  test("a replacement pull request carries the count over, and so does going back to the old one", async () => {
    const t = runnerRig();
    t.runner.admitAndQueue(brief({ id: "rep-1" })); await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "rep-2" })); await t.runner.tick();
    // The same scope moves to pull request 41: one round left between them.
    expect(t.runner.admitAndQueue(brief({ id: "rep-3", pr: PRN(41), supersedes: PRN(40) }))).toBeNull();
    expect(t.get("rep-3")).toMatchObject({ change: "pr-41", round: 3, round_kind: "fixes" });
    expect(t.runner.admitAndQueue(brief({ id: "rep-4", pr: PRN(41) }))).toContain("has had 3");
    expect(t.runner.admitAndQueue(brief({ id: "rep-5", pr: PRN(40) }))).toContain("has had 3");
    expect(t.runner.admitAndQueue(brief({ id: "rep-6", pr: PRN(42), supersedes: PRN(41) }))).toContain("has had 3");
  });

  test("a plan's change key counts the same way, and the count survives a restart", async () => {
    const t = runnerRig();
    const plan = { pr: undefined, change: "garden-plan" };
    for (const id of ["gp-1", "gp-2", "gp-3"]) { expect(t.runner.admitAndQueue(brief({ id, ...plan }))).toBeNull(); await t.runner.tick(); }
    const again = new Runner(t.cfg, { seats: {}, now: () => NOW, log: () => {} });
    expect(again.admitAndQueue(brief({ id: "gp-4", ...plan }))).toContain("garden-plan has had 3");
    expect(again.admitAndQueue(brief({ id: "gp-5", pr: undefined, change: "garden-plan-v2", supersedes: "garden-plan" }))).toContain("has had 3");
  });

  test("a brief names its change; a full second round and a fix-only first round are refused", async () => {
    const t = runnerRig();
    expect(t.runner.admitAndQueue(brief({ id: "nc-1", pr: undefined }))).toContain("names the change it reviews");
    expect(t.runner.admitAndQueue(brief({ id: "nc-2", round_kind: "fixes" }))).toContain("nothing to check fixes against");
    t.runner.admitAndQueue(brief({ id: "nc-3" })); await t.runner.tick();
    expect(t.runner.admitAndQueue(brief({ id: "nc-4", round_kind: "full" }))).toContain("fix-only round");
  });

  test("a round blocked for privacy sent nothing and doesn't count", async () => {
    const t = runnerRig();
    t.runner.admitAndQueue(brief({ id: "pv-1", body: "Plan for Acme Corp" }));
    await t.runner.tick();
    expect(t.get("pv-1").status).toBe("blocked: privacy");
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(0);
    expect(admit(t.rounds(), brief({ id: "pv-2" }), 3)).toMatchObject({ ok: true, round: 1, kind: "full" });
  });

  // Cain 0.18.1, narrowed: over the earlier findings the email, phone and SSN-shaped patterns and the owner's
  // terms list all run; only the account-or-card pattern is relaxed, for a digit run glued to an identifier or
  // a valid year-month-day date. The brief still gets every built-in pattern and the list.
  test("earlierCheck lets a tool name ending in a date through", () => {
    expect(earlierCheck(["Claude: the web_search_20250305 tool is pinned"], TERMS)).toEqual({ ok: true });
    expect(earlierCheck(["Claude: pinned since 20250305, see the tool list"], TERMS)).toEqual({ ok: true });
    expect(earlierCheck(undefined, null)).toEqual({ ok: true });
  });
  test("earlierCheck still blocks a phone-shaped number in the earlier findings", () => {
    expect(earlierCheck(["Gemini: call 555-867-5309 about it"], TERMS)).toEqual({ ok: false, why: ["a phone number in the earlier findings"] });
  });
  test("earlierCheck still blocks an SSN-shaped number in the earlier findings", () => {
    expect(earlierCheck(["Gemini: the form shows 123-45-6789"], TERMS)).toEqual({ ok: false, why: ["an SSN-shaped number in the earlier findings"] });
  });
  test("earlierCheck still blocks an email address in the earlier findings", () => {
    expect(earlierCheck([`Gemini: mail ${EMAIL}`], TERMS)).toEqual({ ok: false, why: ["an email address in the earlier findings"] });
  });
  test("earlierCheck still blocks a bare eight-digit run, a run that isn't a date, and a spaced card number", () => {
    const acct = { ok: false, why: ["an account or card number in the earlier findings"] };
    expect(earlierCheck(["Gemini: the account is 12345678"], TERMS)).toEqual(acct);
    expect(earlierCheck(["Gemini: the number 20251345 is wrong"], TERMS)).toEqual(acct);      // month 13: not a date
    expect(earlierCheck(["Gemini: the number 20250230 is wrong"], TERMS)).toEqual(acct);      // Feb 30: not a date
    expect(earlierCheck(["Gemini: card 4111 1111 1111 1111"], TERMS)).toEqual(acct);
    expect(earlierCheck(["Gemini: web_search_20250305 and then 12345678"], TERMS)).toEqual(acct);  // one excused run doesn't excuse the next
    expect(earlierCheck(["Gemini: tool 12345678"], TERMS)).toEqual(acct);                      // a space before it: not glued
  });
  test("earlierCheck still blocks a private term, and fails closed without a list", () => {
    expect(earlierCheck(["Gemini: the plan names Acme Corp"], TERMS)).toEqual({ ok: false, why: ["private term on line 2 of the list, in the earlier findings"] });
    expect(earlierCheck(["Gemini: anything"], null)).toMatchObject({ ok: false });
  });

  test("a fix-only round whose earlier findings hold an eight-digit date-shaped string is admitted and sent", async () => {
    const t = runnerRig({ seat: answerWith("The web_search_20250305 tool name is pinned; move it to settings.") });
    t.runner.admitAndQueue(brief({ id: "dg-1" }));
    await t.runner.tick();
    expect(t.runner.admitAndQueue(brief({ id: "dg-2", body: "Fix: the tool name is read from settings." }))).toBeNull();
    await t.runner.tick();
    const r = t.get("dg-2");
    expect(r.round_kind).toBe("fixes");
    expect(r.status).not.toBe("blocked: privacy");
    expect(t.calls.length).toBe(2);
    expect(t.calls[1].brief.earlier).toEqual(["Gemini: The web_search_20250305 tool name is pinned; move it to settings."]);
  });

  test("a fix-only round whose earlier findings hold a private term is still blocked, the line named, and doesn't count", async () => {
    const t = runnerRig({ seat: answerWith("The note mentions Acme Corp by name.") });
    t.runner.admitAndQueue(brief({ id: "et-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "et-2", body: "Fix: the name is gone." }));
    await t.runner.tick();
    const r = t.get("et-2");
    expect(r.status).toBe("blocked: privacy");
    expect(r.blocked_why).toEqual(["private term on line 2 of the list, in the earlier findings"]);
    expect(t.calls.length).toBe(1);
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
  });

  test("a brief holding an eight-digit run is still blocked before anything is sent", async () => {
    const t = runnerRig();
    t.runner.admitAndQueue(brief({ id: "bd-1", body: "Pin the web_search_20250305 tool." }));
    await t.runner.tick();
    expect(t.get("bd-1").status).toBe("blocked: privacy");
    expect(JSON.stringify(t.get("bd-1"))).toContain("an account or card number");
    expect(t.calls.length).toBe(0);
  });

  // Cain 0.30.4: in a fix-only round a number-like run in the earlier findings (the reviewers' own words) is
  // blanked to [number] before they are checked and sent, instead of blocking the round. Before, these were blocked.
  test("a fix-only round whose earlier findings hold a quoted float goes out, the digits blanked, the count kept", async () => {
    const t = runnerRig({ seat: answerWith(`The total prints $${FLOAT} instead of $0.30.`) });
    t.runner.admitAndQueue(brief({ id: "fl-1" }));
    await t.runner.tick();
    expect(t.runner.admitAndQueue(brief({ id: "fl-2", body: "Fix: the total is rounded to cents." }))).toBeNull();
    await t.runner.tick();
    const r = t.get("fl-2");
    expect(r.status).not.toBe("blocked: privacy");
    expect(t.calls.length).toBe(2);
    const sent = t.calls[1].brief.earlier!;
    expect(sent).toEqual(["Gemini: The total prints $0.[number] instead of $0.30."]);
    expect(JSON.stringify(sent)).not.toContain(FLOAT.slice(2));
    expect(JSON.stringify(t.calls[1].brief)).not.toContain(FLOAT.slice(2));
    expect(r.earlier_blanked).toBe(1);
    expect(r.earlier).toEqual(sent);                                     // what was checked is what was sent
    expect(verdictsMd(r)).toContain("Earlier findings: 1 number-like run blanked to [number]");
    expect(verdictsMd(r).split("| Seat |")[0]).not.toContain(FLOAT.slice(2));   // the count only (this round's own findings follow)
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(2);
  });
  test("a fix-only round whose earlier findings hold a bare eight-digit run goes out with it blanked", async () => {
    const t = runnerRig({ seat: answerWith(`Reference ${D(1, 2)}${D(2, 3)}${D(5, 3)} in the log.`) });
    t.runner.admitAndQueue(brief({ id: "bn-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "bn-2", body: "Fix: the reference is gone." }));
    await t.runner.tick();
    expect(t.get("bn-2").status).not.toBe("blocked: privacy");
    expect(t.calls.length).toBe(2);
    expect(t.calls[1].brief.earlier).toEqual(["Gemini: Reference [number] in the log."]);
    expect(t.get("bn-2").earlier_blanked).toBe(1);
  });
  // Cain 0.18.1, second review: the glued-identifier excuse is narrowed to an eight-digit valid date; 0.30.4: the rest is blanked.
  test("a Luhn-valid card number in the earlier findings, glued or spaced, is blanked and never sent", async () => {
    const t = runnerRig({ seat: answerWith(`The log prints card_${CARD} in full.`, `The receipt shows ${SPACED(CARD)}.`) });
    t.runner.admitAndQueue(brief({ id: "gl-1" }));
    await t.runner.tick();
    expect(t.runner.admitAndQueue(brief({ id: "gl-2", body: "Fix: the log masks it." }))).toBeNull();
    await t.runner.tick();
    expect(t.get("gl-2").status).not.toBe("blocked: privacy");
    expect(t.calls.length).toBe(2);
    expect(t.calls[1].brief.earlier).toEqual(["Gemini: The log prints card_[number] in full.", "Gemini: The receipt shows [number]."]);
    const out = JSON.stringify(t.calls.map((c) => c.brief));
    expect(out).not.toContain(CARD);
    expect(out).not.toContain(SPACED(CARD).slice(0, 9));
    expect(unexcused(t.calls[1].brief.earlier!)).toEqual([]);           // no account match left that isn't an excused date
    expect(luhnCard(CARD)).toBe(true);                                   // the fixture is the card number it names
    expect(t.get("gl-2").earlier_blanked).toBe(2);
    expect(JSON.stringify(t.get("gl-2").earlier)).not.toContain(CARD);
  });
  test("a fix-only round whose earlier findings glue a 12-digit run to an underscore goes out with it blanked", async () => {
    const t = runnerRig({ seat: answerWith(`The key is account_${D(1, 6)}${D(9, 6)} in the config.`) });
    t.runner.admitAndQueue(brief({ id: "gu-1" }));
    await t.runner.tick();
    expect(t.runner.admitAndQueue(brief({ id: "gu-2", body: "Fix: the key is gone." }))).toBeNull();
    await t.runner.tick();
    expect(t.calls.length).toBe(2);
    expect(t.calls[1].brief.earlier).toEqual(["Gemini: The key is account_[number] in the config."]);
  });
  test("an eight-digit valid date in the earlier findings still passes unblanked, beside a run that is blanked", async () => {
    const t = runnerRig({ seat: answerWith(`The web_search_${DATE} tool returns ${FLOAT} here.`) });
    t.runner.admitAndQueue(brief({ id: "dd-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "dd-2", body: "Fix: rounded." }));
    await t.runner.tick();
    expect(t.calls.length).toBe(2);
    expect(t.calls[1].brief.earlier).toEqual([`Gemini: The web_search_${DATE} tool returns 0.[number] here.`]);
    expect(t.calls[1].brief.earlier![0]).toContain(`web_search_${DATE} tool`);   // the date itself, verbatim
    expect(unexcused(t.calls[1].brief.earlier!)).toEqual([]);
    expect(t.get("dd-2").earlier_blanked).toBe(1);
  });
  test("an email, a phone number, an SSN-shaped number or a private term in the earlier findings still blocks, nothing sent, beside a blanked run", async () => {
    const cases = [
      ["em", `Mail ${EMAIL} the ${FLOAT} total.`, "an email address in the earlier findings"],
      ["ph", `Call ${PHONE} about the ${FLOAT} total.`, "a phone number in the earlier findings"],
      ["ss", `The form shows ${SSN} and the ${FLOAT} total.`, "an SSN-shaped number in the earlier findings"],
      ["pt", `The note names Acme Corp and the ${FLOAT} total.`, "private term on line 2 of the list, in the earlier findings"],
    ] as const;
    expect(cases.length).toBe(4);
    for (const [id, words, why] of cases) {
      const t = runnerRig({ seat: answerWith(words) });
      t.runner.admitAndQueue(brief({ id: `${id}-1` }));
      await t.runner.tick();
      t.runner.admitAndQueue(brief({ id: `${id}-2`, body: "Fix: gone." }));
      await t.runner.tick();
      const r = t.get(`${id}-2`);
      expect(r.status).toBe("blocked: privacy");
      expect(r.blocked_why).toEqual([why]);                              // the account pattern no longer names it
      expect(t.calls.length).toBe(1);
      expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
    }
  });
  // Cain 0.30.4, second round: every check but the account one runs over the findings as they were, before any
  // run is blanked, so a blanked run can't break up what it would have caught. Each of these overlaps a run the
  // account pattern matches (the SSN-shaped one can't: that pattern refuses a hyphen beside or inside a run, so
  // it sits beside one). Each blocks, the reason named, nothing sent to any seat, no findings kept.
  const LOCAL = `alice${D(1, 2)}${D(2, 3)}${D(5, 3)}`;                // a local part ending in eight digits
  const TERM = `Vault ${D(3, 9)}`;                                       // a private term with nine digits in it
  const INTL = `+${D(4, 2)} ${D(2, 2)} ${D(7, 4)} ${D(9, 4)}`;
  // Cain 0.30.6: each overlap fixture also carries a separate float elsewhere in the same finding. A finding whose
  // overlap blocks is rejected before any blanking (prepareEarlier checks the findings as they were first), so
  // the round never blanks it: the float is shown blanked only by the standalone blankEarlierNumbers call below.
  const TAIL = ` and the ${FLOAT} total.`;
  for (const [id, name, words, why, digits] of [
    ["oe", "an email whose local part ends in a run that is blanked", `Mail ${LOCAL}${AT_SIGN}notexample.com about it${TAIL}`, "an email address in the earlier findings", D(1, 2) + D(2, 3)],
    ["ot", "a private term whose digits are a run that is blanked", `The config names ${TERM} in full${TAIL}`, "private term on line 3 of the list, in the earlier findings", D(3, 9)],
    ["op", "a spaced phone number, itself a run that is blanked", `Call ${D(5, 3)} ${D(8, 3)} ${D(7, 4)} about it${TAIL}`, "a phone number in the earlier findings", `${D(8, 3)} ${D(7, 4)}`],
    ["oi", "an international phone number, mostly a run that is blanked", `Call ${INTL} about it${TAIL}`, "a phone number in the earlier findings", `${D(7, 4)} ${D(9, 4)}`],
    // The account pattern refuses a hyphen beside or inside a run, so no blanked run can reach an SSN-shaped
    // number: this one sits right beside a card number that is blanked.
    ["os", "an SSN-shaped number beside a blanked card number", `The form shows ${SSN} ${SPACED(CARD)} in full${TAIL}`, "an SSN-shaped number in the earlier findings", SSN],
  ] as const) {
    test(`${name}: checked before the blanking, it blocks the round, nothing sent to any seat, nothing kept`, async () => {
      const terms = `${TERMS}${TERM}\n`;
      // Checked only after blanking (the bug this guards against), each but the SSN-shaped one would go out.
      if (id !== "os") expect(earlierCheck(blankEarlierNumbers([words]).earlier, terms)).toEqual({ ok: true });
      // Standalone only: blankEarlierNumbers on its own blanks the separate float. The round itself rejects the
      // finding before any blanking, on the overlap.
      const b = blankEarlierNumbers([words]);
      expect(b.earlier[0]).toContain("the 0.[number] total.");
      expect(b.earlier[0]).not.toContain(FLOAT.slice(2));
      expect(b.blanked).toBeGreaterThanOrEqual(1);
      expect(prepareEarlier([words], terms)).toEqual({ ok: false, why: [why] });
      const t = runnerRig({ seat: answerWith(words) });
      writeFileSync(t.cfg.termsFile, terms);
      t.runner.admitAndQueue(brief({ id: `${id}-1` }));
      await t.runner.tick();
      expect(t.runner.admitAndQueue(brief({ id: `${id}-2`, body: "Fix: gone." }))).toBeNull();
      await t.runner.tick();
      const r = t.get(`${id}-2`);
      expect(r.status).toBe("blocked: privacy");
      expect(r.blocked_why).toEqual([why]);
      expect(t.calls.length).toBe(1);                                   // the first round only: nothing sent to any seat
      expect(r.earlier).toBeUndefined();                                // no findings kept, blanked or not
      expect(JSON.stringify(r)).not.toContain(digits);
      expect(JSON.stringify(r)).not.toContain(FLOAT.slice(2));
      expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);        // blocked, so it doesn't count, as before
    });
  }
  // An address at a domain reserved for examples (RFC 2606, 6761) is masked in the earlier findings; no other is.
  const at = (l: string, d: string) => l + AT_SIGN + d;
  test("earlier findings with example addresses go out masked: checked as sent, the source round's record unchanged", async () => {
    const words = [`A reply to ${at("alice", "example.com")} and <${at("bob", "mail.Example.org")}>, prints ${FLOAT}.`, `Not ${at("x", "example.net")}.`];
    const t = runnerRig({ seat: answerWith(...words) });
    t.runner.admitAndQueue(brief({ id: "ex-1" }));
    await t.runner.tick();
    const file = join(t.cfg.queueDir, "ex-1.json"), kept = readFileSync(file, "utf8");
    expect(t.runner.admitAndQueue(brief({ id: "ex-2", body: "Fix: gone." }))).toBeNull();
    writeFileSync(t.cfg.termsFile, `${TERMS}Globex\n`);                 // so the send prepares them again and compares
    await t.runner.tick();
    const sent = ["Gemini: A reply to [email] and <[email]>, prints 0.[number].", "Gemini: Not [email]."];
    expect(t.calls.length).toBe(2);
    expect(t.calls[1].brief.earlier).toEqual(sent);
    expect(t.get("ex-2").earlier).toEqual(sent);
    expect(earlierCheck(sent, TERMS)).toEqual({ ok: true });
    expect(readFileSync(file, "utf8")).toBe(kept);
    expect(kept).toContain(at("alice", "example.com"));
  });
  test("only a whole address at a reserved domain is masked; a lookalike, a longer one or one beside it still blocks", () => {
    const mail = "an email address in the earlier findings";
    for (const d of ["example.com", "EXAMPLE.net", "example.org", "a.b.example.com", "corp.example", "x.test", "a.x.invalid", "app.localhost"])
      expect(prepareEarlier([`to '${at("abc", d)}'. Then`], TERMS)).toEqual({ ok: true, earlier: ["to '[email]'. Then"], blanked: 0 });
    for (const w of [at("a", "example.com.evil.net"), at("a", "notexample.com"), at("a", "my-example.com"), at("a", "example.co"), at("a", "x.tests"),
      at("a", "x.test.net"), at("a", "example.com-x.net"), at("a", "example.com..evil.net"), at("a", "example.com\u200B.evil.net"), at("a", "example.com\u00E9.net"),
      at("a1", "example.com"), at("a.b", "example.org"), at("a+tag", "x.test"), at("m\u00FCller", "example.com"), at("\u738B1", "example.com"), at("e\u0301.b", "x.test"), at("o'neil", "x.test"), at("jo\u2010ann", "x.test"),
      at(at("a", "evil.net"), "example.com"), at(at("a", "example.com"), "evil.net"), at(at("a", "example.com."), "evil.net"),
      `${at("a", "example.com")},${at("b", "evil.net")}`, `${D(1, 4)} ${at(D(2, 4), "example.com")}`])
      expect(prepareEarlier([`to ${w} now`], TERMS)).toEqual({ ok: false, why: [mail] });
    // Each finding on its own, and the check of a cut (earlierCheck alone) and of a brief as before.
    expect(prepareEarlier([`to ${at("a", "example.com")}`, `to ${EMAIL}`], TERMS)).toEqual({ ok: false, why: [mail] });
    expect(earlierCheck([at("a", "example.com")], TERMS, { joined: true })).toEqual({ ok: false, why: [mail] });
    expect(privacyCheck(brief({ body: at("a", "example.com") }), TERMS)).toEqual({ ok: false, why: ["an email address"] });
  });
  test("a private term or a number inside or beside a masked address still blocks, and it is named", () => {
    const terms = `${TERMS}Globex\n${at("sam", "example.com")}\n`, line = (n: number) => `private term on line ${n} of the list, in the earlier findings`;
    for (const [w, why] of [
      [at("globex", "example.com"), line(3)], [at("a", "globex.example"), line(3)], [`Globex ${at("a", "example.com")}`, line(3)],
      [`Acme Corp<${at("a", "example.com")}>`, line(2)], [at("sam", "example.com"), line(4)],
      [at(PHONE, "example.com"), "a phone number in the earlier findings"], [at(SSN, "example.com"), "an SSN-shaped number in the earlier findings"],
    ]) expect(prepareEarlier([w], terms)).toEqual({ ok: false, why: ["an email address in the earlier findings", why] });
    expect(prepareEarlier([at("a", "example.com")], null)).toMatchObject({ ok: false });   // no list: fails closed
  });
  test("masking stays fast on long unbroken text", () => {
    const n = 50_000, t0 = performance.now();
    for (const w of ["a".repeat(n), at("a", "b".repeat(n)), at("a", "b.".repeat(n / 2)), at("a", "").repeat(n / 2), at("a", "example.com") + ".".repeat(n)]) prepareEarlier([w], TERMS);
    expect(performance.now() - t0).toBeLessThan(1_000);
  });
  // Cain 0.30.6: the private-terms list is read again at send time. A term added after the round was taken is
  // checked against the earlier findings as they were, not only against the blanked text.
  test("a term added between admission and send that overlaps a blanked run blocks the round, nothing sent", async () => {
    const t = runnerRig({ seat: answerWith(`The config names ${TERM} in full.`, `The total prints ${FLOAT}.`) });
    t.runner.admitAndQueue(brief({ id: "tl-1" }));
    await t.runner.tick();
    expect(t.runner.admitAndQueue(brief({ id: "tl-2", body: "Fix: gone." }))).toBeNull();
    // Admitted under the old list: the run in the term was blanked, so the term alone no longer matches the text kept.
    expect(t.get("tl-2").earlier).toEqual(["Gemini: The config names Vault [number] in full.", "Gemini: The total prints 0.[number]."]);
    writeFileSync(t.cfg.termsFile, `${TERMS}${TERM}\n`);
    expect(earlierCheck(t.get("tl-2").earlier, `${TERMS}${TERM}\n`)).toEqual({ ok: true });   // the blanked text alone would pass
    await t.runner.tick();
    const r = t.get("tl-2");
    expect(r.status).toBe("blocked: privacy");
    expect(r.blocked_why).toEqual(["private term on line 3 of the list, in the earlier findings"]);
    expect(t.calls.length).toBe(1);                                     // nothing sent to any seat
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
  });
  test("a list changed between admission and send by an unrelated term: the findings are prepared again and go out as kept", async () => {
    const t = runnerRig({ seat: answerWith(`The total prints ${FLOAT}.`) });
    t.runner.admitAndQueue(brief({ id: "tu-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "tu-2", body: "Fix: rounded." }));
    const before = t.get("tu-2").earlier_terms;
    writeFileSync(t.cfg.termsFile, `${TERMS}Globex\n`);
    await t.runner.tick();
    const r = t.get("tu-2");
    expect(r.status).not.toBe("blocked: privacy");
    expect(t.calls.length).toBe(2);
    expect(t.calls[1].brief.earlier).toEqual(["Gemini: The total prints 0.[number]."]);
    expect(r.earlier_terms).not.toBe(before);                           // brought up to date with the list now
  });
  test("a list changed between admission and send while the rounds file can't be read: blocked with that reason, nothing sent, not counted", async () => {
    const t = runnerRig({ seat: answerWith(`The total prints ${FLOAT}.`) });
    t.runner.admitAndQueue(brief({ id: "tr-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "tr-2", body: "Fix: rounded." }));
    const valid = readFileSync(t.cfg.roundsFile!, "utf8");
    writeFileSync(t.cfg.termsFile, `${TERMS}Globex\n`);
    writeFileSync(t.cfg.roundsFile!, "not json");
    await t.runner.tick();
    expect(t.get("tr-2").status).toBe("blocked: privacy");
    expect(t.get("tr-2").blocked_why).toEqual([RECHECK_NO_ROUNDS]);
    expect(RECHECK_NO_ROUNDS).toBe("the review rounds file can't be read, so the earlier findings can't be checked again against the private-terms list as it is now");
    expect(t.calls.length).toBe(1);
    // A valid file back before the count is read: the blocked round is settled as blocked and doesn't count.
    writeFileSync(t.cfg.roundsFile!, valid);
    await t.runner.tick();
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
  });
  // Cain 0.30.6, round 2: the gate runs at every send, with one read of the list. A term added while the first
  // seat's call is out blocks the stand-in that would follow it in the same round, and any send after.
  test("a term added during the first seat's call blocks every later send of that round: no stand-in, no retry", async () => {
    let fixCall = false;
    const claude: SeatFn = async () => { throw new Error("the stand-in must not be called"); };
    const claudeCalls: number[] = [];
    const t = runnerRig({
      seat: async (i) => {
        if (!i.brief.earlier) return answerWith(`The config names ${TERM} in full.`)();
        fixCall = true;
        writeFileSync(join(t.dir, "terms.txt"), `${TERMS}${TERM}\n`);   // the list grows while this call is out
        throw new SeatError("auth", "key refused");                     // the seat is down: a stand-in would follow
      },
      claude: async (i) => { claudeCalls.push(1); return claude(i); },
    });
    t.runner.admitAndQueue(brief({ id: "tg-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "tg-2", body: "Fix: gone." }));
    await t.runner.tick();
    expect(fixCall).toBe(true);
    const r = t.get("tg-2");
    expect(r.status).toBe("blocked: privacy");
    expect(r.blocked_why).toEqual(["private term on line 3 of the list, in the earlier findings"]);
    expect(claudeCalls.length).toBe(0);                                 // the stand-in was never sent anything
    t.later(3 * 3600_000);
    await t.runner.tick();
    expect(claudeCalls.length).toBe(0);
    expect(t.calls.length).toBe(2);                                     // the first round and the one call out
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
  });
  // Cain 0.31.2: two seats of one round out together. The first call is still out when the list grows; the second
  // seat's gate then blocks the round. The first call comes back afterwards, with a cost: the cost is kept, in the
  // review as stored by advance() itself, its answer is not, the seat stays blocked, and nothing more is sent.
  for (const [id, name, late, findings] of [
    ["ca", "answers with a finding", async (): Promise<SeatAnswer> => ({ verdict: "approve_with_changes", findings: [finding("A late finding that must not be kept.")], model: "m", cost_usd: 0.25 }), 1],
    ["cr", "is refused after it was charged", async (): Promise<SeatAnswer> => { throw new SeatError("transient", "cut off after the charge", 0.25); }, 0],
  ] as const) {
    test(`a call still out when another seat's gate blocks the round ${name}: the spend is kept and stored, no answer is, nothing more is sent`, async () => {
      let release!: () => void;
      const held = new Promise<void>((res) => { release = res; });
      const openaiCalls: SeatInput[] = [];
      const t = runnerRig({
        seat: answerWith(`The config names ${TERM} in full.`),            // Gemini: the first round's answer, and nothing after
        openai: async (i) => {
          openaiCalls.push(i);
          writeFileSync(join(t.dir, "terms.txt"), `${TERMS}${TERM}\n`);   // the list grows while this call is out
          await held;                                                     // and the call stays out past the other seat's gate
          return late();
        },
      });
      t.runner.admitAndQueue(brief({ id: `${id}-1` }));
      await t.runner.tick();
      expect(t.runner.admitAndQueue(brief({ id: `${id}-2`, body: "Fix: gone.", seats: ["gemini", "openai"] }))).toBeNull();
      const spent = () => ({ usd: 0, runs: 0, findings: 0, ...t.runner.ledger()[t.runner.month()]?.openai });
      const before = spent();
      const r = t.get(`${id}-2`);
      expect(r.seats.map((s) => s.seat)).toEqual(["openai", "gemini"]);   // the order they go out in
      const going = t.runner.advance(r);                                  // both seats are due in the one pass
      // OpenAI's call is out, and Gemini's gate, run after it went, has already blocked the round.
      expect(openaiCalls.length).toBe(1);
      expect(openaiCalls[0].brief.earlier).toEqual(["Gemini: The config names Vault [number] in full."]);
      expect(r.status).toBe("blocked: privacy");
      expect(r.blocked_why).toEqual(["private term on line 3 of the list, in the earlier findings"]);
      expect(t.get(`${id}-2`).status).toBe("running");                    // as stored when the first call went out
      release();
      await going;
      // What advance() itself left on disk, read back: no tick has saved anything since.
      const kept = t.get(`${id}-2`);
      expect(kept.status).toBe("blocked: privacy");
      expect(kept.blocked_why).toEqual(["private term on line 3 of the list, in the earlier findings"]);
      expect(kept.brief).toBeNull();
      const [openai, gemini] = kept.seats;
      expect(openai).toMatchObject({ seat: "openai", state: "blocked", attempts: 1, cost_usd: 0.25 });
      expect(openai.findings).toBeUndefined();                            // the late answer is not kept
      expect(openai.verdict).toBeUndefined();
      expect(gemini).toMatchObject({ seat: "gemini", state: "blocked", attempts: 0, cost_usd: 0 });
      expect(kept.cost_usd).toBe(0.25);
      expect(JSON.stringify(kept)).not.toContain("A late finding");
      // The spend file has the charge and the run.
      expect(spent().usd).toBeCloseTo(before.usd + 0.25, 6);
      expect(spent().runs).toBe(before.runs + 1);
      expect(spent().findings).toBe(before.findings + findings);
      // Nothing more goes: not the other seat, not a stand-in, not a retry, now or hours later.
      expect(t.calls.length).toBe(1);                                     // Gemini: the first round only
      await t.runner.tick();
      t.later(3 * 3600_000);
      await t.runner.tick();
      expect(openaiCalls.length).toBe(1);
      expect(t.calls.length).toBe(1);
      const after = t.get(`${id}-2`);
      expect(after.status).toBe("blocked: privacy");
      expect(after.cost_usd).toBe(0.25);
      expect(after.seats.map((s) => s.state)).toEqual(["blocked", "blocked"]);
      expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);          // the blocked round doesn't count
      expect(t.rounds().changes["pr-40"].rounds.find((x) => x.id === `${id}-2`)?.blocked).toBe(true);
    });
  }
  // Cain 0.31.2: named for what it proves. The seat is left running and the next tick goes through advance(), whose
  // own gate blocks the round before any pass, so this shows advance()'s gate on a resumed round, not runSeat's gate
  // before each send (the two tests above show that one: only runSeat's gate can stop a send once a pass is under way).
  test("a fix round left mid-call by a restart across a list change is blocked by advance's gate on the next tick, nothing sent", async () => {
    const t = runnerRig({ seat: answerWith(`The config names ${TERM} in full.`) });
    t.runner.admitAndQueue(brief({ id: "tz-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "tz-2", body: "Fix: gone." }));
    // The App stopped mid-call: the seat is left running, its try counted.
    const r0 = t.get("tz-2");
    Object.assign(r0, { status: "running" });
    Object.assign(r0.seats[0], { state: "running", attempts: 1, started_at: NOW.toISOString() });
    saveReview(t.cfg.queueDir, r0);
    writeFileSync(t.cfg.termsFile, `${TERMS}${TERM}\n`);
    const again = new Runner(t.cfg, { seats: { gemini: async (i) => { t.calls.push(i); return answerWith()(); } }, now: () => new Date(NOW.getTime() + 3600_000), rand: () => 0.5, log: () => {}, plan: fresh });
    await again.tick();
    await again.tick();
    const r = t.get("tz-2");
    expect(r.status).toBe("blocked: privacy");
    expect(r.blocked_why).toEqual(["private term on line 3 of the list, in the earlier findings"]);
    expect(t.calls.length).toBe(1);
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
  });
  // Cain 0.30.6, round 2: an unreadable list is told apart from an absent one, and fails closed with its own reason.
  for (const [id, name, make, why] of [
    ["ud", "a folder where the list should be", (f: string) => { rmSync(f); mkdirSync(f); }, "the private-terms list (/data/review-private-terms.txt) is there but can't be read (EISDIR), so nothing can be checked against it"],
    ["uu", "a list that isn't valid UTF-8", (f: string) => writeFileSync(f, Buffer.from([0x41, 0x63, 0x6d, 0x65, 0x0a, 0xff, 0xfe, 0x0a])), "the private-terms list (/data/review-private-terms.txt) is there but isn't valid UTF-8 text, so nothing can be checked against it"],
    ["ua", "no list at all (unchanged)", (f: string) => rmSync(f), "no private-terms list (/data/review-private-terms.txt); Cain writes it before any review goes out"],
  ] as const) {
    test(`${name}: the round is blocked with that reason, no seat called, the round not counted`, async () => {
      const t = runnerRig({ seat: answerWith(`The total prints ${FLOAT}.`) });
      t.runner.admitAndQueue(brief({ id: `${id}-1` }));
      await t.runner.tick();
      t.runner.admitAndQueue(brief({ id: `${id}-2`, body: "Fix: gone." }));
      make(t.cfg.termsFile);
      expect(t.runner.terms() === null).toBe(id === "ua");
      await t.runner.tick();
      const r = t.get(`${id}-2`);
      expect(r.status).toBe("blocked: privacy");
      expect(r.blocked_why).toEqual([why]);
      expect(t.calls.length).toBe(1);
      expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
    });
  }
  // Cain 0.30.6, round 2: the recheck is bound to the findings it was taken from (source round id and their digest
  // before blanking), so a record changed after admission can't stand in for them.
  const bound = async (id: string, change: (t: ReturnType<typeof runnerRig>) => void) => {
    const t = runnerRig({ seat: answerWith(`The total prints ${FLOAT}.`) });
    t.runner.admitAndQueue(brief({ id: `${id}-1` }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: `${id}-2`, body: "Fix: rounded." }));
    expect(t.get(`${id}-2`).earlier_src?.id).toBe(`${id}-1`);
    change(t);
    writeFileSync(t.cfg.termsFile, `${TERMS}Globex\n`);               // then the list changes, so the recheck runs
    await t.runner.tick();
    return t;
  };
  test("the previous round's record edited after admission, then a list change: blocked as changed, nothing sent", async () => {
    const t = await bound("be", (t) => { const p = t.get("be-1"); p.seats[0].findings![0].problem = "The total prints nothing."; saveReview(t.cfg.queueDir, p); });
    expect(t.get("be-2").blocked_why).toEqual([RECHECK_CHANGED]);
    expect(RECHECK_CHANGED).toBe("the earlier findings changed since the round was taken, so they can't be checked again as they were");
    expect(t.calls.length).toBe(1);
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
  });
  test("the previous round's record removed after admission, then a list change: blocked as changed, nothing sent", async () => {
    const t = await bound("bx", (t) => rmSync(join(t.cfg.queueDir, "bx-1.json")));
    expect(t.get("bx-2").blocked_why).toEqual([RECHECK_CHANGED]);
    expect(t.calls.length).toBe(1);
  });
  test("other digits that blank to the same text are caught: blocked as changed, nothing sent", async () => {
    const OTHER = `0.${D(7, 1)}${D(0, 15)}2`;
    expect(blankEarlierNumbers([`The total prints ${OTHER}.`]).earlier).toEqual(blankEarlierNumbers([`The total prints ${FLOAT}.`]).earlier);
    const t = await bound("bd", (t) => { const p = t.get("bd-1"); p.seats[0].findings![0].problem = `The total prints ${OTHER}.`; saveReview(t.cfg.queueDir, p); });
    expect(t.get("bd-2").blocked_why).toEqual([RECHECK_CHANGED]);
    expect(t.calls.length).toBe(1);
  });
  // Cain 0.31.2: "lu" is the list left exactly as it was. A round kept under 0.30.5 has no digest of the list and no
  // source, so it is blocked once whatever the list says: changed by an overlapping term, by an unrelated one, or not at all.
  test("a queued round with no earlier_terms (taken under 0.30.5) is blocked once, nothing sent, whether or not the list changed", async () => {
    for (const [id, add, why] of [["lo", `${TERM}\n`, "private term on line 3 of the list, in the earlier findings"], ["ln", "Globex\n", RECHECK_NO_SOURCE], ["lu", "", RECHECK_NO_SOURCE]] as const) {
      const t = runnerRig({ seat: answerWith(`The config names ${TERM} in full.`) });
      t.runner.admitAndQueue(brief({ id: `${id}-1` }));
      await t.runner.tick();
      t.runner.admitAndQueue(brief({ id: `${id}-2`, body: "Fix: gone." }));
      const r0 = t.get(`${id}-2`);
      delete r0.earlier_terms; delete r0.earlier_src;                   // as 0.30.5 kept it
      saveReview(t.cfg.queueDir, r0);
      writeFileSync(t.cfg.termsFile, `${TERMS}${add}`);
      expect(readFileSync(t.cfg.termsFile, "utf8") === TERMS).toBe(id === "lu");   // "lu": byte for byte the list it was taken under
      await t.runner.tick();
      expect(t.get(`${id}-2`).status).toBe("blocked: privacy");
      expect(t.get(`${id}-2`).blocked_why).toEqual([why]);
      expect(t.calls.length).toBe(1);
      expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);        // blocked, so it doesn't count
      // Once: the same change sent again is taken under this version, with its source kept, and goes out.
      expect(t.runner.admitAndQueue(brief({ id: `${id}-3`, body: "Fix: gone." }))).toBeNull();
      if (id !== "lo") {
        expect(t.get(`${id}-3`).earlier_src?.id).toBe(`${id}-1`);
        await t.runner.tick();
        expect(t.get(`${id}-3`).status).not.toBe("blocked: privacy");
        expect(t.calls.length).toBe(2);
      }
    }
    expect(RECHECK_NO_SOURCE).toBe("the round was taken before its earlier findings' source was kept, so they can't be checked again as they were");
  });
  // Cain 0.31.2: the list unreadable at admission, not only at send. A fix-only round taken then keeps the reason and
  // none of the findings; it stays blocked for that reason even once the list reads again, and nothing is sent.
  for (const [id, name, make, why] of [
    ["ad", "a folder where the list should be", (f: string) => { rmSync(f); mkdirSync(f); }, "the private-terms list (/data/review-private-terms.txt) is there but can't be read (EISDIR), so nothing can be checked against it"],
    ["au", "a list that isn't valid UTF-8", (f: string) => writeFileSync(f, Buffer.from([0x41, 0x63, 0x6d, 0x65, 0x0a, 0xff, 0xfe, 0x0a])), "the private-terms list (/data/review-private-terms.txt) is there but isn't valid UTF-8 text, so nothing can be checked against it"],
  ] as const) {
    test(`${name} when a fix-only round is taken: the reason is held, no finding is kept, and the round is blocked for it, nothing sent`, async () => {
      const t = runnerRig({ seat: answerWith(`The total prints ${FLOAT}.`) });
      t.runner.admitAndQueue(brief({ id: `${id}-1` }));
      await t.runner.tick();
      make(t.cfg.termsFile);
      expect(readTerms(t.cfg.termsFile)).toBeInstanceOf(TermsUnreadable);
      expect(t.runner.admitAndQueue(brief({ id: `${id}-2`, body: "Fix: rounded." }))).toBeNull();
      const taken = t.get(`${id}-2`);
      expect(taken.earlier_held).toEqual([why]);
      expect(taken.earlier).toBeUndefined();                              // none of the findings is kept
      expect(taken.earlier_terms).toBeUndefined();
      expect(taken.earlier_src).toBeUndefined();
      expect(JSON.stringify(taken)).not.toContain("The total prints");
      // The list reads again before the send: the brief passes, and the held reason alone blocks the round.
      rmSync(t.cfg.termsFile, { recursive: true, force: true });
      writeFileSync(t.cfg.termsFile, TERMS);
      await t.runner.tick();
      const r = t.get(`${id}-2`);
      expect(r.status).toBe("blocked: privacy");
      expect(r.blocked_why).toEqual([why]);
      expect(t.calls.length).toBe(1);
      expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
    });
  }
  // Cain 0.31.2: every reader of the list handles one it can't read. The checks each caller of terms() hands it to
  // (the brief's, the earlier findings', the diff's, the digest) refuse it with its reason, never throw on it, and
  // never take it for a list; review.sh reads it the same way the runner does.
  test("an unreadable list fails closed in every check it is handed to, and review.sh reads the list as the runner does", () => {
    const why = "the private-terms list (/data/review-private-terms.txt) is there but can't be read (EACCES), so nothing can be checked against it";
    const bad = new TermsUnreadable(why);
    expect(loadTerms(bad)).toEqual({ error: why });
    expect(privacyCheck(brief(), bad)).toEqual({ ok: false, why: [why] });
    expect(reviewCheck({ ...newReview(brief(), NOW) }, bad)).toEqual({ ok: false, why: [why] });
    expect(earlierCheck(["Gemini: a finding"], bad)).toEqual({ ok: false, why: [why] });
    expect(earlierCheck(["Gemini: a finding"], bad, { joined: true })).toEqual({ ok: false, why: [why] });
    expect(prepareEarlier(["Gemini: a finding"], bad)).toEqual({ ok: false, why: [why] });
    expect(termsDigest(bad)).toBe("unreadable");
    expect(() => diffBody("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n", bad)).toThrow("no usable private-terms list");
    expect(() => cutDiffPart("diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n", bad)).toThrow("no usable private-terms list");
    // The one reading: absent is null, readable is its text, and the two unreadable kinds are told apart.
    const dir = mkdtempSync(join(tmpdir(), "terms-"));
    const f = join(dir, "terms.txt");
    expect(readTerms(f)).toBeNull();
    writeFileSync(f, TERMS);
    expect(readTerms(f)).toBe(TERMS);
    writeFileSync(f, Buffer.from([0x41, 0x63, 0x6d, 0x65, 0x0a, 0xff, 0xfe, 0x0a]));
    expect((readTerms(f) as TermsUnreadable).why).toContain("isn't valid UTF-8 text");
    // review.sh submit, with that list: refused with the reason, nothing left in the inbox. (Read as text with
    // replacement characters, its first line would still have been a usable list and the brief would have passed.)
    const bf = join(dir, "b.json");
    writeFileSync(bf, JSON.stringify(brief({ id: "cli-unreadable", body: "@@ -1 +1 @@\n+x" })));
    const env = { ...process.env, REVIEW_QUEUE: join(dir, "q"), REVIEW_INBOX: join(dir, "in"), REVIEW_TERMS: f, REVIEW_SPEND: join(dir, "spend.json"),
      REVIEW_ROUNDS: join(dir, "rounds.json"), REVIEW_SETTINGS: join(dir, "settings.json") };
    const cli = (...a: string[]) => spawnSync(process.execPath, [join(import.meta.dir, "../rootfs/opt/cain/review/cli.ts"), ...a], { encoding: "utf8", env });
    const sub = cli("submit", bf);
    expect(sub.status).toBe(3);
    expect(sub.stderr).toContain("blocked: privacy (the private-terms list (/data/review-private-terms.txt) is there but isn't valid UTF-8 text");
    expect(existsSync(join(dir, "in")) ? readdirSync(join(dir, "in")) : []).toEqual([]);
    // Every use of the list in the review code goes through the one reading: no other file opens the list itself.
    const src = join(import.meta.dir, "../rootfs/opt/cain/review");
    const readers = readdirSync(src, { recursive: true }).map(String).filter((n) => n.endsWith(".ts"))
      .filter((n) => /readFileSync\([^)]*termsFile/.test(readFileSync(join(src, n), "utf8")));
    expect(readers).toEqual([]);
    const runnerSrc = readFileSync(join(src, "runner.ts"), "utf8"), cliSrc = readFileSync(join(src, "cli.ts"), "utf8");
    expect(runnerSrc).toContain("terms(): TermsText { return readTerms(this.cfg.termsFile); }");
    expect(cliSrc).toContain("const terms = () => readTerms(cfg.termsFile);");
  });
  // Cain 0.30.6: a bare ten-digit run (no spaces, dots, dashes or brackets, no +) fits neither phone pattern, so
  // it is blanked like any other run; the same digits written as a phone number block the round.
  test("a bare ten-digit run in the earlier findings is blanked, not blocked; written as a phone number it blocks", async () => {
    const BARE = `${D(5, 3)}${D(8, 3)}${D(7, 4)}`;
    const t = runnerRig({ seat: answerWith(`Call ${BARE} about it.`) });
    t.runner.admitAndQueue(brief({ id: "tn-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "tn-2", body: "Fix: gone." }));
    await t.runner.tick();
    expect(t.get("tn-2").status).not.toBe("blocked: privacy");
    expect(t.calls[1].brief.earlier).toEqual(["Gemini: Call [number] about it."]);
    expect(t.get("tn-2").earlier_blanked).toBe(1);
    expect(JSON.stringify(t.calls[1].brief)).not.toContain(BARE);
    for (const phone of [`+1${BARE}`, `+1 ${BARE}`, `(${D(5, 3)}) ${D(8, 3)}-${D(7, 4)}`, `${D(5, 3)}.${D(8, 3)}.${D(7, 4)}`, `${D(5, 3)} ${D(8, 3)} ${D(7, 4)}`])
      expect(prepareEarlier([`Call ${phone} about it.`], TERMS)).toEqual({ ok: false, why: ["a phone number in the earlier findings"] });
  });
  // Cain 0.30.6: the prompt keeps each earlier finding on its own numbered line, so no digit run can join across two.
  const PIECES = [`It ends with ${D(4, 4)}`, `${D(6, 4)} starts this one`, `Line one\nline two ${D(2, 3)}\r\n${D(3, 3)} more`];
  // Cain 0.31.2: the control on its own. It shows only what the account-run check finds in raw text: the two boundary
  // pieces make an unexcused run when simply joined, with or without a space, and neither does alone.
  test("account-run detection: two findings' digits joined raw make a run that neither makes alone", () => {
    expect(unexcused([PIECES[0] + PIECES[1]]).length).toBe(1);
    expect(unexcused([`${PIECES[0]} ${PIECES[1]}`]).length).toBe(1);
    expect(unexcused([PIECES[0]])).toEqual([]);
    expect(unexcused([PIECES[1]])).toEqual([]);
    // With the prompt's own separators but no line break the digits no longer join: so the test below can't lean on
    // this check to show the line breaks are there, and asserts the lines themselves.
    expect(unexcused([`1. Gemini: ${PIECES[0]} 2. Gemini: ${PIECES[1]}`])).toEqual([]);
  });
  test("the assembled prompt keeps each earlier finding on its own numbered line", async () => {
    const pieces = PIECES;
    const t = runnerRig({ seat: answerWith(...pieces) });
    t.runner.admitAndQueue(brief({ id: "nl-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "nl-2", body: "Fix: gone." }));
    await t.runner.tick();
    expect(t.calls.length).toBe(2);
    const sent = t.calls[1].brief.earlier!;
    expect(sent.length).toBe(3);
    for (const role of ["reviewer", "facts", "stand-in", "facts-stand-in"] as const) {
      const user = prompt(t.calls[1].brief, role).user;
      const block = /<earlier>\n([\s\S]*)\n<\/earlier>/.exec(user)![1];
      const lines = block.split("\n");
      expect(lines).toEqual(sent.map((e, i) => `${i + 1}. ${e}`));
      lines.forEach((l, i) => expect(l.startsWith(`${i + 1}. Gemini: `)).toBe(true));
      expect(unexcused(lines)).toEqual([]);
      expect(unexcused([block.replace(/\n/g, " ")])).toEqual([]);      // read as one text, no run crosses a line
      // Cain 0.31.2: the exact text, line breaks included: three numbered lines between the two tags, each ended by
      // one newline, a finding's own line breaks flattened, and the block there once.
      const exact = `<earlier>\n1. Gemini: It ends with ${D(4, 4)}\n2. Gemini: ${D(6, 4)} starts this one\n3. Gemini: Line one line two ${D(2, 3)} ${D(3, 3)} more\n</earlier>`;
      expect(user.split(exact).length).toBe(2);
      expect(user.split("<earlier>").length).toBe(2);
      expect((block.match(/\n/g) ?? []).length).toBe(2);
      expect(/\r/.test(block)).toBe(false);
    }
    // The same straight from outbound(): one numbered line per finding, whatever the findings hold.
    const o = outbound(brief(), { earlier: ["a", "b", "c"] });
    expect(prompt(o, "reviewer").user).toContain("<earlier>\n1. a\n2. b\n3. c\n</earlier>");
  });
  // Cain 0.30.6: no literal email address in this file: every email fixture is built at runtime.
  test("this test file holds no literal email address", () => {
    const own = readFileSync(import.meta.path, "utf8");
    expect(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(own)).toBe(false);
  });
  test("two findings that end and begin with an excused date go out: a run is looked for in each finding, as each is sent", async () => {
    const t = runnerRig({ seat: answerWith(`Pinned to web_search_${DATE}`, `${DATE} is the version.`) });
    t.runner.admitAndQueue(brief({ id: "xd-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "xd-2", body: "Fix: read from settings." }));
    await t.runner.tick();
    expect(t.get("xd-2").status).not.toBe("blocked: privacy");
    expect(t.calls[1].brief.earlier).toEqual([`Gemini: Pinned to web_search_${DATE}`, `Gemini: ${DATE} is the version.`]);
    expect(earlierCheck([`a ${DATE}`, `${DATE} b`], TERMS)).toEqual({ ok: true });
    // The cut check keeps its joined rule: there the same two still read as one run.
    expect(earlierCheck([`a ${DATE}`, `${DATE} b`], TERMS, { joined: true })).toMatchObject({ ok: false });
  });
  test("one matcher: earlierCheck over blankEarlierNumbers' output never names an account run, and the output is canonical", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const digits = (n: number) => Array.from({ length: n }, () => String(rnd(10))).join("");
    const pieces = [
      () => digits(8 + rnd(12)),                                         // a plain run
      () => SPACED(digits(8 + rnd(12))),                                 // spaced digits
      () => `${1900 + rnd(200)}${String(1 + rnd(12)).padStart(2, "0")}${String(1 + rnd(28)).padStart(2, "0")}`,   // a date
      () => `${digits(4)}0305${digits(8)}`,                              // dates glued to more digits
      () => `${["tool_", "x", "card_", "_", "v"][rnd(5)]}${digits(8 + rnd(10))}`,   // glued prefixes
      () => luhnOf(`4${digits(14)}`),                                    // a card number
      () => SPACED(luhnOf(`5${digits(14)}`)),                            // a spaced card number
      () => `0.${digits(16)}`,                                           // a float
      () => `\uFF11\uFF12${digits(7)}`,                                 // fullwidth digits
      () => `${digits(4)}\u200B${digits(5)}`,                            // a zero-width break
      () => ["the", "total", "-", ",", ".", "  ", "\t", "\n", "(x)"][rnd(9)],
    ];
    let runs = 0;
    for (let i = 0; i < 2000; i++) {
      const parts = Array.from({ length: 2 + rnd(6) }, () => pieces[rnd(pieces.length)]());
      const finding = parts.join(rnd(3) === 0 ? "" : " ");
      const out = blankEarlierNumbers([finding, parts.reverse().join(" ")]);
      runs += out.blanked;
      const e = earlierCheck(out.earlier, TERMS);
      expect(e.ok || !e.why.includes("an account or card number in the earlier findings")).toBe(true);
      for (const x of out.earlier) expect(normalizeText(x)).toBe(x);
      expect(unexcused(out.earlier)).toEqual([]);
    }
    expect(runs).toBeGreaterThan(2000);                                  // the generator really made runs
  });
  test("a brief's own digit run still blocks: the blanking is the earlier findings' only", async () => {
    const t = runnerRig();
    t.runner.admitAndQueue(brief({ id: "bb-1", body: "The total prints 0.30000000000000004." }));
    await t.runner.tick();
    expect(t.get("bb-1").status).toBe("blocked: privacy");
    expect(t.get("bb-1").blocked_why).toEqual(["an account or card number"]);
    expect(t.calls.length).toBe(0);
  });
  test("earlierCheck: only an eight-digit valid date passes, glued or bare (the bare date on purpose)", () => {
    const acct = { ok: false, why: ["an account or card number in the earlier findings"] };
    expect(earlierCheck(["Gemini: the web_search_20250305 tool is pinned"], TERMS)).toEqual({ ok: true });
    // A bare eight-digit valid date is accepted on purpose (DOCS.md, the privacy backstop).
    expect(earlierCheck(["Gemini: pinned since 20250305"], TERMS)).toEqual({ ok: true });
    expect(earlierCheck(["Gemini: the account is 87654321"], TERMS)).toEqual(acct);              // bare, not a date
    expect(earlierCheck(["Gemini: card_4111111111111111"], TERMS)).toEqual(acct);                // glued, Luhn-valid 16
    expect(earlierCheck(["Gemini: x4111111111111111"], TERMS)).toEqual(acct);                    // glued to a letter
    expect(earlierCheck(["Gemini: account_123456789012"], TERMS)).toEqual(acct);                 // glued, 12 digits
    expect(earlierCheck(["Gemini: tool_202503051"], TERMS)).toEqual(acct);                       // glued, nine digits
    expect(earlierCheck(["Gemini: tool_12345678"], TERMS)).toEqual(acct);                        // glued, eight but not a date
    expect(earlierCheck(["Gemini: tool_18991231"], TERMS)).toEqual(acct);                        // year before 1900
    expect(earlierCheck(["Gemini: tool_21000101"], TERMS)).toEqual(acct);                        // year after 2099
  });

  // Cain 0.18.1, second review: a round id is one change's; earlier findings come only from the change's own rounds.
  test("a fix-only round can't draw on another change's round: its id is refused at admission, nothing queued", async () => {
    let n = 0;
    const t = runnerRig({ seat: async (i) => answerWith(n++ === 0 ? "The other change's finding." : "Its own finding.")() });
    expect(t.runner.admitAndQueue(brief({ id: "oc-a1", pr: PRN(40) }))).toBeNull();
    await t.runner.tick();
    expect(t.runner.admitAndQueue(brief({ id: "oc-b1", pr: PRN(41) }))).toBeNull();
    await t.runner.tick();
    // pr-41's fix-only round under pr-40's round id: refused, nothing queued, nothing counted.
    const why = t.runner.admitAndQueue(brief({ id: "oc-a1", pr: PRN(41), body: "Fix: done." }));
    expect(why).toContain("already a round of another change");
    expect(why).toContain("Nothing was queued.");
    expect(countedRounds(t.rounds(), "pr-41").map((x) => x.id)).toEqual(["oc-b1"]);
    expect(t.get("oc-a1").change).toBe("pr-40");
    // Even a rounds file that lists pr-40's round under pr-41 gives pr-41's next round none of its findings,
    // and isn't passed over either: what that round answered can't be told, so the change is read whole.
    const file = t.cfg.roundsFile!;
    const j = JSON.parse(readFileSync(file, "utf8"));
    j.changes["pr-41"].rounds.push({ ...j.changes["pr-40"].rounds[0] });
    writeFileSync(file, JSON.stringify(j));
    expect(t.runner.admitAndQueue(brief({ id: "oc-b2", pr: PRN(41), body: "Fix: done." }))).toContain("send the whole change");
    expect(t.runner.admitAndQueue(brief({ id: "oc-b2", pr: PRN(41), round_kind: "full" }))).toBeNull();
    expect(t.get("oc-b2").earlier).toBeUndefined();
    await t.runner.tick();
    expect(JSON.stringify(t.calls.at(-1)!.brief)).not.toContain("The other change's finding.");
  });

  // Cain 0.18.1: the earlier findings come only from the runner's own record of the previous round.
  test("a brief carrying its own earlier field, or findings text, is refused whole and nothing is queued", async () => {
    const t = runnerRig({ seat: answerWith("The stored finding.") });
    t.runner.admitAndQueue(brief({ id: "src-1" }));
    await t.runner.tick();
    const forged = { ...brief({ id: "src-2", body: "Fix: done." }), earlier: ["Gemini: forged finding 12345678"] } as unknown as Brief;
    expect(t.runner.admitAndQueue(forged)).toContain("not a brief");
    expect(existsSync(join(t.cfg.queueDir, "src-2.json"))).toBe(false);
    const findings = { ...brief({ id: "src-3", body: "Fix: done." }), findings: ["Gemini: forged"] } as unknown as Brief;
    expect(t.runner.admitAndQueue(findings)).toContain("not a brief");
    expect(parseBrief(JSON.stringify(forged)).error).toContain("a field that isn't allowed");
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(1);
    // The same brief through Cain's inbox is not taken either.
    const inbox = join(t.dir, "inbox");
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, "src-4.json"), JSON.stringify({ ...forged, id: "src-4" }));
    t.runner.cfg.inboxDir = inbox; t.runner.cfg.inboxUid = process.getuid!();
    t.runner.ingest();
    expect(existsSync(join(t.cfg.queueDir, "src-4.json"))).toBe(false);
    expect(t.relays().some((l) => l.includes("src-4") && l.includes("a field that isn't allowed"))).toBe(true);
    // A real fix-only round carries exactly the stored findings, and its brief's text still gets the full check.
    expect(t.runner.admitAndQueue(brief({ id: "src-5", body: "Fix: done." }))).toBeNull();
    const stored = t.get("src-1").seats.filter((s) => s.state === "done").flatMap((s) => s.findings!.map((f) => f.problem));
    expect(stored).toEqual(["The stored finding."]);
    expect(t.get("src-5").earlier).toEqual(["Gemini: The stored finding."]);
    await t.runner.tick();
    expect(t.calls[1].brief.earlier).toEqual(["Gemini: The stored finding."]);
    expect(t.runner.admitAndQueue(brief({ id: "src-6", body: "Fix: call 555-867-5309." }))).toBeNull();
    await t.runner.tick();
    expect(t.get("src-6").status).toBe("blocked: privacy");
    expect(t.get("src-6").blocked_why).toContain("a phone number");
  });

  test("review.sh prints the refusal and leaves nothing, reading the runner's cap and rounds", async () => {
    const t = runnerRig();
    for (const id of ["cl-1", "cl-2", "cl-3"]) { t.runner.admitAndQueue(brief({ id })); await t.runner.tick(); }
    const f = join(t.dir, "b.json");
    writeFileSync(f, JSON.stringify(brief({ id: "cl-4", body: "@@ -1 +1 @@\n+x" })));
    mkdirSync(join(t.dir, "in"), { recursive: true });
    const r = spawnSync("bun", [join(import.meta.dir, "../rootfs/opt/cain/review/cli.ts"), "submit", f], { encoding: "utf8", env: { ...process.env,
      REVIEW_QUEUE: t.cfg.queueDir, REVIEW_INBOX: join(t.dir, "in"), REVIEW_TERMS: t.cfg.termsFile, REVIEW_SPEND: t.cfg.spendFile,
      REVIEW_ROUNDS: t.cfg.roundsFile, REVIEW_SETTINGS: join(t.dir, "settings.json"), REVIEW_GUARD_LOG: join(t.dir, "guard.log"),
      CAIN_TRUST: join(t.dir, "trust"), CAIN_STOP: join(t.dir, "trust", "stop.json"), CAIN_HOME: join(t.dir, "home"), CAIN_TEST_MODE: "1" } });
    expect(r.status).toBe(3);
    expect(r.stderr).toContain("has had 3 outside review rounds");
    expect(existsSync(join(t.dir, "in", "cl-4.json"))).toBe(false);
  });
});

describe("C: fix-only re-reviews, and the serious or follow-up sort", () => {
  test("a fixes round sends the seats only the fixes, with the earlier findings and the rule", async () => {
    const t = runnerRig({ seat: answerWith("The cap is kept in a file Cain can write.") });
    t.runner.admitAndQueue(brief({ id: "fx-1", body: "The whole design: keep the cap in the runner." }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "fx-2", body: "Fix: the rounds file is root's, 0640." }));
    await t.runner.tick();
    const [first, second] = t.calls;
    expect(first.brief.round_kind).toBeUndefined();
    expect(second.brief).toMatchObject({ round_kind: "fixes", body: "Fix: the rounds file is root's, 0640." });
    expect(second.brief.earlier).toEqual(["Gemini: The cap is kept in a file Cain can write."]);
    expect(second.brief.body).not.toContain("whole design");
    const p = prompt(second.brief, "reviewer");
    expect(p.system).toContain("Check only the listed fixes against the earlier findings");
    // Cain 0.21.0: the owner's test word for word (review-diff.test.ts holds it). Cain 0.31.4: Gemini's room is the
    // same 32,768 on a full round and a fix-only round.
    expect(p.system).toContain("A finding holds a piece only if this change itself causes it");
    expect(p.system).not.toContain("widen reach, or fail silently");
    expect(first.maxOutputTokens).toBe(32_768);
    expect(second.maxOutputTokens).toBe(32_768);
    expect(p.user).toContain("<earlier>\n1. Gemini: The cap is kept in a file Cain can write.\n</earlier>");
    expect(prompt(first.brief, "reviewer").system).not.toContain("fix-only");
  });

  test("Cain 0.31.4: Gemini gets 32,768 output tokens on every round kind, its estimate uses it, the self-test keeps 2,048", async () => {
    expect(GEMINI_OUT).toBe(32_768);
    expect(DEFAULTS.maxOut.gemini).toBe(32_768);
    expect(maxOutFor({ maxOut: { ...DEFAULTS.maxOut, gemini: 8_192 } }, "gemini")).toBe(32_768);
    expect(maxOutFor(DEFAULTS, "claude")).toBe(DEFAULTS.maxOut.claude);
    const t = runnerRig();
    const b = outbound(brief({ id: "go-1" }));
    const day = "2026-11-21";
    const full = estimate("gemini", DEFAULTS.models.gemini, b, 32_768, day);
    const old = estimate("gemini", DEFAULTS.models.gemini, b, 8_192, day);
    const self = estimate("gemini", DEFAULTS.models.gemini, outbound(brief({ id: "go-1" })), 2_048, day);
    expect(full).toBeGreaterThan(old);
    // A full round's estimate is the 32,768 one: a per-review limit between the two refuses it, one just above lets it by.
    t.cfg.reviewLimit = (old + full) / 2;
    expect(t.runner.capCheck("gemini", b, 0)?.detail).toContain("per-review limit");
    t.cfg.reviewLimit = full + 1e-6;
    expect(t.runner.capCheck("gemini", b, 0)).toBeNull();
    // The self-test still estimates 2,048: a monthly cap between the two lets it by and refuses a full round.
    t.cfg.caps = { ...t.cfg.caps, gemini: (self + full) / 2 };
    expect(t.runner.capCheck("gemini", b, 0, true)).toBeNull();
    expect(t.runner.capCheck("gemini", b, 0)?.kind).toBe("cap");
    // And a full round's call asks for 32,768.
    t.cfg.caps = { ...DEFAULTS.caps };
    t.cfg.reviewLimit = DEFAULTS.reviewLimit;
    t.runner.admitAndQueue(brief({ id: "go-2" }));
    await t.runner.tick();
    expect(t.calls.length).toBe(1);
    expect(t.calls[0].brief.round_kind).toBeUndefined();
    expect(t.calls[0].maxOutputTokens).toBe(32_768);
  });

  test("the mark is read off each finding and kept in verdicts.md and result.json; an unmarked one counts as serious", async () => {
    expect(validateAnswer({ verdict: "approve_with_changes", findings: [finding("SERIOUS: loses a tap"), finding("Follow-up: wording")] }).answer!.findings
      .map((f) => [f.severity, f.problem])).toEqual([["serious", "loses a tap"], ["follow-up", "wording"]]);
    const t = runnerRig({ seat: answerWith("SERIOUS: the card can post twice", "FOLLOW-UP: a log line is long", "no mark at all") });
    t.runner.admitAndQueue(brief({ id: "mk-1" }));
    await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "mk-2" }));
    await t.runner.tick();
    const r = t.get("mk-2");
    expect(r.seats[0].findings!.map((f) => f.severity)).toEqual(["serious", "follow-up", "serious"]);
    expect(seriousLeft(r).length).toBe(2);
    expect(verdictsMd(r)).toContain("1. [serious] the card can post twice");
    expect(verdictsMd(r)).toContain("2. [follow-up] a log line is long");
    expect(JSON.parse(resultJson(r))).toMatchObject({ change: "pr-40", round: 2, cap: 3, round_kind: "fixes", serious_left: 2 });
    expect(JSON.parse(resultJson(r)).seats[0].findings[1].severity).toBe("follow-up");
    expect(roundLine(r)).toBe("Round 2 of 3 for pr-40 (fix-only): 2 serious findings left.");
    expect(t.relays().join("\n")).toContain("Round 2 of 3 for pr-40 (fix-only): 2 serious findings left.");
  });
});

describe("B: at the cap with something serious left, the runner writes the owner's one decision card", () => {
  const three = async (t: ReturnType<typeof runnerRig>, over: Partial<Brief> = {}) => {
    for (const id of ["dc-1", "dc-2", "dc-3"]) { t.runner.admitAndQueue(brief({ id, item: "P77", ...over })); await t.runner.tick(); }
  };
  test("0.19.1: the third round's serious finding sends him no card; the change is held and Cain is told once", async () => {
    const t = runnerRig({ seat: answerWith("SERIOUS: a crash between two writes loses his tap") });
    await three(t);
    await t.runner.tick(); await t.runner.tick();                               // more ticks tell Cain nothing more
    expect(t.posted.length).toBe(0);
    expect(decisionOf(t.rounds(), "pr-40")).toMatchObject({ id: "pr-40#3", key: "pr-40", round: 3, serious: 1, item: "P77", state: "owed" });
    const held = t.relays().filter((l) => l.includes("The review cap is reached for pr-40"));
    expect(held.length).toBe(1);
    expect(held[0]).toContain("its last round left 1 serious finding, so by his review rule it's held: no Ship card for it.");
    expect(held[0]).toContain("ask him nothing about rounds, risk or cuts");
    expect(t.relays().join("\n")).not.toContain("review-grant");
    // The link refuses the card even if something asks for it, and posts nothing.
    const r = rig({ holds: keeperHolds({}) });
    await expect(r.link.decision(decisionOf(t.rounds(), "pr-40")!)).rejects.toThrow("decision card is retired");
    expect(r.posts()).toBe(0);
    // The held change gets no Ship card.
    expect(capStateFor(PRN(40), t.rounds(), {})).toMatchObject({ state: "waiting" });
  });

  test("no card when the third round leaves only follow-ups, or when the serious one comes before the cap", async () => {
    const t = runnerRig({ seat: answerWith("FOLLOW-UP: a wording nit") });
    await three(t);
    expect(t.posted).toEqual([]);
    const u = runnerRig({ seat: answerWith("SERIOUS: something") });
    u.runner.admitAndQueue(brief({ id: "early-1" })); await u.runner.tick();
    u.runner.admitAndQueue(brief({ id: "early-2" })); await u.runner.tick();
    expect(u.posted).toEqual([]);
  });

  test("only root's socket may ask for it, and Cain's ask can't pose as it or name a round past the cap", async () => {
    expect(routeAllowed("root", "/decision")).toBe(true);
    expect(routeAllowed("cain", "/decision")).toBe(false);
    expect(CAIN_ROUTES.has("/decision")).toBe(false);
    expect(ROOT_ROUTES.has("/decision")).toBe(true);
    const r = rig({ holds: keeperHolds({}) });
    await expect(r.link.ask({ text: "The cap is reached. Ship it or hold it?", options: ["Ship it with that risk", "Hold it"], item: "none" }))
      .rejects.toThrow("shipping with a risk named is retired");
    expect((await r.link.ask({ text: "Pause the garden plan?", options: ["Hold it", "Go on"], item: "none" })).status).toBe("posted");
    await expect(r.link.ask({ text: "Want a fourth review round on the plan?", options: ["Yes", "No"], item: "none" })).rejects.toThrow("past the review-round cap");
    await expect(r.link.ask({ text: "Run review round 4?", options: ["Yes", "No"], item: "none" })).rejects.toThrow("round 4");
    const rounds = emptyRounds();
    rounds.changes["pr-40"] = { rounds: [1, 2, 3].map((n) => ({ id: `x-${n}`, at: `2026-11-2${n}T00:00:00Z`, kind: n === 1 ? "full" : "fixes" as const })) };
    Object.assign((r.link as any).d, { rounds: () => rounds, roundCap: () => 3 });
    await expect(r.link.ask({ text: "Another review round on pull request 40?", options: ["Yes", "No"], item: "none" })).rejects.toThrow("another round for pr-40");
    expect((await r.link.ask({ text: "Is round 2 enough for the desk plan?", options: ["Yes", "No"], item: "none" })).status).not.toBe("refused");   // held behind the open one, not refused
    expect(namesRoundPastCap("the third round", 3, null)).toBeNull();
    expect(namesRoundPastCap("the 5th review", 3, null)).toBe("round 5");
  });
});

describe("D: shipping with the risk named needs the rollback armed", () => {
  const FACTS = { head: SHA1, commits: 1, files: 2, areas: ["Cain's link"], bumps: [{ app: "Cain", version: "0.16.0" }], merged: false };
  const decision = { id: "pr-5#3", key: "pr-5", round: 3, serious: 1, topic: "t", finding: "f", item: null, pr: PR, state: "posted" as const, at: "x" };
  const shipRig = (state: "none" | "waiting" | "hold" | "risk", armed: string | null) => {
    const r = rig({ facts: true, holds: keeperHolds({}) });
    r.github.facts = structuredClone(FACTS) as any;
    Object.assign((r.link as any).d, { capState: () => state === "none" ? { state } : { state, key: "pr-5", decision }, armed: () => armed });
    return r;
  };
  const ship = (r: ReturnType<typeof rig>) => r.link.ship({ text: "Rounds are capped in code.", item: "none", pr: PR, head: SHA1 });

  test("0.19.5: the Ship card no longer reads the cap: Cain applies the review rule, his tap is the go", async () => {
    for (const st of ["waiting", "hold", "risk", "none"] as const)
      expect((await ship(shipRig(st, null))).status).toBe("posted");
    const r = shipRig("waiting", null);
    Object.assign((r.link as any).d, { capState: () => { throw new Error("unreadable"); } });
    expect((await ship(r)).status).toBe("posted");                                // the cap's files aren't read for a card
  });
  test("the state is read from the runner's rounds and his own tap, never Cain's words", async () => {
    const rounds = emptyRounds();
    rounds.changes["pr-5"] = { rounds: [], decision };
    expect(capStateFor(PR, rounds, {})).toMatchObject({ state: "waiting" });
    expect(capStateFor(PR, rounds, { "pr-5#3": { choice: HOLD, at: 1 } })).toMatchObject({ state: "hold" });
    expect(capStateFor(PR, rounds, { "pr-5#3": { choice: RISK, at: 1 } })).toMatchObject({ state: "risk" });
    expect(capStateFor(PR, null, {})).toMatchObject({ state: "unknown" });
    expect(capStateFor(PRN(6), rounds, {})).toEqual({ state: "none" });
    expect(armedFor(["cain", "harness"], JSON.stringify({ armed: { cain: "t" } }))).toMatchObject({ armed: false });
    expect(armedFor(null, "not json")).toMatchObject({ armed: false });
  });
});

describe("E: labels and the usage guard", () => {
  test("an other brief is refused below the floor and logged; a core one passes; there is no bypass", () => {
    const t = runnerRig({ guard: true, plan: () => ({ ...fresh(), fraction: 0.9 }) });
    const why = t.runner.admitAndQueue(brief({ id: "g-1", label: "other" }))!;
    expect(why).toContain("held by the usage guard");
    expect(why).toContain("10% of the week's allowance left, below the 25% reserve floor");
    const log = readFileSync(t.cfg.guardLog!, "utf8").trim().split("\n");
    expect(log.length).toBe(1);
    expect(log[0].split("\t").slice(1, 3)).toEqual(["other", "review g-1 (pr-40, round 1)"]);
    expect(log[0]).toContain("plan:");
    expect(t.runner.admitAndQueue(brief({ id: "g-2", label: undefined }))).toContain("labelled other");   // none counts as other
    for (const label of ["core", "commitment", "necessary-fix"] as const)
      expect(guardDecide(label, { plan: { ...fresh(), fraction: null }, seats: null, floor: 25 }, NOW)).toEqual({ ok: true });
    expect(t.runner.admitAndQueue(brief({ id: "g-3", label: "core" }))).toBeNull();
    expect(parseBrief(JSON.stringify({ ...brief(), label: "urgent" })).error).toContain("label must be one of");
    expect(parseBrief(JSON.stringify({ ...brief(), bypass: true })).error).toContain("a field that isn't allowed");
    expect([...LABELS]).toEqual([...CORE_LABELS]);
  });

  test("a seat below its floor holds other work too; the Build hook asks the same guard", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-"));
    const settings = join(dir, "settings.json"), spend = join(dir, "spend.json"), log = join(dir, "guard.log");
    writeFileSync(settings, JSON.stringify({ format: 1, written_at: NOW.toISOString(), round_cap: 3, reserve_percent: 25,
      caps: { gemini: 10, perplexity: 4, claude: 30, openaiRuns: 200 }, review_limit: 1.5 }));
    writeFileSync(spend, JSON.stringify({ "2026-11": { gemini: { usd: 8, runs: 3, findings: 0, searches: 0 } } }));
    const o = { settingsFile: settings, spendFile: spend, logFile: log, tz: "America/New_York", now: NOW, plan: fresh };
    const v = guard("other", "Build on claude/x", o);
    expect(v).toMatchObject({ ok: false, floor: "seat gemini" });
    expect((v as any).why).toContain("Gemini has 20% of its monthly cap left");
    const holds = keeperHolds({ P9: { holder: "cain", branches: ["claude/x"] } });
    const run = (text: string, body: any = {}) => ({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text, ...body } } });
    const env = { stop: { stopped: false, at: null }, guard: (label: any, what: string) => guard(label, what, o) };
    expect(hookDecide(run("Branch: claude/x\nLabel: other\nDo it."), holds, env)).toContain("Held by the usage guard");
    expect(hookDecide(run("Branch: claude/x\nDo it."), holds, env)).toContain("labelled other");
    expect(hookDecide(run("Branch: claude/x\nDo it.", { label: "necessary-fix" }), holds, env)).toBe("");
    expect(hookDecide(run("Branch: claude/x\nLabel: core\nDo it.", { label: "other" }), holds, env)).toContain("one label");
    expect(hookDecide(run("Branch: claude/x\nDo it.", { label: "core", bypass: true }), holds, env)).toContain("nothing else");
    expect(hookDecide(run("Branch: claude/x\nDo it.", { label: "core" }), holds, { stop: { stopped: false, at: null } })).toBe("");
    expect(hookDecide(run("Branch: claude/x\nDo it."), holds, { stop: { stopped: false, at: null } })).toContain("usage guard");   // no guard: held
    expect(readFileSync(log, "utf8").trim().split("\n").length).toBe(3);
  });
});

describe("F: the plan-usage reader, and an unknown or stale reading fails closed", () => {
  test("it reads the week's tokens from the transcripts; with no status line figure the fraction is unknown (0.20.0)", () => {
    const home = mkdtempSync(join(tmpdir(), "home-"));
    const proj = join(home, ".claude", "projects", "-data-work");
    mkdirSync(proj, { recursive: true });
    const line = (ts: string, n: number) => JSON.stringify({ timestamp: ts, message: { usage: { input_tokens: n, output_tokens: n, cache_read_input_tokens: 0 } } });
    writeFileSync(join(proj, "a.jsonl"), [line("2026-11-20T10:00:00Z", 100), line("2026-11-01T10:00:00Z", 999), "not json", "{}"].join("\n"));
    writeFileSync(join(proj, "old.jsonl"), line("2026-10-01T10:00:00Z", 5000));
    utimesSync(join(proj, "old.jsonl"), new Date("2026-10-01"), new Date("2026-10-01"));
    const r = readPlanUsage({ dir: join(home, ".claude", "projects"), file: join(home, "plan-usage.json"), now: NOW });
    expect(r).toMatchObject({ fraction: null, tokens_week: 200, files: 1 });
    expect(r.reason).toContain("hasn't written the week's usage yet");
    expect(readPlanUsage({ dir: join(home, "none"), file: join(home, "plan-usage.json"), now: NOW })).toMatchObject({ fraction: null, tokens_week: null });
  });
  test("unknown, or older than 2 hours (0.20.0), counts as below the floor for other work", () => {
    const seats = [{ seat: "gemini", left: 0.9 }];
    expect(guardDecide("other", { plan: { ...fresh(), fraction: null, reason: "no allowance" }, seats, floor: 25 }, NOW))
      .toMatchObject({ ok: false, floor: "plan" });
    const stale = { ...fresh(), at: new Date(NOW.getTime() - 3 * 3_600_000).toISOString() };
    expect((guardDecide("other", { plan: stale, seats, floor: 25 }, NOW) as any).why).toContain("more than 2 hours old");
    expect(guardDecide("other", { plan: fresh(), seats, floor: 25 }, NOW)).toEqual({ ok: true });
    expect(guardDecide("other", { plan: fresh(), seats: null, seatsWhy: "no caps", floor: 25 }, NOW)).toMatchObject({ ok: false, floor: "seats" });
    expect(seatsLeft({}, null, "2026-11").seats).toBeNull();
    const [a, b] = guardLines({ plan: { ...fresh(), fraction: null, reason: "no allowance" }, seats, floor: 25 }, NOW);
    expect(a).toContain("Plan: unknown (no allowance");
    expect(b).toContain("Floor 25%: other work is held (plan)");
  });
});

describe("G: review.sh spend prints the runner's caps and the round counts; guard prints two lines", () => {
  test("spend reads the caps the runner wrote, not its own environment's", async () => {
    const t = runnerRig();
    t.cfg.caps = { gemini: 12, perplexity: 6, claude: 45, openaiRuns: 321 };
    t.runner.writeSettings();
    // The CLI counts a change as open by the wall clock (a round in the last 30 days), as the live runner
    // does with its own clock; so the rounds are seeded now, not at the rig's fixed NOW, or this fails a month on.
    t.later(Date.now() - NOW.getTime());
    t.runner.admitAndQueue(brief({ id: "sp-1" })); await t.runner.tick();
    t.runner.admitAndQueue(brief({ id: "sp-2" }));
    const env = { ...process.env, REVIEW_SPEND: t.cfg.spendFile, REVIEW_ROUNDS: t.cfg.roundsFile, REVIEW_SETTINGS: join(t.dir, "settings.json"),
      REVIEW_CAP_GEMINI_USD: "8", REVIEW_CAP_CODEX_RUNS: "200", CAIN_HOME: join(t.dir, "home"), REVIEW_GUARD_LOG: join(t.dir, "guard.log"), CAIN_TEST_MODE: "1" };
    const cli = (cmd: string) => spawnSync("bun", [join(import.meta.dir, "../rootfs/opt/cain/review/cli.ts"), cmd], { encoding: "utf8", env });
    const out = cli("spend").stdout;
    expect(out).toContain("Gemini: $0.01 / $12.00");
    expect(out).toContain("OpenAI: $0.00 / 321 runs");
    expect(out).toContain("Claude: $0.00 / $45.00");
    expect(out).not.toContain("/ $8.00");
    expect(out).toContain("Review rounds (cap 3, the runner's):");
    expect(out).toContain("pr-40: 2 of 3 rounds");
    const g = cli("guard").stdout.trim().split("\n");
    expect(g.length).toBe(2);
    expect(g[0]).toStartWith("Plan: unknown");
    expect(g[1]).toContain("Floor 25%: other work is held (plan)");
  });
});

// ---- Round 2: the first outside review's fixes ----
import { asideOf, DecisionsUnsaved, FALLBACK_LINE, readDecided, recordDecision, UNARMED_LINE } from "../rootfs/opt/cain/link/cap.ts";
import { capFileRules, capPaths, checkFiles, selfCheck, testMode } from "../rootfs/opt/cain/capfiles.ts";
import { decideWithGuard } from "../rootfs/opt/cain/hooks/remote-trigger.ts";
import { postHold } from "../rootfs/opt/cain/guard.ts";
import { linkRoutes, rootFetch } from "../rootfs/opt/cain/link/http.ts";
import { DECISION_UNSAVED } from "../rootfs/opt/cain/link/core.ts";
import { SeatError } from "../rootfs/opt/cain/review/core.ts";
import { readdirSync } from "node:fs";

const DEC = { id: "pr-5#3", key: "pr-5", round: 3, serious: 1, topic: "The round cap in code", finding: "a crash loses his tap", item: null, pr: PR, state: "owed" as const, at: "x" };
const ARMED = JSON.stringify({ armed: { cain: "2026-11-21T10:00:00Z", harness: "2026-11-21T10:00:00Z" } });

describe("round 2, fix 1: his tap on the decision card is never lost", () => {

  test("a write into a folder that isn't there fails as unsaved, leaving nothing behind", () => {
    const dir = mkdtempSync(join(tmpdir(), "dec-"));
    expect(() => recordDecision(join(dir, "gone", "review-decisions.json"), "pr-5#3", HOLD, 1)).toThrow(DecisionsUnsaved);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a decisions file that doesn't parse is moved aside, never overwritten; new writes are refused and the alarm names it", () => {
    const dir = mkdtempSync(join(tmpdir(), "dec-"));
    const file = join(dir, "review-decisions.json");
    writeFileSync(file, '{"pr-4#3": {"choice": "Hold it", "at": 1}, broken');
    const alarms: string[] = [];
    expect(() => recordDecision(file, "pr-5#3", HOLD, 2, { onCorrupt: (a) => alarms.push(a), sync: () => {} })).toThrow("moved aside");
    const aside = asideOf(file);
    expect(aside.length).toBe(1);
    expect(readFileSync(aside[0], "utf8")).toBe('{"pr-4#3": {"choice": "Hold it", "at": 1}, broken');   // kept as it was
    expect(alarms).toEqual([aside[0]]);
    expect(existsSync(file)).toBe(false);
    expect(() => recordDecision(file, "pr-5#3", HOLD, 3, { sync: () => {} })).toThrow("moved aside");
    expect(existsSync(file)).toBe(false);                                      // nothing written over it
    expect(readDecided(file)).toBeNull();                                      // the Ship card reads it as unknown
    expect(capStateFor(PR, { format: 1, changes: { "pr-5": { rounds: [], decision: { ...DEC, state: "posted" } } } }, readDecided(file)))
      .toMatchObject({ state: "unknown" });
  });
});

describe("round 2, fix 2: the guard's log is root's; holds from Cain's side go through the link", () => {
  const LOW = (dir: string) => {
    const settings = join(dir, "settings.json"), spend = join(dir, "spend.json"), log = join(dir, "guard.log");
    writeFileSync(settings, JSON.stringify({ format: 1, written_at: NOW.toISOString(), round_cap: 3, reserve_percent: 25,
      caps: { gemini: 10, perplexity: 4, claude: 30, openaiRuns: 200 }, review_limit: 1.5 }));
    writeFileSync(spend, JSON.stringify({ "2026-11": { gemini: { usd: 9, runs: 3, findings: 0, searches: 0 } } }));
    writeFileSync(log, "");
    return { settingsFile: settings, spendFile: spend, log, tz: "America/New_York", now: NOW, plan: fresh };
  };
  const build = (text: string) => ({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text } } });
  const holds = keeperHolds({ P9: { holder: "cain", branches: ["claude/x"] } });

  test("the hook's refusal reaches the log through the link's route, and only the link writes it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hold-"));
    const o = LOW(dir);
    const r = rig({ holds: keeperHolds({}) });
    // Round 3: the guard only decides at the link; the link appends the line itself.
    Object.assign((r.link as any).d, { guardHold: (label: any, what: string) => guard(label, what, o), holdLog: (l: string) => { appendFileSync(o.log, l); } });
    const routes = linkRoutes({ link: r.link, toHarness: async () => true });
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => {
      const url = new URL(req.url);
      if (req.headers.get("x-harness-key") !== "cain-key") return new Response("{}", { status: 403 });
      return routes(req, url, "cain", await req.text());
    } });
    try {
      const reading = (label: any, what: string) => guardDecide(label, readings(o), NOW);
      const post = (l: any, w: string) => postHold(l, w, { url: `http://127.0.0.1:${server.port}`, key: "cain-key" });
      const why = await decideWithGuard(build("Branch: claude/x\nLabel: other\nDo it."), holds, { stop: { stopped: false, at: null } }, reading, post);
      expect(why).toContain("Held by the usage guard");
      expect(why).toContain("It's on the guard's log");
      const lines = readFileSync(o.log, "utf8").trim().split("\n");
      expect(lines.length).toBe(1);
      expect(lines[0].split("\t").slice(1, 3)).toEqual(["other", "Build on claude/x"]);
      // A core run never asks the link.
      expect(await decideWithGuard(build("Branch: claude/x\nLabel: core\nDo it."), holds, { stop: { stopped: false, at: null } }, reading, post)).toBe("");
      // The link unreachable: still refused (fail closed), and it says the hold wasn't logged.
      const gone = (l: any, w: string) => postHold(l, w, { url: "http://127.0.0.1:9", key: "cain-key", ms: 1000 });
      const why2 = await decideWithGuard(build("Branch: claude/x\nLabel: other\nDo it."), holds, { stop: { stopped: false, at: null } }, reading, gone);
      expect(why2).toContain("Held by the usage guard");
      expect(why2).toContain("The hold could not be logged");
      expect(readFileSync(o.log, "utf8").trim().split("\n").length).toBe(1);
      // The link decides again: a hold its own reading doesn't refuse is not logged.
      Object.assign((r.link as any).d, { guardHold: () => ({ ok: true }) });
      expect((r.link as any).guardHoldFor({ label: "other", what: "x" })).toEqual({ status: "passes" });
      expect(readFileSync(o.log, "utf8").trim().split("\n").length).toBe(1);
    } finally { server.stop(true); }
    expect(routeAllowed("cain", "/guard-hold")).toBe(true);
    expect(routeAllowed("specialist", "/guard-hold")).toBe(false);
  });

  test("lock.sh makes the log root:cain 0640, which gives his user no write", () => {
    const lock = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/c1/lock.sh"), "utf8");
    expect(lock).toContain('own "$D/review-guard.log" root:cain 0640');
    expect(lock).not.toMatch(/for f in [^\n]*review-guard\.log[^\n]*; do\n[^]*?root:cain 0660/);
    const mode = 0o640;
    expect(mode & 0o020).toBe(0);                                             // the group (his) can't write
    expect(mode & 0o002).toBe(0);
    const rule = capFileRules(capPaths({})).find((x) => x.path === "/data/review-guard.log")!;
    expect(rule).toMatchObject({ uid: 0, gid: 1000, mode: 0o640 });
    const st = (mode: number) => ({ isSymbolicLink: () => false, isFile: () => true, uid: 0, gid: 1000, mode: 0o100000 | mode }) as any;
    expect(checkFiles([rule], () => st(0o660))).toBe("/data/review-guard.log is owned by 0:1000, mode 0660");
    expect(checkFiles([rule], () => st(0o640))).toBeNull();
  });
});

describe("round 2, fix 3: a final round with no result owes the card, saying so", () => {
  test("round 3 where no seat answers is lost, still counts, and the change is held with no card", async () => {
    let n = 0;
    const t = runnerRig({ seat: async () => { n++; if (n >= 3) throw new SeatError("auth", "the key was refused"); return answerWith("SERIOUS: x")(); } });
    for (const id of ["ls-1", "ls-2", "ls-3"]) { t.runner.admitAndQueue(brief({ id, item: "P77" })); await t.runner.tick(); }
    await t.runner.tick(); await t.runner.tick();
    expect(t.get("ls-3").status).toBe("incomplete");
    const rec = t.rounds().changes["pr-40"].rounds;
    expect(rec.map((x) => x.state)).toEqual(["answered", "answered", "lost"]);
    expect(countedRounds(t.rounds(), "pr-40").length).toBe(3);
    expect(t.posted.length).toBe(0);
    expect(decisionOf(t.rounds(), "pr-40")).toMatchObject({ id: "pr-40#3", round: 3, lost: true, serious: 0, item: "P77" });
    expect(t.relays().join("\n")).toContain("Round 3 of 3 for pr-40 (fix-only) was lost: no seat answered");
    expect(t.relays().join("\n")).toContain("its last round was lost (it never produced a result), so by his review rule it's held");
    expect(t.runner.admitAndQueue(brief({ id: "ls-4" }))).toContain("has had 3");
  });

  test("a round counted but never queued (a crash between the two writes) is lost at the next start, and at the cap is held with no card", async () => {
    const t = runnerRig({ seat: answerWith("FOLLOW-UP: wording") });
    for (const id of ["cr-1", "cr-2"]) { t.runner.admitAndQueue(brief({ id })); await t.runner.tick(); }
    t.runner.admitAndQueue(brief({ id: "cr-3" }));
    rmSync(join(t.cfg.queueDir, "cr-3.json"));                                // the review never reached the queue
    const again = new Runner(t.cfg, { seats: {}, now: () => NOW, log: () => {} });
    await again.tick(); await again.tick();
    expect(t.rounds().changes["pr-40"].rounds.find((x) => x.id === "cr-3")!.state).toBe("lost");
    expect(decisionOf(t.rounds(), "pr-40")).toMatchObject({ id: "pr-40#3", lost: true, state: "owed" });
    expect(t.relays().join("\n")).toContain("Round 3 of 3 for pr-40 was lost: the review runner stopped before its review was queued");
  });
});



describe("round 2, fix 6: the install-time self-check, and the decision route end to end", () => {
  const st = (uid: number, gid: number, mode: number, link = false) => ({ isSymbolicLink: () => link, isFile: () => !link, uid, gid, mode: 0o100000 | mode }) as any;
  test("every file right passes; one wrong turns the features off with one alarm naming it", () => {
    const rules = capFileRules(capPaths({}));
    const good: Record<string, any> = { "/data/review-rounds.json": st(0, 1000, 0o640), "/data/review-settings.json": st(0, 1000, 0o640),
      "/data/review-guard.log": st(0, 1000, 0o640), "/data/link/review-decisions.json": st(0, 0, 0o600) };
    const stat = (files: Record<string, any>) => (p: string) => { if (!files[p]) throw Object.assign(new Error("none"), { code: "ENOENT" }); return files[p]; };
    const alarms: string[] = [];
    let cleared = 0;
    const o = { rules, alarm: (c: string) => alarms.push(c), clear: () => cleared++, log: () => {}, mode: "own" };
    expect(selfCheck({ ...o, stat: stat(good) })).toBeNull();
    expect(cleared).toBe(1);
    const { ["/data/link/review-decisions.json"]: _a, ...required } = good;
    expect(selfCheck({ ...o, stat: stat(required) })).toBeNull();                         // the optional one may be missing
    expect(selfCheck({ ...o, stat: stat({ ...good, "/data/review-rounds.json": st(1000, 1000, 0o640) }) })).toBe("/data/review-rounds.json is owned by 1000:1000, mode 0640");
    expect(capFileRules(capPaths({})).some((r) => r.path.includes("rollback-armed"))).toBe(false);   // 0.19.0: read from the keeper
    expect(selfCheck({ ...o, stat: stat({ ...good, "/data/link/review-decisions.json": st(0, 1000, 0o664) }) })).toContain("review-decisions.json");
    expect(selfCheck({ ...o, stat: stat({ ...good, "/data/review-settings.json": st(0, 1000, 0o640, true) }) })).toBe("/data/review-settings.json is a symlink");
    const { ["/data/review-guard.log"]: _c, ...noLog } = good;
    expect(selfCheck({ ...o, stat: stat(noLog) })).toBe("/data/review-guard.log is missing");
    expect(alarms.length).toBe(4);
    expect(selfCheck({ ...o, stat: stat(noLog), mode: "old" })).toBeNull();               // the old way: he's root, not checked
    expect(alarms.length).toBe(4);
  });

  test("while off, the runner takes no brief and the link posts no card, logs no hold, and reads the cap as unknown", async () => {
    const t = runnerRig();
    t.runner.capOff = "/data/review-rounds.json is owned by 1000:1000, mode 0640";
    expect(t.runner.admitAndQueue(brief({ id: "off-1" }))).toContain("the review cap's files aren't right");
    expect(loadReview(t.cfg.queueDir, "off-1")).toBeNull();
    const r = rig({ holds: keeperHolds({}) });
    Object.assign((r.link as any).d, { capOff: () => "x is a symlink", guardHold: () => ({ ok: false, floor: "plan", why: "low", logged: true }) });
    await expect(r.link.decision(DEC)).rejects.toThrow("decision card is retired");
    expect(() => (r.link as any).guardHoldFor({ label: "other", what: "x" })).toThrow("files aren't right");
    expect(r.posts()).toBe(0);
  });

});

describe("round 2, fix 7: paths are constants; overrides only in test mode", () => {
  test("the environment moves no path outside test mode", () => {
    const env = { REVIEW_ROUNDS: "/tmp/x", REVIEW_SETTINGS: "/tmp/y", REVIEW_GUARD_LOG: "/tmp/z", CAIN_HOME: "/tmp/h" };
    expect(testMode(env)).toBe(false);
    expect(capPaths(env)).toMatchObject({ rounds: "/data/review-rounds.json", settings: "/data/review-settings.json",
      guardLog: "/data/review-guard.log", home: "/data/cain", decisions: "/data/link/review-decisions.json" });
    expect(capPaths({ ...env, CAIN_TEST_MODE: "1" })).toMatchObject({ rounds: "/tmp/x", settings: "/tmp/y", guardLog: "/tmp/z", home: "/tmp/h" });
    const run = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/cain/run"), "utf8");
    expect(run).not.toContain("CAIN_TEST_MODE");
  });
  test("the Build hook refuses every run while the test-mode variable is set", () => {
    const call = JSON.stringify({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: "Branch: claude/x\nLabel: core\nDo it." } } });
    const r = spawnSync("bun", [join(import.meta.dir, "../rootfs/opt/cain/hooks/remote-trigger.ts")], { input: call, encoding: "utf8",
      env: { ...process.env, CAIN_TEST_MODE: "1" } });
    const out = JSON.parse(r.stdout);
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("CAIN_TEST_MODE is set, a tests-only variable");
  });
});

// Round 3: the second outside review's fixes.
import { appendCapped, asideStep, holdLogged, sweepTemps, tempOf } from "../rootfs/opt/cain/link/cap.ts";
import { CARD_RULES, HOLD_DEDUPE_MS, HOLDS_PER_MINUTE } from "../rootfs/opt/cain/link/core.ts";
import { AT, RULES } from "../rootfs/opt/cain/gate/rules.ts";
import { LINK_DECIDES_BUILDS } from "../rootfs/opt/cain/guard.ts";
import { chmodSync, chownSync, statSync } from "node:fs";

const NOTICE_SH = join(import.meta.dir, "../rootfs/opt/cain/notice.sh");
const noticeText = (kind: string, cause: string) => spawnSync("bash", [NOTICE_SH, "text", kind, cause], { encoding: "utf8" }).stdout;

describe("round 3, fix 1: the stored tap drives the card, the relay and the hold line", () => {
  // A failure after the rename and before the card's mark: the folder's fsync fails once the record is
  // already in place, so the card stays tappable (as after a crash there), with his first answer kept.
  const crashRig = (file: string, holdLines: string[]) => {
    const r = rig({ holds: keeperHolds({}) });
    let crash = true;
    Object.assign((r.link as any).d, {
      armed: () => JSON.stringify({ armed: { cain: "t" } }),                  // not armed for Harness: a risk tap is held
      decided: (id: string, c: string, at: number) => recordDecision(file, id, c, at, { sync: () => { if (crash) { crash = false; throw new Error("EIO after the rename"); } } }),
      holdLog: (l: string) => { holdLines.push(l); },
      hasHold: (tag: string, what: string) => holdLines.some((l) => l.split("\t")[1] === tag && l.split("\t")[2] === what),
    });
    return r;
  };

  test("the record comes back with existed, and a real hold log is read for the line", () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-"));
    const file = join(dir, "review-decisions.json");
    expect(recordDecision(file, "pr-5#3", RISK, 1, { sync: () => {} })).toEqual({ choice: RISK, at: 1, existed: false });
    expect(recordDecision(file, "pr-5#3", HOLD, 2, { sync: () => {} })).toEqual({ choice: RISK, at: 1, existed: true });
    const log = join(dir, "guard.log");
    writeFileSync(log, `t\treview-cap\tpr-5 (${PR})\twhy\n`);
    expect(holdLogged(log, "review-cap", `pr-5 (${PR})`)).toBe(true);
    expect(holdLogged(log, "review-cap", "pr-6")).toBe(false);
  });
});

describe("round 3, fix 2: the hold route is bounded", () => {
  const refuse = () => ({ ok: false as const, floor: "plan", why: "the plan's usage is unknown" });
  const holdRig = () => {
    const r = rig({ holds: keeperHolds({}) });
    const lines: string[] = [], alarms: [string, string][] = [];
    Object.assign((r.link as any).d, { guardHold: refuse, holdLog: (l: string) => { lines.push(l); }, alarm: (k: string, c: string) => alarms.push([k, c]) });
    return { r, lines, alarms, hold: (what: string, caller = "cain", label = "other") => (r.link as any).guardHoldFor({ label, what }, caller) };
  };

  test(`at most ${HOLDS_PER_MINUTE} calls a minute per caller, with one alarm; another caller and the next minute go on`, () => {
    const t = holdRig();
    for (let i = 0; i < HOLDS_PER_MINUTE; i++) expect(t.hold(`Build ${i}`).status).toBe("held");
    expect(() => t.hold("Build 99")).toThrow(`more than ${HOLDS_PER_MINUTE} holds in a minute`);
    expect(() => t.hold("Build 100")).toThrow("in a minute");
    expect(t.lines.length).toBe(HOLDS_PER_MINUTE);
    expect(t.alarms).toEqual([["review-holds", `more than ${HOLDS_PER_MINUTE} holds in a minute from cain`]]);
    expect(t.hold("Build from root", "root").status).toBe("held");
    t.r.later(61_000);
    expect(t.hold("Build 101").status).toBe("held");
    expect(t.alarms.length).toBe(1);
    // An hour without another hit: the sweep clears the alarm.
    const cleared: string[] = [];
    Object.assign((t.r.link as any).d, { clearAlarm: (g: string) => cleared.push(g) });
    (t.r.link as any).capSweep();
    expect(cleared).toEqual([]);
    t.r.later(3_600_000);
    (t.r.link as any).capSweep();
    expect(cleared).toEqual(["holds"]);
  });

  test("an identical refusal is logged once in ten minutes; a new description, or later, is logged again", () => {
    const t = holdRig();
    expect(t.hold("Build on claude/x")).toEqual({ status: "held", why: "the plan's usage is unknown" });
    expect(t.hold("Build on claude/x")).toMatchObject({ status: "held", repeat: true });
    expect(t.hold("Build on claude/x", "cain", "other")).toMatchObject({ repeat: true });
    expect(t.lines.length).toBe(1);
    expect(t.hold("Build on claude/y").repeat).toBeUndefined();
    expect(t.lines.length).toBe(2);
    t.r.later(HOLD_DEDUPE_MS);
    expect(t.hold("Build on claude/x").repeat).toBeUndefined();
    expect(t.lines.length).toBe(3);
  });

  test("the description goes through the card gate: one that fails is logged as a build with its label", () => {
    for (const bad of [`Build ${"a".repeat(40)} at 2026-11-21T10:00:00Z`, "Build \u2014 now", "Build, and 3 more"]) {
      const t = holdRig();
      expect(t.hold(bad).status).toBe("held");
      expect([bad, t.lines.map((l) => l.split("\t")[2])]).toEqual([bad, ["a build labelled other"]]);
    }
    const ok = holdRig();
    ok.hold("Build on claude/cap-in-code");
    expect(ok.lines.map((l) => l.split("\t")[2])).toEqual(["Build on claude/cap-in-code"]);
  });

  test("the guard's log is capped in size and rotated root-side, keeping one previous file, with one alarm", () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-"));
    const log = join(dir, "review-guard.log");
    writeFileSync(log, "x".repeat(95) + "\n", { mode: 0o640 });
    const owned: number[] = [];
    const o = { max: 100, sync: () => {}, own: (fd: number) => { owned.push(fd); } };
    expect(appendCapped(log, "first\n", o)).toBe(true);
    expect(readFileSync(`${log}.1`, "utf8")).toBe("x".repeat(95) + "\n");
    expect(readFileSync(log, "utf8")).toBe("first\n");
    expect(statSync(log).mode & 0o777).toBe(0o640);
    expect(owned.length).toBe(1);
    expect(appendCapped(log, "second\n", o)).toBe(false);
    writeFileSync(log, "y".repeat(99));
    expect(appendCapped(log, "third\n", o)).toBe(true);
    expect(readFileSync(`${log}.1`, "utf8")).toBe("y".repeat(99));            // one previous file, the older one gone
    expect(readdirSync(dir).sort()).toEqual(["review-guard.log", "review-guard.log.1"]);
    // At the link: a rotation raises the same one alarm.
    const t = holdRig();
    Object.assign((t.r.link as any).d, { holdLog: () => true });
    t.hold("Build on claude/z");
    expect(t.alarms).toEqual([["review-holds", "the guard's log reached its size cap, so the App rotated it, keeping one previous file"]]);
  });

  test("a non-root uid can't append to the 0640 root:cain guard log", () => {
    if (process.platform === "win32" || typeof process.getuid !== "function" || process.getuid() !== 0) {
      console.log("skipped: this test needs root to drop to another uid, and this run isn't root");
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), "r3-perm-"));
    chmodSync(dir, 0o755);
    const log = join(dir, "review-guard.log");
    writeFileSync(log, "line\n");
    chownSync(log, 0, 1000);
    chmodSync(log, 0o640);
    const r = spawnSync("/bin/sh", ["-c", 'echo held >> "$1"', "sh", log], { uid: 1000, gid: 1000, encoding: "utf8" });
    if (r.error) { console.log(`skipped: couldn't drop privileges here (${r.error.message})`); return; }
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/Permission denied/i);
    expect(readFileSync(log, "utf8")).toBe("line\n");
    // His group can read it.
    const read = spawnSync("/bin/cat", [log], { uid: 1000, gid: 1000, encoding: "utf8" });
    expect(read.stdout).toBe("line\n");
  });
});

describe("round 3, fix 3: the moved-aside decisions file has a named way back", () => {
  test("the alarm names the moved-aside copy and the step; writes resume once the copy is gone", () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-"));
    const file = join(dir, "review-decisions.json");
    writeFileSync(file, "{broken");
    const alarms: string[] = [];
    expect(() => recordDecision(file, "pr-5#3", HOLD, 1, { onCorrupt: (a) => alarms.push(a), sync: () => {} })).toThrow("moved aside");
    const aside = asideOf(file)[0];
    expect(alarms).toEqual([aside]);
    const text = noticeText("review-decisions", aside);
    expect(text).toContain(aside);
    expect(text).toContain("as root on the Pi, remove the moved-aside copy named above, or rename it");
    expect(text).toContain("the link's next sweep clears this");
    expect(text).not.toContain("at its next start");                        // not true for this file
    expect(() => recordDecision(file, "pr-5#3", HOLD, 2, { sync: () => {} })).toThrow(asideStep(aside));
    // Renamed with the same prefix still counts as standing; removed (or renamed out of the pattern) it doesn't.
    rmSync(aside);
    expect(recordDecision(file, "pr-5#3", HOLD, 3, { sync: () => {} })).toEqual({ choice: HOLD, at: 3, existed: false });
    expect(readDecided(file)).toMatchObject({ "pr-5#3": { choice: HOLD } });
  });

  test("a failed tap write removes its temp file, and stale temp files are swept at start", () => {
    const dir = mkdtempSync(join(tmpdir(), "r3-"));
    const file = join(dir, "review-decisions.json");
    expect(() => recordDecision(file, "pr-5#3", HOLD, 1, { sync: () => {}, rename: () => { throw new Error("EIO"); } })).toThrow(DecisionsUnsaved);
    expect(existsSync(tempOf(file))).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    writeFileSync(join(dir, ".review-decisions.json.4242.tmp"), "{}");
    writeFileSync(join(dir, ".review-decisions.json.4243.tmp"), "{}");
    writeFileSync(join(dir, "other.json"), "{}");
    writeFileSync(join(dir, ".review-decisionsXjson.1.tmp"), "{}");
    expect(sweepTemps(file)).toBe(2);
    expect(readdirSync(dir).sort()).toEqual([".review-decisionsXjson.1.tmp", "other.json"]);
  });
});

describe("round 3, fix 4: the self-check's alarm says what it stops, and the check re-runs", () => {
  test("the alarm says Ship decisions are paused for every pull request; the check re-runs and clears once the file is right", () => {
    const text = noticeText("review-files", "/data/review-rounds.json is owned by 1000:1000, mode 0640");
    expect(text).toContain("Ship decisions are paused for every pull request");
    expect(text).toContain("/data/review-rounds.json is owned by 1000:1000");
    expect(text).toContain("turns them back on by itself once it is right, and this clears then");
    const rules = capFileRules(capPaths({}));
    const st = (uid: number) => ({ isSymbolicLink: () => false, isFile: () => true, uid, gid: uid === 0 ? 1000 : 1000, mode: 0o100640 }) as any;
    let roundsUid = 1000;
    const stat = (p: string) => {
      if (p.endsWith("review-decisions.json")) throw Object.assign(new Error("none"), { code: "ENOENT" });
      return st(p.endsWith("review-rounds.json") ? roundsUid : 0);
    };
    const alarms: string[] = [];
    let cleared = 0;
    const o = { rules, stat, alarm: (c: string) => alarms.push(c), clear: () => cleared++, log: () => {}, mode: "own" };
    let prev = selfCheck(o);                                                   // the start
    expect(prev).toContain("review-rounds.json");
    prev = selfCheck({ ...o, prev });                                          // a sweep, still wrong: no second alarm
    prev = selfCheck({ ...o, prev });
    expect(alarms.length).toBe(1);
    expect(cleared).toBe(0);
    roundsUid = 0;                                                             // set right: the next sweep turns it back on
    prev = selfCheck({ ...o, prev });
    expect(prev).toBeNull();
    expect(cleared).toBe(1);
    prev = selfCheck({ ...o, prev });
    expect(cleared).toBe(1);
  });

  test("the link runs the cap's own sweep at each sweep, and the runner re-runs the check at each tick", () => {
    const r = rig({ holds: keeperHolds({}) });
    let n = 0;
    Object.assign((r.link as any).d, { capSweep: () => { n++; } });
    (r.link as any).capSweep();
    expect(n).toBe(1);
    const core = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/core.ts"), "utf8");
    expect(core).toMatch(/await this\.retryDecisions\(\);\n\s*this\.capSweep\(\);/);
    const main = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/main.ts"), "utf8");
    expect(main).toContain("capOff = selfCheck({ log: capLog, prev: capOff });");
    const review = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/review/main.ts"), "utf8");
    expect(review).toContain("runner.capOff = selfCheck({ log, prev: runner.capOff });");
  });
});


describe("round 3, fix 6 (0.20.0): the link decides an ordinary run, so its pass starts it", () => {
  test("hook refuses, link passes: the run starts", async () => {
    const holds = keeperHolds({ P9: { holder: "cain", branches: ["claude/x"] } });
    const call = { tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: BUILD, body: { text: "Branch: claude/x\nLabel: other\nDo it." } } };
    const reading = () => ({ ok: false as const, floor: "plan", why: "the plan's usage is unknown" });
    const fake = (async () => new Response(JSON.stringify({ status: "passes" }), { status: 200 })) as unknown as typeof fetch;
    const sent = await postHold("other", "Build on claude/x", { key: "k", fetch: fake });
    expect(sent).toMatchObject({ logged: false, passes: true });
    expect(await decideWithGuard(call, holds, { stop: { stopped: false, at: null } }, reading, async () => sent)).toBe("");
    const why2 = await decideWithGuard(call, holds, { stop: { stopped: false, at: null } }, reading, async () => ({ logged: false }));
    expect(why2).toContain("the link didn't take it");
  });
});

describe("round 3, fix 7: no silent gap between the plan reader and the hook", () => {
  test("while the hook alone decides a Build run, the plan reader never returns a real fraction", () => {
    if (LINK_DECIDES_BUILDS) return;                                           // the link decides first: the gap is closed
    // Behaviour: whatever the transcripts hold, the fraction is unknown.
    const home = mkdtempSync(join(tmpdir(), "r3-plan-"));
    const proj = join(home, ".claude", "projects", "p");
    mkdirSync(proj, { recursive: true });
    const line = (n: number) => JSON.stringify({ timestamp: NOW.toISOString(), message: { usage: { input_tokens: n, output_tokens: n } } });
    writeFileSync(join(proj, "a.jsonl"), [line(5_000_000), line(1), '{"usage": {"plan_fraction": 0.5, "weekly_limit": 100}}'].join("\n"));
    for (const dir of [join(home, ".claude", "projects"), join(home, "none")]) {
      const p = readPlanUsage({ dir, now: NOW });
      expect([dir, p.fraction]).toEqual([dir, null]);
    }
    // Code: every fraction the reader returns is null, and the hook asks the link only when it refuses.
    const reader = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/plan-usage.ts"), "utf8");
    const body = reader.slice(reader.indexOf("export function readPlanUsage"));
    const returned = [...body.matchAll(/fraction:\s*([^,}]+)/g)].map((m) => m[1].trim());
    expect(returned.length).toBeGreaterThan(0);
    expect(returned.every((v) => v === "null")).toBe(true);
    const hook = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/hooks/remote-trigger.ts"), "utf8");
    expect(hook).toContain("if (!held) return first;");
    const guardSrc = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/guard.ts"), "utf8");
    expect(guardSrc).toContain("The silent gap (round 3)");
  });
});

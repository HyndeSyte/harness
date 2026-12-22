// Cain's instructions stay true and stay small. CLAUDE.md is loaded whole into every session, and it grew one lesson
// at a time. rules-core.json holds two things a change must edit on purpose, in the same pull request:
// - ceiling_bytes: the most the file may weigh. A new lesson sharpens a line, replaces one, or goes into code; raising
//   the ceiling is a decision the reviewer sees. After a cut, lower it to the new size plus about 1,500 bytes.
// - sentences: the safety, honesty, money, sending and record rules that may not go missing or be reworded by accident.
// These check words, not meaning: a new line that contradicts a kept one passes, so a review still reads for that.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REVIEW_READ } from "../rootfs/opt/cain/link/core";

const at = (p: string) => join(import.meta.dir, p);
const read = (p: string) => readFileSync(at(p), "utf8").replace(/\r\n/g, "\n");
const flat = (s: string) => s.replace(/\s+/g, " ");
type Core = { ceiling_bytes: number; sentences: { kind: string; text: string; why: string }[] };
const core: Core = JSON.parse(read("rules-core.json"));
const rules = read("../rootfs/opt/cain/CLAUDE.md");
const KINDS = ["safety", "honesty", "money", "sends", "record"];

const tooBig = (text: string, c: Core) => Buffer.byteLength(text) > c.ceiling_bytes;
const missing = (text: string, c: Core) => { const f = flat(text); return c.sentences.filter((s) => !f.includes(s.text)).map((s) => s.text); };

describe("Cain's instructions", () => {
  test("weigh no more than the ceiling, and the ceiling sits close above them", () => {
    const size = Buffer.byteLength(rules);
    expect(size, `CLAUDE.md is ${size} bytes, over its ceiling of ${core.ceiling_bytes}: sharpen or replace a line, or put the rule in code`).toBeLessThanOrEqual(core.ceiling_bytes);
    // Slack left after a cut is room to regrow unseen.
    expect(core.ceiling_bytes - size, "lower ceiling_bytes in rules-core.json to the new size plus about 1,500").toBeLessThanOrEqual(3_000);
  });

  test("keep every sentence of the core, word for word", () => {
    expect(missing(rules, core)).toEqual([]);
  });

  test("the core list is whole: each sentence once, with its kind and why, and every kind there", () => {
    expect(core.sentences.length).toBeGreaterThanOrEqual(40);
    expect(new Set(core.sentences.map((s) => s.text)).size).toBe(core.sentences.length);
    for (const s of core.sentences) {
      expect(KINDS).toContain(s.kind);
      expect(s.text.length).toBeGreaterThan(20);
      expect(s.why.length).toBeGreaterThan(10);
    }
    expect(new Set(core.sentences.map((s) => s.kind)).size).toBe(KINDS.length);
  });

  test("the checks catch what they are for: a lost sentence, a reworded one, and a file that grew", () => {
    const s = core.sentences.find((x) => x.text.startsWith("Never merge or push"))!;
    expect(missing(flat(rules).replace(s.text, ""), core)).toEqual([s.text]);
    expect(missing(flat(rules).replace(s.text, s.text.replace("Never", "Rarely")), core)).toEqual([s.text]);
    expect(tooBig(rules + "x".repeat(core.ceiling_bytes - Buffer.byteLength(rules) + 1), core)).toBe(true);
  });
});

describe("lines that were wrong stay gone", () => {
  const f = flat(rules);

  test("he starts every ready Build himself, and pieces build side by side", () => {
    expect(f).not.toMatch(/Start ask|Start tap|taps Start|"Start"|offer Start/);
    expect(f).not.toContain("one open job per App");
    expect(f).toContain("Builds of different pieces run at the same time, each on its own branch");
    expect(f).toContain("installs of the same App go one at a time");
  });

  test("his thread carries answers, Ship cards and real alarms: a build's start and an install that worked are not posted", () => {
    expect(f).toContain("His thread carries only what he needs to read or decide: answers to him, a Ship card, a real alarm that needs him.");
    expect(f).toContain("Only if he asked for it, tell him in one line it started");
    expect(f).toContain("installed, note it on the item and say nothing in his thread, unless he asked");
    // What he must hear still reaches him.
    for (const kept of ["Not installed: tell him in one line why.", "Not landed: tell him in one line why", "tell him in one line that it's held and why"])
      expect(f).toContain(kept);
  });

  test("the missing send tool is never called the design", () => {
    expect(rules).not.toMatch(/^#.*by design/m);
    expect(f).toContain("sending for him isn't built yet");
  });

  test("a review submitted while stopped is queued, as the code does it", () => {
    expect(f).not.toContain("refuses to submit");
    expect(f).toContain("A review you submit while stopped is queued and goes out by itself then.");
    const submit = read("../rootfs/opt/cain/review/cli.ts").split('case "submit"')[1].split("\n  case ")[0];
    expect(submit).toContain("Queued, not sent:");
    expect(submit.indexOf("leave(b)")).toBeLessThan(submit.indexOf("Queued, not sent:"));
  });

  test("what the reviewers read is said the same way on the card, in the rules and in the docs", () => {
    expect(REVIEW_READ).toBe("The reviewers read only the brief Cain sent them, not the whole code.");
    expect(f).toContain("reviewers read only the brief you sent, not the whole code");
    expect(f).toContain("A review of a pull request carries the real diff in body");
    expect(flat(read("../DOCS.md"))).toContain("reviewers read only the brief Cain sent them, not the whole code");
    expect(flat(read("../../RELEASING.md"))).toContain(REVIEW_READ);
  });
});

// The Ship gate's refusals were echoed here, command by command. They are cut because the gate prints each one itself:
// if it ever stops, the rule "run exactly the command it gives" has nothing to stand on, and this fails.
describe("the Ship gate prints the advice its rules no longer repeat", () => {
  const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  const gate = code("../rootfs/opt/cain/link/shipgate.ts"), merge = code("../rootfs/opt/cain/link/merge.ts"), link = code("../rootfs/opt/cain/link/core.ts");
  const said: [string, string, string][] = [
    ["another live acceptance stands", gate, "supersede it first (keeper.sh ship-gate --supersede ${other[0]}, once the pull request's head has moved past it)"],
    ["a card for another head", link, "run keeper.sh ship-gate --supersede ${watched[0]}, then watch this head"],
    ["the head is still the old one", gate, "supersede only once a new head has been pushed"],
    ["a supersede is owed", gate, "once the wait is over run: /opt/cain/keeper.sh ship-gate --supersede ${sha}, then watch the pull request's head again"],
    ["an owed supersede is cleared", gate, "the mark is cleared, and the acceptance of ${sha} stands as the pull request's current one"],
    ["the generation file can't be read", gate, "/opt/cain/keeper.sh ship-gate --recover-generation ${pr}, then watch the pull request's head again"],
    ["a record can't be read", gate, "once no watch runs, set it aside with: /opt/cain/keeper.sh ship-gate --quarantine ${sha}"],
    ["a watch lock doesn't parse", gate, "set it aside with: /opt/cain/keeper.sh ship-gate --quarantine-lock ${pr}, then try again"],
    ["a set-aside file names no pull request", gate, "/opt/cain/keeper.sh ship-gate --set-aside ${dir}/${n} --pr ${pr}"],
    ["a record wasn't put back", gate, "restore it with: mv -n ${as} ${f}"],
    ["the quarantine log can't be read", gate, "make that file readable again (never delete it), then try again"],
    ["a quarantine is at work", gate, "so a record may be away from its place: try again in a minute"],
    ["a watch lock can't be taken", gate, "remove the lock with: rm -f ${f}"],
    ["a stale lock was taken over", gate, "Acceptances kept before it no longer count: run the watch again for the pull request's head"],
    ["a watch ran past its bound", gate, "nothing was accepted; run the watch again"],
    ["curl is too old", gate, "update curl on the Pi"],
    ["the cause is on the Pi", gate, "the cause is on the Pi, not GitHub"],
    ["another head appeared", merge, "watch the head actually pushed with --head"],
    ["the head moved", merge, "watch the new head with --head once it is pushed"],
    ["one wait too long", merge, "minute cap on one wait: the watch ends unsettled"],
    ["the watch too long", merge, "hour cap unsettled"],
    ["GitHub's head can't be read for a card", link, "Show the card again in a minute"],
  ];
  for (const [when, src, words] of said) test(when, () => expect(src).toContain(words));

  test("and the rules say to follow it", () => {
    expect(flat(rules)).toContain("A gate refusal names its own command, wait or cause. Run exactly the command it gives");
    expect(flat(rules)).toContain("If it gives no way on, or the cause is on the Pi, log it as a Build item.");
  });
});

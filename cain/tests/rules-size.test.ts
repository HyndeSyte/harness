// Cain's instructions stay true and stay small: CLAUDE.md is loaded whole into every session. rules-core.json holds
// two things a change must edit on purpose, in the same pull request:
// - ceiling_bytes: the most the file may weigh. A new lesson sharpens a line, replaces one, or goes into code. After a
//   cut, lower it to the new size plus about 1,500 bytes.
// - core: the rules that may not go missing or be reworded by accident, as whole sentences with their exceptions.
// These check words, not meaning: a new line that contradicts a kept one passes, so a review still reads for that.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REVIEW_READ } from "../rootfs/opt/cain/link/core";

const at = (p: string) => join(import.meta.dir, p);
const read = (p: string) => readFileSync(at(p), "utf8").replace(/\r\n/g, "\n");
const flat = (s: string) => s.replace(/\s+/g, " ");
const { ceiling_bytes: ceiling, core }: { ceiling_bytes: number; core: Record<string, string[]> } = JSON.parse(read("rules-core.json"));
const kept = Object.values(core).flat();
const rules = read("../rootfs/opt/cain/CLAUDE.md");

const missing = (text: string) => { const f = flat(text); return kept.filter((s) => !f.includes(s)); };

describe("Cain's instructions", () => {
  test("weigh no more than the ceiling, and the ceiling sits close above them", () => {
    const size = Buffer.byteLength(rules);
    expect(size, "over the ceiling: sharpen or replace a line, or put the rule in code").toBeLessThanOrEqual(ceiling);
    // Slack left after a cut is room to regrow unseen.
    expect(ceiling - size, "lower ceiling_bytes to the new size plus about 1,500").toBeLessThanOrEqual(3_000);
  });

  // The count is exact: a rule that joins or leaves the core changes this line too.
  test("keep every rule of the core, word for word: 45 whole sentences, each once", () => {
    expect(missing(rules)).toEqual([]);
    expect(kept.length).toBe(45);
    expect(new Set(kept).size).toBe(45);
    for (const s of kept) expect(s).toMatch(/^[A-Z"`].*\.$/);
  });

  test("the check catches every one of them lost, or without its last clause", () => {
    for (const s of kept) {
      const cut = s.replace(/[,;:(] [^,;:(]*$/, ".");
      const short = cut === s ? s.replace(/ \S+$/, ".") : cut;
      for (const left of ["", short]) expect(missing(flat(rules).replace(s, () => left))).toEqual([s]);
    }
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

  test("a build's start and an install that worked stay out of his thread; what a later rule sends him is exempt", () => {
    for (const must of ["answers to him, the morning message, whatever needs his tap (a Ship card, an ask, an approval), a Ship that failed,", "and what a rule below says to tell him.",
      "Only if he asked for it, tell him in one line it started", "installed, note it on the item and say nothing in his thread, unless he asked",
      "Not installed: tell him in one line why.", "Not landed: tell him in one line why", "tell him in one line that it's held and why"])
      expect(f).toContain(must);
  });

  test("the missing send tool is never called the design", () => {
    expect(rules).not.toMatch(/^#.*by design/m);
    expect(f).toContain("sending for him isn't built yet");
  });

  test("a review submitted while stopped is queued, as the code does it", () => {
    expect(f).not.toContain("refuses to submit");
    expect(f).toContain("A review you submit while stopped is queued and goes out by itself then.");
    const submit = read("../rootfs/opt/cain/review/cli.ts").split('case "submit"')[1].split("\n  case ")[0];
    expect(submit).toMatch(/\n    leave\(b\);[\s\S]*Queued, not sent:/);   // both there, in this order
  });

  test("what the reviewers read is said the same way on the card, in the rules and in the docs", () => {
    expect(REVIEW_READ).toBe("The reviewers read only the brief Cain sent them, not the whole code.");
    expect(f).toContain("reviewers read only the brief you sent, not the whole code");
    expect(f).toContain("A review of a pull request carries the real diff in body");
    expect(flat(read("../DOCS.md"))).toContain("reviewers read only the brief Cain sent them, not the whole code");
    expect(flat(read("../../RELEASING.md"))).toContain(REVIEW_READ);
  });
});

// The Ship gate's refusals were echoed here, command by command. They are cut because the gate prints each one itself,
// with what must be true first (no watch running, the new head pushed): the whole condition is held, not only the command.
// The commands he may run from a refusal, and when, are in the core list.
describe("the Ship gate prints the advice its rules no longer repeat", () => {
  const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  const gate = code("../rootfs/opt/cain/link/shipgate.ts"), merge = code("../rootfs/opt/cain/link/merge.ts"), link = code("../rootfs/opt/cain/link/core.ts");
  const said: [string, string, string][] = [
    ["another live acceptance stands", gate, "supersede it first (keeper.sh ship-gate --supersede ${other[0]}, once the pull request's head has moved past it)"],
    ["a card for another head", link, "if this head replaces it (a rebase), run keeper.sh ship-gate --supersede ${watched[0]}, then watch this head"],
    ["the head is still the old one", gate, "supersede only once a new head has been pushed"],
    ["a supersede is owed", gate, "once the wait is over run: /opt/cain/keeper.sh ship-gate --supersede ${sha}, then watch the pull request's head again"],
    ["an owed supersede is cleared", gate, "the mark is cleared, and the acceptance of ${sha} stands as the pull request's current one"],
    ["the generation file can't be read", gate, "once no watch of this pull request is running, rewrite it with: /opt/cain/keeper.sh ship-gate --recover-generation ${pr}, then watch the pull request's head again"],
    ["a record can't be read", gate, "once no watch runs, set it aside with: /opt/cain/keeper.sh ship-gate --quarantine ${sha}"],
    ["a watch lock doesn't parse", gate, "once no watch of it runs, set it aside with: /opt/cain/keeper.sh ship-gate --quarantine-lock ${pr}, then try again"],
    ["a set-aside file names no pull request", gate, "once no watch runs, move it to the archive folder with: /opt/cain/keeper.sh ship-gate --set-aside ${dir}/${n} --pr ${pr}"],
    ["a record wasn't put back", gate, "once no watch of this pull request runs, and after setting aside or removing whatever now stands at ${f}, restore it with: mv -n ${as} ${f}"],
    ["the quarantine log can't be read", gate, "make that file readable again (never delete it), then try again"],
    ["a quarantine is at work", gate, "so a record may be away from its place: try again in a minute"],
    ["a watch lock can't be taken", gate, 'run the watch again once no other watch of this pull request is running, and if this repeats with no watch running, ${pr ? `set a lock that doesn\'t parse aside with: /opt/cain/keeper.sh ship-gate --quarantine-lock ${pr}, or ` : ""}remove the lock with: rm -f ${f}'],
    ["a stale lock was taken over", gate, "Acceptances kept before it no longer count: run the watch again for the pull request's head"],
    ["a watch ran past its bound", gate, "nothing was accepted; run the watch again"],
    ["curl is too old", gate, "update curl on the Pi"],
    ["the cause is on the Pi", gate, "the cause is on the Pi, not GitHub"],
    ["another head appeared", merge, "watch the head actually pushed with --head"],
    ["the head moved", merge, "watch the new head with --head once it is pushed"],
    ["GitHub's head can't be read for a card", link, "Show the card again in a minute"],
  ];
  for (const [when, src, words] of said) test(when, () => expect(src).toContain(words));
});

// Cain 0.27.2, the format (Dane, Dec 5: "getting blasted with notifs that I'm not sure they are relevant/meaningful.
// and even if they were... its a wall of text with no format/style/context."). What his bot says for each alarm:
// a bold title, then a line or two, without the stock sentences, no shell command, and quiet (no push) for what
// the App heals by itself.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const CAIN = join(import.meta.dir, "..", "rootfs", "opt", "cain");
const NOTICE = join(CAIN, "notice.sh");
const src = readFileSync(NOTICE, "utf8");
const kinds = [...src.slice(src.indexOf("alarm() {"), src.indexOf("cleared_text() {")).matchAll(/^    ([a-z-]+)\) (?:T=|local )/gm)].map((m) => m[1]);
const dm = (k: string, cause = "a cause") => {
  const r = Bun.spawnSync(["bash", NOTICE, "dm", k, cause], { stdout: "pipe", stderr: "pipe", env: { ...process.env, NOTICE_DATA: "/nonexistent" } });
  expect([k, r.exitCode]).toEqual([k, 0]);
  const lines = r.stdout.toString().trimEnd().split("\n");
  return { title: lines[0], body: lines.slice(1, -1).join("\n"), mode: lines[lines.length - 1] };
};
const RESTARTS = ["restarts", "self-loop", "unseen-loop", "boots", "asked-loop", "start-loop", "update-exits", "update-unseen", "update-boots", "update-asked", "update-starts"];

describe("what his bot says for an alarm (Cain 0.27.2)", () => {
  test("every alarm: a bold title, then a short body without the stock sentences or a shell command", () => {
    expect(kinds.length).toBeGreaterThan(35);
    for (const k of kinds) {
      const { title, body } = dm(k);
      expect([k, /^\*\*[^*\n]+\*\*$/.test(title)]).toEqual([k, true]);
      expect([k, body.length > 0, body.length <= 520]).toEqual([k, true, true]);
      for (const stock of ["The Cain App's log has the details.", "The stops were requested:", "the way back is in the App's documentation", "Nothing rolls back by itself."])
        expect([k, body.includes(stock)]).toEqual([k, false]);
      expect([k, /\bsudo\b|docker|\becho\b.*\|/.test(body)]).toEqual([k, false]);
      // The title isn't said again as the body's opening words.
      expect([k, body.startsWith(`${title.slice(2, -2)}:`)]).toEqual([k, false]);
    }
  }, 60_000);
  test("the restart counts are quiet and say only their count; Home Assistant's text keeps the whole rule", () => {
    for (const k of RESTARTS) {
      const d = dm(k, "13 in 24 hours");
      expect([k, d.mode, d.body]).toEqual([k, "quiet", "13 in 24 hours."]);
    }
    const ha = Bun.spawnSync(["bash", NOTICE, "text", "asked-loop", "13 in 24 hours"], { stdout: "pipe" }).stdout.toString();
    expect(ha).toContain("The Supervisor's log says who asked.");
  });
  test("what needs him, or means he can't answer, still pushes", () => {
    for (const k of ["needs-signin", "signin", "self-off", "frozen", "usage-limit", "breach", "exited", "session", "surface-off", "surface-dryrun", "surface-rotation", "tampered", "review-files"])
      expect([k, dm(k).mode]).toEqual([k, "push"]);
  });
  test("the site's dry run: counts in plain words and the filter's id, no command", () => {
    const d = dm("surface-dryrun", "8de57a24930ed48a 189 8 12 169 0 0");
    expect(d.title).toBe("**Your site is paused for a new filter**");
    expect(d.body).toBe("Of 189 rows, 169 would go up and 20 stay home (8 for a private term, 12 for an unknown or name-like word). It stays paused until this filter (8de57a24930ed48a) is turned on.");
    expect(dm("surface-dryrun", "8de57a24930ed48a 189 8 12 169 3 1").body).toContain("3 pass only because of the large word list and 1 only through your allow list");
    expect(readFileSync(join(import.meta.dir, "..", "DOCS.md"), "utf8")).toContain("cat > /data/surface-feed/enabled");
  });
  test("a quiet alarm skips Home Assistant's push; clears, packed restart messages and keeper lines go quiet", () => {
    expect(src).toContain('if [ -n "$q" ]; then :   # (0.27.2) a quiet alarm: his DM only, no push from Home Assistant');
    expect(src).toContain('discord_send "${packs[$i]}" quiet');
    expect(src).toContain('discord_send "$CM" quiet');
    expect(src).toContain('discord_send "$l" quiet');
  });
  test("the run script no longer sends its own sign-in DM: the probe's sign-in alarm is the one", () => {
    const run = readFileSync(join(import.meta.dir, "..", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
    expect(run).not.toContain("his Claude sign-in has expired. Only you can sign him in");
    expect(src).toContain("needs-signin) T=");
  });
});

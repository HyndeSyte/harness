// Cain 0.27.2, the format (Dane, Dec 5: "getting blasted with notifs that I'm not sure they are relevant/meaningful.
// and even if they were... its a wall of text with no format/style/context."). What his bot says for each alarm:
// a bold title, then a line or two, without the stock sentences, no shell command, and quiet (no push) for what
// the App heals by itself.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
      expect([k, body.length > 0, body.length <= 600]).toEqual([k, true, true]);
      for (const stock of ["The Cain App's log has the details.", "The stops were requested:", "the way back is in the App's documentation", "Nothing rolls back by itself."])
        expect([k, body.includes(stock)]).toEqual([k, false]);
      expect([k, /\bsudo\b|docker|\becho\b.*\|/.test(body)]).toEqual([k, false]);
      // The title isn't said again as the body's opening words.
      expect([k, body.startsWith(`${title.slice(2, -2)}:`)]).toEqual([k, false]);
    }
  }, 60_000);
  test("the restart counts are quiet and say only their count; Home Assistant's text keeps the whole rule", () => {
    for (const k of RESTARTS.filter((x) => !x.startsWith("update-"))) {
      const d = dm(k, "13 in 24 hours");
      expect([k, d.mode, d.body]).toEqual([k, "quiet", "13 in 24 hours."]);
    }
    // The update lines keep their sentence: their cause is a version, not a count.
    for (const k of RESTARTS.filter((x) => x.startsWith("update-"))) {
      const d = dm(k, "Cain 0.27.1, installed 3 hours ago");
      expect([k, d.mode, d.body.includes("Cain 0.27.1, installed 3 hours ago"), d.body.length > 40]).toEqual([k, "quiet", true, true]);
    }
    // A cause's markdown marks are shown as they are, and no full stop follows a closing bracket.
    expect(dm("unseen-loop", "4 in 30 minutes (see log_x)").body).toBe("4 in 30 minutes (see log\\_x)");
    const ha = Bun.spawnSync(["bash", NOTICE, "text", "asked-loop", "13 in 24 hours"], { stdout: "pipe" }).stdout.toString();
    expect(ha).toContain("The Supervisor's log says who asked.");
  });
  test("what needs him, or means he can't answer, still pushes", () => {
    for (const k of ["needs-signin", "signin", "self-off", "frozen", "usage-limit", "breach", "exited", "session", "surface-off", "surface-dryrun", "surface-rotation", "tampered", "review-files", "review-decisions", "surface-stale", "heals-unsaid", "surface-ready"])
      expect([k, dm(k).mode]).toEqual([k, "push"]);
  });
  test("the site's dry run: counts in plain words and the filter's id, no command", () => {
    const d = dm("surface-dryrun", "8de57a24930ed48a 189 8 12 169 0 0");
    expect(d.title).toBe("**Your site is paused for a new filter**");
    expect(d.body).toBe("Of 189 rows, 169 would go up and 20 stay home (8 for a private term, 12 for an unknown or name-like word). It stays paused until this filter (8de57a24930ed48a) is turned on.");
    expect(dm("surface-dryrun", "8de57a24930ed48a 189 08 12 169 0 0").body).toContain("20 stay home");   // a leading zero is still a number
    expect(dm("surface-dryrun", "8de57a24930ed48a 189 8 12 169 3 1").body).toContain("3 pass only because of the large word list and 1 only through your allow list");
    expect(readFileSync(join(import.meta.dir, "..", "DOCS.md"), "utf8")).toContain("cat > /data/surface-feed/enabled");
  });
  test("raised for real: a quiet alarm reaches his bot silently and Home Assistant not at all; a pushing one reaches both", () => {
    const d = mkdtempSync(join(tmpdir(), "alarm-format-"));
    mkdirSync(join(d, "opt")); mkdirSync(join(d, "bin"));
    writeFileSync(join(d, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${d}/bot"\n`, { mode: 0o755 });
    writeFileSync(join(d, "bin", "curl"), `#!/bin/bash\ncat > /dev/null\necho post >> "${d}/ha"\n`, { mode: 0o755 });
    if (!Bun.which("flock")) writeFileSync(join(d, "bin", "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(d, "options.json"), JSON.stringify({ notice_hook: "h".repeat(40) }));
    const env = { ...process.env, PATH: [join(d, "bin"), process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"), NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d,
      NOTICE_OPTIONS: join(d, "options.json"), NOTICE_PROBED: join(d, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
    const run = (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env });
    const lines = (f: string) => (existsSync(join(d, f)) ? readFileSync(join(d, f), "utf8").split("\n").filter(Boolean) : []);
    expect(run("tell", "asked-loop", "13 in 24 hours").exitCode).toBe(0);
    expect(lines("bot")).toEqual(["quiet|**Cain's App keeps being restarted** 13 in 24 hours."]);
    expect(lines("ha")).toEqual([]);
    expect(run("tell", "needs-signin", "").exitCode).toBe(0);
    expect(lines("bot").at(-1)).toStartWith("push|**Cain needs sign-in** ");
    expect(lines("ha")).toEqual(["post"]);
    expect(run("clear", "asked").exitCode).toBe(0);
    expect(lines("bot").at(-1)).toBe("quiet|Cain's App is no longer being restarted again and again.");
  }, 30_000);
  test("a quiet alarm skips Home Assistant's push; clears, packed restart messages and keeper lines go quiet", () => {
    expect(src).toContain('if [ -n "$q" ]; then :   # (0.27.2) a quiet alarm: his DM only, no push from Home Assistant');
    expect(src).toContain('discord_send "${packs[$i]}" quiet');
    expect(src).toContain('discord_send "$CM" quiet');
    expect(src).toContain('discord_send "$l" quiet');
  });
  test("the run script no longer sends its own sign-in DM: the probe's sign-in alarm is the one", () => {
    const run = readFileSync(join(import.meta.dir, "..", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
    expect(run).not.toContain("his Claude sign-in has expired. Only you can sign him in");
    // watch.sh reads /data/alerted-login as "he was told": it is set only once the probe's alarm reached his bot,
    // so watch.sh's own sign-in alarm stays the fallback while the probe isn't running.
    expect(run).toContain("grep -qx 'kind needs-signin' /data/c1/notice.d/probe 2>/dev/null && grep -qx 'discord 1' /data/c1/notice.d/probe 2>/dev/null; then\n      touch /data/alerted-login");
    expect(readFileSync(join(CAIN, "watch.sh"), "utf8")).toContain('[ -f "$ALERTED" ] || odd=signin');
    expect(src).toContain("needs-signin) T=");
  });
});

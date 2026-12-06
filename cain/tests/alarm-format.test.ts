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
  test("clears go quiet; a quiet alarm skips Home Assistant only once his bot took it or holds it", () => {
    expect(src).toContain('if [ -n "$q" ] && { [ "$discord" = 1 ] || [ -n "$held" ]; }; then :');
    expect(src).toContain('discord_send "$CM" quiet');
  });
  test("the run script no longer sends its own sign-in DM: the probe's sign-in alarm is the one", () => {
    const run = readFileSync(join(import.meta.dir, "..", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
    expect(run).not.toContain("his Claude sign-in has expired. Only you can sign him in");
    // (round 1, 3) It reads no probe state: notice.sh sets the mark, the run script only takes it down.
    expect(run).not.toContain("notice.d/probe");
    expect(run).not.toContain("touch /data/alerted-login");
    expect(readFileSync(join(CAIN, "watch.sh"), "utf8")).toContain('[ -f "$ALERTED" ] || odd=signin');
    expect(src).toContain("needs-signin) T=");
  });
});

// Round 1 of review: each fix raised for real, through notice.sh with stand-ins for his bot (alert.sh, which notes
// each message's mode and text) and Home Assistant (curl).
function world(o: { bot?: "ok" | "none" | "joined"; ha?: boolean; notice?: string } = {}) {
  const d = mkdtempSync(join(tmpdir(), "alarm-round1-"));
  mkdirSync(join(d, "opt")); mkdirSync(join(d, "bin"));
  const bot = o.bot ?? "ok";
  writeFileSync(join(d, "opt", "alert.sh"), bot === "none" ? "#!/bin/bash\nexit 1\n"
    : `#!/bin/bash\n${bot === "joined" ? "case \"$1\" in *$'\\n\\n'*) exit 1 ;; esac\n" : ""}printf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${d}/bot"\n`, { mode: 0o755 });
  // Home Assistant's stand-in notes each alarm it was posted ("<state> <alarm>"); the daily probe's post is left out.
  writeFileSync(join(d, "bin", "curl"), `#!/bin/bash\ncat > /dev/null\np=""; for a in "$@"; do [ "$p" = --data-binary ] && printf '%s' "$a" | jq -r '.state + " " + .alarm' | grep -v '^test ' >> "${d}/ha"; p="$a"; done\nexit 0\n`, { mode: 0o755 });
  if (!Bun.which("flock")) writeFileSync(join(d, "bin", "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  // Home Assistant unavailable: no notice_hook set.
  writeFileSync(join(d, "options.json"), JSON.stringify(o.ha === false ? {} : { notice_hook: "h".repeat(40) }));
  const env = { ...process.env, PATH: [join(d, "bin"), process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"), NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d,
    NOTICE_OPTIONS: join(d, "options.json"), NOTICE_PROBED: join(d, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
  const run = (...a: string[]) => Bun.spawnSync(["bash", o.notice ?? NOTICE, ...a], { env, stdout: "pipe", stderr: "pipe" });
  const lines = (f: string) => (existsSync(join(d, f)) ? readFileSync(join(d, f), "utf8").split("\n").filter(Boolean) : []);
  return { d, run, lines };
}
// tells takes the restart alarms only, and those are all quiet, so a mixed moment can't be raised through it as it
// is: a copy of notice.sh whose tells also takes exited stands in for a moment that holds an alarm that needs him.
function mixedNotice(): string {
  const d = mkdtempSync(join(tmpdir(), "alarm-mixed-"));
  const guard = 'case "$RESTART_KINDS" in *" $a "*) ;;';
  expect(src.split(guard).length).toBe(2);
  const f = join(d, "notice.sh");
  writeFileSync(f, src.replace(guard, 'case "$RESTART_KINDS exited " in *" $a "*) ;;'), { mode: 0o755 });
  return f;
}

describe("round 1: a moment keeps each alarm's mode", () => {
  test("asked-loop with exited in one moment: the joined DM pushes (no 4096), with Home Assistant unavailable", () => {
    const w = world({ ha: false, notice: mixedNotice() });
    const r = w.run("tells", "asked-loop", "13 in 24 hours", "exited", "it ended with code 1");
    expect(r.exitCode).toBe(0);
    expect(w.lines("bot").length).toBe(1);
    const [mode, text] = w.lines("bot")[0].split(/\|(.*)/s);
    expect(mode).toBe("push");
    expect(text).toContain("**Cain's App keeps being restarted** 13 in 24 hours.");
    expect(text).toContain("**Cain is stopped**");
    expect(w.lines("ha")).toEqual([]);
    // The bot stand-in is alert.sh itself in production: push means no silent flag there.
    const alert = readFileSync(join(CAIN, "alert.sh"), "utf8");
    expect(alert).toContain('flags=4; [ "${2:-}" = quiet ] && flags=4100');
  });
  test("a moment of quiet alarms only still goes silent", () => {
    const w = world({ ha: false });
    expect(w.run("tells", "asked-loop", "13 in 24 hours", "start-loop", "13 starts in 24 hours: 13 asked").exitCode).toBe(0);
    expect(w.lines("bot").map((l) => l.split("|")[0])).toEqual(["quiet"]);
  });
  test("a joined send that failed: each alarm goes alone with its own mode", () => {
    const w = world({ bot: "joined", ha: false, notice: mixedNotice() });
    expect(w.run("tells", "asked-loop", "13 in 24 hours", "exited", "it ended with code 1").exitCode).toBe(0);
    expect(w.lines("bot").map((l) => l.split("|")[0])).toEqual(["quiet", "push"]);
  });
});

describe("round 1: a quiet alarm falls back to Home Assistant when his bot misses it", () => {
  test("bot down, start-loop posts once to Home Assistant; once the bot is back it says it silently, and no second post", () => {
    const w = world({ bot: "none" });
    expect(w.run("tell", "start-loop", "13 starts in 24 hours: 13 asked").exitCode).toBe(0);
    expect(w.lines("bot")).toEqual([]);
    expect(w.lines("ha")).toEqual(["on start-loop"]);
    w.run("tick");
    expect(w.lines("ha")).toEqual(["on start-loop"]);                             // Home Assistant's own daily rule: once
    writeFileSync(join(w.d, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s|%s\\n' "\${2:-push}" "\${1//$'\\n'/ }" >> "${w.d}/bot"\n`, { mode: 0o755 });
    w.run("tick");
    expect(w.lines("bot").map((l) => l.split("|")[0])).toEqual(["quiet"]);
    expect(w.lines("ha")).toEqual(["on start-loop"]);
  });
  test("bot up: a quiet alarm still never reaches Home Assistant", () => {
    const w = world();
    expect(w.run("tell", "start-loop", "13 starts in 24 hours: 13 asked").exitCode).toBe(0);
    w.run("tick");
    expect(w.lines("ha")).toEqual([]);
  });
});

describe("round 1: one sign-in alarm, told once", () => {
  const RUN = readFileSync(join(import.meta.dir, "..", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
  // The run script's own handling of the mark, as it stands, with /data moved to the test's folder.
  const runBlock = (d: string, state: string) => {
    const i = RUN.indexOf('    if [ "$state" = ready ]; then\n      rm -f /data/alerted-login');
    expect(i).toBeGreaterThan(0);
    const block = RUN.slice(i, RUN.indexOf("    fi\n", i) + 7).replaceAll("/data/", `${d}/`);
    return Bun.spawnSync(["bash", "-c", `state=${state}\n${block}`]).exitCode;
  };
  // watch.sh once, with his screen at a login menu: the real screen readers, a stand-in tmux and notice.sh.
  const watch = (d: string) => {
    const opt = join(d, "wopt"), bin = join(d, "wbin");
    if (!existsSync(opt)) {
      mkdirSync(opt); mkdirSync(bin);
      writeFileSync(join(bin, "tmux"), '#!/bin/bash\nif [ "$2" = display ]; then case "$*" in *pane_pid*) echo 4242 ;; *) echo 120 ;; esac; exit 0; fi\nif [ "$2" = capture-pane ]; then printf "%s\\n" "$STUB_SCREEN"; exit 0; fi\nexit 0\n', { mode: 0o755 });
      writeFileSync(join(opt, "notice.sh"), `#!/bin/bash\necho "$*" >> "${d}/watch-notice"\n`, { mode: 0o755 });
    }
    const env = { ...process.env, PATH: [bin, process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"), WATCH_OPT: opt, TYPING_SH: join(CAIN, "typing.sh"),
      PROMPT_STATE: join(CAIN, "prompt-state.sh"), WATCH_DIR: join(d, "watch"), RELAY_QUEUE: join(d, "queue"), CHECKIN_DIR: join(d, "done"),
      CHECKIN_DELIVERED: join(d, "delivered"), CHECKIN_TRY: join(d, "try"), WATCH_NOW: "9000000", WATCH_HM: "0300", WATCH_DAY: "2026-12-06",
      WATCH_ODD_S: "0", WATCH_ALERTED: join(d, "alerted-login"), STUB_SCREEN: "Welcome to Claude Code\n Select login method:" };
    delete (env as Record<string, string | undefined>).CAIN_AS;
    expect(Bun.spawnSync(["bash", join(CAIN, "watch.sh")], { env }).exitCode).toBe(0);
    return existsSync(join(d, "watch-notice")) ? readFileSync(join(d, "watch-notice"), "utf8").split("\n").filter(Boolean) : [];
  };
  test("the probe's sign-in alarm reaches his bot: the mark is set, the run script keeps it, watch.sh raises nothing", () => {
    const w = world({ ha: false });
    expect(w.run("tell", "needs-signin", "").exitCode).toBe(0);
    expect(readFileSync(join(w.d, "c1", "notice.d", "probe"), "utf8")).toMatch(/^kind needs-signin$/m);   // a real state file
    expect(existsSync(join(w.d, "alerted-login"))).toBe(true);
    expect(runBlock(w.d, "login_needed")).toBe(0);
    expect(existsSync(join(w.d, "alerted-login"))).toBe(true);
    expect(watch(w.d)).toEqual([]);
    expect(w.lines("bot").filter((l) => l.includes("sign-in") || l.includes("sign in")).length).toBe(1);
    // Signed in again: the run script takes the mark down.
    expect(runBlock(w.d, "ready")).toBe(0);
    expect(existsSync(join(w.d, "alerted-login"))).toBe(false);
  });
  test("bot down, Home Assistant took it: the mark is set too", () => {
    const w = world({ bot: "none" });
    expect(w.run("tell", "needs-signin", "").exitCode).toBe(0);
    expect(w.lines("ha")).toEqual(["on needs-signin"]);
    expect(existsSync(join(w.d, "alerted-login"))).toBe(true);
    expect(watch(w.d)).toEqual([]);
  });
  test("neither took it: no mark, and watch.sh's own sign-in alarm is the fallback", () => {
    const w = world({ bot: "none", ha: false });
    w.run("tell", "needs-signin", "");
    expect(existsSync(join(w.d, "alerted-login"))).toBe(false);
    expect(watch(w.d)).toEqual(["tell signin for 0 minutes"]);
  });
});

describe("round 1: notice.sh say pushes unless its caller says quiet", () => {
  test("a keeper line pushes; the heals count passes quiet", () => {
    const w = world();
    expect(w.run("say", "Cain was rolled back to 0.27.1").exitCode).toBe(0);
    expect(w.run("say", "Cain froze and was restarted 4 times today.", "quiet").exitCode).toBe(0);
    expect(w.lines("bot").map((l) => l.split("|")[0])).toEqual(["push", "quiet"]);
    const main = readFileSync(join(CAIN, "probe", "main.ts"), "utf8");
    expect(main).toContain('d.notice("say", healsLine(first, now, tz)!, "quiet")');
    const keeper = readFileSync(join(CAIN, "probe", "keeper.ts"), "utf8");
    expect(keeper).toContain('p.notice, "say", line]');
  });
});

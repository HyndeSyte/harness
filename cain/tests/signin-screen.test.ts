// A restart that "asked for a sign-in" with a working sign-in (Cain 0.26.1).
//   - The screen watch has one rule, signin-screen.sh, which the run script's login_needed and the probe's
//     screenOf both run, tested here against one table of Claude Code 2.1.317's real screens
//     (signin-screens.ts): each real sign-in error alarms as that build draws it (a "⎿" row, a "●" line,
//     plain); its renewal note never does, whole or wrapped, nor his own words or a typed line.
//   - The start's log line (c1/signin-facts.ts) gives his config folder, whether the sign-in file there
//     is readable, and its two expiry times, and nothing else of the file.
//   - Nothing the start hands his session moves his sign-in elsewhere (no token, key or provider
//     variable, no apiKeyHelper or forceLoginMethod in his managed settings).
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { constants as FS } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SIGNIN_BROKEN, SIGNIN_SCRIPT, screenOf, signinAt, signinScreen } from "../rootfs/opt/cain/probe/core.ts";
import { screenFrom } from "../rootfs/opt/cain/probe/main.ts";
import { ASKS, FOOTER, NOT_ASKED, NO_ORIGIN_WORDS } from "./signin-screens.ts";
import { FAILED, MAX_BYTES, NOT_READ, OPEN_FLAGS, configDir, readSignin, signinFacts, when } from "../rootfs/opt/cain/c1/signin-facts.ts";

const R = join(import.meta.dir, "../rootfs");
const read = (p: string) => readFileSync(join(R, p), "utf8");
const code = (s: string) => s.split("\n").filter((l) => !/^\s*(#|\/\/)/.test(l)).join("\n");
const SCRIPT = join(R, "opt/cain/signin-screen.sh");
// cols: the pane's width, handed to the rule as SIGNIN_COLS as both callers hand it.
const asks = (screen: string, lc = "C.UTF-8", args: string[] = [], cols?: number | string) =>
  Bun.spawnSync(["bash", SCRIPT, ...args], { stdin: Buffer.from(screen),
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: lc, ...(cols === undefined ? {} : { SIGNIN_COLS: String(cols) }) } }).exitCode === 0;
// A stand-in for signin-screen.sh that answers with `body` (an exit code, or a hang).
const stub = (body: string) => {
  const f = join(mkdtempSync(join(tmpdir(), "signin-rule-")), "signin-screen.sh");
  writeFileSync(f, `#!/bin/bash\ncat >/dev/null\n${body}\n`, { mode: 0o755 });
  return f;
};
const BROKEN: [string, string][] = [["exit 2", "exit 2"], ["a hang", "trap '' TERM; exec sleep 30"]];

// One rule, one table (Cain 0.26.1): the same screens through the script itself, through the probe's
// screenOf, and through the run script's own login_needed line.
describe("the sign-in rule: Claude Code 2.1.317's real screens, one table for the run script and the probe", () => {
  test("signin-screen.sh: each real sign-in error alarms, in its real drawing, in any locale", () => {
    for (const c of ASKS) for (const lc of ["C.UTF-8", "C"]) expect([c.name, lc, asks(c.screen, lc, [], c.cols)]).toEqual([c.name, lc, true]);
  });
  test("signin-screen.sh: the renewal note (whole or wrapped at 80, 60 and narrower), his words and typed lines don't", () => {
    for (const c of NOT_ASKED) for (const lc of ["C.UTF-8", "C"]) expect([c.name, lc, asks(c.screen, lc, [], c.cols)]).toEqual([c.name, lc, false]);
  });
  test("the table has the wrapped note at 80 and at 60 columns, and each error's real prefix", () => {
    const names = [...ASKS, ...NOT_ASKED].map((c) => c.name).join("\n");
    for (const n of ["wrapped, 80 columns", "wrapped, 60 columns", "⎿ row", "● line", "plain"]) expect([n, names.includes(n)]).toEqual([n, true]);
    // The wrapped notes really are split: "renew" on a line without "Your login expires in".
    for (const c of NOT_ASKED.filter((c) => /footer note wrapped|wrapped, (40|30) columns/.test(c.name))) {
      const lines = c.screen.split("\n");
      expect([c.name, lines.some((l) => /renew/.test(l) && !/your login expires in/i.test(l))]).toEqual([c.name, true]);
    }
  });
  test("the probe's screenOf runs that same script on the capture", () => {
    for (const c of ASKS) expect([c.name, screenOf(c.screen, "other", undefined, undefined, c.cols)]).toEqual([c.name, "signin"]);
    for (const c of NOT_ASKED) expect([c.name, screenOf(c.screen, "ready", undefined, undefined, c.cols) === "signin"]).toEqual([c.name, false]);
    for (const c of [...ASKS, ...NOT_ASKED]) expect([c.name, signinScreen(c.screen, SIGNIN_SCRIPT, 10000, c.cols)]).toEqual([c.name, ASKS.includes(c) ? "signin" : "none"]);
    // Through the probe's pass reading too (main.ts screenFrom), the width read with the capture.
    for (const c of [...ASKS, ...NOT_ASKED]) expect([c.name, screenFrom({ capture: c.screen, prompt: "ready", cols: c.cols }) === "signin"]).toEqual([c.name, ASKS.includes(c)]);
    expect(SIGNIN_SCRIPT).toBe(SCRIPT);
    const core = code(read("opt/cain/probe/core.ts"));
    expect(core).not.toMatch(/your login expires in/i);   // no second copy of the rule
  });
  // Round 2, point 1: a "●" line counts only as one of Claude Code's complete error forms, never as his
  // own words that begin with an error's opening words, at 80 and at 60 columns.
  test("a ● line counts only as a complete error form; his words beginning like one never do", () => {
    for (const w of [80, 60]) for (const o of ["Please run /login", "Please run /login · API Error: 401", "Login expired", "Login expired · Please run /login", "Not logged in", "Invalid API key"]) {
      const n = `his own words beginning "${o}", ${w} columns`;
      const c = NOT_ASKED.find((c) => c.name === n);
      expect([n, c !== undefined && /^● /m.test(c.screen) && !asks(c.screen)]).toEqual([n, true]);
    }
    // The complete forms, whole, wrapped at 80 and 60 columns: each alarms; cut short or with more after, it doesn't.
    for (const t of ["● Login expired · Please run /login", "● API Error: 401 Invalid API key · Please run /login"]) {
      expect([t, asks(`${t}\n`)]).toEqual([t, true]);
      expect([t, asks(`${t} on the Cain page\n`)]).toEqual([t, false]);
      expect([t, asks(`${t.replace(/ · Please run \/login$/, "")}\n`)]).toEqual([t, false]);
    }
    expect(asks("● Please run /login · API Error: 401\n")).toBe(false);
  });
  // Review round 1 of 0.27.2: each fix's screens are in the table (so both callers run them, above), and hold here too.
  test("round 1 of 0.27.2: the 401 alarms whole and wrapped, never with more after it or quoted", () => {
    for (const w of [80, 60]) for (const n of [`the expired sign-in's 401, ● line, whole, ${w} columns`, `the expired sign-in's 401, ● line wrapped, ${w} columns`]) {
      const c = ASKS.find((c) => c.name === n);
      expect([n, c !== undefined && asks(c.screen) && screenOf(c.screen, "other") === "signin"]).toEqual([n, true]);
    }
    // The wrapped one really is wrapped: its closing brace on a row of its own text, not the dot's.
    const wrapped = ASKS.find((c) => c.name === "the expired sign-in's 401, ● line wrapped, 60 columns")!;
    expect(wrapped.screen.split("\n").filter((l) => l.startsWith("  ") && !l.includes("⏵")).length).toBeGreaterThan(2);
    for (const w of [80, 60]) for (const n of [`the 401 followed by prose, ${w} columns`, `the 401 followed by a brace and prose, ${w} columns`, `his reply quoting the 401 inside a sentence, ${w} columns`]) {
      const c = NOT_ASKED.find((c) => c.name === n);
      expect([n, c !== undefined && !asks(c.screen) && screenOf(c.screen, "ready") !== "signin"]).toEqual([n, true]);
    }
    const ok = 'Please run /login · API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"x"}}';
    expect(asks(`● ${ok}\n`)).toBe(true);
    for (const bad of [`● ${ok} more`, `● ${ok}}`, `● ${ok.replace("authentication_error", "permission_error")}`, `● ${ok.slice(0, -1)}`,
                       `● Please run /login · API Error: 401 x {"error":{"type":"authentication_error"}}`, `● Note: ${ok}`]) expect([bad, asks(`${bad}\n`)]).toEqual([bad, false]);
  });
  test("round 1 of 0.27.2: a typed block ends where Claude Code's input ends, never at a row's first character", () => {
    expect(asks("❯ hi\n  Not logged in · Run /login\n")).toBe(true);
    expect(asks("❯ it said\n  Not logged in · Run /login\n  is that bad?\n")).toBe(false);
    // A typed line long enough that the row under it is its own wrap stays typed at the window's end.
    expect(asks("❯ [App] Relayed by the add-on: the calendar App says its\n  token has expired, run /login there\n")).toBe(false);
    // Any first character, a mark included, stays in the typed block: under a long line, and under a short
    // one with a rule after it. No fixture line is empty.
    for (const first of ["⚠ Invalid API key", "● Login expired · Please run /login", "⏵ not logged in", "* invalid api key", "} run /login"]) {
      const screens = [`❯ [App] Dane wrote: look\n  ${first}\n  ok?\n`, `❯ x\n  ${first}\n${"─".repeat(40)}\n`];
      for (const sc of screens) {
        expect([first, sc.replace(/\n$/, "").split("\n").every((l) => l.trim() !== "")]).toEqual([first, true]);
        expect([first, sc, asks(sc), asks(sc, "C.UTF-8", [], 80)]).toEqual([first, sc, false, false]);
      }
    }
  });
  test("round 1 of 0.27.2: no origin, no alarm, and no sign-in under way", () => {
    for (const words of NO_ORIGIN_WORDS) {
      const cs = NOT_ASKED.filter((c) => c.name.includes(`"${words}"`) && /scrolled off/.test(c.name));
      expect([words, cs.length]).toEqual([words, 3]);
      for (const c of cs) {
        const win = c.screen.split("\n").filter((l) => l.trim()).slice(-12);
        expect([c.name, /^  \S/.test(win[0]), win.some((l) => l.toLowerCase().includes(words.toLowerCase()))]).toEqual([c.name, true, true]);
        expect([c.name, asks(c.screen), asks(c.screen, "C.UTF-8", ["under-way"]), screenOf(c.screen, "ready")]).toEqual([c.name, false, false, "ready"]);
      }
    }
  });
  // Round 2, point 3: the probe's own check of a sign-in under way, in signin-screen.sh (under-way), reads only
  // lines outside "●" and typed blocks.
  test("the probe's own check of a sign-in under way reads only Claude Code's own lines", () => {
    const box = "Paste code here if prompted >\n";
    const link = "Browser didn't open? Use the url below to sign in:\nhttps://claude.ai/oauth/authorize?x=1\n";
    for (const s of [box, link, `  ${link}`]) {
      expect([s, asks(s, "C.UTF-8", ["under-way"]), screenOf(s, "other")]).toEqual([s, true, "signin"]);
    }
    for (const s of ["● Paste the code it gives you into the box on the Cain page.\n", "● Open https://claude.ai/oauth/authorize?x=1 to sign in\n",
                     "❯ [App] Dane pasted the code into the box\n", "> see https://claude.ai/oauth/authorize?x=1\n"]) {
      expect([s, asks(s, "C.UTF-8", ["under-way"]), screenOf(s, "ready")]).toEqual([s, false, "ready"]);
    }
    expect(Bun.spawnSync(["bash", SCRIPT, "other"], { stdin: Buffer.from(box) }).exitCode).toBe(2);
    const core = code(read("opt/cain/probe/core.ts"));
    expect(core).not.toMatch(/paste\.\*code|oauth\\\/authorize/);   // no second copy of the check in the probe
  });
  // Round 2, point 2: a broken rule never alarms and is never silent, in the probe.
  test("the probe: a rule answering 1 is no sign-in; 2, a hang or no script is an error, logged once a pass, never a sign-in", () => {
    const real = ASKS[0].screen;
    expect(signinScreen(real, stub("exit 1"))).toBe("none");
    for (const [what, body] of BROKEN) {
      const t0 = Date.now();
      const got = signinScreen(real, stub(body), 500);
      expect([what, got.startsWith("error: signin-screen.sh: ")]).toEqual([what, true]);
      expect(Date.now() - t0).toBeLessThan(5000);
      const errs: string[] = [];
      expect([what, screenOf(real, "ready", (c) => signinScreen(c, stub(body), 500), (w) => errs.push(w))]).toEqual([what, "ready"]);
      expect([what, errs.length]).toEqual([what, 1]);
      // Through the probe's pass reading (main.ts screenFrom): one log line, no sign-in; the next pass reads again.
      for (let pass = 1; pass <= 2; pass++) {
        const said: string[] = [];
        expect(screenFrom({ capture: real, prompt: "ready" }, (c) => signinScreen(c, stub(body), 500), (m) => said.push(m))).toBe("ready");
        expect([what, pass, said.length, said[0]?.startsWith(SIGNIN_BROKEN("").split("(")[0])]).toEqual([what, pass, 1, true]);
      }
    }
    expect(signinScreen(real, stub("exit 2"))).toBe("error: signin-screen.sh: exit 2");
    expect(signinScreen(real, stub("trap '' TERM; exec sleep 30"), 500)).toMatch(/^error: signin-screen\.sh: no answer within 0\.5 seconds/);
    expect(signinScreen(real, "/nonexistent/signin-screen.sh")).toBe("error: signin-screen.sh: exit 127");
    // An error in the under-way check is an error too, never a sign-in.
    const second = stub('[ "$1" = under-way ] && exit 3; exit 1');
    expect(signinScreen(real, second)).toBe("error: signin-screen.sh under-way: exit 3");
    // The fallback pattern is gone: nothing in the probe reads the sign-in words itself.
    const core = code(read("opt/cain/probe/core.ts"));
    expect(core).not.toMatch(/not logged in|token has expired|invalid api key/i);
    const main = code(read("opt/cain/probe/main.ts"));
    expect(main).toContain("screen: () => screenFrom(lastView)");
  }, 60000);
  // Review round 2 of 0.27.2: each fix's screens are in the table (so both callers run them, above), and hold here too.
  test("round 2 of 0.27.2: the footer is measured against the pane's width; without a number, the widest line", () => {
    for (const w of [80, 60]) {
      const c = ASKS.find((c) => c.name === `the footer's not logged in, plain, under a long typed line with nothing wider, ${w} columns`)!;
      const lines = c.screen.trimEnd().split("\n");
      // The typed line is the widest in the window: measured from the window alone the footer read as its wrap.
      expect([w, lines.length, lines[1], lines[0].length > lines[1].length, lines[0].length <= w]).toEqual([w, 2, FOOTER, true, true]);
      expect([w, asks(c.screen, "C.UTF-8", [], w), asks(c.screen), asks(c.screen, "C.UTF-8", [], ""), asks(c.screen, "C.UTF-8", [], "wide"), asks(c.screen, "C.UTF-8", [], "0")])
        .toEqual([w, true, false, false, false, false]);
      const wrap = NOT_ASKED.find((c) => c.name === `a typed line's own wrap at the footer's position, ${w} columns`)!;
      expect([w, wrap.screen.split("\n")[0].length, wrap.screen.split("\n")[1]]).toEqual([w, w, FOOTER]);
    }
    // The probe hands the rule the width it read with the capture.
    const seen = stub('[ "$SIGNIN_COLS" = 61 ] && [ -z "$1" ] && exit 0; exit 1');
    expect(signinScreen("x\n", seen, 10000, 61)).toBe("signin");
    expect(signinScreen("x\n", seen)).toBe("none");
    expect(screenOf("x\n", "ready", (c, cols) => signinScreen(c, seen, 10000, cols), undefined, 61)).toBe("signin");
    expect(screenFrom({ capture: "x\n", prompt: "ready", cols: 61 }, (c, cols) => signinScreen(c, seen, 10000, cols))).toBe("signin");
    expect(signinAt(ASKS.find((c) => c.cols === 80)!.screen, 80)).toBe("signin");
    const main = code(read("opt/cain/probe/main.ts"));
    expect(main).toContain(`-u display -p -t cain '#{pane_width}'`);
    expect(main).toContain("screenOf(v.capture, v.prompt, signin, (why) => say(SIGNIN_BROKEN(why)), v.cols)");
    expect(main).toContain("screenOf(v.capture, v.prompt, undefined, undefined, v.cols)");
  });
  test("round 2 of 0.27.2: at the footer's position only the exact footer counts, with or without a line above it", () => {
    expect(asks(`${FOOTER}\n`)).toBe(true);
    expect(asks(`  Not  logged in ·  Run /login\n`)).toBe(true);   // spaces as drawn
    for (const sc of ["❯ it said\n  ⚠ Invalid API key\n", "❯ it said\n ⚠ Invalid API key\n", "❯ it said\n  Invalid API key · Fix external API key\n",
                      "  Not logged in · Run /login there\n", "  not logged in · run /login\n", "❯ hi\n  Run /login\n"]) {
      expect([sc, asks(sc), asks(sc, "C.UTF-8", [], 80)]).toEqual([sc, false, false]);
    }
    for (const sc of ["❯ hi\n  Not logged in · Run /login\n", `  some line of the paste\n${FOOTER}\n`]) expect([sc, asks(sc, "C.UTF-8", [], 80)]).toEqual([sc, true]);
  });
  test("round 2 of 0.27.2: the 401 counts only with its own error type authentication_error, in valid JSON", () => {
    const pre = "● Please run /login · API Error: 401 ";
    for (const ok of ['{"type":"error","error":{"type":"authentication_error","message":"x"}}',
                      '{"error":{"message":"a \\"quoted\\" \\u00e9 }","type":"authentication_error"},"type":"error","n":[1,-2.5e3,true,null,{}]}']) {
      expect([ok, asks(`${pre}${ok}\n`)]).toEqual([ok, true]);
    }
    for (const bad of ['{"type":"error","error":{"type":"permission_error","example":"authentication_error"}}',
                       '{"type":"error","error":{"type":"permission_error"},"example":{"error":{"type":"authentication_error"}}}',
                       '{"x":{"error":{"type":"authentication_error"}}}', '{"error/type":"authentication_error"}',
                       '{"error":{"type":"authentication_error"},"error":{"type":"permission_error"}}',
                       '{"error":{"type":"authentication_error"} "x":1}', '{"error":{"type":"authentication_error",}}',
                       '{"error":{"type":"authentication_error","n":01}}', '{"error":{"type":"authentication_error","s":"\\q"}}',
                       '{"error":{"type":"authentication_error","s":"\\u12"}}', '{"error":{"type":authentication_error}}',
                       '{"error":{"type":"authentication_error"}}}', '{"error":{"type":"authentication_error"}']) {
      expect([bad, asks(`${pre}${bad}\n`)]).toEqual([bad, false]);
    }
    // The real error, whole and wrapped, still alarms (in the table above too).
    for (const c of ASKS.filter((c) => /expired sign-in's 401/.test(c.name))) expect([c.name, asks(c.screen)]).toEqual([c.name, true]);
    expect(NOT_ASKED.filter((c) => /the 401 with/.test(c.name)).length).toBe(12);
  });
  test("the run script's login_needed is signin-screen.sh on its last 30 lines, and nothing else", () => {
    const run = code(read("etc/services.d/cain/run"));
    expect(run).toContain(`signin=0; printf '%s\\n' "$last" | SIGNIN_COLS="\${cols:-}" timeout -k 2 "\${SIGNIN_TIMEOUT_S:-10}" "$OPT/signin-screen.sh" || signin=$?`);
    // The pane's width, read in the same loop just after the capture.
    expect(run).toContain(`    screen=$($TMUX_CMD -u capture-pane -p -J -t cain -S -400 2>/dev/null || true)\n    cols=$($TMUX_CMD -u display -p -t cain '#{pane_width}' 2>/dev/null | tr -cd '0-9' | head -c 5 || true)\n`);
    expect(run).toContain(`    esac\n    if [ "$signin" = 0 ]; then state=login_needed`);
    expect(run.match(/state=login_needed/g)?.length).toBe(1);
    expect(run).not.toMatch(/grep -Eqi '[^']*run \/login/);   // no second copy of the words
    for (const c of [...ASKS, ...NOT_ASKED]) {
      const last = c.screen.replace(/\n+$/, "").split("\n").slice(-30).join("\n") + "\n";
      expect([c.name, asks(last, "C.UTF-8", [], c.cols)]).toEqual([c.name, ASKS.includes(c)]);
    }
  });
  // Round 2, point 2: a broken rule never alarms and is never silent, in the run script: its own function and
  // its own pass lines, taken from the loop and run as the loop runs them (errexit, nounset, pipefail), with a stand-in rule.
  test("the run script: a rule answering 1 is no sign-in; 2, a hang or a timeout's code is logged once a pass, never login_needed", () => {
    const run = read("etc/services.d/cain/run");
    const passAt = run.indexOf("    state=unknown\n");
    const passLines = run.slice(passAt, run.indexOf("\n    fi\n", passAt) + 8);
    expect(passLines).toContain("state=login_needed");
    expect(passLines).toContain('"$OPT/signin-screen.sh" || signin=$?');
    const pass = (rule: string, timeoutS = "10", screen = ASKS[0].screen, cols = "") => {
      const opt = mkdtempSync(join(tmpdir(), "signin-run-opt-"));
      writeFileSync(join(opt, "signin-screen.sh"), readFileSync(rule), { mode: 0o755 });
      const sh = `set -o errexit -o nounset -o pipefail\nbashio::log.error() { printf 'LOG %s\\n' "$1" >&2; }\nOPT=${JSON.stringify(opt)}\n` +
        `last="$LAST"; cols="$COLS"; at=ready\n${passLines}\necho "state=$state"`;
      const t0 = Date.now();
      const r = Bun.spawnSync(["bash", "-c", sh], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", SIGNIN_TIMEOUT_S: timeoutS, LAST: screen, COLS: cols } });
      return { code: r.exitCode, out: r.stdout.toString(), logs: r.stderr.toString().split("\n").filter((l) => l.startsWith("LOG ")), ms: Date.now() - t0 };
    };
    expect(pass(SCRIPT)).toMatchObject({ code: 0, out: "state=login_needed\n", logs: [] });
    // The pane's width reaches the rule (review round 2 of 0.27.2, point 1), and with it the footer under a long typed line alarms.
    expect(pass(stub('[ "$SIGNIN_COLS" = 80 ] && exit 0; exit 1'), "10", ASKS[0].screen, "80")).toMatchObject({ code: 0, out: "state=login_needed\n", logs: [] });
    for (const c of ASKS.filter((c) => c.cols !== undefined)) expect([c.name, pass(SCRIPT, "10", c.screen, String(c.cols)).out]).toEqual([c.name, "state=login_needed\n"]);
    for (const c of NOT_ASKED.filter((c) => c.cols !== undefined)) expect([c.name, pass(SCRIPT, "10", c.screen, String(c.cols)).out]).toEqual([c.name, "state=ready\n"]);
    expect(pass(stub("exit 1"))).toMatchObject({ code: 0, out: "state=ready\n", logs: [] });
    const two = pass(stub("exit 2"));
    expect(two).toMatchObject({ code: 0, out: "state=ready\n" });
    expect(two.logs).toEqual(["LOG The sign-in rule (signin-screen.sh) failed (exit 2): no sign-in alarm from it this pass; read again next pass"]);
    for (const [body, rc] of [["exec sleep 30", "124"], ["trap '' TERM; exec sleep 30", "137"], ["exit 143", "143"]]) {
      const r = pass(stub(body), "1");
      expect([body, r.code, r.out]).toEqual([body, 0, "state=ready\n"]);
      expect([body, r.logs]).toEqual([body, [`LOG The sign-in rule (signin-screen.sh) gave no answer within 1 seconds (exit ${rc}): no sign-in alarm from it this pass; read again next pass`]]);
      expect(r.ms).toBeLessThan(8000);
    }
    // The one state=login_needed is that pass's; the alarm reads only it.
    expect(code(run).match(/state=login_needed/g)?.length).toBe(1);
    expect(code(run)).toContain('if [ "$state" = login_needed ] && [ ! -f /data/alerted-login ]; then');
  }, 60000);
});

describe("the start's log line about his sign-in", () => {
  const NOW = Date.UTC(2026, 11, 5, 20, 11);   // 3:11 PM in New York
  const H = 3600000;
  const rig = (cred: object | string | null, mode = 0o600) => {
    const home = mkdtempSync(join(tmpdir(), "signin-facts-"));
    mkdirSync(join(home, ".claude"), { mode: 0o700 });
    if (cred !== null) {
      const f = join(home, ".claude", ".credentials.json");
      writeFileSync(f, typeof cred === "string" ? cred : JSON.stringify(cred));
      chmodSync(f, mode);
    }
    return home;
  };
  // Made-up sign-in values of letters only (round 2): nothing a privacy filter would take for a real one.
  const TOKEN = "pretendaccesswordsneverprinted", RENEW = "pretendrenewalwordsneverprinted";
  const env = (home: string) => ({ HOME: home, TZ: "America/New_York" });

  test("the made-up sign-in values are letters only", () => {
    for (const v of [TOKEN, RENEW]) expect([v, /^[a-z]+$/.test(v)]).toEqual([v, true]);
  });
  test("the folder is CLAUDE_CONFIG_DIR, or HOME/.claude when unset", () => {
    expect(configDir({ HOME: "/data/cain" })).toEqual({ dir: "/data/cain/.claude", why: "HOME/.claude, CLAUDE_CONFIG_DIR unset" });
    expect(configDir({ HOME: "/data/cain", CLAUDE_CONFIG_DIR: "/x" }).dir).toBe("/x");
  });
  test("a saved sign-in: readable, both times, and no token or other content", () => {
    const home = rig({ claudeAiOauth: { accessToken: TOKEN, refreshToken: RENEW, expiresAt: NOW + 4 * H - 8 * 60000,
      refreshTokenExpiresAt: NOW + 44 * H, scopes: ["user:inference"], subscriptionType: "max" } });
    const line = signinFacts(env(home), NOW);
    expect(line).toBe(`his sign-in at this start: config folder ${home}/.claude (HOME/.claude, CLAUDE_CONFIG_DIR unset); sign-in file readable as cain; ` +
      `access expires Dec 5, 7:03 PM (in 3h 52m); renewal runs out Dec 7, 11:11 AM (in 44h 0m) (Claude Code shows its "run /login to renew" notice at each start now)`);
    for (const secret of [TOKEN, RENEW, "pretend", "max", "user:inference"]) expect(line).not.toContain(secret);
  });
  test("a renewal limit far off says no notice; none given says so", () => {
    const far = signinFacts(env(rig({ claudeAiOauth: { accessToken: TOKEN, refreshToken: RENEW, expiresAt: NOW - H, refreshTokenExpiresAt: NOW + 20 * 24 * H } })), NOW);
    expect(far).toContain("access expired Dec 5, 2:11 PM (1h 0m ago)");
    expect(far).toContain("renewal runs out Dec 25, 3:11 PM (in 20d 0h)");
    expect(far).not.toContain("notice");
    const none = signinFacts(env(rig({ claudeAiOauth: { accessToken: TOKEN, refreshToken: RENEW, expiresAt: NOW + H } })), NOW);
    expect(none).toContain("its renewal limit isn't given");
    const noRenew = signinFacts(env(rig({ claudeAiOauth: { accessToken: TOKEN, expiresAt: NOW + H } })), NOW);
    expect(noRenew).toContain("no renewal saved");
  });
  test("no file, an unreadable one, or one with no sign-in in it", () => {
    expect(signinFacts(env(rig(null)), NOW)).toEndWith("; no sign-in file there, so his session will ask for a sign-in");
    const denied = signinFacts(env(rig({ claudeAiOauth: {} })), NOW, () => ({ ok: false, why: "denied" }));
    expect(denied).toEndWith("; the sign-in file there is not readable as cain, so his session will ask for a sign-in");
    expect(signinFacts(env(rig(`{"accessToken":"${TOKEN}"`)), NOW)).toEndWith("holds no Claude sign-in Claude Code can read");
    expect(signinFacts(env(rig(`{"accessToken":"${TOKEN}"`)), NOW)).not.toContain(TOKEN);
  });
  test("the file is opened once without following a link, checked as a plain file, read capped; anything else gets a fixed line", () => {
    const linked = rig(null);
    const elsewhere = join(mkdtempSync(join(tmpdir(), "signin-elsewhere-")), "roots");
    writeFileSync(elsewhere, JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: RENEW, expiresAt: NOW + H } }));
    symlinkSync(elsewhere, join(linked, ".claude", ".credentials.json"));
    expect(readSignin(join(linked, ".claude", ".credentials.json"))).toEqual({ ok: false, why: "link" });
    expect(signinFacts(env(linked), NOW)).toEndWith(`; ${NOT_READ.link}`);
    const folder = rig(null); mkdirSync(join(folder, ".claude", ".credentials.json"));
    expect(signinFacts(env(folder), NOW)).toEndWith(`; ${NOT_READ["not a plain file"]}`);
    const fifo = rig(null);
    if (Bun.spawnSync(["mkfifo", join(fifo, ".claude", ".credentials.json")]).exitCode === 0) {
      expect(signinFacts(env(fifo), NOW)).toEndWith(`; ${NOT_READ["not a plain file"]}`);   // never waits on a pipe
    }
    const big = rig(JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: RENEW, pad: "x".repeat(MAX_BYTES) } }));
    expect(signinFacts(env(big), NOW)).toEndWith(`; ${NOT_READ["too big"]}`);
    // The cap holds during the read too, not only by the size seen first.
    const small = rig(JSON.stringify({ claudeAiOauth: { accessToken: TOKEN } }));
    expect(readSignin(join(small, ".claude", ".credentials.json"), 10)).toEqual({ ok: false, why: "too big" });
  });
  test("the line never holds the accessToken or refreshToken, on every branch", () => {
    const tok = { accessToken: TOKEN, refreshToken: RENEW };
    const lines: string[] = [];
    const homes: Record<string, string> = {
      both: rig({ claudeAiOauth: { ...tok, expiresAt: NOW + H, refreshTokenExpiresAt: NOW + 44 * H } }),
      far: rig({ claudeAiOauth: { ...tok, expiresAt: NOW - H, refreshTokenExpiresAt: NOW + 20 * 24 * H } }),
      noLimit: rig({ claudeAiOauth: { ...tok, expiresAt: NOW + H } }),
      noRenew: rig({ claudeAiOauth: { accessToken: TOKEN, expiresAt: NOW + H } }),
      noTimes: rig({ claudeAiOauth: tok }),
      tokensAsTimes: rig({ claudeAiOauth: { ...tok, expiresAt: TOKEN, refreshTokenExpiresAt: RENEW } }),
      tokensElsewhere: rig({ ...tok }),
      broken: rig(`{"claudeAiOauth":{"accessToken":"${TOKEN}","refreshToken":"${RENEW}"`),
      notObject: rig(`{"claudeAiOauth":"${TOKEN} ${RENEW}"}`),
      big: rig(JSON.stringify({ claudeAiOauth: { ...tok, pad: "x".repeat(MAX_BYTES) } })),
      missing: rig(null),
    };
    for (const h of Object.values(homes)) lines.push(signinFacts(env(h), NOW));
    for (const why of Object.keys(NOT_READ) as (keyof typeof NOT_READ)[]) lines.push(signinFacts(env(homes.both), NOW, () => ({ ok: false, why })));
    lines.push(FAILED);
    // And the script itself, as the run script runs it, on a sign-in it reads and on one it refuses.
    for (const h of [homes.both, homes.broken, homes.big]) {
      const r = Bun.spawnSync(["bun", join(R, "opt/cain/c1/signin-facts.ts")], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: h, TZ: "America/New_York" } });
      expect(r.exitCode).toBe(0);
      lines.push(r.stdout.toString() + r.stderr.toString());
    }
    expect(lines.length).toBeGreaterThan(18);
    for (const l of lines) for (const secret of [TOKEN, RENEW, "pretend"]) expect([l, l.includes(secret)]).toEqual([l, false]);
  });
  // Round 2, point 5: the flags are real, and the real readSignin refuses a link and a pipe (promptly).
  test("the open's flags are numbers above 0, and the real read refuses a link and a pipe at once", () => {
    for (const [k, v] of Object.entries(OPEN_FLAGS)) expect([k, typeof v === "number" && Number.isInteger(v) && v > 0]).toEqual([k, true]);
    for (const k of ["O_NOFOLLOW", "O_NONBLOCK", "O_NOCTTY"] as const) if (typeof FS[k] === "number" && FS[k] > 0) expect(OPEN_FLAGS[k]).toBe(FS[k]);
    expect(code(read("opt/cain/c1/signin-facts.ts"))).toContain("C.O_RDONLY | OPEN_FLAGS.O_NOFOLLOW | OPEN_FLAGS.O_NONBLOCK | OPEN_FLAGS.O_NOCTTY");
    const dir = mkdtempSync(join(tmpdir(), "signin-read-"));
    const target = join(dir, "target");
    writeFileSync(target, JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, expiresAt: NOW + H } }));
    symlinkSync(target, join(dir, "link"));
    expect(readSignin(join(dir, "link"))).toEqual({ ok: false, why: "link" });
    expect(readSignin(target).ok).toBe(true);   // the same file, not through a link, is read
    expect(Bun.spawnSync(["mkfifo", join(dir, "pipe")]).exitCode).toBe(0);
    const t0 = Date.now();
    expect(readSignin(join(dir, "pipe"))).toEqual({ ok: false, why: "not a plain file" });
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  test("times as people say them", () => {
    expect(when(NOW + 90 * 60000, NOW, "America/New_York")).toBe("Dec 5, 4:41 PM (in 1h 30m)");
    expect(when(NOW - 5 * 60000, NOW, "America/New_York")).toBe("Dec 5, 3:06 PM (5m ago)");
  });
  test("the run script logs it as him, before each start of his session, the new way only", () => {
    const run = code(read("etc/services.d/cain/run"));
    const start = run.slice(run.indexOf("start_his_session() {"), run.indexOf("\n}", run.indexOf("start_his_session() {")));
    const at = start.indexOf(`timeout -k 2 "\${SIGNIN_FACTS_TIMEOUT_S:-20}" "$OPT/as-cain" bun "$OPT/c1/signin-facts.ts" >"$facts_out" 2>/dev/null </dev/null || facts_rc=$?`);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(start.indexOf("if ! start_session; then"));
    expect(start.slice(start.lastIndexOf("\n", start.lastIndexOf('if [ "$mode" = own ]; then', at)), at)).toContain('if [ "$mode" = own ]; then');
  });
});

// Review round 1 of 0.27.2, point 5: the sign-in facts step, its own lines from the run script, run as the start
// runs them (errexit, nounset, pipefail) with a stand-in as-cain: bounded, its exit status kept, a fixed line on
// any failure (none of its output), and the start goes on.
describe("the start's sign-in facts step", () => {
  const run = read("etc/services.d/cain/run");
  const from = run.indexOf('  if [ "$mode" = own ]; then\n    # Its output goes to a file');
  const block = run.slice(from, run.indexOf("\n  fi\n", from) + 5);
  let tmp = "";
  const step = (asCain: string, timeoutS = "20") => {
    const opt = mkdtempSync(join(tmpdir(), "signin-facts-step-"));
    tmp = mkdtempSync(join(tmpdir(), "signin-facts-tmp-"));   // where mktemp makes the step's file
    writeFileSync(join(opt, "as-cain"), `#!/bin/bash\n${asCain}\n`, { mode: 0o755 });
    const sh = `set -o errexit -o nounset -o pipefail\nbashio::log.info() { printf 'INFO %s\\n' "$1"; }\nbashio::log.warning() { printf 'WARN %s\\n' "$1"; }\n` +
      `OPT=${JSON.stringify(opt)}; mode=own\n${block}\necho "the start goes on"`;
    const t0 = Date.now();
    const r = Bun.spawnSync(["bash", "-c", sh], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", SIGNIN_FACTS_TIMEOUT_S: timeoutS, TMPDIR: tmp } });
    return { code: r.exitCode, out: r.stdout.toString(), ms: Date.now() - t0 };
  };
  const failed = (rc: string) => `WARN [cain] his sign-in at this start: the sign-in facts step failed (exit ${rc}); his session starts anyway\nthe start goes on\n`;
  test("the block is the run script's, bounded with timeout -k 2 and a 20 second default", () => {
    expect(from).toBeGreaterThan(0);
    expect(block).toContain('timeout -k 2 "${SIGNIN_FACTS_TIMEOUT_S:-20}"');
    expect(block.trimEnd().endsWith("fi")).toBe(true);
  });
  test("a good answer is logged as its one line", () => {
    expect(step("echo '[cain] his sign-in at this start: fine'; echo second")).toEqual({ code: 0, out: "INFO [cain] his sign-in at this start: fine\nthe start goes on\n", ms: expect.any(Number) });
  });
  test("a failure gets the fixed line with its exit status, never its output, and the start goes on", () => {
    const r = step("echo 'secretwords'; exit 3");
    expect([r.code, r.out]).toEqual([0, failed("3")]);
    expect(r.out).not.toContain("secretwords");
  });
  test("a long answer is cut, and its file is removed", () => {
    const r = step("printf 'x%.0s' $(seq 1 5000); echo");
    expect(r.out).toBe(`INFO ${"x".repeat(300)}\nthe start goes on\n`);
    expect(block).toContain('rm -f "$facts_out"');
  });
  test("no answer in time: stopped (124) or killed (137), logged, and the start goes on promptly", () => {
    // The last: a process left behind holding the step's output open (timeout -k kills only its own child).
    for (const [body, rc] of [["exec sleep 30", "124"], ["trap '' TERM; sleep 30", "137"], ["trap '' TERM; sleep 30 & sleep 30", "137"]]) {
      const r = step(body, "1");
      expect([body, r.code, r.out]).toEqual([body, 0, failed(rc)]);
      expect(r.ms).toBeLessThan(8000);
      expect([body, readdirSync(tmp)]).toEqual([body, []]);   // no named file left, even while a process still holds it
    }
  }, 30000);
  // Review round 2 of 0.27.2, point 5: the file is gone once its line is read, and stderr never stands in for the line.
  test("its file is removed as soon as it is read, on every outcome, and stderr is never logged", () => {
    for (const body of ["echo '[cain] his sign-in at this start: fine'", "echo 'secretwords'; exit 3", "trap '' TERM; sleep 30 & echo '[cain] fine'"]) {
      step(body);
      expect([body, readdirSync(tmp)]).toEqual([body, []]);
    }
    const warned = step("echo 'a warning from bun' >&2; echo '[cain] his sign-in at this start: fine'");
    expect(warned.out).toBe("INFO [cain] his sign-in at this start: fine\nthe start goes on\n");
    const only = step("echo 'a warning from bun' >&2");
    expect(only.out).toBe("INFO \nthe start goes on\n");
    expect(only.out).not.toContain("warning");
    const at = block.indexOf('facts_line="$(head -c 4096 "$facts_out"');
    expect([at > 0, block.indexOf('rm -f "$facts_out"') > at, block.indexOf('rm -f "$facts_out"') < block.indexOf('if [ "$facts_rc" = 0 ]; then')]).toEqual([true, true, true]);
  }, 30000);
});

describe("nothing the start hands his session moves his sign-in", () => {
  test("his managed settings set no key helper, login method or environment", () => {
    const s = JSON.parse(read("opt/cain/settings.json"));
    for (const k of ["apiKeyHelper", "forceLoginMethod", "forceLoginOrgUUID", "env", "awsAuthRefresh", "awsCredentialExport"]) expect([k, k in s]).toEqual([k, false]);
  });
  test("as-cain and session.sh hand him no token, key or provider variable", () => {
    const asCain = code(read("opt/cain/as-cain"));
    expect(asCain).toContain("env -i HOME=/data/cain USER=cain LOGNAME=cain SHELL=/bin/bash");
    const vars = /ANTHROPIC_|CLAUDE_CODE_OAUTH|CLAUDE_CODE_USE_|CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE|API_KEY/;
    for (const f of ["opt/cain/as-cain", "opt/cain/session.sh"]) expect([f, vars.test(code(read(f)))]).toEqual([f, false]);
    // What session.sh sets for his session, all of it: none touches his sign-in.
    const exported = [...code(read("opt/cain/session.sh")).matchAll(/export ([^\n]+)/g)].flatMap((m) => m[1].split(/\s+/).map((v) => v.split("=")[0]));
    expect([...new Set(exported)].sort()).toEqual(["CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION", "CLAUDE_CODE_PLUGIN_SEED_DIR", "DISABLE_AUTOUPDATER", "HOME"]);
  });
});

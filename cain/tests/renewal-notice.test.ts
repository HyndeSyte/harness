// (Cain 0.35.8) Claude Code's renewal notice ("Your login expires in 3 days · run /login to renew") is no sign-out: the
// run script's screen state and watch.sh's odd-screen alarm take it out first (renewal-drop.sh), wrapped or not, and
// read the screen whole when that filter fails. The same screens run in the App's image (tests/image/renewal.sh).
import { describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CAIN = join(import.meta.dir, "..", "rootfs", "opt", "cain");
const RUN = readFileSync(join(import.meta.dir, "..", "rootfs", "etc", "services.d", "cain", "run"), "utf8");
const DROP = join(CAIN, "renewal-drop.sh");
const NOTICES = ["Your login expires in 3 days · run /login to renew", "Your login\n  expires today · run /login to renew",
  "Your login ex\n  pires soon · run /login to renew", "Your login expires in 3 days · run /login to re\n  new",
  "Your login expires in 3 days · run /login to\n  renew", "│ Your login expires today · run /lo │\n│ gin to renew │",
  // (Round 2, 1) Both words the callers look for wrapped themselves: neither "expires" nor "renew" is whole on any line.
  "Your login ex\npires today · run /login to re\nnew", "│ Your login ex │\n│ pires soon · run /login to ren │\n│ ew │"];
const SIGNOUT = "Not logged in · Please run /login";
// The old prefilter, line by line: it misses a notice whose two words are both wrapped.
const grepsWhole = (screen: string) => Bun.spawnSync(["grep", "-Eqi", "expires|renew"], { stdin: new TextEncoder().encode(screen) }).exitCode === 0;
// A folder of the App's scripts where renewal-drop.sh fails or is missing.
const broken = (how: "fails" | "missing") => {
  const d = mkdtempSync(join(tmpdir(), "renewal-"));
  if (how === "fails") { writeFileSync(join(d, "renewal-drop.sh"), "#!/bin/bash\ncat > /dev/null\nexit 3\n"); chmodSync(join(d, "renewal-drop.sh"), 0o755); }
  return d;
};

// (Round 1, 3) A cat that fails partway, only where renewal-drop.sh runs it: it gives the screen's first bytes, then fails.
const cutCat = () => {
  const d = mkdtempSync(join(tmpdir(), "renewal-cat-")), real = Bun.which("cat");
  writeFileSync(join(d, "cat"), `#!/bin/bash\nif grep -q renewal-drop "/proc/$PPID/cmdline" 2>/dev/null; then head -c 20; exit 1; fi\nexec ${real} "$@"\n`, { mode: 0o755 });
  return d;
};
// Its first 20 bytes hold no sign-out: read from them alone, the sign-out below would be lost.
const CUT_SCREEN = `some earlier output\n${SIGNOUT}\n${NOTICES[0]}\n`;
// (Round 1, 4) A stale sign-out, then a notice wrapped over 3 lines, then lines of other output: the sign-out is just
// above the screen's last n lines (n counts the notice's 3), and would come into them if the notice's lines were dropped.
const STALE = (n: number) => `${Array.from({ length: 20 }, (_, i) => `old line ${i}`).join("\n")}\n${SIGNOUT}\n`
  + `Your login\n  expires in 3 days · run /login to\n  renew\n${Array.from({ length: n - 3 }, (_, i) => `later line ${i}`).join("\n")}\n`;

describe("renewal-drop.sh", () => {
  test("every screen of tests/image/renewal.sh, with this runner's perl, in the App's locale and in C", () => {
    for (const lc of ["C.UTF-8", "C"]) {
      const r = Bun.spawnSync(["bash", join(import.meta.dir, "image", "renewal.sh"), CAIN], { env: { ...process.env, LANG: lc, LC_ALL: lc } });
      expect([lc, r.exitCode, r.stderr.toString()]).toEqual([lc, 0, ""]);
    }
  });
  const drop = (screen: string) => { const r = Bun.spawnSync(["bash", DROP], { stdin: new TextEncoder().encode(screen) }); return [r.exitCode, r.stdout.toString()]; };
  test("0.35.11. the whole screen is filtered, whatever is below the notice, and the rest comes back as it was", () => {
    const filler = (k: number) => Array.from({ length: k }, (_, i) => `line ${i}`).join("\n");
    for (const end of ["\n", ""]) for (const k of [1, 40, 400])
      expect(drop(`${filler(5)}\n${NOTICES[0]}\n${filler(k)}${end}`)).toEqual([0, `${filler(5)}\nYour \n${filler(k)}${end}`]);
  });
  test("0.35.11. one pass: a notice of long padded lines, near misses without end and a long screen cost their length once", () => {
    const notices = `Your login${" ".repeat(20_000)}\nexpires in 3 days ·${"\n".repeat(500)}run /login to renew\n`.repeat(10);
    const misses = `${"login ".repeat(20_000)}\nlogin expires ${"in 3 days ".repeat(20_000)}\n`;
    const t0 = Date.now(), [rc, out] = drop(`${notices}${misses}${SIGNOUT}\n`);
    expect(Date.now() - t0).toBeLessThan(8_000);
    expect([rc, out === `Your ${"\n".repeat(502)}`.repeat(10) + misses + `${SIGNOUT}\n`]).toEqual([0, true]);
  }, 30_000);
  test("0.35.11. the screen is read as bytes even with PERL_UNICODE set, and the image names perl itself", () => {
    const s = `é │ login│ — ✻\n${NOTICES[0]}\n`, r = Bun.spawnSync(["bash", DROP], { stdin: new TextEncoder().encode(s), env: { ...process.env, PERL_UNICODE: "SDA" } });
    expect([r.exitCode, r.stdout.toString()]).toEqual([0, `é │ login│ — ✻\nYour \n`]);
    expect(readFileSync(join(CAIN, "..", "..", "..", "Dockerfile"), "utf8")).toMatch(/apt-get install -y[^&]* perl /);
  });
  test("a filter that fails gives the screen back whole, and says so", () => {
    const bin = mkdtempSync(join(tmpdir(), "renewal-perl-"));
    writeFileSync(join(bin, "perl"), "#!/bin/bash\nprintf 'partial'\nexit 4\n"); chmodSync(join(bin, "perl"), 0o755);
    const screen = `some earlier output\n${NOTICES[0]}\n`;
    const r = Bun.spawnSync(["bash", DROP], { stdin: new TextEncoder().encode(screen), env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    expect([r.exitCode, r.stdout.toString()]).toEqual([3, screen]);
  });
});

// (0.35.11) A tall window: the notice near its top, wrapped or not, and many rows below it that are empty or hold only
// blanks, with nothing else or a few short lines among them.
const TALL = [NOTICES[0], NOTICES[4], NOTICES[7]].flatMap((n) => ["", "   "].flatMap((row) => [0, 3].map((k) =>
  `some earlier output\n${n}\n${`${row}\n`.repeat(60)}${Array.from({ length: k }, (_, i) => `later line ${i}\n${`${row}\n`.repeat(20)}`).join("")}`)));

describe("the run script's screen state", () => {
  // Its own reading of his screen, as it stands, with the App's scripts in opt.
  const runState = (screen: string, opt = CAIN, bin = "") => {
    const a = RUN.indexOf("    last=$(printf '%s\\n' \"$screen\" | tail -n 30)");
    const b = RUN.indexOf("    printf '{\"signed_in\"", a);
    expect(a).toBeGreaterThan(0); expect(b).toBeGreaterThan(a);
    const r = Bun.spawnSync(["bash", "-c", `set -e\nOPT=${JSON.stringify(opt)}\nscreen="$STUB_SCREEN"\n${RUN.slice(a, b)}\nprintf '%s' "$state"`],
      { env: { ...process.env, PATH: `${bin ? `${bin}:` : ""}${process.env.PATH}`, STUB_SCREEN: screen, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" } });
    expect(r.exitCode).toBe(0);
    runErr = r.stderr.toString();
    return r.stdout.toString();
  };
  let runErr = "";
  test("the renewal notice, wrapped anywhere, is no sign-out; a sign-out beside it still is", () => {
    for (const n of NOTICES) {
      expect([n, runState(`some earlier output\n${n}\n`)]).toEqual([n, "unknown"]);
      expect([n, runState(`some earlier output\n${n}\n${SIGNOUT}\n`)]).toEqual([n, "login_needed"]);
    }
  });
  test("0.35.11. on a tall window with many empty rows below it, the renewal notice is no sign-out; a real one in the last lines is", () => {
    for (const s of TALL) {
      expect([s, runState(s)]).toEqual([s, "unknown"]);
      expect([s, runState(`${s}${SIGNOUT}\n`)]).toEqual([s, "login_needed"]);
    }
  }, 60_000);
  test("its filter failing or missing never hides a sign-out", () => {
    for (const how of ["fails", "missing"] as const) expect([how, runState(`some earlier output\n${SIGNOUT}\n`, broken(how))]).toEqual([how, "login_needed"]);
  });
  test("round 1, 3. a read of the screen that fails partway falls back to the screen whole", () => {
    expect(runState(CUT_SCREEN, CAIN, cutCat())).toBe("login_needed");
  });
  test("round 1, 4. a stale sign-out above the last 12 lines stays out of them when a wrapped notice goes", () => {
    expect(runState(STALE(12))).toBe("unknown");
    expect(runState(STALE(10))).toBe("login_needed");                     // inside the last 12: still read
  });
  test("round 1, 5. the filter is cut off after 2 seconds, and isn't run on a screen with neither word", () => {
    const d = mkdtempSync(join(tmpdir(), "renewal-slow-"));
    writeFileSync(join(d, "renewal-drop.sh"), `#!/bin/bash\necho ran >> "${d}/ran"\nexec sleep 20\n`, { mode: 0o755 });
    const t0 = Date.now();
    expect(runState(`some earlier output\n${NOTICES[0]}\n`, d)).toBe("login_needed");   // the raw screen, so its "run /login"
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(runState(`some earlier output\n${SIGNOUT}\n`, d)).toBe("login_needed");
    expect(readFileSync(join(d, "ran"), "utf8")).toBe("ran\n");                  // the second screen never ran it
    }, 30_000);
  test("round 2, 1. a screen whose only \"expires\" and \"renew\" are wrapped is filtered, not read raw", () => {
    const n = "Your login ex\npires today · run /login to re\nnew";
    expect([grepsWhole(n), runState(`some earlier output\n${n}\n`)]).toEqual([false, "unknown"]);
  });
  test("round 2, 7. a filter cut off after 2 seconds says so in the App log, one line", () => {
    const d = mkdtempSync(join(tmpdir(), "renewal-slow-"));
    writeFileSync(join(d, "renewal-drop.sh"), "#!/bin/bash\nexec sleep 20\n", { mode: 0o755 });
    expect(runState(`some earlier output\n${NOTICES[0]}\n`, d)).toBe("login_needed");
    expect(runErr.split("\n").filter((l) => l.includes("ran past 2 seconds"))).toHaveLength(1);
    expect(runState(`some earlier output\n${NOTICES[0]}\n`, broken("fails"))).toBe("login_needed");   // a filter that fails isn't a time out
    expect(runErr).not.toContain("ran past 2 seconds");
  }, 30_000);
});

describe("watch.sh's odd-screen alarm", () => {
  // watch.sh once, as alarm-format.test.ts runs it: the real screen readers, a stand-in tmux and notice.sh.
  // slow: extra is a folder of the App's scripts whose renewal-drop.sh never ends.
  // file: what his sign-in file is, asked as him (CAIN_AS): the real signin-facts.ts on a made-up file; null: the old way.
  const watch = (screen: string, drop: "real" | "fails" | "missing" | "slow" = "real", extra = "", file: null | "signed in" | "ended" | "missing" | "half written" | "empty" | "slow" = null) => {
    const d = mkdtempSync(join(tmpdir(), "renewal-watch-")), opt = drop === "real" ? join(d, "wopt") : drop === "slow" ? extra : broken(drop), bin = join(d, "wbin");
    if (drop === "slow") extra = "";
    mkdirSync(opt, { recursive: true }); mkdirSync(bin);
    if (drop === "real") cpSync(DROP, join(opt, "renewal-drop.sh"));
    writeFileSync(join(bin, "tmux"), '#!/bin/bash\nif [ "$2" = display ]; then case "$*" in *pane_pid*) echo 4242 ;; *) echo 120 ;; esac; exit 0; fi\nif [ "$2" = capture-pane ]; then printf "%s\\n" "$STUB_SCREEN"; exit 0; fi\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(opt, "notice.sh"), `#!/bin/bash\necho "$*" >> "${d}/watch-notice"\n`, { mode: 0o755 });
    const env = { ...process.env, PATH: [...(extra ? [extra] : []), bin, process.env.PATH ?? ""].join(":"), WATCH_OPT: opt, TYPING_SH: join(CAIN, "typing.sh"),
      PROMPT_STATE: join(CAIN, "prompt-state.sh"), WATCH_DIR: join(d, "watch"), RELAY_QUEUE: join(d, "queue"), CHECKIN_DIR: join(d, "done"),
      CHECKIN_DELIVERED: join(d, "delivered"), CHECKIN_TRY: join(d, "try"), WATCH_NOW: "9000000", WATCH_HM: "0300", WATCH_DAY: "2026-12-06",
      WATCH_ODD_S: "0", WATCH_ALERTED: join(d, "alerted-login"), STUB_SCREEN: screen, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" };
    delete (env as Record<string, string | undefined>).CAIN_AS;
    if (file !== null) {
      const home = join(d, "home"), at = (s: number) => (Math.floor(Date.now() / 1000) + s) * 1000;
      const sign = (s: number) => JSON.stringify({ claudeAiOauth: { accessToken: "madeupaccess", refreshToken: "madeuprenew", expiresAt: at(s), refreshTokenExpiresAt: at(s) } });
      if (file !== "missing") mkdirSync(home), writeFileSync(join(home, ".credentials.json"), file === "empty" ? "" : file === "half written" ? sign(9e5).slice(0, 40) : sign(file === "ended" ? -60 : 9e5), { mode: 0o600 });
      // As him: only that very question is answered, from the made-up folder.
      writeFileSync(join(bin, "as-him"), `#!/bin/bash\necho "$*" >> "${d}/asked"\n${file === "slow" ? "exec sleep 30\n" : ""}`
        + `[ "$*" = "bun ${opt}/c1/signin-facts.ts state /data/cain/.claude" ] || exit 9\nexec bun "${join(CAIN, "c1", "signin-facts.ts").replaceAll("\\", "/")}" state "${home.replaceAll("\\", "/")}"\n`, { mode: 0o755 });
      Object.assign(env, { CAIN_AS: join(bin, "as-him").replaceAll("\\", "/") });
    }
    const r = Bun.spawnSync(["bash", join(CAIN, "watch.sh")], { env });
    expect(r.exitCode).toBe(0);
    watchErr = r.stderr.toString();
    asked = existsSync(join(d, "asked")) ? readFileSync(join(d, "asked"), "utf8").replaceAll(opt, "OPT").trim() : "";
    return existsSync(join(d, "watch-notice")) ? readFileSync(join(d, "watch-notice"), "utf8").split("\n").filter(Boolean) : [];
  };
  const SIGNIN = ["tell signin for 0 minutes"];
  let watchErr = "", asked = "";
  const ASKS = "bun OPT/c1/signin-facts.ts state /data/cain/.claude";
  test("the renewal notice, wrapped anywhere, is never called a sign-in", () => {
    for (const n of NOTICES) expect([n, watch(`some earlier output\n${n}\n`)]).toEqual([n, ["tell stalled his screen has shown something the App doesn't know for 0 minutes"]]);
    expect(watch(`some earlier output\n${NOTICES[1]}\n${SIGNOUT}\n`)).toEqual(SIGNIN);
  }, 60_000);
  const ODD = ["tell stalled his screen has shown something the App doesn't know for 0 minutes"];
  const UNREAD = ["tell signin for 0 minutes, and his saved sign-in couldn't be read"];
  const SHOWN = ["tell stalled his screen has shown a sign-in for 0 minutes, though his sign-in file doesn't say he is signed out"];
  test("0.35.11. on a tall window with many empty rows below it, the renewal notice is never called a sign-in; a real one still is", () => {
    for (const s of TALL) expect([s, watch(s)]).toEqual([s, ODD]);
    for (const s of [TALL[0], TALL[7]]) {
      expect([s, watch(s, "real", "", "missing")]).toEqual([s, ODD]);
      expect([s, watch(s.replace("some earlier output", SIGNOUT), "real", "", "ended")]).toEqual([s, SIGNIN]);
    }
  }, 120_000);
  test("0.35.11. his sign-in file is asked before he is called signed out: gone or ended is, a good one is told as what his screen shows, one that can't be read keeps the steps and says so", () => {
    for (const s of [`some earlier output\n${SIGNOUT}\n`, "Welcome to Claude Code\n Select login method:"])
      for (const [file, want] of [["ended", SIGNIN], ["missing", SIGNIN], ["signed in", SHOWN], ["half written", UNREAD], ["empty", UNREAD]] as const)
        expect([s, file, watch(s, "real", "", file), asked]).toEqual([s, file, want, ASKS]);
    // A filter that fails leaves the notice on the screen: still no sign-out while the file holds one.
    expect(watch(`some earlier output\n${NOTICES[0]}\n`, "fails", "", "signed in")).toEqual(SHOWN);
    expect(watch(`some earlier output\n${SIGNOUT}\n`, "real", "", "slow")).toEqual(UNREAD);      // no answer in 10 seconds
  }, 120_000);
  test("its filter failing or missing never hides a sign-in", () => {
    for (const how of ["fails", "missing"] as const) expect([how, watch(`some earlier output\n${SIGNOUT}\n`, how)]).toEqual([how, SIGNIN]);
  }, 30_000);
  test("round 1, 3. a read of the screen that fails partway falls back to the screen whole", () => {
    expect(watch(CUT_SCREEN, "real", cutCat())).toEqual(SIGNIN);
  }, 30_000);
  test("round 2, 7. a filter cut off after 2 seconds says so in the log, one line, and the screen is read whole", () => {
    const d = mkdtempSync(join(tmpdir(), "renewal-wslow-"));
    writeFileSync(join(d, "renewal-drop.sh"), "#!/bin/bash\nexec sleep 20\n", { mode: 0o755 });
    expect(watch(`some earlier output\n${NOTICES[0]}\n`, "slow", d)).toEqual(SIGNIN);
    expect(watchErr.split("\n").filter((l) => l.includes("ran past 2 seconds"))).toHaveLength(1);
  }, 30_000);
  test("round 1, 4. a stale sign-out above the last 16 lines stays out of them when a wrapped notice goes", () => {
    expect(watch(STALE(16))).toEqual(["tell stalled his screen has shown something the App doesn't know for 0 minutes"]);
    expect(watch(STALE(14))).toEqual(SIGNIN);
  }, 30_000);
});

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
  "Your login expires in 3 days · run /login to\n  renew", "│ Your login expires today · run /lo │\n│ gin to renew │"];
const SIGNOUT = "Not logged in · Please run /login";
// A folder of the App's scripts where renewal-drop.sh fails (its sed broken) or is missing.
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
  test("every screen of tests/image/renewal.sh, with this runner's sed, in the App's locale and in C", () => {
    for (const lc of ["C.UTF-8", "C"]) {
      const r = Bun.spawnSync(["bash", join(import.meta.dir, "image", "renewal.sh"), CAIN], { env: { ...process.env, LANG: lc, LC_ALL: lc } });
      expect([lc, r.exitCode, r.stderr.toString()]).toEqual([lc, 0, ""]);
    }
  });
  test("a filter that fails gives the screen back whole, and says so", () => {
    const bin = mkdtempSync(join(tmpdir(), "renewal-sed-"));
    writeFileSync(join(bin, "sed"), "#!/bin/bash\nprintf 'partial'\nexit 4\n"); chmodSync(join(bin, "sed"), 0o755);
    const screen = `some earlier output\n${NOTICES[0]}\n`;
    const r = Bun.spawnSync(["bash", DROP], { stdin: new TextEncoder().encode(screen), env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    expect([r.exitCode, r.stdout.toString()]).toEqual([3, screen]);
  });
});

describe("the run script's screen state", () => {
  // Its own reading of his screen, as it stands, with the App's scripts in opt.
  const runState = (screen: string, opt = CAIN, bin = "") => {
    const a = RUN.indexOf("    last=$(printf '%s\\n' \"$screen\" | tail -n 30)");
    const b = RUN.indexOf("    printf '{\"signed_in\"", a);
    expect(a).toBeGreaterThan(0); expect(b).toBeGreaterThan(a);
    const r = Bun.spawnSync(["bash", "-c", `set -e\nOPT=${JSON.stringify(opt)}\nscreen="$STUB_SCREEN"\n${RUN.slice(a, b)}\nprintf '%s' "$state"`],
      { env: { ...process.env, PATH: `${bin ? `${bin}:` : ""}${process.env.PATH}`, STUB_SCREEN: screen, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" } });
    expect(r.exitCode).toBe(0);
    return r.stdout.toString();
  };
  test("the renewal notice, wrapped anywhere, is no sign-out; a sign-out beside it still is", () => {
    for (const n of NOTICES) {
      expect([n, runState(`some earlier output\n${n}\n`)]).toEqual([n, "unknown"]);
      expect([n, runState(`some earlier output\n${n}\n${SIGNOUT}\n`)]).toEqual([n, "login_needed"]);
    }
  });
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
});

describe("watch.sh's odd-screen alarm", () => {
  // watch.sh once, as alarm-format.test.ts runs it: the real screen readers, a stand-in tmux and notice.sh.
  const watch = (screen: string, drop: "real" | "fails" | "missing" = "real", extra = "") => {
    const d = mkdtempSync(join(tmpdir(), "renewal-watch-")), opt = drop === "real" ? join(d, "wopt") : broken(drop), bin = join(d, "wbin");
    mkdirSync(opt, { recursive: true }); mkdirSync(bin);
    if (drop === "real") cpSync(DROP, join(opt, "renewal-drop.sh"));
    writeFileSync(join(bin, "tmux"), '#!/bin/bash\nif [ "$2" = display ]; then case "$*" in *pane_pid*) echo 4242 ;; *) echo 120 ;; esac; exit 0; fi\nif [ "$2" = capture-pane ]; then printf "%s\\n" "$STUB_SCREEN"; exit 0; fi\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(opt, "notice.sh"), `#!/bin/bash\necho "$*" >> "${d}/watch-notice"\n`, { mode: 0o755 });
    const env = { ...process.env, PATH: [...(extra ? [extra] : []), bin, process.env.PATH ?? ""].join(":"), WATCH_OPT: opt, TYPING_SH: join(CAIN, "typing.sh"),
      PROMPT_STATE: join(CAIN, "prompt-state.sh"), WATCH_DIR: join(d, "watch"), RELAY_QUEUE: join(d, "queue"), CHECKIN_DIR: join(d, "done"),
      CHECKIN_DELIVERED: join(d, "delivered"), CHECKIN_TRY: join(d, "try"), WATCH_NOW: "9000000", WATCH_HM: "0300", WATCH_DAY: "2026-12-06",
      WATCH_ODD_S: "0", WATCH_ALERTED: join(d, "alerted-login"), STUB_SCREEN: screen, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" };
    delete (env as Record<string, string | undefined>).CAIN_AS;
    expect(Bun.spawnSync(["bash", join(CAIN, "watch.sh")], { env }).exitCode).toBe(0);
    return existsSync(join(d, "watch-notice")) ? readFileSync(join(d, "watch-notice"), "utf8").split("\n").filter(Boolean) : [];
  };
  const SIGNIN = ["tell signin for 0 minutes"];
  test("the renewal notice, wrapped anywhere, is never called a sign-in", () => {
    for (const n of NOTICES) expect([n, watch(`some earlier output\n${n}\n`)]).toEqual([n, ["tell stalled his screen has shown something the App doesn't know for 0 minutes"]]);
    expect(watch(`some earlier output\n${NOTICES[1]}\n${SIGNOUT}\n`)).toEqual(SIGNIN);
  }, 60_000);
  test("its filter failing or missing never hides a sign-in", () => {
    for (const how of ["fails", "missing"] as const) expect([how, watch(`some earlier output\n${SIGNOUT}\n`, how)]).toEqual([how, SIGNIN]);
  }, 30_000);
  test("round 1, 3. a read of the screen that fails partway falls back to the screen whole", () => {
    expect(watch(CUT_SCREEN, "real", cutCat())).toEqual(SIGNIN);
  }, 30_000);
  test("round 1, 4. a stale sign-out above the last 16 lines stays out of them when a wrapped notice goes", () => {
    expect(watch(STALE(16))).toEqual(["tell stalled his screen has shown something the App doesn't know for 0 minutes"]);
    expect(watch(STALE(14))).toEqual(SIGNIN);
  }, 30_000);
});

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
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SIGNIN_SCRIPT, SIGNIN_UNDER_WAY, screenOf, signinScreen } from "../rootfs/opt/cain/probe/core.ts";
import { ASKS, NOT_ASKED } from "./signin-screens.ts";
import { FAILED, MAX_BYTES, NOT_READ, configDir, readSignin, signinFacts, when } from "../rootfs/opt/cain/c1/signin-facts.ts";

const R = join(import.meta.dir, "../rootfs");
const read = (p: string) => readFileSync(join(R, p), "utf8");
const code = (s: string) => s.split("\n").filter((l) => !/^\s*(#|\/\/)/.test(l)).join("\n");
const SCRIPT = join(R, "opt/cain/signin-screen.sh");
const asks = (screen: string, lc = "C.UTF-8") =>
  Bun.spawnSync(["bash", SCRIPT], { stdin: Buffer.from(screen), env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: lc } }).exitCode === 0;

// One rule, one table (Cain 0.26.1): the same screens through the script itself, through the probe's
// screenOf, and through the run script's own login_needed line.
describe("the sign-in rule: Claude Code 2.1.317's real screens, one table for the run script and the probe", () => {
  test("signin-screen.sh: each real sign-in error alarms, in its real drawing, in any locale", () => {
    for (const c of ASKS) for (const lc of ["C.UTF-8", "C"]) expect([c.name, lc, asks(c.screen, lc)]).toEqual([c.name, lc, true]);
  });
  test("signin-screen.sh: the renewal note (whole or wrapped at 80, 60 and narrower), his words and typed lines don't", () => {
    for (const c of NOT_ASKED) for (const lc of ["C.UTF-8", "C"]) expect([c.name, lc, asks(c.screen, lc)]).toEqual([c.name, lc, false]);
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
    for (const c of ASKS) expect([c.name, screenOf(c.screen, "other")]).toEqual([c.name, "signin"]);
    for (const c of NOT_ASKED) expect([c.name, screenOf(c.screen, "ready") === "signin"]).toEqual([c.name, false]);
    for (const c of [...ASKS, ...NOT_ASKED]) expect([c.name, signinScreen(c.screen)]).toEqual([c.name, ASKS.includes(c)]);
    expect(SIGNIN_SCRIPT).toBe(SCRIPT);
    const core = code(read("opt/cain/probe/core.ts"));
    expect(core).not.toMatch(/your login expires in/i);   // no second copy of the rule
  });
  test("the probe's own check of a sign-in under way stays apart, labelled", () => {
    expect(screenOf("Paste code here if prompted >\n", "other")).toBe("signin");
    expect(screenOf("Browser didn't open? Use the url below to sign in:\nhttps://claude.ai/oauth/authorize?x=1\n", "other")).toBe("signin");
    expect(SIGNIN_UNDER_WAY.test("● Open https://claude.ai/oauth/authorize?x=1 to sign in")).toBe(true);
  });
  test("a script that can't run still lets a screen with the words count (a broken rule never hides a sign-in)", () => {
    expect(signinScreen("  ⎿  Not logged in · Please run /login\n", "/nonexistent/signin-screen.sh")).toBe(true);
    expect(signinScreen("❯ \n", "/nonexistent/signin-screen.sh")).toBe(false);
  });
  test("the run script's login_needed is signin-screen.sh on its last 30 lines, and nothing else", () => {
    const run = code(read("etc/services.d/cain/run"));
    expect(run).toContain(`if printf '%s\\n' "$last" | "$OPT/signin-screen.sh"; then state=login_needed`);
    expect(run.match(/state=login_needed/g)?.length).toBe(1);
    expect(run).not.toMatch(/grep -Eqi '[^']*run \/login/);   // no second copy of the words
    for (const c of [...ASKS, ...NOT_ASKED]) {
      const last = c.screen.replace(/\n+$/, "").split("\n").slice(-30).join("\n") + "\n";
      expect([c.name, asks(last)]).toEqual([c.name, ASKS.includes(c)]);
    }
  });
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
  const TOKEN = "sk-ant-oat01-FAKE-never-printed", RENEW = "sk-ant-ort01-FAKE-never-printed";
  const env = (home: string) => ({ HOME: home, TZ: "America/New_York" });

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
    for (const secret of [TOKEN, RENEW, "sk-ant", "max", "user:inference"]) expect(line).not.toContain(secret);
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
    for (const l of lines) for (const secret of [TOKEN, RENEW, "sk-ant"]) expect([l, l.includes(secret)]).toEqual([l, false]);
  });
  test("times as people say them", () => {
    expect(when(NOW + 90 * 60000, NOW, "America/New_York")).toBe("Dec 5, 4:41 PM (in 1h 30m)");
    expect(when(NOW - 5 * 60000, NOW, "America/New_York")).toBe("Dec 5, 3:06 PM (5m ago)");
  });
  test("the run script logs it as him, before each start of his session, the new way only", () => {
    const run = code(read("etc/services.d/cain/run"));
    const start = run.slice(run.indexOf("start_his_session() {"), run.indexOf("\n}", run.indexOf("start_his_session() {")));
    const at = start.indexOf(`timeout 20 "$OPT/as-cain" bun "$OPT/c1/signin-facts.ts"`);
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(start.indexOf("if ! start_session; then"));
    expect(start.slice(start.lastIndexOf("\n", start.lastIndexOf('if [ "$mode" = own ]; then', at)), at)).toContain('if [ "$mode" = own ]; then');
  });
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

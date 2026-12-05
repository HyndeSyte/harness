// A restart that "asked for a sign-in" with a working sign-in (Cain 0.25.5, this round).
//   - The screen watch (the run script's login_needed, signin-screen.sh, and the probe's screenOf) reads
//     Claude Code's own sign-in words only: never its start-up notice "Your login expires in N days ·
//     run /login to renew" (Claude Code 2.1.317's oauth-expiry notice, shown at each start while the
//     sign-in's renewal limit is within 3 days, the sign-in still working), never his own words (●), and
//     never a typed line (❯ or >: his input box, the App's relayed lines).
//   - The start's log line (c1/signin-facts.ts) gives his config folder, whether the sign-in file there
//     is readable, and its two expiry times, and nothing else of the file.
//   - Nothing the start hands his session moves his sign-in elsewhere (no token, key or provider
//     variable, no apiKeyHelper or forceLoginMethod in his managed settings).
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { screenOf, signinLine } from "../rootfs/opt/cain/probe/core.ts";
import { configDir, signinFacts, when } from "../rootfs/opt/cain/c1/signin-facts.ts";

const R = join(import.meta.dir, "../rootfs");
const read = (p: string) => readFileSync(join(R, p), "utf8");
const code = (s: string) => s.split("\n").filter((l) => !/^\s*(#|\/\/)/.test(l)).join("\n");
const SCRIPT = join(R, "opt/cain/signin-screen.sh");
const asks = (screen: string, lc = "C.UTF-8") =>
  Bun.spawnSync(["bash", SCRIPT], { stdin: Buffer.from(screen), env: { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: lc } }).exitCode === 0;

const box = "─".repeat(40);
// A new session's screen with Claude Code's renewal notice under its header (the words of 2.1.317).
const renewal = ` ▐▛███▜▌   Claude Code v2.1.317\n▝▜█████▛▘  Opus · Claude Max\n  ▘▘ ▝▝    /data/work\n\n  ⚠ Your login expires in 2 days · run /login to renew\n\n${box}\n❯ \n${box}\n  ⏵⏵ auto mode on (shift+tab to cycle)\n`;

describe("the screen watch reads only Claude Code's own sign-in words", () => {
  const real = [
    "  ⎿  Invalid API key · Please run /login\n",
    "❯ hello\n  ⎿  Not logged in · Please run /login\n",
    "  ⎿  API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"OAuth token has expired.\"}}\n",
    "│ OAuth token has expired. Please obtain a new token or run /login\n",
  ];
  const notAsked = [
    renewal,
    "  Your login expires in 1 day · run /login to renew\n",
    "● The Anthropic review seat answered authentication_error, so its key needs replacing.\n",
    "● If that happens again you would run /login on the Cain page.\n",
    "❯ [App] Relayed by the add-on: Dane was told the sign-in token has expired\n",
    "> [App] Relayed by the add-on: the review seat said invalid api key\n",
    `${box}\n❯ \n${box}\n`,
  ];
  test("signin-screen.sh: a real sign-in failure is one, in any locale", () => {
    for (const s of real) for (const lc of ["C.UTF-8", "C"]) expect([s, lc, asks(s, lc)]).toEqual([s, lc, true]);
  });
  test("signin-screen.sh: the renewal notice, his words and typed lines aren't", () => {
    for (const s of notAsked) for (const lc of ["C.UTF-8", "C"]) expect([s, lc, asks(s, lc)]).toEqual([s, lc, false]);
  });
  test("the probe reads his screen by the same rule", () => {
    for (const s of real) expect([s, screenOf(s, "other")]).toEqual([s, "signin"]);
    for (const s of notAsked) expect([s, screenOf(s, "ready")]).toEqual([s, "ready"]);
    expect(signinLine("Paste code here if prompted >")).toBe(true);           // a sign-in under way stays one
    expect(signinLine("● Open https://claude.ai/oauth/authorize?x=1 to sign in")).toBe(false);
  });
  test("the run script's login_needed is signin-screen.sh on the last 12 of its 30 lines, and nothing else", () => {
    const run = code(read("etc/services.d/cain/run"));
    expect(run).toContain(`if printf '%s\\n' "$last" | tail -n 12 | "$OPT/signin-screen.sh"; then state=login_needed`);
    expect(run.match(/state=login_needed/g)?.length).toBe(1);
    expect(run).not.toMatch(/grep -Eqi '[^']*run \/login/);   // no second copy of the words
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
    const denied = signinFacts(env(rig({ claudeAiOauth: {} })), NOW, () => { throw Object.assign(new Error("no"), { code: "EACCES" }); });
    expect(denied).toEndWith("; the sign-in file there is not readable as cain (EACCES), so his session will ask for a sign-in");
    expect(signinFacts(env(rig(`{"accessToken":"${TOKEN}"`)), NOW)).toEndWith("holds no Claude sign-in Claude Code can read");
    expect(signinFacts(env(rig(`{"accessToken":"${TOKEN}"`)), NOW)).not.toContain(TOKEN);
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

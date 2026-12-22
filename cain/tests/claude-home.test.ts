// His sign-in kept across restarts (Cain 0.27.2). Claude Code keeps his sign-in in its config folder,
// $CLAUDE_CONFIG_DIR or else $HOME/.claude, and can't keep one in a folder that isn't his (c1/claude-home.ts).
//   - the sign-in path and his session agree on that folder: his session (as-cain, session.sh), the Cain
//     page's terminal his sign-in is typed into (terminal-attach.sh), the run script's own check of his
//     sign-in file (CRED, the status page and the screen watch) and the start's step that keeps the
//     folder his (lock.sh data) all name /data/cain/.claude, and nothing sets CLAUDE_CONFIG_DIR;
//   - the start's step makes the folder and the sign-in file his without following a link or a second
//     name, and never reads the file.
// The restart itself, his real session started as the run script starts it, signed in and started
// again, is the image test's (cain/tests/image/in.sh signin-restart).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
// Room for a busy CI runner: these tests run real processes, and the image test builds beside them, so one that
// takes 3 to 4.6 s alone can pass bun's 5 s default (one took 5.2 s). 30 seconds is room, not a wait.
setDefaultTimeout(30_000);
import { chmodSync, constants as FS, fstatSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAIN_GID, CAIN_UID, CLAUDE_DIR, FILE_MODE, FLAGS_REFUSED, FLAG_NAMES, FOLDER_MODE, SIGNIN_FILE, checkedFlags, keepClaudeHome, main, type Ops } from "../rootfs/opt/cain/c1/claude-home.ts";
import { FILES } from "../rootfs/opt/cain/capfiles.ts";
import { FAILED, MAX_BYTES, NOT_READ, OPEN_FLAGS, configDir, factsMain, readSignin, signinFacts, signinState, when } from "../rootfs/opt/cain/c1/signin-facts.ts";

const R = join(import.meta.dir, "../rootfs");
const read = (p: string) => readFileSync(join(R, p), "utf8");
const code = (s: string) => s.split("\n").filter((l) => !/^\s*(#|\/\/)/.test(l)).join("\n");   // comments aside

describe("the sign-in path and his session agree on his Claude Code folder", () => {
  const home = "/data/cain";
  const folder = `${home}/${CLAUDE_DIR}`;
  const run = read("etc/services.d/cain/run");

  test("his session runs with HOME=/data/cain and no config folder of its own", () => {
    const asCain = read("opt/cain/as-cain");
    expect(code(asCain)).toMatch(/env -i HOME=\/data\/cain USER=cain /);
    const session = read("opt/cain/session.sh");
    expect(code(session)).toMatch(/if \[ "\$\{CAIN_MODE:-\}" = own \]; then\n\s+export HOME=\/data\/cain /);
    // The run script starts his session through as-cain with CAIN_MODE=own, in tmux, running session.sh.
    expect(code(run)).toContain(`timeout 20 "$OPT/as-cain" env CAIN_MODE=own tmux -u -S "$SOCK_TMUX" new-session -d -s cain -x 120 -y 40 "$OPT/session.sh"`);
  });

  test("the Cain page's terminal, where his sign-in is typed, is his own session reached as his user, its environment untouched", () => {
    const attach = code(read("opt/cain/terminal-attach.sh"));
    expect(attach).toContain("exec /opt/cain/as-cain bash -c");
    expect(attach).toContain("tmux -u -S /run/cain/tmux/cain.sock attach-session -E -t cain");
    const page = read("opt/cain/index.html");
    expect(page).toContain('<iframe src="tty/"');   // the box types into that terminal, nothing else
  });

  test("nothing sets another config folder for him", () => {
    for (const f of ["opt/cain/as-cain", "opt/cain/session.sh", "opt/cain/terminal-attach.sh", "etc/services.d/cain/run",
      "etc/services.d/terminal/run", "opt/cain/c1/lock.sh"]) {
      expect([f, /CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR/.test(code(read(f)))]).toEqual([f, false]);
    }
    const settings = JSON.parse(read("opt/cain/settings.json"));
    const env = settings.env ?? {};
    expect(Object.keys(env).filter((k) => /CLAUDE_CONFIG_DIR|CLAUDE_SECURESTORAGE_CONFIG_DIR|^HOME$/.test(k))).toEqual([]);
  });

  test("the run script checks the sign-in file in that folder, and the start keeps that folder his", () => {
    const own = code(run).match(/^  CRED=(\/data\/cain\/\S+)$/m);
    expect(own?.[1]).toBe(`${folder}/${SIGNIN_FILE}`);
    expect(FILES.home).toBe(home);
    expect(code(run)).toMatch(/\[ -s "\$CRED" \]/);   // waiting_signin and the status page read that file
    const lock = code(read("opt/cain/c1/lock.sh"));
    expect(lock).toContain('bun "$OPT/c1/claude-home.ts" "$D/cain"');
    // Inside `data`, after /data/cain is made his, so it runs at every start of his own user's way.
    const data = lock.slice(lock.indexOf("\ndata)"), lock.indexOf("\nverify)"));
    expect(data.indexOf('own "$D/cain" cain:cain 0700')).toBeGreaterThan(0);
    expect(data.indexOf("claude-home.ts")).toBeGreaterThan(data.indexOf('own "$D/cain" cain:cain 0700'));
  });
});

const linux = process.platform === "linux";
describe.skipIf(!linux)("the start's step keeps his Claude folder and sign-in file his (Linux)", () => {
  // Owners are changed only through the open folder or file (fchown): recorded here, since the tests
  // don't run as root; modes are changed for real.
  const rig = () => {
    const home = mkdtempSync(join(tmpdir(), "claude-home-"));
    const chowned: { fd: number; uid: number; gid: number }[] = [];
    const ops: Ops = {
      fstat: (fd) => fstatSync(fd),
      fchown: (fd, uid, gid) => { chowned.push({ fd, uid, gid }); },
      fchmod: (fd, mode) => { require("node:fs").fchmodSync(fd, mode); },
      fdPath: (fd, name) => `/proc/self/fd/${fd}/${name}`,
    };
    return { home, dir: join(home, CLAUDE_DIR), cred: join(home, CLAUDE_DIR, SIGNIN_FILE), chowned, ops };
  };
  const mode = (p: string) => statSync(p).mode & 0o7777;
  // Ownership as the open descriptors show it, set here where the tests can't make it so (they don't run
  // as root): the owner and group read back from fstat are these; the modes and kinds are the real ones.
  const as = (r: { ops: Ops }, owner: { uid: number; gid: number }) => {
    const ops: Ops = { ...r.ops, fstat: (fd) => { const s = fstatSync(fd); return { uid: owner.uid, gid: owner.gid, mode: s.mode, nlink: s.nlink, isFile: () => s.isFile(), isDirectory: () => s.isDirectory() }; } };
    return ops;
  };
  const ROOT = { uid: 0, gid: 0 };
  const SIGNIN = '{"claudeAiOauth":{"accessToken":"made-up-not-real","refreshToken":"made-up-not-real"}}';

  test("a folder of root's is made his, cain 0700, and his sign-in file of root's cain 0600; the file is never read or changed", () => {
    const r = rig();
    mkdirSync(r.dir, { mode: 0o755 }); chmodSync(r.dir, 0o755);
    writeFileSync(r.cred, SIGNIN); chmodSync(r.cred, 0o644);
    const said = keepClaudeHome(r.home, as(r, ROOT));
    expect(r.chowned.map((c) => [c.uid, c.gid])).toEqual([[CAIN_UID, CAIN_GID], [CAIN_UID, CAIN_GID]]);
    expect([mode(r.dir), mode(r.cred)]).toEqual([0o700, 0o600]);
    expect(said.length).toBe(2);
    expect(said[0]).toContain(`${r.dir} was root:root 0755`);
    expect(said[0]).toContain("made his own (cain, 0700), so his sign-in is kept");
    expect(said[1]).toContain("made his own (cain, 0600)");
    expect(readFileSync(r.cred, "utf8")).toBe(SIGNIN);
    expect(said.join("\n")).not.toContain("made-up-not-real");
  });

  test("a missing folder is made (root's, as root makes it), then his, 0700", () => {
    const r = rig();
    const said = keepClaudeHome(r.home, as(r, ROOT));
    expect(statSync(r.dir).isDirectory()).toBe(true);
    expect(mode(r.dir)).toBe(0o700);
    expect(r.chowned.map((c) => [c.uid, c.gid])).toEqual([[CAIN_UID, CAIN_GID]]);
    expect(said).toEqual([`${r.dir} was missing: made his own (cain, 0700)`]);
  });

  const CAIN = { uid: CAIN_UID, gid: CAIN_GID };
  test("the docs' promise, exactly: a folder 0700 and a file 0600, cain:cain", () => {
    expect([FOLDER_MODE, FILE_MODE]).toEqual([0o700, 0o600]);
  });
  test("a cain-owned folder at 0755 is put right, to 0700 (regression: it was left as it was)", () => {
    const r = rig();
    mkdirSync(r.dir); chmodSync(r.dir, 0o755);
    const said = keepClaudeHome(r.home, as(r, CAIN));
    expect(mode(r.dir)).toBe(0o700);
    expect(r.chowned.map((c) => [c.uid, c.gid])).toEqual([[CAIN_UID, CAIN_GID]]);
    expect(said).toEqual([`${r.dir} was cain:cain 0755: made his own (cain, 0700), so his sign-in is kept`]);
  });
  test("a group that isn't his, or a setgid or sticky bit, is put right too", () => {
    for (const [owner, m, word] of [[{ uid: CAIN_UID, gid: 0 }, 0o700, "cain:root 0700"], [CAIN, 0o2700, "cain:cain 2700"], [CAIN, 0o1700, "cain:cain 1700"]] as const) {
      const r = rig();
      mkdirSync(r.dir); chmodSync(r.dir, m);
      const said = keepClaudeHome(r.home, as(r, owner));
      expect([word, mode(r.dir), r.chowned.length]).toEqual([word, 0o700, 1]);
      expect(said[0]).toBe(`${r.dir} was ${word}: made his own (cain, 0700), so his sign-in is kept`);
    }
  });
  test("a cain-owned sign-in file at 0644, or in another group, is put right, to 0600; the file is never read", () => {
    for (const [owner, m, word] of [[CAIN, 0o644, "cain:cain 0644"], [{ uid: CAIN_UID, gid: 0 }, 0o600, "cain:root 0600"], [CAIN, 0o640, "cain:cain 0640"]] as const) {
      const r = rig();
      mkdirSync(r.dir); chmodSync(r.dir, 0o700);
      writeFileSync(r.cred, SIGNIN); chmodSync(r.cred, m);
      // The folder is right (cain:cain 0700); only the file reads back as `owner`.
      let n = 0;
      const ops: Ops = { ...r.ops, fstat: (fd) => { const s = fstatSync(fd); const o = n++ === 0 ? CAIN : owner; return { uid: o.uid, gid: o.gid, mode: s.mode, nlink: s.nlink, isFile: () => s.isFile(), isDirectory: () => s.isDirectory() }; } };
      const said = keepClaudeHome(r.home, ops);
      expect([word, mode(r.dir), mode(r.cred)]).toEqual([word, 0o700, 0o600]);
      expect(said).toEqual([`${r.cred} was ${word}: made his own (cain, 0600)`]);
      expect(readFileSync(r.cred, "utf8")).toBe(SIGNIN);
    }
  });
  test("a folder and file already right are left alone, and nothing is said", () => {
    const r = rig();
    mkdirSync(r.dir); chmodSync(r.dir, 0o700);
    writeFileSync(r.cred, SIGNIN); chmodSync(r.cred, 0o600);
    expect(keepClaudeHome(r.home, as(r, CAIN))).toEqual([]);
    expect(r.chowned).toEqual([]);
  });
  test("nothing outside his Claude folder is touched: his home keeps its mode", () => {
    const r = rig();
    chmodSync(r.home, 0o751);
    mkdirSync(r.dir); chmodSync(r.dir, 0o755);
    keepClaudeHome(r.home, as(r, CAIN));
    expect(mode(r.home)).toBe(0o751);
  });
  test("a folder that's a link is left as it is: nothing it points to is changed", () => {
    const r = rig();
    const elsewhere = mkdtempSync(join(tmpdir(), "claude-home-elsewhere-"));
    chmodSync(elsewhere, 0o755);
    writeFileSync(join(elsewhere, SIGNIN_FILE), SIGNIN); chmodSync(join(elsewhere, SIGNIN_FILE), 0o644);
    symlinkSync(elsewhere, r.dir);
    const said = keepClaudeHome(r.home, r.ops);
    expect(r.chowned).toEqual([]);
    expect([mode(elsewhere), mode(join(elsewhere, SIGNIN_FILE))]).toEqual([0o755, 0o644]);
    expect(said).toEqual([`${r.dir} isn't a folder (a link or a file): left as it is, so his sign-in may not be kept`]);
  });

  test("a sign-in file that's a link, or has a second name, is left as it is", () => {
    for (const kind of ["link", "second name"] as const) {
      const r = rig();
      mkdirSync(r.dir, { mode: 0o700 }); chmodSync(r.dir, 0o700);
      const other = join(mkdtempSync(join(tmpdir(), "claude-home-other-")), "roots-file");
      writeFileSync(other, "root's own\n"); chmodSync(other, 0o640);
      if (kind === "link") symlinkSync(other, r.cred); else linkSync(other, r.cred);
      const said = keepClaudeHome(r.home, as(r, ROOT));
      expect([kind, mode(other)]).toEqual([kind, 0o640]);
      // Only the folder itself was changed (root's here), never the file.
      expect(r.chowned.length).toBe(1);
      expect(said.at(-1)).toBe(kind === "link" ? `${r.cred} is a link: left as it is` : `${r.cred} isn't a plain file with one name: left as it is`);
    }
  });

  test("the start runs it as a step that never stops him, bounded at 20 seconds, and says what it changed", () => {
    const lock = code(read("opt/cain/c1/lock.sh"));
    expect(lock).toContain(`rc=0; timeout -k 2 "\${CLAUDE_HOME_TIMEOUT_S:-20}" bun "$OPT/c1/claude-home.ts" "$D/cain" || rc=$?`);
    expect(lock).toContain(`124|137|143) echo "[c1] lock: his Claude folder's check ran past \${CLAUDE_HOME_TIMEOUT_S:-20} seconds and was stopped (exit $rc)`);
    expect(lock).toContain(`*) echo "[c1] lock: his Claude folder couldn't be checked (exit $rc), so a sign-in may not be kept" >&2 ;;`);
    const src = read("opt/cain/c1/claude-home.ts");
    expect(src).toContain("log(`[c1] his Claude folder: ${l}`)");
    expect(code(src)).toContain("if (import.meta.main) process.exit(main(process.argv[2]));");
  });

  // Review round 1: the open flags fail closed, the folder must be a folder once open, and only what he
  // or root owns is handed to him.
  test("the real open flags are all there, each a positive integer", () => {
    expect(checkedFlags(FS as unknown as Record<string, unknown>)).not.toBeNull();
    expect(code(read("opt/cain/c1/claude-home.ts"))).not.toMatch(/C\.O_(NOFOLLOW|DIRECTORY|NONBLOCK|NOCTTY)/);
  });
  test("a flag missing, 0, not a whole number or not a number: a fixed line, exit 3, nothing made, opened or changed", () => {
    for (const k of FLAG_NAMES) for (const bad of [undefined, 0, -1, 1.5, Number.NaN, "256"]) {
      const r = rig();
      chmodSync(r.home, 0o755);
      const consts = { ...(FS as unknown as Record<string, unknown>), [k]: bad };
      const lines: string[] = [];
      let fstats = 0;
      const ops: Ops = { ...as(r, ROOT), fstat: (fd) => { fstats++; return as(r, ROOT).fstat(fd); } };
      expect([k, String(bad), main(r.home, (l) => lines.push(l), ops, consts)]).toEqual([k, String(bad), 3]);
      expect(lines).toEqual([`[c1] ${FLAGS_REFUSED}`]);
      expect([k, String(bad), readdirSync(r.home), r.chowned.length, fstats, mode(r.home)]).toEqual([k, String(bad), [], 0, 0, 0o755]);
    }
    // The same with the folder already there, root's 0755: left as it is.
    const r = rig();
    mkdirSync(r.dir); chmodSync(r.dir, 0o755);
    expect(main(r.home, () => {}, as(r, ROOT), { ...(FS as unknown as Record<string, unknown>), O_NOFOLLOW: undefined })).toBe(3);
    expect([mode(r.dir), r.chowned.length]).toEqual([0o755, 0]);
  });
  test("the folder, once open, must be a folder: anything else is refused before any change", () => {
    const r = rig();
    mkdirSync(r.dir); chmodSync(r.dir, 0o755);
    const ops: Ops = { ...as(r, ROOT), fstat: (fd) => ({ ...as(r, ROOT).fstat(fd), isDirectory: () => false }) };
    const said = keepClaudeHome(r.home, ops);
    expect(said).toEqual([`${r.dir} isn't a folder once opened: left as it is, so his sign-in may not be kept`]);
    expect([mode(r.dir), r.chowned.length]).toEqual([0o755, 0]);
  });
  test("a folder of another user is left as it is, its sign-in file too", () => {
    const r = rig();
    mkdirSync(r.dir); chmodSync(r.dir, 0o755);
    writeFileSync(r.cred, SIGNIN); chmodSync(r.cred, 0o644);
    const said = keepClaudeHome(r.home, as(r, { uid: 1234, gid: 1234 }));
    expect(said).toEqual([`${r.dir} belongs to uid 1234:gid 1234, neither his nor root's: left as it is, so his sign-in may not be kept`]);
    expect([mode(r.dir), mode(r.cred), r.chowned.length]).toEqual([0o755, 0o644, 0]);
  });
  test("a sign-in file of another user is left as it is; his folder is still put right", () => {
    const r = rig();
    mkdirSync(r.dir); chmodSync(r.dir, 0o755);
    writeFileSync(r.cred, SIGNIN); chmodSync(r.cred, 0o644);
    let n = 0;
    const ops: Ops = { ...r.ops, fstat: (fd) => as(r, n++ === 0 ? ROOT : { uid: 1234, gid: 0 }).fstat(fd) };
    const said = keepClaudeHome(r.home, ops);
    expect(said).toEqual([`${r.dir} was root:root 0755: made his own (cain, 0700), so his sign-in is kept`,
      `${r.cred} belongs to uid 1234:root, neither his nor root's: left as it is`]);
    expect([mode(r.dir), mode(r.cred), r.chowned.length]).toEqual([0o700, 0o644, 1]);
    expect(readFileSync(r.cred, "utf8")).toBe(SIGNIN);
  });
});

// No hang at start (Cain 0.27.2): the step in lock.sh data, run as lock.sh runs it (its own lines, taken
// from the script), with a stand-in for claude-home.ts that never ends, and one that fails.
describe("the start's step is bounded and never stops the start", () => {
  const lock = read("opt/cain/c1/lock.sh");
  const block = (() => {
    const a = lock.indexOf('  if [ -d "$D/cain" ] && [ ! -L "$D/cain" ]; then');
    const b = lock.indexOf("\n  fi\n", a);
    return lock.slice(a, b + 5);
  })();
  const runBlock = (stub: string, timeoutS: string) => {
    const opt = mkdtempSync(join(tmpdir(), "claude-home-opt-")), data = mkdtempSync(join(tmpdir(), "claude-home-data-"));
    mkdirSync(join(opt, "c1")); mkdirSync(join(data, "cain"));
    writeFileSync(join(opt, "c1", "claude-home.ts"), stub);
    const t0 = Date.now();
    const r = Bun.spawnSync(["bash", "-c", `set -uo pipefail\nOPT=${JSON.stringify(opt)}; D=${JSON.stringify(data)}\n${block}\necho "the start goes on"`],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin", CLAUDE_HOME_TIMEOUT_S: timeoutS } });
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString(), ms: Date.now() - t0 };
  };
  test("the block is there, in data", () => {
    expect(block).toContain("timeout -k 2");
    expect(block.trimEnd().endsWith("fi")).toBe(true);
  });
  test("a check that never ends is stopped at its bound, logged, and the start goes on", () => {
    const r = runBlock("await new Promise(() => setInterval(() => {}, 1000));\n", "1");
    expect(r.code).toBe(0);
    expect(r.out).toContain("the start goes on");
    expect(r.err).toContain("[c1] lock: his Claude folder's check ran past 1 seconds and was stopped (exit 124), so a sign-in may not be kept; his session starts anyway");
    expect(r.ms).toBeLessThan(8000);
  }, 60000);
  // A check that outlives timeout's TERM is killed (137); 143 (timeout itself sent a TERM)
  // reads as a timeout too; any other code is logged as it is.
  test("a check that ignores the stop is killed at its bound (137), logged as stopped, and the start goes on", () => {
    const r = runBlock('process.on("SIGTERM", () => {});\nawait new Promise(() => setInterval(() => {}, 1000));\n', "1");
    expect(r.code).toBe(0);
    expect(r.out).toContain("the start goes on");
    expect(r.err).toContain("ran past 1 seconds and was stopped (exit 137)");
    expect(r.ms).toBeLessThan(8000);
  }, 60000);
  test("143 reads as stopped; any other code is logged raw", () => {
    expect(runBlock("process.exit(143);\n", "20").err).toContain("was stopped (exit 143)");
    expect(runBlock("process.exit(5);\n", "20").err).toContain("[c1] lock: his Claude folder couldn't be checked (exit 5), so a sign-in may not be kept");
  }, 60000);
  test("a check that fails is logged as such, and the start goes on", () => {
    const r = runBlock("process.exit(1);\n", "20");
    expect(r.code).toBe(0);
    expect(r.out).toContain("the start goes on");
    expect(r.err).toContain("[c1] lock: his Claude folder couldn't be checked (exit 1), so a sign-in may not be kept");
  });
});

describe("the start's log line about his sign-in", () => {
  const NOW = Date.UTC(2026, 11, 5, 20, 11);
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
  // Made-up sign-in values of letters only: nothing a privacy filter would take for a real one.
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
  // The flags are real, and the real readSignin refuses a link and a pipe (promptly).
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
  test("the fixed failure line exits 3, so the run script logs its warning; a line it can give exits 0", () => {
    const throwing = new Proxy({}, { get() { throw new Error("made-up failure"); } }) as Record<string, string | undefined>;
    const lines: string[] = [];
    expect(factsMain(throwing, (l) => lines.push(l))).toBe(3);
    expect(lines).toEqual([`[cain] ${FAILED}`]);
    const ok: string[] = [];
    expect(factsMain({ HOME: rig(null), TZ: "America/New_York" }, (l) => ok.push(l))).toBe(0);
    expect(ok[0]).toContain("no sign-in file there");
    expect(code(read("opt/cain/c1/signin-facts.ts"))).toContain("if (import.meta.main) process.exit(factsMain(process.env));");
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

describe("whether his sign-in works and when it ends, as the probe and watch.sh judge it", () => {
  const NOW = Date.parse("2026-12-22T15:00:00Z"), D = 86400_000;
  const at = (o: unknown) => signinState({ HOME: "/h" }, NOW, () => ({ ok: true, raw: Buffer.from(typeof o === "string" ? o : JSON.stringify({ claudeAiOauth: o })) }));
  const tok = { accessToken: "madeupaccess", refreshToken: "madeuprenewal" };
  test("signed in until its renewal ends; access running out alone is nothing", () => {
    expect(at({ ...tok, expiresAt: NOW - D, refreshTokenExpiresAt: NOW + 15 * D })).toEqual({ state: "ok", end: (NOW + 15 * D) / 1000, why: "signed in" });
    // Access refreshed on the last day may outlast the renewal: the end stays the renewal's, so no new sign-in.
    const H = D / 24, last = at({ ...tok, expiresAt: NOW + 5 * H, refreshTokenExpiresAt: NOW + 2 * H });
    expect(last).toEqual({ state: "ok", end: (NOW + 2 * H) / 1000, why: "signed in" });
    expect(at({ accessToken: "madeupaccess", expiresAt: NOW + D }).end).toBe((NOW + D) / 1000);
  });
  test("signed out: ended, emptied by Claude Code (its old end date still there), no sign-in, no file, not readable", () => {
    for (const o of [{ ...tok, expiresAt: NOW - 2 * D, refreshTokenExpiresAt: NOW - D }, { accessToken: "", refreshToken: "", expiresAt: 0, refreshTokenExpiresAt: NOW + 9 * D },
      { accessToken: "madeupaccess", expiresAt: NOW - 1 }, undefined, "{}"]) expect([o, at(o).state]).toEqual([o, "out"]);
  });
  test("no file, or none his user can read, is absent: never signed out by itself (the probe needs his screen to agree)", () => {
    for (const why of ["missing", "denied"] as const) expect(signinState({ HOME: "/h" }, NOW, () => ({ ok: false, why }))).toMatchObject({ state: "absent", end: null });
  });
  test("never a past end: a renewal at or before now gives the access's end while that is ahead, else none", () => {
    for (const renew of [NOW - D, NOW]) {
      expect(at({ ...tok, expiresAt: NOW + 3_600_000, refreshTokenExpiresAt: renew })).toEqual({ state: "ok", end: (NOW + 3_600_000) / 1000, why: "signed in" });
      expect(at({ ...tok, expiresAt: NOW - 1, refreshTokenExpiresAt: renew }).state).toBe("out");
    }
  });
  test("a Claude Code 2.1 file with no renewal limit: signed in, and no end read from it, whatever its access time", () => {
    // The shape a Claude Code 2.1 sign-in file is commonly seen with (Claude Code's docs name the file and say it holds
    // the sign-in, not its fields): claudeAiOauth with accessToken, refreshToken, expiresAt (milliseconds), scopes and
    // subscriptionType, and no refreshTokenExpiresAt. The renewal token renews access by itself, so nothing ends it.
    const real = { accessToken: "madeupaccess", refreshToken: "madeuprenewal", expiresAt: NOW + 8 * 3_600_000, scopes: ["user:inference", "user:profile"], subscriptionType: "max" };
    for (const expiresAt of [NOW + 8 * 3_600_000, NOW - D]) expect(at({ ...real, expiresAt })).toEqual({ state: "ok", end: null, why: "the sign-in file gives no end date" });
  });
  test("a file that isn't whole, perhaps half written, is unread, never signed out", () => {
    for (const cut of ["", '{"claudeAiOauth":{"accessToken":"madeup']) expect(at(cut)).toEqual({ state: "unread", end: null, why: "the sign-in file isn't whole" });
  });
  test("an end that isn't given, or a file that can't be looked at, says so; never a guessed date", () => {
    expect(at({ ...tok, expiresAt: NOW + D })).toEqual({ state: "ok", end: null, why: "the sign-in file gives no end date" });
    for (const why of ["link", "not a plain file", "too big", "unreadable"] as const)
      expect(signinState({ HOME: "/h" }, NOW, () => ({ ok: false, why }))).toMatchObject({ state: "unread", end: null });
  });
  test("what it says is one of its own fixed lines, whatever the file holds: never a token or a word of it", () => {
    const S = "madeupsecret", FIXED = ["signed in", "the sign-in ended", "the sign-in file holds no sign-in", "the sign-in file isn't whole", "the sign-in file gives no end date"];
    for (const o of [S, `{"claudeAiOauth":"${S}`, { accessToken: S, refreshToken: S }, { accessToken: S, expiresAt: S, refreshToken: S, refreshTokenExpiresAt: S }, { [S]: S }, [S],
      { accessToken: S, expiresAt: NOW + D }, { accessToken: S, expiresAt: 1 }, { accessToken: { [S]: S }, expiresAt: { [S]: 1 } }]) {
      const r = at(o);
      expect(FIXED).toContain(r.why);
      expect(JSON.stringify(r)).not.toContain(S);
    }
  });
  test.skipIf(!linux)("the script's state line is one the probe reads, with nothing else of the file", async () => {
    const { signinLook } = await import("../rootfs/opt/cain/probe/main.ts");
    const home = mkdtempSync(join(tmpdir(), "signin-state-"));
    // The folder named, never this process's own: HOME and CLAUDE_CONFIG_DIR point elsewhere.
    const line = (...dir: string[]) => { const r = Bun.spawnSync(["bun", join(R, "opt/cain/c1/signin-facts.ts"), "state", ...dir], { env: { ...process.env, HOME: "/nowhere", CLAUDE_CONFIG_DIR: "/nowhere/else" } }); return [r.exitCode, r.stdout.toString()] as [number, string]; };
    expect(line()).toEqual([0, "unread - no config folder was named\n"]);
    expect(line("relative/.claude")).toEqual([0, "unread - no config folder was named\n"]);
    expect(line(join(home, ".claude"))).toEqual([0, "absent - there is no sign-in file\n"]);
    expect(signinLook(line(join(home, ".claude"))[1])).toEqual({ state: "absent", end: null, why: "there is no sign-in file" });
    mkdirSync(join(home, ".claude"));
    const end = Date.now() + 9 * D;
    writeFileSync(join(home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { ...tok, expiresAt: Date.now() + D, refreshTokenExpiresAt: end } }));
    expect(line(join(home, ".claude"))).toEqual([0, `ok ${Math.floor(end / 1000)} signed in\n`]);
    expect(signinLook(line(join(home, ".claude"))[1])).toEqual({ state: "ok", end: Math.floor(end / 1000), why: "signed in" });
    for (const bad of ["", "ok soon signed in", "out - x\nmadeupaccess"]) expect(signinLook(bad).state).toBe("unread");
    rmSync(home, { recursive: true, force: true });
  });
  test("the probe and watch.sh name the very folder his session's Claude Code reads", async () => {
    const { SESSION_CONFIG_DIR } = await import("../rootfs/opt/cain/probe/main.ts");
    const { CLAUDE_DIR } = await import("../rootfs/opt/cain/c1/claude-home.ts");
    // His session, the new way: session.sh's HOME, with as-cain's env -i and neither setting CLAUDE_CONFIG_DIR.
    const session = read("opt/cain/session.sh"), as = read("opt/cain/as-cain");
    const home = /if \[ "\$\{CAIN_MODE:-\}" = own \]; then\n\s+export HOME=(\S+) /.exec(session)?.[1];
    expect(home).toBe("/data/cain");
    expect(as).toContain(`env -i HOME=${home} `);
    for (const f of [session, as]) expect(f).not.toContain("CLAUDE_CONFIG_DIR");
    expect(configDir({ HOME: home }).dir).toBe(join(home!, CLAUDE_DIR));
    expect(SESSION_CONFIG_DIR).toBe(`${home}/${CLAUDE_DIR}`);
    expect(read("opt/cain/probe/main.ts")).toContain("/opt/cain/c1/signin-facts.ts state ${SESSION_CONFIG_DIR} 2>/dev/null");
    expect(read("opt/cain/watch.sh")).toContain(`bun "$OPT/c1/signin-facts.ts" state ${SESSION_CONFIG_DIR} 2>/dev/null`);
  });
});

// The sign-in facts step, its own lines from the run script, run as the start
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
  test("an exit 0 with an empty line, or one of control characters only, gets the fixed line, its exit given as empty", () => {
    for (const body of ["true", "echo", "printf '\\033\\t\\r\\n'", "printf '\\n[cain] a second line\\n'"]) {
      const r = step(body);
      expect([body, r.code, r.out]).toEqual([body, 0, failed("empty")]);
      expect([body, readdirSync(tmp)]).toEqual([body, []]);
    }
  });
  test("signin-facts.ts's own fixed failure line (exit 3) gets the warning, not the line", () => {
    const r = step(`echo "[cain] ${FAILED}"; exit 3`);
    expect([r.code, r.out]).toEqual([0, failed("3")]);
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
  // The file is gone once its line is read, and stderr never stands in for the line.
  test("its file is removed as soon as it is read, on every outcome, and stderr is never logged", () => {
    for (const body of ["echo '[cain] his sign-in at this start: fine'", "echo 'secretwords'; exit 3", "trap '' TERM; sleep 30 & echo '[cain] fine'"]) {
      step(body);
      expect([body, readdirSync(tmp)]).toEqual([body, []]);
    }
    const warned = step("echo 'a warning from bun' >&2; echo '[cain] his sign-in at this start: fine'");
    expect(warned.out).toBe("INFO [cain] his sign-in at this start: fine\nthe start goes on\n");
    const only = step("echo 'a warning from bun' >&2");
    expect(only.out).toBe(failed("empty"));
    expect(only.out).not.toContain("a warning from bun");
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

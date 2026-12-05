// His sign-in kept across restarts (Cain 0.26.1). Claude Code keeps his sign-in in its config folder,
// $CLAUDE_CONFIG_DIR or else $HOME/.claude, and can't keep one in a folder that isn't his (c1/claude-home.ts).
//   - the sign-in path and his session agree on that folder: his session (as-cain, session.sh), the Cain
//     page's terminal his sign-in is typed into (terminal-attach.sh), the run script's own check of his
//     sign-in file (CRED, the status page and the screen watch) and the start's step that keeps the
//     folder his (lock.sh data) all name /data/cain/.claude, and nothing sets CLAUDE_CONFIG_DIR;
//   - the start's step makes the folder and the sign-in file his without following a link or a second
//     name, and never reads the file.
// The restart itself, his real session started as the run script starts it, signed in and started
// again, is the image test's (cain/tests/image/in.sh signin-restart).
import { describe, expect, test } from "bun:test";
import { chmodSync, fstatSync, linkSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAIN_GID, CAIN_UID, CLAUDE_DIR, FILE_MODE, FOLDER_MODE, SIGNIN_FILE, keepClaudeHome, type Ops } from "../rootfs/opt/cain/c1/claude-home.ts";
import { FILES } from "../rootfs/opt/cain/capfiles.ts";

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
  const notCain = typeof process.getuid === "function" && process.getuid() !== CAIN_UID;
  const SIGNIN = '{"claudeAiOauth":{"accessToken":"made-up-not-real","refreshToken":"made-up-not-real"}}';

  test.skipIf(!notCain)("a folder that isn't his is made his, cain 0700, and his sign-in file cain 0600; the file is never read or changed", () => {
    const r = rig();
    mkdirSync(r.dir, { mode: 0o755 }); chmodSync(r.dir, 0o755);
    writeFileSync(r.cred, SIGNIN); chmodSync(r.cred, 0o644);
    const said = keepClaudeHome(r.home, r.ops);
    expect(r.chowned.map((c) => [c.uid, c.gid])).toEqual([[CAIN_UID, CAIN_GID], [CAIN_UID, CAIN_GID]]);
    expect([mode(r.dir), mode(r.cred)]).toEqual([0o700, 0o600]);
    expect(said.length).toBe(2);
    expect(said[0]).toContain(`${r.dir} was `);
    expect(said[0]).toContain("made his own (cain, 0700), so his sign-in is kept");
    expect(said[1]).toContain("made his own (cain, 0600)");
    expect(readFileSync(r.cred, "utf8")).toBe(SIGNIN);
    expect(said.join("\n")).not.toContain("made-up-not-real");
  });

  test.skipIf(!notCain)("a missing folder is made, his, 0700", () => {
    const r = rig();
    const said = keepClaudeHome(r.home, r.ops);
    expect(statSync(r.dir).isDirectory()).toBe(true);
    expect(mode(r.dir)).toBe(0o700);
    expect(r.chowned.map((c) => [c.uid, c.gid])).toEqual([[CAIN_UID, CAIN_GID]]);
    expect(said).toEqual([`${r.dir} was missing: made his own (cain, 0700)`]);
  });

  // Ownership as the open descriptors show it, his where the tests can't make it his (they don't run as root):
  // the owner and group read back from fstat are set here; the modes are the real ones.
  const as = (r: ReturnType<typeof rig>, owner: { uid: number; gid: number }) => {
    const ops: Ops = { ...r.ops, fstat: (fd) => { const s = fstatSync(fd); return { uid: owner.uid, gid: owner.gid, mode: s.mode, nlink: s.nlink, isFile: () => s.isFile() }; } };
    return ops;
  };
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
      const ops: Ops = { ...r.ops, fstat: (fd) => { const s = fstatSync(fd); const o = n++ === 0 ? CAIN : owner; return { uid: o.uid, gid: o.gid, mode: s.mode, nlink: s.nlink, isFile: () => s.isFile() }; } };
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
      const said = keepClaudeHome(r.home, r.ops);
      expect([kind, mode(other)]).toEqual([kind, 0o640]);
      // Only the folder itself may have been changed (it isn't uid 1000's here), never the file.
      expect(r.chowned.length).toBe(notCain ? 1 : 0);
      expect(said.at(-1)).toBe(kind === "link" ? `${r.cred} is a link: left as it is` : `${r.cred} isn't a plain file with one name: left as it is`);
    }
  });

  test("the start runs it as a step that never stops him, bounded at 20 seconds, and says what it changed", () => {
    const lock = code(read("opt/cain/c1/lock.sh"));
    expect(lock).toContain(`rc=0; timeout -k 2 "\${CLAUDE_HOME_TIMEOUT_S:-20}" bun "$OPT/c1/claude-home.ts" "$D/cain" || rc=$?`);
    expect(lock).toContain(`124|137|143) echo "[c1] lock: his Claude folder's check ran past \${CLAUDE_HOME_TIMEOUT_S:-20} seconds and was stopped (exit $rc)`);
    expect(lock).toContain(`*) echo "[c1] lock: his Claude folder couldn't be checked (exit $rc), so a sign-in may not be kept" >&2 ;;`);
    const main = read("opt/cain/c1/claude-home.ts");
    expect(main).toContain("console.error(`[c1] his Claude folder: ${l}`)");
  });
});

// No hang at start (Cain 0.26.1): the step in lock.sh data, run as lock.sh runs it (its own lines, taken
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
  // Round 2, point 6: a check that outlives timeout's TERM is killed (137); 143 (timeout itself sent a TERM)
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

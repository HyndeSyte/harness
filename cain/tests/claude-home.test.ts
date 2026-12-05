// His sign-in kept across restarts (Cain 0.25.5). Claude Code keeps his sign-in in its config folder,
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
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAIN_GID, CAIN_UID, CLAUDE_DIR, SIGNIN_FILE, keepClaudeHome, type Ops } from "../rootfs/opt/cain/c1/claude-home.ts";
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

  test("the start runs it as a step that never stops him, and says what it changed", () => {
    const lock = code(read("opt/cain/c1/lock.sh"));
    expect(lock).toContain(`bun "$OPT/c1/claude-home.ts" "$D/cain" || echo "[c1] lock: his Claude folder couldn't be checked, so a sign-in may not be kept" >&2`);
    const main = read("opt/cain/c1/claude-home.ts");
    expect(main).toContain("console.error(`[c1] his Claude folder: ${l}`)");
  });
});

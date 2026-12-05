// His Claude Code folder, his own at every start (Cain 0.25.5). Claude Code keeps his sign-in in
// <its config folder>/.credentials.json, its config folder being $CLAUDE_CONFIG_DIR or, unset as it is
// for his session (as-cain, session.sh), $HOME/.claude: /data/cain/.claude. It reads that file and
// writes it whole through a new file beside it renamed over it, with its lock folders beside it too,
// so it needs to search, read and write that folder. When it can't, it says nothing of it: a file it
// can't read counts as no sign-in ("Not logged in, run /login"), and a sign-in it can't write is kept
// in memory only, so the session answers until its next start and then asks again. A folder that
// isn't his loses every sign-in made on the Cain page that way; this makes it his again (cain, 0700),
// and his sign-in file his (cain, 0600), before his session starts. Root runs it (c1/lock.sh data).
//
// His home is his to change, so nothing here follows a path he could have swapped: the folder is opened
// without following a link and then changed through that open folder, and the file is reached through
// the open folder (/proc/self/fd), never by its path again, opened without following a link, and
// changed only as a plain file with no other name (a hard link of his to a file of root's is refused).
// The sign-in file is never read: it is opened only to change its owner and mode.
//   bun claude-home.ts <his home>     prints one line for each change made or refused; exit 0 unless
//                                     the folder couldn't be made or looked at
import { closeSync, constants as C, fchmodSync, fchownSync, fstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";

export const CAIN_UID = 1000, CAIN_GID = 1000;   // the Dockerfile's useradd -u 1000 cain
export const CLAUDE_DIR = ".claude";             // Claude Code's config folder under $HOME
export const SIGNIN_FILE = ".credentials.json";  // and its sign-in file in it

const oct = (m: number) => (m & 0o7777).toString(8).padStart(4, "0");
const who = (uid: number, gid: number) => `${uid === CAIN_UID ? "cain" : uid === 0 ? "root" : `uid ${uid}`}:${gid === CAIN_GID ? "cain" : gid === 0 ? "root" : `gid ${gid}`}`;

// What keeps him from his folder or file: someone else owns it, he can't use it fully, or others may write it.
const folderWrong = (uid: number, mode: number) => uid !== CAIN_UID || (mode & 0o700) !== 0o700 || (mode & 0o022) !== 0;
const fileWrong = (uid: number, mode: number) => uid !== CAIN_UID || (mode & 0o600) !== 0o600 || (mode & 0o077) !== 0;

export type Ops = {
  fchown: (fd: number, uid: number, gid: number) => void;
  fchmod: (fd: number, mode: number) => void;
  fdPath: (fd: number, name: string) => string;   // a name inside an open folder, reached through it
};
const real: Ops = { fchown: fchownSync, fchmod: fchmodSync, fdPath: (fd, name) => `/proc/self/fd/${fd}/${name}` };

// The lines said, one per change or refusal; throws only when the folder can't be made or looked at.
export function keepClaudeHome(home: string, ops: Ops = real): string[] {
  const dir = join(home, CLAUDE_DIR);
  const said: string[] = [];
  try { mkdirSync(dir, { mode: 0o700 }); said.push(`${dir} was missing: made his own (cain, 0700)`); }
  catch (e: any) { if (e?.code !== "EEXIST") throw e; }
  let dfd: number;
  try { dfd = openSync(dir, C.O_RDONLY | C.O_DIRECTORY | C.O_NOFOLLOW); }
  catch (e: any) {
    if (e?.code === "ELOOP" || e?.code === "ENOTDIR") { said.push(`${dir} isn't a folder (a link or a file): left as it is, so his sign-in may not be kept`); return said; }
    throw e;
  }
  try {
    const d = fstatSync(dfd);
    if (folderWrong(d.uid, d.mode)) {
      ops.fchown(dfd, CAIN_UID, CAIN_GID); ops.fchmod(dfd, 0o700);
      if (!said.length) said.push(`${dir} was ${who(d.uid, d.gid)} ${oct(d.mode)}: made his own (cain, 0700), so his sign-in is kept`);
    }
    let ffd: number | null = null;
    try { ffd = openSync(ops.fdPath(dfd, SIGNIN_FILE), C.O_RDONLY | C.O_NOFOLLOW | C.O_NONBLOCK | C.O_NOCTTY); }
    catch (e: any) {
      if (e?.code === "ELOOP") said.push(`${join(dir, SIGNIN_FILE)} is a link: left as it is`);
      else if (e?.code !== "ENOENT") said.push(`${join(dir, SIGNIN_FILE)} couldn't be looked at (${String(e?.code ?? e).slice(0, 20)}): left as it is`);
    }
    if (ffd !== null) {
      try {
        const f = fstatSync(ffd);
        if (!f.isFile() || f.nlink !== 1) said.push(`${join(dir, SIGNIN_FILE)} isn't a plain file with one name: left as it is`);
        else if (fileWrong(f.uid, f.mode)) {
          ops.fchown(ffd, CAIN_UID, CAIN_GID); ops.fchmod(ffd, 0o600);
          said.push(`${join(dir, SIGNIN_FILE)} was ${who(f.uid, f.gid)} ${oct(f.mode)}: made his own (cain, 0600)`);
        }
      } finally { closeSync(ffd); }
    }
  } finally { closeSync(dfd); }
  return said;
}

if (import.meta.main) {
  const home = process.argv[2];
  if (!home) { console.error("usage: claude-home.ts <his home>"); process.exit(2); }
  try { for (const l of keepClaudeHome(home)) console.error(`[c1] his Claude folder: ${l}`); }
  catch (e) { console.error(`[c1] his Claude folder: couldn't be made or looked at: ${String(e).slice(0, 160)}`); process.exit(1); }
}

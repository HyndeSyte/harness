// His Claude Code folder, his own at every start (Cain 0.27.2). Claude Code keeps his sign-in in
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
// Every open flag it needs is checked to be a number above 0 before anything is opened or made: one
// the runtime didn't give would OR in as 0, and root's open would then follow a link. A missing flag
// gets a fixed line, exit 3, and nothing is changed. The folder, once open, must be a folder, and only
// a folder or file now owned by him or by root is handed to him; anything another user owns is left
// as it is, with a line saying so.
//   bun claude-home.ts <his home>     prints one line for each change made or refused; exit 0 unless
//                                     the folder couldn't be made or looked at (1) or a flag is
//                                     missing (3)
import { closeSync, constants as C, fchmodSync, fchownSync, fstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";

export const CAIN_UID = 1000, CAIN_GID = 1000;   // the Dockerfile's useradd -u 1000 cain
export const CLAUDE_DIR = ".claude";             // Claude Code's config folder under $HOME
export const SIGNIN_FILE = ".credentials.json";  // and its sign-in file in it

const oct = (m: number) => (m & 0o7777).toString(8).padStart(4, "0");
const who = (uid: number, gid: number) => `${uid === CAIN_UID ? "cain" : uid === 0 ? "root" : `uid ${uid}`}:${gid === CAIN_GID ? "cain" : gid === 0 ? "root" : `gid ${gid}`}`;

// What the folder and the file must be, exactly as DOCS.md says: cain:cain, the folder 0700 and the file
// 0600, every mode bit counted (a group or others bit, a setuid, setgid or sticky bit is put right too).
export const FOLDER_MODE = 0o700, FILE_MODE = 0o600;
const wrong = (uid: number, gid: number, mode: number, want: number) => uid !== CAIN_UID || gid !== CAIN_GID || (mode & 0o7777) !== want;

// The open flags, each checked: a positive integer, or null for all of them (nothing is opened then).
export const FLAG_NAMES = ["O_NOFOLLOW", "O_DIRECTORY", "O_NONBLOCK", "O_NOCTTY"] as const;
export type Flags = Record<(typeof FLAG_NAMES)[number], number>;
export function checkedFlags(c: Record<string, unknown>): Flags | null {
  const out: Partial<Flags> = {};
  for (const k of FLAG_NAMES) {
    const v = c[k];
    if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) return null;
    out[k] = v;
  }
  return out as Flags;
}
export const FLAGS_REFUSED = "his Claude folder: an open flag it needs isn't given by this runtime, so nothing was opened or changed, and his sign-in may not be kept";
export class FlagsRefused extends Error { constructor() { super(FLAGS_REFUSED); } }

// Only what he or root owns now is handed to him: a folder or file of any other user is left as it is.
const mayHand = (uid: number) => uid === CAIN_UID || uid === 0;

export type Ops = {
  fstat: (fd: number) => { uid: number; gid: number; mode: number; nlink: number; isFile(): boolean; isDirectory(): boolean };
  fchown: (fd: number, uid: number, gid: number) => void;
  fchmod: (fd: number, mode: number) => void;
  fdPath: (fd: number, name: string) => string;   // a name inside an open folder, reached through it
};
const real: Ops = { fstat: fstatSync, fchown: fchownSync, fchmod: fchmodSync, fdPath: (fd, name) => `/proc/self/fd/${fd}/${name}` };

// The lines said, one per change or refusal; throws only when the folder can't be made or looked at.
export function keepClaudeHome(home: string, ops: Ops = real, consts: Record<string, unknown> = C as unknown as Record<string, unknown>): string[] {
  const F = checkedFlags(consts);
  if (!F) throw new FlagsRefused();   // before anything is made or opened
  const dir = join(home, CLAUDE_DIR);
  const said: string[] = [];
  try { mkdirSync(dir, { mode: 0o700 }); said.push(`${dir} was missing: made his own (cain, 0700)`); }
  catch (e: any) { if (e?.code !== "EEXIST") throw e; }
  let dfd: number;
  try { dfd = openSync(dir, C.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW); }
  catch (e: any) {
    if (e?.code === "ELOOP" || e?.code === "ENOTDIR") { said.push(`${dir} isn't a folder (a link or a file): left as it is, so his sign-in may not be kept`); return said; }
    throw e;
  }
  try {
    const d = ops.fstat(dfd);
    if (!d.isDirectory()) { said.push(`${dir} isn't a folder once opened: left as it is, so his sign-in may not be kept`); return said; }
    if (!mayHand(d.uid)) { said.push(`${dir} belongs to ${who(d.uid, d.gid)}, neither his nor root's: left as it is, so his sign-in may not be kept`); return said; }
    if (wrong(d.uid, d.gid, d.mode, FOLDER_MODE)) {
      ops.fchown(dfd, CAIN_UID, CAIN_GID); ops.fchmod(dfd, 0o700);
      if (!said.length) said.push(`${dir} was ${who(d.uid, d.gid)} ${oct(d.mode)}: made his own (cain, 0700), so his sign-in is kept`);
    }
    let ffd: number | null = null;
    try { ffd = openSync(ops.fdPath(dfd, SIGNIN_FILE), C.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK | F.O_NOCTTY); }
    catch (e: any) {
      if (e?.code === "ELOOP") said.push(`${join(dir, SIGNIN_FILE)} is a link: left as it is`);
      else if (e?.code !== "ENOENT") said.push(`${join(dir, SIGNIN_FILE)} couldn't be looked at (${String(e?.code ?? e).slice(0, 20)}): left as it is`);
    }
    if (ffd !== null) {
      try {
        const f = ops.fstat(ffd);
        if (!f.isFile() || f.nlink !== 1) said.push(`${join(dir, SIGNIN_FILE)} isn't a plain file with one name: left as it is`);
        else if (!mayHand(f.uid)) said.push(`${join(dir, SIGNIN_FILE)} belongs to ${who(f.uid, f.gid)}, neither his nor root's: left as it is`);
        else if (wrong(f.uid, f.gid, f.mode, FILE_MODE)) {
          ops.fchown(ffd, CAIN_UID, CAIN_GID); ops.fchmod(ffd, 0o600);
          said.push(`${join(dir, SIGNIN_FILE)} was ${who(f.uid, f.gid)} ${oct(f.mode)}: made his own (cain, 0600)`);
        }
      } finally { closeSync(ffd); }
    }
  } finally { closeSync(dfd); }
  return said;
}

// The step as lock.sh runs it: its lines to `log`, and its exit code.
export function main(home: string | undefined, log: (l: string) => void = console.error, ops: Ops = real,
                     consts: Record<string, unknown> = C as unknown as Record<string, unknown>): number {
  if (!home) { log("usage: claude-home.ts <his home>"); return 2; }
  try { for (const l of keepClaudeHome(home, ops, consts)) log(`[c1] his Claude folder: ${l}`); return 0; }
  catch (e) {
    if (e instanceof FlagsRefused) { log(`[c1] ${FLAGS_REFUSED}`); return 3; }
    log(`[c1] his Claude folder: couldn't be made or looked at: ${String(e).slice(0, 160)}`); return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv[2]));

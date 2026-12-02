// The surface feed's files, their owners and modes (Cain 0.21.0, round 1 of pull request 130).
//
// Three identities touch them:
//   root     the feed loop (feed/main.ts): merges Cain's pending terms, commits the filter config, pins
//            each run's copy of the record, starts the upload and reads its outcome
//   surface  the uploader (feed/side.ts, through /opt/cain/as-surface): a system user of its own, the only
//            one besides root that can read the signing key and the uploader's environment (the three keys
//            reach it on stdin, never Cain's environment); it reads the filter config and the pinned record
//            copy and can write neither
//   cain     the assistant: reads the status (counts only) and what the last merge of his terms did, proposes
//            terms through his pending file,
//            and can read or write nothing else here
//
// Every path the feed keeps, with the owner, group and mode root sets at each start and before each run
// (ensureLayout). Nothing here is ever followed through a link: a link at a path root manages is removed,
// and in Cain's own folder root touches only what lstat says is a plain directory or file.
import { chmodSync, chownSync, existsSync, lchownSync, lstatSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

export interface Layout {
  feed: string;       // root's: state.json, status.txt, the enable flag, the self-off mark, the run lock
  diag: string;       // what Cain may read: pending-result.txt (round 2: never a word, a row or a place)
  policy: string;     // the filter config: private-terms.txt and exporter.json, committed in its own repository
  uploader: string;   // the uploader's home: key/ (the signing key, the last-upload marker), out/
  run: string;        // the pinned copy of the record, remade for each run
  cainDir: string;    // Cain's folder for the feed: pending-terms.txt (additions only), .rerun
  starter: string;    // the image's made-up starter files
  exporter: string;   // the exporter in the image
}
export const layout = (env: Record<string, string | undefined> = process.env): Layout => ({
  feed: env.SURFACE_FEED_DIR ?? "/data/surface-feed",
  diag: env.SURFACE_DIAG_DIR ?? join(env.SURFACE_FEED_DIR ?? "/data/surface-feed", "diag"),
  policy: env.SURFACE_POLICY_DIR ?? "/data/surface-policy",
  uploader: env.SURFACE_UPLOADER_HOME ?? "/data/surface-uploader",
  run: env.SURFACE_RUN_DIR ?? "/data/surface-run",
  cainDir: env.SURFACE_DIR ?? "/data/cain/surface",
  starter: env.SURFACE_STARTER ?? "/opt/cain/surface/starter",
  exporter: env.SURFACE_EXPORTER ?? "/opt/cain/surface/export/index.ts",
});

export const TERMS = "private-terms.txt";
export const CONFIG = "exporter.json";
export const ENABLED = "enabled";
export const SELF_OFF = "self-off";
export const PENDING = "pending-terms.txt";
export const RERUN = ".rerun";
export const LAST_RUN = "last-run.txt";
export const TOKENS = "rejected-tokens.txt";
export const PENDING_RESULT = "pending-result.txt";
// Round 2 of pull request 130, items 1 and 2: root's alone (0600), never where Cain can read: the refused
// words of the rows the last run left out, the last run's places, and the last dry run's report.
export const REFUSED_WORDS = "refused-words.txt";
export const DRY_REPORT = "dry-run.txt";
export const keyDir = (l: Layout) => join(l.uploader, "key");
export const keyFile = (l: Layout) => join(keyDir(l), "surface.key");
// The last stored upload's marker, beside the key (the exporter's surface.last-upload.json): on the
// persistent data volume, never in the image's paths, so a rebuild or an update keeps it (item 8).
export const markerFile = (l: Layout) => join(keyDir(l), "surface.last-upload.json");
export const outDir = (l: Layout) => join(l.uploader, "out");
export const runRecord = (l: Layout) => join(l.run, "record");

export interface Ids {
  // Root's ids (0 in the App; the tests, which can't chown to root, give their own).
  rootUid?: number;
  rootGid?: number;
  surfaceUid: number;
  surfaceGid: number;
  cainUid: number;
  cainGid: number;
}

export interface Entry {
  path: string;
  kind: "dir" | "file";
  uid: number;
  gid: number;
  mode: number;
  // What the entry holds, for the tests and the docs.
  what: string;
  // Made when missing (directories root keeps); otherwise only set when there.
  make?: boolean;
}

// The table. Cain (cain:cain) is in none of these groups but his diagnostics folder's.
export function spec(l: Layout, ids: Ids): Entry[] {
  const S = ids.surfaceUid, SG = ids.surfaceGid, CG = ids.cainGid;
  const R = ids.rootUid ?? 0, RG = ids.rootGid ?? 0;
  return [
    { path: l.feed, kind: "dir", uid: R, gid: RG, mode: 0o755, make: true, what: "the feed's state: status.txt readable, the rest root's" },
    { path: join(l.feed, "state.json"), kind: "file", uid: R, gid: RG, mode: 0o600, what: "the feed's state, streaks and refusals (outside the record)" },
    { path: join(l.feed, "status.txt"), kind: "file", uid: R, gid: RG, mode: 0o644, what: "the status line" },
    { path: join(l.feed, ENABLED), kind: "file", uid: R, gid: RG, mode: 0o644, what: "the owner's enable flag" },
    { path: join(l.feed, SELF_OFF), kind: "file", uid: R, gid: RG, mode: 0o644, what: "the feed turned itself off (history or preflight)" },
    { path: l.diag, kind: "dir", uid: R, gid: CG, mode: 0o750, make: true, what: "what Cain may read" },
    { path: join(l.feed, LAST_RUN), kind: "file", uid: R, gid: RG, mode: 0o600, what: "the last run's places and reasons, root's alone" },
    { path: join(l.feed, REFUSED_WORDS), kind: "file", uid: R, gid: RG, mode: 0o600, what: "the refused words of the rows left out, root's alone" },
    { path: join(l.feed, DRY_REPORT), kind: "file", uid: R, gid: RG, mode: 0o600, what: "the last dry run's report, root's alone" },
    { path: join(l.diag, PENDING_RESULT), kind: "file", uid: R, gid: CG, mode: 0o640, what: "what the last merge of his pending terms did" },
    { path: l.policy, kind: "dir", uid: R, gid: SG, mode: 0o750, make: true, what: "the filter config's repository" },
    { path: join(l.policy, TERMS), kind: "file", uid: R, gid: SG, mode: 0o640, what: "the private terms" },
    { path: join(l.policy, CONFIG), kind: "file", uid: R, gid: SG, mode: 0o640, what: "the exporter config" },
    { path: join(l.policy, ".gitignore"), kind: "file", uid: R, gid: SG, mode: 0o640, what: "the repository tracks the two files only" },
    { path: l.uploader, kind: "dir", uid: S, gid: SG, mode: 0o700, make: true, what: "the uploader's home" },
    { path: keyDir(l), kind: "dir", uid: S, gid: SG, mode: 0o700, make: true, what: "the signing key and the last-upload marker" },
    { path: keyFile(l), kind: "file", uid: S, gid: SG, mode: 0o600, what: "the signing key" },
    { path: markerFile(l), kind: "file", uid: S, gid: SG, mode: 0o600, what: "the last stored upload's marker" },
    { path: outDir(l), kind: "dir", uid: S, gid: SG, mode: 0o700, make: true, what: "the uploader's output for root" },
    { path: l.run, kind: "dir", uid: R, gid: SG, mode: 0o750, make: true, what: "the pinned run copy's parent" },
  ];
}

// Sets the table on disk. A link at any managed path is removed first (root follows none). Inside the
// policy repository the .git tree is made root:surface, group read only. Returns lines to log.
export function ensureLayout(l: Layout, ids: Ids): string[] {
  const said: string[] = [];
  for (const e of spec(l, ids)) {
    let st;
    try {
      st = lstatSync(e.path);
    } catch {
      st = null;
    }
    if (st && st.isSymbolicLink()) {
      rmSync(e.path, { force: true });
      said.push(`removed a link at ${e.path}`);
      st = null;
    }
    if (!st) {
      if (e.kind !== "dir" || !e.make) continue;
      mkdirSync(e.path, { mode: e.mode });
    } else if ((e.kind === "dir") !== st.isDirectory()) {
      rmSync(e.path, { recursive: true, force: true });
      said.push(`removed ${e.path}: not a ${e.kind}`);
      if (e.kind !== "dir" || !e.make) continue;
      mkdirSync(e.path, { mode: e.mode });
    }
    lchownSync(e.path, e.uid, e.gid);
    chmodSync(e.path, e.mode);
  }
  const git = join(l.policy, ".git");
  if (existsSync(git) && !lstatSync(git).isSymbolicLink()) treeMode(git, ids.rootUid ?? 0, ids.surfaceGid, 0o750, 0o640);
  return said;
}

// A whole tree root owns, each directory dmode and each file fmode, links removed.
export function treeMode(top: string, uid: number, gid: number, dmode: number, fmode: number) {
  const walk = (p: string) => {
    const st = lstatSync(p);
    if (st.isSymbolicLink()) return rmSync(p, { force: true });
    lchownSync(p, uid, gid);
    if (st.isDirectory()) {
      chmodSync(p, dmode);
      for (const n of readdirSync(p)) walk(join(p, n));
    } else chmodSync(p, fmode);
  };
  walk(top);
}

// Cain's folder, made by root only when nothing is there, and only ever a plain directory of his (a link
// or anything else at its name is left as it is, and the feed reads nothing through it).
export function ensureCainDir(l: Layout, ids: Ids): boolean {
  let st;
  try {
    st = lstatSync(l.cainDir);
  } catch {
    try {
      mkdirSync(l.cainDir, { mode: 0o700 });
      lchownSync(l.cainDir, ids.cainUid, ids.cainGid);
      return true;
    } catch {
      return false;
    }
  }
  return st.isDirectory() && !st.isSymbolicLink() && st.uid === ids.cainUid;
}

// POSIX permission bits as the kernel reads them, for one entry and one user (the tests' check, and the
// docs' table): whether a user with this uid and these groups may read (r), write (w) or pass (x).
export function may(e: { uid: number; gid: number; mode: number }, who: { uid: number; gids: number[] }, bit: "r" | "w" | "x"): boolean {
  if (who.uid === 0) return bit !== "x" || (e.mode & 0o111) !== 0;
  const b = bit === "r" ? 4 : bit === "w" ? 2 : 1;
  if (who.uid === e.uid) return ((e.mode >> 6) & b) !== 0;
  if (who.gids.includes(e.gid)) return ((e.mode >> 3) & b) !== 0;
  return (e.mode & b) !== 0;
}

// Whether a user can reach and read a path through the table (every parent passable, the entry readable).
export function canRead(l: Layout, ids: Ids, path: string, who: { uid: number; gids: number[] }): boolean {
  const all = spec(l, ids);
  const at = all.find((e) => e.path === path);
  if (!at) throw new Error(`${path} isn't in the table`);
  for (const p of all) if (p.kind === "dir" && path.startsWith(p.path + "/") && !may(p, who, "x")) return false;
  return may(at, who, "r");
}
export function canWrite(l: Layout, ids: Ids, path: string, who: { uid: number; gids: number[] }): boolean {
  const all = spec(l, ids);
  const at = all.find((e) => e.path === path);
  if (!at) throw new Error(`${path} isn't in the table`);
  for (const p of all) if (p.kind === "dir" && path.startsWith(p.path + "/") && !may(p, who, "x")) return false;
  // Writing a file in place, or replacing it (the folder's write bit).
  const parent = all.find((p) => p.kind === "dir" && p.path === path.slice(0, path.lastIndexOf("/")));
  return may(at, who, "w") || (parent ? may(parent, who, "w") : false);
}

// The mode and owner on disk, as stat gives them.
export function onDisk(path: string): { uid: number; gid: number; mode: number } | null {
  try {
    const s = statSync(path);
    return { uid: s.uid, gid: s.gid, mode: s.mode & 0o7777 };
  } catch {
    return null;
  }
}

// The ids as the image sets them (cain/Dockerfile: cain 1000, surface 1002), read from the system, or from
// the environment in the tests.
export function systemIds(env: Record<string, string | undefined> = process.env): Ids {
  const id = (flag: string, name: string): number => {
    const p = Bun.spawnSync(["id", flag, name], { stdout: "pipe", stderr: "ignore" });
    const n = Number(p.stdout.toString().trim());
    if (p.exitCode !== 0 || !Number.isInteger(n)) throw new Error(`no ${name} user`);
    return n;
  };
  const num = (v: string | undefined) => (v !== undefined && v !== "" ? Number(v) : undefined);
  return {
    rootUid: num(env.ROOT_UID) ?? 0,
    rootGid: num(env.ROOT_GID) ?? 0,
    surfaceUid: num(env.SURFACE_UID) ?? id("-u", "surface"),
    surfaceGid: num(env.SURFACE_GID) ?? id("-g", "surface"),
    cainUid: num(env.CAIN_UID) ?? id("-u", "cain"),
    cainGid: num(env.CAIN_GID) ?? id("-g", "cain"),
  };
}

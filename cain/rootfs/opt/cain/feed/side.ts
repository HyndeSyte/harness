// The surface feed's part that runs as Cain's own user (Cain 0.21.0), started by main.ts through
// as-cain, or by Cain himself through /opt/cain/surface-feed.sh:
//   side.ts prepare   his surface folder: the private terms file and the exporter config (starters
//                     from the image when missing), kept committed in a git work tree of their own
//   side.ts export    the upload: syncs his copy of the record, commits the two files, and runs the
//                     exporter with --put --unattended. The three keys come on stdin as JSON, go only
//                     into the exporter's environment, and are never printed. Prints one JSON line:
//                     {"stored": true} or {"stored": false, "cls": "<class>"}.
//   side.ts rerun     commits the two files and asks the feed for an upload now (the next one may
//                     still wait out the minute since the last)
// Never prints a word of the record, the snapshot or the keys. The exporter's own stderr (places and
// reasons only, never words: surface/README.md, Privacy) is kept in last-run.txt, mode 0600, for Cain.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { parseOutcome, type RunResult } from "./core.ts";

export interface Paths {
  dir: string;        // his surface folder: the two files, key/, record/
  source: string;     // the record keeper's copy, which his copy follows (its origin/main only)
  exporter: string;   // the exporter in the image
  starter: string;    // the starter files in the image
}
export const paths = (env: Record<string, string | undefined> = process.env): Paths => ({
  dir: env.SURFACE_DIR ?? "/data/cain/surface",
  source: env.SURFACE_RECORD_SOURCE ?? "/data/record",
  exporter: env.SURFACE_EXPORTER ?? "/opt/cain/surface/export/index.ts",
  starter: env.SURFACE_STARTER ?? "/opt/cain/surface/starter",
});
export const TERMS = "private-terms.txt";
export const CONFIG = "exporter.json";
export const KEY = join("key", "surface.key");
export const RERUN = ".rerun";
export const LAST_RUN = "last-run.txt";
export const PUT_HOST = "ingest.heycain.com";
export const PUT_URL = `https://${PUT_HOST}/snapshot`;
// Only the two policy files (and this file) are ever in the folder's repository.
export const GITIGNORE = "/*\n!/.gitignore\n!/private-terms.txt\n!/exporter.json\n";
const EXPORT_TIMEOUT_MS = 5 * 60_000;

function git(cwd: string, args: string[]): string {
  const p = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=Cain's surface feed",
    "-c", "user.email=surface-feed@localhost", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/" } });
  if (p.exitCode !== 0) throw new Error(`git ${args[0]} failed`);
  return p.stdout.toString().trim();
}

// A file written fresh: never through a link someone left at its name.
function writeFresh(path: string, text: string, mode: number) {
  rmSync(path, { force: true });
  writeFileSync(path, text, { mode, flag: "wx" });
  chmodSync(path, mode);
}

// The folder, its two files (from the starters when missing, one line said for each) and their
// repository. Returns the lines to log.
export function prepare(p: Paths): string[] {
  const said: string[] = [];
  mkdirSync(p.dir, { recursive: true, mode: 0o700 });
  for (const f of [TERMS, CONFIG]) {
    const at = join(p.dir, f);
    if (existsSync(at)) continue;
    copyFileSync(join(p.starter, f), at);
    chmodSync(at, 0o600);
    said.push(`no ${f} in ${p.dir}: made a starter from the image's made-up example; Cain fills it in`);
  }
  if (!existsSync(join(p.dir, ".git"))) git(p.dir, ["init", "-q", "-b", "main"]);
  if (!existsSync(join(p.dir, ".gitignore")) || readFileSync(join(p.dir, ".gitignore"), "utf8") !== GITIGNORE)
    writeFresh(join(p.dir, ".gitignore"), GITIGNORE, 0o600);
  commitPolicy(p);
  return said;
}

// The two files as they are now, committed (the exporter signs only committed inputs).
export function commitPolicy(p: Paths): boolean {
  git(p.dir, ["add", "--", ".gitignore", TERMS, CONFIG]);
  try {
    git(p.dir, ["diff", "--cached", "--quiet"]);
    return false;
  } catch {
    git(p.dir, ["commit", "-q", "-m", "The surface feed's private terms and config, as they are now"]);
    return true;
  }
}

// His own copy of the record, following only what the record keeper has confirmed on GitHub (the
// keeper's origin/main), never a commit it may still drop.
export function syncRecord(p: Paths) {
  const r = join(p.dir, "record");
  if (!existsSync(join(r, ".git"))) {
    rmSync(r, { recursive: true, force: true });
    mkdirSync(r, { recursive: true, mode: 0o700 });
    git(r, ["init", "-q", "-b", "main"]);
  }
  git(r, ["config", "remote.origin.url", p.source]);
  git(r, ["config", "remote.origin.fetch", "+refs/remotes/origin/main:refs/remotes/origin/main"]);
  git(r, ["config", "branch.main.remote", "origin"]);
  git(r, ["config", "branch.main.merge", "refs/remotes/origin/main"]);
  git(r, ["fetch", "-q", "--no-tags", "origin"]);
  git(r, ["symbolic-ref", "HEAD", "refs/heads/main"]);
  git(r, ["reset", "-q", "--hard", "refs/remotes/origin/main"]);
  git(r, ["clean", "-qfdx"]);
  return r;
}

export interface Keys { id: string; secret: string; token: string }
export function readKeys(text: string): Keys | null {
  try {
    const k = JSON.parse(text);
    if (typeof k?.id === "string" && typeof k?.secret === "string" && typeof k?.token === "string" && k.id && k.secret && k.token) return k;
  } catch { /* not keys */ }
  return null;
}

// The exporter's arguments: always --put --unattended (and so --strict) with the terms and the config.
export function exportArgs(p: Paths, record: string): string[] {
  return ["--record", record, "--private-terms", join(p.dir, TERMS), "--config", join(p.dir, CONFIG),
    "--key", join(p.dir, KEY), "--put", PUT_URL, "--unattended"];
}

// One upload. Returns the outcome, read only from the exporter's class line.
export async function runExport(p: Paths, keys: Keys, bun = process.execPath): Promise<RunResult> {
  let record: string;
  try {
    prepare(p);
    record = syncRecord(p);
  } catch {
    return { stored: false, cls: "revision" };
  }
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME ?? p.dir,
    LANG: "C.UTF-8",
    SURFACE_PUT_HOST: PUT_HOST,
    SURFACE_ACCESS_CLIENT_ID: keys.id,
    SURFACE_ACCESS_CLIENT_SECRET: keys.secret,
    SURFACE_PUBLISHER_TOKEN: keys.token,
  };
  const child = Bun.spawn([bun, p.exporter, ...exportArgs(p, record)], { env, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), EXPORT_TIMEOUT_MS);
  const stderr = await new Response(child.stderr).text();
  const code = await child.exited;
  clearTimeout(timer);
  // Places and reasons only (the exporter never prints a word); the keys never reach its output.
  let kept = stderr;
  for (const v of [keys.id, keys.secret, keys.token]) if (v.length >= 8) kept = kept.split(v).join("<key>");
  try { writeFresh(join(p.dir, LAST_RUN), kept, 0o600); } catch { /* the outcome stands without it */ }
  return parseOutcome(stderr, code);
}

// Asks the feed for an upload now.
export function rerun(p: Paths) {
  commitPolicy(p);
  writeFresh(join(p.dir, RERUN), new Date().toISOString() + "\n", 0o600);
}

// The feed (root) takes the ask: a plain file only, removed; nothing it points to is ever read.
export function takeRerun(dir: string): boolean {
  const at = join(dir, RERUN);
  try {
    if (lstatSync(at).isDirectory()) return false;
    rmSync(at, { force: true });
    return true;
  } catch {
    return false;
  }
}

if (import.meta.main) {
  const p = paths();
  const cmd = process.argv[2];
  if (cmd === "prepare") {
    for (const l of prepare(p)) console.log(l);
  } else if (cmd === "export") {
    const keys = readKeys(await new Response(Bun.stdin.stream()).text());
    const r: RunResult = keys ? await runExport(p, keys) : { stored: false, cls: "usage" };
    console.log(JSON.stringify(r));
  } else if (cmd === "rerun") {
    rerun(p);
    console.log("asked the surface feed for an upload now; /opt/cain/surface-feed.sh status shows when it ran");
  } else {
    console.error("usage: side.ts prepare | export (keys on stdin) | rerun");
    process.exit(2);
  }
}

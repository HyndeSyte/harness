// The surface feed's filter config, which Cain can't loosen (Cain 0.21.0, round 1 of pull request 130,
// items 2 and 3). Root keeps it: /data/surface-policy, root:surface, the uploader reads it, Cain can't.
//
// - Cain adds terms only through his pending file (/data/cain/surface/pending-terms.txt, one term a line).
//   Root takes it each look and merges additions only: a line asking to remove a term ("-term", "!term",
//   "remove: term") or to add an allow word ("allow: word", "allow_words: word") is ignored and logged by
//   its line number, never its text. A term that doesn't load alone (an empty re:, a pattern that could
//   run without bound) is refused the same way. Removing a term, or adding allow words, names or areas to
//   the exporter config, is a step outside Cain: the owner, at the Pi or from his laptop (DOCS.md).
// - Default off until real (item 3): unattended uploads refuse while the terms file is the image's
//   made-up starter (by its marker line or its bytes), has fewer than MIN_TERMS entries, or the owner's
//   root-owned enable flag is absent.
import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, fstatSync, lstatSync, openSync, readFileSync, readSync, renameSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { parseTermList } from "../surface/export/lib.ts";
import { CONFIG, ENABLED, PENDING, SELF_OFF, TERMS, type Layout } from "./layout.ts";

export const MIN_TERMS = 10;
export const STARTER_MARKER = "# Made-up private terms for the tests.";
export const PENDING_MAX_BYTES = 64 * 1024;
export const TERM_MAX = 200;
export const GITIGNORE = "/*\n!/.gitignore\n!/private-terms.txt\n!/exporter.json\n";

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

// The terms file's entries: lines that aren't blank or a # note.
export function termEntries(text: string): string[] {
  return text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

// Whether a terms text still holds the image's starter (round 2 of pull request 130, item 2): its marker
// line, or any one of its entries, anywhere in the file and whatever the count; or its exact bytes.
export function isStarter(text: string, starterText: string | null): boolean {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  if (lines.some((l) => l.startsWith(STARTER_MARKER))) return true;
  if (starterText === null) return false;
  if (sha(text) === sha(starterText)) return true;
  const starter = new Set(termEntries(starterText));
  return lines.some((l) => starter.has(l));
}

// The owner's enable flag: a plain file root owns. Anything else (missing, a link, another owner) is off.
export function enabled(l: Layout, ownerUid = 0): boolean {
  try {
    const st = lstatSync(join(l.feed, ENABLED));
    return st.isFile() && st.uid === ownerUid;
  } catch {
    return false;
  }
}

// The self-off mark (item 5): the feed turned itself off after a history or preflight refusal. Only root
// clears it, by removing the file (the owner, at the Pi).
export function selfOff(l: Layout): { cls: string; at: string } | null {
  try {
    const st = lstatSync(join(l.feed, SELF_OFF));
    if (!st.isFile()) return { cls: "unknown", at: "" };
    const v = JSON.parse(readFileSync(join(l.feed, SELF_OFF), "utf8"));
    return { cls: String(v.cls ?? "unknown"), at: String(v.at ?? "") };
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : { cls: "unknown", at: "" };
  }
}
export function markSelfOff(l: Layout, cls: string, at: string) {
  writeAtomic(join(l.feed, SELF_OFF), JSON.stringify({ cls, at }) + "\n", 0o644);
}

// Why unattended uploads are off now, or null when they may run (item 3).
// ownerUid is root's in the App; the tests pass their own.
export function offReason(l: Layout, ownerUid = 0): string | null {
  if (!enabled(l, ownerUid)) return `the owner's enable flag (${join(l.feed, ENABLED)}) isn't set`;
  let text: string;
  try {
    text = readFileSync(join(l.policy, TERMS), "utf8");
  } catch {
    return "the private terms file can't be read";
  }
  if (!existsSync(join(l.policy, CONFIG))) return "the exporter config is missing";
  let starter: string | null = null;
  try {
    starter = readFileSync(join(l.starter, TERMS), "utf8");
  } catch { /* the marker still says */ }
  if (isStarter(text, starter)) return "the private terms file still holds the image's made-up starter (its marker or one of its lines)";
  const n = termEntries(text).length;
  if (n < MIN_TERMS) return `the private terms file has ${n} entr${n === 1 ? "y" : "ies"}, fewer than ${MIN_TERMS}`;
  const off = selfOff(l);
  if (off) return `the feed turned itself off after a ${off.cls} refusal${off.at ? ` at ${off.at}` : ""}; once that is fixed the owner removes ${join(l.feed, SELF_OFF)} at the Pi`;
  return null;
}

// The digest of the filter config as it stands (a deterministic refusal waits for it, or the record, to change).
export function policyHash(l: Layout): string {
  const read = (f: string) => {
    try {
      return sha(readFileSync(join(l.policy, f)));
    } catch {
      return "missing";
    }
  };
  return sha(JSON.stringify({ terms: read(TERMS), config: read(CONFIG) }));
}

export function writeAtomic(path: string, text: string, mode: number) {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, text, { mode, flag: "wx" });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

// Round 2 of pull request 130, item 6: every git root runs here reads no system or global config, runs no
// hook and no fsmonitor, and speaks no transport (the one clone that needs the file transport allows it
// for itself alone: main.ts, pinRecord).
export const ROOT_GIT = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never"] as const;
export function rootGitEnv(): Record<string, string> {
  return { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: "/", GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
}

function git(cwd: string, args: string[]): { ok: boolean; out: string } {
  const p = Bun.spawnSync(["git", ...ROOT_GIT, "-c", "commit.gpgsign=false", "-c", "user.name=Cain's surface feed",
    "-c", "user.email=surface-feed@localhost", "-C", cwd, ...args],
    { stdout: "pipe", stderr: "pipe", env: rootGitEnv() });
  return { ok: p.exitCode === 0, out: p.stdout.toString().trim() };
}

// The two files (from the image's starters when missing, one line said each) and their repository,
// committed as they stand. Root only; ensureLayout sets the owners and modes after.
export function preparePolicy(l: Layout): string[] {
  const said: string[] = [];
  for (const f of [TERMS, CONFIG]) {
    const at = join(l.policy, f);
    if (existsSync(at)) continue;
    copyFileSync(join(l.starter, f), at);
    said.push(`no ${f} in ${l.policy}: made one from the image's made-up starter; the feed stays off until the owner installs his own`);
  }
  if (!existsSync(join(l.policy, ".git"))) git(l.policy, ["init", "-q", "-b", "main"]);
  const gi = join(l.policy, ".gitignore");
  if (!existsSync(gi) || readFileSync(gi, "utf8") !== GITIGNORE) writeAtomic(gi, GITIGNORE, 0o640);
  commitPolicy(l);
  return said;
}

// The files as they are now, committed (the exporter signs only committed inputs). True when it committed.
export function commitPolicy(l: Layout): boolean {
  if (!git(l.policy, ["add", "--", ".gitignore", TERMS, CONFIG]).ok) throw new Error("couldn't stage the filter config");
  if (git(l.policy, ["diff", "--cached", "--quiet"]).ok) return false;
  if (!git(l.policy, ["commit", "-q", "-m", "The surface feed's filter config, as it is now"]).ok) throw new Error("couldn't commit the filter config");
  return true;
}

export interface MergeResult {
  added: number;
  already: number;
  ignoredRemovals: number[];
  ignoredAllow: number[];
  refused: number[];
}

const REMOVAL = /^(?:-|!|remove\s*:|del(?:ete)?\s*:)/i;
const ALLOW = /^(?:\+?allow(?:_words?)?\s*:|names?\s*:|areas?\s*:|owner_names?\s*:)/i;

// What a pending text adds to a terms text (additions only). Pure, for the tests.
export function mergeText(terms: string, pending: string): { text: string; result: MergeResult } {
  const result: MergeResult = { added: 0, already: 0, ignoredRemovals: [], ignoredAllow: [], refused: [] };
  const have = new Set(termEntries(terms));
  const add: string[] = [];
  pending.replace(/\r\n/g, "\n").split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    if (REMOVAL.test(line)) return void result.ignoredRemovals.push(i + 1);
    if (ALLOW.test(line)) return void result.ignoredAllow.push(i + 1);
    if (line.length > TERM_MAX || /[\u0000-\u001f]/.test(line)) return void result.refused.push(i + 1);
    try {
      parseTermList(line);
    } catch {
      return void result.refused.push(i + 1);
    }
    if (have.has(line)) return void result.already++;
    have.add(line);
    add.push(line);
    result.added++;
  });
  const text = add.length ? terms.replace(/\n*$/, "\n") + add.join("\n") + "\n" : terms;
  return { text, result };
}

// Takes Cain's pending file (a rename inside his folder, then a read that follows no link and only of a
// plain file under the cap), merges it, commits. Returns null when there was nothing to take.
export function mergePending(l: Layout): MergeResult | null {
  const from = join(l.cainDir, PENDING);
  const taking = join(l.cainDir, `${PENDING}.taking`);
  try {
    const st = lstatSync(l.cainDir);
    if (!st.isDirectory() || st.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  try {
    renameSync(from, taking);
  } catch {
    if (!existsSync(taking)) return null;
  }
  let text = "";
  let refusedFile = false;
  try {
    const fd = openSync(taking, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > PENDING_MAX_BYTES) refusedFile = true;
      else {
        const buf = Buffer.alloc(st.size);
        let n = 0;
        while (n < st.size) {
          const r = readSync(fd, buf, n, st.size - n, n);
          if (r <= 0) break;
          n += r;
        }
        text = buf.subarray(0, n).toString("utf8");
      }
    } finally {
      closeSync(fd);
    }
  } catch {
    refusedFile = true;
  }
  rmSync(taking, { force: true });
  if (refusedFile) return { added: 0, already: 0, ignoredRemovals: [], ignoredAllow: [], refused: [0] };
  const termsPath = join(l.policy, TERMS);
  const before = readFileSync(termsPath, "utf8");
  const { text: after, result } = mergeText(before, text);
  if (after !== before) {
    writeAtomic(termsPath, after, 0o640);
    commitPolicy(l);
  }
  return result;
}

// One line about a merge, for the log and Cain: counts and line numbers, never a term.
export function mergeLine(r: MergeResult): string {
  const parts = [`added ${r.added} term${r.added === 1 ? "" : "s"}`];
  if (r.already) parts.push(`${r.already} already there`);
  if (r.ignoredRemovals.length) parts.push(`ignored ${r.ignoredRemovals.length} removal${r.ignoredRemovals.length === 1 ? "" : "s"} (line ${r.ignoredRemovals.join(", ")}): removing a term is the owner's step`);
  if (r.ignoredAllow.length) parts.push(`ignored ${r.ignoredAllow.length} allow-list line${r.ignoredAllow.length === 1 ? "" : "s"} (line ${r.ignoredAllow.join(", ")}): allow words, names and areas are the owner's step`);
  if (r.refused.length) parts.push(r.refused[0] === 0 ? "the pending file wasn't a plain file under 64 KiB, so nothing was read" : `refused ${r.refused.length} line${r.refused.length === 1 ? "" : "s"} that don't load as a term (line ${r.refused.join(", ")})`);
  return `pending terms: ${parts.join("; ")}`;
}

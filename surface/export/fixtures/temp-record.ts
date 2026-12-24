// For the tests: a record in a temporary folder holding only the open rows given; the fixture record
// without the rows the signer refuses; and a record made a git checkout with an upstream branch.
import "../../../cain/tests/own-git.ts";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// With lines, a state/surface.md holding them too (the plain lines, snapshot version 4); without, none,
// so every open row is unwritten.
export function tempRecord(rows: string[], lines?: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "surface-record-"));
  mkdirSync(join(dir, "state"), { recursive: true });
  const head =
    "| ID | Item | Who | Next step | Waits for | Done when | Since |\n|----|------|-----|-----------|-----------|-----------|-------|\n";
  writeFileSync(join(dir, "state", "PENDING.md"), "# Pending\n\n" + head + rows.join("\n") + "\n");
  if (lines) writeFileSync(join(dir, "state", "surface.md"), "# Surface lines\n\n" + LINE_HEAD + lines.join("\n") + "\n");
  return dir;
}

export const LINE_HEAD =
  "| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|----|------|-------|-------|--------|-------|------|------|-------|---------|\n";
type LineCells = Partial<Record<"area" | "theme" | "title" | "status" | "waits" | "done" | "move" | "asked" | "written", string>>;
// One plain line: the Id and the cells given, the rest a plain default.
export function plainLine(id: string, o: LineCells = {}): string {
  return `| ${id} | ${o.area ?? "home"} | ${o.theme ?? ""} | ${o.title ?? "Tidy the shed"} | ${o.status ?? "The shelves are drafted."} | ${o.waits ?? ""} | ${o.done ?? "Shelves are up."} | ${o.move ?? "cain"} | ${o.asked ?? ""} | ${o.written ?? "2026-12-01T10:00:00Z"} |`;
}

// The fixture record copied, without its rows that hold an unknown lower-case or uncased word (the
// strict corpus marks them "unknown"): since the eighth round the signer refuses such a word whatever
// the flags, so a plain export of the whole fixture can't be signed. Every other row stays (the
// excluded and skipped rows, and the capitalised words the gate replaces).
export function signableRecord(): string {
  const fix = import.meta.dir;
  const corpus: Record<string, string> = JSON.parse(readFileSync(join(fix, "strict-corpus.json"), "utf8"));
  const drop = new Set(Object.entries(corpus).filter(([, v]) => v.includes("unknown")).map(([k]) => k));
  const dir = mkdtempSync(join(tmpdir(), "surface-signable-"));
  cpSync(join(fix, "record"), dir, { recursive: true });
  const p = join(dir, "state", "PENDING.md");
  const lines = readFileSync(p, "utf8").split("\n").filter((l) => {
    const id = /^\|\s*([A-Za-z]{1,3}\d+)\s*\|/.exec(l)?.[1];
    return !id || !drop.has(id);
  });
  writeFileSync(p, lines.join("\n"));
  return dir;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

// Makes a record folder a git checkout whose branch tracks an upstream (a bare repository beside it)
// at its tip, so the exporter can sign a revision. Returns the folder.
export function gitRecord(dir: string): string {
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "record");
  const bare = mkdtempSync(join(tmpdir(), "surface-upstream-"));
  git(bare, "init", "-q", "--bare", "-b", "main");
  git(dir, "remote", "add", "origin", bare);
  git(dir, "push", "-q", "-u", "origin", "main");
  return dir;
}
// A copy of a record folder as a git checkout with an upstream (gitRecord).
export function gitRecordFrom(src: string): string {
  const dir = mkdtempSync(join(tmpdir(), "surface-gitrecord-"));
  cpSync(src, dir, { recursive: true });
  return gitRecord(dir);
}
export { git as gitIn };

// Tenth round (follow-up 4): a --put needs this machine's record of its last upload, or --first-upload
// into an empty store. For tests that aren't about that rule: the record's own head written as the last
// upload beside the key (the same commit counts as its own ancestor). Nothing for a folder that isn't a
// git checkout.
export function primeLastUpload(keyFile: string, record: string) {
  let commit: string;
  try {
    commit = git(record, "rev-parse", "HEAD");
  } catch {
    return;
  }
  const seq = Number(git(record, "rev-list", "--count", commit));
  writeFileSync(join(dirname(keyFile), "surface.last-upload.json"), JSON.stringify({ commit, seq, id: "0".repeat(64), at: new Date().toISOString() }) + "\n");
}

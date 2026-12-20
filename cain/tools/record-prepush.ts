// git pre-push hook for a laptop session: refuses a push to any branch this Claude
// Code session doesn't hold in Cain's record (state/holds.json on the record's main,
// fetched fresh for every push). Installed through cain/tools/pre-push, normally as
// the laptop's global core.hooksPath; pushes to any other repository pass through.
// See Cain's DOCS.md. It guards against accidents, not against someone set on pushing,
// and only covers git push: pushes made through gh or the GitHub connector don't run
// git's hooks.
//
//   args:  <remote name> <remote url>
//   stdin: <local ref> <local sha> <remote ref> <remote sha>, one line per ref pushed
//   env:   CLAUDE_CODE_SESSION_ID (Claude Code sets it), RECORD_CLONE (a clone of the
//          record on main), RECORD_GUARDED_REMOTE (which remotes are guarded; default
//          GitHub's HyndeSyte/harness), PUBLIC_TEXT_TERMS (optional: the private-terms
//          list; when set, the commits' text and the branch name are checked against it)
//
// Dane pushing by hand from a terminal has no session id: git push --no-verify skips it.
import { clone, fetch, holdsAt, sessionOf } from "./record-lib.ts";

const refuse = (why: string): never => { console.error(`push refused: ${why}`); process.exit(1); };
const url = process.argv[3] ?? "";
const guarded = new RegExp(process.env.RECORD_GUARDED_REMOTE || "github\\.com[:/]HyndeSyte/harness(\\.git)?/?$", "i");
if (!guarded.test(url)) process.exit(0);   // not the harness repo: not this hook's business

const session = sessionOf(undefined);
if (!session) refuse("no Claude Code session id (CLAUDE_CODE_SESSION_ID). A session pushes only branches it holds in the record; Dane pushing by hand can use git push --no-verify.");
const c = clone(process.env.RECORD_CLONE);
if ("error" in c) refuse(`who holds what couldn't be read: ${c.error}`);
const rec = c as Exclude<typeof c, { error: string }>;
if (!fetch(rec)) refuse("who holds what couldn't be read: fetching the record failed");

const holds = holdsAt(rec);
const me = `laptop:${session}`;
const mine = new Set(Object.values(holds).filter((h) => h.holder === me).flatMap((h) => h.branches));
const problems: string[] = [];
const lines = (await Bun.stdin.text()).split("\n");
for (const line of lines) {
  const remoteRef = line.trim().split(/\s+/)[2];
  if (!remoteRef) continue;
  const branch = remoteRef.startsWith("refs/heads/") ? remoteRef.slice("refs/heads/".length) : null;
  if (!branch) { problems.push(`${remoteRef} isn't a branch; a session pushes only branches it holds`); continue; }
  if (mine.has(branch)) continue;
  const other = Object.entries(holds).find(([, h]) => h.branches.includes(branch));
  problems.push(other ? `${branch} is held with ${other[0]} by ${other[1].holder}` : `${branch} isn't in any hold of this session (${me})`);
}
if (problems.length)
  refuse(`${problems.join("; ")}. A session takes an item only when Dane asks it to, or when it made the item: then take it naming the branch (record-send.ts), and push once the take comes back done.`);

// The privacy check over what this push makes public besides its files: the commits' messages, authors and
// committers, and the branch name (public-text-check.ts). Only when this laptop names its copy of the
// private-terms list in PUBLIC_TEXT_TERMS; the check is loaded only then, so without it a push runs as before.
// With it set, a list that is missing or can't be read refuses the push.
const termsFile = process.env.PUBLIC_TEXT_TERMS;
if (termsFile) {
  const { checkPublicText, pushTexts, readTerms } = await import("./public-text-check.ts");
  const texts = pushTexts(process.cwd(), process.argv[2] ?? "", lines);
  const found = Array.isArray(texts) ? checkPublicText(texts, readTerms(termsFile)) : [texts.error];
  if (found.length) refuse(`what this push would make public didn't pass the privacy check: ${found.join("; ")}. Reword it with a stand-in (he, the owner, an invented name) and push again.`);
}

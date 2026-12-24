// git pre-push hook for a laptop session: refuses a push to any branch this Claude
// Code session doesn't hold in Cain's record (state/holds.json on the record's main,
// fetched fresh for every push). Installed through cain/tools/pre-push, normally as
// the laptop's global core.hooksPath; pushes to any other repository pass that guard.
// First, when PUBLIC_TEXT_TERMS is set, every push but one to a private remote gets the
// privacy check below. See Cain's DOCS.md. It guards against accidents, not against someone set on pushing,
// and only covers git push: pushes made through gh or the GitHub connector don't run
// git's hooks.
// Last, a push to the harness repository gets the secret scan the cloud's `secrets` check runs
// (.github/scripts/secrets-scan.sh), so a key-like string stops here, before it is public.
//
//   args:  <remote name> <remote url>
//   stdin: <local ref> <local sha> <remote ref> <remote sha>, one line per ref pushed
//   env:   CLAUDE_CODE_SESSION_ID (Claude Code sets it), RECORD_CLONE (a clone of the
//          record on main), RECORD_GUARDED_REMOTE (which remotes are guarded; default
//          GitHub's HyndeSyte/harness), PUBLIC_TEXT_TERMS (optional: the private-terms list),
//          PUBLIC_TEXT_PRIVATE_REMOTE (private remotes' whole URLs, not checked; default the record)
//
// Dane pushing by hand from a terminal has no session id: git push --no-verify skips it.
import { addedBy, checkAdded, notRead } from "./public-lines-check.ts";
import { SIGNATURE_MATCH, alreadyThere, checkPublicText, isPrivateRemote, pushRecords, pushTexts, readTerms, signatureHint } from "./public-text-check.ts";
import { clone, fetch, holdsAt, sessionOf } from "./record-lib.ts";

const refuse = (why: string): never => { console.error(`push refused: ${why}`); process.exit(1); };
const url = process.argv[3] ?? "";
// git's input, read strictly before anything else: a line of any other shape refuses the push.
const parsed = pushRecords(await Bun.stdin.text());
if ("error" in parsed) refuse(parsed.error);
const records = parsed as Exclude<typeof parsed, { error: string }>;

// The privacy check of what this push makes public besides its files (public-text-check.ts), before the hold guard
// so none of its early exits skips it. Unset PUBLIC_TEXT_TERMS: not run, and a push to anything but a private remote
// says so on stderr (never silently off). Set but blank, or a list that is missing
// or unreadable, or a bad PUBLIC_TEXT_PRIVATE_REMOTE: refused, since a check meant to run never counts as a pass.
const termsFile = process.env.PUBLIC_TEXT_TERMS;
if (termsFile === undefined) {
  if (isPrivateRemote(process.env.PUBLIC_TEXT_PRIVATE_REMOTE, url) !== true)
    console.error("WARNING: nothing this push makes public was checked.\nprivacy check did not run: PUBLIC_TEXT_TERMS is unset, so its commit messages, authors, ref and tag names, added lines and file names went unread. Set it to the private-terms list's path.");
} else {
  const exempt = isPrivateRemote(process.env.PUBLIC_TEXT_PRIVATE_REMOTE, url);
  if (typeof exempt === "object") refuse(exempt.error);
  if (exempt !== true) {
    if (!termsFile.trim())
      refuse("PUBLIC_TEXT_TERMS is set but empty, so it names no private-terms list and what this push makes public can't be checked. Set it to the list's path, or unset it to push without the check.");
    const there = alreadyThere(process.cwd(), url, records), texts = pushTexts(process.cwd(), url, records, there);
    const terms = readTerms(termsFile), found = Array.isArray(texts) ? checkPublicText(texts, terms) : [texts.error];
    if (found.length) refuse(`what this push would make public didn't pass the privacy check: ${found.join("; ")}. Reword it with a stand-in (he, the owner, an invented name) and push again.${signatureHint(found, Array.isArray(texts) ? texts : [], terms) ? ` ${SIGNATURE_MATCH}` : ""}`);
    // Then the files: every line these commits add, and the names of new files (public-lines-check.ts).
    const shas = [...new Set(records.map((r) => r.localSha).filter((id) => !/^0+$/.test(id)))];
    if (shas.length) {
      const added = addedBy(process.cwd(), [...shas, ...(there.length ? ["--not", ...there] : [])]);
      const lines = "error" in added ? [added.error] : checkAdded(added, terms), skipped = "error" in added ? null : notRead(added.unread, terms);
      if (lines.length)
        refuse(`the lines this push adds didn't pass the privacy check:\n${lines.slice(0, 40).map((l) => `  ${l}`).join("\n")}${lines.length > 40 ? `\n  and ${lines.length - 40} more` : ""}\nPut an invented name in its place (tests/samples.py has some) and rewrite the commit that added it: a later fix leaves it in the history.`);
      if (skipped) console.error(skipped);
    }
  }
}

// The hold guard: only pushes to the harness repository, and only from a session.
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
for (const { remoteRef } of records) {
  const branch = remoteRef.startsWith("refs/heads/") ? remoteRef.slice("refs/heads/".length) : null;
  if (!branch) { problems.push(`${remoteRef} isn't a branch; a session pushes only branches it holds`); continue; }
  if (mine.has(branch)) continue;
  const other = Object.entries(holds).find(([, h]) => h.branches.includes(branch));
  problems.push(other ? `${branch} is held with ${other[0]} by ${other[1].holder}` : `${branch} isn't in any hold of this session (${me})`);
}
if (problems.length)
  refuse(`${problems.join("; ")}. A session takes an item only when Dane asks it to, or when it made the item: then take it naming the branch (record-send.ts), and push once the take comes back done.`);

// The secret scan, over each pushed commit's history that isn't on main. A finding refuses the push, and so does a scan
// that started and couldn't finish: it never counts as a pass. With no gitleaks on this machine the push goes on and one
// stderr line says the scan didn't run: the cloud's check still runs, and a missing tool shouldn't stop all laptop work.
for (const sha of new Set(records.map((r) => r.localSha).filter((id) => !/^0+$/.test(id)))) {
  let code: number | null = null, out = "", err = "";
  try {
    const p = Bun.spawnSync(["sh", `${import.meta.dir}/../../.github/scripts/secrets-scan.sh`, "--installed-only", sha], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 300_000 });
    code = p.exitCode; out = p.stdout.toString().trim(); err = p.stderr.toString().trim();
  } catch (e) { err = `sh couldn't be started: ${(e as Error).message}`; }
  if (code === 3) {
    console.error("SECRET SCAN DID NOT RUN: gitleaks isn't on this machine's PATH, so nothing looked for key-like strings before this push made it public. The cloud's secrets check still scans it after.");
    break;
  }
  if (code === 1 && out)
    refuse(`the secret scan found a key-like string (the value isn't shown):\n${out.split(/\r?\n/).map((l) => `  ${l}`).join("\n")}\nMade up for a test: take it from cain/tests/fake-secrets.ts or tests/fake_secrets.py and rewrite the commit that added it, since a later fix leaves it in the history; don't list it in .gitleaksignore. Real: take it out the same way, and replace it wherever it is used.`);
  if (code !== 0) refuse(`the secret scan couldn't finish, so it isn't a pass: ${err || `it stopped (exit ${code})`}`);
  if (err) console.error(err);
}

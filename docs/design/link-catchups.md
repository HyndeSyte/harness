# Design: the link does the catch-ups

Dec 20, 2026. One document, no code. After each landing, every other waiting pull request needs a
catch-up (RELEASING.md Build step 10) before its Ship card. Today each is a cloud job of 10 to 40
minutes, and landing is serial, so N waiting changes cost about N rounds of catch-ups. Pull request
265 runs them side by side and records the times. This design has Cain's link make most catch-ups
itself, in seconds, and keeps the cloud catch-up for the rest.

## 0. Why the link can

A catch-up is mechanical: merge main; where main stepped the same App, step its version once more
(config.yaml, Dockerfile label) and put the change's own CHANGELOG section, word for word, on top of
main's under the new version. `merge.ts` already computes those exact bytes (`releaseBook`) and judges
a head against them (`onlyMain`) at every Ship card and landing. The link holds the deploy key, which
can write. What it lacks is a GitHub token to refresh the description's `Changelog:` line, which the
`pr` check needs (section 3).

## 1. When the link catches up itself

For a waiting change (made ready in 265's `changes.jsonl`, branch `claude/...` of this repository,
pull request open into main), with R its reviewed head as the review service records it (never read
from the branch or description), H its branch head now, and N main now:

1. Fetch H and N over the deploy key into the link's own refs (`fetch.fsckObjects`, as today).
2. Build: git's own merge of H and N (`merge-tree --write-tree`, pinned as `onlyMain` pins it). Any
   path left in conflict outside the exempt paths (the App's config.yaml, Dockerfile, CHANGELOG.md,
   only where both R and N stepped its version) refuses. The exempt paths get `releaseBook`'s bytes.
   The commit is `commit-tree` with parents H and N, fixed author `HyndeSyte`, a fixed message with
   trailers `Reviewed-head: R` and `Main: N` and no text taken from the branch.
3. Judge it with the same rule the card uses: `onlyMain(R, new head, N)` must answer "yes". Also
   refuse, before pushing, when the merge changes a file the description vouches for by hash or sha
   (the PC worker's guard files; `settings.json`, whose connector-check line names the head).
4. Push `<new>:refs/heads/<branch>` with the deploy key: a plain fast-forward (its first parent is H),
   never forced, never main. If the branch moved meanwhile, git refuses it and section 5 applies.

Anything else (a conflict outside the bookkeeping, a CHANGELOG edited below its own section, a
criss-cross base, a version that isn't one step, Stop on) is not the link's to resolve.

## 2. The review carries over, checked in code

The new head differs from the reviewed head only by main's commits and the computed lines. That is
exactly what the card and landing already accept since Cain 0.19.6: they take a head H' reviewed at R
when `onlyMain(R, H')` says yes, so no new review round and no new rule. The check is mechanical and
done three times from separate fetches: by the link before it pushes, at the Ship card, and at the
landing. Its checks are judged on the new head as for any head; the card waits until they pass.

## 3. The Changelog line, with no new token

The `pr` check (`check_pr.py`, main's copy) requires `Changelog: <App> <version> <hash>`, the hash of
the newest CHANGELOG section, heading included. A same-App catch-up renames the heading, so the hash
changes and the description fails until someone edits it.

Change: the line passes when its hash equals the hash of the newest section **with its heading set to
the version the line names**. The section body must still match word for word; the version in the line
may be the one the change was written under. Every existing line still passes (it names the head's own
version), so nothing open needs a hand edit. A failure still prints the exact current line.

What weakens: the line no longer proves the description was refreshed after a version re-step that
left the section's words unchanged. That re-step is, by Build step 10, the catch-up, which changes
nothing else; any round of fixes that edits the section still forces a refresh, as now. The pull
request's title keeps its old version; nothing Dane sees reads it (the card reads config.yaml at the
head). Rejected: computing the line from the branch with no description line (drops the stale-
description guard entirely); a token the link could use to edit descriptions (a new secret for one
line).

Catch-ups where main stepped only another App change no heading, so they pass the check as it stands
today; the link can make those before this rule lands.

## 4. Security

The link runs as root and the deploy key can write the whole repository, main included. What a crafted
branch can make it push:

- **Where:** only `refs/heads/claude/<name>` of a pull request open into main from this repository; the
  refspec is built in one function that refuses `main`, any `refs/` prefix and anything not matching
  the branch pattern; a test asserts the remote's main is unchanged after every case.
- **What:** one merge commit whose tree is git's merge of H and N plus `releaseBook`'s bytes, judged
  by `onlyMain`. Every byte is from H, from N, a clean three-way merge of the two, or a version string
  and heading the link computed. Nothing new can reach main this way: landing still needs a card,
  his tap and the same checks.
- **Limits:** the diff from H touches only paths main changed since the merge base, plus the exempt
  paths; exempt files are plain 100644 blobs under 1 MB; at most 2,000 changed paths and 20 MB of new
  objects; 60 seconds per git call; one catch-up at a time in the link.
- **Git can't be steered:** a bare copy, no checkout, no hooks (`core.hooksPath=/dev/null`), the
  attributes and config `onlyMain` already pins (a branch's `.gitattributes` merge driver is ignored),
  objects checked on fetch.
- **Audit:** `/data/link/catchups.jsonl` (root's, 0600, appended and synced like the landing record):
  one line before the push (pull request, branch, H, N, R, new head, each exempt path's blob id,
  verdict) and one after (pushed, refused, or failed and why). 265's `changes.jsonl` gets the start and
  end with `by: link`. The commit's trailers show it on GitHub.

The deploy key's use widens from main-only landings to branch pushes. GitHub can't scope a deploy key
to refs, so the code path above is the only bound (question 2).

## 5. Failure never skips a change

Each waiting change ends a landing in exactly one state: caught up by the link, or handed to a cloud
catch-up. Refused, a git or network error, a push refused because the branch moved (unless the
branch now already contains main), and a link-made head whose checks then fail all hand it to the
cloud catch-up at once, in the same relayed line, with the reason; the owner hears of it only through
265's existing failed-catch-up line. The link doesn't retry: the cloud job is the retry, and it starts
from the link's head when that head exists. A start with no end in two hours counts as lost (265's rule)
for either kind.

## 6. How it fits pull request 265

265 stays as it is: its landing trigger, its order (a change at its round cap first, then oldest
ready), its clash reading, its times and its bound of three. On a landing, the link first tries its
own catch-up for each waiting change in that order, one at a time; the "Main moved" line then lists
only the changes it couldn't do, for Cain to start as cloud catch-ups side by side. The side-by-side
cloud catch-up becomes the fallback. `change show` marks which kind ran, so its times measure the
gain. What remains per change is CI on the new head, then the card.

## 7. Build parts

Each is its own pull request under 40k characters of diff, built in parallel; install order 1, 2, 3
(part 3 needs 265 and part 2 on main).

1. **The `pr` check rule** (`check_pr.py`, `tests/test_check_pr.py`, RELEASING.md). Tests: a step-10
   catch-up with the old description passes; an edited section body with the old line fails; a line
   naming a version whose hash doesn't fit fails; every current form of the line passes; the failure
   prints the exact line; the other checks are unchanged.
2. **The link's catch-up** (a new `link/catchup-build.ts`, `releaseBook` exported from `merge.ts`,
   tests with real git against a bare local remote). Tests: a same-App and an other-App catch-up give
   the head `onlyMain` accepts and the files a hand catch-up per step 10 gives; a conflict outside the
   bookkeeping, a CHANGELOG edited below its section, a symlink or mode flip at an exempt path, a
   merge-driver attribute, an oversized file, a guard file changed by the merge, a branch named
   `main` or outside `claude/`, a fork's pull request: each refuses with nothing pushed; a branch
   moved mid-run is refused by git; Stop pushes nothing; the audit line is written before the push.
3. **Wiring into 265** (the landing hook, `keeper.sh change show`, Cain's CLAUDE.md step 7, DOCS).
   Tests through the link rig: a landing with three waiting changes, one link-able, one conflicting,
   one whose push fails, ends with one caught up and two in the relayed line, in order; every waiting
   change ends in exactly one state; a link-made head whose check fails is relayed at once.

Not verified until the first real use: that GitHub runs the checks on a push made with the deploy key
(it should: only the Actions token suppresses runs), and the link's time per catch-up on the Pi.

## Questions for outside reviewers

1. Is it sound for the round line's hash to take the version the line names in place of the
   heading's, or should that version be bound (for example, to a version the branch had before)?
2. Widening the deploy key from main-only to branch pushes: are the refspec guard, the file-list and
   size limits and `onlyMain` enough, or is a separate key or a GitHub ruleset on `claude/` branches
   worth its setup?
3. The link builds the bookkeeping with `releaseBook` and judges it with `onlyMain`, which uses that
   same code, so a bug there is made and accepted alike. Are git's own merge and the separate Python
   `pr` check independent enough, or does the builder need a second, separately written check?

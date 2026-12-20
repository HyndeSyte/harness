# Design: the link does the catch-ups

Dec 20, 2026, revised the same day after review round 1. One document, no code. After each landing,
every other waiting pull request needs a catch-up (RELEASING.md Build step 10) before its Ship card.
Today each is a cloud job of 10 to 40 minutes, and landing is serial, so N waiting changes cost about N
rounds of catch-ups. Pull request 265 runs them side by side and records the times. This design has
Cain's link make most catch-ups itself, in seconds, and keeps the cloud catch-up for the rest.

## 0. Why the link can

A catch-up is mechanical: merge main; where main stepped the same App, step its version once more
(config.yaml, Dockerfile label) and put the change's own CHANGELOG section, word for word, on top of
main's under the new version. `merge.ts` already computes those exact bytes (`releaseBook`) and judges
a head against them (`onlyMain`) at every Ship card and landing. The link holds the deploy key, which
can write. What it lacks is a GitHub token to refresh the description's `Changelog:` line, which the
`pr` check needs (section 3). Because `onlyMain` is built on `releaseBook`, a bug there would be made
and accepted alike, so the bookkeeping gets a second, separately written check (section 2).

## 1. When the link catches up itself

For a waiting change (made ready in 265's `changes.jsonl`, branch `claude/...` of this repository,
pull request open into main), with R its reviewed head as the review service records it (never read
from the branch or description), H its branch head now, and N main now.

Before any git work the link sorts the change:

- **Stop on:** suspended (section 5), never refused and never handed on.
- **Busy:** skipped when 265's record shows a catch-up started with no end that isn't lost yet, or the
  change isn't in the waiting state (made unready or held for a round of fixes). The work in flight
  owns the branch; 265's own rules carry the change on. Logged with the reason.
- **Pins a head:** refused up front, with the reason, when its description carries a line that names a
  head sha (today Cain's connector-check line, `Connector check passed at <sha>`) or it changes Cain's
  managed settings, whose Ship needs that line for the exact head. Any catch-up makes a new head and
  the link can't edit a description, so its push would only leave a stale line behind.

Then, one change at a time, within the budgets of section 4:

1. **Fetch** exactly two refs over the deploy key into the link's bare copy:
   `+refs/heads/claude/<name>:refs/catchup/head` and `+refs/heads/main:refs/catchup/main`, with
   `--no-tags` and objects checked (`fetch.fsckObjects`, as today). H and N are the shas fetched.
2. **Build:** git's own merge of H and N (`merge-tree --write-tree`, pinned as `onlyMain` pins it). Any
   path left in conflict outside the exempt paths (the App's config.yaml, Dockerfile, CHANGELOG.md,
   only where both the change and main stepped its version) refuses. The exempt paths get
   `releaseBook`'s bytes. The commit is `commit-tree` with first parent H and second parent N, author
   and committer `HyndeSyte <HyndeSyte@users.noreply.github.com>`, and exactly this message, with no text
   taken from the branch:

   ```
   Catch up with main

   Reviewed-head: <R>
   Main: <N>
   ```

3. **Verify** with the independent check (section 2). Any finding refuses.
4. **Judge** with the rule the card uses: `onlyMain(R, new head, N)` must answer "yes". Refuse also when
   the merge changes a file the description vouches for by hash (the PC worker's guard files).
5. **Push** (section 4): Stop is read once more; the new commit's first parent must be H; then one push
   with an exact lease on the branch at H. If the branch is anything but H, git refuses it and
   section 5 applies.

Anything else (a conflict outside the bookkeeping, a CHANGELOG edited below its own section, a
criss-cross base, a version that isn't one step) is not the link's to resolve.

## 2. The review carries over, checked in separate code

The new head differs from the reviewed head only by main's commits and the computed lines. That is
exactly what the card and landing already accept since Cain 0.19.6: they take a head H' reviewed at R
when `onlyMain(R, H')` says yes, so no new review round and no new rule. But `onlyMain` at the link, the
card and the landing is one rule run three times, on the same `releaseBook`. Two checks written apart
from it cover the bookkeeping.

**In the link, before every push** (`link/catchup-verify.ts`, written from Build step 10's text, importing
nothing from `merge.ts` but the pinned git runner). With B the merge base of H and N, for each App whose
exempt paths the build wrote, from the blobs at B, H, N and the new head:

- **config.yaml and Dockerfile:** git's own merge of that file (from `merge-tree`, with
  `merge.conflictStyle=merge` pinned) is clean or has exactly one conflict hunk whose two sides are each
  one version line differing only in the version. The new file must equal that merged file with the
  hunk (or the clean version line) replaced by one line carrying the new version. No other byte of
  either file may differ.
- **The version:** one step above N's, the same kind of step (patch, minor, major) as H's above B's, and
  the same in config.yaml, the Dockerfile label and the new CHANGELOG's top heading.
- **CHANGELOG.md:** H's file is B's with exactly one section added on top. The new file is N's, byte for
  byte, with that section inserted directly above N's first heading, its heading line replaced by
  `## <new version>` and every other byte of it unchanged.
- **Everything else:** every path outside the exempt ones has exactly the entry git's merge of H and N
  gives.

**In the `pr` check, on every head** (Python, main's copy, section 3): config.yaml's version, the
Dockerfile's `io.hass.version` label and the newest CHANGELOG heading are one version (today only the
first and last are compared), on top of the existing checks that it is one step above main's and not
taken. And the Changelog line's version is bound to a version the branch really carried.

Its checks are judged on the new head as for any head, and the card waits until they pass (section 6).

## 3. The Changelog line, with no new token

The `pr` check (`check_pr.py`, main's copy) requires `Changelog: <App> <version> <hash>`, the hash of
the newest CHANGELOG section, heading included. A same-App catch-up renames the heading, so the hash
changes and the description fails until someone edits it.

Change: the line passes when it equals the line computed at the head (as today), or when all of these
hold:

- walking the head's first parents back (at most 20 commits), the head and every commit before P are
  link catch-up commits: two parents, the exact message of section 1, its `Main:` trailer equal to its
  second parent; P is the first commit that isn't one;
- the line equals the line computed at P: P's version for that App and P's newest section. So the
  version it names is one the branch carried at the change's own last commit, never one it never had;
- the head's newest section equals P's with only its heading line changed.

Every existing line still passes, so nothing open needs a hand edit. A failure still prints the exact
current line. Version agreement at the head is checked apart from the line (section 2).

What weakens: a commit forged in the link's shape gets the same allowance. It still has to keep the
section's words and name a version a real earlier commit carried, and what it carries is judged by
`onlyMain` at the card and landing, so nothing reaches main this way. Any round of fixes ends the walk at
a commit of its own, so it still forces a refresh. The pull request's title keeps its old version;
nothing Dane sees reads it (the card reads config.yaml at the head). Rejected: computing the line with
no description line (drops the stale-description guard); a token the link could use to edit
descriptions (a new secret for one line).

Catch-ups where main stepped only another App change no heading, so they pass the check as it stands
today; the link can make those before this rule lands.

## 4. Security

The link runs as root and the deploy key can write the whole repository, main included. The catch-up
commit has N as a parent, so a push of it to main would be a plain fast-forward: a wrong destination
needs no force. A GitHub ruleset can't tell this use of the key from the landing's (bypass is by actor
kind), and a second deploy key would get the same bypass, so the code path is the only bound. It is
made of separate layers:

- **Where:** the destination is built in one function as the literal `refs/heads/claude/` plus a name
  matching `^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$`, with no `..`, no `.lock` ending, no part starting
  with a dot and at most 100 characters; never a ref taken whole from anywhere. Just before spawning
  git, a second check written separately reads the final argument list: exactly one refspec, its
  destination under `refs/heads/claude/` and not main.
- **How:** `git push --porcelain --atomic --no-follow-tags --no-verify
  --force-with-lease=refs/heads/claude/<name>:<H> git@github.com:<repo>.git <new>:refs/heads/claude/<name>`.
  The push names the URL, never a remote, so no `remote.*.push` or mirror setting can add refs. The
  lease takes the push only if the branch is exactly H: advanced, rewound, deleted or replaced, it is
  refused. The porcelain answer must list exactly one ref, the destination; anything else stops all
  link catch-ups and is relayed.
- **Main tripwire:** after every push, main on GitHub (`ls-remote`) must equal the newest main in the
  link's landing record or a main it has since fetched; if main moved with no landing, link catch-ups
  are suspended and Cain's relayed line says so.
- **What:** one merge commit whose tree is git's merge of H and N plus the bookkeeping, checked by the
  independent check and judged by `onlyMain`. Every byte is from H, from N, a clean three-way merge of
  the two, or a version string and heading the link computed. Landing still needs a card, his tap and
  the same checks.
- **Budgets:** each git call 60 seconds and at most 1 GiB of memory (`prlimit --as`, util-linux in the
  image); a fetch may add at most 200 MB to the bare copy (measured with `count-objects -v`; over it,
  the catch-up refs are dropped, the copy pruned and the change refused); the diff from H at most 2,000
  paths and 20 MB of new objects; exempt files plain 100644 blobs under 1 MB; no work while `/data` has
  under 2 GB free; temporary files in one folder, emptied after each catch-up; one catch-up at a time;
  5 minutes of link work per landing. When the landing's budget is spent, the changes not yet tried go
  to the cloud, in order, in the same relayed line.
- **Git can't be steered:** a bare copy, no checkout, no hooks (`core.hooksPath=/dev/null`), system and
  global config off and the copy's own config written only by the link, the attributes `onlyMain`
  already pins (a branch's `.gitattributes` merge driver is ignored), objects checked on fetch, no tag
  following on fetch or push.
- **Audit:** `/data/link/catchups.jsonl` (root's, 0600, appended and synced like the landing record):
  a line before the push (pull request, branch, H, N, R, new head, each exempt path's blob id, the
  verify and `onlyMain` verdicts, the lease) and lines for each later state (section 5). 265's
  `changes.jsonl` gets the start and end with `by: link`. The commit's trailers show it on GitHub.

Tests against a real bare remote assert, after every case, that every remote ref but the destination
is unchanged.

## 5. Every change ends in exactly one state

A landing pass leaves each waiting change in exactly one of:

- **Skipped, busy** (section 1): left to the work in flight.
- **Suspended, Stop:** Stop is read at the start, right before each push, and right before each relay of
  a cloud start. While it is on, nothing is built further, pushed or relayed; the change keeps its place.
  When Stop clears, the link runs the pass again for suspended changes, in 265's order, as if main had
  just moved. A Stop that comes on after a push leaves the push standing; the check watch (section 6)
  keeps reading but relays nothing until Stop clears.
- **Pending checks:** pushed; section 6 ends it as caught up or handed to the cloud.
- **Handed to the cloud catch-up**, at once, in the same relayed line, with the reason: refused (up
  front or in the build), the budget spent, a git or network error, a push refused by the lease (unless
  the branch now already contains N), or a pending head that didn't pass. The link writes its own end
  (failed, with why) in `changes.jsonl` first, so 265's start takes the cloud one. The link doesn't
  retry: the cloud job is the retry.

Where the cloud job starts: with nothing pushed, from the branch as it is. After a link head that didn't
pass, from H: the link first puts the branch back to H with a lease of exactly its own head (the new
value is that head's first parent, and the head is the one in its audit), so a link bug is never the
base the cloud job builds on. That is the one push here that isn't a fast-forward, and it can only take
off the link's own commit. If the branch has moved, the lease refuses, the change is left to whoever
moved it, and the line says so.

A start with no end in two hours counts as lost (265's rule) for either kind, as a backstop.

## 6. Pending checks are a state

After a push, `catchups.jsonl` gets a `pending` line (pull request, branch, pushed sha L, H, N, push
time), and 265's start stays open. The link reads the required checks on L the way the landing reads
them (`judgeChecks`: pytest, bun, pr, and pcjobs-windows while tests.yml names it):

- every required check's latest run on L passed: caught up; 265's end ok. The card follows as for any
  head.
- any failed or cancelled: handed to the cloud at once, from H.
- **missing:** a required check with no run on L 10 minutes after the push: handed to the cloud, from H.
- **overdue:** not all passed 30 minutes after the push: handed to the cloud, from H.
- the branch moved off L: someone else is working on it; the state ends "moved", nothing is handed on,
  and the card's `onlyMain` judges whatever head it finds.

It is reconciled at every link start (each pending line with no end is read at once) and on a timer
every 2 minutes while any is open. Deadlines run from the recorded push time, so a restart never extends
them. A hand-off is written before it is relayed; one written but not relayed is relayed at the next
start, and 265's start refuses a second catch-up while one runs, so a repeat starts nothing new.

**Unverified:** that GitHub runs the `pull_request` and `pull_request_target` workflows on a push made
with the deploy key. Its documents say only pushes with the Actions token skip runs, but nothing here
proves it. The first build proves it before anything depends on it: part 3 ships a one-shot probe Cain
runs on the Pi, which makes a link catch-up of a scratch draft pull request (docs only, closed after)
and reads whether pytest, bun and pr ran on the pushed sha. Part 4 is installed only after it sees all
three. Until then the missing rule bounds the cost of being wrong to 10 minutes per change.

## 7. How it fits pull request 265

265 stays as it is: its landing trigger, its order (a change at its round cap first, then oldest
ready), its clash reading, its times and its bound of three. On a landing, the link first tries its
own catch-up for each waiting change in that order, one at a time, within the landing's budget; the
"Main moved" line then lists only the changes it couldn't do, for Cain to start as cloud catch-ups side
by side, and later hand-offs from pending checks come in their own relayed line. The side-by-side cloud
catch-up becomes the fallback. `change show` marks which kind ran and each state, so its times measure
the gain. What remains per change is CI on the new head, then the card.

## 8. Build parts

Four pull requests, each under 40k characters of diff, built in parallel. Install order 1, 2, 3, the
probe (section 6), then 4, which needs 265 on main. Part 1 can be built before 2 because the commit
message it recognises is fixed here.

1. **The `pr` check** (`check_pr.py`, `tests/test_check_pr.py`, RELEASING.md; about 15k). The bound
   Changelog rule and the version agreement of section 2. Tests: a link catch-up with the old line
   passes; two link catch-ups in a row pass; an edited section body fails; a line naming a version no
   earlier commit carried fails; a fix round after a catch-up needs the new line; a message of the
   wrong shape or a `Main:` trailer that isn't the second parent gets no allowance; a Dockerfile label
   that differs fails; every current line passes; the failure prints the exact line.
2. **Build and verify** (`link/catchup-build.ts`, `link/catchup-verify.ts`, `releaseBook` exported from
   `merge.ts`, tests with real git; about 35k). Tests: a same-App and an other-App catch-up give the
   head `onlyMain` accepts and the files a hand catch-up per step 10 gives; the verifier refuses
   deliberately corrupted builder output (a config field changed besides the version, a config line
   dropped, no step, the wrong kind of step, a Dockerfile label that differs, main's CHANGELOG altered,
   the change's section reworded or misplaced, a path outside the exempt ones changed); a conflict
   outside the bookkeeping, a CHANGELOG edited below its section, a symlink or mode flip at an exempt
   path, a merge-driver attribute, an oversized file and a guard file changed by the merge each refuse.
3. **Push and guards** (`link/catchup-push.ts`, the audit file, budgets, Stop, the up-front sorting,
   the probe; tests against a bare local remote; about 35k). Tests: the lease refuses a branch that
   advanced, was rewound to an ancestor of H, was deleted, or was replaced, with nothing pushed; a
   first parent other than H refuses; a branch named `main`, outside `claude/`, with `..` or a ref
   prefix refuses before git runs; the argument check refuses a second refspec; a tag in the copy is
   never pushed; every other remote ref is unchanged after each case; Stop before the push or before a
   relay pushes and relays nothing, and clearing it runs the pass again; an oversized fetch and a queue
   of slow merges spend their budgets and the rest go to the cloud in order; a busy change is skipped
   and a pinned one refused up front; the rewind to H works on the link's own head and is refused once
   the branch moved; the audit line is written before the push.
4. **Pending checks and wiring into 265** (the check watch, the landing hook, `keeper.sh change show`,
   Cain's CLAUDE.md step 7, DOCS; tests through the link rig; about 30k). Tests: a landing with three
   waiting changes, one link-able, one conflicting, one whose push fails, ends with one pending and two
   in the relayed line, in order; a pending head whose checks pass ends caught up; failed, cancelled,
   missing and overdue checks each hand off from H once; a restart mid-wait reconciles without
   extending the deadline and without a second relay; a push that produces no check runs is handed off
   after 10 minutes; every waiting change ends in exactly one state.

Not verified until first use: the deploy-key check runs (the probe settles them before part 4), and the
link's time per catch-up on the Pi.

## Review round 1

One outside round, three seats, all "approve with changes". Where each adopted point is answered:

- Push with a lease, first parent H, tests for advance, rewind, deletion, replacement: section 4 (How),
  section 1 step 5, part 3.
- Stop as a distinct suspended state, re-read before push and before any cloud relay: section 5, part 3.
- Pending checks as a state, reconciled after restart and on a timer; deploy-key checks unverified and
  how the first build proves it: section 6, parts 3 and 4.
- An independent check of the bookkeeping and the Changelog line's version bound: sections 2 and 3,
  parts 1 and 2.
- The refspec as the only bound (literal prefix, strict name, fixed remote, no tags, controlled
  config, other refs unchanged): section 4 (Where, How, Git can't be steered), part 3.
- Budgets on fetch and merge work, storage and time per landing: section 4 (Budgets), part 3.
- A description that pins a head is refused up front: section 1, part 3.
- A busy change is skipped; a cloud fallback after a failed link head starts from H: sections 1 and 5,
  parts 3 and 4.

The three questions put to the reviewers are settled: the line's version is bound (section 3); no
ruleset or second key, the code path is the bound with separate layers (section 4); the builder gets a
second, separately written check (section 2).

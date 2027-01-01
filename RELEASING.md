# Building and releasing

For any session that changes this repo, including the cloud build and ship sessions
Cain starts. Three Home Assistant Apps live here:

- `harness/` is the calendar specialist (Python). Slug `0fcc2575_harness`.
- `cain/` is Cain, Dane's chief of staff (bash and Bun/TypeScript). Slug `0fcc2575_cain`.
- `keeper/` is the keeper of installs (Bun/TypeScript): it tells Dane when a new Harness version doesn't come
  up working, and can roll back a watched App's registered install (none today; `keeper/DOCS.md`). Slug `0fcc2575_keeper`. Its tests:
  `bun test keeper/tests`.

Home Assistant offers an update when `version` in an App's `config.yaml` changes on
`main`. So `main` is what gets installed: nothing reaches it without passing CI and
without Dane's go.

`main` changes only on Dane's Ship tap. Two GitHub rulesets (below) lock it so that
only Cain's link can update it, with a deploy key only the link holds, and the link
does that only for the pull request and head commit his Ship card was for, once its
branch is up to date with `main` and these checks passed on it:

- `pytest`: the Python tests.
- `bun`: Cain's tests.
- `pr` (`.github/scripts/check_pr.py`, run from `main`'s copy by `pull_request_target`,
  so a pull request can't change the check it is judged by; it only reads the pull
  request with git and never runs its files):
  - the branch is up to date with `main` as it is when the check runs;
  - the description, read live from GitHub, follows `.github/pull_request_template.md`,
    and is for this round: for each App that goes up a version it carries the line
    `Changelog: <App> <version> <hash>` (the first 12 hex digits of the SHA-256 of that
    App's newest CHANGELOG section), so a description left from an earlier round of fixes
    fails until it is refreshed; the failure prints the line to add;
  - each App whose shipped files changed (anything in its folder but `tests/` and
    `tools/`, a move in or out counting at both ends) goes up exactly one version step
    from `main`, with a matching section at the top of its `CHANGELOG.md`. An App that
    didn't change keeps `main`'s version. A change to `repository.yaml` needs at least
    one App bumped. A `config.yaml` whose `version` is missing, duplicated, unparseable
    or not a quoted `X.Y.Z` fails, on `main` or the branch;
  - a pull request that adds a change note is judged in the note form instead of by the
    up-to-date, round-line and version-step rules above ("Change notes" below);
  - when the pull request changes the PC worker's guard (its hook `worker.ts`, the pinned
    session settings or the pinned Public Suffix List): the hook's `POLICY_VERSION` steps
    above `main`'s (so a rebase over another pull request that touched the guard bumps it
    again), every hook timeout in the pinned settings equals the hook's `HOOK_TIMEOUT_S`,
    and the description carries `Hook policy version: <N>` and the guard-surface hash line
    of each of those three files at the head (`cain/tools/guard-surface.sh` prints them). A
    new policy version needs a new probe and confirmation on the PC. The probe steps that
    gate it are listed in `cain/docs/pc-jobs.md`; since the twentieth round its `hook_timing`
    step needs a cold first sample (taken within 5 minutes of a Restart of the PC, not a Shut
    down, which Windows Fast Startup doesn't count; `cold_sample_missing` otherwise, printing
    the uptime measured), its `structured_address` step records each reading tool's
    address-named key paths (extra paths refuse as a schema mismatch needing a policy
    change; the refusal lists them grouped by tool, the failing tool marked, and the probe
    prints the same hint at its end), and its result names the Claude in Chrome id and loaded
    version and Chrome's version (chrome.exe's file version, or the Last Version file as a
    named fallback, the source recorded) that every run then checks before and after its
    session, comparing versions by their numbers (a source difference with an equal version
    is only a note; any version change fails the run and writes the hold), and an
    auto-update needs a new probe: a version hold clears only on validated probe evidence
    (the confirmation's hash of the probe evidence, checked against the evidence file, a probe
    run after the hold, of the versions loaded now);
  - the `pytest`, `bun` and `pr` jobs keep their names, with no paths or branches
    filters and no `if` or `continue-on-error`, and no other workflow reuses the names;
    the same holds for `pcjobs-windows` (the PC worker's tests on Windows) while
    `tests.yml` defines it, and (Cain 0.13.0) for `secrets`, the secret scan, which must
    always be there. The pr check only keeps it there and reporting; refusing a merge while it
    is red needs `secrets` added to the "Checks and history" ruleset's required checks, which
    takes admin rights (Dane, once). `audit` stays optional for one week, until Nov 25, 2026,
    since it rests on network lookups: it becomes required (in the pr check's list and the
    ruleset) once a week of its runs shows no network failures. The `secrets` scan honours a
    baseline, `.gitleaksignore` at the repository's root (one finding's fingerprint a line, each
    under a `#` line with its reason), triaged from the first full-history run (a real secret is
    revoked and replaced, never listed). Since Dec 28 both scans' `Baseline` step
    (`.github/scripts/baseline_check.py`) holds it to the history: a scan with no baseline over the
    head's whole history must find exactly its entries (a stale entry or an unlisted finding fails),
    each entry's commit is behind the head and holds its file, and each reason is at least 20
    characters ending with `[line:<12 hex>]`, the flagged line's hash at that commit
    (`baseline_check.py --line-hash <commit> <file> <line> [<end line>]` prints it; a finding over
    several lines is hashed over all of them). A fingerprint seen more than once in one scan fails
    unless its reason states `[count:<N>]` before the tag. Since Dec 29 the step also scans the
    history with gitleaks' allow markers ignored: every value only a marker hides must match an entry
    of `.gitleaks-markers` (`<file>:<rule>:<line hash>` under a reason line), so a marked line whose
    value changes or gains a second value fails until its entry is updated, and at its own commit it
    must sit in a tests folder, never under `rootfs/`, with `TESTONLY` on the line. The scan's JSON
    report must agree with its exit status. The check proves the baseline and the inventory match the
    history; it does not prove a value is fake. A person reviews every new or changed baseline or
    inventory entry (the line at its commit, the reason) before it lands. No path is exempt from the
    scan, docs/ included.

    A stale entry after a rebase (the rebase rewrote the commit a baseline entry names, or a
    conflict changed a marked line): run `python3 .github/scripts/baseline_check.py --gitleaks
    <gitleaks 8.28.0>`, which names each stale entry and each finding not listed; look at each such
    line at its new commit (`git show <commit>:<file>`) and confirm it is the same made-up value;
    rewrite the entry (the fingerprint as the check prints it, or the inventory's hash) with a fresh
    tag from `--line-hash`, keeping its reason; drop an entry only when the check calls it stale and
    nothing it excused is left; run the check again until it is clean; and say in the pull request
    which entries changed, so they are reviewed like new ones. `tests.yml` has no push trigger (each pull request push runs it
    once); `.github/workflows/secrets-main.yml` (job `main-history`, not required) runs the same
    pinned, hash-checked scan over `main`'s whole history on each push to `main`, or by hand.

A newer push to a pull request ends the older push's `tests` jobs, all but two: `pcjobs-windows`
(a cancelled one refuses its commit for good, below) and `secrets` (a commit a force push replaced
is scanned only by its own run) always finish. The groups are on the jobs, one per job and pull
request, never on the workflow; `check_pr.py` refuses one that could end those two. An ended check
never counts as passed. When a branch goes back to an earlier commit, that commit's checks run
again and the newest run of `pytest` and `bun` counts. If the newest one on the head was itself
ended (two runs started at once), re-run that job. Never cancel a `tests` run by hand: that ends
its Windows job too.

`pcjobs-windows` is not a required check in the rulesets (making it one needs the
repository's rulesets, which take admin rights no session has). The link enforces it
instead: when the head's `tests.yml` names it, or a run of it exists on the head, a Ship
card is refused, and a landing refused or held, unless every run of it GitHub lists for
that exact head commit passed, in whatever order ("CI is still running pcjobs-windows on
it" waits; a failed, cancelled or skipped attempt refuses even beside a green re-run, so a
flaky Windows run needs a new commit; a run for another commit doesn't count, and none at
all refuses; GitHub not answering holds). It reads every run and every attempt: the head's
check runs of that name with every attempt listed, and GitHub Actions' workflow runs for the
head with each attempt's jobs, each listing followed page by page until it is whole; a page
that fails or a listing that isn't whole holds, and so does a refused page from GitHub (HTTP
403 or 429), whatever it holds: named a rate limit only on a 429, or a 403 with
`x-ratelimit-remaining: 0`, a `Retry-After` header or a body that says secondary rate limit,
and otherwise a permission failure naming the endpoint. `/opt/cain/keeper.sh ship-gate <full head
sha>` on the Pi reads that gate for a head without acting and prints what it would decide and
why, the workflow file it read and every attempt it saw (`--watch` keeps watching a fresh
head until its Windows run is done: the PC probe's `ship_gate` step, started before that head
is pushed so it sees the Windows run pending; `--pr <number> --head <full sha> --watch`
instead takes the exact commit about to be pushed, waits until the pull request's head equals
it, accepts only that sha and fails by name (`other_head`, `head_moved`) if a different head
appears or the head moves away; it honours GitHub's Retry-After and rate-limit reset before
its next reading, each wait capped at 15 minutes and the whole watch at 2 hours (an
unreadable header counts as the cap); every acceptance is kept by sha in
`/data/work/ship-gate-<sha>.json`, a Ship card for any other head of that pull request is
refused while it stands, naming the accepted sha, and after a rebase
`keeper.sh ship-gate --supersede <accepted sha>` records that the acceptance is replaced,
only once the pull request's head differs from it; a pull request has one live acceptance at
a time, and a watch refuses to accept while another stands, `live_acceptance`, checked and
kept under the pull request's own lock file so two watches finishing together keep one; a
stale lock is taken over only by a rename followed by the exclusive create again, so exactly
one contender proceeds, and a lock that can't be read fails the watch as `lock_unavailable`;
the lock's time is refreshed at the check and before the write, the holder re-reads the lock
and requires its own token just before it writes the acceptance and again after, taking the
acceptance back if it lost the lock meanwhile, and a second write for the same sha is a no-op;
twenty-fifth round: every acceptance records the lock's generation, each takeover moves the
generation on, and the Ship card counts an acceptance only under the current one, so a holder
taken over can't leave a live acceptance by writing late; the sha-bound check runs before and
after the write, a superseded sha is refused, never accepted again, and an acceptance must be
the pull request's head as GitHub has it, at the watch's checks and again when the card reads it;
twenty-sixth round: the generation never resets, a missing or unreadable generation file is
fail-closed, and the card refuses an unreadable gate state by name; twenty-seventh round: the
watch's whole critical section has one deadline, records carry a format version, the recovery
takes the lock, and one garbled record blocks only its own pull request).
Run it once on a head
with a failed-then-green Windows re-run before relying on the gate: it must say `refuse`.

Upgrading the gate's lock (0.12.0, twenty-fourth round). A lock file left by an earlier
version of the watch (`/data/work/ship-gate-pr-<number>.lock`, empty or with no holder
token) is taken over by the next watch once it is more than a minute old, through the same
rename and exclusive create, with a loud line in the watch's output. One that looks current
(under a minute old) or whose content doesn't parse still counts as held: the watch fails
`lock_unavailable`, and its notice names the exact path and the command that removes it
(`rm -f /data/work/ship-gate-pr-<number>.lock`). Run that on the Pi only when no watch of
that pull request is running, then watch again.

Generations (0.12.0, twenty-fifth round). Beside each pull request's lock the watch keeps its
generation (`/data/work/ship-gate-pr-<number>.gen`). A takeover of a stale lock, a legacy one
included, moves it on and says so in the watch's output, with the lock's age in words: the
acceptances kept before it no longer count, so run the watch again for the pull request's head.
A generation file that can't be read fails the watch as `lock_unavailable`.

Generations never reset (0.12.0, twenty-sixth round). A new generation file starts at 1, and a
record with no generation (or 0) never counts, so acceptances from before this round are void:
run the watch once after installing. A generation file that is missing while any lock or record
of that pull request carries a generation, or can't be read, is fail-closed: no acceptance
counts, a watch fails `lock_unavailable`, and a Ship card is refused as "the Ship gate's state is
unknown" (so is one whose kept records can't be read). Never delete the file. The recovery, on
the Pi once no watch of that pull request is running:
`/opt/cain/keeper.sh ship-gate --recover-generation <number>`, which rewrites the file whole with
a number above every generation in it and in the pull request's locks and records (it refuses
while the lock looks current); then watch the current head again. The head read at the
acceptance uses a GitHub token only when the environment hands one in (`SHIP_GATE_GITHUB_TOKEN`;
the link has none of its own), retries a rate-limited read briefly, and names a rate limit apart
from a head that moved.

Records, the deadline and the recovery (0.12.0, twenty-seventh round). Every record a watch keeps
now carries a record format (`"format": 27`), and a record without it never counts, whatever
generation it carries: acceptances kept before this round are void, so run the watch once after
installing. The watch's work under the lock has one deadline (10 seconds from taking the lock):
both reads of the pull request's head take their time and any rate-limit wait from what is left
of it, and the lock, its generation and the time are checked again just before the acceptance is
written; past the deadline nothing is accepted (`lock_unavailable`, saying the watch ran past its
bound), and an acceptance already written is taken back. A live watch normally lets go of the lock within 11 seconds, under a quarter
of the minute after which a lock counts as stale (not a hard bound: see the twenty-eighth round below). The generation
recovery (`--recover-generation <number>`, optionally `--floor <number>`) now takes the gate lock
itself, the same way a watch does, writes above every generation it finds (a stale lock it took
over included), checks nothing ended above what it wrote, and lets go; it refuses while a watch
runs. A record that can't be read or doesn't parse blocks only its own pull request (or every
one, when its text names none), and the refusal names it with the command that sets it aside:
`/opt/cain/keeper.sh ship-gate --quarantine <sha>`, recorded in
`/data/work/ship-gate-quarantine.jsonl`. The only full reset of a pull request's gate is deleting
all of its gate files at once (its lock, its `.gen` file and every `ship-gate-<sha>.json` naming
it), and only while no watch of it runs. Every GitHub read the gate makes goes through one
wrapper; a supersede stopped by GitHub's rate limit is kept as owed on its record and says so.

The bound and the quarantine (0.12.0, twenty-eighth round). The 10 second deadline bounds the
acceptance window, not lock holding: nothing is accepted past it, a live watch normally lets go
within 11 seconds, but its file reads and writes can't be interrupted, so under a disk stall the
holding is unbounded, fenced by the token and the generation (a holder taken over writes nothing
that counts). The deadline is checked before each record is parsed and each live check. The watch
refuses to start with curl older than 7.32 and kills a curl that runs over its limit itself. The
quarantine takes the gate lock (it refuses while a watch runs), renames before it logs, and takes
`--pr <number>` for a record that names no pull request; a lock file that doesn't parse is set
aside with `/opt/cain/keeper.sh ship-gate --quarantine-lock <number>`. A Ship card is refused while
an acceptance's supersede is owed. Without a token page reads are never retried and refusals say
how many reads are left; a fine-grained read-only token in `SHIP_GATE_GITHUB_TOKEN` is the
recommended default.

Takeovers, the quarantine's put-back and the curl rule (0.12.0, twenty-ninth round). Every takeover
of a stale lock moves the generation on before it acts: a watch's, the generation recovery's, and
both quarantines' (the lock quarantine's moving of the pull request's own lock aside included), so a
holder stalled past the stale bound that writes after the takeover leaves nothing that counts. A
quarantine never deletes what it moved: a put-back that fails leaves the file under its quarantine
name, logged with its generations and the failure (`put_back_failed`), and prints the restore command
(`mv -n <quarantined file> <record path>`, run once no watch runs). A missing record is a refusal, not
"no gate": the Ship card is refused while a quarantine or recovery holds the lock, or while a
quarantined record isn't in the log. An owed supersede run again while the head is still the sha
being replaced clears its mark under the lock ("no longer owed: head unchanged"). curl's version
check and child kill are in the one request wrapper, so every gate read has them; the dry run, the
watch and the supersede refuse to start below curl 7.32, and a read that fails on the Pi's side is
named as that. After the fenced write the deadline is checked again at once.

The follow-ups (0.12.2). The watch checks its deadline before it publishes an acceptance, as well as
after. The Ship card reads the pull request's head through the gate's own curl wrapper, and a read
stopped at its time limit refuses it as "the Ship gate's state is unknown". An unreadable quarantine
log refuses the card naming the log, with no restore command. A quarantined record carries its pull
request in its name; one whose name names none (from 0.12.0) blocks every card until
`/opt/cain/keeper.sh ship-gate --set-aside <file> --pr <number>` moves it into
`/data/work/ship-gate-set-aside/` and logs it (never a delete). An owed supersede re-reads the head
under the lock before clearing its mark. The lock quarantine takes the lock in recovery mode and moves
the generation on. `SHIP_GATE_GITHUB_TOKEN` is the recommended default for every gate read.

Owner's ship checklist, for the gate: rerun the watch after any takeover (the watch's output
says when one happened, and since the twenty-ninth round a quarantine's or recovery's takeover
counts too), after a generation recovery, after a quarantine (of a record or a lock file), after
restoring a quarantined record with its `mv -n` command, and once after installing this round. Never
delete a `.quarantined-` file: restore it or leave it.

  Run it before pushing (needs PyYAML):
  `python .github/scripts/check_pr.py --base origin/main --head HEAD --body-file <your description>`.

The rulesets on `main`, as set up:

- **Only Cain's link updates it** (ruleset 27164827): "Restrict updates" (only its
  bypass list may update `main`) and "Require a pull request before merging". Bypass
  list: deploy keys, always. The repository has exactly one deploy key with write
  access: the link's.
- **Checks and history** (no bypass list, so it binds the link's key too): required
  checks `pytest`, `bun` and `pr`, each pinned to the GitHub Actions app as its source,
  with "Require branches to be up to date before merging" on; block force pushes and
  deletions.

So GitHub refuses every other update of `main`, pull request merges included: Dane's
own account, laptop sessions, cloud jobs and Cain. Changing a ruleset or adding a
deploy key takes admin rights on the repository, which cloud jobs don't have (the Claude
GitHub app they use has administration read only).

A review of an earlier head (Cain 0.19.6). A Ship card names the head it is for, and its review must
be of that head, with one exception: the review of the pull request's newest reviewed head R (as the
review service recorded it against that exact sha) stands for a head H that differs from R by merges of
`main` and the release bookkeeping they need, and nothing else. The only edits allowed besides merging
`main` are that bookkeeping: for each App whose version both R and the newest `main` H merged changed
(two changes to the same App, this one landing second), its version stepped to exactly one step above
`main`'s, the same kind of step R took (patch, minor or major), on the one `version:` line of
`<app>/config.yaml` and the one `io.hass.version` label line of `<app>/Dockerfile` (only the version
token changes), and `<app>/CHANGELOG.md` with R's own section, word for word, moved on top of `main`'s
newer sections and its heading renamed to the new version. The link checks it with git (`merge.ts`
`onlyMain`), on the card and again from its own fetch before the landing's push, which then goes only
from the `main` it judged. It fails closed: only an explicit yes lets the review stand, and any git
error, timeout, missing commit, shallow copy or answer in an unexpected shape refuses. What it checks
(round 1 of its own review made each exact):
- R is an ancestor of H and on H's first-parent line within 50 commits; each commit between is a merge
  with exactly two parents, its second on `main`, or a one-parent commit. Or R was joined in from the side
  (Cain 0.35.43): then every commit that neither R nor `main` has, at most 50, is a merge of two parents, each on
  `main`, in R's history, or another such merge, and R isn't in `main` yet. One newest `main` holds every other one
  merged and the one R came from. Each such merge is held to the rules below, and its exempt files are all git's own
  merge, or byte for byte what is asked of H below, for the part of R and the `main` that merge holds. H is still
  held to a fresh merge of R with that newest `main`. A step added after the review isn't taken in this shape.
- The messages and authors of the merges and commits made after the review are not checked, in either shape.
- Every three-way merge uses the one base `git merge-base --all` gives; a criss-cross refuses.
- The exempt paths come from the base, R and that `main` only (never from H): for each App above,
  exactly `<app>/config.yaml`, `<app>/Dockerfile` and `<app>/CHANGELOG.md`, and for Harness its
  `__init__.py` (its `__version__` line alone may differ). Any conflict
  `git merge-tree` reports elsewhere (contents, rename/delete, modify/delete, mode, binary) refuses, on
  every merge of the chain and on R merged with `main`.
- Whole tree entries (mode, type, object) are compared: every other path in each merge equals git's own
  merge of its parents, in each one-parent commit its parent's, and in H git's merge of R with `main`.
  Each exempt path is a regular 100644 file holding exactly the computed bytes; a mode flip, symlink,
  gitlink, rename or git's conflict markers there refuses.
- Every git call runs with attributes from the empty tree and config pinned, so no `.gitattributes`
  (a `merge=union` driver, say) or config can steer the result.
A step added after the review. The step normally goes in before the last review (Build step 3). When R has
none for an App (Cain or Harness, no other) whose shipped files it changes, H may still carry one, for one
App only, and only this: that App's version exactly one patch step above the newest `main` H merged (R's
own `main` when it merged none), the same on its Dockerfile's label, and one new section headed with it on
top of that `main`'s `CHANGELOG.md`, every byte below unchanged. It may sit in its own commit or in the merge, and a later `main`
asks for a new number the same way. Each commit on the way holds the step's files to the same rules, its number
(and its section's heading) only R's, the `main` merged by then, one patch step above it, or H's. Harness says its number once more, on the one line `__version__ = "X"` of
`harness/app/harness/__init__.py`: that line is held to the same number, here and when a reviewed step is
renumbered, and any other change to that file refuses. Every other file is held to the rules above; the
refusal names the file. A merge of a `main` the reviewed head already has refuses beside a step. No review read the section, so it must be one to 8 lines, each `- ` and plain words:
unaccented letters, digits, spaces and `.,;:!?'"()/%+$-`, no link, web address, file name, path (a slash at a word's start, after one, or between two, but for and/or,
yes/no, on/off, n/a, w/o and digits/digits like 24/7) or `:emoji:`, at most
1000 characters. Those are rules of form: ordinary words pass, other words about a review among them, and only a sentence that
reads as a review's verdict ("Reviewed:", "Gemini approved this") is refused for what it says. The Ship card shows the section whole, word
for word, as a quotation with the mark on every line, between a heading of the card's own (the App's own words
about itself, added after the review, checked by no reviewer) and a line that ends it; if it can't, there is no card. Only a clean review may be followed by a step: every reviewer approved, OpenAI and
Gemini both among them, neither stood in for by Claude (so one that failed and left no line refuses it too), and
the same for every review on record of that head, at least one of them still there at the tap; never a cut check.
Reviews that can't be read at the tap leave it waiting to try again; an unclean one or a cut check refuses it. The record keeps no trace of a review that
ended incomplete, or of one over 30 days old, so the link can't refuse for those. Two Apps that both lack one
need a review, also when the head steps only one of them.
A head H already in `main` (it landed but never installed, so its card is shown again, Cain 0.20.2)
is judged the same way against the `main` it landed on, never against `main` now or its history (a
fast-forward can put a side branch on `main`'s first-parent line and hide a real merge of `main`): the
link keeps, at each landing and before it changes `main`, the head and the `main` tip it lands on, in
its own record (`/data/link/landings.jsonl`, root's), and nothing lands if that can't be kept. A head in
`main` with no record (landed before 0.20.2) is refused by name: only a fresh review of it can card it
again.
Everything else holds for H itself: its checks, `main` an ancestor of it, his tap for it. The card adds
one line saying the review was of an earlier head and this head only adds main. So after one change
lands, the others at their last review round are caught up (Build step 10) and can still ship.

A pull request that changes `.github/workflows/tests.yml` changes what its own `pytest`
and `bun` run, and the Claude GitHub app can write workflow files: read workflow diffs
before Ship. A Ship card says when a change touches GitHub's workflows.

## Change notes

The form that will replace the version step (Build step 3) once the link lands changes through its
lane; the design is `docs/design/build-and-ship.md`, section 3. **It is off: build in today's form.**
`check_pr.py` refuses any head that touches `changes/` while its `NOTE_FORM_ON` is `False`; the pull
request that switches the lane on sets it to `True`.

A pull request in the note form adds `changes/<app>/<branch-slug>.md` for each App whose shipped files
it changes (the name: lower-case letters, digits, dots and dashes, not a name `main` has), and leaves
the App's `version:` line and `CHANGELOG.md` alone. The file:

```
bump: patch
- What he will notice, in plain words.
```

The first line is `bump: patch`, `minor` or `major`. The rest is the CHANGELOG text: UTF-8, LF line
ends, no em dash, no line starting with `#`, the whole file at most 1,500 characters (code points).
Such a head is compared with its merge base with `main`, so it may fall behind `main`. A head that is
a stamp commit (message exactly `Stamp versions from change notes`, a blank line,
`Reviewed-head: <40 hex>`, `Main: <40 hex>`) must be its parent's tree plus exactly the stamp, for
`main` as it is now.

The stamp, for each App with notes: the version goes up once by the largest `bump`, on the one
`version: "<old>"` line of `config.yaml` (no other line of it may mention `version`, and the stamped
file must parse to the new version);
`CHANGELOG.md` gets, right before its first `## ` line, `## <new>`, a blank line, the notes' texts in
file name order, and a blank line; the notes are deleted. Whatever it can't do exactly, it refuses.
`check_pr.py`'s `stamp` and the link's copy must give the same bytes: both are tested against
`tests/fixtures/stamp-vectors.json`.

The link's copy (`cain/rootfs/opt/cain/link/release.ts`, Cain 0.35.2) is in and nothing calls it yet.
`onlyMain` (`link/merge.ts`) judges a stamped head only for a caller that asks, never because of its commit
message. A Ship tap refuses a head that still carries change notes, or that is a stamp commit. In this form
a drill release is one `bump: patch` note for Cain and nothing else (`drillRelease`, the same file).

The stamp never edits a Dockerfile, and refuses an App whose Dockerfile mentions `io.hass.version`
at all. So before the switch goes on, each App's Dockerfile must take its version from the build (the
build-supplied version argument) and drop its own label: a separate small piece, checked on the device.

Also before the switch goes on: `pr.yml`'s checkout is shallow, so git may find no merge base for a head
behind `main`, and that head is then judged by today's rules and fails as not up to date. The pull
request that switches the lane on must fetch enough history for the merge base, with a test on a
shallow clone.

## Size before build

One outside review must see everything of a change that affects a release, so a change is planned in
pieces. **Today this is a builders' rule, not a gate:** the `pr` check's part is for the note form
above, which is off.

- **The measure** (`releaseSize` in `cain/rootfs/opt/cain/review/diff.ts`; `release_size` in
  `check_pr.py` is the same, written apart, both tested against `tests/fixtures/size-vectors.json`):
  the characters of the diff as the review service builds it, from the merge base, each file without
  git's `index` lines and trailing white space, plus one line break a file. Characters are UTF-16
  code units, the unit the review's room is counted in. Git is read with `--text`, so no attribute
  hides a file's lines. Only tests and documents are left out (`test/`, `tests/`, `__tests__/`,
  `*.test.*`, `test_*.py`, `.md`, `.txt`), a moved file only when both its paths are, and never
  anything under a `rootfs/`: that ships. Lock, vendored and generated files count: no CI step
  regenerates one and compares it. The limit is 40,000 a piece.
- **By hand:** `bun cain/rootfs/opt/cain/review/diff.ts size <base> <head>` prints it, exit 1 over
  the limit (`<base>`: `origin/main`, or a stacked piece's parent head). Only the `pr` check takes
  a revert off.
- **During:** a builder that passes the limit stops at a whole piece, opens it, and continues on a
  branch cut from its head. The new pull request still goes into `main`; its description names its
  parent on a line of its own, `Stacked on: #<n>`.
- **The `pr` check's backstop** (note form only): a head over the limit fails with "stack it". A
  stacked head is measured, and its note rule judged, from the parent commit it stands on (its merge
  base with the parent's head, which the check fetches) until that commit is in `main`. It fails when
  the parent can't be read, is the pull request itself or already holds its head, and as a stamped
  candidate while that commit is not in `main`. Never merge `main` into a stacked branch before
  its parent lands: that is measured too.
- **Exempt:** a stamp commit; each path a revert puts back exactly (a commit saying
  `This reverts commit <sha>`, the path from what that commit left to what its parent had); a pull
  request in today's form; and pull requests 251, 258, 259, 260, 264, 267 and 268, in either form.
- **To come with the lane, as conditions of landing:** the review records the exact parent commit and
  the size it measured (the description's line is no record); a stacked change lands only when that
  commit is in `main`; a stamped candidate is measured again or matched to that record; and what
  can't be shown to the reviewers (lock, vendored and generated files) stops the landing. The Build
  hook's check of planned pieces is a later piece.

## Build (a branch and a pull request)

1. One branch per job: `claude/<short-slug>`. Never commit to `main`.
2. Make the change, with tests for what it does. Read the code around it first; match
   its style. Keep the change to the job. Plan it in pieces of at most 40,000 characters that affect
   a release, and measure as you go ("Size before build" above); a laptop session follows the
   same rule as a Build.
   A test that needs a made-up key, token or secret takes it from `cain/tests/fake-secrets.ts`
   or `tests/fake_secrets.py` (`FAKE_KEY`, `fakeSecret("...")`) instead of writing one: a
   key-like literal fails the `secrets` check.
3. Bump the App's `version` in its `config.yaml` (patch for fixes, minor for new
   behavior) and add a section at the top of its `CHANGELOG.md`: what Dane will notice,
   in plain words, a few bullets, no em dashes. The CHANGELOG is shown in Home Assistant.
   Do this before the last review: what the link takes after it is narrow ("A step added after the review").
4. Run the tests:
   - Python: `python -m pytest -q -p no:cacheprovider` from the repo root.
   - Cain: `bun test cain/tests` (install Bun if missing).
   - Keeper: `bun test keeper/tests`.
   - Secrets: `.github/scripts/secrets-scan.sh` before every push, the `secrets` check's own
     scan over the branch's commits not in main. The laptop's pre-push hook runs it by itself
     (with the gitleaks already there; with none it says the scan did not run); a Build runs
     it by hand. A finding names the file and line, never the value. In a commit not yet
     pushed it is fixed in that commit (rewrite it locally, take the value from the fakes
     above); a made-up value a test must spell out (a public RFC sample, a file hash) is marked
     on its own line with a comment `TESTONLY: <why>,` then gitleaks' inline allow marker (its name,
     a colon, `allow`; `tests/test_secret_baseline.py` keeps it to test folders), never by file or folder,
     and gets an entry in `.gitleaks-markers` (`baseline_check.py --line-hash` gives its hash).
     Never list a new made-up value in `.gitleaksignore` to get past it: that file is for history
     only, a value already pushed, under the owner's Nov 19 rule, with its line hash.
   - A change to Cain's managed settings (`cain/rootfs/opt/cain/settings.json`) also needs
     the connector check, `cain/tools/connector-check.sh`, which CI can't run (no signed-in
     account; `cain/docs/connector-check.md`). Cain runs it himself on the live server (the
     Pi), signed in as the account, from the settings file at the pull request's head, before
     he shows the Ship card, and puts its passing line in the description. A build session
     doesn't run it: it says so under "Not verified". Nothing in it is Dane's to do.
5. Commit as `HyndeSyte <HyndeSyte@users.noreply.github.com>` (GitHub rejects pushes
   that expose a private email). Message: `<App> <version>: <what, in a line>`.
6. Push the branch and open a pull request into `main`. The description follows the
   template's four sections: what changed, how it was tested, what is not verified, and
   anything the owner must do (for example a new option to switch on), and the round line the
   `pr` check asks for (run check_pr.py by hand to get it). Refresh the whole description
   whenever a new round of fixes changes the CHANGELOG. Its title,
   `<App> <version>: <what he'll notice>`, is plain words with no em dashes, shas or ids.
   Dane's Ship card doesn't show it: the link writes every line there but Cain's own.
   Before opening or editing one, run `bun cain/tools/public-text-check.ts --title-file <title> --body-file <description>` on its title and description.
7. Wait for the `pytest`, `bun` and `pr` checks on the pull request to pass. Fix until
   they do.
8. Never merge, never push `main`, never force-push. GitHub refuses it anyway: shipping
   is Dane's tap.
9. A laptop session hands its finished pull request to Cain: it passes its record item
   to `cain` with a note naming the pull request and its full head sha. The record
   keeper tells Cain at once. Cain gets an outside review of the diff through his review
   service (only a service review's line goes on the card, whatever other reviews it
   had), then shows Dane the Ship card.
10. A Build that catches a reviewed change up with `main` (another change landed first) does
   exactly this and nothing more, so its last review still stands (Cain 0.19.6): `git merge
   origin/main`; where `main` stepped the same App's version, step it once more to one step above
   `main`'s, the same kind of step, on the `version:` line of its `config.yaml` and the
   `io.hass.version` label of its `Dockerfile`, and resolve its `CHANGELOG.md` by putting the
   change's own section, word for word, on top of `main`'s new ones with its heading renamed to
   that version. A change reviewed with no step gets one here, by the rules of "A step added after the
   review" above. No other edit, not even a typo. Then refresh the description's round line
   (step 6: the heading is part of its hash) and wait for the checks.
11. When several reviewed changes wait to land, a laptop session prepares them ahead:
   `bun cain/tools/ship-queue.ts <list>`, the list holding `<pull request> <reviewed head>` a line in the
   order they became clean. It does step 10 for each, on the change before it instead of on `main`, and
   says which are ready, which are joined but not ready yet, which conflict (by file) and which need review
   again (those two go back to a builder and a review). Only `--push` changes anything: pushes of up to 8
   joined heads (ready ones included), each only forward. Run that again after each landing, keeping the
   landed changes on the list, and put in the line it prints for the next one: that
   edit runs its `pr` check again, its other checks done. Until its turn its `pr` check may be red and
   the link refuses its card.
   - It never edits a description. For each joined head it prints the lines that pull request's
     description still lacks, and the `Stacked on:` and `Caught up with main:` lines in it that don't match
     this run, to take out. It calls a head ready only when it is the pull request's head now and nothing is
     to add or take out: any `Changelog:` line main's check asks for, `Stacked on: #<n>` (the one ahead of
     it) for each behind another, and `Caught up with main: <12 hex>` for the first when its head holds a
     merge onto a landed change ahead (read from its merges' parents, not their messages). The builder
     makes the edit after the push (step 6, with the public text check). A row whose `Changelog:` line
     isn't of that shape is refused on its own.
   - The list holds reviewed heads only: an entry that carries the tool's own catch-up merges beyond
     `main` is refused, and so is one whose description has a `Stacked on:` line unless its head holds a
     stacked push of this run (a merge onto a head of the change ahead on the list, landed or not); a
     catch-up with `main`, by hand or not, never clears it. Never send a stacked head for a fresh review:
     it holds the changes ahead of it.
   - A change that drops out strands the pushed ones after it. No branch is put back: each goes on from
     its reviewed head on a new branch and pull request.
   - The landing it needs: each pull request's own head lands in `main` as it is, by fast-forward (the
     link's way) or a merge commit, since the next head stands on that exact commit. `--push` refuses
     while the repository allows squash or rebase merging; a sample of main's landings is only reported.
   - github.com only: gh's repository and origin's one push URL must be the same github.com repository,
     `GH_HOST` must be unset, and every gh api call names github.com. A push must descend from the head
     the tool judged, leases it and publishes no tag, so a branch moved either way stops the run. A head
     with any commit since its review but catch-up merges is refused; a merge counts when its parents and
     tree are the ones the tool would make, so step 10 done by hand counts.
   - Its first real use is a dry run (no `--push`), its output checked by hand against the pull requests
     before anything is pushed.

## Ship (only after Dane's go)

Dane's go is his tap on Cain's Ship card for that one pull request, at the one head
commit the card was for (its full head sha). The link builds that card itself
(`cain/rootfs/opt/cain/link/core.ts`), so what it says comes from code: its question
names each App and version the tap installs (each App's `config.yaml` read at that very
head and at the pull request's base; "Ship it?" when any of it can't be read); a line
from GitHub gives its commit and file counts, the parts that matter most, and its checks
(the pull request's title isn't shown: free text can't pose as the link's lines), read the way the landing reads them, each required check's latest
runs in one whole answer (a check that failed or hasn't run yet refuses the card; a pull
request already merged at that head, once main is seen to have it, says "Already in main,
so Ship only installs it."); and its last line is the review service's own Reviewed line for the review Cain
names, which must be a review of that very pull request and head, followed by "The
reviewers read Cain's summary of the change, not the code." ("No outside review
attached." when he names none). Cain's own line says only what Dane will notice, on one
line, with no check, test, build or CI words, no GitHub, job, status or result words, and
no review, verdict or AI names. No card shows a record code like
P64: the item stays as data.

On that tap Cain's link lands it itself
(`cain/rootfs/opt/cain/link/merge.ts`), with the deploy key only it holds:

- it checks the pull request is open, into `main`, from a branch of this repository and
  still at that head, and that its `pytest`, `bun` and `pr` checks passed there;
- it checks `main` is an ancestor of that head, and that nothing is stopped;
- it pushes exactly that commit to `main`, as a fast-forward, never forced. GitHub marks
  the pull request merged.

If GitHub doesn't answer, or the checks are still running, it tries again for up to 2
hours, and the card says so; after that nothing is pushed, and a landing the link was
cut off from (a restart) is settled from `main` itself. While Dane has everything
stopped, nothing lands, and a Stop since his tap ends that landing for good, even once
he has turned things back on: a new tap ships it.

Then Cain starts the Ship job, which only installs. Its text carries the full head sha
and Dane's Ship token: his tap, signed by the link for that pull request and head, good
for 2 hours, without which Cain can't start the job.

1. Check `main` contains that commit (`git fetch origin main`, then
   `git merge-base --is-ancestor <sha> origin/main`) and the pull request shows merged.
   If not, stop and report. Merge nothing and change no code. CI already passed on that
   exact commit, so there's nothing more to wait for.
2. Check Home Assistant first: one read through its connector (the update entity of
   the App to install). If the connector is missing, asks to be signed in again, or
   doesn't answer, stop: install nothing, change nothing, and end with one line,
   `Home Assistant connector: needs signing in again` (or `no answer`). main keeps
   the commit; only the install waits (If Home Assistant's connector lapses, below).
3. When the pull request changes Cain's managed settings (`cain/rootfs/opt/cain/settings.json`),
   its description must carry Cain's passing line from the connector check for the exact head
   being installed, `Connector check passed at <that full sha>, settings sha256 <digest>: ...`,
   and the SHA-256 of `cain/rootfs/opt/cain/settings.json` at that head
   (`git show <sha>:cain/rootfs/opt/cain/settings.json | sha256sum`) must equal that digest.
   Otherwise install nothing and end with
   `Connector check: no passing line for this head and its settings`.
4. The keeper's acceptance and claim (Keeper 0.1.5 and 0.1.6; no options write). **Today this step and step 4a
   apply to no install.** The keeper watches no App a Ship run installs: not Harness, which is not on its watch
   list (`WATCHED` in `cain/rootfs/opt/cain/link/ship-pass.ts` does not name it), and not Cain since 0.19.4 (4b).
   So a Ship run that installs Harness looks for no attempt id, no `accepting` or `claimed` line in the Keeper
   App's log and no `Ship pass ok` line in Cain's log, and it skips step 6: the missing lines are not a reason
   to stop. It goes straight from step 3 to the install under "In Home Assistant" below, the update of the
   Harness App with a backup taken first. The rest of this step and 4a say what a watched App's install needs,
   and hold again only if an App is put back on the watch list. The Ship run doesn't register
   anything and writes no Keeper options at all. Before Cain's RemoteTrigger hook let this run through,
   Cain's link registered each watched App the tap installs with the Keeper App over the Keeper's own
   service (`POST /attempt`, with Cain's `keeper_token`; `cain/rootfs/opt/cain/link/ship-pass.ts`), polled
   it until the Keeper had made and verified its App-only backup and accepted it, checked the Keeper's
   pinned Ship key against `cain/SHIP_KEY_FINGERPRINT` at this head, and then, as the hook let the run start,
   claimed each acceptance (single use, valid 30 minutes from the claim). Keeper 0.1.6: the claim's deadline is
   enforced in code where code can enforce it, since this run reaches GitHub and Home Assistant only, never
   the Keeper or the link: the link refuses a claim with under 20 minutes left, the hook checks each claim's
   deadline again just before it lets the run start (under 20 minutes left refuses the run and cancels the
   claims; a new Ship card for the same pull request and head starts again), and the Keeper treats a version
   change seen outside a live claim, or to a version other than the claimed one, as uncertain (unprotected,
   paged, never restored). The deadline bounds the start, not the watch: an install the Keeper first sees
   inside the claim is watched its full 15 minutes even past the deadline. It goes through Cain's link because the Keeper's
   service is only on Home Assistant's internal App network: this cloud session can't reach it, and the
   Home Assistant connector speaks to Home Assistant, not to an App's port. Before each watched App's
   install (Cain until 0.19.4; since Cain 0.19.4 no App, so never for Harness and never for Cain, see 4b),
   step 4a:
   - 4a. Only for an App on the keeper's watch list (none today: skip this for Harness and for Cain). Read two lines for this run's exact attempt id, `ship-<pr number>-<app>-<first 8 of the head sha>`
     (for Cain `ship-<pr number>-cain-<first 8 of the head sha>`), through the connector:
     - in the Keeper App's log, `accepting <id> <slug> <from> to <to> backup <backup slug> until <time>`,
       followed by `claimed <id> claim <claim id> <slug> <from> to <to> backup <backup slug> until <claim
       deadline>`, where `<from>` and `<to>` are the versions this install replaces and installs;
     - in Cain's App log, the link's ok line for the same attempt and claim,
       `Ship pass ok: <id> claim <claim id> until <claim deadline>`.
     Install that App only when both lines are there with the same id and claim id, the claim deadline
     hasn't passed (check the time right before you start the update, and abort if it has), and no later
     Keeper line names that id as `consumed`, `refusing`, `unprotected` or `ended` (`<id>: ...`).
     Otherwise, or if either log can't be read, install nothing (not the other App either) and end with
     `Keeper: no claimed acceptance for <id>` and the lines you saw, if any. These two lines and the time
     check stay as belt and braces (Keeper 0.1.6): the hook's deadline check and the Keeper's own fence are
     the gates in code; this step is a second look by the run, and it never overrides either (Keeper 0.1.7: what
     they leave open, a same-version install made from Home Assistant's own page inside a live claim, is an
     accepted limit Dane accepted at the device, Keeper DOCS "Accepted limits"; so nothing else installs a
     watched App while a Ship run is live). There is no unwatched path for
     a watched App: an install the Keeper sees outside a live claim is "unprotected" and is never rolled
     back. The Keeper itself isn't gated by the Keeper: an install or update of the Keeper App goes through
     this same Ship path with a backup taken first and no 4a (Keeper DOCS, "Keeper's own install and
     updates"); never install it while one of its installs is open or unresolved (its log says so): wait
     until it has ended, and an unresolved one until its log says `rolled back` or `gave up`, or Dane says
     go. A broken Keeper is repaired by break glass (below). The token goes nowhere from here: not into the
     options, the report or any log. Never print it.
   - 4b. Cain's own install (Cain 0.19.4). The keeper watches no install of Cain: the link registers with it
     only the Apps in `KEEPER_WATCHES`, WATCHED minus Cain (`cain/rootfs/opt/cain/link/ship-pass.ts`, handed to
     `registerInstalls` by `link/main.ts`), so for Cain there is no 4a, no step 6 and no keeper line to look for.
     The hook still lets the run start only on a valid, unused Ship pass for that pull request and head (a missing,
     invalid or replayed token, or a Stop since his tap, refuses it). Cain's install is Home Assistant's update of
     the Cain App with `backup: true` (the update entity's install with its backup option on), and nothing else.
     If the backup fails, or the update's answer doesn't show it was taken, the Ship job stops there and reports
     `Cain: backup failed, nothing installed` with Home Assistant's answer, installing nothing (not Harness either);
     it never runs the update again without the backup. A bad Cain update is rolled back by hand from that backup
     (Settings, System, Backups), since the keeper no longer does it.
   In Home Assistant: check for App updates, then update only the App(s) the pull
   request changed, with a backup taken first. When it changed both, Cain first, then
   Harness (since Cain 0.12.0 and Harness 0.24.0: Cain's link answers the old Harness
   with 503, so its cards wait, none lost, until Harness signs). An App already at its
   new version is skipped. Nothing else in Home Assistant: no options, no other Apps,
   no services. Never read Cain's App info (`ha_get_app`): it holds his GitHub token.
5. Confirm the new version is running from the update result and the App's log.
   **An update that fails while its image is built** (Harness 0.29.5: a version that can't start is refused there) leaves
   the old version installed and running. Don't run it again. Check in Home Assistant that the App still runs its old
   version, and end with one line, which Cain passes on to Dane in the same turn: `Harness <new> can't start, so it wasn't
   installed. <old> is still running.` when the Supervisor's log says `REHEARSAL FAILED`; `Harness <new> couldn't be
   prepared, so it wasn't installed. <old> is still running.` when it says something else or can't be read. The update's
   own answer only says an unknown error; the reason is in the Supervisor's log (`ha_get_logs`, source `system_service`,
   slug `supervisor`, `hours_back` 1, search `REHEARSAL FAILED`).
   There is no way to install such a version anyway. If the rehearsal itself is wrong, the way out is a new version,
   shipped as usual, that drops its `RUN` step from `harness/Dockerfile` and `test_the_image_runs_it` from
   `tests/test_rehearse.py` (and the tests there that fail with it). Never press Rebuild to get around it: that removes
   the running version's image first. If a Rebuild already failed, that new version or the last backup brings Harness back.
6. After each watched install (none today: a Harness or Cain install has no keeper attempt to read, so skip
   this step), read the Keeper App's log through the connector until the attempt
   ends (about 15 minutes after the new version first shows, about 5 more after a rollback):
   `<id>: passed (...)`, `<id>: rolled back (...)`, `<id>: gave up (...)`, `<id>: unresolved (...)` or
   `<id>: install never started`. Report that line, with its chat word when it has one ("chat not connected
   (degraded)" is only a report: the install check and the rollback decide on the App's state, version and
   liveness, never on Discord). A rollback runs as one Supervisor job, sent once and never again (Keeper
   0.1.5), and counts "rolled back" only from that job finished without errors. A refusal (4xx), a 5xx, no
   answer, or the App seen coming back at the old version without the job's result is "unresolved": it
   sends nothing more, checks again on every poll, and tells Dane once it knows. A rollback loses what the
   App wrote after the Keeper's backup, the few minutes before the install included (Keeper DOCS, "What a
   rollback loses"). On a rollback, a give-up or an unresolved attempt the Keeper has already paged
   Dane through its own alert check; the report says what was rolled back and why, and installs nothing
   more. Never restore or reinstall around an unresolved attempt: report it.

### The one-time install of Cain 0.19.4

Cain 0.19.4 is installed by a Cain that is still 0.19.3, whose link still registers Cain with the keeper, so that
one install can't go through Cain's Ship run. Exactly these steps, once:

1. His Ship tap lands pull request 78 in main, as for every pull request (the link checks and pushes it).
2. Cain starts the Ship run as usual; the running 0.19.3 link's keeper pass fails, as expected (the keeper's
   backup of Cain restarts him and the pass is refused or cancelled). The hook refuses the run, and nothing is
   installed. No new Ship card for 78: it would fail the same way.
3. The laptop session then runs the Ship job for pull request 78 once, on that tap, while its token is good (2 hours
   from the tap) and with no Stop since it. It follows the Ship steps above: 1 (main contains the head, the pull
   request shows merged), 2 (Home Assistant's connector answers), then the Keeper App's log shows no live claim
   for `ship-78-cain-<first 8 of the head sha>` (wait for it to end, at most 30 minutes), then 4b: Home
   Assistant's update of the Cain App to 0.19.4 with `backup: true` and nothing else (no keeper, no options, no
   other App, no service). If the backup fails it stops and reports, installing nothing. Then 5: 0.19.4 is
   running, from the update result and Cain's log.
4. His tap is the authorization: the laptop asks him nothing more, and runs this only once. If the token runs out
   first, a new Ship card for the same pull request and head, and his tap on it, start again at step 3.

From 0.19.4 on, Cain's own Ship runs install him by 4b, and this section is history.

The job is a cloud session, not a process on the Pi: Home Assistant's Supervisor does
each update, so replacing Cain's container doesn't stop the job before Harness. If the
job ends between the two anyway, Cain's App tells Cain after 30 minutes, and a new Ship
card for the same pull request and head installs what's missing.

Before a Ship card for a release that changes how an App starts (Cain 0.12.0: the move to
his own user), the laptop session confirms from Home Assistant's backup entities that the
last automatic backup succeeded within 24 hours: the way back has to exist first.

## The way back from the move to Cain's own user (Cain 0.12.0, Harness 0.24.0)

The two Apps go back together, never one alone. The Ship job takes a backup of each just
before it updates it (Cain first, then Harness), so both exist from the same few minutes.
In Home Assistant: Settings, System, Backups; restore Cain's, then the calendar App's
(Harness). If only one goes back:
- Cain alone: the calendar App's cards wait and none is lost (an answer the link didn't sign
  is retried, cain_relay.py `_call`), but they don't move until Harness goes back too.
- Harness alone: the link answers its old key with 503 and nothing done, and tells Cain at
  once, at most hourly (link/main.ts `oldKeySeen`); Cain shows a new Ship card for the pull
  request that last updated Harness, so a tap installs it again.
A restored history only matters for an operation whose answer was lost in the minutes
before the restore: the calendar App sends again only rows it never got an answer for.

## If Home Assistant's connector lapses

Cain's Ship job installs through the claude.ai Home Assistant connector, and a
claude.ai outage can sign it out (Nov 13). Landing in main doesn't use it and isn't
affected. So Cain reads Home Assistant (through his own read-only connector) before he
shows a Ship card and again before he starts a Ship run, and the job's first step
checks its own connector, which can lapse alone.

- If Home Assistant doesn't answer, nothing goes to Dane: Cain shows no card and starts
  no run, and checks again at each 15-minute cloud job check (a `connector` file in
  /data/jobs keeps that check coming; it isn't a job).
- If the connector says it must be signed in again, Cain's link posts one notice whose
  only button opens Claude's connector settings, the fix one tap away. It asks nothing
  back: Cain keeps checking by himself.
- Once Home Assistant answers, Cain goes on where he stopped: he shows the Ship card,
  or starts the run while Dane's Ship token is good (2 hours from his tap), or shows a
  new Ship card for the same pull request and head once it has run out. A new Ship card
  goes out only once Home Assistant answers again.

One installer: no laptop session installs around a waiting Ship job, and nothing is
installed from Home Assistant's own page unless Dane says so. (Keeper 0.1.9) The rule holds at every entry point (a Ship
card, Home Assistant's page, a laptop session, break glass): one install of an App at a time, none beside a live
claim, and when an install's outcome is uncertain, wait for the recorded claim end in Keeper's log first. A claim
authorizes nothing: an install needs Dane's Ship tap and the link's token for that pull request and head, good for 2
hours. Keeper 0.1.8 (Accepted limits, text version 2): a
Ship run the link refused or that failed can leave a live claim on the Keeper for up to 30 minutes, so nothing is
installed from Home Assistant's page while a Ship run is live, or until the Keeper's log shows no live claim (each
claim's start and end is logged there with its deadline).

## The Keeper's setup (Dane, once, and after its state is lost)

At the Pi, with the SSH App, in the Keeper App's container (`docker exec "$(docker ps --format '{{.Names}}' | grep 0fcc2575_keeper)" bun
/opt/keeper/main.ts <command>`). The container is `addon_0fcc2575_keeper` on an older Home Assistant and
`app_0fcc2575_keeper` after Home Assistant's rename, so every command finds its name at run time with
`docker ps --format '{{.Names}}' | grep 0fcc2575_keeper` (Pi access, below). Keeper DOCS has each step in full.

1. Options: `ship_public_key`, `tokens` (and the same token in Cain's `keeper_token`), and the Healthchecks
   ping URLs (`hc_done`, `hc_deadman`, `hc_failed`), and (Keeper 0.1.8) `hc_unique_keys` with each production
   check's unique key, so each role is matched explicitly. Keeper 0.1.7: no `hc_api_key` option any more; if it
   is still there from 0.1.5 or 0.1.6, remove it (Keeper's log says so at every start until it's gone). Keeper
   0.1.8: while it is there Keeper doesn't arm and refuses `hc-key`. Then rotate that key in Healthchecks (revoke
   it, make a new read-only key), since earlier backups may hold it. Optional: `drill_days` (1 to 14, default 14).
1a. `hc-key <code>` (Keeper 0.1.7), with the project's **read-only** Healthchecks API key on standard input,
   never on the command line (`docker exec -i "$(docker ps --format '{{.Names}}' | grep 0fcc2575_keeper)" bun /opt/keeper/main.ts hc-key <code>`,
   paste the key, Enter, Ctrl-D); the code is in the Keeper's log at every start. Keeper refuses a key that
   can write, or one that doesn't see the checks, and keeps nothing then. Again after any restore of the
   Keeper App (its backups leave the key out).
1b. `accept-limits <code>` (Keeper 0.1.7), once you have read "Accepted limits" in Keeper DOCS; the code is in
   the Keeper's log at each start while they aren't accepted for the current text. Arming needs it. Keeper 0.1.8
   moved the text to version 2: accept it again.
1c. The device checks before arming (Keeper 0.1.8, Keeper DOCS): the read-only key is the one kept and the
   read-write key never given; each role's check identity verified on the live account and set in
   `hc_unique_keys`; a backup of the Keeper App leaves out `/data/hc-key`.
2. `key-confirm <fingerprint> <code>`, the fingerprint checked against `cain/SHIP_KEY_FINGERPRINT` and Cain's
   log, the one-time code from the Keeper's log (at the pin; since 0.1.8 at a start only while the key isn't
   enrolled or after Cain's link refused the enrollment, and otherwise from `key-code`). The same command, with a
   fresh code, is the re-enrollment after a restore of the Keeper or a clock correction: Cain's link refuses an
   older Keeper state (a lower counter) until then, and the Keeper logs `enrollment counter behind the link:
   re-enroll with key-confirm` when it does.
3. `phone-test`, then once the pages reached the phone, within an hour, `phone-confirm <code> cain deadman`
   (every check named in one call, Keeper 0.1.7; the code from the Keeper's log at the test).
4. `missed-heartbeat` (Keeper 0.1.6): the heartbeat ping stops until Healthchecks shows the check down (0.1.7,
   at most 30 minutes); once that page reached the phone and the check is up again, within an hour after the
   ping resumes, `missed-heartbeat-confirm <code>`. Each confirm is Dane's own attestation that the alert appeared
   on his phone. Arming needs it within 14 days (or `drill_days`), like the phone test, and
   it lapses with it. One drill at a time: no install during a drill (Keeper turns it away and the drill is
   void).
5. The two drills (a FAIL verdict and an exit on start), the next job.

### Pi access

- The SSH App's user is `hassio`, with `sudo`: `docker` runs as `sudo docker ...` there.
- An App's container name depends on the Home Assistant version: `addon_0fcc2575_<app>` on an older one,
  `app_0fcc2575_<app>` after Home Assistant's rename. Resolve it at run time, never type it:
  `docker ps --format '{{.Names}}' | grep 0fcc2575_keeper` (or `0fcc2575_cain`), as in the commands above.
- `scp` is closed on the SSH App, so a script goes over ssh's standard input:
  `ssh <host> 'sudo bash -s' < script.sh`, or `ssh <host> 'cat > /tmp/script.sh' < script.sh` to keep a copy.

## Drill releases

A drill release is what the Keeper drills install (Keeper DOCS, "The drill runbook"). It is a version-only Cain patch:
`cain/config.yaml`'s `version` one step above `main`'s, and a section at the top of `cain/CHANGELOG.md` saying it is a
drill release with nothing new. Nothing in `main` fails on purpose: the failure comes only from Dane's Arm the drill tap
(the drill flag and mark), never from code in the release.

- It is built by the Build routine like any other change (a branch, a pull request, the checks), and landed by the
  usual Ship tap.
- Before its Ship card the pull request's files are checked: exactly those two files (`cain/config.yaml` and
  `cain/CHANGELOG.md`), and the probe (`cain/rootfs/opt/cain/probe/keeper.ts`) untouched. Anything else in it means it
  isn't a drill release: no Ship card for it as one.

## If the Ship key is remade

The link makes a new Ship key only when the old one can't be read (and on a restored
Pi, since backups leave it out), and says so. Ship tokens from before it no longer
count, so an install waiting on one needs a new Ship card.

Since Keeper 0.1.5 the key's fingerprint is committed in the repository: `cain/SHIP_KEY_FINGERPRINT`
(comment lines, then the fingerprint, the first 16 hex digits of the SHA-256 of the public key, the
value in the link's `Ship key fingerprint: ...` log line). When the key is made or remade, Dane runs a
Build that writes the new fingerprint there (Cain goes up a patch version: the file is in his folder), and
after it lands he pastes the new public key into the Keeper's `ship_public_key` and confirms it at the
device with `key-confirm <fingerprint> <code>` (Keeper DOCS; the one-time code is in the Keeper's log since
Keeper 0.1.6). Until both are done, Cain's link refuses every Ship
run that installs a watched App: the Keeper's pinned key must have the committed fingerprint, confirmed by
Dane, and the committed fingerprint must be the link's own key's. A Build may write that file only on
Dane's word, with the fingerprint read from the link's log.

## If the deploy key is remade, or GitHub loses it

The link makes a new deploy key only when the old one can't be read (and on a restored
Pi, since backups leave it out). It logs the new public half, and Cain is told; once a
day it also checks that GitHub still knows its key, and Cain is told if it doesn't.
Until it's fixed, no Ship tap can land. The fix is at Dane's PC, on his OK: a laptop
session adds the new public key in GitHub's web page (Settings, Deploy keys, Add deploy
key, with write access), and deletes the old one there. Never add it with the `gh` CLI
or another OAuth app's token: GitHub deletes a key added that way when the token is
revoked. Keep exactly one deploy key with write access.

## Break glass (the link can't ship)

Since Keeper 0.1.5 this is also how a broken Keeper is repaired, and how anything that installs a watched
App ships while the Keeper is absent or refuses every registration (the link then lets no such Ship run
start).


If the Pi itself is lost, bring it back first: `RECOVERY.md` at the repository's root, one page
from a dead Pi to Home Assistant, Cain and the rest checked.

If the link itself is broken (a bad release, or the Pi is lost) and a fix has to reach
`main`, then on Dane's OK, at his PC: a laptop session makes a temporary SSH key, adds
it as a deploy key with write access in GitHub's web page, pushes the fix's commit to
`main` as a fast-forward (`git push git@github.com:HyndeSyte/harness.git
<sha>:refs/heads/main`), and deletes that key right after. The "Checks and history"
ruleset still applies to it: the commit's checks must have passed, and no force push or
deletion. Then install the App with a backup taken first, so a bad release can be
rolled back from Home Assistant.

What the first use taught (Nov 19, Cain 0.13.4, when Cain restarted every few minutes and
couldn't show a Ship card):

- Cain itself can't ship either when its session can't stay up, not only when the link is
  broken: break glass covers that too.
- The laptop's push guard (`cain/tools/record-prepush.ts`) refuses every session push to
  `main`, since `main` is never held, so this push needs `--no-verify`. Ask Dane once for
  both: "OK to install <App and version> without a Ship card, by the backup route, skipping
  the push guard for that one push?" Never skip it on the first OK alone.
- The key can be added and deleted with `gh api repos/HyndeSyte/harness/keys` (title it as
  break glass, `read_only=false`), no web page needed. Delete it in the same command that
  pushes, whatever the push does, and list the keys after: only the link's is left.

## Rules for every session

- No secrets in code, commits, logs, pull requests or reports. Don't print tokens.
- Dane's App options are his to change; say which one in the report if one is needed.
- Plain, short reports: what changed, tests and CI, what isn't verified.

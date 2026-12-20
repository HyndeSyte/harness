# Design: how a change is built, reviewed, versioned and shipped

Dec 20, 2026. One document, no code. The owner said yes to redesigning this flow to modern practice.
Nothing here is built until he approves the reviewed plan. It replaces three open designs (pull
requests 262 and 270, and the one-card design on 262's branch) and keeps their reviewed safety points.

## 0. In short

1. A pull request no longer steps a version or writes the CHANGELOG. It adds one small change note.
2. The link stamps versions when a change lands, one change at a time, on a candidate commit that CI
   checks before main moves. Two waiting changes can no longer clash on a version.
3. The link's landing lane replaces hand catch-ups. Only a real content conflict goes back to a builder.
4. Review is one full round and one fix-only round. Only data loss, a privacy leak or a wrong outward
   action holds a change, and a hold must start the second version or close the item in the same step.
5. A clean change installs itself, with a health check and automatic rollback. His tap stays only for
   changes that can send outward, spend money, delete his data or touch another person's calendar, plus
   changes to the gates themselves.
6. Size is planned before a Build starts: one outside review must see all the code.
7. A nightly job outside any assistant session reopens open items whose wait has closed or passed.

## 1. The problems, measured

Last 30 days, from the record and GitHub:

- **Review rounds.** About 480 rounds on about 200 pull requests, 2.4 a change. About 70 were held at
  the three-round cap and about 87 shipped. One pull request in three was a retry of an earlier one.
  Six design documents were reviewed to a hold as if they were code.
- **The tap guards nothing measurable.** About 99 Ship taps; since Dec 1 he answered "Ship" 75 times
  out of 75. Nearly every card got its tap within 45 minutes.
- **Versions clash by construction.** Each pull request carries its own version step, CHANGELOG
  section and `Changelog:` line (`check_pr.py` rules 3 and 4). Today four open pull requests (251,
  259, 264, 265) all claim Cain 0.32.0, and two claim the next Harness versions. Every landing forces
  a catch-up of each waiting change (RELEASING.md Build step 10): a cloud job of 10 to 40 minutes,
  run serially, then a new CI run, before its card can land.
- **Wait, not work.** Median open-to-merged for shipped changes is 2.6 hours; the longest was 165.
- **Size found late.** Two changes (about 354 KB and 250 KB) were built whole, then split into eight
  parts each. Of the eight code pull requests waiting today, five have more than 40,000 characters of
  code diff (about 77k, 85k, 50k, 50k and 51k), so no single review saw all their code.
- **He is the stall detector.** 94 of 150 open items had no step in 14 or more days. 40 were dead
  waits: the thing they waited for had already closed and nothing reopened them.

## 2. The new flow, end to end

R is the head a review saw. N is main now. C is the candidate the lane builds and lands.

| # | What happens | Who or what acts |
| --- | --- | --- |
| 1 | A request becomes an item with an owner and a wait a script can check | Cain, or a laptop session |
| 2 | Plan: pieces, each with at most 40,000 characters of code diff, stacked if more than one | The builder; the Build hook refuses a Build with no piece plan |
| 3 | Build on `claude/<slug>`: code, tests, one change note per App it changes; no version line, no CHANGELOG edit | Cloud Build session or laptop session |
| 4 | CI on the head: `pytest`, `bun`, `pr` (new rules), `secrets`, `pcjobs-windows` where named | GitHub Actions |
| 5 | Review round 1, full, on the runner's own diff. Seats mark serious findings by the three classes and answer the tap questions | Review service (root), two outside seats |
| 6 | Only if something serious: the builder fixes it; round 2 checks only the fixes | Builder, review service |
| 7 | Clean and no tap class: joins the lane. Tap class: Ship card for R; his tap puts it in the lane. Held: second version started or item closed, same step | The link decides; Cain posts only the card |
| 8 | Lane: C = R, merged with N if behind, plus the stamp. Pushed to the pull request's own branch with an exact lease. CI runs on C | Link |
| 9 | Land: `onlyMain(R, C)` says yes, every required check passed on C, nothing stopped. Main is fast-forwarded to C; the landing is recorded; a tag is pushed | Link, with the deploy key |
| 10 | Install: the link signs an install token for C. Cain starts the Ship job. Keeper watches each armed App for 15 minutes | Link, Cain, Ship job, Keeper |
| 11 | A failed check rolls back (section 6.3). That App's auto-install pauses until a tapped install of it passes | Keeper, link |
| 12 | One line in the morning message lists what installed, in the change notes' words | Link |
| 13 | Each night, dead and passed waits are reopened | Scheduled job in the record's repository |

## 3. Versions stamped at landing

### 3.1 Change notes

A pull request that changes an App's shipped files adds exactly one note:
`changes/<app>/<branch-slug>.md`, where `<app>` is `harness`, `cain` or `keeper`. The folder sits at
the repository root, outside every App folder, so it is never shipped and never in an image. The file:

```
bump: patch
- What he will notice, in plain words.
- One more bullet if needed.
```

`bump` is `patch`, `minor` or `major`. The text is what the CHANGELOG will show. File names are unique
per branch, so two notes never conflict. A pull request leaves `version:` in `config.yaml`, the
`io.hass.version` label in the `Dockerfile` and `CHANGELOG.md` exactly as main has them. A drill
release is a note alone (`bump: patch`, "drill release, nothing new"), so the drill rule checks for
exactly one note file and the probe untouched.

### 3.2 The stamp

When a change reaches the head of the lane, the link builds C:

1. If R is behind N, git's own merge of R and N (`merge-tree --write-tree`, pinned as `onlyMain` pins
   it today). Notes never conflict and version files are untouched by R, so a conflict here is real
   content. It goes back to a builder as a catch-up Build, the only catch-up left.
2. One stamp commit on top. For each App with notes in that tree: the step is the largest `bump` among
   its notes; the new version is main's version stepped once by it; the `version:` line and the
   `io.hass.version` label get that version (only the version token changes); `CHANGELOG.md` gets one
   new section `## <version>` on top, holding the notes' text in file name order; the notes are deleted.
   Nothing else changes.
3. The commit's author is the repository's fixed noreply identity, and its message is fixed text with
   two trailers, `Reviewed-head: <R>` and `Main: <N>`. No text comes from the branch.

The link is the only writer of main and lands one change at a time, so each stamp is computed against
the main it lands on. Two changes can never take the same version.

### 3.3 What replaces check_pr.py's version and Changelog rules

`check_pr.py` stays main's copy, run by `pull_request_target`, reading the pull request only with git.

- **Rule 3 becomes the note rule.** An App whose shipped files changed has exactly one new note in
  `changes/<app>/`, whose name is not on main, which parses (`bump` first, text after, no em dash, at
  most 1,500 characters). Its version line, label and CHANGELOG equal main's. A change to
  `repository.yaml` needs a note. A note with no shipped change is allowed (a drill release).
- **Rule 4 (the `Changelog:` line) is removed.** It existed so a description left from an earlier round
  failed. The card never shows the description, and the review is bound to R by the review service.
  The four template headings are still checked.
- **Rule 1 (up to date) applies only to a stamped candidate.** A waiting head may fall behind main; the
  lane catches it up when its turn comes.
- **New: the stamp check.** When the head is a stamp commit (the exact message, its `Main:` trailer equal
  to main now), the check recomputes the stamp from the parent's tree in Python and requires C to equal
  it byte for byte: each version one step above main's by the largest note, config line, label and top
  heading agreeing, main's CHANGELOG with exactly one new section on top holding the notes' text, the
  notes gone, and no other path different from the parent. This is a second implementation, written
  apart from the link's TypeScript, which the review of design 270 asked for.
- **Legacy form.** A pull request numbered at or below the last one opened before this rule lands may
  keep today's form (its own version step, section and `Changelog:` line) until it closes. For those,
  the lane uses today's `releaseBook` re-stepping, which already computes the bytes, and the stamp check
  skips the `Changelog:` line on the candidate. So legacy changes stop needing catch-up jobs too.
- Rules 5 (the PC worker's guard and `POLICY_VERSION`) and 6 (required checks keep reporting) are
  unchanged.

### 3.4 The approval and the install stay bound to exact commits

- **His tap** (tap classes only) signs R, as today: a `ship1` token of kind `ship` for the pull request
  and head R. The card names each App and the kind of step from the notes, and the version it gets if
  it lands now.
- **The landing** goes only when `onlyMain(R, C)` says yes. `onlyMain` learns the note bookkeeping: C
  differs from R only by merges of main and exactly the stamp computed from the notes (or, for legacy
  heads, today's re-stepping). It keeps every guard it has: one merge base, no criss-cross, whole tree
  entries compared, attributes and config pinned, fails closed. The `pr` check judges the same bytes in
  Python. The landing record (`/data/link/landings.jsonl`) is kept before main moves, as today.
- **The install token** is a new kind, `install`, signed by the same Ship key: pull request, R, C, each
  App and version, `via` (`tap` or `auto`), and an expiry. The hook (`hooks/remote-trigger.ts`), the
  Ship pass and Keeper accept only this kind for an install, only for a C that main contains. The Ship
  job's step 1 checks C, not R.
- **The connector-check line** for Cain's managed settings names R and the settings digest. The stamp
  never touches `settings.json` (the stamp check refuses it), so the Ship job compares the digest at C.
- **What the install binds to:** the App's version and build id at C. Harness already has `buildid.py`
  (a hash of the App's shipped files). Keeper counts a PASS only when the running App reports the
  version and build id the install token names.
- **The tag** `<app>-<version>` is pushed on C by the link, as a record. It is not a gate.

## 4. The landing lane, instead of a merge queue

### 4.1 Why not GitHub's merge queue

GitHub offers its merge queue only for repositories owned by an organization. This one is owned by a
personal account. Even if moved, the queue merges as GitHub itself, and the ruleset "Only Cain's link
updates it" exists to refuse exactly that: main moves only by the link's deploy key, on a decision made
in code. Moving to an organization to get the queue would change who can write main, a security gate.
So the repository keeps its own lane, built the way a merge queue works: test the exact commit that
will land, land it as a fast-forward, one at a time.

### 4.2 How the lane works

- **One lane, one change at a time.** Order: a fix for a live serious defect first, then oldest ready.
  A change waiting for his tap is not in the lane, so it never blocks clean changes behind it.
- **States** in `/data/link/lane.jsonl` (root's, 0600, appended and synced): building, pending checks,
  landing, landed, handed back. Each is reconciled at every link start and on a two-minute timer.
- **The push to the pull request's branch** carries the reviewed points of design 270: the destination
  is the literal `refs/heads/claude/` plus a strictly checked name; one refspec, checked again just
  before git runs; an exact lease on the branch at R (or the head the lane last pushed); the new
  commit's first parent must be that head; no tags followed; config and hooks off; every other remote
  ref is unchanged after each push, checked in tests against a real bare remote.
- **Pending checks are a state.** After the push, the lane reads the required checks on C as the
  landing does. All passed: land. Failed or cancelled: handed back. No run 10 minutes after the push,
  or not all passed after 30: handed back. Deadlines run from the recorded push time.
- **Handed back** means: the branch is put back to R with a lease on the lane's own head, the change
  leaves the lane with the failing check or conflict named, and the builder repairs it. The repair is a
  fix-only review of the repair's diff. The next change starts at once.
- **Stop** is a suspended state, read before every push and before every landing. Nothing moves while it
  is on; the lane resumes in order when it clears. A Stop since his tap still ends that landing for good.
- **Budgets:** each git call 60 seconds and 1 GiB; one candidate at a time; work that runs out of budget
  is handed back, never left half done.

### 4.3 What happens to the waiting pull requests

- **265** (side-by-side catch-ups, landing order, change times): held after its third round on Dec 20
  with six serious findings in run tracking, repair state, pruning and records. It does not land. The
  lane (4.2) takes over its purpose. Its change-times idea is kept as a small part of piece C, so this
  design still has a baseline: the times are measured from GitHub's own pull request and check times
  until the lane records its own.
- **270 and 271** (the link makes catch-ups; the `Changelog:` line allowance): close as superseded. Their
  reviewed points live on in the lane (4.2) and the stamp check (3.3). The line they protect is removed.
- **262** (auto-install and one-card designs): close as superseded by section 6, which keeps its safety
  points. The one-card design is rejected (section 11).
- **251, 258, 259, 260, 264, 267, 268:** nothing changes for them. They keep the legacy form and the
  size rule does not apply to them. Until the lane exists they land as today, with catch-ups.

## 5. Review

- **Rounds.** One full review, then one fix-only round of the fixes, only if round 1 found something
  serious. `DEFAULT_ROUND_CAP` in `review/rounds.ts` goes from 3 to 2. A round he asks for himself
  (the grant on his tap) stays his.
- **The serious classes** replace the list in `SEVERITY_TEST` (`review/core.ts`). The rule that the
  change itself must cause the harm stays word for word. A finding is serious only if, in ordinary use:
  1. **Data loss:** it could lose or corrupt something of his (a message, a tap, a card, a calendar
     entry, a record, money).
  2. **Privacy leak:** it could expose a secret or private information, or widen who or what can reach
     anything.
  3. **Wrong outward action:** it could send, spend, delete or change a calendar wrongly, twice, or
     without his go.
  Everything else is a follow-up: one item per change, not per finding, closed by default unless it
  affects something he uses.
- **What a hold must do.** If round 2 leaves a serious finding, the same step either starts the second
  version (a new branch on a different design; the cut, with its one cut check, is one way to make it)
  or closes the item with a one-line reason. The runner records no hold without one of the two. A
  second version gets its own two rounds once. If it is held too, the item closes and he gets one line:
  what he can't have, and the nearest thing he can.
- **Who sorts.** The seats mark. Cain cannot clear a seat's serious mark.
- **Design documents** get a review kind `design`: one round, comments only, never counted against a
  cap, never a hold. The adopted comments are folded into the document. A design lands through the lane
  like any document (it installs nothing). Building it waits for his yes on the reviewed plan.
- The review rule in the record is rewritten as one current text to match (a record change, not this
  repository).

## 6. Clean changes install themselves

### 6.1 When a change goes alone

All of these, read again right before landing. Any "no", any unreadable answer: a normal Ship card
with one added line, "Shown for your tap because <plain reason>".

1. A clean review of exactly R by the review service: both outside seats answered in every round, no
   stand-in, nothing of the code diff left out, no serious finding left.
2. No tap class (6.2).
3. C passed every required check, and `onlyMain(R, C)` says yes.
4. Every App it installs has rollback armed: Keeper watches it, and its drill has rolled it back on the
   device.
5. Not stopped, not paused for that App, and no other install open.

A change that installs nothing (documents, tests, tools) needs only 1 to 3, lands alone and installs
nothing. There is no daily cap: one install at a time, each watched for 15 minutes, with a pause after
any rollback, bounds it. A cap would only turn into a card.

### 6.2 The changes that keep his tap

Exactly these. Each is decided by something Cain's session cannot write.

1. **Can send outward:** adds or changes code that sends to anyone but him (mail, messages, invites,
   posts, uploads), adds a recipient, or reaches a new host or service.
2. **Can spend money:** adds or changes a paid call, a model or seat, or a spending cap.
3. **Can delete his data:** deletes or overwrites his records, events, mail or files; or changes the
   format of data kept, including a migration, since a rollback cannot safely undo it.
4. **Touches another person's calendar:** writes to the Family calendar or any calendar not his own.
5. **Changes a gate:** anything that decides what lands, installs, is approved or is checked. The
   approved guardrails require this: nothing loosens without his yes, and nothing changes what judges
   it. In paths: `.github/`, `.claude/`, `repository.yaml`, `keeper/`, `surface/`,
   `cain/SHIP_KEY_FINGERPRINT`, and in `cain/rootfs/opt/cain/`: `link/`, `hooks/`, `review/`,
   `security/`, `gate/`, `ship-token.ts`, `guard.ts`, `owner-gate.sh`, `settings.json` and `CLAUDE.md`.

How it is decided, three layers; any one sends the change to a card:

- **Always-tap paths:** fixed text in the installed `link/tap-paths.ts` (itself class 5), checked on both
  ends of a rename. Besides the class 5 paths it names the choke points of classes 1 to 4. In Harness
  today: `outbox.py`, `imip.py`, `net.py`, `family*.py`, `google_cal.py`, `caldav.py`, `migrate.py`,
  `engines.py` and `effects.py`, checked against the code when the list is built.
- **The seats' answers:** both outside seats answer five fixed questions, one per class, `no`, `yes` or
  `unsure`, in every round. Any `yes`, `unsure` or missing answer taps.
- **Mechanical checks** on the diff, by the link: a new dependency, a new host name in code, or a new
  option or secret name taps.

### 6.3 Health check and rollback

From design 262's reviewed points, kept:

- **A PASS names the build.** The App reports its version, build id and the time of the last durable
  write of his. Keeper counts a PASS only for the version and build id in the install token; the old
  version still answering proves nothing.
- **Failed** is Keeper's existing rule: state error, not started twice, liveness failing three times,
  probe failure, or no PASS at 15 minutes.
- **Rollback, in this order:**
  1. Nothing of his written since the backup (every reading older than the backup, no missed poll):
     Keeper restores the App-only backup.
  2. Something of his was written: no restore. The link builds a revert of the change through the lane,
     stamped as the next patch, and installs it. His data stays. A pure revert of a change that went
     alone needs no tap: it puts back reviewed code.
  3. The revert can't be built or fails its checks: he gets one card with the fix ready, "Put back
     <App> to <version>? That loses what was done since <time>", with Keeper's phone page.
- After any rollback, that App's auto-install pauses until a tapped install of it passes, and the same
  head never goes alone again.
- **Stop is written ahead.** The link writes each Stop to Keeper before it says "stopped". An auto
  install needs both copies to say running. The pause and the spent install tokens are Keeper's, so a
  restore of Cain can't erase them.
- **Which Apps.** Harness first, once Keeper watches it. Keeper never (class 5). Cain joins only once a
  Cain watch is proven that avoids the Nov 27 failure (Keeper's backup before the install restarted the
  link that waited on it) and judges health without chat. Until then Cain changes keep a card, one per
  change, as today.

### 6.4 What he hears

One line at the end of the morning message: "Went in by themselves yesterday: Harness 0.29.1 (a
moved event's copy follows it); 2 documents." Built from landed and installed entries only, in the
change notes' words. Nothing went in: no line. A rollback is said the same day, once, by the link:
what was put back, and that nothing of his was lost (or the card above when something would be).

## 7. Size before build

- **The measure** is what one review can show: the characters of the code diff as the review service
  builds it (`review/diff.ts`: tests, documents, lock files and generated files left out). The limit is
  40,000, inside the service's 50,000 room, so tests still fit beside the code.
- **Before:** a Build's text carries one `Piece:` line per piece with its estimate. The Build hook
  (`hooks/remote-trigger.ts`) refuses a Build with no piece line, or a piece over 40,000. A laptop
  session follows the same rule (RELEASING.md Build step 2).
- **During:** a builder that passes the limit stops at a whole piece, opens it, and continues on a
  stacked branch. A stacked pull request names its parent (`Stacked on: #<n>`), is measured from the
  parent's head, and lands only after it.
- **Backstop:** the `pr` check fails a head over the limit with "stack it". Stamp commits, reverts and
  legacy pull requests are exempt.

## 8. The nightly stall check

- **Where:** a scheduled workflow in the record's own private repository, once a night. It runs outside
  every assistant session and off the Pi, uses no model, and is about 100 lines.
- **What it reads:** each open row's wait. `after <date>` that has passed, or `after <item>` that is
  closed, dropped or missing, reopens the row. Any other wait (free text) counts as not checkable and
  reopens too, with that reason.
- **What reopen means:** the wait cleared and the next step prefixed "Reopened <date>: <why>", through
  the record's normal write path. A row owned by a builder or Cain gets a pass that wakes its owner. A
  row that truly waits on him is listed once in his morning message.
- It also lists rows with no step in 14 days to their owner in one pass.
- It keeps no state: a missed night is caught the next night. Its last run time shows on his site.

## 9. What stays exactly as it is

- The two rulesets on main, the one deploy key with write access, and the link as the only writer of
  main, by fast-forward, never forced.
- The required checks `pytest`, `bun` and `pr`, the `secrets` scan, the Windows gate and its acceptances.
- Signed approvals: the Ed25519 Ship key, its committed fingerprint, two-hour tokens, the hook's checks.
- His Ship tap for the tap classes, and his Stop: nothing lands or installs while stopped.
- One merge lane, one landing at a time, and the landing record kept before main moves.
- The privacy check on every review brief and the usage guard.
- Break glass, Keeper's own updates by tap, and build sessions never contacting the owner.

## 10. Migration, in pieces

Each piece is one pull request under 40,000 characters of code diff, built in parallel where no named
dependency exists, installed in line.

| Piece | What | Main files | Needs |
| --- | --- | --- | --- |
| A | Change notes and the new `pr` rules, legacy form kept, the stamp check | `.github/scripts/check_pr.py`, `tests/test_check_pr.py`, RELEASING.md | nothing |
| B | The stamp and `onlyMain`'s note bookkeeping; the drill rule | `link/release.ts`, `link/merge.ts` | the note format (fixed here) |
| C | The lane: candidate push, pending checks, hand-backs, landing C, the tag | `link/lane.ts`, `link/main.ts` | B |
| D | Card from notes; the `install` token kind; Ship job steps 1 and 3 | `link/core.ts`, `ship-token.ts`, `hooks/remote-trigger.ts`, `link/ship-pass.ts` | C |
| E | Two rounds, the three classes, the class questions, holds name a successor, the design kind | `review/rounds.ts`, `review/core.ts`, Cain's `CLAUDE.md` | nothing |
| F | Size before build and the size backstop | `hooks/remote-trigger.ts`, `check_pr.py` | A |
| G | The nightly stall check | the record's repository | nothing |
| H | The auto decision: tap paths, seats' answers, mechanical checks | `link/autogo.ts`, `link/tap-paths.ts`, `review/` | D, E |
| I1 | Harness reports version, build id and last write; Keeper watches it | `harness/app/harness/`, `link/ship-pass.ts` | nothing |
| I2 | Keeper: the no-loss rule, the revert route, Stop copy and pause | `keeper/`, `link/` | I1 |
| J | The daily line; a replay over the 75 tapped changes | `link/core.ts`, a tool | H, I2 |
| K | Remove the legacy form and Build step 10 once no legacy pull request is open | `check_pr.py`, RELEASING.md | all |

A, E, F, G and I1 start now, side by side. After D, one first use from empty on the device: a
documents-only change and a Harness patch through the whole lane, with the real review service and the
real link together. Cain under Keeper is its own later piece, started when Harness's watch has passed.

## 11. Alternatives considered

| Alternative | Why rejected |
| --- | --- |
| GitHub merge queue | Not offered for a personally owned repository; it merges as GitHub, which the main ruleset refuses on purpose |
| A release job in Actions after merge | Needs a second writer of main (the deploy key in Actions) or a commit on main that CI never checked |
| Keep per-PR versions; the link does catch-ups (design 270) | Keeps the clash; one CI run per waiting change per landing; a large guarded write path for bookkeeping that need not exist |
| One card for everything ready | Its review found a consent hole (a tap covering changes he never saw); saves taps only when changes are ready together |
| Narrow auto-install by allow-list (design 262) | Saved about 1 tap in 15 over six parts. Its safety points are kept; its scope is not |
| Batch several changes per candidate | Fewer CI runs, but a failed install or rollback no longer names one change. Not needed at today's rate |
| Versions from tags only | Home Assistant offers an update only when `config.yaml`'s version changes on main |
| A daily install cap | A limit with no standard behind it; one at a time plus the pause after a rollback bounds harm |

## 12. Measures of success

| Measure | Today | Target |
| --- | --- | --- |
| Review rounds per shipped change | 2.4 | 2 or fewer |
| Held at the cap, per 30 days | about 70 | under 10, each with a successor or closure the same day |
| Pull requests that retry an earlier one | 1 in 3 | under 1 in 10 |
| Catch-up jobs per landing | one per waiting change, 10 to 40 minutes each | none for bookkeeping |
| Waiting pull requests claiming the same version | 4 on Cain today | 0, by construction |
| Ship taps | about 99 in 30 days, 75 of 75 yes | tap classes only; 5 or fewer a week |
| Open to installed | median 2.6 hours, longest 165 | median under 1 hour for clean changes; none over 24 without a named reason |
| Code diffs over 40,000 characters | 5 of 8 waiting | 0 new |
| Dead waits each morning | 40 | 0 |
| Items with no step in 14 days | 94 of 150 | under 15 |
| Rollbacks that lost something of his | not measured | 0 |
| Build effort on the harness itself | about 70% | under 40% |

## 13. Risks and what is not verified

- **Not verified:** that a push made with the deploy key runs the `pull_request` and
  `pull_request_target` workflows. Piece C proves it first with a scratch pull request; until then the
  ten-minute "no run" rule bounds the cost.
- **Not verified:** that the rulesets let the deploy key push tags. The tag is not a gate; without it,
  the landing record holds the same facts.
- **Not verified:** whether Keeper is armed on the device today. Keeper watches no App today
  (`KEEPER_WATCHES` is empty). Until Harness is watched and drilled, clean Harness changes still get a
  card, so the tap count falls only as pieces I1 and I2 land. This is the largest risk to the target.
- **Cain stays on cards** until a Cain watch is proven. Most changes touch Cain (79 of the last 120), so
  the tap target depends on that later piece.
- **Fewer rounds** let more follow-up defects reach main. Health checks and rollback bound the harm.
- **Text in a diff can try to talk the seats round** on the tap questions. The always-tap paths and the
  mechanical checks do not read text, so they are the backstop.
- **Two implementations of the stamp** (TypeScript in the link, Python in the `pr` check) can disagree.
  A disagreement fails the candidate's checks and hands it back: safe, but a stall until fixed.
- **The round cap option.** If his App option `review_round_cap` is set to 3, it stays 3 until he
  changes it. It was not read here (reading Cain's App info prints secrets).
- **Revert-forward** assumes the bad version leaves the link running. A Harness failure does; a Cain
  failure may not, which is one more reason Cain waits.

## 14. Questions for the outside reviewers

1. The stamp is made on a candidate pushed to the pull request's own branch, so CI checks the exact
   commit that lands and main keeps one writer. Is there a simpler binding that keeps both properties?
2. Are always-tap paths, both seats' answers to five fixed questions, and mechanical checks for new
   hosts, dependencies and secrets enough to keep sending, spending, deleting and other people's
   calendars on his tap? What cheap layer is missing?
3. Rollback restores only when nothing of his was written since the backup, and otherwise reverts
   forward through the lane. Where does that order fail, given that format changes and migrations keep
   a tap?
4. Holds are limited to data loss, a privacy leak and a wrong outward action. Does leaving "fails
   silently" to the health check and the nightly check open a real gap?

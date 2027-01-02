# Design: how a change is built, reviewed, versioned and shipped

Dec 20, 2026. One document, no code. The owner said yes to redesigning this flow to modern practice.
Nothing here is built until he approves the reviewed plan. It replaces three open designs (pull
requests 262 and 270, and the one-card design on 262's branch) and keeps their reviewed safety points.
Revised after its outside review (section 15).

## 0. In short

1. A pull request no longer steps a version or writes the CHANGELOG. It adds one small change note.
2. The link stamps versions when a change lands, on a candidate commit that CI checks before main
   moves. Two waiting changes can no longer clash on a version.
3. One lane, one transaction per change: stamp and test, land, install exactly that commit, watch,
   complete or recover, then the next change. Only a real content conflict goes back to a builder.
4. Review is one full round and one fix-only round. Only six serious classes hold a change (section
   5), and a hold must start the second version or close the item in the same step.
5. A clean change installs itself, with a health check and a code-only rollback: the previous code
   goes back as the next version (6.3) and his data is not touched. His tap stays only for changes that can send outward, spend
   money, delete his data or touch another person's calendar, plus changes to the gates themselves.
6. Failed CI, a failed commit binding or an incomplete review never lands, tap or no tap.
7. Size is planned before a Build starts: one outside review must see everything that affects a release.
8. A nightly job outside any assistant session reopens open items whose wait has closed or passed.

## 1. The problems, measured

Last 30 days, from the record and GitHub:

- **Review rounds.** About 480 rounds on about 200 pull requests, 2.4 a change. About 70 were held at
  the three-round cap and about 87 shipped. One pull request in three was a retry of an earlier one.
- **The tap guards nothing measurable.** About 99 Ship taps; since Dec 1 he answered "Ship" 75 times
  out of 75.
- **Versions clash by construction.** Each pull request carries its own version step, CHANGELOG
  section and `Changelog:` line (`check_pr.py` rules 3 and 4). Today four open pull requests (251,
  259, 264, 265) all claim Cain 0.32.0, and two claim the next Harness versions. Every landing forces
  a catch-up of each waiting change (RELEASING.md Build step 10): a cloud job of 10 to 40 minutes.
- **Wait, not work.** Median open-to-merged is 2.6 hours; the longest was 165.
- **Size found late.** Two changes (about 354 KB and 250 KB) were built whole, then split into eight
  parts each. Five of the eight code pull requests waiting today have more than 40,000 characters of
  code diff, so no single review saw all their code.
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
| 5 | Review round 1, full, on the runner's own diff. Seats mark serious findings by the six classes and answer the tap questions | Review service (root), two outside seats |
| 6 | Only if something serious: the builder fixes it; round 2 checks only the fixes | Builder, review service |
| 7 | Clean and no tap class: joins the lane. Tap class: Ship card for R; his tap puts it in the lane. Held: second version started or item closed, same step | The link decides; Cain posts only the card |
| 8 | Lane: C = R, merged with N if behind, plus the stamp. Pushed to the pull request's own branch as a compare-and-swap on exact commits. CI runs on C | Link |
| 9 | Land: the absolute requirements (6.1) hold for exactly R, N and C. Main is fast-forwarded to C; the landing is recorded; a tag is pushed | Link, with the deploy key |
| 10 | Install exactly C: the token binds App, version, build id and C. Keeper watches each armed App for 15 minutes. Main takes no other release-affecting commit until this closes | Link, Cain, Ship job, Keeper |
| 11 | A failed watch puts back the previous code by a revert through the lane, data untouched (6.3). That App's auto-install pauses until a tapped install of it passes | Keeper, link |
| 12 | One line in the morning message lists what installed, in the change notes' words | Link |
| 13 | Each night, dead and passed waits are reopened | Scheduled job in the record's repository |

## 3. Versions stamped at landing

### 3.1 Change notes

A pull request that changes an App's shipped files adds exactly one note:
`changes/<app>/<branch-slug>.md`, where `<app>` is `harness`, `cain` or `keeper`. The folder sits at
the repository root, outside every App folder, so it is never shipped. The file:

```
bump: patch
- What he will notice, in plain words.
- One more bullet if needed.
```

`bump` is `patch`, `minor` or `major`. The text is what the CHANGELOG will show. File names are unique
per branch, so two notes never conflict. A pull request leaves `version:` in `config.yaml`, the
`io.hass.version` label in the `Dockerfile` and `CHANGELOG.md` exactly as main has them. A drill
release is a note alone, so the drill rule checks for exactly one note file and the probe untouched.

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
the main it lands on. Two changes can never take the same version. The stamp exists twice (TypeScript
in the link, Python in the `pr` check); both are tested against one shared set of golden test vectors.

### 3.3 What replaces check_pr.py's version and Changelog rules

`check_pr.py` stays main's copy, run by `pull_request_target`, reading the pull request only with git.

- **Rule 3 becomes the note rule.** An App whose shipped files changed has exactly one new note in
  `changes/<app>/`, whose name is not on main, which parses (`bump` first, text after, no em dash, at
  most 1,500 characters). Its version line, label and CHANGELOG are unchanged: an unstamped head is
  compared with its own merge base with main, so a landing elsewhere never fails a waiting head; a
  stamped candidate is compared with main now. A change to `repository.yaml` needs a note. A note with
  no shipped change is allowed (a drill release).
- **Rule 4 (the `Changelog:` line) is removed.** The card never shows the description, and the review
  is bound to R by the review service. The four template headings are still checked.
- **Rule 1 (up to date) applies only to a stamped candidate.** A waiting head may fall behind main.
- **New: the stamp check.** When the head is a stamp commit (the exact message, its `Main:` trailer equal
  to main now), the check recomputes the stamp from the parent's tree in Python and requires C to equal
  it byte for byte, with no other path different from the parent. This is a second implementation,
  written apart from the link's TypeScript.
- **No legacy path in the lane.** A pull request opened before this rule either lands as today (today's
  rules, today's path) or is re-cut to add a note, a small edit. The lane, `onlyMain` and the stamp
  check know only the note form.
- Rules 5 (the PC worker's guard and `POLICY_VERSION`) and 6 (required checks keep reporting) are
  unchanged.

### 3.4 The approval and the install stay bound to exact commits

- **His tap** (tap classes only) signs R, as today: a `ship1` token of kind `ship` for the pull request
  and head R. The card names each App and the kind of step from the notes, and the version it gets if
  it lands now.
- **The landing** goes only when `onlyMain(R, C)` says yes. `onlyMain` learns the note bookkeeping: C
  differs from R only by merges of main and exactly the stamp computed from the notes. It checks exact
  commits: the `Reviewed-head` trailer is R, the `Main` trailer is N, and C is the very commit CI
  passed. It keeps every guard it has: one merge base, no criss-cross, whole tree entries compared,
  attributes and config pinned, fails closed. The `pr` check judges the same bytes in Python. The
  landing record (`/data/link/landings.jsonl`) is kept before main moves, as today.
- **The install token** is a new kind, `install`, signed by the same Ship key: pull request, R, C, each
  App with its version and build id at C, `via` (`tap` or `auto`), and an expiry. The hook
  (`hooks/remote-trigger.ts`), the Ship pass and Keeper accept only this kind for an install. The Ship
  job's step 1 takes C by its commit id, never "main", and refuses if the build id it computes there is
  not the token's. Main cannot have moved on: the lane holds it until the install closes (4.2).
- **The connector-check line** for Cain's managed settings names R and the settings digest. The stamp
  never touches `settings.json` (the stamp check refuses it), so the Ship job compares the digest at C.
- **The build id** is a hash of the App's shipped files (Harness already has `buildid.py`).
- **The tag** `<app>-<version>` is pushed on C by the link, as a record. It is not a gate.

## 4. The lane, instead of a merge queue

### 4.1 Why not GitHub's merge queue

GitHub offers its merge queue only to organizations; this repository is owned by a personal account.
Even if moved, the queue merges as GitHub itself, which the ruleset "Only Cain's link updates it"
refuses on purpose. So the repository keeps its own lane, built the way a merge queue works: test the
exact commit that will land, land it as a fast-forward, one at a time.

### 4.2 How the lane works

- **One lane, one transaction per change.** Stamp and test C, land C, install exactly C, watch, complete
  or recover, then admit the next change. Main does not advance to another release-affecting commit
  while an install is open. Order: a fix for a live serious defect first, then oldest ready. A change
  waiting for his tap is not in the lane, so it never blocks clean changes behind it.
- **States** in `/data/link/lane.jsonl` (root's, 0600, appended and synced): building, pending checks,
  landing, landed, installing, watching, complete, recovering, handed back. A change that installs
  nothing (documents, tests, tools) goes from landed straight to complete.
- **Every state has a deadline** from its recorded start: pending checks as below, landing 5 minutes,
  installing 20, watching 15, recovering 20. A passed deadline moves the change to handed back (before
  main moved) or to recovering (after). Recovering that runs out gives him the card in 6.3.
- **Reconciled against the device** at every link start and on a two-minute timer: the lane asks which
  version and build id each App runs and what Keeper has accepted, then continues from the true state.
  A spent or expired token never leaves an install open: the device runs C's build (keep watching) or
  it does not (recover).
- **Recovery belongs to the open transaction** and is never blocked by its own lock.
- **Compare-and-swap on exact commits.** Every push and every fast-forward names the commit it expects
  to replace: the branch at R (or the head the lane last pushed), main at N, and C as the commit CI
  passed. The push to the pull request's branch keeps design 270's reviewed points: the destination is
  the literal `refs/heads/claude/` plus a strictly checked name; one refspec, checked again just
  before git runs; the new commit's first parent is the expected head; no tags followed; config and
  hooks off; every other remote ref unchanged after each push, tested against a real bare remote.
- **A builder push while the change is in the lane** fails the lane's next swap. The change is handed
  back and the builder's newer work is kept, never overwritten. It needs its own review.
- **Pending checks are a state.** After the push, the lane reads the required checks on C as the
  landing does. All passed: land. Failed or cancelled: handed back. No run 10 minutes after the push,
  or not all passed after 30: handed back.
- **Handed back** means: the branch is put back to R only if it still holds the lane's own head, the
  change leaves the lane with the failing check or conflict named, and the builder repairs it. The
  repair gets a fix-only review of its diff. A change handed back 3
  times is parked with its reasons and cannot rejoin by itself, so it can't hold the head of the lane.
- **Stop and admission are serialized.** One lock covers both. A step (push, landing, install) is
  admitted only under the lock with Stop off. Stop is reported to him as effective only once any
  admitted step has reached a known boundary: pushed or refused, main moved or not, install complete
  or put back. Nothing new moves while Stop is on. A Stop after his tap voids that tap.
- **Budgets:** each git call 60 seconds and 1 GiB; work that runs out is handed back.

### 4.3 What happens to the waiting pull requests

- **265** (side-by-side catch-ups, change times): held after its third round. It does not land; the
  lane takes over its purpose. Piece C keeps its change times as this design's baseline.
- **270, 271 and 262:** close as superseded. Their reviewed points live on in the lane (4.2), the stamp
  check (3.3) and section 6. The one-card design is rejected (section 11).
- **251, 258, 259, 260, 264, 267, 268:** they land as today, with catch-ups and his tap, or are re-cut
  to add a note. The size backstop does not apply to them, and they never install alone (section 7).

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
  4. **Silent failure** that results in one of the three harms above: a dropped message, a lost tap,
     an abandoned scheduled action, with nothing reporting it.
  5. **Wrong change:** anything that lets a change land or install other than the one reviewed and
     approved.
  6. **Stuck transaction:** a landing or install that can block forever or cannot recover.
  Everything else is a follow-up: one item per change, not per finding, closed by default unless it
  affects something he uses.
- **What a hold must do.** If round 2 leaves a serious finding, the same step either starts the second
  version (a new branch on a different design) or closes the item with a one-line reason. The runner records no hold without one of the two. A
  second version gets its own two rounds once. If it is held too, the item closes and he gets one line:
  what he can't have, and the nearest thing he can.
- **Who sorts.** The seats mark. Cain cannot clear a seat's serious mark.
- **Design documents** get a review kind `design`: one round, comments only, never counted against a
  cap, never a hold. The adopted comments are folded into the document. A design lands through the lane
  like any document (it installs nothing). Building it waits for his yes on the reviewed plan.
- The review rule in the record is rewritten as one current text to match.

## 6. Clean changes install themselves

### 6.1 What must hold to land, and what lets a change go alone

**Absolute requirements.** Read again right before landing. If one fails, the change does not land,
tap or no tap. It waits or is handed back. A tap is consent; it does not establish integrity.

1. A complete review of exactly R by the review service: both outside seats answered in every round,
   no stand-in, nothing release-affecting left out of the diff (section 7), no serious finding left.
2. C passed every required check.
3. `onlyMain(R, C)` says yes on the exact commits (3.4).
4. Not stopped.

**Going alone** needs all of these too. Any "no", any unreadable answer: a normal Ship card with one
added line, "Shown for your tap because <plain reason>". These are the only things a card covers.

5. No tap class (6.2).
6. Every App it installs has rollback armed: Keeper watches it, and its drill has put the previous
   version back on the device.
7. Auto-install is not paused for that App.

A change that installs nothing needs only 1 to 5 and lands alone. There is no daily cap: one
transaction at a time and a pause after any rollback bound it.

### 6.2 The changes that keep his tap

Exactly these. Each is decided by something Cain's session cannot write.

1. **Can send outward:** adds or changes code that sends to anyone but him (mail, messages, invites,
   posts, uploads), adds a recipient, or reaches a new host or service.
2. **Can spend money:** adds or changes a paid call, a model or seat, or a spending cap.
3. **Can delete his data:** deletes or overwrites his records, events, mail or files; or changes the
   format of data kept, including a migration, since a rollback cannot safely undo it.
4. **Touches another person's calendar:** writes to the Family calendar or any calendar not his own.
5. **Changes a gate:** anything that decides what lands, installs, is approved or is checked. In paths: `.github/`, `.claude/`, `repository.yaml`, `keeper/`, `surface/`,
   `cain/SHIP_KEY_FINGERPRINT`, and in `cain/rootfs/opt/cain/`: `link/`, `hooks/`, `review/`,
   `security/`, `gate/`, `ship-token.ts`, `guard.ts`, `owner-gate.sh`, `settings.json` and `CLAUDE.md`.

How it is decided, four layers, all deterministic but the seats; any one sends the change to a card:

- **Always-tap paths:** fixed text in the installed `link/tap-paths.ts` (itself class 5), checked on both
  ends of a rename. Besides the class 5 paths it names the choke points of classes 1 to 4. In Harness
  today: `outbox.py`, `imip.py`, `net.py`, `family*.py`, `google_cal.py`, `caldav.py`, `migrate.py`,
  `engines.py` and `effects.py`, checked against the code when the list is built.
- **Callers and inputs of the choke points:** the same file holds a small maintained map of the modules
  that call a choke point or feed it (who is sent to, which calendar, when, how often). A change to a
  mapped module taps. A changed file whose relationship to the choke points the map does not state
  taps: unknown means tap.
- **Mechanical checks** on the diff, by the link: any lockfile or dependency change, a new host name, a
  new option, and diff heuristics: a new network client, a mail, calendar or delete call, a new
  environment or secret read, a model or price constant. A diff the check cannot parse taps.
- **The seats' answers:** both outside seats answer five fixed questions, one per class, `no`, `yes` or
  `unsure`, in every round. Any `yes`, `unsure` or missing answer taps. A seat's answer can only add a
  tap, never remove one. The seats' prompts keep diff text quarantined as data, never instructions.

Runtime guards stay: the outbox's own authorization and duplicate protection.

### 6.3 Health check and rollback

- **A PASS names the build.** The App reports its version and build id. Keeper counts a PASS only for
  the version and build id in the install token; the old version still answering proves nothing.
- **Failed** is Keeper's existing rule: state error, not started twice, liveness failing three times,
  probe failure, or no PASS at 15 minutes. During the watch Keeper also checks cheap invariants the App
  reports: outbox or queue depth, error count, dead letters. An anomaly against the reading taken
  before the install fails the watch: a process can be up and silently dropping work.
- **Rollback is a revert through the lane** (settled Dec 22). The old image can't be put back alone: our
  Apps are built on the device, an update always builds the store's version and drops the old image, and
  the only copy of the old code is in the App backup, whose restore replaces its data too. So on a failed
  watch the link builds a revert of the change inside the open transaction, stamped as the next patch, and
  installs it without a tap: it puts back reviewed code. His data is not touched. The failed version keeps
  running meanwhile, so Keeper pages at the failure, and again if no later install is seen in 20 minutes.
  This is safe because a change that alters the format of kept data, or migrates it, is tap class 3 and
  never goes alone. If such a tapped change fails its watch, nothing is put back alone: he gets the card
  below. If the revert fails too: his card, fix ready.
- **No automatic data restore.** Restoring data is only ever his card: "Put back <App>'s data from <time>? That loses what
  was done since", with Keeper's phone page.
- **Outward actions are recorded outside the rollback boundary.** Pending and done sends, invites and
  deletes are kept where no rollback or restore rewinds them, so a send is never replayed.
- After any rollback, that App's auto-install pauses until a tapped install of it passes, and the same
  head never goes alone again.
- **Stop is written ahead.** The link writes each Stop to Keeper before it says "stopped" (and see
  4.2). An auto install needs both copies to say running. The pause and the spent install tokens are
  Keeper's, so a restore of Cain can't erase them.
- **Which Apps.** Harness first, once Keeper watches it. Keeper never (class 5). Cain joins only once a
  Cain watch is proven that avoids the Nov 27 failure, judges health without chat, and recovers with
  the link itself down. Until then Cain changes keep a card, one per change, as today.

### 6.4 What he hears

One line at the end of the morning message: "Went in by themselves yesterday: Harness 0.29.1 (a
moved event's copy follows it); 2 documents." Built from landed and installed entries only, in the
change notes' words. Nothing went in: no line. A rollback is said the same day, once, by the link:
what was put back, and that his data was not touched.

## 7. Size before build

- **The measure** is everything that affects a release: the characters of the diff as the review
  service builds it (`review/diff.ts`), with only tests and documents left out. Lock files count (and
  tap, 6.2). A generated file is left out only when CI regenerates it from the reviewed inputs and
  finds no difference. The limit is 40,000, inside the service's 50,000 room, so tests still fit.
- **Before:** a Build's text carries one `Piece:` line per piece with its estimate. The Build hook
  (`hooks/remote-trigger.ts`) refuses a Build with no piece line, or a piece over 40,000. A laptop
  session follows the same rule (RELEASING.md Build step 2).
- **During:** a builder that passes the limit stops at a whole piece, opens it, and continues on a
  stacked branch. A stacked pull request names its parent (`Stacked on: #<n>`) and is measured from
  the parent's head.
- **A stacked review binds to the parent's exact commit.** The child lands only if that reviewed parent
  commit is an ancestor of main. Otherwise the changed delta is rebuilt on what landed and gets a
  fix-only review, so discarded parent code never rides in on a child.
- **Backstop:** the `pr` check fails a head over the limit with "stack it". Stamp commits and reverts
  are exempt. Legacy pull requests are exempt too, but no single review saw all of them, so they get
  no auto-install.

## 8. The nightly stall check

- **Where:** a scheduled workflow in the record's own private repository, once a night. It runs outside
  every assistant session and off the Pi, uses no model, and is about 100 lines.
- **What it reopens:** `after <date>` that has passed, or `after <item>` that is closed, dropped or
  missing. A wait typed as his approval or a safety hold is never cleared by this job.
- **Free-text waits are not reopened and wake no one.** They go into one needs-triage line in his
  morning message, each item at most once in 7 days (the date last listed is written on the row).
- **What reopen means:** the wait cleared and the next step prefixed "Reopened <date>: <why>", through
  the record's normal write path. A row owned by a builder or Cain gets a pass that wakes its owner. A
  row that truly waits on him is listed once in his morning message.
- It also lists rows with no step in 14 days to their owner in one pass.
- It keeps no state of its own: a missed night is caught the next night. Its last run time shows on
  his site.

## 9. What stays exactly as it is

- The two rulesets on main, the one deploy key with write access, and the link as the only writer of
  main, by fast-forward, never forced.
- The required checks `pytest`, `bun` and `pr`, the `secrets` scan, the Windows gate and its acceptances.
- Signed approvals: the Ed25519 Ship key, its committed fingerprint, two-hour tokens, the hook's checks.
- His Ship tap for the tap classes, and his Stop: nothing lands or installs while stopped.
- One lane, one change at a time, and the landing record kept before main moves.
- The privacy check on every review brief and the usage guard.
- Break glass, Keeper's own updates by tap, and build sessions never contacting the owner.

## 10. Migration, in pieces

Each piece is one pull request under 40,000 characters, built in parallel where no named dependency
exists, installed in line. Every piece ships dark: new producers and consumers are installed with
today's release path, with the new behaviour off. Nothing new can strand the path that installs it.

| Piece | What | Main files | Needs |
| --- | --- | --- | --- |
| A | Change notes and the new `pr` rules, today's form still accepted, the stamp check, golden vectors | `.github/scripts/check_pr.py`, `tests/test_check_pr.py`, RELEASING.md | nothing |
| B | The stamp and `onlyMain`'s note bookkeeping with exact commits; the drill rule | `link/release.ts`, `link/merge.ts` | the note format (fixed here) |
| C | The lane transaction, off: candidate push, compare-and-swap, states and deadlines, hand-backs and parking, landing C, the tag | `link/lane.ts`, `link/main.ts` | B |
| D | Card from notes; the `install` token kind and its consumers; Ship job steps 1 and 3; Stop serialized | `link/core.ts`, `ship-token.ts`, `hooks/remote-trigger.ts`, `link/ship-pass.ts` | C |
| E | Two rounds, the six classes, the class questions with diff text quarantined, holds name a successor, the design kind | `review/rounds.ts`, `review/core.ts`, Cain's `CLAUDE.md` | nothing |
| F | Size before build, the release-affecting measure, stacked binding, the size backstop | `hooks/remote-trigger.ts`, `review/diff.ts`, `check_pr.py` | A |
| G | The nightly stall check with the needs-triage line | the record's repository | nothing |
| H | The auto decision: tap paths, the caller map, mechanical checks and heuristics, seats' answers | `link/autogo.ts`, `link/tap-paths.ts`, `review/` | D, E |
| I1 | Harness reports version, build id and invariants; outward actions recorded outside the rollback boundary; Keeper watches it | `harness/app/harness/`, `link/ship-pass.ts` | nothing |
| I2 | The revert through the lane; Keeper: no restore for named Apps, the pause and second page (drafted), the invariant watch, the Stop copy | `link/lane.ts`, `keeper/` | C, I1 |
| J | The daily line; a replay over the 75 tapped changes | `link/core.ts`, a tool | H, I2 |
| K | Remove today's form from the `pr` check, and Build step 10, once no legacy pull request is open | `check_pr.py`, RELEASING.md | all |

A, E, F, G and I1 start now, side by side. The lane is switched on only after an end-to-end test of
A to D on the device, from empty: a documents-only change and a Harness patch through the whole
transaction, with the real review service and the real link. Until it passes, every change lands and
installs as today. Going alone is switched on later, after H, I2 and a rollback drill. Cain under Keeper is its own later piece, started when Harness's watch has passed.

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
| A lane-owned candidate ref | The required `pull_request` checks would not run on it. Compare-and-swap on exact commits closes the race it aimed at |
| Automatic data restore on rollback | Polling cannot prove nothing was written, and a restore can replay a send |
| Landing and install as two lanes | Main could move between the token and the install, so a different build could start |
| A daily install cap | A limit with no standard behind it; one at a time plus the pause bounds harm |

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
  ten-minute "no run" rule bounds the cost. This is also why candidates stay on the pull request's own
  branch.
- **Not verified:** that the rulesets let the deploy key push tags. The tag is not a gate.
- **Settled Dec 22, from the Supervisor's source, not tried on the device:** a previous version's image of
  a local App can't be put back without its data, so the revert through the lane is the route. Its cost is
  time: the checks and a build on the device, with the failed version running meanwhile. The drill
  measures it before anything goes alone.
- **Not verified:** whether Keeper is armed on the device today. Keeper watches no App today
  (`KEEPER_WATCHES` is empty). Until Harness is watched and drilled, clean Harness changes still get a
  card. This is the largest risk to the tap target.
- **Cain stays on cards** until a Cain watch is proven. Most changes touch Cain (79 of the last 120), so
  the tap target depends on that later piece.
- **Code-only rollback** assumes the old code reads what the new code wrote. Format changes are tapped;
  a changed meaning of an existing field rests on the seats.
- **The caller map can go stale.** Unknown means tap, so a stale map costs cards, not safety.
- **One transaction at a time is slower:** each Harness install holds the lane about 20 minutes.
- **Fewer rounds** let more follow-up defects reach main. Health checks and rollback bound the harm.
- **Two implementations of the stamp** can disagree. Golden vectors catch it in CI; on a real
  candidate it hands back, then parks.
- **The round cap option.** If his App option `review_round_cap` is set to 3, it stays 3 until he
  changes it. It was not read here.

## 14. Questions asked of the outside reviewers

Answered by both, and folded in: the binding stays, with exact commits (3.4, 4.2, 11); the tap layers
were not enough (6.2); restore-then-revert fails at proving no write and at replayed sends (6.3);
silent failure was a real gap (section 5, 6.3).

## 15. Review record

Outside design review, Dec 20, 2026, by ChatGPT (6.2 Sol High) and Gemini. Both: approve with
changes. One round, comments only, folded in above. No hold.

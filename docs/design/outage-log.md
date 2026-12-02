# An outage log with tracked numbers

Status: design only. Nothing here is built. Section 12 lists the work that would follow, each on
the owner's go. Round 1 of review placed the log in the private record and gave every number a
written definition. Round 2 adopted seven points; each is closed under its own heading, numbered
as the review numbered them:

| Review point | Closed in |
|---|---|
| 1. Nothing outage-derived on the public snapshot | Section 3 |
| 2. Change failure rate cohort | Section 7 |
| 3. Inputs complete or null | Section 6 |
| 4. Append-only lifecycle | Section 4 |
| 5. Honest detection numbers | Section 8 |
| 6. Validation point for the real log | Section 5 |
| 7. Check status per incident | Section 9 |

The goal, in the owner's words: every incident gets a short blameless write-up, then the smallest
test or check that would have caught it, then a tracked number, so improvement is shown by numbers
trending rather than claimed.

Paths are relative to this repository's root unless they start with `state/`, which is in the
record. "The record" is the private repository Cain's record keeper writes
(`cain/rootfs/opt/cain/record/main.ts`, `core.ts`); "the keeper" is that record keeper; "the
exporter" is `surface/export`.

## 1. Rules this design keeps

- No new service, store, account, key, scheduled job, timer, cap or approval.
- Reuse the paths that exist: the keeper's existing `append` op for writing.
- Plain words in every entry: no em dashes, no names but the Apps'.
- Blameless: an entry says what the system did and what let it through, never who slipped.
- Nothing is guessed. A fact not known yet is `pending`; a fact that will never be known is
  `unknown`. Both are explicit values (section 4).
- **Nothing outage-derived reaches the public site snapshot**: no entry text, no count, no median,
  no open-incident line, no field at all (section 3).

## 2. Where the log lives and who writes it

**In the private record, at `state/outages.jsonl`, written only through the keeper's existing
`append` op.** Not in this repository.

Why: this repository is public. A log here would show, entry by entry, when the home system failed,
when it was noticed and when it was fixed, which together say when the owner was home or away. The
record is already private, already has one writer, and `append` already adds lines at the end of a
file under `state/`, a path requests may write.

Who writes:

- **Cain**, through `/opt/cain/record.sh submit` with an `append` op, as he does for any record
  change. A laptop session may do the same through `cain/tools/record-send.ts`.
- **Cloud Build sessions cannot reach the record.** A Build that adds a check names it in its final
  report (the test file and the test's name); Cain appends the `check` event (section 9).
- **The incident is opened when the problem is noticed**, with only the facts known then
  (section 4). Later facts are later events.

What this repository holds instead: the schema, the fold, the number code and their tests, run in
CI against a **synthetic fixture log** (`surface/export/fixtures/outages.jsonl`) that describes no
real event. CI never reads the real log.

## 3. Review point 1: nothing outage-derived on the public snapshot

**Decision: the public site snapshot carries no outage-derived data at all.** Not aggregates, not
small exact counts, not open-incident lines, not a version bump that adds a field for them.

Why: the snapshot is uploaded again and again. Even a single count such as "open now: 1" or
"incidents this window: 3", compared between two uploads, says the home system went down or came
back between them, and so roughly when. Small exact counts are as revealing as times. No rounding
or threshold rule was found that closes this, so nothing is sent.

**The earlier plan to publish aggregates in the snapshot (a `numbers` field, snapshot version 4,
a "How it's going" block on the Roadmap screen) is removed.** The snapshot keeps its current
version and shape. The exporter's privacy filter needs no change for this design, and one test
(section 11, test 1) pins that its output has no outage field.

**Where the numbers are shown: a private view only.** The report in section 10 is a read-only
command over a record checkout and a repository checkout. It prints to the terminal of whoever runs
it; it never signs, writes, uploads or puts anything. The owner reads it there, or Cain runs it when
the owner asks and sends the output in their existing private chat. Nothing is scheduled.

**Any public release later needs the owner's own decision on a written disclosure policy.** That
policy would have to say which numbers, at what granularity, how often, and why comparing two
releases of them says nothing about when the home was empty. Until the owner has decided on such a
policy in writing, no outage number leaves the private view. Writing that policy is not part of
this design.

## 4. Review point 4: the append-only lifecycle

### Event records

`state/outages.jsonl` holds one JSON object per line, oldest append first. Lines are never edited or
removed: every change is a new event. Each event carries:

- `id`: the **stable incident id**, `out-YYYYMMDD-N` (the UTC date the incident was opened and a
  counter for that day, chosen once by the writer and never reused). Every event about one incident
  carries the same id.
- `event`: one of `opened`, `noticed`, `restored`, `check`.
- `recorded`: when this event was written, `YYYY-MM-DD HH:MM UTC`.
- the fields that event type may carry, below. Any field it omits is untouched.

| Event | Fields it may carry |
|---|---|
| `opened` | `title`, `started`, `found_by`, `caused_by`, `what_happened`, `how_found`, `seed` |
| `noticed` | `noticed`, `found_by`, `how_found` |
| `restored` | `restored`, `caused_by`, `what_happened` |
| `check` | `check` (section 9) |

Times are `YYYY-MM-DD HH:MM UTC`, minute precision. `found_by` is `the system` (an alarm, a check,
Keeper) or `the owner`. `caused_by` is an App and version (`Cain 0.13.3`) or `not a release`.

### Opening needs only facts known then

An `opened` event needs only `id`, `recorded`, `title` and `started`. Every other field may be
absent or carry an explicit value:

- `pending`: not known yet, expected later (a cause not yet traced, a restore not yet done).
- `unknown`: will never be known (a time nobody saw).

`started` may itself be `pending` or `unknown`. A later event of any type may restate a field its
type carries, which is how a `pending` becomes a value. No field is ever guessed to fill a gap.

### Fold at the cutoff, latest wins

Every reader (the report, the tests) folds the log the same way:

1. The **cutoff** is the report's `made_at`. Only events with `recorded` before the cutoff are read.
2. Events are grouped by `id`.
3. Within an id, each field takes the value from the **latest** event that carries it, latest
   meaning the later line in the file. Fact times inside events (`started`, `noticed`, `restored`)
   never decide precedence; only file position does.
4. An id is an incident at the cutoff only if it has at least one `opened` event before the cutoff.
   An id with other events but no `opened` before the cutoff makes the fold invalid (section 5).
5. An incident is **resolved** when its folded `restored` is a time, and **open** otherwise.

Consequences:

- **Out-of-order events** fold to the same result as the natural order: a `restored` appended before
  the `noticed` for the same id gives the same folded incident, because fields are independent and
  only file position between events carrying the same field matters.
- **Duplicate events** (the same event appended twice, for example a retried submit) fold to the
  same result as one copy, because restating a value leaves it as it was.
- A correction is simply a later event restating the field.

### Seed entries with an unknown start

An incident whose folded `started` is `unknown` or `pending` is **not assigned to any window**. It
is never placed in a made-up window from its `recorded` time or a guessed date. It still appears in
the open count if it is open, and the report tallies it on its own line, "not in a window: N"
(section 10).

## 5. Review point 6: the validation point for the real log

**One schema, three users.** The event schema is one module in this repository, shipped with Cain
beside the keeper, and imported unchanged by the keeper, the report and the fixture tests. It says:
every line is one JSON object; the keys are exactly those of section 4 for its event type; times
match `YYYY-MM-DD HH:MM UTC`; `recorded` is a time (never `pending` or `unknown`); enumerated fields
take only their listed values or `pending` or `unknown`; `seed: true` only on an `opened` event whose
`started` is on or before 2026-11-19 or is `unknown`; `check` follows section 9; no em dash in any
string.

**The keeper's append validates and rejects.** When an `append` op targets `state/outages.jsonl`, the
keeper validates each appended line against that schema before writing, and also checks it against
the log as it stands: a non-`opened` event must name an id that already has an `opened` event. An
invalid line rejects the whole request, as the keeper's other request errors do, and nothing is
written. This is the one path into the real log.

**The report re-validates and gives null on failure.** The report validates every line again, and
the fold, at every run. If any line fails or the fold is invalid (section 4, step 4), every outage
number in the report is null and it says "log failed validation at line N", naming the line number
only, never its words. It never computes from a partly valid log.

**What CI tests.** CI runs the schema, the fold and the numbers only on the synthetic fixture log
(section 11). It never reads the real log, which lives only in the private record and is written
only through the keeper's append path.

## 6. Review point 3: inputs complete or null

### The release set comes from git history at a pinned commit

The report pins one `main` commit of this repository (40 hex digits) and reads its history. **A
release is a commit in that commit's first-parent history that changes the `version:` line of at
least one App's `config.yaml`.** It is named by the App versions it set (`Cain 0.13.4`; one commit
stepping two Apps is one release with two names). Git alone decides which releases exist.

### The hosting API only gives times for that known set

Git cannot give when a release was merged (a landing fast-forwards `main`, so commit dates are not
merge times) or when its pull request was opened. Those two times, and only those, come from
GitHub's REST list of closed pull requests into `main`, read page by page (`per_page=100&page=N`)
until a short page. The API never adds a release: a pull request with no matching release in the git
set is ignored. Each release in the git set is **reconciled** when exactly one merged pull request
has that commit as its merge commit or head, giving its `merged` and `opened` times.

### Missing or unreconciled gives null for what depends on it

- If any page fails, the list does not end in a short page, or the pinned commit cannot be read:
  every release-dependent number (section 7 and the merge time median) is null.
- If any release in the git set is unreconciled (no match, or more than one): every
  release-dependent number is null, and the report names the release, so the gap is visible.
- If the log fails validation: every log-dependent number is null (section 5).
- A number is either computed from complete inputs or null. It is never computed from a partial
  set.

### The report keeps the metadata it used

Every report states, at its top: the record commit read; the pinned `main` commit; the cutoff
(`made_at`); the count of events read and of incidents folded; the count of releases in the git set
and how many were reconciled; the count of API pages read. With these the same report can be built
again and compared.

## 7. Review point 2: the change failure rate cohort

For a window W:

- **Denominator**: the releases merged in W (section 6, merged time in W).
- **Numerator**: the distinct releases merged in W that any incident, folded at the cutoff, cites in
  its `caused_by`. An incident counts whatever its own `started` or window, as long as it was
  recorded before the cutoff. A release cited by two incidents counts once. `not a release`,
  `pending` and `unknown` cite nothing.
- **At most 100 percent by construction**: the numerator is a subset of the denominator's releases.
- Null when the release inputs are null (section 6), or the denominator is under 3.

It is shown as the two counts and the rate together ("1 of 9 merged releases, 11 percent") and is
labelled **a merged-release proxy**: it counts releases merged on `main`, not installs on the Pi,
until install records exist (section 12, item 3).

**Late incidents can change a past window.** An incident opened today may cite a release merged two
windows ago, which raises that window's numerator. A past window's rate is therefore not final; the
report prints its cutoff beside every rate, and two reports with different cutoffs may disagree on
the same window. That is expected.

## 8. Review point 5: honest detection numbers

All numbers here are labelled **observed incidents**: only incidents someone recorded are in them.

Windows are half-open in UTC from the cutoff: **this window** `[made_at - 30 days, made_at)` and **the
window before** `[made_at - 60 days, made_at - 30 days)`. An incident belongs to the window its
folded `started` falls in; one with no usable `started` is in no window (section 4).

- **Detection delay** (`noticed` minus `started`): over **every incident in the window with usable
  start and detection times, open or resolved**.
- **Restoration time** (`restored` minus `started`): over **resolved incidents only** in the window
  with a usable start.

"Usable" means a time, not `pending` or `unknown`, and not earlier than `started`.

For each, the report shows:

- the median in whole minutes (with an even count, the mean of the two middle values, rounded half up),
  or "too few to say" when fewer than 3 incidents are eligible;
- **eligible**: how many incidents the median is over;
- **excluded**: how many incidents in the window are left out, tallied by reason beside the count:
  `pending`, `unknown`, not yet resolved (restoration only), and time before start.

Unknowns never enter a median and are never silently dropped: they are in the excluded tally. Open
incidents feed detection delay when they have a usable `noticed`, and never feed restoration time.
Example line: "Detection delay (observed incidents): 2 h over 4 eligible; excluded 2 (1 unknown,
1 pending)."

Other counts per window: incidents, open, and found by the owner. Not windowed: open now, and open
now with `started` before `made_at - 30 days`.

## 9. Review point 7: check status per incident

Each incident's folded `check` field has exactly one of three statuses:

- **`pending`**: no check yet. This is the value when an incident has no `check` event.
- **`added`**: the event names the App and version whose release carries the check, the test file,
  and the test's name exactly as declared. It counts as added only if **verified in git history**
  at the pinned commit: the file exists there and declares a test with that name, and a commit in
  the pinned history dated at or after the incident's **opened time** introduced or changed the line
  declaring that test. A test that existed unchanged before the incident opened is
  not a check added for it. If the verification fails, the report shows the incident as "added, not
  verified" and counts it with `pending`, never with `added`.
- **`inapplicable`**: with a short reason, required (for example "nothing inside the house can
  report the house's own network being down").

The **opened time** is the `recorded` time of the incident's first `opened` event. The one
exception is a seed incident (`seed: true`), written weeks after the fact: its opened time is fixed
at 2026-11-19 00:00 UTC, the seed date, so checks landed on that date count. This is a stated lower
bound, not a guessed `started`, and it places the incident in no window.

**Pending checks are aged separately.** The report lists, apart from every other number, how many
incidents have a pending check, the age in days of each (cutoff minus the opened time), and how many
are older than 30 days. They are never mixed into the detection or
restoration numbers.

## 10. The private view

The report is one read-only command over a record checkout and a repository checkout, printing plain
lines. In order:

1. The metadata (section 6).
2. Observed incidents, this window and the one before: incidents, open, found by the owner; detection
   delay and restoration time with eligible and excluded counts (section 8); "not in a window: N".
3. Open now; open with a start more than 30 days ago.
4. Merged releases, the change failure rate as a merged-release proxy with its cutoff (section 7),
   and "pull request create to merge" as a median with its count. "Not available" where null.
5. Checks: added, inapplicable, pending, and the pending ages (section 9).

Until install records exist the labels stay "merged releases" and "pull request create to merge",
never deploys or lead time: both stop at the landing on `main`.

## 11. Proof: the tests the code change would add

One test file, `surface/export/outages.test.ts`, run by Bun in the required `bun` job. It reads only
the synthetic fixture log and a frozen fixture release list (`surface/export/fixtures/pulls.json`),
never the real log.

Public snapshot:

1. **"snapshot: no outage field"**: a snapshot built from a fixture record that includes the
   fixture outage log has no key derived from it, and is byte-identical to one built without it.

Lifecycle (section 4):

2. **"fold: out-of-order events"**: an incident whose events are appended as opened, restored,
   noticed folds to the same incident as opened, noticed, restored.
3. **"fold: duplicate events"**: the same `noticed` event appended twice, and a whole incident's
   events appended twice, each fold to the same result as one copy.
4. **"fold: latest wins"**: two `opened` events restating `caused_by` (`pending`, then
   `Cain 0.13.3`) fold to `Cain 0.13.3`; reversed in the file, to `pending`.
5. **"fold: cutoff"**: an event recorded at or after the cutoff is not read.
6. **"fold: unknown start is in no window"**: a seed incident with `started: unknown` is in no
   window and is tallied as "not in a window".

Validation (section 5):

7. **"schema: the keeper rejects an invalid line"**: an append with an unknown key, a bad time, or a
   `noticed` event for an id with no `opened` is rejected and the fixture log is unchanged.
8. **"report: invalid log gives null"**: a fixture log with one invalid line gives null for every
   outage number and names only the line number.

Inputs (section 6):

9. **"releases: a failed page gives null"**: a release list whose second page fails gives null for
   every release-dependent number; the log numbers still go.
10. **"releases: an unreconciled release gives null"**: a git release with no matching pull request
    gives null for every release-dependent number and names the release.

Cohort (section 7):

11. **"change failure: distinct, capped, late"**: a release cited twice counts once; the rate never
    passes 100 percent; an incident added later citing an older release raises that older window's
    numerator.

Detection (section 8):

12. **"detection: open incidents count, unknowns tallied"**: an open incident with usable times
    moves detection delay's eligible count, not restoration's; `unknown` and `pending` times appear
    in the excluded tally by reason.
13. **"detection: small cohorts say too few"**: two eligible incidents give no median and a count
    of 2.

Checks (section 9):

14. **"check: added must be verified in git"**: a fixture `check` event naming a test that exists
    but was last changed before the incident opened shows as "added, not verified" and counts as
    pending; one naming a test changed after the incident opened counts as added.
15. **"check: pending ages"**: pending checks are listed with their ages and counted over 30 days.

## 12. Order of work

1. **The log**: Cain appends the seed (appendix) to `state/outages.jsonl` through the existing
   `append` op, once the keeper validates it. Record work and a Cain patch, each on the owner's go.
2. **The private view**: a Build adding the schema module, the fold, the report command, the fixture
   log and the tests in section 11. The snapshot and the app are not touched.
3. **Later, if wanted**: Cain appends one line per Ship run to `state/installs.md` (time, App and
   version, outcome). Then the labels may say deploys and the change failure rate stops being a
   merged-release proxy.

Not in this design: uptime targets, error budgets and fault drills, a separate later item.

## 13. Open question for the owner

1. Does a home network outage belong in this log, counted as a fault that reached you though no
   release caused it? Yes / No, only the system's own faults.

## Appendix: the seed, Nov 19, 2026

These become the first incidents, each one `opened` event with `seed: true`, appended by Cain. Times
are UTC (the local times known were Eastern, five hours behind on that date). Their `recorded` is
the time Cain writes them.

**Cain restarted all day while his heartbeat said alive** (`out-20261119-1`).
- started: 2026-11-19 15:00 UTC (read from logs). noticed: unknown. restored: unknown (the install of
  the fixing release, about six hours later).
- found_by: the owner. caused_by: unknown (the Cain release installed early that morning).
- check: added, Cain 0.13.4, the test that starts the whole App with his channel down and expects the
  restart alarm, named by file and test name when the seed is written.
- what_happened: from about 10 AM local his session restarted every two and a half minutes for
  about six hours, so messages reached nothing. The outside heartbeat kept saying the App was alive,
  and the restart alarm reset its count too early, so nothing told him.
- how_found: the owner saw Cain wasn't answering.

**The home network went down and nothing said so** (`out-20261119-2`).
- started: 2026-11-19 21:25 UTC. restored: 2026-11-19 22:12 UTC. noticed: unknown.
- found_by: unknown. caused_by: not a release.
- check: inapplicable, "nothing inside the house can report the house's own network being down".
- what_happened: the home network was out for 47 minutes. No alarm was raised.
- how_found: unknown.

**Every Build and Ship run was refused** (`out-20261119-3`).
- started, noticed, restored: unknown. It is in no window.
- found_by: unknown. caused_by: unknown (the Cain release that moved him to his own user).
- check: added, Cain 0.13.5, the test that rewrites the holds list and a review file under a strict
  setting and shows each keeps its permissions and group, named by file and test name.
- what_happened: after the move, the record keeper rewrote its list of who holds what readable only
  by the App's administrator. Cain's job check reads that list, so it refused every Build and Ship.
- how_found: unknown.

**A log-only listing took the chat channel down.** Cain 0.13.4's notes say this caused the restarts
above. When seeding, the record settles whether it is folded into the first incident as its cause or
is its own incident (check: added, Cain 0.13.4, the test that shows no listing runs while he is on
his own user).

Each seed `check` marked added is verified as section 9 says; one that fails shows as "added, not
verified" until a later `check` event names a test that passes.

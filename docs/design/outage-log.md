# An outage log with tracked numbers

Status: design only. Nothing here is built. Section 8 lists the Builds that would follow, each on
the owner's go.

The goal, in the owner's words: every incident gets a short blameless write-up, then the smallest
test or check that would have caught it, then a tracked number, so improvement is shown by numbers
trending rather than claimed. The numbers belong on the surface, where he reads where things stand.

Paths are relative to the repository root. "The record" is the private repository Cain's record
keeper writes (`cain/rootfs/opt/cain/record/main.ts`); "the exporter" is `surface/export`.

## 1. Rules this design keeps

- No new service, store, account, key, scheduled job, timer, cap or approval.
- Reuse the paths that exist: the Build path for writing, the exporter's signed snapshot for
  showing.
- Plain words in every entry: no record codes, no shas, no em dashes, no names but the Apps'.
- Blameless: an entry says what the system did and what let it through, never who slipped.
- Nothing is guessed. A time or detail not known is left for the record, and CI refuses an
  entry that still has a gap (section 7).

## 2. The write-up

One file, `docs/outages.md`, newest entry first. Times are the owner's local time (America/New_York,
the App's default `CHECKIN_TZ`), written `YYYY-MM-DD HH:MM`, stated once at the top of the file. An
entry is a heading and eight fields, nothing else:

```
## 2026-11-19 Cain restarted all day while his heartbeat said alive

- Started: 2026-11-19 10:00
- Noticed: 2026-11-19 HH:MM
- Fixed: 2026-11-19 HH:MM
- Found by: the owner
- Caused by: Cain 0.13.N
- Check added: Cain 0.13.4, a test that starts the App with his channel down and expects the alarm
- What happened: two or three plain sentences.
- How it was found: one sentence.
```

- **Started**: when the fault began to affect anything. "about" may lead the time when it is read
  from logs rather than seen.
- **Noticed**: the first moment anyone knew: the first alarm, or the owner's first word about it.
- **Fixed**: when things worked again for him (the fix running, a rollback finished, or the cause
  gone by itself). Not when the check landed.
- **Found by**: `the system` (an alarm, a check, Keeper) or `the owner`.
- **Caused by**: the App and version that brought the fault, or `not a release`.
- **Check added**: the App and version whose release carries the test or check, and in a few words
  what it catches; or `none yet`, with why. An entry with `none yet` is an open item, not a closed
  one.
- **What happened** and **How it was found**: short, plain, blameless.

What counts as an incident: anything that stopped or broke what the owner relies on (Cain not
answering, a calendar change lost, a Build or Ship refused, an alarm that should have come and
didn't), and every rollback Keeper makes. A drill release is not an incident.

## 3. Where the log lives and who writes it

**A file in this repository, written by the Build that adds the check, in the same pull request.**
Why this and not the record:

- The entry and its check are one change: one review, one Ship tap, landed together. The record
  path would need a second writer and a second step after the fix.
- CI here can check every real entry on every pull request, against the CHANGELOGs it names
  (section 7). This repository's CI cannot read the private record, so with the record it could
  only check a copy.
- Cloud Build sessions reach only this repository. They cannot write the record.
- No new op: `cain/tools/record-send.ts` and the keeper's `append` op stay as they are.

Who writes: the Build session for the fix adds the entry (a line in RELEASING.md's Build section
says so, in the Build that creates the log). An incident with no code fix, like a network outage,
gets a docs-only pull request that Cain starts like any other Build; it changes no App, so no
version steps, and it lands on the owner's tap like the rest. Cain still opens the record item as
he does today; the record keeps the private detail, the log keeps the plain account.

One cost to weigh: this repository is public. The entries say no more than the CHANGELOGs already
say in public, and carry nothing personal. Open question 1 asks whether that is acceptable.

## 4. The tracked numbers

Each number is worked out for two windows: the 30 days ending at the snapshot's `made_at`, and the
30 days before. The pair is the trend. Times are medians; rates are shown with their counts ("1 of
9 releases"), since the counts are small.

The sources, all existing:

- **The log**: `docs/outages.md` on `main`.
- **The release list**: the pull requests merged into `main`, from GitHub's REST list
  (`GET repos/HyndeSyte/harness/pulls?state=closed&base=main&per_page=100&page=N`, readable
  without a token while the repository is public). A release is a merged pull request whose
  description carries at least one `Changelog: <App> <version> <hash>` line (the `pr` check
  requires one for each App that steps a version). Those lines map each App version to the pull
  request that shipped it. Its `created_at` and `merged_at` are its open and landing times.
- **The CHANGELOGs**: `cain/`, `harness/`, `keeper/` on `main`, to check that every version an
  entry names exists (section 7).

| Number | Formula |
|---|---|
| Time to notice | median of (Noticed minus Started) over entries whose Started is in the window |
| Time to fix | median of (Fixed minus Started) over the same entries (DORA's time to restore) |
| Faults that reached the owner, per release | entries in the window with Found by `the owner`, divided by releases merged in the window |
| Change failure rate | releases merged in the window that some entry names in Caused by, divided by releases merged in the window |
| Lead time for changes | median of (`merged_at` minus `created_at`) over releases merged in the window |
| Releases | the count of releases merged in the window (DORA's deployment frequency, the denominator above) |

An entry belongs to the window its Started falls in; a release to the window its `merged_at` falls
in. An empty window shows "none", never zero minutes.

What existing data cannot give, and the smallest addition:

- **Lead time to running, not just to `main`.** DORA measures commit to production. The landing on
  `main` is in GitHub; the install that follows is only in the Ship run's report to Cain and in the
  Apps' logs on the Pi. The smallest addition: Cain appends one line per Ship run to the record,
  `state/installs.md`, through his existing `record.sh` and the keeper's existing `append` op: the
  time, the App and version, the pull request, and the outcome (installed, rolled back, gave up,
  unresolved, not installed). The exporter already reads the record. Until then, lead time stops at
  the landing, and the panel says so.
- **Rollbacks with no entry.** Keeper's rollback records are in its log on the Pi, out of reach.
  Change failure rate counts a rollback only through its entry, which section 2 requires. The same
  installs line would let the exporter catch a rollback that has no entry and show it as a gap.
- **Lead time from the first commit.** PR open time is used in place of first commit time: the
  first commit needs one more GitHub call per pull request, for a few minutes' difference.

## 5. How the numbers reach the surface

The surface has one data path (`surface/README.md`): the exporter reads a record checkout, builds a
signed snapshot, the owner approves its bytes, the Worker stores it, and the app draws it with code.
The numbers ride that same path, as typed data, in code, like pull request 119's `phase`:

- **Exporter.** Its run already fetches, and already runs from a checkout of this repository (its
  own code trees count toward the policy digest). It also fetches `origin/main` there and reads
  `docs/outages.md` at that commit, never the working copy, so a branch can't feed it an unreviewed
  entry, and reads the release list from GitHub, keeping only pull requests merged at or before
  `made_at`, so the dry run and the upload build the same bytes. One function,
  `outageNumbers(log, releases, madeAt)`, in a new `surface/export/outages.ts`, makes the numbers.
- **Snapshot.** One new top-level field, `numbers`: the six numbers for both windows, each an
  integer (minutes, counts) or null, and the `main` commit the log was read at. No free text, so
  the sanitiser, the private-terms gate and the excluded and skipped counts are untouched; the gate
  refuses anything in `numbers` that is not an integer or null. The entries' words never go in the
  snapshot.
- **If GitHub doesn't answer**, the release numbers are null and the panel says "not available";
  the threads still export.
- **App.** One block, "How it's going", at the end of the Roadmap screen, one tap from Home: six
  short lines, each this 30 days and the 30 before, worded by code ("Noticed in: 2 h, was 6 h"). A
  tap on a line does nothing; the write-ups are read in `docs/outages.md`.

**Fit with pull request 119** (the Roadmap and Home's Next, landed on `main` while this document was
open; the surface is deployed by hand, so it may not be live yet). 119 adds the Roadmap
screen, fills Home's Next, and takes the snapshot to version 3 with each thread's `phase`. This
design:

- builds on 119 as it is on `main`, since both touch `surface/shared/snapshot.ts`, `canonical.ts`,
  the app's `Surface.tsx`, the Worker's version check and the signed fixtures;
- takes the snapshot to version 4, adding only `numbers`; the Worker and the app keep taking 3 and
  2, which draw with no numbers block;
- adds nothing to Home: Home keeps 119's skeleton (state line, Needs you, Next, In motion, talk
  bar) and its control to the Roadmap; the block sits below Later on the Roadmap;
- changes none of 119's phase rules.

So the two do not collide: 119 owns Home and the thread phases, this adds one top-level field and
one block at the Roadmap's end. Deploy order stays 119's: Worker and app before the first upload of
the new version.

**Where later items plug in.** Uptime targets and error budgets: the downtime is already in the
entries (Fixed minus Started), so a target turns into one more line in the same block. Fault
drills: a drill release would be an entry marked as a drill, kept out of these numbers and counted
on its own line.

## 6. The seed: Nov 19, 2026

These become the first entries. Every gap is left for the record and must be filled when the log is
created; the CI check refuses an entry that still says "to be filled". What is known comes from the
roadmap and the CHANGELOGs (Cain 0.13.3 to 0.14.0).

**Cain restarted all day while his heartbeat said alive.**
- Started: about 2026-11-19 10:00. Noticed: to be filled from the record. Fixed: to be filled (the
  install of the fixing release, about six hours later).
- Found by: the owner.
- Caused by: the Cain release installed at 4:53 AM that day; its version to be filled from the
  record.
- Check added: Cain 0.13.4, a test that starts the whole App with his channel down and expects the
  restart alarm (it fails on 0.13.3); and Cain 0.14.0, liveness checks every 5 minutes from outside
  his session.
- What happened: the release installed at 4:53 AM. From about 10 AM his session restarted every
  two and a half minutes for about six hours, so messages reached nothing. The outside heartbeat
  kept saying the App was alive, and the restart alarm reset its count too early, so nothing told
  him.
- How it was found: the owner saw Cain wasn't answering.

**The home network went down and nothing said so.**
- Started: 2026-11-19 16:25. Fixed: 2026-11-19 17:12. Noticed: to be filled.
- Found by: to be filled.
- Caused by: not a release.
- Check added: none yet. Nothing inside the house can report the house's own network being down;
  the outside watch designed in pull request 114 and the stop signals in pull request 116 are where
  that check would come from.
- What happened: the home network was out for 47 minutes. No alarm was raised.
- How it was found: to be filled.

**Every Build and Ship run was refused.**
- Started: to be filled (the move to Cain's own user). Noticed and Fixed: to be filled.
- Found by: to be filled.
- Caused by: the Cain release that moved him to his own user; version to be filled.
- Check added: Cain 0.13.5, a test that rewrites the holds list and a review file under a strict
  setting and shows each keeps its permissions and group.
- What happened: after the move, the record keeper rewrote its list of who holds what readable only
  by the App's administrator. Cain's job check reads that list, so it refused every Build and Ship.
- How it was found: to be filled.

**A log-only listing took the chat channel down.**
- Cain 0.13.4's notes say this was the cause of the restarts above: half a minute after each start
  the App listed his connectors to its log, the listing started his Discord link and took the
  channel from his running session, and the App restarted him for it. When seeding, the record
  settles whether this is part of the first entry (then it is folded in as its cause) or also
  happened at another time (then it is its own entry, Check added: Cain 0.13.4, a test that shows
  no listing runs while he is on his own user).

## 7. Proof: the deliberate test

One test file, `surface/export/outages.test.ts`, run by Bun. The Build that adds it also adds it to
the required `bun` job's list beside the surface's two gates, so a bad entry blocks a merge.

1. **Each entry has its fields.** Read the real `docs/outages.md`. Every entry has the heading and
   the eight fields once each, in order; times parse; Noticed and Fixed are at or after Started;
   Found by is one of the two words; every version named in Caused by or Check added is a heading in
   that App's `CHANGELOG.md`; no "to be filled", no em dash, no record code, no sha.
2. **The numbers recompute from the sources.** A frozen copy of the release list
   (`surface/export/fixtures/pulls.json`) and a small fixture log, with the expected numbers worked
   by hand in the test, including an empty window, a release named by two entries (counted once),
   and an entry on a window's edge. Then the real log with the frozen list: every entry lands in
   exactly one window.
3. **The snapshot carries exactly those numbers.** An export of the fixture record gives a
   `numbers` field equal to `outageNumbers` over the same inputs, and the gate refuses a string or
   a fraction inside `numbers`.

## 8. Order of work

1. **The log**: `docs/outages.md` with the seed filled from the record, the test's parts 1 and 2,
   and the RELEASING.md line. No App changes. This needs the record read for the gaps, which Cain
   or a laptop session can do, not a cloud Build.
2. **The panel**: on top of pull request 119 (now on `main`), the exporter's `outageNumbers`, snapshot version 4,
   the Roadmap block, and the test's part 3.
3. **Later, if wanted**: the installs line in the record (section 4), a Cain patch.

## 9. Open questions for the owner

1. This repository is public. Keep the write-ups here, plain and with nothing personal, so CI
   checks each one? Yes, here / No, keep them in the private record (CI then checks only a copy).
2. Does a home network outage belong in this log, counted as a fault that reached you though no
   release caused it? Yes / No, only the system's own faults.
3. Is the block at the end of the Roadmap enough, or do you also want one line of it on Home?
   Roadmap only / Also one line on Home.

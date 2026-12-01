# An outage log with tracked numbers

Status: design only. Nothing here is built. Section 9 lists the work that would follow, each on
the owner's go. Round 1 of review is folded in: the log lives in the private record, the numbers
that reach the surface have a fixed allow-list, and every number has a written definition.

The goal, in the owner's words: every incident gets a short blameless write-up, then the smallest
test or check that would have caught it, then a tracked number, so improvement is shown by numbers
trending rather than claimed. The numbers belong on the surface, where he reads where things stand.

Paths are relative to this repository's root unless they start with `state/`, which is in the
record. "The record" is the private repository Cain's record keeper writes
(`cain/rootfs/opt/cain/record/main.ts`, `core.ts`); "the exporter" is `surface/export`.

## 1. Rules this design keeps

- No new service, store, account, key, scheduled job, timer, cap or approval.
- Reuse the paths that exist: the record keeper's existing `append` op for writing, the exporter's
  signed snapshot for showing.
- Plain words in every entry: no em dashes, no names but the Apps'.
- Blameless: an entry says what the system did and what let it through, never who slipped.
- Nothing is guessed. A time or detail not known is written as `unknown`, and only seed entries
  may say so (section 6).
- Only aggregate numbers leave the record: no entry text and no time finer than the 30 day
  reporting window ever reaches the snapshot (section 5).

## 2. Where the log lives and who writes it

**In the private record, at `state/outages.md`, written only through the record keeper's existing
`append` op.** Not in this repository.

Why: this repository is public. A log here would show, entry by entry, when the home system failed,
when it was noticed and when it was fixed, which together say when the owner was home or away. The
record is already private, already has one writer, and the exporter already reads a checkout of it.
No new store, no new op: `state/` is already a path requests may write, and `append` already adds
lines at the end of a file.

Who writes:

- **Cain**, through `/opt/cain/record.sh submit` with an `append` op, as he does for any record
  change. A laptop session may do the same through `cain/tools/record-send.ts`.
- **Cloud Build sessions cannot reach the record.** A Build that adds a check names it in its final
  report (the test file and the test's name, section 3); Cain appends that to the entry.
- **The entry is written when the problem is noticed**, not when its fix or check lands: Started,
  Noticed, Found by and What happened so far, with Fixed and Check added still open. Later facts are
  appended as an update block (section 3). An incident is in the numbers from the moment it is
  noticed, as an open incident until it has a Fixed time.

What this repository holds instead: the parser, the number code and their tests, run in CI against
a **synthetic fixture log** (`surface/export/fixtures/outages.md`) that describes no real event.
CI never reads the real log.

## 3. The write-up

`state/outages.md`, oldest entry first, so every write is an append. All times are UTC, written
`YYYY-MM-DD HH:MM UTC`, minute precision. An entry is a heading and these fields, nothing else:

```
## 2026-11-19 Cain restarted all day while his heartbeat said alive

- Started: 2026-11-19 15:00 UTC
- Noticed: 2026-11-19 HH:MM UTC
- Fixed: open
- Found by: the owner
- Caused by: Cain 0.13.3
- Check added: open
- What happened: two or three plain sentences.
- How it was found: one sentence.
```

A later fact is appended as an update block naming the entry by its heading text, with only the
fields that changed:

```
### Update: 2026-11-19 Cain restarted all day while his heartbeat said alive

- Fixed: 2026-11-19 21:10 UTC
- Check added: Cain 0.13.4, cain/tests/restart-alarm.test.ts, "starts with the channel down and raises the alarm"
```

The parser reads the entry, then applies its update blocks in file order; the last value of a field
wins. An update for a heading with no entry fails the parse (section 8).

- **Started**: when the fault began to affect anything. `about` may lead the time when it is read
  from logs rather than seen; it is still that minute.
- **Noticed**: the first moment anyone knew: the first alarm, or the owner's first word about it.
- **Fixed**: when things worked again for him (the fix running, a rollback finished, or the cause
  gone by itself), or `open`. Not when the check landed.
- **Found by**: `the system` (an alarm, a check, Keeper) or `the owner`.
- **Caused by**: the App and version that brought the fault (`Cain 0.13.3`), or `not a release`.
- **Check added**: `open`, `none yet` with a few words on why, or the App and version whose release
  carries it, then **the test file and the test's name**, quoted exactly as it is declared. The
  exporter confirms that the file exists at the pinned `main` commit and declares a test with that
  name (section 7); CI confirms the same check works, on the fixture log, against this repository's
  real test files (section 8).
- **What happened** and **How it was found**: short, plain, blameless.

What counts as an incident: anything that stopped or broke what the owner relies on (Cain not
answering, a calendar change lost, a Build or Ship refused, an alarm that should have come and
didn't), and every rollback Keeper makes. A drill release is not an incident.

## 4. The tracked numbers

### Windows

Two windows, both half-open and in UTC, from the snapshot's `made_at`:

- **This window**: `[made_at - 30 days, made_at)`.
- **The window before**: `[made_at - 60 days, made_at - 30 days)`.

An incident belongs to the window its **Started** time falls in. A release belongs to the window
its merge time falls in. An incident with Started `unknown` (seed only) is in no window and is
counted only in `open_now` or not at all, as its Fixed says.

### Sources

- **The log**: `state/outages.md` at the record revision the export reads (already the snapshot's
  `revision`).
- **Releases**, local first: this repository's git history at a pinned `main` commit decides which
  App versions exist and which release brought each version (the `version:` line of each App's
  `config.yaml`, and its `CHANGELOG.md` headings). A release is one pull request merged into `main`
  that steps at least one App's version; one pull request stepping two Apps is one release. The only
  thing git cannot give is when a pull request was opened and merged (a landing fast-forwards
  `main`), so those two times come from GitHub's REST list of closed pull requests into `main`, read
  page by page (`per_page=100&page=N`) until a short page. Only pull requests merged before `made_at`
  whose head is in the pinned `main` history count.

### Definitions

Every median is over whole minutes (entry times are minute precision, so each difference is a whole
number of minutes). With an even count, the median is the mean of the two middle values, rounded
half up to a whole minute. **A median over fewer than 3 items is sent as null** (too small to mean
anything); its count is always sent.

| Key | Unit | Definition | Null when |
|---|---|---|---|
| `incidents` | count | incidents with Started in the window, open or fixed | never |
| `open` | count | of those, incidents with Fixed `open` | never |
| `notice_median_min` | minutes | median of (Noticed minus Started) over **fixed** incidents in the window with both times known | fewer than 3 such incidents |
| `notice_n` | count | how many incidents that median is over | never |
| `fix_median_min` | minutes | median of (Fixed minus Started) over fixed incidents in the window with both times known | fewer than 3 such incidents |
| `fix_n` | count | how many incidents that median is over | never |
| `owner_found` | count | incidents in the window with Found by `the owner` | never |
| `releases` | count | releases merged in the window | the release list could not be read whole |
| `failed_releases` | count | distinct releases named in Caused by by incidents in the window; incidents marked `not a release` or with Caused by `unknown` are left out | the release list could not be read whole, or `releases` is under 3 |
| `merge_median_min` | minutes | median of (merged minus opened) over releases merged in the window | the release list could not be read whole, or fewer than 3 releases |

Change failure rate is `failed_releases` over `releases`, shown as the two counts ("1 of 9 merged
releases"), never as a percentage on its own. A release named by two incidents counts once.

Open incidents are counted separately and never folded into a median: a median is over fixed
incidents only. Two counts are not windowed:

| Key | Unit | Definition |
|---|---|---|
| `open_now` | count | incidents with Fixed `open` at the log revision read, whatever their Started |
| `open_over_30d` | count | of those, ones whose Started is before `made_at - 30 days`, or `unknown` |

### Honest labels

Until install records exist (section 9, item 3), the surface says **"merged releases"**, never
deploys, and **"pull request create to merge"**, never lead time: both stop at the landing on
`main`, not at the install on the Pi. "Check added" always names a test file and a test, and the
test's existence is checked (sections 3 and 7).

### What existing data cannot give

- **Time to running.** The install that follows a landing is only in the Ship run's report to Cain
  and in the Apps' logs on the Pi. The smallest addition, later and only on the owner's go: Cain
  appends one line per Ship run to `state/installs.md` through the same `append` op (time, App and
  version, outcome). Then the labels can change.
- **Rollbacks with no entry.** Keeper's rollback records are on the Pi, out of reach. Change failure
  counts a rollback only through its entry, which section 3 requires.

## 5. How the numbers reach the surface

The surface has one data path (`surface/README.md`): the exporter reads a record checkout, builds a
signed snapshot, the owner approves its bytes, the Worker stores it, and the app draws it with code.
The numbers ride that same path, as typed data, at most one tap from Home.

**The allow-list.** The snapshot gains one top-level field, `numbers`, with exactly this shape and
nothing else:

```
numbers: {
  this:  { incidents, open, notice_median_min, notice_n, fix_median_min, fix_n,
           owner_found, releases, failed_releases, merge_median_min },
  prior: { the same ten keys },
  open_now, open_over_30d
}
```

- Every key above is required; no other key is allowed at any level.
- Counts are integers from 0 to 1000. Minutes are integers from 0 to 525600 (one year). Each is an
  integer or, where the table in section 4 allows, null. Nothing else: no strings, no fractions, no
  negative numbers, no nested objects beyond `this` and `prior`.
- The existing snapshot privacy filter enforces it and fails closed, as it does for text: a snapshot
  whose `numbers` breaks any rule is refused by the signer ("the gate refused to sign"), nothing is
  written, nothing is put. Entry text never enters the exporter's output, so the text gates are
  untouched.

**Pinned inputs.** Each snapshot says what it was made from, so a dry run and an upload build the
same bytes and any snapshot can be recomputed:

- the log: the snapshot's existing `revision` (the record commit read);
- the releases: one more top-level field, `releases_at`, the 40 hex digit `main` commit whose history
  decided the release list, or null when the list was not read. The filter accepts only that pattern
  or null.

**A read failure gives null, never a partial number.** If any page of GitHub's list fails, or the
list does not end in a short page, or the pinned commit cannot be read, `releases`,
`failed_releases` and `merge_median_min` are null in both windows and `releases_at` is null. The log
numbers still go. If the log itself fails to parse, the export stops as the exporter's other strict
failures do, naming the line number only, never its words.

**The app.** One block, "How it's going", at the end of the Roadmap screen, which is one tap from
Home. Its lines are worded by code:

- Every median is shown with its count: "Noticed in: 2 h over 4 incidents, was 6 h over 3". A null
  median shows "too few to say (2)".
- The trend (this window against the one before) is greyed out when either side has fewer than 5
  items.
- Open incidents are a line of their own, never mixed into a median: "Open now: 1, open over 30
  days: 0".
- Release lines use the labels from section 4: "Merged releases: 9", "Failed: 1 of 9", "Pull
  request create to merge: 3 h over 9". A null shows "not available".
- A tap on a line does nothing; the write-ups are read in the record.

**Fit with pull request 119** (now on `main`): this takes the snapshot from version 3 to 4, adding
only `numbers` and `releases_at`. The Worker and the app keep taking 3, which draws with no numbers
block. Home keeps 119's skeleton; the block sits below Later on the Roadmap. Deploy order stays
119's: Worker and app before the first upload of the new version.

## 6. The seed: Nov 19, 2026

These become the first entries, appended by Cain to `state/outages.md`. Times are UTC (the local
times known were Eastern, five hours behind on that date).

**Seed entries only** may carry the explicit marker `unknown` in Started, Noticed, Fixed, Found by
or Caused by, and must carry the field `- Seed: yes`. The parser allows `unknown` only in an entry
with `Seed: yes`, and allows `Seed: yes` only on entries whose Started date is 2026-11-19 or earlier
(or `unknown`). Every entry after the seed must be complete: a field it does not know yet is `open`
(Fixed, Check added) and is filled by an update block, never `unknown`. An `unknown` time leaves
that entry out of the medians it would feed, as the definitions in section 4 say.

**Cain restarted all day while his heartbeat said alive.**
- Seed: yes.
- Started: about 2026-11-19 15:00 UTC. Noticed: unknown. Fixed: unknown (the install of the fixing
  release, about six hours later).
- Found by: the owner.
- Caused by: unknown (the Cain release installed early that morning).
- Check added: Cain 0.13.4, the test that starts the whole App with his channel down and expects the
  restart alarm, named by file and test name when the seed is written.
- What happened: from about 10 AM local his session restarted every two and a half minutes for
  about six hours, so messages reached nothing. The outside heartbeat kept saying the App was alive,
  and the restart alarm reset its count too early, so nothing told him.
- How it was found: the owner saw Cain wasn't answering.

**The home network went down and nothing said so.**
- Seed: yes.
- Started: 2026-11-19 21:25 UTC. Fixed: 2026-11-19 22:12 UTC. Noticed: unknown.
- Found by: unknown.
- Caused by: not a release.
- Check added: none yet. Nothing inside the house can report the house's own network being down.
- What happened: the home network was out for 47 minutes. No alarm was raised.
- How it was found: unknown.

**Every Build and Ship run was refused.**
- Seed: yes.
- Started, Noticed, Fixed: unknown.
- Found by: unknown.
- Caused by: unknown (the Cain release that moved him to his own user).
- Check added: Cain 0.13.5, the test that rewrites the holds list and a review file under a strict
  setting and shows each keeps its permissions and group, named by file and test name.
- What happened: after the move, the record keeper rewrote its list of who holds what readable only
  by the App's administrator. Cain's job check reads that list, so it refused every Build and Ship.
- How it was found: unknown.

**A log-only listing took the chat channel down.** Cain 0.13.4's notes say this caused the restarts
above. When seeding, the record settles whether it is folded into the first entry as its cause or is
its own entry (Check added: Cain 0.13.4, the test that shows no listing runs while he is on his own
user).

## 7. The exporter's checks on the real log

These run in the exporter, over the real log, at every export, and fail closed like its other strict
checks (nothing is signed, the failure names the entry's line number only):

- every entry has its fields once each; times parse as `YYYY-MM-DD HH:MM UTC`; Noticed and Fixed are
  at or after Started; Found by is one of its two words;
- `unknown` and `Seed: yes` appear only as section 6 allows;
- every version named in Caused by or Check added is a heading in that App's `CHANGELOG.md` at the
  pinned `main` commit;
- every Check added that names a test names a file that exists at the pinned `main` commit and
  declares a test with exactly that name;
- no em dash.

## 8. Proof: the tests the code change would add

One test file, `surface/export/outages.test.ts`, run by Bun, added to the required `bun` job's list
beside the surface's gates. It reads only the synthetic fixture log and a frozen fixture release list
(`surface/export/fixtures/pulls.json`), never the real log.

The allow-list (the three the review asked for, by name):

1. **"numbers: an extra key is refused"**: a snapshot whose `numbers.this` carries an eleventh key
   is refused by the signer, and nothing is written.
2. **"numbers: a string is refused"**: `notice_median_min: "120"` is refused.
3. **"numbers: an out-of-range value is refused"**: a count of 1001, a minutes value of -1 and a
   fraction are each refused.

The definitions:

4. **"numbers: windows are half-open in UTC"**: an incident Started exactly at `made_at - 30 days`
   is in this window; one at `made_at` is in neither.
5. **"numbers: small cohorts are null with their count"**: two fixed incidents give
   `notice_median_min: null, notice_n: 2`.
6. **"numbers: open incidents stay out of medians"**: an open incident moves `open` and `open_now`,
   not `fix_n`; one Started 31 days ago moves `open_over_30d`.
7. **"numbers: change failure counts distinct releases"**: a release named by two incidents counts
   once; a `not a release` incident counts in `incidents`, not in `failed_releases`.
8. **"numbers: a failed page gives null"**: a release list whose second page fails gives null for
   every release number and `releases_at`, and the log numbers still go.

The log checks:

9. **"log: seed markers only in seed entries"**: `unknown` in an entry without `Seed: yes`, or
   `Seed: yes` on an entry after 2026-11-19, fails the parse.
10. **"log: a named check must exist"**: a fixture entry naming a test that this repository does not
    declare fails; the fixture's other entries name real test files and tests here, and pass.

## 9. Order of work

1. **The log**: Cain appends the seed to `state/outages.md` in the record through the existing
   `append` op, from what the record already holds. Record work, not a Build; no App changes.
2. **The panel**: a Build on top of pull request 119: the parser and `outageNumbers` in a new
   `surface/export/outages.ts`, the allow-list in the snapshot privacy filter, snapshot version 4
   with `numbers` and `releases_at`, the Roadmap block, the fixture log and the tests in section 8.
3. **Later, if wanted**: the installs line in the record (section 4), a Cain patch, after which the
   labels may say deploys.

Not in this design: uptime targets, error budgets and fault drills, a separate item.

## 10. Open questions for the owner

1. Does a home network outage belong in this log, counted as a fault that reached you though no
   release caused it? Yes / No, only the system's own faults.
2. Is the block at the end of the Roadmap enough, or do you also want one line of it on Home?
   Roadmap only / Also one line on Home.

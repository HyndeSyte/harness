# One sync (Harness 0.28.0): build spec

This is the contract for the new calendar sync. Every module named here is new unless it says otherwise.
The approved design is in the org record at `projects/family-calendar/11-one-sync/design.md`
(revisions 1 to 7). This file is the part of that design this release builds.

## What this release replaces, and what it keeps

It replaces the **reading and writing** of derived blocks, which is the source of the owner's
complaints:
- Family copies (`family_copy.FamilyCopy._sync`).
- Gmail blocks made from Family events, including kids blocks, school runs and drives
  (`family_gmail.FamilyGmail._sync` and its write path).

Those features read full windows every 30 minutes and each keeps its own state and guards. A Family
change doesn't clean up Gmail blocks reliably, and a Gmail change doesn't reach Family reliably.

It keeps, unchanged:
- **What a copy is:** `family_copy.plan()` and `word_for()`, including trips (stay plus flights) and
  the "Name - Word" titles.
- **What a Family event means:** the stored judgments in `meaning` / `meaning_live` (no model is
  called by the new code).
- **Drive times:** `drive.Drives`, `places.PlaceBook`.
- **The request path:** `calendar_change`, `family_add`, cards and handover. Phase 2 changes that, and
  it is not in this release.

## Modules (all under `harness/app/harness/`)

| Module | Owns |
| --- | --- |
| `sync_model.py` | dataclasses shared by all sync modules (below) |
| `sync_read.py` | incremental readers: Google (syncToken) and iCloud (ctag + sync-collection) |
| `sync_plan.py` | the pure planner: sources + classes + exceptions + drive lookups -> wants + issues |
| `sync_store.py` | the sync tables in the ledger, the write journal, cursors, exceptions, health items |
| `sync_write.py` | reconcile wants against owned blocks for one calendar; conditional writes; read-back |
| `sync_engine.py` | the cycle: single-flight, modes (off/shadow/active/rolled_back), adoption, proof, rollback |

## Shared types (`sync_model.py`)

```python
PERSONAL = "personal"; FAMILY = "family"

@dataclass(frozen=True)
class Src:                      # one source occurrence, as read
    cal: str                    # PERSONAL | FAMILY
    uid: str                    # Google: the event's iCalUID; CalDAV: the VEVENT UID
    inst: str                   # original occurrence key: ical._key(original start); "" for a single event
    start: datetime | date
    end: datetime | date
    all_day: bool
    title: str
    location: str
    transparent: bool
    cancelled: bool             # status CANCELLED (Google) or a cancelled override (CalDAV)
    organizer: str              # lower-cased address, "" if none
    partstat: str               # the owner's answer, upper-cased; "" when he isn't on the guest list
    ours: bool                  # a block this App made (old or new marks): never a source
    ext_id: str = ""            # Google event id / CalDAV href, for diagnostics
    @property
    def key(self) -> str: return f"{self.cal}|{self.uid}|{self.inst}"
    def occurrence(self) -> ical.Occurrence: ...   # for family_copy.plan / meaning, calendar name kept

@dataclass(frozen=True)
class Want:                     # one block that should exist
    cal: str                    # target calendar
    key: str                    # stable identity: f"{role}|{source key or trip key}|{leg}"
    role: str                   # copy | trip | kids | attend | school_drop | school_pick | drive_there | drive_back
    title: str
    start: datetime | date
    end: datetime | date
    all_day: bool
    source: str                 # the source key it follows ("" for none)
    day: str                    # local date (YYYY-MM-DD) of the source occurrence, for exceptions

@dataclass(frozen=True)
class Issue:                    # a health item the planner raises
    key: str                    # stable: f"{kind}|{source key}"
    kind: str                   # unplaced | impossible | unclassified
    detail: str                 # plain words, no ids, for his line
    due: datetime               # when it must be resolved by (the event's start, at the latest)
```

## Reading (`sync_read.py`)

- **Personal (Google Calendar API, service account, `google_cal.GoogleCalendar` transport):**
  - `events.list` on his calendar address with `showDeleted=true` and `singleEvents=false`. The
    first read has no token and pages to the end, keeping `nextSyncToken`. Later reads pass
    `syncToken` and get only changes.
  - HTTP 410 means the token expired: a full read again, and the stored source view is rebuilt
    from it.
  - Recurring masters are expanded locally with `ical.expand` over the horizon (today minus 1
    day to today plus 70 days), using the RRULE, RDATE and EXDATE strings Google gives. Exceptions
    (events with `recurringEventId`) replace their instance by `originalStartTime`.
  - `status: cancelled` on an instance removes that instance. On a single event or a master, it
    removes the event or the whole series.
  - Blocks this App derived are marked `ours`: private extended property `harness` in
    (`family_gmail`, `onesync`), or an id matching `hb…` or `hs…`. Events he asked to add (`cm…`)
    and dates from his mail are his own events and count as sources.
- **Family (iCloud CalDAV, `caldav.FamilyCalDav` transport):**
  - First a PROPFIND for `getctag` and `sync-token`. An unchanged ctag means nothing to read.
  - When it changed: REPORT `sync-collection` with the stored token. Changed hrefs are fetched with
    `calendar-multiget` (the whole .ics, master plus every override). Removed hrefs (404 in the
    report) drop that resource.
  - With no token, or when the server refuses the token (403/409 valid-sync-token): a full
    `calendar-query` of every VEVENT resource (not time-ranged), fetched whole.
  - Each resource is expanded with `ical.window` over the horizon. Copies this App derived (an
    `X-HARNESS-OWNED` property, which only the copies' builders write, or a UID starting `hx-` or
    `hs-`) are `ours`, and so are its own test events (`X-HARNESS-SMOKE`). An event he asked to add
    (UID `hm-…`, written with no mark) is his own and counts as a source, like `cm…` on Google (0.28.3).
- **Every read returns a `Read`:** `complete: bool`, `changed: set[str]` (the resource or event
  ids that changed), `removed: set[str]` (proven removals: Google tombstones, sync-collection 404s),
  plus the new cursor. An error, a non-2xx response or a partial page makes
  `complete=False`. The engine then deletes nothing for that calendar and keeps its old view.
- **An event a read can't place** (0.28.1): the expansions report the resource (`unreadable`) and why
  (`reasons`). The engine maps each to its source uids (`sync_read.source_uids`) and plans with them
  held (`World.held`, `Plan.held`): no want for that source, and every block owned for it is left
  exactly as it is (no create, no move, no delete: `reconcile(held=...)` and `_may_delete` both say
  no) until it reads again. A Google changed day without an iCalUID takes its series' (through
  `recurringEventId`). One that maps to no uid at all (`sync_read.resolve_uids`, `Plan.blind`) stops
  every create, recreate, update and delete of owned blocks on the other calendar that cycle (dropped,
  not journaled), as for an incomplete read; past two hours of it, one health item (`blind|<cal>`),
  cleared once that calendar reads clean.
  Each one is logged with its resource and reason once, when the set of them changes, not every cycle.
- The store keeps the **materialized source view** per calendar (one row per resource or event id,
  with its raw text or JSON and etag), so a delta read updates it in place and the planner always
  sees the whole horizon.

## Planning (`sync_plan.py`): pure, no I/O, no clock reads (now is passed in)

Inputs:
- `World(personal: list[Src], family: list[Src], classes: dict[source key -> cls],
  exceptions: set[tuple[role, day, source key]], cfg: Cfg, now, kept: frozenset[str] = frozenset())`.
  `kept`: the copies already on Family, as want keys (the sync's live copies) and copy keys
  (`family_copy._key`, the old copier's live copies). A copy inside a trip is planned only when it is
  in `kept`: followed if already there, never added.
- `drive(origin, dest) -> float | None` (minutes, from cache only).
- `place(location) -> str | None` (address, `"online"`, or None when unresolved).

Classes for Family events: `kids` (her own appointment, or anything judged as him having the kids),
`attend` (he goes), `school` (a school day), `none`, or `""` (not judged yet).

`Cfg`: `name`, `tz`, `home`, `work` (weekday set plus start and end time), `trip_miles` (default
100), `school_place`.

Rules:
1. **Copies to Family:** `family_copy.plan(personal occurrences, name, tz)` decides which events are
   copied, their titles, trips and quiet days. Each becomes a `Want(cal=FAMILY, role=copy or trip)`.
   A trip's place goes through the rule for names (11, `_shared`): one that may not be shown is "away".
   Its key is the copy key plus the source key. A Personal source that is transparent, cancelled,
   declined or not answered (partstat `NEEDS-ACTION`) is dropped before plan().
2. **Kids blocks on Personal:** a timed, opaque, not-cancelled Family event classed `kids` that
   overlaps his work hours gives a block over the overlap, titled "Busy (watching kids)". All-day
   and multi-day events give none.
3. **Attend on Personal:** a Family event classed `attend` gives a block "Busy (family)" over the
   event, plus drives.
4. **School runs on Personal**, for each school-day occurrence (class `school`) not on a trip day
   that starts this week or next: from this Monday at local midnight up to, not including, the Monday after
   next (`family_gmail.school_horizon`, his rule of Nov 28; 0.28.3). A run of an earlier day is never made
   anew; one already on Gmail (`World.kept`) is followed while its day is read:
   - Drop-off: "Busy (school drop-off)", from the event start minus the drive time from home (or from
     the previous event's place when that event ends nearer than a round trip home) to the start plus
     the drive home (0.28.4: his yes of Dec 13). When he goes straight on to the next stop, it ends at
     the start and that stop's own drive begins there. A drive home not known yet leaves the block
     ending at the start.
   - Pickup: "Busy (school pickup)", from the event end minus the drive time from where he is to
     the end plus the drive home. When the event just before the end is at the same place
     (`drive.same_place`), there is no drive to the pickup.
   - A run something he goes to is in the way of is the other parent's (0.28.3, the old copier's rule,
     `sync_plan._in_the_way`): one of his own timed, busy appointments he goes to, or a Family event he
     attends, that is going on at the moment of the run; or ends before it with less time than the drive
     to the school (from its place, or from home when it has none); or, at a place, starts after it sooner
     than the drive from the school. What he is taken by is worked out apart from the drive stops: with a
     place or without, and whatever day it began on. Never one at the school itself, and a drive time not
     known takes no run away. That run gives no block and no issue and is no stop in the day's chain, so every other
     block comes out as if it weren't there; the day's other run is judged on its own. A run already on
     Gmail comes off when an appointment is put over it and returns when the appointment moves. A run he
     took off by hand is no stop either.
   - Two runs at different places with less time between them than the drive (`_one_run_at_a_time`): the
     first stays; the later one gives no block, is no stop, and raises `Issue(kind=run_off)`, due at once:
     the engine sends him one message naming the run left off and why (`_run_off_lines`). A run of a series
     is kept by its slot (`sync_plan.run_slot`: the series, the run, the weekday) with the words last told for
     it: a later week's in the same words but the date (`sync_plan.standing`) isn't said again, and any other
     words are, every time, back to earlier ones too. A one-off is its own run: said whatever a series says,
     never with the line about later weeks, and not twice in the same words. Taking the first off by hand
     gives him the later one.
5. **Drives** for his own in-person Personal events and for `attend` events:
   - "Busy (drive there)" and "Busy (drive back)".
   - Origin and return: home, or the neighbouring event's place when the gap is shorter than a
     round trip home, as found. In a tight gap (0.28.9: it holds the round trip as found, not its two
     rounded blocks) he goes straight on when that drive is known and fits (at one place, home and
     back). Straight on, the one block is exactly the gap. Something of his at home wholly inside a
     gap he'd go straight on in sends him by home. In any gap, before the day's first stop or after its
     last, no block goes over something at home: the drive back ends when the first of it begins, the
     drive there starts when the last of it ends. A leg he can't make is `Issue(kind=impossible)`, and
     what that drive still needs between things at home is a block of its own (leg
     `event-back-<hash of the thing at home beside it>`).
     Something at home over the gap's edge (all day, or from before the last stop ends) changes nothing
     there.
   - None for online or call events (`drive.is_a_call`), or between two events at the same place
     with less time between them than the round trip home as found.
   - A gap shorter than the drive gives no block and raises `Issue(kind=impossible)`.
   - A drive there never starts before the previous stop's drive back ends (0.28.1): rounded up to
     the quarter hour, the two can be longer than the gap, so the drive there is cut short, or left
     out when no time is left: since 0.28.9, only where no known drive straight on fits. A drive back
     never runs past the next stop's start.
   - A stop over before an earlier one is (a pickup during a visit at the school) is none he leaves
     from: the drive back or on starts when the earlier one ends.
   - With one drive home not known, a known one longer than the gap is `Issue(kind=impossible)`, unless
     he can go straight on: then that is the block.
   - An unresolved place gives no block and raises `Issue(kind=unplaced)`.
6. **Trips:** days inside a trip (from family_copy's stays, `Plan.trip_days`) get no school runs and no local
   drives. A kids or "maybe busy" block gives way only while he is away (`Plan.away`), and in doubt it stays:
   - A stay with times: those times. One inside a block makes it two (the second's leg `part2`).
   - An all-day stay: the whole of every day between its first and its last. On the first day only from the
     start of a flight or drive of the trip, on the last only to the end of one; with none that day's blocks
     stay, so a one-night stay alone takes nothing off. A flight is family_copy's; a drive names the stay's place
     ("Drive to ..."), or is "Drive home" on the last day.
     Flights over four hours apart on the first day aren't one way out: the later counts. Known limit: on the
     last day the latest always counts, so one out again that evening clears the hours he is home between.
   - Two stays that share a day: he is away on it. With no day shared he may have been home that night.
   - A block for a Family event he goes to stays.
7. **Unclassified:** a timed Family event in work hours with class `""` gives a provisional kids
   block, titled "Maybe busy (family)", and raises `Issue(kind=unclassified)`.
   An event he asked for on both calendars (0.28.3) is planned from each: nothing the App keeps says the two
   are one event, and a guess could hide a real one. Alike, they give one more "Busy (family)" block over the
   same time and one set of drives.
8. **Exceptions:** a want whose `(role, day, source)` is in `exceptions` is dropped. An exception is
   made when he deletes one of our Personal blocks by hand (the engine records it from a proven
   tombstone of our own id). Family copies have no exceptions: a deleted copy comes back.
9. **Determinism:** the same inputs always give the same wants. There is no randomness and no clock.
10. **Times are compared in UTC** (0.28.1), never by the wall clock of one zone: in the hour repeated
   when summer time ends, 1:15 the second time is after 1:30 the first time.
11. **Names** (`sync_plan._block`; the owner's decision of Dec 2): a block on Gmail is named for its event (`TITLES`),
   and one over a Family event carries its place. The old words above (`PLAIN_TITLES`) are what an event marked
   private, one from his mail or one with no name still gives, with no place and visibility private. Free or busy is
   the block's own field (`Want.free`), never read from its title. A name or a place is shown whole or not at all
   (`_shared`): no part of one is ever cut out. One with a link, an address to write to, a number that isn't plainly a
   time, a date or a street, any word for a password, a word for a lock, Wi-Fi, a PIN or a code with any digit between
   the same commas but a clock time's or a date's (a house number too), or with a word told as its value ("code: x",
   "PIN is x", "door code x", "PIN x!", or "gate x" as the last part after a comma, a dash or a bracket), or a word
   for a booking or a payment with something like its code beside it, gives the old words (a place: nothing, as one
   with a "#" after a number). Such a word alone, but a password's, is an ordinary name, and a bare "Gate bluebird",
   "PIN bluebird" or "Lockbox 3/14" is shown: nothing marks it as a secret. A name the reader cut at 80 characters
   gives the old words too. A date this App put on Family from his mail, by itself or on his tap, is from his mail.

## Store (`sync_store.py`): tables added to `ledger.SCHEMA` with `CREATE TABLE IF NOT EXISTS`

- `sync_source(cal, rid, etag, raw, seen_at, PRIMARY KEY(cal, rid))`: the materialized view.
- `sync_cursor(cal PRIMARY KEY, token, ctag, full_at, complete)`.
- `sync_owned(key PRIMARY KEY, cal, ext_id, href, etag, gen, role, title, start, end, all_day,
  source, day, state, written_at, written_hash)`. state is `live` or `gone`. `written_hash` is the
  hash of what we last wrote, so a hand edit is seen as a mismatch. Place, privacy and shown-as are in it
  only when they aren't the old look, so older hashes still hold.
- `sync_journal(id INTEGER PRIMARY KEY, key, cal, op, ext_id, gen, state, before, after, at, fence)`.
  op is create, update or delete. state is planned, sent, confirmed, readback, failed or unknown.
- `sync_exception(role, day, source, why, at, PRIMARY KEY(role, day, source))`.
- `sync_health(key PRIMARY KEY, kind, detail, first_at, due, told_at, cleared_at)`. Raising an open
  item again keeps its earliest due time; it never moves later (0.28.1).
- Meta keys: `sync_mode` (off | shadow | active | rolled_back), `sync_fence` (an integer, moved on at
  each mode change), `sync_proof` (JSON of the last proof run), `sync_activated_at`.

## Writing (`sync_write.py`)

- `reconcile(cal, wants, owned, actual) -> list[Op]`, pure:
  - A want with no owned row: create.
  - An owned row whose live block differs from the want, by `written_hash` or by the block as
    read: update back to the want. The owner decided that derived blocks are owned. (A Family copy:
    only its times and the sync's own words, below.)
    An update is a PATCH: his note, colour or alert on a block stays. A change of name or look alone goes
    ten a cycle, soonest first (`paced`); a move never waits. One that hides a name (`hides`) goes before all
    else, also past an unreadable event or for one that is itself unreadable and marked private,
    and again at the reads of Gmail until one shows it gone (up to 5 minutes apart when it keeps failing).
    A named block he made private himself stays private (`Op.marked`); its words and times are still the sync's.
    An old-worded block he set a place, a privacy or a shown-as on is left until its event moves.
    Adoption matches the old words, and the block is then renamed where it is.
  - An owned row with no want: delete, but only if its source is proven gone or its want has a
    rule reason (the source moved out of class, an exception, or past). The engine passes `proof`.
  - An owned Personal row whose block was deleted by hand (a tombstone for our id): no op. The
    engine records an exception instead.
  - An owned Family copy deleted by hand: create again.
- **Family copies: what the family adds stays** (0.29.10). A copy is changed where it is
  (`caldav.edit_sync_ics`), never replaced: it is read at that moment, the sync's own lines (times, title,
  marker, key) are written again, and every other line goes back as it was read. There is no list of what is
  kept, so a place, a note, an alert, a link, a file or a colour can't be lost for not being on it. The write is
  held to the version just read (If-Match): a word typed in between makes it fail, and the next cycle has it.
  When both sides changed (`merged`, from what the sync last wrote):
  - **Times: the event wins,** also over a copy moved by hand. A copy says when his event is; any other time
    on it is wrong for everyone who reads it, and he can move the event itself.
  - **The title: each side keeps its own words.** The sync's own words follow the event and what was typed round
    them stays: "Sam - Dentist, bring forms" becomes "Sam - Checkup, bring forms". In a title reworded by hand
    only the words that changed are changed, if they are there once; else it stays, and only the times
    follow. A title edited while the event stays as it was is left. A blank one gets the sync's again.
    When a trip's place must hide, every word of it leaves the title, in any case and wherever it stands. If part of it
    may be left, or it is inside another word, the title is the sync's alone.
  - **Everything else: the family wins.** The sync has nothing of its own to say there. A private event takes off
    only what the sync wrote; what a person typed is theirs, is read by no rule and goes to no other
    calendar, log or message.
  - **A copy made their own** (it repeats, has people invited or a day of its own, or can't be read) is left
    whole, not even taken off: a write could change days the sync knows nothing of, or send mail to those people.
    Once it no longer matches its event he is told, once for each change, by day, all in one line with the day of each
    and what happened; the family is asked nothing.
  - **A cancelled event takes its copy off, with what was added to it.** The visit isn't happening, and a note can't
    be left on an event that isn't there. The same when he marks it free, declines it, makes it all-day or moves it
    more than 60 days out, when a visit becomes a trip, or when a series is split: that is a new event to the sync,
    with a copy of its own. A copy that has to be made again comes back without the family's lines.
  - **He is told when a copy with something added comes off** (`caldav.added`, or words in the title): one quiet line by
    day, naming each event and its day, once for each removal. What was added isn't in it. It is said once the
    removal was read back; until then it waits in meta (`sync_family_off`), through a lost answer or a restart.
    A copy of an event that is over comes off a day later, but one with something added to it stays.
  - Handing back to the old copier leaves a copy with something added or other words on it, and so does
    switching over; the old copier no longer takes such a copy over.
- **Ids:**
  - Google: `"hs" + sha256(f"onesync:{key}:{gen}")[:32]`, a fixed id, so a create is idempotent.
    Extended property private `harness=onesync`, `sync_key=<key>`.
  - CalDAV: UID `"hs-" + sha256(f"onesync:{key}")[:32]`, href `<collection>/<uid>.ics`, with
    `X-HARNESS-OWNED:1` and `X-HARNESS-SYNC-KEY:<key>`. The text is built by `caldav.build_copy_ics`
    or a sibling.
- **Every write goes through the journal:**
  - The row (planned, with the exact id and gen) is committed before the request.
  - Then sent, then confirmed (2xx), then readback (a GET shows what we sent).
  - On restart, a planned, sent, unknown or confirmed row is resolved by reading that exact id
    before anything is retried. A confirmed row (2xx came, read back not yet done) is only read,
    never written again (0.28.1).
  - Google: create a POST with the fixed id. On 409, GET the id: if it is ours and cancelled,
    revive it (PUT with `status: confirmed` and If-Match). Anything else gives gen+1, journaled
    first. Updates and deletes always send If-Match. On 412, replan.
  - CalDAV: create a PUT with `If-None-Match: *`. Update and delete send If-Match. Read back with a
    GET of the href.
- A write is attempted only while `sync_fence` equals the fence the cycle started with and the fence
  the journal row was planned under (checked in the same transaction that marks the row sent).

## Engine (`sync_engine.py`)

- **`tick(now)`** is called from `Controller._work()`. It does nothing when the mode is `off`. It is
  single-flight: one cycle at a time, with a cycle lock in meta.
- **Change checks:**
  - Family: ctag every 2 minutes, every 10 minutes between 22:00 and 6:00.
  - Personal: syncToken every 1 minute. That is cheap: an unchanged read returns no items.
  - A full read of both runs nightly at 3:00.
- **A cycle:**
  1. read
  2. update the source view
  3. classes from `meaning` judgments
  4. plan
  5. reconcile each calendar
  6. apply (active) or record the ops (shadow)
  7. update health items
- **Self-writes:** a delta made only of our own writes still runs a plan; it finds nothing to do.
- **Modes:**
  - `shadow` (the install default): everything except writes to real blocks. Ops are logged as a
    dry-run report in meta, with counts by role and op, and examples without titles.
  - `active`: the old writers (`family_copy.run`, `family_gmail.run`) are skipped. The engine
    writes.
  - `rolled_back`: the engine deletes its blocks that still match its last write (conditional),
    then the old writers run again.
- **Activation (automatic, once, after install):**
  1. The proof suite passes on throwaway events (below).
  2. Two consecutive shadow cycles produce the same plan.
  3. The planned deletions of old-system blocks are each backed by proof (the source is gone, or
     the old block has no want). Fewer than 20 are planned.
  4. Then **adoption**: each old block (a `family_copies` or `family_gmail` row, verified against
     what's on the calendar) whose role, start, end and title equal a want becomes owned under that
     want's key. It is not rewritten. Old blocks that are not adopted and are in the old tables are
     deleted by the new writer (a Family copy with something added to it is left). A copy the old copier made for
     the same event is adopted whatever it says now, and put right in place. Blocks in neither table are left alone and listed.
  5. The fence moves on, mode `active`, and he gets one line.
- **Automatic rollback, in the first 24 hours of active:** 3 or more failed or conflicting writes in
  an hour, or a write or switch-over health item past its due time. A read outage alone doesn't roll
  back: the old copiers couldn't read either. It then tells him in one
  line.
- **Proof suite**, run in shadow on his real calendars with events titled "Sync test …":
  - A test Personal event ("Sync test PT") gets a Family copy.
  - Moving it moves the copy.
  - Cancelling it removes the copy.
  - A recurring Personal test series with one occurrence cancelled loses only that copy.
  - A test Family event and a test Personal block: deleting the Personal block by hand records an
    exception and it isn't recreated.
  - Each step is read back through the new readers (proving ctag and syncToken detection, with
    latency recorded).
  - Everything is removed after, and the result is kept in `sync_proof`.
  - 0.28.1: each attempt has ids of its own (`sync_proof_attempts`), and its "tomorrow" and work slot
    are fixed when it starts. Its checks read the events back from the calendars' views, not the
    sync's own rows; a copy that can't be parsed counts as present. Each test event it asks to delete
    stays on `sync_proof_cleanup`, across builds, until an exact read (Google by id, Family by href)
    shows it gone and the view no longer has it (asked again if it is still there, kept on any other
    answer), with the health item `proof|cleanup` open meanwhile. The exception its hand delete made
    is removed only with its Family test event's entry, in the same transaction, by exact id.
- **Health:** each `Issue` and each engine problem becomes a `sync_health` row with a due time:
  - a calendar unread: Family 15 minutes, Personal 45 minutes
  - an incomplete read
  - a write unconfirmed
  - an adoption conflict

  Past its due time he gets one line, through the same notice path `family_gmail._problem` uses. No cards.
  What else began within one polling skew of it (ten minutes) goes in the same line, and one that began within
  that of a problem already told is that problem: a lost network is one line. One line more says it works
  again, once nothing is wrong. Between 10 PM and 7 AM only what can wait waits for the morning, and what is
  over by then is never said: a read or blind line, the working-again line, and a left-off run or a write
  failure whose event (a run: when he must be on the road) is after the first check past 7 AM. An earlier one
  is said at once. Each line is recorded as said only once it went out, in the same transaction as what it
  settles: one that couldn't be sent goes again next cycle, and a restart in between may say it twice.
- **Status:** `status_line()` for the Ingress page, and a `/health` field.

## Options (`config.yaml`)

- `sync_mode`: `"shadow"` by default. `"off"` disables the new sync; `"active"` is never set by
  hand (activation is automatic).
- `work_hours`: `"Mon-Fri 08:00-18:00"` by default.

## Tests (repo `tests/`)

Use `tests/fake_caldav.py` (add ctag, sync-token and multiget) and `FakeGoogle` from
`tests/test_family_gmail.py` (add syncToken, showDeleted, 410 and 409). Each module gets its own
`test_sync_*.py`. The Python suite runs from the repo root: `python -m pytest -q -p no:cacheprovider`.

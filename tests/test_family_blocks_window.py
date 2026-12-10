"""Harness 0.24.6: blocks from what Family events mean go on Gmail only up to the end of next week.

His rule: a block (and its drives) made from what a Family event means is written only when it starts
before the end of next week, the Sunday that ends it, in his time zone (family_gmail.school_horizon). A block
already on Gmail further out is left exactly as it is, with no wanted state and nothing reconciled,
until its day comes inside, as long as its Family event is unchanged; one whose event is cancelled, deleted
or moved comes off, and is written again only once the event's new day is inside (round 2 of review). The school runs keep their own rule (Harness 0.24.5). The test clock starts on Wednesday Oct 21,
2026, 9 AM in New York, so the end of next week is midnight starting Monday Nov 2 (after the clocks go
back on Nov 1).
"""
from __future__ import annotations

from datetime import datetime, timedelta

import pytest

from harness import family_gmail
from harness.family_gmail import school_horizon as horizon
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import NY, TZ, occ, seed, when
from test_family_gmail import count, g  # noqa: F401
from test_meaning_live import CLINIC, blocks, drives, go, goes, judged, live  # noqa: F401
from test_drive_covered import school_day

# Written for the block words before 0.24.8 (conftest.old_block_words).
pytestmark = pytest.mark.usefixtures("old_block_words")


def gmail_read(rig):
    """His Gmail calendar read, with something on it, after the clock moved on."""
    rig.feeds.window.occurrences = [occ("Errand", when(rig, days=20, hour=15))]


def far_titles(rig, day):
    return sorted(b[0] for b in blocks(rig) if b[1].astimezone(NY).date() == day)


@pytest.mark.parametrize("now, end", [
    (datetime(2026, 10, 21, 9, 0, tzinfo=NY), datetime(2026, 11, 2, tzinfo=NY)),      # a Wednesday
    (datetime(2026, 10, 19, 0, 0, tzinfo=NY), datetime(2026, 11, 2, tzinfo=NY)),      # Monday, midnight
    (datetime(2026, 11, 1, 23, 59, tzinfo=NY), datetime(2026, 11, 9, tzinfo=NY)),     # Sunday: this week ends today
    (datetime(2026, 11, 2, 0, 30, tzinfo=NY), datetime(2026, 11, 16, tzinfo=NY)),     # the Monday after
])
def test_the_end_of_next_week_is_the_sunday_that_ends_it_in_his_time_zone(now, end):
    got = horizon(now, TZ)
    assert got == end and got.utcoffset() == end.utcoffset()
    assert got.astimezone(NY).weekday() == 0 and (got.astimezone(NY).hour, got.astimezone(NY).minute) == (0, 0)


def test_a_day_three_weeks_out_gets_no_block_and_no_drives_until_it_comes_inside(drives):
    near, far = when(drives, days=3, hour=10), when(drives, days=21, hour=10)
    goes(drives, "Eye doctor", near, CLINIC)
    goes(drives, "Ear doctor", far, CLINIC)
    go(drives)
    go(drives)
    assert far_titles(drives, near.date()) == ["Busy (drive back)", "Busy (drive there)", "Busy (family)"]
    assert far_titles(drives, far.date()) == []                           # three weeks out: nothing
    rows = drives.ledger.db.execute("SELECT start FROM family_gmail").fetchall()
    assert all(datetime.fromisoformat(r["start"]) < horizon(drives.clock(), TZ) for r in rows)
    drives.clock.advance(days=14)                                          # Wed Nov 4: its week is next week
    gmail_read(drives)
    go(drives)
    go(drives)
    assert far_titles(drives, far.date()) == ["Busy (drive back)", "Busy (drive there)", "Busy (family)"]


def test_the_last_day_inside_gets_its_block_and_the_monday_after_does_not(drives):
    sunday, monday = when(drives, days=11, hour=10), when(drives, days=12, hour=10)
    assert sunday.weekday() == 6 and monday.weekday() == 0
    goes(drives, "Eye doctor", sunday, CLINIC)
    goes(drives, "Ear doctor", monday, CLINIC)
    go(drives)
    go(drives)
    assert "Busy (family)" in far_titles(drives, sunday.date())
    assert far_titles(drives, monday.date()) == []


@pytest.fixture
def far_block(drives, monkeypatch):
    """A block three weeks out, and its drives, already on Gmail (as an earlier version wrote them)."""
    far = when(drives, days=21, hour=10)
    seed(drives, "Book club", when(drives, days=40))                       # Family isn't otherwise empty
    drives.judge.by["Book club"] = judged()
    path = goes(drives, "Ear doctor", far, CLINIC)
    monkeypatch.setattr(family_gmail, "school_horizon", lambda now, tz: now + timedelta(days=365))
    go(drives)
    go(drives)
    monkeypatch.setattr(family_gmail, "school_horizon", horizon)
    assert far_titles(drives, far.date()) == ["Busy (drive back)", "Busy (drive there)", "Busy (family)"]
    drives.far, drives.far_path = far, path
    return drives


def snapshot(rig):
    rows = [tuple(r) for r in rig.ledger.db.execute(
        "SELECT key, event_id, generation, title, start, end, state, missing, place FROM family_gmail ORDER BY key")]
    return rows, {k: dict(v) for k, v in rig.google.events.items()}


TRIO = ["Busy (drive back)", "Busy (drive there)", "Busy (family)"]


def added(rig):
    return count(rig, "family_gmail_added")


def past_the_window(rig):
    """Rows still live on Gmail past the end of next week."""
    end = horizon(rig.clock(), TZ)
    return [r["title"] for r in rig.ledger.db.execute("SELECT * FROM family_gmail WHERE state='live'")
            if datetime.fromisoformat(r["start"]) >= end]


def cancelled_on_family(rig, path):
    """The same event, still on Family, marked cancelled there."""
    rig.icloud.seed(path, rig.icloud.events[path][1].replace("END:VEVENT", "STATUS:CANCELLED\r\nEND:VEVENT"))


def test_a_far_block_whose_event_is_unchanged_is_left_exactly_as_it_is(far_block):
    rig = far_block
    before, calls = snapshot(rig), len(rig.google.writes())
    for _ in range(4):
        go(rig)
    assert snapshot(rig) == before and len(rig.google.writes()) == calls
    assert sorted(past_the_window(rig)) == TRIO


@pytest.mark.parametrize("how", ["deleted", "cancelled"])
def test_a_far_block_whose_event_goes_comes_off_and_nothing_is_written(far_block, how):
    """Round 2 of review: a stale block doesn't sit on Gmail for weeks."""
    rig = far_block
    if how == "deleted":
        del rig.icloud.events[rig.far_path]
    else:
        cancelled_on_family(rig, rig.far_path)
    adds = added(rig)
    for _ in range(4):
        go(rig)
    assert far_titles(rig, rig.far.date()) == []
    assert count(rig, "family_gmail_cancelled") == 3 and added(rig) == adds
    assert past_the_window(rig) == []
    rig.clock.advance(days=14)                                               # its day comes inside
    gmail_read(rig)
    for _ in range(3):
        go(rig)
    assert far_titles(rig, rig.far.date()) == [] and added(rig) == adds   # never written again


def test_a_far_block_whose_event_moves_to_another_far_day_comes_off_and_none_is_written(far_block):
    rig = far_block
    moved = rig.far + timedelta(days=2, hours=2)                             # Nov 13: still past the window
    assert moved >= horizon(rig.clock(), TZ)
    adds = added(rig)
    goes(rig, "Ear doctor", moved, CLINIC)
    for _ in range(4):
        go(rig)
    assert far_titles(rig, rig.far.date()) == [] and far_titles(rig, moved.date()) == []
    assert count(rig, "family_gmail_cancelled") == 3 and added(rig) == adds
    rig.clock.advance(days=14)                                               # Wed Nov 4: Nov 13 is next week
    gmail_read(rig)
    for _ in range(3):
        go(rig)
    assert far_titles(rig, moved.date()) == TRIO                             # written once it's inside
    assert far_titles(rig, rig.far.date()) == []


def test_a_far_block_whose_event_moves_into_the_window_follows_it(far_block):
    rig = far_block
    moved = when(rig, days=4, hour=13)
    goes(rig, "Ear doctor", moved, CLINIC)
    for _ in range(4):
        go(rig)
    assert far_titles(rig, rig.far.date()) == []                             # the old one is gone
    assert far_titles(rig, moved.date()) == TRIO                             # and it's where the event is now
    assert ("Busy (family)", moved, moved + timedelta(hours=1), CLINIC) in blocks(rig)
    assert past_the_window(rig) == []


def he_removes_the_far_block(rig):
    [uid] = [k for k, e in rig.google.live().items() if e["summary"] == "Busy (family)"]
    rig.google.events[uid]["status"] = "cancelled"
    rig.google.events[uid]["etag"] = rig.google._etag()
    return uid


@pytest.mark.parametrize("days", [4, 23])                                   # into the window, or another far day
def test_a_far_block_he_removed_stays_removed_when_its_event_moves(far_block, days):
    rig = far_block
    uid = he_removes_the_far_block(rig)
    moved = when(rig, days=days, hour=13)
    goes(rig, "Ear doctor", moved, CLINIC)
    for _ in range(4):
        go(rig)
    rig.clock.advance(days=14)                                               # every day involved is inside now
    gmail_read(rig)
    for _ in range(4):
        go(rig)
    row = rig.ledger.db.execute("SELECT key, state FROM family_gmail WHERE event_id=?", (uid,)).fetchone()
    assert row["state"] == "removed"                                         # his removal, and it stays off
    assert [r[0] for r in rig.ledger.db.execute(
        "SELECT event_id FROM family_gmail WHERE key=?", (row["key"],))] == [uid]   # never written again
    assert "Busy (family)" not in [b[0] for b in blocks(rig)]
    assert far_titles(rig, moved.date()) == ["Busy (drive back)", "Busy (drive there)"]


def test_a_far_block_he_removes_by_hand_is_not_reconciled_until_its_day_comes_inside(far_block):
    rig = far_block
    [uid] = [k for k, e in rig.google.live().items() if e["summary"] == "Busy (family)"]
    rig.google.events[uid]["status"] = "cancelled"
    rig.google.events[uid]["etag"] = rig.google._etag()
    before = snapshot(rig)[0]
    for _ in range(4):
        go(rig)
    assert snapshot(rig)[0] == before                                       # no missing count, no state
    rig.clock.advance(days=14)
    gmail_read(rig)
    for _ in range(4):
        go(rig)
    state = rig.ledger.db.execute("SELECT state FROM family_gmail WHERE event_id=?", (uid,)).fetchone()["state"]
    assert state == "removed"                                                # his removal, and it stays off
    assert "Busy (family)" not in far_titles(rig, rig.far.date())


@pytest.mark.parametrize("day, written", [(3, True), (21, False)])
def test_school_runs_keep_their_own_rule(drives, day, written):
    """Unchanged by this: the runs follow their own this-week-and-next rule (Harness 0.24.5)."""
    start = school_day(drives, day)
    go(drives)
    go(drives)
    runs = {"Busy (school drop-off)", "Busy (school pickup)"} & set(far_titles(drives, start.date()))
    assert runs == ({"Busy (school drop-off)", "Busy (school pickup)"} if written else set())


def test_far_school_runs_already_on_gmail_stay_when_their_school_day_goes(drives, monkeypatch):
    """Unchanged by round 2: the runs past the window are left as they are, even with the school day gone."""
    start = school_day(drives, 21)
    monkeypatch.setattr(family_gmail, "school_horizon", lambda now, tz: now + timedelta(days=365))
    go(drives)
    go(drives)
    monkeypatch.setattr(family_gmail, "school_horizon", horizon)
    runs = {"Busy (school drop-off)", "Busy (school pickup)"}
    assert runs <= set(far_titles(drives, start.date()))
    for path in [p for p in drives.icloud.events if "/day-" in p]:
        del drives.icloud.events[path]
    for _ in range(4):
        go(drives)
    assert runs <= set(far_titles(drives, start.date()))

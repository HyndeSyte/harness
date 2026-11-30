"""Harness 0.24.6: blocks from what Family events mean go on Gmail only up to the end of next week.

His rule: a block (and its drives) made from what a Family event means is written only when it starts
before the end of next week, the Sunday that ends it, in his time zone (family_gmail.school_horizon). A block
already on Gmail further out is left exactly as it is, with no wanted state and nothing reconciled,
until its day comes inside. The school runs keep their own rule (Harness 0.24.5). The test clock starts on Wednesday Oct 21,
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


def test_a_far_block_already_on_gmail_is_left_untouched_when_its_event_moves(far_block):
    rig = far_block
    before, calls = snapshot(rig), len(rig.google.writes())
    goes(rig, "Ear doctor", rig.far + timedelta(days=1, hours=2), CLINIC)    # moved on Family
    for _ in range(3):
        go(rig)
    assert snapshot(rig) == before and len(rig.google.writes()) == calls


def test_a_far_block_already_on_gmail_is_left_untouched_when_its_event_goes(far_block):
    rig = far_block
    before, calls = snapshot(rig), len(rig.google.writes())
    del rig.icloud.events[rig.far_path]                                     # gone from Family
    for _ in range(4):
        go(rig)
    assert snapshot(rig) == before and len(rig.google.writes()) == calls
    assert count(rig, "family_gmail_cancelled") == 0
    rig.clock.advance(days=14)                                               # its day comes inside
    gmail_read(rig)
    for _ in range(3):
        go(rig)
    assert far_titles(rig, rig.far.date()) == []                             # followed the usual way now
    assert count(rig, "family_gmail_cancelled") == 3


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

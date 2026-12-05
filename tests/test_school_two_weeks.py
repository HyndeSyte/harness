"""Harness 0.24.5: school runs only for this week and next (Dane's rule, Nov 28).

The rig's clock starts Wednesday Oct 21, 2026, 9:00 in New York, so this week ends Sunday Oct 25
and next week ends Sunday Nov 1, the day the clocks go back. All names are invented.
"""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest

from harness import family_gmail
from harness.family_gmail import DROP_TITLE, PICK_TITLE, school_horizon
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import NY, TZ, seed, when
from test_family_gmail import g, go, local, school, school_day  # noqa: F401
from test_meaning_live import answer_ex, judged, make_live, ob

M = timedelta(minutes=1)


def changes(rig):
    return [c for c in rig.google.calls if c[0] != "GET"]


RUN = {"School drop-off": DROP_TITLE, "School pickup": PICK_TITLE}


def runs_on(rig):
    """Each run block on Gmail, by its title and local day."""
    out = []
    for v in rig.google.live().values():
        start = datetime.fromisoformat(v["start"]["dateTime"]).astimezone(NY)
        # By what each run is (its record), as Gmail now names them "School drop-off" and "School pickup".
        out.append((RUN[v["summary"]], start.date().isoformat(), start.strftime("%H:%M")))
    return sorted(out)


# -- the horizon itself ---------------------------------------------------------------------

def test_the_horizon_is_midnight_starting_the_monday_after_next():
    wed = datetime(2026, 10, 21, 9, tzinfo=NY)
    assert school_horizon(wed, TZ) == datetime(2026, 11, 2, tzinfo=NY)
    assert family_gmail.SCHOOL_WEEKS == 2


def test_the_horizon_turns_at_midnight_his_time_not_utc():
    sunday_late = datetime(2026, 11, 8, 23, 59, tzinfo=NY)     # Monday 04:59 in UTC
    assert school_horizon(sunday_late, TZ) == datetime(2026, 11, 16, tzinfo=NY)
    monday = datetime(2026, 11, 9, 0, 0, tzinfo=NY)
    assert school_horizon(monday, TZ) == datetime(2026, 11, 23, tzinfo=NY)
    assert school_horizon(monday - M, TZ) == datetime(2026, 11, 16, tzinfo=NY)


def test_the_horizon_across_a_daylight_saving_change():
    # Clocks go back Sunday Nov 1, 2026: the horizon is midnight in standard time.
    h = school_horizon(datetime(2026, 10, 21, 9, tzinfo=NY), TZ)
    assert h.utcoffset() == timedelta(hours=-5) and h.astimezone(ZoneInfo("UTC")).hour == 5
    # Clocks go forward Sunday Mar 14, 2027: the horizon after it is midnight in daylight time.
    h = school_horizon(datetime(2027, 3, 3, 12, tzinfo=NY), TZ)
    assert h == datetime(2027, 3, 15, tzinfo=NY) and h.utcoffset() == timedelta(hours=-4)


# -- the title-rule path ----------------------------------------------------------------------

def test_this_week_and_next_sunday_get_both_runs_the_monday_after_none(school):
    school_day(school, days=2)       # Friday this week
    school_day(school, days=11)      # Sunday Nov 1, next week's last day, clocks gone back
    school_day(school, days=12)      # Monday Nov 2: further out
    go(school)
    assert runs_on(school) == [(DROP_TITLE, "2026-10-23", "08:00"), (DROP_TITLE, "2026-11-01", "08:00"),
                               (PICK_TITLE, "2026-10-23", "15:00"), (PICK_TITLE, "2026-11-01", "15:00")]


def test_next_weeks_runs_are_added_as_the_days_pass(school):
    school_day(school, days=12)      # Monday Nov 2
    go(school)
    assert school.google.live() == {}
    school.clock.t = datetime(2026, 10, 25, 23, 59, tzinfo=NY)
    go(school)
    assert school.google.live() == {}             # still this week until midnight his time
    school.clock.t = datetime(2026, 10, 26, 0, 0, tzinfo=NY)
    go(school)
    assert [r[:2] for r in runs_on(school)] == [(DROP_TITLE, "2026-11-02"), (PICK_TITLE, "2026-11-02")]


def _far_blocks(rig, monkeypatch, days=20):
    """Run blocks written further out, as an earlier version did, then the rule as it is now."""
    path = school_day(rig, days=days)
    monkeypatch.setattr(family_gmail, "SCHOOL_WEEKS", 10)
    go(rig)
    monkeypatch.setattr(family_gmail, "SCHOOL_WEEKS", 2)
    assert len(rig.google.live()) == 2
    return path


def test_blocks_further_out_are_never_removed_or_moved(school, monkeypatch):
    path = _far_blocks(school, monkeypatch)
    before = {k: dict(v) for k, v in school.google.live().items()}
    school.google.calls.clear()
    for _ in range(3):
        go(school)
    assert changes(school) == [] and school.google.live() == before
    # Family moves that day, still further out: the block stays where it was.
    del school.icloud.events[path]
    school_day_moved = seed(school, "School Day", when(school, days=20, hour=9, minute=30), hours=6.75)
    for _ in range(3):
        go(school)
    assert changes(school) == [] and school.google.live() == before
    # And Family drops that day altogether: still nothing taken off.
    del school.icloud.events[school_day_moved]
    for _ in range(3):
        go(school)
    assert changes(school) == [] and school.google.live() == before


def test_the_status_line_counts_the_blocks_further_out(school, monkeypatch):
    _far_blocks(school, monkeypatch)
    school_day(school, days=3)
    go(school)
    assert school.gm.school_far_line() == "School runs on Gmail further out than this week and next: 2"
    assert "School runs on Gmail further out than this week and next: 2" in school.c.status_text()
    assert school.gm.status_line() == "Blocks on Gmail from Family: on, 4 on Gmail now"


def test_the_status_line_says_none_and_is_quiet_with_no_school_setting(school, g):
    go(school)
    assert school.gm.school_far_line() == "School runs on Gmail further out than this week and next: 0"
    school.gm.school_fn = lambda: ()
    assert school.gm.school_far_line() == ""


# -- the live-judgment path, and receipts -----------------------------------------------------

@pytest.fixture
def live_school(school):
    return make_live(school)


def _school_judged(rig, *days):
    eid = answer_ex(rig, "School Day", ["transport"])
    out = []
    for d in days:
        start = when(rig, days=d, hour=8, minute=30)
        school_day(rig, days=d)
        out.append(judged(ob("transport", start - 30 * M, start, place="school"), cites=[eid]))
    return out


def receipts(rig):
    return [r["title"] for r in rig.ledger.db.execute("SELECT title FROM meaning_receipts").fetchall()]


def test_live_judgments_keep_the_same_horizon_and_school_runs_get_no_receipt(live_school):
    live = live_school
    live.judge.script = _school_judged(live, 4, 11, 12)
    go(live)                                      # judged
    go(live)                                      # Gmail follows
    assert [r[:2] for r in runs_on(live)] == [(DROP_TITLE, "2026-10-25"), (DROP_TITLE, "2026-11-01"),
                                              (PICK_TITLE, "2026-10-25"), (PICK_TITLE, "2026-11-01")]
    assert receipts(live) == []


def test_another_block_gets_no_receipt_either(live_school):
    """Harness 0.24.6: no block from what Family events mean gets a receipt any more."""
    live = live_school
    sitting = when(live, days=3, hour=18)
    seed(live, "Kid sitting", sitting)
    eid = answer_ex(live, "Kid sitting", ["supervision"])
    live.judge.script = [judged(ob("supervision", sitting, sitting + timedelta(hours=1)), cites=[eid])]
    go(live)
    go(live)
    assert live.google.titles() == ["Watching kids (Kid sitting)"]
    assert receipts(live) == []


def test_live_blocks_further_out_are_left_as_they_are(live_school, monkeypatch):
    live = live_school
    live.judge.script = _school_judged(live, 20)
    monkeypatch.setattr(family_gmail, "SCHOOL_WEEKS", 10)
    go(live)
    go(live)
    monkeypatch.setattr(family_gmail, "SCHOOL_WEEKS", 2)
    before = {k: dict(v) for k, v in live.google.live().items()}
    assert len(before) == 2
    live.google.calls.clear()
    for _ in range(3):
        go(live)
    assert changes(live) == [] and live.google.live() == before
    assert live.gm.school_far_line().endswith(": 2")

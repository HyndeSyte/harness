"""Harness 0.24.6, round 1 of review: proof, not new behaviour.

1. The edge of the window in his time zone: Sunday's event gets its block, Monday's doesn't, and a block
   already on that Monday, its event unchanged, is left exactly as it is until its day comes inside.
2. A Family block he deleted by hand stays deleted on every later sync, also after its date leaves the
   window and comes back. What remembers that is his removal's row in the family_gmail table
   (state 'removed', keyed by the Family event's uid and instance), not meaning_receipts, so dropping
   receipts can't lose it.
3. With old receipt rows still in the database, the digest has no receipt line and nothing is sent.
4. School runs in live mode: reconciled as on the title-rule path (moved, cancelled, removed by hand).

The rig's clock starts Wednesday Oct 21, 2026, 9 AM in New York: the end of next week is midnight
starting Monday Nov 2 (after the clocks go back on Sunday Nov 1). All names are invented.
"""
from __future__ import annotations

import dataclasses
from datetime import datetime, timedelta, timezone

import pytest

from harness import family_gmail, meaning_live
from harness.family_gmail import DROP_TITLE, PICK_TITLE, school_horizon
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import NY, TZ, occ, seed, when
from test_family_gmail import count, g, he_deletes  # noqa: F401
from test_meaning_live import (CLINIC, _ics, answer_ex, blocks, drives, go, goes, judged, live,  # noqa: F401
                               no_receipt_anywhere, ob, old_receipt)

# Written for the block words before 0.24.8 (conftest.old_block_words).
pytestmark = pytest.mark.usefixtures("old_block_words")

M = timedelta(minutes=1)
RUNS = {DROP_TITLE, PICK_TITLE}


def gmail_read(rig):
    """His Gmail calendar read, with something on it, after the clock moved on."""
    rig.feeds.window.occurrences = [occ("Errand", when(rig, days=20, hour=15))]


def on_day(rig, day):
    return sorted(b[0] for b in blocks(rig) if b[1].astimezone(NY).date() == day)


def rows(rig):
    return [tuple(r) for r in rig.ledger.db.execute(
        "SELECT key, event_id, generation, title, start, end, state, missing, place FROM family_gmail ORDER BY key")]


def gmail(rig):
    return {k: dict(v) for k, v in rig.google.events.items()}


def not_empty(rig):
    """Family isn't otherwise empty, so a block whose event goes is taken off the usual way."""
    seed(rig, "Book club", when(rig, days=40))
    rig.judge.by["Book club"] = judged()


# -- 1. the window's edge, in his time zone ---------------------------------------------------------

def test_sunday_late_evening_his_time_is_inside_though_it_is_monday_in_utc(drives):
    """The edge is midnight his time, not UTC: 9:30 PM Sunday Nov 1 in New York is 2:30 AM Monday in UTC."""
    sunday = when(drives, days=11, hour=21, minute=30)
    monday = when(drives, days=12, hour=0, minute=30)
    assert sunday.weekday() == 6 and sunday.astimezone(timezone.utc).weekday() == 0
    assert monday.weekday() == 0
    assert sunday < school_horizon(drives.clock(), TZ) <= monday
    goes(drives, "Eye doctor", sunday, CLINIC)
    goes(drives, "Ear doctor", monday, CLINIC)
    go(drives)
    go(drives)
    assert on_day(drives, sunday.date()) == ["Busy (drive back)", "Busy (drive there)", "Busy (family)"]
    assert on_day(drives, monday.date()) == []
    assert all(datetime.fromisoformat(r[4]) < school_horizon(drives.clock(), TZ) for r in rows(drives))


@pytest.fixture
def monday_block(drives, monkeypatch):
    """A block (and its drives) on Monday Nov 2, the first day outside, already on Gmail as an earlier
    version wrote it."""
    not_empty(drives)
    monday = when(drives, days=12, hour=10)
    assert monday.weekday() == 0 and monday >= school_horizon(drives.clock(), TZ)
    path = goes(drives, "Ear doctor", monday, CLINIC)
    monkeypatch.setattr(family_gmail, "school_horizon", lambda now, tz: now + timedelta(days=365))
    go(drives)
    go(drives)
    monkeypatch.setattr(family_gmail, "school_horizon", school_horizon)
    assert on_day(drives, monday.date()) == ["Busy (drive back)", "Busy (drive there)", "Busy (family)"]
    drives.monday, drives.monday_path = monday, path
    return drives


def test_a_block_already_on_that_monday_is_untouched_until_its_date_comes_inside(monday_block):
    rig = monday_block
    before, writes = (rows(rig), gmail(rig)), len(rig.google.writes())
    for _ in range(3):
        go(rig)
    assert (rows(rig), gmail(rig)) == before and len(rig.google.writes()) == writes
    rig.clock.t = datetime(2026, 10, 25, 23, 59, tzinfo=NY)                   # Sunday night: still outside
    gmail_read(rig)
    assert school_horizon(rig.clock(), TZ) == rig.monday.replace(hour=0)
    for _ in range(3):
        go(rig)
    assert (rows(rig), gmail(rig)) == before and len(rig.google.writes()) == writes
    rig.clock.t = datetime(2026, 10, 26, 0, 1, tzinfo=NY)                     # Monday: its week is next week
    gmail_read(rig)
    goes(rig, "Ear doctor", rig.monday + timedelta(hours=3), CLINIC)          # moved on Family, same Monday
    for _ in range(3):
        go(rig)
    moved = rig.monday + timedelta(hours=3)
    assert ("Busy (family)", moved, moved + 60 * M, CLINIC) in blocks(rig)    # followed the usual way now
    assert not [b for b in blocks(rig) if b[1] == rig.monday]


# -- 2. a block he deleted by hand stays deleted ------------------------------------------------------

def family_block(rig):
    [(key, uid)] = [(r["key"], r["event_id"]) for r in rig.ledger.db.execute(
        "SELECT key, event_id FROM family_gmail WHERE title='Busy (family)'")]
    return key, uid


def test_a_block_he_deleted_stays_deleted_also_after_its_date_leaves_the_window_and_comes_back(drives):
    rig = drives
    not_empty(rig)
    near = when(rig, days=3, hour=10)
    goes(rig, "Eye doctor", near, CLINIC)
    go(rig)
    go(rig)
    key, uid = family_block(rig)
    he_deletes(rig, uid)
    for _ in range(4):
        go(rig)
    # What remembers it: his removal's own row in family_gmail, by the event's key.
    row = rig.ledger.db.execute("SELECT * FROM family_gmail WHERE key=?", (key,)).fetchone()
    assert row["state"] == "removed" and count(rig, "family_gmail_removed") == 1
    assert "Busy (family)" not in on_day(rig, near.date())
    # Moved out past the end of next week on Family, then back in again.
    far = when(rig, days=21, hour=10)
    goes(rig, "Eye doctor", far, CLINIC)
    for _ in range(3):
        go(rig)
    assert on_day(rig, far.date()) == []
    back = when(rig, days=4, hour=13)
    goes(rig, "Eye doctor", back, CLINIC)
    for _ in range(3):
        go(rig)
    assert "Busy (family)" not in on_day(rig, back.date())
    # A day on, a later read still keeps it off.
    rig.clock.advance(days=1)
    gmail_read(rig)
    for _ in range(3):
        go(rig)
    assert not [b for b in blocks(rig) if b[0] == "Busy (family)"]
    assert rig.ledger.db.execute("SELECT state FROM family_gmail WHERE key=?", (key,)).fetchone()[0] == "removed"
    assert [r["event_id"] for r in rig.ledger.db.execute(
        "SELECT event_id FROM family_gmail WHERE key=?", (key,))] == [uid]      # never written again


def test_the_removal_is_not_in_meaning_receipts_so_dropping_receipts_cant_lose_it(drives):
    rig = drives
    not_empty(rig)
    near = when(rig, days=3, hour=10)
    goes(rig, "Eye doctor", near, CLINIC)
    go(rig)
    go(rig)
    key, uid = family_block(rig)
    he_deletes(rig, uid)
    for _ in range(4):
        go(rig)
    assert rig.ledger.db.execute("SELECT COUNT(*) FROM meaning_receipts").fetchone()[0] == 0
    # Old receipt rows for that very block, of every kind, then a restart: they are dropped, the
    # removal isn't.
    for n, state in enumerate(("written", "new", "unconfirmed", "shown", "undone")):
        old_receipt(rig, f"{key[:24]}.{n}", key, state, start=near)
    again = meaning_live.MeaningLive(rig.ledger, rig.m, rig.feeds, tz=TZ, on_fn=lambda: True)
    rig.gm.live = rig.c.meaning_live = rig.c.callbacks.meaning_live = again
    again.bind(rig.c.config.owner_user_id)
    assert rig.ledger.db.execute("SELECT COUNT(*) FROM meaning_receipts").fetchone()[0] == 0
    assert rig.ledger.db.execute("SELECT state FROM family_gmail WHERE key=?", (key,)).fetchone()[0] == "removed"
    # Even the whole receipt table emptied by hand changes nothing.
    with rig.ledger.tx() as db:
        db.execute("DELETE FROM meaning_receipts")
    for _ in range(4):
        go(rig)
    assert "Busy (family)" not in on_day(rig, near.date())
    assert rig.ledger.db.execute("SELECT state FROM family_gmail WHERE key=?", (key,)).fetchone()[0] == "removed"


# -- 3. old receipt rows still there: no digest line, nothing sent ---------------------------------

def test_old_receipt_rows_still_in_the_database_give_no_digest_line_and_nothing_is_sent(live, monkeypatch):
    """Even if dropping them at start failed and every old row were still there, nothing reads them for a
    card or a line: the digest says nothing of them, and no card goes out."""
    def broken(self):
        raise RuntimeError("record unreadable")
    monkeypatch.setattr(meaning_live.MeaningLive, "drop_receipts", broken)
    again = meaning_live.MeaningLive(live.ledger, live.m, live.feeds, tz=TZ, on_fn=lambda: True)  # starts anyway
    live.gm.live = live.c.meaning_live = live.c.callbacks.meaning_live = again
    again.bind(live.c.config.owner_user_id)
    for n, state in enumerate(("written", "new", "unconfirmed", "shown")):
        old_receipt(live, f"{'k' * 24}.{n}", "k" * 32, state)
    sent = len(live.bot.sent)
    d = live.c._compose_digest(paused=False)
    for words in ("from what Family events mean", "Added to your Gmail", "not confirmed", "Turkey harvest",
                  "watching kids", "each on its own card"):
        assert words not in repr(d), words
    live.c.config = dataclasses.replace(live.c.config, digest_time="00:00")
    live.ledger.set_meta("digest_date", "")
    go(live)
    live.tick()
    assert live.ledger.get_meta("digest_date")                               # the digest went out
    assert live.ledger.db.execute("SELECT COUNT(*) FROM meaning_receipts").fetchone()[0] == 4   # still there
    out = [s for s in live.bot.sent[sent:]]
    assert not [s for s in out if "Turkey harvest" in s[1] or "from what Family events mean" in s[1]]
    assert not [s for s in out if s[2] and any(t in ("Not mine", "Wrong time", "Not this time")
                                               for r in s[2] for t, _ in r)]
    assert not [r for r in live.ledger.db.execute("SELECT kind FROM choices WHERE kind='meaning_undo'")]


# -- 4. school runs in live mode: reconciled as on the title-rule path -------------------------------

def school(rig, start, hours=7, uid="day-round1"):
    """The kids' school day on Family by one uid, so seeding it again moves it."""
    path = f"{FAMILY_PATH}{uid}.ics"
    rig.icloud.seed(path, _ics(uid, "School day", start, hours, ""))
    eid = answer_ex(rig, "School day", ["transport"])
    rig.judge.by["School day"] = judged(ob("transport", start, start + timedelta(hours=hours), place="school"),
                                        cites=[eid])
    return path


def runs(rig):
    return sorted((b[0], f"{b[1].astimezone(NY):%m-%d %H:%M}") for b in blocks(rig) if b[0] in RUNS)


def test_live_school_runs_follow_a_school_day_that_moves(drives):
    not_empty(drives)
    school(drives, when(drives, days=3, hour=8, minute=15))
    go(drives)
    go(drives)
    assert runs(drives) == [(DROP_TITLE, "10-24 07:45"), (PICK_TITLE, "10-24 15:00")]
    school(drives, when(drives, days=3, hour=9, minute=15))                   # starts an hour later
    for _ in range(3):
        go(drives)
    assert runs(drives) == [(DROP_TITLE, "10-24 08:45"), (PICK_TITLE, "10-24 16:00")]


def test_live_school_runs_come_off_when_the_school_day_is_cancelled(drives):
    not_empty(drives)
    path = school(drives, when(drives, days=3, hour=8, minute=15))
    go(drives)
    go(drives)
    assert len(runs(drives)) == 2
    del drives.icloud.events[path]
    for _ in range(3):
        go(drives)
    assert runs(drives) == []


def test_a_live_school_run_he_removed_stays_removed(drives):
    not_empty(drives)
    school(drives, when(drives, days=3, hour=8, minute=15))
    go(drives)
    go(drives)
    [uid] = [k for k, e in drives.google.live().items() if e["summary"] == DROP_TITLE]
    he_deletes(drives, uid)
    for _ in range(4):
        go(drives)
    assert runs(drives) == [(PICK_TITLE, "10-24 15:00")]
    assert drives.ledger.db.execute("SELECT state FROM family_gmail WHERE event_id=?", (uid,)).fetchone()[0] \
        == "removed"

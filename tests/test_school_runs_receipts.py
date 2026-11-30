"""Harness 0.24.6: blocks from what Family events mean only for this week and next, and a receipt only
for a write made at that same read, read back from his calendar, one per block (Dane's rule, Nov 30).

The rig's clock starts Wednesday Oct 21, 2026, 9:00 in New York, so next week ends Sunday Nov 1.
All names are invented.
"""
from datetime import datetime, timedelta

import pytest

from harness import meaning_live
from harness.family_gmail import DROP_TITLE, PICK_TITLE
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import NY, seed, when
from test_family_gmail import g, go, school, school_day  # noqa: F401
from test_meaning_live import ByTitle, answer_ex, judged, make_live, ob
from test_school_two_weeks import runs_on

M = timedelta(minutes=1)
H = timedelta(hours=1)


@pytest.fixture
def live(g):
    rig = make_live(g)
    rig.judge = ByTitle()                         # each event judged by its title, in any order
    return rig


@pytest.fixture
def live_school(school):
    return make_live(school)


def receipts(rig):
    return [(r["title"], r["state"]) for r in
            rig.ledger.db.execute("SELECT title, state FROM meaning_receipts ORDER BY id").fetchall()]


def sitting(rig, title, days, hour=18):
    """A Family event judged to have him watching the kids."""
    start = when(rig, days=days, hour=hour)
    seed(rig, title, start)
    eid = answer_ex(rig, title, ["supervision"])
    rig.judge.by[title] = judged(ob("supervision", start, start + H), cites=[eid])


def test_a_block_written_days_earlier_gets_no_receipt(live):
    sitting(live, "Kid sitting", 6)
    go(live)
    go(live)                                      # written Wednesday, and found right after
    assert live.google.titles() == ["Busy (watching kids)"]
    live.live.send_receipts()                     # Thursday's digest: its card
    live.tick()
    assert receipts(live) == [("Busy (watching kids)", "shown")]
    # Another one written, then the morning digests skip a few days (held, or none sent).
    live.clock.advance(hours=2)
    sitting(live, "Pat stays over", 5)
    go(live)
    go(live)
    assert sorted(live.google.titles()) == ["Busy (watching kids)", "Busy (watching kids)"]
    live.live.send_receipts()                     # this run's write: its card
    live.clock.advance(days=3)
    for _ in range(3):
        go(live)
    assert live.live.digest_line() == "" and live.live.send_receipts() == 0


def test_a_receipt_from_before_the_last_digest_is_dropped_not_sent(live):
    """Like the cards of Nov 29 and 30: blocks written on earlier days, their receipts still waiting."""
    live.live.send_receipts()                     # a digest went out
    sitting(live, "Kid sitting", 6)
    go(live)
    go(live)
    live.ledger.db.execute("UPDATE meaning_receipts SET created_at=?",
                           ((live.clock() - timedelta(days=8)).isoformat(),))   # written a week before
    assert live.live.digest_line() == ""
    assert live.live.send_receipts() == 0
    assert receipts(live) == [("Busy (watching kids)", "past")]


def test_two_family_events_for_one_block_give_one_receipt(live):
    start = when(live, days=4, hour=18)
    seed(live, "Kid sitting", start)
    seed(live, "Pat stays over", start)
    a = answer_ex(live, "Kid sitting", ["supervision"])
    b = answer_ex(live, "Pat stays over", ["supervision"])
    live.judge.by["Kid sitting"] = judged(ob("supervision", start, start + H), cites=[a])
    live.judge.by["Pat stays over"] = judged(ob("supervision", start, start + H), cites=[b])
    go(live)
    go(live)
    assert set(live.google.titles()) == {"Busy (watching kids)"}
    assert live.live.digest_line().startswith("New on Gmail from what Family events mean: 1 block,")
    assert live.live.send_receipts() == 1
    live.tick()
    assert len([s for s in live.bot.sent if s[1].startswith("Added to your Gmail")]) == 1


def test_two_school_day_events_on_one_day_give_one_run_each_and_no_receipt(live_school):
    live = live_school
    eid = answer_ex(live, "School Day", ["transport"])
    start = when(live, days=2, hour=8, minute=30)
    school_day(live, days=2)
    seed(live, "School Day", start, hours=6.75)   # Family has the day twice
    live.judge = ByTitle()
    live.judge.by["School Day"] = judged(ob("transport", start - 30 * M, start, place="school"), cites=[eid])
    go(live)
    go(live)
    assert [r[:2] for r in runs_on(live)] == [(DROP_TITLE, "2026-10-23"), (PICK_TITLE, "2026-10-23")]
    assert live.live.send_receipts() == 0 and live.live.digest_line() == ""


def test_a_block_three_weeks_out_is_not_written(live):
    sitting(live, "Kid sitting", 21)
    go(live)
    go(live)
    assert live.google.live() == {} and receipts(live) == []
    assert live.live.digest_line() == ""


def test_a_block_inside_next_week_is_written_and_one_just_past_it_is_not(live):
    # Sunday Nov 1 is next week's last day; Monday Nov 2 is past it.
    sunday = when(live, days=11, hour=18)
    monday = when(live, days=12, hour=18)
    seed(live, "Kid sitting", sunday)
    seed(live, "Pat stays over", monday)
    a = answer_ex(live, "Kid sitting", ["supervision"])
    b = answer_ex(live, "Pat stays over", ["supervision"])
    live.judge.by["Kid sitting"] = judged(ob("supervision", sunday, sunday + H), cites=[a])
    live.judge.by["Pat stays over"] = judged(ob("supervision", monday, monday + H), cites=[b])
    go(live)
    go(live)
    [v] = live.google.live().values()
    assert datetime.fromisoformat(v["start"]["dateTime"]).astimezone(NY).date().isoformat() == "2026-11-01"
    # Once Monday Nov 2 comes inside the window (Monday Oct 26), it's written.
    live.clock.t = datetime(2026, 10, 26, 0, 0, tzinfo=NY)
    go(live)
    assert len(live.google.live()) == 2


def test_a_block_already_written_further_out_is_left_as_it_is(live, monkeypatch):
    from harness import family_gmail
    sitting(live, "Kid sitting", 21)
    monkeypatch.setattr(family_gmail, "SCHOOL_WEEKS", 10)       # written by an earlier version
    go(live)
    go(live)
    monkeypatch.setattr(family_gmail, "SCHOOL_WEEKS", 2)
    before = {k: dict(v) for k, v in live.google.live().items()}
    assert len(before) == 1
    live.google.calls.clear()
    for _ in range(3):
        go(live)
    assert [c for c in live.google.calls if c[0] != "GET"] == [] and live.google.live() == before


def test_the_digest_names_nothing_past_the_window(live):
    """Like Nov 30's digest naming Jan 22 and Jan 26: old receipts for far blocks are never named."""
    live.live.send_receipts()
    jan = datetime(2027, 1, 22, 15, tzinfo=NY)
    for n, day in enumerate((jan, jan + timedelta(days=4))):
        live.ledger.db.execute(
            "INSERT INTO meaning_receipts(id, gmail_key, title, said, start, end, features, state, action,"
            " created_at, updated_at) VALUES(?,?,?,?,?,?,'{}','new','',?,?)",
            (f"far{n}.0", f"far{n}", PICK_TITLE, "School Day", day.isoformat(), (day + H).isoformat(),
             live.clock().isoformat(), live.clock().isoformat()))
    sitting(live, "Kid sitting", 30)
    go(live)
    go(live)
    assert live.google.live() == {}
    assert live.live.digest_line() == ""
    assert live.gm.digest_line() == ""
    assert live.live.send_receipts() == 0


def test_more_than_five_this_run_are_named_and_carried_to_tomorrow(live):
    for d in range(1, 8):
        start = when(live, days=d, hour=18)
        seed(live, f"Sit {d}", start)
        eid = answer_ex(live, f"Sit {d}", ["supervision"])
        live.judge.by[f"Sit {d}"] = judged(ob("supervision", start, start + H), cites=[eid])
    go(live)
    go(live)
    assert len(live.google.live()) == 7
    line = live.live.digest_line()
    assert line.startswith("New on Gmail from what Family events mean: 5 blocks, each on its own card")
    assert "(with the next mornings' cards: " in line                # round 2: carried, not dropped
    assert live.live.send_receipts() == meaning_live.MAX_RECEIPTS
    live.clock.advance(days=1)
    assert live.live.send_receipts() == 2                             # the two carried, checked again
    assert live.live.send_receipts() == 0 and live.live.digest_line() == ""

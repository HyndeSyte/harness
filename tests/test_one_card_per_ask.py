"""0.24.7: one card per ask, and short cards.

He asked in one message to move a 12-Friday repeating event to a 1:15 start, and got 12 cards, each
a paragraph with several warning lines, then 12 "Approved, doing it now" notices and 12 receipts. Now
the same change to several dates (a series's days, "every Friday", a list of dates) is one card with
one Approve and one Decline, one notice, and one receipt with one Undo, plus one line naming any date
that failed. Every change card is the change in one line plus at most one warning line. All names and
ids invented.
"""
from datetime import datetime, timedelta

import pytest

from harness import caldav, calendar_change, render
from harness.calendar_change import ask_groups, dates_words
from test_discord_keeper import OWNER
from test_plain_commands import (DROP_OFF, GMAIL, MOVE_PT, NY, TZ, Morning, ask, change,
                                 plain_prompt)  # noqa: F401  (autouse)
from fake_caldav import no_network  # noqa: F401  (autouse)

TITLE = "Computer Lab elective"
SERIES = "lab0series"
# Twelve Fridays from the rig's Wednesday Nov 11, 2026: Nov 13 to Jan 29.
FRIDAYS = [(datetime(2026, 11, 13) + timedelta(weeks=n)).date() for n in range(12)]


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def _at(day, hour, minute=0):
    return datetime(day.year, day.month, day.day, hour, minute, tzinfo=NY)


def _lab(m, days=FRIDAYS):
    """A weekly elective on his Gmail calendar, 1:00 to 2:30 on Fridays since the week before, each day of it
    listed."""
    first = days[0] - timedelta(weeks=1)
    m.gmail.events[SERIES] = {"id": SERIES, "summary": TITLE, "status": "confirmed", "etag": '"s"',
                              "organizer": {"email": GMAIL, "self": True}, "recurrence": ["RRULE:FREQ=WEEKLY;BYDAY=FR"],
                              "start": {"dateTime": _at(first, 13).isoformat(), "timeZone": TZ},
                              "end": {"dateTime": _at(first, 14, 30).isoformat(), "timeZone": TZ}}
    ids = []
    for day in days:
        uid = f"{SERIES}_{day:%Y%m%d}T180000Z"
        m.gmail.events[uid] = {"id": uid, "recurringEventId": SERIES, "summary": TITLE, "status": "confirmed",
                               "etag": f'"{day:%m%d}"', "organizer": {"email": GMAIL, "self": True},
                               "originalStartTime": {"dateTime": _at(day, 13).isoformat()},
                               "start": {"dateTime": _at(day, 13).isoformat(), "timeZone": TZ},
                               "end": {"dateTime": _at(day, 14, 30).isoformat(), "timeZone": TZ}}
        ids.append(uid)
    return ids


def _moves(days):
    return [change("gmail", "move", TITLE, dates=d.isoformat(), start=_at(d, 13, 15).isoformat(),
                   end=_at(d, 15).isoformat()) for d in days]


def _starts(m, ids):
    return [m.gmail.events[i]["start"]["dateTime"][11:16] for i in ids]


def _approve_cards(m):
    return [cid for cid in m.link.cards
            if any(c["label"] == "Approve" for r in m.link.cards[cid]["rows"] for c in r["components"])]


def _handed_over_late(m, text, changes):
    """His message, handed over ten minutes on: a flag that needs his tap, so it comes on a card (the
    path that once split a message into a card per change)."""
    mid = m.he_says(text, ago=10 * 60)
    m.claude.script = [ask(*changes)]
    return m.handover(paired=OWNER, message=mid)


def _short(text):
    lines = text.splitlines()
    return len(render.plain(text)) <= render.CARD_MAX and len(lines) <= 2 \
        and all(len(render.plain(x)) <= max(render.CARD_LINE_MAX, render.CARD_WARN_MAX) for x in lines)


# -- what makes one set ------------------------------------------------------------------------------

def test_the_same_change_to_several_dates_is_one_set_and_different_changes_are_not():
    moves = _moves(FRIDAYS)
    assert ask_groups(moves) == [list(range(12))]
    assert ask_groups([MOVE_PT, DROP_OFF]) == [[0], [1]]
    other_time = change("gmail", "move", TITLE, dates="2026-11-13", start=_at(FRIDAYS[0], 9).isoformat(),
                        end=_at(FRIDAYS[0], 10).isoformat())
    assert ask_groups(moves[:2] + [other_time]) == [[0, 1], [2]]
    # Its title spaced or cased another way is still the same event.
    shouty = dict(moves[1], title="computer  LAB elective")
    assert ask_groups([moves[0], shouty]) == [[0, 1]]


def test_dates_are_said_compactly():
    today = datetime(2026, 11, 11).date()
    assert dates_words(FRIDAYS, today) == "12 Fridays Nov 13 to Jan 29"
    assert dates_words(FRIDAYS[:3], today) == "Nov 13, Nov 20 and Nov 27"
    assert dates_words([today + timedelta(days=n) for n in range(5)], today) == "5 days Nov 11 to Nov 15"
    assert dates_words([today], today) == "today"


# -- one card, one Approve, one receipt ----------------------------------------------------------------

def test_a_series_move_from_one_message_is_one_card_one_notice_and_one_receipt_with_one_undo(m):
    ids = _lab(m)
    out = _handed_over_late(m, "move computer lab elective to 1:15 every friday", _moves(FRIDAYS))
    assert out["status"] == "waiting for his tap"
    cards = _approve_cards(m)
    assert len(cards) == 1
    card = m.seen()[-1]
    assert card.startswith("Change your calendar? Move Computer Lab elective to 1:15 to 3:00, "
                           "12 Fridays Nov 13 to Jan 29, Gmail")
    assert _short(card) and card.count("Check:") <= 1
    assert _starts(m, ids) == ["13:00"] * 12                 # nothing before his tap
    before = len(m.seen())
    m.tap("Approve")
    assert _starts(m, ids) == ["13:15"] * 12
    after = m.seen()[before:]
    assert sum("Doing it now" in x for x in after) == 1
    receipts = [x for x in after if x.startswith(("Done.", "Only part", "Not "))]
    assert receipts == ["Done. Moved Computer Lab elective to 1:15 to 3:00, 12 Fridays Nov 13 to Jan 29, Gmail"]
    assert m.labels().count("Undo") == 1
    m.tap("Undo")
    assert _starts(m, ids) == ["13:00"] * 12                 # one Undo puts back the whole set
    assert m.seen()[-1] == "Undone. It's back the way it was."


def test_a_list_of_three_dates_is_one_card_and_decline_changes_none(m):
    ids = _lab(m, FRIDAYS[:3])
    out = _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    assert out["status"] == "waiting for his tap" and len(_approve_cards(m)) == 1
    card = m.seen()[-1]
    assert "Move Computer Lab elective to 1:15 to 3:00, Nov 13, Nov 20 and Nov 27, Gmail" in card and _short(card)
    m.tap("Decline")
    assert _starts(m, ids) == ["13:00"] * 3
    assert m.ledger.db.execute("SELECT COUNT(*) FROM calendar_changes").fetchone()[0] == 0


def test_different_changes_in_one_message_still_split_but_each_set_stays_whole(m):
    _lab(m, FRIDAYS[:2])
    pt = change("gmail", "remove", "PT")
    _handed_over_late(m, "lab at 1:15 the next two fridays, and no PT today", _moves(FRIDAYS[:2]) + [pt])
    cards = _approve_cards(m)
    assert len(cards) == 2
    texts = sorted(render.plain(m.link.cards[c]["text"]) for c in cards)
    assert any("Nov 13 and Nov 20" in t for t in texts) and any("PT" in t for t in texts)


def test_a_partial_failure_is_one_receipt_naming_the_date_that_failed(m):
    ids = _lab(m, FRIDAYS[:3])
    real = m.gmail.change
    bad = ids[1]

    def refuses_one(address, uid, fields, etag):
        if uid == bad:
            return caldav.Outcome("denied")
        return real(address, uid, fields, etag)
    m.gmail.change = refuses_one
    _handed_over_late(m, "lab elective at 1:15 on the next three fridays", _moves(FRIDAYS[:3]))
    before = len(m.seen())
    m.tap("Approve")
    assert _starts(m, ids) == ["13:15", "13:00", "13:15"]
    after = m.seen()[before:]
    receipts = [x for x in after if x.startswith(("Done.", "Only part", "Not "))]
    assert len(receipts) == 1
    lines = receipts[0].splitlines()
    assert lines[0] == ("Only part of that went through. Moved Computer Lab elective to 1:15 to 3:00, "
                        "Nov 13 and Nov 27, Gmail")
    assert len(lines) == 2 and lines[1].startswith("Not done on Fri Nov 20: ")
    assert m.labels().count("Undo") == 1


# -- short cards --------------------------------------------------------------------------------------

def test_every_card_is_one_line_and_at_most_one_warning_line():
    from harness import effects
    long_title = "Computer Lab elective " + "x" * 190
    many = [change("gmail", "move", long_title, dates=d.isoformat(), start=_at(d, 13, 15).isoformat(),
                   end=_at(d, 15).isoformat()) for d in FRIDAYS]
    card = render.proposal_card(effects.REGISTRY["calendar_change"], {"changes": many}, tz=TZ,
                                expires=datetime(2026, 11, 12, tzinfo=NY), job_id="j",
                                warnings=["one " * 80, "two", "three"], now=datetime(2026, 11, 11, 8, tzinfo=NY))
    assert _short(card) and card.count("⚠") == 1 and "2 other notes" in card
    summary = calendar_change.changes_summary(many, TZ, datetime(2026, 11, 11, 8, tzinfo=NY))
    assert len(summary) == 1 and "12 Fridays Nov 13 to Jan 29" in render.plain(summary[0])


def test_a_card_quotes_at_most_eight_words_of_his_message(m):
    _lab(m, FRIDAYS[:2])
    words = "please move the computer lab elective to one fifteen on the next two fridays thanks"
    _handed_over_late(m, words, _moves(FRIDAYS[:2]))
    card = m.seen()[-1]
    assert words not in card and _short(card)
    quoted = card.split("“", 1)[1].split("”", 1)[0] if "“" in card else ""
    assert len(quoted.replace("…", "").split()) <= 8

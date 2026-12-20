"""Golden case: a cancellation said as a statement, with the day named, is acted on once.

What went wrong, on three separate mornings: he said a session "today is cancelled", and was asked which one he
meant, with last week's session (over, and under another form of its title) offered as the rival. The question came
back after each answer, and the session stayed on both calendars.

This replays it as it runs now: Cain builds the change from his words and hands it over built, against the fake
calendars, with today's session, its copy on Family, and the same session a week before and a week after under the
other title. It is a guard: it pins behaviour that is right today (the fixes shipped in 0.26.2 and 0.28.0), on the
handover path those releases' own tests don't replay as shipped. One more test, marked as a known gap, holds the
part that is still wrong. All names and places are invented.
"""
from datetime import timedelta

import pytest

from harness import caldav, family_copy, google_cal, mail_dates
from harness.ledger import iso
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import GMAIL, PT_ID, Morning, at, change, gmail_event, plain_prompt  # noqa: F401  (autouse)

pytestmark = pytest.mark.cain_builds

TODAY, LAST_WEEK, NEXT_WEEK = "work1111", "work1104", "work1118"
REMOVE = {"changes": [dict(change("gmail", "remove", "Workshop"), every="", kind="")]}


@pytest.fixture
def m(ledger, tmp_path, clock):
    """Wed Nov 11, 7:30 AM. Today's workshop at 3:00 with its copy on Family, and the same workshop a week before
    (over) and a week after, both under the other form of its title."""
    m = Morning(ledger, tmp_path, clock)
    del m.gmail.events[PT_ID]                          # only this case's events
    del m.icloud.events[m.copy_path]
    with m.ledger.tx() as db:
        db.execute("DELETE FROM family_copies WHERE key=?", (m.copy_key,))
    gmail_event(m, TODAY, "Workshop at Example Hall", at(15), at(16))
    gmail_event(m, LAST_WEEK, "Workshop — Example Hall", at(15, day=4), at(16, day=4))
    gmail_event(m, NEXT_WEEK, "Workshop — Example Hall", at(15, day=18), at(16, day=18))
    # Its copy on Family, as family_copy.py keeps it, and its record.
    now = m.clock()
    m.key = family_copy._key(google_cal._occurrence(m.gmail.events[TODAY], GMAIL, ""))
    uid = family_copy._uid(m.key)
    m.family = FAMILY_PATH + uid + ".ics"
    m.icloud.seed(m.family, caldav.build_copy_ics(uid, "Sam - Workshop", at(15), at(16), now))
    with m.ledger.tx() as db:
        db.execute("INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end, state,"
                   " missing, created_at, updated_at) VALUES(?,?,'',0,'','Workshop',?,?,?,'live',0,?,?)",
                   (m.key, uid, "Sam - Workshop", at(15).isoformat(), at(16).isoformat(), iso(now), iso(now)))
    m.gmail.log.clear()
    return m


def state(m, uid):
    return m.gmail.events[uid].get("status", "confirmed")


def says(m, text):
    """He says it to Cain; Cain builds the removal and hands it over with his message."""
    mid = m.he_says(text)
    return mid, m.handover(paired=OWNER, message=mid, change=REMOVE)


def questions(m):
    return [t for t in m.seen() if "Which" in t or t.rstrip().endswith("?")]


@pytest.mark.parametrize("words", ["Workshop cancelled today.", "Workshop today is cancelled",
                                   "I cancelled the workshop today"])
def test_the_statement_takes_todays_session_off_once_and_asks_nothing(m, words):
    mid, out = says(m, words)
    # One answer: done, what was taken off, nothing to tap.
    assert out["status"] == "executed", out
    assert out["said"].startswith("Done. Took off today's 3:00 Workshop at Example Hall"), out
    assert out["buttons"] == []
    m.c.outbox.flush()
    assert m.labels() == [] and questions(m) == []
    assert len(m.seen()) == 1
    # Today's session is off both calendars, by one write; the sessions of other weeks are untouched.
    assert state(m, TODAY) == "cancelled"
    assert m.family not in m.icloud.events
    assert state(m, LAST_WEEK) == "confirmed" and state(m, NEXT_WEEK) == "confirmed"
    assert m.gmail.log == [("drop", TODAY)]
    # The same message handed over again does nothing more, and asks nothing.
    again = m.handover(paired=OWNER, message=mid, change=REMOVE)
    assert again["status"] == "already" and "Nothing more was done" in again["said"], again
    assert m.gmail.log == [("drop", TODAY)]
    m.c.outbox.flush()
    assert questions(m) == [] and m.labels() == []
    # Undo is by his words, and puts both back.
    undone = m.undo()
    assert undone["status"] == "undone", undone
    assert state(m, TODAY) == "confirmed" and m.family in m.icloud.events
    assert m.row("family_copies", m.key)["state"] == "live"


def test_with_no_day_in_his_words_it_is_asked_once_and_his_one_answer_settles_it(m):
    """The other side of the same rule: it is the day he named that settles it. Without one, next week's session
    is a fair rival, so he is asked, once, and "I said today" is the end of it."""
    mid, first = says(m, "Workshop is off")
    assert first["status"] == "needs_clarification" and "Which did you mean?" in first["said"], first
    assert "Nov 4" not in first["said"]                 # a session already over is never offered
    assert m.gmail.log == []
    # Handed over again before he answers: the question is not asked a second time.
    again = m.handover(paired=OWNER, message=mid, change=REMOVE)
    assert again["status"] == "already asked", again
    assert sum("Which did you mean?" in t for t in m.seen()) == 1
    m.clock.t += timedelta(minutes=1)
    _, out = says(m, "I said today")
    assert out["status"] == "executed" and out["said"].startswith("Done."), out
    assert state(m, TODAY) == "cancelled" and m.family not in m.icloud.events
    assert state(m, LAST_WEEK) == "confirmed" and state(m, NEXT_WEEK) == "confirmed"
    assert m.gmail.log == [("drop", TODAY)]
    assert sum("Which did you mean?" in t for t in m.seen()) == 1


@pytest.mark.xfail(strict=True, raises=AssertionError, reason="known gap: the same session entered a second time from his mail, at the same "
                                       "time that day, is still offered as a rival and he is asked which one")
def test_the_same_session_under_a_mail_made_title_is_not_a_rival(m):
    """The entry his mail made for the same session ("Appt: ...", same day, same time) is the session itself under
    another title. Today the specialist asks which of the two he means. When that is fixed this test passes, and
    the marker above comes off."""
    gmail_event(m, mail_dates.note_id("msg-1:appointment"), "Appt: Workshop", at(15), at(16))
    _, out = says(m, "Workshop cancelled today.")
    assert out["status"] == "executed", out
    assert questions(m) == []
    assert state(m, TODAY) == "cancelled" and m.family not in m.icloud.events

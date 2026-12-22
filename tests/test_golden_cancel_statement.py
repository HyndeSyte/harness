"""Golden case: a cancellation said as a statement, with the day named, is acted on once.

What went wrong, on three separate mornings: he said a session "today is cancelled", and was asked which one he
meant, with last week's session (over, and under another form of its title) offered as the rival. The question came
back after each answer, and the session stayed on both calendars.

This replays it as it runs now: Cain builds the change from his words and hands it over built, against the fake
calendars, with today's session, its copy on Family, and the same session a week before and a week after under the
other title. It is a guard: it pins behaviour that is right today (the fixes shipped in 0.26.2 and 0.28.0), on the
handover path those releases' own tests don't replay as shipped. One case goes through the boundary where his words
meet the change built from them with a named Tuesday and the same workshop on the days around it; the execution
tests stay as they were. Two tests, each a strict xfail that passes only on the exact failure it names (KnownGap),
hold the parts that are still wrong. All names and places are invented.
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


class KnownGap(Exception):
    """The one failure a known-gap test is marked for, seen exactly as described: anything else fails the test."""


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


def _tuesdays(m):
    """The same workshop on the days around a named Tuesday: last Tuesday's (over), today's with its Family copy, the
    one on Tuesday the 17th, the Wednesday after and the Tuesday after that."""
    for uid, title, day in (("work1110", "Workshop — Example Hall", 10), ("work1117", "Workshop at Example Hall", 17),
                            ("work1124", "Workshop — Example Hall", 24)):
        gmail_event(m, uid, title, at(15, day=day), at(16, day=day))
    return ["work1110", LAST_WEEK, TODAY, NEXT_WEEK, "work1124"]


ON_TUESDAY = "The workshop on Tuesday is cancelled."


def test_a_named_tuesday_takes_that_day_off_once_whatever_competes(m):
    """Once through the boundary where his words meet the change built from them: he names a weekday, not today, with
    the same workshop on the days around it. The specialist reads his message itself, and the change for the Tuesday
    he named runs once, nothing asked, every other day untouched."""
    others = _tuesdays(m)
    mid = m.he_says(ON_TUESDAY)
    out = m.handover(paired=OWNER, message=mid, change={"changes": [dict(REMOVE["changes"][0], dates="2026-11-17")]})
    assert out["status"] == "executed", out
    assert out["said"] == ("Done. Took off Tuesday's 3:00 Workshop at Example Hall (Gmail)\n"
                           "Read from your words: \u201ctuesday\u201d as Tue Nov 17."), out
    assert out["buttons"] == []
    assert m.gmail.log == [("drop", "work1117")]
    assert state(m, "work1117") == "cancelled"
    assert all(state(m, u) == "confirmed" for u in others)
    assert m.family in m.icloud.events                     # today's copy stays: today's session wasn't named
    m.c.outbox.flush()
    assert questions(m) == [] and m.labels() == []


@pytest.mark.xfail(strict=True, raises=KnownGap, reason="known gap: a change built for another day than the one his words name (the "
                                                      "Tuesday after) is carried out on that day, not asked")
def test_a_change_for_another_tuesday_than_the_one_he_named_is_asked_not_written(m):
    """The same words, with the change built for the Tuesday after the one he named. His words settle Tuesday the
    17th, so this should be a question with nothing written. Today the specialist checks his day words only to pick
    between events that fit his words loosely, and "Workshop" fits by its head, so the change runs on the 24th: that
    exact outcome is the known gap (KnownGap); anything else fails this test outright."""
    others = _tuesdays(m)
    mid = m.he_says(ON_TUESDAY)
    out = m.handover(paired=OWNER, message=mid, change={"changes": [dict(REMOVE["changes"][0], dates="2026-11-24")]})
    if (out.get("status") == "executed" and out.get("said") == "Done. Took off the 3:00 Workshop on Tue Nov 24 (Gmail)"
            and m.gmail.log == [("drop", "work1124")]):
        raise KnownGap(out["said"])
    assert out["status"] == "needs_clarification", out
    assert m.gmail.log == [] and all(state(m, u) == "confirmed" for u in others + ["work1117"])


@pytest.mark.xfail(strict=True, raises=KnownGap, reason="known gap: the same session entered a second time from his mail, at the same "
                                                      "time that day, is still offered as a rival and he is asked which one")
def test_the_same_session_under_a_mail_made_title_is_not_a_rival(m):
    """The entry his mail made for the same session ("Appt: ...", same day, same time) is the session itself under
    another title. Today the specialist asks which of the two he means: that exact answer, and nothing else written,
    is the known gap (KnownGap); any other outcome fails this test outright. When the gap is fixed the test passes,
    and the strict marker above makes that a failure until it comes off."""
    mail_id = mail_dates.note_id("msg-1:appointment")
    gmail_event(m, mail_id, "Appt: Workshop", at(15), at(16))
    _, out = says(m, "Workshop cancelled today.")
    if (out.get("status") == "needs_clarification" and out.get("said") == (
            f"Nothing changed: more than one event today fits Workshop: Appt: Workshop at 3:00 (Gmail), id {mail_id}, "
            "Workshop at Example Hall at 3:00 (Gmail and Family), id work1111. Which one?")
            and m.gmail.log == [] and state(m, TODAY) == "confirmed" and m.family in m.icloud.events):
        raise KnownGap(out["said"])
    assert out["status"] == "executed", out
    assert questions(m) == []
    assert state(m, TODAY) == "cancelled" and m.family not in m.icloud.events

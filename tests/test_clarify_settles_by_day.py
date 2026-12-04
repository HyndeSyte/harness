"""0.26.2: a day he names settles which event he means (Dec 2 and Dec 4).

He wrote "Pt today is cancelled". His Gmail calendar held "PT at Synergy Buena Vista" today and
"PT — Synergy Buena Vista" a week before. The specialist asked which he meant, and asked the very
same question again after each note from Cain (the day, then the event's id) and after his own "I said
today". These replay it against a fake calendar, then check each fix on its own: a past event never
competes, a day he or a note names settles a removal, an id in a note picks the event, and the same
question is never asked twice for one message. All names and places are invented.
"""
from datetime import timedelta

import pytest

from harness.calendar_change import EXACT, HEAD, PART, fit
from test_plain_commands import (GMAIL, OWNER, PT_ID, Morning, ask, at, change, gmail_event,  # noqa: F401
                                 plain_prompt, result)


@pytest.fixture
def m(ledger, tmp_path, clock):
    m = Morning(ledger, tmp_path, clock)
    # Only the PTs of this case: the fixture's own PT today, and its copy on Family, go.
    del m.gmail.events[PT_ID]
    del m.icloud.events[m.copy_path]
    with m.ledger.tx() as db:
        db.execute("DELETE FROM family_copies WHERE key=?", (m.copy_key,))
    return m


def state(m, uid):
    return m.gmail.events[uid].get("status", "confirmed")


def jobs(m):
    return m.ledger.db.execute("SELECT id, state FROM jobs ORDER BY created_at").fetchall()


REMOVE_PT_TODAY = change("gmail", "remove", "PT")


# -- the case, replayed --------------------------------------------------------------------------

def test_pt_today_is_cancelled_takes_off_todays_pt_and_asks_nothing(m):
    gmail_event(m, "ptsyn1111", "PT at Synergy Buena Vista", at(8), at(9))
    gmail_event(m, "ptsyn1104", "PT — Synergy Buena Vista", at(8, day=4), at(9, day=4))
    out = m.tells("Pt today is cancelled", ask(REMOVE_PT_TODAY))
    assert out["status"] != "needs_clarification", out
    assert "Which did you mean" not in out.get("said", "")
    if out["status"] == "waiting for his tap":
        m.tap("Approve")
    assert state(m, "ptsyn1111") == "cancelled"
    assert state(m, "ptsyn1104") == "confirmed"


@pytest.mark.parametrize("title", ["PT — Synergy Buena Vista", "PT - Synergy Buena Vista",
                                   "PT at Synergy Buena Vista", "PT – Synergy Buena Vista"])
def test_a_dash_a_hyphen_or_at_fit_his_words_alike(title):
    assert fit("PT", title) == HEAD
    assert fit("PT", "PT") == EXACT and fit("PT", "PT insurance call") == PART


# -- 1. a day he names filters before anything is asked -------------------------------------------

def test_a_past_event_never_competes_with_the_day_he_named(m):
    """Part of today's name only ("Synergy PT session"), and last week's "PT — Synergy" fits better:
    a past event, so not a question, whatever his words."""
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsyn1104", "PT — Synergy", at(8, day=4), at(9, day=4))
    out = m.tells("PT is off", ask(REMOVE_PT_TODAY))
    assert out["status"] != "needs_clarification", out
    if out["status"] == "waiting for his tap":
        m.tap("Approve")
    assert state(m, "ptsess1111") == "cancelled" and state(m, "ptsyn1104") == "confirmed"


def test_a_day_he_names_settles_a_removal_against_a_one_off_on_another_day(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsyn1118", "PT — Synergy", at(8, day=18), at(9, day=18))
    out = m.tells("no PT today", ask(REMOVE_PT_TODAY))
    assert out["status"] != "needs_clarification", out
    if out["status"] == "waiting for his tap":
        m.tap("Approve")
    assert state(m, "ptsess1111") == "cancelled" and state(m, "ptsyn1118") == "confirmed"


def test_with_no_day_in_his_words_a_better_fit_next_week_is_still_asked(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsyn1118", "PT — Synergy", at(8, day=18), at(9, day=18))
    out = m.tells("PT is off", ask(REMOVE_PT_TODAY))
    assert out["status"] == "needs_clarification" and "Which did you mean?" in out["said"]
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsyn1118") == "confirmed"


# -- 2. a note on the message answers its open question --------------------------------------------

def _asked(m):
    """His message with no day in it, and the question it gets."""
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsyn1118", "PT — Synergy", at(8, day=18), at(9, day=18))
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    mid = m.he_says("PT is off")
    first = m.handover(paired=OWNER, message=mid)
    assert first["status"] == "needs_clarification", first
    return mid, first


def _settled(m, out, first):
    assert out["status"] != "needs_clarification", out
    assert out.get("said") != first["said"]
    if out["status"] == "waiting for his tap":
        m.tap("Approve")
    assert state(m, "ptsess1111") == "cancelled" and state(m, "ptsyn1118") == "confirmed"


def test_a_note_naming_the_event_id_settles_the_open_question(m):
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid,
                     suggestion="He means event ptsess1111, Synergy PT session, today 8:00 to 9:00.")
    _settled(m, out, first)


def test_a_note_saying_today_settles_the_open_question(m):
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="He means today.")
    _settled(m, out, first)


def test_an_id_in_a_note_that_no_event_that_day_has_picks_nothing(m):
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="He means event zzzzzz9999.")
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsyn1118") == "confirmed"
    assert out.get("said") != first["said"]


# -- 3. his own answer settles it the same way ------------------------------------------------------

@pytest.mark.parametrize("words", ["the today one", "I said today"])
def test_his_reply_with_a_day_settles_it(m, words):
    mid, first = _asked(m)
    m.clock.t += timedelta(minutes=1)
    out = m.tells(words, ask(REMOVE_PT_TODAY))
    _settled(m, out, first)


# -- never the same question twice for one message ----------------------------------------------------

def test_the_same_question_is_never_asked_twice_for_one_message(m):
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="Please look again.")
    assert out["status"] != "needs_clarification", out
    assert out.get("said") != first["said"]
    assert "won't ask the same question twice" in out.get("said", "") + " ".join(m.seen())
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsyn1118") == "confirmed"
    asked = [t for t in m.seen() if "Which did you mean?" in t]
    assert len(asked) <= 1

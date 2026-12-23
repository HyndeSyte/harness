"""0.26.2: a day he names settles which event he means (Dec 2 and Dec 4).

He wrote "Pt today is cancelled". His Gmail calendar held "PT at Synergy Buena Vista" today and
"PT — Synergy Buena Vista" a week before. The specialist asked which he meant, and asked the very
same question again after each note from Cain (the day, then the event's id) and after his own "I said
today". These replay it against a fake calendar, then check each fix on its own: a past event never
competes, a day he or a note names settles a removal, an id in a note picks the event, and the same
question is never asked twice for one request. Round 1 of the review (#165) narrowed each fix: an id
pins only an event that fits, nothing is kept between requests, the card's read is the write's, and the
request stays open after the one line. All names and places are invented.
"""
import json
from datetime import datetime, timedelta, timezone

import pytest

from fake_caldav import FAMILY_PATH
from harness.calendar_change import HEAD, NOTE_HEAD, PART, Unclear, fit
from test_plain_commands import (GMAIL, OWNER, PT_ID, Morning, ask, at, change, family_event,  # noqa: F401
                                 gmail_event, plain_prompt, result)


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


# -- never the same question twice for one request ---------------------------------------------------

def test_the_same_question_is_never_asked_twice_for_one_message(m):
    """Round 1 of #165's review: asked again, it is not asked, and the request stays open (it was no_action)."""
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="Please look again.")
    assert out["status"] == "already asked", out
    assert out.get("said") != first["said"]
    assert "won't ask the same question twice" in out.get("said", "") + " ".join(m.seen())
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsyn1118") == "confirmed"
    asked = [t for t in m.seen() if "Which did you mean?" in t]
    assert len(asked) <= 1


def _job_of(m, mid):
    return m.ledger.db.execute("SELECT * FROM jobs WHERE message_id=?", (int(mid),)).fetchone()


def _which_asked(m):
    return sum("Which did you mean?" in t for t in m.seen())


def test_a_repeat_across_midnight_is_still_caught(m):
    """The question renders "tomorrow" before midnight and "today" after: the same events, so the same question."""
    m.clock.t = datetime(2026, 11, 12, 4, 50, tzinfo=timezone.utc)        # 11:50 PM on Nov 11 there
    gmail_event(m, "ptsess1112", "Synergy PT session", at(8, day=12), at(9, day=12))
    gmail_event(m, "ptsyn1118", "PT — Synergy", at(8, day=18), at(9, day=18))
    tomorrow = change("gmail", "remove", "PT", dates="2026-11-12")
    m.claude.script = [ask(tomorrow)]
    mid = m.he_says("PT is off")
    first = m.handover(paired=OWNER, message=mid)
    assert first["status"] == "needs_clarification" and "tomorrow" in first["said"], first
    m.clock.t += timedelta(minutes=20)                                    # 12:10 AM on Nov 12
    m.claude.script = [ask(tomorrow)]
    out = m.handover(paired=OWNER, message=mid, suggestion="Please look again.")
    assert out["status"] == "already asked", out
    assert "won't ask the same question twice" in out["said"]
    assert _which_asked(m) == 1
    assert state(m, "ptsess1112") == "confirmed" and state(m, "ptsyn1118") == "confirmed"


def test_a_reply_to_a_reply_is_still_caught(m):
    mid, first = _asked(m)
    question = first["cards"][-1]
    m.clock.t += timedelta(minutes=1)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    m.link.shown_as["777001"] = question                          # Cain showed the question as this message
    m.he_says("hmm", message_reference={"message_id": "777001"})
    second = m.handover(paired=OWNER)
    assert second["status"] == "already asked", second
    assert "won't ask the same question twice" in second["said"]
    m.clock.t += timedelta(minutes=1)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    m.link.shown_as["777002"] = second["cards"][-1]                # and the one line as this one
    m.he_says("what?", message_reference={"message_id": "777002"})
    third = m.handover(paired=OWNER)
    assert third["status"] == "already asked", third
    assert _which_asked(m) == 1
    assert sum("won't ask the same question twice" in t for t in m.seen()) == 1
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsyn1118") == "confirmed"


def test_after_the_one_line_a_note_with_the_day_settles_it(m):
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    again = m.handover(paired=OWNER, message=mid, suggestion="Please look again.")
    assert again["status"] == "already asked" and "won't ask the same question twice" in again["said"]
    assert _job_of(m, mid)["state"] == "needs_clarification"
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="He means today.")
    _settled(m, out, first)


# -- round 1 of #165's review: an id in a note picks only an event that fits ---------------------------

def test_a_note_naming_the_id_of_another_titled_event_that_day_changes_nothing(m):
    gmail_event(m, "dentist1111", "Dentist", at(14), at(15))
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    m.handover(paired=OWNER, message=mid, suggestion="He means event dentist1111.")
    if any(lab == "Approve" for lab in m.labels()):
        m.tap("Approve")
    assert state(m, "dentist1111") == "confirmed"
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsyn1118") == "confirmed"


def test_a_note_naming_an_id_on_the_other_calendar_changes_nothing(m):
    family_event(m, "famptx1111", "PT", at(16), at(17))
    path = FAMILY_PATH + "famptx1111.ics"
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    m.handover(paired=OWNER, message=mid, suggestion="He means event famptx1111.")
    if any(lab == "Approve" for lab in m.labels()):
        m.tap("Approve")
    assert path in m.icloud.events
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsyn1118") == "confirmed"


# -- round 1: no state kept between requests -----------------------------------------------------------

def test_two_requests_back_to_back_share_nothing(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsyn1118", "PT — Synergy", at(8, day=18), at(9, day=18))
    params = {"changes": [REMOVE_PT_TODAY]}
    with m.ledger.tx() as db:
        one = m.ledger.made_job(OWNER, "PT is off" + NOTE_HEAD + " (sent 2026-11-11), his assistant. These are "
                                "not his words: He means event ptsess1111, today.]", kind="message", db=db)
        two = m.ledger.made_job(OWNER, "PT is off, the other one", kind="message", db=db)
    seen = m.cc.preview(m.ledger.job(one), {}, params)
    assert seen is not None and "Synergy PT session" in " ".join(seen.lines)
    assert not hasattr(m.cc, "_settling_words")
    assert m.cc.preview(m.ledger.job(two), {}, params) is None
    assert m.ledger.job(two)["state"] == "needs_clarification"
    assert m.cc.preview_quiet(m.ledger.job(two), params) is None
    with pytest.raises(Unclear):
        m.cc._plan_all(params, "preview")                     # no job, no settle: nothing pinned


# -- round 1: the card and the write find the same event -------------------------------------------------

def test_a_note_arriving_between_the_card_and_the_tap_never_moves_the_write(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptstr1111", "PT stretch", at(16), at(17))
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    mid = m.he_says("PT is off")
    first = m.handover(paired=OWNER, message=mid)
    assert first["status"] == "needs_clarification", first
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="He means event ptsess1111.")
    assert out["status"] == "waiting for his tap", out
    card = m.ledger.db.execute("SELECT id, job_id FROM proposals WHERE state='proposed'").fetchone()
    assert m.cc.settle_kept(card["id"]), "the card keeps what settled it"
    # A note naming the other event lands on the request's text after the card was shown.
    with m.ledger.tx() as db:
        db.execute("UPDATE job_text SET text=replace(text, 'ptsess1111', 'ptstr1111') WHERE job_id=?",
                   (card["job_id"],))
    m.tap("Approve")
    assert state(m, "ptstr1111") == "confirmed"
    assert state(m, "ptsess1111") == "cancelled"


def test_a_card_from_before_keeps_nothing_and_pins_nothing(m):
    """A proposal with no kept settle plans as 0.26.1 did."""
    assert m.cc.settle_kept("no-such-proposal") == {}


# -- round 1: a day word is read against its own message's day --------------------------------------------

def test_today_in_the_original_is_the_originals_day_not_the_replys(m):
    with m.ledger.tx() as db:
        original = m.ledger.made_job(OWNER, "PT today is cancelled", kind="message", db=db)
    m.clock.t += timedelta(days=1)                                       # his "yes" the next day
    with m.ledger.tx() as db:
        reply = m.ledger.made_job(OWNER, "yes", kind="message", db=db)
        m.ledger.set_meta(f"job_parent:{reply}", original, db)
    settle = m.cc._settle_of(reply)
    nov11, nov12 = at(8).date(), at(8, day=12).date()
    assert m.cc._day_named("remove", [nov11], settle)
    assert not m.cc._day_named("remove", [nov12], settle)
    assert not m.cc._day_named("move", [nov11], settle)
    assert not m.cc._day_named("remove", [nov11], {})


def test_a_notes_today_is_read_against_the_day_the_note_came(m):
    mid, first = _asked(m)
    m.clock.t += timedelta(days=1)
    job = _job_of(m, mid)
    with m.ledger.tx() as db:                       # a note that came on Nov 12, its day in its fence
        db.execute("UPDATE job_text SET text=text || ? WHERE job_id=?",
                   (NOTE_HEAD + " (sent 2026-11-12), his assistant. These are not his words: He means today.]",
                    job["id"]))
    settle = m.cc._settle_of(job["id"])
    assert settle["texts"][-1] == ["note", "He means today.", at(8, day=12).date().isoformat()]
    assert m.cc._day_named("remove", [at(8, day=12).date()], settle)
    assert not m.cc._day_named("remove", [at(8).date()], settle)


# -- round 1: fit is as on main; the past-event filter and the day rule fix the case -------------------

def test_move_pt_tomorrow_with_pt_at_insurance_tomorrow_and_pt_today_still_asks(m):
    assert fit("PT", "PT at Insurance") == PART and fit("PT", "PT — Insurance") == HEAD
    gmail_event(m, "pttoday1111", "PT", at(8), at(9))
    gmail_event(m, "ptins1112", "PT at Insurance", at(10, day=12), at(11, day=12))
    move = change("gmail", "move", "PT", dates="2026-11-12", start="2026-11-12T11:30:00-05:00",
                  end="2026-11-12T12:30:00-05:00")
    out = m.tells("move PT tomorrow to 11:30", ask(move))
    assert out["status"] == "needs_clarification" and "Which did you mean?" in out["said"], out
    assert m.gmail_times("ptins1112") == ("10:00", "11:00") and m.gmail_times("pttoday1111") == ("08:00", "09:00")


# -- round 1: the missing edges ---------------------------------------------------------------------------

def test_a_series_by_that_name_on_another_day_is_still_asked_when_a_day_is_named(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    for day in (12, 19):
        gmail_event(m, f"ptweekly_202611{day}", "PT", at(17, day=day), at(18, day=day), series="ptweekly")
    out = m.tells("no PT today", ask(REMOVE_PT_TODAY))
    assert out["status"] == "needs_clarification" and "Which did you mean?" in out["said"], out
    assert state(m, "ptsess1111") == "confirmed"


def test_a_move_with_a_day_word_keeps_the_old_check(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsyn1118", "PT — Synergy", at(8, day=18), at(9, day=18))
    move = change("gmail", "move", "PT", start="2026-11-11T11:30:00-05:00", end="2026-11-11T12:30:00-05:00")
    out = m.tells("move PT today to 11:30", ask(move))
    assert out["status"] == "needs_clarification" and "Which did you mean?" in out["said"], out
    assert m.gmail_times("ptsess1111") == ("08:00", "09:00")


# -- round 2 of #165's review ------------------------------------------------------------------------------

def _noted(m, his, *notes, day="2026-11-11"):
    """A request of his with notes of Cain's on it, each fenced as the controller fences it, its day inside."""
    text = his + "".join(NOTE_HEAD + f" (sent {day}), his assistant. These are not his words: {n}]" for n in notes)
    with m.ledger.tx() as db:
        return m.ledger.made_job(OWNER, text, kind="message", db=db)


# 1. an id pins only from his reply or the newest note, naming one event, never in a negated clause

def test_a_note_saying_to_leave_the_event_it_names_pins_nothing_and_asks(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsess1112", "PT session at Synergy", at(14), at(15))
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    mid = m.he_says("PT is off")
    first = m.handover(paired=OWNER, message=mid)
    assert first["status"] == "needs_clarification", first
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="ptsess1111 is the insurance one, leave it alone.")
    assert out["status"] in ("needs_clarification", "already asked"), out
    assert "waiting for his tap" != out["status"] and not any(lab == "Approve" for lab in m.labels())
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsess1112") == "confirmed"


def test_a_note_naming_two_ids_pins_nothing(m):
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="He means ptsess1111 or maybe ptsyn1118.")
    assert out["status"] == "already asked", out
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsyn1118") == "confirmed"


def test_an_older_notes_id_is_ignored_once_a_newer_note_exists(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsess1112", "PT session at Synergy", at(14), at(15))
    params = {"changes": [REMOVE_PT_TODAY]}
    older = _noted(m, "PT is off", "He means event ptsess1111.", "Please look again.")
    assert m.cc.preview(m.ledger.job(older), {}, params) is None
    assert m.ledger.job(older)["state"] == "needs_clarification"
    newest = _noted(m, "PT is off", "Please look again.", "He means event ptsess1111.")
    seen = m.cc.preview(m.ledger.job(newest), {}, params)
    assert seen is not None and "Synergy PT session" in " ".join(seen.lines)


def test_a_removal_pinned_by_its_id_always_comes_on_a_card(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    job = _noted(m, "PT is off", "He means event ptsess1111.")
    seen = m.cc.preview(m.ledger.job(job), {}, {"changes": [REMOVE_PT_TODAY]})
    assert seen is not None and any("came from its id" in c for c in seen.checks), seen
    unpinned = m.cc._plan_all({"changes": [change("gmail", "remove", "Synergy PT session")]}, "p",
                              settle={})[0]
    assert not any("came from its id" in w for p in unpinned for w in p.warns)


# 2. a day settles a removal only from one text naming exactly that day, never in a negated clause

def test_a_note_naming_today_for_another_event_and_next_week_for_pt_does_not_settle_today(m):
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="today is the insurance call, he means PT next week")
    assert out["status"] == "already asked", out
    assert state(m, "ptsess1111") == "confirmed" and state(m, "ptsyn1118") == "confirmed"


def test_a_day_in_a_negated_clause_settles_nothing(m):
    settle = {"texts": [["note", "Not today, he means the other one.", "2026-11-11"]]}
    assert not m.cc._day_named("remove", [at(8).date()], settle)
    settle = {"texts": [["note", "He means today.", None]]}           # a note with no day: it names none
    assert not m.cc._day_named("remove", [at(8).date()], settle)
    settle = {"texts": [["his", "PT today is cancelled", "2026-11-11"], ["note", "He means tomorrow.", "2026-11-11"]]}
    assert not m.cc._day_named("remove", [at(8).date()], settle)      # two texts, two days: neither settles it


def test_a_note_comes_fenced_with_the_day_it_came(m):
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    m.handover(paired=OWNER, message=mid, suggestion="Please look again.")
    assert NOTE_HEAD + " (sent 2026-11-11), his assistant." in m.ledger.job_text(_job_of(m, mid)["id"])


def test_a_copied_message_rerun_across_midnight_reads_today_as_the_original_day(m):
    m.clock.t = datetime(2026, 11, 12, 4, 50, tzinfo=timezone.utc)        # 11:50 PM on Nov 11 there
    with m.ledger.tx() as db:
        original = m.ledger.made_job(OWNER, "PT today is cancelled", kind="message", db=db)
    m.clock.t += timedelta(minutes=20)                                    # 12:10 AM on Nov 12
    with m.ledger.tx() as db:
        rerun = m.ledger.made_job(OWNER, m.ledger.job_text(original), kind="message_again", db=db)
        m.ledger.set_meta(f"job_parent:{rerun}", original, db)
    settle = m.cc._settle_of(rerun)
    assert m.cc._day_named("remove", [at(8).date()], settle)
    assert not m.cc._day_named("remove", [at(8, day=12).date()], settle)


# 3. the past-rival cutoff is a removal's only

def test_a_move_whose_better_fit_is_on_a_prior_date_still_asks(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsyn1104", "PT — Synergy", at(8, day=4), at(9, day=4))
    move = change("gmail", "move", "PT", start="2026-11-11T11:30:00-05:00", end="2026-11-11T12:30:00-05:00")
    out = m.tells("move PT today to 11:30", ask(move))
    assert out["status"] == "needs_clarification" and "Which did you mean?" in out["said"], out
    assert m.gmail_times("ptsess1111") == ("08:00", "09:00")


# 4. the root is kept, and the key is what he was shown

def test_a_chain_longer_than_twelve_jobs_is_still_caught(m):
    with m.ledger.tx() as db:
        chain = [m.ledger.made_job(OWNER, "PT is off", kind="message", db=db)]
    which = '["remove", ["gmail:a:a", "gmail:b:b"], ["gmail", "2026-11-11", null, null]]'   # a whole key (review round 2)
    m.cc._ask(m.ledger.job(chain[0]), {}, "Which did you mean?", which=which)
    for _ in range(14):
        with m.ledger.tx() as db:
            nxt = m.ledger.made_job(OWNER, "hmm", kind="message", db=db)
            m.ledger.set_meta(f"job_parent:{nxt}", chain[-1], db)
        chain.append(nxt)
        m.cc._ask(m.ledger.job(nxt), {}, "Which did you mean?", which=which)
    asked = m.ledger.db.execute("SELECT COUNT(*) FROM outbox WHERE text LIKE '%Which did you mean?%'").fetchone()[0]
    assert asked == 1
    assert m.ledger.get_meta(f"clarify_root:{chain[-1]}") == chain[0]


def test_the_key_is_the_events_he_was_shown_not_every_rival(m):
    gmail_event(m, "ptsess1111", "Synergy PT session", at(8), at(9))
    gmail_event(m, "ptsyn1118", "PT — Synergy", at(8, day=18), at(9, day=18))
    gmail_event(m, "ptsyn1117", "PT — Synergy Annex", at(8, day=17), at(9, day=17))
    with pytest.raises(Unclear) as why:
        m.cc._plan_all({"changes": [REMOVE_PT_TODAY]}, "p", settle={})
    op, shown, _ = json.loads(why.value.which)       # and last, the change it was asked about
    assert (op, shown) == ("remove", ["gmail:ptsess1111:ptsess1111", "gmail:ptsyn1117:ptsyn1117"])


# 5. the settle goes with every card: a split card settled by a note is approved and runs

def test_a_split_card_settled_by_a_note_is_approved_and_runs(m):
    mid, first = _asked(m)
    gmail_event(m, "dentist1111", "Dentist", at(14), at(15))
    both = [REMOVE_PT_TODAY, change("gmail", "remove", "Dentist")]
    m.claude.script = [ask(*both)]
    m.handover(paired=OWNER, message=mid, suggestion="He means event ptsess1111 today, and the dentist is off too.")
    cards = m.ledger.db.execute("SELECT id FROM proposals WHERE state='proposed'").fetchall()
    assert len(cards) == 2, m.seen()
    assert all(m.cc.settle_kept(c["id"]) for c in cards)
    m.tap("Approve")
    m.tap("Approve")
    assert state(m, "ptsess1111") == "cancelled" and state(m, "dentist1111") == "cancelled"
    assert state(m, "ptsyn1118") == "confirmed"


# 6. what was asked stands 24 hours or until the request closes; a repeat answers Cain with its status

def test_what_was_asked_expires_after_a_day(m):
    with m.ledger.tx() as db:
        job = m.ledger.made_job(OWNER, "PT is off", kind="message", db=db)
    which = '["remove", ["gmail:a:a", "gmail:b:b"], ["gmail", "2026-11-11", null, null]]'   # a whole key (review round 2)
    m.cc._ask(m.ledger.job(job), {}, "Which did you mean?", which=which)
    m.clock.t += timedelta(hours=25)
    with m.ledger.tx() as db:
        m.ledger.transition(job, "received", db=db)                       # a note ran it again, a day on
        m.ledger.transition(job, "running", db=db)
    m.cc._ask(m.ledger.job(job), {}, "Which did you mean?", which=which)
    asked = m.ledger.db.execute("SELECT COUNT(*) FROM outbox WHERE text LIKE '%Which did you mean?%'").fetchone()[0]
    assert asked == 2


def test_a_card_for_the_request_clears_what_was_asked(m):
    mid, first = _asked(m)
    root = _job_of(m, mid)["id"]
    assert m.ledger.get_meta(f"clarify_asked:{root}")
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="He means event ptsess1111, today.")
    assert out["status"] == "waiting for his tap", out
    assert m.ledger.get_meta(f"clarify_asked:{root}") is None


def test_a_repeat_after_the_one_line_answers_cain_with_its_status_not_silence(m):
    mid, first = _asked(m)
    for _ in range(2):
        m.claude.script = [ask(REMOVE_PT_TODAY)]
        out = m.handover(paired=OWNER, message=mid, suggestion=f"Please look again {_}.")
        assert out["status"] == "already asked", out
    assert "already asked which event" in out["said"] and not out["cards"], out
    assert sum("won't ask the same question twice" in t for t in m.seen()) <= 1


# 7. a day of a set: the question it rebuilds carries its events, so it isn't asked twice

def test_the_set_day_question_is_not_repeated(m):
    gmail_event(m, "ptone1111", "PT", at(8), at(9))
    gmail_event(m, "dentist1113", "Dentist", at(14, day=13), at(15, day=13))
    moves = [change("gmail", "move", "PT", dates=f"2026-11-{d}", start=f"2026-11-{d}T11:30:00-05:00",
                    end=f"2026-11-{d}T12:30:00-05:00") for d in (11, 13)]
    m.claude.script = [ask(*moves)]
    mid = m.he_says("PT at 11:30 today and Friday")
    first = m.handover(paired=OWNER, message=mid)
    assert first["status"] == "needs_clarification" and "can't find PT" in first["said"], first
    m.claude.script = [ask(*moves)]
    out = m.handover(paired=OWNER, message=mid, suggestion="Please look again.")
    assert out["status"] == "already asked", out
    assert sum("can't find PT" in t for t in m.seen()) <= 1
    assert m.gmail_times("ptone1111") == ("08:00", "09:00")


# 8. the occurrence the card named, swapped on the calendar before the tap: nothing is written

def test_the_occurrence_swapped_after_the_preview_writes_nothing_at_the_tap(m):
    mid, first = _asked(m)
    m.claude.script = [ask(REMOVE_PT_TODAY)]
    out = m.handover(paired=OWNER, message=mid, suggestion="He means event ptsess1111, today.")
    assert out["status"] == "waiting for his tap", out
    # Before his tap, the calendar holds another occurrence in its place: same title and time, another id.
    del m.gmail.events["ptsess1111"]
    gmail_event(m, "ptsess2222", "Synergy PT session", at(8), at(9))
    before = {uid: dict(e) for uid, e in m.gmail.events.items()}
    m.tap("Approve")
    assert m.gmail.events == before

"""0.29.19: ending a weekly series works when a single event of the same name sits in its slot.

What happened (Dec 31): a weekly "X" on Mondays at 8:00 on his Gmail calendar, and single "X" events at 8:00 on some of
those Mondays. He wrote "end the whole series." Cain handed over end_series. The specialist asked which of the two
8:00 events he meant, answered Cain's note naming the event's id with "already asked ... name it by its id", and on a
day with only the series cut the change to one day ("your message didn't say from then on") after the check of it
against his words didn't answer. These replay it and check each fix on its own:

1. end_series only ever ends a series, and a series end cut to its one day still takes off the series's day, never a
   single event of the same name beside it;
2. a note naming the event's id (the series's or a day's of it) picks it, for a removal and a move;
3. a standing phrase in his own words ("the whole series") keeps the whole scope, even with no event named in its
   clause; when the words check raises or runs out of time it is his card, the whole series on it;
4. a second handover whose note or change settles the question is acted on, never answered "already asked".

The fix round (pull request 574's review) adds: an unanswered words check is a card again; the bare clause is held
to an ending verb, no question, nothing quoted, no digit and no other event named; a series end and its one-day cut
read ids only among repeating events; an id from Cain's note that picks a series waits for his tap; the series hint
comes only from his own words; a resend with no note reads no earlier note; an empty message stays stopped.

Round 3 adds: ids that conflict or are negated are asked and end nothing; the series hint only from the clause that
names the event, or a bare order; a stale note skipped job by job; the held card names each series by day and time;
the bare clause only as an order, never a statement or beside a clause that keeps something.

All names are invented.
"""
from concurrent.futures import ThreadPoolExecutor

import pytest

from harness import words_match
from harness.calendar_change import scope_guard, series_signal, standing_for
from harness.engines import EngineError
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import (GMAIL, TZ, Morning, at, change, gmail_event,  # noqa: F401
                                 plain_prompt)  # noqa: F401  (autouse)
from test_words_match import Opus

pytestmark = pytest.mark.cain_builds

SERIES = "stand0series"
MONDAYS = (16, 23, 30)
DAY16 = f"{SERIES}_20261116T130000Z"
SINGLE = "standsingle16"


@pytest.fixture
def m(ledger, tmp_path, clock, monkeypatch):
    m = Morning(ledger, tmp_path, clock)
    master = {"id": SERIES, "summary": "Standup", "status": "confirmed", "etag": '"s"',
              "organizer": {"email": GMAIL, "self": True}, "recurrence": ["RRULE:FREQ=WEEKLY"],
              "start": {"dateTime": at(8, day=2).isoformat(), "timeZone": TZ},
              "end": {"dateTime": at(9, day=2).isoformat(), "timeZone": TZ}}
    m.gmail.events[SERIES] = master
    for day in MONDAYS:
        uid = f"{SERIES}_202611{day}T130000Z"
        m.gmail.events[uid] = {"id": uid, "recurringEventId": SERIES, "summary": "Standup", "status": "confirmed",
                               "etag": f'"{day}"', "organizer": {"email": GMAIL, "self": True},
                               "originalStartTime": {"dateTime": at(8, day=day).isoformat()},
                               "start": {"dateTime": at(8, day=day).isoformat(), "timeZone": TZ},
                               "end": {"dateTime": at(9, day=day).isoformat(), "timeZone": TZ}}
    # The single "Standup" Harness added on Monday the 16th, at the very same time.
    gmail_event(m, SINGLE, "Standup", at(8, day=16), at(9, day=16))
    real = m.gmail.change

    def change_and_expand(address, uid, fields, etag):
        """The days the series's rule holds after a write, as Google lists them."""
        out = real(address, uid, fields, etag)
        rule = " ".join(m.gmail.events[SERIES].get("recurrence") or [])
        until = rule.split("UNTIL=", 1)[1][:16] if "UNTIL=" in rule else ""
        for k, e in m.gmail.events.items():
            if e.get("recurringEventId") == SERIES and until and k.split("_", 1)[1] > until:
                e["status"] = "cancelled"
        return out
    monkeypatch.setattr(m.gmail, "change", change_and_expand)
    return m


def built(*changes):
    return {"changes": [dict(c, every="", kind="") for c in changes]}


def status(m, uid):
    return m.gmail.events[uid].get("status", "confirmed")


def ended(m):
    return "UNTIL" in " ".join(m.gmail.events[SERIES].get("recurrence") or [])


def settle_taps(m):
    """A card's Approve, Apply or Do it, if one came, and its work."""
    m.c.outbox.flush()
    for label in ("Approve", "Apply", "Do it"):
        if label in m.labels():
            m.tap(label)
            break
    for _ in range(3):
        m.c.tick()


END16 = change("gmail", "end_series", "Standup", dates="2026-11-16")
REMOVE16 = change("gmail", "remove", "Standup", dates="2026-11-16")


# -- the case, replayed ------------------------------------------------------------------------------------------

def test_end_the_whole_series_ends_it_beside_a_single_of_the_same_name_with_no_question(m):
    mid = m.he_says("end the whole series.")
    out = m.handover(paired=OWNER, message=mid, change=built(END16))
    assert out["status"] != "needs_clarification", out
    assert "Which one?" not in out["said"] and "Only that one day" not in out["said"], out
    settle_taps(m)
    assert ended(m)
    assert status(m, SINGLE) == "confirmed"                  # the single one of the same name is left alone
    assert all(status(m, f"{SERIES}_202611{d}T130000Z") == "cancelled" for d in MONDAYS)


# -- 1. end_series and a series end cut to one day only ever target the series -------------------------------------

def test_a_series_end_cut_to_one_day_takes_off_the_series_day_not_the_single_beside_it(m):
    """No standing phrase in his words: the end is cut to that one day, which is still the series's day."""
    mid = m.he_says("end standup")
    out = m.handover(paired=OWNER, message=mid, change=built(END16))
    assert out["status"] != "needs_clarification", out
    assert "Which one?" not in out["said"]
    assert "Only that one day of Standup" in out["said"], out
    settle_taps(m)
    assert status(m, DAY16) == "cancelled" and status(m, SINGLE) == "confirmed"
    assert not ended(m) and status(m, f"{SERIES}_20261123T130000Z") == "confirmed"


def test_a_plain_removal_of_one_of_two_alike_events_is_still_asked(m):
    """Not a series change: which of the two 8:00 Standups he means is still his to say."""
    mid = m.he_says("no standup monday")
    out = m.handover(paired=OWNER, message=mid, change=built(REMOVE16))
    assert out["status"] == "needs_clarification" and "Which one?" in out["said"], out
    assert status(m, DAY16) == "confirmed" and status(m, SINGLE) == "confirmed"


def test_end_series_never_ends_a_single_event(m):
    """Only the single one is called Standup Prep: ending "Standup Prep" finds no series and ends nothing."""
    m.gmail.events[SINGLE]["summary"] = "Standup Prep"
    mid = m.he_says("end standup prep, the whole series")
    out = m.handover(paired=OWNER, message=mid, change=built(change("gmail", "end_series", "Standup Prep",
                                                                    dates="2026-11-16")))
    assert out["status"] == "not a change", out
    assert "repeating" in out["said"], out
    assert status(m, SINGLE) == "confirmed" and not ended(m)


# -- 2. an id in Cain's note picks the event ------------------------------------------------------------------------

def _asked(m):
    mid = m.he_says("no standup monday")
    first = m.handover(paired=OWNER, message=mid, change=built(REMOVE16))
    assert first["status"] == "needs_clarification", first
    return mid, first


@pytest.mark.parametrize("note", [f"He means the series {SERIES}, the day {DAY16}.", f"He means {DAY16}.",
                                  f"He means the series {SERIES}."])
def test_a_note_naming_the_series_or_its_days_id_picks_it(m, note):
    mid, first = _asked(m)
    out = m.handover(paired=OWNER, message=mid, change=built(REMOVE16), suggestion=note)
    assert out["status"] not in ("needs_clarification", "already asked"), out
    assert "already asked" not in out.get("said", "") and "same question twice" not in out.get("said", "")
    settle_taps(m)
    assert status(m, DAY16) == "cancelled" and status(m, SINGLE) == "confirmed"


def test_a_note_naming_the_single_events_id_picks_that_one(m):
    mid, first = _asked(m)
    m.handover(paired=OWNER, message=mid, change=built(REMOVE16), suggestion=f"He means event {SINGLE}.")
    settle_taps(m)
    assert status(m, SINGLE) == "cancelled" and status(m, DAY16) == "confirmed"


def test_a_note_naming_an_id_picks_the_event_for_a_move_too(m):
    move = change("gmail", "move", "Standup", dates="2026-11-16", start=at(10, day=16).isoformat(),
                  end=at(11, day=16).isoformat())
    mid = m.he_says("move standup monday to 10")
    first = m.handover(paired=OWNER, message=mid, change=built(move))
    assert first["status"] == "needs_clarification", first
    out = m.handover(paired=OWNER, message=mid, change=built(move), suggestion=f"He means {SINGLE}.")
    assert out["status"] not in ("needs_clarification", "already asked"), out
    settle_taps(m)
    assert m.gmail_times(SINGLE) == ("10:00", "11:00") and m.gmail_times(DAY16) == ("08:00", "09:00")


def test_a_note_naming_an_id_in_a_negated_clause_picks_nothing(m):
    mid, first = _asked(m)
    m.handover(paired=OWNER, message=mid, change=built(REMOVE16), suggestion=f"Not {SINGLE}")
    settle_taps(m)
    assert status(m, SINGLE) == "confirmed" and status(m, DAY16) == "confirmed"


# -- 3. a standing phrase in his own words keeps the whole scope -----------------------------------------------------

@pytest.mark.parametrize("words", ["end the whole series.", "End the whole series", "cancel it from now on",
                                   "no longer, end it", "stop it going forward", "end all future ones"])
def test_a_standing_phrase_with_no_event_named_clears_the_one_series_change(words):
    run, decide, notes = scope_guard([dict(END16, every="", kind="")], words)
    assert run[0]["op"] == "end_series" and not decide and not notes


@pytest.mark.parametrize("words", ["don't end the whole series", "not from now on, just Monday",
                                   "end standup monday", "from now on soccer is on Tuesdays"])
def test_no_phrase_a_negated_one_or_one_about_another_event_still_cuts_it(words):
    run, _, notes = scope_guard([dict(END16, every="", kind="")], words)
    assert run[0]["op"] == "remove" and notes


def test_a_bare_phrase_never_clears_two_series_changes_at_once():
    swim = dict(END16, title="Swim", every="", kind="")
    run, _, notes = scope_guard([dict(END16, every="", kind=""), swim], "end the whole series")
    assert [c["op"] for c in run] == ["remove", "remove"] and len(notes) == 2
    assert not standing_for(swim, "end the whole series")


def _reader(m, opus, limit=2.0):
    m.c.runner.words_match = words_match.Reader(m.ledger, ThreadPoolExecutor(max_workers=1), lambda: opus, limit)
    return m.c.runner.words_match


@pytest.mark.parametrize("opus", [lambda: Opus(error=RuntimeError("boom")),
                                  lambda: Opus(error=EngineError("retryable", "overloaded")),
                                  lambda: Opus(wait=1.0), lambda: Opus(status="refused", answer=None)])
def test_an_unanswered_words_check_gives_one_card_whose_apply_ends_the_whole_series(m, opus):
    """Fix round, 1: fail closed. The check erring, timing out or refusing is his card again, never a run with no
    tap, and the card holds the whole series end, so his one tap does all of it."""
    _reader(m, opus(), limit=0.2)
    del m.gmail.events[SINGLE]                              # a day with only the series on it
    mid = m.he_says("end the whole series.")
    out = m.handover(paired=OWNER, message=mid, change=built(END16))
    assert out["status"] == "waiting for his tap", out
    assert "End Standup from Mon Nov 16 on" in out["said"] and "Only that one day" not in out["said"], out
    assert not ended(m) and all(status(m, f"{SERIES}_202611{d}T130000Z") == "confirmed" for d in MONDAYS)
    m.c.outbox.flush()
    assert m.labels().count("Apply") == 1
    settle_taps(m)
    assert ended(m) and all(status(m, f"{SERIES}_202611{d}T130000Z") == "cancelled" for d in MONDAYS)


def test_a_later_wait_leave_it_with_a_timed_out_check_is_also_his_card(m):
    _reader(m, Opus(wait=1.0), limit=0.2)
    del m.gmail.events[SINGLE]
    mid = m.he_says("end the whole series.", ago=30)
    m.he_says("wait, leave it", ago=5)
    out = m.handover(paired=OWNER, message=mid, change=built(END16))
    assert out["status"] == "waiting for his tap", out
    assert not ended(m)


def test_a_plain_no_from_the_words_check_is_still_his_card_with_the_whole_scope(m):
    _reader(m, Opus({"same": "no", "later": "no", "quotes": [{"action": "end", "event": "series", "time": ""}]}))
    del m.gmail.events[SINGLE]
    mid = m.he_says("end the whole series.")
    out = m.handover(paired=OWNER, message=mid, change=built(END16))
    assert out["status"] == "waiting for his tap", out
    assert "End Standup from Mon Nov 16 on" in out["said"] and "Only that one day" not in out["said"], out
    assert not ended(m)


# -- 4. a second handover that settles the question is acted on -----------------------------------------------------

def test_a_second_handover_with_a_day_that_settles_it_is_acted_on(m):
    """Asked about Monday the 16th; Cain hands over again for the 23rd, where only the series's day is."""
    mid, first = _asked(m)
    out = m.handover(paired=OWNER, message=mid, change=built(change("gmail", "remove", "Standup", dates="2026-11-23")))
    assert out["status"] not in ("needs_clarification", "already asked"), out
    settle_taps(m)
    assert status(m, f"{SERIES}_20261123T130000Z") == "cancelled"
    assert status(m, DAY16) == "confirmed" and status(m, SINGLE) == "confirmed"


def test_a_second_handover_that_settles_nothing_is_still_already_asked(m):
    mid, first = _asked(m)
    out = m.handover(paired=OWNER, message=mid, change=built(REMOVE16), suggestion="Please look again.")
    assert out["status"] == "already asked", out
    assert status(m, DAY16) == "confirmed" and status(m, SINGLE) == "confirmed"


def test_the_note_on_a_built_change_is_never_read_as_his_words(m):
    """The note is fenced on the request's text: the scope check reads only what he typed."""
    mid = m.he_says("end standup")
    m.handover(paired=OWNER, message=mid, change=built(END16), suggestion="He said to end the whole series.")
    settle_taps(m)
    assert not ended(m)


# -- fix round, 2: the bare clause is held tight --------------------------------------------------------------------

def _cut(words, c=END16):
    run, _, notes = scope_guard([dict(c, every="", kind="")], words)
    return run[0]["op"] == "remove" and bool(notes)


@pytest.mark.parametrize("words", [
    "end the whole series.", "Please end the whole series", "Thanks! End the whole series.",
    "Standup is done. End the whole series.", "end it, the whole series",
    "can you end the whole series", "could you end it from now on", "go ahead and end the whole series"])
def test_a_bare_end_with_an_ending_verb_keeps_the_series_end_whole(words):
    assert not _cut(words)


@pytest.mark.parametrize("words", [
    "the whole series",                                      # no ending verb
    "the whole series, gone",
    "end the whole series?", "can you end the whole series?",                                # questions
    "should I end the whole series", "is it ending, the whole series", "do we end the whole series",
    "would you end the whole series", "will you stop it from now on",
    'He wrote: "end the whole series."', "> end the whole series", "Coach said: end the whole series",
    "\u201cend the whole series\u201d", "---------- Forwarded message ----------\nend the whole series",
    "end the whole series 2", "end all 3 of them, the whole series",                         # digits
    "Soccer is finished. End the whole series.", "Swim lessons are over. End the whole series.",  # another event
    "it's over, end the whole series", "I want to end the whole series", "have them end the whole series",
    "I need to end the whole series", "we need to end the whole series",                     # round 3: statements
    "Keep Standup. End the whole series.", "Don't touch standup. End the whole series.",     # round 3: turns away
])
def test_a_bare_clause_that_fails_the_rules_falls_back_to_the_title_rule(words):
    assert _cut(words), words


def test_a_bare_clause_never_keeps_a_new_series_or_a_rule_whole():
    add = dict(op="add_series", calendar="gmail", title="Standup", dates="2026-11-16", every="", kind="")
    assert not standing_for(add, "end it from now on", alone=True)
    assert not standing_for(dict(op="rule", title="Standup"), "end it from now on", alone=True)


def test_the_title_in_the_clause_still_clears_it_as_before():
    assert standing_for(dict(END16), "can you end standup from now on?")
    assert standing_for(dict(END16), 'He wrote: "end standup from now on"')


# -- fix round, 3 and 4: series only before any id; a note's id waits for his tap -----------------------------------

OTHER = "stand1series"


def _second_series(m):
    """A second weekly Standup, on Wednesdays at 8:00."""
    m.gmail.events[OTHER] = {"id": OTHER, "summary": "Standup", "status": "confirmed", "etag": '"o"',
                             "organizer": {"email": GMAIL, "self": True}, "recurrence": ["RRULE:FREQ=WEEKLY"],
                             "start": {"dateTime": at(8, day=4).isoformat(), "timeZone": TZ},
                             "end": {"dateTime": at(9, day=4).isoformat(), "timeZone": TZ}}
    for day in (18, 25):
        uid = f"{OTHER}_202611{day}T130000Z"
        m.gmail.events[uid] = {"id": uid, "recurringEventId": OTHER, "summary": "Standup", "status": "confirmed",
                               "etag": f'"o{day}"', "organizer": {"email": GMAIL, "self": True},
                               "originalStartTime": {"dateTime": at(8, day=day).isoformat()},
                               "start": {"dateTime": at(8, day=day).isoformat(), "timeZone": TZ},
                               "end": {"dateTime": at(9, day=day).isoformat(), "timeZone": TZ}}


def other_ended(m):
    return "UNTIL" in " ".join(m.gmail.events[OTHER].get("recurrence") or [])


def test_a_series_end_never_takes_a_single_events_id_from_the_note(m):
    mid = m.he_says("end the whole series.")
    out = m.handover(paired=OWNER, message=mid, change=built(END16), suggestion=f"He means {SINGLE}.")
    assert out["status"] == "needs_clarification", out
    settle_taps(m)
    assert not ended(m) and status(m, SINGLE) == "confirmed"


def test_a_series_end_cut_to_one_day_never_takes_a_single_events_id_from_the_note(m):
    mid = m.he_says("end standup")
    out = m.handover(paired=OWNER, message=mid, change=built(END16), suggestion=f"He means {SINGLE}.")
    assert out["status"] == "needs_clarification", out
    settle_taps(m)
    assert status(m, SINGLE) == "confirmed" and status(m, DAY16) == "confirmed" and not ended(m)


def test_a_series_end_cut_to_one_day_takes_the_series_day_its_note_names(m):
    mid = m.he_says("end standup")
    m.handover(paired=OWNER, message=mid, change=built(END16), suggestion=f"He means {DAY16}.")
    settle_taps(m)
    assert status(m, DAY16) == "cancelled" and status(m, SINGLE) == "confirmed" and not ended(m)


def test_a_note_id_that_picks_one_of_two_series_waits_for_his_tap_and_names_the_other(m):
    _second_series(m)
    mid = m.he_says("end the whole series.")
    out = m.handover(paired=OWNER, message=mid, change=built(END16), suggestion=f"He means the series {SERIES}.")
    assert out["status"] == "waiting for his tap", out
    assert "came from its id in Cain's note" in out["said"], out
    assert "Ends the Monday 8:00 Standup; the Wednesday 8:00 one keeps going." in out["said"], out
    assert not ended(m) and not other_ended(m)
    settle_taps(m)
    assert ended(m) and not other_ended(m) and status(m, SINGLE) == "confirmed"


def test_with_no_id_both_series_of_the_name_end_as_before(m):
    _second_series(m)
    mid = m.he_says("end the whole series.")
    m.handover(paired=OWNER, message=mid, change=built(END16))
    settle_taps(m)
    assert ended(m) and other_ended(m) and status(m, SINGLE) == "confirmed"


def test_a_note_id_for_another_title_is_asked_never_every_series(m):
    _second_series(m)
    gmail_event(m, "swimsingle1", "Swim", at(17, day=16), at(18, day=16))
    mid = m.he_says("end the whole series.")
    out = m.handover(paired=OWNER, message=mid, change=built(END16), suggestion="He means swimsingle1.")
    assert out["status"] == "needs_clarification", out
    settle_taps(m)
    assert not ended(m) and not other_ended(m)


# -- fix round, 5: the one-day series hint only from his own words --------------------------------------------------

def test_no_standup_monday_handed_over_as_a_series_end_is_asked_not_picked(m):
    mid = m.he_says("no standup monday")
    out = m.handover(paired=OWNER, message=mid, change=built(END16))
    assert out["status"] == "needs_clarification" and "Which one?" in out["said"], out
    assert status(m, DAY16) == "confirmed" and status(m, SINGLE) == "confirmed" and not ended(m)


@pytest.mark.parametrize("words,signal", [
    ("no standup monday", False), ("skip standup monday", False), ("end standup", True),
    ("cancel the standup", False), ("standup series, monday off", True), ("every monday standup", True),
    ("weekly standup is off monday", True), ("from now on no standup", True), ("end soccer", False),
    # round 3: the signal only in the title's own clause, or a bare order; no cancel or stop alone; no day named
    ("cancel standup monday", False), ("stop standup", False), ("end standup monday", False),
    ("From now on soccer is Tuesdays. No standup Monday", False), ("No Standup Monday. Soccer is weekly.", False),
    ("Don't end the standup series. No standup monday", False), ("end the whole series.", True),
    ("I need to end the whole series", False)])
def test_the_series_hint_reads_his_words(words, signal):
    assert series_signal(dict(END16), words) is signal


# -- fix round, 6: a resend with no note reads no earlier note --------------------------------------------------------

def test_a_resend_with_changed_parameters_and_no_note_reads_no_earlier_note(m):
    mid = m.he_says("no standup prep monday")
    first = m.handover(paired=OWNER, message=mid, change=built(change("gmail", "remove", "Standup Prep",
                                                                      dates="2026-11-16")),
                       suggestion=f"He means {SINGLE}.")
    assert first["status"] in ("needs_clarification", "not a change"), first
    out = m.handover(paired=OWNER, message=mid, change=built(REMOVE16))
    assert out["status"] in ("needs_clarification", "already asked"), out      # never the earlier note's pick
    settle_taps(m)
    assert status(m, SINGLE) == "confirmed" and status(m, DAY16) == "confirmed"


def test_a_resend_with_a_note_reads_that_note(m):
    mid = m.he_says("no standup prep monday")
    m.handover(paired=OWNER, message=mid, change=built(change("gmail", "remove", "Standup Prep", dates="2026-11-16")))
    m.handover(paired=OWNER, message=mid, change=built(REMOVE16), suggestion=f"He means {SINGLE}.")
    settle_taps(m)
    assert status(m, SINGLE) == "cancelled" and status(m, DAY16) == "confirmed"


# -- fix round, 7: an empty message stays stopped, a note or not ------------------------------------------------------

def test_an_empty_message_with_a_built_change_and_a_note_is_stopped(m):
    mid = m.he_says("")
    out = m.handover(paired=OWNER, message=mid, change=built(END16), suggestion="He means the whole series.")
    assert "no words to act on" in out["said"], out
    settle_taps(m)
    assert not ended(m) and status(m, DAY16) == "confirmed"


# -- round 3, 1: ids that conflict or are negated never widen a series end ------------------------------------------

def _reply(m, asked, words):
    """His reply to the question Cain showed him."""
    shown = str(777100 + len(m.link.shown_as))
    m.link.shown_as[shown] = asked["cards"][-1]
    return m.he_says(words, message_reference={"message_id": shown})


def test_his_reply_naming_one_series_and_the_note_naming_the_single_ends_neither(m):
    _second_series(m)
    mid = m.he_says("end the whole series.")
    first = m.handover(paired=OWNER, message=mid, change=built(END16), suggestion=f"He means {SERIES} or {OTHER}.")
    assert first["status"] == "needs_clarification", first
    rid = _reply(m, first, f"end standup from now on, {SERIES}")
    out = m.handover(paired=OWNER, message=rid, change=built(END16), suggestion=f"He means {SINGLE}.")
    assert out["status"] == "needs_clarification" and "Which series?" in out["said"], out
    settle_taps(m)
    assert not ended(m) and not other_ended(m) and status(m, SINGLE) == "confirmed", out


@pytest.mark.parametrize("note", [f"End {SERIES}, not {OTHER}.", f"He means {SERIES} or {OTHER}."])
def test_a_note_with_conflicting_or_negated_ids_is_asked_and_ends_nothing(m, note):
    _second_series(m)
    mid = m.he_says("end the whole series.")
    out = m.handover(paired=OWNER, message=mid, change=built(END16), suggestion=note)
    assert out["status"] == "needs_clarification" and "Which series?" in out["said"], out
    settle_taps(m)
    assert not ended(m) and not other_ended(m)


# -- round 3, 2: the series hint only from the title's own clause or a bare order -----------------------------------

@pytest.mark.parametrize("words", ["cancel standup Monday", "From now on soccer is Tuesdays. No standup Monday",
                                   "No Standup Monday. Soccer is weekly."])
def test_words_that_dont_point_at_the_series_are_asked_with_both_in_the_slot(m, words):
    _reader(m, Opus())
    mid = m.he_says(words)
    out = m.handover(paired=OWNER, message=mid, change=built(END16))
    assert out["status"] == "needs_clarification" and "Which one?" in out["said"], out
    settle_taps(m)
    assert status(m, DAY16) == "confirmed" and status(m, SINGLE) == "confirmed" and not ended(m)


# -- round 3, 3: a stale note is skipped job by job -------------------------------------------------------------------

def test_a_stale_note_on_the_message_settles_nothing_for_a_reply_that_names_no_id(m):
    mid = m.he_says("no standup monday")
    m.handover(paired=OWNER, message=mid, change=built(change("gmail", "remove", "Standup Prep", dates="2026-11-16")),
               suggestion=f"He means {SINGLE}.")
    out = m.handover(paired=OWNER, message=mid, change=built(REMOVE16))        # resent with no note: asked
    assert out["status"] in ("needs_clarification", "already asked"), out
    rid = _reply(m, out, "the standup")
    m.handover(paired=OWNER, message=rid, change=built(REMOVE16))
    settle_taps(m)
    assert status(m, SINGLE) == "confirmed" and status(m, DAY16) == "confirmed"


# -- must keep working: the owner's case, from a day with only the series on it ---------------------------------------

def _therapy(m):
    m.gmail.events[SERIES]["summary"] = "Therapy"
    for d in MONDAYS:
        m.gmail.events[f"{SERIES}_202611{d}T130000Z"]["summary"] = "Therapy"
    m.gmail.events[SINGLE]["summary"] = "Therapy"
    gmail_event(m, "therapysingle30", "Therapy", at(8, day=30), at(9, day=30))


END23 = change("gmail", "end_series", "Therapy", dates="2026-11-23")


def test_therapy_ends_from_a_series_only_day_with_no_question_and_the_singles_stay(m):
    _therapy(m)
    mid = m.he_says("end the whole series.")
    out = m.handover(paired=OWNER, message=mid, change=built(END23))
    assert out["status"] != "needs_clarification" and "Which one?" not in out["said"], out
    settle_taps(m)
    assert ended(m) and status(m, f"{SERIES}_20261123T130000Z") == "cancelled"
    assert status(m, f"{SERIES}_20261116T130000Z") == "confirmed"
    assert status(m, SINGLE) == "confirmed" and status(m, "therapysingle30") == "confirmed"


def test_therapy_with_a_timed_out_check_is_one_card_whose_apply_ends_it(m):
    _therapy(m)
    _reader(m, Opus(wait=1.0), limit=0.2)
    mid = m.he_says("end the whole series.")
    out = m.handover(paired=OWNER, message=mid, change=built(END23))
    assert out["status"] == "waiting for his tap", out
    assert not ended(m) and status(m, f"{SERIES}_20261123T130000Z") == "confirmed"
    m.c.outbox.flush()
    assert m.labels().count("Apply") == 1
    settle_taps(m)
    assert ended(m) and status(m, SINGLE) == "confirmed" and status(m, "therapysingle30") == "confirmed"

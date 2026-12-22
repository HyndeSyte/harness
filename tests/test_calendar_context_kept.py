"""What Cain or he says about a calendar request reaches it, or is said not to have: a note beside a built change, a
note on a request already done, and an answer to "which one?", which is asked once."""
import json

import pytest

from fake_caldav import no_network  # noqa: F401
from test_discord_keeper import OWNER
from test_plain_commands import PT_ID, Morning, at, change, gmail_event

pytestmark = pytest.mark.cain_builds            # as shipped: Cain builds each change and hands it over


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def item(calendar, op, title, start=None, end=None, **more):
    times = {"start": start.isoformat(), "end": end.isoformat()} if start else {}
    return {**change(calendar, op, title, **({"dates": ""} if op == "add" else {}), **times), "every": "", "kind": "",
            **more}


def hand(m, words, *items, note="", message=None, **extra):
    mid = message or m.he_says(words, **extra)
    return mid, m.handover(paired=OWNER, message=mid, change={"changes": list(items)} if items else {},
                           suggestion=note)


# -- a note beside a change, or after it ------------------------------------------------------
def test_a_note_on_a_finished_request_is_answered_not_dropped(m):
    mid, _ = hand(m, "add the dentist at 3", item("gmail", "add", "Dentist", at(15), at(16)))
    _, out = hand(m, "", note="Bring the card", message=mid)
    assert out["status"] == "already" and out["said"].startswith("Nothing was done with that note")
    assert "Done. Added" not in out["said"]


def test_the_same_note_sent_twice_still_gets_its_answer(m):
    """Taken with the change it came beside, so a repeat is a retry: it hears how that request went, as before."""
    mid, first = hand(m, "add the dentist at 3", item("gmail", "add", "Dentist", at(15), at(16)), note="From his mail")
    _, out = hand(m, "", note="From his mail", message=mid)
    assert (out["status"], out["said"]) == (first["status"], first["said"])


# -- which one? ---------------------------------------------------------------------------------
def two(m, kind):
    """No PT but these: two on one day, by name or not, or one today and one next week."""
    del m.gmail.events[PT_ID], m.icloud.events[m.copy_path]
    with m.ledger.tx() as db:
        db.execute("DELETE FROM family_copies WHERE key=?", (m.copy_key,))
    names = {"names": ("PT stretch", "PT clinic"), "times": ("PT", "PT"),
             "days": ("Reed PT session", "PT — Reed")}
    first, second = names[kind]
    gmail_event(m, "ptone1111", first, at(8), at(9))
    day = 18 if kind == "days" else 11
    gmail_event(m, "pttwo1111", second, at(16, day=day), at(17, day=day))


def asked(m):
    return [t for t in m.seen() if "Which" in t]


CASES = [(op, how, "names", "the stretch one") for op in ("remove", "move")
         for how in ("beside", "alone", "reply", "message")] + [
    ("move", "beside", "days", "today"), ("move", "message", "days", "today"), ("move", "beside", "days", "ptone1111"),
    ("remove", "beside", "days", "ptone1111"), ("remove", "beside", "times", "the 8 AM one"),
    ("move", "beside", "times", "the 8:00 one"), ("move", "beside", "times", "ptone1111")]


@pytest.mark.parametrize("op,how,kind,answer", CASES)
def test_an_answer_settles_the_question(m, op, how, kind, answer):
    two(m, kind)
    pt = item("gmail", op, "PT", *((at(10), at(11)) if op == "move" else ()))
    mid, first = hand(m, "PT changed", pt)
    assert first["status"] == "needs_clarification", first
    if how in ("beside", "alone"):
        _, out = hand(m, "", *([pt] if how == "beside" else []), note=f"He means {answer}", message=mid)
    else:
        reply = {}
        if how == "reply":
            m.link.shown_as["777001"] = first["cards"][-1]
            reply = {"message_reference": {"message_id": "777001"}}
        _, out = hand(m, f"I said {answer}", pt, **reply)
    assert out["status"] == "executed", out
    one, other = m.gmail.events["ptone1111"], m.gmail.events["pttwo1111"]
    assert one["status"] == "cancelled" if op == "remove" else "T10:00" in one["start"]["dateTime"]
    assert other["status"] == "confirmed" and "T16:00" in other["start"]["dateTime"]
    assert len(asked(m)) == 1


def test_an_answer_naming_both_events_settles_nothing(m):
    two(m, "days")
    pt = item("gmail", "move", "PT", at(10), at(11))
    mid, _ = hand(m, "PT moved", pt)
    _, out = hand(m, "", pt, note="He means ptone1111 or maybe pttwo1111", message=mid)
    assert out["status"] == "already asked"


@pytest.mark.parametrize("words", ["not the 8:00 one", "the 8:00 one or the 4:00 one", "no idea"])
def test_words_that_dont_pick_one_change_nothing_and_ask_nothing_again(m, words):
    two(m, "times")
    pt = item("gmail", "remove", "PT")
    hand(m, "PT is off", pt)
    before = json.dumps(m.gmail.events, sort_keys=True)
    _, out = hand(m, f"{words}", pt)
    assert out["status"] == "already asked"
    assert json.dumps(m.gmail.events, sort_keys=True) == before


def test_where_a_move_goes_is_not_which_event_it_is(m):
    two(m, "times")
    pt = item("gmail", "move", "PT", at(16), at(17))
    mid, _ = hand(m, "PT moved", pt)
    _, out = hand(m, "", pt, note="It goes to 4:00", message=mid)
    assert out["status"] == "already asked"


def test_the_day_alone_beside_the_first_handover_still_asks(m):
    """A note that only repeats the day is no answer before the question: "no school Tuesday" isn't School Pictures."""
    two(m, "days")
    _, out = hand(m, "PT is changed", item("gmail", "move", "PT", at(10), at(11)), note="PT today, from his message")
    assert out["status"] == "needs_clarification"


def refused(m, pt, words, *more, **how):
    """What he or Cain adds to a question already asked, and nothing changes, and nothing is asked again."""
    before, was = json.dumps(m.gmail.events, sort_keys=True), len(asked(m))
    _, out = hand(m, words, pt, *more, **how)
    assert out["status"] == "already asked", out
    assert json.dumps(m.gmail.events, sort_keys=True) == before and len(asked(m)) == was


@pytest.mark.parametrize("words,picks", [("the 8:00 one or the 4:00 one", None), ("the 8:00 one or 4:00", None),
                                         ("the new time is 4:00", None), ("the 4:00 one", "pttwo1111"),
                                         ("the 8:00 one, to 4:00", "ptone1111")])
def test_a_time_a_move_goes_to_still_counts_when_it_may_name_an_event(m, words, picks):
    two(m, "times")
    pt = item("gmail", "move", "PT", at(15), at(16)) if picks == "pttwo1111" else \
        item("gmail", "move", "PT", at(16), at(17))
    hand(m, "PT moved", pt)
    if picks is None:
        return refused(m, pt, words)
    _, out = hand(m, words, pt)
    assert out["status"] == "executed", out
    assert m.gmail.events[picks]["start"]["dateTime"] == pt["start"]


@pytest.mark.parametrize("words", ["move it to today", "I said move it today", "it goes to today"])
def test_the_day_a_move_goes_to_is_not_the_day_it_is_on(m, words):
    two(m, "days")                                # next week's PT may be the one that moves to today
    pt = item("gmail", "move", "PT", at(10), at(11))
    hand(m, "PT changed", pt)
    refused(m, pt, words)


@pytest.mark.parametrize("words", ["today's PT", "the one today, move it to 10:00", "move the one from today"])
def test_the_day_it_is_on_settles_it_beside_where_it_goes(m, words):
    two(m, "days")
    pt = item("gmail", "move", "PT", at(10), at(11))
    hand(m, "PT changed", pt)
    assert hand(m, words, pt)[1]["status"] == "executed"
    assert "T10:00" in m.gmail.events["ptone1111"]["start"]["dateTime"]


@pytest.mark.parametrize("op", ["move", "remove"])
@pytest.mark.parametrize("words", ["the clinic one next Wednesday", "the clinic one on Nov 18"])
def test_an_answer_naming_another_day_picks_nothing_on_this_one(m, op, words):
    two(m, "names")
    pt = item("gmail", op, "PT", *((at(10), at(11)) if op == "move" else ()))
    hand(m, "PT changed", pt)
    refused(m, pt, words)


def test_another_move_of_it_asks_its_own_question(m):
    two(m, "names")
    hand(m, "PT to 10", item("gmail", "move", "PT", at(10), at(11)))
    _, out = hand(m, "PT to 2, after the clinic calls", item("gmail", "move", "PT", at(14), at(15)))
    assert out["status"] == "needs_clarification" and len(asked(m)) == 2


@pytest.mark.parametrize("how", ["answer", "note"])
def test_words_about_one_change_never_pick_another_ones_event(m, how):
    """"The 8:00 one" is about PT; the class at 8:00, handed over with it, was never asked about."""
    two(m, "times")
    gmail_event(m, "classone1", "Class", at(8), at(9))
    gmail_event(m, "classtwo1", "Class", at(17), at(18))
    pt, lesson = item("gmail", "remove", "PT"), item("gmail", "remove", "Class")
    if how == "answer":
        hand(m, "PT is off", pt)
        _, out = hand(m, "the 8:00 one, and class is off", pt, lesson)
    else:
        _, out = hand(m, "class and PT are off", lesson, pt, note="PT is the 8:00 one")
    assert out["status"] == "needs_clarification" and "Class" in asked(m)[-1]
    assert all(e["status"] == "confirmed" for e in m.gmail.events.values())

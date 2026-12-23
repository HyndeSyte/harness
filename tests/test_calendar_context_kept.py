"""What Cain or he says about a calendar request reaches it, or is said not to have: a note beside a built change, a
note on a request already done, and an answer to "which one?", which is asked once."""
import json

import pytest

from fake_caldav import no_network  # noqa: F401
from harness.calendar_change import Unclear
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
    ("move", "beside", "days", "ptone1111"), ("remove", "beside", "days", "today"),
    ("remove", "message", "days", "today"),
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
    if how in ("beside", "alone"):                 # a note picked it: on a card, never done by itself
        assert out["status"] == "waiting for his tap" and "Approve" in m.labels(), out
        assert all(e["status"] == "confirmed" and "T10:00" not in e["start"]["dateTime"]
                   for e in m.gmail.events.values())
        m.tap("Approve")
    else:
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


@pytest.mark.parametrize("hour,words,picks", [
    (16, "the 8:00 one or the 4:00 one", None), (16, "the 8:00 one or 4:00", None), (16, "the new time is 4:00", None),
    (16, "the 4:00 one", None), (15, "the 4:00 one", None), (14, "the 4:00 one", "pttwo1111"),
    (16, "the 8:00 one", "ptone1111"), (14, "the 8:00 one, to 2:00", "ptone1111"), (14, "the 9:30 one", None),
    (14, "the 25:00 one", None)])
def test_a_time_a_move_goes_to_never_names_an_event(m, hour, words, picks):
    """Whatever words are around it. One neither the move's nor the event's leaves it open too."""
    two(m, "times")
    pt = item("gmail", "move", "PT", at(hour), at(hour + 1))
    hand(m, "PT moved", pt)
    if picks is None:
        return refused(m, pt, words)
    _, out = hand(m, words, pt)
    assert out["status"] == "executed", out
    assert m.gmail.events[picks]["start"]["dateTime"] == pt["start"]


@pytest.mark.parametrize("words", ["move it to today", "today is the new date", "today", "today, not next week",
                                   "the one today, move it to 10:00",
                                   "reschedule the PT scheduled for next Wednesday"])
def test_the_day_a_move_goes_to_never_names_an_event(m, words):
    two(m, "days")                                # next week's PT may be the one that moves to today
    pt = item("gmail", "move", "PT", at(10), at(11))
    hand(m, "PT changed", pt)
    refused(m, pt, words)


def test_a_day_a_move_does_not_go_to_names_the_event(m):
    two(m, "days")
    pt = item("gmail", "move", "PT", at(10, day=13), at(11, day=13))
    hand(m, "PT changed", pt)
    assert hand(m, "today's PT, to Friday", pt)[1]["status"] == "executed"
    assert m.gmail.events["ptone1111"]["start"]["dateTime"] == pt["start"]


@pytest.mark.parametrize("op", ["move", "remove"])
@pytest.mark.parametrize("words", ["the clinic one next Wednesday", "the clinic one on Nov 18",
                                   "reschedule the clinic appointment scheduled for next Wednesday"])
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
    if how == "answer":                  # review round 2: its other words leave PT's question open too
        assert out["status"] == "already asked", out
    else:
        assert out["status"] == "needs_clarification" and "Class" in asked(m)[-1]
    assert all(e["status"] == "confirmed" for e in m.gmail.events.values())


def test_an_answer_is_only_for_the_change_it_was_asked_about(m):
    """"The clinic one" answers PT, not the clinic move beside it, which could be the clinic visit."""
    two(m, "names")
    gmail_event(m, "visit11111", "Clinic visit", at(12), at(13))
    pt, clinic = item("gmail", "move", "PT", at(10), at(11)), item("gmail", "move", "clinic", at(18), at(19))
    hand(m, "PT to 10", pt)
    before = json.dumps(m.gmail.events, sort_keys=True)
    _, out = hand(m, "the PT clinic one, and the clinic is at 6", clinic, pt)
    assert out["status"] == "needs_clarification" and "Clinic visit" in asked(m)[-1]
    assert json.dumps(m.gmail.events, sort_keys=True) == before


def test_two_events_on_the_day_are_both_in_the_question(m):
    two(m, "days")
    gmail_event(m, "ptthree111", "Reed PT session", at(12), at(13))
    pt = item("gmail", "move", "PT", at(10, day=13), at(11, day=13))
    hand(m, "PT moved", pt)
    refused(m, pt, "today")                       # two of the three are today
    assert hand(m, "the 12:00 one", pt)[1]["status"] == "executed"
    assert m.gmail.events["ptthree111"]["start"]["dateTime"] == pt["start"]


@pytest.mark.parametrize("sent", ["not a day", "", None])
def test_a_text_with_no_good_sent_day_asks_instead_of_failing(m, sent):
    two(m, "names")
    c = item("gmail", "remove", "PT")
    with pytest.raises(Unclear) as why:
        m.cc._plan(c, "k", settle={"texts": []})
    settle = {"answers": {why.value.which: [["reply", "the clinic one today", sent]]}}
    with pytest.raises(Unclear):
        m.cc._plan(c, "k", settle=settle)
    settle["answers"][why.value.which][0][1] = "the clinic one on 2026-11-11"
    assert "clinic" in m.cc._plan(c, "k", settle=settle)[0][0].will


# -- review round 1 -------------------------------------------------------------------------------
@pytest.mark.parametrize("how,words", [("answer", "I'll ask the clinic"), ("note", "stretch or maybe something else")])
def test_only_a_plain_choice_settles_it(m, how, words):
    two(m, "names")
    pt = item("gmail", "move", "PT", at(10), at(11))
    mid, _ = hand(m, "PT to 10", pt)
    if how == "answer":
        return refused(m, pt, words)
    refused(m, pt, "", note=words, message=mid)


def test_an_answer_to_the_10_am_move_does_not_settle_a_2_pm_move(m):
    two(m, "names")
    _, first = hand(m, "PT to 10", item("gmail", "move", "PT", at(10), at(11)))
    m.link.shown_as["777001"] = first["cards"][-1]
    before = json.dumps(m.gmail.events, sort_keys=True)
    _, out = hand(m, "the stretch one", item("gmail", "move", "PT", at(14), at(15)),
                  message_reference={"message_id": "777001"})
    assert out["status"] == "needs_clarification" and len(asked(m)) == 2, out
    assert json.dumps(m.gmail.events, sort_keys=True) == before


def test_an_answer_settles_only_the_question_open_when_it_came(m):
    """Class at 8 and PT at 8: "the 8:00 one" answers the class question it came after, never PT's before it."""
    two(m, "times")
    gmail_event(m, "classone1", "Class", at(8), at(9))
    gmail_event(m, "classtwo1", "Class", at(17), at(18))
    pt, lesson = item("gmail", "move", "PT", at(10), at(11)), item("gmail", "move", "Class", at(14), at(15))
    _, first = hand(m, "PT to 10", pt)
    m.link.shown_as["777001"] = first["cards"][-1]
    _, second = hand(m, "class to 2 as well", lesson, message_reference={"message_id": "777001"})
    assert second["status"] == "needs_clarification" and "Class" in asked(m)[-1], second
    m.link.shown_as["777002"] = second["cards"][-1]
    before = json.dumps(m.gmail.events, sort_keys=True)
    _, out = hand(m, "the 8:00 one", pt, lesson, message_reference={"message_id": "777002"})
    assert out["status"] == "already asked" and json.dumps(m.gmail.events, sort_keys=True) == before, out
    _, out = hand(m, "the 4:00 one", pt, lesson, message_reference={"message_id": "777001"})
    assert out["status"] == "executed", out
    assert "T14:00" in m.gmail.events["classone1"]["start"]["dateTime"]
    assert "T10:00" in m.gmail.events["pttwo1111"]["start"]["dateTime"]
    assert "T08:00" in m.gmail.events["ptone1111"]["start"]["dateTime"]


def test_the_same_question_under_another_title_is_told_once_and_then_settled(m):
    two(m, "names")
    _, first = hand(m, "PT to 10", item("gmail", "move", "PT", at(10), at(11)))
    m.link.shown_as["777001"] = first["cards"][-1]
    again = item("gmail", "move", "PT appointment", at(10), at(11))
    _, out = hand(m, "the PT appointment to 10", again, message_reference={"message_id": "777001"})
    assert out["status"] == "already asked" and len(asked(m)) == 1, out
    assert sum("won't ask the same question twice" in t for t in m.seen()) == 1
    _, out = hand(m, "I said the stretch one", again)
    assert out["status"] == "executed", out
    assert "T10:00" in m.gmail.events["ptone1111"]["start"]["dateTime"]


def test_a_question_asked_before_the_update_is_not_asked_again(m):
    two(m, "names")
    pt = item("gmail", "move", "PT", at(10), at(11))
    mid, _ = hand(m, "PT to 10", pt)
    with m.ledger.tx() as db:
        key = next(r["key"] for r in db.execute("SELECT key FROM meta WHERE key LIKE 'clarify_asked:%'"))
        kept = json.loads(m.ledger.get_meta(key))
        kept["asked"] = [json.dumps(json.loads(x)[:2]) for x in kept["asked"]]
        m.ledger.set_meta(key, json.dumps(kept), db)
    _, out = hand(m, "I said the stretch one", pt)
    assert out["status"] == "executed" and len(asked(m)) == 1, out


def test_an_answer_by_a_new_message_closes_the_old_question(m):
    two(m, "names")
    pt = item("gmail", "move", "PT", at(10), at(11))
    _, first = hand(m, "PT to 10", pt)
    assert hand(m, "I said the stretch one", pt)[1]["status"] == "executed"
    after = json.dumps(m.gmail.events, sort_keys=True)
    m.link.shown_as["777001"] = first["cards"][-1]
    hand(m, "the clinic one", pt, message_reference={"message_id": "777001"})
    assert json.dumps(m.gmail.events, sort_keys=True) == after


def test_one_event_on_the_day_runs_with_no_question(m):
    two(m, "names")
    del m.gmail.events["pttwo1111"]
    _, out = hand(m, "PT to 10", item("gmail", "move", "PT", at(10), at(11)))
    assert out["status"] == "executed" and not asked(m), out
    assert "T10:00" in m.gmail.events["ptone1111"]["start"]["dateTime"]


def test_the_question_shows_each_events_time_and_an_id_when_times_match(m):
    two(m, "times")
    gmail_event(m, "ptthree111", "PT", at(8), at(9))
    hand(m, "PT is off", item("gmail", "remove", "PT"))
    q = asked(m)[-1]
    assert "8:00" in q and "4:00" in q and "ptone1111" in q and "ptthree111" in q and "pttwo1111" not in q, q


def test_a_note_for_a_finished_request_says_it_is_done(m):
    mid, _ = hand(m, "add the dentist at 3", item("gmail", "add", "Dentist", at(15), at(16)))
    _, out = hand(m, "", note="Bring the card", message=mid)
    assert "already done" in out["said"] and "new, different change" in out["said"], out


# -- review round 2 -------------------------------------------------------------------------------
def test_a_hedge_anywhere_settles_nothing(m):
    two(m, "names")
    pt = item("gmail", "move", "PT", at(10), at(11))
    hand(m, "PT to 10", pt)
    refused(m, pt, "Stretch, or maybe something else")


def class_too(m):
    """PT's question on the first card, then the class's on the second, both of one request."""
    two(m, "times")
    gmail_event(m, "classone1", "Class", at(8), at(9))
    gmail_event(m, "classtwo1", "Class", at(17), at(18))
    pt, lesson = item("gmail", "move", "PT", at(10), at(11)), item("gmail", "move", "Class", at(14), at(15))
    _, first = hand(m, "PT to 10", pt)
    m.link.shown_as["777001"] = first["cards"][-1]
    _, second = hand(m, "class to 2 as well", lesson, message_reference={"message_id": "777001"})
    assert second["status"] == "needs_clarification" and "Class" in asked(m)[-1], second
    m.link.shown_as["777002"] = second["cards"][-1]
    return pt, lesson


def test_a_second_reply_to_the_first_card_does_not_settle_the_second_question(m):
    pt, lesson = class_too(m)
    before = json.dumps(m.gmail.events, sort_keys=True)
    _, out = hand(m, "the 8:00 one", pt, lesson, message_reference={"message_id": "777001"})
    assert out["status"] == "already asked" and json.dumps(m.gmail.events, sort_keys=True) == before, out
    _, out = hand(m, "the 5:00 one", pt, lesson, message_reference={"message_id": "777002"})
    assert out["status"] == "executed", out
    assert "T10:00" in m.gmail.events["ptone1111"]["start"]["dateTime"]
    assert "T14:00" in m.gmail.events["classtwo1"]["start"]["dateTime"]
    assert "T08:00" in m.gmail.events["classone1"]["start"]["dateTime"]


def test_the_same_words_answer_each_question_they_reply_to(m):
    pt, lesson = class_too(m)
    assert hand(m, "the 8:00 one", pt, lesson, message_reference={"message_id": "777001"})[1]["status"] \
        == "already asked"
    _, out = hand(m, "the 8:00 one", pt, lesson, message_reference={"message_id": "777002"})
    assert out["status"] == "executed", out
    assert "T10:00" in m.gmail.events["ptone1111"]["start"]["dateTime"]
    assert "T14:00" in m.gmail.events["classone1"]["start"]["dateTime"]


def test_a_correction_ends_at_its_last_word(m):
    """Stretch, then clinic, then stretch again: each answer by its identity, so the last one stands."""
    two(m, "names")
    c = item("gmail", "remove", "PT")
    mid, _ = hand(m, "PT is off", c)
    root = m.ledger.db.execute("SELECT id FROM jobs ORDER BY created_at LIMIT 1").fetchone()["id"]
    for n, words in enumerate(["the stretch one", "the clinic one", "the stretch one"]):
        got = m.cc._answers(root, [(f"note{n}", None, ["note", words, None])])
    got = json.loads(json.dumps(got))                 # as kept, after the JSON round trip
    assert m.cc._answers(root, [(f"note{n}", None, ["note", "the clinic one", None])]) == got
    assert "stretch" in m.cc._plan(c, "k", settle={"answers": got})[0][0].will


def test_an_old_key_for_a_changed_move_settles_nothing(m):
    """A key from before (operation and events) stands only for the move it was asked about, to 10."""
    two(m, "names")
    _, first = hand(m, "PT to 10", item("gmail", "move", "PT", at(10), at(11)))
    with m.ledger.tx() as db:
        for r in list(db.execute("SELECT key, value FROM meta WHERE key LIKE 'clarify_asked:%'"
                                 " OR key LIKE 'clarify_q:%'")):
            kept = json.loads(r["value"])
            if isinstance(kept, dict):
                kept["asked"] = [json.dumps(json.loads(x)[:2]) for x in kept["asked"]]
            m.ledger.set_meta(r["key"], json.dumps(kept if isinstance(kept, dict) else kept[:2]), db)
    m.link.shown_as["777001"] = first["cards"][-1]
    before = json.dumps(m.gmail.events, sort_keys=True)
    _, out = hand(m, "the stretch one", item("gmail", "move", "PT", at(14), at(15)),
                  message_reference={"message_id": "777001"})
    assert out["status"] == "needs_clarification" and len(asked(m)) == 2, out
    assert json.dumps(m.gmail.events, sort_keys=True) == before


def note_while(m, state, *, race=False):
    """PT's question is open; its request is shown as `state` while Cain's note comes (as `race`: it looked
    unclaimed, then was claimed before the note went in)."""
    two(m, "names")
    mid, _ = hand(m, "PT to 10", item("gmail", "move", "PT", at(10), at(11)))
    root = m.ledger.db.execute("SELECT id FROM jobs ORDER BY created_at LIMIT 1").fetchone()["id"]
    with m.ledger.tx() as db:
        db.execute("UPDATE jobs SET state=? WHERE id=?", (state, root))
    real, pend, kept = m.ledger.job, m.c._pend, []
    looks = [2 if race else 0]
    m.c._pend = lambda *a: kept.append(a) or pend(*a)

    def job(jid):
        row = real(jid)
        if jid == root and looks[0] > 0:
            looks[0] -= 1
            return {**dict(row), "state": "received"}
        return row
    m.ledger.job = job
    out = hand(m, "", note="He means the stretch one", message=mid)[1]
    m.ledger.job = real
    assert len(kept) == 1, out
    if race:                                     # nothing runs: taken at once, never "Done" with nothing kept
        assert out["status"] == "waiting for his tap", out
    assert (m.ledger.get_meta(f"note_pending:{root}") is not None) is not race
    with m.ledger.tx() as db:
        db.execute("UPDATE jobs SET state='needs_clarification' WHERE id=?", (root,))
    for _ in range(6):
        m.c.tick()
    assert m.ledger.get_meta(f"note_pending:{root}") is None
    assert "stretch one" in m.ledger.job_text(root) and "Approve" in m.labels()


def test_a_note_while_its_request_runs_is_taken_after(m):
    note_while(m, "running")


def test_a_note_that_loses_the_claim_is_taken_after(m):
    note_while(m, "needs_clarification", race=True)

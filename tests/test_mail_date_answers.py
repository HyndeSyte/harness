"""Dates from mail (mail_dates.py) when Google's answer is lost or is a no: an add is recognised as ours, and a move he
tapped goes again only to the version of the note its card showed. All names are invented."""
import pytest

from harness import mail_dates
from harness.net import HttpResponse, TransportError
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_lost_answers import replies
from test_mail_dates import APPT, apply_move, msg, read, rig_mail


@pytest.mark.parametrize("deleted", [False, True])
def test_a_date_added_with_its_answer_lost_is_ours_and_told_with_its_undo(g, deleted):
    rig_mail(g, [msg(1, "Your service appointment")], {"Your service appointment": APPT})
    g.google.lose_answer = True
    read(g)
    [uid] = g.google.events
    if deleted:
        g.google.hand_edit(uid, status="cancelled")
    for _ in range(3):
        read(g)
    assert list(g.google.events) == [uid]
    if deleted:
        assert g.google.live() == {} and replies(g, "From your mail") == []                # it stays off
        return
    assert len(replies(g, "From your mail")) == 1
    batch = g.ledger.db.execute("SELECT batch FROM mail_dates").fetchone()[0]
    assert g.md.on_choice("mail_dates_undo", batch).startswith("Taking")
    g.md.run(paused=False)
    assert g.google.live() == {}


def ask_move(g, was=None, **new):
    """One note of ours, and an email that reschedules it, asked about on its card."""
    rig_mail(g, [msg(1, "Your service appointment")], {"Your service appointment": [{**APPT[0], **(was or {})}]})
    read(g)
    g.box.messages.append(msg(2, "Appointment rescheduled"))
    g.engine.answers["Appointment rescheduled"] = [{**APPT[0], "date": "2026-11-20", "rescheduled": True, **new}]
    read(g)
    [uid] = g.google.live()
    return uid


def lose(g, monkeypatch, how="drop", then=None):
    """His Apply, with the move made and its answer lost; `then` is what he does to the note right after."""
    real = g.google._one

    def lost(method, uid, *a):
        answer = real(method, uid, *a)
        if method != "PATCH":
            return answer
        if then:
            g.google.hand_edit(uid, **then)
        if how == "drop":
            raise TransportError("timeout")
        return HttpResponse(how, {}, b"{}")
    with monkeypatch.context() as mp:
        mp.setattr(g.google, "_one", lost)
        apply_move(g)


def patches(g):
    return sum(m == "PATCH" for m, _ in g.google.calls)


def ticks(g, n=3):
    for _ in range(n):
        g.advance(minutes=6)
        g.md.run(paused=False)


@pytest.mark.parametrize("how", ["drop", 408])
@pytest.mark.parametrize("then", [None, {"summary": "Car service, mine"}, {"location": "Somewhere else"},
                                  {"description": "Ask for Sam"},
                                  {"start": {"date": "2026-11-13"}, "end": {"date": "2026-11-14"}}])
def test_a_move_that_landed_with_its_answer_lost_is_left_and_what_shows_is_said(g, monkeypatch, how, then):
    uid = ask_move(g)
    lose(g, monkeypatch, how, then)
    left = dict(g.google.events[uid])
    ticks(g)
    assert g.google.events[uid] == left and patches(g) == 1
    [line] = replies(g, "About moving")
    day = "Fri Nov 13" if then and "start" in then else "Fri Nov 20"
    assert f"shows “{left['summary']}” on {day}" in line and replies(g, "Nothing moved") == []


@pytest.mark.parametrize("answer", ["drop", 401, 500])
@pytest.mark.parametrize("since", [{"description": "Ask for Sam"}, {"summary": "Car service, mine"},
                                   {"start": {"date": "2026-11-20"}, "end": {"date": "2026-11-21"}}])
def test_a_note_changed_between_tries_is_never_written(g, answer, since):
    uid = ask_move(g)
    g.google.fail["PATCH"] = answer
    apply_move(g)
    g.google.fail.clear()
    g.google.hand_edit(uid, **since)
    left = dict(g.google.events[uid])
    ticks(g)
    assert g.google.events[uid] == left and len(replies(g, "About moving")) == 1
    assert replies(g, "Nothing moved") == [] and replies(g, "moved there") == []


@pytest.mark.parametrize("state, says", [("undone", "Nothing moved"), ("live", "About moving")])
def test_a_note_taken_off_or_no_longer_kept_moves_nothing(g, monkeypatch, state, says):
    uid = ask_move(g)
    g.ledger.db.execute("UPDATE mail_dates SET state=? WHERE state='live'", (state,))
    if state == "live":
        g.google.hand_edit(uid, status="cancelled")
    apply_move(g)
    ticks(g)
    assert g.google.events[uid]["start"] == {"date": "2026-11-13"} and len(replies(g, says)) == 1
    assert ("doesn't show it now" in replies(g, says)[0]) is (state == "live")


def test_a_move_turned_down_for_good_is_paced_and_said_within_a_day(g):
    ask_move(g)
    g.google.fail["PATCH"] = 403
    apply_move(g)
    for _ in range(20):
        g.md.run(paused=False)                                           # a tick every few seconds
    assert patches(g) == 1 and replies(g, "Nothing moved") == []
    g.box.messages.append(msg(3, "Bill due"))
    g.engine.answers["Bill due"] = [{"what": "Pay water bill", "date": "2026-11-25", "kind": "deadline"}]
    read(g)
    assert len(g.google.live()) == 2                                     # it holds up nothing else
    g.advance(minutes=6)
    g.md.run(paused=False)
    assert patches(g) == 2
    g.advance(days=1)
    g.md.run(paused=False)
    g.md.run(paused=False)
    assert patches(g) == 2 and replies(g, "Nothing moved")[0].endswith("Google didn't take the change.")
    assert len(replies(g, "Nothing moved")) == 1


@pytest.mark.parametrize("since", [None, {"summary": "Car service, mine"}])
def test_a_move_past_its_day_of_tries_is_only_read_even_with_google_back(g, since):
    uid = ask_move(g)
    g.google.fail["PATCH"] = "drop"
    apply_move(g)
    g.google.fail.clear()
    if since:
        g.google.hand_edit(uid, **since)
    left = dict(g.google.events[uid])
    g.advance(days=2)
    ticks(g)
    assert g.google.events[uid] == left and patches(g) == 1
    assert len(replies(g, "About moving")) == bool(since) and len(replies(g, "Nothing moved")) == (not since)


def test_a_change_google_calls_wrong_is_never_sent_again_when_the_read_after_it_fails(g, monkeypatch):
    uid = ask_move(g)
    g.google.fail["PATCH"] = 400
    with monkeypatch.context() as mp:
        mp.setattr(g.client, "look", lambda *a: ("unknown", None))
        apply_move(g)
        ticks(g)
    g.google.fail.clear()
    assert replies(g, "moved") == []
    ticks(g)
    assert patches(g) == 1 and g.google.events[uid]["start"] == {"date": "2026-11-13"}
    assert len(replies(g, "Nothing moved")) == 1


def test_a_move_given_up_uses_none_of_the_days_allowance(g, monkeypatch):
    ask_move(g)
    g.google.fail["PATCH"] = 400
    g.box.messages.append(msg(3, "Bill due"))
    g.engine.answers["Bill due"] = [{"what": "Pay water bill", "date": "2026-11-25", "kind": "deadline"}]
    with monkeypatch.context() as mp:                                    # both wait for one and the same pass
        mp.setattr(type(g.md), "_write_found", lambda self: None)
        read(g)
        apply_move(g)
    monkeypatch.setattr(mail_dates, "MAX_WRITES_PER_DAY", g.md._writes_today() + 1)
    g.md._write_found()
    assert len(replies(g, "Nothing moved")) == 1 and len(g.google.live()) == 2


def test_a_move_turned_down_for_a_moment_is_made(g):
    uid = ask_move(g)
    g.google.fail["PATCH"] = 401
    apply_move(g)
    g.google.fail.clear()
    g.advance(minutes=6)
    g.md.run(paused=False)
    assert g.google.events[uid]["start"] == {"date": "2026-11-20"} and replies(g, "Nothing moved") == []


def test_a_change_google_calls_wrong_is_said_at_once(g):
    ask_move(g)
    g.google.fail["PATCH"] = 400
    apply_move(g)
    assert patches(g) == 1 and len(replies(g, "Nothing moved")) == 1


def test_a_timed_appointment_moves_to_a_day_with_no_time(g):
    uid = ask_move(g, was={"time": "14:00"})
    assert "dateTime" in g.google.events[uid]["start"]
    apply_move(g)
    assert g.google.events[uid]["start"] == {"date": "2026-11-20"} and replies(g, "Nothing moved") == []


@pytest.mark.parametrize("answer", [403, "drop"])
@pytest.mark.parametrize("read", [True, False])
def test_a_move_whose_day_passes_is_said_only_as_far_as_it_is_known(g, monkeypatch, answer, read):
    ask_move(g)
    g.google.fail["PATCH"] = answer
    apply_move(g)
    if not read:
        monkeypatch.setattr(g.client, "look", lambda *a: ("unknown", None))
    g.advance(days=40)
    ticks(g)
    assert patches(g) == 1
    assert ["its new day passed" in x for x in replies(g, "Nothing moved")] == [True] * read
    assert len(replies(g, "I couldn't check whether")) == (not read)


def test_a_stop_right_after_the_move_is_sent_repeats_nothing(g, monkeypatch):
    uid = ask_move(g)
    real = g.client.change
    with monkeypatch.context() as mp:
        mp.setattr(g.client, "change", lambda *a: (real(*a), (_ for _ in ()).throw(SystemExit)))
        with pytest.raises(SystemExit):
            apply_move(g)
    g.google.hand_edit(uid, summary="Car service, mine")
    left = dict(g.google.events[uid])
    ticks(g)
    assert g.google.events[uid] == left and "“Car service, mine”" in replies(g, "About moving")[0]


def test_a_move_of_a_note_that_is_gone_is_settled_at_once(g):
    uid = ask_move(g)
    del g.google.events[uid]                                             # Google answers 404 for it
    apply_move(g)
    assert len(replies(g, "doesn't show it now")) == 1 and g.google.live() == {}

"""Dates from mail (mail_dates.py) when Google's answer is lost or is a no: an add is recognised as ours, and a move he
tapped is checked on the note itself before he is told what became of it. All names are invented."""
import pytest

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


def note(g):
    return g.ledger.db.execute("SELECT day FROM mail_dates WHERE state='live'").fetchone()["day"]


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


@pytest.mark.parametrize("how", ["drop", 408])
def test_a_move_he_tapped_that_landed_with_its_answer_lost_is_told_as_moved(g, monkeypatch, how):
    uid = ask_move(g)
    lose(g, monkeypatch, how)
    g.md._read_at = None
    g.md.run(paused=False)
    assert g.google.events[uid]["start"] == {"date": "2026-11-20"} and note(g) == "2026-11-20" and patches(g) == 1
    assert replies(g, "Nothing moved") == [] and len(replies(g, "moved there")) == 1


@pytest.mark.parametrize("then", [{"summary": "Car service, mine"}, {"location": "Somewhere else"},
                                  {"start": {"date": "2026-11-13"}, "end": {"date": "2026-11-14"}}])
def test_a_move_that_landed_and_that_he_then_changed_is_never_called_nothing_moved(g, monkeypatch, then):
    uid = ask_move(g)
    lose(g, monkeypatch, then=then)
    edited = dict(g.google.events[uid])
    for _ in range(4):
        g.advance(minutes=10)
        g.md.run(paused=False)
    assert g.google.events[uid] == edited and patches(g) == 1
    assert replies(g, "Nothing moved") == [] and len(replies(g, "has changes that aren't mine")) == 1
    assert replies(g, "not confirmed") == [] and replies(g, "moved there") == []


def test_a_move_of_one_he_changed_himself_says_nothing_moved(g):
    uid = ask_move(g)
    g.google.hand_edit(uid, summary="Car service, mine")
    apply_move(g)
    assert len(replies(g, "Nothing moved")) == 1 and g.google.events[uid]["start"] == {"date": "2026-11-13"}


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
    assert patches(g) == 3 and replies(g, "Nothing moved")[0].endswith("Google didn't take the change.")
    assert len(replies(g, "Nothing moved")) == 1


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
def test_a_move_whose_day_passes_is_said_only_as_far_as_it_is_known(g, monkeypatch, answer):
    ask_move(g)
    g.google.fail["PATCH"] = answer
    apply_move(g)
    monkeypatch.setattr(g.client, "look", lambda *a: ("unknown", None))
    g.advance(days=40)
    g.md.run(paused=False)
    g.md.run(paused=False)
    if answer == 403:                                                    # every try was a clear no
        assert len(replies(g, "Nothing moved")) == 1 and "its new day passed" in replies(g, "Nothing moved")[0]
    else:
        assert replies(g, "Nothing moved") == [] and len(replies(g, "I can't tell whether")) == 1


def test_a_stop_right_after_the_move_is_sent_is_settled_by_the_note(g, monkeypatch):
    uid = ask_move(g)
    real = g.client.change
    with monkeypatch.context() as mp:
        mp.setattr(g.client, "change", lambda *a: (real(*a), (_ for _ in ()).throw(SystemExit)))
        with pytest.raises(SystemExit):
            apply_move(g)
    g.google.hand_edit(uid, summary="Car service, mine")
    g.advance(minutes=6)
    g.md.run(paused=False)
    assert replies(g, "Nothing moved") == [] and len(replies(g, "has changes that aren't mine")) == 1


def test_a_move_of_a_note_that_is_gone_is_settled_at_once(g):
    uid = ask_move(g)
    del g.google.events[uid]                                             # Google answers 404 for it
    apply_move(g)
    assert len(replies(g, "any more, so there was nothing to move")) == 1 and g.google.live() == {}

"""Dates from mail (mail_dates.py) when Google's answer is lost or is a no: an add is recognised as ours, and a move he
tapped goes again only to the version of the note its card showed. All names are invented."""
import json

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
        if how in ("drop", "stop"):
            raise TransportError("timeout") if how == "drop" else SystemExit
        return HttpResponse(how, {}, b"{}")
    with monkeypatch.context() as mp:
        mp.setattr(g.google, "_one", lost)
        try:
            apply_move(g)
        except SystemExit:                     # the App stopped right after it was sent
            assert how == "stop"


def patches(g):
    return sum(m == "PATCH" for m, _ in g.google.calls)


def ticks(g, n=3):
    for _ in range(n):
        g.advance(minutes=6)
        g.md.run(paused=False)


def rows(g):
    return [tuple(r) for r in g.ledger.db.execute("SELECT day, state FROM mail_dates ORDER BY day")]


OLD, NEW = "2026-11-13", "2026-11-20"


@pytest.mark.parametrize("how", ["drop", 408, "stop"])
@pytest.mark.parametrize("new", [{}, {"time": "14:00"}])
def test_a_move_that_landed_with_its_answer_lost_is_recorded_told_and_undone_like_any(g, monkeypatch, how, new):
    uid = ask_move(g, was=new, **new)
    lose(g, monkeypatch, how)
    left = dict(g.google.events[uid])
    ticks(g)                                   # after a stop one more is sent, for the old version: Google refuses it
    assert g.google.events[uid] == left and patches(g) == 1 + (how == "stop")
    assert rows(g) == [(NEW, "live"), (NEW, "skipped")]
    assert len(replies(g, "moved there")) == 1 and replies(g, "About moving") == replies(g, "Nothing moved") == []
    batch = g.ledger.db.execute("SELECT batch FROM mail_dates WHERE state='live'").fetchone()[0]
    assert g.md.on_choice("mail_dates_undo", batch).startswith("Taking")
    g.md.run(paused=False)
    assert g.google.live() == {}


@pytest.mark.parametrize("then", [{"location": "Somewhere else"}, {"description": "Ask for Sam"}])
def test_a_move_that_landed_and_got_more_from_him_is_recorded_and_undo_leaves_it(g, monkeypatch, then):
    uid = ask_move(g)
    lose(g, monkeypatch, then=then)
    left = dict(g.google.events[uid])
    for _ in range(4):
        g.md._read_at = None                                             # each tick may read it back
        ticks(g, 1)
    assert rows(g) == [(NEW, "live"), (NEW, "skipped")] and replies(g, "About moving") == []
    assert len(replies(g, "written to your Gmail calendar but not confirmed")) == 1
    batch = g.ledger.db.execute("SELECT batch FROM mail_dates WHERE state='live'").fetchone()[0]
    g.md.on_choice("mail_dates_undo", batch)
    g.md.run(paused=False)
    assert g.google.events[uid] == left and rows(g)[0] == (NEW, "hands_off")


@pytest.mark.parametrize("how", ["drop", 408, "stop"])
@pytest.mark.parametrize("then", [{"summary": "Car service, mine"}, {"start": {"date": OLD}, "end": {"date": "2026-11-14"}}])
def test_a_move_that_landed_and_reads_otherwise_now_is_left_and_what_shows_is_said(g, monkeypatch, how, then):
    uid = ask_move(g)
    lose(g, monkeypatch, how, then)
    left = dict(g.google.events[uid])
    ticks(g)
    assert g.google.events[uid] == left and patches(g) == 1 + (how == "stop") and rows(g)[0] == (OLD, "live")
    [line] = replies(g, "About moving")
    day = "Fri Nov 13" if "start" in then else "Fri Nov 20"
    assert f"shows “{left['summary']}” on {day}" in line and replies(g, "Nothing moved") == []


@pytest.mark.parametrize("answer", ["drop", 401, 500])
@pytest.mark.parametrize("since, says", [({"description": "Ask for Sam"}, "About moving"),
                                         ({"start": {"date": NEW}, "end": {"date": "2026-11-21"}}, "moved there")])
def test_a_note_changed_between_tries_is_never_written(g, answer, since, says):
    uid = ask_move(g)
    g.google.fail["PATCH"] = answer
    apply_move(g)
    g.google.fail.clear()
    g.google.hand_edit(uid, **since)
    left = dict(g.google.events[uid])
    ticks(g)
    assert g.google.events[uid] == left and len(replies(g, says)) == 1 and replies(g, "Nothing moved") == []
    assert rows(g)[0] == ((NEW, "live") if says == "moved there" else (OLD, "live"))


def test_a_clock_set_back_never_stalls_a_move(g):
    uid = ask_move(g)
    g.google.fail["PATCH"] = 500
    apply_move(g)
    g.google.fail.clear()
    g.advance(days=-2)
    g.md.run(paused=False)
    assert g.google.events[uid]["start"] == {"date": NEW} and rows(g)[0] == (NEW, "live")


def test_a_move_that_isnt_made_says_why(g, monkeypatch):
    ask_move(g)
    monkeypatch.setattr(mail_dates, "non_event", lambda what: True)
    apply_move(g)
    assert replies(g, "Nothing moved")[0].endswith("it reads as something that isn't happening.")


def test_a_move_whose_card_names_nothing_kept_says_it_wasnt_made(g):
    ask_move(g)
    g.ledger.db.execute("DELETE FROM mail_dates WHERE state='live'")
    apply_move(g)
    assert patches(g) == 0 and len(replies(g, "I didn't move")) == 1 and replies(g, "couldn't check") == []


@pytest.mark.parametrize("how, says", [("undone", "Nothing moved"), ("taken off", "doesn't show it now"),
                                       ("gone", "doesn't show it now")])
def test_a_note_taken_off_or_no_longer_kept_moves_nothing(g, how, says):
    uid = ask_move(g)
    if how == "undone":
        g.ledger.db.execute("UPDATE mail_dates SET state='undone' WHERE state='live'")
    elif how == "taken off":
        g.google.hand_edit(uid, status="cancelled")
    else:
        del g.google.events[uid]                                         # Google answers 404 for it
    left = json.dumps(g.google.events)
    apply_move(g)
    ticks(g)
    assert json.dumps(g.google.events) == left and len(replies(g, says)) == 1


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

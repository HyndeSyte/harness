"""A write to his calendar whose answer was lost: the next look asks for our own work first, so it is never done twice
or taken for someone else's. Only Google is faked, at the network edge. All names are invented."""
import json

import pytest

from harness import google_cal, imip, outward
from harness.net import HttpResponse, TransportError
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import copy, occ, on_family, read as gmail_read, starts, titles, when  # noqa: F401
from test_family_gmail import FakeGoogle, g  # noqa: F401
from test_mail_dates import APPT, Box, apply_move, msg, read, rig_mail
from test_outward_report import Answer, lines

ORG = "coach@club.example"
UID = "evt-1@club.example"


class Google(FakeGoogle):
    """Also finds events by their iCalendar UID, and can lose a delete's answer."""

    def _list(self, query):
        if "iCalUID" not in query:
            return super()._list(query)
        items = [e for e in self.live().values() if e.get("iCalUID") == query["iCalUID"]]
        return HttpResponse(200, {}, json.dumps({"items": items}).encode())

    def _one(self, method, uid, headers, body):
        answer = super()._one(method, uid, headers, body)
        return self._maybe_lost(answer) if method == "DELETE" else answer

    def wrote(self):
        return [m for m, _ in self.calls if m in ("PATCH", "DELETE")]


class Mail(Box):
    """Each message's calendar part, by the message's number."""
    raws: dict = {}

    def calendar_raw(self, m):
        return self.raws.get(m.uid)


def invite(method="REQUEST", seq=2, day="20261120", place="Field 2", mid="m1", uid=UID):
    ics = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", f"METHOD:{method}", "BEGIN:VEVENT", f"UID:{uid}",
                       f"SEQUENCE:{seq}", f"ORGANIZER:mailto:{ORG}", f"DTSTART:{day}T220000Z", f"DTEND:{day}T230000Z",
                       "SUMMARY:Practice", f"LOCATION:{place}", "END:VEVENT", "END:VCALENDAR", ""])
    return (f"Authentication-Results: mx.google.com; dmarc=pass header.from=club.example\r\nFrom: Coach <{ORG}>\r\n"
            f"Message-ID: <{mid}@club.example>\r\nMIME-Version: 1.0\r\nContent-Type: text/calendar; charset=utf-8\r\n\r\n"
            + ics).encode()


def practice(rig, eid="practice1", uid=UID):
    rig.google.events[eid] = {
        "id": eid, "iCalUID": uid, "summary": "Practice", "status": "confirmed", "sequence": 1, "location": "Field 1",
        "organizer": {"email": ORG}, "etag": rig.google._etag(), "start": {"dateTime": "2026-11-19T16:00:00-06:00"},
        "end": {"dateTime": "2026-11-19T17:00:00-06:00"}}


@pytest.fixture
def mail(g):
    g.google = Google()
    g.client = google_cal.GoogleCalendar(g.google, lambda: g.key, g.clock)
    practice(g)
    return start(g, {})


def start(rig, raws):
    """Harness started (again) on the same ledger, with these emails in his mailbox."""
    rig_mail(rig, [msg(n, "Updated invitation") for n in raws])
    rig.md.mailbox = rig.box = Mail(rig.box.messages)
    rig.box.raws = raws
    return rig


def event(rig, eid="practice1"):
    return rig.google.events[eid]


def replies(rig, about="invitation update in your mail"):
    return [r["text"] for r in rig.ledger.db.execute("SELECT text FROM outbox WHERE kind='reply' ORDER BY id")
            if about in r["text"]]


# -- invitation updates --

@pytest.mark.parametrize("raw, word", [(invite(), "Moved"), (invite("CANCEL"), "Took off"),
                                       (invite(day="20261119"), "Moved")])        # the last changes only the room
def test_an_update_that_landed_with_its_answer_lost_is_told_once_and_written_once(mail, raw, word):
    start(mail, {1: raw})
    mail.google.lose_answer = True
    for _ in range(3):
        read(mail)
    assert len(mail.google.wrote()) == 1
    assert len(replies(mail)) == 1 and word in replies(mail)[0]


@pytest.mark.parametrize("status", [412, 401, 403, 408, 500])
def test_an_update_turned_down_is_tried_again_and_told_once(mail, status):
    start(mail, {1: invite()})
    mail.google.fail["PATCH"] = status
    read(mail)
    assert replies(mail) == [] and event(mail)["sequence"] == 1
    mail.google.fail.clear()
    read(mail)
    read(mail)
    assert event(mail)["sequence"] == 2 and event(mail)["location"] == "Field 2"
    assert len(replies(mail)) == 1 and "Moved" in replies(mail)[0]


@pytest.mark.parametrize("raw", [invite(), invite(day="20261119"), invite("CANCEL")])
@pytest.mark.parametrize("at", ["position saved", "marked", "written"])
def test_a_stop_at_any_step_loses_and_repeats_nothing(mail, monkeypatch, raw, at):
    start(mail, {1: raw})

    def stop(*a, **kw):
        raise SystemExit
    with monkeypatch.context() as mp:
        if at == "position saved":
            mp.setattr(imip, "apply", stop)
        else:
            for name in ("change", "drop"):
                real = getattr(mail.client, name)
                mp.setattr(mail.client, name,
                           lambda *a, real=real: (real(*a) if at == "written" else None, stop()))
        with pytest.raises(SystemExit):
            read(mail)
    start(mail, {1: raw})
    read(mail)
    read(mail)
    assert len(mail.google.wrote()) == 1 and len(replies(mail)) == 1


def test_a_guests_reply_between_tries_doesnt_stop_the_update(mail):
    start(mail, {1: invite()})
    mail.google.fail["PATCH"] = "drop"                                   # never reached Google, no answer
    read(mail)
    mail.google.fail.clear()
    mail.google.hand_edit("practice1", attendees=[{"email": "guest@club.example", "responseStatus": "accepted"}])
    read(mail)
    assert event(mail)["location"] == "Field 2" and len(replies(mail)) == 1


@pytest.mark.parametrize("kept", [True, False])                          # whether Google kept our update number
def test_his_edit_after_a_lost_answer_stays_and_he_is_told(mail, kept):
    start(mail, {1: invite()})
    mail.google.lose_answer = True
    read(mail)
    mail.google.hand_edit("practice1", summary="Practice, bring water", sequence=2 if kept else 1)
    read(mail)
    read(mail)
    assert event(mail)["summary"] == "Practice, bring water" and len(mail.google.wrote()) == 1
    [line] = replies(mail)
    assert "left it as it is" in line and ("may have" in line) is not kept


@pytest.mark.parametrize("change", [{"status": "cancelled"}, {"sequence": 5, "summary": "Match"}])
def test_an_event_gone_or_updated_again_since_closes_it_with_no_line(mail, change):
    start(mail, {1: invite()})
    mail.google.lose_answer = True
    read(mail)
    mail.google.hand_edit("practice1", **change)
    read(mail)
    mail.advance(days=2)
    read(mail)
    assert len(mail.google.wrote()) == 1 and replies(mail) == []


def test_no_clear_answer_for_a_day_is_said_once(mail, monkeypatch):
    start(mail, {1: invite()})
    mail.google.lose_answer = True
    read(mail)
    monkeypatch.setattr(mail.client, "by_ical_uid", lambda *a: None)
    read(mail)
    assert replies(mail) == []
    mail.advance(days=1, minutes=5)
    read(mail)
    read(mail)
    assert len(replies(mail)) == 1 and "may or may not have" in replies(mail)[0]


def test_old_mail_read_again_applies_nothing_twice(mail):
    start(mail, {1: invite("CANCEL")})
    read(mail)
    practice(mail)                                                       # he put it back
    mail.box.validity = "8"                                              # the mailbox is rebuilt: all of it read again
    read(mail)
    read(mail)
    assert event(mail)["status"] == "confirmed" and len(replies(mail)) == 1


def test_two_events_in_one_email_are_both_updated(mail):
    practice(mail, "practice2", "evt-2@club.example")
    first, second = invite().decode(), invite(uid="evt-2@club.example").decode()
    more = second[second.index("BEGIN:VEVENT"):second.index("END:VCALENDAR")]
    start(mail, {1: first.replace("END:VCALENDAR", more + "END:VCALENDAR").encode()})
    read(mail)
    assert event(mail)["sequence"] == event(mail, "practice2")["sequence"] == 2 and len(replies(mail)) == 1


# -- dates from his mail --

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


def ask_move(g):
    """One note of ours, and an email that reschedules it, asked about on its card."""
    rig_mail(g, [msg(1, "Your service appointment")], {"Your service appointment": APPT})
    read(g)
    g.box.messages.append(msg(2, "Appointment rescheduled"))
    g.engine.answers["Appointment rescheduled"] = [{**APPT[0], "date": "2026-11-20", "rescheduled": True}]
    read(g)
    [uid] = g.google.live()
    return uid


def note(g):
    return g.ledger.db.execute("SELECT day FROM mail_dates WHERE state='live'").fetchone()["day"]


@pytest.mark.parametrize("how", ["drop", 408])
def test_a_move_he_tapped_that_landed_with_its_answer_lost_is_told_as_moved(g, monkeypatch, how):
    uid = ask_move(g)
    real = g.google._one

    def lost(method, *a):
        answer = real(method, *a)
        if method != "PATCH":
            return answer
        if how == "drop":
            raise TransportError("timeout")
        return HttpResponse(how, {}, b"{}")
    with monkeypatch.context() as mp:
        mp.setattr(g.google, "_one", lost)
        apply_move(g)
    g.md._read_at = None
    g.md.run(paused=False)
    assert g.google.events[uid]["start"] == {"date": "2026-11-20"} and note(g) == "2026-11-20"
    assert replies(g, "Nothing moved") == [] and len(replies(g, "moved there")) == 1


def test_a_move_of_one_he_changed_himself_says_nothing_moved(g):
    uid = ask_move(g)
    g.google.hand_edit(uid, summary="Car service, mine")
    apply_move(g)
    assert len(replies(g, "Nothing moved")) == 1 and g.google.events[uid]["start"] == {"date": "2026-11-13"}


@pytest.mark.parametrize("status", [401, 403])
def test_a_move_turned_down_waits_holds_up_nothing_else_and_is_said_if_its_day_passes(g, status):
    uid = ask_move(g)
    g.google.fail["PATCH"] = status
    apply_move(g)
    assert replies(g, "Nothing moved") == []
    g.box.messages.append(msg(3, "Bill due"))
    g.engine.answers["Bill due"] = [{"what": "Pay water bill", "date": "2026-11-25", "kind": "deadline"}]
    read(g)
    assert len(g.google.live()) == 2                                     # the bill still landed
    if status == 401:
        g.google.fail.clear()
        g.md.run(paused=False)
        assert g.google.events[uid]["start"] == {"date": "2026-11-20"} and replies(g, "Nothing moved") == []
        return
    g.advance(days=40)
    g.md.run(paused=False)
    g.md.run(paused=False)
    assert len(replies(g, "Nothing moved")) == 1 and "its day passed" in replies(g, "Nothing moved")[0]


def test_a_move_of_a_note_that_is_gone_is_settled_at_once(g):
    uid = ask_move(g)
    del g.google.events[uid]                                             # Google answers 404 for it
    apply_move(g)
    assert len(replies(g, "Nothing moved")) == 1 and g.google.live() == {}


# -- the general note --

@pytest.mark.parametrize("status, state", [(408, "unknown"), (500, "unknown"), (412, "refused")])
def test_a_time_out_or_a_server_error_is_noted_as_unknown(tmp_path, status, state):
    path = str(tmp_path / outward.NAME)
    rec = outward.Record(path)
    assert outward.recorded(rec, "google", "PATCH", "https://cal.example/x", b"{}", lambda: Answer(status)).status == status
    assert [x["state"] for x in lines(path)] == ["pending", state]
    assert outward.Record(path).unsettled() == (state == "unknown")      # and it reads back whole

# -- Family copies ----------------------------------------------------------------------------------------------------

def test_a_new_copy_whose_answer_was_lost_follows_its_event(copy):  # noqa: F811
    copy.icloud.drop_response_next = True
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    assert len(on_family(copy)) == 1
    before = starts(copy)
    for _ in range(2):                                                   # moved: found, then in step
        gmail_read(copy, occ(uid="u1", start=when(copy, 7)))
    assert len(on_family(copy)) == 1 and starts(copy) != before
    for _ in range(3):
        gmail_read(copy)
    assert on_family(copy) == {}


def test_a_new_copy_whose_answer_was_lost_comes_off_when_its_event_is_cancelled_at_once(copy):  # noqa: F811
    copy.icloud.drop_response_next = True
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    for _ in range(3):
        gmail_read(copy)
    assert on_family(copy) == {}


def test_a_copy_left_untracked_by_an_earlier_version_is_followed_again(copy):  # noqa: F811
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    copy.ledger.db.execute("DELETE FROM family_copies")
    before = starts(copy)
    for _ in range(2):
        gmail_read(copy, occ(uid="u1", start=when(copy, 7)))
    assert len(on_family(copy)) == 1 and starts(copy) != before


def test_a_lost_copy_someone_renamed_is_theirs(copy):  # noqa: F811
    copy.icloud.drop_response_next = True
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    [path] = on_family(copy)
    copy.icloud.seed(path, on_family(copy)[path].replace("Sam - PT", "Sam - PT with Lee"))
    for _ in range(3):
        gmail_read(copy, occ(uid="u1", start=when(copy, 7)))
    assert titles(copy) == ["Sam - PT with Lee"]
    assert copy.ledger.db.execute("SELECT state FROM family_copies").fetchone()[0] == "hands_off"


def test_the_second_copy_of_an_event_that_moved_on_is_found_again_after_another_move(copy):  # noqa: F811
    gmail_read(copy, occ(uid="u1", start=when(copy, 1)))
    copy.advance(days=3)
    gmail_read(copy, occ(uid="u1", start=when(copy, -2)))                # over: finished
    copy.icloud.drop_response_next = True
    gmail_read(copy, occ(uid="u1", start=when(copy, 4)))
    for _ in range(3):
        gmail_read(copy, occ(uid="u1", start=when(copy, 6)))
    assert len(on_family(copy)) == 2                                     # the finished one, and one more

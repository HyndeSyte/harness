"""An invitation update with no clear yes from Google: written again only to the very version (etag) it was first sent
for. Anything else is left alone and he is told what his calendar shows, not who did it. Only Google is faked, at the
network edge. All names are invented."""
import json

import pytest

from harness import caldav, family_copy, google_cal, imip, mail_dates, outward
from harness.net import HttpResponse
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_copy import copy, occ, on_family, read as gmail_read, starts, titles, when  # noqa: F401
from test_family_gmail import FakeGoogle, g  # noqa: F401
from test_mail_dates import Box, msg, read, rig_mail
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

CLAIMS = ("Moved", "Took off")
OLD = {"summary": "Practice", "location": "Field 1", "start": {"dateTime": "2026-11-19T16:00:00-06:00"},
       "end": {"dateTime": "2026-11-19T17:00:00-06:00"}, "sequence": 1, "status": "confirmed"}
NEW = {"summary": "Practice", "location": "Field 2", "start": {"dateTime": "2026-11-20T16:00:00-06:00"},
       "end": {"dateTime": "2026-11-20T17:00:00-06:00"}}


def keep(rig, kept):
    with rig.ledger.tx() as db:
        rig.ledger.set_meta(mail_dates.INVITE_RETRY, json.dumps([kept]), db)


def lost(rig, how):
    """The first try, with no clear yes: it landed and the answer was lost, or it never landed."""
    if how == "landed":
        rig.google.lose_answer = True
    else:
        rig.google.fail.update(PATCH=how, DELETE=how)
    read(rig)
    rig.google.fail.clear()
    assert replies(rig) == []


@pytest.mark.parametrize("raw, shows", [
    (invite(), "shows “Practice” on Fri Nov 20 at 5:00 PM, Field 2"), (invite("CANCEL"), "doesn't show it"),
    (invite(day="20261119"), "shows “Practice” on Thu Nov 19 at 5:00 PM, Field 2")])      # the last: only the room
def test_one_that_landed_with_its_answer_lost_is_written_once_and_what_shows_is_said_once(mail, raw, shows):
    start(mail, {1: raw})
    lost(mail, "landed")
    read(mail)
    read(mail)
    assert len(mail.google.wrote()) == 1
    [line] = replies(mail)
    assert shows in line and not any(c in line for c in CLAIMS)


@pytest.mark.parametrize("raw, word", [(invite(), "Moved"), (invite("CANCEL"), "Took off")])
@pytest.mark.parametrize("how", ["drop", 401, 408, 412, 429, 500])
def test_one_that_never_landed_goes_again_to_the_same_version(mail, raw, word, how):
    start(mail, {1: raw})
    for _ in range(2):
        lost(mail, how)
        if how == 429:                         # "slow down": Google may be left alone for a while before the next try
            mail.advance(minutes=5)
    read(mail)
    read(mail)
    assert len(mail.google.wrote()) == 3 and (event(mail)["status"], event(mail)["location"]) in (
        ("cancelled", "Field 1"), ("confirmed", "Field 2"))
    assert len(replies(mail)) == 1 and word in replies(mail)[0]


@pytest.mark.parametrize("raw", [invite(), invite("CANCEL")])
@pytest.mark.parametrize("how", ["landed", "drop", 401, 412])
@pytest.mark.parametrize("since", [
    {"description": "Bring water"}, {"reminders": {"useDefault": False}}, {"summary": "Practice, mine"}, OLD, NEW,
    {**OLD, "attendees": [{"email": "guest@club.example", "responseStatus": "accepted"}]}, {"status": "cancelled"}])
def test_any_other_version_is_never_written_and_only_what_shows_is_said(mail, raw, how, since):
    start(mail, {1: raw})
    lost(mail, how)
    mail.google.hand_edit("practice1", **{"status": "confirmed", **since})
    left = dict(event(mail))
    for _ in range(3):
        read(mail)
    assert event(mail) == left and len(mail.google.wrote()) == 1
    [line] = replies(mail)
    assert not any(c in line for c in CLAIMS)
    assert "doesn't show it now" in line if since.get("status") == "cancelled" and "summary" not in since else \
        f"shows “{left['summary']}” on" in line and "leaving it as it is" in line


@pytest.mark.parametrize("raw", [invite(), invite("CANCEL")])
@pytest.mark.parametrize("organizer", [ORG, "someone@else.example"])
def test_one_kept_by_an_earlier_release_is_never_written(mail, raw, organizer):
    start(mail, {1: raw})
    monkey = mail.client.by_ical_uid
    mail.client.by_ical_uid = lambda *a: None
    read(mail)
    mail.client.by_ical_uid = monkey
    [kept] = json.loads(mail.ledger.get_meta(mail_dates.INVITE_RETRY))
    del kept["sent"]                                                     # it saved nothing about the try
    keep(mail, kept)
    event(mail)["organizer"] = {"email": organizer}
    left = dict(event(mail))
    read(mail)
    read(mail)
    assert event(mail) == left and mail.google.wrote() == []
    assert ["shows “Practice” on Thu Nov 19" in x for x in replies(mail)] == [True] * (organizer == ORG)


@pytest.mark.parametrize("raw", [invite(), invite("CANCEL")])
@pytest.mark.parametrize("other", ["event", "calendar"])
def test_another_event_or_calendar_at_the_same_version_is_never_written(mail, raw, other):
    start(mail, {1: raw})
    lost(mail, 500)
    if other == "event":                                                 # taken off, and put in again
        mail.google.events["practice9"] = {**mail.google.events.pop("practice1"), "id": "practice9"}
    else:
        [kept] = json.loads(mail.ledger.get_meta(mail_dates.INVITE_RETRY))
        keep(mail, {**kept, "sent": {**kept["sent"], "cal": "other@example.com"}})
    left = json.dumps(mail.google.events)
    read(mail)
    read(mail)
    assert json.dumps(mail.google.events) == left and len(mail.google.wrote()) == 1
    assert len(replies(mail)) == 1 and "shows “Practice” on Thu Nov 19" in replies(mail)[0]


@pytest.mark.parametrize("raw", [invite(), invite("CANCEL")])
def test_two_events_after_a_lost_answer_are_both_left_and_neither_is_named(mail, raw):
    start(mail, {1: raw})
    lost(mail, "drop")
    practice(mail, "practice2")
    read(mail)
    read(mail)
    assert len(mail.google.wrote()) == 1 and event(mail)["status"] == event(mail, "practice2")["status"] == "confirmed"
    assert len(replies(mail)) == 1 and "shows more than one event for it now" in replies(mail)[0]


@pytest.mark.parametrize("raw", [invite(), invite("CANCEL")])
def test_one_past_its_day_of_tries_is_only_looked_at(mail, raw):
    start(mail, {1: raw})
    lost(mail, 500)
    mail.advance(days=2)                                                 # Google down, or the App off, all that time
    read(mail)
    read(mail)
    assert len(mail.google.wrote()) == 1 and event(mail)["status"] == "confirmed"
    assert len(replies(mail)) == 1 and "shows “Practice” on Thu Nov 19" in replies(mail)[0]


@pytest.mark.parametrize("earlier, words", [(True, "checked on"), (False, "applied to")])
def test_one_never_known_to_be_sent_isnt_called_unconfirmed(mail, monkeypatch, earlier, words):
    start(mail, {1: invite()})
    monkeypatch.setattr(mail.client, "by_ical_uid", lambda *a: None)
    read(mail)
    if earlier:
        [kept] = json.loads(mail.ledger.get_meta(mail_dates.INVITE_RETRY))
        del kept["sent"]
        keep(mail, kept)
    mail.advance(days=1, minutes=5)
    read(mail)
    assert len(replies(mail)) == 1 and f"couldn't be {words}" in replies(mail)[0]


def test_an_event_with_no_version_is_never_written(mail):
    start(mail, {1: invite("CANCEL")})
    event(mail)["etag"] = ""
    read(mail)
    assert mail.google.wrote() == [] and replies(mail) == []


@pytest.mark.parametrize("start_", [None, {}, {"date": None}, {"dateTime": "soon"}])
def test_an_event_whose_time_cant_be_read_is_still_named(start_):
    assert "shows “Practice”, Field 1 now" in imip.shown({**OLD, "start": start_}, "America/Chicago")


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


@pytest.mark.parametrize("raw", [invite(), invite("CANCEL")])
def test_his_edit_as_the_update_goes_is_never_written_over(mail, monkeypatch, raw):
    start(mail, {1: raw})
    real = mail.google._one

    def race(method, *a):
        if method != "GET":
            mail.google.hand_edit("practice1", summary="Practice, mine")           # so Google answers 412
        return real(method, *a)
    with monkeypatch.context() as mp:
        mp.setattr(mail.google, "_one", race)
        read(mail)
    read(mail)
    read(mail)
    assert event(mail)["summary"] == "Practice, mine" and event(mail)["status"] == "confirmed"
    assert event(mail)["location"] == "Field 1" and len(replies(mail)) == 1 and "“Practice, mine”" in replies(mail)[0]


def test_an_update_from_a_time_to_a_whole_day_lands(mail):
    start(mail, {1: invite().replace(b"DTSTART:20261120T220000Z", b"DTSTART;VALUE=DATE:20261120")
                 .replace(b"DTEND:20261120T230000Z", b"DTEND;VALUE=DATE:20261121")})
    read(mail)
    assert event(mail)["start"] == {"date": "2026-11-20"} and len(replies(mail)) == 1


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
    assert len(replies(mail)) == 1 and "couldn't be confirmed" in replies(mail)[0]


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
    assert event(mail)["sequence"] == event(mail, "practice2")["sequence"] == 2 and len(replies(mail)) == 2


@pytest.mark.parametrize("raw", [invite(), invite("CANCEL")])
@pytest.mark.parametrize("how", [400, 403, 404, 410])
def test_a_clear_refusal_is_settled_at_once_and_said_once(mail, raw, how):              # point 3
    start(mail, {1: raw})
    mail.google.fail.update(PATCH=how, DELETE=how)
    read(mail)
    mail.google.fail.clear()
    mail.advance(days=2)
    read(mail)
    assert len(mail.google.wrote()) == 1 and event(mail)["status"] == "confirmed" and event(mail)["location"] == "Field 1"
    [line] = replies(mail)
    if b"CANCEL" in raw and how in (404, 410):                          # already gone: done, not a refusal
        assert line.endswith("“Practice” was cancelled by its organizer. Your Gmail calendar doesn't show it now.")
    else:
        assert "Google refused the update to “Practice”" in line and "couldn't be" not in line
    assert json.loads(mail.ledger.get_meta(mail_dates.INVITE_RETRY)) == []


@pytest.mark.parametrize("since", ["absent", "", "soon", "2026-11-01T00:00:00", 5])
def test_a_damaged_since_affects_only_its_own_record(mail, since):                     # point 4
    practice(mail, "practice2", "evt-2@club.example")
    start(mail, {1: invite(), 2: invite(uid="evt-2@club.example", mid="m2")})
    monkey = mail.client.by_ical_uid
    mail.client.by_ical_uid = lambda *a: None
    read(mail)
    mail.client.by_ical_uid = monkey
    first, second = json.loads(mail.ledger.get_meta(mail_dates.INVITE_RETRY))
    if since == "absent":
        del first["since"]
    else:
        first["since"] = since
    with mail.ledger.tx() as db:
        mail.ledger.set_meta(mail_dates.INVITE_RETRY, json.dumps([first, second]), db)
    read(mail)
    assert event(mail)["sequence"] == event(mail, "practice2")["sequence"] == 2
    lines_ = replies(mail)
    assert len(lines_) == 2 and all("Moved" in x for x in lines_) and sum("from older mail" in x for x in lines_) == 1


def test_the_give_up_line_follows_what_the_record_says_after_the_try(mail, monkeypatch):    # point 5
    start(mail, {1: invite()})
    monkey = mail.client.by_ical_uid
    mail.client.by_ical_uid = lambda *a: None
    read(mail)
    mail.client.by_ical_uid = monkey
    mail.advance(days=1, minutes=5)
    mail.google.lose_answer = True                                       # its first write, late, with no clear yes
    read(mail)
    [line] = replies(mail)
    assert "couldn't be confirmed on" in line


@pytest.mark.parametrize("newer", ["by Google", "in the same read", "late, in the same read"])
def test_an_older_update_after_a_newer_one_went_is_settled_quietly(mail, newer):       # point 5
    start(mail, {1: invite()})
    lost(mail, "landed")                                                 # SEQUENCE 2: it landed, its answer lost
    if newer == "by Google":
        mail.google.hand_edit("practice1", sequence=3, location="Field 3")
    else:
        if newer.startswith("late"):
            mail.advance(days=2)
        start(mail, {1: invite(), 2: invite(seq=3, place="Field 3", mid="m2")})
    read(mail)
    read(mail)
    assert event(mail)["location"] == "Field 3" and event(mail)["sequence"] == 3
    assert all("shows" not in x and "puts" not in x and "couldn't" not in x for x in replies(mail))
    assert len(replies(mail)) == (newer != "by Google")


def test_a_first_write_that_comes_late_says_how_old_the_mail_is(mail):                 # point 5
    start(mail, {1: invite()})
    monkey = mail.client.by_ical_uid
    mail.client.by_ical_uid = lambda *a: None
    read(mail)
    mail.client.by_ical_uid = monkey
    mail.advance(days=2, minutes=5)
    read(mail)
    [line] = replies(mail)
    assert "Moved" in line and "from mail 2 days ago." in line


@pytest.mark.parametrize("at", ["before", "after"])
def test_a_stop_after_one_settled_never_brings_it_back(mail, monkeypatch, at):        # point 6, round 2: 1
    practice(mail, "practice2", "evt-2@club.example")
    start(mail, {1: invite(), 2: invite(uid="evt-2@club.example", mid="m2")})
    real = mail.client.change

    def stop(address, uid, *a):
        if uid == "practice2":
            if at == "after":                                            # its write lands, then the stop
                real(address, uid, *a)
            raise SystemExit
        return real(address, uid, *a)
    with monkeypatch.context() as mp:
        mp.setattr(mail.client, "change", stop)
        with pytest.raises(SystemExit):
            read(mail)
    start(mail, {1: invite(), 2: invite(uid="evt-2@club.example", mid="m2")})
    read(mail)
    read(mail)
    assert event(mail)["location"] == event(mail, "practice2")["location"] == "Field 2"
    assert mail.google.wrote() == ["PATCH", "PATCH"]
    first, second = replies(mail)                                       # one each, in order: none lost, none twice
    assert first.endswith("Moved “Practice” on your Gmail calendar to Fri Nov 20 at 5:00 PM: its organizer updated "
                          "the invitation.")
    assert ("Moved" in second and "shows" not in second) if at == "before" else \
        ("Moved" not in second and "shows “Practice” on Fri Nov 20 at 5:00 PM, Field 2 now" in second)
    outcomes = [r["kind"] for r in mail.ledger.db.execute("SELECT kind FROM events WHERE kind LIKE 'imip_%'")]
    assert outcomes == ["imip_done", "imip_done" if at == "before" else "imip_shown"]
    assert json.loads(mail.ledger.get_meta(mail_dates.INVITE_RETRY)) == []


@pytest.mark.parametrize("older", [invite(), invite("CANCEL")])
def test_an_older_one_waits_while_a_newer_write_is_unsettled(mail, monkeypatch, older):   # round 2: 2
    newer = invite(seq=3, place="Field 3", mid="m2")
    start(mail, {1: older, 2: newer})
    real = mail.google._one

    def once(method, *a):                                                # only the newer one's first PATCH: a 500
        if method == "PATCH" and mail.google.wrote() == ["PATCH"]:
            return HttpResponse(500, {}, b"{}")
        return real(method, *a)
    with monkeypatch.context() as mp:
        mp.setattr(mail.google, "_one", once)
        read(mail)
    assert mail.google.wrote() == ["PATCH"] and event(mail)["status"] == "confirmed" and replies(mail) == []
    read(mail)
    read(mail)
    assert mail.google.wrote() == ["PATCH", "PATCH"]
    assert (event(mail)["location"], event(mail)["sequence"], event(mail)["status"]) == ("Field 3", 3, "confirmed")
    [line] = replies(mail)
    assert "Moved" in line and "shows" not in line


def test_a_newer_cancel_that_went_silences_an_older_pending_update(mail):              # round 2: 2
    start(mail, {1: invite()})
    lost(mail, "drop")                                                   # SEQUENCE 2 sent, never landed
    start(mail, {1: invite(), 2: invite("CANCEL", seq=3, mid="m2")})
    read(mail)
    read(mail)
    assert mail.google.wrote() == ["PATCH", "DELETE"] and event(mail)["status"] == "cancelled"
    [line] = replies(mail)
    assert line.endswith("Took off “Practice” from your Gmail calendar: its organizer cancelled it.")
    assert json.loads(mail.ledger.get_meta(mail_dates.INVITE_RETRY)) == []


# -- the general note --

@pytest.mark.parametrize("kind", ["google", "caldav"])
@pytest.mark.parametrize("status, state", [(408, "unknown"), (500, "unknown"), (503, "unknown"), (412, "refused")])
def test_a_time_out_or_a_server_error_is_noted_as_unknown(tmp_path, kind, status, state):    # point 2
    path = str(tmp_path / outward.NAME)
    rec = outward.Record(path)
    assert outward.recorded(rec, kind, "PATCH", "https://cal.example/x", b"{}", lambda: Answer(status)).status == status
    assert [(x["state"], x.get("ref"), x.get("status")) for x in lines(path)] == [
        ("pending", None, None), (state, None, status) if state == "unknown" else (state, status, None)]
    again = outward.Record(path)
    assert again.unsettled() == (state == "unknown") and again.malformed == 0      # and it reads back whole
    assert all(old_whole(x) for x in lines(path))                                  # and by 0.29.0 and 0.29.1


def old_whole(line):
    """The rule 0.29.0 and 0.29.1 read a line by (outward._whole there), word for word."""
    if type(line) is not dict or type(line.get("f")) is not int or line["f"] != outward.FORMAT:
        return False
    at, ref, state = line.get("at"), line.get("ref"), line.get("state")
    if type(at) not in (int, float) or not 0 <= at <= outward.MAX_AT or type(line.get("key")) is not str \
            or not line["key"]:
        return False
    if line.get("kind") not in outward.KINDS or state not in outward.STATES:
        return False
    if line["kind"] == "message":
        return outward.message_id(ref) if state == "done" else ref is None
    return (type(ref) is int and 100 <= ref <= 599) if state in ("done", "refused") else ref is None


@pytest.mark.parametrize("status", [408, 500])
def test_only_a_write_method_is_noted_unknown(tmp_path, status):                       # round 2: 4
    path = str(tmp_path / outward.NAME)
    rec = outward.Record(path)
    outward.recorded(rec, "google", "GET", "https://cal.example/x", b"", lambda: Answer(status))
    assert not (tmp_path / outward.NAME).exists()                                  # a read is never noted
    outward.recorded(rec, "caldav", "MKCALENDAR", "https://cal.example/x", b"", lambda: Answer(status))
    assert [x["state"] for x in lines(path)] == ["pending", "refused"]


@pytest.mark.parametrize("line, whole", [
    ({"state": "unknown", "status": 503}, True), ({"state": "unknown"}, True),
    ({"state": "unknown", "ref": 503}, False), ({"state": "unknown", "status": 99}, False),
    ({"state": "refused", "ref": 404, "status": 503}, False), ({"state": "unknown", "status": True}, False)])
def test_an_unknown_line_keeps_its_status_where_older_versions_dont_look(tmp_path, line, whole):  # round 2: 5
    line = {"f": 1, "at": 1, "key": "google-patch-x", "kind": "google", **line}
    assert outward._whole(line) is whole
    if line.get("status") == 503 and "ref" not in line:
        assert old_whole(line)


@pytest.mark.parametrize("status", [408, 500])
def test_only_a_calendar_write_is_noted_unknown_on_a_time_out(tmp_path, monkeypatch, status):  # point 2
    path = str(tmp_path / outward.NAME)
    rec = outward.Record(path)
    monkeypatch.setattr(outward, "KINDS", outward.KINDS + ("other",))
    outward.recorded(rec, "other", "PATCH", "https://x.example/x", b"{}", lambda: Answer(status))
    assert [x["state"] for x in lines(path)] == ["pending", "refused"]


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


def test_a_copy_left_untracked_by_an_earlier_version_is_followed_again(copy):  # noqa: F811
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    copy.ledger.db.execute("DELETE FROM family_copies")
    before = starts(copy)
    for day in (5, 7):
        gmail_read(copy, occ(uid="u1", start=when(copy, day)))
    assert len(on_family(copy)) == 1 and starts(copy) != before


def test_a_copy_with_no_row_at_another_time_is_left_and_named(copy):  # noqa: F811
    """Someone moved it on Family by hand, or Gmail moved: nothing here can tell, so it is never written over."""
    gmail_read(copy, occ(uid="u1", start=when(copy, 7)))
    copy.ledger.db.execute("DELETE FROM family_copies")
    before = starts(copy)
    for _ in range(3):
        gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    assert starts(copy) == before and "its time doesn't match Gmail" in copy.copy.digest_line()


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


@pytest.mark.parametrize("status", [401, 403, 409, 412])
def test_a_new_copy_refused_outright_is_not_taken_for_one_that_landed(copy, status):  # noqa: F811
    copy.icloud.force_status = status
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    assert on_family(copy) == {}
    for _ in range(3):                                                   # its event moved meanwhile: written as it is now
        gmail_read(copy, occ(uid="u1", start=when(copy, 7)))
    assert len(on_family(copy)) == 1
    [row] = copy.ledger.db.execute("SELECT state, start FROM family_copies").fetchall()
    assert row["state"] == "live" and row["start"].startswith(f"{when(copy, 7):%Y-%m-%d}")
    assert copy.ledger.db.execute("SELECT COUNT(*) FROM events WHERE kind='family_copy_added'").fetchone()[0] == 1


@pytest.mark.parametrize("row", ["lost", "none"])
def test_an_event_at_a_copys_id_without_our_mark_is_someone_elses(copy, row):  # noqa: F811
    copy.icloud.drop_response_next = True
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    [path] = on_family(copy)
    copy.icloud.seed(path, on_family(copy)[path].replace(f"{caldav.MARKER}:1\r\n", ""))
    if row == "none":
        copy.ledger.db.execute("DELETE FROM family_copies")
    left = on_family(copy)
    for day in (5, 7, 7):
        gmail_read(copy, occ(uid="u1", start=when(copy, day)))
    for _ in range(3):
        gmail_read(copy)
    assert on_family(copy) == left
    assert copy.ledger.db.execute("SELECT state FROM family_copies").fetchone()[0] == "hands_off"


@pytest.mark.parametrize("marked", [True, False])
def test_a_lost_copy_a_calendar_change_holds_is_neither_changed_nor_logged(copy, marked):  # noqa: F811
    copy.icloud.drop_response_next = True
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    if not marked:
        [path] = on_family(copy)
        copy.icloud.seed(path, on_family(copy)[path].replace(f"{caldav.MARKER}:1\r\n", ""))
    logged = "SELECT COUNT(*) FROM events WHERE kind IN ('family_copy_added','family_copy_left_alone')"
    key = copy.ledger.db.execute("SELECT key FROM family_copies").fetchone()[0]
    with copy.ledger.tx() as db:
        family_copy.mark_inflight(copy.ledger, key, "a-change", db)
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    assert copy.ledger.db.execute("SELECT state FROM family_copies").fetchone()[0] == "lost"
    assert copy.ledger.db.execute(logged).fetchone()[0] == 0
    family_copy.clear_inflight(copy.ledger, key)
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    assert copy.ledger.db.execute("SELECT state FROM family_copies").fetchone()[0] == ("live" if marked else "hands_off")
    assert copy.ledger.db.execute(logged).fetchone()[0] == 1


def test_his_copy_stays_on_record_when_ours_cant_take_its_place(copy, monkeypatch):  # noqa: F811
    """Review fix: his copy taken over as Gmail moves, and the write of ours answered "changed": the record is his
    copy again, as it was read, and it is left alone and named."""
    from test_family_copy import seed
    seed(copy, "Sam - PT", when(copy, 5))
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    cols = "uid, href, hand, seen, start, end"
    before = tuple(copy.ledger.db.execute(f"SELECT {cols} FROM family_copies").fetchone())
    assert before[2] == 1
    monkeypatch.setattr(copy.fa.client, "put_copy", lambda *a, **k: caldav.Outcome("changed", 412))
    gmail_read(copy, occ(uid="u1", start=when(copy, 7)))
    assert tuple(copy.ledger.db.execute(f"SELECT {cols} FROM family_copies").fetchone()) == before
    assert copy.ledger.db.execute("SELECT state FROM family_copies").fetchone()[0] == "hands_off"


def test_a_copy_found_by_its_id_of_a_kind_no_longer_copied_is_only_named(copy):  # noqa: F811
    """Review fix: a kind that stopped is checked before a copy found by its own id is followed again."""
    copy.icloud.drop_response_next = True
    gmail_read(copy, occ(uid="u1", start=when(copy, 5)))
    before = starts(copy)
    with copy.ledger.tx() as db:
        db.execute("DELETE FROM family_copies")
        for n in range(family_copy.STOP_AFTER_REMOVED):
            db.execute("INSERT INTO family_copies(key, uid, href, hand, seen, word, title, start, end, state, missing,"
                       " created_at, updated_at) VALUES(?, ?, '', 0, '', 'PT', 'Sam - PT', '2026-10-01T09:00:00',"
                       " '2026-10-01T10:00:00', 'removed', 0, '2026-10-01', '2026-10-01')", (f"gone{n}", f"g{n}"))
    for _ in range(3):
        gmail_read(copy, occ(uid="u1", start=when(copy, 7)))
    assert starts(copy) == before and copy.icloud.methods().count("PUT") == 1
    assert copy.ledger.db.execute("SELECT state FROM family_copies WHERE state<>'removed'").fetchone()[0] == "hands_off"
    assert "its kind isn't copied any more" in copy.copy.digest_line()

"""0.28.0: a calendar change he asks Cain for just happens.

Cain builds the change from his words and hands it over built; Harness checks it against his own message, finds the
event and makes it, and the answer says "Done" with what changed: no card, no button. A card comes only for a choice
that is his alone (an event like it already in the slot, or a reach past the day he named that his words didn't
make), one per message, and its tap acts at once. Undo is by his words. Mail that would change his plan is one card
with Apply and Leave it, except an invitation update from the event's own organizer. All names invented.
"""
from datetime import datetime

import pytest

from harness import calendar_change, imip
from harness.calendar_change import scope_guard, standing_phrase
from fakes import result
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import (GMAIL, NY, TZ, Morning, at, change,  # noqa: F401
                                 nothing_he_shouldnt_see, plain_prompt)  # noqa: F401  (autouse)


pytestmark = pytest.mark.cain_builds


@pytest.fixture
def m(ledger, tmp_path, clock):
    return Morning(ledger, tmp_path, clock)


def built(*changes):
    return {"changes": [dict(c, every="", kind="") for c in changes]}


def asks(m, text, *changes):
    """He says it to Cain; Cain builds the change and hands it over with his message."""
    mid = m.he_says(text)
    return m.handover(paired=OWNER, message=mid, change=built(*changes))


def gmail_titled(m, title):
    return [e for e in m.gmail.events.values() if e.get("summary") == title and e.get("status") != "cancelled"]


DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())


# -- 1. a clear request: done, said, no card ---------------------------------------------------------------------

def test_a_clear_add_just_happens_with_no_card_and_no_button(m):
    out = asks(m, "add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "executed", out
    assert out["said"].startswith("Done. Added Dentist"), out
    assert out["buttons"] == []                                        # nothing for him to tap
    assert len(gmail_titled(m, "Dentist")) == 1
    m.c.outbox.flush()
    assert m.labels() == []                                            # no Approve, no Undo, no card at all
    assert not m.claude.calls                                          # no model read his message for it
    nothing_he_shouldnt_see(m, out)


def test_a_clear_move_just_happens(m):
    out = asks(m, "PT moved to 11:30 today", change("gmail", "move", "PT", start=at(11, 30).isoformat(),
                                                    end=at(12, 30).isoformat()))
    assert out["status"] == "executed" and out["buttons"] == [], out
    assert m.gmail_times("pt20261111") == ("11:30", "12:30")


def test_undo_by_his_words_puts_it_back(m):
    asks(m, "add the dentist 3 to 4 today", DENTIST)
    assert len(gmail_titled(m, "Dentist")) == 1
    out = m.undo()
    assert out["status"] == "undone", out
    assert out["said"].startswith("Undoing") or "Undone" in out["said"], out
    assert gmail_titled(m, "Dentist") == []
    m.c.outbox.flush()
    assert m.labels() == []
    again = m.undo()
    assert again["status"] in ("nothing", "refused"), again       # nothing left to undo: said, nothing done
    assert "nothing was undone" in again["said"]


def test_undo_by_message_names_the_change_from_that_message(m):
    first = m.he_says("add the dentist 3 to 4 today")
    m.handover(paired=OWNER, message=first, change=built(DENTIST))
    asks(m, "add the vet 5 to 6 today", change("gmail", "add", "Vet", dates="", start=at(17).isoformat(),
                                               end=at(18).isoformat()))
    out = m.undo(first)
    assert out["status"] == "undone", out
    assert gmail_titled(m, "Dentist") == [] and len(gmail_titled(m, "Vet")) == 1


def test_a_change_that_doesnt_fit_is_refused_in_words(m):
    mid = m.he_says("add the dentist")
    out = m.handover(paired=OWNER, message=mid, change={"changes": [{"calendar": "gmail", "op": "fly"}]})
    assert out["status"] == "refused" and "Nothing changed" in out["said"], out
    assert gmail_titled(m, "Dentist") == []


# -- 2. a card only for his own choice -----------------------------------------------------------------------------

def test_an_event_like_it_already_there_is_one_card_with_add_anyway_and_leave_it(m):
    m.gmail.events["dentist-own"] = {"id": "dentist-own", "summary": "Dentist appointment", "status": "confirmed",
                                     "etag": '"5"', "start": {"dateTime": at(15).isoformat(), "timeZone": TZ},
                                     "end": {"dateTime": at(16).isoformat(), "timeZone": TZ}}
    out = asks(m, "add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "waiting for his tap", out
    assert len(out["buttons"]) == 1
    m.c.outbox.flush()
    assert sorted(m.labels()) == ["Add anyway", "Leave it", "Stop"]            # Stop sits on every card
    assert gmail_titled(m, "Dentist") == []
    tapped = m.tap("Add anyway")
    assert tapped["status"] == "ok"
    for _ in range(3):
        m.c.tick()
    m.c.outbox.flush()
    assert len(gmail_titled(m, "Dentist")) == 1
    assert "Approve" not in m.labels() and "Undo" not in m.labels()   # no second card after his tap


def test_the_very_same_event_adds_nothing_and_says_so_with_no_button(m):
    asks(m, "add the dentist 3 to 4 today", DENTIST)
    out = asks(m, "add the dentist 3 to 4 today", DENTIST)
    assert "Already there" in out["said"] and "Add anyway" not in out["said"], out
    assert out["buttons"] == []
    assert len(gmail_titled(m, "Dentist")) == 1


# -- 3. "every week" has to be in his words ----------------------------------------------------------------------

SWIM = {"calendar": "gmail", "op": "add_series", "title": "Swim", "dates": "",
        "start": at(17, day=17).isoformat(), "end": at(18, day=17).isoformat(), "days": "TU", "until": "",
        "location": "", "every": "1", "kind": ""}


def test_off_the_hook_tuesday_is_never_every_tuesday():
    assert standing_phrase("I'm off the hook Tuesday") == ""
    run, decide, notes = scope_guard([dict(SWIM)], "I'm off the hook Tuesday")
    assert decide == [] and [c["op"] for c in run] == ["add"] and run[0]["days"] == "" and run[0]["until"] == ""
    assert notes and "first day" in notes[0]
    ended = {**SWIM, "op": "end_series", "dates": "2026-11-17", "start": "", "end": "", "days": "", "every": ""}
    run, decide, notes = scope_guard([ended], "I'm off the hook Tuesday")
    assert [c["op"] for c in run] == ["remove"] and run[0]["dates"] == "2026-11-17"


@pytest.mark.parametrize("words", ["Swim every Tuesday at 5", "swim weekly on Tuesdays", "Swim Tuesdays from now on",
                                   "swim: cancel the whole series", "I'm no longer doing swim",
                                   "swim each week, going forward", "all future swims are off"])
def test_a_standing_phrase_in_his_words_lets_it_reach_past_the_day(words):
    run, decide, notes = scope_guard([dict(SWIM)], words)
    assert run == [SWIM] and decide == [] and notes == []


@pytest.mark.parametrize("words", ["not every Tuesday, just this one", "I'm not doing swim every week"])
def test_a_negated_standing_phrase_doesnt_count(words):
    run, _, notes = scope_guard([dict(SWIM)], words)
    assert run[0]["op"] == "add" and notes


def test_a_series_without_his_words_adds_its_first_day_and_says_so(m):
    out = asks(m, "Swim Tuesday at 5", SWIM)
    assert out["status"] == "executed", out
    assert "Only the first day of Swim" in out["said"], out
    [swim] = gmail_titled(m, "Swim")
    assert not swim.get("recurrence")
    assert out["buttons"] == []


def test_a_standing_rule_without_his_words_is_one_apply_or_leave_it_card(m):
    rule = {"calendar": "family", "op": "rule", "title": "Pat dentist", "dates": "", "start": "", "end": "",
            "days": "", "until": "", "location": "", "every": "", "kind": "kids"}
    mid = m.he_says("Pat dentist means I have the kids")
    out = m.handover(paired=OWNER, message=mid, change={"changes": [rule]})
    assert out["status"] == "waiting for his tap", out
    m.c.outbox.flush()
    assert sorted(m.labels()) == ["Apply", "Leave it", "Stop"]


# -- 4. the model never builds a calendar change behind Cain ---------------------------------------------------------

def test_a_change_the_model_proposes_behind_cain_is_never_made(m, monkeypatch):
    monkeypatch.setattr(m, "_built_by_cain", lambda h: None)          # Cain handed it over without building it
    out = m.tells("add the dentist 3 to 4 today",
                  result({"type": "proposal", "effect_type": "calendar_change", "params": built(DENTIST),
                          "summary": "x"}))
    assert out["status"] != "executed", out
    assert gmail_titled(m, "Dentist") == []
    assert not m.ledger.db.execute("SELECT 1 FROM meta WHERE key LIKE ?", (calendar_change.ASKED + "%",)).fetchone()


# -- 5. invitation updates in his mail ------------------------------------------------------------------------------

ORG = "coach@club.example"


def gmail_vouches(frm):
    """Gmail's own verdict on an email from frm, aligned with its domain (imip._authentic)."""
    domain = frm.rpartition("@")[2]
    return (f"Authentication-Results: mx.google.com; dkim=pass header.i=@{domain} header.s=s1; "
            f"dmarc=pass (p=NONE sp=NONE dis=NONE) header.from={domain}\r\n")


def invite_mail(method="REQUEST", seq=2, frm=ORG, organizer=ORG, uid="evt-1@club.example", extra="",
                mid="<m1@club.example>", vouched=True):
    ics = "\r\n".join(["BEGIN:VCALENDAR", "VERSION:2.0", f"METHOD:{method}", "BEGIN:VEVENT", f"UID:{uid}",
                       f"SEQUENCE:{seq}", f"ORGANIZER;CN=Coach:mailto:{organizer}",
                       "DTSTART;TZID=America/New_York:20261120T170000",
                       "DTEND;TZID=America/New_York:20261120T180000", "SUMMARY:Practice", extra or "LOCATION:Field 2",
                       "END:VEVENT", "END:VCALENDAR", ""])
    return ((gmail_vouches(frm) if vouched else "") + f"From: Coach <{frm}>\r\nTo: {GMAIL}\r\nSubject: Updated invitation\r\nMessage-ID: {mid}\r\n"
            "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=XX\r\n\r\n--XX\r\n"
            "Content-Type: text/plain\r\n\r\nUpdated.\r\n--XX\r\nContent-Type: text/calendar; method=REQUEST; "
            f"charset=utf-8\r\n\r\n{ics}\r\n--XX--\r\n").encode()


class Outcome:
    def __init__(self, kind):
        self.kind = kind


class Google:
    def __init__(self, event):
        self.events = {event["id"]: event}
        self.calls = []

    def by_ical_uid(self, address, uid):
        return [e for e in self.events.values() if e["iCalUID"] == uid]

    def change(self, address, eid, fields, etag):
        self.calls.append(("change", eid, fields))
        self.events[eid].update(fields)
        return Outcome("ok")

    def drop(self, address, eid, etag):
        self.calls.append(("drop", eid))
        self.events[eid]["status"] = "cancelled"
        return Outcome("ok")


def practice(organizer=ORG, seq=1, **kw):
    return {"id": "abc", "iCalUID": "evt-1@club.example", "summary": "Practice", "status": "confirmed",
            "sequence": seq, "organizer": {"email": organizer}, "etag": '"1"',
            "start": {"dateTime": "2026-11-19T17:00:00-05:00"}, "end": {"dateTime": "2026-11-19T18:00:00-05:00"},
            **kw}


def apply(raw, event):
    g = Google(event)
    frm, _, authenticated = imip.sender(raw)
    [inv] = imip.invites(raw, TZ)
    return imip.apply(g, GMAIL, inv, frm, TZ, authenticated), g


def test_an_update_from_the_organizer_moves_the_event_with_no_card():
    (outcome, words), g = apply(invite_mail(), practice())
    assert outcome == "done" and "Practice" in words and "Fri Nov 20 at 5:00 PM" in words and "—" not in words
    ev = g.events["abc"]
    assert datetime.fromisoformat(ev["start"]["dateTime"]) == datetime(2026, 11, 20, 17, tzinfo=NY)
    assert ev["location"] == "Field 2" and ev["sequence"] == 2


def test_a_cancel_from_the_organizer_takes_it_off():
    (outcome, _), g = apply(invite_mail(method="CANCEL"), practice())
    assert outcome == "done" and g.events["abc"]["status"] == "cancelled"


@pytest.mark.parametrize("raw,event", [
    (invite_mail(frm="someone@club.example"), practice()),                         # not the organizer
    (invite_mail(frm="coach@club.example.evil"), practice()),                      # never by domain
    (invite_mail(organizer="other@club.example"), practice()),                     # names another organizer
    (invite_mail(), practice(organizer="other@club.example")),                     # his event has another one
    (invite_mail(seq=1), practice(seq=1)),                                         # not newer
    (invite_mail(), practice(recurringEventId="series")),                          # one day of a series
    (invite_mail(vouched=False), practice()),                                      # Gmail doesn't vouch for it
])
def test_anything_else_changes_nothing(raw, event):
    (outcome, words), g = apply(raw, event)
    assert outcome == "skipped" and words == "" and g.calls == []


def test_a_reply_or_a_day_of_a_series_is_never_read_as_an_update():
    assert imip.invites(invite_mail(method="REPLY"), TZ) == []
    assert imip.invites(invite_mail(extra="RECURRENCE-ID:20261120T170000"), TZ) == []
    assert imip.invites(invite_mail(extra="RRULE:FREQ=WEEKLY"), TZ) == []


def test_an_event_not_on_his_calendar_is_left_alone():
    g = Google(practice())
    g.events = {}
    [inv] = imip.invites(invite_mail(), TZ)
    assert imip.apply(g, GMAIL, inv, ORG, TZ, True) == ("skipped", "")


def test_mail_applies_each_email_once_and_says_it_in_a_line(ledger):
    from harness.mail_dates import MailDates

    class Md(MailDates):
        def __init__(self, ledger, google):
            self.ledger, self.google, self.tz, self.chat_id = ledger, google, TZ, 7
            self.address, self.writes_on = (lambda: GMAIL), (lambda: True)

    g = Google(practice())
    g.configured = lambda: True
    md = Md(ledger, g)
    raw = invite_mail()
    [inv] = imip.invites(raw, TZ)
    key = imip.seen_key("<m1@club.example>", raw)
    frm, _, authenticated = imip.sender(raw)
    assert frm == ORG and authenticated
    md._apply_invites([(key, frm, inv, authenticated)])
    md._apply_invites([(key, frm, inv, authenticated)])                                 # the same email read again
    assert [c[0] for c in g.calls] == ["change"]
    said = [r["text"] for r in ledger.db.execute("SELECT text FROM outbox WHERE kind='reply'")]
    assert len(said) == 1 and "From an invitation update in your mail" in said[0]
    assert not ledger.db.execute("SELECT 1 FROM outbox WHERE buttons_json IS NOT NULL AND buttons_json<>''"
                                 " AND buttons_json<>'null' AND buttons_json<>'[]'").fetchone()

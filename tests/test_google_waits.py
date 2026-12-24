"""Google's "slow down" (429) on an invitation update: the wait holds the write back, never drops it and never sends it
twice. And what he taps is asked of Google now, never answered from its last no. All names are invented."""
import pytest

from harness import google_cal
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import GMAIL, g  # noqa: F401
from test_lost_answers import event, invite, lost, mail, practice, read, replies, start  # noqa: F401
from test_handover_round7 import _declined_add_lands, dentists, m  # noqa: F401
from test_google_refusals import GONE_OFF


def test_invitation_updates_wait_out_a_429_and_go_once_or_are_told(mail):  # noqa: F811
    """Two updates in one read. The first gets the 429; the second is held with it, and he edits that event in the
    wait. The second is left as he made it, and he is told so; the first goes once, after the wait. One line each."""
    practice(mail, "practice2", "evt-2@club.example")
    start(mail, {1: invite(), 2: invite(uid="evt-2@club.example", mid="m2")})
    lost(mail, 429)
    assert mail.google.wrote() == ["PATCH"]
    mail.google.hand_edit("practice2", summary="Practice, mine")
    for _ in range(3):
        read(mail)                                         # still in the wait, though Google would take it now
    assert mail.google.wrote() == ["PATCH"] and event(mail)["location"] == "Field 1"
    [left] = replies(mail)
    assert "“Practice, mine”" in left and "leaving it as it is" in left
    mail.advance(minutes=5)
    for _ in range(3):
        read(mail)
    assert mail.google.wrote() == ["PATCH", "PATCH"]
    assert event(mail)["location"] == "Field 2" and event(mail, "practice2")["location"] == "Field 1"
    assert len(replies(mail)) == 2 and "Moved “Practice”" in replies(mail)[1]


def google_says(rig, no):
    """Google answers every write with `no`; None: as usual."""
    real = type(rig.google).request
    rig.google.request = lambda method, url, **kw: no if no and method in ("PATCH", "DELETE") else real(
        rig.google, method, url, **kw)


def held_off(rig):
    """Access was turned off, a write to a block and one to his own event found out, and it's on again."""
    google_says(rig, GONE_OFF)
    for uid in (google_cal.event_id("another"), "his-own"):
        rig.client.drop(GMAIL, uid, None)
    google_says(rig, None)


@pytest.mark.parametrize("raw, word", [(invite(), "Moved"), (invite("CANCEL"), "Took off")])
def test_an_invitation_update_held_since_access_was_off_goes_once_it_is_on(mail, raw, word):  # noqa: F811
    """Nothing was sent for this one, so it's no refusal of it."""
    start(mail, {1: raw})
    held_off(mail)
    read(mail)
    assert mail.google.wrote() == [] and replies(mail) == []
    mail.advance(minutes=5)
    read(mail)
    [line] = replies(mail)
    assert len(mail.google.wrote()) == 1 and line.count(word) == 1


@pytest.mark.parametrize("raw, word", [(invite(), "Moved"), (invite("CANCEL"), "Took off")])
def test_an_invitation_update_first_tried_while_access_is_off_goes_once_it_is_on(mail, raw, word):  # noqa: F811
    """Google's no is about the whole calendar, not this update: it's kept, and nothing is said of it."""
    start(mail, {1: raw})
    google_says(mail, GONE_OFF)
    for _ in range(3):
        read(mail)
        mail.advance(minutes=30)
    assert mail.google.wrote() == [] and replies(mail) == []
    google_says(mail, None)
    read(mail)
    read(mail)
    [line] = replies(mail)
    assert len(mail.google.wrote()) == 1 and line.count(word) == 1


def test_a_tap_reads_the_calendar_again(m, monkeypatch):  # noqa: F811
    asked = []
    monkeypatch.setattr(m.gmail, "ask_again", lambda *a: asked.append(1))
    assert m.c._tap_effect({"effect": "undo", "steps": []}) and len(asked) == 1


def test_an_add_landing_late_after_his_decline_comes_off_though_reads_waited(m, monkeypatch):  # noqa: F811
    """Read from the old refusal, it was told as changed since and left on."""
    look, held = m.gmail.look, []
    monkeypatch.setattr(m.gmail, "look", lambda *a: ("unknown", None) if held else look(*a))
    monkeypatch.setattr(m.gmail, "ask_again", lambda *a: held.clear())
    _declined_add_lands(m, monkeypatch, lambda: held.append(1))
    [said] = [t for t in m.seen() if t.startswith("Applied despite your Decline")]
    assert not dentists(m) and "it's off your calendar now" in said

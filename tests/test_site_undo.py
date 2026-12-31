"""Undo of a calendar change typed on his site (site_change.py, the kind "undo"): his signed tap on one finished change,
once, or none where all of it can't be shown to go back. Cain's link, Discord, his calendar and his device are fakes. All
names, keys and ids are invented."""
import json

import pytest

from harness import caldav, choices, site_change, site_taps
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_handover_round6 import HAIRCUT, MOVE_HAIRCUT, correct_haircut, seed_haircut
from test_handover_round17_taps import restart
from test_plain_commands import PT_ID
from test_site_change import DENTIST, LUNCH, PT, at, change, nonce_of, s  # noqa: F401  (s: the fixture)
from test_site_end import done, ends, later, start
from test_site_press import SITE_ID, site_press
from test_site_words import Device

pytestmark = pytest.mark.cain_builds


def undo(s, id, **kw):
    site = kw.pop("site", None) or next(site for _, site in reversed(ends(s, id)) if site)
    return s.hands(s.tap(kind="undo", id=site["id"], answer="undo", strings=site["strings"], **kw))


def writes(s, monkeypatch):
    """Every write to the calendar from here on."""
    out = []
    for name in ("change", "drop", "insert"):
        real = getattr(s.m.gmail, name)
        monkeypatch.setattr(s.m.gmail, name, lambda *a, _r=real, _n=name, **kw: (out.append(_n), _r(*a, **kw))[1])
    ask = s.m.icloud.request
    monkeypatch.setattr(s.m.icloud, "request", lambda method, *a, **kw: (
        out.append("family") if method in ("PUT", "DELETE") else None, ask(method, *a, **kw))[1])
    return out


def test_the_outcome_reaches_his_site_with_undo_and_his_signed_tap_puts_it_back_once(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, MOVE_HAIRCUT)
    assert start(s) == "10:30"
    (text, site), = ends(s, id)
    assert text.startswith("Done.") and "Haircut" in text
    assert (site["kind"], site["answers"]) == ("undo", ["undo"])
    # What he signs: what Undo comes to, first; the receipt, the change to the letter and when he said yes.
    assert site["strings"][0] == 'Put "Haircut" back to Wednesday, Nov 11, 10:00 to 10:30 AM. Gmail calendar.', site
    assert text in "\n".join(site["strings"]) and "changed since, all of it is left as it is." in site["strings"][-2]
    assert ('The change was: Move "Haircut" on Wednesday, Nov 11, from 10:00 to 10:30 AM. Gmail calendar. '
            "30 minutes, as before.") in site["strings"], site
    assert any(x.startswith("You said yes to it on Wednesday, Nov 11, at ") for x in site["strings"])
    sent = writes(s, monkeypatch)
    out = undo(s, id)
    assert out["status"] == "sending", out
    again = s.last
    later(s)
    assert start(s) == "10:00" and len(sent) == 1
    text, offer = ends(s, id)[-1]
    assert text.startswith("Undone.") and "Haircut" in text and offer is None      # names the change, and no more Undo
    # Tapped twice, sent late, or the same tap handed over again: nothing more is written, and each hears what came of it.
    assert s.m.handover(paired=OWNER, message=again)["status"] == "undone"
    s.turn(400)
    assert undo(s, id)["status"] == undo(s, id, ago=400)["status"] == "undone"
    later(s, 2)
    assert start(s) == "10:00" and len(sent) == 1


def test_another_device_without_his_thumbs_up_or_other_lines_undo_nothing(s, monkeypatch):
    id = done(s, DENTIST)
    site, sent = ends(s, id)[-1][1], writes(s, monkeypatch)
    assert undo(s, id, dev=Device(0xBAD))["status"] == "refused"
    assert undo(s, id, site={**site, "strings": site["strings"][:-1]})["status"] == "nothing"
    # A yes to the card is no Undo, and an Undo is no yes: each kind takes only its own id and answer.
    assert s.hands(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"]))["status"] == "nothing"
    assert s.hands(s.tap(kind="undo", id=id, answer="undo", strings=site["strings"]))["status"] == "nothing"
    later(s)
    assert not sent and len(s.events()) == 1
    assert undo(s, id)["status"] == "sending"                                      # and it is still open for him


def test_undo_in_discord_and_on_his_site_come_to_one_undo_both_ways_round(s, monkeypatch):
    kind = s.m.c.site_taps.kinds["undo"]
    # His signed tap first: from the write that keeps its id, the button in Discord and a second tap lose.
    id = done(s, DENTIST)
    site, sent = ends(s, id)[-1][1], writes(s, monkeypatch)
    first, second = (site_taps.read(s.tap(kind="undo", id=site["id"], answer="undo", strings=site["strings"], nonce=n * 16))
                     for n in ("66", "77"))
    with s.m.c.ledger.tx() as db:
        assert kind.claim(first, db).startswith(site_change.UNDO_LINE)
    out = s.m.tap("Undo")
    assert (out["press"], out["said"]) == ("refused", site_change.HELD), out
    with s.m.c.ledger.tx() as db:
        assert kind.claim(second, db) == site_taps.Word("nothing", site_change.UNDO_GONE)
    assert kind.act(first, lambda: "") == site_taps.Word("sending")
    later(s, 2)
    assert not s.events() and len(sent) == 1
    # The button in Discord first: the tap finds nothing open, and his site hears what came of it all the same.
    id = done(s, LUNCH)
    del sent[:]
    assert s.m.tap("Undo")["press"] == "ok"
    assert undo(s, id)["status"] == "undone"                                       # told what came of it, never undone twice
    later(s, 2)
    assert not s.events("Lunch") and len(sent) == 1 and ends(s, id)[-1][0].startswith("Undone.")


def test_undone_by_his_words_to_cain_the_undo_on_his_site_does_nothing_more(s, monkeypatch):
    id = done(s, DENTIST)
    sent = writes(s, monkeypatch)
    s.m.undo()
    later(s)
    assert not s.events() and ends(s, id)[-1][0].startswith("Undone.")
    assert undo(s, id)["status"] == "undone"
    later(s)
    assert len(sent) == 1


def test_an_event_changed_since_is_left_as_it_is_and_undo_isnt_offered_again(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, MOVE_HAIRCUT)
    correct_haircut(s.m)                                                           # moved on his phone since
    sent = writes(s, monkeypatch)
    assert undo(s, id)["status"] == "sending"
    later(s, 2)
    text, offer = ends(s, id)[-1]
    assert start(s) == "09:30" and not sent and offer is None and "Undone" not in text and "Haircut" in text, text
    out = undo(s, id)                                                              # the old Undo: what came of it
    assert (out["status"], out["him"]) == ("error", site_change.UNDO_FAILED) and not sent, out


def test_an_event_and_its_copy_go_back_together_with_a_line_for_each(s, monkeypatch):
    id = done(s, PT)
    assert s.m.gmail_times(PT_ID) == ("11:30", "12:30")
    strings = ends(s, id)[-1][1]["strings"]
    assert strings[0] == 'Put "PT - Example Clinic" back to Wednesday, Nov 11, 12:00 to 1:00 PM. Gmail calendar.'
    assert strings[1].startswith('Put "') and strings[1].endswith("12:00 to 1:00 PM. Family calendar."), strings
    assert strings[2] == "Its block on your work calendar follows in a few minutes, where there is one."
    sent = writes(s, monkeypatch)
    assert undo(s, id)["status"] == "sending"
    later(s, 2)
    assert s.m.gmail_times(PT_ID) == ("12:00", "13:00") and ends(s, id)[-1][0].startswith("Undone.")
    assert sorted(sent) == ["change", "family"]


@pytest.mark.parametrize("which", ["gmail", "family"])
def test_a_copy_changed_since_leaves_all_of_it_as_it_is(s, monkeypatch, which):
    id = done(s, PT)
    if which == "gmail":
        s.m.gmail.events[PT_ID]["location"] = "Somewhere else"
        s.m.gmail._bump(PT_ID)
    else:
        s.m.icloud.human_edit(s.m.copy_path, "SUMMARY:", "SUMMARY:New ")
    sent = writes(s, monkeypatch)
    undo(s, id)
    later(s, 2)
    text, offer = ends(s, id)[-1]
    assert s.m.gmail_times(PT_ID) == ("11:30", "12:30") and not sent and offer is None and "Undone" not in text, text


def test_an_event_taken_off_goes_back_and_the_line_says_where(s):
    seed_haircut(s.m)
    id = done(s, change("gmail", "remove", "Haircut"))
    assert s.m.gmail.events[HAIRCUT]["status"] == "cancelled"
    assert ends(s, id)[-1][1]["strings"][0] == \
        'Put "Haircut" back to Wednesday, Nov 11, 10:00 to 10:30 AM. Gmail calendar.'
    undo(s, id)
    later(s, 2)
    assert s.m.gmail.events[HAIRCUT]["status"] == "confirmed" and start(s) == "10:00"


def test_an_undo_that_worked_with_its_answer_lost_is_told_to_the_same_tap_and_not_written_again(s, monkeypatch):
    id = done(s, DENTIST)
    assert ends(s, id)[-1][1]["strings"][0] == 'Take "Dentist" off Wednesday, Nov 11, 3:00 to 4:00 PM. Gmail calendar.'
    real, sent = s.m.gmail.drop, []

    def lost(*a, **kw):
        sent.append(real(*a, **kw).kind)
        return caldav.Outcome("unknown")
    monkeypatch.setattr(s.m.gmail, "drop", lost)
    assert undo(s, id)["status"] == "sending"
    first = s.last
    for _ in range(4):
        s.turn(90)
        s.m.c.outbox.flush()
    assert s.m.handover(paired=OWNER, message=first)["status"] == "undone"
    assert undo(s, id, ago=400)["status"] == "undone"
    assert not s.events() and sent == ["ok"]


def test_only_part_of_a_change_went_through_and_no_undo_is_offered(s):
    s.types("PT moved to 11:30 today", PT)
    id = nonce_of(s.card()["site"])
    s.m.icloud.force_status = 403                                                  # the copy's write is refused
    assert s.taps()["status"] == "sending"
    later(s, 2)
    assert s.m.gmail_times(PT_ID) == ("11:30", "12:30")
    assert ends(s, id) and not any(offer for _, offer in ends(s, id)), ends(s, id)


def test_undo_is_offered_only_when_every_write_of_it_can_be_put_back(s):
    done(s, PT)
    led = s.m.c.ledger
    pid, steps = led.db.execute("SELECT proposal_id, undo_json FROM calendar_changes").fetchone()
    assert site_change.undoable(led, pid)
    one, two = json.loads(steps)
    for bad in ([], [one], [one, two, two], [{**one, "etag": None}, two], [one, {**two, "etag": ""}],
                [one, {**two, "changed_since": True}], [one, {**two, "rows": [{"ended": True}]}],
                [one, {**two, "was": "another"}], [one, {**two, "href": "/x/another.ics"}],     # not what the card showed
                [{**one, "id": "another"}, two], [one, {"cal": "rule", "etag": "x"}]):
        with led.tx() as db:
            db.execute("UPDATE calendar_changes SET undo_json=?", (json.dumps(bad),))
        assert not site_change.undoable(led, pid), bad
    for state in ("none", "requested", "undoing", "undone"):
        with led.tx() as db:
            db.execute("UPDATE calendar_changes SET undo_json=?, undo_state=?", (steps, state))
        assert not site_change.undoable(led, pid), state
    with led.tx() as db:
        db.execute("UPDATE calendar_changes SET undo_state='open'")
        db.execute("UPDATE proposals SET params_json=? WHERE id=?", (json.dumps({"changes": [PT, PT]}), pid))
    assert not site_change.undoable(led, pid)                                      # wider than one change on one day


def test_an_unsigned_press_from_his_site_on_undo_is_refused_and_discord_works(s):
    done(s, DENTIST)
    out = s.m.send(Handover(kind="press", press=site_press(s.m, "Undo", uid=SITE_ID + 7)))
    assert (out["press"], out["said"]) == ("refused", site_change.UNDO_UNSIGNED), out
    later(s)
    assert len(s.events()) == 1
    assert s.m.tap("Undo")["press"] == "ok"
    later(s)
    assert not s.events()


def test_while_changes_are_stopped_the_undo_is_kept_open(s, monkeypatch):
    id = done(s, DENTIST)
    with monkeypatch.context() as mp:
        mp.setattr(site_change.commands, "is_paused", lambda ledger: True)
        out = undo(s, id)
        assert (out["status"], out["him"]) == ("refused", site_change.UNDO_STOPPED), out
    later(s)
    assert len(s.events()) == 1
    assert undo(s, id)["status"] == "sending"
    later(s)
    assert not s.events()


def test_a_tap_cut_off_is_settled_by_what_the_records_say(s, monkeypatch):
    id = done(s, DENTIST)
    kind = s.m.c.site_taps.kinds["undo"]
    press = kind.press

    def stops(p):
        raise RuntimeError("stopped")
    kind.press = stops                                                             # before the button is used
    assert undo(s, id)["status"] != "sending"
    kind.press = press
    out = s.m.handover(paired=OWNER, message=s.last)
    assert (out["status"], out["him"]) == ("error", site_change.UNDO_NOT_DONE), out
    later(s)
    assert len(s.events()) == 1

    def used_only(p):                                                              # used, and the undo never asked for
        with s.m.c.ledger.tx() as db:
            db.execute("UPDATE choices SET consumed_at=?, consumed_update_id=? WHERE nonce=?",
                       (site_change_now(s), int(p["id"]), choices.parse(p["custom_id"][2:])))
        raise RuntimeError("stopped")
    kind.press = used_only
    s.m.clock.advance(seconds=5)
    undo(s, id)
    kind.press = press
    out = s.m.handover(paired=OWNER, message=s.last)
    assert (out["status"], out["him"]) == ("error", site_change.UNDO_NOT_BEGUN), out
    later(s)
    assert len(s.events()) == 1


def site_change_now(s):
    from harness.ledger import iso
    return iso(s.m.c.ledger.now())


def test_a_stop_after_the_button_is_used_loses_nothing(s, monkeypatch):
    id = done(s, DENTIST)
    kind, sent = s.m.c.site_taps.kinds["undo"], writes(s, monkeypatch)
    press = kind.press

    def lost(p):
        press(p)
        raise RuntimeError("stopped before the answer")
    kind.press = lost
    undo(s, id)
    kind.press = press
    restart(s.m)
    assert s.m.handover(paired=OWNER, message=s.last)["status"] == "undone"     # already, by then
    later(s, 2)
    assert not s.events() and len(sent) == 1 and ends(s, id)[-1][0].startswith("Undone.")

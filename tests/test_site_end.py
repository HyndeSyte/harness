"""What came of a calendar change typed on his site (site_change.py `end`): the App's word on it reaches the link tied to
the card he said yes on. Cain's link, Discord, his calendar and his device are fakes. All names and ids are invented."""
import json

import pytest

from harness import caldav, site_change
from harness.cain_relay import LinkError
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_handover_round6 import HAIRCUT, MOVE_HAIRCUT, seed_haircut
from test_handover_round7 import _gmail_refuses_every_fence
from test_handover_round17_taps import restart
from test_plain_commands import PT_ID
from test_site_change import DENTIST, LUNCH, PT, nonce_of, s  # noqa: F401  (s: the fixture)

pytestmark = pytest.mark.cain_builds


def start(s):
    return s.m.gmail.events[HAIRCUT]["start"]["dateTime"][11:16]


def done(s, *changes, text="a change for today"):
    """Typed on his site, his tap, the write and its receipt. The id of the card he said yes on."""
    s.types(text, *changes)
    assert site_change.UNDO_FOR in s.card()["site"]["strings"]
    id = nonce_of(s.card()["site"])
    assert s.taps()["status"] == "sending"
    later(s)
    return id


def later(s, turns=1):
    for _ in range(turns):
        s.turn(5)
        s.m.c.outbox.flush()


def ends(s, id):
    """What came of that card, oldest first, as the link has it: (the words, the offer that came with them)."""
    got = sorted((c["end"]["n"], c["end"]["text"], c.get("site")) for c in s.m.link.cards.values()
                 if c.get("end", {}).get("id") == id)
    return [(text, site) for _, text, site in got]


def test_what_came_of_it_reaches_his_site_the_newest_word_last(s):
    seed_haircut(s.m)
    id = done(s, MOVE_HAIRCUT)
    (text, _), = ends(s, id)
    assert start(s) == "10:30" and text.startswith("Done.") and "Haircut" in text
    s.m.undo()                                                                     # by his words to Cain
    later(s)
    text, offer = ends(s, id)[-1]
    assert start(s) == "10:00" and text.startswith("Undone.") and "Haircut" in text and offer is None


def test_a_change_that_didnt_go_through_says_so_there(s, monkeypatch):
    seed_haircut(s.m)
    _gmail_refuses_every_fence(s.m, monkeypatch)
    id = done(s, MOVE_HAIRCUT)
    text, offer = ends(s, id)[-1]
    assert start(s) == "10:00" and not text.startswith("Done") and offer is None, text


def test_the_outcome_waits_out_a_link_that_is_down_and_a_restart(s, monkeypatch):
    s.types("add the dentist 3 to 4 today", DENTIST)
    id, led = nonce_of(s.card()["site"]), s.m.c.ledger

    def down(*a, **kw):
        raise LinkError(0, "ConnectionRefusedError")
    with monkeypatch.context() as mp:
        mp.setattr(s.m.link, "card", down)
        assert s.taps()["status"] == "sending"
        later(s, 3)
        assert len(s.events()) == 1 and not ends(s, id)
    restart(s.m)
    for _ in range(4):
        s.turn(300)
        s.m.c.outbox.flush()
    got = ends(s, id)
    assert got and got[-1][0].startswith("Done.") and got[-1][1]["kind"] == "undo", got
    # It is worked out from the message's own row each time it goes, so a second try says the same.
    row = led.db.execute("SELECT * FROM outbox WHERE text LIKE '<b>Done.%' ORDER BY id DESC").fetchone()
    assert site_change.end(led, row) == {"id": id, "n": row["id"], "again": False}


def test_a_change_asked_in_discord_says_nothing_to_his_site(s):
    from test_site_press import dentist_card
    dentist_card(s.m)
    s.m.tap("Add anyway")
    later(s, 2)
    assert all("end" not in c and c.get("site") is None for c in s.m.link.cards.values())


def test_an_error_in_the_words_for_his_site_never_holds_the_message(s, monkeypatch):
    def broken(*a, **kw):
        raise RuntimeError("broken")
    for name in ("end", "end_said"):
        with monkeypatch.context() as mp:
            mp.setattr(site_change, name, broken)
            done(s, DENTIST if name == "end" else LUNCH)
        assert [c["text"].startswith("**Done.**") for c in s.m.link.cards.values()][-1]
        assert not any("end" in c for c in s.m.link.cards.values())


def test_the_outcome_is_never_cut_to_fit(s):
    done(s, DENTIST)
    led = s.m.c.ledger
    got = {"id": "x", "n": 1, "again": False}
    assert site_change.end_said(led, got, "<b>Done.</b> Yes", None, None, None)["text"] == "Done. Yes"
    assert site_change.end_said(led, got, "Pick", [[("A", "c:x")]], None, None)["text"] == \
        f"Pick\n{site_change.IN_DISCORD}"
    said = site_change.end_said(led, got, "a " * 2000, None, None, None)["text"]
    assert "too long to show here" in said and len(said) < site_change.END_MAX


# -- an undo that isn't known to be done, or is only half done ----------------------------------------------------

def undo_row(s):
    return s.m.c.ledger.db.execute("SELECT undo_state, undo_json FROM calendar_changes ORDER BY rowid DESC").fetchone()


def silent_after(s, monkeypatch, name="change"):
    """From the undo's own write on, a read of that event in Gmail gives no answer, until the list is cleared."""
    down, look, write = [], s.m.gmail.look, getattr(s.m.gmail, name)

    def wrote(*a, **kw):
        out = write(*a, **kw)
        down.append(name)
        return out
    monkeypatch.setattr(s.m.gmail, name, wrote)
    monkeypatch.setattr(s.m.gmail, "look", lambda *a, **kw: ("unknown", None) if down else look(*a, **kw))
    return down


def test_an_undo_no_read_has_shown_is_kept_as_not_confirmed_and_said_undone_once_a_read_shows_it(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, MOVE_HAIRCUT)
    down = silent_after(s, monkeypatch)
    s.m.undo()
    later(s)
    text = ends(s, id)[-1][0]
    assert start(s) == "10:00" and undo_row(s)["undo_state"] == "settling"         # it landed; nothing says undone
    assert text.startswith("Not confirmed: I put ") and "didn't answer. I'm still checking." in text, text
    said = len(ends(s, id))
    s.turn(90)
    s.m.c.outbox.flush()
    assert undo_row(s)["undo_state"] == "settling" and len(ends(s, id)) == said    # no answer yet: not said twice
    for _ in range(3):                                                             # read again each time, and still none
        s.turn(90)
        s.m.c.outbox.flush()
    plan = json.loads(s.m.c.ledger.db.execute("SELECT settle_json FROM calendar_changes").fetchone()[0])
    assert undo_row(s)["undo_state"] == "settling" and plan["undo"]["passes"] >= 3
    assert len(ends(s, id)) == said and start(s) == "10:00"
    writes = len(down)
    down.clear()
    for _ in range(3):
        s.turn(90)
        s.m.c.outbox.flush()
    assert undo_row(s)["undo_state"] == "undone" and ends(s, id)[-1][0].startswith("Undone."), ends(s, id)
    assert writes == 1 and not down                                                # read again, never written again


def test_an_undo_written_and_not_read_back_says_it_is_still_checking_once_however_often_it_runs(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, MOVE_HAIRCUT)
    silent_after(s, monkeypatch)
    s.m.undo()
    later(s)
    said = len(ends(s, id))

    def again(words):
        row = s.m.c.ledger.db.execute("SELECT * FROM calendar_changes").fetchone()
        s.m.c.calendar_change._undo_not_yet(row, words)
        s.m.c.outbox.flush()
        return len(ends(s, id)) - said
    first, = s.m.c.ledger.db.execute("SELECT settle_json FROM calendar_changes").fetchone()
    for _ in range(4):                                       # each run finds it written, and its read back says nothing
        assert again(json.loads(first)["undo"]["said"]) == 0, ends(s, id)
    assert again("<b>Partly undone:</b> one of two is back.") == 1                  # other words are news
    assert again("<b>Partly undone:</b> one of two is back.") == 1
    with s.m.c.ledger.tx() as db:
        db.execute("UPDATE calendar_changes SET undo_state='open'")
    pid, = s.m.c.ledger.db.execute("SELECT proposal_id FROM calendar_changes").fetchone()
    s.m.cc.on_choice("calendar_change_undo", pid)                                  # a new Undo hears it again
    assert again("<b>Partly undone:</b> one of two is back.") == 2


def test_what_was_put_back_and_changed_before_a_read_showed_it_is_never_said_undone_or_unchanged(s, monkeypatch):
    seed_haircut(s.m)
    id = done(s, MOVE_HAIRCUT)
    down = silent_after(s, monkeypatch)
    s.m.undo()
    later(s)
    event = s.m.gmail.events[HAIRCUT]
    event.update(summary="Haircut and beard", etag='"his-own"',
                 start={"dateTime": event["start"]["dateTime"].replace("T10:00", "T12:00")})
    down.clear()
    s.turn(90)
    s.m.c.outbox.flush()
    text = ends(s, id)[-1][0]
    assert start(s) == "12:00" and not down and undo_row(s)["undo_state"] == "open"
    assert text.startswith("Not confirmed: I put ") and "someone changed that event since" in text, text
    assert "Nothing changed" not in text


def test_an_undo_half_done_says_what_is_left_and_what_to_type_where_no_button_is(s, monkeypatch):
    s.types("PT moved to 11:30 today", PT)
    id = nonce_of(s.card()["site"])
    s.taps()
    later(s)
    write = s.m.gmail.change
    monkeypatch.setattr(s.m.gmail, "change", lambda *a, **kw: caldav.Outcome("denied"))      # after the copy went back
    s.m.undo()
    later(s)
    text, offer = ends(s, id)[-1]
    assert text.startswith("Not fully undone:") and "Undo tries" not in text and offer is None, text
    assert 'What\'s left is on Gmail. Say "undo that" to Cain in Discord, and you get a button that tries what\'s left again.' in text, text
    monkeypatch.setattr(s.m.gmail, "change", write)
    s.m.undo()                                                                     # and that is so
    later(s)
    assert ends(s, id)[-1][0].startswith("Undone."), ends(s, id)[-1]


def test_people_invited_since_the_change_are_never_written_to_by_its_undo(s):
    s.types("PT moved to 11:30 today", PT)
    id = nonce_of(s.card()["site"])
    s.taps()
    later(s)
    s.m.icloud.human_edit(s.m.copy_path, "SUMMARY:", "ATTENDEE:mailto:friend@example.com\r\nSUMMARY:")
    before = s.m.icloud.events[s.m.copy_path], s.m.gmail_times(PT_ID)
    s.m.undo()
    later(s)
    assert (s.m.icloud.events[s.m.copy_path], s.m.gmail_times(PT_ID)) == before and ends(s, id)[-1][0].startswith("Not undone:")

"""What came of a calendar change typed on his site (site_change.py `end`): the App's word on it reaches the link tied to
the card he said yes on. Cain's link, Discord, his calendar and his device are fakes. All names and ids are invented."""
import json
import sqlite3
import sys

import pytest

from harness import caldav, outbox, site_change
from harness.cain_relay import LinkError
from harness.ledger import iso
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
            id = done(s, DENTIST if name == "end" else LUNCH)
        later(s, 2)
        assert [c["text"].startswith("**Done.**") for c in s.m.link.cards.values()][-1 if name == "end_said" else -2]
        # Its words can't be made: his site says where its outcome is. Nor can what it is of: then a line of its own does.
        (text, _), = ends(s, id)
        assert site_change.END_LATE in text if name == "end" else text == site_change.END_UNSAID, text


def no_answer(mp, name):
    """The database gives no answer about what a message came of."""
    real = getattr(site_change, name)

    def locked(ledger, row, *a, **kw):
        if name == "end" and row["kind"] != "reply":                               # it never asks for those
            return real(ledger, row)
        raise sqlite3.OperationalError("database is locked")
    mp.setattr(site_change, name, locked)


@pytest.mark.parametrize("name", ["end", "end_said"])
def test_a_database_with_no_answer_is_waited_for_and_the_outcome_still_reaches_his_site(s, monkeypatch, name):
    with monkeypatch.context() as mp:
        no_answer(mp, name)
        id = done(s, DENTIST)
        assert not any(c["text"].startswith("**Done.**") for c in s.m.link.cards.values())
    for _ in range(3):
        s.turn(120)
        s.m.c.outbox.flush()
    (text, offer), = ends(s, id)
    assert text.startswith("Done.") and offer["kind"] == "undo" and len(s.events()) == 1


@pytest.mark.parametrize("name", ["end", "end_said"])
def test_a_database_that_never_answers_keeps_no_outcome_from_discord(s, monkeypatch, name):
    no_answer(monkeypatch, name)
    id = done(s, DENTIST)
    for _ in range(outbox.END_TRIES + 1):
        s.turn(600)
        s.m.c.outbox.flush()
    assert sum("**Done.**" in c["text"] for c in s.m.link.cards.values()) == 1
    assert [text for text, _ in ends(s, id)] == ([] if name == "end" else [site_change.END_UNSAID])


def test_an_outcome_sent_with_no_word_for_his_site_is_pointed_to_once_the_database_answers(s, monkeypatch):
    with monkeypatch.context() as mp:
        no_answer(mp, "end")
        id = done(s, DENTIST)
        assert owes(s)
        for _ in range(outbox.END_TRIES):
            s.turn(600)
            s.m.c.outbox.flush()
        assert not ends(s, id)
    for _ in range(4):
        s.turn(600)
        s.m.c.outbox.flush()
    assert sum("**Done.**" in c["text"] for c in s.m.link.cards.values()) == 1
    (text, offer), = ends(s, id)
    assert site_change.END_LATE in text and "Dentist" in text and offer is None, text
    assert text.count("The change was:") == 1, text
    late, = [c["text"] for c in s.m.link.cards.values() if site_change.END_LATE in c["text"]]
    assert "The change was: " in late and "Dentist" in late, late                  # in Discord too he reads which one
    assert not owes(s)                                                             # nothing kept for what has gone
    led = s.m.c.ledger
    done_, late = led.db.execute("SELECT * FROM outbox WHERE id IN (SELECT substr(key, 17) FROM meta WHERE key LIKE "
                                 "'site_change_end:%') ORDER BY id").fetchall()
    with led.tx() as db:
        site_change.owed(led, late, db, s.m.c.outbox.tz)                                            # never a pointer to a pointer,
        site_change.owed(led, done_, db, s.m.c.outbox.tz)                                           # nor over a newer word of it
    assert led.db.execute("SELECT MAX(id) FROM outbox").fetchone()[0] == late["id"]


def owes(s):
    return [r["key"] for r in s.m.c.ledger.db.execute("SELECT key FROM meta WHERE key LIKE 'site_change_owed%'")]


def sent(s, words):
    return sum(words in c["text"] for c in s.m.link.cards.values())


class Stopped(BaseException):
    """The App is gone there."""


def new_run(s):
    """A restart with nothing left of the last run's sending but what it kept."""
    c, old = s.m.c, s.m.c.outbox
    c.outbox = outbox.Outbox(old.ledger, old.api, sleep=old.sleep, tz=str(old.tz))
    restart(s.m)


@pytest.mark.parametrize("how", ["the save fails", "the save fails, then a restart", "the App stops there"])
def test_a_pointer_his_site_is_owed_outlives_a_failed_save_and_a_stop(s, monkeypatch, caplog, how):
    def fails(ledger, row, *a, real=site_change.owed):
        if "Done." not in row["text"]:
            return real(ledger, row, *a)
        if how == "the App stops there":
            raise Stopped()
        raise sqlite3.OperationalError("database is locked")
    with monkeypatch.context() as mp:
        no_answer(mp, "end")
        mp.setattr(site_change, "owed", fails)
        id = done(s, DENTIST)
        try:
            for _ in range(outbox.END_TRIES + 3):
                s.turn(600)
                s.m.c.outbox.flush()
        except Stopped:
            pass
    assert sent(s, "**Done.**") == 1 and not ends(s, id)
    assert how == "the App stops there" or len([r for r in caplog.records if "couldn't point his site" in r.message]) == 1
    if how != "the save fails":
        new_run(s)
    for _ in range(4):
        s.turn(600)
        s.m.c.outbox.flush()
    (text, _), = ends(s, id)
    assert site_change.END_LATE in text and "Dentist" in text and sent(s, "**Done.**") == 1, text
    assert not owes(s)


@pytest.mark.parametrize("name", ["end", "end_said"])
def test_restarts_between_its_tries_keep_no_outcome_from_discord(s, monkeypatch, name):
    no_answer(monkeypatch, name)
    done(s, DENTIST)
    for _ in range(outbox.END_TRIES + 1):
        new_run(s)
        s.turn(600)
        s.m.c.outbox.flush()
    assert sent(s, "**Done.**") == 1


@pytest.mark.parametrize("stopped", [False, True])
@pytest.mark.parametrize("how", ["arrived", "lost", "turned away"])
def test_an_outcome_with_no_answer_to_its_send_is_always_followed_by_a_pointer(s, monkeypatch, how, stopped):
    """Its send went with the outcome and no answer came back; after that the database gives none. Nothing tells a send
    that arrived from one that didn't, so his site is pointed to it each time: with the outcome there, one word too many."""
    card = s.m.link.card

    def lost(text, *a, **kw):
        if "**Done.**" not in text:
            return card(text, *a, **kw)
        if how == "arrived":
            card(text, *a, **kw)
        raise LinkError(0, "ConnectionRefusedError" if how == "turned away" else "TimeoutError")
    with monkeypatch.context() as mp:
        mp.setattr(s.m.link, "card", lost)
        id = done(s, DENTIST)
    if stopped:
        new_run(s)
    with monkeypatch.context() as mp:
        no_answer(mp, "end")
        for _ in range(outbox.END_TRIES + 2):
            s.turn(600)
            s.m.c.outbox.flush()
    for _ in range(3):
        s.turn(600)
        s.m.c.outbox.flush()
    assert not s.m.c.ledger.db.execute("SELECT 1 FROM outbox WHERE state='queued'").fetchone() and not owes(s)
    texts = [text for text, _ in ends(s, id)]
    assert texts[0].startswith("Done.") == (how == "arrived") and site_change.END_LATE in texts[-1], texts


@pytest.mark.parametrize("how", ["stopped", "not saved"])
def test_a_stop_after_a_send_without_his_sites_part_still_points_to_it(s, monkeypatch, how):
    """It went for Discord alone; before that was saved the App stopped, or the save failed. With the database back it's
    sent again, and the link answers with the first one it got: his site is pointed to it all the same."""
    box = s.m.c.outbox
    with monkeypatch.context() as mp:
        no_answer(mp, "end")
        id = done(s, DENTIST)
        deliver, card, ops = box._deliver, s.m.link.card, {}

        def once(*a, op=None, **kw):                                               # as Cain's link: the first it got
            ops[op] = ops.get(op) or card(*a, op=op, **kw)
            return ops[op]
        s.m.link.card = once

        def gone(chat, text, *a, **kw):
            got = deliver(chat, text, *a, **kw)
            if "Done." in text:
                raise Stopped() if how == "stopped" else sqlite3.OperationalError("database is locked")
            return got
        mp.setattr(box, "_deliver", gone)
        with pytest.raises((Stopped, sqlite3.Error)):
            for _ in range(outbox.END_TRIES + 2):
                s.turn(600)
                box.flush()
    assert sent(s, "**Done.**") == 1
    new_run(s)
    for _ in range(4):
        s.turn(600)
        s.m.c.outbox.flush()
    assert sent(s, "**Done.**") == 1 and not owes(s)
    assert site_change.END_LATE in ends(s, id)[-1][0]


@pytest.mark.parametrize("error", [sqlite3.OperationalError, RuntimeError])
def test_a_pointer_waits_as_long_as_it_takes_and_reaches_his_site(s, monkeypatch, error):
    """The trouble lasts longer than the outcome's own tries: the pointer to it isn't spent in the same trouble."""
    with monkeypatch.context() as mp:
        id = typed_then_no_answer(s, mp, error)
        for _ in range(outbox.END_TRIES * 3):
            s.turn(600)
            s.m.c.outbox.flush()
        assert sent(s, "**Done.**") == 1 and not ends(s, id)
    for _ in range(8):
        s.turn(3600)
        s.m.c.outbox.flush()
    (text, _), = ends(s, id)
    assert site_change.END_LATE in text and sent(s, "**Done.**") == 1 and not owes(s), text


def typed_then_no_answer(s, mp, error):
    """A change typed on his site is done, and which one a message is of can't be read, but for a pointer's own making."""
    real = site_change.end

    def end(ledger, row):
        if row["kind"] == "reply" and sys._getframe(1).f_code.co_name != "owed":
            raise error("broken")
        return real(ledger, row)
    mp.setattr(site_change, "end", end)
    return done(s, DENTIST)


def test_a_message_about_the_request_itself_is_pointed_to_as_well(s, monkeypatch):
    """One with no change written beside it is still tied to the only one its request had."""
    led = s.m.c.ledger
    with monkeypatch.context() as mp:
        no_answer(mp, "end")
        id = done(s, DENTIST)
        row = led.db.execute("SELECT id FROM outbox WHERE text LIKE '<b>Done.%'").fetchone()
        with led.tx() as db:
            db.execute("DELETE FROM meta WHERE key=?", (f"site_change_end:{row['id']}",))
        for _ in range(outbox.END_TRIES + 2):
            s.turn(600)
            s.m.c.outbox.flush()
    for _ in range(4):
        s.turn(600)
        s.m.c.outbox.flush()
    (text, _), = ends(s, id)
    assert site_change.END_LATE in text and sent(s, "**Done.**") == 1, text


def test_a_message_goes_without_his_sites_part_only_once_that_is_saved(s, monkeypatch):
    real = type(s.m.c.ledger).set_meta

    def full(self, key, value, *a, **kw):
        if key.startswith("site_change_owed") and value == str(outbox.END_TRIES + 1):
            raise sqlite3.OperationalError("database or disk is full")
        return real(self, key, value, *a, **kw)
    with monkeypatch.context() as mp:
        no_answer(mp, "end")
        mp.setattr(type(s.m.c.ledger), "set_meta", full)
        id = done(s, DENTIST)
        for _ in range(outbox.END_TRIES + 2):
            s.turn(600)
            s.m.c.outbox.flush()
        assert not sent(s, "**Done.**")
    for _ in range(4):
        s.turn(600)
        s.m.c.outbox.flush()
    (text, _), = ends(s, id)
    assert sent(s, "**Done.**") == 1 and "Done." in text and site_change.END_LATE not in text, text             # it waited, and lost nothing


def test_a_failed_read_after_its_claim_puts_the_message_off_and_leaves_no_claim(s, monkeypatch):
    """What is kept of it can't be read once: it is queued again at once, not left as on its way."""
    led = s.m.c.ledger
    with monkeypatch.context() as mp:
        no_answer(mp, "end")
        id = done(s, DENTIST)
    real = type(led).get_meta

    def locked(self, key, *a, **kw):
        if key.startswith(("site_change_owed", "outbox_unanswered")):
            raise sqlite3.OperationalError("database is locked")
        return real(self, key, *a, **kw)
    with monkeypatch.context() as mp:
        mp.setattr(type(led), "get_meta", locked)
        new_run(s)
        s.turn(600)
        s.m.c.outbox.flush()
    assert led.db.execute("SELECT state FROM outbox WHERE text LIKE '<b>Done.%'").fetchone()[0] == "queued"
    for _ in range(3):
        s.turn(600)
        s.m.c.outbox.flush()
    (text, _), = ends(s, id)
    assert "Done." in text and site_change.END_LATE not in text and not owes(s), text


@pytest.mark.parametrize("name", ["end", "end_said"])
def test_sends_the_link_turned_away_are_not_counted_as_the_database_giving_no_answer(s, monkeypatch, name):
    card = s.m.link.card

    def away(*a, **kw):
        if "**Done.**" in str((a, kw)):
            raise LinkError(0, "ConnectionRefusedError")
        return card(*a, **kw)
    with monkeypatch.context() as mp:
        mp.setattr(s.m.link, "card", away)
        id = done(s, DENTIST)
        for _ in range(outbox.END_TRIES + 1):
            s.turn(600)
            s.m.c.outbox.flush()
    assert s.m.c.ledger.db.execute("SELECT MAX(attempts) FROM outbox WHERE state='queued'").fetchone()[0] >= outbox.END_TRIES
    with monkeypatch.context() as mp:
        no_answer(mp, name)
        s.turn(600)
        s.m.c.outbox.flush()
    s.turn(600)
    s.m.c.outbox.flush()
    (text, offer), = ends(s, id)
    assert "Done." in text and text != site_change.END_UNSAID, text


def another_yes(s):
    """A later change of the same request, said yes to and with nothing to write: its card's own id."""
    with s.m.c.ledger.tx() as db:
        for table, own in (("proposals", {"id": "later-change"}),
                           ("approvals", {"nonce": "laterchange00000", "proposal_id": "later-change", "message_id": None,
                                          "consumed_at": iso(s.m.c.ledger.now())})):
            row = {**dict(db.execute(f"SELECT * FROM {table} ORDER BY rowid DESC LIMIT 1").fetchone()), **own}
            db.execute(f"INSERT INTO {table} ({','.join(row)}) VALUES ({','.join('?' * len(row))})", tuple(row.values()))
    return "laterchange00000"


def test_an_outcome_shows_only_under_its_own_change_whatever_he_says_yes_to_after(s):
    seed_haircut(s.m)
    first = done(s, MOVE_HAIRCUT)
    s.m.clock.advance(seconds=5)
    newer = another_yes(s)
    assert s.m.tap("Undo")["press"] == "ok"   # its own button: "undo that" would ask, for there is a newer one
    later(s)
    assert start(s) == "10:00" and ends(s, first)[-1][0].startswith("Undone."), ends(s, first)
    assert not ends(s, newer)
    led = s.m.c.ledger
    row = led.db.execute("SELECT * FROM outbox WHERE text LIKE '<b>Undone.%' ORDER BY id DESC").fetchone()
    assert site_change.end(led, row)["again"]
    with led.tx() as db:                                   # kept with no change of its own: two it could be of
        db.execute("DELETE FROM meta WHERE key=?", (f"site_change_end:{row['id']}",))
    assert site_change.end(led, row) is None
    with led.tx() as db:                                                           # only one he said yes to: still two
        db.execute("UPDATE approvals SET outcome='decline' WHERE proposal_id='later-change'")
    assert site_change.end(led, row) is None
    with led.tx() as db:                                                           # the only one there is
        db.execute("UPDATE proposals SET effect_type='another' WHERE id='later-change'")
    assert site_change.end(led, row)["id"] == first


@pytest.mark.parametrize("other", [None, "decline"])
def test_what_names_no_change_of_its_own_shows_under_none_while_the_message_had_two(s, other):
    """One of the two has his yes, the other waits or has his no: words about the request could be of either."""
    seed_haircut(s.m)
    first = done(s, MOVE_HAIRCUT)
    another_yes(s)
    led, said = s.m.c.ledger, len(ends(s, first))
    with led.tx() as db:
        db.execute("UPDATE approvals SET outcome=?, consumed_at=NULL WHERE proposal_id='later-change'", (other,))
        job = db.execute("SELECT * FROM proposals WHERE id='later-change'").fetchone()["job_id"]
        led.enqueue(chat_id=s.m.c.calendar_change.chat_id, kind="reply", job_id=job, text="That offer ran out.", db=db)
    later(s)
    assert len(ends(s, first)) == said and any("That offer ran out" in c["text"] for c in s.m.link.cards.values())


def test_what_is_said_of_a_change_he_gave_no_yes_to_is_not_under_another(s):
    seed_haircut(s.m)
    first = done(s, MOVE_HAIRCUT)
    another_yes(s)
    led, change = s.m.c.ledger, s.m.c.calendar_change
    with led.tx() as db:
        db.execute("UPDATE approvals SET outcome=NULL, consumed_at=NULL WHERE proposal_id='later-change'")
        row = db.execute("SELECT * FROM proposals WHERE id='later-change'").fetchone()
        change._say(db, change.chat_id, row, "That offer expired, so nothing changed.")
    said = len(ends(s, first))
    later(s)
    assert len(ends(s, first)) == said and any("That offer expired" in c["text"] for c in s.m.link.cards.values())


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

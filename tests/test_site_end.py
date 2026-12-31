"""What came of a calendar change typed on his site (site_change.py `end`): the App's word on it reaches the link tied to
the card he said yes on. Cain's link, Discord, his calendar and his device are fakes. All names and ids are invented."""
import pytest

from harness import site_change
from harness.cain_relay import LinkError
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_handover_round6 import HAIRCUT, MOVE_HAIRCUT, seed_haircut
from test_handover_round7 import _gmail_refuses_every_fence
from test_handover_round17_taps import restart
from test_site_change import DENTIST, LUNCH, nonce_of, s  # noqa: F401  (s: the fixture)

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

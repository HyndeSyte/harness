"""The Harness option for calendar changes typed on his site (calendar_changes_from_site). Off as shipped: such a change is
refused where it is handed over, before anything of it is kept, with one sentence for Cain to say. What he says in Discord
and the buttons on a card that is there already go on. Every name and id is invented."""
import json

import pytest

from harness import site_change
from harness.calendar_change import SITE_OFF, CalendarChange, changes_from_options
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import MOVE_PT, plain_prompt  # noqa: F401
from test_site_change import DENTIST, LUNCH
from test_site_guard import Guarded, g  # noqa: F401
from test_site_press import dentist_card, site_press
from test_site_press_device import restart

pytestmark = pytest.mark.cain_builds
OPTION = "calendar_changes_from_site"


@pytest.fixture
def option(g, tmp_path):
    """Sets the option in the App's own options file, which is read at each change."""
    def sets(value=None, text=None):
        (tmp_path / "options.json").write_text(text if text is not None else json.dumps(
            {"calendar_changes": True, **({} if value is None else {OPTION: value})}), encoding="utf-8")
        g.m.cc.from_site = lambda: changes_from_options(str(tmp_path), OPTION)
    sets(False)
    return sets


def kept(g):
    """Everything in the App's record, row by row."""
    db = g.m.c.ledger.db
    tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
    return {t: sorted(map(repr, map(tuple, db.execute(f'SELECT * FROM "{t}"')))) for t in tables}


def refused(g, *changes):
    before, cards, said = kept(g), json.dumps(g.m.link.cards, sort_keys=True), len(g.m.seen())
    out = g.types("put this on", *changes)
    g.turn(5)
    assert (out["status"], out["said"]) == ("refused", SITE_OFF)
    assert kept(g) == before and json.dumps(g.m.link.cards, sort_keys=True) == cards and len(g.m.seen()) == said
    assert not g.events() and not g.events("Lunch")


def test_off_keeps_nothing_shows_no_card_and_says_one_sentence(g, option):
    refused(g, DENTIST)
    refused(g, DENTIST, LUNCH)
    refused(g, MOVE_PT)


@pytest.mark.parametrize("value, text", [(None, None), ("true", None), (1, None), (None, "{"), (None, "[]"), (None, "")])
def test_an_option_that_isnt_a_plain_yes_is_off(g, option, value, text):
    option(value, text)
    refused(g, DENTIST)


def test_a_calendar_part_made_without_the_option_is_off():
    assert CalendarChange(None, None, None, enabled=lambda: True, address=lambda: "", tz="UTC").from_site() is False


def test_on_goes_as_before_and_what_was_refused_doesnt_come_back(g, option):
    refused(g, LUNCH)
    option(True)
    restart(g)
    option(True)
    g.turn(5)
    assert not g.events("Lunch")
    assert g.does(DENTIST)["status"] == "sending" and len(g.events()) == 1 and not g.events("Lunch")


def test_switched_off_again_and_a_restart_in_between(g, option):
    option(True)
    assert g.does(DENTIST)["status"] == "sending" and len(g.events()) == 1
    option(False)
    restart(g)
    option(False)
    out = g.types("put lunch on", LUNCH)
    assert (out["status"], out["said"]) == ("refused", SITE_OFF) and not g.events("Lunch")


def test_a_card_that_is_there_already_can_still_be_tapped_and_undone(g, option):
    option(True)
    g.types("put the dentist on", DENTIST)
    option(False)
    assert g.taps()["status"] == "sending"
    g.turn(5)
    g.turn(5)
    assert len(g.events()) == 1
    offer = [c["site"] for c in g.m.link.cards.values() if (c.get("site") or {}).get("kind") == site_change.UNDO][-1]
    assert g.hands(g.tap(kind="undo", id=offer["id"], answer="undo", strings=offer["strings"]))["status"] == "sending"
    g.turn(5)
    g.turn(5)
    assert not g.events()


def test_what_he_says_in_discord_isnt_touched(g, option):
    out = g.m.handover(paired=OWNER, message=g.m.he_says("put the dentist on today, 3 to 4"), change={"changes": [DENTIST]})
    g.turn(5)
    assert out["status"] != "refused" and len(g.events()) == 1


@pytest.mark.card_only
def test_a_discord_cards_button_pressed_on_the_site_isnt_touched(g, option):
    dentist_card(g.m)
    assert g.m.send(Handover(kind="press", press=site_press(g.m, "Add anyway")))["press"] == "ok"
    g.turn(5)
    assert g.events()


def test_the_built_app_reads_this_option_and_not_the_discord_one(tmp_path, monkeypatch):
    from harness import __main__ as main
    monkeypatch.setattr(main, "serve", lambda *a, **k: None)
    monkeypatch.setattr(main.family, "serve", lambda *a, **k: None)
    controller, _, _ = main.build(str(tmp_path))
    try:
        for options, on in (({}, None), ({"calendar_changes": True}, None), ({"calendar_changes": True, OPTION: False}, False),
                            ({"calendar_changes": False, OPTION: True}, True)):
            (tmp_path / "options.json").write_text(json.dumps(options), encoding="utf-8")
            assert controller.calendar_change.from_site() is on
            assert controller.calendar_change.enabled() is options.get("calendar_changes")
    finally:
        controller.executor.shutdown(wait=False)
        controller.ledger.db.close()

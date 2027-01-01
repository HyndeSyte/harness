"""test_site_press_device.py on the cards with an Approve, a Try again and an Undo of their own, from the App's older path
for changes asked in Discord. All names, keys and ids are invented."""
import pytest

from harness import site_guard
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_handover_round5 import MOVE_HAIRCUT, seed_haircut
from test_handover_round8 import _gmail_refuses_every_fence, card_for, haircut_at, labels_of, last_card
from test_plain_commands import ask, plain_prompt  # noqa: F401  (autouse)
from test_site_change import DENTIST
from test_site_guard import g  # noqa: F401
from test_site_press_device import on_site


@pytest.mark.card_only
def test_a_good_device_presses_as_before_and_each_change_counts_once(g):
    card_for(g.m, "add the dentist 3 to 4 today", ask(DENTIST))
    assert on_site(g, "Approve")["press"] == "ok"
    assert len(g.events()) == 1 and site_guard.written(g.m.c.ledger, g.dev.id) == 1
    assert on_site(g, "Undo")["press"] == "ok"
    g.turn(5)
    g.turn(5)
    assert not g.events() and site_guard.written(g.m.c.ledger, g.dev.id) == 1      # an Undo isn't counted


@pytest.mark.card_only
def test_approve_and_try_again_too(g, monkeypatch):
    seed_haircut(g.m)
    real = g.m.gmail.change, g.m.gmail.drop
    _gmail_refuses_every_fence(g.m, monkeypatch)
    card_for(g.m, "haircut moved to 10:30 today", ask(MOVE_HAIRCUT))
    g.m.clock.advance(minutes=20)
    assert on_site(g, "Approve", g.other)["press"] == "device_thumbs_up"
    assert on_site(g, "Approve")["press"] == "ok" and "Try again" in labels_of(last_card(g.m))
    monkeypatch.setattr(g.m.gmail, "change", real[0])
    monkeypatch.setattr(g.m.gmail, "drop", real[1])
    assert on_site(g, "Try again", g.other)["press"] == "device_thumbs_up"
    assert on_site(g, "Try again")["press"] == "ok" and haircut_at(g.m) == "10:00"
    assert on_site(g, "Approve")["press"] == "ok" and haircut_at(g.m) == "10:30"

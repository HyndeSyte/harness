"""A tap on a card that takes an event off and puts one in its place, cut off or put back from a backup: the old one
never goes unless the new one is read on the calendar in that same run. All names are invented.
"""
import sqlite3

import pytest

from fake_caldav import no_network  # noqa: F401  (autouse)
from harness import caldav
from test_handover_round16_taps import m, restart_after_restore, tap_journaled  # noqa: F401
from test_handover_round17_taps import card_labels, new_cards
from test_handover_round18_taps import later
from test_handover_round19_taps import cut_after
from test_plain_commands import ask, plain_prompt  # noqa: F401  (autouse)
from test_replace_in_one_request import ROOM, new, new_one, on, seed
from test_second_correction import off

pytestmark = pytest.mark.card_only


BOTH = pytest.mark.parametrize("cal", ["gmail", "family"])


def swap_card(m, cal="gmail"):
    seed(m, cal)
    out = m.tells("the dentist at 2 is wrong, put it in again", ask(off("Dentist", cal=cal), new(cal)))
    assert out["status"] == "waiting for his tap", out
    m.c.outbox.flush()


def runs(m, clock, times=6):
    for _ in range(times):
        later(m, clock, 61)


def will_not_go(m, mp):
    mp.setattr(m.gmail, "drop", lambda *a: caldav.Outcome("denied", 403))
    mp.setattr(m.client, "remove_at", lambda *a: caldav.Outcome("denied", 403))


def new_one_deleted(m, cal="gmail"):
    del (m.gmail if cal == "gmail" else m.icloud).events[new_one(m, cal)]


@BOTH
def test_go_ahead_on_an_approve_that_was_never_taken_does_both(m, cal, monkeypatch, clock):
    swap_card(m, cal)

    def handle(inc):
        raise RuntimeError("cut off before the approval")
    with monkeypatch.context() as mp:
        mp.setattr(m.c.callbacks, "handle", handle)
        tap_journaled(m, "Approve")
    runs(m, clock, 3)
    assert on(m, cal) == [""]
    m.tap("Go ahead")
    runs(m, clock)
    assert on(m, cal) == [ROOM], m.seen()


@BOTH
@pytest.mark.parametrize("deleted", [True, False])
def test_go_ahead_after_a_backup_takes_the_old_one_off_only_with_the_new_one_there(m, cal, monkeypatch, clock,
                                                                                         deleted):
    swap_card(m, cal)
    backup = sqlite3.connect(":memory:")
    m.ledger.db.backup(backup)
    with monkeypatch.context() as mp:
        will_not_go(m, mp)
        cut_after(m, monkeypatch)
    assert sorted(on(m, cal)) == ["", ROOM]
    if deleted:
        new_one_deleted(m, cal)
    before = len(m.link.cards)
    restart_after_restore(m, backup)
    assert "Go ahead" in card_labels(new_cards(m, before))
    m.tap("Go ahead")
    runs(m, clock)
    assert on(m, cal) == ([""] if deleted else [ROOM]), m.seen()
    if deleted:
        assert "Not added again: Dentist" in m.seen()[-1] and "so I left the old one on" in m.seen()[-1], m.seen()


@pytest.mark.parametrize("deleted", ["before the card", "before his tap", "no"])
def test_a_removal_that_failed_comes_back_only_with_the_new_one(m, monkeypatch, clock, deleted):
    swap_card(m)
    with monkeypatch.context() as mp:
        will_not_go(m, mp)
        cut_after(m, monkeypatch)
    assert sorted(on(m, "gmail")) == ["", ROOM]
    if deleted == "before the card":
        new_one_deleted(m)
    before = len(m.link.cards)
    later(m, clock, 61)
    assert ("Go ahead" in card_labels(new_cards(m, before))) is (deleted != "before the card")
    if deleted != "before the card":
        m.tap("Go ahead")
        m.c.outbox.flush()
        if deleted == "before his tap":
            new_one_deleted(m)
        m.tap("Approve")
        runs(m, clock, 3)
    assert on(m, "gmail") == ([ROOM] if deleted == "no" else [""]), m.seen()

"""A device he removes is stopped from the moment his tap is in, before the App's one thread gets to it (site_guard.tapped), and
the drive blocks an Undo takes off later stay when its device was removed since. Discord, his calendar and his devices are fakes.
All names, keys and ids are invented."""
import threading
import time
from datetime import timedelta
from types import SimpleNamespace

import pytest

from harness import handover, site_guard
from harness.drive_cards import DriveCards
from harness.family_gmail import FamilyGmail, leg_key
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_handover_round14_taps import allow_loopback, post
from test_plain_commands import MOVE_PT
from test_site_change import DENTIST
from test_site_guard import g  # noqa: F401

pytestmark = pytest.mark.cain_builds


# -- from the moment his tap is in --------------------------------------------------------------

def test_his_tap_on_remove_stops_a_running_change_before_its_next_write(g, monkeypatch):
    """The App's one thread is busy with the change, so the tap waits its turn: it holds from the door on."""
    allow_loopback(monkeypatch)
    srv = handover.serve(g.m.c.handovers, port=0, host="127.0.0.1", wait_s=30)
    g.does(DENTIST)                                                # a line with the button
    button = g.buttons("Remove this device")[0]
    cc, step, done, got = g.m.c.calendar_change, g.m.c.calendar_change._run_step, [], []
    door = threading.Thread(target=lambda: got.append(post(srv.server_address[1], "/press", {
        "id": "1300000000000000777", "token": "t", "app": "999", "custom_id": button[1], "message_id": button[0]}, 20)))
    monkeypatch.setattr(handover, "key_for", lambda token, real=handover.key_for: real("one"))

    def then_tapped(*a, **kw):
        out = step(*a, **kw)
        if not done:
            door.start()
            until = time.monotonic() + 10
            while not g.m.c.handovers.pending() and time.monotonic() < until:
                time.sleep(0.01)
        done.append(out[0])
        return out
    cc._run_step = then_tapped
    try:
        g.does(MOVE_PT)
        g.turn(5)
        door.join(20)
    finally:
        srv.shutdown()
    assert done == ["landed", "failed"] and len(got) == 1
    assert g.m.c.site_taps.devices()._row(g.dev.id)["state"] == "off" and not g.m.c.ledger.removing


def test_only_his_tap_in_discord_holds_from_the_door_and_one_not_taken_lets_go(g):
    g.does(DENTIST)
    guard, L = g.m.c.site_guard, g.m.c.ledger
    p = {"custom_id": site_guard.OFF + g.dev.id, "app": "999", "id": "1"}
    for no in ({**p, "app": "site"}, {**p, "custom_id": site_guard.OFF + "nothing"}, {**p, "custom_id": "k:dev:on:" + g.dev.id}):
        guard.tapped(no)
        assert not L.removing
    guard.tapped(p)
    devices = g.m.c.site_taps.devices()
    assert devices.is_off(g.dev.id) and not devices.stands(g.dev.id, g.dev.key) and not devices.is_off(g.other.id)
    h = handover.Handover(kind="press", press=p)
    g.m.c._refuse_tap(h, "Nothing changed.")
    assert not L.removing and devices.stands(g.dev.id, g.dev.key, changes=True)
def test_drives_stay_once_the_device_their_undo_came_from_is_removed_and_he_is_asked_again(ledger):
    cards, dropped = DriveCards(ledger, tz="America/New_York"), []
    cards._upsert("k1", "own", "the dentist", ledger.now() + timedelta(days=1))
    cards._set("k1", receipt="shown", rid="r1")
    for which in ("there", "back"):
        ledger.db.execute("INSERT INTO family_gmail(key,event_id,generation,intent,title,start,end,state,missing,created_at,"
                          "updated_at) VALUES (?,?,1,'',?,'','','live',0,'','')",
                          (leg_key("k1", which), which, which))
    family = SimpleNamespace(ledger=ledger, live=SimpleNamespace(drive_cards=cards, chat_id=None), _address=lambda: "x",
                             google=SimpleNamespace(configured=lambda: True),
                             _drop_legs=lambda address, key, stop: not stop() and (dropped.append(key) or True))
    ledger.pressing = "ab" * 8                                   # no device kept here has that id, as after he removed it
    cards.on_choice("drive_undo", "r1")
    ledger.pressing = None
    FamilyGmail._drive_undo(family)
    assert cards.removals() == ["k1"] and not dropped            # no chat to say it in: kept, and it waits
    family.live.chat_id = OWNER
    for _ in range(2):
        FamilyGmail._drive_undo(family)
    [said] = ledger.db.execute("SELECT text, buttons_json FROM outbox").fetchall()
    assert site_guard.REMOVED in said[0] and "Undo" in said[1] and not dropped
    cards.on_choice("drive_undo", cards._row("k1")["rid"])
    FamilyGmail._drive_undo(family)
    assert dropped == ["k1"] and cards.removals() == []


def test_a_second_tap_turned_down_leaves_the_first_ones_hold(g):
    g.does(DENTIST)
    guard, L = g.m.c.site_guard, g.m.c.ledger
    first, second = ({"custom_id": site_guard.OFF + g.dev.id, "app": "999", "id": n} for n in "12")
    guard.tapped(first)
    guard.tapped(second)
    g.m.c._refuse_tap(handover.Handover(kind="press", press=second), "Nothing changed.")
    devices = g.m.c.site_taps.devices()
    assert devices.is_off(g.dev.id) and not devices.stands(g.dev.id, g.dev.key, changes=True)
    guard.press(first)
    assert devices._row(g.dev.id)["state"] == "off" and not L.removing


@pytest.mark.parametrize("second, falls", [("2", "queue"), ("1", "queue"), ("2", "tapped"), ("1", "tapped")], ids=[
    "another tap", "the same tap again", "another with no hold", "the same with no hold"])
def test_a_second_remove_that_isnt_queued_leaves_the_first_ones_hold(g, monkeypatch, second, falls):
    g.does(DENTIST)
    inbox, L, devices = g.m.c.handovers, g.m.c.ledger, g.m.c.site_taps.devices()
    first, again = ({"custom_id": site_guard.OFF + g.dev.id, "app": "999", "id": n} for n in ("1", second))
    inbox.submit(handover.Handover(kind="press", press=first))

    def no(*a, **kw):
        raise OSError("no room")
    with monkeypatch.context() as m:
        m.setattr(*((inbox.queue, "put") if falls == "queue" else (inbox, "tapped")), no)
        with pytest.raises(OSError):
            inbox.submit(handover.Handover(kind="press", press=again))
    assert [x[0] for x in L.removing] == [g.dev.id]
    assert devices.is_off(g.dev.id) and not devices.stands(g.dev.id, g.dev.key, changes=True)


@pytest.mark.parametrize("why", ["not written down", "not queued", "turned down twice"])
def test_a_remove_that_isnt_queued_holds_nothing(g, monkeypatch, why):
    """Each way a tap can end at the door, or be turned down after it, and come again."""
    g.does(DENTIST)
    allow_loopback(monkeypatch)
    monkeypatch.setattr(handover, "key_for", lambda token, real=handover.key_for: real("one"))
    inbox, L, devices = g.m.c.handovers, g.m.c.ledger, g.m.c.site_taps.devices()
    button = g.buttons("Remove this device")[0]
    p = {"id": "1300000000000000778", "token": "t", "app": "999", "custom_id": button[1], "message_id": button[0]}

    def no(*a, **kw):
        raise OSError("no room")
    with monkeypatch.context() as m:
        if why == "not written down":
            m.setattr(inbox, "journal", "its path")
            m.setattr(inbox, "journal_add", lambda h: False)
        elif why == "not queued":
            m.setattr(inbox.queue, "put", no)
        srv = handover.serve(inbox, port=0, host="127.0.0.1", wait_s=0.2)
        try:
            for _ in range(2):
                try:
                    post(srv.server_address[1], "/press", p, 20)
                except OSError:                                         # the door fell over with it
                    assert why == "not queued"
                if why == "turned down twice":
                    assert L.removing                                   # waits its turn, so it holds
                    for h in inbox.take():
                        g.m.c._refuse_tap(h, "Nothing changed.")
                assert not L.removing and devices.stands(g.dev.id, g.dev.key, changes=True)
        finally:
            srv.shutdown()
    assert devices._row(g.dev.id)["state"] != "off"


def test_a_press_on_a_drive_undo_he_asked_for_already_doesnt_change_who_asked(ledger, monkeypatch):
    """Both see it there to undo; his tap in Discord takes it first."""
    cards = DriveCards(ledger, tz="America/New_York")
    cards._upsert("k1", "own", "the dentist", ledger.now() + timedelta(days=1))
    cards._set("k1", receipt="shown", rid="r1")

    def his(real=ledger.tx):
        monkeypatch.setattr(ledger, "tx", real)
        ledger.pressing = None
        assert cards.on_choice("drive_undo", "r1").startswith("Taking the drive blocks")
        ledger.pressing = "ab" * 8
        return real()
    monkeypatch.setattr(ledger, "tx", his)
    ledger.pressing = "ab" * 8
    assert cards.on_choice("drive_undo", "r1") == "Already done."
    ledger.pressing = None
    assert cards.removals() == ["k1"] and not site_guard.undo_gone(ledger, "k1")

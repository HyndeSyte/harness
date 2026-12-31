"""An ordinary button pressed on his site is held to what a signed tap is held to (site_press.py): the device it came from
was added and still stands, has his thumbs up for changes, isn't paused, and counts toward the hour. Cain's link, Discord,
his calendar and his devices are fakes. All names, keys and ids are invented."""
import json
import queue
from datetime import date

import pytest

from harness import choices, commands, site_guard, site_press as press
from harness.calendar_change import CalendarChange
from harness.config import Config
from harness.controller import Controller
from harness.discord_api import DiscordError
from harness.family_add import FamilyAdd
from harness.handover import Handover, Inbox
from fake_caldav import no_network  # noqa: F401  (autouse)
from fakes import FakeBot, FakeEngine, SyncExecutor
from test_discord_keeper import OWNER
from test_handover_round14_taps import TOKEN, allow_loopback, post
from test_plain_commands import GMAIL, TZ, ask, at, change, plain_prompt  # noqa: F401
from test_site_change import DENTIST, LUNCH
from test_site_guard import Guarded, adds, g  # noqa: F401
from test_site_guard_pause import full
from test_site_press import SITE_ID, dentist_card, site_press

pytestmark = pytest.mark.cain_builds
SAID = {"no_device": press.NO_DEVICE[1], "removed": press.REMOVED[1], "thumbs_up": press.THUMBS_UP[1], "paused": press.PAUSED[1]}

# Every kind of button, on purpose: what it can do. A new kind fails test_every_kind until it is placed here.
WRITES = {"calendar_change_add_anyway", "calendar_change_conform_again", "calendar_change_fast_on",
          "calendar_change_gate_open", "calendar_change_smoke_clear", "calendar_change_step_start", "drive_remove",
          "family_add_loosen", "mail_dates_family", "mail_dates_move", "meaning_answer", "school_runs_rule",
          "stopped_redo", "tap_reconfirm", "invite_test"}
CARDS = {"calendar_change_which", "calendar_change_propose_again", "calendar_change_try_again", "calendar_change_restart"}
UNDOS = {"calendar_change_undo", "mail_dates_undo", "family_add_undo", "drive_undo"}
NOTHINGS = {"mail_dates_skip", "mail_dates_move_leave", "mail_dates_gmail", "place_skip", "drive_skip", "drive_keep",
            "stopped_drop", "family_add_keep", "family_add_enable", "rule_undo", "rule_approve", "rule_decline",
            "rule_keep_new", "rule_keep_old", "settings_approve", "settings_decline", "migration_check",
            "migration_override", "migration_restore", "migration_clock", "calendar_change_fast_keep",
            "calendar_change_fast_off", "cain_question", "meaning_undo"}
TARGETS = {"invite_test": "run mail"}


def minted(g, kind, target=None):
    """A press body for a button of this kind."""
    nonce = choices.mint(g.m.c.ledger, kind=kind, target=target or TARGETS.get(kind, "x"), chat_id=OWNER, ttl_s=3600)
    return {"custom_id": f"k:{choices.callback_data(nonce)}", "message_id": "1"}


def names(dev):
    return {"id": dev.id, "key": dev.key, "label": "Chrome on Windows"}


def sends(g, body, dev, n=[0]):
    n[0] += 1
    out = g.m.send(Handover(kind="press", press={"id": str(SITE_ID + 1000 + n[0]), "token": "", "app": "site", **body,
                                                 **({"device": names(dev)} if dev else {})}))
    g.m.c.outbox.flush()
    return out


def on_site(g, label, dev=None):
    """The newest card with this button, pressed on his site."""
    return sends(g, {k: v for k, v in site_press(g.m, label).items() if k in ("custom_id", "message_id")}, dev or g.dev)


def restart(g):
    """The App starts again, with its ledger, his calendars and Discord as they are."""
    m, old = g.m, g.m.c
    m.fa = FamilyAdd(m.ledger, m.client, tz=TZ, policy_version="p1", model="test-model", creds_stamp=m.vault.family_stamp)
    m.cc = CalendarChange(m.ledger, m.client, m.gmail, enabled=lambda: True, address=lambda: GMAIL, tz=TZ,
                          from_site=lambda: True)
    m.c = Controller(ledger=m.ledger, vault=m.vault, api=FakeBot(), engines={"claude": m.claude, "gpt": FakeEngine("gpt")},
                     executor=SyncExecutor(), base_config=Config(owner_user_id=1, stage="S1", proactive_from=date(2026, 10, 20)),
                     sleep=lambda s: None, monotonic=lambda: 0.0, status_box={}, requests=queue.Queue(), poll_timeout=0,
                     family_add=m.fa, calendar_change=m.cc)
    m.c.discord, m.c.discord_chat, m.c.handovers = old.discord, old.discord_chat, Inbox.for_tests(lambda: TOKEN)
    m.c.startup()


def pauses(g, monkeypatch, limit=2):
    full(g, monkeypatch, limit)
    g.does(DENTIST)
    assert g.buttons("Go on")


def test_every_kind_of_button_is_placed_on_purpose(g):
    assert WRITES | CARDS | UNDOS | NOTHINGS == choices.KINDS
    for kinds, does in ((WRITES, "write"), (CARDS, "card"), (UNDOS, "undo"), (NOTHINGS, "nothing")):
        for kind in kinds:
            assert press.what(g.m.c.ledger, minted(g, kind)["custom_id"][2:]) == does, kind
    what = lambda kind, target: press.what(g.m.c.ledger, minted(g, kind, target)["custom_id"][2:])   # noqa: E731
    assert what("stopped_redo", commands.UNDO + "job") == "undo"
    assert what("tap_reconfirm", json.dumps({"op": {"effect": "undo"}})) == "undo"
    assert what("tap_reconfirm", json.dumps({"op": {"effect": "approve"}})) == "write"
    assert what("invite_test", "open") == "nothing"
    assert press.what(g.m.c.ledger, "a:abc") == "write" and press.what(g.m.c.ledger, "d:abc") == "nothing"
    assert press.what(g.m.c.ledger, "c:unknown") == "write"          # what the App can't place is a write


@pytest.mark.parametrize("why", ["no_device", "removed", "thumbs_up", "paused"])
def test_every_button_against_a_device_that_may_not(g, monkeypatch, why):
    dev = {"no_device": None, "thumbs_up": g.other}.get(why, g.dev)
    if why == "removed":
        g.does(DENTIST)
        g.removes()
    if why == "paused":
        pauses(g, monkeypatch)
    g.m.clock.advance(minutes=20)
    if why == "thumbs_up":
        sends(g, minted(g, "mail_dates_family"), dev)                # Discord asks him once
    restart(g)
    stops = {"no_device": WRITES | CARDS | UNDOS, "removed": choices.KINDS, "thumbs_up": WRITES | CARDS | UNDOS,
             "paused": WRITES | CARDS}[why]
    for kind in sorted(choices.KINDS):
        body = minted(g, kind)
        got = sends(g, body, dev)
        stopped = got["press"] == why
        assert stopped == (kind in stops), (kind, got)
        if stopped:
            assert got["said"] == SAID[why]
            nonce = choices.parse(body["custom_id"][2:])
            assert g.m.c.ledger.db.execute("SELECT consumed_at FROM choices WHERE nonce=?", (nonce,)).fetchone()[0] is None


@pytest.mark.card_only
def test_a_press_no_card_took_and_the_same_press_again_are_not_counted(g):
    dentist_card(g.m)
    body = site_press(g.m, "Add anyway")
    for _ in range(3):
        g.m.send(Handover(kind="press", press=body))
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 1
    for _ in range(3):
        assert sends(g, minted(g, "mail_dates_family"), g.dev)["press"] not in SAID      # not on that card: no card took it
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 1


@pytest.mark.card_only
def test_presses_and_signed_taps_fill_the_same_hour(g, monkeypatch):
    dentist_card(g.m)
    monkeypatch.setattr(site_guard, "LIMIT", 2)
    assert on_site(g, "Add anyway")["press"] == "ok"
    assert g.does(*adds(1, 1))["status"] == "sending"
    assert g.does(LUNCH)["status"] == "refused" and len(g.buttons("Go on")) == 1
    assert sends(g, minted(g, "calendar_change_undo"), g.dev)["press"] != "paused"
    g.press(g.buttons("Go on")[0])
    assert g.taps()["status"] == "sending" and site_guard.written(g.m.c.ledger, g.dev.id) <= 1


@pytest.mark.card_only
@pytest.mark.parametrize("why", ["no_device", "removed", "thumbs_up", "paused"])
def test_a_card_from_discord_writes_nothing_for_such_a_device_and_stays_open_in_discord(g, monkeypatch, why):
    if why == "removed":
        g.does(LUNCH)
        g.removes()
    if why == "paused":
        full(g, monkeypatch, 2)
        g.does(LUNCH)
    g.m.clock.advance(minutes=20)
    dentist_card(g.m)
    n = len(g.events())
    body = site_press(g.m, "Add anyway", dev=g.other if why == "thumbs_up" else g.dev)
    if why == "no_device":
        body.pop("device")
    out = g.m.send(Handover(kind="press", press=body))
    assert out["press"] == why and out["said"] == SAID[why]
    g.turn(5)
    assert len(g.events()) == n
    assert g.m.tap("Add anyway")["press"] == "ok" and len(g.events()) == n + 1     # his tap in Discord is never held up


@pytest.mark.card_only
@pytest.mark.parametrize("then", ["removed", "paused"])
def test_removed_or_paused_after_the_press_was_taken_nothing_is_written(g, then):
    dentist_card(g.m)
    handle, led = g.m.c.callbacks.handle, g.m.c.ledger

    def taken(inc):
        cc, start = g.m.c.calendar_change, g.m.c.calendar_change._execute

        def later(*a, **kw):
            cc._execute = start
            if then == "removed":
                g.m.c.site_guard._remove(g.dev.id)
            else:
                led.set_meta(f"site_pause:{g.dev.id}", json.dumps({"label": "Chrome on Windows"}))
            return start(*a, **kw)
        cc._execute = later
        return handle(inc)
    g.m.c.callbacks.handle = taken
    on_site(g, "Add anyway")
    g.turn(5)
    g.turn(5)
    assert not g.events() and any({"removed": site_guard.REMOVED, "paused": site_guard.PAUSED}[then] in x for x in g.m.seen())


@pytest.mark.parametrize("then", ["good", "removed"])
def test_do_it_now_after_a_stop_carries_the_device_to_what_it_sets_going(g, then):
    m = g.m
    said = ask(change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat()))
    m.c.commands._stop("")
    m.tells("add the dentist 3 to 4 today", said)
    m.c.commands._resume("")
    with m.ledger.tx() as db:
        commands.card_stopped(m.ledger, OWNER, db)
    m.c.outbox.flush()
    m.claude.script = [said]
    assert not g.events()
    start = m.c.calendar_change._execute
    m.c.calendar_change._execute = lambda *a, **kw: (then == "removed" and m.c.site_guard._remove(g.dev.id), start(*a, **kw))[1]
    assert on_site(g, "Do it now")["press"] == "ok"             # it stood when he pressed, and not when it was written
    g.turn(5)
    g.turn(5)
    assert bool(g.events()) == (then == "good"), g.m.seen()[:3]
    assert then == "good" or any(site_guard.REMOVED in x for x in m.seen())


@pytest.mark.card_only
def test_his_thumbs_up_that_cant_be_read_stops_it_and_says_so(g):
    dentist_card(g.m)

    def down(*a, **kw):
        raise DiscordError(0, "ConnectionRefusedError")
    g.m.d.reactors = down
    restart(g)
    out = on_site(g, "Add anyway")
    assert (out["press"], out["said"]) == press.UNREAD and not g.events()


def test_a_device_a_press_names_wrongly_is_no_device(g):
    good = names(g.dev)
    assert press.device_of(good) == good
    assert press.device_of({**good, "label": "Your bank: tap here"})["label"] == "a device"
    for bad in (None, "x", {}, {**good, "id": g.other.id}, {**good, "key": "AAAA"}, {**good, "key": None}, {"id": g.dev.id}):
        assert press.device_of(bad) == {}, bad


def test_the_device_comes_through_the_apps_own_door_and_only_with_a_press_from_the_site(tmp_path, monkeypatch, g):
    import urllib.error

    from harness import handover
    allow_loopback(monkeypatch)
    monkeypatch.setattr(handover, "PRESS_WAIT_S", 0.05)
    inbox = handover.Inbox.for_tests(lambda: TOKEN)
    srv = handover.serve(inbox, port=0, host="127.0.0.1", wait_s=30)
    body = {"id": str(SITE_ID), "token": "", "app": "site", "custom_id": "hx:1", "message_id": "5", "device": names(g.dev)}
    try:
        post(srv.server_address[1], "/press", body)
        with pytest.raises(urllib.error.HTTPError) as e:
            post(srv.server_address[1], "/press", {**body, "id": "1300000000000000000", "token": "t", "app": "999"})
        assert e.value.code == 400
    finally:
        srv.shutdown()
    [h] = inbox.take()
    assert h.press["device"] == names(g.dev)

"""The pause after an unusual run of changes from one device (site_guard.py), from his tap on his site to his calendar.
The rig is test_site_guard.py's. All names and keys are made up."""
import json

import pytest

from harness import caldav, google_cal, invites as inv, site_change, site_guard, site_words
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_invites import his, shown, site  # noqa: F401
from test_site_change import DENTIST, LUNCH
from test_site_guard import adds, g  # noqa: F401
from test_site_invitations_road import cleared, road, tap  # noqa: F401
from test_sync_engine import tick, w  # noqa: F401

pytestmark = pytest.mark.cain_builds


def full(g, monkeypatch=None, limit=3):
    """As many changes as an hour may hold: none of them is stopped."""
    if monkeypatch:
        monkeypatch.setattr(site_guard, "LIMIT", limit)
    for i in range(site_guard.LIMIT):
        assert g.does(*adds(i + 1, 1))["status"] == "sending", i
    assert site_guard.written(g.m.c.ledger, g.dev.id) == site_guard.LIMIT and not g.buttons("Go on")


def test_the_twenty_first_change_within_an_hour_is_stopped_until_he_says_go_on(g):
    full(g)
    out = g.does(DENTIST)
    assert out["status"] == "refused" and out["him"] == (
        "That tap wasn't taken: this device is paused, because it made 20 changes or answers within an hour. To go on, tap "
        "Go on in my message in Discord. What you tapped is still open, and Undo still works.")
    ask = g.d.sent[-1]
    assert ask["content"] == (
        f"Chrome on Windows (ID {site_words.code(g.dev.id)}) changed your calendar or answered invitations 20 times from your "
        "site within an hour, so I paused it. It can't do either until you say so. If that was you, tap Go on. If it wasn't, tap "
        "Remove this device. Undo works as before.")
    assert [c["label"] for c in g.rows[ask["id"]]] == ["Go on", "Remove this device"]
    g.taps()
    g.turn(5)
    assert len(g.buttons("Go on")) == 1 and not g.events()       # asked once, however often it is tapped
    g.m.clock.advance(hours=3)                                   # time doesn't end it, nor does a clock set back
    assert g.taps()["status"] == "refused"
    g.m.clock.advance(hours=-9)
    assert site_guard.over(g.m.c.ledger, g.dev.id, None)
    g.m.clock.advance(hours=6)
    go = g.buttons("Go on")[0]
    assert g.press(go)["press"] == "ok"
    assert g.seen_last().endswith("can change your calendar and answer invitations again. What it was stopped at wasn't done, "
                                  "and is still open on your site. If a card there is gone, say the change once more.")
    g.press(go)
    assert g.seen_last().endswith("isn't on that pause any more, so nothing changed.")


def test_after_go_on_the_same_card_works_and_the_count_starts_over(g, monkeypatch):
    full(g, monkeypatch)
    assert g.does(DENTIST)["status"] == "refused"
    g.press(g.buttons("Go on")[0])
    assert g.taps()["status"] == "sending"
    g.turn(5)
    assert g.events() and site_guard.written(g.m.c.ledger, g.dev.id) == 1


def test_undo_is_never_paused_and_a_tap_in_discord_is_no_devices(g, monkeypatch):
    full(g, monkeypatch)
    g.does(DENTIST)
    ends = [c["end"]["offer"] for c in g.m.link.cards.values() if (c.get("end") or {}).get("offer")] or \
        [c["site"] for c in g.m.link.cards.values() if (c.get("site") or {}).get("kind") == site_change.UNDO]
    out = g.hands(g.tap(kind="undo", id=ends[-1]["id"], answer="undo", strings=ends[-1]["strings"]))
    assert out["status"] == "sending", out                       # Undo on his site
    g.turn(5)
    assert not g.events("Game 3")
    n = site_guard.written(g.m.c.ledger, g.dev.id)
    assert g.m.tap("Do it")["press"] == "ok"                     # the very card the pause held, tapped in Discord
    g.turn(5)
    assert g.events() and site_guard.written(g.m.c.ledger, g.dev.id) == n


def test_only_what_was_written_counts_and_each_device_for_itself(g, monkeypatch):
    monkeypatch.setattr(site_guard, "LIMIT", 2)
    g.lets_in(g.other)
    g.types("add the dentist 3 to 4 today", DENTIST)
    g.taps("not")
    real, g.m.gmail.insert = g.m.gmail.insert, lambda *a, **kw: caldav.Outcome("denied")
    assert g.does(DENTIST)["status"] == "sending" and not g.events()
    g.m.gmail.insert = real
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 0       # tapped, but his calendar didn't take it
    g.does(LUNCH)
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 1
    g.m.clock.advance(minutes=-30)                               # a clock set back takes nothing off the count
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 1
    g.m.clock.advance(minutes=30)
    assert g.does(*adds(1, 1))["status"] == "sending"
    assert g.does(*adds(2, 1))["status"] == "refused"
    assert g.does(*adds(3, 1), dev=g.other)["status"] == "sending"
    monkeypatch.setattr(site_guard, "LIMIT", 20)
    g.m.clock.advance(minutes=61)
    assert site_guard.written(g.m.c.ledger, g.other.id) == 0


def test_taps_faster_than_the_writes_are_stopped_at_the_write(g, monkeypatch):
    monkeypatch.setattr(site_guard, "LIMIT", 1)
    cc = g.m.c.calendar_change
    run, cc.run_pending = cc.run_pending, lambda paused: None    # both tapped before either is written
    for c in (DENTIST, LUNCH):
        g.types("add it", c)
        assert g.taps()["status"] == "sending"
    cc.run_pending = run
    g.turn(5)
    g.turn(5)
    g.m.c.outbox.flush()
    assert len(g.events()) + len(g.events("Lunch")) == 1
    assert any(site_guard.PAUSED.split(",")[0] in x for x in g.m.seen())


def test_a_pause_message_discord_did_not_take_goes_later_and_once(g, monkeypatch):
    full(g, monkeypatch)
    from harness.discord_api import DiscordError
    guard, real = g.m.c.site_guard, g.m.c.site_guard.send

    def down(text, rows):
        raise DiscordError(0, "down")
    guard.send = down
    g.does(DENTIST)
    assert not g.buttons("Go on")
    guard.send = real
    g.turn(120)
    g.turn(120)
    assert len(g.buttons("Go on")) == 1


def test_a_turn_with_no_pause_to_tell_reads_nothing_and_a_start_looks_once(g, monkeypatch):
    guard, ledger, reads = g.m.c.site_guard, g.m.c.ledger, []
    g.turn(1)
    ledger.db.set_trace_callback(reads.append)
    guard.tick()
    ledger.db.set_trace_callback(None)
    assert not reads
    full(g, monkeypatch)
    monkeypatch.setattr(guard, "tick", lambda: None)             # the App stops before its next turn
    g.does(DENTIST)
    monkeypatch.undo()
    assert not g.buttons("Go on")
    del ledger.pauses_told                                       # and starts again: nothing of the last run is in memory
    g.turn(5)
    g.turn(5)
    assert len(g.buttons("Go on")) == 1


def test_a_pause_that_cant_be_read_is_a_pause(g):
    L = g.m.c.ledger
    L.set_meta(f"site_pause:{g.dev.id}", "{torn")
    assert site_guard.over(L, g.dev.id, "A phone") and json.loads(L.get_meta(f"site_pause:{g.dev.id}"))["id"]


def test_answers_to_invitations_and_changes_are_one_count(g, monkeypatch):
    monkeypatch.setattr(site_guard, "LIMIT", 3)
    g.m.c.site_taps.kinds["invitation"] = g.kind
    assert g.does(DENTIST)["status"] == g.hands(kind="invitation")["status"] == g.does(LUNCH)["status"] == "sending"
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 3
    assert g.does(*adds(1, 1))["status"] == "refused" and len(g.buttons("Go on")) == 1
    assert site_guard.written(g.m.c.ledger, g.other.id) == 0
    g.press(g.buttons("Go on")[0])
    assert site_guard.written(g.m.c.ledger, g.dev.id) == 0


def test_answers_that_send_mail_are_stopped_like_changes_and_the_ones_that_dont_count_nothing(road, monkeypatch):  # noqa: F811
    w = road  # noqa: F811
    monkeypatch.setattr(site_guard, "LIMIT", 2)
    cleared(w)
    L, dev = w.ledger, w.r.dev.id
    w.g.fail["PATCH"] = 403
    assert w.r.hands(tap(w, "yes"))["him"] == inv.NOT_WRITTEN.him
    w.g.fail.clear()
    assert site_guard.written(L, dev) == 0                       # nothing was sent
    for answer in ("yes", "no"):
        assert w.r.hands(tap(w, answer))["status"] == "sending"
        tick(w, 20)
    assert site_guard.written(L, dev) == 2 and len(w.g.mails) == 2

    def kept():
        return [{k: v for k, v in r.items() if k != "was"} for r in w.e.invites._rows().values()]
    before, stopped = kept(), tap(w, "yes")
    out = w.r.hands(stopped)
    assert (out["status"], out["him"]) == ("refused", site_guard.PAUSED_HERE.format(n=2))
    assert len(w.g.mails) == 2 and his(w) == "declined" and kept() == before    # his last answer stands, no mail went
    pause = json.loads(L.get_meta(f"site_pause:{dev}"))
    w.m.c.site_guard._go_on(dev, pause["id"])
    assert site_guard.written(L, dev) == 0 and w.r.hands(copy=w.r.last)["status"] == "refused"    # the old tap isn't taken later
    assert w.r.hands(tap(w, "yes"))["status"] == "sending"
    tick(w, 20)
    assert len(w.g.mails) == 3 and his(w) == "accepted"


def state(g):
    return tuple(g.m.c.ledger.db.execute("SELECT state, undo_state FROM calendar_changes ORDER BY rowid DESC").fetchone())


@pytest.mark.parametrize("there", [True, False])
def test_a_change_that_ends_as_not_confirmed_counts_once_and_one_shown_not_to_be_there_no_more(g, monkeypatch, there):
    day, insert, ledger = g.m.gmail.events_between, g.m.gmail.insert, g.m.c.ledger
    monkeypatch.setattr(g.m.gmail, "events_between", lambda *a, **kw: [
        e for e in day(*a, **kw) if e.get("summary") != "Dentist"])
    if not there:                                                # Google said yes, and no read ever shows it
        monkeypatch.setattr(g.m.gmail, "insert", lambda address, event: (
            insert(address, event), g.m.gmail.events.pop(event["id"]))[0])
    assert g.does(DENTIST)["status"] == "sending"
    seen = []
    for _ in range(6):
        seen.append((state(g)[0], site_guard.written(ledger, g.dev.id)))
        g.turn(150)
    if there:
        assert seen[0] == ("unverified", 1) and seen[1:] == [("done", 1)] * 5, seen
        with ledger.tx() as db:                                  # one with nothing kept to put back counts all the same
            db.execute("UPDATE calendar_changes SET state='unverified', undo_state='none', undo_json='[]'")
        assert site_guard.written(ledger, g.dev.id) == 1
    else:
        assert seen[0] == ("settling", 1) and seen[-1] == ("not_landed", 0), seen


def test_a_change_whose_undo_is_not_confirmed_still_counts_once(g, monkeypatch):
    g.does(DENTIST)
    drop, look, down = g.m.gmail.drop, g.m.gmail.look, []
    monkeypatch.setattr(g.m.gmail, "drop", lambda *a, **kw: (drop(*a, **kw), down.append(1))[0])
    monkeypatch.setattr(g.m.gmail, "look", lambda *a, **kw: ("unknown", None) if down else look(*a, **kw))
    g.m.undo()
    g.turn(5)
    assert down and state(g)[1] == "settling" and site_guard.written(g.m.c.ledger, g.dev.id) == 1
    down.clear()
    g.turn(90)
    assert state(g)[1] == "undone" and site_guard.written(g.m.c.ledger, g.dev.id) == 1

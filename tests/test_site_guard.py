"""When a device stops being able to change his calendar from his site (site_guard.py): his "Remove this device" in
Discord. Cain's link, Discord, his calendar and his devices are fakes.
All names, keys and ids are invented."""
import json
from datetime import timedelta
from types import SimpleNamespace

import pytest

from harness import site_change, site_guard, site_taps, site_words
from harness.cain_relay import LinkError
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import MOVE_PT, Morning, at, change
from test_site_change import DENTIST, LUNCH, Site
from test_site_press import SITE_ID
from test_site_words import Device

pytestmark = pytest.mark.cain_builds


def adds(first, n):
    """`n` games, each on a day and a card of its own."""
    return [change("gmail", "add", f"Game {i}", dates="", start=(at(6) + timedelta(days=i)).isoformat(),
                   end=(at(7) + timedelta(days=i)).isoformat()) for i in range(first, first + n)]


class Guarded(Site):
    """Lines keep their buttons, and the link says which device words were typed on."""

    def __init__(self, m):
        super().__init__(m)
        self.rows, self.froms, self.presses, self.other = {}, {}, 0, Device(0x2BEEF)

        def send(channel, text, rows=None, **kw):
            sent = self.d.send(channel, text, rows, **kw)
            self.rows[sent["id"]] = [c for r in rows or [] for c in r["components"]]
            return sent
        m.d.send = send
        m.link.site_from = lambda copy: self.froms.get(copy)

    def types(self, text, *changes, dev=None):
        self.froms[str(80001 + self.n)] = (dev or self.dev).id
        return super().types(text, *changes)

    def buttons(self, label):
        return [(m["id"], c["custom_id"], m["content"]) for m in self.d.sent for c in self.rows.get(m["id"], []) if c["label"] == label]

    def press(self, button, app="999", id=None):
        self.presses += 1
        out = self.m.send(Handover(kind="press", press={
            "id": str(id or 1300000000000000000 + self.presses), "token": "t" if app == "999" else "", "app": app,
            "custom_id": button[1], "message_id": button[0]}))
        self.m.c.outbox.flush()
        return out

    def removes(self, dev=None):
        dev = dev or self.dev
        return self.press(next(b for b in self.buttons("Remove this device") if b[1].endswith(dev.id)))

    def lets_in(self, dev):
        self.m.clock.advance(minutes=20)
        assert self.hands(dev=dev)["him"] == site_taps.NOT_CLEARED
        self.d.thumbs_up(OWNER)

    def seen_last(self):
        return self.m.seen()[-1]

    def does(self, *changes, dev=None):
        self.types("put these on", *changes, dev=dev)
        out = self.taps(dev=dev)
        self.turn(5)
        self.turn(5)
        return out


@pytest.fixture
def g(ledger, tmp_path, clock):
    g = Guarded(Morning(ledger, tmp_path, clock))
    assert g.hands()["him"] == site_taps.NOT_CLEARED
    g.d.thumbs_up(OWNER)
    return g


def test_the_words_over_his_thumbs_up_say_it_lets_the_device_change_his_calendar(g):
    ask = g.asked()[0]
    assert ask == (f"This device's ID: {site_words.code(g.dev.id)}. Let this device change your calendar from your site? Your "
                   "site says it is Chrome on Windows. A thumbs up lets a tap on it add, move and remove events and answer "
                   "invitations, until you remove it. Give it only if \"This device's ID\" under the message box on its "
                   "screen now shows exactly these characters. A different ID, or not you: leave this alone.")
    assert not any(g.rows.values())                              # the thumbs up is the one choice: no button beside it


def test_each_line_names_the_device_and_the_change_and_carries_the_one_button(g):
    g.does(DENTIST)
    line = g.d.sent[-1]
    assert line["content"].startswith(f"From your site on Chrome on Windows (ID {site_words.code(g.dev.id)}): you tapped Do it")
    assert 'Add "Dentist" on Wednesday, Nov 11, 3:00 to 4:00 PM.' in line["content"]
    assert [c["label"] for c in g.rows[line["id"]]] == ["Remove this device"]


def test_the_button_stops_the_device_at_once_and_says_what_it_did(g):
    g.does(DENTIST)
    g.types("add lunch 12 to 1 today", LUNCH)
    site = g.card()["site"]
    g.m.c.ledger.set_meta("paused", "1")                         # it works while everything is stopped
    assert g.removes()["press"] == "ok"
    g.m.c.ledger.set_meta("paused", "0")
    name = f"Chrome on Windows (ID {site_words.code(g.dev.id)})"
    assert g.seen_last() == (
        f"Removed. {name} can't change your calendar or answer invitations any more. The change still waiting for your tap is "
        "closed too. Your other devices work as before. It can't ask for your thumbs up again. It can still open your site: to end "
        "that too, ask me here to forget it. After that you can add it again, as a new device.")
    assert g.taps(site=site)["status"] != "sending"
    g.turn(5)
    assert not g.events("Lunch") and len(g.events()) == 1        # what was done before stays
    before = len(g.m.seen())
    g.removes()                                                  # twice is the same as once
    assert g.seen_last() == f"{name} was already off: it can't change your calendar." and len(g.m.seen()) == before + 1
    g.types("add lunch 12 to 1 today", LUNCH)                    # and a new card takes no tap of it
    assert g.taps()["status"] == "refused"
    g.turn(5)
    assert not g.events("Lunch")


def test_a_change_he_already_tapped_is_not_written_once_the_device_is_removed(g):
    g.types("add the dentist 3 to 4 today", DENTIST)
    kind = g.m.c.site_taps.kinds["change"]
    press = kind.press

    def then_removed(p):
        out = press(p)
        g.m.c.site_guard._remove(g.dev.id)                       # after his tap was taken, before the write
        return out
    kind.press = then_removed
    g.taps()
    g.turn(5)
    g.turn(5)
    g.m.c.outbox.flush()
    assert not g.events() and any(site_guard.REMOVED in x for x in g.m.seen())


def test_a_change_of_two_stops_before_the_next_write(g):
    cc, step, done = g.m.c.calendar_change, g.m.c.calendar_change._run_step, []

    def then_removed(*a, **kw):
        out = step(*a, **kw)
        if not done:
            g.m.c.site_guard._remove(g.dev.id)
        done.append(out[0])
        return out
    cc._run_step = then_removed
    copy = repr(g.m.icloud.events[g.m.copy_path])
    g.does(MOVE_PT)                                              # one card, two writes: in Gmail and on its Family copy
    assert done == ["landed", "failed"]
    assert repr(g.m.icloud.events[g.m.copy_path]) == copy        # the second write never went out
    g.turn(70)
    g.m.c.outbox.flush()
    assert "Not done" in g.seen_last() and site_guard.REMOVED in g.seen_last() and "put it back" in g.seen_last()


def test_removing_one_device_leaves_the_others_and_closes_only_its_own_waiting_cards(g):
    g.lets_in(g.other)
    g.does(DENTIST)
    g.types("add lunch 12 to 1 today", LUNCH, dev=g.other)
    g.types("add game", *adds(1, 1))                             # typed on the device that goes
    n = len(g.m.c.ledger.jobs_in("proposed"))
    g.removes()
    assert n == 2 and len(g.m.c.ledger.jobs_in("proposed")) == 1
    lunch = next(c["site"] for c in g.m.link.cards.values() if "Lunch" in str(c.get("site")))
    game = next(c for c in g.m.link.cards.values() if "Game 1" in str(c.get("site")))
    assert game["rows"] == []                                    # its card has no buttons any more
    assert g.taps(site=game["site"], dev=g.other)["status"] in ("nothing", "error")      # nor does another device's tap count
    assert g.taps(site=lunch, dev=g.other)["status"] == "sending"
    g.turn(5)
    assert g.events("Lunch") and not g.events("Game 1")


def test_a_card_no_one_can_say_the_device_of_goes_too(g):
    g.does(DENTIST)

    def old_link(copy):
        raise LinkError(404, "not found")
    g.m.link.site_from = old_link
    g.types("add lunch 12 to 1 today", LUNCH)
    assert len(g.m.c.ledger.jobs_in("proposed")) == 1
    g.removes()
    assert not g.m.c.ledger.jobs_in("proposed")


def test_only_a_tap_in_discord_removes(g):
    g.does(DENTIST)
    button = g.buttons("Remove this device")[0]
    out = g.press(button, app="site", id=SITE_ID + 3)
    assert out["press"] == "refused" and out["said"] == site_guard.ONLY_DISCORD
    assert g.m.c.site_guard.press({"custom_id": "k:dev:off:nothing", "app": "999"}) is None
    assert g.does(LUNCH)["status"] == "sending"


def signed(dev):
    return SimpleNamespace(device=dev.id, key=dev.key, label="Chrome on Windows")


def test_a_removed_device_is_refused_in_words_and_never_asks_him_again(g):
    g.does(DENTIST)
    g.removes()
    said, asks = g.seen_last(), len(g.asked())
    assert "It can't ask for your thumbs up again." in said and said.endswith("you can add it again, as a new device.")
    g.lets_in(g.other)                                           # added again it has a new key: asked about like any new one
    assert len(g.asked()) == asks + 1 and g.does(LUNCH, dev=g.other)["status"] == "sending" and g.events("Lunch")
    g.types("add game", *adds(1, 1))
    assert g.taps()["him"] == site_taps.REMOVED                  # its old thumbs up is still there, and counts for nothing
    devices = g.m.c.site_taps.devices()
    for _ in range(3):
        devices.removed(g.dev.id)                                # nor does the link's word that it went and came back
        g.m.clock.advance(days=2)
        assert not devices.cleared(signed(g.dev))
    assert len(g.asked()) == asks + 1 and not g.events("Game 1")


def test_a_removed_device_can_neither_confirm_nor_undo(g):
    g.does(DENTIST)
    offer = [c["site"] for c in g.m.link.cards.values() if (c.get("site") or {}).get("kind") == site_change.UNDO][-1]
    g.types("lunch too", LUNCH)
    g.removes()
    undo = g.tap(kind="undo", id=offer["id"], answer="undo", strings=offer["strings"])
    assert g.hands(undo)["him"] == site_taps.REMOVED
    assert g.taps()["him"] == site_taps.NO_THING                 # its waiting card closed with it, and a new one is no way in
    g.types("lunch again", LUNCH)
    assert g.taps()["him"] == site_taps.REMOVED
    g.turn(5)
    assert g.events() and not g.events("Lunch")                  # what was done stays, what was waiting isn't done


def test_a_device_waiting_for_his_thumbs_up_can_be_removed_for_good_too(g):
    g.m.clock.advance(minutes=20)
    assert g.hands(dev=g.other)["him"] == site_taps.NOT_CLEARED
    g.m.c.site_guard._remove(g.other.id)
    g.d.thumbs_up(OWNER)                                         # a slip on the message it left behind
    assert g.hands(dev=g.other)["him"] == site_taps.REMOVED


OLD = ("This device's ID: {}. A device wants its taps on your site to count as yours (your site says it is {}). Give this a "
       "thumbs up only if \"This device's ID\" under the message box on your screen now shows exactly these characters: it lets "
       "what is tapped on that device act for you, on your own calendar too. A different ID, or not you: leave this alone.")


def test_a_thumbs_up_on_the_older_words_gives_no_changes_and_he_is_asked_once_in_the_new_ones(g, monkeypatch):
    g.m.clock.advance(minutes=20)
    with monkeypatch.context() as was:
        was.setattr(site_words, "ask_text", lambda s: OLD.format(site_words.code(s.device), s.label))
        assert g.hands(dev=g.other)["him"] == site_taps.NOT_CLEARED
        g.d.thumbs_up(OWNER)
    devices, asks = g.m.c.site_taps.devices(), len(g.asked())
    assert devices.cleared(signed(g.other)) and len(g.asked()) == asks    # answering an invitation: as before
    g.m.clock.advance(minutes=20)
    g.types("add the dentist 3 to 4 today", DENTIST, dev=g.other)
    for _ in range(3):
        assert g.taps(dev=g.other)["him"] == site_taps.NOT_CLEARED
        g.m.clock.advance(minutes=20)
        g.types("add the dentist 3 to 4 today", DENTIST, dev=g.other)
    assert len(g.asked()) == asks + 1 and site_words.GIVES in g.asked()[-1] and not g.events()
    g.d.thumbs_up(OWNER)
    assert g.taps(dev=g.other)["status"] == "sending"
    g.turn(5)
    assert g.events()
    L = g.m.c.ledger
    pid = L.db.execute("SELECT id FROM proposals WHERE state!='proposed' ORDER BY created_at DESC").fetchone()[0]
    assert site_guard.why(L, pid) == ""
    L.set_meta(f"site_device:{g.other.id}", json.dumps({**devices._row(g.other.id), "text": OLD}))
    assert site_guard.why(L, pid) == site_guard.REMOVED          # and the same right before a write


def test_a_device_or_a_mark_that_cant_be_read_writes_nothing(g):
    L = g.m.c.ledger
    g.types("add the dentist 3 to 4 today", DENTIST)
    kind = g.m.c.site_taps.kinds["change"]
    press = kind.press

    def then_torn(p):
        out = press(p)
        L.set_meta(f"site_device:{g.dev.id}", "{torn")
        return out
    kind.press = then_torn
    g.taps()
    g.turn(5)
    assert not g.events()
    pid = L.db.execute("SELECT id FROM proposals ORDER BY created_at DESC").fetchone()[0]
    L.set_meta(f"site_change_by:{pid}", "{torn")
    assert site_guard.why(L, pid) == site_guard.UNKNOWN          # a torn note tells nothing, so that is what he reads

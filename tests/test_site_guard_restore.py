"""A device he removed stays removed when older records are put back: this App's own, or all of Home Assistant's, where the
journal of his taps goes back too. Only Discord knows then. Cain's link, Discord, his calendar and his devices are fakes.
All names, keys and ids are invented."""
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest

from harness import migrate, site_guard, site_words
from harness.discord_api import DiscordError
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_plain_commands import MOVE_PT, PT_ID, ask
from test_site_change import DENTIST, LUNCH
from test_site_guard import adds, g  # noqa: F401
from test_site_guard_cut_off import Stop
from test_site_guard_writes import both
from test_site_press_device import restart
from test_site_undo import done, undo

pytestmark = pytest.mark.cain_builds


def fails(code):
    def down(*a, **kw):
        raise DiscordError(code, "no")
    return down


class Older:
    """His records as they are now, to be put back later."""

    def __init__(self, g, journal):  # noqa: F811
        self.g, self.L, self.journal, self.was = g, g.m.ledger, Path(journal), sqlite3.connect(":memory:")
        self.L.db.backup(self.was)
        self.events = len(g.events())

    def back(self, own=False):
        """`own`: this App's own restore, which leaves the journal and says so beside the records."""
        self.was.backup(self.L.db)
        if not own:
            self.journal.unlink(missing_ok=True)
        elif self.L.path != ":memory:":
            Path(self.L.path + migrate.TAPS_AGAIN).write_text("{}")
        self.start()

    def start(self):
        self.L.pauses_told = False
        restart(self.g, str(self.journal))

    def turns(self, n=3):
        for _ in range(n):
            self.g.turn(5)
        self.g.m.c.outbox.flush()

    def state(self):
        return site_guard._devices(self.L)._row(self.g.dev.id).get("state")


@pytest.fixture
def journal(tmp_path):
    return tmp_path / "taps.jsonl"


@pytest.mark.parametrize("own", [True, False])
@pytest.mark.parametrize("tapped", [True, False])
def test_a_removed_device_stays_removed_when_older_records_are_put_back(g, journal, own, tapped):  # noqa: F811
    """`tapped`: the records put back hold a change he had tapped on that device and that wasn't written yet."""
    g.does(DENTIST)
    g.types("add lunch 12 to 1 today", LUNCH)
    site = g.card()["site"]
    if tapped:
        g.m.c.calendar_change.run_pending, run = lambda **kw: None, g.m.c.calendar_change.run_pending
        g.taps(site=site)
        g.m.c.calendar_change.run_pending = run
    older = Older(g, journal)
    g.removes()
    older.turns()
    g.m.clock.advance(minutes=5)
    older.back(own)
    seen = len(g.m.seen())
    older.turns()
    name = f"Chrome on Windows (ID {site_words.code(g.dev.id)})"
    said = [s for s in g.m.seen()[seen:] if "already off" in s or s.startswith("Removed")]
    assert said == [f"{name} was already off: it can't change your calendar. The change still waiting for your tap is closed too."]
    assert g.taps(site=site)["status"] != "sending"
    g.types("add the game", *adds(9, 1))                         # and a new card takes no tap of it
    assert g.taps()["status"] == "refused"
    older.start()
    older.turns()
    assert older.state() == "off" and not g.events("Lunch") and len(g.events()) == older.events
    assert sum("already off" in s for s in g.m.seen()[seen:]) == 1     # once, also over the next start


def test_a_change_half_written_in_the_older_records_is_put_back_not_finished(g, journal):  # noqa: F811
    """The backup is from between two writes of a change tapped on the device he removed later."""
    g.does(DENTIST)
    cc, got, was = g.m.c.calendar_change, [], both(g)
    step = cc._run_step

    def then_gone(*a, **kw):
        out = step(*a, **kw)
        if not got:
            got.append(Older(g, journal))
            raise Stop
        return out
    cc._run_step = then_gone
    with pytest.raises(Stop):
        g.does(MOVE_PT)
    cc._run_step, older = step, got[0]
    older.start()
    g.removes()
    older.turns()
    older.back()
    wrote, c = [], g.m.c.calendar_change
    c._run_step = lambda *a, step=c._run_step, **kw: wrote.append(step(*a, **kw)[0]) or ("failed", None, None)
    older.turns()
    for _ in range(4):
        g.turn(70)
    g.m.c.outbox.flush()
    assert older.state() == "off" and wrote == ["failed"], wrote
    assert both(g) == was
    [said] = [s for s in g.m.seen() if "put it back" in s]
    assert "Not done" in said and site_guard.REMOVED in said


def test_only_what_came_from_a_device_waits_until_its_message_is_read(g, journal):  # noqa: F811
    """This pinned a start that stopped everything of his while one message couldn't be read: his own words, his rules and
    each other device waited for it too. Only what came from that device waits now, and the rest of the turn runs."""
    g.does(DENTIST)
    g.types("add lunch 12 to 1 today", LUNCH)
    older = Older(g, journal)
    older.start()                                                # an ordinary start, with Discord not to be read yet
    ran, c = [], g.m.c
    for name in ("_replay_taps", "_take_handovers", "_work"):
        setattr(c, name, lambda f=getattr(c, name), n=name: ran.append(n) or f())
    g.m.d.message, real = fails(0), g.m.d.message
    seen = len(g.m.seen())
    g.taps()
    older.turns()
    assert len(ran) >= 9 and older.state() == "listed"
    assert not g.events("Lunch") and len(g.m.seen()) == seen     # his tap waits, and isn't refused
    g.m.d.message = real
    g.turn(20)
    older.turns()
    assert len(g.events("Lunch")) == 1                           # his good device goes on by itself
    reads, g.m.d.message = [], lambda *a: reads.append(a) or real(*a)
    g.turn(20)
    older.turns()
    assert not reads                                             # once per start, not each turn


def test_a_message_that_cant_be_read_never_has_him_asked_anew(g, journal):  # noqa: F811
    """This pinned the opposite: one 403 dropped the device and he was asked in a new message. The old one, with his thumbs
    up still on it, was forgotten, so a later Remove marked only the new one and an older backup let the device in again."""
    g.does(DENTIST)
    older = Older(g, journal)
    older.start()
    g.m.d.message, real = fails(403), g.m.d.message
    asked = len(g.asked())
    older.turns()
    assert older.state() == "listed"
    g.types("add lunch 12 to 1 today", LUNCH)
    assert len(g.asked()) == asked and "Lunch" not in g.card()["text"]      # his words wait too
    g.m.d.message = real
    g.turn(20)
    older.turns()
    g.taps()
    older.turns()
    assert older.state() == "listed" and len(g.asked()) == asked and len(g.events("Lunch")) == 1


def test_the_mark_in_discord_is_tried_until_it_is_there_and_he_hears_once(g, journal):  # noqa: F811
    g.does(DENTIST)
    older = Older(g, journal)
    g.m.d.edit, real = fails(503), g.m.d.edit
    seen = len(g.m.seen())
    g.removes()
    older.turns()
    assert older.state() == "off" and sum(s.startswith("Removed. ") for s in g.m.seen()[seen:]) == 1
    older.start()
    g.m.d.edit = real
    g.m.clock.advance(minutes=2)
    older.turns()
    assert g.d.sent[0]["content"] == site_words.removed_text(g.dev.id)
    assert "closing" not in site_guard._devices(older.L)._row(g.dev.id)
    assert sum("Removed. " in s or "already off" in s for s in g.m.seen()[seen:]) == 1


def test_records_from_before_the_device_was_known_ask_him_anew(g, journal):  # noqa: F811
    older = Older(g, journal)
    older.was.execute("DELETE FROM meta WHERE key LIKE 'site_%' AND key LIKE ?", (f"%{g.dev.id}%",))
    older.was.commit()
    g.does(DENTIST)
    g.removes()
    older.back()
    g.m.clock.advance(minutes=20)
    before = len(g.events())
    g.types("add lunch 12 to 1 today", LUNCH)
    g.taps()
    older.turns()
    assert len(g.asked()) == 1 and len(g.events()) == before     # his old thumbs up, still there, counts for nothing


def asking(g):  # noqa: F811
    """The message that asked about his device, as it is in Discord."""
    return next(m for m in g.d.sent if str(m["id"]) == str(site_guard._devices(g.m.ledger)._row(g.dev.id)["ask"]))


def holds(g, *devs, code=503):  # noqa: F811
    """As after a start, for the devices named: their messages can't be read. Each look is kept, and `.ends()` ends it."""
    L, real, looks = g.m.ledger, g.m.d.message, []
    ids = {site_guard._devices(L)._row(d.id)["ask"] for d in devs}

    def message(channel, mid):
        looks.append(str(mid))
        if str(mid) in map(str, ids):
            raise DiscordError(code, "no")
        return real(channel, mid)
    g.m.d.message, L.unread, g.m.c.site_guard._reread = message, None, None

    def ends():
        g.m.d.message = real
        g.turn(20)
    return SimpleNamespace(looks=looks, ends=ends, ids=ids)


def taken(g, *changes, **kw):  # noqa: F811
    """He types it and taps Do it, and the App stops before it writes."""
    c, run = g.m.c.calendar_change, g.m.c.calendar_change.run_pending
    g.types("put this on", *changes, **kw)
    c.run_pending = lambda **_: None
    assert g.taps(**kw)["status"] == "sending"
    c.run_pending = run


def test_one_device_that_cant_be_read_holds_only_what_came_from_it(g):  # noqa: F811
    """Two devices, his words in Discord and his calendar's own turn: only the first device's change waits, and a look at
    the one that was read is not made again."""
    g.lets_in(g.other)
    g.does(DENTIST)
    taken(g, LUNCH)
    hold = holds(g, g.dev)
    g.turn(5)
    g.does(*adds(1, 1), dev=g.other)
    assert g.events("Game 1") and not g.events("Lunch")
    n = len([x for x in hold.looks if x not in hold.ids])
    ran, sync = [], g.m.c._work
    g.m.c._work = lambda *a, **kw: ran.append(1) or sync(*a, **kw)
    said = len(g.m.seen())
    assert g.m.tells("PT today moved to 11:30", ask(MOVE_PT))["status"] == "executed"      # his words in Discord
    for _ in range(4):
        g.turn(20)
    g.m.c.outbox.flush()
    assert g.m.gmail_times(PT_ID) == ("11:30", "12:30") == g.m.copy_times() and ran
    assert not g.events("Lunch") and not any("Lunch" in s or site_guard.NOT_READ in s for s in g.m.seen()[said:])
    assert len([x for x in hold.looks if x not in hold.ids]) == n and len(hold.looks) > n + 2     # only the other again
    hold.ends()
    g.turn(5)
    assert len(g.events("Lunch")) == 1 and not g.m.ledger.unread


@pytest.mark.parametrize("then", ["written", "held", "stopped", "removed while held"])
def test_the_write_of_what_he_typed_and_tapped(g, then):  # noqa: F811
    g.does(DENTIST)
    taken(g, LUNCH)
    hold = holds(g, *[g.dev][:"held" in then])
    if then == "stopped":
        asking(g)["content"] = site_words.removed_text(g.dev.id)
    for _ in range(3):
        g.turn(5)
    g.m.c.outbox.flush()
    row = g.m.ledger.db.execute("SELECT state FROM proposals ORDER BY rowid DESC LIMIT 1").fetchone()
    assert len(g.events("Lunch")) == (then == "written")
    assert (row["state"] == "approved") == ("held" in then)
    assert any(site_guard.REMOVED in s for s in g.m.seen()) == (then == "stopped")
    if "removed" in then:
        g.removes()
    hold.ends()
    g.turn(5)
    assert len(g.events("Lunch")) == (then in ("written", "held"))


def test_his_words_and_his_undo_on_such_a_device_wait_and_then_go(g):  # noqa: F811
    """Held for 5 minutes, longer than what is handed over may be old: neither is refused for its age, and neither is lost."""
    id = done(g, DENTIST)
    hold = holds(g, g.dev)
    g.turn(5)
    seen, cards = len(g.m.seen()), len(g.m.link.cards)
    assert not undo(g, id) and not g.types("add lunch 12 to 1 today", LUNCH)
    for _ in range(10):
        g.turn(30)
    g.m.c.outbox.flush()
    assert len(g.events()) == 1 and len(g.m.seen()) == seen and len(g.m.link.cards) == cards
    hold.ends()
    g.turn(5)
    g.m.c.outbox.flush()
    assert not g.events() and not any("had to wait" in s for s in g.m.seen())
    assert "Lunch" in str(g.card()["site"]) and g.taps()["status"] == "sending"
    g.turn(5)
    assert g.events("Lunch")


@pytest.mark.parametrize("removed", [True, False])
def test_an_undo_he_asked_for_there_waits_too_and_ends_by_what_the_message_says(g, removed):  # noqa: F811
    id = done(g, DENTIST)
    c, run = g.m.c.calendar_change, g.m.c.calendar_change.run_pending
    c.run_pending = lambda **_: None
    assert undo(g, id)["status"] == "sending"
    c.run_pending = run
    hold = holds(g, g.dev)
    for _ in range(3):
        g.turn(61)
    assert g.events()
    if removed:
        asking(g)["content"] = site_words.removed_text(g.dev.id)
    hold.ends()
    for _ in range(3):
        g.turn(61)
    g.m.c.outbox.flush()
    assert bool(g.events()) == removed and any(site_guard.REMOVED in s for s in g.m.seen()) == removed


def test_he_hears_once_after_an_hour_what_waits_and_only_then(g):  # noqa: F811
    g.does(DENTIST)
    taken(g, LUNCH)
    hold = holds(g, g.dev)
    lines = lambda: [m for m in g.d.sent if m["content"].startswith("For over an hour I haven't been able to read")]  # noqa: E731
    for _ in range(5):
        g.turn(600)
    assert not lines()
    for _ in range(4):
        g.turn(600)
    [line] = lines()
    assert f"(ID {site_words.code(g.dev.id)})" in line["content"] and not g.events("Lunch")
    assert [c["label"] for c in g.rows[line["id"]]] == ["Remove this device"]
    hold.ends()
    g.turn(5)
    assert len(lines()) == 1 and not g.m.ledger.db.execute("SELECT 1 FROM meta WHERE key LIKE 'site_unread_told:%'").fetchone()


def test_with_nothing_waiting_he_hears_nothing_of_it(g):  # noqa: F811
    g.does(DENTIST)
    holds(g, g.dev)
    seen = len(g.m.seen())
    for _ in range(9):
        g.turn(600)
    assert not any("haven't been able to read my message" in s for s in g.m.seen()[seen:])


def test_a_mark_discord_keeps_refusing_is_told_once_after_an_hour(g):  # noqa: F811
    g.does(DENTIST)
    g.m.d.edit, real = fails(403), g.m.d.edit
    lines = lambda: sum("haven't been able to write that over" in s for s in g.m.seen())       # noqa: E731
    g.removes()
    for _ in range(5):
        g.turn(600)
    assert not lines()
    for _ in range(6):
        g.turn(600)
    g.m.c.outbox.flush()
    assert lines() == 1
    g.m.d.edit = real
    for _ in range(3):
        g.turn(600)
    g.m.c.outbox.flush()
    assert lines() == 1 and g.d.sent[0]["content"] == site_words.removed_text(g.dev.id)


@pytest.mark.parametrize("another", [True, False])
def test_older_records_found_by_his_remove_say_that_a_pause_may_be_gone(g, journal, another):  # noqa: F811
    """Said only with another device that still changes his calendar: with none, no pause can be lost."""
    if another:
        g.lets_in(g.other)
        g.does(*adds(1, 1), dev=g.other)
    g.does(DENTIST)
    older = Older(g, journal)
    g.removes()
    older.turns()
    seen = len(g.m.seen())
    older.back()
    older.turns()
    said = [s for s in g.m.seen()[seen:] if "already off" in s]
    assert len(said) == 1 and ("it may not be any more" in said[0]) == another


def test_his_remove_holds_also_in_records_from_when_his_site_no_longer_had_the_device(g, journal):  # noqa: F811
    """Those records wait to ask him anew. The message that asked says now that he removed it, so he is never asked."""
    g.does(DENTIST)
    site_guard._devices(g.m.ledger).removed(g.dev.id)
    older = Older(g, journal)
    assert older.state() == "removed"
    g.removes()
    older.turns()
    older.back()
    for _ in range(3):
        g.types("add lunch 12 to 1 today", LUNCH)
        g.taps()
        older.turns()
        g.m.clock.advance(days=2)
    assert older.state() == "off" and not g.asked()

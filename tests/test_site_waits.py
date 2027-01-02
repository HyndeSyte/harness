"""What came from a device of his can wait: while that device's message in Discord still has to be read (ledger.unread), its
words, taps, changes and Undos stay as they are, and everything else goes on. These tests say themselves which device that is.
Cain's link, Discord, his calendar and his devices are fakes. All names, keys and ids are invented."""
import pytest

from harness import site_guard
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_plain_commands import MOVE_PT, PT_ID, ask
from test_site_change import DENTIST, LUNCH
from test_site_guard import adds, g  # noqa: F401
from test_site_undo import done, undo

pytestmark = pytest.mark.cain_builds


def waiting(g, *devs):  # noqa: F811
    g.m.c.site_guard.believe = lambda: None        # the look in Discord has its own tests (test_site_guard_restore)
    g.m.ledger.unread = {d.id: None for d in devs}


def turns(g, n=3, s=61):  # noqa: F811
    for _ in range(n):
        g.turn(s)
    g.m.c.outbox.flush()


def stopped_before_the_write(g, does):  # noqa: F811
    c, run = g.m.c.calendar_change, g.m.c.calendar_change.run_pending
    c.run_pending = lambda **_: None
    assert does()["status"] == "sending"
    c.run_pending = run


def test_a_change_waits_with_its_device_and_the_rest_goes_on(g):  # noqa: F811
    """Two devices and his own words in Discord: only the first device's change waits. Nothing of it is refused or said."""
    g.lets_in(g.other)
    g.does(DENTIST)
    g.types("put this on", LUNCH)
    stopped_before_the_write(g, g.taps)
    waiting(g, g.dev)
    said = len(g.m.seen())
    g.does(*adds(1, 1), dev=g.other)
    assert g.m.tells("PT today moved to 11:30", ask(MOVE_PT))["status"] == "executed"
    turns(g)
    assert g.events("Game 1") and g.m.gmail_times(PT_ID) == ("11:30", "12:30") and not g.events("Lunch")
    assert not any("Lunch" in s or site_guard.NOT_READ in s for s in g.m.seen()[said:])
    assert g.m.ledger.unread[g.dev.id] is not None               # from when something of it waits
    waiting(g)
    turns(g, 1, 5)
    assert len(g.events("Lunch")) == 1


def test_what_he_types_and_undoes_there_waits_in_line_and_is_not_too_old_after(g):  # noqa: F811
    """Five minutes, longer than what is handed over may be old."""
    id = done(g, DENTIST)
    waiting(g, g.dev)
    seen, cards = len(g.m.seen()), len(g.m.link.cards)
    assert not undo(g, id) and not g.types("add lunch 12 to 1 today", LUNCH)
    turns(g, 10, 30)
    assert len(g.events()) == 1 and len(g.m.seen()) == seen and len(g.m.link.cards) == cards
    waiting(g)
    turns(g, 1, 5)
    assert not g.events() and not any("had to wait" in s for s in g.m.seen())
    assert "Lunch" in str(g.card()["site"]) and g.taps()["status"] == "sending"
    turns(g, 1, 5)
    assert g.events("Lunch")


def test_an_undo_that_was_taken_waits_too(g):  # noqa: F811
    id = done(g, DENTIST)
    stopped_before_the_write(g, lambda: undo(g, id))
    waiting(g, g.dev)
    turns(g)
    assert g.events()
    waiting(g)
    turns(g)
    assert not g.events()


def test_one_removed_while_it_waited_is_refused_when_it_goes_on(g):  # noqa: F811
    g.does(DENTIST)
    g.types("put this on", LUNCH)
    stopped_before_the_write(g, g.taps)
    waiting(g, g.dev)
    turns(g)
    g.removes()
    waiting(g)
    turns(g)
    assert not g.events("Lunch") and any(site_guard.REMOVED in s for s in g.m.seen())


def test_with_no_device_waiting_nothing_is_looked_up(g):  # noqa: F811
    assert not g.m.ledger.unread
    assert not site_guard.holds(g.m.ledger, g.dev.id) and not site_guard.waits(g.m.ledger, change="x")
    g.does(LUNCH)
    assert g.events("Lunch")

"""What must always be true once a change or an Undo that a device of his asked for has begun (site_guard.gone, undo_gone):
- It is never left half done without a word. A pause lets it finish. A removal stops it before its next write: what landed of a
  change goes back, and what's left of an Undo is offered again.
- What landed late is still told, and can still be undone.
His calendar and his devices are fakes. All names, keys and ids are invented."""
import json

import pytest

from harness import commands, site_guard
from harness.calendar_change import Stopped
from harness.ledger import iso
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_calendar_change import PATH, change as moved, days_of, r, receipts  # noqa: F401
from test_plain_commands import MOVE_PT
from test_site_change import DENTIST
from test_site_guard import g  # noqa: F401
from test_site_guard_pause import state
from test_site_guard_points import newest

pytestmark = pytest.mark.cain_builds


# -- a write that landed late -------------------------------------------------------------------

def test_a_write_that_landed_late_is_still_told_and_undone_when_its_device_is_gone(r, monkeypatch):
    asked, attempt, body = [], r.cc._attempt, r.icloud.request

    def kept(method, url, **kw):
        if method == "PUT":
            asked.append(kw.get("body"))
        return body(method, url, **kw)
    monkeypatch.setattr(r.icloud, "request", kept)
    r.icloud.force_status = 503                                    # no answer worth anything
    r.tell(moved(dates="2026-11-23"))

    def late(entry):
        if len(asked) == 1 and "2026-11-23" in days_of(r.body()):  # it lands only now, as the second try reads the event
            entry["was"] = r.icloud.seed(PATH, asked[0].decode() if isinstance(asked[0], bytes) else asked[0])
            monkeypatch.setattr(site_guard, "gone", lambda ledger, pid: site_guard.REMOVED)
        return attempt(entry)
    r.cc._attempt = late
    for _ in range(3):
        r.advance(minutes=1)
        r.tick()
    assert len(asked) == 1 and "2026-11-23" not in days_of(r.body())
    assert receipts(r)[-1].startswith("<b>Done.</b>") and r.with_button("Undo")


def test_the_version_is_looked_at_before_the_device(g, monkeypatch):
    cc = g.m.c.calendar_change
    monkeypatch.setattr(site_guard, "gone", lambda ledger, pid: site_guard.REMOVED)
    for was, kind in (("2", "changed"), ("1", "failed")):
        cc._recording = ("p", {}, {"entry": {"was": "1"}}, "1")
        with pytest.raises(Stopped) as e:
            cc._attempt({"was": was})
        assert e.value.kind == kind
    cc._recording = None


# -- a change or an Undo that has begun ---------------------------------------------------------

def copy_of(g):
    return repr(g.m.icloud.events[g.m.copy_path][1])


def goes(g, then, when="first"):
    """`then` happens right after the first step of a change (or of an Undo) is written."""
    cc, name = g.m.c.calendar_change, {"first": "_run_step", "undo": "_undo_step"}[when]
    step, done = getattr(cc, name), []

    def and_then(*a, **kw):
        out = step(*a, **kw)
        done.append(out)
        if len(done) == 1:
            then()
        return out
    setattr(cc, name, and_then)
    return done


def paused(g):
    g.m.c.ledger.set_meta(f"site_pause:{g.dev.id}", json.dumps({"id": "ab" * 8, "n": 20, "label": "x", "told": iso(g.m.clock())}))


def both(g):
    """His Gmail event and its Family copy, as they are now."""
    return sorted((e["id"], e["start"]["dateTime"], e["end"]["dateTime"]) for e in g.m.gmail.events.values()), copy_of(g)


@pytest.mark.parametrize("lost", [False, True], ids=["in one turn", "the second write in a later turn"])
def test_a_pause_never_stops_a_change_that_is_being_written(g, lost):
    was = both(g)

    def then():
        paused(g)
        if lost:
            g.m.icloud.force_status = 503                          # the copy's write isn't taken, and the answer says nothing
    goes(g, then)
    g.does(MOVE_PT)
    for _ in range(4):
        g.turn(70)
    now = both(g)
    assert now[0] != was[0] and now[1] != was[1] and state(g)[0] == "done"
    assert site_guard.why(g.m.c.ledger, newest(g)["id"]) == site_guard.PAUSED           # it would stop the next one
    assert g.taps()["him"] != "" and both(g) == now


@pytest.mark.parametrize("lost", [False, True], ids=["in one turn", "the second write in a later turn"])
def test_a_removal_between_two_writes_puts_the_first_back_and_says_so(g, lost):
    was = both(g)

    def then():
        if lost:
            g.m.icloud.force_status = 503
        else:
            g.m.c.site_guard._remove(g.dev.id)
    goes(g, then)
    g.does(MOVE_PT)
    if lost:
        assert both(g)[0] != was[0] and both(g)[1] == was[1]       # one of two, and the other waits for a read
        g.m.c.site_guard._remove(g.dev.id)
    for _ in range(4):
        g.turn(70)
    g.m.c.outbox.flush()
    assert both(g) == was
    [said] = [x for x in g.m.seen() if "put it back" in x]
    assert "Not done" in said and site_guard.REMOVED in said


def asks_undo(g):
    """His change of two writes, and its Undo tapped on his site, not done yet."""
    was = both(g)
    g.does(MOVE_PT)
    cc = g.m.c.calendar_change
    g.turn(70)                                                     # what came of it is on his site, with Undo under it
    cc._undo = lambda *a, **kw: None
    site = next(c["site"] for c in reversed(list(g.m.link.cards.values())) if (c.get("site") or {}).get("kind") == "undo")
    got = g.hands(g.tap(kind="undo", id=site["id"], answer="undo", strings=site["strings"]))
    assert got["status"] == "sending" and state(g)[1] == "requested", got
    del cc._undo
    return was, both(g)


@pytest.mark.parametrize("when", ["before it", "between its two writes"])
def test_an_undo_stops_when_its_device_is_removed_and_is_offered_again(g, when):
    was, moved_ = asks_undo(g)
    if when == "before it":
        g.m.c.site_guard._remove(g.dev.id)
    else:
        goes(g, lambda: g.m.c.site_guard._remove(g.dev.id), "undo")
    for _ in range(3):
        g.turn(5)
    g.m.c.outbox.flush()
    now = both(g)
    said = [x for x in g.m.seen() if "undone:" in x]
    if when == "before it":
        assert now == moved_ and len(said) == 1
        assert f"Not undone: {site_guard.REMOVED}. Nothing changed." in said[0].replace("*", "")
    else:
        assert sum(a == b for a, b in zip(now, was)) == 1 and len(said) == 1 and "Not fully undone:" in said[0].replace("*", "")
        assert "Nothing changed" not in said[0]
    if when == "before it":
        assert g.m.tap("Undo")["press"] == "ok"                    # in Discord
    else:
        g.m.undo()                                                 # his words there, as the line says
    g.turn(5)
    g.turn(5)
    assert both(g) == was


@pytest.mark.parametrize("how", ["paused", "asked for in Discord"])
def test_an_undo_that_isnt_such_a_devices_goes_through(g, how):
    was = both(g)
    if how == "paused":
        was, _ = asks_undo(g)
        paused(g)
    else:
        g.does(MOVE_PT)
        g.removes()
        assert g.m.tap("Undo")["press"] == "ok"
    g.turn(5)
    g.turn(5)
    assert both(g) == was


def test_an_undo_keeps_the_device_of_the_tap_that_asked_last(g):
    g.does(DENTIST)
    L = g.m.c.ledger
    for device, no in ((g.dev.id, ""), ("", site_guard.UNKNOWN), ("ab" * 8, site_guard.REMOVED), (None, "")):
        L.pressing = device
        with L.tx() as db:
            site_guard.undoing(L, "x", db, 1)
        L.pressing = "cd" * 8                                      # a press that took nothing up changes nothing of that
        with L.tx() as db:
            site_guard.undoing(L, "x", db, 0)
        L.pressing = None
        assert site_guard.undo_gone(L, "x") == no, device


def test_a_press_on_an_undo_he_asked_for_already_doesnt_change_who_asked(g, monkeypatch):
    """Both see it open; his tap in Discord takes it first."""
    was = both(g)
    g.does(MOVE_PT)
    L, cc, pid = g.m.c.ledger, g.m.c.calendar_change, newest(g)["id"]
    g.turn(70)
    cc._undo = lambda *a, **kw: None

    def his(ledger, real=commands.is_paused):                                   # asked between that read and the write
        monkeypatch.setattr(commands, "is_paused", real)
        L.pressing = None
        assert g.m.tap("Undo")["press"] == "ok" and state(g)[1] == "requested"
        L.pressing = g.dev.id
        return False
    monkeypatch.setattr(commands, "is_paused", his)
    L.pressing = g.dev.id                                                       # the same button, from his site
    assert cc.on_choice("calendar_change_undo", pid) == "There's nothing to undo there."
    L.pressing = None
    del cc._undo
    goes(g, lambda: g.m.c.site_guard._remove(g.dev.id), "undo")                 # that device goes off between its writes
    for _ in range(3):
        g.turn(5)
    assert both(g) == was and L.get_meta(f"site_undo:{pid}") in (None, "")


def test_do_it_now_on_an_undo_he_asked_for_already_doesnt_change_who_asked(g, monkeypatch):
    """The card of an Undo he tapped while stopped, pressed on his site as his tap in Discord takes that very Undo."""
    g.does(MOVE_PT)
    L, cc, pid = g.m.c.ledger, g.m.c.calendar_change, newest(g)["id"]
    g.turn(70)
    cc._undo = lambda *a, **kw: None
    key = f"{commands.UNDO}calendar_change:{pid}"

    def his(ledger, real=commands.is_paused):                                   # asked between that read and the write
        monkeypatch.setattr(commands, "is_paused", real)
        L.pressing = None
        assert g.m.tap("Undo")["press"] == "ok" and state(g)[1] == "requested"
        L.pressing = g.dev.id
        return False
    monkeypatch.setattr(commands, "is_paused", his)
    L.pressing = g.dev.id
    commands.on_stopped_choice(L, "stopped_redo", key)
    L.pressing = None
    assert state(g)[1] == "requested" and L.get_meta(f"site_undo:{pid}") in (None, "")

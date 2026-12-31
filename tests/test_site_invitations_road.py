"""His tap on an invitation, from his device's signature to the organizer's mail: the whole road through the App
(site_taps.py, controller.py, invites.py). His site, Cain's link, Discord and Google are fakes. All names, ids and keys are invented."""
import json

import pytest

import test_plain_commands
from harness import invites as inv, site_taps, site_words
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_invites import SAM, his, page, shown, site, st  # noqa: F401
from test_plain_commands import Morning
from test_site_taps import DENTIST, Road
from test_sync_engine import tick, w  # noqa: F401


@pytest.fixture
def road(site, ledger, tmp_path, monkeypatch):  # noqa: F811
    """The one sync with his invitations, and the controller his taps reach, on one ledger and one clock."""
    monkeypatch.setattr(test_plain_commands, "NOW", site.clock.t)
    m = Morning(ledger, tmp_path, site.clock)
    m.c.sync = site.e
    site.m, site.r = m, Road(m)
    m.c.site_taps.kinds = {"invitation": site.e.invites}
    return site


def tap(w, answer, scope="one", *, event=None, **kw):  # noqa: F811
    ident, strings = page(event or shown(w)[0], scope)
    return w.r.tap(kind="invitation", id=ident, answer=answer, strings=strings, **kw)


def cleared(w):  # noqa: F811
    assert w.r.hands(tap(w, "yes"))["him"] == site_taps.NOT_CLEARED and w.g.patches == 0
    w.r.d.thumbs_up(OWNER)


def test_one_tap_one_mail_one_line_however_often_it_is_handed_over(road):
    w = road  # noqa: F811
    cleared(w)
    yes = tap(w, "yes")
    out = w.r.hands(yes)
    assert (out["status"], out["him"]) == ("sending", inv.GOING.him)
    w.m.c.site_taps.tell(lambda text: w.r.d.send("", text))
    line = w.r.told()[0]                                                # the App's own line, whatever the link does
    assert 'your Yes to "Team dinner" is on its way' in line and "undo that" not in line and "Chrome on Windows" in line
    assert f"(ID {site_words.code(w.r.dev.id)})" in line
    w.clock.advance(minutes=8)                                          # its first answer got lost: asked again
    w.on = False                                                        # and the setting was turned off since
    assert w.r.hands(copy=w.r.last)["status"] == w.r.hands(yes)["status"] == "sending" and w.g.patches == 1
    w.on = True
    tick(w, 20)
    w.m.c.site_taps.tell(lambda text: w.r.d.send("", text))
    assert w.g.mails == [("dinner1", "accepted")] and st(w) == ["sent"] and his(w) == "accepted" and len(w.r.told()) == 1


def test_a_thumbs_up_that_names_no_changes_still_lets_a_device_answer(road, monkeypatch):
    w = road  # noqa: F811
    with monkeypatch.context() as was:
        was.setattr(site_words, "ask_text", lambda s: f"This device's ID: {site_words.code(s.device)}. The older words.")
        cleared(w)
    assert w.r.hands(tap(w, "yes"))["status"] == "sending" and len(w.r.asked()) == 1


def test_a_removed_device_is_told_so_on_the_page_and_no_message_goes(road):
    w = road  # noqa: F811
    cleared(w)
    w.m.c.site_taps.devices().turn_off(w.r.dev.id)
    for _ in range(2):
        out = w.r.hands(tap(w, "yes"))
        assert (out["status"], out["him"]) == ("refused", site_taps.REMOVED)
        w.clock.advance(minutes=20)
    assert w.g.patches == 0 and len(w.r.asked()) == 1


def test_a_tap_not_taken_says_why_and_leaves_no_line(road):
    w = road  # noqa: F811
    cleared(w)
    gone = w.r.hands(tap(w, "yes", event={**shown(w)[0], "t": "Another title"}))
    assert (gone["status"], gone["him"]) == ("nothing", site_taps.NO_THING)
    w.g.fail["PATCH"] = 403
    assert w.r.hands(tap(w, "yes"))["him"] == inv.NOT_WRITTEN.him
    w.g.fail.clear()
    assert w.r.hands(tap(w, "yes"))["status"] == "sending"
    assert w.r.hands(tap(w, "no"))["him"] == inv.BUSY.him
    w.m.c.site_taps.tell(lambda text: w.r.d.send("", text))
    assert len(w.r.told()) == 1


def test_a_tap_is_never_the_ground_for_a_change_or_an_undo(road):
    w = road  # noqa: F811
    cleared(w)
    copy = w.r.copy(tap(w, "no"))
    for more in ({"change": {"changes": [dict(DENTIST, every="", kind="")]}}, {"undo": "last"}):
        w.m.handover(paired=OWNER, message=copy, **more)
    assert w.g.patches == 0 and his(w) == "needsAction"
    assert w.r.hands(copy=copy)["status"] == "sending"


def test_a_device_taken_away_right_before_the_write_sends_nothing(road, monkeypatch):
    w = road  # noqa: F811
    cleared(w)
    proof, look = tap(w, "yes"), w.gc.look

    def then_removed(*a):
        proof["added"] = False
        return look(*a)
    monkeypatch.setattr(w.gc, "look", then_removed)
    out = w.r.hands(proof)
    assert out["status"] == "refused" and "no longer counts" in out["him"] and w.g.patches == 0
    assert w.e.invites._rows() == {}                                    # its place is free again


def test_the_words_and_the_kept_taps_name_nobody(road):
    w = road  # noqa: F811
    cleared(w)
    said = json.dumps([w.r.hands(tap(w, a)) for a in ("yes", "no")])
    kept = json.dumps([v for (v,) in w.ledger.db.execute("SELECT value FROM meta WHERE key LIKE 'site_tap:%' OR key LIKE 'invite:%'")])
    for name in ("Team dinner", "Sam", SAM):
        assert name not in said and name not in kept

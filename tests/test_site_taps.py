"""One signed tap on his site (site_taps.py), from the link's copy to a kind that acts on it, through the controller. The
kind, Cain's link, Discord and his device are fakes; the examples are signed by a real browser's code (surface/shared/
tap.test.ts reads the same file). All names, keys and ids are invented."""
import json
from datetime import timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

from harness import site_taps, site_words
from harness.cain_relay import CainLink, LinkError
from harness.discord_api import DiscordError
from harness.ledger import LedgerBusy
from harness.site_taps import Offer, Word
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import BOT, OWNER
from test_plain_commands import Morning, at, change
from test_site_words import Device, Discord

pytestmark = pytest.mark.cain_builds
FIXTURES = Path(__file__).parent / "fixtures"
DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())
STRINGS = ("Team dinner", "2026-11-12T00:00:00Z", "Sam", "one")


class Dinner:
    """A kind: one thing to answer. `end` is how acting goes: a word, or an exception."""

    def __init__(self):
        self.strings, self.claims, self.acts, self.end, self.known, self.at_once = STRINGS, [], 0, Word("sending", "On its way."), None, None

    def find(self, id):
        return Offer(self.strings, frozenset({"yes", "no"})) if id == "dinner" else None

    def claim(self, tap, db):
        self.claims.append(tap)
        return self.at_once or "your Yes to Team dinner is on its way."

    def act(self, tap, stands):
        why = stands()
        if why:
            return Word("refused", why)
        self.acts += 1
        if isinstance(self.end, Exception):
            raise self.end
        return self.end

    def found(self, tap):
        return self.known


class Road:
    def __init__(self, m):
        self.m, self.d, self.dev, self.kind, self.proofs, self.down, self.n = m, Discord(), Device(0x1D0C5), Dinner(), {}, 0, 0
        for name in ("send", "message", "reactors", "bot_id", "edit"):
            setattr(m.d, name, getattr(self.d, name))
        m.link.site_proof = self.proof_of
        m.c.site_taps.kinds["dinner"] = self.kind
        self.reads = 0

    def proof_of(self, copy):
        self.reads += 1
        if self.down:
            raise LinkError(0, "ConnectionRefusedError")
        return self.proofs.get(copy)

    def copy(self, proof):
        """The link posts its copy of what came from his site."""
        self.n += 1
        c = str(80000 + self.n)
        self.m.d.hist.insert(0, {"id": c, "content": "From your site: Yes", "timestamp": self.m.clock().isoformat(), "author": {"id": BOT}})
        self.proofs[c] = proof
        return c

    def tap(self, *, dev=None, ago=5, strings=STRINGS, added=True, **over):
        dev = dev or self.dev
        at = (self.m.clock() - timedelta(seconds=ago)).astimezone(timezone.utc)
        t = {"v": 1, "purpose": "heycain-tap", "device": dev.id, "at": at.strftime("%Y-%m-%dT%H:%M:%S.") + "000Z",
             "nonce": f"{self.n + 1:032x}", "kind": "dinner", "id": "dinner", "answer": "yes",
             "shown": site_taps.digest(strings), **over}
        return {"tap": t, "sig": dev.sign(json.dumps(t, sort_keys=True, separators=(",", ":")).encode()), "key": dev.key,
                "label": "Chrome on Windows", "added": added}

    def hands(self, proof=None, copy=None, **kw):
        self.last = copy or self.copy(proof or self.tap(**kw))
        return self.m.handover(paired=OWNER, message=self.last)

    def turn(self, seconds=60):
        self.m.clock.advance(seconds=seconds)
        self.m.days_done()
        self.m.c.tick()

    def asked(self):
        return [x["content"] for x in self.d.sent if x["content"].startswith(("This device's ID", site_words.REPLACED))]

    def told(self):
        return [x["content"] for x in self.d.sent if x["content"].startswith("From your site on")]


@pytest.fixture
def road(ledger, tmp_path, clock):
    return Road(Morning(ledger, tmp_path, clock))


@pytest.fixture
def r(road):
    """His device has his thumbs up."""
    assert road.hands()["him"] == site_taps.NOT_CLEARED and len(road.asked()) == 1
    road.d.thumbs_up(OWNER)
    return road


def test_the_shared_examples_read_and_the_words_are_the_shared_list():
    x = json.loads((FIXTURES / "site-taps.json").read_text(encoding="utf-8"))
    for e in x["taps"]:
        # Code units, as the page holds them: pairs joined, half of one left as it is.
        s = [b"".join(u.to_bytes(2, "little") for u in units).decode("utf-16-le", "surrogatepass") for units in e["strings"]]
        assert site_taps.digest(s) == e["tap"]["shown"]
        got = site_taps.read({**e, "key": x["key"]})
        assert (got.kind, got.id, got.answer, got.device) == tuple(e["tap"][k] for k in ("kind", "id", "answer", "device"))
        with pytest.raises(site_words.NotHis):
            site_taps.read({**e, "key": x["key"], "tap": {**e["tap"], "answer": "maybe"}})
    words = json.loads((FIXTURES / "site-tap-words.json").read_text(encoding="utf-8"))
    assert {k: list(v) for k, v in site_taps.SETTLED.items()} == words and set(site_taps.SAID) <= set(words["took"])


def test_one_tap_acts_once_and_every_copy_of_it_gets_the_same_word(r):
    first = r.tap()
    out = r.hands(first)
    assert (out["status"], out["him"], r.kind.acts) == ("sending", "On its way.", 1)
    r.kind.strings = ("Something else",)                                # the thing moved on: the tap was still taken
    assert r.hands(copy=r.last)["status"] == r.hands(first)["status"] == "sending" and r.kind.acts == len(r.kind.claims) == 1
    r.turn()
    r.turn()
    assert len(r.told()) == 1 and "your Yes to Team dinner is on its way." in r.told()[0] and "undo that" not in r.told()[0]
    r.turn(6 * 60)
    assert r.hands(copy="80002")["status"] == "sending"                 # long after its 5 minutes, by its copy


def test_a_tap_taken_is_never_told_later_that_it_wasnt(r):
    tap = r.tap()
    assert r.hands(tap)["status"] == "sending"
    r.turn(6 * 60)
    assert r.hands(tap)["status"] == "sending"                          # another copy, after its 5 minutes
    r.turn(3 * 24 * 3600)
    r.hands()                                                           # another tap: the old one is forgotten
    assert r.hands(tap)["him"] == site_taps.TOO_OLD and r.kind.acts == 2        # kept two days: no guess after that


def test_a_copy_further_back_than_the_dms_last_50_still_gets_its_word(r):
    assert r.hands()["status"] == "sending"
    taken = r.last
    r.kind.strings = ("Something else",)
    assert r.hands()["status"] == "nothing"
    refused = r.last
    r.kind.end = RuntimeError("cut off")
    r.kind.strings = STRINGS
    assert r.hands()["status"] == "unread"
    halfway = r.last
    r.m.d.hist.clear()
    assert r.hands(copy=taken)["him"] == "On its way."
    assert r.hands(copy=refused)["him"] == site_taps.NO_THING and r.hands(copy=halfway)["status"] == "unread"
    assert "him" not in r.hands(copy="80099") and r.kind.acts == 2      # one never looked at is what it was before
    out = r.m.handover(paired=OWNER, message=taken, change={"changes": [dict(DENTIST, every="", kind="")]})
    assert out["status"] == "nothing" and "him" not in out


def test_a_tap_told_as_not_taken_is_never_taken_later(r):
    tap = r.tap()
    r.kind.strings = ("Something else",)
    assert r.hands(tap)["him"] == site_taps.NO_THING
    r.kind.strings = STRINGS
    assert r.hands(tap)["him"] == site_taps.NO_THING                    # as it was again, by another copy
    early = r.tap(ago=-90)
    assert r.hands(early)["him"] == site_taps.NOT_NOW
    r.turn()
    assert r.hands(early)["him"] == site_taps.NOT_NOW
    gone = r.tap(added=False)
    assert r.hands(gone)["him"] == site_taps.NOT_ADDED
    r.turn(24 * 3600)
    again = r.tap()
    assert r.hands(again)["him"] == site_taps.NOT_CLEARED
    r.d.thumbs_up(OWNER)
    assert r.hands(again)["him"] == site_taps.NOT_CLEARED and r.hands({**gone, "added": True})["him"] == site_taps.NOT_ADDED
    assert r.kind.claims == [] and r.hands()["status"] == "sending"     # a new tap is a new tap


def test_a_copy_of_a_tap_still_not_known_is_kept_as_long_as_the_tap(r):
    r.kind.end = RuntimeError("cut off")
    tap = r.tap()
    assert r.hands(tap)["status"] == "unread"
    old = r.last
    r.kind.end = Word("sending", "On its way.")
    r.turn(3 * 24 * 3600)
    r.hands()                                                           # forgets what is old
    del r.proofs[old]                                                   # the link has let go of it too
    assert r.hands(copy=old)["status"] == r.hands(tap)["status"] == "unread"
    r.kind.known = Word("done", "Done.")
    r.m.clock.advance(seconds=30)
    assert r.hands(copy=old)["status"] == r.hands(tap)["status"] == "done"


def test_what_became_of_a_tap_is_asked_for_at_most_every_30_seconds(r):
    r.kind.end, asked = RuntimeError("cut off"), []
    r.kind.found = lambda tap: asked.append(1)
    r.hands()
    for _ in range(10):
        assert r.hands(copy=r.last)["status"] == "unread"
        r.m.c.site_taps.tell(lambda text: None)
        r.m.clock.advance(seconds=6)
    assert len(asked) == 2


def test_a_tap_whose_kind_is_gone_is_told_as_not_known_after_a_day(r):
    r.kind.end = RuntimeError("cut off")
    r.hands()
    r.m.c.site_taps.kinds.clear()
    r.turn(23 * 3600)
    assert r.hands(copy=r.last)["status"] == "unread"
    r.turn(3600)
    out = r.hands(copy=r.last)
    assert (out["status"], out["him"]) == ("error", site_taps.NOT_KNOWN)
    r.turn()
    assert r.told() == []


def test_a_new_device_behind_another_ones_message_hears_when_its_own_can_come(road):
    assert road.hands(dev=Device(0xBAD))["him"] == site_taps.NOT_CLEARED
    road.turn(3 * 60)
    assert road.hands()["him"] == site_taps.NOT_ASKED.format(wait="7 minutes") and len(road.asked()) == 1
    road.turn(7 * 60)
    assert road.hands()["him"] == site_taps.NOT_CLEARED and len(road.asked()) == 2


def test_a_wait_in_words_is_never_too_short():
    got = [site_taps._in(timedelta(seconds=s)) for s in (0, 60, 61, 89 * 60, 90 * 60, 23 * 3600 + 1)]
    assert got == ["1 minute", "1 minute", "2 minutes", "89 minutes", "2 hours", "24 hours"]


@pytest.mark.parametrize("over", [{"strings": ("Another title", *STRINGS[1:])}, {"answer": "maybe"}, {"id": "lunch"}, {"kind": "supper"}])
def test_what_he_wasnt_shown_or_offered_is_nothing_and_asks_him_nothing(road, over):
    out = road.hands(**over)
    assert (out["status"], out["him"]) == ("nothing", site_taps.NO_THING)
    assert road.d.sent == [] and road.kind.claims == []                 # not even for a device never seen


@pytest.mark.parametrize("spoil", [
    lambda p: p["tap"].update(answer="no"), lambda p: p["tap"].update(v=True), lambda p: p["tap"].pop("shown"),
    lambda p: p["tap"].update(extra=1), lambda p: p.update(key=Device(0xBAD).key), lambda p: p.update(sig="AAAA"),
    lambda p: p.update(tap=None), lambda p: p.update(sig=None)])
def test_a_tap_changed_on_the_way_isnt_his(r, spoil):
    p = r.tap()
    spoil(p)
    assert r.hands(p)["him"] == site_taps.NOT_HIS and r.kind.claims == []


def test_another_key_cant_sign_in_his_devices_name(r):
    p = r.tap(dev=Device(0xBAD), device=r.dev.id)                       # signed well, by a key that isn't the device's
    assert r.hands(p)["him"] == site_taps.NOT_HIS and r.kind.claims == []


@pytest.mark.parametrize("ago, taken", [(299, True), (301, False), (-59, True), (-62, False)])
def test_a_tap_counts_for_five_minutes(r, ago, taken):
    assert (r.hands(ago=ago)["status"] == "sending") is taken


def test_a_message_signed_by_his_device_is_no_tap(r):
    assert r.hands(r.tap(purpose="heycain-message"))["him"] == site_taps.NOT_HIS
    out = r.hands({"message": {}, "sig": "", "key": r.dev.key, "added": True})     # a copy of typed words
    assert out["status"] == "nothing" and "him" not in out and r.kind.claims == []


def test_with_a_change_a_copy_is_words_typed_on_his_site_and_with_no_kind_a_tap_still_hears_so(r):
    # With a change it is no tap: the proof isn't read, and the change waits on a card (site_change.py).
    reads = r.reads
    out = r.m.handover(paired=OWNER, message=r.copy(r.tap()), change={"changes": [dict(DENTIST, every="", kind="")]})
    assert out["status"] == "waiting for his tap" and "him" not in out and r.reads == reads
    r.m.c.site_taps.kinds.clear()
    assert r.hands()["him"] == site_taps.NO_THING


def test_only_a_link_that_says_so_has_no_such_copy(monkeypatch):
    link = CainLink(lambda: "t")
    for code, got in ((404, None), (403, LinkError), (500, LinkError), (0, LinkError)):
        def call(*a, **kw):
            raise LinkError(code, "no")
        monkeypatch.setattr(link, "_call", call)
        if got is None:
            assert link.site_proof("1") is None
        else:
            with pytest.raises(LinkError):
                link.site_proof("1")


def test_a_device_not_added_or_removed_before_the_write_does_nothing(r):
    assert r.hands()["status"] == "sending"
    r.turn()
    r.kind.claims, r.kind.acts, told = [], 0, r.told()
    assert r.hands(added=False)["him"] == site_taps.NOT_ADDED
    assert r.hands()["him"] == site_taps.NOT_CLEARED and r.kind.claims == [] and len(r.asked()) == 2   # added again
    assert r.hands(added=False)["him"] == site_taps.NOT_ADDED
    assert r.hands()["him"] == site_taps.NOT_ASKED.format(wait="24 hours") and len(r.asked()) == 2
    r.turn(24 * 3600)
    assert r.hands()["him"] == site_taps.NOT_CLEARED and len(r.asked()) == 3
    r.d.thumbs_up(OWNER)
    first = r.proof_of

    def gone(copy):                                                     # removed between the check and the write
        got = first(copy)
        return {**got, "added": r.kind.claims == []}
    r.m.link.site_proof = gone
    assert r.hands()["status"] == "refused" and r.kind.acts == 0 and len(r.kind.claims) == 1
    r.turn()
    assert r.told() == told                                             # nothing done, so nothing said


def test_a_thumbs_up_taken_off_between_the_check_and_the_write_stops_it(r):
    claim = r.kind.claim

    def off(tap, db):
        r.d.reacted.clear()
        return claim(tap, db)
    r.kind.claim = off
    out = r.hands()
    assert out["status"] == "refused" and "no longer counts" in out["him"] and r.kind.acts == 0 and r.told() == []


@pytest.mark.parametrize("what", ["link", "discord"])
def test_what_cant_be_read_settles_nothing_and_the_same_tap_goes_through_later(r, what):
    p = r.tap()
    where = r if what == "link" else r.d
    where.down = True
    out = r.hands(p)
    assert out["status"] == "unread" and "him" not in out and r.kind.claims == []
    where.down = False
    assert r.hands(copy=r.last)["status"] == "sending"


def test_the_link_gone_right_before_the_write_stops_it(r):
    real = r.proof_of

    def once(copy):
        if r.kind.claims:
            raise LinkError(0, "ConnectionRefusedError")
        return real(copy)
    r.m.link.site_proof = once
    out = r.hands()
    assert out["status"] == "refused" and "still added" in out["him"] and r.kind.acts == 0


@pytest.mark.parametrize("stop", [RuntimeError("cut off"), LedgerBusy("busy")])
def test_a_tap_that_stopped_halfway_is_found_out_and_never_done_again(r, stop):
    r.kind.end = stop
    assert r.hands()["status"] == "unread"
    r.turn()
    assert r.hands(copy=r.last)["status"] == "unread" and r.told() == []           # not known: nothing is said of it
    r.kind.known = Word("done", "Done.")
    r.turn()
    assert len(r.told()) == 1 and r.hands(copy=r.last)["status"] == "done" and r.kind.acts == 1


def test_a_tap_that_stopped_halfway_with_nothing_done_says_so_and_he_hears_no_line(r):
    r.kind.end, r.kind.known = RuntimeError("cut off"), Word("error", "Nothing changed.")
    r.hands()
    r.turn()
    assert r.told() == [] and r.hands(copy=r.last)["him"] == "Nothing changed."
    assert not r.m.ledger.db.execute("SELECT 1 FROM meta WHERE key LIKE 'site_tap_line:%'").fetchone()


def test_a_tap_settled_at_once_is_kept_with_its_claim_and_acts_on_nothing(r):
    r.kind.at_once = Word("same", "That is your answer already.")
    assert r.hands()["status"] == r.hands(copy=r.last)["status"] == "same" and r.kind.acts == 0
    r.turn()
    assert r.told() == []


def test_a_kind_cant_end_a_tap_with_an_unknown_word_or_refuse_without_a_reason(r):
    for bad in (Word("sent", "x"), Word("refused")):
        r.kind.at_once = bad
        out = r.hands()
        assert "him" not in out and out["status"] == "unread"
    assert not r.m.ledger.db.execute("SELECT 1 FROM meta WHERE key LIKE 'site_tap%' AND value LIKE '%claimed%'").fetchone()
    assert r.kind.acts == 0


@pytest.mark.parametrize("word", ["same", "declined"])
def test_a_kind_that_gave_a_line_cant_say_nothing_was_written(r, word):
    r.kind.end = r.kind.known = Word(word, "x")
    assert r.hands()["status"] == "unread"                              # from act, and then from found
    r.turn()
    assert r.hands(copy=r.last)["status"] == "unread" and r.told() == []
    r.kind.claim = lambda tap, db: ""                                   # with no line it is fine
    assert r.hands()["status"] == word


def test_his_line_waits_for_discord_and_a_late_one_is_one_health_item(r):
    heard = []
    r.m.c.site_taps.late = lambda late, link=False: link or heard.append(late)
    send, r.m.d.send = r.m.d.send, lambda *a, **kw: (_ for _ in ()).throw(DiscordError(0, "down"))
    r.hands()
    r.turn()
    r.turn(11 * 60)
    r.turn()
    assert heard == [True] and r.told() == []
    r.m.c.site_taps = again = site_taps.Taps(r.m.ledger, r.m.c.site_taps.devices, r.m.c.site_taps.late)     # a restart
    again.kinds["dinner"] = r.kind
    r.m.d.send = send
    r.turn()
    r.turn()
    assert len(r.told()) == 1 and heard == [True, False]
    items = []
    r.m.c.sync = SimpleNamespace(_raise_once=lambda i: items.append(i.key), store=SimpleNamespace(clear_health=items.append))
    r.m.c._site_tap_late(True)
    r.m.c._site_tap_late(False)
    r.m.c._site_tap_late(True, link=True)
    assert items == ["site|tap line"] * 2 + ["site|tap link"]


def test_a_link_that_keeps_failing_is_one_health_item_and_drops_no_tap(r):
    heard = []
    r.m.c.site_taps.late = lambda late, link=False: link and heard.append(late)
    p = r.tap()
    for down, minutes, now in ((1, 0, []), (1, 9, []), (0, 0, [False]), (1, 0, []), (1, 9, []), (1, 1, [True])):
        r.m.clock.advance(minutes=minutes)
        heard.clear()
        r.down = bool(down)
        out = r.hands(p) if down else r.hands()
        assert (out["status"], "him" in out, heard) == (("unread", False, now) if down else ("sending", True, now))


@pytest.mark.parametrize("where", ["find", "claim", "found"])
def test_a_kinds_fault_is_unread_and_writes_nothing(r, monkeypatch, where):
    if where == "found":
        r.kind.end = RuntimeError("cut off")
        r.hands()
    rows = lambda: r.m.ledger.db.execute("SELECT key, value FROM meta WHERE key LIKE 'site_tap%'").fetchall()
    before, tap = rows(), r.tap()

    def broken(*a):
        if where == "claim":
            r.m.ledger.set_meta("site_tap_half", "written", a[1])
        raise RuntimeError("broken")
    monkeypatch.setattr(r.kind, where, broken)
    r.m.clock.advance(seconds=31)
    out = r.hands(copy=r.last) if where == "found" else r.hands(tap)
    assert out["status"] == "unread" and "him" not in out and [tuple(x) for x in rows()] == [tuple(x) for x in before]
    monkeypatch.undo()
    if where != "found":
        r.kind.end = Word("sending", "On its way.")
        assert r.hands(copy=r.last)["status"] == "sending"              # it was never told as not taken


def test_one_line_that_cant_go_out_stops_no_other_and_never_the_turn(r):
    heard = []
    r.m.c.site_taps.late = lambda late, link=False: link or heard.append(late)
    r.kind.end = RuntimeError("cut off")
    r.hands()
    r.kind.end = Word("sending", "On its way.")
    r.hands()
    r.m.ledger.set_meta("site_tap_line:0", "not a line")

    def broken(tap):
        raise RuntimeError("broken")
    r.kind.found = broken
    r.turn()
    assert len(r.told()) == 1 and heard == [True]                       # the good one; one that can't be read counts as late
    beats = []
    beat, r.m.c._beat = r.m.c._beat, lambda: beats.append(1) or beat()
    r.turn()
    whole = len(beats)
    r.m.c.site_taps.tell = broken
    r.turn()
    assert len(beats) == 2 * whole


def test_a_line_discord_took_isnt_sent_again_while_the_ledger_is_busy(r):
    send, r.m.d.send = r.m.d.send, lambda *a, **kw: (_ for _ in ()).throw(DiscordError(0, "down"))
    r.hands()
    r.m.d.send = send
    r.m.clock.advance(seconds=31)
    ledger, tx, sent = r.m.ledger, r.m.ledger.tx, []

    def busy():
        raise LedgerBusy("busy")
    ledger.tx = busy
    r.m.c.site_taps.tell(sent.append)
    r.m.c.site_taps.tell(sent.append)
    ledger.tx = tx
    r.m.c.site_taps.tell(sent.append)
    r.m.c.site_taps.tell(sent.append)
    assert len(sent) == 1 and not ledger.db.execute("SELECT 1 FROM meta WHERE key LIKE 'site_tap_line:%'").fetchone()


def test_old_taps_are_forgotten_but_never_one_still_not_known(r):
    r.kind.end = RuntimeError("cut off")
    r.hands()
    r.kind.end = Word("sending", "On its way.")
    r.hands()
    r.turn(3 * 24 * 3600)
    r.hands()
    words = [json.loads(v.split(" ", 1)[1])["word"] for (v,) in r.m.ledger.db.execute(
        "SELECT value FROM meta WHERE key>='site_tap:' AND key<'site_tap;'")]
    assert sorted(words) == ["claimed", "sending"]

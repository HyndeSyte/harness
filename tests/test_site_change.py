"""A calendar change typed on his site (site_change.py): it always waits on a card, and his signed tap on the exact
change does it, once, as a tap in Discord would. Cain's link, Discord, his calendar and his device are fakes. All
names, keys and ids are invented."""
import pytest

from harness import render, site_change, site_taps
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import BOT, OWNER
from test_plain_commands import TZ, Morning, at, change
from test_site_press import SITE_ID, site_press
from test_site_taps import Road
from test_site_words import Device

pytestmark = pytest.mark.cain_builds
DENTIST = change("gmail", "add", "Dentist", dates="", start=at(15).isoformat(), end=at(16).isoformat())
LUNCH = change("gmail", "add", "Lunch", dates="", start=at(12).isoformat(), end=at(13).isoformat())


class Site(Road):
    """His site: what he types reaches the DM only as the link's copy, and Cain hands the change over with it."""

    def types(self, text, *changes):
        self.n += 1
        copy = str(80000 + self.n)
        self.m.d.hist.insert(0, {"id": copy, "content": f"From your site: {text}",
                                 "timestamp": self.m.clock().isoformat(), "author": {"id": BOT}})
        out = self.m.handover(paired=OWNER, message=copy, change={"changes": list(changes)})
        self.m.c.outbox.flush()
        return out

    def card(self):
        """The newest card the link holds that his site may show with Do it and Not now."""
        cards = self.m.link.cards
        return next(cards[c] for c in sorted(cards, reverse=True) if "site" in cards[c])

    def taps(self, answer="do", site=None, **kw):
        site = site or self.card()["site"]
        return self.hands(self.tap(kind="change", id=site["id"], answer=answer, strings=site["strings"], **kw))

    def events(self, title="Dentist"):
        return [e for e in self.m.gmail.events.values() if e.get("summary") == title and e.get("status") != "cancelled"]


@pytest.fixture
def s(ledger, tmp_path, clock):
    s = Site(Morning(ledger, tmp_path, clock))
    assert s.hands()["him"] == site_taps.NOT_CLEARED            # his device gets his thumbs up first
    s.d.thumbs_up(OWNER)
    return s


def test_what_he_types_on_his_site_always_waits_on_a_card_with_the_exact_change(s):
    out = s.types("add the dentist 3 to 4 today", DENTIST)
    assert out["status"] == "waiting for his tap" and not s.events(), out
    s.turn(5)
    s.turn(5)
    assert not s.events()                                       # the same handover with no tap: no write, ever
    card = s.card()
    assert [c["label"] for r in card["rows"] for c in r["components"]][:2] == ["Do it", "Not now"]
    site = card["site"]
    assert site["kind"] == "change" and site["answers"] == ["do", "not"]
    # The lines his page shows are the card's own: the event, the day and hours, and why it waits.
    shown = " ".join(site["strings"])
    assert "Dentist" in shown and "3" in shown and "typed this on your site" in shown, site
    text = s.m.c.ledger.db.execute("SELECT text FROM outbox WHERE kind='card' ORDER BY id DESC").fetchone()[0]
    lines = [x.strip() for x in render.plain(text).splitlines() if x.strip()]
    assert site["strings"][:len(lines)] == lines
    # Then everything the write rests on, with the day as a date, and the answers as they are worded.
    assert site["strings"][len(lines):] == [
        'Exactly: add "Dentist" on Gmail; starts 2026-11-11 15:00; ends 2026-11-11 16:00', "Answers: Do it / Not now"]


def test_typed_on_his_site_then_the_card_then_his_signed_tap_and_one_write(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    out = s.taps()
    assert out["status"] == "sending", out
    s.turn(5)
    assert len(s.events()) == 1
    assert any("Do it on your site" in x for x in s.told())
    again = s.m.handover(paired=OWNER, message=s.last)                   # the link asks again: the same word
    assert again["status"] == "sending" and len(s.events()) == 1
    assert s.taps()["status"] == "nothing"                               # a second tap on the card now used
    assert s.m.c.site_taps.kinds["change"].find(s.card()["site"]["id"]) is None
    s.turn(5)
    assert len(s.events()) == 1


def test_not_now_declines_and_nothing_is_written(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    assert s.taps("not")["status"] == "declined"
    s.turn(5)
    assert not s.events() and not s.told()


def test_a_tap_on_other_lines_than_the_app_sent_is_nothing(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site = s.card()["site"]
    out = s.taps(site={**site, "strings": site["strings"][:-1] + ["Add Dentist tomorrow"]})
    assert out["status"] == "nothing" and out["him"] == site_taps.NO_THING
    assert s.taps(site={**site, "id": "x" * 24})["status"] == "nothing"
    s.turn(5)
    assert not s.events()


def test_a_device_without_his_thumbs_up_or_taken_off_his_site_changes_nothing(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    assert s.taps(dev=Device(0xBAD))["status"] == "refused"
    assert s.taps(added=False)["status"] == "refused"
    s.turn(5)
    assert not s.events()


def test_an_event_changed_since_the_card_is_not_written_and_a_fresh_card_comes(s):
    from test_handover_round6 import HAIRCUT, MOVE_HAIRCUT, correct_haircut, seed_haircut
    seed_haircut(s.m)
    out = s.types("haircut moved to 10:30 today", MOVE_HAIRCUT)
    assert out["status"] == "waiting for his tap", out
    old = s.card()["site"]
    assert "Haircut" in " ".join(old["strings"])
    assert 'The event as it is now: "Haircut", 2026-11-11 10:00, Gmail' in old["strings"]
    correct_haircut(s.m)                                                 # moved on his phone since the card
    as_it_is = dict(s.m.gmail.events[HAIRCUT]["start"])
    s.taps()
    s.turn(5)
    s.m.c.outbox.flush()
    assert s.m.gmail.events[HAIRCUT]["start"] == as_it_is                # nothing written
    new = s.card()["site"]
    assert new["id"] != old["id"] and new["strings"] != old["strings"], (old, new)   # a fresh card, with its own id
    assert any("fresh card" in x for x in new["strings"])
    assert s.taps(site=old)["status"] == "nothing"                       # the old one is no card any more
    s.turn(5)
    assert s.m.gmail.events[HAIRCUT]["start"] == as_it_is
    assert s.taps()["status"] == "sending"                               # the fresh one takes his tap
    s.turn(5)
    assert s.m.gmail.events[HAIRCUT]["start"] != as_it_is


def test_an_unsigned_site_press_is_taken_until_a_signed_tap_was_seen_and_refused_after(s):
    # The App with today's link and page: the card is under Needs you, pressed by the link with no signed tap.
    s.types("add the dentist 3 to 4 today", DENTIST)
    out = s.m.send(Handover(kind="press", press=site_press(s.m, "Do it")))
    assert out["press"] == "ok", out
    s.turn(5)
    assert len(s.events()) == 1
    # Once a signed tap on a change was taken, the link's word alone is no longer enough for such a card.
    s.types("add a walk 5 to 6 today", change("gmail", "add", "Walk", dates="", start=at(17).isoformat(), end=at(18).isoformat()))
    assert s.taps("not")["status"] == "declined"
    s.types("add lunch 12 to 1 today", LUNCH)
    out = s.m.send(Handover(kind="press", press=site_press(s.m, "Do it", uid=SITE_ID + 7)))
    assert out["press"] == "refused" and out["said"] == site_change.UNSIGNED, out
    forged = {**site_press(s.m, "Do it", uid=SITE_ID + 8), "signed": "True"}          # all the link can send is text
    assert s.m.send(Handover(kind="press", press=forged))["press"] == "refused"
    s.turn(5)
    assert not s.events("Lunch")
    assert s.m.tap("Do it")["press"] == "ok"                                          # the card in Discord works as ever
    s.turn(5)
    assert len(s.events("Lunch")) == 1


def test_a_card_he_was_asked_in_discord_is_no_site_card_and_its_site_press_stays_as_it_was(s):
    from test_site_press import dentist_card
    s.m.ledger.set_meta(site_change.SEEN, "2026-11-11T00:00:00+00:00")
    dentist_card(s.m)
    assert all("site" not in c for c in s.m.link.cards.values())
    assert s.m.send(Handover(kind="press", press=site_press(s.m, "Add anyway")))["press"] == "ok"


def test_a_tap_stopped_halfway_is_settled_by_what_the_card_says(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    kind = s.m.c.site_taps.kinds["change"]
    press = kind.press

    def stops(p):
        raise RuntimeError("stopped")
    kind.press = stops
    assert s.taps()["status"] not in ("sending", "declined")
    kind.press = press
    out = s.m.handover(paired=OWNER, message=s.last)                     # nothing was done, and it says so
    assert out["status"] == "error" and out["him"] == site_change.NOT_DONE and not s.events(), out
    assert s.taps()["status"] == "sending"                               # the card is still open for a new tap


def test_a_device_taken_off_between_the_tap_and_the_write_changes_nothing(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site, reads = s.card()["site"], []
    proof = s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"])
    copy = s.copy(proof)

    def then_gone(c):
        reads.append(c)
        return proof if len(reads) == 1 else {**proof, "added": False}   # added at the first look, gone at the second
    s.m.link.site_proof = then_gone
    out = s.m.handover(paired=OWNER, message=copy)
    assert out["status"] == "refused" and len(reads) == 2, out
    s.turn(5)
    assert not s.events() and s.m.c.site_taps.kinds["change"].find(site["id"]) is not None   # the card is still open


def test_the_card_in_discord_and_the_tap_at_the_same_moment_only_one_wins_both_ways_round(s):
    kind, now = s.m.c.site_taps.kinds["change"], s.m.c.ledger.now
    # His signed tap first: from the write that keeps its id, the card in Discord and a second tap both lose.
    s.types("add the dentist 3 to 4 today", DENTIST)
    site = s.card()["site"]
    first = site_taps.read(s.tap(kind="change", id=site["id"], answer="not", strings=site["strings"]))
    with s.m.c.ledger.tx() as db:
        assert kind.claim(first, db) == ""
    out = s.m.tap("Do it")
    assert out["press"] == "refused" and out["said"] == site_change.HELD, out
    second = site_taps.read(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"], nonce="77" * 16))
    with s.m.c.ledger.tx() as db:
        assert kind.claim(second, db) == site_taps.Word("nothing", site_change.GONE)
    assert kind.act(first, lambda: "") == site_taps.Word("declined")
    s.turn(5)
    assert not s.events()
    # The card in Discord first: the tap finds no open card.
    s.types("add lunch 12 to 1 today", LUNCH)
    assert s.m.tap("Not now")["press"] == "ok"
    assert s.taps()["status"] == "nothing"
    s.turn(5)
    assert not s.events("Lunch")


def test_a_tap_that_ends_in_nothing_done_gives_the_card_back(s):
    s.types("add the dentist 3 to 4 today", DENTIST)
    site = s.card()["site"]
    kind = s.m.c.site_taps.kinds["change"]
    tap = site_taps.read(s.tap(kind="change", id=site["id"], answer="do", strings=site["strings"]))
    with s.m.c.ledger.tx() as db:
        kind.claim(tap, db)
    out = kind.act(tap, lambda: "I couldn't read your thumbs up for that device in Discord")
    assert out.word == "refused" and "still open" in out.him and not s.events()
    assert s.m.tap("Do it")["press"] == "ok"                             # one failed read of Discord locks nothing
    s.turn(5)
    assert len(s.events()) == 1

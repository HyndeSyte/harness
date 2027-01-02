"""A device's whole life with his calendar, from nothing, with both real halves: the calendar App (site_guard.py and what
it hooks into) and Cain's link (cain/tests/pair-link.ts runs it with bun). Discord, the calendar and the devices are
stand-ins. All names, keys and ids are made up or made on the spot."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from harness import choices, site_guard, site_taps, site_words
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import Morning
from test_site_change import BOT, DENTIST, LUNCH
from test_site_guard import Guarded
from test_site_press import dentist_card
from test_site_press_device import CHECKED, NOTHINGS, UNDOS, WRITES, restart

BUN = shutil.which("bun")
pytestmark = [pytest.mark.cain_builds, pytest.mark.skipif(not BUN, reason="needs bun for the link's half")]


class Pair(Guarded):
    """Guarded, but what the link says and what a device signs come from the real link."""

    def __init__(self, m):
        super().__init__(m)
        self.link = subprocess.Popen([BUN, str(Path(__file__).parents[1] / "cain/tests/pair-link.ts")], text=True,
                                     encoding="utf-8", stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        m.link.site_proof = lambda copy: self.asks("/site-proof", copy)
        m.link.site_from = lambda copy: (self.asks("/site-from", copy) or {}).get("device")
        m.link.typed_after = lambda copy: [x or "" for x in self.asks("/site-from", copy)["after"]]

    def order(self, do, **kw):
        self.link.stdin.write(json.dumps({"do": do, "now": int(self.m.clock().timestamp() * 1000), **kw}) + "\n")
        self.link.stdin.flush()
        if do == "word":
            return None
        while {"hand", "press"} & (out := json.loads(self.link.stdout.readline())).keys():     # for the App, mid-order
            if "press" in out:
                self.pressed = {**out["press"], "message_id": self.at or out["press"]["message_id"]}
                got = self.m.send(Handover(kind="press", press=self.pressed))
                self.press_word = got.get("press")
                self.m.c.outbox.flush()
                self.order("word", word={k: got.get(k, "") for k in ("status", "press", "said")})
                continue
            self.word = self.hears(out["hand"], out["text"])
            self.order("word", word={"status": self.word["status"], "him": self.word.get("him", "")})
        assert "ok" in out, out
        return out["ok"]

    def asks(self, path, copy):
        got = self.order("asks", path=f"{path}?m={copy}")
        return got["body"] if got["status"] == 200 else None

    def hears(self, copy, text, **more):
        self.m.d.hist.insert(0, {"id": copy, "content": text,
                                 "timestamp": self.m.clock().isoformat(), "author": {"id": BOT}})
        out = self.m.handover(paired=OWNER, message=copy, **more)
        self.m.c.outbox.flush()
        return out

    def says(self, dev, text, *changes):
        self.m.clock.advance(seconds=20)
        got = self.order("types", dev=dev, text=text)
        return self.hears(got["copy"], got["text"], change={"changes": list(changes)})

    def answers(self, dev, card=None):
        self.m.clock.advance(seconds=20)
        self.word = None
        self.order("taps", dev=dev, answer="do", card=card or self.card()["site"])
        self.turn(5)
        self.turn(5)
        return self.word                                         # what the App told the link of this tap

    def button_there(self, dev, label, minted=None, signed=None):
        """A card's own button, pressed on his site: what the site shows of it. `minted`: a button of any kind."""
        self.m.clock.advance(seconds=20)
        self.at, rows, text = None, None, "A card of his"
        if minted:
            rows = [{"type": 1, "components": [{"type": 2, "style": 1, "label": label, "custom_id": minted}]}]
        else:
            card = next(c for c in sorted(self.m.link.cards, reverse=True)
                        if any(b["label"] == label for r in self.m.link.cards[c]["rows"] for b in r["components"]))
            self.at, rows, text = str(card), self.m.link.cards[card]["rows"], self.m.link.cards[card]["text"]
        got = self.order("answers", dev=dev, text=text, rows=rows, label=label, signed=signed)
        self.turn(5)
        self.turn(5)
        return (got or {}).get("state"), (got or {}).get("why")     # None: the link dropped it

    def button(self, by=None):
        """Remove this device, under the newest line that has it, as Discord tells the link."""
        id, custom, content = self.buttons("Remove this device")[-1]
        got = self.order("presses", id=str(id), content=content, by=by,
                         rows=[{"type": 1, "components": [{"type": 2, "style": 4, "label": "Remove this device", "custom_id": custom}]}])
        if got["press"]:
            self.m.send(Handover(kind="press", press=got["press"]))
            self.m.c.outbox.flush()
        return got["said"]


@pytest.fixture
def p(ledger, tmp_path, clock):
    p = Pair(Morning(ledger, tmp_path, clock))
    yield p
    p.link.stdin.close()
    p.link.wait(20)


def test_from_no_device_to_a_change_to_the_button_to_a_change_refused(p):
    phone = p.order("device", label="Safari on iPhone")
    p.order("device", label="Chrome on Windows")
    p.says(0, "add the dentist 3 to 4 today", DENTIST)
    assert p.answers(0)["him"] == site_taps.NOT_CLEARED and not p.events()      # no device may, until he says so
    assert site_words.code(phone) in p.asked()[0] and "Let this device change your calendar" in p.asked()[0]
    p.d.thumbs_up(OWNER)
    assert p.answers(0)["status"] == "sending" and len(p.events()) == 1         # his thumbs up, then his tap: one change
    line = p.told()[-1]
    assert line.startswith("From your site on Safari on iPhone") and 'Add "Dentist"' in line

    p.says(0, "add lunch 12 to 1 today", LUNCH)
    card = p.card()["site"]
    assert p.button(by="333").startswith("refused") and "Removed." not in p.seen_last()      # nobody else's tap
    assert p.button() == p.button() == "to specialist"
    removed = [x for x in p.m.seen() if x.startswith("Removed. Safari on iPhone")]
    assert len(removed) == 1 and "The change still waiting for your tap is closed too." in removed[0]
    assert p.answers(0, card)["status"] != "sending" and not p.events("Lunch")  # the card died with it
    p.says(0, "add lunch 12 to 1 today", LUNCH)
    assert p.answers(0)["status"] == "refused" and not p.events("Lunch")        # and no new card takes its tap
    assert len(p.events()) == 1

    p.m.clock.advance(minutes=20)
    p.answers(1)                                                                # another device is asked about by itself
    assert site_words.code(phone) not in p.asked()[-1] and "Chrome on Windows" in p.asked()[-1] and not p.events("Lunch")


# -- a card's own button, on a card that began in Discord ------------------------------------------------------------

def stands(p, how, monkeypatch):
    """Two devices his App knows, and the first one good, removed, paused or never given his thumbs up."""
    p.order("device", label="Safari on iPhone")
    p.says(0, "add lunch 12 to 1 today", LUNCH)
    p.answers(0)                                                                # he is asked for a thumbs up
    if how != "no thumbs up":
        p.d.thumbs_up(OWNER)
        if how == "paused":
            monkeypatch.setattr(site_guard, "LIMIT", 1)
        assert p.answers(0)["status"] == "sending" and len(p.events("Lunch")) == 1
    if how == "removed":
        assert p.button() == "to specialist"
    if how == "paused":
        p.says(0, "add the dentist 3 to 4 today", DENTIST)
        assert p.answers(0)["status"] == "refused" and p.buttons("Go on")
    p.m.clock.advance(minutes=20)
    restart(p)                                                                  # the App forgets nothing of it


WHY = {"removed": "You removed this device in Discord", "paused": "This device is paused. Answer in Discord",
       "no thumbs up": "This device needs your thumbs up in Discord first"}


@pytest.mark.card_only
@pytest.mark.parametrize("how", ["good", "removed", "paused", "no thumbs up"])
def test_a_discord_cards_button_tapped_on_his_site_writes_only_for_a_device_that_may(p, monkeypatch, how):
    stands(p, how, monkeypatch)
    dentist_card(p.m)
    n = len(p.events("Dentist"))
    state, why = p.button_there(0, "Add anyway")
    assert p.pressed["device"]["id"] and p.pressed["app"] == "site"             # the link's own body names the device
    if how == "good":
        assert (state, len(p.events("Dentist"))) == ("applied", n + 1), why
        return
    assert state != "applied" and len(p.events("Dentist")) == n and p.m.link.cards, why
    assert why == WHY[how]                                                      # under his tap, on his site
    assert p.m.tap("Add anyway")["press"] == "ok" and len(p.events("Dentist")) == n + 1     # in Discord, as ever


@pytest.mark.parametrize("how", ["good", "removed", "paused", "no thumbs up"])
def test_every_kind_of_button_as_the_link_really_presses_it(p, monkeypatch, how):
    stands(p, how, monkeypatch)
    stops = {"good": set(), "removed": choices.KINDS, "paused": WRITES | CHECKED,
             "no thumbs up": WRITES | UNDOS | CHECKED}[how]
    assert NOTHINGS | UNDOS | WRITES | CHECKED == choices.KINDS
    for kind in sorted(choices.KINDS):
        nonce = choices.mint(p.m.c.ledger, kind=kind, target="run mail" if kind == "invite_test" else "x", chat_id=OWNER, ttl_s=3600)
        n = len(p.events("Dentist")) + len(p.events("Lunch"))
        p.button_there(0, "Do it", minted=f"k:{choices.callback_data(nonce)}")
        stopped = p.press_word in ("device_removed", "device_paused", "device_thumbs_up")
        assert stopped == (kind in stops), (kind, p.press_word)
        assert len(p.events("Dentist")) + len(p.events("Lunch")) == n


@pytest.mark.card_only
def test_a_tap_signed_by_another_key_never_reaches_the_app(p, monkeypatch):
    stands(p, "good", monkeypatch)
    p.order("device", label="Chrome on Windows")
    dentist_card(p.m)
    p.pressed = None
    assert p.button_there(0, "Add anyway", signed=1)[0] != "applied" and p.pressed is None and not p.events("Dentist")

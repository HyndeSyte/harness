"""A device's whole life with his calendar, from nothing, with both real halves: the calendar App (site_guard.py and what
it hooks into) and Cain's link (cain/tests/pair-link.ts runs it with bun). Discord, the calendar and the devices are
stand-ins. All names, keys and ids are made up or made on the spot."""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from harness import site_taps, site_words
from harness.handover import Handover
from fake_caldav import no_network  # noqa: F401  (autouse)
from test_discord_keeper import OWNER
from test_plain_commands import Morning
from test_site_change import BOT, DENTIST, LUNCH
from test_site_guard import Guarded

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

    def order(self, do, **kw):
        self.link.stdin.write(json.dumps({"do": do, "now": int(self.m.clock().timestamp() * 1000), **kw}) + "\n")
        self.link.stdin.flush()
        if do == "word":
            return None
        while "hand" in (out := json.loads(self.link.stdout.readline())):       # a tap for the App, mid-order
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

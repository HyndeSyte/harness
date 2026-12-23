"""0.29.5: a school's or teacher's mail that moves or calls off a date on Family gets one card, and one tap does it.

The whole road, as shipped (Cain in front): a raw email over a fake IMAP, the card in his chat, his tap, calendar_change's
write to a fake iCloud, its receipt and its Undo. The model's reading is a table, as in test_school_dates.py. Today is
Wed Nov 11, 2026, 7:30 AM. All names, schools and addresses are invented."""
import json
import re
from datetime import date

import pytest

from harness import school_dates
from harness.mail_dates import MailDates, Mailbox
from harness.school_dates import says
from fake_caldav import FAMILY_PATH, no_network  # noqa: F401  (autouse)
from fakes import SyncExecutor
from test_discord_keeper import OWNER
from test_mail_dates import Engine
from test_plain_commands import GMAIL, TZ, Morning
from test_school_dates import OFFICE, TEACHER, Inbox, item, raw

pytestmark = pytest.mark.cain_builds
STRANGER = "x@other.example"


class Home:
    """His mail, his chat and both calendars, with the school's office let through before."""
    def __init__(self, ledger, tmp_path, clock):
        self.m = Morning(ledger, tmp_path, clock)
        self.ledger, self.clock, self.icloud, self.c = ledger, clock, self.m.icloud, self.m.c
        self.inbox, self.engine = Inbox(), Engine()
        self.data = tmp_path / "data"
        self.data.mkdir()
        self.md = MailDates(ledger, self.m.gmail, SyncExecutor(), address=lambda: GMAIL, password=lambda: "abcdefghijklmnop",
                            engine_fn=lambda: self.engine, writes_on=lambda: True, tz=TZ, sleep=lambda s: None,
                            mailbox=lambda a, p: Mailbox(a, p, connect=lambda: self.inbox), family=self.m.client,
                            data_dir=str(self.data))
        self.md.bind(int(OWNER))
        self.md.to_family, self.md.change_family = self.c._mail_to_family, self.c._mail_change
        self.c.calendar_change.taps_off = True
        self.c.mail_dates = self.c.callbacks.mail_dates = self.md
        ledger.set_meta(school_dates.SENDER + OFFICE, "1")
        self.icloud.events.clear()
        self.shown = 0

    def tick(self, n=3, **later):
        for _ in range(n):
            self.clock.advance(**(later or {"minutes": 2}))
            self.c.tick()

    def mail(self, subject, text, *items, frm=OFFICE, **kw):
        n = len(self.inbox.mail) + 1
        self.inbox.mail[n] = raw(n, subject, text, frm, **kw)
        self.engine.answers[subject] = list(items)
        self.clock.advance(minutes=6)
        self.tick(4)

    def puts(self, *items, **kw):
        """A newsletter's list puts these on, with no tap."""
        def line(it):
            d, h = date.fromisoformat(it["date"]), it["time"] and int(it["time"][:2])
            return f"{d:%b} {d.day}: {it['what']}" + (f", {h % 12 or 12}:{it['time'][3:]} {'AP'[h > 11]}M" if h else "")
        gone = [item("Acorn hunt", "2026-10-01"), item("Cider stand", "2026-10-02")]
        self.mail(f"School news {len(self.inbox.mail)}", "\n".join(map(line, [*items, *gone])), *items, *gone, **kw)
        self.new()

    def family(self):
        out = []
        for _, ics in self.icloud.events.values():
            line = {x.split(":")[0].split(";")[0]: x.split(":", 1)[1] for x in ics.split("\r\n") if ":" in x}
            out.append(f"{line['DTSTART']} {line['SUMMARY']}")
        return sorted(out)

    def new(self):
        """What he was sent since the last look: [(text, labels)]."""
        cards = [self.m.link.cards[c] for c in sorted(self.m.link.cards)]
        texts, out = self.m.seen(), []
        for i in range(self.shown, len(cards)):
            out.append((texts[i], [b["label"] for r in cards[i]["rows"] for b in r["components"] if b["label"] != "Stop"]))
        self.shown = len(cards)
        return out

    def tap(self, label):
        self.m.tap(label)
        self.tick(4)


@pytest.fixture
def h(ledger, tmp_path, clock):
    return Home(ledger, tmp_path, clock)


def concert(day="2026-12-10", time="18:30", **kw):
    return item("Winter concert", day, time, **kw)


ON, NEW = "20261210T233000Z On: Winter concert", "20261215T233000Z On: Winter concert"
MOVED = ("The winter concert has moved from Dec 10 to Dec 15.", concert("2026-12-15", "", moved=True, was="2026-12-10"))
OFF = ("The winter concert on December 10 is cancelled.", concert(time="", cancelled=True))


def test_a_move_is_one_card_and_one_tap_and_undo_puts_it_back(h):
    h.puts(concert())
    before = dict(h.icloud.events)
    assert h.family() == [ON]
    h.mail("Concert", *MOVED)
    [(card, labels)] = h.new()
    assert h.family() == [ON] and labels == ["Move it", "Leave it"]
    assert "Now: Thu Dec 10 at 6:30 PM: On: Winter concert\nNew: Tue Dec 15 at 6:30 PM: On: Winter concert\n" in card
    assert "gives no new time" in card and MOVED[0].rstrip(".") in card and OFFICE in card
    h.tap("Move it")
    said, labels = h.new()[-1]
    assert h.family() == [NEW] and said.startswith("Done.") and labels == ["Undo"]
    h.tap("Undo")
    assert h.family() == [ON] and {k: v[1] for k, v in h.icloud.events.items()}.keys() == before.keys()


def test_a_cancellation_is_one_card_and_one_tap_and_undo_puts_it_back(h):
    h.puts(concert())
    [body] = [e[1] for e in h.icloud.events.values()]
    h.mail("Concert", *OFF)
    [(card, labels)] = h.new()
    assert h.family() == [ON] and labels == ["Take it off", "Leave it"] and "calls this off" in card
    h.tap("Take it off")
    assert h.family() == [] and h.new()[-1][1] == ["Undo"]
    h.tap("Undo")
    assert [e[1] for e in h.icloud.events.values()] == [body]

"""0.29.5: a school's or teacher's mail that moves or calls off a date on Family gets one card, and one tap does it.

The whole road, as shipped (Cain in front): a raw email over a fake IMAP, the card in his chat, his tap, calendar_change's
write to a fake iCloud, its receipt and its Undo. The model's reading is a table, as in test_school_dates.py. Today is
Wed Nov 11, 2026, 7:30 AM. All names, schools and addresses are invented."""
import json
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


def test_leave_it_changes_nothing_and_the_same_news_again_doesnt_ask_again(h):
    h.puts(concert())
    h.mail("Concert", *MOVED)
    h.new()
    h.tap("Leave it")
    assert "Left Family as it is" in h.new()[-1][0]
    h.mail("Concert reminder", *MOVED, frm=TEACHER)
    assert h.family() == [ON] and h.new() == []


@pytest.mark.parametrize("text, it", [
    ("The rehearsal is now December 14.", item("Winter concert rehearsal", "2026-12-14", moved=True)),
    ("The winter concert rehearsal on December 10 is cancelled. The concert is still on.",
     item("Winter concert rehearsal", "2026-12-10", cancelled=True)),
    ("The winter concert rehearsal on December 10 is cancelled.", concert(cancelled=True)),       # misread
    ("The rehearsal for the winter concert on Dec 10 is cancelled.", concert(cancelled=True)),    # misread
    ("Picture day is cancelled, and the winter concert is December 10.", concert(cancelled=True)),    # misread
    ("The winter concert on December 11 is cancelled.", concert("2026-12-11", "", cancelled=True)),
    ("The winter concert on December 10, 2027 is cancelled.", concert(cancelled=True)),
    ("The winter concert on Friday, December 10 is cancelled.", concert(cancelled=True)),
    ("Tomorrow's winter concert is cancelled.", concert("2026-11-12", "", cancelled=True)),
    ("The winter concert on December 10 at 7:30 PM is cancelled.", concert(time="19:30", cancelled=True)),
    ("If it snows, the winter concert on December 10 is cancelled.", concert(cancelled=True)),
    ("The winter concert on December 10 will not be cancelled.", concert(cancelled=True)),
    ("The winter concert has moved from Dec 10 to Dec 15.", concert("2026-12-15", "", moved=True, was="2026-12-09")),
    ("The winter concert has moved from Dec 11 to Dec 15.", concert("2026-12-15", "", moved=True, was="2026-12-10")),
    ("The winter concert is put off a week.", concert("2026-12-17", "", moved=True, sure=False)),
    ("The winter concert has moved to Dec 15-16.", concert("2026-12-15", "", moved=True)),
])
def test_what_may_be_about_something_else_only_says_so(h, text, it):
    h.puts(concert())
    h.mail("Concert news", text, it)
    [(said, labels)] = h.new()
    assert "I haven't changed Family" in said and labels == (["Apply", "Leave it"] if it["rescheduled"] else [])


@pytest.mark.parametrize("kw", [{"frm": STRANGER}, {"proven": False}, {"extra": "In-Reply-To: <a@b.example>\r\n"}])
@pytest.mark.parametrize("news", [MOVED, OFF])
def test_only_the_same_schools_own_proven_mail_offers_it(h, news, kw):
    h.puts(concert())
    h.mail("Concert", *news, **kw)
    [(said, labels)] = h.new()
    assert "I haven't changed Family" in said and "Take it off" not in labels and "Move it" not in labels


def test_two_that_fit_are_both_left_unless_the_mail_writes_the_day(h):
    h.puts(item("Spirit day", "2026-11-20"))
    h.puts(item("Spirit day", "2026-12-04"))
    both = h.family()
    h.mail("Spirit", "Spirit day has moved to Dec 18.", item("Spirit day", "2026-12-18", moved=True))
    assert "I haven't changed Family" in h.new()[0][0]
    h.mail("Spirit off", "Spirit day on Nov 20 is cancelled.", item("Spirit day", "2026-11-20", cancelled=True))
    assert h.new()[0][1] == ["Take it off", "Leave it"] and h.family() == both
    h.tap("Take it off")
    assert h.family() == ["20261204 On: Spirit day"]


def seed(h, title, day="20261210"):
    h.icloud.seed(FAMILY_PATH + "hers.ics", "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:x", "BEGIN:VEVENT", "UID:hers", "DTSTAMP:20261001T120000Z",
        f"DTSTART:{day}T233000Z", f"DTEND:{day}T235900Z", f"SUMMARY:{title}", "END:VEVENT", "END:VCALENDAR", ""]))


@pytest.mark.parametrize("ours, title", [(False, "Winter concert"), (True, "Winter concert"), (True, "Winter concert, Gran too")])
def test_an_event_someone_else_put_on_is_never_offered_and_makes_ours_unclear(h, ours, title):
    if ours:
        h.puts(concert())
    seed(h, title)
    h.mail("Concert", *OFF)
    assert "I haven't changed Family" in h.new()[0][0]


def test_someones_edit_is_said_on_the_card_and_undo_brings_it_back(h):
    h.puts(concert())
    [path] = h.icloud.events
    h.icloud.human_edit(path, "END:VEVENT", "DESCRIPTION:Bring flowers\r\nEND:VEVENT")
    h.mail("Concert", *OFF)
    assert "Someone changed this event on Family since I put it on" in h.new()[0][0]
    h.tap("Take it off")
    assert h.family() == []
    h.tap("Undo")
    assert "Bring flowers" in h.icloud.events[path][1]


def test_an_event_changed_after_the_card_is_left_alone(h):
    h.puts(concert())
    h.mail("Concert", *OFF)
    [path] = h.icloud.events
    h.icloud.human_edit(path, "END:VEVENT", "DESCRIPTION:Bring flowers\r\nEND:VEVENT")
    h.tap("Take it off")
    assert h.family() == [ON] and "It changed on Family since the card" in h.new()[-1][0]


def test_a_new_day_already_there_takes_only_the_old_one_off(h):
    h.puts(concert())
    seed(h, "Winter concert", "20261215")
    h.mail("Concert", *MOVED)
    assert "on Family already" in h.new()[0][0]
    h.tap("Move it")
    assert h.family() == ["20261215T233000Z Winter concert"]


def test_a_date_that_went_on_from_its_card_moves_and_moves_again(h):
    h.mail("Trip", "The farm trip is Nov 20 at 9 AM.", item("Farm trip", "2026-11-20", "09:00"))
    h.new()
    h.tap("Apply")
    assert h.family() == ["20261120T140000Z On: Farm trip"]
    for n, day in enumerate(("Nov 23", "Nov 24")):
        h.mail(f"Trip {n}", f"The farm trip is now {day} at 10 AM.",
               item("Farm trip", f"2026-11-{day[4:]}", "10:00", moved=True))
        h.new()
        h.tap("Move it")
    assert h.family() == ["20261124T150000Z On: Farm trip"]


def test_a_postponement_with_no_day_and_a_whole_day_event(h):
    h.puts(item("Book fair", "2026-12-07"))
    h.mail("Fair", "The book fair is postponed. A new date will follow.",
           item("Book fair", "2026-11-11", cancelled=True, sure=False))
    [(card, labels)] = h.new()
    assert "puts this off, with no new day" in card and labels == ["Take it off", "Leave it"]
    h.tap("Take it off")
    assert h.family() == []


def test_a_cancellation_not_marked_as_school_mail_is_still_said(h):
    h.puts(concert())
    h.mail("School concert", OFF[0], concert(time="", cancelled=True, school=False))
    [(said, labels)] = h.new()
    assert said.startswith("An email calls this off. I haven't changed Family:") and labels == [] and h.family() == [ON]


def test_a_listed_schools_mail_is_read_whatever_its_subject_and_name(h):
    text, it = "Hat day is Nov 20.", item("Hat day", "2026-11-20")
    h.mail("Hats", text, it, name="Rae Lane", frm="r.lane@oak.example")
    assert h.new() == []
    (h.data / "options.json").write_text(json.dumps({"school_senders": "oak.example"}))
    h.mail("Hats again", text, it, name="Rae Lane", frm="r.lane@oak.example")
    assert len(h.new()) == 1


def test_calendars_that_cant_be_read_wait_and_a_tap_says_so_in_the_end(h):
    h.puts(concert())
    h.icloud.down = True
    h.mail("Concert", *OFF)
    assert h.new() == []
    h.icloud.down = False
    h.tick()
    assert h.new()[0][1] == ["Take it off", "Leave it"]
    h.icloud.down = True
    h.m.tap("Take it off")
    h.tick(minutes=40)
    assert "I couldn't read Family" in " ".join(t for t, _ in h.new())
    h.icloud.down = False
    h.tick()
    assert h.family() == [ON]


@pytest.mark.parametrize("text, ok", [
    ("The winter concert has been postponed. It will now be Dec 17.", 2), ("Due to snow, our winter concert is cancelled.", 1),
    ("Winter concert | was Dec 10 | now Dec 15", 1), ("We have moved the winter concert to Dec 15.", 1),
    ("The new date for the winter concert is Dec 15.", 0), ("Winter concert CANCELLED", 1),
    ("Unfortunately we must cancel the winter concert.", 1), ("The winter concert will not take place on Dec 10.", 1),
    ("Winter concert: dress rehearsal moved to Dec 9", 0), ("Grade 5 winter concert is cancelled.", 0),
    ("Tickets for the winter concert are now on sale.", 0), ("The winter concert may be moved to Dec 15.", 0),
    ("The winter concert and the gala are cancelled.", 0), ("The winter concert is not cancelled.", 0),
    ("The winter concert has been moved to Dec 15 through Dec 17.", 0)])
def test_the_words_that_tell_a_change_of_this_very_thing(text, ok):
    assert len(says(text, "Winter concert")) == ok

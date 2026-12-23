"""0.29.5: a school's own mail that moves or calls off a date on Family gets one card, and one tap does it.

On test_school_dates.py's rig, with calendar_change.py really writing and undoing, as shipped (Cain in front)."""
import json

import pytest

from harness.calendar_change import CalendarChange
from harness.school_dates import says
from test_family_add import on, rig  # noqa: F401
from test_family_copy import GMAIL, TZ
from test_family_gmail import g  # noqa: F401
from test_school_dates import (CONCERT, CONCERT_TEXT, PUT, TEACHER, concert, family, get, item, no_network, s,  # noqa: F401
                               seed, tap, tick, told)

pytestmark = pytest.mark.cain_builds
MOVED = ("The winter concert has moved from Dec 10 to Dec 15.", concert("2026-12-15", moved=True, was="2026-12-10"))
OFF = ("The winter concert on December 10 is cancelled.", concert(cancelled=True))
KEPT = "I haven't changed Family"


@pytest.fixture
def h(s):  # noqa: F811
    """Winter concert is on Family, from the school's own list."""
    cc = s.c.calendar_change = s.c.runner.calendar_change = CalendarChange(
        s.ledger, s.fa.client, s.client, enabled=lambda: True, address=lambda: GMAIL, tz=TZ)
    cc.bind(1)
    cc.taps_off = True
    run, ours = s.md.run, s.md.on_choice
    s.md.run = lambda *, paused: (run(paused=paused), cc.run_pending(paused=paused))
    s.md.on_choice = lambda kind, target: (cc.on_choice if kind.startswith("calendar") else ours)(kind, target)
    s.md.to_family, s.md.school.change = s.c._mail_to_family, s.c._mail_change
    get(s, "Winter concert", CONCERT_TEXT, CONCERT)
    told(s)
    assert family(s) == PUT
    return s


def news(h, text, it, **kw):
    """A mail's one message to him, and its buttons."""
    get(h, f"News {len(h.inbox.mail)}", text, it, running=True, **kw)
    [out] = told(h)
    return out


def edit(h):
    """Someone's note on it."""
    h.icloud.human_edit(next(iter(h.icloud.events)), "END:VEVENT", "DESCRIPTION:Bring flowers\r\nEND:VEVENT")


@pytest.mark.parametrize("mail, label, after, says_", [
    (MOVED, "Move it", ["20261215T233000Z On: Winter concert"],
     "Now: Thu Dec 10 at 6:30 PM: On: Winter concert\nNew: Tue Dec 15, same time: On: Winter concert\n"),
    (OFF, "Take it off", [], "calls this off. Take it off Family?</b>\nThu Dec 10 at 6:30 PM: On: Winter concert\n")])
def test_one_card_one_tap_and_one_undo_with_someones_edit_kept(h, mail, label, after, says_):
    edit(h)
    card, labels = news(h, *mail, frm=TEACHER)
    assert family(h) == PUT and labels == [label, "Leave it"] and says_ in card
    assert "Someone changed this event" in card and f"\u201c{mail[0]}\u201d" in card and TEACHER in card
    tap(h, label)
    [(said, labels)] = told(h)
    assert family(h) == after and said.startswith("<b>Done.</b>") and labels == ["Undo"]
    tap(h, "Undo")
    assert family(h) == PUT and "Bring flowers" in str(h.icloud.events)


def test_leave_it_changes_nothing_and_the_same_news_doesnt_ask_again(h):
    assert "Someone changed" not in news(h, *MOVED)[0]
    assert tap(h, "Leave it") == "Left Family as it is."
    get(h, "Again", *MOVED, running=True)
    assert family(h) == PUT and told(h) == []


@pytest.mark.parametrize("text, it", [
    ("The winter concert rehearsal on December 10 is cancelled.", item("Winter concert rehearsal", "2026-12-10", cancelled=True)),
    ("The winter concert on December 10, 2027 is cancelled.", concert(cancelled=True)),
    ("The winter concert on Friday, December 10 is cancelled.", concert(cancelled=True)),
    ("Tomorrow's winter concert is cancelled.", concert("2026-10-22", cancelled=True)),
    ("The winter concert on December 10 at 7:30 PM is cancelled.", concert(time="19:30", cancelled=True)),
    (MOVED[0], concert("2026-12-15", moved=True, was="2026-12-09")),
    ("The winter concert is put off a week.", concert("2026-12-17", moved=True, sure=False)),
    ("The winter concert on December 10 is postponed.", concert(moved=True))])
def test_what_may_be_another_event_or_day_is_only_said(h, text, it):
    said, labels = news(h, text, it)
    assert KEPT in said and labels == (["Apply", "Leave it"] if it["rescheduled"] else [])


@pytest.mark.parametrize("kw", [{"frm": "x@other.example"}, {"proven": False}, {"extra": "In-Reply-To: <a@b.example>\r\n"}])
def test_only_the_same_schools_own_proven_mail_offers_it(h, kw):
    assert KEPT in news(h, *MOVED, **kw)[0] and KEPT in news(h, *OFF, **kw)[0]


@pytest.mark.parametrize("title, day", [("Winter concert", 10), ("Winter concert, Gran too", 10), ("Winter concert", 15)])
def test_one_someone_else_put_on_makes_it_unclear(h, title, day):
    seed(h, title, f"DTSTART;VALUE=DATE:202612{day}", f"DTEND;VALUE=DATE:202612{day + 1}")
    assert KEPT in news(h, *MOVED)[0]


def test_two_by_one_name_need_the_day_written(h):
    for day in ("20", "27"):
        get(h, f"List {day}", f"Spirit day is Nov {day}.", item("Spirit day", f"2026-11-{day}"))
    told(h)
    assert KEPT in news(h, "Spirit day is cancelled.", item("Spirit day", "2026-11-20", cancelled=True))[0]
    news(h, "Spirit day on Nov 20 is cancelled.", item("Spirit day", "2026-11-20", cancelled=True))
    tap(h, "Take it off")
    assert family(h) == ["20261127 On: Spirit day", *PUT]


def test_an_event_changed_after_the_card_is_left_alone(h):
    news(h, *OFF)
    edit(h)
    tap(h, "Take it off")
    assert family(h) == PUT and "It changed on Family since the card" in told(h)[-1][0]


def test_a_date_from_a_card_of_its_own_moves_and_moves_again(h):
    news(h, "The farm trip is Nov 20 at 9 AM.", item("Farm trip", "2026-11-20", "09:00"))
    tap(h, "Apply")
    told(h)
    for day in ("23", "24"):
        news(h, f"The farm trip is now Nov {day} at 10 AM.", item("Farm trip", f"2026-11-{day}", "10:00", moved=True))
        tap(h, "Move it")
        told(h)
    assert family(h) == ["20261124T150000Z On: Farm trip", *PUT]


def test_a_postponement_with_no_day_can_come_off(h):
    card, labels = news(h, "The winter concert is postponed.", concert("2026-10-21", cancelled=True, sure=False))
    assert "puts this off, with no new day" in card and labels == ["Take it off", "Leave it"]


def test_a_listed_schools_mail_is_read_whatever_its_subject(h):
    for n, listed in enumerate(("", "oak.example")):
        (h.data / "options.json").write_text(json.dumps({"school_senders": listed}))
        get(h, f"Hats {n}", "Hat day is Nov 20.", item("Hat day", "2026-11-20"), name="Rae", frm="r.lane@oak.example")
        assert len(told(h)) == n


def test_family_that_cant_be_read_waits_at_the_card_and_at_the_tap(h):
    h.icloud.down = True
    get(h, "Concert", *OFF, running=True)
    assert told(h) == []
    h.icloud.down = False
    tick(h, minutes=2)
    told(h)
    h.icloud.down = True
    tap(h, "Take it off")
    assert family(h) == PUT
    h.icloud.down = False
    tick(h, minutes=2)
    assert family(h) == []


def test_family_that_stays_unread_is_said(h):
    h.icloud.down = True
    get(h, "Concert", *OFF, running=True)
    tick(h, hours=2)
    assert KEPT in told(h)[0][0]


@pytest.mark.parametrize("ok, text", [
    (1, "It will now be Dec 17. The # has been postponed. It will now be Dec 17."), (1, "Due to snow, our # is cancelled."),
    (1, "# | was Dec 10 | now Dec 15"), (1, "We have moved the # to Dec 15."), (1, "The # will not take place on Dec 10."),
    (0, "#: dress rehearsal moved to Dec 9"), (0, "Grade 5 # is cancelled."), (0, "The rehearsal for the # is cancelled."),
    (0, "Picture day is cancelled, and the # is December 10."),
    (0, "The # may be moved."), (0, "If it snows, the # is cancelled."), (0, "The # and the gala are cancelled."),
    (0, "The # will not be cancelled."), (0, "The # has moved to Dec 15-16.")])
def test_the_words_that_tell_a_change_of_this_very_thing(ok, text):
    assert bool(says(text.replace("#", "winter concert"), "Winter concert")) == ok

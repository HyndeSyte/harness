"""0.29.9: a school's own mail that moves or calls off a date on Family gets one card, and one tap does it.
On test_school_dates.py's rig, with calendar_change.py really writing and undoing (Cain in front, as shipped)."""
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
    return s


def news(h, text, it, **kw):
    """A mail's one message to him, and its buttons."""
    get(h, "News", text, it, running=True, **kw)
    [out] = told(h)
    return out


def edit(h):
    h.icloud.human_edit(next(iter(h.icloud.events)), "END:VEVENT", "DESCRIPTION:Bring flowers\r\nEND:VEVENT")


@pytest.mark.parametrize("mail, label, after, says_", [
    (MOVED, "Move it", ["20261215T233000Z On: Winter concert"],
     "Now: Thu Dec 10 at 6:30 PM: On: Winter concert\nNew: Tue Dec 15, same time: On: Winter concert\n"),
    (OFF, "Take it off", [], "calls this off. Take it off Family?</b>\nThu Dec 10 at 6:30 PM: On: Winter concert\n"),
    (("The winter concert on December 10 is postponed.", concert("2026-10-21", cancelled=True, sure=False)), "Take it off", [], "no new day")])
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
    tap(h, "Leave it")
    get(h, "Again", *MOVED, running=True)
    assert family(h) == PUT and told(h) == []


@pytest.mark.parametrize("text, it, kw", [
    ("The winter concert on Friday, December 10 is cancelled.", concert(cancelled=True), {}),
    ("Tomorrow's winter concert is cancelled.", concert("2026-10-22", cancelled=True), {}),
    ("The winter concert on December 10 at 7:30 PM is cancelled.", concert(cancelled=True), {}),
    ("The winter concert has moved to the gym.", concert(cancelled=True), {}),
    (MOVED[0], concert("2026-12-15", moved=True, was="2026-12-09"), {}),
    ("The winter concert is cancelled\non December 10 for Room 4 only.", concert(cancelled=True), {}),
    ("The winter concert at 6:30 on December 10 is cancelled and will be at 7:30.", concert(cancelled=True), {}),
    (*MOVED, {"frm": "x@other.example"}), (*OFF, {"proven": False})])
def test_what_may_be_another_event_day_or_sender_is_only_said(h, text, it, kw):
    assert KEPT in news(h, text, it, **kw)[0]


def test_a_mail_too_long_to_read_whole_is_only_said(h, monkeypatch):
    monkeypatch.setattr("harness.mail_dates.MAX_BYTES", 600)
    assert KEPT in news(h, OFF[0] + "\n\n" + "Picture day is Nov 20. " * 30, OFF[1])[0]


def test_a_move_0_29_4_read_in_the_night_is_said_after_the_update(h):
    h.clock.advance(hours=13, minutes=30)                           # 10:30 PM
    get(h, "Moved", *MOVED, running=True)
    h.ledger.db.execute("UPDATE mail_dates SET shown='2026-12-10' WHERE state='fam_moved'")
    tick(h, hours=9)
    assert "Tue Dec 15: On: Winter concert (it was Thu Dec 10)" in told(h)[0][0] and family(h) == PUT


@pytest.mark.parametrize("title, day", [("Winter concert, Gran too", 10), ("Winter concert", 15)])
def test_one_someone_else_put_on_makes_it_unclear(h, title, day):
    seed(h, title, f"DTSTART;VALUE=DATE:202612{day}", f"DTEND;VALUE=DATE:202612{day + 1}")
    assert KEPT in news(h, *MOVED)[0]


@pytest.mark.parametrize("text, it", [
    ("The book fair has moved from Nov 20 to Dec 1.", item("Book fair", "2026-12-01", moved=True, was="2026-11-20")),
    ("The book fair on Nov 20 is cancelled.", item("Book fair", "2026-11-20", cancelled=True))])
def test_an_event_made_longer_than_a_day_is_only_said(h, text, it):
    """A change names an event's last day too (0.29.7): a move would have cut it to one day, a removal was refused."""
    get(h, "List", "Book fair is Nov 20.", item("Book fair", "2026-11-20"))
    told(h)
    path = next(p for p, e in h.icloud.events.items() if "Book fair" in str(e))
    h.icloud.human_edit(path, "DTEND;VALUE=DATE:20261121", "DTEND;VALUE=DATE:20261123")
    assert KEPT in news(h, text, it)[0] and "DTEND;VALUE=DATE:20261123" in str(h.icloud.events[path])


def test_two_by_one_name_need_the_day_written(h):
    for day in ("20", "27"):
        get(h, f"List {day}", f"Spirit day is Nov {day}.", item("Spirit day", f"2026-11-{day}"))
    told(h)
    off = item("Spirit day", "2026-11-20", cancelled=True)
    assert KEPT in news(h, "Spirit day is cancelled.", off)[0]
    news(h, "Spirit day on Nov 20 is cancelled.", off)
    tap(h, "Take it off")
    assert family(h) == ["20261127 On: Spirit day", *PUT]


def test_an_event_changed_after_the_card_is_left_alone(h):
    news(h, *OFF)
    edit(h)
    h.icloud.down = True
    tap(h, "Take it off")
    assert told(h) == []                       # Family can't be read yet
    h.icloud.down = False
    tick(h, minutes=2)
    assert family(h) == PUT and "It changed on Family since the card" in told(h)[-1][0]


def test_a_date_from_a_card_of_its_own_moves_and_moves_again(h):
    news(h, "The farm trip is Nov 20 at 9 AM.", item("Farm trip", "2026-11-20", "09:00"))
    tap(h, "Apply")
    for day in ("23", "24"):
        told(h)
        news(h, f"The farm trip is now Nov {day} at 10 AM.", item("Farm trip", f"2026-11-{day}", "10:00", moved=True))
        tap(h, "Move it")
    assert family(h) == ["20261124T150000Z On: Farm trip", *PUT]


def test_a_listed_schools_mail_is_read_whatever_its_subject(h):
    for n, listed in enumerate(("", "oak.example")):
        (h.data / "options.json").write_text(json.dumps({"school_senders": listed}))
        get(h, f"Hats {n}", "Hat day is Nov 20.", item("Hat day", "2026-11-20"), name="Rae", frm="r.lane@oak.example")
        assert len(told(h)) == n


@pytest.mark.parametrize("ok, text", [
    (1, "The # has been postponed. It will now be Dec 17."), (1, "# | was Dec 10 | now Dec 15"),
    (1, "Due to snow, our # is cancelled."), (0, "The # is not cancelled."),
    (0, "#: dress rehearsal moved to Dec 9"), (0, "The rehearsal for the # is cancelled."),
    (0, "Picture day is cancelled, and the # is Dec 10."), (0, "The # is cancelled for Room 4."),
    (1, "The # is cancelled. Thank you."), (0, "The # is cancelled. Kidding!"), (0, "The # is cancelled. They will be on Dec 12 for Room 2."),
    (0, "The # is cancelled. Update: the # is on.")])
def test_the_words_that_tell_a_change_of_this_very_thing(ok, text):
    assert bool(says(text.replace("#", "winter concert"), "Winter concert")) == ok


@pytest.mark.parametrize("ok, text", [
    (1, "Dear families,\n\nUnfortunately, the # on Dec 10 has been cancelled due to snow. Sorry for any inconvenience."),
    (1, "Update\n\nThe # is now cancelled.\nA new date will be shared soon."), (1, "# on hold until the new year"),
    # taken back or read on
    (0, "The # is cancelled. We will hold it on Dec 17 instead."), (0, "The # is cancelled. See you Dec 10 at 6:30 PM!"),
    (0, "The # is cancelled.\n\nJust kidding, see you Dec 10!"), (0, "The # is cancelled. It will be held."),
    (0, "The # is cancelled.\n# Dec 10"), (0, "The # is cancelled. This is for the new school."),
    # above it: a condition or a heading
    (0, "If it snows on Dec 10:\nThe # is cancelled."), (0, "In case of snow\n\n#: cancelled"),
    (0, "Kindergarten update\n\nThe # is cancelled."), (0, "Dear Room 4 families,\nThe # is cancelled."), (0, "Snow:\n# cancelled"),
    # what is off is not it, or not now
    (0, "The cancelled # will now be held on Dec 10."), (0, "The # we announced was cancelled is on Dec 10"),
    (0, "The postponed # is Dec 10."), (0, "The # is on hold until Dec 10."), (0, "The # is cancelled in snow."),
    (0, "Is the # cancelled"), (0, "The # reminder is cancelled."), (0, "The update about the # is cancelled.")])
def test_a_cancellation_stands_alone_or_is_only_said(ok, text):
    assert bool(says(text.replace("#", "winter concert"), "Winter concert", True)) == ok


def put(h, frm, *more):
    get(h, "Dates", "The farm trip is Nov 20.", item("Farm trip", "2026-11-20"), frm=frm)
    if more:
        tap(h, "Apply") if told(h)[-1][1] == ["Apply", "Leave it"] else None
    told(h)


@pytest.mark.parametrize("ok, first, frm, when", [
    (0, TEACHER, "k.moss@maple.example", ""), (1, TEACHER, "k.moss@maple.example", " on Nov 20"), (1, TEACHER, TEACHER, ""),
    (0, "r.lane@gmail.example", "k.moss@gmail.example", " on Nov 20"), (1, "r.lane@gmail.example", "r.lane@gmail.example", "")])
def test_another_address_needs_the_schools_own_domain_and_the_day_written(h, ok, first, frm, when):
    put(h, first, "tapped")
    assert (KEPT not in news(h, f"Our farm trip{when} is cancelled.", item("Farm trip", "2026-11-20", cancelled=True), frm=frm)[0]) == ok


def test_a_time_doesnt_cancel_an_all_day_event_nor_go_on_a_card_unwritten(h):
    put(h, TEACHER)
    assert KEPT in news(h, "The 2 PM farm trip on Nov 20 is cancelled.", item("Farm trip", "2026-11-20", "14:00", cancelled=True),
                        frm=TEACHER)[0]
    later = {**MOVED[1], "time": "19:00"}
    assert "New: Tue Dec 15, same time" in news(h, MOVED[0], later)[0]
    assert KEPT in news(h, MOVED[0] + "\n\nDoors open at 7 PM.", later)[0]


def test_a_move_back_and_forth_asks_each_time(h):
    for old, new in ((10, 15), (15, 10), (10, 15)):
        card, _ = news(h, f"Hello all,\nThe winter concert has moved from Dec {old} to Dec {new}. Thank you.",
                       concert(f"2026-12-{new}", moved=True, was=f"2026-12-{old}"))
        assert ".." not in card
        tap(h, "Move it")
        told(h)
    assert family(h) == ["20261215T233000Z On: Winter concert"]

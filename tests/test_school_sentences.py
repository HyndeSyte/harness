"""0.29.5: a school date written in a plain sentence goes on Family with no tap, when that one sentence pins it; and one
called off, put off or not settled never does, whatever the reading says. On test_school_dates.py's rig; all mail is
made up. Today is Wed Oct 21, 2026."""
import json
from datetime import date

import pytest

import test_school_dates as t
from harness.school_dates import _DATE, _is, _undotted, plain, stated
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_school_dates import CONCERT, CONCERT_TEXT, PUT, family, get, item, no_network, s, seed, tap, told  # noqa: F401
from test_school_moves import KEPT, h, news  # noqa: F401

TODAY, DAY = date(2026, 10, 21), date(2026, 12, 10)
C = "The winter concert is Thursday, Dec 10 at 6 PM."
READ = [item("Winter concert", "2026-12-10", "18:00"), item("Bake sale", "2026-12-11")]


def goes(text, at="18:00", subject="", day=DAY, what="Winter concert", others=READ):
    return stated(text, day, at, TODAY, what, others, subject) or plain(text, day, at, TODAY, what, others, subject)


TRAPS = [  # each as (text, the time read, subject), or just the text
    # no weekday beside the date, or the wrong one
    "The winter concert is Friday, Dec 10 at 6 PM.", "The winter concert is Dec 10 at 6 PM.",
    "The winter concert is on the 10th at 6 PM.", "The winter concert is Thursday at 6 PM.",
    "Thursday, Dec 10, 2025: winter concert at 6 PM",
    # more than the one day
    "The winter concert is Thursday, Dec 10 or the Thursday after at 6 PM.",
    "The winter concert is Thursday, Dec 10 and Friday, Dec 11 at 6 PM.", "The winter concert is Thursday, Dec 10 and 11 at 6 PM.",
    "The winter concert runs Thursday, Dec 10 through Saturday at 6 PM.", "The winter concert is Thursday, Dec 10-12 at 6 PM.",
    "The winter concert is Thursday, Dec 10 at 6 PM, and again the next night.",
    "The winter concert is Thursday, Dec 10 at 6 PM and the 12th at noon.", "The winter concert opens Thursday, Dec 10 at 6 PM.",
    "Winter concert week starts Thursday, Dec 10 at 6 PM.", "The winter concert is every Thursday, Dec 10 at 6 PM included.",
    "The winter concert is Thursday, 12/10 or 12/11 at 6 PM.", "The winter concert is Thursday, Dec 10 at 6 PM for 2 nights.",
    "The winter concert is Thursday, Dec 10 at 6 PM (Grade 3) and Friday (Grade 4).",
    "Winter concert: Thursday, Dec 10 at 6 PM, then daily.", "The winter concert is Thursday, Dec 10 at 6 PM, as it was last November.",
    "The week of Thursday, Dec 10 is winter concert week, with shows at 6 PM.",
    "The winter concert is the Thursday after Thursday, Dec 10 at 6 PM.", "The winter concert is around Thursday, Dec 10 at 6 PM.",
    "The winter concert is Thursday, Dec 10 at 6 PM, the same as the fall one on Monday.",
    "Winter concert rehearsal runs until Thursday, Dec 10 at 6 PM.",
    "The winter concert is Thursday, Dec 10 at 6 PM, and Dec 10 at 8 PM for families.",
    "Winter concert\nThursday, Dec 10 at 6 PM\nFriday, Dec 11 at 6 PM",
    # moved, called off or unsure
    "The winter concert is no longer on Thursday, Dec 10 at 6 PM.", "The winter concert on Thursday, Dec 10 at 6 PM is cancelled.",
    "The winter concert planned for Thursday, Dec 10 at 6 PM has been postponed.",
    "The winter concert has moved from Thursday, Dec 10 at 6 PM.", "The winter concert was Thursday, Dec 10 at 6 PM, until the gym flooded.",
    "The winter concert might be Thursday, Dec 10 at 6 PM.", "If the gym is ready, the winter concert is Thursday, Dec 10 at 6 PM.",
    "The winter concert is tentatively Thursday, Dec 10 at 6 PM.", "Is the winter concert Thursday, Dec 10 at 6 PM?",
    "The winter concert won't be on Thursday, Dec 10 at 6 PM.", "We hope to hold the winter concert Thursday, Dec 10 at 6 PM.",
    "The winter concert is Thursday, Dec 10 at 6 PM unless it snows.",
    "The winter concert is Thursday, Dec 10 at 6 PM; the rain date is a week on.",
    "The winter concert is not Thursday, Dec 10 at 6 PM but a week later.", "The winter concert is Thursday, Dec 10 at 6 PM, to be confirmed.",
    "Instead of the winter concert, Thursday, Dec 10 at 6 PM is a sing-along.", "The winter concert is now Thursday, Dec 10 at 6 PM.",
    "The winter concert, called off last year, is Thursday, Dec 10 at 6 PM.", "The winter concert, Thursday, Dec 10 at 6 PM, is off.",
    "The winter concert is Thursday, Dec 10 at 6 PM (TBD).", "The winter concert is Thursday, Dec 10 at 6 PM, I think.",
    "The winter concert is Thursday, Dec 10 at 6 PM, pending approval.", "Weather permitting, the winter concert is Thursday, Dec 10 at 6 PM.",
    "The winter concert is Thursday, Dec 10 at 6 PM, provided the gym is free.", "We plan to hold the winter concert Thursday, Dec 10 at 6 PM.",
    "The winter concert is Thursday, Dec 10 at 6 PM, a week later than planned.",
    "Save the date: the winter concert is Thursday, Dec 10 at 6 PM (subject to change).",
    # called off anywhere in the mail, in words the reading may miss; or narrowed to one class
    C + " Sadly, it is cancelled.", C + " Unfortunately this has been postponed.", "CANCELLED\n" + C, "Cancelled events\n\n" + C,
    "Tentative dates\n" + C, C + "\n\nNews\n\nUPDATE: this event has been cancelled due to snow.", C + " It may be delayed.",
    C + "\n\nThe fun run has been scrapped.", C + "\n\nClubs are suspended.", C + "\n\nThe trip is in doubt.", "Unconfirmed:\n" + C,
    "Provisional calendar\n\n" + C, C + "\n\nSports day, weather permitting, is in June.", C + "\n\nThe snow date is in January.",
    "The winter concert is on the eve of Thursday, Dec 10 at 6 PM.", "The winter concert is the evening prior to Thursday, Dec 10 at 6 PM.",
    "The winter concert is the day following Thursday, Dec 10 at 6 PM.", C + " Grade 3 only.", C + " This is for Room 4.",
    # taken back anywhere in the mail
    C + "\n\nCorrection: it is on the 11th.", C + "\n\nSorry, that date is wrong.", C + " Please ignore the earlier note.",
    # a time that isn't the one read, or isn't clear
    "The winter concert is Thursday, Dec 10 at 6.", "The winter concert is Thursday, Dec 10 at 7 PM.",
    "The winter concert is Thursday, Dec 10 at 6 PM or 7 PM.",
    "Doors for the winter concert on Thursday, Dec 10 are at 5:30 PM and it is at 6 PM.",
    "The winter concert is Thursday, Dec 10 from 4 PM to 6 PM.", "The winter concert is Thursday, Dec 10 at 6 AM.",
    "The winter concert is Thursday, Dec 10 at 6:30 PM.", (C, "", ""), ("The winter concert is Thursday, Dec 10, 11 to 1 PM.", "11:00", ""),
    # another thing's day, or not all of its words
    "The bake sale is Thursday, Dec 10 at 6 PM.", "The bake sale before the winter concert is Thursday, Dec 10 at 6 PM.",
    "The concert is Thursday, Dec 10 at 6 PM.", "It is Thursday, Dec 10 at 6 PM.", C + " Again: winter concert, Thursday, Dec 10 at 6 PM.",
    # named again with another day or a change, in the mail or its subject
    C + "\n\nUpdate: the winter concert is Dec 17.", C + "\n\nThe winter concert has been cancelled.",
    C + "\n\nThe winter concert ends on the 12th.", C + "\n\nSee the winter concert again on Friday.",
    (C, "18:00", "Winter concert Dec 17"), (C, "18:00", "Winter concert cancelled"), (C, "18:00", "POSTPONED"),
    # what comes after it gives another day, a span or a doubt
    C + " It runs through Saturday.", C + " It has been moved to the 17th.", C + " Room 4 sings on Friday.", C + " Open all week.",
    C + " A second show is Dec 12.", C + " That is now cancelled.", C + " Daily after that.", C + " It ends the twenty-third.",
    C + " The 6 PM start may change.", C + " Thursday is not final.", C + " The date could still change.", C + "\nFriday for Room 4.",
    C + " Encore the day after.", C + "\n\nIt will be sung again on Friday.", C + "\nhttps://maple.example/tickets\nIt runs all week.",
    "The winter concert is Thursday, Dec 10 at 6 PM at St. Hilda's and is repeated Friday.",
    # a line that breaks mid-sentence, a heading, a link, a bullet
    C[:-1] + "\nin the gym, and is cancelled.", "The winter concert on Thursday, Dec 10 at 6 PM in the\nGym is cancelled.",
    "The winter concert on Thursday, Dec 10 at 6 PM\nWill not happen.", "Sadly we must cancel the\nWinter concert on Thursday, Dec 10 at 6 PM.",
    "These are cancelled:\n\n- Thursday, Dec 10: Winter concert at 6 PM", "The art show opens\nThursday, Dec 10 at 6 PM: Winter concert",
    "Not happening this year:\n- Thursday, Dec 10: Winter concert at 6 PM", "Room 4 goes on the 9th\nThursday, Dec 10: Winter concert at 6 PM",
    "The winter concert is Thursday, Dec 10 <https://maple.example/rsvp> or Friday at 6 PM.",
    "- Thursday, Dec 10: Winter concert at 6 PM, and\n  again on Saturday",
    "- Thursday, Dec 10: Winter concert at 6 PM\n- Friday, Dec 11: last night of the concert",
]


def test_no_trap_goes_on():
    assert len(TRAPS) >= 100
    assert [x for x in TRAPS if goes(*((x,) if isinstance(x, str) else x))] == []
    far = "The winter concert is Thursday, June 10%s at 6 PM."       # no year, more than 180 days off
    assert not goes(far % "", day=date(2027, 6, 10)) and plain(far % ", 2027", date(2027, 6, 10), "18:00", TODAY, "Winter concert")


@pytest.mark.parametrize("text, at, subject, how", [
    (C, "18:00", "", "time"), (C, "18:00", "Winter concert Thursday, Dec 10", "time"),
    ("Please join us Thursday, December 10th at 6:00 p.m. for our winter concert in the gym!", "18:00", "", "time"),
    ("- Thursday, Dec 10: Winter concert at 6 PM", "18:00", "", "time"), ("**Thursday, Dec 10:** Winter concert at 6 PM", "18:00", "", "time"),
    ("Our winter concert is Thursday, Dec 10 from 6 to 7pm.", "18:00", "", "time"), ("The winter concert is Thursday, Dec 10.", "", "", "time"),
    ("The winter concert <https://maple.example/c> is Thursday, Dec 10 at 6 PM.", "18:00", "", "time"),
    ("- Thursday, Dec 10: our winter\n  concert at 6 PM", "18:00", "", "time"), (C + " The bake sale is Friday, Dec 11.", "18:00", "", "time"),
    ("Next week's winter concert is Thursday, Dec 10 at 6 PM. Bring a friend. We can't wait!", "18:00", "", "time"),
    # the day-only step: its time is in the next sentence, so only the day is shown
    ("Our winter concert is Thursday, Dec 10. We sing at 6 PM sharp.", "18:00", "", "day"),
    ("Winter concert: Thursday, Dec 10\nCome and hear the children sing at 6 PM.", "18:00", "", "day")])
def test_one_sentence_that_pins_it_goes_on(text, at, subject, how):
    assert plain(text, DAY, at, TODAY, "Winter concert", READ, subject) == how


def test_the_modules_own_hard_cases_with_the_weekday_written_in():
    """test_school_dates.py's table of days that must be accounted for, as running text, the right weekday written
    beside the day: none it says must ask goes on, but the one it holds only for being no list ("round 2")."""
    table = t.test_a_day_goes_on_only_when_every_day_by_it_is_accounted_for.pytestmark[0].args[1]
    on_, n = [], 0
    for text, day, ok in table:
        d = date.fromisoformat(day)
        m = next((m for m in _DATE.finditer(_undotted(text)) if _is(m, d) and not m[1] and m[0] in text), None)
        if m and not ok:
            n += 1
            on_ += [text] * bool(goes(text.replace(m[0], f"{d:%A}, {m[0]}", 1), "", day=d, what="Book fair", others=t.OTHERS))
    assert n > 30 and on_ == ["The play is Dec 11. Come early. Bring a friend. The book fair is Dec 7."]


LIST = "Nov 2: Play\nJan 5: Winter Concert 6:00 PM%s\nNov 12: Hat day"
IN_LIST = [item("Play", "2026-11-02"), item("Hat day", "2026-11-12"), item("Winter concert", "2027-01-05", "18:00")]


@pytest.mark.parametrize("tail, head, subject, ok", [
    ("", "", "", True), ("", "Dates for your calendar:", "School news", True), (" - no homework", "", "", True),
    (" - CANCELLED", "", "", False), (" - POSTPONED", "", "", False), (" (TBD)", "", "", False), (" - tentative", "", "", False),
    (", called off", "", "", False), (" - not happening", "", "", False), (" - to be confirmed", "", "", False),
    (" will not take place", "", "", False), (" - on hold", "", "", False), (" is no longer on", "", "", False),
    ("", "The following events are CANCELLED:", "", False), ("", "Postponed", "", False), ("", "", "Cancelled: winter events", False)])
def test_a_list_line_called_off_or_not_settled_asks_whatever_the_reading_says(tail, head, subject, ok):
    """Fails on 0.29.4: only the reading's own flag kept these off Family."""
    text = f"{head}\n{LIST % tail}".strip()
    assert stated(text, date(2027, 1, 5), "18:00", TODAY, "Winter concert", IN_LIST, subject) is ok


@pytest.mark.parametrize("under", ["CANCELLED", "Postponed until spring", "(tentative)", "This one is delayed.", "Snow date: TBD"])
def test_a_list_line_with_a_called_off_line_under_it_asks(under):
    """Fails at 4da727c2: three dated lines in a row made the list, and the line under was never read."""
    rows, read = "Nov 2: Play\nNov 3: Fair\nJan 5: Winter Concert 6:00 PM\n%sNov 12: Hat day", [*IN_LIST, item("Fair", "2026-11-03")]
    assert stated(rows % "", date(2027, 1, 5), "18:00", TODAY, "Winter concert", read)
    assert not stated(rows % f"{under}\n", date(2027, 1, 5), "18:00", TODAY, "Winter concert", read)


@pytest.mark.parametrize("text", [CONCERT_TEXT + " Sadly, it is cancelled.", CONCERT_TEXT + " Unfortunately this has been postponed.",
                                  "CANCELLED\n" + CONCERT_TEXT, "Cancelled events\n" + CONCERT_TEXT, "Tentative dates\n" + CONCERT_TEXT,
                                  CONCERT_TEXT + "\n\nSee you there.\n\nUPDATE: this event has been cancelled due to snow."])
def test_a_sentence_in_a_mail_that_calls_anything_off_gets_a_card(s, text):
    """Fails at 4da727c2: the reading missed the cancellation, and the concert went on Family with no tap."""
    get(s, "Maple School news", text, CONCERT, running=True)
    assert family(s) == [] and [b for _, b in told(s)] == [["Apply", "Leave it"]]


def test_a_cancelled_line_the_reading_missed_gets_a_card(s):
    get(s, "School news", LIST % " - CANCELLED", *IN_LIST)
    assert family(s) == ["20261102 On: Play", "20261112 On: Hat day"]
    assert sorted(b for _, b in told(s)) == [["Apply", "Leave it"], ["Undo these"]]


def test_a_sentence_goes_on_with_one_line_and_an_undo(s):
    get(s, "Maple School news", f"Dear families,\n\n{CONCERT_TEXT} Bring a friend.\n\nMs. Lane", CONCERT, running=True)
    [(text, buttons)] = told(s)
    assert family(s) == PUT and "From school mail, now on Family" in text and "time" not in text and buttons == ["Undo"]
    tap(s, "Undo")
    assert family(s) == []


def test_a_time_in_the_next_sentence_goes_on_as_the_day_and_says_so(s):
    get(s, "Maple School news", "The winter concert is Thursday, December 10. We sing at 6:30 PM.", CONCERT, running=True)
    [(text, buttons)] = told(s)
    assert family(s) == ["20261210 On: Winter concert"] and buttons == ["Undo"]
    assert "for the whole day, as its time wasn't clear" in text and "6:30" not in text
    tap(s, "Undo")
    assert family(s) == []


def test_a_date_an_earlier_mail_put_on_is_not_put_on_twice(s):
    get(s, "Maple School news", CONCERT_TEXT, CONCERT, running=True)
    assert family(s) == PUT and len(told(s)) == 1
    get(s, "A reminder", "Don't forget: our winter concert is Thursday, December 10 at 6:30 PM in the gym.", CONCERT, running=True)
    get(s, "One more", "The winter concert is Thursday, December 10. Doors are at 6:30 PM.", CONCERT, running=True)
    assert family(s) == PUT and told(s) == []


@pytest.mark.parametrize("frm, senders, direct", [
    ("office@oakschool.example", "oakschool.example", True),                 # a school's own domain
    ("oak@parentsquare.com", "parentsquare.com, maple@parentsquare.com", False),    # a platform many schools send from
    ("oak@mail.parentsquare.com", "parentsquare.com, mail.parentsquare.com", False),
    ("oak@parentsquare.com", "oak@parentsquare.com", True)])
def test_a_shared_platform_address_adds_nothing_without_a_tap_unless_it_is_listed_exactly(s, frm, senders, direct):
    (s.data / "options.json").write_text(json.dumps({"school_senders": senders}))
    get(s, "Oak School news", CONCERT_TEXT, CONCERT, frm=frm, running=True)
    [(text, buttons)] = told(s)
    assert (family(s) == PUT) is direct and buttons == (["Undo"] if direct else ["Apply", "Leave it"])
    assert direct or "isn't in school_senders" in text and "6:30 PM" in text


def test_a_move_that_could_mean_either_of_two_events_reaches_him_as_a_card(h):
    """Which one is meant can't be said: Family is left alone, and the card is in what's sent to him, not just made."""
    seed(h, "Winter concert", "DTSTART;VALUE=DATE:20261212", "DTEND;VALUE=DATE:20261213")
    before = family(h)
    text, buttons = news(h, "The winter concert has moved to Dec 15.", t.concert("2026-12-15", moved=True))
    assert KEPT in text and buttons == ["Apply", "Leave it"] and family(h) == before
    [sent] = h.last                                      # the bot's own record of what went out
    assert "Winter concert" in sent[1] and h.ledger.db.execute(
        "SELECT COUNT(*) FROM mail_dates WHERE state='fam_ask'").fetchone()[0] == 1


def test_cancelled_and_moved_with_no_date_gives_the_message_and_no_card(h):
    """The new day is only a weekday, so no move can be offered; and it isn't just off, so no removal either."""
    text, buttons = news(h, "The winter concert is cancelled and moved to Monday.", item(
        "Winter concert", "2026-12-10", cancelled=True))
    assert buttons == [] and KEPT in text and "Winter concert" in text and family(h) == PUT

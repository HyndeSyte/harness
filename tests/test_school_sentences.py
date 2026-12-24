"""0.29.9: a school date written in a plain sentence goes on Family with no tap, when that one sentence pins it; and one
called off, put off or not settled never does, whatever the reading says. On test_school_dates.py's rig; all mail is
made up. Today is Wed Oct 21, 2026."""
import json
from datetime import date, datetime, timedelta

import pytest

import test_school_dates as t
from fake_caldav import FAMILY_PATH
from harness import ics_edit, mail_dates
from harness.school_dates import _DATE, _is, _undotted, plain, set_apart, stated
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_discord_keeper import OWNER
from test_plain_commands import TZ, Morning, change as ask_cain
from test_school_dates import (CONCERT, CONCERT_TEXT, PUT, TEACHER, family, get, item, no_network, options, s, seed, tap, tick,  # noqa: F401
                               told)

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
    "The winter concert is the day following Thursday, Dec 10 at 6 PM.",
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


ROWS = "Nov 2: Play\nNov 3: Fair\nDec 10: Winter Concert 6:00 PM%s\nNov 12: Hat day%s"
IN_ROWS = [item("Play", "2026-11-02"), item("Fair", "2026-11-03"), item("Hat day", "2026-11-12"), *READ]
ON_ITS_LINE = [" - CANCELLED", " - POSTPONED", " (TBD)", " - tentative", ", called off", " - not happening", " - to be confirmed",
               " will not take place", " - won't take place", " - cannot go ahead", " - on hold", " is no longer on", " - OFF", " is off",
               " - axed", ": postponement likely", " - moved, new date soon", " - rescheduled", " - replaced by a sing-along",
               " - delayed", " - cancled", " - not yet confirmed", " - scrapped", " - suspended", " - in doubt", " - unconfirmed", " - provisional", " - date may change"]
ELSEWHERE = ["CANCELLED", "Note: the winter concert is cancelled.", "We had to call it off.", "We are calling the concert off.",
             "Correction: the concert is on the 17th, not the 10th.", "There will be no winter concert this year.", "The play has moved.",
             "The fair will be a picnic instead.", "Sadly, it is cancelled.", "Unfortunately this has been postponed.",
             "UPDATE: this event has been cancelled due to snow.", "Sorry, that date is wrong.", "Weather permitting!", "Snow date: TBD", "Update: concert is the 17th",
             # said without the event's whole name, in any sentence, before the date or after it
             "If the gym roof isn't repaired, there will be no concert for the winter term.", "Unfortunately there will be no concert this year.",
             "There will be no show.", "We might not have enough singers.",
             "The winter concert may not take place.", "The winter concert is subject to the hall being free.", "The concert could run late.",
             "Unless the hall is free we will sing outside.",
             "Sadly the choir has the flu.",
             "You may have heard there will not be one.", "If you were coming for the concert, it might not go on.",
             "We will see you then unless you hear from us.", "Is the show in the gym?", "There is no school on Thursday.", "The winter concert for Grade 2 is one week earlier.",
             # a condition on someone, a "not" to someone: only a whole sentence of a known harmless kind is let through
             "If they get the hall we will hold the winter concert Thursday, December 10 at 6 PM.",
             "If anyone in the choir is ill the concert will not go ahead.", "If you plan to come, please wait until we write again.",
             "If you have any questions the concert might not go on.", "If you get a call from us, stay home.",
             "Don't worry if we call it a day.", "Don't forget the concert may change.",
             "No homework if the concert goes on.", "Let me know if you have any other day in mind.", "Hope to see you there if the hall is free.",
             "We hope the hall is ready.", "Should it snow, we stay home.",
             "Watch this space until Monday.", "The Concert May Be Late.", "Fingers crossed for a dry night!"]
# These say something only of the event they are on, or its day: another event's date in that email still goes on.
ON_IT = ["We are skipping the concert this year.", "Is the concert on?",
         "Was the concert last week?", "The hall is closed that Thursday.", "No school Thursday.", "The winter concert is in the gym. It is closed to visitors."]
# Forty made up after the rule was written, to attack it: on a condition, called off, moved, passed on.
ATTACK = """If the fire alarm gets fixed, the doors open at six.
If more parents volunteer, we can use the big gym.
If your family is under quarantine, watch from home.
If the superintendent says yes, tickets go on sale Monday.
We'll do it if the sound system works.
Depending on the count, it may be two nights.
Until the inspector signs the form, treat it as a maybe.
Provided that the piano gets tuned, we sing.
So long as nobody else books the gym, it's ours.
Come if you can, but check the website first.
The gym won't be available.
The kids are not performing this year.
It isn't happening.
There are no concerts on the calendar.
Families should not come that night.
We can't get the auditorium.
Nobody from the choir can make it.
The show will not go on.
The principal never approved it.
The chorus has no conductor.
The concert moved to the spring.
We've bumped the choir to January.
The choir night got rescheduled.
It's been postponed again.
The concert has been pushed out two weeks.
We are moving the concert to the cafeteria.
The date changed after we printed the flyer.
We swapped it with the science fair.
The concert is now on a Friday.
We'll hold it the week after instead.
Forwarded from the PTA:
Passing this along from Ms. Lane.
Ms. Lane wrote the following last fall.
See the email below from the front office.
From: Front Office
Sent: Monday, October 5
Sharing this note again from last year.
FYI from the district:
Begin forwarded message:
On Monday Ms. Lane wrote:""".splitlines()
SUBJECTS = ["Winter concert off", "Concert moved", "Cancelled: winter events", "Postponed", "Correction", "No winter concert",
            "Winter concert Dec 10?", "Winter concert, if the hall is free", "Winter concert (rain date Dec 17)", "Winter concert, subject to numbers", "Will the winter concert go on",
            "Winter concert closed to visitors", "Winter concert may change", "Winter concert rescheduled", "Change of plan", "Tentative dates", "Schedule change", "Update: concert is the 17th"]
PLAIN = ["Bring no snacks.", "No homework that night.", "No school Friday: a day off for all.", "We can't wait!", "Don't be late.",
         "Drop off at the gym door, and kick things off with us.", "Not to be missed.", "Time off is well earned.",
         "If you plan to come, please tell us.", "Let me know if you have any questions!", "We hope to see you there!",
         "Please sign up if you haven't already.", "You may bring a friend.", "If you have any questions, please let us know.", "I hope you can join us!", "No school Nov 3.",
         "Should you have any questions, please contact the office.", "Tea or juice is served.", "See you in May!"]


def both(text="", tail="", subject="", sep="\n\n"):
    """What the list path and the sentence path make of the concert, and the list path of another line's date."""
    rows = ROWS % (tail, sep + text if text else "")
    return (stated(rows, DAY, "18:00", TODAY, "Winter concert", IN_ROWS, subject), stated(rows, date(2026, 11, 2), "", TODAY, "Play", IN_ROWS, subject),
            bool(plain(f"{C[:-1]}{tail}.{sep}{text}", DAY, "18:00", TODAY, "Winter concert", READ, subject)))


def test_any_sign_of_a_change_anywhere_and_every_date_in_the_mail_asks():
    """One test for the whole mail, subject included (doubt), on both paths. Fails before it: on 0.29.4 nothing but the
    reading's own flag kept " - CANCELLED" off Family, and the wordings after it came through one by one."""
    assert both() == (True, True, True)
    assert [x for x in ON_ITS_LINE if any(both(tail=x))] == []
    assert [x for x in ELSEWHERE if any(both(x)) or any(both(x, sep="\n")) or any(both(x.upper()))] == []
    assert both("See you on the 10th!")[0] and not both("See you on the 17th!")[0]
    assert [x for x in ON_IT if both(x)[0] or both(x)[2] or not both(x)[1]] == []
    assert [x for x in ELSEWHERE + ON_IT + ATTACK if stated(ROWS % ("", f"\n\n{x}"), DAY, "18:00", TODAY, "Winter concert", IN_ROWS)
            or plain(f"{x}\n\n{C}", DAY, "18:00", TODAY, "Winter concert", READ)
            or plain(f"{C} Bring a friend.\n\nDear all,\n\n{x}", DAY, "18:00", TODAY, "Winter concert", READ)] == []
    assert [x for x in SUBJECTS if any(both(subject=x))] == []
    assert stated(f"Cancelled events\n{ROWS % ('', '')}", DAY, "18:00", TODAY, "Winter concert", IN_ROWS) is False
    assert [x for x in PLAIN if not all(both(x))] == [] and both(tail=" - no homework")[:2] == (True, True)
    no_school = "Nov 2: Play\nNov 3: Fair\nDec 10: No school\nNov 12: Hat day"
    assert stated(no_school, DAY, "", TODAY, "No school", [*IN_ROWS[:3], item("No school", "2026-12-10")])


@pytest.mark.parametrize("text", [CONCERT_TEXT + " Sadly, it is cancelled.", CONCERT_TEXT + " Unfortunately this has been postponed.",
                                  "CANCELLED\n" + CONCERT_TEXT, "Cancelled events\n" + CONCERT_TEXT, "Tentative dates\n" + CONCERT_TEXT,
                                  CONCERT_TEXT + "\n\nSee you there.\n\nUPDATE: this event has been cancelled due to snow.",
                                  CONCERT_TEXT + "\n\nWe are calling the bake sale off."])
def test_a_sentence_in_a_mail_that_calls_anything_off_gets_a_card(s, text):
    get(s, "Maple School news", text, CONCERT, running=True)
    assert family(s) == [] and [b for _, b in told(s)] == [["Apply", "Leave it"]]


@pytest.mark.parametrize("tail, subject", [(" - CANCELLED", "School news"), (" - OFF", "School news"), ("", "Hat day moved")])
def test_a_list_in_a_mail_that_calls_anything_off_adds_nothing_without_a_tap(s, tail, subject):
    rows = "Nov 2: Play\nJan 5: Winter Concert 6:00 PM%s\nNov 12: Hat day" % tail
    get(s, subject, rows, item("Play", "2026-11-02"), item("Hat day", "2026-11-12"), item("Winter concert", "2027-01-05", "18:00"))
    assert family(s) == [] and {tuple(b) for _, b in told(s)} == {("Apply", "Leave it")}


HTML = "<html><head>%s</head><body><p>Nov 2: Play</p><p>Nov 3: Fair</p><p>%s</p><p>Nov 12: Hat day</p></body></html>"
ROW, IN_HTML = "Dec 10: Winter Concert 6:30 PM", [item("Play", "2026-11-02"), item("Fair", "2026-11-03"), item("Hat day", "2026-11-12")]


@pytest.mark.parametrize("head, row, on_", [
    ("", ROW, 4), ("<style>.old { text-decoration: line-through }</style>", ROW, 0),      # a sheet that only names it asks too
    ("<style>.x{text-decoration:line-through}</style>", f"<span class='x'>{ROW}</span>", 0),
    ("", f"<s>{ROW}</s>", 0), ("", f"<S class='x'>{ROW}</S>", 0), ("", f"<strike>{ROW}</strike>", 0), ("", f"<del>{ROW}</del>", 0),
    ("", f"<span style='color:red; text-decoration: line-through'>{ROW}</span>", 0),
    ("", f'{ROW} <span STYLE="text-decoration:line-through">Nov 30: Art show</span>', 0)])
def test_a_mail_with_anything_struck_through_adds_nothing_without_a_tap(s, head, row, on_):
    """The tags are dropped before the mail is read, so a struck date reads as a live one. Fails before 0.29.9's last fix."""
    get(s, "Maple School news", HTML % (head, row), *IN_HTML, CONCERT, kind="html")
    assert len(family(s)) == on_ and {tuple(b) for _, b in told(s)} == {("Undo these",) if on_ else ("Apply", "Leave it")}


BODY = "Dear families,\n\nThank you for a lovely week."
SAID = f"<p>{CONCERT_TEXT}</p>"


@pytest.mark.parametrize("kind, text, extra, on_", [
    ("plain", f"{CONCERT_TEXT}\n\nMs. Lane", "", 1),
    ("plain", f"{BODY}\n\n> {CONCERT_TEXT}", "", 0),
    ("plain", f"{BODY}\n\nBegin forwarded message:\n\n{CONCERT_TEXT}", "", 0),
    ("plain", f"{BODY}\n\nFrom: Ms. Lane\nSent: Monday\nTo: families\nSubject: Concert\n\n{CONCERT_TEXT}", "", 0),
    ("plain", f"{BODY}\n\n________________________________\nFrom: Ms. Lane\n\n{CONCERT_TEXT}", "", 0),
    ("plain", f"{BODY}\n\n--\nMs. Lane\n{CONCERT_TEXT}", "", 0), ("plain", f"{CONCERT_TEXT}\n\n-- \nMs. Lane\nRoom 4", "", 1),
    ("html", f"<div>{SAID}</div><div class='gmail_signature'>Ms. Lane<br>Room 4</div>", "", 1),
    ("html", f"<p>Thanks!</p><blockquote>{SAID}</blockquote>", "", 0), ("html", f"<p>Thanks!</p><div class=\"gmail_quote\">{SAID}</div>", "", 0),
    ("html", f"<p>Thanks!</p><div id='divRplyFwdMsg'></div>{SAID}", "", 0), ("html", f"<p>Thanks!</p><div type='cite'>{SAID}</div>", "", 0),
    ("html", f"<p>Thanks!</p><div class='gmail_signature'>Ms. Lane<br>{SAID}</div>", "", 0)])
def test_quoted_forwarded_or_signature_text_puts_no_date_on(s, kind, text, extra, on_):
    """The tags and marks that set it apart are dropped before the mail is read, so it reads as the sender's own words."""
    get(s, "Maple School news", text, CONCERT, running=True, kind=kind)
    assert len(family(s)) == on_ and [b for _, b in told(s)] == [["Undo"] if on_ else ["Apply", "Leave it"]]


def test_a_mail_with_another_mail_attached_puts_no_date_on(s):
    get(s, "Maple School news", "x", CONCERT, running=True, kind="html")
    s.inbox.mail[2] = s.inbox.mail.pop(1).replace(b"<1@", b"<2@").replace(b"Content-Type: text/html; charset=utf-8\r\n\r\nx", (
        "Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\n" + CONCERT_TEXT +
        "\r\n--b\r\nContent-Type: message/rfc822\r\n\r\nSubject: Old\r\n\r\nOld news.\r\n--b--\r\n").encode())
    told(s)
    s.ledger.db.execute("DELETE FROM mail_dates")
    s.clock.advance(minutes=6)
    for _ in range(4):
        tick(s, minutes=2)
    assert family(s) == [] and [b for _, b in told(s)] == [["Apply", "Leave it"]]


def test_what_is_in_an_attached_file_is_no_mark_of_a_quote():
    mail = "Content-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/%s\r\n\r\n<s>x</s>\r\n--b--\r\n"
    assert set_apart((mail % "html").encode()) and not set_apart((mail % "x").replace("text/x", "application/pdf").encode())


@pytest.mark.parametrize("frm, name, senders, proven, read", [
    ("r.lane@maple.example", "R Lane", "r.lane@maple.example", True, True),
    ("r.lane@maple.example", "R Lane", "r.lane@maple.example", False, False),      # anyone can write that address
    ("nurse@maple.example", "N Reed", "maple.example", True, False),               # the whole school's mail
    ("x@other.example", "X", "r.lane@maple.example", True, False)])
def test_only_proven_mail_from_an_address_he_listed_is_read_whatever_its_subject(s, frm, name, senders, proven, read):
    options(s, school_senders=senders)
    get(s, "Hello", CONCERT_TEXT, CONCERT, running=True, frm=frm, name=name, proven=proven)
    assert s.engine.asked == ["Hello"] * read
    options(s, school_senders=senders, school_dates=False)
    get(s, "Hello again", CONCERT_TEXT, CONCERT, running=True, frm=frm, name=name, proven=proven)
    assert s.engine.asked == ["Hello"] * read


@pytest.mark.parametrize("body", ["Rae has been ill this week.", "The evaluation is Thursday.", "We talked about her behavior in class."])
def test_a_private_body_is_not_sent_just_for_who_sent_it(s, body):
    options(s, school_senders=TEACHER)
    get(s, "Quick note", f"{CONCERT_TEXT}\n\n{body}", CONCERT, running=True, frm=TEACHER, name="R Lane")
    assert s.engine.asked == [] and told(s) == []
    get(s, "Quick note again", CONCERT_TEXT, CONCERT, running=True, frm=TEACHER, name="R Lane")
    assert s.engine.asked == ["Quick note again"]


def fetches(s, monkeypatch, fail=0):
    """The whole mails read from the inbox, by number; the first `fail` tries give an error."""
    got, uid = [], s.inbox.uid

    def spy(command, *args):
        if command == "FETCH" and "BODY.PEEK[]" in args[1]:
            got.append(args[0])
            if len(got) <= fail:
                raise OSError("reset")
        return uid(command, *args)
    monkeypatch.setattr(s.inbox, "uid", spy)
    return got


def test_a_mail_turned_down_is_read_here_once(s, monkeypatch):
    options(s, school_senders=TEACHER)
    got = fetches(s, monkeypatch)
    get(s, "Quick note", "Rae was ill.", frm=TEACHER, name="R Lane")
    get(s, "Quick note", "Rae was ill again.", frm=TEACHER, name="R Lane")
    assert got == ["1", "2"] and s.engine.asked == []


@pytest.mark.parametrize("fail, asked", [(1, ["Quick note", "School news"]), (99, [])])
def test_a_mail_that_cannot_be_read_is_tried_again_and_never_holds_the_rest_for_good(s, monkeypatch, fail, asked):
    options(s, school_senders=TEACHER)
    got = fetches(s, monkeypatch, fail)
    get(s, "Quick note", CONCERT_TEXT, CONCERT, running=True, frm=TEACHER, name="R Lane")
    for _ in range(4):
        s.clock.advance(minutes=6)
        tick(s, minutes=2)
    if fail == 99:
        assert got == ["1"] * mail_dates.MAX_TRIES
        monkeypatch.undo()
    get(s, "School news", "Hello.", running=True)
    assert s.engine.asked == (asked or ["School news"])


def test_a_mail_past_the_ten_is_not_read_yet(s, monkeypatch):
    options(s, school_senders=TEACHER)
    got = fetches(s, monkeypatch)
    monkeypatch.setattr(mail_dates, "MAX_TO_ENGINE", 0)
    get(s, "Quick note", CONCERT_TEXT, CONCERT, running=True, frm=TEACHER, name="R Lane")
    assert got == [] and s.engine.asked == []


@pytest.mark.parametrize("settled, on_", [(True, 1), (False, 0), (None, 0), ("true", 0), ("missing", 0)])
def test_the_reading_must_say_the_date_is_settled_too(s, settled, on_):
    read = {k: v for k, v in item("Winter concert", "2026-12-10", "18:30", settled=settled).items() if settled != "missing" or k != "settled"}
    get(s, "Maple School news", CONCERT_TEXT, read, running=True)
    assert len(family(s)) == on_ and [b for _, b in told(s)] == [["Undo"] if on_ else ["Apply", "Leave it"]]


def test_a_date_the_reading_limits_to_another_class_gets_a_card(s):
    """The reader is told a date for another grade, class or school isn't settled; one it marks so asks."""
    from harness.mail_dates import SYSTEM, output_schema
    assert "limits it to a grade, class or school that isn't clearly the children's own" in SYSTEM
    assert "settled" in output_schema()["properties"]["output"]["properties"]["items"]["items"]["required"]
    get(s, "Maple School news", CONCERT_TEXT + " Grade 3 only.", item("Winter concert", "2026-12-10", "18:30", settled=False), running=True)
    assert family(s) == [] and [b for _, b in told(s)] == [["Apply", "Leave it"]]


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


def dates(*days, what="Winter concert", at="18:30"):
    """A mail's list of one thing on these December days, with two others of its own."""
    clock = " 6:30 PM" if at else ""
    return "Nov 2: Play\nNov 12: Hat day\n" + "\n".join(f"Dec {d}: {what}{clock}" for d in days), [
        item("Play", "2026-11-02"), item("Hat day", "2026-11-12"), *(item(what, f"2026-12-{d:02}", at) for d in days)]


def sentence(day, said):
    return f"The winter concert is {said}, December {day} at 6:30 PM.", [item("Winter concert", f"2026-12-{day:02}", "18:30")]


SECOND = ("The earlier day stays on the calendar whatever you tap. Add this day too keeps both, and Leave it adds nothing. If the "
          "day changed, tap Leave it and tell Cain to move the earlier one to the new day, or to take it off.")


@pytest.mark.parametrize("first, second", [
    (dates(10), dates(11)), (dates(10), sentence(11, "Friday")), (sentence(10, "Thursday"), dates(11)),
    (sentence(10, "Thursday"), sentence(11, "Friday")), (dates(17), dates(11))])
def test_a_second_mail_with_another_day_that_week_asks_and_names_both(s, first, second):
    """It may correct the first, with no word that says so. Two lists put both days on Family in 0.29.4."""
    get(s, "Maple School news", first[0], *first[1], running=True)
    told(s)
    before = family(s)
    get(s, "More news", second[0], *second[1], running=True)
    [(text, buttons)] = [m for m in told(s) if "Winter concert" in m[0]]
    old = "Thu Dec 17" if first == dates(17) else "Thu Dec 10"
    assert buttons == ["Add this day too", "Leave it"] and text.endswith(
        f"Fri Dec 11 at 6:30 PM: On: Winter concert (already on for {old})\nSent from: office@maple.example\n{SECOND}")
    assert [e for e in family(s) if "concert" in e] == [e for e in before if "concert" in e] != []
    assert tap(s, "Add this day too") == "Putting that on Family now. I'll say here how it went."
    [(text, buttons)] = told(s)
    assert len([e for e in family(s) if "concert" in e]) == 2 and buttons == ["Undo"]
    assert text.endswith(f"Fri Dec 11 at 6:30 PM: On: Winter concert (it's also on {old})")


def second_sentence():
    text, items = sentence(11, "Friday")
    return text, *items


def two_mails(s, second, **kw):
    get(s, "Maple School news", dates(10)[0], *dates(10)[1], running=True)
    told(s)
    get(s, "More news", second[0], *second[1], running=True, **kw)
    [out] = [m for m in told(s) if "concert" in m[0]]
    return out


def test_leave_it_on_the_second_day_adds_nothing(s):
    two_mails(s, dates(11))
    assert tap(s, "Leave it") == "Left it off Family."
    get(s, "Another note", *second_sentence(), running=True)
    assert [e for e in family(s) if "concert" in e] == PUT and told(s) == []


@pytest.mark.parametrize("day", ["2026-12-10", "2026-12-10T18:30:00-05:00"])
@pytest.mark.parametrize("op", ["move", "remove"])
def test_what_the_card_says_to_tell_cain_works(ledger, tmp_path, clock, op, day):
    """An event as Harness writes a school date, and his words handed over by Cain."""
    m = Morning(ledger, tmp_path, clock)
    timed = "T" in day
    start = datetime.fromisoformat(day) if timed else date.fromisoformat(day)
    end = start + (timedelta(hours=1) if timed else timedelta(days=1))
    m.icloud.seed(FAMILY_PATH + "hm-abc.ics", ics_edit.build("hm-abc", "On: Winter concert", start, end, "", "", TZ, m.clock()))
    new, last = (day.replace("-10", "-11", 1), end.isoformat().replace("-10", "-11", 1)) if timed else ("2026-12-11",) * 2
    asked = ask_cain("family", op, "winter concert", "2026-12-10", *((new, last) if op == "move" else ()))
    out = m.handover(paired=OWNER, message=m.he_says(
        "move the winter concert to Dec 11" if op == "move" else "take the winter concert on Dec 10 off"),
        change={"changes": [dict(asked, every="", kind="")]})
    assert out["status"] == "executed", out
    on = [ics for _, ics in m.icloud.events.values() if "Winter concert" in ics]
    assert len(on) == (op == "move") and all("20261211" in ics and "DTSTART:20261210" not in ics for ics in on)


def test_after_the_old_day_is_moved_a_late_tap_adds_no_second_one(s):
    two_mails(s, dates(11))
    path = next(p for p, e in s.icloud.events.items() if "Winter concert" in str(e))
    s.icloud.human_edit(path, "DTSTART:20261210T233000Z", "DTSTART:20261211T233000Z")
    s.icloud.human_edit(path, "DTEND:20261211T003000Z", "DTEND:20261212T003000Z")
    tap(s, "Add this day too")
    assert "Already on your calendars" in told(s)[0][0] and len([e for e in family(s) if "concert" in e]) == 1


def test_a_first_day_no_longer_on_family_asks_nothing_and_isnt_named(s):
    get(s, "Maple School news", dates(10)[0], *dates(10)[1], running=True)
    told(s)
    s.icloud.events.pop(next(p for p, e in s.icloud.events.items() if "Winter concert" in str(e)))
    get(s, "More news", *second_sentence(), running=True)
    [(text, buttons)] = told(s)
    assert buttons == ["Undo"] and "also" not in text


def test_a_first_day_that_has_passed_asks_nothing(s):
    get(s, "Maple School news", "The winter concert is Thursday, October 22 at 6:30 PM.", item(
        "Winter concert", "2026-10-22", "18:30"), running=True)
    assert [b for _, b in told(s)] == [["Undo"]]
    s.clock.advance(hours=48)
    get(s, "More news", "The winter concert is Monday, October 26 at 6:30 PM.", item(
        "Winter concert", "2026-10-26", "18:30"), running=True)
    [(text, buttons)] = told(s)
    assert buttons == ["Undo"] and "also" not in text


def test_a_first_day_still_on_its_way_to_family_counts(s, monkeypatch):
    get(s, "Maple School news", dates(10)[0], *dates(10)[1], running=True)
    told(s)
    s.icloud.events.pop(next(p for p, e in s.icloud.events.items() if "Winter concert" in str(e)))
    s.ledger.db.execute("UPDATE mail_dates SET state='fam_add' WHERE what='Winter concert'")
    monkeypatch.setattr(s.md.family, "put_new", lambda *a, **k: None)          # Family doesn't take it yet
    get(s, "More news", *second_sentence(), running=True)
    assert ["Add this day too", "Leave it"] in [b for _, b in told(s)]


@pytest.mark.parametrize("second", [dates(17), sentence(18, "Friday"), sentence(31, "Thursday")])
def test_a_new_day_any_distance_off_asks_and_names_the_first(s, second):
    text, buttons = two_mails(s, second)
    assert buttons == ["Add this day too", "Leave it"] and "On: Winter concert (already on for Thu Dec 10)" in text


@pytest.mark.parametrize("name", ["Winter concert", "Winter concert (Grades 3-5)", "Concert"])
def test_a_first_day_someone_put_on_by_hand_asks_too_a_longer_or_shorter_name_included(s, name):
    seed(s, name, "DTSTART;VALUE=DATE:20261217", "DTEND;VALUE=DATE:20261218")
    get(s, "Maple School news", CONCERT_TEXT, CONCERT, running=True)
    [(text, buttons)] = told(s)
    assert buttons == ["Add this day too", "Leave it"] and "(already on for Thu Dec 17)" in text and PUT[0] not in family(s)


def test_a_day_still_waiting_on_a_card_asks_and_names_it(s):
    """Else his Apply on the first card, later, leaves both days on, and nothing ever named the two."""
    get(s, "Maple School news", "The winter concert is December 10 at 6:30 PM.", CONCERT, running=True)    # no weekday
    [(_, buttons)] = told(s)
    assert buttons == ["Apply", "Leave it"]
    get(s, "More news", *second_sentence(), running=True)
    [(text, buttons)] = told(s)
    assert buttons == ["Add this day too", "Leave it"] and family(s) == []
    assert "(another email says Thu Dec 10, not on yet)" in text and text.endswith(
        "The other day has a card of its own. If the day changed, tap Leave it on that one.")


def test_two_mails_read_together_with_two_days_both_ask(s):
    n = len(s.inbox.mail)
    for i, (text, *items) in enumerate([(sentence(10, "Thursday")[0], CONCERT), second_sentence()], 1):
        s.inbox.mail[n + i] = t.raw(n + i, f"School news {i}", text)
        s.engine.answers[f"School news {i}"] = items
    s.clock.advance(minutes=6)
    for _ in range(4):
        tick(s, minutes=2)
    assert family(s) == [] and [b for _, b in told(s)] == [["Add this day too", "Leave it"]] * 2


def test_another_day_from_the_same_email_is_no_other_day(s):
    get(s, "Maple School news", CONCERT_TEXT, CONCERT, running=True)
    [row] = s.md.school._rows("what='Winter concert'")
    row, there = {**row, "day": "2026-12-17"}, s.md.school._family()
    assert s.md.school._others(row, there) == ([], [])
    assert s.md.school._others({**row, "message_id": "<9@mail.example>"}, there) == (["2026-12-10"], [])


def test_a_thing_on_every_week_names_only_the_nearest_days(s):
    seed(s, "Winter concert", "DTSTART;VALUE=DATE:20261123", "DTEND;VALUE=DATE:20261124\r\nRRULE:FREQ=WEEKLY;COUNT=6")
    get(s, "Maple School news", CONCERT_TEXT, CONCERT, running=True)
    [(text, buttons)] = told(s)
    assert "(already on for Mon Nov 30, Mon Dec 7, Mon Dec 14 and other days)" in text


@pytest.mark.parametrize("subject", ["From the nurse", "IEP notes", "Grades", "Conduct today", "A private note"])
def test_a_private_subject_is_not_read_just_for_who_sent_it(s, subject):
    options(s, school_senders=TEACHER)
    get(s, subject, CONCERT_TEXT, CONCERT, running=True, frm=TEACHER, name="R Lane")
    assert s.engine.asked == []


@pytest.mark.parametrize("grade", ["Grade 2 play", "Grade 3 play"])
def test_another_grades_event_is_another_event(s, grade):
    seed(s, "Grade 2 play", "DTSTART;VALUE=DATE:20261217", "DTEND;VALUE=DATE:20261218")
    get(s, "Maple School news", f"The {grade} is Thursday, December 10 at 6:30 PM.", item(grade, "2026-12-10", "18:30"), running=True)
    assert [b for _, b in told(s)] == [["Undo"] if "3" in grade else ["Add this day too", "Leave it"]]


def test_a_second_day_from_an_unlisted_sender_names_both_and_says_the_first_stays(s):
    options(s, school_senders="office@maple.example")
    text, buttons = two_mails(s, sentence(11, "Friday"), frm="r.lane@maple.example")
    assert buttons == ["Apply", "Leave it"] and "(already on for Thu Dec 10)" in text and text.endswith(
        "An earlier day stays on the calendar until you tell Cain to move it or take it off.")


def test_a_day_only_date_sent_back_to_a_card_has_its_time_again(s):
    """Its write fails, and by the next try the school is off the list."""
    s.icloud.down = True
    text = "The winter concert is Thursday, December 10. We sing at 6:30 PM."
    get(s, "Maple School news", text, CONCERT, running=True)
    row = s.ledger.db.execute("SELECT * FROM mail_dates WHERE what='Winter concert'").fetchone()
    s.ledger.db.execute("UPDATE mail_dates SET state='fam_add', told='school_day', at='', shown='day 18:30', batch='x',"
                        " told_batch='x', wrote_at=created_at WHERE key=?", (row["key"],))
    options(s, school_senders="")
    s.icloud.down = False
    for _ in range(3):
        tick(s, minutes=2)
    [(text, buttons)] = told(s)
    assert "Thu Dec 10 at 6:30 PM: On: Winter concert" in text and buttons == ["Apply", "Leave it"] and family(s) == []


def test_a_weekly_thing_asks_each_week_a_new_mail_gives_it(s):
    """A second day may be a correction, and nothing in the mail says which: one card, never a guess."""
    for day in (3, 10):
        text, items = dates(day, what="Library day", at="")
        get(s, f"Maple School news {day}", text, *items, running=True)
    assert told(s)[-1][1] == ["Add this day too", "Leave it"] and [e for e in family(s) if "Library" in e] == ["20261203 On: Library day"]


def test_a_thing_an_earlier_mail_gave_every_few_days_asks_too_and_names_the_days(s):
    text, items = dates(1, 3, what="Chess practice")
    get(s, "Maple School news", text, *items, running=True)
    cards = [t for t, b in told(s) if b == ["Apply", "Leave it"]]
    assert len(cards) == 2 and "already on" not in str(cards)
    s.ledger.db.execute("UPDATE mail_dates SET state='family' WHERE what='Chess practice'")      # he applied both
    seed(s, "On: Chess practice", "DTSTART;VALUE=DATE:20261201", "DTEND;VALUE=DATE:20261202\r\nRRULE:FREQ=DAILY;INTERVAL=2;COUNT=2")
    text, items = dates(8, what="Chess practice")
    get(s, "More news", text, *items, running=True)
    [(text, buttons)] = told(s)
    assert buttons == ["Add this day too", "Leave it"] and "(already on for Tue Dec 1, Thu Dec 3)" in text


@pytest.mark.parametrize("frm, senders, direct", [
    ("office@oakschool.example", "oakschool.example", True),                 # a school's own domain
    ("oak@parentsquare.example", "parentsquare.example, maple@parentsquare.example", False),    # a platform many schools send from
    ("oak@mail.parentsquare.example", "parentsquare.example, mail.parentsquare.example", False),
    ("oak@parentsquare.example", "oak@parentsquare.example", True)])
def test_a_shared_platform_address_adds_nothing_without_a_tap_unless_it_is_listed_exactly(s, frm, senders, direct):
    (s.data / "options.json").write_text(json.dumps({"school_senders": senders}))
    get(s, "Oak School news", CONCERT_TEXT, CONCERT, frm=frm, running=True)
    [(text, buttons)] = told(s)
    assert (family(s) == PUT) is direct and buttons == (["Undo"] if direct else ["Apply", "Leave it"])
    assert direct or "isn't in school_senders" in text and "6:30 PM" in text

"""The checks code makes on the second reader's answer to a school date, straight at school_dates.judged. The other half, from
an email coming in to what he sees, is in test_school_reading.py. All mail is made up. It's sent Wed Oct 21, 2026, 8 AM."""
import re
from datetime import date, datetime
from types import SimpleNamespace

import pytest

from harness import mail_gate, school_dates
from harness.mail_dates import Found


def on(what, day, text, quote, *others, subject="School news", at="08:00", **says) -> bool:
    """Whether a date both readers are sure of goes on, quoted like this from an email with this text."""
    m = SimpleNamespace(subject=subject, own=text, lines=text, sent=datetime.fromisoformat(f"2026-10-21T{at}:00-04:00"))
    first, *rest = [Found(name, date.fromisoformat(f"2026-{d}"), "event", direct=True) for name, d in ((what, day), *others)]
    answer = {"happening": True, "for_them": True, "open": False, "doubt": "", "kind": "date", "quote": quote,
              "sentences": [{"number": n + 1, "open": False} for n in range(len(school_dates.hedges(m)))]} | says
    return school_dates.judged(m, first, answer, [first, *rest]).direct


def test_only_a_plain_yes_goes_on():
    fair = "Fair", "11-09", "The fair is Nov 9.", "The fair is Nov 9."
    assert on(*fair)
    for says in ({"happening": False}, {"for_them": False}, {"open": True}, {"open": None}, {"doubt": "if dry"}, {"kind": "other"},
                 {"sentences": None}, {"sentences": [{"number": 1, "open": False}]}):
        assert not on(*fair, **says)
    assert not on(*fair[:3], "")


@pytest.mark.parametrize("text, quote, day, on_", [
    ("The fair is next Friday.", "Friday", "10-23", False), ("The fair is this Friday.", "Friday", "10-23", True),
    ("The fair is the second Friday.", "Friday", "10-23", False), ("The fair is the Friday after Thanksgiving.", "The fair is the Friday", "10-23", False),
    ("The fair is Friday after school.", "The fair is Friday", "10-23", True), ("The fair is Friday or Monday.", "The fair is Friday", "10-23", False),
    ("The fair is a week from tomorrow.", "tomorrow", "10-22", False), ("The fair is Friday. Hats are due next Friday.", "Friday", "10-23", False),
    ("The fair is Nov 9th or the 10th.", "The fair is Nov 9th", "11-09", False), ("The fair is Nov 9-10.", "The fair is Nov 9", "11-09", False),
    ("The fair is 11/9-11/10.", "The fair is 11/9", "11-09", False), ("The fair is Nov 9, 10 and 11.", "The fair is Nov 9", "11-09", False),
    ("The fair is Nov 9 through Friday.", "The fair is Nov 9", "11-09", False), ("The fair is Nov 9, not Nov 10.", "The fair is Nov 9", "11-09", False),
    ("The fair is the 8th or 9th of November.", "9th of November", "11-09", False), ("The fair is the week of Nov 9.", "Nov 9", "11-09", False),
    ("Tuesday, Nov 9 is the fair.", "Nov 9 is the fair", "11-09", False),
    ("Hats are due Nov 2 and the fair is Nov 9.", "Hats are due Nov 2 and the fair is Nov 9", "11-09", False),
    ("Hats are due tomorrow and the fair is Nov 9.", "Hats are due tomorrow and the fair is Nov 9", "11-09", False),
    ("Hats are due Nov 2 and the fair is Nov 9.", "the fair is Nov 9", "11-09", False), ("The fair is Nov 9 - 6 to 8 PM.", "The fair is Nov 9", "11-09", True),
    ("Fair tomorrow, Oct 23.", "Fair tomorrow", "10-22", False), ("Nov 9: Hats\nNov 10: Fair", "Nov 10: Fair", "11-10", True),
    ("A 1/2 day and fair on Nov 9.", "A 1/2 day and fair on Nov 9", "11-09", True), ("Fair Nov 9 and 3rd grade trip Nov 10.", "Fair Nov 9", "11-09", False),
    # The words around the quote never give a day: it has to hold the whole date itself.
    ("Rehearsal Nov 9, concert Nov 10", "9, concert", "11-09", False), ("The fair is Nov 9, in the gym.", "9, in the gym", "11-09", False),
    ("The fair is Nov 9, 2026.", "The fair is Nov 9", "11-09", False), ("The fair is Monday, Nov 9.", "Nov 9", "11-09", True),
    ("The fair is Nov 9.", "9", "11-09", False), ("The fair is Friday, Oct 23.", "Friday, Oct 23", "10-23", True),
    ("The fair is Nov 9.", "The fair is Nov", "11-09", False), ("The fair is tomorrow in the gym.", "in the gym", "10-22", False),
    # A second day in the sentence, and it could be on either.
    ("Rehearsal Nov 9, concert Nov 10", "Nov 9, concert", "11-09", False), ("Rehearsal Nov 9, fair the next day.", "Nov 9, fair", "11-09", False),
    ("The fair is 8 or 9 November.", "9 November", "11-09", False), ("The fair is 9 Nov-13 Nov.", "The fair is 9 Nov", "11-09", False),
    ("The fair is Friday (Oct 23).", "The fair is Friday", "10-23", False), ("The fair is next\nFriday.", "Friday", "10-23", False),
    ("Hats are due Nov 2. The fair is Nov 9.", "The fair is Nov 9", "11-09", True), ("The 3rd annual fair is Nov 9.", "fair is Nov 9", "11-09", True),
    ("Our November fair is Nov 9 and you may come.", "fair is Nov 9", "11-09", True), ("The fair is Nov 9th\n10 Nov for us.", "The fair is Nov 9th", "11-09", False)])
def test_the_words_quoted_give_the_day_themselves_in_a_sentence_with_no_other(text, quote, day, on_):
    assert on("Fair", day, text, quote) is on_


@pytest.mark.parametrize("rest, on_", [(x, False) for x in (
    # Another day, however it's written.
    " for us, the 10th for you.", ", then on Mondays.", ", the play in two weeks.", ", the play a week later.", ", the play the following week.",
    ", the play next Monday.", ", the play on Halloween.", ", the play in December.", "-Nov 13.", ", for us may 5.", " (and 16).", ", for us on 10th.",
    ", for us the tenth.", ", for us the twenty-first.", ", for us the ninth.", ", for us the thirteenth.", ", for us 2026-11-10.",
    ", setup the previous evening.", ", setup the day prior.", ", setup a week earlier.",
    ", for us November tenth.", ", for us 10.11.", "+10.", " next year.", ", the play that weekend.", ", the play two days on.", ", the play 48 hours later.",
    # A full stop that may end no sentence, and a line that breaks off.
    " with Ms. Lee, Nov 10 for us.", " with Mrs. Lee, Nov 10 for us.", " with J. Lee, Nov 10 for us.", " at approx. six, Nov 10 for us.", " in the aud. two, Nov 10 for us.",
    " orig. It is Nov 10 now.", " in the gym. Nov 10 for us.", " in the gym. Friday for us.", " in the gym. 10 Nov for us.",
    "\nor 10.", ",\nNov 10 for us.", ",\nFor us Nov 10.", "\nNov 10 for us.", "\nFriday for us.")] + [(x, True) for x in (
    " and 3rd grade sings.", " for the ninth grade.", " (2026-11-09).", " and tickets are 6.50.", " and grade 5 may come.", ": hats on.\nNov 10: Hats",
    "\n11/10: Hats", "\nTuesday, Nov 10 - Hats", "\nTuesday: Hats")])
def test_a_second_day_in_the_sentence_makes_a_card(rest, on_):
    assert on("Fair", "11-09", "The fair is Nov 9" + rest, "The fair is Nov 9", *[("Hats", "11-10")] * ("Hats" in rest)) is on_


@pytest.mark.parametrize("above, on_", [
    ("Next week:\n", False), ("Hats are due next week. ", False), ("Next week:\nHats come first. Bring one. ", False), ("The week of Nov 16:\n", False),
    ("The week of the 16th:\nHats come first. ", False), ("The following week:\n", False), ("Two weeks from now:\n", False), ("In two weeks:\n", False),
    ("Nov 16 to 20\nHats come first. ", False), ("Hats are due Nov 16. ", False), ("Hats are due Nov 16. Bring one. ", True), ("Hats are due. ", True)])
def test_a_weekday_that_what_stands_above_may_put_in_another_week_asks(above, on_):
    assert on("Fair", "10-23", above + "The fair is Friday.\nNext week we rest.", "The fair is Friday") is on_


@pytest.mark.parametrize("what, text, on_", [
    # Both readers put the concert on the rehearsal's day.
    ("Concert", "The rehearsal is Nov 9. The concert is Nov 10.", False), ("Rehearsal", "The rehearsal is Nov 9. The concert is Nov 10.", True),
    ("Concert", "The rehearsal is Nov 9. The show is on the 10th.", False), ("Concert", "The rehearsal is Nov 9.", True),    # one day: nothing to mix up
    ("Concerts", "Our concert is Nov 9. Hats are due Nov 2.", True),                                                       # one word, as a stem
    # The name in the sentence before, unless that gives a day of its own.
    ("Concert", "The concert is almost here! It is on Nov 9. Hats are due Nov 2.", True),
    ("Concert", "The concert is almost here! Bring a friend. It is on Nov 9. Hats are due Nov 2.", False),
    ("Concert", "The concert was Nov 1. It is Nov 9 for hats.", False), ("Concert", "The concert is Friday. It is Nov 9 for hats.", False),
    ("Concert", "The concert is on the 10th. It is Nov 9 for hats.", False),
    # Another sentence has all the same words of the name, with another day.
    ("Winter concert", "Winter concert rehearsal is Nov 9. The winter concert is Nov 10.", False),
    ("Winter concert rehearsal", "Winter concert rehearsal is Nov 9. The winter concert is Nov 10.", True),
    ("Winter concert", "The winter play is Nov 9. The winter concert is Nov 10.", False),
    ("Winter concert", "The winter concert is almost here! It is Nov 10. The winter concert is Nov 9.", False),
    ("Photo club", "The photo club is Nov 9. The photo club meets Mondays.", True),                                        # a habit is no day
    # Words that tell nothing apart: "day" and the like, a month or a weekday, the school's name, a teacher's.
    ("Field Day", "Field Day is Nov 9. Picture Day is Nov 10.", True), ("Picture Day", "Field Day is Nov 9. Pictures are Nov 10.", False),
    ("Monday in November", "Rehearsal is Monday, Nov 9 in November. Hats are due Nov 2.", False),
    ("Maple School concert", "The Maple School rehearsal is Nov 9. Hats are due Nov 2.", False),
    ("Ms. Lane's concert", "Rehearsal with Ms. Lane is Nov 9. Hats are due Nov 2.", False)])
def test_the_sentence_quoted_is_about_its_date_when_the_email_has_a_second_day(what, text, on_):
    quote = next(x for x in re.split(r"(?<=[.!]) (?!Lane)", text) if "Nov 9" in x)
    assert on(what, "11-09", text, quote, subject="News") is on_


@pytest.mark.parametrize("text, day, on_", [
    ("Wear red tomorrow.", "10-22", True), ("Hat day is this Friday.", "10-23", True), ("We start Monday!", "10-26", True),
    ("The game is today at 6 PM.", "10-21", True), ("Wear red tomorrow, Thursday.", "10-22", True),
    ("Wear red tomorrow.", "10-23", False),                             # the readers say another day than code reckons
    ("Hat day is this Friday.", "10-30", False), ("The form is due next Friday.", "10-23", False),
    ("The form is due next Friday.", "10-30", False), ("Book club is on Fridays.", "10-23", False),
    ("Book club is every Friday.", "10-23", False), ("The form is due in two days.", "10-23", False),
    ("See you on the 23rd.", "10-23", False), ("We meet Friday or Monday.", "10-23", False),
    ("The play is Wednesday.", "10-28", False),                        # sent on a Wednesday
    ("Hat day is Friday, October 30.", "10-23", False),                 # a written date goes before words
    ("Hats are due tomorrow and not Nov 9.", "10-22", False)])
def test_a_day_in_words_goes_on_only_when_code_reckons_the_same_single_day(text, day, on_):
    assert on("Hat day", day, text, text) is on_


@pytest.mark.parametrize("sent, on_", [("00:30", False), ("03:59", False), ("04:00", True)])
def test_a_day_in_words_in_an_email_sent_in_the_small_hours_asks(sent, on_):
    assert on("Hat day", "10-22", "Wear red tomorrow.", "Wear red tomorrow.", at=sent) is on_


def test_off_is_heard_in_the_subject_and_the_text():
    assert mail_gate.off("Concert cancelled", "Hello.") and mail_gate.off("Concert", "It is postponed.") and not mail_gate.off("Concert", "It is on.")

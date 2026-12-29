"""The checks code makes on the second reader's answer to a school date, straight at school_dates.judged. The other half, from
an email coming in to what he sees, is in test_school_reading.py. All mail is made up. It's sent Wed Oct 21, 2026, 8 AM."""
import re
from dataclasses import replace
from datetime import date, datetime
from types import SimpleNamespace

import pytest

from harness import mail_gate, school_dates
from harness.mail_dates import Found


FAIR = "Fair", "11-09", "The fair is Nov 9.", "The fair is Nov 9."
NOV_9 = "The fair is Nov 9"
HATS, NO_SCHOOL = ("Hats", "11-16"), ("No school", "11-26")


def judge(what, day, text, quote, /, *others, subject="School news", at="08:00", time="", email={}, row={}, **says):
    """A date both readers are sure of, quoted like this from an email with this text, after code's checks. `says` is what else
    the second reader answers; `email` and `row` change the email or what was found."""
    m = SimpleNamespace(**{"subject": subject, "own": text, "lines": text, "sent": datetime.fromisoformat(f"2026-10-21T{at}:00-04:00"),
                           "sender": "Office <office@maple.example>", "proven": "office@maple.example", "cut": False} | email)
    first, *rest = [Found(name, date.fromisoformat(f"2026-{d}"), "event", direct=True, listed=True, at=time)
                    for name, d in ((what, day), *others)]
    first = replace(first, **row)
    answer = {"happening": True, "for_them": True, "open": False, "doubt": "", "kind": "date", "quote": quote, "starts": time,
              "sentences": [{"number": n + 1, "open": False} for n in range(len(school_dates.asked(m)[0]))]} | says
    return school_dates.judged(m, first, answer, [first, *rest])


def on(*date_, **how) -> bool:
    return judge(*date_, **how).direct


def fair(text, quote="The fair is Nov 9.", *others, **how) -> bool:
    return on("Fair", "11-09", text, quote, *others, **how)


def also(what, text) -> list:
    """What else the first reader found there, by its own word and day."""
    return [(x, day) for x, day, words in (("Hats", "11-02", "Hats are due Nov 2"), ("Hats", "11-09", "Nov 9: Hats"), ("Hats", "11-16", "due Nov 16"),
                                           ("Concert", "11-10", "concert is Nov 10"), ("Picture Day", "11-10", "Picture Day is Nov 10"))
            if words in text and x != what]


def test_only_a_plain_yes_goes_on():
    assert on(*FAIR)
    for says in ({"happening": False}, {"for_them": False}, {"open": True}, {"open": None}, {"doubt": "if dry"}, {"kind": "other"},
                 {"quote": ["The fair is Nov 9."]}, {"doubt": None}, {"doubt": []}, {"kind": None}):
        assert not on(*FAIR, **says)
    assert not on(*FAIR[:3], "")


def test_every_sentence_sent_needs_its_own_plain_no():
    text = "The fair is Nov 9. We heard from the principal. It is on."
    no = [{"number": n, "open": False} for n in (1, 2, 3, 4)]  # the subject is the first
    assert fair(text, sentences=no) and fair(text, sentences=no[::-1])
    for n in range(4):
        for bad in (True, None, 0, "false"):
            assert not fair(text, sentences=[*no[:n], {"number": n + 1, "open": bad}, *no[n + 1:]])
        assert not fair(text, sentences=no[:n] + no[n + 1:]) and not fair(text, sentences=[*no, no[n]])  # one missing, one twice
    for bad in (None, {}, [], [*no, {"number": 5, "open": False}], [None, *no[1:]], [{"open": False}, *no[1:]],
                [{"number": True, "open": False}, *no[1:]]):
        assert not fair(text, sentences=bad)


def test_the_sentences_are_the_whole_email_and_no_more_than_can_be_answered_for():
    m = SimpleNamespace(subject="Postponed", own="The fair is Nov 9.\n\nWear a hat! Is it on?\n---\nYes",
                        lines="The fair is Nov 9.", sent=datetime.fromisoformat("2026-10-21T08:00:00-04:00"))
    assert school_dates.asked(m)[0] == ["Postponed", "The fair is Nov 9.", "Wear a hat!", "Is it on?", "Yes"]
    for lines, on_ in ((38, True), (39, False)):  # and the subject, and the fair's own
        text = "The fair is Nov 9.\n" + "Hats are fun.\n" * lines
        assert fair(text) is on_


def test_a_condition_in_what_was_not_sent_asks():
    assert not on(*FAIR, email={"lines": "The fair is Nov 9.\n--\nIf it's dry."})


@pytest.mark.parametrize("email, row", [({"proven": ""}, {}), ({"proven": "other@maple.example"}, {}), ({"cut": True}, {}),
                                        ({"subject": "Fwd: Fair"}, {}), ({}, {"listed": False}), ({}, {"direct": False})])
def test_the_checks_themselves_ask_who_sent_it_and_what_it_is(email, row):
    assert not on(*FAIR, email=email, row=row) and Found("Fair", date(2026, 11, 9), "event").listed is False


@pytest.mark.parametrize("text, subject", [
    ("The fair is Nov 9. We heard from the principal. It is postponed.", "School news"), ("The fair is Nov 9.", "Postponed"),
    ("The fair is Nov 9. Bring a friend. The bake sale is cancelled.", "School news"),
    ("The fair is Nov 9. The bake sale is called\noff.", "School news")])
def test_a_word_for_off_or_moved_anywhere_asks_for_every_date(text, subject):
    assert not fair(text, subject=subject)
    assert not fair(text, subject=subject, kind="class")


@pytest.mark.parametrize("text, others, on_", [
    ("The fair is Nov 9. The play is Nov 10.", [("Play", "11-10")], True),
    # Not by the day alone.
    ("The fair is Nov 9\nNov 16: new date\nNov 16: Hats", [HATS], False), ("The fair is Nov 9\nNov 16: Hats on", [HATS], True),
    ("The fair is Nov 9\nNov 17: Hats on", [HATS], False), ("The fair is Nov 9\nHats on the 16th", [HATS], True),
    # A day gone by, or the newsletter's own.
    ("October 21, 2026\nThe fair is Nov 9. The picnic was Oct 3.", (), True), ("Oct 21, and the 16th\nThe fair is Nov 9.", (), False)] + [
    (NOV_9 + rest, (), on_) for rest, on_ in (
        (" for staff and the twenty-first for families.", False), (" for staff and the first for families.", False),
        (" for 4th grade and the third for 5th grade.", False), (" for the first time.", True), (" with a prize for the first place.", True))])
def test_a_second_day_is_one_found_by_its_name_or_every_date_asks(text, others, on_):
    assert fair(text, NOV_9, *others) is on_


@pytest.mark.parametrize("more, others", [(x, ()) for x in (
    "Nov 16: new date", "The new date is the 16th.", "The new date is the tenth.", "Nov 16", "Nov 16, 6 PM: new date", "At noon on Nov 16",
    "The following Monday", "The new date is this coming Monday.", "Fair: Nov 16", "Fair: Nov 9 / Nov 16")] + [
    # What was found names it only on its own day.
    ("Nov 16: new date", [HATS]), ("Nov 23: Hats", [HATS]), ("No school Nov 27", [NO_SCHOOL]),
    # A name that was found, beside a day that isn't its own, whatever else is said.
    ("The fair is now Nov 16.", ()), ("Fair: please note November 18", ()), ("The fairs rehearse on Nov 18.", ()), ("The fair is now Nov 16.", [HATS]),
    ("Hats are now due Nov 23.", [HATS]),
    ("Hats are due Nov 16 and Nov 23.", [HATS]),
    # Its own name, though the day is another's: the one in the sentence, or in a short one right after.
    ("The fair is a week later now.", ()), ("Hats for the fair are due Nov 16.", [HATS]), ("Hats are due Nov 16, and so is the fair.", [HATS]),
    ("Hats are due Nov 16. So is the fair.", [HATS])])
def test_a_bare_new_day_or_one_beside_a_name_is_a_card_though_the_second_reader_says_no_to_every_sentence(more, others):
    for text in (f"The fair is Nov 9.\n{more}", f"The fair is Nov 9. Bring a friend.\n{more}", f"{more}\nThe fair is Nov 9."):
        assert not fair(text, "The fair is Nov 9.", *others)


def test_a_school_word_of_the_name_is_no_other_thing_beside_its_own_day():
    first = "The Grade 5 concert is Nov 9."
    for more, on_ in (("Grade 5: Nov 9 or Nov 16", False), ("Grade 5: Nov 16", False), ("Grade 5 pupils sing Nov 16", True)):
        assert on("Grade 5 concert", "11-09", f"{first}\n{more}", first) is on_


@pytest.mark.parametrize("more, others", [(x, ()) for x in (
    "Teachers train on Nov 13.", "No school on Nov 26.", "School is closed on Nov 26.", "The Grade 5 choir sings on Nov 18.", "Parent meeting: Nov 17",
    "The first term ends on Nov 20.",
    # A change in words of its own is no other to code.
    "We'll hold it on Nov 16 instead.", "It's a week later now.", "It's now Nov 16.")] + [
    ("Nov 16: Caps on", [HATS]), ("No school Nov 26", [NO_SCHOOL])])
def test_a_second_day_with_words_of_its_own_rests_on_the_second_readers_answer_for_it(more, others):
    said = "Fair", "11-09", f"The fair is Nov 9.\n{more}", "The fair is Nov 9.", *others
    assert on(*said) and not on(*said, sentences=[{"number": n, "open": n == 3} for n in (1, 2, 3)])


def test_a_class_on_two_days_is_named_by_each_and_on_a_third_asks():
    for more, others, left in (("Art is Nov 16.", [("Art", "11-16")], True), ("Art is Nov 16.", (), False), ("Art is Nov 23.", [("Art", "11-16")], False),
                               ("Art has a guest on Nov 23.", [("Art", "11-16")], False)):
        got = judge("Art", "11-09", f"Art is Nov 9. {more}", "Art is Nov 9.", *others, kind="class")
        assert got is None if left else got and not got.direct


def test_a_date_with_no_yes_of_its_own_never_leaves_as_a_class():
    art = "Art class", "11-09", "Art class is Nov 9.", "Art class is Nov 9."
    assert judge(*art, kind="class") is None
    assert judge(*art, kind="class", row={"direct": False}).direct is False


def test_the_parts_of_one_event_on_two_days_ask():
    parts = "Concert", "11-09", "The concert rehearsal is Nov 9. The performance is Nov 10.", "The concert rehearsal is Nov 9."
    for others in ((), [("Performance", "11-10")]):  # the second reader's to see
        assert not on(*parts, *others, sentences=[{"number": n, "open": n == 2} for n in (1, 2, 3)])


def test_a_date_is_never_explained_by_its_own_name():
    fair, first = ("Book fair", "11-16"), "The concert is Nov 9."
    for more, on_ in (("The book fair is Nov 16, and so is the concert.", False), ("The book fair is Nov 16.", True),
                      ("The book fair is Nov 16. The concert too.", False), ("The book fair is Nov 16.\nThe concert has songs.", True),
                      ("The book fair is Nov 16. The concert has many songs and a long break.", True)):
        assert on("Concert", "11-09", f"{first} {more}", first, fair) is on_
    # Nor by one it shares with another's name, whose day this isn't.
    assert not on("Concert", "11-09", f"{first} The book fair and the concert tickets are Nov 16.", first, fair, ("Concert tickets", "11-12"))
    two = "The concert rehearsal is Nov 9. The concert performance is Nov 10."
    assert not on("Concert", "11-09", two, two[:31], ("Performance", "11-10"))


@pytest.mark.parametrize("what, first, more, other", [
    ("Concert", "The concert is Nov 9.", "The concert performance is Nov 10.", "Concert performance"),
    ("Concert", "The concert is Nov 9.", "The performance is Nov 10.", "Concert performance"),
    ("Concert", "The concert is Nov 9.", "The spring concert is Nov 10.", "Spring Concert"),
    ("Spring Concert", "The spring concert is Nov 9.", "The concert is Nov 10.", "Concert"),
    ("Spring concert", "The spring concert is Nov 9.", "The spring picnic is Nov 10.", "Spring picnic"),
    ("Concert", "The concert is Nov 9.", "The performance is the next day.", "Concert performance")])
def test_a_name_that_shares_a_word_with_this_dates_own_never_explains_its_day(what, first, more, other):
    for text in (f"{first} {more}", f"{more} {first}"):
        assert not on(what, "11-09", text, first, (other, "11-10"))


@pytest.mark.parametrize("of", ["starting", "beginning", "commencing"])
def test_a_week_is_no_day(of):
    assert not fair(f"The fair is the week {of} Nov 9.", f"The fair is the week {of} Nov 9.")


@pytest.mark.parametrize("text, on_", [(f"The fair {x}.", False) for x in (
    "runs during the week starting on Nov 9", "runs in the week that starts Nov 9", "is in the week beginning on Nov 9",
    "is the week which kicks off on Nov 9",
    "is in the week (starting Nov 9)", "is some weekend near Nov 9", "is in the month from Nov 9", "is in the wk of Nov 9",
    "is the week's start, Nov 9",
    "is the Nov 9 weekend", "is in the Nov 9 school week", "is next week on Nov 9", "is in the week\nof Nov 9")] + [
    ("The fair is Nov 9. It ends the week.", True), ("This week. The fair is Nov 9.", True), ("This week's fair is Nov 9.", False),
    ("Weekly news: the fair is Nov 9.", True)])
def test_any_week_that_leads_to_the_day_asks(text, on_):
    assert fair(text, text.split(". The ")[-1] if on_ else text) is on_


@pytest.mark.parametrize("what, text", [
    ("Spirit Week", "Spirit Week of Nov 9."), ("Spirit Week", "Spirit Week starts Nov 9."), ("Spirit Week", "Spirit Week is the week of Nov 9."),
    ("Spirit Week", "Spirit Week starts Nov 9. Hats on.\nSpirit Week begins Nov 9!"),
    ("Week 3", "Week 3 of Nov 9."), ("Camp week 3", "Camp week 3 of Nov 9."), ("Camp week 3", "Camp: week 3 starts Nov 9."), ("Week 3 of camp", "Week 3 of camp starts Nov 9."),
    ("Harvest Weekend", "Harvest Weekend of Nov 9."), ("Reading Month", "Reading Month from Nov 9."), ("Spirit Week", "The week's spirit day is Nov 9."),
    ("Week of service", "Service is the week of Nov 9.")])
def test_a_week_the_thing_is_named_for_asks_like_any_other(what, text):
    assert not on(what, "11-09", text, text.split(". ")[0])


def test_a_week_in_another_sentence_is_no_word_for_when():
    assert fair("The fair ends the week. It is Nov 9.", "The fair ends the week. It is Nov 9.")          # another sentence's week


@pytest.mark.parametrize("text, first, second, at", [(NOV_9 + rest, at, at, at) for rest, at in (
    (" at 6 PM.", "18:00"), (", 6 PM.", "18:00"), (", and starts 6:30 p.m.", "18:30"), (" from 4:00 to 7:00 PM.", "16:00"),
    (" (4 PM - 7 PM).", "16:00"), (" @ noon.", "12:00"), (" at 6 PM. It starts at 5 PM.", "18:00"))] + [(NOV_9 + rest, *said, "") for rest, *said in (
    (" at 6 PM.", "18:00", ""), (" at 6 PM.", "18:00", "17:00"), (" at 6 PM.", "18:00", None), (" at 6 PM.", "17:00", "17:00"),
    (" at 6 PM.", "", "18:00"), (" and ends at 6 PM.", "18:00", ""),
    # They agree, and it's in no shape of a start.
    (" and runs until 8 PM.", "20:00", "20:00"), (", pick up by 3 PM.", "15:00", "15:00"), (" at 6 PM and at 7 PM.", "18:00", "18:00"),
    (" at 6 PM in the gym and 7 PM in the hall.", "18:00", "18:00"), (" at 6:30.", "18:30", "18:30"))])
def test_a_time_goes_on_only_when_both_readers_and_the_email_say_the_same_one_start(text, first, second, at):
    got = judge("Fair", "11-09", text, text.split(". ")[0], time=first, starts=second)
    assert got.direct and (got.at, got.whole_day) == (at, not at)


@pytest.mark.parametrize("text", (
    "The fair on Nov 9 ends at 6 PM.", "The fair is Nov 9. Doors open at 6 PM.", "The fair is Nov 9 and closes at 6 PM.",
    "The fair is Nov 9, with pick-up at 6 PM.",
    "The fair ends Nov 9 at 6 PM.", "Pick-up for the fair is Nov 9 at 6 PM.", "The fair is Nov 9, 6 PM pick-up.",
    "The fair is Nov 9 and at 6 PM it ends.",
    "6 PM on Nov 9 is when the fair ends.", "Nov 9 at 6 PM: the fair ends.", "Nov 9: fair ends 6 PM", "The fair is Nov 9 at 6 PM at the latest.",
    "The fair is Nov 9 at 6 PM in case of rain.", "The fair at Lincoln Closes on Nov 9 at 6 PM.", "Join us on Nov 9 at 6 PM for the fair clean-up.",
    "Doors for the fair open Nov 9 at 6 PM.", "The fair bus is Nov 9 at 6 PM.", "The doors of the fair: Nov 9 at 6 PM.",
    "Pick-up: fair Nov 9 at 6 PM"))
def test_a_time_in_no_shape_of_its_own_start_is_the_whole_day_though_both_readers_say_it(text):
    got = judge("Fair", "11-09", text, text, time="18:00")
    assert got.direct and got.whole_day and not got.at


@pytest.mark.parametrize("text", (
    "Fair - Nov 9, 6 PM", "Nov 9: Fair, 6 PM", "Nov 9, 6 PM: Fair", "6 PM on Nov 9: the fair",
    "On Nov 9 at 6 PM, the fair begins.", "The fair starts at 6 PM on Nov 9.",
    "The spring fair takes place Nov 9 at 6 PM in the gym.", "The fair at Lincoln School is Nov 9 at 6 PM.", "Join us for the fair on Nov 9 at 6 PM.",
    "Join us on Nov 9 at 6 PM for our fair of books.", "Join us Nov 9 at 6 PM for the fair!", "We will hold our fair on Nov 9 at 6 PM.",
    "Mark the day: the fair is Nov 9 at 6 PM.", "Hats are fun. The fair is Nov 9 at 6 PM."))
def test_a_time_beside_its_day_or_after_its_own_start_goes_on(text):
    assert judge("Fair", "11-09", text, text, time="18:00").at == "18:00"


def test_the_time_is_read_from_the_email_not_the_quote():
    got = judge("Fair", "11-09", "The fair is Nov 9, 4:00 / 7:00 PM.", "The fair is Nov 9, 4:00 - 7:00 PM", time="16:00")
    assert got.direct and got.whole_day and not got.at
    got = judge("Fair", "11-09", "The fair is Nov 9 until\n8 PM.", NOV_9, time="20:00")  # nor from a part of the sentence
    assert got.direct and got.whole_day
    got = judge(*FAIR)
    assert got.direct and not got.whole_day


def test_what_only_two_places_or_two_lines_say_together_counts():
    twice = "The fair is Nov 9 at 6 PM. Hats are fun. The fair is Nov 9 at 7 PM."
    assert judge("Fair", "11-09", twice, NOV_9, time="18:00").at == judge("Fair", "11-09", twice, NOV_9, time="19:00").at == ""
    assert judge("Fair", "11-09", NOV_9 + " at 6 PM,\n7 PM for grade 2.", NOV_9 + " at 6 PM", time="18:00").at == ""
    assert not on("Fair", "10-23", "Oct 19\nHats are fun.\nThe fair is Friday.", "The fair is Friday")  # another week's
    assert not on("Fair", "10-23", "Fair Friday week", "Fair Friday week")
    assert not on(*FAIR[:2], "The fair is May 9.", "The fair is May 9.", row={"day": date(2027, 5, 9)})  # no year, and far off


def test_one_thing_found_at_two_times_on_its_day_asks():
    assert not fair("The fair is Nov 9 at 6 PM.", "The fair is Nov 9 at 6 PM", ("Fair", "11-09"), time="18:00")


def test_the_log_says_why_a_date_asks_and_no_word_of_the_email(caplog):
    caplog.set_level("INFO")
    fair = "Zebra fair", "11-09", "The zebra fair is Nov 9.", "The zebra fair is Nov 9."
    assert on(*fair) and not caplog.records
    for how in ({"subject": "Zebra cancelled"}, {"sentences": []}, {"open": True}, {"quote": "zebra"}, {"email": {"cut": True}},
                {"sentences": [{"number": n, "open": n == 2} for n in (1, 2)]}):
        assert not on(*fair, **how)
    assert len({r.getMessage() for r in caplog.records}) == 6 and "ebra" not in caplog.text


# A second day in the sentence, or words quoted that don't hold the whole date themselves.
@pytest.mark.parametrize("text, quote, day, on_", [(x, NOV_9, "11-09", False) for x in (
    "The fair is Nov 9-10.", "The fair is Nov 9, 10 and 11.", "The fair is Nov 9 through Friday.", "The fair is Nov 9, not Nov 10.",
    "The fair is Nov 9, 2026.")] + [(*x, False) for x in (
    ("The fair is next Friday.", "Friday", "10-23"), ("The fair is the second Friday.", "Friday", "10-23"),
    ("The fair is the Friday after Thanksgiving.", "The fair is the Friday", "10-23"),
    ("The fair is Friday or Monday.", "The fair is Friday", "10-23"), ("The fair is a week from tomorrow.", "tomorrow", "10-22"),
    ("The fair is Friday. Hats are due next Friday.", "Friday", "10-23"), ("The fair is Nov 9th or the 10th.", "The fair is Nov 9th", "11-09"),
    ("The fair is 11/9-11/10.", "The fair is 11/9", "11-09"), ("Tuesday, Nov 9 is the fair.", "Nov 9 is the fair", "11-09"),
    ("Hats are due tomorrow and the fair is Nov 9.", "Hats are due tomorrow and the fair is Nov 9", "11-09"),
    ("Hats are due Nov 2 and the fair is Nov 9.", "the fair is Nov 9", "11-09"), ("Fair tomorrow, Oct 23.", "Fair tomorrow", "10-22"),
    ("Fair Nov 9 and 3rd grade trip Nov 10.", "Fair Nov 9", "11-09"), ("Rehearsal Nov 9, concert Nov 10", "9, concert", "11-09"),
    ("The fair is Nov 9, in the gym.", "9, in the gym", "11-09"), ("The fair is Nov 9.", "9", "11-09"),
    ("The fair is Nov 9.", "The fair is Nov", "11-09"), ("The fair is tomorrow in the gym.", "in the gym", "10-22"),
    ("Rehearsal Nov 9, concert Nov 10", "Nov 9, concert", "11-09"), ("Rehearsal Nov 9, fair the next day.", "Nov 9, fair", "11-09"),
    ("The fair is 8 or 9 November.", "9 November", "11-09"), ("The fair is 9 Nov-13 Nov.", "The fair is 9 Nov", "11-09"),
    ("The fair is Friday (Oct 23).", "The fair is Friday", "10-23"), ("The fair is next\nFriday.", "Friday", "10-23"),
    ("The fair is Nov 9th\n10 Nov for us.", "The fair is Nov 9th", "11-09"))] + [(*x, True) for x in (
    ("The fair is this Friday.", "Friday", "10-23"), ("The fair is Friday after school.", "The fair is Friday", "10-23"),
    ("The fair is Nov 9 - 6 to 8 PM.", NOV_9, "11-09"), ("Nov 9: Hats\nNov 10: Fair", "Nov 10: Fair", "11-10"),
    ("A 1/2 day and fair on Nov 9.", "A 1/2 day and fair on Nov 9", "11-09"), ("The fair is Monday, Nov 9.", "Nov 9", "11-09"),
    ("The fair is Friday, Oct 23.", "Friday, Oct 23", "10-23"), ("Hats are due Nov 2. The fair is Nov 9.", NOV_9, "11-09"),
    ("The 3rd annual fair is Nov 9.", "fair is Nov 9", "11-09"), ("Our November fair is Nov 9 and you may come.", "fair is Nov 9", "11-09"))])
def test_the_words_quoted_give_the_day_themselves_in_a_sentence_with_no_other(text, quote, day, on_):
    assert on("Fair", day, text, quote, *also("Fair", text)) is on_


@pytest.mark.parametrize("rest, on_", [(x, False) for x in (
    # Another day, however it's written.
    " for us, the 10th for you.", ", then on Mondays.", ", the play in two weeks.", ", the play a week later.", ", the play the following week.",
    ", the play next Monday.", ", the play on Halloween.", ", the play in December.", "-Nov 13.", ", for us may 5.", " (and 16).", ", for us on 10th.",
    ", for us the tenth.", ", for us the twenty-first.", ", for us the ninth.", ", for us the thirteenth.", ", for us 2026-11-10.",
    ", setup the previous evening.", ", setup the day prior.", ", setup a week earlier.",
    ", for us November tenth.", ", for us 10.11.", "+10.", " next year.", ", the play that weekend.", ", the play two days on.", ", the play 48 hours later.",
    # A full stop that may end no sentence, and a line that breaks off.
    " with Ms. Lee, Nov 10 for us.", " with Mrs. Lee, Nov 10 for us.", " with J. Lee, Nov 10 for us.", " at approx. six, Nov 10 for us.", " in the aud. two, Nov 10 for us.",
    "\nor 10.", ",\nNov 10 for us.", ",\nFor us Nov 10.", "\nNov 10 for us.", "\nFriday for us.")] + [(x, True) for x in (
    " and 3rd grade sings.", " for the ninth grade.", " (2026-11-09).", " and tickets are 6.50.", " and grade 5 may come.", ": hats on.\nNov 10: Hats",
    "\n11/10: Hats", "\nTuesday, Nov 10 - Hats", "\nTuesday: Hats")])
def test_a_second_day_in_the_sentence_makes_a_card(rest, on_):
    assert fair(NOV_9 + rest, NOV_9, *[("Hats", "11-10")] * ("Hats" in rest)) is on_


@pytest.mark.parametrize("above, on_", [
    ("Next week:\n", False), ("Hats are due next week. ", False), ("Next week:\nHats come first. Bring one. ", False), ("The week of Nov 16:\n", False),
    ("The week of the 16th:\nHats come first. ", False), ("The following week:\n", False), ("Two weeks from now:\n", False), ("In two weeks:\n", False),
    ("Nov 16 to 20\nHats come first. ", False), ("Hats are due Nov 16. ", False), ("Hats are due Nov 16. Bring one. ", True), ("Hats are due. ", True)])
def test_a_weekday_that_what_stands_above_may_put_in_another_week_asks(above, on_):
    assert on("Fair", "10-23", above + "The fair is Friday.\nNext week we rest.", "The fair is Friday", *also("Fair", above)) is on_


@pytest.mark.parametrize("what, text, on_", [(*x, False) for x in (
    # Both readers put the concert on the rehearsal's day.
    ("Concert", "The rehearsal is Nov 9. The concert is Nov 10."), ("Concert", "The rehearsal is Nov 9. The show is on the 10th."),
    # The name is two sentences before, or in one that gives a day of its own.
    ("Concert", "The concert is almost here! Bring a friend. It is on Nov 9. Hats are due Nov 2."),
    *(("Concert", f"The concert {x}. It is Nov 9 for hats.") for x in ("was Nov 1", "is Friday", "is on the 10th")),
    # Another sentence has all the same words of the name, with another day; or no word is only the concert's.
    *((x, "Winter concert rehearsal is Nov 9. The winter concert is Nov 10.") for x in ("Winter concert", "Winter concert rehearsal")),
    # Words that tell nothing apart: "day" and the like, a month or a weekday, the school's name, a teacher's.
    ("Picture Day", "Field Day is Nov 9. Pictures are Nov 10."), ("Monday in November", "Rehearsal is Monday, Nov 9 in November. Hats are due Nov 2."),
    ("Maple School concert", "The Maple School rehearsal is Nov 9. Hats are due Nov 2."),
    ("Ms. Lane's concert", "Rehearsal with Ms. Lane is Nov 9. Hats are due Nov 2."))] + [(*x, True) for x in (
    ("Rehearsal", "The rehearsal is Nov 9. The concert is Nov 10."), ("Field Day", "Field Day is Nov 9. Picture Day is Nov 10."),
    ("Concert", "The rehearsal is Nov 9."),  # one day: nothing to mix up
    ("Concerts", "Our concert is Nov 9. Hats are due Nov 2."),  # one word, as a stem
    ("Concert", "The concert is almost here! It is on Nov 9. Hats are due Nov 2."),
    ("Photo club", "The photo club is Nov 9. The photo club meets Mondays."))])  # a habit is no day
def test_the_sentence_quoted_is_about_its_date_when_the_email_has_a_second_day(what, text, on_):
    quote = next(x for x in re.split(r"(?<=[.!]) (?!Lane)", text) if "Nov 9" in x)
    assert on(what, "11-09", text, quote, *also(what, text), subject="News") is on_


@pytest.mark.parametrize("text, day, on_", [(*x, False) for x in (
    ("Wear red tomorrow.", "10-23"),  # the readers say another day than code reckons
    ("Hat day is this Friday.", "10-30"), ("The form is due next Friday.", "10-23"), ("Book club is on Fridays.", "10-23"),
    ("The form is due in two days.", "10-23"), ("See you on the 23rd.", "10-23"), ("We meet Friday or Monday.", "10-23"),
    ("The play is Wednesday.", "10-28"),  # sent on a Wednesday
    ("Hat day is Friday, October 30.", "10-23"),  # a written date goes before words
    ("Hats are due tomorrow and not Nov 9.", "10-22"))] + [(*x, True) for x in (
    ("Wear red tomorrow.", "10-22"), ("Hat day is this Friday.", "10-23"), ("We start Monday!", "10-26"), ("The game is today at 6 PM.", "10-21"),
    ("Wear red tomorrow, Thursday.", "10-22"))])
def test_a_day_in_words_goes_on_only_when_code_reckons_the_same_single_day(text, day, on_):
    assert on("Hat day", day, text, text) is on_


@pytest.mark.parametrize("sent, on_", [("00:30", False), ("03:59", False), ("04:00", True)])
def test_a_day_in_words_in_an_email_sent_in_the_small_hours_asks(sent, on_):
    assert on("Hat day", "10-22", "Wear red tomorrow.", "Wear red tomorrow.", at=sent) is on_


def test_off_is_heard_in_the_subject_and_the_text():
    assert mail_gate.off("Concert cancelled", "Hello.") and mail_gate.off("Concert", "It is postponed.") and not mail_gate.off("Concert", "It is on.")

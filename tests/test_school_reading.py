"""Two readers for a school date. On test_school_dates.py's rig: both readers are tables here, so these show what the
code sends them and does with their answers. How the real models read is measured apart (the pull request has the
counts). All mail is made up. Today is Wed Oct 21, 2026, 9 AM."""
import pytest

from harness import school_dates
from test_family_add import on, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_mail_gate import arrives
from test_school_dates import (CONCERT, CONCERT_TEXT, PUT, TEACHER, family, get, item, no_network, s,  # noqa: F401
                               tap, told, whole)  # noqa: F401


# -- the second reader ----------------------------------------------------------------------------------------------

@pytest.mark.parametrize("says, on_", [
    ({}, True), ({"happening": False}, False), ({"for_them": False}, False), ({"open": True}, False), ({"doubt": "if it's dry"}, False),
    ({"happening": "true"}, False), ({"open": None}, False), ({"kind": "other"}, False), ({"kind": "homework"}, False),
    ({"quote": ""}, False), ({"quote": "The winter concert is in the gym."}, False),                 # no day in it
    ({"quote": "The winter concert is Friday, December 11 at 6:30 PM."}, False),
    ({"quote": "The winter concert is on December 10 at 6:30 PM."}, False),                           # not in the email
    ({"quote": "the winter concert is  thursday, December 10 at 6:30 pm"}, True), (None, False)])     # None: no answer
def test_a_date_goes_on_only_when_the_second_reader_says_a_plain_yes_with_its_words(s, says, on_):
    s.second.says["Winter concert"] = says
    get(s, "Maple School news", f"{CONCERT_TEXT} The winter concert is in the gym.", CONCERT)
    assert (family(s) == PUT) is on_ and [b for _, b in told(s)] == [["Undo"] if on_ else ["Apply", "Leave it"]]


@pytest.mark.parametrize("words, day, on_", [
    ("The fair is Thursday, June 10.", "2027-06-10", False), ("The fair is Thursday, June 10, 2027.", "2027-06-10", True),       # over 180 days off
    ("The fair is Friday, December 10.", "2026-12-10", False), ("The fair is December 10.", "2026-12-10", True),              # it's a Thursday
    ("The fair is Friday the 23rd.", "2026-10-23", False), ("The fair is Friday the 23.", "2026-10-23", False),
    ("The fair is Friday 23.", "2026-10-23", False)])
def test_a_quote_that_does_not_settle_the_day_asks_though_both_readers_are_sure(s, words, day, on_):
    s.second.says["Fair"] = {"quote": words}
    get(s, "Maple School news", f"{words} Hats are due on October 30.", item("Fair", day))
    assert len(family(s)) == on_ and [b for _, b in told(s)] == [["Undo"] if on_ else ["Apply", "Leave it"]]


@pytest.mark.parametrize("subject, more", [("Maple School news", "Weather permitting."), ("Maple School news, tentative", ""),
                                           ("Maple School news", "If you have questions, call us.")])
def test_any_conditional_word_asks_though_the_second_reader_says_nothing_is_open(s, subject, more):
    get(s, subject, f"{CONCERT_TEXT} {more}", CONCERT)
    assert s.second.asked == ["Winter concert"] and family(s) == [] and [b for _, b in told(s)] == [["Apply", "Leave it"]]


def test_a_long_list_in_an_email_with_a_conditional_word_asks_for_every_one(s):
    days = [(f"{w} day", f"2026-11-{n:02d}") for n, w in enumerate("Red Blue Green Pink Gold Gray Teal".split(), 9)]
    get(s, "Maple School news", " ".join(f"{w} is Nov {int(d[-2:])}." for w, d in days) + " Hats may be worn.",
        *(item(w, d) for w, d in days))
    cards = told(s)
    assert family(s) == [] and {tuple(b) for _, b in cards} == {("Apply", "Leave it")}
    assert all(w in "".join(text for text, _ in cards) for w, _ in days)                            # not only the first five


def test_with_no_second_reader_every_school_date_asks(s):
    s.md.check_fn = lambda: None
    get(s, "Maple School news", CONCERT_TEXT, CONCERT)
    assert family(s) == [] and [b for _, b in told(s)] == [["Apply", "Leave it"]]


def test_the_second_reader_is_asked_afresh_for_each_date_and_never_told_what_the_first_thought(s):
    get(s, "Maple School news", f"{CONCERT_TEXT} Hat day is Nov 9. The play has moved to Nov 16.", CONCERT,
        item("Hat day", "2026-11-09"), item("Play", "2026-11-16", moved=True), item("Lamp sale", "2026-11-09", school=False))
    assert s.second.asked == ["Winter concert", "Hat day"]          # a change, or another's date, asks him anyway
    assert "What: Winter concert\nDay: Thursday, December 10, 2026\n\n" in s.second.sent[0] and "18:30" not in s.second.sent[0]
    spent = [r["usd"] for r in s.ledger.db.execute("SELECT usd FROM spend WHERE purpose='mail_dates'")]
    assert len(spent) == 3                                          # one for the first reader, two for the second


def test_a_time_goes_on_only_when_it_is_in_the_words_quoted(s):
    get(s, "Maple School news", "The winter concert is Thursday, December 10. We sing at 6:30 PM.", CONCERT)
    [(text, buttons)] = told(s)
    assert family(s) == [whole("2026-12-10", "On: Winter concert")] and buttons == ["Undo"]
    assert "for the whole day, as its time wasn't clear" in text and "6:30" not in text
    tap(s, "Undo")
    assert family(s) == []


# -- a class that meets as usual, and one that doesn't ------------------------------------------------------------------

@pytest.mark.parametrize("text, kind, happens", [
    ("Pottery class meets Thursday, December 10 at 2 PM, as always.", "class", "nothing"),
    ("Pottery class meets Thursday, December 10 at 2 PM. We eat our snack outside if it's warm.", "class", "nothing"),
    ("Pottery class on Thursday, December 10 meets in the library, not in Room 4.", "date", "on"),
    ("We added an extra pottery class on Thursday, December 10.", "date", "on"),
    ("Pottery class is Thursday, December 10. Please send an old shirt.", "date", "on"),
    ("Pottery class meets Thursday, December 10, if the kiln is fixed by then.", "date", "card")])
def test_an_ordinary_class_is_left_off_and_any_other_goes_on_or_asks(s, text, kind, happens):
    s.second.says["Pottery class"] = {"kind": kind, "open": happens == "card" or "if it" in text}
    get(s, "Maple School news", text, item("Pottery class", "2026-12-10"))
    assert len(family(s)) == (happens == "on")
    assert [b for _, b in told(s)] == {"nothing": [], "on": [["Undo"]], "card": [["Apply", "Leave it"]]}[happens]


@pytest.mark.parametrize("change", [{"cancelled": True}, {"moved": True}])
def test_a_class_called_off_or_moved_is_always_said(s, change):
    get(s, "Maple School news", "Pottery class on Thursday, December 10 is changed.", item("Pottery class", "2026-12-10", **change))
    assert s.second.asked == [] and "I haven't changed Family" in told(s)[0][0]


def test_the_question_says_what_an_ordinary_class_is():
    q = school_dates.SYSTEM
    assert "homework, a test" in q and "moved, cancelled, extra" in q and "meets as usual that day, with nothing for the family" in q
    kinds = school_dates.schema()["properties"]["output"]["properties"]["kind"]["enum"]
    assert kinds == ["date", "class", "other"] and all(f'"{k}":' in q for k in kinds)


# Nine sentences that no wording rule of the change before this one caught: only a reader does. The real second reader held
# all nine, beside a plain date for the concert, in both runs of the measurement (Dec 24, 2026); run them again when the
# question or its model changes.
MODEL_ONLY = [
    "There is zero chance of a concert in the gym.", "The winter concert is history this year.", "We are done with evening concerts.",
    "The choir will sing in January.", "Concert night has a new home on the calendar.", "Look for a fresh date soon.",
    "This was in the 2025 newsletter.", "Ms. Lane is out on leave, so there's a sub for choir.", "The concert is on the back burner."]


def test_the_sentences_only_a_reader_can_catch_reach_it_whole_and_its_doubt_asks(s):
    assert len(MODEL_ONLY) == 9
    for n, said in enumerate(MODEL_ONLY):
        what = f"Winter concert {n}"
        s.second.says[what] = {"open": True, "doubt": said}
        get(s, what, f"{CONCERT_TEXT}\n\nDear all,\n\n{said}", item(what, "2026-12-10", "18:30"))
        assert said in s.second.sent[-1] and family(s) == [], said
        assert tap(s, "Leave it") if told(s) else False, said


@pytest.mark.parametrize("rest, asks", [("-- \nMs. Lane\nRoom 4", False), ("-- \nMs. Lane\nThe concert is off until we hear more.", True)])
def test_a_date_asks_when_what_was_cut_off_says_something(s, rest, asks):
    get(s, "Maple School news", f"{CONCERT_TEXT}\n\n{rest}", CONCERT)
    assert (family(s) == []) is asks and [b for _, b in told(s)] == [["Apply", "Leave it"] if asks else ["Undo"]]
    assert "Lane" not in s.second.sent[0]


@pytest.mark.parametrize("proven, buttons", [(True, "Undo"), (False, "Apply")])
def test_a_date_from_a_listed_sender_under_any_subject_goes_on_only_when_gmail_proves_who_sent_it(s, proven, buttons):
    arrives(s, "Hello", CONCERT_TEXT, CONCERT, frm=TEACHER, name="R Lane", proven=proven)
    assert [b[0] for _, b in told(s)] == [buttons] and (family(s) == PUT) is proven


def test_a_doubt_about_a_listed_senders_date_asks_for_family_though_no_word_says_school(s):
    s.second.says["Winter concert"] = {"open": True}
    arrives(s, "Hello", CONCERT_TEXT, CONCERT, frm=TEACHER, name="R Lane")
    [(text, buttons)] = told(s)
    assert "for the Family calendar" in text and "whose it is" not in text and buttons == ["Apply", "Leave it"] and family(s) == []


# -- a day said in words. Sent Wed Oct 21, 8 AM -----------------------------------------------------------------------------

@pytest.mark.parametrize("text, day, on_", [
    ("Wear red tomorrow.", "2026-10-22", True), ("Hat day is this Friday.", "2026-10-23", True), ("We start Monday!", "2026-10-26", True),
    ("The game is today at 6 PM.", "2026-10-21", True), ("Wear red tomorrow, Thursday.", "2026-10-22", True),
    ("Wear red tomorrow.", "2026-10-23", False),                             # the readers say another day than code reckons
    ("Hat day is this Friday.", "2026-10-30", False), ("The form is due next Friday.", "2026-10-23", False),
    ("The form is due next Friday.", "2026-10-30", False), ("Book club is on Fridays.", "2026-10-23", False),
    ("Book club is every Friday.", "2026-10-23", False), ("The form is due in two days.", "2026-10-23", False),
    ("See you on the 23rd.", "2026-10-23", False), ("We meet Friday or Monday.", "2026-10-23", False),
    ("The play is Wednesday.", "2026-10-28", False),                        # sent on a Wednesday
    ("Hat day is Friday, October 30.", "2026-10-23", False),                 # a written date goes before words
    ("Hats are due tomorrow and not Nov 9.", "2026-10-22", False)])
def test_a_day_in_words_goes_on_only_when_code_reckons_the_same_single_day(s, text, day, on_):
    s.second.says["Hat day"] = {"quote": text}
    arrives(s, "School news", text, item("Hat day", day))
    assert [x[:8] for x in family(s)] == [day.replace("-", "")] * on_
    assert [b for _, b in told(s)] == [["Undo"] if on_ else ["Apply", "Leave it"]]


def test_a_day_in_words_must_be_in_the_words_quoted(s):
    s.second.says["Hat day"] = {"quote": "Hat day is here."}
    arrives(s, "School news", "Hat day is here. We wear them tomorrow.", item("Hat day", "2026-10-22"))
    assert family(s) == [] and [b for _, b in told(s)] == [["Apply", "Leave it"]]
